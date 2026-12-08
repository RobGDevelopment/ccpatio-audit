/**
 * Lock Woo WAPF fabric swatch choice labels to the Hub curated E-Commerce roster.
 * Hub SSOT: 16 Sunbrella + 4 Ultraleather (ECOMMERCE_32 fabric category).
 */

import {
  ECOMMERCE_32_FINISHES,
  ecommerceFinishesByCategory,
} from "@/server/ecommerce/ecommerce-32-finish-roster";

/** Exact Hub storefront Sunbrella display names (16). */
export const HUB_ECOMMERCE_SUNBRELLA_LABELS: readonly string[] =
  ecommerceFinishesByCategory("fabric")
    .filter((f) => f.family === "sunbrella")
    .map((f) => f.displayName);

/** Exact Hub storefront Ultraleather display names (4). */
export const HUB_ECOMMERCE_ULTRALEATHER_LABELS: readonly string[] =
  ecommerceFinishesByCategory("fabric")
    .filter((f) => f.family === "ultraleather")
    .map((f) => f.displayName);

const SUNBRELLA_ALLOW = new Set(
  HUB_ECOMMERCE_SUNBRELLA_LABELS.map((l) => normalizeFabricChoiceLabel(l)),
);
const ULTRA_ALLOW = new Set(
  HUB_ECOMMERCE_ULTRALEATHER_LABELS.map((l) => normalizeFabricChoiceLabel(l)),
);

/** Labels known to appear on Woo WAPF that are NOT in the Hub curated 16. */
export const WAPF_EXTRA_SUNBRELLA_LABELS_TO_PRUNE = ["Shelter White"] as const;

export function normalizeFabricChoiceLabel(label: string): string {
  return String(label ?? "")
    .replace(/\s*\([CP]\)\s*$/i, "")
    .replace(/®/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    // Historic Woo typo "Ritzy" ↔ Hub "Ritsy"
    .replace(/\britzy\b/g, "ritsy")
    .replace(/\bsnow\s*cap\b/g, "snowcap");
}

export function isHubAllowedSunbrellaLabel(label: string): boolean {
  return SUNBRELLA_ALLOW.has(normalizeFabricChoiceLabel(label));
}

export function isHubAllowedUltraleatherLabel(label: string): boolean {
  return ULTRA_ALLOW.has(normalizeFabricChoiceLabel(label));
}

export type WapfChoiceLike = {
  slug?: string;
  label?: string;
  [k: string]: unknown;
};

export type WapfFieldLike = {
  id?: string;
  label?: string;
  type?: string;
  options?: {
    choices?: WapfChoiceLike[];
    [k: string]: unknown;
  };
  [k: string]: unknown;
};

function fieldLabelNorm(field: WapfFieldLike): string {
  return String(field.label ?? "")
    .replace(/&amp;/gi, "&")
    .toLowerCase();
}

function isSunbrellaSwatchField(field: WapfFieldLike): boolean {
  const l = fieldLabelNorm(field);
  if (!/sunbrella/.test(l)) return false;
  if (/ultraleather/.test(l)) return false;
  // Tier radios ("Fabric" / "Pillow" with only Premium Sunbrella/Ultraleather) stay intact.
  if (field.type === "radio") return false;
  return /fabric|fabrics|swatch|pillow|accent/.test(l) || field.type === "image-swatch";
}

function isUltraleatherSwatchField(field: WapfFieldLike): boolean {
  const l = fieldLabelNorm(field);
  if (!/ultraleather/.test(l)) return false;
  if (field.type === "radio") return false;
  return true;
}

export type WapfFabricPruneResult = {
  changed: boolean;
  removedLabels: string[];
  fieldsTouched: string[];
};

/**
 * Prune per-product `_wapf_fieldgroup` Sunbrella/Ultraleather image-swatch choices
 * down to Hub curated labels. Never mutates tier radios or non-fabric fields
 * (e.g. Tenjam "Available Finishes & Colors").
 */
export function pruneWapfFieldGroupToHubEcommerceFabrics<T extends { fields?: WapfFieldLike[] }>(
  group: T,
): { group: T; result: WapfFabricPruneResult } {
  const removedLabels: string[] = [];
  const fieldsTouched: string[] = [];
  const fields = Array.isArray(group.fields) ? group.fields : [];
  const nextFields = fields.map((field) => {
    const choices = field.options?.choices;
    if (!Array.isArray(choices) || choices.length === 0) return field;

    let allow: ((label: string) => boolean) | null = null;
    if (isSunbrellaSwatchField(field)) allow = isHubAllowedSunbrellaLabel;
    else if (isUltraleatherSwatchField(field)) allow = isHubAllowedUltraleatherLabel;
    else return field;

    const kept: WapfChoiceLike[] = [];
    let touched = false;
    for (const choice of choices) {
      const label = String(choice.label ?? "");
      if (allow(label)) {
        kept.push(choice);
      } else {
        touched = true;
        removedLabels.push(label);
      }
    }
    if (!touched) return field;
    fieldsTouched.push(String(field.id ?? field.label ?? "unknown"));
    return {
      ...field,
      options: {
        ...field.options,
        choices: kept,
      },
    };
  });

  const changed = fieldsTouched.length > 0;
  return {
    group: changed ? { ...group, fields: nextFields } : group,
    result: { changed, removedLabels, fieldsTouched },
  };
}

export function hubEcommerceFabricRosterSummary(): {
  sunbrella: string[];
  ultraleather: string[];
  fabricSkus: string[];
} {
  return {
    sunbrella: [...HUB_ECOMMERCE_SUNBRELLA_LABELS],
    ultraleather: [...HUB_ECOMMERCE_ULTRALEATHER_LABELS],
    fabricSkus: ECOMMERCE_32_FINISHES.filter((f) => f.category === "fabric").map(
      (f) => f.sku,
    ),
  };
}
