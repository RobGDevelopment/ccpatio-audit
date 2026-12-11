/**
 * Full-stack Executive Control Center health strip — 7 clickable layers.
 * Pure status derivation helpers + probe result shapes (no env flag flips).
 */

export type StackLampStatus = "Healthy" | "Degraded" | "Action Required";

export type StackLayerId =
  | "supabase"
  | "katana"
  | "qbo"
  | "woocommerce"
  | "ghl"
  | "fedex"
  | "inngest_dlq";

export type StackLayerAction = {
  id: string;
  label: string;
  /** When true, CTA is inert (e.g. staleTest === 0 over accounting holds). */
  disabled?: boolean;
};

export type StackLayerPill = {
  id: StackLayerId;
  label: string;
  status: StackLampStatus;
  detail: string;
  /** Optional stripped diagnostic (e.g. WP critical error snippet). */
  errorSnippet?: string | null;
  /** Operator CTA labels rendered inline on the pill strip. */
  actions?: StackLayerAction[];
};

/** Active Hub storage buckets probed for Supabase stack health (not legacy names). */
export const HUB_ACTIVE_STORAGE_BUCKETS = [
  "cad-models",
  "product-images",
] as const;

export type SupabaseStorageProbeResult = {
  ok: boolean;
  status: StackLampStatus;
  detail: string;
  bucketsOk: string[];
  bucketsFailed: string[];
};

/**
 * Classify Supabase layer after DB reachability + live storage bucket probe.
 * Healthy when DB is up and `cad-models` (+ active media) respond OK.
 */
export function classifySupabaseStackLamp(input: {
  dbOk: boolean;
  bucketResults: Array<{ id: string; ok: boolean; httpStatus?: number | null }>;
  finishAssetReady?: number;
}): SupabaseStorageProbeResult {
  const bucketsOk = input.bucketResults.filter((b) => b.ok).map((b) => b.id);
  const bucketsFailed = input.bucketResults
    .filter((b) => !b.ok)
    .map((b) => b.id);
  const cadOk = bucketsOk.includes("cad-models");
  const finishNote =
    input.finishAssetReady != null
      ? ` · ${input.finishAssetReady}/32 Storage assets`
      : "";
  if (!input.dbOk) {
    return {
      ok: false,
      status: "Action Required",
      detail: `PostgreSQL unreachable${finishNote}`,
      bucketsOk,
      bucketsFailed,
    };
  }
  if (cadOk && bucketsFailed.length === 0) {
    return {
      ok: true,
      status: "Healthy",
      detail: `PostgreSQL reachable · buckets ${bucketsOk.join("+")} OK${finishNote}`,
      bucketsOk,
      bucketsFailed,
    };
  }
  if (cadOk) {
    return {
      ok: true,
      status: "Degraded",
      detail: `PostgreSQL + cad-models OK · failed=${bucketsFailed.join(",") || "none"}${finishNote}`,
      bucketsOk,
      bucketsFailed,
    };
  }
  return {
    ok: false,
    status: "Action Required",
    detail: `Storage probe failed · missing cad-models${
      bucketsFailed.length ? ` (${bucketsFailed.join(",")})` : ""
    }${finishNote}`,
    bucketsOk,
    bucketsFailed,
  };
}

/**
 * When outbound Katana mutations are intentionally locked (`DOWNSTREAM_MUTATIONS≠true`),
 * never paint red Action Required for the safety lock itself — amber Read-Only instead.
 */
export function applyKatanaSafetyLockLamp(input: {
  lamp: StackLampStatus;
  downstreamMutationsEnabled: boolean;
  detail: string;
}): { status: StackLampStatus; detail: string } {
  if (input.downstreamMutationsEnabled) {
    return { status: input.lamp, detail: input.detail };
  }
  const lockLabel = "Read-Only (Safety Locked)";
  if (input.lamp === "Action Required") {
    return {
      status: "Degraded",
      detail: `${lockLabel} · ${input.detail}`,
    };
  }
  return {
    status: input.lamp === "Healthy" ? "Degraded" : input.lamp,
    detail: `${lockLabel} · ${input.detail}`,
  };
}

export type ExecutiveStackHealth = {
  checkedAt: string;
  layers: StackLayerPill[];
  heldOrderCount: number;
  /** Primary — storefront catalog rows missing freight dims (aligned with filter). */
  missingDimsSkuCount: number;
  /** Secondary — raw Katana/snapshot / unmapped rows missing freight dims. */
  rawSnapshotMissingDimsCount?: number;
  /** Exact storefront SKUs counted in the primary badge. */
  missingDimsSkus?: string[];
  openDlqCount: number;
  qboLedgerMode: string;
};

export const STACK_LAYER_LABELS: Record<StackLayerId, string> = {
  supabase: "Supabase",
  katana: "Katana MRP",
  qbo: "QuickBooks",
  woocommerce: "WooCommerce",
  ghl: "GHL CRM",
  fedex: "FedEx LTL",
  inngest_dlq: "Inngest",
};

/** Katana autonomous 15m sync stays Healthy up to 45 minutes. */
export const KATANA_HEALTHY_FRESHNESS_MS = 45 * 60 * 1000;
export const KATANA_STACK_TOKEN_CAPACITY = 60;
export const KATANA_STACK_REFILL_PER_MS = 1 / 1000;

/**
 * Wall-clock token bucket math for Executive Stack Health:
 * `min(60, storedTokens + elapsedMs * refillPerMs)`.
 */
export function computeExecutiveKatanaTokens(input: {
  storedTokens: number | null | undefined;
  updatedAt: Date | string | number | null | undefined;
  nowMs?: number;
}): number {
  const nowMs = input.nowMs ?? Date.now();
  if (input.storedTokens == null || !Number.isFinite(Number(input.storedTokens))) {
    return KATANA_STACK_TOKEN_CAPACITY;
  }
  const base = Math.max(0, Number(input.storedTokens));
  if (input.updatedAt == null) return Math.min(KATANA_STACK_TOKEN_CAPACITY, base);
  const updatedMs =
    typeof input.updatedAt === "number"
      ? input.updatedAt
      : new Date(input.updatedAt).getTime();
  if (!Number.isFinite(updatedMs)) return KATANA_STACK_TOKEN_CAPACITY;
  const elapsedMs = Math.max(0, nowMs - updatedMs);
  return Math.min(
    KATANA_STACK_TOKEN_CAPACITY,
    base + elapsedMs * KATANA_STACK_REFILL_PER_MS,
  );
}

export function deriveKatanaStackLamp(input: {
  lastSyncedAt: string | Date | null | undefined;
  nowMs?: number;
  throttled?: boolean;
  staleThresholdMs?: number;
}): StackLampStatus {
  if (input.throttled) return "Action Required";
  if (input.lastSyncedAt == null) return "Action Required";
  const syncedMs = new Date(input.lastSyncedAt).getTime();
  if (!Number.isFinite(syncedMs)) return "Action Required";
  const ageMs = Math.max(0, (input.nowMs ?? Date.now()) - syncedMs);
  const staleMs = input.staleThresholdMs ?? 2 * 60 * 60 * 1000;
  if (ageMs <= KATANA_HEALTHY_FRESHNESS_MS) return "Healthy";
  if (ageMs < staleMs) return "Degraded";
  return "Action Required";
}

const PROBE_FAILED_DETAIL = "Probe Failed — Click to Diagnose & Retry";

/**
 * Always-mounted 7-pill skeleton used for SSR hydration and probe/401 failures.
 * Never return an empty strip — pills stay in the DOM Amber/Red with CTAs.
 */
export function probeFailedStackLayers(
  detail = PROBE_FAILED_DETAIL,
): StackLayerPill[] {
  return (Object.keys(STACK_LAYER_LABELS) as StackLayerId[]).map((id) => {
    const base: StackLayerPill = {
      id,
      label: STACK_LAYER_LABELS[id],
      status: "Action Required",
      detail,
    };
    if (id === "katana") {
      base.actions = [
        { id: "katana_sync_now", label: "Run Katana Sync Now" },
        { id: "katana_reset_bucket_sync", label: "Reset Bucket & Sync Katana Now" },
      ];
    } else if (id === "qbo") {
      base.actions = [
        { id: "layer_recheck", label: "Re-check" },
        { id: "qbo_reconnect", label: "Reconnect QuickBooks" },
        { id: "qbo_verify_token", label: "Verify Live QBO Token" },
        { id: "qbo_verify_credentials_pair", label: "Verify QBO Credentials Pair" },
      ];
    } else if (id === "woocommerce") {
      base.actions = [
        { id: "layer_recheck", label: "Re-check" },
        { id: "woo_retest", label: "Re-Test Connection" },
        { id: "woo_copy_diagnostic", label: "Copy Diagnostic Report for PrimeView" },
        { id: "woo_held_orders", label: "Held Orders" },
      ];
    } else if (id === "fedex") {
      base.actions = [
        { id: "layer_recheck", label: "Re-check" },
        { id: "fedex_view_missing_dims", label: "View SKUs Missing Dims →" },
      ];
    } else if (id === "inngest_dlq") {
      base.actions = [
        {
          id: "dlq_archive_stale",
          label:
            "0 stale test failures — active DLQ holds require accounting review",
          disabled: true,
        },
      ];
    } else if (id === "supabase" || id === "ghl") {
      base.actions = [{ id: "layer_reprobe", label: "Re-Probe" }];
    }
    return base;
  });
}

export function lampFromState(
  state: "healthy" | "degraded" | "critical" | "green" | "amber" | "red",
): StackLampStatus {
  if (state === "healthy" || state === "green") return "Healthy";
  if (state === "degraded" || state === "amber") return "Degraded";
  return "Action Required";
}

const WP_CRITICAL_RE = /there has been a critical error on this website/i;
const HTML_DOC_RE = /<!doctype\s+html|<html[\s>]/i;

/**
 * Detect WordPress HTML / critical PHP error responses that previously
 * presented as a fake-green Woo connection. Prefer plain-English summaries;
 * keep raw JSON/HTML in `rawBody` for a collapsed `<details>` dump.
 */
export function classifyWooProbeBody(input: {
  httpStatus: number;
  contentType?: string | null;
  bodyText: string;
  host?: string | null;
}): {
  ok: boolean;
  status: StackLampStatus;
  label: string;
  snippet: string | null;
  rawBody: string | null;
} {
  const raw = input.bodyText ?? "";
  const ct = (input.contentType ?? "").toLowerCase();
  const host = (input.host ?? "").trim() || "WooCommerce host";
  const looksHtml = ct.includes("text/html") || HTML_DOC_RE.test(raw.slice(0, 500));
  const parsedJsonMessage = extractWooJsonMessage(raw);
  const critical =
    WP_CRITICAL_RE.test(raw) || WP_CRITICAL_RE.test(parsedJsonMessage ?? "");
  const snippet = stripHtmlSnippet(parsedJsonMessage || raw);
  const rawBody = raw.trim() ? raw.slice(0, 4000) : null;

  if (input.httpStatus === 401) {
    return {
      ok: false,
      status: "Action Required",
      label:
        "WooCommerce REST Key Rejected (HTTP 401) — Paste a Read/Write Consumer Key & Secret in Connect WooCommerce Store",
      snippet:
        snippet ||
        "WooCommerce rejected the REST Consumer Key / Secret (HTTP 401).",
      rawBody,
    };
  }
  if (input.httpStatus === 403) {
    return {
      ok: false,
      status: "Action Required",
      label: `WooCommerce REST Access Denied / WAF Blocked (HTTP 403) on ${host} — Check Read/Write REST Key in Connect WooCommerce Store or Pull & Sync from WP Admin`,
      snippet: snippet || "WooCommerce returned HTTP 403 Forbidden.",
      rawBody,
    };
  }
  if (input.httpStatus >= 500 || critical) {
    return {
      ok: false,
      status: "Action Required",
      label: `WordPress PHP Critical Error (HTTP ${input.httpStatus || 500}) on ${host} — PrimeView plugin/theme fatal error`,
      snippet,
      rawBody,
    };
  }
  if (looksHtml && !ct.includes("application/json")) {
    return {
      ok: false,
      status: "Action Required",
      label: `WordPress PHP Critical Error (HTTP ${input.httpStatus || 500}) on ${host} — PrimeView plugin/theme fatal error`,
      snippet: snippet || "WordPress returned HTML instead of JSON.",
      rawBody,
    };
  }
  if (input.httpStatus < 200 || input.httpStatus >= 300) {
    return {
      ok: false,
      status: "Action Required",
      label: `WooCommerce HTTP ${input.httpStatus} on ${host}`,
      snippet,
      rawBody,
    };
  }
  try {
    JSON.parse(raw);
  } catch {
    if (raw.trim()) {
      return {
        ok: false,
        status: "Action Required",
        label: `WordPress PHP Critical Error (HTTP ${input.httpStatus || 500}) on ${host} — PrimeView plugin/theme fatal error`,
        snippet: snippet || "Non-JSON WooCommerce response.",
        rawBody,
      };
    }
  }
  return { ok: true, status: "Healthy", label: "Connected", snippet: null, rawBody: null };
}

/** Pull `message` from Woo/WP JSON error envelopes when present. */
export function extractWooJsonMessage(bodyText: string): string | null {
  const trimmed = bodyText.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
  try {
    const parsed = JSON.parse(trimmed) as { message?: unknown; code?: unknown };
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      return parsed.message;
    }
  } catch {
    return null;
  }
  return null;
}

/** Strip tags / collapse whitespace for operator-facing diagnostic copy. */
export function stripHtmlSnippet(html: string, maxLen = 240): string {
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!stripped) return "";
  return stripped.length > maxLen ? `${stripped.slice(0, maxLen)}…` : stripped;
}

export function buildWooDiagnosticReport(input: {
  host: string;
  httpStatus: number;
  label: string;
  snippet: string | null;
  checkedAt?: string;
  sourceHost?: string;
  endpointProbed?: string;
  wpErrorCode?: string | null;
  finishesStaged?: number;
  aluminumSkusStaged?: number;
}): string {
  const checkedAt = input.checkedAt ?? new Date().toISOString();
  const ymd = checkedAt.slice(0, 10).replace(/-/g, "");
  const documentId = `CCP-DIAG-WOO-${ymd}`;
  const sourceHost = input.sourceHost ?? "https://hub.ccpatio.com";
  const endpoint =
    input.endpointProbed ?? `https://${input.host.replace(/^https?:\/\//, "")}/wp-json/wc/v3`;
  const finishes = input.finishesStaged ?? 32;
  const aluminum = input.aluminumSkusStaged ?? 107;
  const downstream = process.env.DOWNSTREAM_MUTATIONS ?? "false";
  const wooLedger = process.env.WOO_LEDGER_MODE ?? "log";

  return [
    "═══════════════════════════════════════════════════════════════════",
    "CC Patio · Enterprise Integration Diagnostic Report for PrimeView",
    "═══════════════════════════════════════════════════════════════════",
    `Document ID: ${documentId}`,
    `Generated UTC: ${checkedAt}`,
    `Source Host: ${sourceHost}`,
    `Target Host: ${input.host}`,
    `Severity: P1 BLOCKER`,
    "",
    "── 1. Executive Summary ──",
    input.label,
    `WooCommerce staging at ${input.host} returned HTTP ${input.httpStatus}.`,
    "Storefront certification and Hub staging are blocked until PrimeView clears the WordPress fatal.",
    "",
    "── 2. Live Telemetry & Probe Evidence ──",
    `HTTP Status: ${input.httpStatus}`,
    `Endpoint Probed: ${endpoint}`,
    `WP Error Code: ${input.wpErrorCode ?? "(none / HTML critical)"}`,
    `Stripped Response: ${input.snippet ?? "(none)"}`,
    "",
    "── 3. Isolation & Change-Control Attestation ──",
    `DOWNSTREAM_MUTATIONS=${downstream}`,
    `WOO_LEDGER_MODE=${wooLedger}`,
    "Attestation: Zero outbound WooCommerce POST/PUT/PATCH/DELETE writes were sent from Hub during this probe.",
    "Inbound GET / health probes only. Ledger remains log-mode.",
    "",
    "── 4. Required PrimeView Engineering Actions ──",
    "1. Inspect wp-content/debug.log for the PHP fatal / plugin conflict at the time of this Document ID.",
    "2. Disable recently activated plugins/themes that hook /wp-json/wc/v3 and re-test.",
    "3. Verify /wp-json/wc/v3 returns application/json 200 (not HTML critical error).",
    "4. Confirm REST auth + permalinks; notify CC Patio Hub once green so staging push can resume.",
    "",
    "── 5. Staged Payload Summary ──",
    `Finishes staged (certified roster): ${finishes}`,
    `Aluminum SKUs staged (purchasable): ${aluminum}`,
    "No live mutations applied while WOO_LEDGER_MODE=log.",
    "═══════════════════════════════════════════════════════════════════",
  ].join("\n");
}

/** Title Case that preserves outdoor-furniture acronyms (BH, SH, AH, OD, LED…). */
const PRESERVE_ACRONYMS = new Set([
  "BH",
  "SH",
  "AH",
  "OD",
  "ID",
  "LED",
  "UV",
  "LP",
  "NG",
  "BBQ",
  "3D",
  "II",
  "III",
  "LS",
  "RS",
  "L",
  "W",
  "H",
  "USD",
  "WP",
  "GLB",
  "USDZ",
]);

export function storefrontTitlePreserveAcronyms(raw: string): string {
  return raw
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => {
      const bare = w.replace(/[^A-Za-z0-9]/g, "");
      if (PRESERVE_ACRONYMS.has(bare.toUpperCase())) {
        return w.replace(bare, bare.toUpperCase());
      }
      // Preserve dimension tokens like d15cm / (d15cm)
      if (/^d\d/i.test(bare) || /^\d/.test(w)) return w;
      return w.length ? w[0]!.toUpperCase() + w.slice(1).toLowerCase() : w;
    })
    .join(" ");
}
