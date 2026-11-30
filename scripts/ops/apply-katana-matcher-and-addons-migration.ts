/**
 * Apply additive 0066_katana_explicit_match_and_storefront_addons.sql to live Supabase
 * and auto-link pillow add-on SKUs to existing sku_mappings / katana_showroom_snapshot variant IDs.
 *
 * Idempotent (IF NOT EXISTS / ON CONFLICT DO NOTHING). Zero drops.
 * Usage: npx dotenv -e .env.local -- tsx scripts/ops/apply-katana-matcher-and-addons-migration.ts
 */
import { loadEnvConfig } from "@next/env";
import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";

loadEnvConfig(process.cwd());

const PILLOW_EQUIVALENT_PROBES: Record<string, string[]> = {
  "FIN-SQB-MIS-17X17": ["FIN-SQB-MIS-17X17", "FIN-CAB-MIS-17X17", "FIN-BRV-MIS-17"],
  "FIN-SQB-MIS-23X23": ["FIN-SQB-MIS-23X23", "FIN-CAB-MIS-23X23", "FIN-BRV-MIS-23"],
  // Small vs Large lumbar are separate add-ons — do not collapse 12×24 into 12×22.
  "FIN-LMB-MIS-12X22": ["FIN-LMB-MIS-12X22"],
  "FIN-LMB-MIS-12X24": ["FIN-LMB-MIS-12X24", "FIN-CAB-MIS-12X24", "FIN-BRV-MIS-12X24"],
  "FIN-ESY-MIS-DKT-SIDEARM": ["FIN-ESY-MIS-DKT-SIDEARM"],
};

async function main(): Promise<void> {
  const url = process.env.POSTGRES_URL;
  if (!url) throw new Error("POSTGRES_URL is not set");
  const sqlPath = path.resolve(
    process.cwd(),
    "src/server/db/migrations/0066_katana_explicit_match_and_storefront_addons.sql",
  );
  const body = fs.readFileSync(sqlPath, "utf8");
  const sql = postgres(url, { prepare: false, max: 1 });
  try {
    await sql.unsafe(body);
    console.log("OK applied 0066_katana_explicit_match_and_storefront_addons.sql");

    // Auto-link Day-1 pillow add-ons to existing sku_mappings / katana_showroom_snapshot variant IDs
    const addons = await sql<{ addon_sku: string; katana_variant_id: number | null }[]>`
      SELECT addon_sku, katana_variant_id
      FROM ecommerce_storefront_addons
      ORDER BY sort_order ASC
    `;
    for (const addon of addons) {
      if (addon.katana_variant_id != null) continue;
      const probes = PILLOW_EQUIVALENT_PROBES[addon.addon_sku] ?? [addon.addon_sku];
      const mapHits = await sql<{
        global_sku: string;
        original_name: string;
        katana_variant_id: number | null;
        katana_matched_sku: string | null;
        katana_matched_name: string | null;
      }[]>`
        SELECT global_sku, original_name, katana_variant_id, katana_matched_sku, katana_matched_name
        FROM sku_mappings
        WHERE global_sku = ANY(${probes}) AND katana_variant_id IS NOT NULL
      `;
      const byProbe = new Map(mapHits.map((r) => [r.global_sku.toUpperCase(), r]));
      let hit = probes.map((p) => byProbe.get(p.toUpperCase())).find(Boolean) ?? null;

      if (!hit) {
        const snapHits = await sql<{
          variant_id: number;
          sku: string;
          name: string;
        }[]>`
          SELECT variant_id, sku, name
          FROM katana_showroom_snapshot
          WHERE sku = ANY(${probes})
          LIMIT 5
        `;
        const bySnap = new Map(snapHits.map((r) => [r.sku.toUpperCase(), r]));
        const snap = probes.map((p) => bySnap.get(p.toUpperCase())).find(Boolean);
        if (snap) {
          await sql`
            UPDATE ecommerce_storefront_addons
            SET
              katana_variant_id = ${snap.variant_id},
              katana_matched_sku = ${snap.sku},
              katana_matched_name = ${snap.name},
              updated_at = now()
            WHERE addon_sku = ${addon.addon_sku} AND katana_variant_id IS NULL
          `;
          console.log(`Linked ${addon.addon_sku} -> snapshot ${snap.sku} (variant ${snap.variant_id})`);
        }
      } else {
        await sql`
          UPDATE ecommerce_storefront_addons
          SET
            katana_variant_id = ${hit.katana_variant_id},
            katana_matched_sku = ${hit.katana_matched_sku ?? hit.global_sku},
            katana_matched_name = ${hit.katana_matched_name ?? hit.original_name},
            updated_at = now()
          WHERE addon_sku = ${addon.addon_sku} AND katana_variant_id IS NULL
        `;
        console.log(
          `Linked ${addon.addon_sku} -> sku_mappings ${hit.katana_matched_sku ?? hit.global_sku} (variant ${hit.katana_variant_id})`,
        );
      }
    }

    const summary = await sql<{ addon_sku: string; display_name: string; price_delta: string; katana_variant_id: string | null; katana_matched_sku: string | null }[]>`
      SELECT addon_sku, display_name, price_delta, katana_variant_id, katana_matched_sku
      FROM ecommerce_storefront_addons
      ORDER BY sort_order ASC
    `;
    console.log("Storefront Add-Ons seeded:", summary.length);
    for (const row of summary) {
      console.log(`  - ${row.addon_sku} ($${row.price_delta}) -> variant=${row.katana_variant_id ?? "null"} sku=${row.katana_matched_sku ?? "null"}`);
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
