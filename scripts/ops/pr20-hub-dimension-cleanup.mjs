/**
 * PR #20 Hub Postgres cleanup (transactional):
 * 1) Strip " inch marks from finished_goods_catalog length/depth/height
 * 2) Fix FIN-BRV-DYB-84X72 dims 84×78×27 → 84×72×27
 * 3) Set FIN-BRV-DYB-84X84-RND launch_phase='later'
 *
 * Always awaits sql.end(). ZERO Woo writes.
 */
import postgres from "postgres";
import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });

const url = process.env.POSTGRES_URL || process.env.DATABASE_URL;
if (!url) {
  console.error("Missing POSTGRES_URL");
  process.exit(1);
}

function stripInchMarks(raw) {
  if (raw == null) return { next: raw, changed: false };
  const s = String(raw);
  const next = s.replaceAll('"', "").trim();
  return { next, changed: next !== s };
}

const sql = postgres(url, {
  max: 1,
  prepare: false,
  idle_timeout: 5,
  connect_timeout: 20,
});

try {
  await sql.begin(async (tx) => {
    const beforeQuotes = await tx`
      SELECT global_sku, length, depth, height
      FROM finished_goods_catalog
      WHERE length LIKE ${'%"%'}
         OR depth LIKE ${'%"%'}
         OR height LIKE ${'%"%'}
      ORDER BY global_sku
    `;

    let strippedCells = 0;
    let strippedRows = 0;
    const strippedSkus = [];
    for (const row of beforeQuotes) {
      const L = stripInchMarks(row.length);
      const D = stripInchMarks(row.depth);
      const H = stripInchMarks(row.height);
      if (!L.changed && !D.changed && !H.changed) continue;
      strippedRows += 1;
      if (L.changed) strippedCells += 1;
      if (D.changed) strippedCells += 1;
      if (H.changed) strippedCells += 1;
      strippedSkus.push(row.global_sku);
      await tx`
        UPDATE finished_goods_catalog
        SET
          length = ${L.next},
          depth = ${D.next},
          height = ${H.next},
          updated_at = NOW()
        WHERE global_sku = ${row.global_sku}
      `;
    }

    const daybedBefore = await tx`
      SELECT global_sku, length, depth, height, overall_width_in, overall_depth_in, overall_height_in
      FROM finished_goods_catalog
      WHERE global_sku IN ('FIN-BRV-DYB-84X72', 'FIN-BRV-DYB-84X78', 'FIN-BRV-DYB-84X84-RND', 'FIN-BRV-DYB-84X84')
      ORDER BY global_sku
    `;

    const daybedUpdate = await tx`
      UPDATE finished_goods_catalog
      SET
        length = '84',
        depth = '72',
        height = '27',
        overall_width_in = 84,
        overall_depth_in = 72,
        overall_height_in = 27,
        updated_at = NOW()
      WHERE global_sku = 'FIN-BRV-DYB-84X72'
      RETURNING global_sku, length, depth, height, overall_width_in, overall_depth_in, overall_height_in
    `;

    const rndBefore = await tx`
      SELECT global_sku, launch_phase, archived_at, product_name
      FROM ecommerce_listings
      WHERE global_sku = 'FIN-BRV-DYB-84X84-RND'
    `;

    const rndUpdate = await tx`
      UPDATE ecommerce_listings
      SET
        launch_phase = 'later',
        updated_at = NOW()
      WHERE global_sku = 'FIN-BRV-DYB-84X84-RND'
      RETURNING global_sku, launch_phase, archived_at, product_name
    `;

    // Ensure is_active column exists (migration 0084 also adds it); set twin inactive.
    await tx`
      ALTER TABLE ecommerce_listings
      ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true
    `;
    const rndInactive = await tx`
      UPDATE ecommerce_listings
      SET is_active = false, launch_phase = 'later', updated_at = NOW()
      WHERE global_sku = 'FIN-BRV-DYB-84X84-RND'
      RETURNING global_sku, is_active, launch_phase
    `;

    const afterQuotes = await tx`
      SELECT count(*)::int AS c
      FROM finished_goods_catalog
      WHERE length LIKE ${'%"%'}
         OR depth LIKE ${'%"%'}
         OR height LIKE ${'%"%'}
    `;

    const phase1Quoted = await tx`
      SELECT count(*)::int AS c
      FROM finished_goods_catalog fgc
      JOIN ecommerce_listings el ON el.global_sku = fgc.global_sku
      WHERE el.launch_phase = 'phase_1'
        AND el.archived_at IS NULL
        AND COALESCE(el.is_active, true) = true
        AND (
          fgc.length LIKE ${'%"%'}
          OR fgc.depth LIKE ${'%"%'}
          OR fgc.height LIKE ${'%"%'}
        )
    `;

    const targets = await tx`
      SELECT el.global_sku, el.launch_phase, el.is_active, el.archived_at IS NOT NULL AS is_archived,
             el.product_name, fgc.length, fgc.depth, fgc.height
      FROM ecommerce_listings el
      LEFT JOIN finished_goods_catalog fgc ON fgc.global_sku = el.global_sku
      WHERE el.global_sku IN (
        'FIN-BRV-DYB-84X72','FIN-BRV-DYB-84X78','FIN-BRV-DYB-84X84-RND','FIN-BRV-DYB-84X84',
        'FIN-TJM-MIS-LAYLO-4R','FIN-TJM-MIS-LAYLO-NR'
      )
      ORDER BY el.global_sku
    `;

    console.log(
      JSON.stringify(
        {
          quoteRowsBefore: beforeQuotes.length,
          strippedRows,
          strippedCells,
          strippedSkus,
          quoteRowsAfter: afterQuotes[0]?.c ?? null,
          phase1StillQuoted: phase1Quoted[0]?.c ?? null,
          daybedBefore,
          daybedUpdate,
          rndBefore,
          rndUpdate,
          rndInactive,
          targets,
        },
        null,
        2,
      ),
    );
  });
} finally {
  await sql.end({ timeout: 5 });
}
