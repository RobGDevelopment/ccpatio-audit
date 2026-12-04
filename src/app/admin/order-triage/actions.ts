"use server";

import { and, desc, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { inngest } from "@/inngest/client";
import { getPimSession } from "@/lib/pim-audit";
import { getDb } from "@/server/db/client";
import {
  order_intake,
  quotes,
  sku_mappings,
  type OrderIntakeMappedLine,
} from "@/server/db/schema";
import { ORDER_APPROVED_EVENT } from "@/server/ghl/push-factory-order";
import {
  buildProductionReleaseEvidence,
  decideKatanaProductionRelease,
  mappedLinesAreComplete,
  mergeProductionReleaseRecord,
  readProductionReleaseRecord,
} from "@/server/ghl/production-release-gates";
import { canPushGhlFactoryOrders } from "@/server/pipeline/ghl-factory-mode";
import { requireCommercialOverride } from "@/server/quotes/freight-override";

export type TriageResult =
  | { ok: true; pushed: boolean; message: string }
  | { ok: false; error: string };

const OPEN_STATUSES = ["received", "approved", "failed"] as const;

async function requireStaff(): Promise<{ email: string } | { error: string }> {
  const session = await getPimSession();
  if (!session?.email.toLowerCase().endsWith("@ccpatio.com")) {
    return { error: "Sign in with a @ccpatio.com account." };
  }
  return { email: session.email };
}

async function activeSku(sku: string, prefix: "FIN-" | "FAB-"): Promise<boolean> {
  const db = getDb();
  const [row] = await db
    .select({ sku: sku_mappings.global_sku })
    .from(sku_mappings)
    .where(
      and(eq(sku_mappings.global_sku, sku), eq(sku_mappings.is_active, true)),
    )
    .limit(1);
  return Boolean(row?.sku.startsWith(prefix));
}

function parseLines(raw: OrderIntakeMappedLine[]): { ok: true; lines: OrderIntakeMappedLine[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: "Add at least one finished good." };
  }
  const lines: OrderIntakeMappedLine[] = [];
  for (const line of raw) {
    const finSku = line.finSku.trim().toUpperCase();
    const fabricSku = line.fabricSku.trim().toUpperCase();
    const quantity = Number(line.quantity);
    if (!finSku.startsWith("FIN-") || !fabricSku.startsWith("FAB-")) {
      return { ok: false, error: "Each line needs a FIN-* finished good and a FAB-* fabric." };
    }
    if (!Number.isFinite(quantity) || quantity <= 0) {
      return { ok: false, error: `${finSku} quantity must be greater than zero.` };
    }
    lines.push({ finSku, fabricSku, quantity });
  }
  return { ok: true, lines };
}

async function latestQuoteStatus(opportunityId: string): Promise<string | null> {
  const db = getDb();
  const [row] = await db
    .select({ status: quotes.status })
    .from(quotes)
    .where(eq(quotes.ghl_opportunity_id, opportunityId))
    .orderBy(desc(quotes.updated_at))
    .limit(1);
  return row?.status ?? null;
}

/**
 * Evaluate the 3-gate rule for an intake row. Deposit alone never passes payment.
 */
export async function evaluateIntakeProductionRelease(input: {
  opportunityId: string;
  rawPayload: unknown;
  mappedLines: OrderIntakeMappedLine[] | null;
}): Promise<ReturnType<typeof decideKatanaProductionRelease>> {
  const record = readProductionReleaseRecord(input.rawPayload);
  const evidence = buildProductionReleaseEvidence({
    record,
    mappedLinesComplete: mappedLinesAreComplete(input.mappedLines),
    quoteStatus: await latestQuoteStatus(input.opportunityId),
  });
  return decideKatanaProductionRelease(evidence);
}

/**
 * Saves FIN/FAB mapping and stamps factory-order-complete for prep.
 * Queues Katana MO creation only when all three production-release gates pass
 * and GHL_FACTORY_ORDERS=live. Mapping is always persisted for material prep
 * even when gates fail (deposit_paid prep path).
 */
export async function approveAndPushOrder(input: {
  id: string;
  version: number;
  lines: OrderIntakeMappedLine[];
}): Promise<TriageResult> {
  const session = await requireStaff();
  if ("error" in session) return { ok: false, error: session.error };

  const parsed = parseLines(input.lines);
  if (!parsed.ok) return parsed;

  for (const line of parsed.lines) {
    if (!(await activeSku(line.finSku, "FIN-"))) {
      return { ok: false, error: `${line.finSku} is not an active finished good.` };
    }
    if (!(await activeSku(line.fabricSku, "FAB-"))) {
      return { ok: false, error: `${line.fabricSku} is not an active fabric.` };
    }
  }

  const db = getDb();
  const [current] = await db
    .select({
      id: order_intake.id,
      version: order_intake.version,
      status: order_intake.status,
      rawPayload: order_intake.raw_payload,
      opportunityId: order_intake.ghl_opportunity_id,
    })
    .from(order_intake)
    .where(eq(order_intake.id, input.id))
    .limit(1);
  if (!current) {
    return { ok: false, error: "That factory order could not be found." };
  }
  if (current.version !== input.version) {
    return { ok: false, error: "This order changed or is no longer open. Reload and try again." };
  }
  if (!OPEN_STATUSES.includes(current.status as (typeof OPEN_STATUSES)[number])) {
    return { ok: false, error: "This order changed or is no longer open. Reload and try again." };
  }

  const stampedPayload = mergeProductionReleaseRecord(current.rawPayload, {
    factoryOrderCompleteAt: new Date().toISOString(),
    factoryOrderCompleteBy: session.email,
  });

  const [updated] = await db
    .update(order_intake)
    .set({
      mapped_lines: parsed.lines,
      raw_payload: stampedPayload,
      status: "approved",
      last_error: null,
      version: input.version + 1,
      updated_at: new Date(),
    })
    .where(
      and(
        eq(order_intake.id, input.id),
        eq(order_intake.version, input.version),
        inArray(order_intake.status, [...OPEN_STATUSES]),
      ),
    )
    .returning({
      id: order_intake.id,
      version: order_intake.version,
      rawPayload: order_intake.raw_payload,
      opportunityId: order_intake.ghl_opportunity_id,
      mappedLines: order_intake.mapped_lines,
    });

  if (!updated) {
    return { ok: false, error: "This order changed or is no longer open. Reload and try again." };
  }

  revalidatePath("/admin/order-triage");

  const gate = await evaluateIntakeProductionRelease({
    opportunityId: updated.opportunityId,
    rawPayload: updated.rawPayload,
    mappedLines: updated.mappedLines,
  });
  if (!gate.ok) {
    return {
      ok: true,
      pushed: false,
      message: `Mapping saved for material prep. ${gate.message}`,
    };
  }

  if (!canPushGhlFactoryOrders()) {
    return {
      ok: true,
      pushed: false,
      message:
        "Mapping saved. 3-gate release OK, but Katana push stays off while GHL_FACTORY_ORDERS=log.",
    };
  }

  if (!process.env.INNGEST_EVENT_KEY?.trim()) {
    return {
      ok: true,
      pushed: false,
      message: "Mapping saved. INNGEST_EVENT_KEY is not set, so the Katana push was not queued.",
    };
  }

  await inngest.send({
    name: ORDER_APPROVED_EVENT,
    data: { orderIntakeId: updated.id, version: updated.version },
    id: `order-approved-${updated.id}-v${updated.version}`,
  });

  return {
    ok: true,
    pushed: true,
    message: "Approved and queued for Katana (3-gate release satisfied).",
  };
}

/** Upper-management holdback approval for Gate 2 when balance is not yet paid. */
export async function approveProductionHoldback(input: {
  id: string;
  version: number;
  reason: string;
}): Promise<TriageResult> {
  const manager = await requireCommercialOverride();
  if (!manager.ok) return { ok: false, error: manager.error };

  const reason = input.reason.trim();
  if (reason.length < 1 || reason.length > 500) {
    return { ok: false, error: "A holdback reason of 1 to 500 characters is required." };
  }

  const db = getDb();
  const [current] = await db
    .select({
      id: order_intake.id,
      version: order_intake.version,
      status: order_intake.status,
      rawPayload: order_intake.raw_payload,
    })
    .from(order_intake)
    .where(eq(order_intake.id, input.id))
    .limit(1);
  if (!current || current.version !== input.version) {
    return { ok: false, error: "This order changed or is no longer open. Reload and try again." };
  }
  if (!OPEN_STATUSES.includes(current.status as (typeof OPEN_STATUSES)[number])) {
    return { ok: false, error: "This order changed or is no longer open. Reload and try again." };
  }

  const session = await requireStaff();
  if ("error" in session) return { ok: false, error: session.error };

  const nextPayload = mergeProductionReleaseRecord(current.rawPayload, {
    holdback: {
      approvedAt: new Date().toISOString(),
      approvedBy: session.email,
      role: manager.role,
      reason,
    },
  });

  const [updated] = await db
    .update(order_intake)
    .set({
      raw_payload: nextPayload,
      version: input.version + 1,
      updated_at: new Date(),
    })
    .where(
      and(
        eq(order_intake.id, input.id),
        eq(order_intake.version, input.version),
        inArray(order_intake.status, [...OPEN_STATUSES]),
      ),
    )
    .returning({ id: order_intake.id });

  if (!updated) {
    return { ok: false, error: "This order changed or is no longer open. Reload and try again." };
  }

  revalidatePath("/admin/order-triage");
  return {
    ok: true,
    pushed: false,
    message: "Holdback approved. Katana MO still requires factory-complete + delivery scheduled.",
  };
}

/** Delivery-team schedule stamp for Gate 3 (until delivery_stops ships). */
export async function markDeliveryScheduled(input: {
  id: string;
  version: number;
  stopRef?: string | null;
}): Promise<TriageResult> {
  const session = await requireStaff();
  if ("error" in session) return { ok: false, error: session.error };

  const db = getDb();
  const [current] = await db
    .select({
      id: order_intake.id,
      version: order_intake.version,
      status: order_intake.status,
      rawPayload: order_intake.raw_payload,
    })
    .from(order_intake)
    .where(eq(order_intake.id, input.id))
    .limit(1);
  if (!current || current.version !== input.version) {
    return { ok: false, error: "This order changed or is no longer open. Reload and try again." };
  }
  if (!OPEN_STATUSES.includes(current.status as (typeof OPEN_STATUSES)[number])) {
    return { ok: false, error: "This order changed or is no longer open. Reload and try again." };
  }

  const nextPayload = mergeProductionReleaseRecord(current.rawPayload, {
    delivery: {
      scheduledAt: new Date().toISOString(),
      scheduledBy: session.email,
      stopRef: input.stopRef?.trim() || null,
    },
  });

  const [updated] = await db
    .update(order_intake)
    .set({
      raw_payload: nextPayload,
      version: input.version + 1,
      updated_at: new Date(),
    })
    .where(
      and(
        eq(order_intake.id, input.id),
        eq(order_intake.version, input.version),
        inArray(order_intake.status, [...OPEN_STATUSES]),
      ),
    )
    .returning({ id: order_intake.id });

  if (!updated) {
    return { ok: false, error: "This order changed or is no longer open. Reload and try again." };
  }

  revalidatePath("/admin/order-triage");
  return {
    ok: true,
    pushed: false,
    message: "Delivery marked scheduled. Katana MO still requires factory-complete + paid/holdback.",
  };
}

export async function rejectOrder(input: {
  id: string;
  version: number;
}): Promise<TriageResult> {
  const session = await requireStaff();
  if ("error" in session) return { ok: false, error: session.error };

  const db = getDb();
  const [updated] = await db
    .update(order_intake)
    .set({
      status: "rejected",
      version: input.version + 1,
      updated_at: new Date(),
    })
    .where(
      and(
        eq(order_intake.id, input.id),
        eq(order_intake.version, input.version),
        inArray(order_intake.status, [...OPEN_STATUSES]),
      ),
    )
    .returning({ id: order_intake.id });

  if (!updated) {
    return { ok: false, error: "This order changed or is no longer open. Reload and try again." };
  }

  revalidatePath("/admin/order-triage");
  return { ok: true, pushed: false, message: "Order rejected. Katana was not called." };
}
