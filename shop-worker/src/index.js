// Stripe Payment Link purchase -> Gelato print order.
// Deploy as a Cloudflare Worker. See ../README.md.

const enc = new TextEncoder();

async function verifyStripeSignature(rawBody, header, secret, toleranceSec = 300) {
  if (!header) return false;
  const parts = Object.fromEntries(
    header.split(",").map((p) => {
      const i = p.indexOf("=");
      return [p.slice(0, i), p.slice(i + 1)];
    })
  );
  const t = parts.t;
  const v1 = header
    .split(",")
    .filter((p) => p.startsWith("v1="))
    .map((p) => p.slice(3));
  if (!t || v1.length === 0) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > toleranceSec) return false;
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${rawBody}`));
  const expected = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return v1.some((s) => s.length === expected.length && timingSafeEqual(s, expected));
}

function timingSafeEqual(a, b) {
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function stripeGet(path, env) {
  const res = await fetch(`https://api.stripe.com${path}`, {
    headers: { Authorization: `Bearer ${env.STRIPE_API_KEY}` },
  });
  if (!res.ok) throw new Error(`Stripe ${path} -> ${res.status}`);
  return res.json();
}

export default {
  async fetch(request, env) {
    if (request.method !== "POST") return new Response("ok", { status: 200 });

    const raw = await request.text();
    const valid = await verifyStripeSignature(
      raw, request.headers.get("Stripe-Signature"), env.STRIPE_WEBHOOK_SECRET
    );
    if (!valid) return new Response("bad signature", { status: 400 });

    const event = JSON.parse(raw);
    if (event.type !== "checkout.session.completed") {
      return new Response("ignored", { status: 200 });
    }
    const session = event.data.object;
    if (session.payment_status !== "paid") return new Response("not paid", { status: 200 });

    // PRODUCTS: JSON map of Stripe price id -> { productUid, fileUrl, backUrl? }
    const products = JSON.parse(env.PRODUCTS);
    const lines = await stripeGet(
      `/v1/checkout/sessions/${session.id}/line_items?limit=20`, env
    );

    const items = [];
    for (const li of lines.data) {
      const p = products[li.price && li.price.id];
      if (!p) continue; // e.g. a shipping line or an unmapped product
      const files = [{ type: "default", url: p.fileUrl }];
      if (p.backUrl) files.push({ type: "back", url: p.backUrl });
      items.push({
        itemReferenceId: `${session.id}-${li.id}`,
        productUid: p.productUid,
        files,
        quantity: li.quantity,
      });
    }
    if (items.length === 0) return new Response("no mapped items", { status: 200 });

    const ship = (session.collected_information && session.collected_information.shipping_details)
      || session.shipping_details;
    if (!ship || !ship.address) return new Response("no shipping address", { status: 200 });
    const [firstName, ...rest] = (ship.name || "").trim().split(/\s+/);
    const order = {
      orderType: env.GELATO_ORDER_TYPE || "draft", // "draft" never prints; set "order" to go live
      orderReferenceId: session.id, // makes Stripe retries safe: same reference = same order
      customerReferenceId: session.customer_details?.email || session.id,
      currency: (session.currency || "chf").toUpperCase(),
      items,
      shipmentMethodUid: env.SHIPMENT_METHOD || "normal",
      shippingAddress: {
        firstName: firstName || "-",
        lastName: rest.join(" ") || "-",
        addressLine1: ship.address.line1,
        addressLine2: ship.address.line2 || "",
        city: ship.address.city,
        state: ship.address.state || "",
        postCode: ship.address.postal_code,
        country: ship.address.country,
        email: session.customer_details?.email || "",
        phone: session.customer_details?.phone || "",
      },
    };

    const res = await fetch("https://order.gelatoapis.com/v4/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-KEY": env.GELATO_API_KEY },
      body: JSON.stringify(order),
    });
    if (!res.ok) {
      console.error("Gelato order failed", res.status, await res.text());
      return new Response("gelato error", { status: 500 }); // Stripe retries for up to 3 days
    }
    return new Response("order created", { status: 200 });
  },
};
