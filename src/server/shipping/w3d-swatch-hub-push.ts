/**
 * Hub-side sender for the v1.8.22 WordPress route
 * `POST /wp-json/ccpatio-hub/v1/w3d-swatches/sync`.
 *
 * Signing mirrors `ccpatio_hub_w3d_verify_hub_hmac()` in woo-shipping-plugin-zip.ts:
 *   X-CCPatio-Timestamp  unix seconds (string, server window +/-300s)
 *   X-CCPatio-Nonce      crypto.randomBytes(16) hex (32 chars, single use for 600s)
 *   X-CCPatio-Signature  lowercase hex hash_hmac('sha256', ts . '.' . nonce . '.' . raw_body, secret)
 *
 * Payload checks mirror `ccpatio_hub_w3d_validate_swatch_push()` and
 * `ccpatio_hub_w3d_validate_purge_ids()`, plus stricter Hub-only rules
 * (1..200 rows, exact Title Case labels, no duplicate labels, numeric scale only).
 *
 * Safety: `dryRun` defaults to true. A dry run builds and signs the request
 * locally and never calls fetch. Note that a remote dry run (`remoteDryRun`)
 * still writes WordPress state: sync_state option, sync lock and nonce transient.
 */
import { createHmac, randomBytes } from "node:crypto";
import {
  W3D_ALLOWED_TEXTURE_HOSTS,
  W3D_SWATCH_REGISTRY,
  type W3dSwatchRow,
} from "./w3d-swatch-registry-v1821";

export const W3D_SWATCH_SYNC_PATH = "/wp-json/ccpatio-hub/v1/w3d-swatches/sync";
export const W3D_SWATCH_LIST_PATH = "/wp-json/ccpatio-hub/v1/w3d-swatches";

export const W3D_PUSH_MAX_ROWS = 200;
export const W3D_PUSH_MAX_LABEL_BYTES = 120;
export const W3D_PUSH_MIN_SCALE = 0.25;
export const W3D_PUSH_MAX_SCALE = 200;
export const W3D_PUSH_MAX_PURGE_IDS = 500;

/** Upsert row. `scale: null` means "inherit product _w3d_swatch_texture_scale" (Dekton). */
export type W3dSwatchUpsert = {
  label: string;
  url: string;
  scale?: number | null;
  group?: string;
  sku?: string;
  removed?: false;
};

/** Tombstone row. Serialized as exactly `{ label, removed: true }`. */
export type W3dSwatchTombstone = { label: string; removed: true };

export type W3dSwatchPushRow = W3dSwatchUpsert | W3dSwatchTombstone;

export type W3dSwatchSyncBody = {
  swatches?: W3dSwatchPushRow[];
  purge_product_ids?: number[];
  dry_run?: true;
};

/** Response shape of the PHP sync callback (both the persist-only and full-sync branches). */
export type W3dSwatchSyncResponse = {
  shape?: string;
  persisted?: boolean;
  synced?: boolean;
  ok?: boolean;
  failed?: Array<{ label?: string; error?: string }>;
  last_good_hash?: string;
  hash?: string;
  dry_run?: boolean;
  plugin_ver?: string;
  at?: string;
  code?: string;
  message?: string;
};

export class W3dSwatchPushValidationError extends Error {
  readonly errors: string[];
  constructor(errors: string[]) {
    super(`w3d swatch push rejected: ${errors.join("; ")}`);
    this.name = "W3dSwatchPushValidationError";
    this.errors = errors;
  }
}

// ---------------------------------------------------------------------------
// Signing
// ---------------------------------------------------------------------------

/** PHP: hash_hmac('sha256', $ts . '.' . $nonce . '.' . $raw_body, $secret) */
export function computeW3dSwatchSignature(
  secret: string,
  timestamp: string,
  nonce: string,
  rawBody: string,
): string {
  return createHmac("sha256", secret).update(`${timestamp}.${nonce}.${rawBody}`, "utf8").digest("hex");
}

export function newW3dSwatchNonce(): string {
  return randomBytes(16).toString("hex");
}

export type SignedW3dSwatchRequest = {
  timestamp: string;
  nonce: string;
  signature: string;
  rawBody: string;
  headers: Record<string, string>;
};

export function signW3dSwatchSyncRequest(
  secret: string,
  rawBody: string,
  opts: { nowMs?: number; nonce?: string } = {},
): SignedW3dSwatchRequest {
  if (!secret) throw new Error("w3d swatch push: shared secret is empty");
  const timestamp = String(Math.floor((opts.nowMs ?? Date.now()) / 1000));
  const nonce = opts.nonce ?? newW3dSwatchNonce();
  const signature = computeW3dSwatchSignature(secret, timestamp, nonce, rawBody);
  return {
    timestamp,
    nonce,
    signature,
    rawBody,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-CCPatio-Timestamp": timestamp,
      "X-CCPatio-Nonce": nonce,
      "X-CCPatio-Signature": signature,
    },
  };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

// PHP rejects /[<>\x00-\x1F\x7F]/ after trim.
// eslint-disable-next-line no-control-regex
const LABEL_FORBIDDEN_RE = /[<>\x00-\x1F\x7F]/;
/** Exact Title Case: single-space separated words, each starting with A-Z or 0-9. */
const TITLE_CASE_RE = /^[A-Z0-9][^\s]*(?: [A-Z0-9][^\s]*)*$/;

export function validateW3dSwatchLabel(label: unknown): string | null {
  if (typeof label !== "string") return "label must be a string";
  if (label !== label.trim()) return `label "${label}" has leading/trailing whitespace`;
  if (label.length === 0) return "label is empty";
  if (Buffer.byteLength(label, "utf8") > W3D_PUSH_MAX_LABEL_BYTES) {
    return `label "${label.slice(0, 40)}..." exceeds ${W3D_PUSH_MAX_LABEL_BYTES} bytes`;
  }
  if (LABEL_FORBIDDEN_RE.test(label)) return `label "${label}" contains < > or control characters`;
  if (!TITLE_CASE_RE.test(label)) return `label "${label}" is not exact Title Case`;
  return null;
}

export function isAllowedW3dPushUrl(url: unknown): boolean {
  if (typeof url !== "string" || url === "") return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:") return false;
  if (u.port !== "" || u.username !== "" || u.password !== "") return false;
  return (W3D_ALLOWED_TEXTURE_HOSTS as readonly string[]).includes(u.hostname);
}

function validateScale(scale: unknown): string | null {
  if (scale === null) return null;
  if (typeof scale !== "number" || !Number.isFinite(scale)) return "scale must be null or a finite number";
  if (scale < W3D_PUSH_MIN_SCALE || scale > W3D_PUSH_MAX_SCALE) {
    return `scale ${scale} outside ${W3D_PUSH_MIN_SCALE}..${W3D_PUSH_MAX_SCALE}`;
  }
  return null;
}

/**
 * Validates and normalizes rows into the exact wire shape. Tombstones drop every
 * field except `label` and `removed`, so no `scale: 0.0` can reach WordPress.
 */
export function normalizeW3dSwatchPush(rows: unknown): W3dSwatchPushRow[] {
  const errors: string[] = [];
  if (!Array.isArray(rows)) throw new W3dSwatchPushValidationError(["swatches must be an array"]);
  if (rows.length < 1 || rows.length > W3D_PUSH_MAX_ROWS) {
    throw new W3dSwatchPushValidationError([`swatches must have 1..${W3D_PUSH_MAX_ROWS} rows (got ${rows.length})`]);
  }
  const seen = new Set<string>();
  const out: W3dSwatchPushRow[] = [];
  rows.forEach((raw, i) => {
    const at = `swatches[${i}]`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      errors.push(`${at}: must be an object`);
      return;
    }
    const row = raw as Record<string, unknown>;
    const labelErr = validateW3dSwatchLabel(row.label);
    if (labelErr) {
      errors.push(`${at}: ${labelErr}`);
      return;
    }
    const label = row.label as string;
    if (seen.has(label)) {
      errors.push(`${at}: duplicate label "${label}"`);
      return;
    }
    seen.add(label);

    if (row.removed === true) {
      out.push({ label, removed: true });
      return;
    }
    if (row.removed !== undefined && row.removed !== false) {
      errors.push(`${at}: removed must be true, false or omitted`);
      return;
    }
    if (!isAllowedW3dPushUrl(row.url)) {
      errors.push(`${at} "${label}": url must be https on ${W3D_ALLOWED_TEXTURE_HOSTS.join(", ")}`);
      return;
    }
    const upsert: W3dSwatchUpsert = { label, url: row.url as string };
    if ("scale" in row && row.scale !== undefined) {
      const scaleErr = validateScale(row.scale);
      if (scaleErr) {
        errors.push(`${at} "${label}": ${scaleErr}`);
        return;
      }
      upsert.scale = row.scale as number | null;
    }
    for (const key of ["group", "sku"] as const) {
      const v = row[key];
      if (v === undefined || v === null) continue;
      if (typeof v !== "string" || LABEL_FORBIDDEN_RE.test(v)) {
        errors.push(`${at} "${label}": ${key} must be a plain string`);
        return;
      }
      upsert[key] = v;
    }
    out.push(upsert);
  });
  if (errors.length) throw new W3dSwatchPushValidationError(errors);
  return out;
}

export function normalizeW3dPurgeProductIds(ids: unknown): number[] {
  if (ids === undefined || ids === null) return [];
  if (!Array.isArray(ids)) throw new W3dSwatchPushValidationError(["purge_product_ids must be an array"]);
  if (ids.length > W3D_PUSH_MAX_PURGE_IDS) {
    throw new W3dSwatchPushValidationError([`purge_product_ids max ${W3D_PUSH_MAX_PURGE_IDS}`]);
  }
  const bad = ids.filter((n) => typeof n !== "number" || !Number.isSafeInteger(n) || n <= 0);
  if (bad.length) {
    throw new W3dSwatchPushValidationError([`purge_product_ids must be positive ints (bad: ${bad.join(",")})`]);
  }
  return [...new Set(ids as number[])];
}

// ---------------------------------------------------------------------------
// Seeds
// ---------------------------------------------------------------------------

function registryRowToPush(row: W3dSwatchRow): W3dSwatchUpsert {
  return { label: row.label, group: row.group, sku: row.sku, url: row.url, scale: row.scale };
}

/** Full 32-row baked registry as push rows (Dekton keeps `scale: null`). */
export function buildW3dSeedSwatchPush(
  registry: readonly W3dSwatchRow[] = W3D_SWATCH_REGISTRY,
): W3dSwatchUpsert[] {
  return registry.map(registryRowToPush);
}

/** Subset of the registry by exact label, for incremental finish updates. */
export function buildW3dRegistrySubsetPush(
  labels: readonly string[],
  registry: readonly W3dSwatchRow[] = W3D_SWATCH_REGISTRY,
): W3dSwatchUpsert[] {
  const byLabel = new Map(registry.map((r) => [r.label, r]));
  const missing = labels.filter((l) => !byLabel.has(l));
  if (missing.length) {
    throw new W3dSwatchPushValidationError([`unknown registry labels: ${missing.join(", ")}`]);
  }
  return labels.map((l) => registryRowToPush(byLabel.get(l)!));
}

export function w3dTombstones(labels: readonly string[]): W3dSwatchTombstone[] {
  return labels.map((label) => ({ label, removed: true }));
}

// ---------------------------------------------------------------------------
// Body + push
// ---------------------------------------------------------------------------

export function buildW3dSwatchSyncBody(input: {
  swatches?: readonly unknown[];
  purgeProductIds?: readonly number[];
  remoteDryRun?: boolean;
}): { body: W3dSwatchSyncBody; rawBody: string } {
  const body: W3dSwatchSyncBody = {};
  if (input.swatches !== undefined) body.swatches = normalizeW3dSwatchPush(input.swatches);
  const purge = normalizeW3dPurgeProductIds(input.purgeProductIds);
  if (purge.length) body.purge_product_ids = purge;
  if (input.remoteDryRun) body.dry_run = true;
  if (!body.swatches && !body.purge_product_ids) {
    throw new W3dSwatchPushValidationError(["nothing to push: pass swatches and/or purgeProductIds"]);
  }
  return { body, rawBody: JSON.stringify(body) };
}

export function normalizeWordPressBaseUrl(baseUrl: string): string {
  let u: URL;
  try {
    u = new URL(baseUrl.trim());
  } catch {
    throw new W3dSwatchPushValidationError([`invalid baseUrl "${baseUrl}"`]);
  }
  if (u.protocol !== "https:") throw new W3dSwatchPushValidationError(["baseUrl must be https"]);
  return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
}

export type W3dSwatchPushMode = "local-dry-run" | "remote-dry-run" | "execute";

export type PushW3dSwatchesOptions = {
  baseUrl: string;
  sharedSecret: string;
  swatches?: readonly unknown[];
  purgeProductIds?: readonly number[];
  /** Default true: sign and preview locally, never call fetch. */
  dryRun?: boolean;
  /** Only when dryRun is false: POST with signed `dry_run: true` (still writes WP sync state). */
  remoteDryRun?: boolean;
  fetchImpl?: typeof fetch;
  nowMs?: number;
  nonce?: string;
  timeoutMs?: number;
};

export type PushW3dSwatchesResult = {
  mode: W3dSwatchPushMode;
  endpoint: string;
  posted: boolean;
  rowCount: number;
  tombstoneCount: number;
  purgeProductIds: number[];
  request: SignedW3dSwatchRequest;
  httpStatus: number | null;
  response: W3dSwatchSyncResponse | null;
  error: string | null;
};

export async function pushW3dSwatchesToWordPress(
  opts: PushW3dSwatchesOptions,
): Promise<PushW3dSwatchesResult> {
  const dryRun = opts.dryRun !== false;
  const mode: W3dSwatchPushMode = dryRun ? "local-dry-run" : opts.remoteDryRun ? "remote-dry-run" : "execute";
  const endpoint = `${normalizeWordPressBaseUrl(opts.baseUrl)}${W3D_SWATCH_SYNC_PATH}`;
  const { body, rawBody } = buildW3dSwatchSyncBody({
    swatches: opts.swatches,
    purgeProductIds: opts.purgeProductIds,
    remoteDryRun: mode === "remote-dry-run",
  });
  const request = signW3dSwatchSyncRequest(opts.sharedSecret, rawBody, { nowMs: opts.nowMs, nonce: opts.nonce });
  const rows = body.swatches ?? [];
  const base: PushW3dSwatchesResult = {
    mode,
    endpoint,
    posted: false,
    rowCount: rows.length,
    tombstoneCount: rows.filter((r) => r.removed === true).length,
    purgeProductIds: body.purge_product_ids ?? [],
    request,
    httpStatus: null,
    response: null,
    error: null,
  };
  if (dryRun) return base;

  const doFetch = opts.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(endpoint, {
      method: "POST",
      headers: request.headers,
      body: rawBody,
      redirect: "error",
      signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000),
    });
  } catch (e) {
    return { ...base, posted: true, error: e instanceof Error ? e.message : String(e) };
  }
  const text = await res.text();
  let json: W3dSwatchSyncResponse | null = null;
  try {
    json = text ? (JSON.parse(text) as W3dSwatchSyncResponse) : null;
  } catch {
    json = null;
  }
  const error = res.ok
    ? null
    : `HTTP ${res.status}${json?.code ? ` ${json.code}` : ""}: ${json?.message ?? text.slice(0, 200)}`;
  return { ...base, posted: true, httpStatus: res.status, response: json, error };
}
