# Merch order automation

Flow: buyer clicks a tile on nathansolo.com -> Stripe Payment Link (hosted checkout, collects shipping
address) -> Stripe webhook `checkout.session.completed` -> this Worker -> Gelato order API.

## Setup (one time)
1. Stripe: for each product and size create a Product + Price and a Payment Link. Turn on
   "Collect shipping address" and set fixed shipping rates. Note each Price id.
2. Gelato dashboard: create an API key (use the sandbox key first), set a payment method, find the
   `productUid` for each product in the catalogue and upload the print files somewhere public.
3. `products.example.json` shows the mapping (Stripe price id -> Gelato productUid + print file).
4. Cloudflare (free plan): `npm i -g wrangler`, then in this folder:
   `wrangler secret put STRIPE_WEBHOOK_SECRET`, `STRIPE_API_KEY` (restricted key, read Checkout Sessions only),
   `GELATO_API_KEY`, `PRODUCTS` (paste the JSON), then `wrangler deploy`.
5. Stripe -> Developers -> Webhooks: add the Worker URL, event `checkout.session.completed`.
6. Tiles on the site link to the Payment Link URLs.

## Safety
- Orders are created as **draft** by default: nothing prints. Check a test order in the Gelato dashboard,
  then set the variable `GELATO_ORDER_TYPE=order` to go live.
- The order reference is the Stripe session id, so Stripe retries cannot create duplicates.
- Keys live only as Worker secrets. Never commit them.
