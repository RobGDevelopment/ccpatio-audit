# Shipping, FedEx LTL & Will Call / Pickup

**Audience:** Hub / WooCommerce operators  
**Phase:** `shipping-plugin-will-call-and-hub-assurance`  
**Goal:** Offer live FedEx LTL plus $0 Phoenix Factory Will Call without inventing silent $0 freight, and without offering retired showroom pickup rates at Woo checkout.

---

## Active checkout methods (Hub SSOT · plugin v1.6.0+)

| Method | Cost | Tax on shipping line | Always on? |
| --- | --- | --- | --- |
| **FedEx LTL Curbside** (`ccpatio_fedex_ltl_curbside`) | Live quote (fallback zone matrix if FedEx blocked) | **Taxable** (`taxes => ''` so TaxJar taxes Subtotal + Shipping) | Yes |
| **Will Call — Factory Phoenix, Arizona (85043)** (`ccpatio_willcall_factory_phoenix`) | **$0** | **Tax-exempt** | Yes |

**Retired from Woo checkout (v1.6.0):** Showroom Scottsdale (`ccpatio_pickup_scottsdale`) and Solana Beach (`ccpatio_pickup_solana`). Rate IDs remain recognizable for historical ASC606 / order detection only.

---

## Origin, TaxJar & location

- **Ship-from / freight origin:** Phoenix factory **85043** (Hub quote, FedEx Freight shipper profile, Woo store postcode, TaxJar Professional ship-from).
- **Nexus:** AZ Scottsdale + CA Solana Beach (do **not** connect QBO inside TaxJar).
- **Will Call:** shipping line is tax-exempt; product tax still follows TaxJar rules for the customer / store configuration.
- **Missing freight dimensions:** Hub may use category fallback dims and flag `usedFallbackDims`. That is **not** a $0 freight quote — fix Build/Crate dims in Catalog before trusting live LTL.

---

## Emergency fallback vs live Hub quote

| Symptom on `/cart/` | Meaning | Fix |
| --- | --- | --- |
| **Estimated LTL Freight — Enter ZIP for Live Rate** @ **$395** + Will Call Phoenix $0 | Plugin could not get a usable Hub quote (network, 401 auth, empty rates, or ZIP mid-keystroke) | Confirm plugin **v1.6.0 / will-call-phoenix-only**, Hub URL `https://hub.ccpatio.com`, and `X-CCPatio-Shipping-Secret` matches Hub `WOO_SHIPPING_QUOTE_SECRET` |
| Live FedEx LTL (non-$395) + Will Call Phoenix $0 | Healthy path | None |
| Scottsdale / Solana Beach showroom pickups | **Stale plugin** (&lt; v1.6.0) or old emergency_fallback | Redeploy Hub-generated `ccpatio-hub-shipping.zip` v1.6.0 |

### Staging WordPress config (exact)

- **Hub URL:** `https://hub.ccpatio.com`
- **Endpoint:** `POST https://hub.ccpatio.com/api/shipping/quote`
- **Auth header:** `X-CCPatio-Shipping-Secret` = Hub env `WOO_SHIPPING_QUOTE_SECRET` (Hub also accepts `WOOCOMMERCE_WEBHOOK_SECRET` as fallback)
- **Request shape:** `{ currency, destination: { country, postcode (ZIP5), address_1?, residential }, items: [{ sku, quantity }] }`
- **Success shape:** `{ ok, quoteId, rates: [{ id, label, cost, taxable, rateSource }], palletSummary }`
- **Do not forward Woo city/state** with the quote — Hub resolves place from ZIP5 (plugin already strips city/state)

---

## FedEx environment mode

Hub resolves sandbox vs production from `FEDEX_FREIGHT_ENV` / `FEDEX_ENVIRONMENT` or the API host. The shipping console shows **FedEx path: sandbox | production**. Credentials missing → FedEx falls back to zone matrix; rates are never silently invented as $0 freight.

ERP locks stay intact on the console: `DOWNSTREAM_MUTATIONS` and `*_LEDGER_MODE` are **badged only** — never flipped from this UI.

---

## Deploy step (required after Hub shipping changes)

Hub-config and plugin-artifact updates do **not** change the live storefront until an operator regenerates and deploys the WooCommerce plugin ZIP.

1. Open **Sync & Health → Shipping Bridge & TaxJar** (or Partner handoff shipping panel).
2. Confirm env badge / FedEx path / origin **85043** and active methods = FedEx LTL + Will Call Factory Phoenix.
3. Click **Download ccpatio-hub-shipping.zip (v1.6.0)**.
4. In **WP Admin → Plugins**, upload/replace and activate the new ZIP; confirm Version **1.6.0** and Build **will-call-phoenix-only**.
5. Run **WooCommerce → CC Patio Hub Sync → Pull & Sync** if catalog dims need refresh.
6. Simulate a checkout quote in Hub and on the storefront: FedEx LTL (non-zero / non-$395 when Hub reachable + dims exist) + Will Call Factory Phoenix **$0**. No Scottsdale / Solana Beach rates.
7. Do **not** change TaxJar nexus or delete historical rate IDs without a separate migration note.

Until step 4–5 complete, storefront customers may still see the previous plugin behavior (including $395 + showroom pickups).

---

## Operator checklist

1. Read Hub env badge + FedEx path on the shipping console.  
2. Confirm origin ZIP **85043**.  
3. Fix any **Missing freight dims** warnings before trusting LTL.  
4. After any Hub shipping/policy/label change → **regenerate ZIP → deploy to Woo → verify checkout shows v1.6.0**.  
5. Never promote `DOWNSTREAM_MUTATIONS` or ledger modes from the shipping console.
