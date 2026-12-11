/**
 * Pure sibling GLB URL propagation for Hub ecommerce_listings.
 * Groups by woo_product_id; never overwrites an existing non-empty URL.
 * Includes both is_active=true and held is_active=false rows.
 */

export type GlbSiblingListingRow = {
  id: string;
  wooProductId: string | number | null;
  sku: string;
  model3dGlbUrl: string | null;
  isActive?: boolean | null;
};

export type GlbSiblingPatch = {
  id: string;
  sku: string;
  wooProductId: string;
  sourceUrl: string;
  sourceKind: "sibling" | "vault";
  isActive: boolean;
};

function normalizeUrl(raw: string | null | undefined): string | null {
  const t = String(raw ?? "").trim();
  return t.length > 0 ? t : null;
}

function wooKey(raw: string | number | null | undefined): string | null {
  if (raw == null) return null;
  const t = String(raw).trim();
  if (!t || t === "0") return null;
  return t;
}

/**
 * Default vault path pattern used by reverse-harvest / cad-models bucket.
 * Callers may supply a prebuilt map instead.
 */
export function harvestedGlbVaultPath(sku: string): string {
  const clean = sku.trim().toUpperCase();
  return `cad-models/harvested/${clean}/model.glb`;
}

/**
 * For every woo_product_id group that has at least one non-empty sibling URL
 * (or a vault URL for any member SKU), emit patches for ALL NULL/blank siblings
 * in that group — active and held alike.
 */
export function planGlbSiblingPropagation(input: {
  rows: readonly GlbSiblingListingRow[];
  /** Optional map of SKU → public harvested .glb URL already known good. */
  vaultBySku?: ReadonlyMap<string, string> | Record<string, string>;
}): GlbSiblingPatch[] {
  const vault =
    input.vaultBySku instanceof Map
      ? input.vaultBySku
      : new Map(
          Object.entries(input.vaultBySku ?? {}).map(
            ([k, v]) => [k.trim().toUpperCase(), String(v)] as const,
          ),
        );

  const byWoo = new Map<string, GlbSiblingListingRow[]>();
  for (const row of input.rows) {
    const key = wooKey(row.wooProductId);
    if (!key) continue;
    const list = byWoo.get(key) ?? [];
    list.push(row);
    byWoo.set(key, list);
  }

  const patches: GlbSiblingPatch[] = [];

  for (const [wooProductId, members] of byWoo) {
    let sourceUrl: string | null = null;
    let sourceKind: "sibling" | "vault" = "sibling";

    for (const m of members) {
      const url = normalizeUrl(m.model3dGlbUrl);
      if (url) {
        sourceUrl = url;
        sourceKind = "sibling";
        break;
      }
    }

    if (!sourceUrl) {
      for (const m of members) {
        const vaultUrl = normalizeUrl(vault.get(m.sku.trim().toUpperCase()));
        if (vaultUrl) {
          sourceUrl = vaultUrl;
          sourceKind = "vault";
          break;
        }
      }
    }

    if (!sourceUrl) continue;

    for (const m of members) {
      if (normalizeUrl(m.model3dGlbUrl)) continue;
      patches.push({
        id: m.id,
        sku: m.sku,
        wooProductId,
        sourceUrl,
        sourceKind,
        isActive: m.isActive !== false,
      });
    }
  }

  return patches.sort((a, b) => a.sku.localeCompare(b.sku));
}
