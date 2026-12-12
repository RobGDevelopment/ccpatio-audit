/**
 * PR #30 — Hub-managed conditional Throw Pillow fabric picker payload.
 * Pure helpers (no DB/fs). Embeds `pillow_fabric_config` into `_ccpatio_addons_json`
 * as a sentinel array row (no `addonSku`) so v1.8.10 skips it cleanly.
 */

import {
  ECOMMERCE_32_FINISHES,
  ecommerceFinishesByCategory,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  LARGE_LUMBAR_ADDON_SKU,
  SMALL_LUMBAR_ADDON_SKU,
  SQUARE_PILLOW_17_ADDON_SKU,
  SQUARE_PILLOW_23_ADDON_SKU,
  canonicalizeStorefrontAddonSku,
} from "@/server/ecommerce/storefront-addons";

export const PILLOW_FABRIC_CONFIG_KIND = "pillow_fabric_config" as const;
export const PILLOW_FABRIC_CONFIG_VERSION = 1 as const;

export const THROW_PILLOW_ADDON_SKUS = new Set<string>([
  SQUARE_PILLOW_17_ADDON_SKU,
  SQUARE_PILLOW_23_ADDON_SKU,
  SMALL_LUMBAR_ADDON_SKU,
  LARGE_LUMBAR_ADDON_SKU,
  "FIN-CAB-MIS-17X17",
  "FIN-CAB-MIS-12X22",
  "FIN-CAB-MIS-12X24",
  "FIN-BOL-MIS",
]);

export type PillowFabricTier = "Sunbrella" | "Ultraleather";

export type PillowFabricSwatch = {
  sku: string;
  label: string;
  tier: PillowFabricTier;
  /** CORS-enabled Hub / Supabase public thumbnail URL. */
  swatch_url: string;
};

export type PillowFabricConfig = {
  version: typeof PILLOW_FABRIC_CONFIG_VERSION;
  enabled: true;
  fabrics: PillowFabricSwatch[];
  sunbrella_count: number;
  ultraleather_count: number;
};

export type PillowFabricConfigSentinel = {
  pillow_fabric_config: PillowFabricConfig;
};

/** PR #47 — clearer label for future Hub→Woo syncs (PR #48 v1.8.12 picks up). */
export const ADDITIONAL_THROW_PILLOWS_LABEL = "Additional Throw Pillows";
export const ADDITIONAL_PILLOW_FABRIC_LABEL = "Additional Pillow Fabric";

export const HUB_MANAGED_PILLOW_FABRIC_STATUS =
  "Hub Managed · Conditional Additional Pillow Fabric Swatches";

const ROSTER_FABRIC_SKUS = new Set(
  ecommerceFinishesByCategory("fabric").map((f) => f.sku),
);

export function isThrowPillowAddonSku(addonSku: string | null | undefined): boolean {
  const key = canonicalizeStorefrontAddonSku(String(addonSku ?? ""));
  if (!key) return false;
  if (THROW_PILLOW_ADDON_SKUS.has(key)) return true;
  return /^FIN-(SQB|LMB|CAB|BOL)-/i.test(key);
}

export function isThrowPillowAddonRow(row: unknown): boolean {
  if (!row || typeof row !== "object") return false;
  const r = row as { addonSku?: unknown; sku?: unknown; label?: unknown };
  const sku = String(r.addonSku ?? r.sku ?? "");
  if (isThrowPillowAddonSku(sku)) return true;
  return /throw\s*pillow|lumbar|bolster/i.test(String(r.label ?? ""));
}

export function addonsJsonHasThrowPillow(raw: unknown): boolean {
  const rows = coerceAddonRows(raw);
  return rows.some(isThrowPillowAddonRow);
}

export function coerceAddonRows(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === "object") {
    const obj = raw as { addons?: unknown };
    if (Array.isArray(obj.addons)) return obj.addons;
  }
  if (typeof raw === "string") {
    try {
      return coerceAddonRows(JSON.parse(raw));
    } catch {
      return [];
    }
  }
  return [];
}

export function isPillowFabricConfigSentinel(row: unknown): row is PillowFabricConfigSentinel {
  if (!row || typeof row !== "object") return false;
  const cfg = (row as { pillow_fabric_config?: unknown }).pillow_fabric_config;
  return Boolean(cfg && typeof cfg === "object");
}

export function extractPillowFabricConfig(raw: unknown): PillowFabricConfig | null {
  for (const row of coerceAddonRows(raw)) {
    if (!isPillowFabricConfigSentinel(row)) continue;
    const cfg = row.pillow_fabric_config;
    if (!cfg || typeof cfg !== "object") continue;
    const fabrics = Array.isArray(cfg.fabrics) ? cfg.fabrics : [];
    const normalized: PillowFabricSwatch[] = fabrics
      .filter((f) => Boolean(f && typeof f === "object"))
      .map((f) => {
        const row = f as Partial<PillowFabricSwatch>;
        const tier: PillowFabricTier =
          String(row.tier ?? "") === "Ultraleather" ? "Ultraleather" : "Sunbrella";
        return {
          sku: String(row.sku ?? "")
            .trim()
            .toUpperCase(),
          label: String(row.label ?? "").trim(),
          tier,
          swatch_url: String(row.swatch_url ?? "").trim(),
        };
      })
      .filter((f) => f.sku && f.label && f.swatch_url);
    return {
      version: PILLOW_FABRIC_CONFIG_VERSION,
      enabled: true,
      fabrics: normalized,
      sunbrella_count: Number(cfg.sunbrella_count) || 0,
      ultraleather_count: Number(cfg.ultraleather_count) || 0,
    };
  }
  return null;
}

export function stripPillowFabricConfigRows<T>(rows: readonly T[]): T[] {
  return rows.filter((row) => !isPillowFabricConfigSentinel(row));
}

export type FinishAssetLike = {
  sku?: string | null;
  display_name?: string | null;
  displayName?: string | null;
  swatch_thumb_url?: string | null;
  swatchThumbUrl?: string | null;
  finish_category?: string | null;
  finishCategory?: string | null;
  family?: string | null;
};

/**
 * Build the Hub SSOT pillow fabric block from active fabric finish assets.
 * Restricts to the curated E-Commerce 32 fabric roster (16 Sunbrella + 4 Ultraleather).
 */
export function buildPillowFabricConfigFromFinishAssets(
  assets: readonly FinishAssetLike[],
): PillowFabricConfig {
  const bySku = new Map<string, FinishAssetLike>();
  for (const a of assets) {
    const sku = String(a.sku ?? "")
      .trim()
      .toUpperCase();
    if (!sku || !ROSTER_FABRIC_SKUS.has(sku)) continue;
    bySku.set(sku, a);
  }

  const fabrics: PillowFabricSwatch[] = [];
  for (const def of ECOMMERCE_32_FINISHES) {
    if (def.category !== "fabric") continue;
    const row = bySku.get(def.sku);
    const url = String(
      row?.swatch_thumb_url ?? row?.swatchThumbUrl ?? "",
    ).trim();
    if (!url) continue;
    const tier: PillowFabricTier =
      def.family === "ultraleather" ? "Ultraleather" : "Sunbrella";
    fabrics.push({
      sku: def.sku,
      label: String(row?.display_name ?? row?.displayName ?? def.displayName).trim(),
      tier,
      swatch_url: url,
    });
  }

  const sunbrella_count = fabrics.filter((f) => f.tier === "Sunbrella").length;
  const ultraleather_count = fabrics.filter((f) => f.tier === "Ultraleather").length;
  return {
    version: PILLOW_FABRIC_CONFIG_VERSION,
    enabled: true,
    fabrics,
    sunbrella_count,
    ultraleather_count,
  };
}

/**
 * Embed pillow_fabric_config into `_ccpatio_addons_json` while preserving addon rows.
 * v1.8.10 `ccpatio_hub_read_product_addons` skips rows without `addonSku` → BC safe.
 */
export function embedPillowFabricConfigInAddonsJson(
  addonsJson: string | readonly unknown[] | null | undefined,
  config: PillowFabricConfig | null | undefined,
): string {
  const rows = stripPillowFabricConfigRows(coerceAddonRows(addonsJson));
  const hasPillow = rows.some(isThrowPillowAddonRow);
  if (!hasPillow || !config || !config.fabrics.length) {
    return JSON.stringify(rows);
  }
  const sentinel: PillowFabricConfigSentinel = {
    pillow_fabric_config: {
      version: PILLOW_FABRIC_CONFIG_VERSION,
      enabled: true,
      fabrics: config.fabrics,
      sunbrella_count: config.sunbrella_count,
      ultraleather_count: config.ultraleather_count,
    },
  };
  return JSON.stringify([...rows, sentinel]);
}

/** Drawer / GHL status line when a listing carries throw pillows + fabric config. */
export function pillowFabricHubManagedBadge(input: {
  hasThrowPillow: boolean;
  hasPillowFabricConfig: boolean;
}): string | null {
  if (!input.hasThrowPillow || !input.hasPillowFabricConfig) return null;
  return HUB_MANAGED_PILLOW_FABRIC_STATUS;
}

export function formatPillowFabricLineItemLabel(input: {
  mode: "match" | "accent";
  fabricLabel?: string | null;
  tier?: PillowFabricTier | string | null;
  cushionFabricLabel?: string | null;
}): string {
  if (input.mode === "match") {
    const cushion = String(input.cushionFabricLabel ?? "").trim();
    return cushion
      ? `Match Cushion Fabric (${cushion})`
      : "Match Cushion Fabric";
  }
  const tier = String(input.tier ?? "").trim();
  const label = String(input.fabricLabel ?? "").trim();
  if (tier && label) return `${tier} — ${label}`;
  return label || "Accent Fabric";
}
