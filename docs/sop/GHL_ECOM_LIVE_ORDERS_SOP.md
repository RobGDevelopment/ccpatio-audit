# SOP — GHL E-Commerce Live Orders (Hybrid Pipeline + Hub Iframe)

**Audience:** Sales managers (Mia / Kian), CSR ops, Hub admins  
**Surfaces:** GHL **E-Commerce Orders** pipeline · Hub `/embed/orders` · Path B Woo paid ingress  
**Mode flags:** `GHL_ECOM_SYNC_MODE=log|live` (fail-closed to `log`); recognition follows `WOO_LEDGER_MODE` / `QBO_LEDGER_MODE`  
**Binding plan:** `GHL_ECOMMERCE_LIVE_ORDERS_BUILD_PLAN.md`

---

## 1. Create the E-Commerce Orders pipeline (GHL)

Create a **dedicated** pipeline. Do **not** reuse Produce Factory Order / showroom quote pipelines.

| Hub stage (`ecommerce_stage`) | GHL stage name (suggested) | Env var |
|---|---|---|
| `order_paid` | Order Paid | `GHL_ECOM_STAGE_ID_ORDER_PAID` |
| `queued_factory` | Queued Factory | `GHL_ECOM_STAGE_ID_QUEUED_FACTORY` |
| `in_production` | In Production | `GHL_ECOM_STAGE_ID_IN_PRODUCTION` |
| `qc_ready` | QC & Ready | `GHL_ECOM_STAGE_ID_QC_READY` |
| `dispatched` | Dispatched | `GHL_ECOM_STAGE_ID_DISPATCHED` |
| `delivered` | Delivered | `GHL_ECOM_STAGE_ID_DELIVERED` |

**Echo-loop rule:** every `GHL_ECOM_STAGE_ID_*` value must be pairwise unique and **disjoint** from `GHL_FACTORY_STAGE_IDS`, `GHL_WON_STAGE_IDS`, and `GHL_STAGE_ID_*`.

Set `GHL_ECOM_PIPELINE_ID` to this pipeline’s id.

### Custom fields (Contact and/or Opportunity)

| Purpose | Env var |
|---|---|
| Last Woo order number | `GHL_ECOM_CF_LAST_ORDER_NUMBER` |
| Build / stage label | `GHL_ECOM_CF_BUILD_STAGE` |
| Ship / pickup window | `GHL_ECOM_CF_SHIP_WINDOW` |
| Hub deep link | `GHL_ECOM_CF_HUB_DEEP_LINK` |
| Latest status message (workflow) | `GHL_ECOM_CF_STATUS_MESSAGE` |

Deep-link formula written by Hub:

`https://hub.ccpatio.com/embed/orders?contactId={{contact.id}}`

(With embed key + actor — see §2.)

### Tags (append-only)

| Tag | When |
|---|---|
| `E-Commerce` | Every online checkout |
| Fulfillment mode label | Scottsdale Pickup / Solana Beach Pickup / FedEx LTL / Factory Delivery |
| `Repeat Buyer` | Prior orders/opportunities exist |
| `Online Checkout Completed` | Open showroom Opportunity present (nurture suppression — **do not** close/move that Opportunity) |
| `Needs Attention` | SLA breach (`now > promised_by` and stage &lt; delivered) |

**CRM ownership:** never overwrite Contact `assignedTo`, original `source`, or showroom/trade tags.

---

## 2. Sidebar / Custom Menu iframe (`/embed/orders`)

### Menu URL

```
https://hub.ccpatio.com/embed/orders?embedKey=<GHL_EMBED_SECRET>&ghlUserId={{user.id}}&ghlUserEmail={{user.email}}&contactId={{contact.id}}&opportunityId={{opportunity.id}}
```

Optional filters: `&wooOrderId=12345`

Auth matches Order Desk / showroom embeds (`GHL_EMBED_SECRET` + `ccpatio-embed-auth` cookie). CSP `frame-ancestors` allows `*.gohighlevel.com`.

### Routes implemented

| Method | Path | Role |
|---|---|---|
| GET | `/embed/orders` | Iframe shell (list + cockpit) |
| GET | `/api/embed/orders` | Instant search / detail lookup |
| POST | `/api/embed/orders/fulfillment` | Mark Picked Up · carrier flip · Mark Dispatched |
| POST | `/api/embed/orders/status-message` | Send Status SMS/Email via GHL |

---

## 3. Ledger pipeline visibility (Phase E)

Every Live Orders detail (and Order Desk when a paid Woo mirror exists) shows an **Order · Ledger pipeline** strip:

| Lane | Plain-English examples |
|---|---|
| WooCommerce | Paid order mirrored · Held in quarantine |
| Hub ledger | In progress · Completed · Staged for QuickBooks (`ledger_staged_for_qbo`) · Failed — requires manual intervention (`SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION`) |
| Katana | SO / MO refs · Waiting for sales order |
| QuickBooks Online | Dry-run / log · Staged for QBO · Ledger leg completed (CC Patio Scottsdale LLC) |

**Retry badge:** `Retry → live QBO` only when `canPostToQbo` is true; otherwise `Retry → dry-run / log`. Quarantine replay and DLQ retry stay on **Sync & Health** with Phase B pre-flight. Paid orders are never deleted. There is no `/api/admin/redrive`.

`GHL_ECOM_SYNC_MODE` remains distinct from `WOO_LEDGER_MODE` / Path A.

See also: `docs/sop/FAILED_SYNC_PLAYBOOK.md`, `docs/sop/TEST_ORDER_PLAYBOOK.md`.

---

## 4. CSR operating procedure

### Daily scan

1. Open the E-Commerce Orders pipeline board **or** the Live Orders iframe.
2. Triage `Needs Attention` first (and list badges: Quarantine / Saga failed / Staged for QBO).
3. Read the ledger strip, then open the cockpit for finish / VIP / Trade / swatch checks (no Katana login).

### Mark Picked Up (showroom)

1. Confirm stage is ready (typically QC Ready).
2. Click **Mark Picked Up** → confirm dialog (actor `ghlUserId` / `ghlUserEmail` audited).
3. **Scottsdale:** ASC 606 recognition JE (gated by ledger modes) + stage → `delivered`.
4. **Solana Beach:** mirror + GHL → `delivered` only. Arizona QBO is **skipped** (`solana_beach_separate_books` / `SOLANA_BEACH_EXCLUDED`).

### Pre-dispatch Factory Delivery Team flip

1. Only while stage is before `dispatched`.
2. **Switch to Factory Delivery Team** (or back to FedEx LTL).
3. Customer shipping cents are preserved.
4. On later recognition, Factory Delivery posts to QBO income account **AcctNum `321`** (*Factory Delivery Team Income*) with Class **`826665`** (Hub resolves AccountRef / ClassRef by name via Arizona GAAP config — never hardcode ids in app logic).

### Ship / dispatch recognition

1. FedEx LTL tender or Factory Delivery completion → **Mark Dispatched**.
2. Recognition is idempotent (`DocNumber = ASC606-WOO-{id}`).
3. GHL errors after a successful JE **must not** roll back Woo or QBO — retry the stage push.

### Send Status SMS/Email via GHL

1. Click **Send Status SMS/Email via GHL** (requires mirrored `ghl_contact_id`).
2. Hub composes stage + fulfillment + tracking.
3. Prefers GHL Conversations when conversation/channel is scoped; otherwise Contact note + `GHL_ECOM_CF_STATUS_MESSAGE`.
4. Hub **never** owns Twilio.
5. `GHL_ECOM_SYNC_MODE=log` dry-runs with zero mutating GHL calls.

---

## 5. Automations (stage change)

Suggested GHL workflows (location-owned SMS/email — not Hub Twilio):

| Trigger | Action |
|---|---|
| Stage → In Production | Optional “we started building” message |
| Stage → Dispatched | Tracking / window message |
| Stage → Delivered | Thank-you / review ask |
| Tag `Online Checkout Completed` | Pause showroom quote nurture drip |

---

## 6. Sales-manager report definition

**Source of truth for e-commerce pipeline cards:** GHL Opportunities in `GHL_ECOM_PIPELINE_ID` only.

| Metric | Definition |
|---|---|
| Open e-com orders | Opportunities not in Delivered |
| Needs Attention count | Tag `Needs Attention` or Hub `needs_attention_at` |
| Fulfillment mix | Tag / custom field by mode (pickup vs FedEx vs Factory Delivery) |
| Solana visibility | Included in Hub iframe; **excluded** from Arizona QBO books |
| Conversion from showroom | Contacts with tag `Online Checkout Completed` while a showroom Opportunity remains open |

Do **not** merge these Opportunities into the factory reverse-sync pipeline for reporting.

---

## 7. Env checklist (no secrets)

See `.env.example` section **GHL E-Commerce Live Orders**. Required for live CRM sync:

- `GHL_ECOM_SYNC_MODE=log` until cutover
- `GHL_ECOM_PIPELINE_ID`
- `GHL_ECOM_STAGE_ID_*` (all six)
- Custom field ids as available
- `GHL_EMBED_SECRET` (iframe)
- Ledger: `WOO_LEDGER_MODE` / `QBO_LEDGER_MODE` for ASC 606 posts

---

## 8. Explicit non-goals

- No Katana staff UI links in the iframe
- No merge into Produce Factory Order / Path A intake
- No `/api/admin/redrive` (DLQ is acknowledge / idempotent Inngest retry only in Sync & Health)
- No auto-Approve of CAD catalog products
- Never delete a paid Woo order; ledger failures retry
- Never flip `DOWNSTREAM_MUTATIONS` or `*_LEDGER_MODE` from the UI
