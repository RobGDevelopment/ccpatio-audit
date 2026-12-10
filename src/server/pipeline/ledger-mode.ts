/**
 * Ledger pipeline mutation gates (§I.3).
 *
 * log  — fetch/translate/format run, but NOTHING is posted to QBO (dry run)
 * live — QBO POST is allowed only when the order master `ORDER_PIPELINE_MODE=live` and
 *        `QBO_LEDGER_KILL_SWITCH` is not `true` (PR #13.1 single master)
 *
 * Fail closed: unset, empty, or unrecognized values resolve to "log".
 * Read straight from `process.env` (or an injected env map for tests) — do NOT import
 * `src/env.ts` here: its Proxy throws when `POSTGRES_URL` is missing and this runs in hot paths.
 * Never read `process.env` at module scope.
 */

export type LedgerPipelineMode = "log" | "live";
export type LedgerLane = "qbo" | "clover" | "woo";

function parseLiveOrLog(raw: string | undefined): LedgerPipelineMode {
  return raw?.trim().toLowerCase() === "live" ? "live" : "log";
}

/**
 * Deprecated Phase 9/10 wrapper preserved during Phase 15 so untouched Woo modules compile.
 */
export function getLedgerPipelineMode(
  env: Record<string, string | undefined> = process.env,
): LedgerPipelineMode {
  return parseLiveOrLog(env.LEDGER_PIPELINE_MODE);
}

/** PR #13.1 single master: `ORDER_PIPELINE_MODE` is exactly `live` (case/space-insensitive). */
export function isOrderPipelineLive(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.ORDER_PIPELINE_MODE?.trim().toLowerCase() === "live";
}

/** Raw `ORDER_PIPELINE_MODE` for badges (`live` | `approve` | `log`, fail-closed to `log`). */
export function readOrderPipelineMode(
  env: Record<string, string | undefined> = process.env,
): "live" | "approve" | "log" {
  const raw = env.ORDER_PIPELINE_MODE?.trim().toLowerCase();
  return raw === "live" || raw === "approve" ? raw : "log";
}

/** `QBO_LEDGER_KILL_SWITCH=true` stops every QBO POST even while the order master is live. */
export function isQboLedgerKillSwitch(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.QBO_LEDGER_KILL_SWITCH?.trim().toLowerCase() === "true";
}

function legacyLaneMode(
  lane: LedgerLane,
  env: Record<string, string | undefined>,
): LedgerPipelineMode {
  if (lane === "woo") {
    return parseLiveOrLog(env.WOO_LEDGER_MODE);
  }
  const explicit =
    lane === "qbo" ? env.QBO_LEDGER_MODE?.trim() : env.CLOVER_LEDGER_MODE?.trim();
  if (explicit) {
    return parseLiveOrLog(explicit);
  }
  return parseLiveOrLog(env.LEDGER_PIPELINE_MODE);
}

/**
 * Lane ledger mode.
 *
 * `ORDER_PIPELINE_MODE=live` is the single master: every lane reads `live`, except the `qbo`
 * lane reads `log` while `QBO_LEDGER_KILL_SWITCH=true`.
 *
 * Otherwise the legacy per-lane flags are reported (§I.3) — but they can no longer open a
 * QBO POST on their own; `canPostToQbo` also requires the order master.
 * - `woo`: reads `WOO_LEDGER_MODE` only (no fallback to `LEDGER_PIPELINE_MODE`).
 * - `qbo`: reads `QBO_LEDGER_MODE`; if unset/empty, falls back to `LEDGER_PIPELINE_MODE`; else `log`.
 * - `clover`: reads `CLOVER_LEDGER_MODE`; if unset/empty, falls back to `LEDGER_PIPELINE_MODE`; else `log`.
 */
export function getLedgerMode(
  lane: LedgerLane,
  env: Record<string, string | undefined> = process.env,
): LedgerPipelineMode {
  if (isOrderPipelineLive(env)) {
    return lane === "qbo" && isQboLedgerKillSwitch(env) ? "log" : "live";
  }
  return legacyLaneMode(lane, env);
}

/**
 * QBO POST gate: `ORDER_PIPELINE_MODE=live` AND NOT `QBO_LEDGER_KILL_SWITCH` AND the qbo +
 * requested lanes are live (which, under the live master, they follow).
 * When the order master is not live every lane fails closed for posting.
 */
export function canPostToQbo(
  lane: LedgerLane,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!isOrderPipelineLive(env) || isQboLedgerKillSwitch(env)) return false;
  return getLedgerMode("qbo", env) === "live" && getLedgerMode(lane, env) === "live";
}

/** Deprecated wrapper: true only when legacy ledger (QBO) POSTs are allowed. */
export function canMutateLedger(
  mode: LedgerPipelineMode = getLedgerPipelineMode(),
): boolean {
  return mode === "live";
}

/**
 * Fail-closed master outbound gate. Unset / anything other than `"true"` → false.
 * Badge-only helper — never flips the env value.
 */
export function isDownstreamMutationsEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return (env.DOWNSTREAM_MUTATIONS ?? "false").trim().toLowerCase() === "true";
}

export type HubRuntimeEnvironment = "production" | "preview" | "development";

/** Prefer VERCEL_ENV; fall back to NODE_ENV; unknown → development (fail soft for badge). */
export function resolveHubRuntimeEnvironment(
  env: Record<string, string | undefined> = process.env,
): HubRuntimeEnvironment {
  const vercel = (env.VERCEL_ENV ?? "").trim().toLowerCase();
  if (vercel === "production" || vercel === "preview" || vercel === "development") {
    return vercel;
  }
  const node = (env.NODE_ENV ?? "").trim().toLowerCase();
  if (node === "production") return "production";
  if (node === "test") return "development";
  return "development";
}

export type EnvGuardrailsBadgeSnapshot = {
  hubEnvironment: HubRuntimeEnvironment;
  downstreamMutations: boolean;
  downstreamMutationsRaw: string;
  wooLedgerMode: LedgerPipelineMode;
  qboLedgerMode: LedgerPipelineMode;
  cloverLedgerMode: LedgerPipelineMode;
  /** `ORDER_PIPELINE_MODE` — the single ledger master since PR #13.1. */
  orderPipelineMode: "live" | "approve" | "log";
  qboLedgerKillSwitch: boolean;
  /** Host from WOOCOMMERCE_URL only (portal-saved override may differ). */
  wooEnvHost: string | null;
};

/**
 * Pure env badge snapshot for embed chrome. Never mutates env; fail-closed modes.
 */
export function buildEnvGuardrailsBadgeSnapshot(
  env: Record<string, string | undefined> = process.env,
): EnvGuardrailsBadgeSnapshot {
  const wooUrl = (env.WOOCOMMERCE_URL ?? "").trim();
  let wooEnvHost: string | null = null;
  if (wooUrl) {
    try {
      const withProto = /^https?:\/\//i.test(wooUrl) ? wooUrl : `https://${wooUrl}`;
      wooEnvHost = new URL(withProto).host.replace(/^www\./i, "") || null;
    } catch {
      wooEnvHost = wooUrl.replace(/^https?:\/\//i, "").split("/")[0] || null;
    }
  }
  return {
    hubEnvironment: resolveHubRuntimeEnvironment(env),
    downstreamMutations: isDownstreamMutationsEnabled(env),
    downstreamMutationsRaw:
      (env.DOWNSTREAM_MUTATIONS ?? "false").trim() || "false",
    wooLedgerMode: getLedgerMode("woo", env),
    qboLedgerMode: getLedgerMode("qbo", env),
    cloverLedgerMode: getLedgerMode("clover", env),
    orderPipelineMode: readOrderPipelineMode(env),
    qboLedgerKillSwitch: isQboLedgerKillSwitch(env),
    wooEnvHost,
  };
}

/** Operator-facing Woo destination class for badge + push target lock. */
export type WooTargetEnvironment = "Staging" | "Production" | "Unknown";

export const PREFLIGHT_IDEMPOTENCY_NOTE =
  "Retries will not create duplicates — Hub uses idempotent keys for sync and order replay.";

export const PREFLIGHT_ROLLBACK_NOTE =
  "Ledger failures retry; paid orders are never deleted.";

function isHostOrSubdomainOf(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

/**
 * Classify a Woo store host as Staging vs Production from the parsed
 * `URL.hostname` (exact or subdomain match only — never substring).
 * - `primeview.com` / `*.primeview.com`, `localhost`, `127.x.x.x`, `::1` → Staging
 * - `ccpatio.com` / `*.ccpatio.com` store hosts (not hub.ccpatio.com) → Production
 * - anything else (including unparseable input) → Unknown
 */
export function classifyWooTargetEnvironment(
  hostOrUrl: string | null | undefined,
): WooTargetEnvironment {
  const raw = (hostOrUrl ?? "").trim().toLowerCase();
  if (!raw) return "Unknown";
  let hostname: string;
  try {
    const withProto = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
    hostname = new URL(withProto).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return "Unknown";
  }
  hostname = hostname.replace(/^\[|\]$/g, "");
  if (!hostname) return "Unknown";
  if (hostname === "hub.ccpatio.com") return "Unknown";
  if (
    hostname === "localhost" ||
    hostname === "::1" ||
    /^127(\.\d{1,3}){3}$/.test(hostname) ||
    isHostOrSubdomainOf(hostname, "primeview.com")
  ) {
    return "Staging";
  }
  if (isHostOrSubdomainOf(hostname, "ccpatio.com")) {
    return "Production";
  }
  return "Unknown";
}

/**
 * Partner sessions may only write to a verified Staging store. Returns the
 * block reason, or null when the partner write may proceed. Production is
 * always blocked; `requireVerifiedStaging` also blocks Unknown hosts.
 */
export function partnerWooWriteBlockReason(input: {
  activeHost: string | null | undefined;
  selectedDestination?: WooTargetEnvironment | string | null;
  requireVerifiedStaging: boolean;
}): string | null {
  const activeEnv = classifyWooTargetEnvironment(input.activeHost);
  const selectedRaw = String(input.selectedDestination ?? "").trim();
  const selectedEnv =
    selectedRaw === "Staging" || selectedRaw === "Production" || selectedRaw === "Unknown"
      ? selectedRaw
      : selectedRaw
        ? classifyWooTargetEnvironment(selectedRaw)
        : null;
  const blocked =
    activeEnv === "Production" ||
    selectedEnv === "Production" ||
    (input.requireVerifiedStaging && activeEnv !== "Staging");
  if (!blocked) return null;
  return "Partner sessions may only push approved catalog updates to Staging (ccpatiodev2). Production pushes are Admin-only.";
}

export type SyncTargetLockInput = {
  /** Active connected Woo host (badge). */
  activeHost: string | null | undefined;
  /** Operator-selected destination class. */
  selectedDestination: WooTargetEnvironment | string | null | undefined;
  /** Required when selectedDestination is Production — must type "Production". */
  typedEnvironmentConfirmation?: string | null;
};

export type SyncTargetLockResult =
  | { ok: true; activeEnvironment: WooTargetEnvironment; activeHost: string | null }
  | { ok: false; error: string; activeEnvironment: WooTargetEnvironment; activeHost: string | null };

/**
 * Hard-stop: badge host class must match selected destination.
 * Production also requires typing the environment name "Production".
 * Never flips env flags.
 */
export function assertSyncTargetLock(input: SyncTargetLockInput): SyncTargetLockResult {
  const activeHost = (input.activeHost ?? "").trim() || null;
  const activeEnvironment = classifyWooTargetEnvironment(activeHost);
  const selectedRaw = String(input.selectedDestination ?? "").trim();
  const selected =
    selectedRaw === "Staging" || selectedRaw === "Production" || selectedRaw === "Unknown"
      ? selectedRaw
      : classifyWooTargetEnvironment(selectedRaw);

  if (!activeHost || activeEnvironment === "Unknown") {
    return {
      ok: false,
      error:
        "WooCommerce target host is unknown. Connect the store and confirm Staging vs Production on the environment badge before pushing.",
      activeEnvironment,
      activeHost,
    };
  }

  if (selected === "Unknown") {
    return {
      ok: false,
      error: "Select Staging or Production as the push destination.",
      activeEnvironment,
      activeHost,
    };
  }

  if (selected !== activeEnvironment) {
    return {
      ok: false,
      error: `Push blocked: badge host is ${activeEnvironment} (${activeHost}) but destination is ${selected}. Match the destination to the connected store.`,
      activeEnvironment,
      activeHost,
    };
  }

  if (selected === "Production") {
    const typed = (input.typedEnvironmentConfirmation ?? "").trim();
    if (typed.toLowerCase() !== "production") {
      return {
        ok: false,
        error:
          'Production push requires typing "Production" to confirm the destination environment.',
        activeEnvironment,
        activeHost,
      };
    }
  }

  return { ok: true, activeEnvironment, activeHost };
}

export type MutationPreflightKind =
  | "bulk_sync"
  | "staging_push"
  | "certified_catalog_push"
  | "order_replay";

export type MutationPreflightSummary = {
  kind: MutationPreflightKind;
  title: string;
  affectedCount: number;
  sampleIds: string[];
  destinations: string[];
  activeHost: string | null;
  activeEnvironment: WooTargetEnvironment;
  idempotencyNote: string;
  rollbackNote: string;
};

/**
 * Pure pre-flight summary for operator modal. Advisory + hard-stop copy only —
 * never writes preview sync rows.
 */
export function buildMutationPreflightSummary(input: {
  kind: MutationPreflightKind;
  affectedCount: number;
  sampleIds?: string[];
  destinations?: string[];
  activeHost?: string | null;
}): MutationPreflightSummary {
  const activeHost = (input.activeHost ?? "").trim() || null;
  const activeEnvironment = classifyWooTargetEnvironment(activeHost);
  const titles: Record<MutationPreflightKind, string> = {
    bulk_sync: "Pre-flight · Bulk Sync",
    staging_push: "Pre-flight · Staging Push",
    certified_catalog_push: "Pre-flight · Certified Catalog Push",
    order_replay: "Pre-flight · Live Order Replay",
  };
  const defaultDest =
    activeEnvironment === "Unknown"
      ? "WooCommerce (host unknown)"
      : `WooCommerce ${activeEnvironment}${activeHost ? ` · ${activeHost}` : ""}`;
  return {
    kind: input.kind,
    title: titles[input.kind],
    affectedCount: Math.max(0, Math.floor(input.affectedCount)),
    sampleIds: (input.sampleIds ?? []).filter(Boolean).slice(0, 8),
    destinations: input.destinations?.length ? input.destinations : [defaultDest],
    activeHost,
    activeEnvironment,
    idempotencyNote: PREFLIGHT_IDEMPOTENCY_NOTE,
    rollbackNote: PREFLIGHT_ROLLBACK_NOTE,
  };
}
