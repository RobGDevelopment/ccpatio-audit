/**
 * Pure helpers for GHL E-Commerce Portal storefront readiness —
 * title stripping, variation labels, surface/freight/media badges,
 * APF target groups, and staging-guard messaging.
 */

import { assertCatalogWriteAllowed } from "@/server/catalog/publish-guard";
import { storefrontTitlePreserveAcronyms } from "@/server/ecommerce/executive-stack-health";
import { isFreestandingNonSectionalProduct } from "@/server/ecommerce/katana-ssot-bridge";
import {
  scrubRecordingNotes,
  isLikelyOperatorCustomTitle,
  deriveCleanFamilyTitle,
  deriveStorefrontDisplayTitle,
} from "@/server/ecommerce/title-clean";
import { inferProductArchetype } from "@/server/ecommerce/build-dims";
import { formatSizeVariableFacingLabel } from "@/server/ecommerce/woo-size-family-membership-pure";

export type SurfaceProfile =
  | "Cushion + Frame"
  | "Cushion + Pillow + Frame"
  | "Cushion Fabric Only"
  | "Dekton Tabletop + Frame"
  | "Umbrella Canopy + Frame"
  | "Finish / Hardware Only [Heaters, Lamps, Pool]"
  | "Frame Only";

export type SurfaceBadge =
  | "Cushion"
  | "Pillow"
  | "Tabletop"
  | "Umbrella"
  | "Hardware"
  | "Frame";

export type ApfTargetGroup = "Cushion & Pillow" | "Dekton Tabletop" | "Aluminum Frame";

export type FreightDimsBadge = "Ready" | "Missing Dims";

export type MediaBadge = "WP Gallery Preserved" | "Hub Media" | ".glb";

const FIN_BRACKET_RE = /\s*\[FIN-[^\]]*\]\s*/gi;

/** Strip raw `[FIN-…]` bracket suffixes from customer-facing titles. */
export function stripFinBracketsFromTitle(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.replace(FIN_BRACKET_RE, " ").replace(/\s{2,}/g, " ").trim();
}

/**
 * Storefront display title:
 * 1. Scrub recording notes & FIN brackets.
 * 2. If the string looks like an operator custom title (mixed-case), return VERBATIM.
 * 3. Otherwise derive a clean family title for factory ALL-CAPS strings,
 *    falling back to storefrontTitlePreserveAcronyms for remaining edge cases.
 */
export function storefrontDisplayTitle(raw: string | null | undefined): string {
  const scrubbed = scrubRecordingNotes(stripFinBracketsFromTitle(raw));
  if (!scrubbed) return "";
  if (isLikelyOperatorCustomTitle(scrubbed)) return scrubbed;
  return (
    deriveStorefrontDisplayTitle(scrubbed) ||
    deriveCleanFamilyTitle(scrubbed) ||
    storefrontTitlePreserveAcronyms(scrubbed)
  );
}

/** Format Variations / Facing cell: Simple vs 2 Vars (-LS / -RS) vs Variable · N sizes. */
export function formatVariationsFacing(input: {
  globalSku: string;
  wooSku?: string | null;
  variationCount?: number | null;
  hasLsRsPair?: boolean;
  productName?: string | null;
  collectionLabel?: string | null;
  /** Multi-size Website Family child count (coffee tables, sofas, etc.). */
  sizeVariationCount?: number | null;
  familyProductKind?: "variable_parent" | "simple" | null;
}): string {
  const sizeLabel = formatSizeVariableFacingLabel({
    sizeVariationCount: input.sizeVariationCount,
    familyProductKind: input.familyProductKind,
  });
  if (sizeLabel) return sizeLabel;

  // Heaters / lamps / loungers / daybeds / tables / etc. are freestanding Simple
  // unless they belong to a multi-size Variable family (handled above).
  if (
    isFreestandingNonSectionalProduct({
      productName: input.productName,
      globalSku: input.globalSku,
      wooSku: input.wooSku,
      collectionLabel: input.collectionLabel,
    })
  ) {
    return "Simple";
  }
  // Non-sectional archetypes are always Simple regardless of -LS/-RS SKU suffix.
  const archetype = inferProductArchetype({
    productName: input.productName,
    globalSku: input.globalSku,
    collectionLabel: input.collectionLabel,
  });
  if (archetype !== "sectional") return "Simple";

  const sku = (input.wooSku || input.globalSku || "").toUpperCase();
  const isFacing = /-(LS|RS)$/i.test(sku);
  const pair = input.hasLsRsPair === true || isFacing || (input.variationCount ?? 0) >= 2;
  if (pair) return "2 Vars (-LS / -RS)";
  return "Simple";
}

export function apfTargetGroupForFamily(
  family: "sunbrella" | "ultraleather" | "dekton" | "powder",
): ApfTargetGroup {
  if (family === "dekton") return "Dekton Tabletop";
  if (family === "powder") return "Aluminum Frame";
  return "Cushion & Pillow";
}

export function surfaceBadgeFromProfile(profile: SurfaceProfile | null | undefined): SurfaceBadge {
  switch (profile) {
    case "Dekton Tabletop + Frame":
      return "Tabletop";
    case "Umbrella Canopy + Frame":
      return "Umbrella";
    case "Finish / Hardware Only [Heaters, Lamps, Pool]":
      return "Hardware";
    case "Frame Only":
      return "Frame";
    case "Cushion + Pillow + Frame":
      return "Pillow";
    case "Cushion Fabric Only":
      return "Cushion";
    case "Cushion + Frame":
    default:
      return "Cushion";
  }
}

/** Infer a default surface profile from product name / collection heuristics. */
export function inferSurfaceProfile(input: {
  productName?: string | null;
  collectionLabel?: string | null;
  attributes?: Record<string, unknown> | null;
  /** Catalog SKU — FIN-TJM-* / 3P-* molded rows never inherit Cushion + Frame. */
  globalSku?: string | null;
}): SurfaceProfile {
  const attr = input.attributes ?? {};
  // Stored surface/material attributes always win over name/collection regexes
  // (P1-26): never let a naive TABLE/DEKTON product-name match override them.
  const rawStored = attr.surface_profile ?? attr.addon_profile ?? attr.customizable_surface;
  const stored = typeof rawStored === "string" ? rawStored.trim() : rawStored;
  if (
    stored === "Cushion + Frame" ||
    stored === "Cushion + Pillow + Frame" ||
    stored === "Cushion Fabric Only" ||
    stored === "Dekton Tabletop + Frame" ||
    stored === "Umbrella Canopy + Frame" ||
    stored === "Finish / Hardware Only [Heaters, Lamps, Pool]" ||
    stored === "Frame Only"
  ) {
    return stored;
  }
  const rawMaterial =
    attr.surface_material ?? attr.tabletop_material ?? attr.table_top_material ?? attr.top_material;
  const storedMaterial = typeof rawMaterial === "string" ? rawMaterial.trim().toUpperCase() : "";
  const hay = `${input.productName ?? ""} ${input.collectionLabel ?? ""}`.toUpperCase();
  const sku = String(input.globalSku ?? "")
    .trim()
    .toUpperCase();
  // Tenjam / third-party molded (Laylo, Shayz, Woosah, Mibster, …): vendor resin
  // colors only — never Hub Sunbrella/Ultraleather Fabric *.
  if (
    (sku.startsWith("FIN-TJM-") || sku.startsWith("3P-") || /\bTENJAM\b/.test(hay)) &&
    !/\bUMBRELLA\b|\bCANOPY\b/.test(hay) &&
    !/-UMB(?:-|$)/.test(sku)
  ) {
    return "Finish / Hardware Only [Heaters, Lamps, Pool]";
  }
  // Standalone throw pillows use Cushion Fabric Only (never frame_finish or table_top).
  if (/\b(?:SQUARE|LUMBAR|THROW)\s+PILLOW\b/.test(hay) && !/\bSOFA\b|\bCHAIR\b|\bLOUNGER\b|\bDAYBED\b/.test(hay)) {
    return "Cushion Fabric Only";
  }
  // Umbrellas (CANTILEVER UMBRELLA, etc.)
  if (/\bUMBRELLA\b|\bCANOPY\b/.test(hay)) return "Umbrella Canopy + Frame";
  // Heaters, Lamps & non-cushion pool (KINDLE LIVING HEATER/LAMP, TROPICS pool)
  if (
    /\bHEATER\b|\bLAMP\b|\bKINDLE LIVING\b|\bTROPICS\b/.test(hay) &&
    !/\bCUSHION\b|\bSOFA\b|\bSECTIONAL\b/.test(hay)
  ) {
    return "Finish / Hardware Only [Heaters, Lamps, Pool]";
  }
  if (/\bPOOL\b/.test(hay) && !/\bCUSHION\b|\bLOUNGE CHAIR\b|\bCHAISE\b/.test(hay)) {
    return "Finish / Hardware Only [Heaters, Lamps, Pool]";
  }
  // Daybeds are Cushion + Frame even when "DEKTON" appears in their name.
  if (/\bDAYBED\b/.test(hay)) return "Cushion + Frame";
  // Seating with "Dekton Sidearm" is NOT a Dekton tabletop product.
  const hasDektonSidearm = /\bDEKTON\s+SIDE\s*ARM\b|\bSIDEARM\b/.test(hay);
  const seatingHay =
    /\bSOFA\b|\bCHAIR\b|\bLOVESEAT\b|\bSECTIONAL\b|\bLOUNGER\b|\bOTTOMAN\b|\bBENCH\b/.test(
      hay,
    );
  // Stored tabletop material (Dekton/porcelain/ceramic) outranks the name regexes below,
  // but never when the piece is seating with a Dekton Sidearm mention.
  if (
    /\bDEKTON\b|\bPORCELAIN\b|\bCERAMIC\b/.test(storedMaterial) &&
    !(hasDektonSidearm && seatingHay)
  ) {
    return "Dekton Tabletop + Frame";
  }
  // Dining / Coffee / Side / Chat / Bar Tables → Dekton Tabletop + Frame (never Cushion).
  // Bare "DEKTON" in a seating/sidearm name must not classify as tabletop.
  if (
    /\bTABLE\b|\bTABLETOP\b/.test(hay) ||
    (/\bDEKTON\b/.test(hay) && !hasDektonSidearm) ||
    /\b(DINING|COFFEE|SIDE|CHAT|BAR)\b.*\bTAB/.test(hay) ||
    /\b(DIN|COF|SID|CHA|BAR)[- ].*TAB\b/.test(hay)
  ) {
    return "Dekton Tabletop + Frame";
  }
  if (/FRAME ONLY|POWDER/.test(hay) && !/CUSHION|PILLOW|SOFA|CHAIR/.test(hay)) {
    return "Frame Only";
  }
  if (/\bPILLOW\b/.test(hay)) return "Cushion + Pillow + Frame";
  return "Cushion + Frame";
}

export function freightDimsBadge(input: {
  weightLb?: number | string | null;
  lengthIn?: number | string | null;
  widthIn?: number | string | null;
  heightIn?: number | string | null;
}): FreightDimsBadge {
  const nums = [input.weightLb, input.lengthIn, input.widthIn, input.heightIn].map((v) => {
    if (v == null || v === "") return NaN;
    if (typeof v === "number") return Number.isFinite(v) && v > 0 ? v : NaN;
    const cleaned = String(v)
      .trim()
      .replace(/\s*(?:["″]|in(?:ch(?:es)?)?|lbs?|#)\s*$/i, "");
    if (!cleaned) return NaN;
    const n = Number(cleaned);
    return Number.isFinite(n) && n > 0 ? n : NaN;
  });
  return nums.every((n) => Number.isFinite(n)) ? "Ready" : "Missing Dims";
}

export function mediaBadge(input: {
  hasGlb?: boolean;
  hasHubMedia?: boolean;
  preserveWpGallery?: boolean;
}): MediaBadge {
  if (input.hasGlb) return ".glb";
  if (input.hasHubMedia) return "Hub Media";
  return "WP Gallery Preserved";
}

/**
 * Phase 5.1: Master Catalog "High-Res Media" pill, keyed on the actual
 * `mediaBadge()` outputs. Hub photos (`"Hub Media"`) and `.glb` models turn the
 * pill green; only the preserved legacy WP gallery stays amber.
 */
export function mediaReadinessPill(media: MediaBadge | string): {
  ready: boolean;
  label: string;
} {
  if (media === ".glb") return { ready: true, label: "Hi-Res ✓ · 3D" };
  if (media === "Hub Media") return { ready: true, label: "Hi-Res ✓" };
  return { ready: false, label: "Legacy/No High-Res · + Upload" };
}

export function downstreamMutationsEnabled(): boolean {
  return (process.env.DOWNSTREAM_MUTATIONS ?? "false").trim().toLowerCase() === "true";
}

export function wooLedgerMode(): string {
  return (process.env.WOO_LEDGER_MODE ?? "log").trim().toLowerCase() || "log";
}

export type StagingPushGuardrail = {
  liveWrite: boolean;
  /** Phase 0a: catalog publish mode ("live" | "practice"), never the order-ledger mode. */
  mode: string;
  label: string;
  catalogPushAuthorized: boolean;
};

/**
 * Staging push guardrail copy (the catalog "Live / Practice" pill) — never flips env flags.
 *
 * Phase 0a: decoupled from the ORDER ledger (DOWNSTREAM_MUTATIONS / WOO_LEDGER_MODE /
 * getLedgerMode("woo")). Catalog writes follow `assertCatalogWriteAllowed()` only:
 * CATALOG_PUBLISH_MODE=live AND WOO_CATALOG_PUBLISH_MODE=live AND QA_EGRESS_BLOCK≠1.
 * `confirmLiveCatalogPush` is the operator's per-push confirmation; it can never unlock a
 * Practice-mode catalog on its own.
 */
export function stagingPushGuardrailMessage(opts?: {
  confirmLiveCatalogPush?: boolean;
}): StagingPushGuardrail {
  const lock = assertCatalogWriteAllowed();
  const catalogPushAuthorized = opts?.confirmLiveCatalogPush === true;
  return {
    liveWrite: lock.allowed,
    mode: lock.mode,
    catalogPushAuthorized,
    label: lock.allowed
      ? catalogPushAuthorized
        ? "Authorized storefront catalog push (catalog publish switches live; ERP order ledgers untouched — QBO/Katana/Clover order locks intact)"
        : "LIVE website publishing enabled (CATALOG_PUBLISH_MODE=live, WOO_CATALOG_PUBLISH_MODE=live)"
      : "Practice mode — verified non-mutating staging simulation (website publishing locked; nothing is sent to WooCommerce)",
  };
}

/** True when Hub should force overwrite of low-res WP media. */
export function shouldOverwriteLegacyMedia(input: {
  swatchPx?: number | null;
  productImagePx?: number | null;
  photoshootVerified?: boolean;
}): boolean {
  if (input.photoshootVerified) return true;
  if ((input.swatchPx ?? 0) >= 2048) return true;
  if ((input.productImagePx ?? 0) >= 1200) return true;
  return false;
}

export const SURFACE_PROFILE_OPTIONS: readonly SurfaceProfile[] = [
  "Cushion + Frame",
  "Cushion + Pillow + Frame",
  "Cushion Fabric Only",
  "Dekton Tabletop + Frame",
  "Umbrella Canopy + Frame",
  "Finish / Hardware Only [Heaters, Lamps, Pool]",
  "Frame Only",
] as const;
