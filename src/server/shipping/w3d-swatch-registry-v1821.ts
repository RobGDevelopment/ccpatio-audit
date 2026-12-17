/**
 * v1.8.21 W3D swatch registry — single source of truth (SSOT).
 * Exported + JSON-serialisable. Mirrored into the Hub shipping PHP payload.
 * FAB texture URLs use the same content-addressed scheme as V1818_FAB_ASSETS
 * (kept local to avoid a circular import with woo-shipping-plugin-zip).
 */
import { createHash } from "node:crypto";

export type W3dSwatchRow = {
  label: string;
  group: "powder" | "sunbrella" | "ultraleather" | "dekton";
  url: string;
  scale: number | null;
  sku: string;
};

const V1818_FAB_BASE =
  "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes";

/** Exact Supabase project host used by V1818_FAB_ASSETS texture URLs (not a wildcard). */
export const W3D_SUPABASE_TEXTURE_HOST = "nnvxmrwazvxuojgvzxrz.supabase.co";

/** HTTPS hosts allowed for Hub-pushed dynamic swatch texture URLs. */
export const W3D_ALLOWED_TEXTURE_HOSTS: readonly string[] = [
  "www.ccpatio.com",
  "ccpatio.com",
  W3D_SUPABASE_TEXTURE_HOST,
];

export type W3dDynamicSwatchPatch = {
  label: string;
  group?: string;
  sku?: string;
  url?: string;
  scale?: number | null;
  removed?: boolean;
};

export type W3dEffectiveSwatchRow = W3dSwatchRow & { removed?: boolean };

/** Texture sha8 — byte-identical to V1818_FAB_ASSET_SHA8 texture column. */
const FAB_TEX_SHA8: Readonly<Record<string, string>> = {
  "FAB-CAB-CLA": "9ed4df5d",
  "FAB-CAN-BLA": "b477daca",
  "FAB-CAN-HEN": "80c6e763",
  "FAB-CAN-NAV": "730e2c74",
  "FAB-CAN-WHI": "7bbb57d3",
  "FAB-CRU-ASH": "cb719229",
  "FAB-DUM-STU": "933bdd50",
  "FAB-HER-PAP": "b6fe647e",
  "FAB-KIN-SIL": "7c920cac",
  "FAB-MET-CLO": "f412d041",
  "FAB-POS-SAP": "0d441220",
  "FAB-PRE-FAW": "9743e5c9",
  "FAB-RIT-NEC": "616d5968",
  "FAB-RIT-ROS": "06640259",
  "FAB-RUE-COS": "a9db9b71",
  "FAB-SHE-LIN": "b34dd563",
  "FAB-BEA-ULT": "d517d1b1",
  "FAB-BLA-MOO": "43d0f439",
  "FAB-SAV-ULT": "4cf43f5a",
  "FAB-SNO-CAP": "d306cee6",
};

function fab(sku: string): string {
  const sha = FAB_TEX_SHA8[sku];
  if (!sha) throw new Error(`Missing FAB texture sha8 for ${sku}`);
  return `${V1818_FAB_BASE}/${sku}/texture-2048-${sha}.jpg`;
}

const PWD = {
  Black: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/PWD-BLACK/texture-2048-45b5e83b.jpg",
  Bone: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/PWD-BONE/texture-2048-6d70fc92.jpg",
  Gray: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/PWD-FANUC-GRAY/texture-2048-7c321dd9.jpg",
  Beige: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/PWD-LITE-BEIGE/texture-2048-ca0a4071.jpg",
  Bronze: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/PWD-OIL-RUB-BRONZE/texture-2048-3ddb5ce7.jpg",
  White: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/PWD-WHITE/texture-2048-8e4cc459.jpg",
} as const;

const DKT = {
  Aldem: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/DKT-ALDEM/texture-2048-1aa255f8.jpg",
  Aura: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/DKT-AURA/texture-2048-91875623.jpg",
  Nilium: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/DKT-NILIUM/texture-2048-1127c762.jpg",
  Lumina: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/DKT-LUMINA/texture-2048-371252a3.jpg",
  Edora: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/DKT-EDORA/texture-2048-74530ad1.jpg",
  Strato: "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/DKT-STRATO/texture-2048-a5de6521.jpg",
} as const;

/** Exact live APF labels (byte-exact Title Case) — 32 rows. */
export const W3D_SWATCH_REGISTRY: readonly W3dSwatchRow[] = [
  // powder (scale 12.0)
  { label: "Black", group: "powder", url: PWD.Black, scale: 12.0, sku: "PWD-BLACK" },
  { label: "Bone", group: "powder", url: PWD.Bone, scale: 12.0, sku: "PWD-BONE" },
  { label: "Gray", group: "powder", url: PWD.Gray, scale: 12.0, sku: "PWD-FANUC-GRAY" },
  { label: "Beige", group: "powder", url: PWD.Beige, scale: 12.0, sku: "PWD-LITE-BEIGE" },
  { label: "Bronze", group: "powder", url: PWD.Bronze, scale: 12.0, sku: "PWD-OIL-RUB-BRONZE" },
  { label: "White", group: "powder", url: PWD.White, scale: 12.0, sku: "PWD-WHITE" },
  // sunbrella
  // scale = physical inches per tile (viewer.js repeat = 1/scale), same convention as Rue Coastal 5.75 / Posh Sapphire 6.5.
  { label: "Cabana Classic", group: "sunbrella", url: fab("FAB-CAB-CLA"), scale: 6.81, sku: "FAB-CAB-CLA" },
  { label: "Canvas Black", group: "sunbrella", url: fab("FAB-CAN-BLA"), scale: 12, sku: "FAB-CAN-BLA" },
  { label: "Canvas Henna", group: "sunbrella", url: fab("FAB-CAN-HEN"), scale: 12, sku: "FAB-CAN-HEN" },
  { label: "Canvas Navy", group: "sunbrella", url: fab("FAB-CAN-NAV"), scale: 12, sku: "FAB-CAN-NAV" },
  { label: "Canvas White", group: "sunbrella", url: fab("FAB-CAN-WHI"), scale: 12, sku: "FAB-CAN-WHI" },
  { label: "Crush Ash", group: "sunbrella", url: fab("FAB-CRU-ASH"), scale: 12, sku: "FAB-CRU-ASH" },
  { label: "Dumont Stucco", group: "sunbrella", url: fab("FAB-DUM-STU"), scale: 12, sku: "FAB-DUM-STU" },
  { label: "Heritage Papyrus", group: "sunbrella", url: fab("FAB-HER-PAP"), scale: 12, sku: "FAB-HER-PAP" },
  { label: "Kindle Silk", group: "sunbrella", url: fab("FAB-KIN-SIL"), scale: 8, sku: "FAB-KIN-SIL" },
  { label: "Metamorphic Cloud", group: "sunbrella", url: fab("FAB-MET-CLO"), scale: 12, sku: "FAB-MET-CLO" },
  { label: "Posh Sapphire", group: "sunbrella", url: fab("FAB-POS-SAP"), scale: 6.5, sku: "FAB-POS-SAP" },
  { label: "Precise Fawn", group: "sunbrella", url: fab("FAB-PRE-FAW"), scale: 23, sku: "FAB-PRE-FAW" },
  { label: "Ritsy Nectar", group: "sunbrella", url: fab("FAB-RIT-NEC"), scale: 12, sku: "FAB-RIT-NEC" },
  { label: "Ritsy Rosemary", group: "sunbrella", url: fab("FAB-RIT-ROS"), scale: 12, sku: "FAB-RIT-ROS" },
  { label: "Rue Coastal", group: "sunbrella", url: fab("FAB-RUE-COS"), scale: 5.75, sku: "FAB-RUE-COS" },
  { label: "Shelter Linen", group: "sunbrella", url: fab("FAB-SHE-LIN"), scale: 8.571, sku: "FAB-SHE-LIN" },
  // ultraleather
  { label: "Beacon", group: "ultraleather", url: fab("FAB-BEA-ULT"), scale: 12, sku: "FAB-BEA-ULT" },
  { label: "Savanna", group: "ultraleather", url: fab("FAB-SAV-ULT"), scale: 12, sku: "FAB-SAV-ULT" },
  { label: "Snowcap", group: "ultraleather", url: fab("FAB-SNO-CAP"), scale: 12, sku: "FAB-SNO-CAP" },
  { label: "Black Moor", group: "ultraleather", url: fab("FAB-BLA-MOO"), scale: 12, sku: "FAB-BLA-MOO" },
  // dekton (scale null — inherits product _w3d_swatch_texture_scale)
  { label: "Aldem", group: "dekton", url: DKT.Aldem, scale: null, sku: "DKT-ALDEM" },
  { label: "Aura", group: "dekton", url: DKT.Aura, scale: null, sku: "DKT-AURA" },
  { label: "Nilium", group: "dekton", url: DKT.Nilium, scale: null, sku: "DKT-NILIUM" },
  { label: "Lumina", group: "dekton", url: DKT.Lumina, scale: null, sku: "DKT-LUMINA" },
  { label: "Edora", group: "dekton", url: DKT.Edora, scale: null, sku: "DKT-EDORA" },
  { label: "Strato", group: "dekton", url: DKT.Strato, scale: null, sku: "DKT-STRATO" },
] as const;

/** Molded color labels that are intentionally unregistered (no Hub texture sync). */
export const MOLDED_UNREGISTERED_LABELS: readonly string[] = [
  "Anthracite Gray",
  "Dark Blue",
  "Desert Sandstone",
  "Gray Granite",
  "Light Blue",
  "Lime Green",
  "Medium Blue",
  "Medium Gray",
  "Orange",
  "Red",
  "River Rock",
  "Surf Blue",
  "Violet",
  "White Granite",
  "Yellow",
] as const;

/** Molded White strip products — strip data-w3d-hires / scale attrs for label White. */
export const MOLDED_WHITE_STRIP_PRODUCT_IDS: readonly number[] = [28316, 28325, 28326, 28335];

/**
 * Hard-coded Phase-1 52 PDP Woo IDs from reports/hub-shipping-v1819/live-v1818-audit-52pdp.json
 * (unique ids, ascending).
 */
export const PHASE1_52_PDP_IDS: readonly number[] = [
  8598, 9449, 9455, 27630, 27650, 27660, 27674, 27687, 27703, 27719, 27748, 27754, 27767, 27787,
  27796, 27813, 27816, 27824, 27830, 27836, 27849, 27862, 27902, 27927, 27945, 27948, 28147, 28191,
  28202, 28206, 28227, 28248, 28262, 28276, 28288, 28305, 28316, 28325, 28326, 28335, 28337, 29163,
  30390, 30401, 30438, 30439, 30453, 30467, 30749, 30777, 30812, 30852,
];

/** Every registered FAB SKU → tile inches (no implicit 12 fallback for registered SKUs). */
export function fabTileInchesFromRegistry(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of W3D_SWATCH_REGISTRY) {
    if (!row.sku.startsWith("FAB-")) continue;
    if (row.scale == null || !Number.isFinite(row.scale)) {
      throw new Error(`FAB row ${row.sku} missing finite scale`);
    }
    out[row.sku] = row.scale;
  }
  return out;
}

/** Canonical JSON (label-sorted) — algorithm mirrored in PHP for hash parity. */
export function w3dSwatchRegistryCanonicalJson(): string {
  const sorted = [...W3D_SWATCH_REGISTRY].sort((a, b) => a.label.localeCompare(b.label));
  return JSON.stringify(sorted);
}

export function w3dSwatchRegistryHash(): string {
  return createHash("sha256").update(w3dSwatchRegistryCanonicalJson()).digest("hex");
}

export function w3dSwatchRegistryByLabel(): Record<string, W3dSwatchRow> {
  const out: Record<string, W3dSwatchRow> = {};
  for (const row of W3D_SWATCH_REGISTRY) out[row.label] = row;
  return out;
}

/**
 * Merge baked N1 bootstrap rows with a label-keyed dynamic overlay (Hub push).
 * Overlay may update url/scale, add new labels, or tombstone via removed:true.
 * Mirrors PHP ccpatio_hub_get_effective_w3d_registry().
 */
export function mergeW3dEffectiveRegistry(
  baked: readonly W3dSwatchRow[] = W3D_SWATCH_REGISTRY,
  overlay: Record<string, W3dDynamicSwatchPatch> = {},
): W3dEffectiveSwatchRow[] {
  const map = new Map<string, W3dEffectiveSwatchRow>();
  for (const row of baked) {
    map.set(row.label, { ...row });
  }
  for (const [key, patch] of Object.entries(overlay)) {
    const label = (patch.label ?? key).trim();
    if (!label) continue;
    const prev = map.get(label) ?? {
      label,
      group: "sunbrella" as W3dSwatchRow["group"],
      url: "",
      scale: null,
      sku: "",
    };
    const next: W3dEffectiveSwatchRow = {
      label,
      group: (patch.group as W3dSwatchRow["group"] | undefined) || prev.group,
      sku: patch.sku != null && patch.sku !== "" ? patch.sku : prev.sku,
      url: patch.url != null && patch.url !== "" ? patch.url : prev.url,
      scale: Object.prototype.hasOwnProperty.call(patch, "scale") ? (patch.scale ?? null) : prev.scale,
    };
    if (patch.removed === true) next.removed = true;
    map.set(label, next);
  }
  return [...map.values()];
}

/** Active rows for upsert_swatch — tombstones excluded. */
export function w3dActiveRegistryRows(
  effective: readonly W3dEffectiveSwatchRow[],
): W3dSwatchRow[] {
  return effective
    .filter((r) => r.removed !== true)
    .map(({ removed: _r, ...row }) => row);
}

/** Canonical sorted JSON for effective registry (includes tombstones). */
export function w3dEffectiveRegistryCanonicalJson(
  effective: readonly W3dEffectiveSwatchRow[],
): string {
  const sorted = [...effective].sort((a, b) => a.label.localeCompare(b.label));
  return JSON.stringify(sorted);
}

export function w3dEffectiveRegistryHash(
  effective: readonly W3dEffectiveSwatchRow[],
): string {
  return createHash("sha256").update(w3dEffectiveRegistryCanonicalJson(effective)).digest("hex");
}

/** Strict HTTPS host allowlist check for Hub-pushed texture URLs. */
export function isAllowedW3dTextureUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return false;
    return (W3D_ALLOWED_TEXTURE_HOSTS as readonly string[]).includes(u.host);
  } catch {
    return false;
  }
}
