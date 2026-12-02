# Ops Workspace Views (Portal Nav Hierarchy)

**Audience:** GHL / Hub operators  
**Goal:** Day-to-day work stays in the right place so catalog edits never collide with order or sync tools.

---

## Hierarchy

1. **Top bar** — primary workspace selector (Catalog · 3D & Studio · Orders & Fulfillment · Sync & Health).
2. **Second row** — contextual sub-tabs for the active workspace only. Clicking a sub-tab never changes the top workspace.

| Top workspace | Sub-tabs | Use it for | Do **not** use it for |
| --- | --- | --- | --- |
| **Catalog** | Products · Finishes & Add-Ons · Needs Review | Product curation, finishes, variation add/remove | Staging push, DLQ retry, shipping testers |
| **3D & Studio** | Upload Studio · Swatch Queue | Step 1 upload-type selector (Swatch / New Product / New Add-On / 3D Model), CAD dual approval, swatch crop certify | Editing order fulfillment or QBO |
| **Orders & Fulfillment** | *(none — dedicated shell)* | Opening **Live Orders** or **Order Desk** only | Changing products, prices, or swatches |
| **Sync & Health** (System Tools) | WooCommerce Sync · Stack & Ledger Health | Woo probe, pre-flight readiness (store/webhook/QBO/Katana + mode badges), connection/SSOT check, tagged `TEST-SMOKE` dry-run, staging push, DLQ, stack lamps, GAAP seed | Daily product curation |

---

## 3D & Studio — Step 1

1. Open **3D & Studio → Upload Studio**.
2. Pick the item type: **Swatch · New Product · New Add-On · 3D Model**.
3. Only the matching steps appear. Use **Guide** for a short visual modal (no inline How-to-Add cards).
4. **Swatch Queue** pre-selects Swatch for mid-crop operators.
5. Photos / Media folds into Swatch (finish tiles) and New Product (gallery / dims) — there is no fifth Step 1 card.

Clicking a sub-tab never changes the top workspace.

---

## Empty screens — what they mean

- **“No products match these filters”** → a filter or search is on. Click **Clear All Filters**.
- **“No storefront products loaded yet”** → nothing has synced into this view. Click **Open Sync & Health**.
- **Live Orders empty with a search** → clear search / URL filters.
- **Live Orders empty with no search** → orders may not have synced yet — check Sync & Health.

---

## Preview 3D / AR

On any product with a `.glb`, use **Preview 3D / AR** (grid cell, 3D Media drawer, or Product Media stage). It opens `/viewer/3d/[sku]` in a new tab.

---

## Catalog ↔ orders isolation

Orders & Fulfillment is navigation only. Catalog mutation drawers and catalog/sync sub-tabs do not appear there. Keep order replays and staging pushes inside **Sync & Health**.
