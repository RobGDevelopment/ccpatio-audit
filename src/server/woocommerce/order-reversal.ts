/**
 * Wave 3B / Packet 2.2 — post-payment Cancel / Full Refund / Partial `shop_order_refund` matrix.
 *
 *   production NOT_STARTED  -> SAFE_CANCEL: stamp the SO / MOs "DO NOT START", close the fulfill
 *                              claim (COMPENSATED) so nothing re-dispatches, LEDGER_REVERSAL_PENDING
 *                              to dlq_events. No Katana delete executor exists (paid-order rule);
 *                              a human removes the pre-production SO/MOs.
 *   IN_PROGRESS / DONE      -> STOP_WORK_HOLD: prepend "HOLD - CUSTOMER CANCEL/REFUND - STOP WORK: "
 *                              to the SO + affected MOs, SHOP_FLOOR_WIP_HOLD to dlq_events, alert.
 *   partial, no qty change  -> CONCESSION_ONLY: Katana untouched, PARTIAL_REFUND_CONCESSION row.
 *
 * Unknown Katana statuses are treated as IN_PROGRESS (fail toward the hold, never toward a cancel).
 */
import {
  findKatanaSalesOrderByOrderNo,
  katanaFetch,
  listKatanaLinkedMoRecordsForSalesOrder,
  readRowAttribute,
  WOO_LINE_KEY_ATTRIBUTE,
} from "@/lib/katana";
import type { WooReversalKind } from "./order-saga-claim";

export const STOP_WORK_PREFIX = "HOLD - CUSTOMER CANCEL/REFUND - STOP WORK: ";
export const SAFE_CANCEL_PREFIX = "CANCELLED - CUSTOMER CANCEL/REFUND - DO NOT START: ";

export type KatanaMoSnapshot = {
  id: number;
  status: string;
  salesOrderRowId: number | null;
  additionalInfo: string;
};

export type KatanaProductionSnapshot = {
  salesOrderId: number | null;
  salesOrderStatus: string | null;
  salesOrderAdditionalInfo: string;
  /** Katana SO row id -> `woo_line_key` (Woo line item id). */
  rowLineKeys: Record<number, string | null>;
  mos: KatanaMoSnapshot[];
};

export type ProductionState = "NOT_STARTED" | "IN_PROGRESS" | "DONE";

const MO_NOT_STARTED = new Set(["NOT_STARTED"]);
const MO_DONE = new Set(["DONE", "COMPLETED"]);
const SO_UNSHIPPED = new Set(["", "NOT_SHIPPED", "PENDING", "OPEN"]);

export function katanaProductionState(snapshot: KatanaProductionSnapshot): ProductionState {
  if (snapshot.salesOrderId === null) return "NOT_STARTED";
  let anyDone = false;
  for (const mo of snapshot.mos) {
    const status = mo.status.trim().toUpperCase();
    if (MO_NOT_STARTED.has(status)) continue;
    if (MO_DONE.has(status)) {
      anyDone = true;
      continue;
    }
    // IN_PROGRESS / BLOCKED / any unknown status: fail toward the hold.
    return "IN_PROGRESS";
  }
  const soStatus = (snapshot.salesOrderStatus ?? "").trim().toUpperCase();
  if (anyDone || !SO_UNSHIPPED.has(soStatus)) return "DONE";
  return "NOT_STARTED";
}

export type WooReversalPlan =
  | {
      action: "SAFE_CANCEL";
      production: "NOT_STARTED";
      patchSalesOrder: boolean;
      moIds: number[];
      closeFulfillClaim: boolean;
      dlqCode: "LEDGER_REVERSAL_PENDING";
    }
  | {
      action: "STOP_WORK_HOLD";
      production: "IN_PROGRESS" | "DONE";
      patchSalesOrder: true;
      moIds: number[];
      dlqCode: "SHOP_FLOOR_WIP_HOLD";
    }
  | { action: "CONCESSION_ONLY"; dlqCode: "PARTIAL_REFUND_CONCESSION" };

/** MOs hanging off the SO rows of the refunded Woo lines; every MO when the mapping is unknown. */
export function affectedMoIds(
  snapshot: KatanaProductionSnapshot,
  refundedLineItemIds: readonly number[] | null,
): number[] {
  if (!refundedLineItemIds || refundedLineItemIds.length === 0) return snapshot.mos.map((m) => m.id);
  const wanted = new Set(refundedLineItemIds.map(String));
  const rowIds = new Set(
    Object.entries(snapshot.rowLineKeys)
      .filter(([, lineKey]) => lineKey !== null && wanted.has(String(lineKey).split(":")[0]!))
      .map(([rowId]) => Number(rowId)),
  );
  if (rowIds.size === 0) return snapshot.mos.map((m) => m.id);
  return snapshot.mos.filter((m) => m.salesOrderRowId !== null && rowIds.has(m.salesOrderRowId)).map((m) => m.id);
}

/**
 * Pure matrix. `refundedLineItemIds`: Woo line ids whose quantity a partial refund reduced
 * (`[]` = concession only, `null` = unknown, treated as a quantity change).
 */
export function planWooReversal(input: {
  kind: WooReversalKind;
  snapshot: KatanaProductionSnapshot;
  refundedLineItemIds: readonly number[] | null;
}): WooReversalPlan {
  const { kind, snapshot } = input;
  if (kind === "partial_refund" && input.refundedLineItemIds !== null && input.refundedLineItemIds.length === 0) {
    return { action: "CONCESSION_ONLY", dlqCode: "PARTIAL_REFUND_CONCESSION" };
  }
  const scopeLines = kind === "partial_refund" ? input.refundedLineItemIds : null;
  const scopedSnapshot: KatanaProductionSnapshot =
    kind === "partial_refund"
      ? { ...snapshot, mos: snapshot.mos.filter((m) => affectedMoIds(snapshot, scopeLines).includes(m.id)) }
      : snapshot;
  const production = katanaProductionState(scopedSnapshot);
  const moIds = scopedSnapshot.mos.map((m) => m.id);
  if (production === "NOT_STARTED") {
    return {
      action: "SAFE_CANCEL",
      production,
      patchSalesOrder: snapshot.salesOrderId !== null && kind !== "partial_refund",
      moIds,
      closeFulfillClaim: kind !== "partial_refund",
      dlqCode: "LEDGER_REVERSAL_PENDING",
    };
  }
  return {
    action: "STOP_WORK_HOLD",
    production,
    patchSalesOrder: true,
    moIds,
    dlqCode: "SHOP_FLOOR_WIP_HOLD",
  };
}

/** Idempotent: an already-stamped note is returned unchanged. */
export function prependStamp(prefix: string, existing: string | null | undefined): string {
  const current = String(existing ?? "");
  if (current.startsWith(prefix) || current.startsWith(STOP_WORK_PREFIX)) return current;
  return `${prefix}${current}`;
}

/** Woo line ids whose quantity was reduced by the given `shop_order_refund` records. */
export function refundedLineItemIdsFromRefunds(refunds: unknown): number[] {
  if (!Array.isArray(refunds)) return [];
  const ids = new Set<number>();
  for (const refund of refunds) {
    const lines = refund && typeof refund === "object" ? (refund as { line_items?: unknown }).line_items : null;
    if (!Array.isArray(lines)) continue;
    for (const line of lines) {
      if (!line || typeof line !== "object") continue;
      const rec = line as { quantity?: unknown; meta_data?: unknown };
      if (!(Number(rec.quantity) < 0)) continue;
      const meta = Array.isArray(rec.meta_data) ? rec.meta_data : [];
      const original = meta.find(
        (m) => m && typeof m === "object" && (m as { key?: unknown }).key === "_refunded_item_id",
      ) as { value?: unknown } | undefined;
      const id = Number(original?.value);
      if (Number.isInteger(id) && id > 0) ids.add(id);
    }
  }
  return [...ids].sort((a, b) => a - b);
}

export type WooReversalKatanaDeps = {
  snapshot(orderNo: string, wooOrderId: string): Promise<KatanaProductionSnapshot>;
  stampSalesOrder(salesOrderId: number, additionalInfo: string): Promise<void>;
  stampManufacturingOrder(moId: number, additionalInfo: string): Promise<void>;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export const defaultWooReversalKatanaDeps: WooReversalKatanaDeps = {
  async snapshot(orderNo) {
    const so = await findKatanaSalesOrderByOrderNo(orderNo);
    const soId = Number(so?.id);
    if (!so || !Number.isFinite(soId) || soId <= 0) {
      return { salesOrderId: null, salesOrderStatus: null, salesOrderAdditionalInfo: "", rowLineKeys: {}, mos: [] };
    }
    const full = asRecord((await katanaFetch<unknown>(`/sales_orders/${soId}`)).data) ?? so;
    const rowLineKeys: Record<number, string | null> = {};
    const rows = Array.isArray(full.sales_order_rows) ? full.sales_order_rows : [];
    for (const row of rows) {
      const id = Number(asRecord(row)?.id);
      if (Number.isFinite(id) && id > 0) rowLineKeys[id] = readRowAttribute(row, WOO_LINE_KEY_ATTRIBUTE);
    }
    const records = await listKatanaLinkedMoRecordsForSalesOrder(soId);
    return {
      salesOrderId: soId,
      salesOrderStatus: typeof full.status === "string" ? full.status : null,
      salesOrderAdditionalInfo: String(full.additional_info ?? ""),
      rowLineKeys,
      mos: records
        .map((r) => ({
          id: Number(r.id),
          status: String(r.status ?? ""),
          salesOrderRowId: Number.isFinite(Number(r.sales_order_row_id)) ? Number(r.sales_order_row_id) : null,
          additionalInfo: String(r.additional_info ?? ""),
        }))
        .filter((m) => Number.isFinite(m.id) && m.id > 0),
    };
  },
  async stampSalesOrder(salesOrderId, additionalInfo) {
    await katanaFetch(`/sales_orders/${salesOrderId}`, {
      method: "PATCH",
      body: { additional_info: additionalInfo },
    });
  },
  async stampManufacturingOrder(moId, additionalInfo) {
    await katanaFetch(`/manufacturing_orders/${moId}`, {
      method: "PATCH",
      body: { additional_info: additionalInfo },
    });
  },
};
