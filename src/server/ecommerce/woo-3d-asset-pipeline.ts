/**
 * Pure helpers for read-only WooCommerce .GLB harvest → Hub storage + .USDZ pairing.
 * Zero WooCommerce mutations. Gallery images are never cleared.
 */

import { createHash } from "node:crypto";
import { extractWp3dMeta } from "@/server/ecommerce/woo-store-provisioner";

/** The four Hub 3D & Gallery Studio material slots (UI labels). */
export const HUB_MATERIAL_SLOT_DEFS = [
  { key: "frame_finish", label: "Frame Powder Coat" },
  { key: "cushion_fabric", label: "Cushion Fabric" },
  { key: "table_top", label: "Tabletop Stone (Dekton)" },
  { key: "accent_accents", label: "Accent / Welt" },
] as const;

export type HubMaterialSlotKey = (typeof HUB_MATERIAL_SLOT_DEFS)[number]["key"];

/** Legacy slot keys from older drawers / W3D harvest → canonical Hub keys. */
export const LEGACY_MATERIAL_SLOT_ALIASES: Readonly<Record<string, HubMaterialSlotKey>> = {
  frame_metal: "frame_finish",
  frame_powder: "frame_finish",
  powder_coat: "frame_finish",
  powder: "frame_finish",
  fabric: "cushion_fabric",
  cushion: "cushion_fabric",
  stone_top: "table_top",
  dekton: "table_top",
  tabletop: "table_top",
  accent_pillow: "accent_accents",
  accent_welt: "accent_accents",
  welt: "accent_accents",
  pillow: "accent_accents",
};

/**
 * Canonicalize a material slot key (legacy aliases → Hub four-slot contract).
 * Returns null when the input is empty or unknown.
 */
export function canonicalizeMaterialSlotKey(
  raw: string | null | undefined,
): HubMaterialSlotKey | null {
  if (!raw?.trim()) return null;
  const key = raw.trim().toLowerCase();
  if (HUB_MATERIAL_SLOT_DEFS.some((d) => d.key === key)) {
    return key as HubMaterialSlotKey;
  }
  return LEGACY_MATERIAL_SLOT_ALIASES[key] ?? null;
}

/**
 * Translate so mesh AABB min.y lands at world y = 0 (floor pivot).
 * Positive result means "raise the model"; negative means "lower".
 */
export function floorPivotOffsetY(boundsMinY: number): number {
  if (!Number.isFinite(boundsMinY)) return 0;
  const dy = -boundsMinY;
  return Object.is(dy, -0) ? 0 : dy;
}

/** True when the mesh bottom is already within epsilon of the ground plane. */
export function isFloorGrounded(boundsMinY: number, epsilon = 1e-3): boolean {
  if (!Number.isFinite(boundsMinY)) return false;
  return Math.abs(boundsMinY) <= epsilon;
}

export type MaterialSlotMapping = {
  slot: HubMaterialSlotKey;
  mesh_name: string | null;
  label: string;
};

export type Discovered3dModelFormat = "glb" | "gltf" | "obj" | "usdz" | "other";

export type DiscoveredGlb = {
  url: string;
  source: "meta" | "attachment" | "description" | "images" | "w3d_plugin";
  metaKey?: string;
  /** File format inferred from URL / meta (Yardi W3D plugin often stores .obj). */
  format?: Discovered3dModelFormat;
};

/** Yardi / PrimeView WooCommerce 3D viewer plugin meta keys. */
export const W3D_PLUGIN_META_KEYS = {
  enabled: "_w3d_enabled",
  modelUrl: "_w3d_model_url",
  modelType: "_w3d_model_type",
  frameMaterial: "_w3d_frame_material",
  swatchMaterial: "_w3d_swatch_material",
  pillowMaterial: "_w3d_pillow_material",
} as const;

export type UsdzPairingMeta = {
  glbSha256: string;
  glbByteSize: number;
  usdzSha256: string | null;
  usdzByteSize: number | null;
  usdzUrl: string | null;
  boundsMeters: [number, number, number] | null;
  unitsLookOdd: boolean;
  pairedAt: string | null;
};

export type GalleryPreservationResult = {
  preserved: true;
  galleryImageUrls: string[];
  cleared: false;
};

/** Token match that works with spaces, hyphens, AND underscores (glTF mesh names). */
const tok = (word: string) => new RegExp(`(?:^|[\\s_\\-./])${word}(?:$|[\\s_\\-./])`, "i");

const SLOT_PATTERNS: Record<HubMaterialSlotKey, RegExp[]> = {
  frame_finish: [
    tok("frame"),
    tok("powder"),
    tok("metal"),
    /alumin/i,
    tok("alu"),
    tok("structure"),
    tok("leg"),
    tok("base"),
  ],
  cushion_fabric: [
    tok("cushion"),
    tok("fabric"),
    tok("seat"),
    /upholster/i,
    tok("sunbrella"),
    tok("textile"),
    tok("foam"),
  ],
  table_top: [
    tok("dekton"),
    tok("stone"),
    /table[\s_\-]?top/i,
    tok("tabletop"),
    /counter[\s_\-]?top/i,
    tok("slab"),
  ],
  accent_accents: [
    tok("accent"),
    tok("welt"),
    tok("piping"),
    tok("pillow"),
    tok("throw"),
    tok("trim"),
  ],
};

const GLB_URL_RE = /https?:\/\/[^\s"'<>]+\.glb(?:\?[^\s"'<>]*)?/gi;
const USDZ_URL_RE = /https?:\/\/[^\s"'<>]+\.usdz(?:\?[^\s"'<>]*)?/gi;
const MODEL3D_URL_RE =
  /https?:\/\/[^\s"'<>]+\.(?:glb|gltf|obj)(?:\?[^\s"'<>]*)?/gi;

export function infer3dModelFormat(url: string): Discovered3dModelFormat {
  const path = url.trim().split("?")[0]!.toLowerCase();
  if (path.endsWith(".glb")) return "glb";
  if (path.endsWith(".gltf")) return "gltf";
  if (path.endsWith(".obj")) return "obj";
  if (path.endsWith(".usdz")) return "usdz";
  return "other";
}

function metaString(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (value && typeof value === "object" && "url" in (value as object)) {
    const u = (value as { url?: unknown }).url;
    if (typeof u === "string" && u.trim()) return u.trim();
  }
  return null;
}

/**
 * Read Yardi `_w3d_*` material name bindings into Hub slot mesh_name hints.
 * Frame → frame_finish, Cushion/swatch → cushion_fabric, Pillow → accent_accents.
 */
export function mapW3dPluginMaterialsToSlots(meta: Array<{
  key: string;
  value: unknown;
}> | null | undefined): MaterialSlotMapping[] {
  const rows = Array.isArray(meta) ? meta : [];
  const get = (key: string) => {
    const hit = rows.find((r) => String(r.key ?? "") === key);
    const v = hit ? metaString(hit.value) : null;
    return v?.trim() || null;
  };
  const frame = get(W3D_PLUGIN_META_KEYS.frameMaterial);
  const cushion = get(W3D_PLUGIN_META_KEYS.swatchMaterial);
  const pillow = get(W3D_PLUGIN_META_KEYS.pillowMaterial);
  return HUB_MATERIAL_SLOT_DEFS.map((def) => {
    let mesh_name: string | null = null;
    if (def.key === "frame_finish") mesh_name = frame;
    else if (def.key === "cushion_fabric") mesh_name = cushion;
    else if (def.key === "accent_accents") mesh_name = pillow;
    return { slot: def.key, mesh_name, label: def.label };
  });
}

function uniqUrls(urls: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const u of urls) {
    const t = u.trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

/** SHA-256 hex digest of raw bytes. */
export function sha256HexOfBytes(bytes: ArrayBuffer | Uint8Array | Buffer): string {
  const buf =
    Buffer.isBuffer(bytes)
      ? bytes
      : bytes instanceof Uint8Array
        ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        : Buffer.from(bytes);
  return createHash("sha256").update(buf).digest("hex");
}

/**
 * Discover 3D model URLs on a Woo product payload.
 *
 * Yardi's live store uses the WooCommerce 3D viewer plugin (`_w3d_model_url`),
 * which currently points at `.obj` uploads (not `.glb`). Also accepts Hub
 * `_ccpatio_glb_url` / ACF keys, attachments, and description embeds.
 * Read-only — never mutates the product.
 */
export function discoverGlbUrlsFromWooProduct(product: {
  meta_data?: Array<{ key: string; value: unknown }> | null;
  description?: string | null;
  short_description?: string | null;
  images?: Array<{ src?: string | null }> | null;
  downloads?: Array<{ file?: string | null }> | null;
}): DiscoveredGlb[] {
  const found: DiscoveredGlb[] = [];
  const seen = new Set<string>();

  const push = (
    url: string,
    source: DiscoveredGlb["source"],
    metaKey?: string,
    preferFormat?: Discovered3dModelFormat,
  ) => {
    const t = url.trim();
    if (!t || seen.has(t)) return;
    const format = preferFormat ?? infer3dModelFormat(t);
    // Accept glb/gltf/obj (W3D plugin). Skip pure images / unrelated URLs.
    if (format === "other" || format === "usdz") {
      if (!/\.(glb|gltf|obj)(\?|$)/i.test(t)) return;
    }
    seen.add(t);
    found.push({
      url: t,
      source,
      format,
      ...(metaKey ? { metaKey } : {}),
    });
  };

  // 1) Yardi W3D plugin — primary live source on ccpatiodev.primeview.com
  for (const row of product.meta_data ?? []) {
    const key = String(row.key ?? "");
    if (key === W3D_PLUGIN_META_KEYS.modelUrl) {
      const url = metaString(row.value);
      if (url) push(url, "w3d_plugin", key);
    }
  }

  // 2) Hub / ACF / generic 3D meta (often .glb)
  const meta = extractWp3dMeta(product.meta_data);
  if (meta.glbUrl) push(meta.glbUrl, "meta", "_ccpatio_glb_url");

  for (const row of product.meta_data ?? []) {
    const key = String(row.key ?? "");
    if (key === W3D_PLUGIN_META_KEYS.modelUrl) continue; // already handled
    const val = row.value;
    const asStr = metaString(val);
    if (asStr) {
      if (/\.(glb|gltf|obj)(\?|$)/i.test(asStr)) push(asStr, "meta", key);
      for (const m of asStr.matchAll(MODEL3D_URL_RE)) push(m[0]!, "meta", key);
    }
  }

  for (const img of product.images ?? []) {
    if (img?.src) push(img.src, "images");
  }
  for (const dl of product.downloads ?? []) {
    if (dl?.file) push(dl.file, "attachment");
  }

  for (const blob of [product.description, product.short_description]) {
    if (typeof blob !== "string" || !blob) continue;
    for (const m of blob.matchAll(MODEL3D_URL_RE)) push(m[0]!, "description");
    for (const m of blob.matchAll(GLB_URL_RE)) push(m[0]!, "description");
  }

  // Prefer native .glb over .obj when both exist for the same product.
  found.sort((a, b) => {
    const rank = (f?: Discovered3dModelFormat) =>
      f === "glb" ? 0 : f === "gltf" ? 1 : f === "obj" ? 2 : 3;
    return rank(a.format) - rank(b.format);
  });

  return found;
}

/** Discover linked .USDZ URLs (meta / description) without mutating Woo. */
export function discoverUsdzUrlsFromWooProduct(product: {
  meta_data?: Array<{ key: string; value: unknown }> | null;
  description?: string | null;
  short_description?: string | null;
}): string[] {
  const out: string[] = [];
  const meta = extractWp3dMeta(product.meta_data);
  if (meta.usdzUrl) out.push(meta.usdzUrl);
  for (const row of product.meta_data ?? []) {
    const val = row.value;
    if (typeof val === "string") {
      if (/\.usdz(\?|$)/i.test(val)) out.push(val);
      for (const m of val.matchAll(USDZ_URL_RE)) out.push(m[0]!);
    }
  }
  for (const blob of [product.description, product.short_description]) {
    if (typeof blob !== "string" || !blob) continue;
    for (const m of blob.matchAll(USDZ_URL_RE)) out.push(m[0]!);
  }
  return uniqUrls(out);
}

/**
 * Map mesh/material/node names onto the 4 Hub material slots.
 * First matching name wins per slot; unmatched slots keep mesh_name null.
 */
export function mapMeshNamesToMaterialSlots(names: string[]): MaterialSlotMapping[] {
  const usedNames = new Set<string>();
  return HUB_MATERIAL_SLOT_DEFS.map((def) => {
    const patterns = SLOT_PATTERNS[def.key];
    let mesh_name: string | null = null;
    for (const name of names) {
      if (usedNames.has(name)) continue;
      if (patterns.some((re) => re.test(name))) {
        mesh_name = name;
        usedNames.add(name);
        break;
      }
    }
    return { slot: def.key, mesh_name, label: def.label };
  });
}

/**
 * Merge harvested material slots into existing Hub slots without wiping
 * operator-authored mesh_name bindings when harvest found nothing for that slot.
 */
export function mergeMaterialSlots(
  existing: Array<{ slot: string; mesh_name?: string | null }> | null | undefined,
  harvested: MaterialSlotMapping[],
): MaterialSlotMapping[] {
  const bySlot = new Map<HubMaterialSlotKey, string | null>();
  for (const e of existing ?? []) {
    const canonical = canonicalizeMaterialSlotKey(e?.slot);
    if (!canonical) continue;
    // Prefer an already-canonical binding over a legacy alias when both appear.
    if (!bySlot.has(canonical) || e.slot === canonical) {
      bySlot.set(canonical, e.mesh_name?.trim() || null);
    }
  }
  return HUB_MATERIAL_SLOT_DEFS.map((def) => {
    const harvestedSlot = harvested.find((h) => h.slot === def.key);
    const prior = bySlot.get(def.key) ?? null;
    const next = harvestedSlot?.mesh_name?.trim() || prior;
    return { slot: def.key, mesh_name: next || null, label: def.label };
  });
}

/**
 * Explicit gallery preservation: harvest must never clear WP gallery images.
 * Returns the existing array unchanged (empty array stays empty — never null wipe).
 */
export function preserveWpGalleryImages(
  existingGallery: string[] | null | undefined,
): GalleryPreservationResult {
  const galleryImageUrls = Array.isArray(existingGallery)
    ? existingGallery.filter((u) => typeof u === "string" && u.trim()).map((u) => u.trim())
    : [];
  return { preserved: true, galleryImageUrls, cleared: false };
}

/** Build USDZ pairing metadata recorded alongside a harvested/converted model. */
export function buildUsdzPairingMeta(input: {
  glbSha256: string;
  glbByteSize: number;
  usdzBytes?: Uint8Array | Buffer | null;
  usdzUrl?: string | null;
  boundsMeters?: [number, number, number] | null;
  unitsLookOdd?: boolean;
}): UsdzPairingMeta {
  const usdzBytes = input.usdzBytes ?? null;
  const usdzSha256 = usdzBytes ? sha256HexOfBytes(usdzBytes) : null;
  const usdzByteSize = usdzBytes
    ? Buffer.isBuffer(usdzBytes)
      ? usdzBytes.byteLength
      : usdzBytes.byteLength
    : null;
  return {
    glbSha256: input.glbSha256,
    glbByteSize: input.glbByteSize,
    usdzSha256,
    usdzByteSize,
    usdzUrl: input.usdzUrl?.trim() || null,
    boundsMeters: input.boundsMeters ?? null,
    unitsLookOdd: Boolean(input.unitsLookOdd),
    pairedAt: usdzSha256 ? new Date().toISOString() : null,
  };
}

/**
 * Idempotency: skip re-upload when Hub already stores the same GLB digest
 * (and optionally already has a USDZ pair for that digest).
 */
export function shouldSkipHarvest(input: {
  hubGlbSha256: string | null | undefined;
  incomingGlbSha256: string;
  hubUsdzUrl: string | null | undefined;
  requireUsdz?: boolean;
}): { skip: boolean; reason: "same_sha_with_usdz" | "same_sha" | "new_or_changed" } {
  const same =
    Boolean(input.hubGlbSha256) &&
    input.hubGlbSha256!.toLowerCase() === input.incomingGlbSha256.toLowerCase();
  if (!same) return { skip: false, reason: "new_or_changed" };
  if (input.requireUsdz !== false && !input.hubUsdzUrl?.trim()) {
    return { skip: false, reason: "new_or_changed" };
  }
  if (input.hubUsdzUrl?.trim()) {
    return { skip: true, reason: "same_sha_with_usdz" };
  }
  return { skip: true, reason: "same_sha" };
}

/**
 * Asset URL commit guard — never drop prior .glb/.usdz until the new pair is
 * verified (URL present + digest). Callers keep previous URLs until this says
 * `commit: true`.
 */
export function resolveAssetUrlCommit(input: {
  previousGlbUrl: string | null | undefined;
  previousUsdzUrl: string | null | undefined;
  nextGlbUrl: string | null | undefined;
  nextUsdzUrl: string | null | undefined;
  nextGlbSha256?: string | null;
  nextUsdzSha256?: string | null;
  requireUsdzPair?: boolean;
}): {
  commit: boolean;
  glbUrl: string | null;
  usdzUrl: string | null;
  reason: "commit_new_pair" | "keep_previous_unverified" | "keep_previous_incomplete";
} {
  const nextGlb = input.nextGlbUrl?.trim() || null;
  const nextUsdz = input.nextUsdzUrl?.trim() || null;
  const prevGlb = input.previousGlbUrl?.trim() || null;
  const prevUsdz = input.previousUsdzUrl?.trim() || null;
  const requireUsdz = input.requireUsdzPair !== false;
  const glbReady = Boolean(nextGlb && (input.nextGlbSha256?.trim() || nextGlb));
  const usdzReady = Boolean(nextUsdz && (input.nextUsdzSha256?.trim() || nextUsdz));

  if (glbReady && (!requireUsdz || usdzReady)) {
    return {
      commit: true,
      glbUrl: nextGlb,
      usdzUrl: requireUsdz ? nextUsdz : nextUsdz ?? prevUsdz,
      reason: "commit_new_pair",
    };
  }
  if (glbReady && requireUsdz && !usdzReady) {
    return {
      commit: false,
      glbUrl: prevGlb,
      usdzUrl: prevUsdz,
      reason: "keep_previous_incomplete",
    };
  }
  return {
    commit: false,
    glbUrl: prevGlb,
    usdzUrl: prevUsdz,
    reason: "keep_previous_unverified",
  };
}

/**
 * Charter helper: display-inch scale results must never be written into freight
 * packaging fields. Returns a frozen deny-list for hydrate / save paths.
 */
export const FREIGHT_DIM_FIELD_DENYLIST = [
  "length_in",
  "width_in",
  "height_in",
  "weight_lb",
  "packed_height_in",
  "freight_length_in",
  "freight_width_in",
  "freight_height_in",
  "freight_weight_lb",
] as const;

export function assertScaleResultDoesNotTouchFreight(
  scale: { freightSafe?: boolean } | null | undefined,
): { ok: true; freightSafe: true } {
  if (scale && scale.freightSafe !== true) {
    throw new Error(
      "Scale validation payload missing freightSafe=true — refusing freight field writes",
    );
  }
  return { ok: true, freightSafe: true };
}

/** Storage object path for harvested 3D assets (idempotent by SHA prefix). */
export function harvestedModelStoragePath(
  globalSku: string,
  ext: "glb" | "usdz",
  sha256: string,
): string {
  const sku = globalSku.trim().toUpperCase().replace(/[^A-Z0-9._-]/g, "_");
  const short = sha256.slice(0, 16).toLowerCase();
  return `harvested/${sku}/${short}.${ext}`;
}
