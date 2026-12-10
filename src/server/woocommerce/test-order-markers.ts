/**
 * Launch prep — test-order marker recognition for Woo ingress + operator audit.
 *
 * Detection is additive: never skips HMAC validation or SKU/floor resolution.
 * Audit writes are idempotent per Woo order id so rapid order.created /
 * order.updated / redeliveries do not flood or corrupt portal_audit_log.
 */
import { and, eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { portal_audit_log } from "@/server/db/schema";
import { writePortalAuditEntry } from "@/server/ecommerce/portal-audit-log";
import type { WooOrderWebhook } from "@/server/woocommerce/ingress.schema";

export const WOO_TEST_ORDER_AUDIT_ACTION = "woo_test_order_detected" as const;
export const WOO_TEST_ORDER_ENTITY_TYPE = "woo_order" as const;
export const WOO_TEST_ORDER_EVENT_FIELD = "_ccpatio_test_order" as const;

export const TEST_ORDER_BADGE_LABEL = "TEST ORDER — DO NOT BUILD";
export const CANARY_WRITE_THROUGH_SKU = "FIN-TST-CANARY-01" as const;
export const CANARY_FULL_WRITE_THROUGH_META_KEY =
  "_ccpatio_canary_full_write_through" as const;

/** Explicit markers operators put on cart / notes / customer fields. */
export const TEST_ORDER_MARKER_PATTERNS: ReadonlyArray<{
  id: string;
  label: string;
  pattern: RegExp;
}> = [
  {
    id: "test_smoke",
    label: "TEST-SMOKE",
    pattern: /\bTEST-SMOKE(?:-[\w-]+)?\b/i,
  },
  {
    id: "test_order_do_not_build",
    label: "TEST ORDER - DO NOT BUILD",
    pattern: /\bTEST\s+ORDER\s*[-–—:]?\s*DO[\s_-]+NOT[\s_-]+BUILD\b/i,
  },
  {
    id: "do_not_build",
    label: "DO NOT BUILD",
    // Hyphen / underscore / space: matches CANARY-TEST-DO-NOT-BUILD SKU cleanly.
    pattern: /\bDO[\s_-]+NOT[\s_-]+BUILD\b/i,
  },
];

export type TestOrderMarkerHit = {
  id: string;
  label: string;
  field: string;
  excerpt: string;
};

export type TestOrderDetection = {
  isTestOrder: boolean;
  fullWriteThrough: boolean;
  markers: TestOrderMarkerHit[];
  badgeLabel: string | null;
  summary: string;
};

/**
 * Controlled canary opt-in: returns true ONLY when the order explicitly sets
 * `_ccpatio_canary_full_write_through = "1"` AND 100% of line items are
 * `FIN-TST-CANARY-01`. Never unlocks real customer or non-canary SKUs.
 */
export function isControlledCanaryFullWriteThrough(
  order: Pick<WooOrderWebhook, "meta_data" | "line_items">,
): boolean {
  const metas = order.meta_data ?? [];
  const hasFlag = metas.some((m) => {
    if (!m || typeof m !== "object") return false;
    const key = typeof m.key === "string" ? m.key.trim() : "";
    if (key !== CANARY_FULL_WRITE_THROUGH_META_KEY) return false;
    const val = m.value;
    return (
      val === "1" ||
      val === 1 ||
      val === true ||
      String(val ?? "").trim() === "1"
    );
  });
  if (!hasFlag) return false;

  const lines = order.line_items ?? [];
  if (lines.length === 0) return false;
  return lines.every(
    (line) =>
      typeof line?.sku === "string" &&
      line.sku.trim().toUpperCase() === CANARY_WRITE_THROUGH_SKU,
  );
}

function pushHaystack(
  out: Array<{ field: string; value: string }>,
  field: string,
  value: unknown,
): void {
  if (value == null) return;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed) out.push({ field, value: trimmed });
    return;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    out.push({ field, value: String(value) });
    return;
  }
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      pushHaystack(out, `${field}[${i}]`, item);
    }
    return;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if ("key" in obj || "value" in obj) {
      const key = typeof obj.key === "string" ? obj.key : "meta";
      pushHaystack(out, `${field}.${key}`, obj.value ?? obj.display_value);
      return;
    }
    try {
      out.push({ field, value: JSON.stringify(value) });
    } catch {
      out.push({ field, value: String(value) });
    }
  }
}

/** Collect searchable order/customer/note/meta text without mutating the order. */
export function collectTestOrderHaystacks(
  order: Pick<
    WooOrderWebhook,
    | "id"
    | "number"
    | "order_key"
    | "customer_note"
    | "payment_method"
    | "payment_method_title"
    | "billing"
    | "shipping"
    | "meta_data"
    | "line_items"
  >,
): Array<{ field: string; value: string }> {
  const out: Array<{ field: string; value: string }> = [];
  pushHaystack(out, "number", order.number);
  pushHaystack(out, "order_key", order.order_key);
  pushHaystack(out, "customer_note", order.customer_note);
  pushHaystack(out, "payment_method", order.payment_method);
  pushHaystack(out, "payment_method_title", order.payment_method_title);

  const bill = order.billing ?? {};
  pushHaystack(out, "billing.first_name", bill.first_name);
  pushHaystack(out, "billing.last_name", bill.last_name);
  pushHaystack(out, "billing.company", bill.company);
  pushHaystack(out, "billing.email", bill.email);

  const ship = order.shipping ?? {};
  pushHaystack(out, "shipping.first_name", ship.first_name);
  pushHaystack(out, "shipping.last_name", ship.last_name);
  pushHaystack(out, "shipping.company", ship.company);

  for (const meta of order.meta_data ?? []) {
    pushHaystack(out, "meta_data", meta);
  }
  for (const [i, line] of (order.line_items ?? []).entries()) {
    pushHaystack(out, `line_items[${i}].name`, line.name);
    pushHaystack(out, `line_items[${i}].sku`, line.sku);
    for (const meta of line.meta_data ?? []) {
      pushHaystack(out, `line_items[${i}].meta_data`, meta);
    }
  }
  return out;
}

function excerptAround(value: string, match: RegExpMatchArray): string {
  const start = Math.max(0, (match.index ?? 0) - 24);
  const end = Math.min(value.length, (match.index ?? 0) + match[0].length + 24);
  const slice = value.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${slice}${end < value.length ? "…" : ""}`;
}

/**
 * Pure detector — does not touch DB, env flags, or skip validation.
 * Prefer the most specific marker labels (TEST-SMOKE / full TEST ORDER phrase).
 */
export function detectTestOrderMarkers(
  order: Parameters<typeof collectTestOrderHaystacks>[0],
): TestOrderDetection {
  const haystacks = collectTestOrderHaystacks(order);
  const hits: TestOrderMarkerHit[] = [];
  const seen = new Set<string>();

  for (const { field, value } of haystacks) {
    for (const marker of TEST_ORDER_MARKER_PATTERNS) {
      const match = value.match(marker.pattern);
      if (!match) continue;
      const key = `${marker.id}|${field}|${match[0].toUpperCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push({
        id: marker.id,
        label: marker.label,
        field,
        excerpt: excerptAround(value, match),
      });
    }
  }

  const isTestOrder = hits.length > 0;
  const fullWriteThrough =
    isTestOrder && isControlledCanaryFullWriteThrough(order);
  const labels = [...new Set(hits.map((h) => h.label))];
  const summary = isTestOrder
    ? fullWriteThrough
      ? `Controlled canary full write-through (${CANARY_WRITE_THROUGH_SKU} only; markers: ${labels.join(", ")}) on Woo #${order.id} — Katana SO will carry TEST DO NOT BUILD.`
      : `Test order markers (${labels.join(", ")}) on Woo #${order.id} — Path B Katana SO/MO manufacturing is gated; HMAC, SKU, and floors are still validated. Void/refund any residual across Woo · Katana · QBO.`
    : `No test-order markers on Woo #${order.id}.`;

  return {
    isTestOrder,
    fullWriteThrough,
    markers: hits,
    badgeLabel: isTestOrder ? TEST_ORDER_BADGE_LABEL : null,
    summary,
  };
}

/**
 * Read the Path B test-order gate payload stamped onto the Inngest event by the
 * Woo webhook route. Pure — never flips env/ledger modes.
 */
export function readWooTestOrderGate(data: unknown): {
  isTestOrder: boolean;
  fullWriteThrough: boolean;
  badgeLabel: string | null;
} {
  if (!data || typeof data !== "object") {
    return { isTestOrder: false, fullWriteThrough: false, badgeLabel: null };
  }
  const raw = (data as Record<string, unknown>)[WOO_TEST_ORDER_EVENT_FIELD];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { isTestOrder: false, fullWriteThrough: false, badgeLabel: null };
  }
  const obj = raw as Record<string, unknown>;
  const isTestOrder = obj.isTestOrder === true;
  const fullWriteThrough = isTestOrder && obj.fullWriteThrough === true;
  const badgeLabel =
    typeof obj.badgeLabel === "string" && obj.badgeLabel.trim()
      ? obj.badgeLabel.trim()
      : null;
  return { isTestOrder, fullWriteThrough, badgeLabel };
}

export function testOrderAuditEntityId(wooOrderId: string | number): string {
  return String(wooOrderId).trim();
}

export async function findExistingTestOrderAudit(
  wooOrderId: string | number,
): Promise<{ id: string } | null> {
  const entityId = testOrderAuditEntityId(wooOrderId);
  if (!entityId) return null;
  const db = getDb();
  const [row] = await db
    .select({ id: portal_audit_log.id })
    .from(portal_audit_log)
    .where(
      and(
        eq(portal_audit_log.action_type, WOO_TEST_ORDER_AUDIT_ACTION),
        eq(portal_audit_log.entity_id, entityId),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Idempotent portal_audit_log write: one row per Woo order id.
 * Retries / order.updated redeliveries return the existing id without inserting again.
 */
export async function recordTestOrderAuditOnce(input: {
  wooOrderId: string | number;
  detection: TestOrderDetection;
  topic?: string | null;
  deliveryKey?: string | null;
  orderClass?: string | null;
}): Promise<{ id: string; created: boolean }> {
  const entityId = testOrderAuditEntityId(input.wooOrderId);
  const existing = await findExistingTestOrderAudit(entityId);
  if (existing) {
    return { id: existing.id, created: false };
  }

  const written = await writePortalAuditEntry({
    actor: { email: null, label: "System" },
    actionType: WOO_TEST_ORDER_AUDIT_ACTION,
    entityType: WOO_TEST_ORDER_ENTITY_TYPE,
    entityId,
    entitySku: null,
    summary: input.detection.summary,
    beforeState: {},
    afterState: {
      isTestOrder: true,
      fullWriteThrough: input.detection.fullWriteThrough,
      badgeLabel: input.detection.badgeLabel,
      markers: input.detection.markers,
      topic: input.topic ?? null,
      deliveryKey: input.deliveryKey ?? null,
      orderClass: input.orderClass ?? null,
      testOrderBatchKey: `woo-test-order:${entityId}`,
    },
    undoable: false,
    batchId: null,
  });
  return { id: written.id, created: true };
}

/** Bulk lookup for Live Orders / ledger strip enrichment. */
export async function loadTestOrderFlagsByWooIds(
  wooOrderIds: readonly string[],
): Promise<Map<string, { isTestOrder: true; badgeLabel: string }>> {
  const ids = [
    ...new Set(
      wooOrderIds.map((id) => String(id ?? "").trim()).filter(Boolean),
    ),
  ].slice(0, 100);
  const out = new Map<string, { isTestOrder: true; badgeLabel: string }>();
  if (ids.length === 0) return out;

  const db = getDb();
  const { inArray } = await import("drizzle-orm");
  const rows = await db
    .select({
      entityId: portal_audit_log.entity_id,
    })
    .from(portal_audit_log)
    .where(
      and(
        eq(portal_audit_log.action_type, WOO_TEST_ORDER_AUDIT_ACTION),
        inArray(portal_audit_log.entity_id, ids),
      ),
    );

  for (const row of rows) {
    if (!row.entityId) continue;
    out.set(row.entityId, {
      isTestOrder: true,
      badgeLabel: TEST_ORDER_BADGE_LABEL,
    });
  }
  return out;
}
