/**
 * Canonical Hub finish -> W3D swatch push mapper.
 *
 * Hub finishes live in `ecommerce_finish_assets` (uppercase SKU keys, operator
 * display names, numeric-as-string calibration). The live WordPress side keys
 * swatches by the byte-exact Title Case WAPF option label in
 * `W3D_SWATCH_REGISTRY`. This module bridges the two:
 *
 * - Resolves any Hub key form (`fab-can-nav`, `canvas_navy`, `canvas navy`,
 *   roster aliases such as `DKT-ENTZO`) to the registry row, keyed by SKU so
 *   roster display names that differ from live labels (Entzo vs Edora) still
 *   land on the live label.
 * - Known SKUs keep the registry label and group. `source: "registry"` pushes
 *   the registry row verbatim; `source: "hub"` lets an allowlisted HTTPS 2K
 *   texture and a calibrated pattern repeat override url/scale.
 * - Dekton always pushes `scale: null` (inherits product texture scale).
 * - New (33rd+) finishes are mapped from Hub data and must carry an allowlisted
 *   HTTPS texture URL; their label is the display name in Title Case.
 * - Disabled finishes (`uploaded_by = ecommerce:disabled`) become tombstones.
 *
 * Pure: no DB or network access.
 */
import {
  ECOMMERCE_FINISH_DISABLED_SENTINEL,
  resolveEcommerceFinishSku,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  isAllowedW3dPushUrl,
  normalizeW3dPurgeProductIds,
  validateW3dSwatchLabel,
  W3D_PUSH_MAX_SCALE,
  W3D_PUSH_MIN_SCALE,
  type W3dSwatchPushRow,
  type W3dSwatchUpsert,
} from "./w3d-swatch-hub-push";
import { W3D_SWATCH_REGISTRY, type W3dSwatchRow } from "./w3d-swatch-registry-v1821";

export type W3dSwatchGroup = W3dSwatchRow["group"];

/** Structural subset of `EcommerceFinishAssetRow` (drizzle numerics arrive as strings). */
export type W3dHubFinishInput = {
  sku: string;
  display_name?: string | null;
  finish_category?: string | null;
  material_family?: string | null;
  texture_2k_url?: string | null;
  pattern_repeat_w_in?: string | number | null;
  repeat_inches_x?: string | number | null;
  uploaded_by?: string | null;
};

export type W3dFinishMapSource = "registry" | "hub";

export type W3dFinishMapOptions = {
  source?: W3dFinishMapSource;
  /** Product IDs whose PDP caches to purge; empty lets WordPress purge the phase-1 set. */
  purgeProductIds?: readonly number[];
  registry?: readonly W3dSwatchRow[];
};

export type W3dFinishMapSkip = { sku: string; reason: string };

export type W3dFinishMapResult = {
  swatches: W3dSwatchPushRow[];
  purgeProductIds: number[];
  skipped: W3dFinishMapSkip[];
};

/** Default scale for groups with no per-finish calibration. */
export const W3D_GROUP_DEFAULT_SCALE: Readonly<Record<W3dSwatchGroup, number | null>> = {
  powder: 12,
  sunbrella: 12,
  ultraleather: 12,
  dekton: null,
};

/** `Canvas-Navy`, `canvas_navy`, ` CANVAS  navy ` -> `canvas navy`. */
export function normalizeW3dFinishKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, " ")
    .trim();
}

/** `canvas navy` -> `Canvas Navy`; leaves already-cased words alone. */
export function toW3dTitleCase(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, " ")
    .split(" ")
    .map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : w))
    .join(" ");
}

type RegistryIndex = { bySku: Map<string, W3dSwatchRow>; byKey: Map<string, W3dSwatchRow> };

const indexCache = new WeakMap<readonly W3dSwatchRow[], RegistryIndex>();

function indexRegistry(registry: readonly W3dSwatchRow[]): RegistryIndex {
  const hit = indexCache.get(registry);
  if (hit) return hit;
  const bySku = new Map<string, W3dSwatchRow>();
  const byKey = new Map<string, W3dSwatchRow>();
  for (const row of registry) {
    bySku.set(row.sku.toUpperCase(), row);
    byKey.set(normalizeW3dFinishKey(row.label), row);
    byKey.set(normalizeW3dFinishKey(row.sku), row);
  }
  const idx = { bySku, byKey };
  indexCache.set(registry, idx);
  return idx;
}

/**
 * Resolve a Hub key (SKU, roster alias, lowercase/slug label) to the live
 * registry row, or null for finishes WordPress does not know yet.
 */
export function resolveW3dRegistryRow(
  key: string,
  registry: readonly W3dSwatchRow[] = W3D_SWATCH_REGISTRY,
): W3dSwatchRow | null {
  if (!key?.trim()) return null;
  const { bySku, byKey } = indexRegistry(registry);
  const upper = key.trim().toUpperCase();
  const direct = bySku.get(upper);
  if (direct) return direct;
  const canonical = resolveEcommerceFinishSku(upper);
  if (canonical && bySku.has(canonical)) return bySku.get(canonical)!;
  return byKey.get(normalizeW3dFinishKey(key)) ?? null;
}

/** Byte-exact live WAPF label for a Hub key, or null when unregistered. */
export function w3dLiveLabelFor(key: string, registry?: readonly W3dSwatchRow[]): string | null {
  return resolveW3dRegistryRow(key, registry)?.label ?? null;
}

export function w3dGroupForHubFinish(f: W3dHubFinishInput): W3dSwatchGroup | null {
  const cat = (f.finish_category ?? "").toLowerCase();
  const fam = (f.material_family ?? "").toLowerCase();
  const sku = f.sku.trim().toUpperCase();
  if (cat === "dekton" || fam.startsWith("dekton") || sku.startsWith("DKT-")) return "dekton";
  if (cat === "powder" || fam.startsWith("powdercoat") || sku.startsWith("PWD-")) return "powder";
  if (fam === "ultraleather" || /-ULT$/.test(sku)) return "ultraleather";
  if (cat === "fabric" || fam.startsWith("sunbrella") || sku.startsWith("FAB-")) return "sunbrella";
  return null;
}

function calibratedScale(f: W3dHubFinishInput): number | null {
  for (const v of [f.pattern_repeat_w_in, f.repeat_inches_x]) {
    if (v === null || v === undefined || v === "") continue;
    const n = typeof v === "number" ? v : Number(v);
    if (Number.isFinite(n) && n >= W3D_PUSH_MIN_SCALE && n <= W3D_PUSH_MAX_SCALE) return n;
  }
  return null;
}

function hubTextureUrl(f: W3dHubFinishInput): string | null {
  const url = f.texture_2k_url?.trim();
  return url && isAllowedW3dPushUrl(url) ? url : null;
}

export function isW3dHubFinishDisabled(f: W3dHubFinishInput): boolean {
  return (f.uploaded_by ?? "").trim().toLowerCase() === ECOMMERCE_FINISH_DISABLED_SENTINEL;
}

/** Map one Hub finish; returns a push row or a skip reason. */
export function mapHubFinishToW3dSwatch(
  f: W3dHubFinishInput,
  opts: Pick<W3dFinishMapOptions, "source" | "registry"> = {},
): { row: W3dSwatchPushRow } | { skip: string } {
  const source = opts.source ?? "registry";
  const known = resolveW3dRegistryRow(f.sku, opts.registry);
  const group = known?.group ?? w3dGroupForHubFinish(f);
  if (!group) return { skip: `category "${f.finish_category ?? ""}" is not a W3D swatch group` };

  const label = known?.label ?? toW3dTitleCase(f.display_name ?? "");
  const labelErr = validateW3dSwatchLabel(label);
  if (labelErr) return { skip: labelErr };

  if (isW3dHubFinishDisabled(f)) return { row: { label, removed: true } };

  let url: string | null;
  let scale: number | null;
  if (known && source === "registry") {
    url = known.url;
    scale = known.scale;
  } else {
    url = (source === "hub" ? hubTextureUrl(f) : null) ?? known?.url ?? hubTextureUrl(f);
    scale =
      group === "dekton" ? null : (calibratedScale(f) ?? known?.scale ?? W3D_GROUP_DEFAULT_SCALE[group]);
  }
  if (group === "dekton") scale = null;
  if (!url) return { skip: "no allowlisted https 2K texture url" };

  const row: W3dSwatchUpsert = { label, url, scale, group };
  const sku = known?.sku ?? f.sku.trim().toUpperCase();
  if (sku) row.sku = sku;
  return { row };
}

/**
 * Map a batch of Hub finishes into a validated push payload. Duplicate labels
 * keep the last occurrence (matches WordPress label-keyed overlay semantics).
 */
export function mapHubFinishesToW3dPush(
  finishes: readonly W3dHubFinishInput[],
  opts: W3dFinishMapOptions = {},
): W3dFinishMapResult {
  const byLabel = new Map<string, W3dSwatchPushRow>();
  const skipped: W3dFinishMapSkip[] = [];
  for (const f of finishes) {
    const out = mapHubFinishToW3dSwatch(f, opts);
    if ("skip" in out) skipped.push({ sku: f.sku, reason: out.skip });
    else byLabel.set(out.row.label, out.row);
  }
  return {
    swatches: [...byLabel.values()],
    purgeProductIds: normalizeW3dPurgeProductIds(opts.purgeProductIds),
    skipped,
  };
}
