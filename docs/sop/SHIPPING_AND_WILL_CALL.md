# Shipping, FedEx LTL & Will Call / Pickup

**Audience:** Hub / WooCommerce operators  
**Phase:** `shipping-willcall-fedex-rules`  
**Goal:** Offer live FedEx LTL plus $0 Factory Will Call (Phoenix) without breaking Scottsdale / Solana Beach pickup policy or TaxJar location rules.

---

## Active checkout methods (Hub SSOT)

| Method | Cost | Tax on shipping line | Always on? |
| --- | --- | --- | --- |
| **FedEx LTL Curbside** (`ccpatio_fedex_ltl_curbside`) | Live quote (fallback zone matrix if FedEx blocked) | **Taxable** (`taxes => ''` so TaxJar taxes Subtotal + Shipping) | Yes |
| **Will Call — Factory Phoenix, Arizona (85043)** (`ccpatio_willcall_factory_phoenix`) | **$0** | **Tax-exempt** | Yes |
| **Showroom Pickup — Scottsdale** (`ccpatio_pickup_scottsdale`) | **$0** | **Tax-exempt** | Yes |
| **Showroom Pickup — Solana Beach** (`ccpatio_pickup_solana`) | **$0** | **Tax-exempt** | **No** — Master Catalog toggle (`allowSolanaBeachPickup`, default off) |

Solana Beach orders remain excluded from Arizona QBO books. Do not flip that policy casually.

---

## Origin, TaxJar & location

- **Ship-from / freight origin:** Phoenix factory **85043** (Hub quote, FedEx Freight shipper profile, Woo store postcode, TaxJar Professional ship-from).
- **Nexus:** AZ Scottsdale + CA Solana Beach (do **not** connect QBO inside TaxJar).
- **Pickup / Will Call:** shipping line is tax-exempt; product tax still follows TaxJar rules for the customer / store configuration.
- **Missing freight dimensions:** Hub may use category fallback dims and flag `usedFallbackDims`. That is **not** a $0 freight quote — fix Build/Crate dims in Catalog before trusting live LTL.

---

## FedEx environment mode

Hub resolves sandbox vs production from `FEDEX_FREIGHT_ENV` / `FEDEX_ENVIRONMENT` or the API host. The shipping console shows **FedEx path: sandbox | production**. Credentials missing → FedEx is omitted / falls back; rates are never silently invented as $0 freight.

ERP locks stay intact on the console: `DOWNSTREAM_MUTATIONS` and `*_LEDGER_MODE` are **badged only** — never flipped from this UI.

---

## Deploy step (required after Hub shipping changes)

Hub-config and plugin-artifact updates do **not** change the live storefront until an operator regenerates and deploys the WooCommerce plugin ZIP.

1. Open **Sync & Health → Shipping Bridge & TaxJar** (or Partner handoff shipping panel).
2. Confirm env badge / FedEx path / origin **85043** and the active methods list (includes Will Call Factory Phoenix).
3. Click **Download ccpatio-hub-shipping.zip**.
4. In **WP Admin → Plugins**, upload/replace and activate the new ZIP (or deactivate → upload → activate).
5. Run **WooCommerce → CC Patio Hub Sync → Pull & Sync** if catalog dims need refresh.
6. Simulate a checkout quote in Hub and on the storefront: FedEx LTL (non-zero when dims exist) + Will Call Factory Phoenix **$0** + Scottsdale **$0** (+ Solana only if policy On).
7. Do **not** change TaxJar nexus or delete existing rate IDs without a separate migration note.

Until step 4–5 complete, storefront customers may still see the previous plugin behavior.

---

## Operator checklist

1. Read Hub env badge + FedEx path on the shipping console.  
2. Confirm origin ZIP **85043**.  
3. Fix any **Missing freight dims** warnings before trusting LTL.  
4. Toggle Solana Beach only when that showroom is taking e-com pickup.  
5. After any Hub shipping/policy/label change → **regenerate ZIP → deploy to Woo → verify checkout**.  
6. Never promote `DOWNSTREAM_MUTATIONS` or ledger modes from the shipping console.
