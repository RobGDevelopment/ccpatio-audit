/**
 * Exact 32 e-commerce finishes (19932.jpg) — pure helpers, no I/O.
 * Scopes the GHL E-Commerce portal + Woo/PrimeView export filters.
 * Steel frame / +10% steel upcharge stay Hub-reference-only (never storefront).
 */

import { MET_ALUM_SKU, MET_STEEL_SKU } from "@/server/woocommerce/finish-keys";
import { STEEL_DISCONTINUED_REASON } from "@/server/ecommerce/alu10-pricing";
import { isStorefrontPartnerEmail } from "@/lib/launchpad-rbac";

export type EcommerceFinishFamily =
  | "sunbrella"
  | "ultraleather"
  | "dekton"
  | "powder";

export type EcommerceFinishCategory =
  | "fabric"
  | "powder"
  | "dekton"
  | "tenjam"
  | "ironwood"
  | "accent";

export type EcommerceFinishDefinition = {
  sku: string;
  displayName: string;
  family: EcommerceFinishFamily;
  category: EcommerceFinishCategory;
  /** Approximate hex until photoshoot texture lands. */
  hex: string;
  /** Pattern repeat inches (W×H); null = solid / no repeat. */
  patternRepeatIn: { w: number; h: number } | null;
  /** WooCommerce ACF / APF metadata key for this finish slot. */
  wooMetaKey: "fabric_sku" | "powder_coat" | "dekton";
  /** Prior Hub / Katana SKUs retained as aliases when retired/replaced. */
  aliases: readonly string[];
};

export const ECOMMERCE_FINISH_DISABLED_SENTINEL = "ecommerce:disabled";

/** Roles allowed on the Executive Control Center (in addition to executive emails). */
export const ECOMMERCE_PORTAL_ROLES = ["SuperAdmin"] as const;

/**
 * Operator emails (case-insensitive) treated as Executive merchandisers:
 * Mia, Kian, Alejandra, Paula, and Rob (GHL/Google admin).
 * SuperAdmin jump stays on ECOMMERCE_PORTAL_SUPERADMIN_EMAILS only.
 */
export const ECOMMERCE_PORTAL_OPERATOR_EMAILS = [
  "mia@ccpatio.com",
  "kian@ccpatio.com",
  "alejandra@ccpatio.com",
  "paula@ccpatio.com",
  "rjg.cal@gmail.com",
] as const;

/**
 * Emails that unlock full Master Catalog / Mission Control and are never treated
 * as Partner sessions. Yardi PrimeView / Gmail aliases included; John's
 * storefront-partner emails stay off this list so partner route ringfences
 * remain intact. Unused @optimizex.com aliases from PR #17 are intentionally
 * omitted — keep real @primeview.com / @ccpatio.com / @gmail.com only.
 */
export const ECOMMERCE_PORTAL_SUPERADMIN_EMAILS = [
  "rjg.cal@gmail.com",
  "mia@ccpatio.com",
  "yardi@primeview.com",
  "yardifox@gmail.com",
] as const;

/**
 * Mia Approver allowlist — may flip `mia_approval_status` / parent notes and
 * sync `sku_mappings.attributes.mia_phase1_approved`.
 */
export const ECOMMERCE_MIA_APPROVER_EMAILS = [
  "mia@ccpatio.com",
  "rjg.cal@gmail.com",
] as const;

/**
 * Trusted catalog operators (SuperAdmin emails plus John's PrimeView aliases) who may
 * edit merchandising even when their session is still classified as a Partner for
 * route guards. This roster does not grant live (Production) pushes: those follow the
 * stricter live-push allowlist in `live-push-trust.ts` (Rob, Mia and Yardi).
 */
export const ECOMMERCE_TRUSTED_LIVE_PUSH_EMAILS = [
  ...ECOMMERCE_PORTAL_SUPERADMIN_EMAILS,
  "yardi+pv@primeview.com",
  "john@ccpatio.com",
  "johns@primeview.com",
  "johnsamuel@primeview.com",
] as const;

export function isMiaApproverEmail(email?: string | null): boolean {
  const clean = (email ?? "").trim().toLowerCase();
  if (!clean) return false;
  return ECOMMERCE_MIA_APPROVER_EMAILS.includes(
    clean as (typeof ECOMMERCE_MIA_APPROVER_EMAILS)[number],
  );
}

export function isTrustedLivePushOperatorEmail(
  email?: string | null,
): boolean {
  const clean = (email ?? "").trim().toLowerCase();
  if (!clean) return false;
  return ECOMMERCE_TRUSTED_LIVE_PUSH_EMAILS.includes(
    clean as (typeof ECOMMERCE_TRUSTED_LIVE_PUSH_EMAILS)[number],
  );
}

/**
 * Exact 32 e-commerce finishes.
 * Fabrics use live Katana FAB-* SKUs; Black Moor is auto-allocated (FAB-BLA-MOO).
 * Powders keep Hub PWD-* codes with storefront display names.
 * Dekton uses DKT-* e-commerce SKUs (aliases cover DEC-* / D-* / STN-DKT-*).
 */
export const ECOMMERCE_32_FINISHES: readonly EcommerceFinishDefinition[] = [
  // ── Sunbrella Fabrics (16) ───────────────────────────────────────────
  { sku: "FAB-CAN-WHI", displayName: "Canvas White", family: "sunbrella", category: "fabric", hex: "#F5F2EA", patternRepeatIn: null, wooMetaKey: "fabric_sku", aliases: [] },
  { sku: "FAB-CAN-BLA", displayName: "Canvas Black", family: "sunbrella", category: "fabric", hex: "#1A1A1A", patternRepeatIn: null, wooMetaKey: "fabric_sku", aliases: [] },
  { sku: "FAB-CAN-HEN", displayName: "Canvas Henna", family: "sunbrella", category: "fabric", hex: "#8B4513", patternRepeatIn: null, wooMetaKey: "fabric_sku", aliases: [] },
  { sku: "FAB-CAN-NAV", displayName: "Canvas Navy", family: "sunbrella", category: "fabric", hex: "#1B2A4A", patternRepeatIn: null, wooMetaKey: "fabric_sku", aliases: [] },
  { sku: "FAB-RIT-NEC", displayName: "Ritsy Nectar", family: "sunbrella", category: "fabric", hex: "#D4A574", patternRepeatIn: { w: 27, h: 25.25 }, wooMetaKey: "fabric_sku", aliases: [] },
  { sku: "FAB-RIT-ROS", displayName: "Ritsy Rosemary", family: "sunbrella", category: "fabric", hex: "#6B7F5A", patternRepeatIn: { w: 27, h: 25.25 }, wooMetaKey: "fabric_sku", aliases: [] },
  // Solid / textured Sunbrellas: never store bolt-width 54" as pattern repeat.
  { sku: "FAB-MET-CLO", displayName: "Metamorphic Cloud", family: "sunbrella", category: "fabric", hex: "#C8C4BC", patternRepeatIn: null, wooMetaKey: "fabric_sku", aliases: [] },
  { sku: "FAB-HER-PAP", displayName: "Heritage Papyrus", family: "sunbrella", category: "fabric", hex: "#E8DFC8", patternRepeatIn: null, wooMetaKey: "fabric_sku", aliases: [] },
  // Cabana Classic = 7" vertical stripe repeat (not 54" bolt width).
  { sku: "FAB-CAB-CLA", displayName: "Cabana Classic", family: "sunbrella", category: "fabric", hex: "#EDE6D9", patternRepeatIn: { w: 7, h: 7 }, wooMetaKey: "fabric_sku", aliases: [] },
  { sku: "FAB-SHE-LIN", displayName: "Shelter Linen", family: "sunbrella", category: "fabric", hex: "#D9D0C0", patternRepeatIn: null, wooMetaKey: "fabric_sku", aliases: [] },
  { sku: "FAB-POS-SAP", displayName: "Posh Sapphire", family: "sunbrella", category: "fabric", hex: "#2F4A6E", patternRepeatIn: null, wooMetaKey: "fabric_sku", aliases: [] },
  { sku: "FAB-CRU-ASH", displayName: "Crush Ash", family: "sunbrella", category: "fabric", hex: "#A8A29A", patternRepeatIn: null, wooMetaKey: "fabric_sku", aliases: [] },
  { sku: "FAB-DUM-STU", displayName: "Dumont Stucco", family: "sunbrella", category: "fabric", hex: "#C4B9A8", patternRepeatIn: null, wooMetaKey: "fabric_sku", aliases: [] },
  { sku: "FAB-RUE-COS", displayName: "Rue Coastal", family: "sunbrella", category: "fabric", hex: "#7A9AA8", patternRepeatIn: null, wooMetaKey: "fabric_sku", aliases: [] },
  { sku: "FAB-PRE-FAW", displayName: "Precise Fawn", family: "sunbrella", category: "fabric", hex: "#C9B89A", patternRepeatIn: null, wooMetaKey: "fabric_sku", aliases: [] },
  { sku: "FAB-KIN-SIL", displayName: "Kindle Silk", family: "sunbrella", category: "fabric", hex: "#E2DDD2", patternRepeatIn: null, wooMetaKey: "fabric_sku", aliases: [] },

  // ── Ultraleather (4) ─────────────────────────────────────────────────
  { sku: "FAB-BEA-ULT", displayName: "Beacon", family: "ultraleather", category: "fabric", hex: "#E8E4DC", patternRepeatIn: null, wooMetaKey: "fabric_sku", aliases: ["FAB-BEA-BEA", "ULT-BEACON", "ULT-BEA", "FAB-UL-BEA", "FAB-UL-BEACON"] },
  { sku: "FAB-SNO-CAP", displayName: "Snowcap", family: "ultraleather", category: "fabric", hex: "#F7F5F0", patternRepeatIn: null, wooMetaKey: "fabric_sku", aliases: ["ULT-SNOWCAP", "ULT-SNO", "FAB-UL-SNO", "FAB-UL-SNOWCAP", "FAB-SNO-ULT"] },
  { sku: "FAB-BLA-MOO", displayName: "Black Moor", family: "ultraleather", category: "fabric", hex: "#1C1C1C", patternRepeatIn: null, wooMetaKey: "fabric_sku", aliases: ["ULT-BLACK-MOOR", "ULT-BLACKMOOR", "ULT-BLA", "FAB-UL-BLA", "FAB-UL-BLACKMOOR", "FAB-BLA-ULT"] },
  { sku: "FAB-SAV-ULT", displayName: "Savanna", family: "ultraleather", category: "fabric", hex: "#C4A882", patternRepeatIn: null, wooMetaKey: "fabric_sku", aliases: ["ULT-SAVANNA", "ULT-SAV", "FAB-UL-SAV", "FAB-UL-SAVANNA", "FAB-SAV-SAV"] },

  // ── Dekton (6) — DKT-* e-commerce SKUs ───────────────────────────────
  // Thickness-suffixed STN-DKT-*1.2 / *2.0 aliases match DKT-NILIUM so showroom
  // / order ingress can resolve slab SKUs back to the certified e-com finish.
  { sku: "DKT-ALDEM", displayName: "Aldem", family: "dekton", category: "dekton", hex: "#8C867D", patternRepeatIn: null, wooMetaKey: "dekton", aliases: ["DEC-ALDEM", "D-ALDEM-1.2CM", "D-ALDEM-2CM", "STN-DKT-ALDEM", "STN-DKT-ALD", "STN-DKT-ALD1.2", "STN-DKT-ALD2.0"] },
  // Cosentino color is Entzo; keep SKU key DKT-EDORA for certified-roster continuity + bridge ENTZO aliases.
  // Full STN-DKT-EDORA / STN-DKT-ENTZO mirror dekton-master-map so ops remediations + order ingress stay aligned.
  { sku: "DKT-EDORA", displayName: "Entzo", family: "dekton", category: "dekton", hex: "#5E5A56", patternRepeatIn: null, wooMetaKey: "dekton", aliases: ["DKT-ENTZO", "DEC-EDORA", "DEC-ENTZO", "D-EDORA-1.2CM", "D-EDORA-2CM", "D-ENTZO-1.2CM", "D-ENTZO-2CM", "STN-DKT-EDORA", "STN-DKT-ENTZO", "STN-DKT-EDO", "STN-DKT-ENT", "STN-DKT-EDO1.2", "STN-DKT-EDO2.0", "STN-DKT-ENT1.2", "STN-DKT-ENT2.0"] },
  { sku: "DKT-AURA", displayName: "Aura", family: "dekton", category: "dekton", hex: "#9A978F", patternRepeatIn: null, wooMetaKey: "dekton", aliases: ["DEC-AURA", "D-AURA-1.2CM", "D-AURA-2CM", "STN-DKT-AURA", "STN-DKT-AUR", "STN-DKT-AUR1.2", "STN-DKT-AUR2.0"] },
  { sku: "DKT-LUMINA", displayName: "Lumina", family: "dekton", category: "dekton", hex: "#B8B4A8", patternRepeatIn: null, wooMetaKey: "dekton", aliases: ["DEC-LUMINA", "D-LUMINA-1.2CM", "D-LUMINA-2CM", "STN-DKT-LUMINA", "STN-DKT-LUM", "STN-DKT-LUM1.2", "STN-DKT-LUM2.0"] },
  { sku: "DKT-NILIUM", displayName: "Nilium", family: "dekton", category: "dekton", hex: "#4A4D52", patternRepeatIn: null, wooMetaKey: "dekton", aliases: ["DEC-NILIUM", "D-NILIUM-1.2CM", "D-NILIUM-2CM", "STN-DKT-NILIUM", "STN-DKT-NIL1.2", "STN-DKT-NIL2.0", "STN-DKT-NIL"] },
  { sku: "DKT-STRATO", displayName: "Strato", family: "dekton", category: "dekton", hex: "#7A7D7B", patternRepeatIn: null, wooMetaKey: "dekton", aliases: ["DEC-STRATO", "D-STRATO-1.2CM", "D-STRATO-2CM", "STN-DKT-STRATO", "STN-DKT-STR", "STN-DKT-STR1.2", "STN-DKT-STR2.0"] },

  // ── Frame Powder Coat (6) — Aluminum frames only on storefront ───────
  // Canonical beige is PWD-LITE-BEIGE; PWD-BEIGE is retired into aliases (never a 7th active).
  { sku: "PWD-BLACK", displayName: "Black", family: "powder", category: "powder", hex: "#1A1A1A", patternRepeatIn: null, wooMetaKey: "powder_coat", aliases: [] },
  { sku: "PWD-WHITE", displayName: "White", family: "powder", category: "powder", hex: "#F4F1EA", patternRepeatIn: null, wooMetaKey: "powder_coat", aliases: ["PWD-WILD-RICE"] },
  { sku: "PWD-OIL-RUB-BRONZE", displayName: "Bronze", family: "powder", category: "powder", hex: "#3B2F27", patternRepeatIn: null, wooMetaKey: "powder_coat", aliases: [] },
  { sku: "PWD-LITE-BEIGE", displayName: "Beige", family: "powder", category: "powder", hex: "#CDBFA6", patternRepeatIn: null, wooMetaKey: "powder_coat", aliases: ["PWD-BEIGE"] },
  { sku: "PWD-BONE", displayName: "Bone", family: "powder", category: "powder", hex: "#E3DAC9", patternRepeatIn: null, wooMetaKey: "powder_coat", aliases: [] },
  { sku: "PWD-FANUC-GRAY", displayName: "Gray", family: "powder", category: "powder", hex: "#7C7F82", patternRepeatIn: null, wooMetaKey: "powder_coat", aliases: [] },
] as const;

export const ECOMMERCE_32_FINISH_COUNT = 32;

const BY_SKU: ReadonlyMap<string, EcommerceFinishDefinition> = new Map(
  ECOMMERCE_32_FINISHES.map((f) => [f.sku, f] as const),
);

const ALIAS_TO_CANONICAL: ReadonlyMap<string, string> = (() => {
  const m = new Map<string, string>();
  for (const f of ECOMMERCE_32_FINISHES) {
    m.set(f.sku, f.sku);
    for (const a of f.aliases) m.set(a.toUpperCase(), f.sku);
  }
  return m;
})();

export function ecommerceFinishBySku(sku: string): EcommerceFinishDefinition | null {
  return BY_SKU.get(sku.trim().toUpperCase()) ?? null;
}

/**
 * Certified storefront labels are roster-owned. Stored names remain the
 * fallback for operator-added finishes outside the exact 32.
 */
export function storefrontFinishDisplayName(
  sku: string,
  storedName: string,
): string {
  return ecommerceFinishBySku(sku)?.displayName ?? storedName;
}

/** Resolve alias or canonical to the active e-commerce SKU. */
export function resolveEcommerceFinishSku(raw: string): string | null {
  const upper = raw.trim().toUpperCase();
  return ALIAS_TO_CANONICAL.get(upper) ?? null;
}

export function isEcommerce32FinishSku(sku: string): boolean {
  return BY_SKU.has(sku.trim().toUpperCase());
}

export function ecommerceFinishesByCategory(
  category: EcommerceFinishCategory,
): EcommerceFinishDefinition[] {
  return ECOMMERCE_32_FINISHES.filter((f) => f.category === category);
}

export function ecommerceFabricSkus(): string[] {
  return ecommerceFinishesByCategory("fabric").map((f) => f.sku);
}

export function ecommercePowderSkus(): string[] {
  return ecommerceFinishesByCategory("powder").map((f) => f.sku);
}

export function ecommerceDektonSkus(): string[] {
  return ecommerceFinishesByCategory("dekton").map((f) => f.sku);
}

export function ecommerceDektonEntries(): { sku: string; name: string; hex: string }[] {
  return ecommerceFinishesByCategory("dekton").map((f) => ({
    sku: f.sku,
    name: f.displayName,
    hex: f.hex,
  }));
}

export type FinishAssetLike = {
  sku: string;
  uploaded_by?: string | null;
  uploadedBy?: string | null;
};

/** Marker written when an operator mints a finish via the portal (+ Add Finish). */
export const ECOMMERCE_FINISH_OPERATOR_SENTINEL = "ecommerce:operator";

/**
 * Known legacy showroom fabric codes that must never ship in acf_*_swatches_json
 * or export feeds (Action Ash, etc.).
 */
export const LEGACY_SHOWROOM_FINISH_SKUS: ReadonlySet<string> = new Set([
  "FAB-ACT-ASH",
  "FAB-ACT-STO",
  "FAB-ADA-IND",
  "FAB-ADA-STO",
  "FAB-AGR-IND",
  "FAB-ARI-DEW",
  "FAB-ARR-CAR",
  "FAB-ARR-DUN",
  "FAB-ARR-CAL",
  "FAB-ASC-SPA",
  "FAB-ASC-TRO",
  "FAB-ASS-SAN",
  "FAB-ASS-IITEA",
  "FAB-AUT-PEB",
  "FAB-BER-TUX",
  "FAB-BLE-IND",
  "FAB-BLE-LIN",
  "FAB-BLE-SAN",
  "FAB-BLI-ALO",
  "FAB-BLI-DEW",
  "FAB-BLI-GUA",
  "FAB-BLI-LIN",
  "FAB-BLI-SAN",
  "PWD-WILD-RICE",
  "PWD-BEIGE",
]);

export function isLegacyShowroomFinishSku(sku: string): boolean {
  return LEGACY_SHOWROOM_FINISH_SKUS.has(sku.trim().toUpperCase());
}

/**
 * Hide showroom / retired swatches from e-commerce views + Woo manifests.
 * Allows the exact 32 roster + operator-minted active finishes; excludes
 * archived (`ecommerce:disabled`) and legacy showroom codes (FAB-ACT-ASH…).
 */
export function isActiveEcommerceFinishAsset(row: FinishAssetLike): boolean {
  const uploaded = (row.uploaded_by ?? row.uploadedBy ?? "").trim().toLowerCase();
  if (uploaded === ECOMMERCE_FINISH_DISABLED_SENTINEL) return false;
  const sku = row.sku.trim().toUpperCase();
  if (isLegacyShowroomFinishSku(sku)) return false;
  if (isEcommerce32FinishSku(sku)) return true;
  // Operator-added active e-commerce finishes (portal mint).
  if (uploaded === ECOMMERCE_FINISH_OPERATOR_SENTINEL) return true;
  return false;
}

export function filterActiveEcommerceFinishes<T extends FinishAssetLike>(rows: T[]): T[] {
  return rows.filter(isActiveEcommerceFinishAsset);
}

/* ───────────────────── aluminum-only frame export ───────────────────── */

export type FrameExportOption = {
  sku: string;
  label: string;
  /** Steel upcharge fraction (0.10 = +10%). Never exported to Woo. */
  steelUpchargePct?: number | null;
};

/**
 * Aluminum-only storefront frame policy: MET-STEEL and any +10% steel upcharge
 * are stripped from Woo/PrimeView exports while Hub may still hold steel rows.
 */
export function filterAluminumOnlyFrameExport<T extends FrameExportOption>(
  options: T[],
): { exported: T[]; quarantined: Array<T & { reason: string }> } {
  const exported: T[] = [];
  const quarantined: Array<T & { reason: string }> = [];
  for (const opt of options) {
    const sku = opt.sku.trim().toUpperCase();
    const isSteel =
      sku === MET_STEEL_SKU ||
      sku.includes("STEEL") ||
      (opt.steelUpchargePct != null && opt.steelUpchargePct > 0 && sku !== MET_ALUM_SKU);
    if (isSteel) {
      quarantined.push({ ...opt, reason: STEEL_DISCONTINUED_REASON });
      continue;
    }
    exported.push({
      ...opt,
      steelUpchargePct: null,
    });
  }
  return { exported, quarantined };
}

/** Storefront frame finishes: Aluminum only. */
export function ecommerceStorefrontFrameSkus(): readonly string[] {
  return [MET_ALUM_SKU];
}

/** Hub retains Aluminum + Steel for factory reference. */
export function ecommerceFactoryFrameSkus(): readonly string[] {
  return [MET_STEEL_SKU, MET_ALUM_SKU];
}

/* ───────────────────── locked / auto-generated finish SKUs ───────────────────── */

export type FinishSkuFamilyInput = {
  category: EcommerceFinishCategory;
  /** Collection / line token (CAN, RIT, ALDEM…). */
  familyCode: string;
  /** Color / variant token (WHI, NEC, MOO…). */
  colorCode: string;
};

const RESERVED_FINISH_TOKENS = new Set([
  "FIN",
  "FAB",
  "PWD",
  "DKT",
  "DEC",
  "MET",
  "RM",
  "ASM",
  "SA",
  "3P",
]);

function cleanToken(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * Deterministic finish SKU engine (FAB- / PWD- / DKT-).
 * SKUs are locked in the UI after mint — operators edit display names, not codes.
 */
export function buildFinishAutoSku(input: FinishSkuFamilyInput): string {
  const fam = cleanToken(input.familyCode);
  const col = cleanToken(input.colorCode);
  if (!fam || !col) throw new Error("Family and color codes are required for finish SKUs.");
  if (RESERVED_FINISH_TOKENS.has(fam) || RESERVED_FINISH_TOKENS.has(col)) {
    throw new Error(`Reserved token cannot be used in finish SKU (${fam}/${col}).`);
  }
  if (input.category === "fabric") return `FAB-${fam}-${col}`;
  if (input.category === "powder") {
    // Powders historically use PWD-{COLOR} or PWD-{MOD}-{COLOR}
    return fam === col ? `PWD-${col}` : `PWD-${fam}-${col}`;
  }
  return `DKT-${fam}${col === fam ? "" : `-${col}`}`.replace(/-$/, "");
}

/** Derive family/color tokens from a human display name for + row minting. */
export function tokensFromFinishDisplayName(
  displayName: string,
  category: EcommerceFinishCategory,
): FinishSkuFamilyInput {
  const parts = displayName
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9\s-]/g, " ")
    .split(/[\s-]+/)
    .filter(Boolean);
  if (parts.length === 0) {
    throw new Error("Display name is required to mint a finish SKU.");
  }
  if (category === "dekton") {
    const fam = cleanToken(parts[0]!).slice(0, 8);
    return { category, familyCode: fam, colorCode: fam };
  }
  if (category === "powder") {
    const col = cleanToken(parts[parts.length - 1]!).slice(0, 10);
    return { category, familyCode: col, colorCode: col };
  }
  const fam = cleanToken(parts[0]!).slice(0, 3);
  const col = cleanToken(parts.slice(1).join(" ") || parts[0]!)
    .slice(0, 3)
    .padEnd(3, "X");
  return { category, familyCode: fam || "NEW", colorCode: col || "001" };
}

export async function generateCollisionCheckedFinishSku(
  input: FinishSkuFamilyInput,
  exists: (sku: string) => Promise<boolean>,
  maxAttempts = 20,
): Promise<{ sku: string; collided: boolean; attempts: number }> {
  const primary = buildFinishAutoSku(input);
  if (!(await exists(primary))) {
    return { sku: primary, collided: false, attempts: 1 };
  }
  for (let attempt = 2; attempt <= maxAttempts; attempt++) {
    const alt = buildFinishAutoSku({
      ...input,
      colorCode: `${cleanToken(input.colorCode)}${attempt}`,
    });
    if (!(await exists(alt))) {
      return { sku: alt, collided: true, attempts: attempt };
    }
  }
  throw new Error(`Unable to allocate a free finish SKU after ${maxAttempts} attempts for ${primary}`);
}

/** SKU fields are always locked in the e-commerce UI. */
export function isFinishSkuLocked(_sku: string): boolean {
  return true;
}

export type EcommercePortalAccessInput = {
  email?: string | null;
  role?: string | null;
  /** When true (valid GHL iframe), Mia/Kian operate via the embed principal. */
  embedSession?: boolean;
};

/**
 * Executive Control Center gate: Mia, Kian, Alejandra, Paula, SuperAdmin, or a
 * valid executive GHL embed session. Non-executive showroom/floor roles are denied.
 */
export function canAccessEcommercePortal(input: EcommercePortalAccessInput): boolean {
  if (input.embedSession) return true;
  const email = (input.email ?? "").trim().toLowerCase();
  if (
    ECOMMERCE_PORTAL_OPERATOR_EMAILS.includes(
      email as (typeof ECOMMERCE_PORTAL_OPERATOR_EMAILS)[number],
    ) ||
    isStorefrontPartnerEmail(email)
  ) {
    return true;
  }
  const role = (input.role ?? "").trim();
  return (
    role === "SuperAdmin" ||
    role === "partner_ecommerce" ||
    ECOMMERCE_PORTAL_ROLES.includes(role as (typeof ECOMMERCE_PORTAL_ROLES)[number])
  );
}

/** SuperAdmin-only jump to full Master Catalog / Mission Control. */
export function canAccessFullMasterCatalog(input: {
  email?: string | null;
  role?: string | null;
}): boolean {
  const role = (input.role ?? "").trim();
  // Explicit partner token/role claims never elevate via the SuperAdmin email list.
  if (role === "partner_ecommerce") return false;
  if (role === "SuperAdmin") return true;
  const email = (input.email ?? "").trim().toLowerCase();
  return ECOMMERCE_PORTAL_SUPERADMIN_EMAILS.includes(
    email as (typeof ECOMMERCE_PORTAL_SUPERADMIN_EMAILS)[number],
  );
}

/**
 * Merchandising / catalog / showroom editors (Mia, Kian, Alejandra, Paula, Rob,
 * SuperAdmin, valid GHL embed, or authorized partner_ecommerce handoff) may edit
 * product copy, weights, dims, stackability, and add-on labels/prices. SKUs stay
 * immutable.
 */
export function canEditCatalogMerchandising(
  input: EcommercePortalAccessInput & { partnerSession?: boolean },
): boolean {
  if (input.partnerSession) return true;
  // SuperAdmin / trusted live operators (Mia, Yardi, John aliases) may edit
  // even when a GHL embed session arrives as partner_ecommerce.
  if (isTrustedLivePushOperatorEmail(input.email)) return true;
  if (isMiaApproverEmail(input.email)) return true;
  if (
    ECOMMERCE_PORTAL_SUPERADMIN_EMAILS.includes(
      String(input.email ?? "")
        .trim()
        .toLowerCase() as (typeof ECOMMERCE_PORTAL_SUPERADMIN_EMAILS)[number],
    )
  ) {
    return true;
  }
  return canAccessEcommercePortal(input) || canAccessFullMasterCatalog(input);
}

/** The anonymous GHL iframe principal (`?key=` handshake): never a named person. */
const ANONYMOUS_EMBED_PRINCIPAL_EMAIL = "ghl-embed@ccpatio.com";

/** 403 shown when an anonymous embed or partner session tries to approve products. */
export const NAMED_APPROVER_REQUIRED_ERROR =
  "Forbidden (403): approving products needs a named approver. Tap Staff Sign-In, sign in with your own CC Patio account, then approve again. The shared GHL link and partner logins can edit, but cannot approve.";

/**
 * The five named catalog approvers (Rob, Mia, Kian, John, Yardi). Each must
 * arrive with a VERIFIED identity — a Hub (Supabase) login or a verified Staff
 * Sign-In token — never a URL `?email=`, the shared `?key=`, or a self-asserted
 * `partner_ecommerce` handoff claim. John's only live Hub login is the
 * PrimeView `johns@primeview.com` account.
 * Yardi's `yardifox@gmail.com` alias stays approved via the SuperAdmin list.
 */
export const ECOMMERCE_CATALOG_APPROVER_EMAILS = [
  "rjg.cal@gmail.com",
  "mia@ccpatio.com",
  "kian@ccpatio.com",
  "johns@primeview.com",
  "yardi@primeview.com",
] as const;

export function isCatalogApproverEmail(email?: string | null): boolean {
  const clean = (email ?? "").trim().toLowerCase();
  if (!clean) return false;
  return ECOMMERCE_CATALOG_APPROVER_EMAILS.includes(
    clean as (typeof ECOMMERCE_CATALOG_APPROVER_EMAILS)[number],
  );
}

/**
 * P0-9: product approval (Mia approval toggle, Approve All Visible, parent
 * approve / needs-changes) requires a verified, named approver. The anonymous
 * `ghl-embed@ccpatio.com` `?key=` principal and every `partner_ecommerce` claim
 * (self-asserted PrimeView handoff, partner-scoped catalog token) are refused even
 * though they may edit merchandising. Named approvers are the five-person catalog
 * approver list (a verified partner-domain login such as John's or Yardi's still
 * passes), the Mia approver list, the SuperAdmin list, or a verified `SuperAdmin`
 * role. Other partner sessions are refused.
 */
export function canApproveCatalogProducts(
  input: EcommercePortalAccessInput & { partnerSession?: boolean },
): boolean {
  if (input.embedSession) return false;
  const email = (input.email ?? "").trim().toLowerCase();
  if (!email || email === ANONYMOUS_EMBED_PRINCIPAL_EMAIL) return false;
  if ((input.role ?? "").trim() === "partner_ecommerce") return false;
  if (isCatalogApproverEmail(email)) return true;
  if (input.partnerSession) return false;
  if (isMiaApproverEmail(email)) return true;
  if (
    ECOMMERCE_PORTAL_SUPERADMIN_EMAILS.includes(
      email as (typeof ECOMMERCE_PORTAL_SUPERADMIN_EMAILS)[number],
    )
  ) {
    return true;
  }
  return (input.role ?? "").trim() === "SuperAdmin";
}

/**
 * WooCommerce REST API keys/URLs and other infrastructure secrets stay
 * restricted to CC Patio internal operators (never partner handoff sessions).
 */
export function canEditWooInfrastructureSecrets(input: {
  partnerSession?: boolean;
}): boolean {
  return input.partnerSession !== true;
}

export type SkuAliasRecord = {
  aliasSku: string;
  canonicalSku: string;
  reason: string;
};

/** Flatten roster aliases for sku_aliases seeding / retirement bookkeeping. */
export function ecommerceFinishAliasRecords(): SkuAliasRecord[] {
  const out: SkuAliasRecord[] = [];
  for (const f of ECOMMERCE_32_FINISHES) {
    for (const alias of f.aliases) {
      out.push({
        aliasSku: alias.toUpperCase(),
        canonicalSku: f.sku,
        reason: `ecommerce-32-finish-roster:${f.displayName}`,
      });
    }
  }
  return out;
}

export function assertExact32Roster(): void {
  if (ECOMMERCE_32_FINISHES.length !== ECOMMERCE_32_FINISH_COUNT) {
    throw new Error(
      `E-commerce roster must be exactly ${ECOMMERCE_32_FINISH_COUNT}; got ${ECOMMERCE_32_FINISHES.length}`,
    );
  }
  const skus = new Set<string>();
  for (const f of ECOMMERCE_32_FINISHES) {
    if (skus.has(f.sku)) throw new Error(`Duplicate e-commerce finish SKU: ${f.sku}`);
    skus.add(f.sku);
  }
}
