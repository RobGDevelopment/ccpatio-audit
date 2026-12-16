import {
  canonicalTopAddonAssignmentsForFamily,
  canonicalizeStorefrontAddonSku,
  DEKTON_SIDE_ARM_ADDON_SKU,
  DEKTON_SIDEARM_UPGRADE_ADDON_SKU,
  IRONWOOD_ACCENTS_ADDON_SKU,
  IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
  isRemovedStorefrontAddon,
  normalizeAddonChoiceFields,
  normalizeAssignedAddonEntries,
  WEATHER_PROOF_COVER_ADDON_SKU,
  type AssignedAddonEntry,
} from "./storefront-addons";
import { isMoldedOrThirdPartyNonUpholsteredSku } from "./non-upholstered-third-party";
import { sanitizeInboundAssignedAddons } from "./portal-merchandising";

export type StickyRepairStatus =
  | "ok"
  | "repair"
  | "matrix_fallback"
  | "explicit_empty"
  | "no_matrix"
  | "molded_skip";

export type StickyRepairPlan = {
  globalSku: string;
  familyKey: string;
  status: StickyRepairStatus;
  missing: AssignedAddonEntry[];
  operatorDisabled: string[];
  retiredDropped: string[];
  before: AssignedAddonEntry[] | null;
  after: AssignedAddonEntry[] | null;
};

const NEVER_SEED = new Set([WEATHER_PROOF_COVER_ADDON_SKU]);

/**
 * Legacy ↔ canonical pairs that must not double-seed on sticky repair.
 * #9449 bravada club chair already carries ADDON-IRONWOOD-UPGRADE / ADDON-DEKTON-SIDEARM;
 * treating them as present for FIN-ESY-MIS-ADDIRONWOOD / FIN-ESY-MIS-DKT-SIDEARM
 * prevents duplicate Ironwood / Dekton checkboxes.
 */
const LEGACY_PRESENT_ALIAS_PAIRS: ReadonlyArray<readonly [string, string]> = [
  [IRONWOOD_ACCENTS_ADDON_SKU, IRONWOOD_FRAME_UPGRADE_ADDON_SKU],
  [DEKTON_SIDE_ARM_ADDON_SKU, DEKTON_SIDEARM_UPGRADE_ADDON_SKU],
];

const LEGACY_PRESENT_ALIASES: ReadonlyMap<string, readonly string[]> = (() => {
  const map = new Map<string, string[]>();
  for (const [a, b] of LEGACY_PRESENT_ALIAS_PAIRS) {
    const left = canonicalizeStorefrontAddonSku(a);
    const right = canonicalizeStorefrontAddonSku(b);
    map.set(left, [...(map.get(left) ?? []), right]);
    map.set(right, [...(map.get(right) ?? []), left]);
  }
  return map;
})();

function findPresentEntry(
  present: Map<string, AssignedAddonEntry>,
  sku: string,
): AssignedAddonEntry | undefined {
  const direct = present.get(sku);
  if (direct) return direct;
  for (const alias of LEGACY_PRESENT_ALIASES.get(sku) ?? []) {
    const hit = present.get(alias);
    if (hit) return hit;
  }
  return undefined;
}

/**
 * Reattach choice fields (`options` / `requiredChoiceLabel` / `qboItemSku`) that
 * `sanitizeInboundAssignedAddons` strips — needed so staged ADD-PRO-COV Gray|Tan
 * rows stay byte-equal across sticky repair.
 */
function rehydrateChoiceFields(
  sanitized: AssignedAddonEntry[],
  raw: unknown[],
): AssignedAddonEntry[] {
  const bySku = new Map<string, Record<string, unknown>>();
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const sku = canonicalizeStorefrontAddonSku(
      String(row.addonSku ?? row.addon_sku ?? ""),
    );
    if (!sku || bySku.has(sku)) continue;
    bySku.set(sku, row);
  }
  return sanitized.map((entry) => {
    const row = bySku.get(entry.addonSku);
    if (!row) return entry;
    const choice = normalizeAddonChoiceFields({
      options: Array.isArray(row.options) ? (row.options as string[]) : null,
      requiredChoiceLabel:
        row.requiredChoiceLabel != null
          ? String(row.requiredChoiceLabel)
          : row.required_choice_label != null
            ? String(row.required_choice_label)
            : null,
      qboItemSku:
        row.qboItemSku != null
          ? String(row.qboItemSku)
          : row.qbo_item_sku != null
            ? String(row.qbo_item_sku)
            : null,
    });
    return { ...entry, ...choice };
  });
}

export function planStickyAddonRepair(input: {
  globalSku: string;
  familyKey: string | null;
  assignedAddons: unknown;
}): StickyRepairPlan {
  const familyKey = String(input.familyKey ?? "").trim().toLowerCase();
  const base = {
    globalSku: input.globalSku,
    familyKey,
    missing: [] as AssignedAddonEntry[],
    operatorDisabled: [] as string[],
    retiredDropped: [] as string[],
  };
  if (isMoldedOrThirdPartyNonUpholsteredSku(input.globalSku))
    return { ...base, status: "molded_skip", before: null, after: null };
  const canonical = canonicalTopAddonAssignmentsForFamily(familyKey);
  if (!canonical) return { ...base, status: "no_matrix", before: null, after: null };
  if (!Array.isArray(input.assignedAddons))
    return { ...base, status: "matrix_fallback", before: null, after: null };

  // Scan raw SKUs before sanitize drops retired add-ons (ADD-QDR-COR, legacy 21×21).
  const rawSkus = input.assignedAddons.map((e) => {
    if (!e || typeof e !== "object") return "";
    const row = e as Record<string, unknown>;
    return String(row.addonSku ?? row.addon_sku ?? "")
      .trim()
      .toUpperCase();
  });
  const retiredDropped = [
    ...new Set(rawSkus.filter((s) => s.length > 0 && isRemovedStorefrontAddon(s))),
  ];

  // sanitize return is AssignedAddonEntry-compatible (sku/enabled/priceOverride) but
  // strips choice fields — cast + rehydrate so staged covers keep Gray|Tan options.
  const sanitized = sanitizeInboundAssignedAddons(
    input.assignedAddons,
  ) as AssignedAddonEntry[];
  const before = rehydrateChoiceFields(sanitized, input.assignedAddons);

  if (before.length === 0)
    return { ...base, status: "explicit_empty", retiredDropped, before, after: null };

  const normalized = normalizeAssignedAddonEntries(before);
  const present = new Map(normalized.map((e) => [e.addonSku, e] as const));
  const missing: AssignedAddonEntry[] = [];
  const operatorDisabled: string[] = [];
  for (const c of canonical) {
    const sku = canonicalizeStorefrontAddonSku(c.addonSku);
    if (NEVER_SEED.has(sku) || isRemovedStorefrontAddon(sku)) continue;
    const hit = findPresentEntry(present, sku);
    if (!hit) missing.push({ addonSku: sku, enabled: true, priceOverride: c.priceOverride ?? null });
    else if (hit.enabled !== true) operatorDisabled.push(sku);
  }
  if (missing.length === 0 && retiredDropped.length === 0)
    return { ...base, status: "ok", operatorDisabled, before, after: null };
  return {
    ...base,
    status: "repair",
    missing,
    operatorDisabled,
    retiredDropped,
    before,
    after: normalizeAssignedAddonEntries([...normalized, ...missing]),
  };
}
