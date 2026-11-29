/**
 * Server-only flush of staged Katana display-name alignments for the 32 canonical finishes.
 * Kept separate from `katana-ssot-bridge.ts` so client components importing pure SSOT helpers
 * never bundle Drizzle/postgres or Katana server modules.
 */

import { eq } from "drizzle-orm";
import { findVariantById, katanaFetch } from "@/lib/katana";
import { getDb } from "@/server/db/client";
import { katana_showroom_snapshot, sku_mappings } from "@/server/db/schema";
import { ECOMMERCE_32_FINISHES } from "@/server/ecommerce/ecommerce-32-finish-roster";

export type KatanaNameFlushResult = {
  downstreamMutations: boolean;
  inspected: number;
  flushed: number;
  updatedSkus: string[];
  errors: Array<{ sku: string; error: string }>;
};

/**
 * Flush staged Katana display-name alignments for the 32 canonical finishes ONLY when
 * `DOWNSTREAM_MUTATIONS === "true"`. Safe no-op (`flushed = 0`) when false.
 */
export async function flushStagedKatanaFinishAlignments(options?: {
  env?: Record<string, string | undefined>;
  patchItemName?: (input: {
    variantId: number;
    sku: string;
    targetName: string;
  }) => Promise<boolean>;
}): Promise<KatanaNameFlushResult> {
  const env = options?.env ?? process.env;
  const downstreamMutations =
    (env.DOWNSTREAM_MUTATIONS ?? "false").trim().toLowerCase() === "true";
  if (!downstreamMutations) {
    return {
      downstreamMutations: false,
      inspected: ECOMMERCE_32_FINISHES.length,
      flushed: 0,
      updatedSkus: [],
      errors: [],
    };
  }

  const db = getDb();
  const snapRows = await db
    .select({
      sku: katana_showroom_snapshot.sku,
      name: katana_showroom_snapshot.name,
      variantId: katana_showroom_snapshot.variant_id,
    })
    .from(katana_showroom_snapshot);
  const snapBySku = new Map(
    snapRows.map((r) => [r.sku.trim().toUpperCase(), r] as const),
  );

  const patchItemName =
    options?.patchItemName ??
    (async ({ variantId, targetName }) => {
      const variant = await findVariantById(variantId);
      if (!variant) return false;
      if (variant.material_id != null) {
        await katanaFetch(`/materials/${variant.material_id}`, {
          method: "PATCH",
          body: { name: targetName },
        });
        return true;
      }
      if (variant.product_id != null) {
        await katanaFetch(`/products/${variant.product_id}`, {
          method: "PATCH",
          body: { name: targetName },
        });
        return true;
      }
      return false;
    });

  const updatedSkus: string[] = [];
  const errors: Array<{ sku: string; error: string }> = [];

  for (const finish of ECOMMERCE_32_FINISHES) {
    const hit =
      snapBySku.get(finish.sku) ??
      finish.aliases.map((a) => snapBySku.get(a.toUpperCase())).find(Boolean);
    if (!hit || hit.variantId == null) continue;
    const targetName = finish.displayName.trim();
    const currentName = (hit.name ?? "").trim();
    if (!targetName || targetName.toLowerCase() === currentName.toLowerCase()) {
      continue;
    }
    try {
      const patched = await patchItemName({
        variantId: hit.variantId,
        sku: finish.sku,
        targetName,
      });
      if (patched) {
        await db
          .update(katana_showroom_snapshot)
          .set({ name: targetName, updated_at: new Date() })
          .where(eq(katana_showroom_snapshot.variant_id, hit.variantId));
        await db
          .update(sku_mappings)
          .set({ katana_matched_name: targetName, updated_at: new Date() })
          .where(eq(sku_mappings.global_sku, finish.sku));
        updatedSkus.push(finish.sku);
      }
    } catch (err) {
      errors.push({
        sku: finish.sku,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    downstreamMutations: true,
    inspected: ECOMMERCE_32_FINISHES.length,
    flushed: updatedSkus.length,
    updatedSkus,
    errors,
  };
}
