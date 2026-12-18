# Post-3D Execution Master Blueprint

Status: planning document, untracked draft. Grounded in commit `d8e62b1` on `feat/v1819-storefront-polish-rc1` (2026-12-17).
Precedence: `FINAL_INTEGRATION_ROADMAP.md` is binding where it speaks; `docs/MDM_MASTER_BLUEPRINT.md` governs catalog, PIM, Factory BOM, the GHL factory lane and the commercial document lane. This blueprint plans 27 pull requests (PR-00 to PR-26) and does not override either.
Delta 2026-12-17: Omnichannel Clover office payment for web orders (PR-06 upgrade), per-SKU rolling release gate (PR-11), self-approval and shadow-mode fixes (PR-13), and three new PRs for the Phase 2 product staging hub and 3D intake (PR-24, PR-25, PR-26). Execution order is the Two-Lane Priority Sequence in section 9, not numeric order.

---

## 1. Purpose and scope

The 3D storefront cutover is done: the latest live check reports 0 failures, 52/52 product pages in native swatch mode, and 32/32 texture URLs reachable. The remaining work is to make every money, stock, price, freight and CRM movement:

1. owned by exactly one system of record,
2. idempotent under retry,
3. gated by a `log` / `live` mode flag that defaults to `log`,
4. additive-only at the schema level, and
5. observable through one alerting path.

Out of scope: any change to Katana tenancy (single live tenant, no sandbox), any destructive schema change, and any deletion of a paid order.

---

## 2. System architecture

```
                         +-----------------------------+
   Shoppers ------------>|  WordPress / WooCommerce    |
                         |  (storefront, 3D viewer,    |
                         |   Hub shipping plugin)      |
                         +--------------+--------------+
                                        | order + refund webhooks (Path B)
                                        v
 +-----------+  calls/SMS  +---------------------------------------------+   ledger   +--------------+
 |   GHL     |<----------->|                   HUB (Next.js)             |----------->| QuickBooks   |
 | CRM,      |  workflow   |  - Inngest functions (sagas, crons, DLQ)    |  journal   | Online       |
 | quotes,   |  webhooks   |  - Postgres hub DB (Drizzle, additive only) |  entries,  | (books of    |
 | A2P       |             |  - Back office + embed portal (SuperAdmin)  |  bills     |  record)     |
 +-----------+             |  - Mode flags: log | approve | live         |            +--------------+
                           +---+-------------+---------------+-----------+
          POS receipts         |             |               |  rate / book / track
 +-----------+   sync          |             | MO, PO, stock |
 |  Clover   |---------------->+             v               v
 |  (POS)    |              +----------+   +-----------------------+
 +-----------+              |  Katana  |   | FedEx Freight LTL,    |
                            |  (MRP,   |   | Priority1 fallback,   |
  CAD files ---> converter  |  single  |   | white-glove zones     |
  service (Blender) -->Hub  |  tenant) |   +-----------------------+
                            +----------+
       Alerts: every failed Inngest run -> dlq_events row -> owner email (retried) + hub_notifications row
```

---

## 3. Source-of-truth (SOT) matrix

| Data | System of record | Readers | Writer rule |
|---|---|---|---|
| Product identity, SKU, BOM | Hub (`finished_goods_catalog`, Factory BOM) | Woo, Katana, Clover | Hub only; never JSONB BOM trees |
| Price per material SKU | Hub canonical price (steel and aluminum columns, 1:1 to frame-material SKUs) | Woo variations, Clover items, Katana variants | Multi-stage approval; no direct DB writes |
| Storefront copy and media | Hub (`ecommerce_listings`) | Woo | Hub push only; WP Admin edits are drift |
| Physical stock | Katana | Hub, Woo | Katana; Hub mirrors within 5 minutes |
| Web orders | WooCommerce | Hub (Path B) | Woo; Hub never deletes paid orders |
| Walk-in sales | Clover | Hub | Clover; Hub books one entry per sale, named customer when Clover carries one |
| Web orders paid at the office counter | WooCommerce order + Clover payment | Hub, QBO | Hub books named-customer deposit on Clover Clearing and marks the web order settled via Clover so the online capture never double-posts |
| Quotes, deposits, custom jobs | GHL opportunity + Hub quote row | Hub, Katana | Hub sets quote / order payment status from payment evidence (web, Clover office, GHL) |
| Per-SKU website release state | Hub staging state (`in_progress` -> `ready_for_review` -> `approved_for_website` -> `live_synced`) | Woo | catalog-ops lead signs off; only the owner SuperAdmin or the authorized partner sync lead syncs to live |
| 3D source and normalized model | Hub (`cad_asset_revisions` + normalized outputs) | Storefront viewer, Studio | Hub normalizer only; uniform scale, never per-axis stretch |
| Manufacturing orders | Katana | Hub | Hub creates only through the gated release path |
| Ledger | QuickBooks Online | Hub (read-back) | Hub posts only when the lane mode is `live` |
| Freight quotes and bookings | Carrier API | Hub | Hub stores quote, booking, billed amount |
| Contacts and call logs | GHL | Hub | Hub upserts with idempotency keys |

---

## 4. Core flows

### 4.1 Web order (Path B)
```mermaid
sequenceDiagram
  participant W as WooCommerce
  participant H as Hub webhook route
  participant I as Inngest
  participant Q as QuickBooks
  W->>H: order.created (signed)
  H->>H: verify signature, store raw event, idempotency key = order id + event
  H->>I: emit order event
  I->>I: mode check (log | live)
  I->>Q: deposit / capture journal entry (live only)
  I-->>H: failure -> dlq_events + alert
```

### 4.2 Two-stage custom job
```mermaid
flowchart LR
  A[Quote sent in GHL] --> B[Deposit received]
  B --> C[Quote status deposit_paid]
  C --> D[Material hold or draft Katana PO, no MO]
  D --> E[Delivery scheduled AND paid in full]
  E --> F[Release: Katana MO created once]
  E -. owner SuperAdmin override, audited .-> F
```

### 4.3 Clover payment: three-way classification (PR-06)
```mermaid
flowchart LR
  A[Clover payment] --> B{Reference or match?}
  B -- WOO order ref or matched unpaid web order --> C[Web order paid in office]
  C --> C1[Named QBO customer from the web order]
  C1 --> C2[DR Clover Clearing / CR Customer Deposits]
  C2 --> C3[Web order marked settled via Clover; online capture skips it]
  C3 --> P[Payment evidence to PR-09]
  B -- GHL quote ref --> D[Custom or showroom quote deposit]
  D --> D1[DR Clover Clearing / CR Customer Deposits, named customer]
  D1 --> P
  B -- no ref, finite in-stock SKUs, same day --> E[Cash-and-carry floor sale, one entry per Clover order]
  E --> E1[Named customer when Clover has one, else walk-in customer]
  B -- ambiguous --> F[Triage, never booked as revenue]
```
Revenue for the first two lanes waits for delivery or pickup relief (PR-04). Clover Clearing is never swapped for the online card clearing account.

### 4.3a Phase 2 product release and 3D intake (PR-24, PR-25, PR-26)
```mermaid
flowchart LR
  U1[Drag-and-drop upload in the Hub] --> N[Normalizer: upright, floor, uniform scale]
  U2[Send to Hub from the CAD desktop extension] --> N
  N --> W{Website blockers?}
  W -- red blocker --> X[Stays in_progress; plain-English fix list]
  W -- none; factory notes only --> R[ready_for_review]
  R --> S[catalog-ops lead signs off: approved_for_website]
  S --> L[Owner SuperAdmin or authorized partner sync lead runs Staging -> Live sync]
  L --> Z[live_synced]
```

### 4.4 Vendor bill
```mermaid
flowchart LR
  A[Katana PO received] --> B{Date >= cutover?}
  B -- no --> P[Park: pre-cutover]
  B -- yes --> C{Existing Bill or Purchase for doc number?}
  C -- yes --> Q[Park: collision]
  C -- no --> D[Map supplier to vendor + account]
  D --> E[Post Bill, live mode only]
```

### 4.5 Price change
```mermaid
flowchart LR
  A[Stage 1: catalog-ops proposes or co-approves] --> B[Stage 2: owner SuperAdmin approves]
  B --> C[Canonical price per material SKU]
  C --> D[Woo variation]
  C --> E[Clover item]
  C --> F[Katana variant]
```

### 4.6 Stock
```mermaid
flowchart LR
  A[Katana stock change] --> B[Inventory webhook to Hub]
  B --> C[Hub mirror row]
  C --> D[Woo variation stock, within 5 minutes]
  D --> E{Finite item at 0?}
  E -- yes --> F[Out of stock on storefront]
```

### 4.7 Freight
```mermaid
flowchart LR
  A[Cart rate request] --> B[Rate from registered shipper ZIP]
  B --> C{Carrier answer?}
  C -- no --> D[Cushioned fallback rate]
  C -- yes --> E[Quote stored]
  E --> F[Book LTL, BOL, pickup]
  F --> G[Track]
  G --> H[Billed vs quoted check]
```

---

## 5. Current state at `d8e62b1`

| Area | State |
|---|---|
| 3D storefront | Cutover passing; stand-in models listed in the sentinel module |
| Migrations | Journal ends at 0084; 0085–0089 exist on disk, unregistered |
| CI | Lint script is a no-op; zero-trust workflow runs on every PR |
| Alerts | Owner email sent once; a failed send is never retried; no in-app notification table |
| DLQ | Partner-facing portal exposes list, archive and generic retry (conflicts with governance rule 4) |
| Identity | Super Admin includes IT_Admin and a test login; role "Admin" can edit prices; Path A override trusts GHL role "admin" |
| Vendor bills | Live; collision check covers Bill doc numbers only; no cutover date check |
| Revenue recognition | Shipment recognition posts with no date gate; the deferred account is matched by name alias |
| Clover | Unquoted swipes are ignored and triaged; walk-in sales have no lane |
| Production | No writer sets quote `deposit_paid` or `paid`; one of three MO lanes is gated |
| Pricing | Two price sources (catalog MSRP and listing material prices); ~29 guarded actions and 5 scripts write prices |
| Stock | Woo stock management off; plugin forces in stock; inventory webhooks not registered |
| Freight | Three origin ZIPs in use (85043 carrier shipper, 85040 mileage base, 85260 pickup default) |
| GHL | Ingress accepts shared-secret signature or bearer token only; contact upsert has no idempotency key |
| CAD | Converter has no container definition and defaults to a local address |
| Phase 2 staging | Portal view defaults to the Phase 1 cohort; "Clear All" resets back to Phase 1 instead of clearing; a Phase 2 view silently pushes the Phase 1 cohort; no per-SKU staging state or contributor roles |
| 3D Studio | Material-slot buttons have no action; lighting toggle changes a label only (viewer ignores it); "Next Unreviewed" jumps to the first item instead of advancing; uploads are not normalized for orientation or floor |
| CAD desktop intake | Signed webhook accepts an export into quarantined intake; no mode flag, no link to a SKU revision, no normalization or Studio hand-off |
| Clover web orders | A web order paid at the office counter has no lane; it would either be ignored or risk a second posting when the online capture runs |

---

## 6. Locked owner decisions

1. **PR-00 baseline:** local `main` is aligned to `origin/main`, then the three branch commits land on `main`. Compiled Python caches are untracked. Local binary assets are excluded through the repository's local exclude file. Retiring leaked credentials is a hard human gate.
2. **PR-02 DLQ:** the partner-facing portal loses generic retry and bulk archive. DLQ status is read-only and visible to owner SuperAdmin accounts only. Governance rule 4 is amended to say so.
3. **PR-08/10/13 identity:** one shared `isSuperAdmin` check covers owner SuperAdmin accounts only. The test login moves behind a test-only flag, and IT_Admin, role "Admin" and GHL "admin" no longer elevate. The catalog-ops lead becomes Stage-1 Price Proposer / Co-Approver, not a full Super Admin. Every price-writing action goes through multi-stage approval, and direct-DB price scripts are retired or gated.
4. **PR-12 pricing:** no flattening into one MSRP. Steel and aluminum prices map 1:1 to frame-material SKUs across listings and catalog. Woo variations, Clover and Katana variants share one canonical price per material SKU.
5. **PR-17 origin:** `FEDEX_REGISTERED_SHIPPER_ZIP` (stays 85043 until the carrier updates the billing profile) is separate from `PHYSICAL_DISPATCH_ORIGIN_ZIP`. That ZIP is unified after previewing the white-glove mileage deltas against 85040, and the stale 85260 defaults are retired.
6. **PR-21 calls:** call logging uses GHL Workflow Webhooks through the existing ingress verifier. Each call or message carries a deterministic idempotency key, and PR-20 adds contact-upsert idempotency. No marketplace signature-rotation work ahead of the 2026-12-21 key rotation.
7. **PR-06/09 omnichannel Clover:** a Clover payment is classified three ways. (a) A web order paid at the office counter (web order reference or a matched unpaid / on-hold web order) books against the named QBO customer from that order, debits Clover Clearing, credits Customer Deposits, marks the web order settled via Clover so the online capture never double-posts, and feeds payment evidence to PR-09. (b) A custom or showroom quote keeps the named-customer deposit lane. (c) A true cash-and-carry floor sale books one entry per Clover order with the named customer when Clover carries one, else the walk-in customer. Anything ambiguous is triaged and never booked as revenue.
8. **PR-11/13/24/25/26 Phase 2 release and Smart 3D Studio:** website sync is gated per SKU. A Phase 2 product reaches the live storefront only after the catalog-ops lead marks it `approved_for_website`, and only an authenticated Hub session of the owner SuperAdmin or the authorized partner sync lead may then run the Staging -> Live sync (never a check-in token, never any other partner or staff account). Catalog/CAD contributors edit copy, dimensions, swatches, add-ons and 3D for unapproved SKUs only. The owner may self-approve a price only with a recorded reason. Uploaded 3D is normalized (upright, on the floor, uniform scale only) and checked with plain-English red website blockers and yellow factory notes.

---

## 7. Risk and conflict register

| # | Risk / conflict | Impact | Mitigation | PR |
|---|---|---|---|---|
| R1 | Local `main` carries an old trailer commit | A wrong push rewrites history | Align local ref to the remote, never push the old ref | 00 |
| R2 | Untracked assets and compiled caches break the QC file count and lock writer | Every later PR fails pre-flight | Local exclude entries; untrack caches | 00 |
| R3 | Registering 0085–0089 makes the migrator run them, including data updates | Unplanned live data change | Repo-only journal change; live migration table reconciled in a separate approved step | 01 |
| R4 | Generic DLQ retry from a partner-facing surface | Blind replay of ledger events | Remove the mutations; read-only SuperAdmin view | 02 |
| R5 | Vendor-bill lane live with doc-number-only collision check | Double bills against manual Purchases | Bill + Purchase check; pre-cutover park | 03 |
| R6 | Deposit relief may hit Unearned or Deferred Revenue instead of Customer Deposits | Misstated liabilities | Fail closed unless the account equals the configured deposit account and date is on or after 2027-01-01 | 04 |
| R7 | Preflight label for raw-materials account is wrong | Operator confusion | Fix label; checks stay read-only | 05 |
| R8 | Walk-in sales cannot be posted (quote reference required) | Revenue gap | Additive CHECK widening; one entry per sale; unquoted custom deposit never revenue | 06 |
| R9 | Woo refunds have no idempotency and restock by default | Duplicate refunds, phantom stock | Staff approval, `api_restock: false`, reason marker, re-list before retry | 08 |
| R10 | Paid-in-full gate can never pass; two MO lanes ungated | Production before payment | Quote status writer; all lanes through one gate | 09, 10 |
| R11 | Super Admin scope too wide | Privilege escalation on prices and overrides | One shared owner-only check | 08, 10, 13 |
| R12 | Log-mode publishes recorded as success | Products skipped at go-live | Distinct `dry_run` status; one-time approved repair | 11 |
| R13 | Many price writers | Price drift between channels | One approval path; scripts retired | 12, 13 |
| R14 | No stock reaches the website | Overselling finite items | Katana inventory webhooks (approved registration), stop at zero | 16 |
| R15 | Three origin ZIPs | Wrong rates, carrier address mismatch | Split registered-shipper vs dispatch origin | 17 |
| R16 | Carrier booking endpoints unproven | Booking failures | Sandbox proof before `live` | 18, 19 |
| R17 | GHL signature key rotation 2026-12-21 | Webhook outage if marketplace path chosen | Workflow webhooks with shared secret | 21 |
| R18 | CAD converter not deployable | CAD-to-Katana stalls | Container + hosted URL + secret | 22 |
| R19 | Katana is single-tenant live | Any test write is real | Draft-only writes, dry-run first, owner approval | 09, 16 |
| R20 | Web order paid at the office is posted twice (Clover lane + online capture) or booked to the wrong clearing account | Double revenue, wrong clearing balance | Settled-via-Clover marker checked by the online capture; Clover Clearing only; one entry per reference | 06 |
| R21 | Migration numbers collide because lanes run out of numeric order | Journal conflict, failed migrate | Dynamic numbering at pre-flight from the journal | all with SQL |
| R22 | A hidden view scope or an unauthorized account pushes an unapproved product live | Wrong products on the live storefront | Per-SKU `approved_for_website` gate; owner SuperAdmin or authorized partner sync lead only; explicit per-SKU selection | 11, 24 |
| R23 | Owner is deadlocked when they are also the proposer, or prices freeze in log mode | Launch blocked | Audited owner self-approval with a reason; log mode shadows proposals and keeps today's edits | 13 |
| R24 | Normalizer distorts a model (per-axis stretch) or a sideways mesh reaches review | Wrong product geometry on the storefront | Uniform scale only; red blockers stop `ready_for_review` | 25 |
| R25 | Desktop extension posts unsigned or to the wrong SKU | Junk revisions, wrong product updated | Signed requests, SKU confirmation, log mode default, staging revision only | 26 |

---

## 8. PR table

| PR | Track | Goal | Depends on |
|---|---|---|---|
| 00 | A | Mainline baseline and hygiene | credentials retired (human) |
| 01 | A | Journal 0085–0089 (repo only), real lint, CI test parity | 00 |
| 02 | A | Alert retry + in-app notifications; DLQ read-only SuperAdmin | 01 |
| 03 | A | Vendor-bill collision + pre-cutover block + supplier map | 02 |
| 04 | A | Deposit relief on Customer Deposits, Jan 1 gate | 03 |
| 05 | A | Receipt-date routing to raw-materials asset | 04 |
| 06 | A | Clover three-way classification: web order paid in office, quote deposit, cash-and-carry floor sale | 05 |
| 07 | A | Clover daily catch-up + 7-day totals | 06 |
| 08 | A | Staff-approved web cancellation and refund; shared `isSuperAdmin` | 02, 04 |
| 09 | B | Deposit leads to hold or draft PO (no MO); Clover office payments on web orders and quotes count as payment evidence | 06, 08 |
| 10 | B | Delivery + paid in full releases MO; owner override | 09 |
| 11 | C | Channel switches + log-mode status fix + per-SKU rolling release gate | 01 |
| 12 | C | Canonical price per material SKU | 11 |
| 13 | C | Multi-stage price approval; audited owner self-approval; log mode shadows | 12, 10 |
| 14 | C | Scheduled sales in Phoenix time | 13 |
| 15 | C | WP Admin drift alert, then restore | 12, 02 |
| 16 | C | Finite stock stops at zero; Katana to Woo in 5 minutes | 12; physical count |
| 17 | D | Split origin ZIPs + cushioned fallback | 01 |
| 18 | D | LTL booking, BOL, pickup | 17; sandbox |
| 19 | D | Tracking + billed vs quoted | 18 |
| 20 | D | GHL writer rules, contact-upsert idempotency, A2P gate | 01 |
| 21 | D | Call logging via workflow webhooks | 20 |
| 22 | D | Hosted CAD converter | 01; hosting choice |
| 23 | D | Stand-in model replacement template | 22 |
| 24 | E | Phase 2 staging workflow, filter unhide, contributor roles, per-SKU staging state | 11 |
| 25 | E | Smart 3D upload normalizer, two-tier upload warnings, working Studio controls | 24 |
| 26 | E | CAD desktop "Send to CC Patio Hub" extension + signed intake | 25 |

```mermaid
flowchart LR
  P00-->P01-->P02-->P03-->P04-->P05-->P06-->P07
  P02-->P08
  P04-->P08
  P06-->P09
  P08-->P09-->P10
  P01-->P11-->P12-->P13-->P14
  P10-->P13
  P12-->P15
  P02-->P15
  P12-->P16
  P01-->P17-->P18-->P19
  P01-->P20-->P21
  P01-->P22-->P23
  P11-->P24-->P25-->P26
  P24-->P13
```

---

## 9. Two-Lane Priority Sequence and the January critical paths

Execution order is by priority lane, not by PR number. `PR-00` and `PR-01` come first, in that order. After that, two lanes run in parallel.

| Order | Lane | PRs (in order) | Target |
|---|---|---|---|
| 0 | Foundation | PR-00 -> PR-01 | Before either lane |
| 1 | **Priority Lane 1: live web commerce + office Clover money flow, QBO and Katana** | PR-02 -> PR-03 -> PR-04 -> PR-05 -> PR-06 (upgraded) -> PR-07 -> PR-08, then PR-09 -> PR-10 -> PR-11 -> PR-12 -> PR-16 | PR-02 to PR-05 merged and in `log` by 2026-12-31; PR-04's date gate opens 2027-01-01 |
| 2 | **Priority Lane 2: Phase 2 product staging hub and 3D intake** (parallel after PR-01) | PR-11 -> PR-12 -> PR-24 -> PR-25 -> PR-26 -> PR-13 | Rolling Phase 2 staging from 2027-01-07 |
| 3 | Deferred wave (mid-January, after Lanes 1 and 2) | PR-14, PR-15, PR-17 to PR-23 | After both lanes are merged |

- PR-11 and PR-12 sit on both lanes. Whichever lane reaches them first lands them once; the other lane consumes the merged result.
- Lane 2 needs PR-11's per-SKU release gate before PR-24, and PR-24's staging state before PR-13 closes the price lane.
- PR-21 is deferred; GHL workflow webhooks are unaffected by the 2026-12-21 key rotation.
- Because lanes run out of numeric order, every PR that adds a migration takes the next free number from the migration journal at pre-flight (dynamic numbering). Numbers shown in the PR plans are provisional.

Track letters in section 8 (A ledger, B production, C pricing and stock, D freight / GHL / CAD, E Phase 2 staging and 3D intake) describe domain, not order.

Critical paths: Lane 1 `PR-00 -> PR-01 -> PR-02 -> PR-03 -> PR-04 -> PR-05 -> PR-06 -> PR-08`; Lane 2 `PR-01 -> PR-11 -> PR-12 -> PR-24 -> PR-25` for the 2027-01-07 Phase 2 staging start.

Fallback: if accountant sign-offs for PR-04/PR-05 or the tax rule for PR-06 are not in hand by 2026-12-30, those lanes stay in `log` and the go-live date moves to **2027-02-01**. The "do not mark delivered" operating rule stays in force until PR-04 is live.

---

## 10. Go / no-go matrix

| Gate | Evidence required | Owner | Blocks |
|---|---|---|---|
| Credentials retired | Owner confirms both leaked credentials revoked | Owner | PR-00 |
| Live migration table reviewed | Read-only listing of the migrator table compared with the journal | Owner | Reconciling 0085–0089 on live |
| Deposit account confirmed | Accountant confirms Customer Deposits id in live QBO | Accountant | PR-04 `live` |
| Opening entry for raw materials | Accountant posts the opening entry | Accountant | PR-05 `live` |
| Walk-in tax rule | Accountant tax treatment in writing | Accountant | PR-06 `live` |
| Office payment on web orders | Accountant confirms Clover Clearing and Customer Deposits treatment for web orders paid at the counter | Accountant | PR-06 web-order lane `live` |
| Per-SKU website sign-off | catalog-ops lead marks each Phase 2 SKU `approved_for_website` | Catalog-ops | PR-24 Staging -> Live sync per SKU |
| Contributor accounts named | Owner lists the catalog/CAD contributor accounts and their role | Owner | PR-24 role grants |
| Desktop extension signing secret | Owner provisions the intake signing secret on the workstation | Owner | PR-26 `live` |
| Supplier map approved | Owner approves all supplier-to-vendor rows | Owner | PR-03 `live` |
| Price differences reviewed | Owner reviews the canonical-price diff report | Owner | PR-12 cutover |
| Physical count done | Count reconciled in Katana | Ops | PR-16 `live` |
| Shipper ZIP confirmed | Carrier confirms billing profile | Owner | PR-17 dispatch-origin change |
| Carrier sandbox proven | Book, pickup and track succeed in sandbox | Engineering | PR-18/19 `live` |
| A2P registration green | GHL shows approved campaign | Owner | PR-20 outbound SMS |
| Converter hosting chosen | Host, URL and secret provisioned | Owner | PR-22 `live` |
| Stand-in replacement | Catalog-ops lead signs off each model | Catalog-ops | PR-23 per model |

---

## 11. Operating rules

1. Every new lane ships behind a mode flag that defaults to `log`. `live` is an explicit owner action.
2. Schema changes are additive only (new tables, new nullable columns, CHECK widening by DROP+ADD CONSTRAINT). Never DROP TABLE or COLUMN, TRUNCATE, DELETE FROM, change column types or rename.
3. Never run schema push against live. Never run schema generation (snapshots stop at 0060).
4. A ledger failure is retried, not rolled back. A paid order is never deleted.
5. Every Inngest function failure lands in `dlq_events` and alerts the owner. The alert send is itself retried.
6. Katana writes are draft-first and owner-approved; there is no sandbox.
7. External API details that were not proven in a sandbox are labelled UNVERIFIED EXTERNAL until proven.
8. Commits are authored by the repository owner identity with zero trailers.
9. Migration numbers are assigned at pre-flight: each PR reads the migration journal and takes the next sequential number and index, because PRs land in lane order rather than numeric order.

### Rollback switches

| PR | Switch | Effect when set to off or log |
|---|---|---|
| 02 | `ALERT_RETRY_MODE=log` | Alerts recorded, not resent |
| 03 | `QBO_BILL_LANE_MODE=log` | Bills parked, not posted |
| 04 | `DEPOSIT_RELIEF_MODE=log` | Relief entries built, not posted |
| 05 | `RAW_MATERIALS_ROUTING_MODE=log` | Legacy account kept |
| 06 | `CLOVER_WALKIN_MODE=log` | All three Clover lanes (web order in office, quote deposit, floor sale) built and classified, not posted |
| 07 | `CLOVER_CATCHUP_MODE=log` | Catch-up reports only |
| 08 | `WOO_REFUND_APPROVAL_MODE=log` | Refund requests recorded, not sent |
| 09 | `DEPOSIT_HOLD_MODE=log` | No hold or PO created |
| 10 | `MO_RELEASE_MODE=log` | Release decision logged only |
| 11 | `WOO_PUBLISH_MODE`, `CLOVER_PUBLISH_MODE`, `KATANA_PUBLISH_MODE` | Per-channel publish off; the per-SKU release gate stays enforced in every mode |
| 12 | `CANONICAL_PRICE_MODE=log` | Diff report only |
| 13 | `PRICE_APPROVAL_MODE=log` | Proposals shadow-logged; existing catalog-ops and owner edits keep working. Direct writes are blocked only in `live` |
| 14 | `SCHEDULED_SALES_MODE=log` | Schedules stored, not pushed |
| 15 | `WP_DRIFT_RESTORE_MODE=log` | Alert only |
| 16 | `STOCK_SYNC_MODE=log` | Mirror only, no Woo stock writes |
| 17 | `FREIGHT_ORIGIN_MODE=log` | Old origins kept; delta logged |
| 18 | `FEDEX_BOOKING_MODE=log` | Booking payload built, not sent |
| 19 | `FREIGHT_TRACKING_MODE=log` | Tracking polled, no alerts |
| 20 | `GHL_WRITE_MODE=log` | Upserts logged |
| 21 | `GHL_CALL_LOG_MODE=log` | Calls stored, not mirrored |
| 22 | `CAD_CONVERT_MODE=log` | Jobs queued, not dispatched |
| 23 | per-model approval row | Stand-in stays |
| 24 | `PRODUCT_STAGING_MODE=log` | Staging transitions recorded and shown; the live-sync gate is still enforced |
| 25 | `CAD_NORMALIZE_MODE=log` | Normalization report and warnings computed; normalized files not written over the revision |
| 26 | `SKETCHUP_INTAKE_MODE=log` | Signed exports accepted into quarantined intake only; no revision, no normalization |

---

## 12. Process controls

- Each PR runs a local loop: phase lock, implement, tests plus type-check, the local QC script, then a single owner-authored commit with zero trailers.
- Packets for each PR live outside version control. This document describes them and does not name local tooling paths.
- Any change seen during a session that the session did not make (new commits, modified tracked files) is reported as concurrent work, with timestamps, before continuing.
