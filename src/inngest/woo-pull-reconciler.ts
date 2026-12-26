/**
 * Wave 3B / Packet 2.3 + Look-Ahead 3.2 — 10-minute "Zero-Lost-Order" Woo pull reconciler.
 *
 * Every tick (cron `*\/10 * * * *`, concurrency 1):
 *   1. Webhook health (ALWAYS): any hub order webhook WooCommerce auto-disabled is re-enabled
 *      after a DB health check, at most 2 times per trailing 60 minutes (anti-flap). On the 3rd
 *      the circuit opens: no re-enable, P0 alert, and the pull below keeps draining orders.
 *   2. Order pull (ONLY when ORDER_PIPELINE_MODE=live AND WOO_LIVE_CUTOVER_AT_ISO is set): orders
 *      modified in the last 135 minutes, filtered by the Triple-Lock watermark, are routed into the
 *      SAME xact-locked claim the webhook route uses (paid -> claim + `woo.order.validated`;
 *      cancel / refund of a claimed order -> reversal claim + `woo.order.reversal`).
 * Nothing here deletes anything; every dispatch is deduplicated by `saga_runs` + Inngest event id.
 */
import { and, count, eq, gte, sql } from "drizzle-orm";
import { inngest } from "@/inngest/client";
import { logStructured } from "@/lib/log/structured";
import { sendOhCrapAlert } from "@/server/alerts/oh-crap";
import { getDb } from "@/server/db/client";
import { portal_audit_log } from "@/server/db/schema";
import { getOrderPipelineMode, type OrderPipelineMode } from "@/server/pipeline/mode";
import {
  WOO_DELIVERY_KEY_FIELD,
  WOO_ORDER_EVENT,
  WOO_ORDER_REVERSAL_EVENT,
  wooEventId,
  wooReversalEventId,
} from "@/server/woocommerce/ingress";
import { formatQuarantineAlert, parseWooOrderWebhook } from "@/server/woocommerce/ingress.schema";
import {
  claimWooOrderSaga,
  claimWooReversal,
  classifyWooReversal,
  fp16Of,
  markWooClaimEnqueued,
  markWooReversalEnqueued,
  readWooFulfillClaim,
  type FulfillClaimRow,
  type WooReversalClassification,
} from "@/server/woocommerce/order-saga-claim";
import {
  decideWebhookReenable,
  evaluateReconcileCandidate,
  isHubOrderWebhook,
  readCutoverWatermark,
  RECONCILE_LOOKBACK_MS,
  RECONCILE_MAX_PAGES,
  RECONCILE_STATUSES,
  reconcilerScope,
  WOO_WEBHOOK_AUTO_REENABLED_ACTION,
  WOO_WEBHOOK_CIRCUIT_OPEN_ACTION,
  type CutoverWatermark,
  type ReconcileSkipReason,
} from "@/server/woocommerce/pull-reconciler-policy";
import { quarantineOnce } from "@/server/woocommerce/quarantine-store";
import { hubResolveDeps, resolveWooOrder } from "@/server/woocommerce/sku-resolver";
import { buildQboTaxPassthroughPayload, extractTaxJarTelemetry } from "@/server/woocommerce/taxjar-passthrough";
import {
  detectTestOrderMarkers,
  WOO_TEST_ORDER_EVENT_FIELD,
} from "@/server/woocommerce/test-order-markers";
import {
  activateWooWebhook,
  listWooOrdersModifiedAfter,
  listWooWebhooks,
  type WooWebhookRecord,
} from "@/server/woocommerce/woo-rest-client";

export const WOO_PULL_RECONCILER_FN_ID = "woo-pull-reconciler";
/** Upper bound of new dispatches per tick (Katana tenant is 1 req/s; never stampede it). */
export const RECONCILE_MAX_DISPATCH_PER_TICK = 25;
const PAGE_SIZE = 50;

export type PaidDispatchOutcome = "dispatched" | "deduplicated" | "quarantined" | "held";

export type WooPullReconcilerDeps = {
  getOrderMode: () => OrderPipelineMode;
  env: Record<string, string | undefined>;
  now: () => number;
  listWebhooks: () => Promise<WooWebhookRecord[]>;
  activateWebhook: (id: number) => Promise<void>;
  dbHealthy: () => Promise<boolean>;
  countRecentReenables: (sinceMs: number) => Promise<number>;
  recordWebhookAudit: (input: {
    action: string;
    webhook: WooWebhookRecord;
    summary: string;
  }) => Promise<void>;
  alert: (input: { externalId: string; message: string }) => Promise<void>;
  listOrders: (input: { page: number; modifiedAfterIso: string }) => Promise<Array<Record<string, unknown>>>;
  readFulfillClaim: (wooOrderId: string) => Promise<FulfillClaimRow | null>;
  dispatchPaid: (order: Record<string, unknown>) => Promise<PaidDispatchOutcome>;
  dispatchReversal: (order: Record<string, unknown>, reversal: WooReversalClassification) => Promise<boolean>;
};

export type WebhookHealthResult = {
  ok: boolean;
  error?: string;
  inactive: number;
  reenabled: number[];
  circuitOpen: number[];
  dbUnhealthy: number[];
};

export async function runWebhookHealth(deps: WooPullReconcilerDeps): Promise<WebhookHealthResult> {
  const out: WebhookHealthResult = { ok: true, inactive: 0, reenabled: [], circuitOpen: [], dbUnhealthy: [] };
  let webhooks: WooWebhookRecord[];
  try {
    webhooks = await deps.listWebhooks();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(JSON.stringify({ tag: "woo-reconciler-webhook-list-failed", error: message }));
    return { ...out, ok: false, error: message };
  }
  const inactive = webhooks.filter((w) => isHubOrderWebhook(w) && w.status !== "active");
  out.inactive = inactive.length;
  if (inactive.length === 0) return out;

  const dbHealthy = await deps.dbHealthy();
  let recent = dbHealthy ? await deps.countRecentReenables(deps.now() - 60 * 60_000) : 0;
  for (const webhook of inactive) {
    const decision = decideWebhookReenable({ dbHealthy, reenablesInLastHour: recent });
    if (decision === "REENABLE") {
      await deps.activateWebhook(webhook.id);
      await deps.recordWebhookAudit({
        action: WOO_WEBHOOK_AUTO_REENABLED_ACTION,
        webhook,
        summary: `Auto re-enabled Woo webhook #${webhook.id} (${webhook.topic}) from status "${webhook.status}".`,
      });
      recent += 1;
      out.reenabled.push(webhook.id);
      await deps.alert({
        externalId: `woo-webhook-${webhook.id}`,
        message: `P1: WooCommerce disabled hub webhook #${webhook.id} (${webhook.topic}); auto re-enabled (${recent}/2 in 60m). Pull reconciler covers any gap.`,
      });
    } else if (decision === "CIRCUIT_OPEN") {
      await deps.recordWebhookAudit({
        action: WOO_WEBHOOK_CIRCUIT_OPEN_ACTION,
        webhook,
        summary: `Circuit OPEN: Woo webhook #${webhook.id} disabled again after ${recent} auto re-enables in 60m; left disabled.`,
      });
      out.circuitOpen.push(webhook.id);
      await deps.alert({
        externalId: `woo-webhook-${webhook.id}`,
        message: `P0: WooCommerce hub webhook #${webhook.id} (${webhook.topic}) is flapping (>= 2 auto re-enables in 60m). Circuit OPEN, NOT re-enabled. The 10-minute pull reconciler keeps draining orders; fix the endpoint, then re-enable by hand.`,
      });
    } else {
      out.dbUnhealthy.push(webhook.id);
      await deps.alert({
        externalId: `woo-webhook-${webhook.id}`,
        message: `P0: WooCommerce hub webhook #${webhook.id} is disabled and the hub DB health check failed; not re-enabling.`,
      });
    }
  }
  return out;
}

export type ReconcilePageResult = {
  fetched: number;
  skipped: Partial<Record<ReconcileSkipReason | "already_claimed" | "not_actionable", number>>;
  paid: Partial<Record<PaidDispatchOutcome, number>>;
  reversals: number;
  dispatched: number;
  exhausted: boolean;
};

function bump<K extends string>(rec: Partial<Record<K, number>>, key: K): void {
  rec[key] = (rec[key] ?? 0) + 1;
}

function claimIsDispatchable(claim: FulfillClaimRow | null): boolean {
  if (!claim) return true;
  return claim.status === "PENDING" || (claim.status === "IN_PROGRESS" && claim.current_step === "claimed");
}

export async function reconcileOrdersPage(input: {
  page: number;
  watermark: CutoverWatermark;
  budget: number;
  deps: WooPullReconcilerDeps;
}): Promise<ReconcilePageResult> {
  const { deps, watermark } = input;
  const nowMs = deps.now();
  const orders = await deps.listOrders({
    page: input.page,
    modifiedAfterIso: new Date(nowMs - RECONCILE_LOOKBACK_MS).toISOString(),
  });
  const result: ReconcilePageResult = {
    fetched: orders.length,
    skipped: {},
    paid: {},
    reversals: 0,
    dispatched: 0,
    exhausted: orders.length < PAGE_SIZE,
  };
  for (const order of orders) {
    if (result.dispatched >= input.budget) break;
    const verdict = evaluateReconcileCandidate(order, watermark, nowMs);
    if (!verdict.eligible) {
      bump(result.skipped, verdict.reason);
      continue;
    }
    const wooOrderId = String(order.id);
    const status = String(order.status ?? "").trim().toLowerCase();
    const claim = await deps.readFulfillClaim(wooOrderId);
    const reversal = classifyWooReversal({ id: wooOrderId, status, refunds: order.refunds });

    if (reversal && claim) {
      if (await deps.dispatchReversal(order, reversal)) {
        result.reversals += 1;
        result.dispatched += 1;
      }
      if (reversal.kind !== "partial_refund") continue;
    }
    if (status !== "processing" && status !== "completed") {
      bump(result.skipped, "not_actionable");
      continue;
    }
    if (!claimIsDispatchable(claim)) {
      bump(result.skipped, "already_claimed");
      continue;
    }
    const outcome = await deps.dispatchPaid(order);
    bump(result.paid, outcome);
    if (outcome === "dispatched") result.dispatched += 1;
  }
  return result;
}

export type WooReconcilerStep = {
  run: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
};

export async function runWooPullReconciler(input: {
  step: WooReconcilerStep;
  deps?: WooPullReconcilerDeps;
}) {
  const deps = input.deps ?? defaultWooPullReconcilerDeps();
  const gates = await input.step.run("read-gates", async () => {
    const watermark = readCutoverWatermark(deps.env);
    const orderMode = deps.getOrderMode();
    return {
      orderMode,
      minOrderId: watermark.minOrderId,
      cutoverAtMs: watermark.cutoverAtMs,
      denylist: [...watermark.denylist],
    };
  });
  const watermark: CutoverWatermark = {
    minOrderId: gates.minOrderId,
    cutoverAtMs: gates.cutoverAtMs,
    denylist: new Set(gates.denylist),
  };
  const scope = reconcilerScope({ orderMode: gates.orderMode, watermark });

  const webhookHealth = await input.step.run("webhook-health", () => runWebhookHealth(deps));

  if (!scope.pullOrders) {
    logStructured("info", "woo-reconciler-fail-safe", {
      reason: scope.reason,
      orderMode: gates.orderMode,
    });
    return { ok: true as const, pullOrders: false as const, reason: scope.reason, webhookHealth };
  }

  const pages: ReconcilePageResult[] = [];
  let budget = RECONCILE_MAX_DISPATCH_PER_TICK;
  for (let page = 1; page <= RECONCILE_MAX_PAGES && budget > 0; page += 1) {
    const pageBudget = budget;
    const result = await input.step.run(`reconcile-orders-page-${page}`, () =>
      reconcileOrdersPage({ page, watermark, budget: pageBudget, deps }),
    );
    pages.push(result);
    budget -= result.dispatched;
    if (result.exhausted) break;
  }
  return { ok: true as const, pullOrders: true as const, webhookHealth, pages };
}

// ---------------------------------------------------------------------------
// Default I/O
// ---------------------------------------------------------------------------

async function alertBestEffort(input: { externalId: string; message: string }): Promise<void> {
  const result = await sendOhCrapAlert({
    reason: "unknown",
    source: "woocommerce",
    externalId: input.externalId,
    message: input.message,
    resolutionPath: "/admin/quarantine?source=woocommerce",
  });
  if (!result.ok) {
    console.error(JSON.stringify({ tag: "woo-reconciler-alert-undelivered", externalId: input.externalId, error: result.error }));
  }
}

export async function dispatchReconciledPaidOrder(raw: Record<string, unknown>): Promise<PaidDispatchOutcome> {
  const parsed = parseWooOrderWebhook(raw);
  const externalId = String(raw.id ?? "unknown");
  if (!parsed.ok) {
    const inserted = await quarantineOnce({ externalId, rawPayload: raw, issues: parsed.issues, status: "pending_review" });
    if (inserted === "inserted") {
      await alertBestEffort({ externalId, message: formatQuarantineAlert({ orderId: externalId, issues: parsed.issues }) });
    }
    return "quarantined";
  }
  const order = parsed.data;
  const resolution = await resolveWooOrder(order, hubResolveDeps(), { requireKatanaIds: false });
  if (!resolution.ok) {
    const inserted = await quarantineOnce({ externalId, rawPayload: order, issues: resolution.issues, status: "pending_review" });
    if (inserted === "inserted") {
      await alertBestEffort({ externalId, message: formatQuarantineAlert({ orderId: externalId, issues: resolution.issues }) });
    }
    return "quarantined";
  }
  const claim = await claimWooOrderSaga({ wooOrderId: externalId, fp16: fp16Of(order), live: true });
  if (claim.kind === "POST_PAYMENT_MUTATION_HOLD") {
    const inserted = await quarantineOnce({
      externalId,
      rawPayload: order,
      issues: [{ path: "(order)", message: "Paid line fingerprint changed after the first paid claim (pull reconciler). Not reprocessed." }],
      status: "post_payment_edit",
    });
    if (inserted !== "unchanged") {
      await alertBestEffort({
        externalId,
        message: `WooCommerce order ${externalId} was edited AFTER payment (pull reconciler). Katana NOT updated; review by hand.`,
      });
    }
    return "held";
  }
  if (claim.kind !== "DISPATCH_PAID_ORDER") return "deduplicated";
  const telemetry = extractTaxJarTelemetry(order);
  const testOrder = detectTestOrderMarkers(order);
  await inngest.send({
    id: wooEventId(order),
    name: WOO_ORDER_EVENT,
    data: {
      ...order,
      [WOO_DELIVERY_KEY_FIELD]: `woo-reconciler:${externalId}`,
      _ccpatio_taxjar: telemetry,
      _ccpatio_qbo_tax_passthrough: buildQboTaxPassthroughPayload(telemetry),
      [WOO_TEST_ORDER_EVENT_FIELD]: testOrder.isTestOrder
        ? {
            isTestOrder: true,
            fullWriteThrough: testOrder.fullWriteThrough,
            badgeLabel: testOrder.badgeLabel,
            markers: testOrder.markers,
            auditCreated: false,
          }
        : { isTestOrder: false, fullWriteThrough: false },
    },
  });
  await markWooClaimEnqueued(externalId);
  return "dispatched";
}

export async function dispatchReconciledReversal(
  raw: Record<string, unknown>,
  reversal: WooReversalClassification,
): Promise<boolean> {
  const wooOrderId = String(raw.id);
  const claim = await claimWooReversal({ wooOrderId, reversalKey: reversal.reversalKey });
  if (!claim.dispatch) return false;
  await inngest.send({
    id: wooReversalEventId(reversal.reversalKey),
    name: WOO_ORDER_REVERSAL_EVENT,
    data: { id: raw.id, kind: reversal.kind, reversalKey: reversal.reversalKey, refundIds: reversal.refundIds },
  });
  await markWooReversalEnqueued(reversal.reversalKey);
  return true;
}

export function defaultWooPullReconcilerDeps(): WooPullReconcilerDeps {
  return {
    getOrderMode: () => getOrderPipelineMode(),
    env: process.env,
    now: () => Date.now(),
    listWebhooks: () => listWooWebhooks(),
    activateWebhook: (id) => activateWooWebhook(id),
    dbHealthy: async () => {
      try {
        await getDb().execute(sql`select 1`);
        return true;
      } catch (error) {
        console.error(
          JSON.stringify({ tag: "woo-reconciler-db-health-failed", error: error instanceof Error ? error.message : String(error) }),
        );
        return false;
      }
    },
    countRecentReenables: async (sinceMs) => {
      const [row] = await getDb()
        .select({ n: count() })
        .from(portal_audit_log)
        .where(
          and(
            eq(portal_audit_log.action_type, WOO_WEBHOOK_AUTO_REENABLED_ACTION),
            gte(portal_audit_log.created_at, new Date(sinceMs)),
          ),
        );
      return Number(row?.n ?? 0);
    },
    recordWebhookAudit: async ({ action, webhook, summary }) => {
      await getDb().insert(portal_audit_log).values({
        actor_label: WOO_PULL_RECONCILER_FN_ID,
        action_type: action,
        entity_type: "woo_webhook",
        entity_id: String(webhook.id),
        summary,
        before_state: { status: webhook.status, topic: webhook.topic },
        after_state: { status: action === WOO_WEBHOOK_AUTO_REENABLED_ACTION ? "active" : webhook.status },
        undoable: false,
      });
    },
    alert: alertBestEffort,
    listOrders: ({ page, modifiedAfterIso }) =>
      listWooOrdersModifiedAfter({ page, modifiedAfterIso, statuses: RECONCILE_STATUSES, perPage: PAGE_SIZE }),
    readFulfillClaim: (wooOrderId) => readWooFulfillClaim(wooOrderId),
    dispatchPaid: dispatchReconciledPaidOrder,
    dispatchReversal: dispatchReconciledReversal,
  };
}

export const wooPullReconciler = inngest.createFunction(
  {
    id: WOO_PULL_RECONCILER_FN_ID,
    name: "Woo 10-Minute Pull Reconciler + Webhook Anti-Flap",
    triggers: [{ cron: "*/10 * * * *" }],
    priority: { run: "-25" },
    concurrency: { limit: 1 },
    retries: 1,
  },
  async ({ step }) => runWooPullReconciler({ step: step as unknown as WooReconcilerStep }),
);
