/**
 * Pure helpers for name-driven SKU remint suggestions (finishes + FIN products).
 * No DB / network / ledger-mode I/O.
 *
 * Certified e-commerce-32 roster finishes keep immutable SKU identity —
 * display rename alone never remints `DKT-EDORA` (Entzo Cosentino SSOT), etc.
 * `STN-DKT-*` remain aliases only; Hub canonical prefixes are DKT-/FAB-/PWD-.
 */

import { generateFinishedGoodSku } from "@/lib/sku-engine";
import {
  ECOMMERCE_32_FINISHES,
  buildFinishAutoSku,
  tokensFromFinishDisplayName,
  type EcommerceFinishCategory,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  extractFinSkuConfigSuffixes,
} from "@/server/ecommerce/fin-sku-dim-remint-pure";

/**
 * Local slug mint (mirrors finish-intake.mintCanonicalFinishSku) so this pure
 * module stays client-safe — never import finish-intake (pulls sharp/db).
 */
function mintFinishSkuFromDisplaySlug(
  displayName: string,
  category: EcommerceFinishCategory,
): string {
  const slug = displayName
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 18);
  const prefix =
    category === "dekton" ? "DKT" : category === "powder" ? "PWD" : "FAB";
  return `${prefix}-${slug || "NEW"}`;
}

export type FinishNameRemintSuggestion = {
  currentSku: string;
  suggestedSku: string;
  displayName: string;
  category: EcommerceFinishCategory;
  changed: boolean;
  /** True when current SKU is a certified 32-finish roster key (remint blocked). */
  rosterLocked: boolean;
  reason: string;
};

export type ProductNameRemintSuggestion = {
  currentSku: string;
  suggestedSku: string;
  productName: string;
  changed: boolean;
  facingSuffix: "" | "-LS" | "-RS";
  heightSuffix: "" | "-BAR" | "-CNT" | "-DIN";
  reason: string;
};

const CERTIFIED_ROSTER_SKUS = new Set(
  ECOMMERCE_32_FINISHES.map((f) => f.sku.toUpperCase()),
);

/** Cosentino / Hub SSOT: DKT-EDORA stays Entzo — never remint away. */
export const COSENTINO_ENTZO_FINISH_SKU = "DKT-EDORA";
export const COSENTINO_ENTZO_DISPLAY_NAME = "Entzo";
export const NILIUM_FINISH_SKU = "DKT-NILIUM";
export const NILIUM_DISPLAY_NAME = "Nilium";

export function isCertifiedRosterFinishSku(sku: string): boolean {
  return CERTIFIED_ROSTER_SKUS.has(sku.trim().toUpperCase());
}

export function categoryFromFinishSku(
  sku: string,
): EcommerceFinishCategory | null {
  const upper = sku.trim().toUpperCase();
  if (upper.startsWith("DKT-") || upper.startsWith("STN-DKT-") || upper.startsWith("DEC-")) {
    return "dekton";
  }
  if (upper.startsWith("PWD-")) return "powder";
  if (upper.startsWith("FAB-")) return "fabric";
  return null;
}

/**
 * Propose a finish SKU from display name + category.
 * Prefers the short-token portal mint (`buildFinishAutoSku`) then falls back
 * to intake slug mint (`mintCanonicalFinishSku`) when tokens are thin.
 */
export function proposeFinishSkuFromDisplayName(input: {
  currentSku: string;
  displayName: string;
  category?: EcommerceFinishCategory | null;
}): FinishNameRemintSuggestion {
  const currentSku = input.currentSku.trim().toUpperCase();
  const displayName = input.displayName.trim();
  const category =
    input.category ??
    categoryFromFinishSku(currentSku) ??
    ("fabric" as EcommerceFinishCategory);
  const rosterLocked = isCertifiedRosterFinishSku(currentSku);

  if (!currentSku) {
    return {
      currentSku,
      suggestedSku: currentSku,
      displayName,
      category,
      changed: false,
      rosterLocked,
      reason: "Current SKU is required.",
    };
  }
  if (!displayName) {
    return {
      currentSku,
      suggestedSku: currentSku,
      displayName,
      category,
      changed: false,
      rosterLocked,
      reason: "Display name is required to propose a matching SKU.",
    };
  }

  if (rosterLocked) {
    return {
      currentSku,
      suggestedSku: currentSku,
      displayName,
      category,
      changed: false,
      rosterLocked: true,
      reason:
        currentSku === COSENTINO_ENTZO_FINISH_SKU
          ? `Certified roster lock: ${currentSku} stays Cosentino "${COSENTINO_ENTZO_DISPLAY_NAME}" (display rename OK; SKU remint blocked).`
          : `Certified roster lock: ${currentSku} SKU identity is immutable (display rename OK).`,
    };
  }

  let suggestedSku = currentSku;
  try {
    const tokens = tokensFromFinishDisplayName(displayName, category);
    suggestedSku = buildFinishAutoSku(tokens).toUpperCase();
  } catch {
    suggestedSku = mintFinishSkuFromDisplaySlug(displayName, category).toUpperCase();
  }

  const changed = suggestedSku !== currentSku;
  return {
    currentSku,
    suggestedSku,
    displayName,
    category,
    changed,
    rosterLocked: false,
    reason: changed
      ? `Display name "${displayName}" maps to ${suggestedSku}.`
      : "Suggested SKU already matches the current SKU.",
  };
}

export function shouldOfferFinishNameRemint(input: {
  currentSku: string;
  displayName: string;
  category?: EcommerceFinishCategory | null;
}): boolean {
  const suggestion = proposeFinishSkuFromDisplayName(input);
  return suggestion.changed && !suggestion.rosterLocked;
}

/**
 * Propose a FIN-* SKU from product display name, preserving size + config suffixes
 * from the current SKU when generateFinishedGoodSku cannot recover dims.
 */
export function proposeFinSkuFromProductName(input: {
  currentSku: string;
  productName: string;
  collection?: string | null;
  length?: string | null;
  depth?: string | null;
}): ProductNameRemintSuggestion {
  const currentSku = input.currentSku.trim().toUpperCase();
  const productName = input.productName.trim();
  const { facingSuffix, heightSuffix, withoutConfig } =
    extractFinSkuConfigSuffixes(currentSku);

  if (!currentSku.startsWith("FIN-")) {
    return {
      currentSku,
      suggestedSku: currentSku,
      productName,
      changed: false,
      facingSuffix,
      heightSuffix,
      reason: "Name remint only applies to FIN-* finished goods.",
    };
  }
  if (!productName) {
    return {
      currentSku,
      suggestedSku: currentSku,
      productName,
      changed: false,
      facingSuffix,
      heightSuffix,
      reason: "Product name is required to propose a matching SKU.",
    };
  }

  // Recover size token from current SKU (e.g. 72X34) when dims not passed.
  const sizeMatch = withoutConfig.match(/-(\d{2,3}(?:X\d{2,3})?)$/i);
  const sizeToken = sizeMatch?.[1] ?? "";
  let length = (input.length ?? "").trim();
  let depth = (input.depth ?? "").trim();
  if ((!length || !depth) && sizeToken.includes("X")) {
    const [w, d] = sizeToken.split("X");
    length = length || w || "";
    depth = depth || d || "";
  } else if (!length && sizeToken && !sizeToken.includes("X")) {
    length = length || sizeToken;
  }

  const collection = (input.collection ?? "").trim();
  const base = generateFinishedGoodSku(
    productName,
    collection || productName,
    length,
    depth,
  ).toUpperCase();

  const suggestedSku = `${base}${heightSuffix}${facingSuffix}`;
  const changed = suggestedSku !== currentSku;

  return {
    currentSku,
    suggestedSku,
    productName,
    changed,
    facingSuffix,
    heightSuffix,
    reason: changed
      ? `Product name "${productName}" maps to ${suggestedSku}.`
      : "Suggested SKU already matches the current SKU.",
  };
}

export function shouldOfferProductNameRemint(input: {
  currentSku: string;
  productName: string;
  collection?: string | null;
  length?: string | null;
  depth?: string | null;
}): boolean {
  return proposeFinSkuFromProductName(input).changed;
}

/** Entzo / Nilium Hub SSOT display expectations for Phase N data cleanup. */
export function finishSsotDisplayExpectation(sku: string): string | null {
  const upper = sku.trim().toUpperCase();
  if (upper === COSENTINO_ENTZO_FINISH_SKU) return COSENTINO_ENTZO_DISPLAY_NAME;
  if (upper === NILIUM_FINISH_SKU) return NILIUM_DISPLAY_NAME;
  const roster = ECOMMERCE_32_FINISHES.find((f) => f.sku === upper);
  return roster?.displayName ?? null;
}
