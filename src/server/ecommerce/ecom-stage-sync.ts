/**
 * Packet ghl-ecom-3 — hub-side E-Commerce stage sync from `ecommerce_order_mirrors` only.
 *
 * Invariants:
 *  - Hub source of truth is `ecommerce_order_mirrors` exclusively (no Path A intake tables).
 *  - Monotonic: out-of-order webhooks never regress `ecommerce_stage`.
 *  - GHL mutations gated by `GHL_ECOM_SYNC_MODE` (fail-closed to `log`).
 *  - GHL failure must throw for Inngest retry — never roll back Woo / QBO.
 */

import { eq } from "drizzle-orm";
import { logStructured } from "@/lib/log/structured";
import { getDb, type MiddlewareDb } from "@/server/db/client";
import {
  ecommerce_order_mirrors,
  type EcommerceOrderMirrorRow,
} from "@/server/db/schema";
import {
  assertEcomStageConfigDisjoint,
  canAdvanceEcommerceStage,
  deriveMoStepperProgress,
  ecomStageIdFor,
  isEcommerceStage,
  rankOfEcommerceStage,
  type DeriveMoStepperInput,
  type EcommerceStage,
  type EcomMoProgressSnapshot,
  type EcomStageEnvMap,
  type KatanaMoStatusInput,
} from "@/server/ecommerce/ecom-order-stage";
import {
  moveEcomOpportunityStage,
  type MoveEcomOpportunityStageDeps,
  type MoveEcomOpportunityStageResult,
} from "@/server/ghl/ecom-opportunity-stage";
import { ghlGet, ghlPost, ghlPut } from "@/server/ghl/private-api";
import {
  GHL_ECOM_STAGE_PUSH_EVENT,
  canMutateGhlEcom,
  getGhlEcomSyncMode,
  type GhlEcomSyncMode,
} from "@/server/pipeline/ghl-ecom-sync-mode";
import {
  writeWooDispatchUpdate,
  type WooDispatchWritebackInput,
  type WooDispatchWritebackResult,
} from "@/server/woocommerce/order-writeback";

/** Event consumed by `push-ghl-ecom-stage` Inngest worker. */
export { GHL_ECOM_STAGE_PUSH_EVENT };

export const NEEDS_ATTENTION_TAG = "Needs Attention" as const;

export type EcomStagePushEventData = {
  wooOrderId: string;
  /** Requested hub stage. Rejected when it would regress the mirror. */
  targetStage?: EcommerceStage | null;
  katanaSoId?: number | null;
  katanaMoIds?: number[] | null;
  trackingOrBol?: string | null;
  /** Inputs for 4-step MO stepper (no Katana UI exposure). */
  moHints?: DeriveMoStepperInput | null;
  promisedByIso?: string | null;
};

export type EcomSlaDecision =
  | { breached: false; reason: "no_promised_by" | "already_delivered" | "within_window" }
  | { breached: true; promisedBy: Date; stage: EcommerceStage };

/**
 * Pure SLA check: breached when promised_by is in the past and stage < delivered.
 */
export function evaluateNeedsAttentionSla(input: {
  now: Date;
  promisedBy: Date | string | null | undefined;
  ecommerceStage: string | null | undefined;
}): EcomSlaDecision {
  if (!input.promisedBy) {
    return { breached: false, reason: "no_promised_by" };
  }
  const promised =
    input.promisedBy instanceof Date ? input.promisedBy : new Date(input.promisedBy);
  if (Number.isNaN(promised.getTime())) {
    return { breached: false, reason: "no_promised_by" };
  }
  if (!isEcommerceStage(input.ecommerceStage)) {
    return { breached: false, reason: "within_window" };
  }
  if (input.ecommerceStage === "delivered") {
    return { breached: false, reason: "already_delivered" };
  }
  if (input.now.getTime() <= promised.getTime()) {
    return { breached: false, reason: "within_window" };
  }
  return { breached: true, promisedBy: promised, stage: input.ecommerceStage };
}

export type EcomStageAdvancePlan =
  | {
      action: "advance";
      fromStage: EcommerceStage;
      toStage: EcommerceStage;
      fromRank: number;
      toRank: number;
    }
  | {
      action: "noop";
      reason: "already_at_or_past" | "invalid_target" | "regression_rejected";
      fromStage: EcommerceStage | null;
      toStage: EcommerceStage | null;
    };

/**
 * Pure monotonic planner. Equal rank → noop; lower target → regression_rejected.
 */
export function planEcommerceStageAdvance(
  current: string | null | undefined,
  requested: string | null | undefined,
): EcomStageAdvancePlan {
  if (!isEcommerceStage(requested)) {
    return {
      action: "noop",
      reason: "invalid_target",
      fromStage: isEcommerceStage(current) ? current : null,
      toStage: null,
    };
  }
  const fromStage = isEcommerceStage(current) ? current : null;
  const fromRank = rankOfEcommerceStage(fromStage);
  const toRank = rankOfEcommerceStage(requested);

  if (toRank < fromRank) {
    return {
      action: "noop",
      reason: "regression_rejected",
      fromStage,
      toStage: requested,
    };
  }
  if (toRank === fromRank) {
    return {
      action: "noop",
      reason: "already_at_or_past",
      fromStage,
      toStage: requested,
    };
  }
  if (!canAdvanceEcommerceStage(fromStage, requested)) {
    return {
      action: "noop",
      reason: "regression_rejected",
      fromStage,
      toStage: requested,
    };
  }
  return {
    action: "advance",
    fromStage: fromStage ?? "order_paid",
    toStage: requested,
    fromRank,
    toRank,
  };
}

export function buildMoProgressSnapshot(
  hints: DeriveMoStepperInput | null | undefined,
): EcomMoProgressSnapshot | null {
  if (!hints) return null;
  return deriveMoStepperProgress(hints);
}

export type SyncEcomStageMirrorPatch = {
  ecommerce_stage?: EcommerceStage;
  ghl_stage_pushed?: EcommerceStage | null;
  ghl_stage_pushed_at?: Date | null;
  mo_progress?: EcomMoProgressSnapshot | null;
  katana_so_id?: number | null;
  katana_mo_ids?: number[] | null;
  tracking_or_bol?: string | null;
  promised_by?: Date | null;
  needs_attention_at?: Date | null;
  updated_at: Date;
};

export type EcomStageSyncDeps = {
  db?: MiddlewareDb;
  ghl?: MoveEcomOpportunityStageDeps;
  getMode?: () => GhlEcomSyncMode;
  env?: EcomStageEnvMap;
  now?: () => Date;
  /** Injectable tag append (live only). */
  appendContactTags?: (
    contactId: string,
    tags: readonly string[],
  ) => Promise<void>;
  /** Optional injectable Woo dispatch writeback (defaults to best-effort `note_only`). */
  writeWooDispatch?: (
    input: WooDispatchWritebackInput,
  ) => Promise<WooDispatchWritebackResult>;
};

export type EcomStageSyncResult = {
  ok: true;
  mode: GhlEcomSyncMode;
  dryRun: boolean;
  wooOrderId: string;
  mirrorId: string;
  stagePlan: EcomStageAdvancePlan;
  hubStage: EcommerceStage;
  ghlPush: MoveEcomOpportunityStageResult | { skipped: "log_mode" | "no_opportunity" | "noop" };
  sla: EcomSlaDecision;
  needsAttentionTagged: boolean;
  moProgress: EcomMoProgressSnapshot | null;
  wooWriteback?: WooDispatchWritebackResult | null;
};

async function defaultAppendTags(contactId: string, tags: readonly string[]): Promise<void> {
  if (tags.length === 0) return;
  const res = await ghlPost(`/contacts/${encodeURIComponent(contactId)}/tags`, {
    tags: [...tags],
  });
  if (!res.ok) throw new Error(res.error);
}

/**
 * Load mirror by woo order id. Throws if missing (Inngest retry / NonRetriable at caller).
 */
export async function loadEcommerceMirrorByWooOrderId(
  db: MiddlewareDb,
  wooOrderId: string,
): Promise<EcommerceOrderMirrorRow | null> {
  const id = wooOrderId.trim();
  if (!id) return null;
  const rows = await db
    .select()
    .from(ecommerce_order_mirrors)
    .where(eq(ecommerce_order_mirrors.woo_order_id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function persistEcommerceMirrorPatch(
  db: MiddlewareDb,
  mirrorId: string,
  patch: SyncEcomStageMirrorPatch,
): Promise<void> {
  await db
    .update(ecommerce_order_mirrors)
    .set(patch)
    .where(eq(ecommerce_order_mirrors.id, mirrorId));
}

/**
 * Advance hub mirror + optionally push GHL ecom stage + SLA Needs Attention.
 * Source of truth: `ecommerce_order_mirrors` only.
 */
export async function syncEcommerceOrderStage(
  event: EcomStagePushEventData,
  deps: EcomStageSyncDeps = {},
): Promise<EcomStageSyncResult> {
  const mode = (deps.getMode ?? getGhlEcomSyncMode)();
  const mutateGhl = canMutateGhlEcom(mode);
  const env = deps.env ?? process.env;
  const db = deps.db ?? getDb();
  const now = (deps.now ?? (() => new Date()))();
  const ghlDeps = deps.ghl ?? { getGhl: ghlGet, putGhl: ghlPut };
  const appendTags = deps.appendContactTags ?? defaultAppendTags;

  const wooOrderId = String(event.wooOrderId ?? "").trim();
  if (!wooOrderId) {
    throw new Error("syncEcommerceOrderStage requires wooOrderId");
  }

  assertEcomStageConfigDisjoint(env);

  const mirror = await loadEcommerceMirrorByWooOrderId(db, wooOrderId);
  if (!mirror) {
    throw new Error(`ecommerce_order_mirrors row not found for wooOrderId=${wooOrderId}`);
  }

  const requestedStage = event.targetStage ?? null;
  const stagePlan = requestedStage
    ? planEcommerceStageAdvance(mirror.ecommerce_stage, requestedStage)
    : {
        action: "noop" as const,
        reason: "invalid_target" as const,
        fromStage: isEcommerceStage(mirror.ecommerce_stage) ? mirror.ecommerce_stage : null,
        toStage: null,
      };

  // When no explicit target, keep current hub stage (mo_progress / SLA still apply).
  const hubStage: EcommerceStage =
    stagePlan.action === "advance"
      ? stagePlan.toStage
      : isEcommerceStage(mirror.ecommerce_stage)
        ? mirror.ecommerce_stage
        : "order_paid";

  const moProgress =
    buildMoProgressSnapshot(event.moHints) ??
    (mirror.mo_progress as EcomMoProgressSnapshot | null);

  const promisedBy =
    event.promisedByIso != null && event.promisedByIso !== ""
      ? new Date(event.promisedByIso)
      : mirror.promised_by;

  const sla = evaluateNeedsAttentionSla({
    now,
    promisedBy,
    ecommerceStage: hubStage,
  });

  const patch: SyncEcomStageMirrorPatch = {
    updated_at: now,
  };

  if (stagePlan.action === "advance") {
    patch.ecommerce_stage = stagePlan.toStage;
  }
  if (event.moHints) {
    patch.mo_progress = moProgress;
  }
  if (event.katanaSoId !== undefined) {
    patch.katana_so_id = event.katanaSoId;
  }
  if (event.katanaMoIds !== undefined) {
    patch.katana_mo_ids = event.katanaMoIds;
  }
  if (event.trackingOrBol !== undefined) {
    patch.tracking_or_bol = event.trackingOrBol;
  }
  if (event.promisedByIso !== undefined) {
    patch.promised_by =
      event.promisedByIso && !Number.isNaN(new Date(event.promisedByIso).getTime())
        ? new Date(event.promisedByIso)
        : null;
  }
  if (sla.breached) {
    patch.needs_attention_at = mirror.needs_attention_at ?? now;
  }

  let ghlPush: EcomStageSyncResult["ghlPush"] = { skipped: "noop" };
  let needsAttentionTagged = false;

  if (!mutateGhl) {
    logStructured("info", "ghl-ecom-stage-sync-dry-run", {
      wooOrderId,
      hubStage,
      stagePlanAction: stagePlan.action,
      slaBreached: sla.breached,
      opportunityPresent: Boolean(mirror.ghl_opportunity_id),
    });
    ghlPush = { skipped: "log_mode" };
  } else {
    const opportunityId = mirror.ghl_opportunity_id?.trim() ?? "";
    const pushedRank = rankOfEcommerceStage(mirror.ghl_stage_pushed);
    const hubRank = rankOfEcommerceStage(hubStage);
    const targetGhlStage: EcommerceStage | null =
      stagePlan.action === "advance"
        ? rankOfEcommerceStage(stagePlan.toStage) > pushedRank
          ? stagePlan.toStage
          : null
        : requestedStage &&
            isEcommerceStage(requestedStage) &&
            stagePlan.reason === "already_at_or_past" &&
            hubRank > pushedRank &&
            hubRank > rankOfEcommerceStage("order_paid")
          ? hubStage
          : null;

    if (!opportunityId) {
      ghlPush = { skipped: "no_opportunity" };
    } else if (targetGhlStage) {
      if (ecomStageIdFor(targetGhlStage, env) === null) {
        ghlPush = { moved: false, reason: "stage_unconfigured" };
      } else {
        ghlPush = await moveEcomOpportunityStage(
          { opportunityId, targetStage: targetGhlStage, env },
          ghlDeps,
        );
        if (ghlPush.moved || ghlPush.reason === "already_at_or_past") {
          patch.ghl_stage_pushed = targetGhlStage;
          patch.ghl_stage_pushed_at = now;
        }
      }
    } else {
      ghlPush = { skipped: "noop" };
    }

    if (sla.breached && mirror.ghl_contact_id?.trim()) {
      await appendTags(mirror.ghl_contact_id.trim(), [NEEDS_ATTENTION_TAG]);
      needsAttentionTagged = true;
    }
  }

  await persistEcommerceMirrorPatch(db, mirror.id, patch);

  // Best-effort Woo dispatch note writeback when advancing into `dispatched`.
  // Strictly try/catch so Woo errors NEVER block or fail GHL stage sync.
  let wooWriteback: WooDispatchWritebackResult | null = null;
  if (stagePlan.action === "advance" && stagePlan.toStage === "dispatched") {
    const doWriteback = deps.writeWooDispatch ?? writeWooDispatchUpdate;
    try {
      wooWriteback = await doWriteback({
        wooOrderId,
        trackingOrBol: event.trackingOrBol ?? mirror.tracking_or_bol ?? null,
        katanaSoId: event.katanaSoId ?? mirror.katana_so_id ?? null,
        katanaMoIds: event.katanaMoIds ?? mirror.katana_mo_ids ?? null,
        env,
      });
    } catch (wbErr) {
      const msg = wbErr instanceof Error ? wbErr.message : String(wbErr);
      logStructured("warn", "ecom-stage-sync-woo-writeback-caught", {
        wooOrderId,
        error: msg.slice(0, 200),
      });
      wooWriteback = { ok: false, mode: "note_only", error: msg };
    }
  }

  return {
    ok: true,
    mode,
    dryRun: !mutateGhl,
    wooOrderId,
    mirrorId: mirror.id,
    stagePlan,
    hubStage,
    ghlPush,
    sla,
    needsAttentionTagged,
    moProgress: moProgress ?? null,
    ...(wooWriteback ? { wooWriteback } : {}),
  };
}

/** Re-export KatanaMoStatusInput for callers composing moHints. */
export type { KatanaMoStatusInput };
