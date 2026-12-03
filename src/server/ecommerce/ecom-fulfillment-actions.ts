/**
 * Packet ghl-ecom-6 — ASC 606 fulfillment / pickup recognition + carrier flip.
 *
 * Transfer-of-control triggers only:
 *  - Scottsdale pickup confirmation → recognize + advance to `delivered`
 *  - Solana Beach pickup → mirror/GHL only; zero Arizona QBO
 *  - FedEx LTL tender / Factory Delivery completion → recognize at dispatch/delivery
 *
 * Never rolls back paid Woo orders or QBO entries when GHL stage push fails.
 */

import { eq } from "drizzle-orm";
import { logStructured } from "@/lib/log/structured";
import { getDb, type MiddlewareDb } from "@/server/db/client";
import {
  ecommerce_order_mirrors,
  type EcommerceOrderMirrorRow,
} from "@/server/db/schema";
import {
  canAdvanceEcommerceStage,
  isEcomFulfillmentMode,
  isEcommerceStage,
  pickupRecognitionGate,
  type EcommerceStage,
  type EcomFulfillmentMode,
  ECOM_SOLANA_EXCLUDED_CODE,
  ECOM_SOLANA_SKIP_REASON,
} from "@/server/ecommerce/ecom-order-stage";
import {
  loadEcommerceMirrorByWooOrderId,
  syncEcommerceOrderStage,
  type EcomStageSyncDeps,
  type EcomStageSyncResult,
} from "@/server/ecommerce/ecom-stage-sync";
import {
  findQboJournalEntryByDocNumber,
  postQboCustomerDepositJournalEntry,
} from "@/server/integrations/qbo/client";
import {
  buildShipmentRecognitionEntry,
  type Asc606Decision,
  type Asc606PostDecision,
} from "@/server/ledger/asc606-handlers";
import { loadArizonaGaapLedgerConfig } from "@/server/ledger/arizona-gaap-config";
import type {
  ArizonaGaapAccountRefs,
  ArizonaGaapLedgerConfig,
} from "@/server/ledger/arizona-gaap-accounts";
import {
  canPostToQbo,
  getLedgerMode,
  type LedgerPipelineMode,
} from "@/server/pipeline/ledger-mode";
import { accountingDate } from "@/server/ledger/customer-deposit";
import {
  applyFulfillmentCarrierModeOverride,
  type FulfillmentCarrierMode,
} from "@/types/freight";

/** Canonical DocNumber for idempotent ASC 606 recognition JEs. */
export function recognitionDocNumber(wooOrderId: string): string {
  return `ASC606-WOO-${wooOrderId.trim()}`;
}

export type RecognitionAmounts = {
  productRevenueCents: number;
  shippingRevenueCents: number;
  manufacturingCostCents: number;
  salesTaxCents?: number;
  qboCustomerId?: string | null;
};

export type EmbedActorAudit = {
  ghlUserId?: string | null;
  ghlUserEmail?: string | null;
  confirmed: boolean;
};

export type CarrierFlipPlan =
  | {
      ok: true;
      fromMode: "FEDEX_LTL" | "FACTORY_DELIVERY_TEAM";
      toMode: "FEDEX_LTL" | "FACTORY_DELIVERY_TEAM";
      shippingAmountCents: number;
      /** Live QBO AcctNum documented in SOP; Hub resolves by name → AccountRef. */
      expectedIncomeAcctNum: "321" | null;
      expectedClassId: "826665" | null;
    }
  | {
      ok: false;
      reason:
        | "not_ship_mode"
        | "already_dispatched_or_later"
        | "invalid_target"
        | "invalid_shipping_cents";
    };

export type PickupActionPlan =
  | {
      action: "recognize_and_deliver";
      mode: "SCOTTSDALE_PICKUP" | "FACTORY_WILL_CALL_PHOENIX";
      targetStage: "delivered";
      carrierModeForBuilder: FulfillmentCarrierMode;
    }
  | {
      action: "deliver_skip_qbo";
      mode: "SOLANA_BEACH_PICKUP";
      targetStage: "delivered";
      skipped: typeof ECOM_SOLANA_SKIP_REASON;
      code: typeof ECOM_SOLANA_EXCLUDED_CODE;
    }
  | {
      action: "reject";
      reason:
        | "not_pickup_mode"
        | "already_delivered"
        | "stage_not_ready"
        | "confirm_required"
        | "actor_required";
    };

export type ShipRecognizePlan =
  | {
      action: "recognize";
      mode: "FEDEX_LTL" | "FACTORY_DELIVERY_TEAM";
      targetStage: "dispatched" | "delivered";
      carrierModeForBuilder: FulfillmentCarrierMode;
      factoryDeliveryClassRequired: boolean;
    }
  | {
      action: "reject";
      reason:
        | "not_ship_mode"
        | "already_recognized_stage"
        | "confirm_required"
        | "actor_required"
        | "invalid_amounts";
    };

/** Map mirror fulfillment to ASC 606 builder carrier mode (pickups → FEDEX_LTL path). */
export function carrierModeForRecognition(
  mode: EcomFulfillmentMode,
): FulfillmentCarrierMode {
  return mode === "FACTORY_DELIVERY_TEAM" ? "FACTORY_DELIVERY_TEAM" : "FEDEX_LTL";
}

export function planCarrierModeFlip(input: {
  fulfillmentMode: string | null | undefined;
  ecommerceStage: string | null | undefined;
  nextMode: FulfillmentCarrierMode;
  shippingAmountCents: number;
}): CarrierFlipPlan {
  if (
    input.fulfillmentMode !== "FEDEX_LTL" &&
    input.fulfillmentMode !== "FACTORY_DELIVERY_TEAM"
  ) {
    return { ok: false, reason: "not_ship_mode" };
  }
  if (!isEcommerceStage(input.ecommerceStage)) {
    return { ok: false, reason: "already_dispatched_or_later" };
  }
  const rankReady =
    input.ecommerceStage === "order_paid" ||
    input.ecommerceStage === "queued_factory" ||
    input.ecommerceStage === "in_production" ||
    input.ecommerceStage === "qc_ready";
  if (!rankReady) {
    return { ok: false, reason: "already_dispatched_or_later" };
  }
  if (input.nextMode !== "FEDEX_LTL" && input.nextMode !== "FACTORY_DELIVERY_TEAM") {
    return { ok: false, reason: "invalid_target" };
  }
  if (
    typeof input.shippingAmountCents !== "number" ||
    !Number.isSafeInteger(input.shippingAmountCents) ||
    input.shippingAmountCents < 0
  ) {
    return { ok: false, reason: "invalid_shipping_cents" };
  }
  const routed = applyFulfillmentCarrierModeOverride({
    current: {
      fulfillmentCarrierMode: input.fulfillmentMode,
      shippingAmountCents: input.shippingAmountCents,
    },
    nextMode: input.nextMode,
  });
  return {
    ok: true,
    fromMode: input.fulfillmentMode,
    toMode: routed.fulfillmentCarrierMode,
    shippingAmountCents: routed.shippingAmountCents,
    expectedIncomeAcctNum:
      routed.fulfillmentCarrierMode === "FACTORY_DELIVERY_TEAM" ? "321" : null,
    expectedClassId:
      routed.fulfillmentCarrierMode === "FACTORY_DELIVERY_TEAM" ? "826665" : null,
  };
}

export function planMarkPickedUp(input: {
  fulfillmentMode: string | null | undefined;
  ecommerceStage: string | null | undefined;
  actor: EmbedActorAudit;
}): PickupActionPlan {
  if (!input.actor.confirmed) {
    return { action: "reject", reason: "confirm_required" };
  }
  if (!input.actor.ghlUserId?.trim() && !input.actor.ghlUserEmail?.trim()) {
    return { action: "reject", reason: "actor_required" };
  }
  if (!isEcomFulfillmentMode(input.fulfillmentMode)) {
    return { action: "reject", reason: "not_pickup_mode" };
  }
  if (
    input.fulfillmentMode !== "SCOTTSDALE_PICKUP" &&
    input.fulfillmentMode !== "SOLANA_BEACH_PICKUP" &&
    input.fulfillmentMode !== "FACTORY_WILL_CALL_PHOENIX"
  ) {
    return { action: "reject", reason: "not_pickup_mode" };
  }
  if (input.ecommerceStage === "delivered") {
    return { action: "reject", reason: "already_delivered" };
  }
  if (!isEcommerceStage(input.ecommerceStage)) {
    return { action: "reject", reason: "stage_not_ready" };
  }
  // Allow from qc_ready or later (dispatched rare for pickup) — also qc_ready-bound ops.
  const ready =
    input.ecommerceStage === "qc_ready" ||
    input.ecommerceStage === "dispatched" ||
    input.ecommerceStage === "in_production" ||
    input.ecommerceStage === "queued_factory" ||
    input.ecommerceStage === "order_paid";
  if (!ready || !canAdvanceEcommerceStage(input.ecommerceStage, "delivered")) {
    return { action: "reject", reason: "stage_not_ready" };
  }

  const gate = pickupRecognitionGate(input.fulfillmentMode);
  if (!gate.recognize) {
    return {
      action: "deliver_skip_qbo",
      mode: "SOLANA_BEACH_PICKUP",
      targetStage: "delivered",
      skipped: gate.skipped,
      code: gate.code,
    };
  }
  const pickupMode =
    input.fulfillmentMode === "FACTORY_WILL_CALL_PHOENIX"
      ? ("FACTORY_WILL_CALL_PHOENIX" as const)
      : ("SCOTTSDALE_PICKUP" as const);
  return {
    action: "recognize_and_deliver",
    mode: pickupMode,
    targetStage: "delivered",
    carrierModeForBuilder: carrierModeForRecognition(pickupMode),
  };
}

export function planShipRecognition(input: {
  fulfillmentMode: string | null | undefined;
  ecommerceStage: string | null | undefined;
  targetStage: "dispatched" | "delivered";
  actor: EmbedActorAudit;
  amounts: RecognitionAmounts;
}): ShipRecognizePlan {
  if (!input.actor.confirmed) {
    return { action: "reject", reason: "confirm_required" };
  }
  if (!input.actor.ghlUserId?.trim() && !input.actor.ghlUserEmail?.trim()) {
    return { action: "reject", reason: "actor_required" };
  }
  if (
    input.fulfillmentMode !== "FEDEX_LTL" &&
    input.fulfillmentMode !== "FACTORY_DELIVERY_TEAM"
  ) {
    return { action: "reject", reason: "not_ship_mode" };
  }
  if (!isEcommerceStage(input.ecommerceStage)) {
    return { action: "reject", reason: "already_recognized_stage" };
  }
  if (!canAdvanceEcommerceStage(input.ecommerceStage, input.targetStage)) {
    return { action: "reject", reason: "already_recognized_stage" };
  }
  const { productRevenueCents, shippingRevenueCents, manufacturingCostCents } =
    input.amounts;
  for (const [label, cents] of [
    ["productRevenueCents", productRevenueCents],
    ["shippingRevenueCents", shippingRevenueCents],
    ["manufacturingCostCents", manufacturingCostCents],
  ] as const) {
    if (typeof cents !== "number" || !Number.isSafeInteger(cents) || cents < 0) {
      return { action: "reject", reason: "invalid_amounts" };
    }
    void label;
  }
  return {
    action: "recognize",
    mode: input.fulfillmentMode,
    targetStage: input.targetStage,
    carrierModeForBuilder: carrierModeForRecognition(input.fulfillmentMode),
    factoryDeliveryClassRequired: input.fulfillmentMode === "FACTORY_DELIVERY_TEAM",
  };
}

/** Pure: build ASC 606 decision for a recognition event (no I/O). */
export function buildRecognitionDecision(input: {
  wooOrderId: string;
  sagaKey: string;
  txnDate: string;
  note: string;
  amounts: RecognitionAmounts;
  carrierMode: FulfillmentCarrierMode;
  accounts: Pick<
    ArizonaGaapAccountRefs,
    | "unearnedRevenue"
    | "productSales"
    | "shippingIncomeCarrier"
    | "factoryDeliveryTeamIncome"
    | "cogsMaterials"
    | "finishedGoodsInventory"
  >;
  factoryDeliveryClassId?: string | null;
}): Asc606Decision {
  return buildShipmentRecognitionEntry({
    sagaKey: input.sagaKey,
    txnDate: input.txnDate,
    note: input.note,
    productRevenueCents: input.amounts.productRevenueCents,
    shippingRevenueCents: input.amounts.shippingRevenueCents,
    manufacturingCostCents: input.amounts.manufacturingCostCents,
    fulfillmentCarrierMode: input.carrierMode,
    accounts: input.accounts,
    qboCustomerId: input.amounts.qboCustomerId,
    factoryDeliveryClassId: input.factoryDeliveryClassId,
  });
}

export type QboRecognitionOutcome =
  | {
      outcome: "posted" | "idempotent_hit" | "dry_run";
      docNumber: string;
      requestId?: string;
      journalEntryId?: string | null;
      decision?: Asc606PostDecision;
      wooLedgerMode: LedgerPipelineMode;
      qboLedgerMode: LedgerPipelineMode;
    }
  | {
      outcome: "skipped_solana";
      skipped: typeof ECOM_SOLANA_SKIP_REASON;
      code: typeof ECOM_SOLANA_EXCLUDED_CODE;
    }
  | { outcome: "skipped_nothing_to_recognize" }
  | { outcome: "skipped_missing_gaap_config" };

export type FulfillmentActionDeps = {
  db?: MiddlewareDb;
  stageSync?: EcomStageSyncDeps;
  loadGaapConfig?: () => Promise<ArizonaGaapLedgerConfig | null>;
  findExistingByDocNumber?: typeof findQboJournalEntryByDocNumber;
  postJournalEntry?: typeof postQboCustomerDepositJournalEntry;
  canPost?: (lane: "woo") => boolean;
  getWooMode?: () => LedgerPipelineMode;
  getQboMode?: () => LedgerPipelineMode;
  now?: () => Date;
  env?: Record<string, string | undefined>;
};

async function persistFulfillmentMode(
  db: MiddlewareDb,
  mirrorId: string,
  mode: EcomFulfillmentMode,
  now: Date,
): Promise<void> {
  await db
    .update(ecommerce_order_mirrors)
    .set({ fulfillment_mode: mode, updated_at: now })
    .where(eq(ecommerce_order_mirrors.id, mirrorId));
}

async function postOrDryRecognition(input: {
  wooOrderId: string;
  correlationKey: string;
  amounts: RecognitionAmounts;
  carrierMode: FulfillmentCarrierMode;
  note: string;
  deps: FulfillmentActionDeps;
}): Promise<QboRecognitionOutcome> {
  const env = input.deps.env ?? process.env;
  const wooMode = (input.deps.getWooMode ?? (() => getLedgerMode("woo", env)))();
  const qboMode = (input.deps.getQboMode ?? (() => getLedgerMode("qbo", env)))();
  const allowPost =
    (input.deps.canPost ?? ((lane: "woo") => canPostToQbo(lane, env)))("woo");

  const config = await (input.deps.loadGaapConfig ?? loadArizonaGaapLedgerConfig)();
  if (!config) {
    return { outcome: "skipped_missing_gaap_config" };
  }

  const docNumber = recognitionDocNumber(input.wooOrderId);
  const now = (input.deps.now ?? (() => new Date()))();
  const decision = buildRecognitionDecision({
    wooOrderId: input.wooOrderId,
    sagaKey: input.correlationKey,
    txnDate: accountingDate(now.getTime()),
    note: input.note,
    amounts: input.amounts,
    carrierMode: input.carrierMode,
    accounts: config.accounts,
    factoryDeliveryClassId: config.classes.factoryDelivery,
  });

  if (decision.outcome === "skip") {
    return { outcome: "skipped_nothing_to_recognize" };
  }

  if (!allowPost) {
    logStructured("info", "ecom-fulfillment-recognition", {
      event: "ledger_dry_run",
      wooOrderId: input.wooOrderId,
      docNumber,
      wooLedgerMode: wooMode,
      qboLedgerMode: qboMode,
      carrierMode: input.carrierMode,
      debitCents: decision.debitCents,
      factoryDeliveryClassId: config.classes.factoryDelivery,
    });
    return {
      outcome: "dry_run",
      docNumber,
      requestId: decision.requestId,
      decision,
      wooLedgerMode: wooMode,
      qboLedgerMode: qboMode,
    };
  }

  const findExisting =
    input.deps.findExistingByDocNumber ?? findQboJournalEntryByDocNumber;
  const existing = await findExisting(docNumber);
  if (existing) {
    return {
      outcome: "idempotent_hit",
      docNumber,
      journalEntryId: existing.id,
      wooLedgerMode: wooMode,
      qboLedgerMode: qboMode,
    };
  }

  const post = input.deps.postJournalEntry ?? postQboCustomerDepositJournalEntry;
  const body = {
    ...decision.body,
    DocNumber: docNumber,
  };
  const posted = await post(body as Record<string, unknown>, {
    requestId: decision.requestId,
  });
  return {
    outcome: "posted",
    docNumber,
    requestId: decision.requestId,
    journalEntryId: posted.journalEntryId,
    decision,
    wooLedgerMode: wooMode,
    qboLedgerMode: qboMode,
  };
}

export type MarkPickedUpResult = {
  ok: true;
  plan: Exclude<PickupActionPlan, { action: "reject" }>;
  mirror: EcommerceOrderMirrorRow;
  qbo: QboRecognitionOutcome;
  stageSync: EcomStageSyncResult | null;
  actor: EmbedActorAudit;
};

export async function markEcommerceOrderPickedUp(input: {
  wooOrderId: string;
  actor: EmbedActorAudit;
  amounts: RecognitionAmounts;
  deps?: FulfillmentActionDeps;
}): Promise<MarkPickedUpResult | { ok: false; reason: string; plan: PickupActionPlan }> {
  const deps = input.deps ?? {};
  const db = deps.db ?? getDb();
  const wooOrderId = input.wooOrderId.trim();
  const mirror = await loadEcommerceMirrorByWooOrderId(db, wooOrderId);
  if (!mirror) {
    return {
      ok: false,
      reason: "mirror_not_found",
      plan: { action: "reject", reason: "stage_not_ready" },
    };
  }

  const plan = planMarkPickedUp({
    fulfillmentMode: mirror.fulfillment_mode,
    ecommerceStage: mirror.ecommerce_stage,
    actor: input.actor,
  });
  if (plan.action === "reject") {
    return { ok: false, reason: plan.reason, plan };
  }

  logStructured("info", "ecom-fulfillment-pickup", {
    event: "mark_picked_up",
    wooOrderId,
    mode: plan.mode,
    action: plan.action,
    ghlUserId: input.actor.ghlUserId ?? null,
    ghlUserEmail: input.actor.ghlUserEmail ?? null,
  });

  let qbo: QboRecognitionOutcome;
  if (plan.action === "deliver_skip_qbo") {
    qbo = {
      outcome: "skipped_solana",
      skipped: plan.skipped,
      code: plan.code,
    };
    logStructured("info", "ecom-fulfillment-pickup", {
      event: "skipped_solana_beach_separate_books",
      wooOrderId,
      skipped: plan.skipped,
      code: plan.code,
    });
  } else {
    qbo = await postOrDryRecognition({
      wooOrderId,
      correlationKey: mirror.correlation_key,
      amounts: input.amounts,
      carrierMode: plan.carrierModeForBuilder,
      note:
        plan.mode === "FACTORY_WILL_CALL_PHOENIX"
          ? `WOO-${wooOrderId} Phoenix Factory Will Call ASC 606 recognition`
          : `WOO-${wooOrderId} Scottsdale pickup ASC 606 recognition`,
      deps,
    });
  }

  // Advance mirror + GHL after QBO attempt. GHL failures throw for retry — never undo QBO/Woo.
  let stageSync: EcomStageSyncResult | null = null;
  try {
    stageSync = await syncEcommerceOrderStage(
      { wooOrderId, targetStage: plan.targetStage },
      deps.stageSync ?? { db },
    );
  } catch (err) {
    logStructured("error", "ecom-fulfillment-pickup", {
      event: "ghl_stage_push_failed_after_recognition",
      wooOrderId,
      qboOutcome: qbo.outcome,
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }

  const refreshed = await loadEcommerceMirrorByWooOrderId(db, wooOrderId);
  return {
    ok: true,
    plan,
    mirror: refreshed ?? mirror,
    qbo,
    stageSync,
    actor: input.actor,
  };
}

export type FlipCarrierResult = {
  ok: true;
  plan: Extract<CarrierFlipPlan, { ok: true }>;
  mirror: EcommerceOrderMirrorRow;
};

export async function flipEcommerceCarrierMode(input: {
  wooOrderId: string;
  nextMode: FulfillmentCarrierMode;
  shippingAmountCents: number;
  actor: EmbedActorAudit;
  deps?: FulfillmentActionDeps;
}): Promise<
  | FlipCarrierResult
  | { ok: false; reason: string; plan: CarrierFlipPlan }
> {
  if (!input.actor.confirmed) {
    return {
      ok: false,
      reason: "confirm_required",
      plan: { ok: false, reason: "invalid_target" },
    };
  }
  if (!input.actor.ghlUserId?.trim() && !input.actor.ghlUserEmail?.trim()) {
    return {
      ok: false,
      reason: "actor_required",
      plan: { ok: false, reason: "invalid_target" },
    };
  }

  const deps = input.deps ?? {};
  const db = deps.db ?? getDb();
  const now = (deps.now ?? (() => new Date()))();
  const wooOrderId = input.wooOrderId.trim();
  const mirror = await loadEcommerceMirrorByWooOrderId(db, wooOrderId);
  if (!mirror) {
    return {
      ok: false,
      reason: "mirror_not_found",
      plan: { ok: false, reason: "not_ship_mode" },
    };
  }

  const plan = planCarrierModeFlip({
    fulfillmentMode: mirror.fulfillment_mode,
    ecommerceStage: mirror.ecommerce_stage,
    nextMode: input.nextMode,
    shippingAmountCents: input.shippingAmountCents,
  });
  if (!plan.ok) {
    return { ok: false, reason: plan.reason, plan };
  }

  await persistFulfillmentMode(db, mirror.id, plan.toMode, now);
  logStructured("info", "ecom-fulfillment-carrier-flip", {
    event: "carrier_mode_flipped",
    wooOrderId,
    fromMode: plan.fromMode,
    toMode: plan.toMode,
    shippingAmountCents: plan.shippingAmountCents,
    expectedIncomeAcctNum: plan.expectedIncomeAcctNum,
    expectedClassId: plan.expectedClassId,
    ghlUserId: input.actor.ghlUserId ?? null,
    ghlUserEmail: input.actor.ghlUserEmail ?? null,
  });

  const refreshed = await loadEcommerceMirrorByWooOrderId(db, wooOrderId);
  return { ok: true, plan, mirror: refreshed ?? { ...mirror, fulfillment_mode: plan.toMode } };
}

export type RecognizeShipmentResult = {
  ok: true;
  plan: Extract<ShipRecognizePlan, { action: "recognize" }>;
  mirror: EcommerceOrderMirrorRow;
  qbo: QboRecognitionOutcome;
  stageSync: EcomStageSyncResult | null;
};

export async function recognizeEcommerceShipment(input: {
  wooOrderId: string;
  targetStage: "dispatched" | "delivered";
  actor: EmbedActorAudit;
  amounts: RecognitionAmounts;
  trackingOrBol?: string | null;
  deps?: FulfillmentActionDeps;
}): Promise<
  | RecognizeShipmentResult
  | { ok: false; reason: string; plan: ShipRecognizePlan }
> {
  const deps = input.deps ?? {};
  const db = deps.db ?? getDb();
  const wooOrderId = input.wooOrderId.trim();
  const mirror = await loadEcommerceMirrorByWooOrderId(db, wooOrderId);
  if (!mirror) {
    return {
      ok: false,
      reason: "mirror_not_found",
      plan: { action: "reject", reason: "not_ship_mode" },
    };
  }

  const plan = planShipRecognition({
    fulfillmentMode: mirror.fulfillment_mode,
    ecommerceStage: mirror.ecommerce_stage,
    targetStage: input.targetStage,
    actor: input.actor,
    amounts: input.amounts,
  });
  if (plan.action === "reject") {
    return { ok: false, reason: plan.reason, plan };
  }

  const qbo = await postOrDryRecognition({
    wooOrderId,
    correlationKey: mirror.correlation_key,
    amounts: input.amounts,
    carrierMode: plan.carrierModeForBuilder,
    note: `WOO-${wooOrderId} ${plan.mode} ASC 606 recognition (${input.targetStage})`,
    deps,
  });

  let stageSync: EcomStageSyncResult | null = null;
  try {
    stageSync = await syncEcommerceOrderStage(
      {
        wooOrderId,
        targetStage: plan.targetStage,
        trackingOrBol: input.trackingOrBol,
      },
      deps.stageSync ?? { db },
    );
  } catch (err) {
    logStructured("error", "ecom-fulfillment-ship", {
      event: "ghl_stage_push_failed_after_recognition",
      wooOrderId,
      qboOutcome: qbo.outcome,
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }

  const refreshed = await loadEcommerceMirrorByWooOrderId(db, wooOrderId);
  return {
    ok: true,
    plan,
    mirror: refreshed ?? mirror,
    qbo,
    stageSync,
  };
}
