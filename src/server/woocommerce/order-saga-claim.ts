/**
 * Wave 3B / Look-Ahead 3.1 — zero-DDL Woo order claim on the REAL `saga_runs` columns
 * (`saga_type`, `correlation_key`, `status`, `last_error`, `current_step`). There is no
 * `external_id` / `fingerprint` column, so concerns are namespaced by `saga_type`:
 *
 *   woo_order_fulfill   `woo:<id>`                 Katana SO/MO + GHL ecom leg claim
 *   woo_order_deposit   `woo:<id>`                 QBO Customer Deposit leg (decoupled)
 *   woo_order_reversal  `woo:<id>:rev:<hash12>`    cancel / full refund / partial refund
 *   woo_order_fp        `woo:<id>:<fp16>`          side-effect-free paid line fingerprint marker
 *
 * Every claim runs inside `getMutexDb().transaction` behind a TRANSACTION-scoped
 * `pg_advisory_xact_lock(77410, <wooOrderId>)` (safe on the 6543 transaction pooler,
 * `prepare: false`). Never the session-level `advisory-lock.ts` helper.
 */
import { createHash } from "node:crypto";
import { and, eq, like, sql } from "drizzle-orm";
import { getDb, getMutexDb, type MiddlewareDb } from "@/server/db/client";
import { saga_runs } from "@/server/db/schema";
import type { SagaStatusValue } from "@/server/sre/saga";
import { FINISH_SLOTS } from "./finish-keys";
import type { WooOrderWebhook } from "./ingress.schema";
import { extractWooLineSpecs } from "./line-specs";
import { toCents } from "./taxjar-passthrough";

export const WOO_LOCK_NS = 77410;

export const WOO_ORDER_FULFILL_SAGA = "woo_order_fulfill";
export const WOO_ORDER_DEPOSIT_SAGA = "woo_order_deposit";
export const WOO_ORDER_REVERSAL_SAGA = "woo_order_reversal";
export const WOO_ORDER_FP_SAGA = "woo_order_fp";

export const PRELAUNCH_TOMBSTONE_NOOP = "PRELAUNCH_TOMBSTONE_NOOP";

/** Claim committed but the Inngest send is not yet confirmed: a redelivery must re-send. */
export const CLAIM_STEP_CLAIMED = "claimed";
/** Inngest send confirmed for this claim. */
export const CLAIM_STEP_ENQUEUED = "enqueued";

export function wooOrderCorrelationKey(wooOrderId: string | number): string {
  return `woo:${String(wooOrderId).trim()}`;
}

export function wooFpCorrelationKey(wooOrderId: string | number, fp16: string): string {
  return `woo:${String(wooOrderId).trim()}:${fp16}`;
}

/** Two-int advisory key: Woo ids are positive int4. Anything else is a producer bug. */
export function lockIdForWooOrder(wooOrderId: string | number): number {
  const id = Number(String(wooOrderId).trim());
  if (!Number.isInteger(id) || id <= 0 || id > 2_147_483_647) {
    throw new Error(`Woo order id "${String(wooOrderId)}" is not a positive int4; cannot take the order lock.`);
  }
  return id;
}

/**
 * SHA-256 over the canonical, sorted paid lines:
 * `[product_id, variation_id, sku, quantity, totalCents, canonicalFinishMeta]`.
 */
export function paidLineFingerprint(order: WooOrderWebhook): string {
  const { specs } = extractWooLineSpecs(order);
  const rows = order.line_items.map((item, index) => {
    const spec = specs[index];
    const finishes = FINISH_SLOTS.map((slot) => `${slot}=${spec?.finishes[slot] ?? ""}`).join(";");
    const addons = (spec?.addons ?? [])
      .map((a) => `${(a.sku ?? a.key).toUpperCase()}x${a.quantity ?? 1}`)
      .sort()
      .join(",");
    return JSON.stringify([
      Number(item.product_id) || 0,
      Number(item.variation_id ?? 0) || 0,
      String(item.sku ?? "").trim().toUpperCase(),
      Number(item.quantity) || 0,
      toCents(item.total),
      `${finishes}|${addons}`,
    ]);
  });
  rows.sort();
  return createHash("sha256").update(rows.join("\n"), "utf8").digest("hex");
}

export function fp16Of(order: WooOrderWebhook): string {
  return paidLineFingerprint(order).slice(0, 16);
}

export type FulfillClaimRow = {
  status: SagaStatusValue | string;
  current_step: string | null;
  last_error: string | null;
};

export type WooClaimDecision =
  | { kind: "DISPATCH_PAID_ORDER"; insert: boolean }
  | { kind: "POST_PAYMENT_MUTATION_HOLD"; knownFpKeys: string[] }
  | { kind: "DEDUPLICATED_NOOP"; reason: string }
  | { kind: "TOMBSTONED_NOOP" };

/**
 * Pure claim decision. Order of precedence:
 *   tombstone > unconfirmed send (the claimed content never entered the pipeline, so the
 *   latest content is dispatched) > post-payment mutation > reversed > replayable (non-live
 *   PENDING / explicit replay of a terminal failure) > dedupe.
 */
export function decideWooOrderClaim(input: {
  fulfill: FulfillClaimRow | null;
  knownFpKeys: string[];
  fpKey: string;
  isExplicitReplay?: boolean;
}): WooClaimDecision {
  const { fulfill, knownFpKeys, fpKey } = input;
  if (fulfill?.last_error === PRELAUNCH_TOMBSTONE_NOOP) return { kind: "TOMBSTONED_NOOP" };
  if (
    fulfill?.current_step === CLAIM_STEP_CLAIMED &&
    (fulfill.status === "PENDING" || fulfill.status === "IN_PROGRESS")
  ) {
    return { kind: "DISPATCH_PAID_ORDER", insert: false };
  }
  if (knownFpKeys.length > 0 && !knownFpKeys.includes(fpKey)) {
    return { kind: "POST_PAYMENT_MUTATION_HOLD", knownFpKeys };
  }
  if (!fulfill) return { kind: "DISPATCH_PAID_ORDER", insert: true };
  if (fulfill.status === "COMPENSATING" || fulfill.status === "COMPENSATED") {
    return { kind: "DEDUPLICATED_NOOP", reason: "reversed" };
  }
  if (fulfill.status === "PENDING") return { kind: "DISPATCH_PAID_ORDER", insert: false };
  if (fulfill.status === "SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION") {
    return input.isExplicitReplay
      ? { kind: "DISPATCH_PAID_ORDER", insert: false }
      : { kind: "DEDUPLICATED_NOOP", reason: "failed_requires_explicit_replay" };
  }
  return {
    kind: "DEDUPLICATED_NOOP",
    reason: fulfill.status === "COMPLETED" ? "completed" : "already_in_progress",
  };
}

type ClaimTx = Parameters<Parameters<MiddlewareDb["transaction"]>[0]>[0];
export type ClaimDb = Pick<MiddlewareDb, "transaction">;

async function lockOrder(tx: ClaimTx, wooOrderId: string | number): Promise<void> {
  const id = lockIdForWooOrder(wooOrderId);
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${WOO_LOCK_NS}::int, ${id}::int)`);
}

async function readFulfill(tx: ClaimTx, key: string): Promise<FulfillClaimRow | null> {
  const [row] = await tx
    .select({
      status: saga_runs.status,
      current_step: saga_runs.current_step,
      last_error: saga_runs.last_error,
    })
    .from(saga_runs)
    .where(and(eq(saga_runs.saga_type, WOO_ORDER_FULFILL_SAGA), eq(saga_runs.correlation_key, key)))
    .limit(1);
  return row ?? null;
}

export type WooOrderClaimInput = {
  wooOrderId: string | number;
  fp16: string;
  /** ORDER_PIPELINE_MODE === "live" at claim time. Non-live claims stay PENDING (replayable). */
  live: boolean;
  isExplicitReplay?: boolean;
  paidAt?: Date | null;
};

/** Look-Ahead 3.1 atomic claim + paid fingerprint guard. */
export async function claimWooOrderSaga(
  input: WooOrderClaimInput,
  db: ClaimDb = getMutexDb(),
): Promise<WooClaimDecision> {
  const key = wooOrderCorrelationKey(input.wooOrderId);
  const fpKey = wooFpCorrelationKey(input.wooOrderId, input.fp16);
  return db.transaction(async (tx) => {
    await lockOrder(tx, input.wooOrderId);
    const fulfill = await readFulfill(tx, key);
    const fps = await tx
      .select({ correlation_key: saga_runs.correlation_key })
      .from(saga_runs)
      .where(and(eq(saga_runs.saga_type, WOO_ORDER_FP_SAGA), like(saga_runs.correlation_key, `${key}:%`)));
    const decision = decideWooOrderClaim({
      fulfill,
      knownFpKeys: fps.map((r) => r.correlation_key),
      fpKey,
      isExplicitReplay: input.isExplicitReplay,
    });
    if (decision.kind !== "DISPATCH_PAID_ORDER") return decision;

    const now = new Date();
    const status: SagaStatusValue = input.live ? "IN_PROGRESS" : "PENDING";
    if (decision.insert) {
      await tx
        .insert(saga_runs)
        .values({
          saga_type: WOO_ORDER_FULFILL_SAGA,
          correlation_key: key,
          status,
          current_step: CLAIM_STEP_CLAIMED,
          paid_at: input.paidAt ?? null,
        })
        .onConflictDoNothing({ target: [saga_runs.saga_type, saga_runs.correlation_key] });
    } else {
      await tx
        .update(saga_runs)
        .set({ status, current_step: CLAIM_STEP_CLAIMED, last_error: null, updated_at: now })
        .where(and(eq(saga_runs.saga_type, WOO_ORDER_FULFILL_SAGA), eq(saga_runs.correlation_key, key)));
    }
    await tx
      .insert(saga_runs)
      .values({ saga_type: WOO_ORDER_FP_SAGA, correlation_key: fpKey, status: "COMPLETED" })
      .onConflictDoNothing({ target: [saga_runs.saga_type, saga_runs.correlation_key] });
    return decision;
  });
}

async function markEnqueued(sagaType: string, key: string): Promise<void> {
  await getDb()
    .update(saga_runs)
    .set({ current_step: CLAIM_STEP_ENQUEUED, updated_at: new Date() })
    .where(
      and(
        eq(saga_runs.saga_type, sagaType),
        eq(saga_runs.correlation_key, key),
        eq(saga_runs.current_step, CLAIM_STEP_CLAIMED),
      ),
    );
}

/** After a confirmed `inngest.send`: a later redelivery is now a true duplicate. */
export async function markWooClaimEnqueued(wooOrderId: string | number): Promise<void> {
  await markEnqueued(WOO_ORDER_FULFILL_SAGA, wooOrderCorrelationKey(wooOrderId));
}

// ---------------------------------------------------------------------------
// Reversals (Packet 2.2): cancel / full refund / partial `shop_order_refund`
// ---------------------------------------------------------------------------

export type WooReversalKind = "cancel" | "full_refund" | "partial_refund";

export type WooReversalClassification = {
  kind: WooReversalKind;
  refundIds: number[];
  reversalKey: string;
};

function refundIdsOf(refunds: unknown): number[] {
  if (!Array.isArray(refunds)) return [];
  const ids = refunds
    .map((r) => (r && typeof r === "object" ? Number((r as { id?: unknown }).id) : Number.NaN))
    .filter((n) => Number.isInteger(n) && n > 0);
  return [...new Set(ids)].sort((a, b) => a - b);
}

export function wooReversalKey(
  wooOrderId: string | number,
  kind: WooReversalKind,
  refundIds: readonly number[],
): string {
  const hash = createHash("sha256")
    .update(`${kind}|${[...refundIds].sort((a, b) => a - b).join(",")}`, "utf8")
    .digest("hex")
    .slice(0, 12);
  return `${wooOrderCorrelationKey(wooOrderId)}:rev:${hash}`;
}

/** `null` when the payload carries no reversal. Pure. */
export function classifyWooReversal(order: {
  id: string | number;
  status?: unknown;
  refunds?: unknown;
}): WooReversalClassification | null {
  const status = typeof order.status === "string" ? order.status.trim().toLowerCase() : "";
  const refundIds = refundIdsOf(order.refunds);
  let kind: WooReversalKind | null = null;
  if (status === "cancelled") kind = "cancel";
  else if (status === "refunded") kind = "full_refund";
  else if (refundIds.length > 0 && (status === "processing" || status === "completed" || status === "on-hold")) {
    kind = "partial_refund";
  }
  if (!kind) return null;
  return { kind, refundIds, reversalKey: wooReversalKey(order.id, kind, refundIds) };
}

export type WooReversalClaim = {
  /** True when this reversal must be (re-)sent to Inngest. */
  dispatch: boolean;
  /** A fulfillment claim exists for the order (it entered the paid pipeline). */
  fulfillClaimed: boolean;
  /** Pre-launch tombstone: reversals of historical test orders never touch Katana. */
  tombstoned?: boolean;
};

export async function claimWooReversal(
  input: { wooOrderId: string | number; reversalKey: string },
  db: ClaimDb = getMutexDb(),
): Promise<WooReversalClaim> {
  return db.transaction(async (tx) => {
    await lockOrder(tx, input.wooOrderId);
    const fulfill = await readFulfill(tx, wooOrderCorrelationKey(input.wooOrderId));
    if (fulfill?.last_error === PRELAUNCH_TOMBSTONE_NOOP) {
      return { dispatch: false, fulfillClaimed: false, tombstoned: true };
    }
    const [existing] = await tx
      .select({ current_step: saga_runs.current_step })
      .from(saga_runs)
      .where(
        and(
          eq(saga_runs.saga_type, WOO_ORDER_REVERSAL_SAGA),
          eq(saga_runs.correlation_key, input.reversalKey),
        ),
      )
      .limit(1);
    const fulfillClaimed = fulfill !== null;
    if (existing) {
      return { dispatch: existing.current_step === CLAIM_STEP_CLAIMED, fulfillClaimed };
    }
    await tx
      .insert(saga_runs)
      .values({
        saga_type: WOO_ORDER_REVERSAL_SAGA,
        correlation_key: input.reversalKey,
        status: "PENDING",
        current_step: CLAIM_STEP_CLAIMED,
      })
      .onConflictDoNothing({ target: [saga_runs.saga_type, saga_runs.correlation_key] });
    return { dispatch: true, fulfillClaimed };
  });
}

export async function markWooReversalEnqueued(reversalKey: string): Promise<void> {
  await markEnqueued(WOO_ORDER_REVERSAL_SAGA, reversalKey);
}

/** Read-only claim lookup (saga + reconciler). */
export async function readWooFulfillClaim(
  wooOrderId: string | number,
  db: Pick<MiddlewareDb, "select"> = getDb(),
): Promise<FulfillClaimRow | null> {
  const [row] = await db
    .select({
      status: saga_runs.status,
      current_step: saga_runs.current_step,
      last_error: saga_runs.last_error,
    })
    .from(saga_runs)
    .where(
      and(
        eq(saga_runs.saga_type, WOO_ORDER_FULFILL_SAGA),
        eq(saga_runs.correlation_key, wooOrderCorrelationKey(wooOrderId)),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function setWooFulfillClaimStatus(
  wooOrderId: string | number,
  status: SagaStatusValue,
  extra: { currentStep?: string; lastError?: string | null } = {},
): Promise<void> {
  await getDb()
    .update(saga_runs)
    .set({
      status,
      ...(extra.currentStep !== undefined ? { current_step: extra.currentStep } : {}),
      ...(extra.lastError !== undefined ? { last_error: extra.lastError } : {}),
      updated_at: new Date(),
    })
    .where(
      and(
        eq(saga_runs.saga_type, WOO_ORDER_FULFILL_SAGA),
        eq(saga_runs.correlation_key, wooOrderCorrelationKey(wooOrderId)),
      ),
    );
}
