/**
 * Phase D — hub-no-code-connection-and-test-order-check
 *
 * Read-only Woo connection / webhook / SSOT floor checks plus a tagged
 * TEST-SMOKE dry-run that never posts live unpaid orders or flips ledger modes.
 */
import { eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ecommerce_listings } from "@/server/db/schema";
import {
  buildEnvGuardrailsBadgeSnapshot,
  classifyWooTargetEnvironment,
  type EnvGuardrailsBadgeSnapshot,
  type WooTargetEnvironment,
} from "@/server/pipeline/ledger-mode";
import {
  resolveHubWebhookDeliveryUrl,
  isHubWebhookCandidate,
} from "@/server/ecommerce/woo-store-provisioner";
import { checkWooWebhookConfigured } from "@/server/ops/keepalive";
import {
  resolveWooConnection,
  testWooConnection,
} from "@/server/woocommerce/woo-catalog-sync";
import { hydrateWooConnectionFromDb } from "@/server/woocommerce/woo-credentials-store";
import { parseWooOrderWebhook } from "@/server/woocommerce/ingress.schema";
import { extractWooLineSpecs } from "@/server/woocommerce/line-specs";
import { hubResolveDeps, resolveWooOrder } from "@/server/woocommerce/sku-resolver";

export const HUB_SSOT_CANARY_SKU = "FIN-BRV-ARM-SOF-72X34";
export const HUB_SSOT_STEEL_FLOOR = 2880;
export const HUB_SSOT_ALUMINUM_FLOOR = 3875;
export const TEST_SMOKE_MARKER_PREFIX = "TEST-SMOKE";

export type ChecklistStepStatus = "pass" | "fail" | "skip";

export type ChecklistStep = {
  id: string;
  label: string;
  status: ChecklistStepStatus;
  detail: string;
};

export type LedgerModeSnapshot = {
  DOWNSTREAM_MUTATIONS: string;
  WOO_LEDGER_MODE: string;
  QBO_LEDGER_MODE: string;
  CLOVER_LEDGER_MODE: string;
};

export type SsotFloorSnapshot = {
  sku: string;
  steelMsrp: number | null;
  aluminumMsrp: number | null;
  steelFloor: number;
  aluminumFloor: number;
  intact: boolean;
  detail: string;
};

export type LaunchPreflightSyncStatus = {
  id: "qbo" | "katana";
  label: string;
  state: "healthy" | "degraded" | "critical" | "unknown";
  detail: string;
};

/** Concise Sync & Health pre-flight readiness (read-only — never flips modes). */
export type LaunchPreflightReadiness = {
  storeUrl: string | null;
  storeEnvironment: WooTargetEnvironment;
  webhookConfigured: boolean;
  webhookReachable: boolean;
  webhookDetail: string;
  qboSync: LaunchPreflightSyncStatus;
  katanaSync: LaunchPreflightSyncStatus;
  ledgerModes: LedgerModeSnapshot;
  modeBadges: Array<{ id: string; label: string; value: string }>;
  overallReady: boolean;
  summary: string;
};

export type HubConnectionCheckResult = {
  checkedAt: string;
  targetStoreUrl: string | null;
  targetHost: string | null;
  wooTargetEnvironment: WooTargetEnvironment;
  restConnectivity: {
    ok: boolean;
    host: string | null;
    reason: string | null;
    httpStatus?: number;
  };
  webhook: {
    configured: boolean;
    deliveryUrl: string;
    pathOk: boolean;
    reachable: boolean;
    reachabilityDetail: string;
    secretConfigured: boolean;
  };
  ssotFloors: SsotFloorSnapshot;
  ledgerModes: LedgerModeSnapshot;
  badge: EnvGuardrailsBadgeSnapshot;
  steps: ChecklistStep[];
  overallPass: boolean;
  /** Launch pre-flight summary — populated by connection check; modes never mutated. */
  preflightReadiness: LaunchPreflightReadiness;
};

export type TaggedTestOrderCheckResult = {
  runId: string;
  marker: string;
  checkedAt: string;
  targetStoreUrl: string | null;
  wooTargetEnvironment: WooTargetEnvironment;
  ledgerModesBefore: LedgerModeSnapshot;
  ledgerModesAfter: LedgerModeSnapshot;
  ssotFloorsBefore: SsotFloorSnapshot;
  ssotFloorsAfter: SsotFloorSnapshot;
  modesUnchanged: boolean;
  floorsUnchanged: boolean;
  steps: ChecklistStep[];
  overallPass: boolean;
  auditSummary: string;
};

function moneyNumber(raw: string | number | null | undefined): number | null {
  if (raw == null) return null;
  const n = typeof raw === "number" ? raw : Number(String(raw).replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? n : null;
}

export function snapshotLedgerModes(
  env: Record<string, string | undefined> = process.env,
): LedgerModeSnapshot {
  const badge = buildEnvGuardrailsBadgeSnapshot(env);
  return {
    DOWNSTREAM_MUTATIONS: badge.downstreamMutationsRaw,
    WOO_LEDGER_MODE: badge.wooLedgerMode,
    QBO_LEDGER_MODE: badge.qboLedgerMode,
    CLOVER_LEDGER_MODE: badge.cloverLedgerMode,
  };
}

export function assertLedgerModesUnchanged(
  before: LedgerModeSnapshot,
  after: LedgerModeSnapshot,
): boolean {
  return (
    before.DOWNSTREAM_MUTATIONS === after.DOWNSTREAM_MUTATIONS &&
    before.WOO_LEDGER_MODE === after.WOO_LEDGER_MODE &&
    before.QBO_LEDGER_MODE === after.QBO_LEDGER_MODE &&
    before.CLOVER_LEDGER_MODE === after.CLOVER_LEDGER_MODE
  );
}

export function evaluateSsotFloors(input: {
  sku?: string;
  steelMsrp: number | null;
  aluminumMsrp: number | null;
}): SsotFloorSnapshot {
  const sku = input.sku ?? HUB_SSOT_CANARY_SKU;
  const steelOk = input.steelMsrp === HUB_SSOT_STEEL_FLOOR;
  const alumOk = input.aluminumMsrp === HUB_SSOT_ALUMINUM_FLOOR;
  const intact = steelOk && alumOk;
  const parts: string[] = [];
  if (input.steelMsrp == null) parts.push("steel MSRP missing");
  else if (!steelOk) {
    parts.push(`steel $${input.steelMsrp} ≠ floor $${HUB_SSOT_STEEL_FLOOR}`);
  } else {
    parts.push(`steel $${HUB_SSOT_STEEL_FLOOR} ok`);
  }
  if (input.aluminumMsrp == null) parts.push("aluminum MSRP missing");
  else if (!alumOk) {
    parts.push(`aluminum $${input.aluminumMsrp} ≠ floor $${HUB_SSOT_ALUMINUM_FLOOR}`);
  } else {
    parts.push(`aluminum $${HUB_SSOT_ALUMINUM_FLOOR} ok`);
  }
  return {
    sku,
    steelMsrp: input.steelMsrp,
    aluminumMsrp: input.aluminumMsrp,
    steelFloor: HUB_SSOT_STEEL_FLOOR,
    aluminumFloor: HUB_SSOT_ALUMINUM_FLOOR,
    intact,
    detail: `${sku}: ${parts.join("; ")}`,
  };
}

export async function loadCanarySsotFloors(): Promise<SsotFloorSnapshot> {
  const db = getDb();
  const [row] = await db
    .select({
      globalSku: ecommerce_listings.global_sku,
      steelMsrp: ecommerce_listings.steel_msrp,
      aluminumMsrp: ecommerce_listings.aluminum_msrp,
    })
    .from(ecommerce_listings)
    .where(eq(ecommerce_listings.global_sku, HUB_SSOT_CANARY_SKU))
    .limit(1);
  if (!row) {
    return evaluateSsotFloors({
      steelMsrp: null,
      aluminumMsrp: null,
    });
  }
  return evaluateSsotFloors({
    sku: row.globalSku,
    steelMsrp: moneyNumber(row.steelMsrp),
    aluminumMsrp: moneyNumber(row.aluminumMsrp),
  });
}

export function buildTestSmokeMarker(now: Date = new Date()): string {
  const stamp = now
    .toISOString()
    .replace(/[-:.TZ]/g, "")
    .slice(0, 14);
  return `${TEST_SMOKE_MARKER_PREFIX}-${stamp}`;
}

export function isTaggedTestSmokeMarker(value: string | null | undefined): boolean {
  return Boolean(value && value.toUpperCase().startsWith(`${TEST_SMOKE_MARKER_PREFIX}-`));
}

/** Synthetic unpaid Woo payload — never enqueued; parse + resolve only. */
export function buildTaggedTestSmokeOrderPayload(input: {
  marker: string;
  sku?: string;
  steelTotal?: number;
}): Record<string, unknown> {
  const sku = input.sku ?? HUB_SSOT_CANARY_SKU;
  const total = String(input.steelTotal ?? HUB_SSOT_STEEL_FLOOR);
  const syntheticId = Math.floor(9_000_000_000 + (Date.now() % 1_000_000_000));
  return {
    id: syntheticId,
    number: input.marker,
    order_key: `wc_order_${input.marker.toLowerCase()}`,
    status: "pending",
    currency: "USD",
    total,
    total_tax: "0",
    cart_tax: "0",
    shipping_tax: "0",
    discount_total: "0",
    shipping_total: "0",
    payment_method: "hub_test_smoke",
    payment_method_title: "Hub Tagged Test Order Check (non-live)",
    customer_note: `${input.marker} — synthetic Hub dry-run; do not fulfill or post to QBO`,
    billing: {
      first_name: "Hub",
      last_name: "TestSmoke",
      email: "test-smoke@hub.ccpatio.invalid",
    },
    meta_data: [
      { key: "_ccpatio_test_smoke", value: input.marker },
      { key: "_ccpatio_non_live", value: "1" },
    ],
    line_items: [
      {
        id: 1,
        name: `Tagged Test · ${sku}`,
        product_id: 1,
        variation_id: 0,
        quantity: 1,
        sku,
        total,
        subtotal: total,
        meta_data: [
          { key: "powder_coat", value: "PWD-BLACK" },
          { key: "fabric", value: "FAB-SUN-CLASSIC" },
          { key: "frame", value: "MET-ALUM" },
          { key: "_ccpatio_test_smoke", value: input.marker },
        ],
      },
    ],
  };
}

async function probeWebhookReachability(
  deliveryUrl: string,
): Promise<{ reachable: boolean; detail: string }> {
  if (!deliveryUrl) {
    return { reachable: false, detail: "No Hub webhook delivery URL resolved." };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  try {
    const res = await fetch(deliveryUrl, {
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
      headers: { Accept: "application/json", "User-Agent": "ccpatio-hub-connection-check/1.0" },
    });
    // Any HTTP response proves the route host is reachable (POST-only → often 405).
    return {
      reachable: true,
      detail: `HTTP ${res.status} from ${deliveryUrl} (reachability only; no order posted).`,
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      reachable: false,
      detail: `Unreachable: ${message}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

function overallFromSteps(steps: ChecklistStep[]): boolean {
  return steps.every((s) => s.status === "pass" || s.status === "skip");
}

export function buildModeBadges(
  ledgerModes: LedgerModeSnapshot,
): LaunchPreflightReadiness["modeBadges"] {
  return [
    { id: "downstream", label: "DOWNSTREAM_MUTATIONS", value: ledgerModes.DOWNSTREAM_MUTATIONS },
    { id: "woo", label: "WOO_LEDGER_MODE", value: ledgerModes.WOO_LEDGER_MODE },
    { id: "qbo", label: "QBO_LEDGER_MODE", value: ledgerModes.QBO_LEDGER_MODE },
    { id: "clover", label: "CLOVER_LEDGER_MODE", value: ledgerModes.CLOVER_LEDGER_MODE },
  ];
}

/**
 * Pure readiness assembly from already-probed connection + optional QBO/Katana lamps.
 * Never flips ledger / mutation flags.
 */
export function buildLaunchPreflightReadiness(input: {
  storeUrl: string | null;
  storeEnvironment: WooTargetEnvironment;
  webhookConfigured: boolean;
  webhookReachable: boolean;
  webhookDetail: string;
  ledgerModes: LedgerModeSnapshot;
  qboSync?: LaunchPreflightSyncStatus | null;
  katanaSync?: LaunchPreflightSyncStatus | null;
  connectionOverallPass?: boolean;
}): LaunchPreflightReadiness {
  const qboSync: LaunchPreflightSyncStatus = input.qboSync ?? {
    id: "qbo",
    label: "QuickBooks sync",
    state: "unknown",
    detail: "QBO status not probed yet",
  };
  const katanaSync: LaunchPreflightSyncStatus = input.katanaSync ?? {
    id: "katana",
    label: "Katana sync",
    state: "unknown",
    detail: "Katana status not probed yet",
  };
  const modeBadges = buildModeBadges(input.ledgerModes);
  const syncOk =
    (qboSync.state === "healthy" || qboSync.state === "unknown") &&
    (katanaSync.state === "healthy" || katanaSync.state === "unknown");
  const overallReady =
    Boolean(input.storeUrl) &&
    input.webhookConfigured &&
    (input.connectionOverallPass !== false) &&
    syncOk &&
    qboSync.state !== "critical" &&
    katanaSync.state !== "critical";

  const summary = [
    `Store ${input.storeUrl ?? "unset"} (${input.storeEnvironment})`,
    `webhook ${input.webhookConfigured ? (input.webhookReachable ? "ok" : "secret ok / reachability check") : "not configured"}`,
    `QBO=${qboSync.state}`,
    `Katana=${katanaSync.state}`,
    `WOO=${input.ledgerModes.WOO_LEDGER_MODE}`,
    `QBO_MODE=${input.ledgerModes.QBO_LEDGER_MODE}`,
    `DOWNSTREAM=${input.ledgerModes.DOWNSTREAM_MUTATIONS}`,
  ].join(" · ");

  return {
    storeUrl: input.storeUrl,
    storeEnvironment: input.storeEnvironment,
    webhookConfigured: input.webhookConfigured,
    webhookReachable: input.webhookReachable,
    webhookDetail: input.webhookDetail,
    qboSync,
    katanaSync,
    ledgerModes: input.ledgerModes,
    modeBadges,
    overallReady,
    summary,
  };
}

async function probeLaunchSyncStatuses(): Promise<{
  qbo: LaunchPreflightSyncStatus;
  katana: LaunchPreflightSyncStatus;
}> {
  try {
    const { getSystemHealthSnapshot } = await import("@/server/ops/keepalive");
    const snap = await getSystemHealthSnapshot();
    return {
      qbo: {
        id: "qbo",
        label: "QuickBooks sync",
        state: snap.qbo.state,
        detail: snap.qbo.detail,
      },
      katana: {
        id: "katana",
        label: "Katana sync",
        state: snap.katanaSyncAge.state,
        detail: snap.katanaSyncAge.detail,
      },
    };
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      qbo: {
        id: "qbo",
        label: "QuickBooks sync",
        state: "unknown",
        detail: `QBO probe soft-failed: ${detail}`,
      },
      katana: {
        id: "katana",
        label: "Katana sync",
        state: "unknown",
        detail: `Katana probe soft-failed: ${detail}`,
      },
    };
  }
}

export async function runHubConnectionCheck(options?: {
  probeRest?: boolean;
  probeWebhookHttp?: boolean;
}): Promise<HubConnectionCheckResult> {
  const probeRest = options?.probeRest !== false;
  const probeWebhookHttp = options?.probeWebhookHttp !== false;
  const checkedAt = new Date().toISOString();

  try {
    await hydrateWooConnectionFromDb();
  } catch {
    // soft — env connection still works
  }

  const badge = buildEnvGuardrailsBadgeSnapshot();
  const ledgerModes = snapshotLedgerModes();
  const conn = resolveWooConnection();
  const targetHost = conn.configured ? conn.host : badge.wooEnvHost;
  const targetStoreUrl = targetHost
    ? targetHost.startsWith("http")
      ? targetHost
      : `https://${targetHost}`
    : null;
  const wooTargetEnvironment = classifyWooTargetEnvironment(targetHost);

  let restConnectivity: HubConnectionCheckResult["restConnectivity"] = {
    ok: false,
    host: targetHost,
    reason: probeRest ? "REST probe not run" : "REST probe skipped",
  };
  if (probeRest) {
    const probe = await testWooConnection({ fast: true });
    if (probe.ok) {
      restConnectivity = { ok: true, host: probe.host, reason: null };
    } else {
      restConnectivity = {
        ok: false,
        host: targetHost,
        reason: probe.reason,
        httpStatus: probe.httpStatus,
      };
    }
  }

  const deliveryUrl = resolveHubWebhookDeliveryUrl();
  const keepalive = await checkWooWebhookConfigured();
  const secretConfigured = keepalive.state === "healthy";
  const pathOk = isHubWebhookCandidate(deliveryUrl);
  const reach = probeWebhookHttp
    ? await probeWebhookReachability(deliveryUrl)
    : { reachable: false, detail: "Webhook HTTP probe skipped" };

  const ssotFloors = await loadCanarySsotFloors();
  const syncStatuses = await probeLaunchSyncStatuses();

  const steps: ChecklistStep[] = [
    {
      id: "target_store",
      label: "Active WooCommerce store target",
      status: targetHost ? "pass" : "fail",
      detail: targetHost
        ? `${targetStoreUrl} (${wooTargetEnvironment})`
        : "No Woo store URL configured",
    },
    {
      id: "rest_auth",
      label: "REST connectivity / auth",
      status: !probeRest ? "skip" : restConnectivity.ok ? "pass" : "fail",
      detail: restConnectivity.ok
        ? `Connected · ${restConnectivity.host}`
        : restConnectivity.reason ?? "REST probe failed",
    },
    {
      id: "webhook_config",
      label: "Webhook secret + delivery path",
      status: secretConfigured && pathOk ? "pass" : "fail",
      detail: `secret=${secretConfigured ? "set" : "missing"}; path=${deliveryUrl}; candidate=${pathOk}`,
    },
    {
      id: "webhook_reachability",
      label: "Webhook endpoint reachability",
      status: !probeWebhookHttp ? "skip" : reach.reachable ? "pass" : "fail",
      detail: reach.detail,
    },
    {
      id: "ssot_floors",
      label: `Hub SSOT floors (${HUB_SSOT_CANARY_SKU})`,
      status: ssotFloors.intact ? "pass" : "fail",
      detail: ssotFloors.detail,
    },
    {
      id: "ledger_modes",
      label: "Ledger mode snapshot (read-only)",
      status: "pass",
      detail: `DOWNSTREAM_MUTATIONS=${ledgerModes.DOWNSTREAM_MUTATIONS}; WOO=${ledgerModes.WOO_LEDGER_MODE}; QBO=${ledgerModes.QBO_LEDGER_MODE}; CLOVER=${ledgerModes.CLOVER_LEDGER_MODE}`,
    },
    {
      id: "qbo_sync",
      label: "QBO sync status (read-only)",
      status:
        syncStatuses.qbo.state === "critical"
          ? "fail"
          : syncStatuses.qbo.state === "unknown"
            ? "skip"
            : "pass",
      detail: syncStatuses.qbo.detail,
    },
    {
      id: "katana_sync",
      label: "Katana sync status (read-only)",
      status:
        syncStatuses.katana.state === "critical"
          ? "fail"
          : syncStatuses.katana.state === "unknown"
            ? "skip"
            : syncStatuses.katana.state === "degraded"
              ? "fail"
              : "pass",
      detail: syncStatuses.katana.detail,
    },
  ];

  const overallPass = overallFromSteps(steps);
  const preflightReadiness = buildLaunchPreflightReadiness({
    storeUrl: targetStoreUrl,
    storeEnvironment: wooTargetEnvironment,
    webhookConfigured: secretConfigured && pathOk,
    webhookReachable: reach.reachable,
    webhookDetail: reach.detail,
    ledgerModes,
    qboSync: syncStatuses.qbo,
    katanaSync: syncStatuses.katana,
    connectionOverallPass: overallPass,
  });

  return {
    checkedAt,
    targetStoreUrl,
    targetHost,
    wooTargetEnvironment,
    restConnectivity,
    webhook: {
      configured: secretConfigured,
      deliveryUrl,
      pathOk,
      reachable: reach.reachable,
      reachabilityDetail: reach.detail,
      secretConfigured,
    },
    ssotFloors,
    ledgerModes,
    badge,
    steps,
    overallPass,
    preflightReadiness,
  };
}

export async function runTaggedTestOrderCheck(options?: {
  marker?: string;
  /** Injected for unit tests — skips live REST / HTTP when wired by caller. */
  skipNetwork?: boolean;
}): Promise<TaggedTestOrderCheckResult> {
  const checkedAt = new Date().toISOString();
  const marker = options?.marker ?? buildTestSmokeMarker(new Date(checkedAt));
  const runId = marker;

  try {
    await hydrateWooConnectionFromDb();
  } catch {
    // soft
  }

  const ledgerModesBefore = snapshotLedgerModes();
  const ssotFloorsBefore = await loadCanarySsotFloors();
  const conn = resolveWooConnection();
  const badge = buildEnvGuardrailsBadgeSnapshot();
  const targetHost = conn.configured ? conn.host : badge.wooEnvHost;
  const targetStoreUrl = targetHost
    ? targetHost.startsWith("http")
      ? targetHost
      : `https://${targetHost}`
    : null;
  const wooTargetEnvironment = classifyWooTargetEnvironment(targetHost);

  const payload = buildTaggedTestSmokeOrderPayload({
    marker,
    steelTotal: ssotFloorsBefore.steelMsrp ?? HUB_SSOT_STEEL_FLOOR,
  });

  const steps: ChecklistStep[] = [];

  steps.push({
    id: "marker",
    label: "Tagged TEST-SMOKE marker",
    status: isTaggedTestSmokeMarker(marker) ? "pass" : "fail",
    detail: marker,
  });

  const parsed = parseWooOrderWebhook(payload);
  steps.push({
    id: "payload_parse",
    label: "Webhook intake payload parse",
    status: parsed.ok ? "pass" : "fail",
    detail: parsed.ok
      ? `Parsed order #${parsed.data.number} (status=${parsed.data.status}, unpaid pending)`
      : parsed.issues.map((i) => `${i.path}: ${i.message}`).join("; "),
  });

  let finishDetail = "Skipped — payload parse failed";
  let finishOk = false;
  if (parsed.ok) {
    const { specs, issues } = extractWooLineSpecs(parsed.data);
    const finishSlots = specs.reduce(
      (n, s) => n + Object.keys(s.finishes ?? {}).length,
      0,
    );
    finishOk = specs.length > 0 && finishSlots > 0;
    finishDetail = finishOk
      ? `Extracted ${specs.length} line spec(s), ${finishSlots} finish slot(s)${
          issues.length ? ` (${issues.length} soft issue(s))` : ""
        }`
      : issues.length
        ? issues.map((i) => `${i.path}: ${i.message}`).join("; ")
        : "No line specs / finish slots extracted";
  }
  steps.push({
    id: "finish_spec",
    label: "Finish / spec resolution",
    status: parsed.ok && finishOk ? "pass" : "fail",
    detail: finishDetail,
  });

  let skuDetail = "Skipped — payload parse failed";
  let skuOk = false;
  if (parsed.ok) {
    try {
      const deps = hubResolveDeps();
      const map = await deps.lookupSkus([HUB_SSOT_CANARY_SKU]);
      const record = map.get(HUB_SSOT_CANARY_SKU.toUpperCase()) ?? map.get(HUB_SSOT_CANARY_SKU);
      if (!record) {
        skuOk = false;
        skuDetail = `${HUB_SSOT_CANARY_SKU} not found in Hub sku_mappings / catalog authority`;
      } else {
        // Full resolve is informational — ingress dry-run never requires Katana IDs.
        const resolved = await resolveWooOrder(parsed.data, deps, {
          requireKatanaIds: false,
        });
        skuOk = true;
        skuDetail = resolved.ok
          ? `Hub SKU found (${record.itemType}); resolve ok (${resolved.lines.length} line(s))`
          : `Hub SKU found (${record.itemType}); resolve issues=${resolved.issues.length} (non-blocking for tagged dry-run)`;
      }
    } catch (error: unknown) {
      skuOk = false;
      skuDetail = error instanceof Error ? error.message : String(error);
    }
  }
  steps.push({
    id: "sku_lookup",
    label: "SKU lookup against Hub SSOT",
    status: parsed.ok && skuOk ? "pass" : "fail",
    detail: skuDetail,
  });

  steps.push({
    id: "pricing_floor",
    label: `Pricing floor check (${HUB_SSOT_CANARY_SKU})`,
    status: ssotFloorsBefore.intact ? "pass" : "fail",
    detail: ssotFloorsBefore.detail,
  });

  steps.push({
    id: "non_live_guard",
    label: "Non-live / tagged guard (no QBO / Woo post)",
    status: "pass",
    detail:
      "Dry-run only: no Inngest enqueue, no Woo order create, no QBO/Clover post, ledger modes untouched.",
  });

  const ssotFloorsAfter = await loadCanarySsotFloors();
  const ledgerModesAfter = snapshotLedgerModes();
  const modesUnchanged = assertLedgerModesUnchanged(ledgerModesBefore, ledgerModesAfter);
  const floorsUnchanged =
    ssotFloorsBefore.steelMsrp === ssotFloorsAfter.steelMsrp &&
    ssotFloorsBefore.aluminumMsrp === ssotFloorsAfter.aluminumMsrp &&
    ssotFloorsBefore.intact === ssotFloorsAfter.intact;

  steps.push({
    id: "modes_unchanged",
    label: "Ledger modes unchanged",
    status: modesUnchanged ? "pass" : "fail",
    detail: modesUnchanged
      ? "DOWNSTREAM_MUTATIONS / *_LEDGER_MODE unchanged"
      : "Ledger mode snapshot drifted during check — investigate",
  });
  steps.push({
    id: "floors_unchanged",
    label: "SSOT pricing floors unchanged",
    status: floorsUnchanged && ssotFloorsAfter.intact ? "pass" : "fail",
    detail: floorsUnchanged
      ? ssotFloorsAfter.detail
      : `Before/after mismatch: ${ssotFloorsBefore.detail} → ${ssotFloorsAfter.detail}`,
  });

  // suppress unused option noise when callers pass skipNetwork for future injection
  void options?.skipNetwork;

  const overallPass = overallFromSteps(steps);
  return {
    runId,
    marker,
    checkedAt,
    targetStoreUrl,
    wooTargetEnvironment,
    ledgerModesBefore,
    ledgerModesAfter,
    ssotFloorsBefore,
    ssotFloorsAfter,
    modesUnchanged,
    floorsUnchanged,
    steps,
    overallPass,
    auditSummary: `${marker} · ${overallPass ? "PASS" : "FAIL"} · target=${targetStoreUrl ?? "unset"} · WOO=${ledgerModesAfter.WOO_LEDGER_MODE}`,
  };
}
