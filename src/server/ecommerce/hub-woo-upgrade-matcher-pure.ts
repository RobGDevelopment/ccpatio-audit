/**
 * Pure legacy website upgrade matcher + Hub vs Website Extra Fields comparator.
 * Plain English only — zero developer jargon in operator-facing text.
 */

import {
  ARMS_ADDON_SKU,
  CASTERS_ADDON_SKU,
  DEKTON_SIDE_ARM_ADDON_SKU,
  DEKTON_SIDEARM_UPGRADE_ADDON_SKU,
  DEKTON_SIDEARM_UPGRADE_PRICE_USD,
  FLY_TABLE_12X36_ADDON_SKU,
  FLY_TABLE_12X48_ADDON_SKU,
  FLY_TABLE_13X30_ADDON_SKU,
  FLY_TABLE_15X30_ADDON_SKU,
  FLY_TABLE_ADDON_SKU,
  IRONWOOD_ACCENTS_ADDON_SKU,
  IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
  IRONWOOD_FRAME_UPGRADE_PRICE_USD,
  UMBRELLA_HOLDER_ADDON_SKU,
  UMBRELLA_HOLDER_PRICE_USD,
  canonicalizeStorefrontAddonSku,
  normalizeAssignedAddonEntries,
  type AssignedAddonEntry,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";

export type LegacyWebsiteUpgradeKey =
  | "ironwood"
  | "dekton_sidearm"
  | "arm"
  | "casters"
  | "fly_table"
  | "umbrella_holder";

export type LegacyWebsiteUpgradeSpec = {
  key: LegacyWebsiteUpgradeKey;
  label: string;
  canonicalAddonSku: string;
  matchAddonSkus: readonly string[];
  defaultPriceUsd: number;
};

export const LEGACY_WEBSITE_UPGRADE_SPECS: readonly LegacyWebsiteUpgradeSpec[] = [
  {
    key: "ironwood",
    label: "Ironwood Frame Upgrade",
    canonicalAddonSku: IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
    matchAddonSkus: [
      IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
      IRONWOOD_ACCENTS_ADDON_SKU,
      "ADD-IRN-ACC",
    ],
    defaultPriceUsd: IRONWOOD_FRAME_UPGRADE_PRICE_USD,
  },
  {
    key: "dekton_sidearm",
    label: "Dekton Sidearm Upgrade",
    canonicalAddonSku: DEKTON_SIDEARM_UPGRADE_ADDON_SKU,
    matchAddonSkus: [
      DEKTON_SIDEARM_UPGRADE_ADDON_SKU,
      DEKTON_SIDE_ARM_ADDON_SKU,
    ],
    defaultPriceUsd: DEKTON_SIDEARM_UPGRADE_PRICE_USD,
  },
  {
    key: "arm",
    label: "Arm Upgrade",
    canonicalAddonSku: ARMS_ADDON_SKU,
    matchAddonSkus: [ARMS_ADDON_SKU],
    defaultPriceUsd: 200,
  },
  {
    key: "casters",
    label: "Casters",
    canonicalAddonSku: CASTERS_ADDON_SKU,
    matchAddonSkus: [CASTERS_ADDON_SKU],
    defaultPriceUsd: 200,
  },
  {
    key: "fly_table",
    label: "Fly Table",
    canonicalAddonSku: FLY_TABLE_ADDON_SKU,
    matchAddonSkus: [
      FLY_TABLE_ADDON_SKU,
      FLY_TABLE_13X30_ADDON_SKU,
      FLY_TABLE_12X36_ADDON_SKU,
      FLY_TABLE_12X48_ADDON_SKU,
      FLY_TABLE_15X30_ADDON_SKU,
    ],
    defaultPriceUsd: 480,
  },
  {
    key: "umbrella_holder",
    label: "Umbrella Holder",
    canonicalAddonSku: UMBRELLA_HOLDER_ADDON_SKU,
    matchAddonSkus: [UMBRELLA_HOLDER_ADDON_SKU],
    defaultPriceUsd: UMBRELLA_HOLDER_PRICE_USD,
  },
];

const SPEC_BY_KEY = new Map<LegacyWebsiteUpgradeKey, LegacyWebsiteUpgradeSpec>(
  LEGACY_WEBSITE_UPGRADE_SPECS.map((s) => [s.key, s]),
);

export type ParsedWebsiteUpgrade = {
  key: LegacyWebsiteUpgradeKey;
  label: string;
  canonicalAddonSku: string;
  websitePrice: number;
  defaultPrice: number;
  rawSegment: string;
};

export type ParsedWebsiteExtraFields = {
  upgrades: ParsedWebsiteUpgrade[];
  nonUpgradeSegments: string[];
  hasAnyEntries: boolean;
  onlyUpgradePrices: boolean;
};

export type ActiveHubAddonSummary = {
  addonSku: string;
  label: string;
  priceDelta: number;
  unitPrice?: number;
};

export type HubUpgradeComparisonLine = {
  key: LegacyWebsiteUpgradeKey | null;
  addonSku: string;
  label: string;
  hubPrice: number | null;
  websitePrice: number | null;
  enabledInHub: boolean;
  priceMatchesWebsite: boolean;
};

export type HubStudioExtraFieldStatus = {
  hasFabricSwatches?: boolean;
  hasPowderSwatches?: boolean;
  hasDektonSwatches?: boolean;
  has3dPreview?: boolean;
  hasPhoneArPreview?: boolean;
  surfaceProfile?: string | null;
};

export type HubUpgradeExtraFieldsSummary = {
  hubDisplayText: string;
  statusNote: string | null;
  allWebsiteUpgradesMatchedInHub: boolean;
  allNonUpgradeSegmentsMatchedInHub: boolean;
  allExtraFieldsMatchedInHub: boolean;
  onlyUpgradePricesOnWebsite: boolean;
  missingInHub: ParsedWebsiteUpgrade[];
  priceMismatches: Array<{
    upgrade: ParsedWebsiteUpgrade;
    hubPrice: number;
    addonSku: string;
  }>;
  lines: HubUpgradeComparisonLine[];
};

const FALLBACK_MANAGED_IN_HUB_COPY =
  "Managed in Hub (swatches, add-ons & 3D studio)";

export const ALL_WEBSITE_UPGRADES_MATCHED_NOTE =
  "All website upgrades are turned on in Hub";

function roundMoney(n: number): number {
  return Math.round(n * 100) / 100;
}

function classifyUpgradeKey(labelOrKey: string): LegacyWebsiteUpgradeKey | null {
  const s = labelOrKey.trim().toLowerCase();
  if (!s) return null;
  // Match Dekton / stone sidearm BEFORE generic arm matching so Dekton sidearms
  // map cleanly to ADDON-DEKTON-SIDEARM while standard arm upgrades map to FIN-ESY-MIS-ARMS.
  if (
    /(?:dekton|stone)[\s_-]*side[\s_-]*arm/i.test(s) ||
    /^side[\s_-]*arm/i.test(s)
  ) {
    return "dekton_sidearm";
  }
  if (/ironwood/i.test(s)) return "ironwood";
  if (/caster/i.test(s)) return "casters";
  if (/fly[\s_-]*table/i.test(s)) return "fly_table";
  if (/umbrella/i.test(s)) return "umbrella_holder";
  if (
    /^arms?(_upgrade)?(_price)?$/i.test(s) ||
    /^arm(s)?(\s+upgrade)?(\s+price)?(\s+on\s+website)?$/i.test(s) ||
    /\barm(s)?\s+upgrade\b/i.test(s) ||
    /^arm(s)?\s*\(/i.test(s)
  ) {
    return "arm";
  }
  return null;
}

function parsePriceFromText(raw: string): number | null {
  const match = raw.match(/\$?\s*([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)/);
  if (!match) return null;
  const num = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(num) || num < 0) return null;
  return roundMoney(num);
}

/**
 * Parse legacy website upgrade price lines from either raw metadata summary
 * (`ironwood_price=200; arms_price=200; casters_price=200; fly_tables_price=480`)
 * or plain-English formatted lines (`Ironwood upgrade price on website: $200.00`
 * or `Ironwood ($200)`).
 */
export function parseWebsiteExtraFieldUpgrades(
  rawOrFormatted: string | null | undefined,
): ParsedWebsiteExtraFields {
  if (rawOrFormatted == null) {
    return {
      upgrades: [],
      nonUpgradeSegments: [],
      hasAnyEntries: false,
      onlyUpgradePrices: false,
    };
  }
  const trimmed = String(rawOrFormatted).trim();
  if (
    !trimmed ||
    trimmed === "—" ||
    /^none listed on website$/i.test(trimmed)
  ) {
    return {
      upgrades: [],
      nonUpgradeSegments: [],
      hasAnyEntries: false,
      onlyUpgradePrices: false,
    };
  }

  const rawSegments = trimmed
    .split(/\s*(?:;|\r?\n)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  const upgrades: ParsedWebsiteUpgrade[] = [];
  const seenKeys = new Set<LegacyWebsiteUpgradeKey>();
  const nonUpgradeSegments: string[] = [];

  for (const segment of rawSegments) {
    let keyPart = segment;
    let valuePart = segment;

    const eqIdx = segment.indexOf("=");
    const colonIdx = segment.indexOf(":");
    if (eqIdx !== -1 && (colonIdx === -1 || eqIdx < colonIdx)) {
      keyPart = segment.slice(0, eqIdx).trim();
      valuePart = segment.slice(eqIdx + 1).trim();
    } else if (colonIdx !== -1) {
      keyPart = segment.slice(0, colonIdx).trim();
      valuePart = segment.slice(colonIdx + 1).trim();
    }

    const upgradeKey = classifyUpgradeKey(keyPart);
    if (!upgradeKey) {
      nonUpgradeSegments.push(segment);
      continue;
    }

    const spec = SPEC_BY_KEY.get(upgradeKey)!;
    const parsedPrice = parsePriceFromText(valuePart);
    // Ignore explicit zero/blank legacy fields that aren't offered on the website.
    if (parsedPrice != null && parsedPrice <= 0) {
      continue;
    }
    const websitePrice = parsedPrice ?? spec.defaultPriceUsd;

    if (!seenKeys.has(upgradeKey)) {
      seenKeys.add(upgradeKey);
      upgrades.push({
        key: upgradeKey,
        label: spec.label,
        canonicalAddonSku: spec.canonicalAddonSku,
        websitePrice,
        defaultPrice: spec.defaultPriceUsd,
        rawSegment: segment,
      });
    }
  }

  const hasAnyEntries = upgrades.length > 0 || nonUpgradeSegments.length > 0;
  return {
    upgrades,
    nonUpgradeSegments,
    hasAnyEntries,
    onlyUpgradePrices: upgrades.length > 0 && nonUpgradeSegments.length === 0,
  };
}

function addonMatchesUpgradeSpec(
  addon: { addonSku: string; label?: string; displayName?: string },
  spec: LegacyWebsiteUpgradeSpec,
): boolean {
  const sku = canonicalizeStorefrontAddonSku(addon.addonSku);
  if (spec.matchAddonSkus.includes(sku)) return true;
  const text = (addon.label ?? addon.displayName ?? "").trim().toLowerCase();
  if (!text) return false;
  if (spec.key === "ironwood") return /ironwood/i.test(text);
  if (spec.key === "dekton_sidearm") {
    return /(?:dekton|stone)[\s_-]*side[\s_-]*arm|\bside[\s_-]*arm\b/i.test(text);
  }
  if (spec.key === "casters") return /caster/i.test(text);
  if (spec.key === "fly_table") return /fly[\s_-]*table/i.test(text);
  if (spec.key === "umbrella_holder") return /umbrella/i.test(text);
  if (spec.key === "arm") {
    if (/side\s*arm|dekton/i.test(text)) return false;
    return /\barm(s)?\b/i.test(text);
  }
  return false;
}

/** Find the best matching active Hub add-on for a legacy website upgrade key. */
export function matchActiveHubAddonForUpgrade(
  activeHubAddons: readonly ActiveHubAddonSummary[],
  upgradeKey: LegacyWebsiteUpgradeKey,
): ActiveHubAddonSummary | null {
  const spec = SPEC_BY_KEY.get(upgradeKey);
  if (!spec) return null;
  // Prefer exact canonical SKU first, then other known SKUs in priority order.
  for (const preferredSku of spec.matchAddonSkus) {
    const hit = activeHubAddons.find(
      (a) => canonicalizeStorefrontAddonSku(a.addonSku) === preferredSku,
    );
    if (hit) return hit;
  }
  return (
    activeHubAddons.find((a) => addonMatchesUpgradeSpec(a, spec)) ?? null
  );
}

/** Find the best matching catalog add-on definition for a legacy website upgrade key. */
export function matchCatalogAddonForUpgrade(
  catalogAddons: readonly StorefrontAddonView[],
  upgradeKey: LegacyWebsiteUpgradeKey,
): StorefrontAddonView | null {
  const spec = SPEC_BY_KEY.get(upgradeKey);
  if (!spec) return null;
  const active = catalogAddons.filter((a) => a.isActive);
  const pool = active.length > 0 ? active : catalogAddons;
  for (const preferredSku of spec.matchAddonSkus) {
    const hit = pool.find(
      (a) => canonicalizeStorefrontAddonSku(a.addonSku) === preferredSku,
    );
    if (hit) return hit;
  }
  return pool.find((a) => addonMatchesUpgradeSpec(a, spec)) ?? null;
}

function normalizeSimpleText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function mirrorNonUpgradeStudioSegment(
  segment: string,
  hubStudio: HubStudioExtraFieldStatus,
  activeAddonCount: number,
): { line: string | null; matched: boolean } {
  let keyPart = segment;
  let valuePart = "";
  const eqIdx = segment.indexOf("=");
  const colonIdx = segment.indexOf(":");
  if (eqIdx !== -1 && (colonIdx === -1 || eqIdx < colonIdx)) {
    keyPart = segment.slice(0, eqIdx).trim();
    valuePart = segment.slice(eqIdx + 1).trim();
  } else if (colonIdx !== -1) {
    keyPart = segment.slice(0, colonIdx).trim();
    valuePart = segment.slice(colonIdx + 1).trim();
  }
  const keyNorm = keyPart.toLowerCase();
  const valNorm = valuePart.trim();
  const isWooEmptyArray = valNorm === "[]" || valNorm === "";
  const isWooNotStaged =
    !valNorm || valNorm === "—" || /^not staged$/i.test(valNorm);

  if (
    keyNorm === "acf_fabric_swatches_json" ||
    /^fabric color swatches\b/i.test(keyNorm)
  ) {
    if (hubStudio.hasFabricSwatches) {
      return { line: "Fabric color swatches in Hub: Configured", matched: true };
    }
    if (isWooEmptyArray) {
      return {
        line: "Fabric color swatches in Hub: Not used on this product",
        matched: true,
      };
    }
    return {
      line: "Fabric color swatches in Hub: Not configured",
      matched: false,
    };
  }

  if (
    keyNorm === "acf_powder_swatches_json" ||
    /^frame color swatches\b/i.test(keyNorm)
  ) {
    if (hubStudio.hasPowderSwatches) {
      return { line: "Frame color swatches in Hub: Configured", matched: true };
    }
    if (isWooEmptyArray) {
      return {
        line: "Frame color swatches in Hub: Not used on this product",
        matched: true,
      };
    }
    return {
      line: "Frame color swatches in Hub: Not configured",
      matched: false,
    };
  }

  if (
    keyNorm === "acf_dekton_swatches_json" ||
    /^stone top color swatches\b/i.test(keyNorm)
  ) {
    if (hubStudio.hasDektonSwatches) {
      return {
        line: "Stone top color swatches in Hub: Configured",
        matched: true,
      };
    }
    if (isWooEmptyArray) {
      return {
        line: "Stone top color swatches in Hub: Not required (none on website)",
        matched: true,
      };
    }
    return {
      line: "Stone top color swatches in Hub: Not configured",
      matched: false,
    };
  }

  if (
    keyNorm === "acf_3d_model_glb_url" ||
    keyNorm === "_ccpatio_glb_url" ||
    /^3d preview\b/i.test(keyNorm)
  ) {
    const wooStaged = !isWooNotStaged;
    const hubStaged = Boolean(hubStudio.has3dPreview);
    return {
      line: hubStaged
        ? "3D preview in Hub Studio: Staged (Ready)"
        : "3D preview in Hub Studio: Not staged",
      matched: hubStaged === wooStaged,
    };
  }

  if (
    keyNorm === "acf_3d_model_usdz_url" ||
    keyNorm === "_ccpatio_usdz_url" ||
    /^phone ar preview\b/i.test(keyNorm)
  ) {
    const wooStaged = !isWooNotStaged;
    const hubStaged = Boolean(hubStudio.hasPhoneArPreview);
    return {
      line: hubStaged
        ? "Phone AR preview in Hub Studio: Staged (Ready)"
        : "Phone AR preview in Hub Studio: Not staged",
      matched: hubStaged === wooStaged,
    };
  }

  if (
    keyNorm === "_ccpatio_addons_json" ||
    /^optional add-ons\b/i.test(keyNorm)
  ) {
    const wooHasAddons = !isWooEmptyArray;
    if (activeAddonCount > 0) {
      return {
        line: `Optional add-ons in Hub: Configured (${activeAddonCount} active)`,
        matched: wooHasAddons,
      };
    }
    return {
      line: "Optional add-ons in Hub: None assigned",
      matched: !wooHasAddons,
    };
  }

  if (
    keyNorm === "_ccpatio_surface_profile" ||
    /^product finish type\b/i.test(keyNorm)
  ) {
    const hubProfile = (hubStudio.surfaceProfile ?? "").trim();
    if (!hubProfile) {
      return {
        line: "Product finish type in Hub: Not set",
        matched: !valNorm,
      };
    }
    return {
      line: `Product finish type in Hub: ${hubProfile}`,
      matched:
        !valNorm ||
        normalizeSimpleText(hubProfile) === normalizeSimpleText(valNorm),
    };
  }

  return { line: null, matched: false };
}

/**
 * Compare active Hub add-ons against parsed Website Extra Fields and build a
 * plain-English left-side summary showing actual Hub upgrades & prices (plus
 * mirrored Hub studio status lines when present on the website side) instead
 * of a static placeholder.
 */
export function summarizeHubUpgradesAgainstWebsiteExtraFields(
  activeHubAddons: readonly ActiveHubAddonSummary[],
  parsedWebsiteExtraFields: ParsedWebsiteExtraFields | string | null | undefined,
  hubStudioStatus?: HubStudioExtraFieldStatus | null,
): HubUpgradeExtraFieldsSummary {
  const parsed =
    typeof parsedWebsiteExtraFields === "string" ||
    parsedWebsiteExtraFields == null
      ? parseWebsiteExtraFieldUpgrades(parsedWebsiteExtraFields)
      : parsedWebsiteExtraFields;

  const lines: HubUpgradeComparisonLine[] = [];
  const studioLines: string[] = [];
  const textLines: string[] = [];
  const missingInHub: ParsedWebsiteUpgrade[] = [];
  const priceMismatches: Array<{
    upgrade: ParsedWebsiteUpgrade;
    hubPrice: number;
    addonSku: string;
  }> = [];
  const matchedAddonSkus = new Set<string>();

  let allNonUpgradeSegmentsMatchedInHub = parsed.nonUpgradeSegments.length === 0;
  if (parsed.nonUpgradeSegments.length > 0 && hubStudioStatus) {
    allNonUpgradeSegmentsMatchedInHub = true;
    const seenStudio = new Set<string>();
    for (const seg of parsed.nonUpgradeSegments) {
      const mirrored = mirrorNonUpgradeStudioSegment(
        seg,
        hubStudioStatus,
        activeHubAddons.length,
      );
      if (mirrored.line && !seenStudio.has(mirrored.line)) {
        seenStudio.add(mirrored.line);
        studioLines.push(mirrored.line);
      }
      if (!mirrored.matched) {
        allNonUpgradeSegmentsMatchedInHub = false;
      }
    }
  }

  for (const upgrade of parsed.upgrades) {
    const matched = matchActiveHubAddonForUpgrade(activeHubAddons, upgrade.key);
    if (matched) {
      const canonicalSku = canonicalizeStorefrontAddonSku(matched.addonSku);
      matchedAddonSkus.add(canonicalSku);
      const hubPrice = roundMoney(Number(matched.priceDelta) || 0);
      const priceMatchesWebsite =
        Math.abs(hubPrice - upgrade.websitePrice) < 0.01;
      lines.push({
        key: upgrade.key,
        addonSku: canonicalSku,
        label: upgrade.label,
        hubPrice,
        websitePrice: upgrade.websitePrice,
        enabledInHub: true,
        priceMatchesWebsite,
      });
      textLines.push(`${upgrade.label} in Hub: $${hubPrice.toFixed(2)}`);
      if (!priceMatchesWebsite) {
        priceMismatches.push({
          upgrade,
          hubPrice,
          addonSku: canonicalSku,
        });
      }
    } else {
      missingInHub.push(upgrade);
      lines.push({
        key: upgrade.key,
        addonSku: upgrade.canonicalAddonSku,
        label: upgrade.label,
        hubPrice: null,
        websitePrice: upgrade.websitePrice,
        enabledInHub: false,
        priceMatchesWebsite: false,
      });
      textLines.push(`Not turned on in Hub yet: ${upgrade.label}`);
    }
  }

  // Also include every other active Hub add-on so operators see everything enabled in Hub.
  for (const addon of activeHubAddons) {
    const canonicalSku = canonicalizeStorefrontAddonSku(addon.addonSku);
    if (matchedAddonSkus.has(canonicalSku)) continue;
    const hubPrice = roundMoney(Number(addon.priceDelta) || 0);
    lines.push({
      key: null,
      addonSku: canonicalSku,
      label: addon.label,
      hubPrice,
      websitePrice: null,
      enabledInHub: true,
      priceMatchesWebsite: true,
    });
    textLines.push(`${addon.label} in Hub: $${hubPrice.toFixed(2)}`);
  }

  const allWebsiteUpgradesMatchedInHub =
    parsed.upgrades.length > 0 &&
    missingInHub.length === 0 &&
    priceMismatches.length === 0;

  const allExtraFieldsMatchedInHub =
    parsed.hasAnyEntries &&
    (parsed.upgrades.length === 0 || allWebsiteUpgradesMatchedInHub) &&
    allNonUpgradeSegmentsMatchedInHub;

  const combinedLines = [...studioLines, ...textLines];
  const hubDisplayText =
    combinedLines.length > 0
      ? combinedLines.join("\n")
      : FALLBACK_MANAGED_IN_HUB_COPY;

  return {
    hubDisplayText,
    statusNote: allWebsiteUpgradesMatchedInHub
      ? ALL_WEBSITE_UPGRADES_MATCHED_NOTE
      : null,
    allWebsiteUpgradesMatchedInHub,
    allNonUpgradeSegmentsMatchedInHub,
    allExtraFieldsMatchedInHub,
    onlyUpgradePricesOnWebsite: parsed.onlyUpgradePrices,
    missingInHub,
    priceMismatches,
    lines,
  };
}

/**
 * Pure 1-click "Add Website Upgrades to Hub" planner:
 * maps every detected website upgrade (`Ironwood`, `Arm`, `Casters`, `Fly Table`,
 * `Umbrella Holder`) onto the matching Hub catalog add-on at the website price.
 */
export function buildWebsiteUpgradeImportAssignments(input: {
  currentAssignments: readonly AssignedAddonEntry[];
  catalogAddons: readonly StorefrontAddonView[];
  parsedWebsiteExtraFields: ParsedWebsiteExtraFields | string | null | undefined;
}): {
  nextAssignments: AssignedAddonEntry[];
  imported: Array<{ addonSku: string; label: string; price: number }>;
} {
  const parsed =
    typeof input.parsedWebsiteExtraFields === "string" ||
    input.parsedWebsiteExtraFields == null
      ? parseWebsiteExtraFieldUpgrades(input.parsedWebsiteExtraFields)
      : input.parsedWebsiteExtraFields;

  const bySku = new Map<string, AssignedAddonEntry>();
  for (const entry of normalizeAssignedAddonEntries(input.currentAssignments)) {
    bySku.set(canonicalizeStorefrontAddonSku(entry.addonSku), entry);
  }

  const imported: Array<{ addonSku: string; label: string; price: number }> = [];

  for (const upgrade of parsed.upgrades) {
    const catalogHit = matchCatalogAddonForUpgrade(
      input.catalogAddons,
      upgrade.key,
    );
    const targetSku = canonicalizeStorefrontAddonSku(
      catalogHit?.addonSku ?? upgrade.canonicalAddonSku,
    );
    const catalogDefault =
      catalogHit != null ? roundMoney(Number(catalogHit.priceDelta) || 0) : null;
    const priceOverride =
      catalogDefault != null && Math.abs(catalogDefault - upgrade.websitePrice) < 0.01
        ? null
        : upgrade.websitePrice;

    const existing = bySku.get(targetSku);
    const existingEffective =
      existing?.enabled
        ? (existing.priceOverride ?? catalogDefault)
        : null;
    const alreadyMatches =
      Boolean(existing?.enabled) &&
      existingEffective != null &&
      Math.abs(existingEffective - upgrade.websitePrice) < 0.01;

    bySku.set(targetSku, {
      addonSku: targetSku,
      enabled: true,
      priceOverride,
    });

    if (!alreadyMatches) {
      imported.push({
        addonSku: targetSku,
        label: catalogHit?.displayName ?? upgrade.label,
        price: upgrade.websitePrice,
      });
    }
  }

  return {
    nextAssignments: normalizeAssignedAddonEntries([...bySku.values()]),
    imported,
  };
}
