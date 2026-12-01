# Environment Badges, Pre-Flight & Sync Target Lock

**Audience:** GHL / Hub operators  
**Phase:** `env-guardrails-preflight-rollback`  
**Goal:** Never push Staging work to Production by accident; never flip ledger modes from the UI.

---

## Environment badge (every embed view)

The dark strip at the top of every embed page shows:

| Chip | Meaning |
| --- | --- |
| **Hub · …** | Runtime (`production` / `preview` / `development`) |
| **Woo · Staging \| Production** | Connected WooCommerce host class + hostname |
| **DOWNSTREAM_MUTATIONS=…** | Master outbound gate (`false` = fail-closed) |
| **WOO / QBO / CLOVER · log\|live** | Lane ledger modes (unset → `log`) |

These chips are **read-only**. The portal never flips `DOWNSTREAM_MUTATIONS` or `*_LEDGER_MODE`.

---

## Staging vs Production host

| Host pattern | Class |
| --- | --- |
| `*.primeview.com`, `ccpatiodev*`, `*staging*`, localhost | **Staging** |
| `ccpatio.com` / `*.ccpatio.com` (not `hub.ccpatio.com`) | **Production** |

The badge host must match the destination you select before a live catalog push.

---

## Pre-flight modal (required)

Before **bulk sync**, **staging / certified catalog push**, or **live order replay**, Hub shows a pre-flight summary:

1. Affected count  
2. Sample SKUs or order IDs  
3. Destinations  
4. Idempotency: *Retries will not create duplicates*  
5. Rollback clarity: *Ledger failures retry; paid orders are never deleted*

Nothing is written until you click **Confirm**.

### Production typed confirmation

When the destination is **Production**, type exactly `Production` in the confirm box. Staging does not require typing.

### Target lock hard-stop

If the badge host is Staging but you selected Production (or the reverse), the push is blocked with a plain-English error. Fix the connected Woo store or the destination select — do not bypass.

---

## Plain-English errors

Quarantine, replay, and sync failures show operator messages only. Raw SQL, Zod dumps, and stack traces stay in server logs.

---

## Catalog ↔ order isolation

- Catalog / staging push lives under **Sync & Health** (and family sync after pre-flight).  
- Order replay lives under System Health / Quarantine — not inside product edit drawers.  
- Paid orders are never deleted when a ledger step fails; the saga retries.

---

## Operator checklist

1. Read the env badge — confirm Hub + Woo host + ledger modes.  
2. Open Sync & Health only when you intend system tools.  
3. Run Store Readiness Audit before the first push of the day.  
4. Confirm pre-flight counts and sample IDs.  
5. For Production, type `Production`, then Confirm.  
6. If replay fails, fix the SKU mapping and replay again (idempotent).
