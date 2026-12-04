# Phase A6 — `storefront-experience-layout-selector`

**Status:** CERTIFIED · `.cursor/phase.lock` `status: complete` · audit-gap cure re-certified · `a6-verify` exit 0 (tsc + vitest 10 + `qa:lifecycle`).  
**Program:** `hub-woo-buyer-options-ssot` (Track A Hub + plugin · Track B PrimeView)  
**Slot:** Immediately after Phase A5 `plugin-zip-regen-and-staging-pull-gate` (**CERTIFIED**) and before Phase B1 PrimeView template normalization.  
**Binding truth:** `FINAL_INTEGRATION_ROADMAP.md` (supreme) · `BUILD_PLAN.md` · `docs/WebsiteAudit/cc_patio_e_commerce_site_buyer_options_report.md` · `PROJECT_STATE.md`  
**This file:** Self-contained executable specification. Keep in sync with the Phase A6 section in `BUILD_PLAN.md`.

---

## Why this phase exists

Mia needs a Hub screen to preview how a high-option CC Patio product looks and behaves across **three** customer-experience layouts, then **set one global storefront layout**. That choice must:

1. Persist in the Hub (no new database table).
2. Flow to Hub → Woo pull sync as a layout key.
3. Auto-generate plain-English build directives for PrimeView (Yardi & John).

Live Elementor/theme implementation of the chosen layout is **Track B1**, not A6. A6 is Hub preview + global choice + handoff contract only.

---

## Prerequisites (already done)

| Phase | ID | Notes |
| --- | --- | --- |
| A0 | `buyer-options-parity-matrix` | CERTIFIED |
| A1 | `singleton-axis-prune-and-repull` | CERTIFIED |
| A2 | `top-addon-migration-to-hub-json` | CERTIFIED |
| A3 | `conditional-dekton-and-surface-profile-enforcement` | CERTIFIED |
| A4 | `finish-label-ssot-and-interactive-fabric-swatches` | CERTIFIED |
| A5 | `plugin-zip-regen-and-staging-pull-gate` | CERTIFIED · plugin v1.7.0 / buyer-options-ssot |

**Operator reminder (outside A6 code):** staging WP may still need the v1.7.0 ZIP install + Hub Pull & Sync on **`ccpatiodev2.primeview.com`** (sole connected PrimeView staging host) before shoppers see A1–A4 behavior. A6 does not re-open A5. Post-A6 corrective work: `docs/plans/STOREFRONT_QA_CORRECTIVE_BUILD.md`.

---

## Hard constraints (never violate)

- Do **not** flip `DOWNSTREAM_MUTATIONS`, `ORDER_PIPELINE_MODE`, `LEDGER_MODE`, `QBO_LEDGER_MODE`, `LEDGER_PIPELINE_MODE`, `WOO_LEDGER_MODE`, `CLOVER_LEDGER_MODE`, or `GHL_FACTORY_ORDERS` — keep `log` / `false`.
- Do **not** run `drizzle-kit push` or destructive SQL. **Zero schema migrations** for this phase.
- Do **not** reopen MTO cutover / CDL Phases 5–6.
- `/backoffice` stays QBO read-only + `rjg.cal@gmail.com` + AAL2 TOTP MFA — do not touch it.
- Katana remains a single live tenant; never delete paid orders.
- **Copy ban:** zero developer jargon in any UI label, helper note, status banner, consequence warning, or partner/PrimeView directive. Forbidden words in user-facing / partner-facing text: `SSOT`, `ACF`, `JSON`, `API`, `payload`, `schema`, `GLB`, `USDZ`. Internal code ids are fine; Mia must not see them by default.

---

## Layout ids ↔ Mia-facing labels

| Internal id (code / pull meta) | Mia-facing label |
| --- | --- |
| `stacked` | Clean Stacked Sections |
| `guided` | Step-by-Step Guided Flow |
| `showroom` | Split / Tabbed Showroom View |

Default when no policy row exists: `stacked`.

---

## Architecture decisions (locked)

| Concern | Decision |
| --- | --- |
| UI home | New Catalog sub-tab **Layout Preview** inside GHLHUB (`EcommerceCertificationPortal`) — not a new launchpad module |
| Preview subjects | **Bravada Club Chair** (`FIN-BRV-CLB-CHA-34X34`) and **Bravada Daybed** (`FIN-BRV-DAY-72X78`) |
| Option data | Live Hub only: `storefront-swatches.ts`, `storefront-addons.ts`, `website-families.ts` |
| Global storage | `vendor_credentials` row `service_name = 'storefront_layout_policy'` (mirror `shipping-pickup-policy.ts`) — **no migration** |
| Sync contract | Pull-feed stamps `_ccpatio_storefront_layout` = `stacked` \| `guided` \| `showroom` |
| PrimeView | Auto-generated plain-English directives in `primeview-handoff-ssot.ts` + Partner handoff UI; **theme bind = B1** |

---

## Exact scope / allowed files

Locked in `.cursor/phase.lock` (`override_blast_cap: true`):

### New

- `src/server/ecommerce/storefront-layout-policy.ts`  
  Types, defaults, `loadStorefrontLayoutPolicy` / `saveStorefrontLayoutPolicy`, “What Shoppers See / Best For” cards, PrimeView directive builder, banned-jargon helpers for tests.
- `src/app/embed/admin/master-catalog/ecommerce/StorefrontLayoutPreview.tsx`  
  Status banner, Desktop/Mobile toggle, product switcher, three interactive layout shells, consequence warning, Set / Reset actions.
- `tests/storefront-experience-layout-selector.test.ts`

### Update

- `src/server/ecommerce/two-tab-portal.ts` — Catalog sub-tab `layout_preview` (“Layout Preview”)
- `src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx` — mount preview panel when tab active
- `src/app/embed/admin/master-catalog/ecommerce/actions.ts` — `getStorefrontLayoutPolicyAction` / `setStorefrontLayoutPolicyAction` (embed-token gated; `revalidatePath('/embed/admin/master-catalog')`)
- `src/server/ecommerce/woo-pull-feed.ts` — read policy once per feed build; stamp `_ccpatio_storefront_layout` on family/listing rows
- `src/server/ecommerce/primeview-handoff-ssot.ts` + Partner handoff client (`src/app/partner/primeview-handoff/…`) — expose chosen layout + directives
- `BUILD_PLAN.md` / `PROJECT_STATE.md` / `.cursor/phase.lock` / `.cursor/aar.json` / `docs/plans/PHASE_A6_STOREFRONT_LAYOUT_SELECTOR.md`

### Explicitly out of scope

- Plugin ZIP regen/deploy (A5)
- Elementor/theme section-order implementation (B1)
- New `hub_settings` / feature-flag tables
- Pillow fabric slot (still deferred)
- Any ledger, MTO, CDL, or `/backoffice` work

**Expected blast radius:** ~10–14 files.

---

## UX specification (must ship)

### 1. Real WooCommerce storefront replication

Each of the three Hub preview shells is a **React simulation** of the shopper product page, not a screenshot. Every shell must show:

- Product title  
- Base price  
- Live running total (base + selected add-ons)  
- **Add To Cart** button (preview-only; does not place a real order)  
- **Powder-Coated Frames** swatches (canonical names: Black, Bone, Gray, Beige, Bronze, White)  
- **Cushion / Fabric** and **Pillow** selections with Sunbrella® vs Ultraleather® color swatches  
- Conditional **Dekton** choices (appear only when required by product profile or a checked Dekton-dependent add-on)  
- Optional add-ons with **upfront `+$` prices** visible before check  
- Bottom **Details & Care** accordions  

Data must come from Hub modules above — never a hard-coded fake option list that drifts from catalog truth.

### 2. Live interactive simulation

Mia must be able to:

- Click frame swatches and see selection state update  
- Switch between Sunbrella® and Ultraleather® and pick a color swatch  
- On **Bravada Daybed**, toggle *Fly Table* and watch the Dekton requirement turn **on/off** live (A3 rule)  
- See the running price update immediately when add-ons change  
- Switch the preview product between Club Chair and Daybed without losing the active layout mode  

### 3. Desktop / Mobile toggle

Provide a clear **Desktop** / **Mobile** control that resizes/reframes the preview chrome. The same three layouts must work in both frames. Mobile should stack rails/tabs into a phone-width column without dropping required options.

### 4. Three layouts

**Clean Stacked Sections (`stacked`)**  
Single consistent vertical order: Frame → Cushion/Fabric → conditional surface/add-ons → optional pillows/covers → price/cart → Details & Care. Preserves every approved selection capability.

**Step-by-Step Guided Flow (`guided`)**  
Numbered steps with a sticky **Your choices** summary and running total so shoppers never lose track of what they picked.

**Split / Tabbed Showroom View (`showroom`)**  
Left (or top on mobile): product details, price, Add To Cart. Right (or lower tabs on mobile): finish swatches vs optional add-ons in clean panels.

**Capability parity:** no layout may hide Dekton rules, fabric color, or priced add-ons.

### 5. Guidance cards, status banner, reset

- Beside each layout card: **What Shoppers See / Best For** in everyday words (examples below).  
- Top status banner: **Currently Active Layout**, **Set By**, **Date**.  
- One-click **Reset to saved layout** while Mia experiments.  
- Hide internal ids, raw field names, and sync keys from the preview screen by default (optional “Developer details” disclosure is allowed only if clearly collapsed and not required for Mia).

### 6. Set as storefront layout (global)

Button label: **Set as storefront layout** (or equivalent plain English).

Before save, show consequence warning:

> This becomes the layout every shopper sees after Hub sync and the PrimeView build. Switching later means the website team must rebuild the product page to match.

Persist via upsert to `vendor_credentials`:

```ts
service_name: "storefront_layout_policy"
// stored policy shape (illustrative)
{
  layoutId: "stacked" | "guided" | "showroom",
  updatedAt: string, // ISO
  updatedByEmail: string | null
}
```

Mirror load/save patterns in `src/server/ecommerce/shipping-pickup-policy.ts` and `src/server/ecommerce/partner-portal-access.ts`.

### 7. Pull feed + PrimeView directives

- `woo-pull-feed.ts`: stamp `_ccpatio_storefront_layout` from the saved policy on each relevant family/listing row.  
- `primeview-handoff-ssot.ts` + Partner handoff UI: include the chosen layout’s **plain-English build directives** (section order, what stays visible, what moves into steps/tabs).  
- Theme/Elementor consumption is **B1**. A6 only publishes the key + directives.

---

## Suggested plain-English copy (ship-ready starters)

Agents may refine wording but must keep the same meaning and the jargon ban.

### What Shoppers See / Best For

**Clean Stacked Sections**  
- Best for: shoppers who like to scroll and see every choice in one clear list.  
- What shoppers see: one vertical product page with every finish and add-on in order. Hub sync tells the website “use stacked sections.”

**Step-by-Step Guided Flow**  
- Best for: shoppers who prefer numbered steps and a running summary of what they picked.  
- What shoppers see: a guided flow with a live “Your choices” panel and running price.

**Split / Tabbed Showroom View**  
- Best for: shoppers who want product details and price always nearby while browsing finishes and extras in tabs.  
- What shoppers see: a split page (details + price on one side; finishes and extras in tabs).

### Status banner labels

- Currently Active Layout  
- Set By  
- Date  
- Reset to saved layout  

---

## Implementation sequence

1. Lock the phase (done): `.cursor/phase.lock` for `storefront-experience-layout-selector`.
2. Add `storefront-layout-policy.ts` (defaults, load/save, guidance + directive builders, jargon-ban helper).
3. Extend `two-tab-portal.ts` with Catalog sub-tab `layout_preview`.
4. Build `StorefrontLayoutPreview.tsx` (banner, Desktop/Mobile, product switcher, three shells, consequence modal/confirm, set/reset).
5. Wire server actions in ecommerce `actions.ts`; mount panel in `EcommerceCertificationPortal.tsx`.
6. Emit `_ccpatio_storefront_layout` from `woo-pull-feed.ts`.
7. Surface layout + directives in `primeview-handoff-ssot.ts` and Partner handoff UI.
8. Write `tests/storefront-experience-layout-selector.test.ts`.
9. Update `BUILD_PLAN.md` / `PROJECT_STATE.md` / AAR; keep this docs file accurate.
10. Run verification gate; fix until exit 0. Follow `.cursor/rules/aar-detail.mdc` for the AAR.

---

## Acceptance criteria

- [x] Layout Preview tab loads Bravada Club Chair and Daybed with real finishes, fabric families, conditional Dekton, upfront add-on prices, Add To Cart, running total, and Details & Care in all three layouts.
- [x] Desktop and Mobile preview frames both work for all three layouts.
- [x] Interactive simulation works: frame/fabric clicks; Daybed *Fly Table* toggles Dekton requirement live; running price updates immediately.
- [x] Status banner shows Currently Active Layout / Set By / Date; Reset restores saved choice; Set persists globally and survives reload.
- [x] Consequence warning appears before save.
- [x] Internal ids / sync keys are hidden from Mia by default.
- [x] Pull feed emits `_ccpatio_storefront_layout` matching the saved id.
- [x] Partner/PrimeView handoff shows plain-English build directives with **no** banned jargon.
- [x] Live partner path (`/partner/primeview-handoff` → `MasterCatalogClient` / `EcommerceCertificationPortal`) consumes `buildPartnerStorefrontLayoutHandoff` and renders all directive fields (`sectionOrder`, `alwaysVisible`, `movesIntoStepsOrTabs`, `notesForPrimeView`).
- [x] Guided Daybed: toggling Fly Table co-shows Dekton swatches on Step 4 (same step as the add-on), not only on a separate earlier step.
- [x] No schema migration; no mode flips; `/backoffice`, MTO, CDL, and A5 plugin paths are not reopened for unrelated edits.

---

## Verification gate (`a6-verify` — complete)

```bash
npx tsc --noEmit
npx vitest run tests/storefront-experience-layout-selector.test.ts
npm run qa:lifecycle
```

**Vitest must cover at least:**

- Policy default = `stacked` when no row  
- Save/load round-trip for each layout id  
- Pull-feed / meta helper emits `_ccpatio_storefront_layout`  
- Directive / guidance strings contain none of the banned jargon tokens  
- Club Chair + Daybed option parity fixtures (frames, fabric families, Daybed Fly Table → Dekton gate, upfront add-on prices present in all three layout descriptors)

Per workspace Zero-Trust QA: do not declare A6 complete without pasting raw `npm run qa:lifecycle` exit-0 proof in the final AAR.

---

## Forward roadmap after A6

| Phase | ID | Notes |
| --- | --- | --- |
| B1 | PrimeView template normalization | External · launch blocker · binds the layout Mia chose |
| B2 | Catalog card title polish | Post-launch safe |

---

## Reference modules (read before coding)

| Module | Path |
| --- | --- |
| Finish / fabric / Dekton swatches | `src/server/ecommerce/storefront-swatches.ts` |
| Add-on catalog + family assignments | `src/server/ecommerce/storefront-addons.ts` |
| Family keys, section labels, Dekton rules | `src/server/ecommerce/website-families.ts` |
| Finish roster SSOT | `src/server/ecommerce/ecommerce-32-finish-roster.ts` |
| Policy persistence pattern | `src/server/ecommerce/shipping-pickup-policy.ts` |
| Plain-English guidance pattern | `src/server/ecommerce/hub-woo-smart-guidance.ts` |
| Pull feed | `src/server/ecommerce/woo-pull-feed.ts` |
| Partner handoff SSOT | `src/server/ecommerce/primeview-handoff-ssot.ts` |
| Workspace tabs | `src/server/ecommerce/two-tab-portal.ts` |
| Certification portal shell | `src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx` |

**Preview SKU anchors:** `FIN-BRV-CLB-CHA-34X34` (Club Chair) · `FIN-BRV-DAY-72X78` (Daybed).
