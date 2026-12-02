# SSOT SKU Remint + Add-On Visibility — Staging E2E & Production Cutover

**Phase:** `ssot-sku-name-remint-and-addon-visibility`  
**Hub:** `https://hub.ccpatio.com`  
**Staging store:** `https://ccpatiodev2.primeview.com` (also `ccpatiodev2.primeviewmedia.com`)  
**Production store:** `https://ccpatio.com`  
**Payments:** **NMI** (not Stripe)  
**Freight:** Hub FedEx LTL via `/api/shipping/quote` + Phoenix Factory Will Call $0 (plugin **v1.6.0 / will-call-phoenix-only**). Flat **$395** = emergency fallback only when Hub quote is unreachable/unauthorized. Showroom Scottsdale / Solana Beach pickups are retired from Woo checkout.

---

## Phase N — Hub data cleanup (before push)

1. Confirm Sync & Health Woo target is **staging** (`ccpatiodev2.primeview.com`).
2. Run Hub cleanup action `runSsotHubDataCleanupAction`:
   - Aligns `DKT-EDORA` display → **Entzo** (Cosentino SSOT; SKU stays `DKT-EDORA`)
   - Aligns `DKT-NILIUM` display → **Nilium**
   - Soft-deactivates **Weather-Proof Covers** (`ADD-PRO-COV`) and strips enabled assignments
3. Confirm Quick-Dry (`ADD-QDR-COR`) remains hard-retired.
4. Review red **Out of Sync / Not Live** rows in Hub vs Woo; Use Hub / push Hub SSOT until greens.

### Do not remint roster finishes

`DKT-EDORA` / `DKT-NILIUM` / other e-commerce-32 roster SKUs are **immutable**. Display rename is OK; **Update SKU to Match Name** is blocked for roster keys. `STN-DKT-*` remain aliases only.

---

## Phase O — Full E2E on ccpatiodev2.primeview.com

### O1. Storefront / configurator (with Yardi plugin update)

- [ ] Product photo loads **before** 3D viewer
- [ ] Options order: Frame → Fabrics → Dekton
- [ ] Add-ons: multi-select checkboxes only; **no** Quick-Dry / Weather-Proof Covers
- [ ] Entzo (`DKT-EDORA`) and Nilium show correct display names (SKU unchanged)

### O2. Dynamic freight (not $395)

- [ ] Hub Shipping console live quote returns non-$395 LTL when dims exist
- [ ] Cart quotes vary by ZIP and multi-item carts
- [ ] If cart shows **$395**, treat as ops failure: plugin ZIP deploy, `FEDEX_*` / `WOO_SHIPPING_QUOTE_SECRET`, freight dims census — do **not** rebuild freight code

### O3. Test order + webhook + downstream (NMI)

- [ ] Confirm NMI **test** mode on staging
- [ ] Place order marked **`TEST ORDER - DO NOT BUILD`**
- [ ] Verify: Woo → Hub webhook/audit → Katana / QBO / GHL remain **gated** (`ORDER_PIPELINE_MODE=log`, ledgers `log`, no silent mode flips)
- [ ] Refund / cancel the test order across systems

---

## Phase P — Production cutover to ccpatio.com

1. **Freeze** staging catalog pushes.
2. Swap Hub Woo target to `https://ccpatio.com` with production REST keys (rotate keys after any Slack/email exposure).
3. Update WooCommerce webhook on `ccpatio.com` to Hub `/api/webhooks/woocommerce`; disable staging webhook deliveries (source-host cutover guard).
4. Final Hub vs Woo green-check reconciliation on launch SKUs.
5. Confirm FedEx live credentials + NMI live keys + deposit %.
6. Re-enable checkout on `ccpatio.com`.
7. One supervised live smoke order only after modes are intentionally flipped by an authorized operator.

### Never silent-flip

Do not flip `DOWNSTREAM_MUTATIONS`, `WOO_LEDGER_MODE`, `QBO_LEDGER_MODE`, `CLOVER_LEDGER_MODE`, or GHL e-com sync modes without an explicit cutover authorization.

---

## Related SOPs

- `docs/sop/TEST_ORDER_PLAYBOOK.md`
- `docs/sop/SHIPPING_AND_WILL_CALL.md`
- `docs/sop/ENV_AND_PREFLIGHT.md`
