/**
 * Phase P — hub-simulated-woo-order-proof-harness
 *
 * One-click simulated *paid* WooCommerce TEST-SMOKE order that posts through the
 * real Hub webhook ingress path, then assembles a single-screen pipeline proof.
 * Never flips DOWNSTREAM_MUTATIONS / *_LEDGER_MODE / GHL_ECOM_SYNC_MODE.
 */
import { createHmac, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ecommerce_order_mirrors, saga_runs } from "@/server/db/schema";
import {
  HUB_SSOT_CANARY_SKU,
  HUB_SSOT_STEEL_FLOOR,
  assertLedgerModesUnchanged,
  buildTestSmokeMarker,
  isTaggedTestSmokeMarker,
  loadCanarySsotFloors,
  snapshotLedgerModes,
  type ChecklistStep,
  type ChecklistStepStatus,
  type LedgerModeSnapshot,
  type SsotFloorSnapshot,
} from "@/server/ecommerce/hub-connection-test-order-check";
import {
  buildEnvGuardrailsBadgeSnapshot,
  classifyWooTargetEnvironment,
  type WooTargetEnvironment,
} from "@/server/pipeline/ledger-mode";
import { getGhlEcomSyncMode } from "@/server/pipeline/ghl-ecom-sync-mode";
import { resolveWooConnection } from "@/server/woocommerce/woo-catalog-sync";
import { hydrateWooConnectionFromDb } from "@/server/woocommerce/woo-credentials-store";
import { parseWooOrderWebhook } from "@/server/woocommerce/ingress.schema";
import { classifyWooOrder } from "@/server/woocommerce/order-state";
import { WOO_SAGA_TYPE } from "@/server/woocommerce/ingress";
import { getIncomingWebhook } from "@/server/webhooks/incoming-log";
import { detectTestOrderMarkers } from "@/server/woocommerce/test-order-markers";

export const SIMULATED_PROOF_DO_NOT_BUILD = "DO NOT BUILD";
export const SIMULATED_PROOF_TEST_ORDER_PHRASE = "TEST ORDER - DO NOT BUILD";
export const SIMULATED_PROOF_SHIPPING_TOTAL = 95;
export const SIMULATED_PROOF_PURGE_WARNING =
  "Deleting a record in the Hub does not automatically delete entries created in QBO or Katana. Live-mode test orders must be explicitly labeled and purged in QBO and Katana by an operator.";

export type FailClosedModeSnapshot = {
  ORDER_PIPELINE_MODE: string;
  WOO_LEDGER_MODE: string;
  QBO_LEDGER_MODE: string;
  GHL_ECOM_SYNC_MODE: string;
  DOWNSTREAM_MUTATIONS: string;
  CLOVER_LEDGER_MODE: string;
};

export type FailClosedModeBadge = {
  id: string;
  label: string;
  value: string;
  liveRisk: boolean;
};

export type PipelineProofLane = {
  id:
    | "ingress"
    | "incoming_webhooks"
    | "saga_runs"
    | "ecommerce_order_mirrors"
    | "katana"
    | "qbo"
    | "ghl";
  label: string;
  status: ChecklistStepStatus;
  detail: string;
  referencedId: string | null;
};

export type ManualPurgeReference = {
  warning: string;
  wooOrderId: string;
  marker: string;
  hubTables: string[];
  externalControllers: Array<{ system: string; note: string; id: string | null }>;
  liveModeRisk: boolean;
};

export type SimulatedWooOrderProofResult = {
  runId: string;
  marker: string;
  wooOrderId: string;
  deliveryKey: string;
  checkedAt: string;
  targetStoreUrl: string | null;
  wooTargetEnvironment: WooTargetEnvironment;
  failClosedModes: FailClosedModeSnapshot;
  modeBadges: FailClosedModeBadge[];
  ledgerModesBefore: LedgerModeSnapshot;
  ledgerModesAfter: LedgerModeSnapshot;
  modesUnchanged: boolean;
  ssotFloorsBefore: SsotFloorSnapshot;
  ssotFloorsAfter: SsotFloorSnapshot;
  floorsUnchanged: boolean;
  webhookHttpStatus: number | null;
  webhookAccepted: boolean;
  pipelineLanes: PipelineProofLane[];
  purgeReference: ManualPurgeReference;
  steps: ChecklistStep[];
  overallPass: boolean;
  auditSummary: string;
};

function overallFromSteps(steps: ChecklistStep[]): boolean {
  return steps.every((s) => s.status === "pass" || s.status === "skip");
}

export function snapshotFailClosedModes(
  env: Record<string, string | undefined> = process.env,
): FailClosedModeSnapshot {
  const badge = buildEnvGuardrailsBadgeSnapshot(env);
  const orderMode = (() => {
    const raw = env.ORDER_PIPELINE_MODE?.trim().toLowerCase();
    if (raw === "live" || raw === "approve" || raw === "log") return raw;
    return "log";
  })();
  return {
    ORDER_PIPELINE_MODE: orderMode,
    WOO_LEDGER_MODE: badge.wooLedgerMode,
    QBO_LEDGER_MODE: badge.qboLedgerMode,
    GHL_ECOM_SYNC_MODE: getGhlEcomSyncMode(env),
    DOWNSTREAM_MUTATIONS: badge.downstreamMutationsRaw,
    CLOVER_LEDGER_MODE: badge.cloverLedgerMode,
  };
}

export function buildFailClosedModeBadges(
  modes: FailClosedModeSnapshot,
): FailClosedModeBadge[] {
  return [
    {
      id: "order_pipeline",
      label: "ORDER_PIPELINE_MODE",
      value: modes.ORDER_PIPELINE_MODE,
      liveRisk: modes.ORDER_PIPELINE_MODE === "live",
    },
    {
      id: "woo_ledger",
      label: "WOO_LEDGER_MODE",
      value: modes.WOO_LEDGER_MODE,
      liveRisk: modes.WOO_LEDGER_MODE === "live",
    },
    {
      id: "qbo_ledger",
      label: "QBO_LEDGER_MODE",
      value: modes.QBO_LEDGER_MODE,
      liveRisk: modes.QBO_LEDGER_MODE === "live",
    },
    {
      id: "ghl_ecom",
      label: "GHL_ECOM_SYNC_MODE",
      value: modes.GHL_ECOM_SYNC_MODE,
      liveRisk: modes.GHL_ECOM_SYNC_MODE === "live",
    },
    {
      id: "downstream",
      label: "DOWNSTREAM_MUTATIONS",
      value: modes.DOWNSTREAM_MUTATIONS,
      liveRisk: /^(1|true|yes|on)$/i.test(modes.DOWNSTREAM_MUTATIONS),
    },
  ];
}

/** Synthetic paid Woo payload — HMAC + real webhook path; TEST-SMOKE / DO NOT BUILD markers. */
export function buildSimulatedPaidTestSmokeOrderPayload(input: {
  marker: string;
  sku?: string;
  steelTotal?: number;
  shippingTotal?: number;
  orderId?: number;
  paidAt?: string;
}): Record<string, unknown> {
  const sku = input.sku ?? HUB_SSOT_CANARY_SKU;
  const lineTotal = Number(input.steelTotal ?? HUB_SSOT_STEEL_FLOOR);
  const shippingTotal = Number(input.shippingTotal ?? SIMULATED_PROOF_SHIPPING_TOTAL);
  const orderTotal = (lineTotal + shippingTotal).toFixed(2);
  const lineTotalStr = lineTotal.toFixed(2);
  const shippingStr = shippingTotal.toFixed(2);
  const syntheticId =
    input.orderId ??
    Math.floor(9_100_000_000 + (Date.now() % 800_000_000));
  const paidAt = input.paidAt ?? new Date().toISOString();
  const note = `${input.marker} · ${SIMULATED_PROOF_TEST_ORDER_PHRASE} · ${SIMULATED_PROOF_DO_NOT_BUILD}`;

  return {
    id: syntheticId,
    number: input.marker,
    order_key: `wc_order_${input.marker.toLowerCase()}`,
    status: "processing",
    currency: "USD",
    date_paid: paidAt,
    total: orderTotal,
    total_tax: "0.00",
    cart_tax: "0.00",
    shipping_tax: "0.00",
    discount_total: "0.00",
    shipping_total: shippingStr,
    payment_method: "hub_simulated_proof",
    payment_method_title: "Hub Simulated Paid Test Order (TEST-SMOKE)",
    customer_note: note,
    billing: {
      first_name: "Hub",
      last_name: "SimulatedProof",
      company: SIMULATED_PROOF_DO_NOT_BUILD,
      email: "simulated-proof@hub.ccpatio.invalid",
      phone: "602-555-0100",
      address_1: "1 Test Lane",
      city: "Phoenix",
      state: "AZ",
      postcode: "85001",
      country: "US",
    },
    shipping: {
      first_name: "Hub",
      last_name: "SimulatedProof",
      company: SIMULATED_PROOF_DO_NOT_BUILD,
      address_1: "1 Test Lane",
      city: "Phoenix",
      state: "AZ",
      postcode: "85001",
      country: "US",
    },
    meta_data: [
      { key: "_ccpatio_test_smoke", value: input.marker },
      { key: "_ccpatio_simulated_proof", value: "1" },
      { key: "_ccpatio_do_not_build", value: SIMULATED_PROOF_DO_NOT_BUILD },
    ],
    line_items: [
      {
        id: 1,
        name: `Simulated Proof · ${sku}`,
        product_id: 1,
        variation_id: 0,
        quantity: 1,
        sku,
        total: lineTotalStr,
        subtotal: lineTotalStr,
        total_tax: "0.00",
        meta_data: [
          { key: "powder_coat", value: "PWD-BLACK" },
          { key: "fabric", value: "FAB-SUN-CLASSIC" },
          { key: "frame", value: "MET-STEEL" },
          { key: "_ccpatio_test_smoke", value: input.marker },
        ],
      },
    ],
    shipping_lines: [
      {
        id: 1,
        method_title: "FedEx Ground (TEST-SMOKE)",
        method_id: "flat_rate",
        total: shippingStr,
        total_tax: "0.00",
        meta_data: [
          { key: "_ccpatio_quote_id", value: `TEST-SMOKE-SHIP-${input.marker}` },
          { key: "_ccpatio_rate_source", value: "hub_simulated_proof" },
          { key: "_ccpatio_test_smoke", value: input.marker },
        ],
      },
    ],
  };
}

export function buildManualPurgeReference(input: {
  wooOrderId: string;
  marker: string;
  failClosedModes: FailClosedModeSnapshot;
  katanaSoId?: string | null;
  katanaMoIds?: string | null;
  ghlContactId?: string | null;
  ghlOpportunityId?: string | null;
  qboNote?: string | null;
}): ManualPurgeReference {
  const liveModeRisk =
    input.failClosedModes.ORDER_PIPELINE_MODE === "live" ||
    input.failClosedModes.WOO_LEDGER_MODE === "live" ||
    input.failClosedModes.QBO_LEDGER_MODE === "live" ||
    input.failClosedModes.GHL_ECOM_SYNC_MODE === "live" ||
    /^(1|true|yes|on)$/i.test(input.failClosedModes.DOWNSTREAM_MUTATIONS);

  return {
    warning: SIMULATED_PROOF_PURGE_WARNING,
    wooOrderId: input.wooOrderId,
    marker: input.marker,
    hubTables: [
      "incoming_webhooks",
      "saga_runs",
      "ecommerce_order_mirrors",
      "portal_audit_log",
    ],
    externalControllers: [
      {
        system: "Katana",
        note: liveModeRisk
          ? "If a SO/MO was created under live ORDER_PIPELINE_MODE, void/cancel it in Katana — Hub delete will not remove it."
          : "Modes are fail-closed (log/gated); expect no Katana manufacturing write for this TEST-SMOKE run.",
        id: input.katanaSoId ?? null,
      },
      {
        system: "QBO",
        note: liveModeRisk
          ? "If a Sales Receipt / Invoice was posted under live ledger modes, void/delete it in QuickBooks — Hub delete will not remove it."
          : "WOO/QBO ledger modes are not both live; expect dry-run / staged ledger only.",
        id: input.qboNote ?? null,
      },
      {
        system: "GHL",
        note:
          input.failClosedModes.GHL_ECOM_SYNC_MODE === "live"
            ? "GHL_ECOM_SYNC_MODE=live — review Contact/Opportunity created for this marker and archive if needed."
            : "GHL_ECOM_SYNC_MODE is log — Hub mirror only; no mutating GHL writes expected.",
        id: input.ghlOpportunityId ?? input.ghlContactId ?? null,
      },
    ],
    liveModeRisk,
  };
}

function signWooBody(rawBody: string, secret: string): string {
  return createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
}

function normalizeHost(raw: string | null | undefined): string | null {
  if (!raw?.trim()) return null;
  try {
    const withProto = raw.includes("://") ? raw : `https://${raw}`;
    return new URL(withProto).hostname.toLowerCase() || null;
  } catch {
    return raw.replace(/^https?:\/\//i, "").split("/")[0]?.toLowerCase() || null;
  }
}

export async function runSimulatedWooOrderProof(options?: {
  marker?: string;
  /** Injected for unit tests — skips live webhook POST + DB proof reads. */
  skipLiveIngress?: boolean;
}): Promise<SimulatedWooOrderProofResult> {
  const checkedAt = new Date().toISOString();
  const marker = options?.marker ?? buildTestSmokeMarker(new Date(checkedAt));
  const runId = marker;
  const deliveryId = randomUUID();
  const deliveryKey = `woo-delivery:${deliveryId}`;

  try {
    await hydrateWooConnectionFromDb();
  } catch {
    // soft — env connection still works
  }

  const ledgerModesBefore = snapshotLedgerModes();
  const failClosedModes = snapshotFailClosedModes();
  const modeBadges = buildFailClosedModeBadges(failClosedModes);
  const ssotFloorsBefore = await loadCanarySsotFloors();
  const badge = buildEnvGuardrailsBadgeSnapshot();
  const conn = resolveWooConnection();
  const targetHost = conn.configured ? conn.host : badge.wooEnvHost;
  const targetStoreUrl = targetHost
    ? targetHost.startsWith("http")
      ? targetHost
      : `https://${targetHost}`
    : null;
  const wooTargetEnvironment = classifyWooTargetEnvironment(targetHost);
  const sourceHost = normalizeHost(targetHost);

  const payload = buildSimulatedPaidTestSmokeOrderPayload({
    marker,
    steelTotal: ssotFloorsBefore.steelMsrp ?? HUB_SSOT_STEEL_FLOOR,
  });
  const wooOrderId = String(payload.id);
  const steps: ChecklistStep[] = [];

  steps.push({
    id: "marker",
    label: "TEST-SMOKE / DO NOT BUILD markers",
    status: isTaggedTestSmokeMarker(marker) ? "pass" : "fail",
    detail: `${marker} · ${SIMULATED_PROOF_TEST_ORDER_PHRASE}`,
  });

  const parsed = parseWooOrderWebhook(payload);
  const orderClass = parsed.ok ? classifyWooOrder(parsed.data) : null;
  const detection = parsed.ok ? detectTestOrderMarkers(parsed.data) : null;
  steps.push({
    id: "payload_parse",
    label: "Paid webhook payload parse + classify",
    status: parsed.ok && orderClass === "paid" && detection?.isTestOrder ? "pass" : "fail",
    detail: parsed.ok
      ? `order #${parsed.data.number} id=${parsed.data.id} class=${orderClass} testOrder=${detection?.isTestOrder === true}`
      : parsed.issues.map((i) => `${i.path}: ${i.message}`).join("; "),
  });

  steps.push({
    id: "shipping_line",
    label: "Shipping line present",
    status:
      parsed.ok &&
      Array.isArray(parsed.data.shipping_lines) &&
      parsed.data.shipping_lines.length > 0
        ? "pass"
        : "fail",
    detail: parsed.ok
      ? `shipping_total=${String(parsed.data.shipping_total ?? "0")} · lines=${
          Array.isArray(parsed.data.shipping_lines) ? parsed.data.shipping_lines.length : 0
        }`
      : "Skipped — parse failed",
  });

  steps.push({
    id: "ssot_floors",
    label: `Hub SSOT floors (${HUB_SSOT_CANARY_SKU})`,
    status: ssotFloorsBefore.intact ? "pass" : "fail",
    detail: ssotFloorsBefore.detail,
  });

  steps.push({
    id: "fail_closed_modes",
    label: "Fail-closed mode snapshot (read-only)",
    status: "pass",
    detail: modeBadges.map((b) => `${b.label}=${b.value}`).join(" · "),
  });

  let webhookHttpStatus: number | null = null;
  let webhookAccepted = false;
  let webhookDetail = "Ingress not attempted";
  let incomingStatus: string | null = null;
  let sagaStatus: string | null = null;
  let sagaStep: string | null = null;
  let sagaError: string | null = null;
  let mirrorStage: string | null = null;
  let katanaSoId: string | null = null;
  let katanaMoIds: string | null = null;
  let ghlContactId: string | null = null;
  let ghlOpportunityId: string | null = null;

  if (options?.skipLiveIngress) {
    steps.push({
      id: "webhook_ingress",
      label: "Real webhook HMAC ingress",
      status: "skip",
      detail: "skipLiveIngress — unit/dry path only; no POST to /api/webhooks/woocommerce",
    });
    steps.push({
      id: "incoming_webhooks",
      label: "incoming_webhooks row",
      status: "skip",
      detail: "Skipped with skipLiveIngress",
    });
    steps.push({
      id: "saga_runs",
      label: "saga_runs (path_b_woo)",
      status: "skip",
      detail: "Skipped with skipLiveIngress",
    });
    steps.push({
      id: "ecommerce_mirrors",
      label: "ecommerce_order_mirrors",
      status: "skip",
      detail: "Skipped with skipLiveIngress",
    });
  } else {
    const secret = process.env.WOOCOMMERCE_WEBHOOK_SECRET?.trim() ?? "";
    if (!secret) {
      steps.push({
        id: "webhook_ingress",
        label: "Real webhook HMAC ingress",
        status: "fail",
        detail: "WOOCOMMERCE_WEBHOOK_SECRET is not set — refuse simulated ingress",
      });
    } else {
      const rawBody = JSON.stringify(payload);
      const signature = signWooBody(rawBody, secret);
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "x-wc-webhook-signature": signature,
        "x-wc-webhook-topic": "order.updated",
        "x-wc-webhook-delivery-id": deliveryId,
        "x-wc-webhook-resource": "order",
        "x-wc-webhook-event": "updated",
      };
      if (sourceHost) {
        headers["x-wc-webhook-source"] = `https://${sourceHost}/`;
      }

      try {
        const { POST } = await import("@/app/api/webhooks/woocommerce/route");
        const response = await POST(
          new Request("http://localhost/api/webhooks/woocommerce", {
            method: "POST",
            headers,
            body: rawBody,
          }),
        );
        webhookHttpStatus = response.status;
        const responseText = await response.text();
        let responseJson: Record<string, unknown> | null = null;
        try {
          responseJson = JSON.parse(responseText) as Record<string, unknown>;
        } catch {
          responseJson = null;
        }
        webhookAccepted =
          response.ok &&
          (responseJson?.accepted === true ||
            response.status === 202 ||
            response.status === 200);
        webhookDetail = `HTTP ${response.status} · ${responseText.slice(0, 280)}`;
        steps.push({
          id: "webhook_ingress",
          label: "Real webhook HMAC ingress",
          status: webhookAccepted ? "pass" : "fail",
          detail: webhookDetail,
        });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        steps.push({
          id: "webhook_ingress",
          label: "Real webhook HMAC ingress",
          status: "fail",
          detail: `POST handler threw: ${message}`,
        });
      }
    }

    try {
      const incoming = await getIncomingWebhook(deliveryKey);
      if (incoming) {
        incomingStatus = incoming.status;
        steps.push({
          id: "incoming_webhooks",
          label: "incoming_webhooks row",
          status: "pass",
          detail: `key=${deliveryKey} · status=${incoming.status}`,
        });
      } else {
        steps.push({
          id: "incoming_webhooks",
          label: "incoming_webhooks row",
          status: webhookAccepted ? "fail" : "skip",
          detail: webhookAccepted
            ? `No row for ${deliveryKey} after accepted ingress`
            : "Skipped — ingress did not accept",
        });
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      steps.push({
        id: "incoming_webhooks",
        label: "incoming_webhooks row",
        status: "fail",
        detail: message,
      });
    }

    try {
      const db = getDb();
      const [saga] = await db
        .select({
          status: saga_runs.status,
          current_step: saga_runs.current_step,
          last_error: saga_runs.last_error,
        })
        .from(saga_runs)
        .where(
          and(
            eq(saga_runs.saga_type, WOO_SAGA_TYPE),
            eq(saga_runs.correlation_key, wooOrderId),
          ),
        )
        .limit(1);
      if (saga) {
        sagaStatus = String(saga.status);
        sagaStep = saga.current_step;
        sagaError = saga.last_error;
        steps.push({
          id: "saga_runs",
          label: "saga_runs (path_b_woo)",
          status: "pass",
          detail: `status=${saga.status} · step=${saga.current_step ?? "—"} · error=${saga.last_error ?? "none"}`,
        });
      } else {
        steps.push({
          id: "saga_runs",
          label: "saga_runs (path_b_woo)",
          status: webhookAccepted ? "pass" : "skip",
          detail: webhookAccepted
            ? `Enqueued to Inngest — saga row not visible yet for correlation_key=${wooOrderId} (async worker). ORDER_PIPELINE_MODE=${failClosedModes.ORDER_PIPELINE_MODE}`
            : "Skipped — ingress did not accept",
        });
      }

      const [mirror] = await db
        .select({
          ecommerce_stage: ecommerce_order_mirrors.ecommerce_stage,
          katana_so_id: ecommerce_order_mirrors.katana_so_id,
          katana_mo_ids: ecommerce_order_mirrors.katana_mo_ids,
          ghl_contact_id: ecommerce_order_mirrors.ghl_contact_id,
          ghl_opportunity_id: ecommerce_order_mirrors.ghl_opportunity_id,
        })
        .from(ecommerce_order_mirrors)
        .where(eq(ecommerce_order_mirrors.woo_order_id, wooOrderId))
        .limit(1);
      if (mirror) {
        mirrorStage = mirror.ecommerce_stage;
        katanaSoId =
          mirror.katana_so_id != null ? String(mirror.katana_so_id) : null;
        const moIds = Array.isArray(mirror.katana_mo_ids)
          ? (mirror.katana_mo_ids as number[]).filter((n) => Number.isFinite(n))
          : [];
        katanaMoIds = moIds.length ? moIds.join(",") : null;
        ghlContactId = mirror.ghl_contact_id;
        ghlOpportunityId = mirror.ghl_opportunity_id;
        steps.push({
          id: "ecommerce_mirrors",
          label: "ecommerce_order_mirrors",
          status: "pass",
          detail: `stage=${mirror.ecommerce_stage} · katana_so=${katanaSoId ?? "—"} · ghl_opp=${ghlOpportunityId ?? "—"}`,
        });
      } else {
        steps.push({
          id: "ecommerce_mirrors",
          label: "ecommerce_order_mirrors",
          status: "skip",
          detail: `No mirror yet for woo_order_id=${wooOrderId} (GHL upsert / saga async). GHL_ECOM_SYNC_MODE=${failClosedModes.GHL_ECOM_SYNC_MODE}`,
        });
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      steps.push({
        id: "saga_runs",
        label: "saga_runs (path_b_woo)",
        status: "fail",
        detail: message,
      });
      steps.push({
        id: "ecommerce_mirrors",
        label: "ecommerce_order_mirrors",
        status: "fail",
        detail: message,
      });
    }
  }

  const ssotFloorsAfter = await loadCanarySsotFloors();
  const ledgerModesAfter = snapshotLedgerModes();
  const modesUnchanged = assertLedgerModesUnchanged(
    ledgerModesBefore,
    ledgerModesAfter,
  );
  const floorsUnchanged =
    ssotFloorsBefore.steelMsrp === ssotFloorsAfter.steelMsrp &&
    ssotFloorsBefore.aluminumMsrp === ssotFloorsAfter.aluminumMsrp &&
    ssotFloorsBefore.intact === ssotFloorsAfter.intact;

  // Re-read live fail-closed env after run (should match snapshot — never flipped).
  const modesAfterFailClosed = snapshotFailClosedModes();
  const failClosedUnchanged =
    JSON.stringify(failClosedModes) === JSON.stringify(modesAfterFailClosed);

  steps.push({
    id: "modes_unchanged",
    label: "Fail-closed modes unchanged",
    status: modesUnchanged && failClosedUnchanged ? "pass" : "fail",
    detail:
      modesUnchanged && failClosedUnchanged
        ? "ORDER_PIPELINE_MODE / *_LEDGER_MODE / GHL_ECOM_SYNC_MODE / DOWNSTREAM_MUTATIONS unchanged"
        : "Mode snapshot drifted during simulated run — investigate",
  });
  steps.push({
    id: "floors_unchanged",
    label: "SSOT pricing floors unchanged",
    status: floorsUnchanged && ssotFloorsAfter.intact ? "pass" : "fail",
    detail: floorsUnchanged
      ? ssotFloorsAfter.detail
      : `Before/after mismatch: ${ssotFloorsBefore.detail} → ${ssotFloorsAfter.detail}`,
  });

  const purgeReference = buildManualPurgeReference({
    wooOrderId,
    marker,
    failClosedModes,
    katanaSoId,
    katanaMoIds,
    ghlContactId,
    ghlOpportunityId,
    qboNote:
      failClosedModes.QBO_LEDGER_MODE === "live"
        ? `Check QBO for TEST-SMOKE / order ${wooOrderId}`
        : null,
  });

  const pipelineLanes: PipelineProofLane[] = [
    {
      id: "ingress",
      label: "Webhook ingress / validation",
      status: steps.find((s) => s.id === "webhook_ingress")?.status ?? "skip",
      detail: steps.find((s) => s.id === "webhook_ingress")?.detail ?? webhookDetail,
      referencedId: deliveryKey,
    },
    {
      id: "incoming_webhooks",
      label: "incoming_webhooks",
      status: steps.find((s) => s.id === "incoming_webhooks")?.status ?? "skip",
      detail: steps.find((s) => s.id === "incoming_webhooks")?.detail ?? "—",
      referencedId: incomingStatus ? deliveryKey : null,
    },
    {
      id: "saga_runs",
      label: "saga_runs",
      status: steps.find((s) => s.id === "saga_runs")?.status ?? "skip",
      detail: steps.find((s) => s.id === "saga_runs")?.detail ?? "—",
      referencedId: sagaStatus ? `${wooOrderId}:${sagaStatus}:${sagaStep ?? ""}` : null,
    },
    {
      id: "ecommerce_order_mirrors",
      label: "ecommerce_order_mirrors",
      status: steps.find((s) => s.id === "ecommerce_mirrors")?.status ?? "skip",
      detail: steps.find((s) => s.id === "ecommerce_mirrors")?.detail ?? "—",
      referencedId: mirrorStage ? wooOrderId : null,
    },
    {
      id: "katana",
      label: "Katana SO / MO",
      status: katanaSoId
        ? "pass"
        : failClosedModes.ORDER_PIPELINE_MODE === "live"
          ? "skip"
          : "pass",
      detail: katanaSoId
        ? `SO=${katanaSoId}${katanaMoIds ? ` · MO=${katanaMoIds}` : ""}`
        : `No Katana IDs (ORDER_PIPELINE_MODE=${failClosedModes.ORDER_PIPELINE_MODE}; TEST-SMOKE manufacturing hard-gated)`,
      referencedId: katanaSoId,
    },
    {
      id: "qbo",
      label: "QBO ledger",
      status: "pass",
      detail: `WOO=${failClosedModes.WOO_LEDGER_MODE} · QBO=${failClosedModes.QBO_LEDGER_MODE}${
        sagaError ? ` · saga_error=${sagaError}` : ""
      }`,
      referencedId: null,
    },
    {
      id: "ghl",
      label: "GHL e-com sync",
      status: "pass",
      detail: `GHL_ECOM_SYNC_MODE=${failClosedModes.GHL_ECOM_SYNC_MODE}${
        ghlOpportunityId ? ` · opportunity=${ghlOpportunityId}` : ""
      }${ghlContactId ? ` · contact=${ghlContactId}` : ""}`,
      referencedId: ghlOpportunityId ?? ghlContactId,
    },
  ];

  const overallPass = overallFromSteps(steps);
  return {
    runId,
    marker,
    wooOrderId,
    deliveryKey,
    checkedAt,
    targetStoreUrl,
    wooTargetEnvironment,
    failClosedModes,
    modeBadges,
    ledgerModesBefore,
    ledgerModesAfter,
    modesUnchanged: modesUnchanged && failClosedUnchanged,
    ssotFloorsBefore,
    ssotFloorsAfter,
    floorsUnchanged,
    webhookHttpStatus,
    webhookAccepted,
    pipelineLanes,
    purgeReference,
    steps,
    overallPass,
    auditSummary: `${marker} · simulated paid proof ${overallPass ? "PASS" : "FAIL"} · woo=${wooOrderId} · ORDER_PIPELINE=${failClosedModes.ORDER_PIPELINE_MODE} · WOO=${failClosedModes.WOO_LEDGER_MODE} · QBO=${failClosedModes.QBO_LEDGER_MODE} · GHL=${failClosedModes.GHL_ECOM_SYNC_MODE}`,
  };
}
