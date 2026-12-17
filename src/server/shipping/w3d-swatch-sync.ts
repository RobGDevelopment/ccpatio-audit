/**
 * Server-side W3D swatch sync hook: Hub finish change -> WordPress
 * `/wp-json/ccpatio-hub/v1/w3d-swatches/sync`.
 *
 * Gated by `W3D_SWATCH_SYNC_MODE` (default `off` until the PrimeView cutover):
 *   off  - no-op
 *   log  - map, validate and sign locally (no network), log the preview
 *   live - signed POST to WordPress
 *
 * Never throws: a sync failure must not fail the finish save that triggered it.
 */
import { after } from "next/server";
import { logError, logStructured } from "@/lib/log/structured";
import {
  pushW3dSwatchesToWordPress,
  type PushW3dSwatchesOptions,
  type PushW3dSwatchesResult,
} from "./w3d-swatch-hub-push";
import {
  mapHubFinishesToW3dPush,
  type W3dCalibrationFallback,
  type W3dFinishMapSkip,
  type W3dFinishMapSource,
  type W3dHubFinishInput,
} from "./w3d-swatch-finish-mapper";

export type W3dSwatchSyncMode = "off" | "log" | "live";

export const W3D_SWATCH_SYNC_DEFAULT_BASE_URL = "https://www.ccpatio.com";

export function resolveW3dSwatchSyncMode(env: NodeJS.Dict<string> = process.env): W3dSwatchSyncMode {
  const raw = (env.W3D_SWATCH_SYNC_MODE ?? "").trim().toLowerCase();
  return raw === "log" || raw === "live" ? raw : "off";
}

export function resolveW3dSwatchSyncBaseUrl(env: NodeJS.Dict<string> = process.env): string {
  return env.WOOCOMMERCE_URL?.trim() || W3D_SWATCH_SYNC_DEFAULT_BASE_URL;
}

/** Same shared secret the Hub bakes into the plugin's `ccpatio_hub_sync_settings['shared_secret']`. */
export async function resolveW3dSwatchSyncSecret(env: NodeJS.Dict<string> = process.env): Promise<string> {
  const { resolveWooShippingQuoteSecret } = await import("./woo-checkout-quote");
  return resolveWooShippingQuoteSecret(env).secret;
}

/** Default request timeout for explicit pushes (admin route, ops CLI). */
export const W3D_SWATCH_SYNC_TIMEOUT_MS = 15_000;
/** Cap for the background push scheduled from finish-save server actions. */
export const W3D_SWATCH_SYNC_ACTION_TIMEOUT_MS = 4_000;

export type W3dSwatchSyncOutcome =
  | { status: "off" }
  | { status: "nothing_to_push"; skipped: W3dFinishMapSkip[]; calibrationFallbacks: W3dCalibrationFallback[] }
  | { status: "error"; error: string; skipped: W3dFinishMapSkip[] }
  | {
      status: "pushed";
      mode: Exclude<W3dSwatchSyncMode, "off">;
      skipped: W3dFinishMapSkip[];
      calibrationFallbacks: W3dCalibrationFallback[];
      result: PushW3dSwatchesResult;
    };

export type SyncW3dSwatchesOptions = {
  mode?: W3dSwatchSyncMode;
  source?: W3dFinishMapSource;
  purgeProductIds?: readonly number[];
  env?: NodeJS.Dict<string>;
  timeoutMs?: number;
  /** Injectable for tests. */
  push?: (opts: PushW3dSwatchesOptions) => Promise<PushW3dSwatchesResult>;
  resolveSecret?: () => Promise<string>;
};

/**
 * Opt-in hook for finish save flows. Uses `source: "hub"` by default so the
 * saved calibration/texture is what reaches WordPress; seed finishes with an
 * unusable Hub texture/scale keep their verified seed values (logged as
 * `calibrationFallback: true`).
 */
export async function syncW3dSwatches(
  finishes: readonly W3dHubFinishInput[],
  opts: SyncW3dSwatchesOptions = {},
): Promise<W3dSwatchSyncOutcome> {
  const env = opts.env ?? process.env;
  const mode = opts.mode ?? resolveW3dSwatchSyncMode(env);
  if (mode === "off") return { status: "off" };

  let skipped: W3dFinishMapSkip[] = [];
  try {
    const mapped = mapHubFinishesToW3dPush(finishes, {
      source: opts.source ?? "hub",
      purgeProductIds: opts.purgeProductIds,
    });
    skipped = mapped.skipped;
    const calibrationFallbacks = mapped.calibrationFallbacks;
    for (const fb of calibrationFallbacks) {
      logStructured("warn", "w3d_swatch_calibration_fallback", { mode, ...fb });
    }
    if (mapped.swatches.length === 0) return { status: "nothing_to_push", skipped, calibrationFallbacks };

    const secret = await (opts.resolveSecret ?? (() => resolveW3dSwatchSyncSecret(env)))();
    if (!secret) return { status: "error", error: "w3d swatch sync: shared secret not configured", skipped };

    const result = await (opts.push ?? pushW3dSwatchesToWordPress)({
      baseUrl: resolveW3dSwatchSyncBaseUrl(env),
      sharedSecret: secret,
      swatches: mapped.swatches,
      purgeProductIds: mapped.purgeProductIds,
      dryRun: mode !== "live",
      timeoutMs: opts.timeoutMs ?? W3D_SWATCH_SYNC_TIMEOUT_MS,
    });
    if (result.error) {
      logError("w3d_swatch_sync_failed", new Error(result.error), { mode, status: result.httpStatus });
    }
    return { status: "pushed", mode, skipped, calibrationFallbacks, result };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    logError("w3d_swatch_sync_failed", e, { mode });
    return { status: "error", error, skipped };
  }
}

/**
 * Server-action hook: no-op when off; otherwise schedules the push with
 * Next.js `after()` so the admin save returns immediately, with a 4s request
 * cap. Outside a request scope (scripts/tests) it runs inline. Never throws.
 */
export async function syncW3dSwatchesAfterFinishChange(
  row: W3dHubFinishInput | null | undefined,
  schedule: (task: () => Promise<unknown>) => void = after,
): Promise<void> {
  if (!row || resolveW3dSwatchSyncMode() === "off") return;
  const task = () => syncW3dSwatches([row], { timeoutMs: W3D_SWATCH_SYNC_ACTION_TIMEOUT_MS });
  try {
    schedule(task);
  } catch {
    await task();
  }
}
