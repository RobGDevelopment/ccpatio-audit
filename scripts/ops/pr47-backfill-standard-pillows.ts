/**
 * PR #47 — backfill includes_standard_pillows from live Woo WAPF (READ-ONLY Woo).
 * ZERO Woo writes. Always sql.end().
 */
import postgres from "postgres";
import {
  loadSentinelWooCredentialsFromHub,
  sentinelWooGetJson,
} from "../../src/server/sentinel/wooReadonly";
import { backfillIncludesStandardPillows } from "../../src/server/sentinel/standardPillows";

async function main() {
  const url = process.env.POSTGRES_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("POSTGRES_URL required");
  const sql = postgres(url, { max: 1, prepare: false });
  try {
    const conn = await loadSentinelWooCredentialsFromHub(url);
    if (conn.host !== "www.ccpatio.com") {
      throw new Error(`Refuse Woo host ${conn.host}`);
    }

    const products: Array<{
      id: number;
      sku?: string;
      meta_data?: Array<{ key?: string; value?: unknown }>;
    }> = [];
    let page = 1;
    for (;;) {
      const { data, status, headers } = await sentinelWooGetJson<typeof products>(
        conn,
        `/products?category=626&status=publish&per_page=100&page=${page}&_fields=id,sku,meta_data`,
      );
      if (status >= 400) throw new Error(`Woo GET ${status}`);
      const batch = Array.isArray(data) ? data : [];
      products.push(...batch);
      const totalPages = Number(headers.get("x-wp-totalpages") || "1");
      if (page >= totalPages || batch.length === 0) break;
      page += 1;
    }

    let trueCount = 0;
    let falseCount = 0;
    for (const p of products) {
      const meta = p.meta_data ?? [];
      const wapf =
        meta.find((m) => m.key === "_wapf_fieldgroup")?.value ??
        meta.find((m) => m.key === "wapf_fieldgroup")?.value ??
        meta.find((m) => m.key === "_wapf_fieldgroups")?.value ??
        null;
      const includes = backfillIncludesStandardPillows(wapf);
      if (includes) trueCount += 1;
      else falseCount += 1;

      // Update all child FIN-* listings that map via sku_mappings.woo_product_id
      await sql`
        UPDATE ecommerce_listings el
        SET
          includes_standard_pillows = ${includes},
          standard_pillows_confirmation_status = COALESCE(
            NULLIF(el.standard_pillows_confirmation_status, ''),
            'needs_confirmation'
          ),
          updated_at = now()
        FROM sku_mappings sm
        WHERE sm.global_sku = el.global_sku
          AND sm.woo_product_id = ${String(p.id)}
          AND el.archived_at IS NULL
          AND el.launch_phase = 'phase_1'
      `;
    }

    console.log(
      JSON.stringify({
        ok: true,
        parents: products.length,
        includesTrue: trueCount,
        includesFalse: falseCount,
        wooWrites: 0,
      }),
    );
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
