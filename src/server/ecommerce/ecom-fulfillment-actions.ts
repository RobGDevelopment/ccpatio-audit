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

import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { logStructured } from "@/lib/log/structured";
import { sendOhCrapAlert } from "@/server/alerts/oh-crap";
import { getDb, type MiddlewareDb } from "@/server/db/client";
import {
  deposit_relief_entries,
  ecommerce_order_mirrors,
  pos_receipts,
  saga_runs,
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
  assertDepositReliefAllowed,
  depositReliefDocNumber,
  getDepositReliefMode,
  type DepositReliefHoldReason,
  type DepositReliefMode,
} from "@/server/ledger/deposit-relief-gate";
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
  docNumber?: string;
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
  expectedCustomerDepositAccountId?: string | null;
  factoryDeliveryClassId?: string | null;
}): Asc606Decision {
  return buildShipmentRecognitionEntry({
    sagaKey: input.sagaKey,
    txnDate: input.txnDate,
    docNumber: input.docNumber,
    note: input.note,
    productRevenueCents: input.amounts.productRevenueCents,
    shippingRevenueCents: input.amounts.shippingRevenueCents,
    manufacturingCostCents: input.amounts.manufacturingCostCents,
    fulfillmentCarrierMode: input.carrierMode,
    accounts: input.accounts,
    expectedCustomerDepositAccountId: input.expectedCustomerDepositAccountId,
    qboCustomerId: input.amounts.qboCustomerId,
    factoryDeliveryClassId: input.factoryDeliveryClassId,
  });
}

export type OriginDepositBaselineResult =
  | {
      verified: true;
      originDepositRef: string;
      depositCents: number | null;
    }
  | {
      verified: false;
      originDepositRef: null;
      detail: string;
    };

export type QboRecognitionOutcome =
  | {
      outcome: "posted" | "idempotent_hit" | "dry_run";
      docNumber: string;
      requestId?: string;
      journalEntryId?: string | null;
      decision?: Asc606PostDecision;
      wooLedgerMode: LedgerPipelineMode;
      qboLedgerMode: LedgerPipelineMode;
      depositReliefMode?: DepositReliefMode;
    }
  | {
      outcome: "held";
      reason: DepositReliefHoldReason;
      message: string;
      detail: string;
      docNumber: string;
      requestId?: string;
      decision?: Asc606PostDecision;
      persisted: boolean;
      wooLedgerMode: LedgerPipelineMode;
      qboLedgerMode: LedgerPipelineMode;
      depositReliefMode: DepositReliefMode;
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
  verifyOriginDeposit?: (input: {
    wooOrderId: string;
    correlationKey: string;
    ghlOpportunityId: string | null;
    quoteRef: string | null;
  }) => Promise<OriginDepositBaselineResult>;
  alert?: typeof sendOhCrapAlert;
  canPost?: (lane: "woo") => boolean;
  getWooMode?: () => LedgerPipelineMode;
  getQboMode?: () => LedgerPipelineMode;
  now?: () => Date;
  env?: Record<string, string | undefined>;
};

function getPgErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === "string" && direct.length > 0) return direct;
  const cause = (error as { cause?: unknown }).cause;
  if (cause && typeof cause === "object") {
    const nested = (cause as { code?: unknown }).code;
    if (typeof nested === "string" && nested.length > 0) return nested;
  }
  return null;
}

function isSchemaUnavailableError(error: unknown): boolean {
  const code = getPgErrorCode(error);
  return code === "42P01" || code === "42703";
}

/**
 * Verifies that Hub recorded an origin deposit baseline in Postgres (`pos_receipts`
 * or `saga_runs`) for this order before allowing Customer Deposits relief in QBO.
 * Fails closed (`verified: false`) if no posted baseline exists or if schema is unavailable.
 */
export async function verifyHubOriginDepositBaseline(
  db: MiddlewareDb,
  input: {
    wooOrderId: string;
    correlationKey: string;
    ghlOpportunityId: string | null;
    quoteRef: string | null;
  },
): Promise<OriginDepositBaselineResult> {
  const wooId = input.wooOrderId.trim();
  const orderRefs = [...new Set([`WOO-${wooId}`, wooId].filter(Boolean))];
  const quoteRefs = [
    ...new Set(
      [
        input.quoteRef?.trim() || null,
        `GHL-WOO-${wooId}`,
        `WOO-${wooId}`,
        input.ghlOpportunityId?.trim() ? `GHL-${input.ghlOpportunityId.trim()}` : null,
      ].filter((v): v is string => Boolean(v)),
    ),
  ];

  // 1. Check posted pos_receipts with a QBO JournalEntry ID.
  try {
    const [receipt] = await db
      .select({
        id: pos_receipts.id,
        amount_cents: pos_receipts.amount_cents,
        qbo_journal_entry_id: pos_receipts.qbo_journal_entry_id,
      })
      .from(pos_receipts)
      .where(
        and(
          eq(pos_receipts.status, "posted"),
          isNotNull(pos_receipts.qbo_journal_entry_id),
          or(
            inArray(pos_receipts.clover_order_id, orderRefs),
            inArray(pos_receipts.quote_ref, quoteRefs),
          ),
        ),
      )
      .limit(1);

    if (receipt?.qbo_journal_entry_id && (receipt.amount_cents ?? 0) > 0) {
      return {
        verified: true,
        originDepositRef: `pos_receipt:${receipt.id}:je:${receipt.qbo_journal_entry_id}`,
        depositCents: receipt.amount_cents ?? null,
      };
    }
  } catch (error) {
    if (isSchemaUnavailableError(error)) {
      logStructured("warn", "ecom-fulfillment-recognition", {
        event: "origin_deposit_pos_receipts_unavailable",
        wooOrderId: wooId,
        pgCode: getPgErrorCode(error),
      });
    } else {
      // Fail closed on unexpected query errors / minimal test DB mocks.
      logStructured("warn", "ecom-fulfillment-recognition", {
        event: "origin_deposit_pos_receipts_lookup_failed",
        wooOrderId: wooId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // 2. Check saga_runs for a completed Hub deposit leg (`woo_order_deposit` / `path_b_woo` / `path_a_cad`).
  const correlationKeys = [
    ...new Set(
      [
        `woo:${wooId}`,
        wooId,
        `path_b:${wooId}`,
        input.correlationKey.trim(),
        input.ghlOpportunityId?.trim() || null,
        input.ghlOpportunityId?.trim() ? `GHL-${input.ghlOpportunityId.trim()}` : null,
        input.quoteRef?.trim() || null,
      ].filter((v): v is string => Boolean(v)),
    ),
  ];

  try {
    const [saga] = await db
      .select({
        saga_type: saga_runs.saga_type,
        correlation_key: saga_runs.correlation_key,
        status: saga_runs.status,
        current_step: saga_runs.current_step,
        deposit_cents: saga_runs.deposit_cents,
        deposit_ref: saga_runs.deposit_ref,
        deposit_recorded_at: saga_runs.deposit_recorded_at,
      })
      .from(saga_runs)
      .where(
        and(
          inArray(saga_runs.saga_type, [
            "woo_order_deposit",
            "path_b_woo",
            "path_a_cad",
          ]),
          inArray(saga_runs.correlation_key, correlationKeys),
          or(
            and(
              eq(saga_runs.status, "COMPLETED"),
              or(
                eq(saga_runs.current_step, "ledger_posted_to_qbo"),
                sql`${saga_runs.deposit_ref} LIKE 'qbo_je:%'`,
              ),
            ),
            and(
              sql`${saga_runs.deposit_cents} > 0`,
              isNotNull(saga_runs.deposit_recorded_at),
            ),
          ),
        ),
      )
      .limit(1);

    if (saga) {
      return {
        verified: true,
        originDepositRef: `saga_run:${saga.saga_type}:${saga.correlation_key}${
          saga.deposit_ref ? `:${saga.deposit_ref}` : ""
        }`,
        depositCents: saga.deposit_cents ?? null,
      };
    }
  } catch (error) {
    if (isSchemaUnavailableError(error)) {
      logStructured("warn", "ecom-fulfillment-recognition", {
        event: "origin_deposit_saga_runs_unavailable",
        wooOrderId: wooId,
        pgCode: getPgErrorCode(error),
      });
    } else {
      logStructured("warn", "ecom-fulfillment-recognition", {
        event: "origin_deposit_saga_runs_lookup_failed",
        wooOrderId: wooId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    verified: false,
    originDepositRef: null,
    detail: `No verified Hub deposit baseline found in pos_receipts or saga_runs for Woo order ${wooId}.`,
  };
}

async function persistDepositReliefRecord(
  db: MiddlewareDb,
  record: {
    docNumber: string;
    wooOrderId: string;
    shipmentId: string;
    correlationKey: string;
    txnDate: string;
    status: "held" | "posted" | "idempotent_hit";
    holdReason: DepositReliefHoldReason | null;
    debitAccountId: string | null;
    debitCents: number;
    qboRequestId: string | null;
    qboJournalEntryId: string | null;
    originDepositRef: string | null;
    entryPayload: Record<string, unknown>;
    detail: string | null;
    postedAt: Date | null;
    now: Date;
  },
): Promise<boolean> {
  if (typeof (db as { insert?: unknown }).insert !== "function") {
    return false;
  }
  try {
    await db
      .insert(deposit_relief_entries)
      .values({
        doc_number: record.docNumber,
        woo_order_id: record.wooOrderId,
        shipment_id: record.shipmentId,
        correlation_key: record.correlationKey,
        txn_date: record.txnDate,
        status: record.status,
        hold_reason: record.holdReason,
        debit_account_id: record.debitAccountId,
        debit_cents: record.debitCents,
        qbo_request_id: record.qboRequestId,
        qbo_journal_entry_id: record.qboJournalEntryId,
        origin_deposit_ref: record.originDepositRef,
        entry_payload: record.entryPayload,
        detail: record.detail,
        posted_at: record.postedAt,
        updated_at: record.now,
      })
      .onConflictDoUpdate({
        target: deposit_relief_entries.doc_number,
        set: {
          status: record.status,
          hold_reason: record.holdReason,
          debit_account_id: record.debitAccountId,
          debit_cents: record.debitCents,
          qbo_request_id: record.qboRequestId,
          qbo_journal_entry_id: record.qboJournalEntryId,
          origin_deposit_ref: record.originDepositRef,
          entry_payload: record.entryPayload,
          detail: record.detail,
          posted_at: record.postedAt,
          updated_at: record.now,
        },
        // A posted row is final: never let a later held/idempotent attempt
        // overwrite its status or wipe its qbo_journal_entry_id.
        setWhere: sql`${deposit_relief_entries.status} <> 'posted'`,
      });
    return true;
  } catch (error) {
    if (isSchemaUnavailableError(error)) {
      logStructured("warn", "ecom-fulfillment-recognition", {
        event: "deposit_relief_table_unavailable_fallback",
        docNumber: record.docNumber,
        status: record.status,
        holdReason: record.holdReason,
        pgCode: getPgErrorCode(error),
      });
      return false;
    }
    logStructured("warn", "ecom-fulfillment-recognition", {
      event: "deposit_relief_persist_failed_nonblocking",
      docNumber: record.docNumber,
      status: record.status,
      holdReason: record.holdReason,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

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
  db: MiddlewareDb;
  wooOrderId: string;
  correlationKey: string;
  ghlOpportunityId: string | null;
  quoteRef?: string | null;
  shipmentId?: string | null;
  amounts: RecognitionAmounts;
  carrierMode: FulfillmentCarrierMode;
  note: string;
  deps: FulfillmentActionDeps;
}): Promise<QboRecognitionOutcome> {
  const env = input.deps.env ?? process.env;
  const wooMode = (input.deps.getWooMode ?? (() => getLedgerMode("woo", env)))();
  const qboMode = (input.deps.getQboMode ?? (() => getLedgerMode("qbo", env)))();
  const depositReliefMode = getDepositReliefMode(env);

  const config = await (input.deps.loadGaapConfig ?? loadArizonaGaapLedgerConfig)();
  if (!config) {
    return { outcome: "skipped_missing_gaap_config" };
  }

  const now = (input.deps.now ?? (() => new Date()))();
  const txnDate = accountingDate(now.getTime());
  const shipmentId = (input.shipmentId ?? "").trim() || "1";
  const docNumber = depositReliefDocNumber({
    quoteRef: input.quoteRef,
    wooOrderId: input.wooOrderId,
    shipmentId,
  });

  const decision = buildRecognitionDecision({
    wooOrderId: input.wooOrderId,
    sagaKey: input.correlationKey,
    txnDate,
    docNumber,
    note: input.note,
    amounts: input.amounts,
    carrierMode: input.carrierMode,
    accounts: config.accounts,
    factoryDeliveryClassId: config.classes.factoryDelivery,
  });

  if (decision.outcome === "skip") {
    return { outcome: "skipped_nothing_to_recognize" };
  }

  const resolvedDebitAccountId = config.accounts.unearnedRevenue;
  const originDeposit = input.deps.verifyOriginDeposit
    ? await input.deps.verifyOriginDeposit({
        wooOrderId: input.wooOrderId,
        correlationKey: input.correlationKey,
        ghlOpportunityId: input.ghlOpportunityId,
        quoteRef: input.quoteRef ?? null,
      })
    : await verifyHubOriginDepositBaseline(input.db, {
        wooOrderId: input.wooOrderId,
        correlationKey: input.correlationKey,
        ghlOpportunityId: input.ghlOpportunityId,
        quoteRef: input.quoteRef ?? null,
      });

  // PR-04: Evaluate pure fail-closed deposit relief gate BEFORE canPostToQbo("woo").
  const gate = assertDepositReliefAllowed({
    txnDate: now,
    resolvedDebitAccountId,
    originDepositVerified: originDeposit.verified,
    env,
  });

  if (!gate.ok) {
    if (gate.reason === "wrong_relief_account") {
      try {
        await (input.deps.alert ?? sendOhCrapAlert)({
          reason: "validation_failed",
          source: "qbo",
          externalId: docNumber,
          message: `PR-04 wrong_relief_account for WOO-${input.wooOrderId}: ${gate.detail}`,
          rawPayload: {
            wooOrderId: input.wooOrderId,
            docNumber,
            txnDate,
            expectedDepositAccountId: gate.expectedDepositAccountId ?? null,
            resolvedDebitAccountId: gate.resolvedDebitAccountId ?? null,
          },
        });
      } catch (alertErr) {
        logStructured("error", "ecom-fulfillment-recognition", {
          event: "oh_crap_alert_failed_on_wrong_relief_account",
          wooOrderId: input.wooOrderId,
          docNumber,
          error: alertErr instanceof Error ? alertErr.message : String(alertErr),
        });
      }
    }

    const persisted = await persistDepositReliefRecord(input.db, {
      docNumber,
      wooOrderId: input.wooOrderId,
      shipmentId,
      correlationKey: input.correlationKey,
      txnDate,
      status: "held",
      holdReason: gate.reason,
      debitAccountId: resolvedDebitAccountId || null,
      debitCents: decision.debitCents,
      qboRequestId: decision.requestId,
      qboJournalEntryId: null,
      originDepositRef: originDeposit.originDepositRef,
      entryPayload: decision.body as unknown as Record<string, unknown>,
      detail: gate.detail,
      postedAt: null,
      now,
    });

    logStructured("info", "ecom-fulfillment-recognition", {
      event: "deposit_relief_held",
      wooOrderId: input.wooOrderId,
      docNumber,
      reason: gate.reason,
      detail: gate.detail,
      persisted,
      wooLedgerMode: wooMode,
      qboLedgerMode: qboMode,
      depositReliefMode,
      carrierMode: input.carrierMode,
      debitCents: decision.debitCents,
      factoryDeliveryClassId: config.classes.factoryDelivery,
    });

    return {
      outcome: "held",
      reason: gate.reason,
      message: `ledger held: ${gate.reason}`,
      detail: gate.detail,
      docNumber,
      requestId: decision.requestId,
      decision,
      persisted,
      wooLedgerMode: wooMode,
      qboLedgerMode: qboMode,
      depositReliefMode,
    };
  }

  // Both DEPOSIT_RELIEF_MODE=live AND master ORDER_PIPELINE_MODE=live (no kill switch) must hold.
  const allowPost =
    (input.deps.canPost ?? ((lane: "woo") => canPostToQbo(lane, env)))("woo");

  if (!allowPost) {
    const detail =
      "Master ORDER_PIPELINE_MODE/woo lane is not live or QBO_LEDGER_KILL_SWITCH is active; entry held.";
    const persisted = await persistDepositReliefRecord(input.db, {
      docNumber,
      wooOrderId: input.wooOrderId,
      shipmentId,
      correlationKey: input.correlationKey,
      txnDate,
      status: "held",
      holdReason: "qbo_lane_not_live",
      debitAccountId: gate.depositAccountId,
      debitCents: decision.debitCents,
      qboRequestId: decision.requestId,
      qboJournalEntryId: null,
      originDepositRef: originDeposit.originDepositRef,
      entryPayload: decision.body as unknown as Record<string, unknown>,
      detail,
      postedAt: null,
      now,
    });

    logStructured("info", "ecom-fulfillment-recognition", {
      event: "deposit_relief_held",
      wooOrderId: input.wooOrderId,
      docNumber,
      reason: "qbo_lane_not_live",
      persisted,
      wooLedgerMode: wooMode,
      qboLedgerMode: qboMode,
      depositReliefMode,
      carrierMode: input.carrierMode,
      debitCents: decision.debitCents,
      factoryDeliveryClassId: config.classes.factoryDelivery,
    });

    return {
      outcome: "held",
      reason: "qbo_lane_not_live",
      message: "ledger held: qbo_lane_not_live",
      detail,
      docNumber,
      requestId: decision.requestId,
      decision,
      persisted,
      wooLedgerMode: wooMode,
      qboLedgerMode: qboMode,
      depositReliefMode,
    };
  }

  // Defense-in-depth: re-assert exact Customer Deposits account ID on the builder itself before POST.
  const verifiedDecision = buildRecognitionDecision({
    wooOrderId: input.wooOrderId,
    sagaKey: input.correlationKey,
    txnDate: gate.txnDate,
    docNumber,
    note: input.note,
    amounts: input.amounts,
    carrierMode: input.carrierMode,
    accounts: config.accounts,
    expectedCustomerDepositAccountId: gate.depositAccountId,
    factoryDeliveryClassId: config.classes.factoryDelivery,
  });
  if (verifiedDecision.outcome === "skip") {
    return { outcome: "skipped_nothing_to_recognize" };
  }

  const findExisting =
    input.deps.findExistingByDocNumber ?? findQboJournalEntryByDocNumber;
  // Recognition is order-level: also adopt a pre-PR-04 JE posted under the
  // legacy `ASC606-WOO-<id>` DocNumber so a re-run never double-relieves deposits.
  const existing =
    (await findExisting(docNumber)) ??
    (await findExisting(recognitionDocNumber(input.wooOrderId)));
  if (existing) {
    await persistDepositReliefRecord(input.db, {
      docNumber,
      wooOrderId: input.wooOrderId,
      shipmentId,
      correlationKey: input.correlationKey,
      txnDate: gate.txnDate,
      status: "idempotent_hit",
      holdReason: null,
      debitAccountId: gate.depositAccountId,
      debitCents: verifiedDecision.debitCents,
      qboRequestId: verifiedDecision.requestId,
      qboJournalEntryId: existing.id,
      originDepositRef: originDeposit.originDepositRef,
      entryPayload: verifiedDecision.body as unknown as Record<string, unknown>,
      detail: "Adopted existing QBO JournalEntry by DocNumber.",
      postedAt: now,
      now,
    });
    return {
      outcome: "idempotent_hit",
      docNumber,
      journalEntryId: existing.id,
      wooLedgerMode: wooMode,
      qboLedgerMode: qboMode,
      depositReliefMode,
    };
  }

  const post = input.deps.postJournalEntry ?? postQboCustomerDepositJournalEntry;
  const body = {
    ...verifiedDecision.body,
    DocNumber: docNumber,
  };
  const posted = await post(body as Record<string, unknown>, {
    requestId: verifiedDecision.requestId,
  });

  await persistDepositReliefRecord(input.db, {
    docNumber,
    wooOrderId: input.wooOrderId,
    shipmentId,
    correlationKey: input.correlationKey,
    txnDate: gate.txnDate,
    status: "posted",
    holdReason: null,
    debitAccountId: gate.depositAccountId,
    debitCents: verifiedDecision.debitCents,
    qboRequestId: verifiedDecision.requestId,
    qboJournalEntryId: posted.journalEntryId,
    originDepositRef: originDeposit.originDepositRef,
    entryPayload: body as unknown as Record<string, unknown>,
    detail: null,
    postedAt: now,
    now,
  });

  return {
    outcome: "posted",
    docNumber,
    requestId: verifiedDecision.requestId,
    journalEntryId: posted.journalEntryId,
    decision: verifiedDecision,
    wooLedgerMode: wooMode,
    qboLedgerMode: qboMode,
    depositReliefMode,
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
  quoteRef?: string | null;
  shipmentId?: string | null;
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
      db,
      wooOrderId,
      correlationKey: mirror.correlation_key,
      ghlOpportunityId: mirror.ghl_opportunity_id,
      quoteRef: input.quoteRef ?? null,
      shipmentId: input.shipmentId ?? "1",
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
  quoteRef?: string | null;
  shipmentId?: string | null;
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
    db,
    wooOrderId,
    correlationKey: mirror.correlation_key,
    ghlOpportunityId: mirror.ghl_opportunity_id,
    quoteRef: input.quoteRef ?? null,
    // Never key the DocNumber on tracking/BOL: dispatched and delivered must
    // share one order-level DocNumber so recognition posts at most once.
    shipmentId: input.shipmentId ?? "1",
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
