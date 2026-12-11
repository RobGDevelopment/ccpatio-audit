/**
 * PR #26 — Read-only forensics: cluster model_3d_glb_url + Bravada Armless Sofa.
 * ZERO Woo writes. Always sql.end().
 */
import postgres from "postgres";
import dotenv from "dotenv";
import crypto from "node:crypto";

dotenv.config({ path: ".env.local" });

const url = process.env.POSTGRES_URL || process.env.POSTGRES_URL_TX;
if (!url) {
  console.error("Missing POSTGRES_URL");
  process.exit(1);
}

const sql = postgres(url, { max: 1, idle_timeout: 5, connect_timeout: 20 });

async function fetchHashMeta(target) {
  if (!target) return null;
  try {
    const res = await fetch(target, { method: "GET", redirect: "follow" });
    if (!res.ok) return { ok: false, status: res.status };
    const buf = Buffer.from(await res.arrayBuffer());
    return {
      ok: true,
      status: res.status,
      bytes: buf.length,
      sha256: crypto.createHash("sha256").update(buf).digest("hex"),
      contentType: res.headers.get("content-type"),
    };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}

async function main() {
  try {
    const total = await sql`SELECT COUNT(*)::int AS n FROM ecommerce_listings`;
    console.log("TOTAL_LISTINGS", total[0].n);

    const brv = await sql`
      SELECT el.id, el.global_sku, el.product_name, el.storefront_display_title,
             el.model_3d_glb_url, el.model_3d_file_size, el.launch_phase, el.is_active,
             el.updated_at, sm.woo_product_id
      FROM ecommerce_listings el
      LEFT JOIN sku_mappings sm ON sm.global_sku = el.global_sku
      WHERE upper(el.global_sku) LIKE 'FIN-BRV-SOF-72X34-ARMLESS%'
         OR upper(el.global_sku) LIKE 'FIN-BRV-%ARMLESS%'
         OR el.product_name ILIKE '%Bravada Armless%'
         OR el.storefront_display_title ILIKE '%Bravada Armless%'
      ORDER BY el.global_sku
      LIMIT 50
    `;
    console.log("=== BRAVADA_ARMLESS ===");
    console.log(JSON.stringify(brv, null, 2));

    const clusters = await sql`
      SELECT model_3d_glb_url AS url, COUNT(*)::int AS n,
             array_agg(global_sku ORDER BY global_sku) AS skus,
             array_agg(DISTINCT model_3d_file_size) AS sizes
      FROM ecommerce_listings
      WHERE model_3d_glb_url IS NOT NULL AND btrim(model_3d_glb_url) <> ''
      GROUP BY model_3d_glb_url
      ORDER BY n DESC
    `;
    console.log("=== GLB_CLUSTERS_COUNT ===", clusters.length);
    for (const c of clusters) {
      console.log(
        JSON.stringify({
          n: c.n,
          url: c.url,
          sizes: c.sizes,
          sampleSkus: c.skus.slice(0, 12),
        }),
      );
    }

    const uniqueUrls = [...new Set(clusters.map((c) => c.url))];
    console.log("=== HASHING_URLS ===", uniqueUrls.length);
    const hashMap = {};
    for (const u of uniqueUrls) {
      const meta = await fetchHashMeta(u);
      hashMap[u] = meta;
      console.log(JSON.stringify({ url: u, meta }));
    }

    const byHash = new Map();
    for (const [u, meta] of Object.entries(hashMap)) {
      if (!meta?.ok) continue;
      const key = `${meta.sha256}|${meta.bytes}`;
      const list = byHash.get(key) ?? [];
      list.push(u);
      byHash.set(key, list);
    }
    console.log("=== BY_SHA256 ===");
    for (const [key, urls] of byHash) {
      const [sha, bytes] = key.split("|");
      const rowCount = clusters
        .filter((c) => urls.includes(c.url))
        .reduce((s, c) => s + c.n, 0);
      console.log(
        JSON.stringify({ sha256: sha, bytes: Number(bytes), urls, rowCount }),
      );
    }

    const kebabish = clusters.filter((c) =>
      /kebab|shish|w3d|sample|demo|plugin|placeholder|model-viewer|woocommerce-3d|3d-viewer/i.test(
        String(c.url),
      ),
    );
    console.log("=== KEBABISH_URLS ===", JSON.stringify(kebabish, null, 2));
  } finally {
    await sql.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
