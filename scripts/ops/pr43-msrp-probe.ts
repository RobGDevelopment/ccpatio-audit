/**
 * PR #43 read-only: FIN-OCN-MIN-LOV-60X48 Hub Al MSRP vs Woo variation price.
 * Creds from Hub vendor_credentials only · hostname www.ccpatio.com · 0 writes · sql.end().
 */
import postgres from "postgres";
import {
  loadSentinelWooCredentialsFromHub,
  sentinelWooGetJson,
} from "../../src/server/sentinel/wooReadonly";
import { formatMsrpDeltaLine, moneyDelta } from "../../src/server/sentinel/msrpDiagnostic";
import { classifySharedModelOwnership } from "../../src/server/sentinel/standIns";
import { detectDuplicateWapfPillowGroup } from "../../src/server/sentinel/wapfPillow";
import { probeArchiveGrid } from "../../src/server/sentinel/archiveGrid";
import { sentinelPublicGetHtml } from "../../src/server/sentinel/wooReadonly";

const TARGET_SKU = process.env.PR43_SKU || "FIN-OCN-MIN-LOV-60X48";
const STAND_IN_IDS = new Set([30390, 8598, 27816, 30438, 27813, 30467, 27687]);

function meta(product: { meta_data?: Array<{ key?: string; value?: unknown }> }, key: string) {
  const row = (product.meta_data ?? []).find((m) => m.key === key);
  if (row == null) return null;
  if (typeof row.value === "string") return row.value;
  return row.value == null ? null : JSON.stringify(row.value);
}

function parseDims(sku: string | null | undefined) {
  if (!sku) return { l: null as number | null, w: null as number | null };
  const m = sku.toUpperCase().match(/(\d{2,3})\s*[X×]\s*(\d{2,3})/);
  if (!m) return { l: null, w: null };
  return { l: Number(m[1]), w: Number(m[2]) };
}

async function main() {
  const postgresUrl = process.env.POSTGRES_URL ?? "";
  if (!postgresUrl) throw new Error("POSTGRES_URL required");

  const conn = await loadSentinelWooCredentialsFromHub(postgresUrl);
  console.log(`Woo host OK: ${conn.host}`);

  const sql = postgres(postgresUrl, {
    max: 1,
    prepare: false,
    ssl: postgresUrl.includes("localhost") ? false : "require",
    onnotice: () => {},
  });

  try {
    const hubRows = await sql<{
      global_sku: string;
      aluminum_msrp: string | null;
      product_name: string | null;
      woo_product_id: number | null;
    }[]>`
      select e.global_sku,
             e.aluminum_msrp::text as aluminum_msrp,
             e.product_name,
             s.woo_product_id
      from ecommerce_listings e
      left join sku_mappings s on s.global_sku = e.global_sku
      where e.global_sku = ${TARGET_SKU}
      limit 3
    `;
    const hub = hubRows[0];
    const hubMsrp = hub?.aluminum_msrp != null ? Number(hub.aluminum_msrp) : null;

    const search = await sentinelWooGetJson<
      Array<{
        id: number;
        sku?: string;
        type?: string;
        parent_id?: number;
        price?: string;
        regular_price?: string;
        name?: string;
      }>
    >(conn, `/products?sku=${encodeURIComponent(TARGET_SKU)}&_fields=id,sku,type,parent_id,price,regular_price,name`);

    const wooHit = Array.isArray(search.data) ? search.data[0] : null;
    const wooPrice = wooHit
      ? Number(String(wooHit.price ?? wooHit.regular_price ?? "").replace(/[^0-9.-]/g, "")) || null
      : null;
    const delta = moneyDelta(hubMsrp, wooPrice);

    console.log(
      formatMsrpDeltaLine({
        sku: TARGET_SKU,
        hubAluminumMsrp: hubMsrp,
        wooRegularPrice: wooPrice,
        wooPrice,
        deltaUsd: delta,
        variationId: wooHit?.id ?? null,
        parentProductId: wooHit?.parent_id ?? wooHit?.id ?? null,
      }),
    );
    console.log(
      JSON.stringify(
        {
          hub,
          wooHit,
          deltaUsd: delta,
          fixRoute: {
            surface: "pricing",
            editor: "aluminum_msrp_variation_table",
            sku: TARGET_SKU,
          },
        },
        null,
        2,
      ),
    );

    // Full Buy Now parent scan (read-only) for stand-in + WAPF pillow counts
    const parents: Array<{
      id: number;
      name?: string;
      sku?: string;
      meta_data?: Array<{ key?: string; value?: unknown }>;
    }> = [];
    let page = 1;
    for (;;) {
      const { data, status, headers } = await sentinelWooGetJson<typeof parents>(
        conn,
        `/products?category=626&status=publish&per_page=100&page=${page}&_fields=id,name,sku,meta_data`,
      );
      if (status >= 400) throw new Error(`products GET ${status}`);
      const batch = Array.isArray(data) ? data : [];
      parents.push(...batch);
      const totalPages = Number(headers.get("x-wp-totalpages") || "1");
      if (page >= totalPages || batch.length === 0) break;
      page += 1;
    }

    const modelOwners = new Map<string, number[]>();
    for (const p of parents) {
      const modelUrl = meta(p, "_w3d_model_url");
      if (!modelUrl) continue;
      const list = modelOwners.get(modelUrl) ?? [];
      list.push(p.id);
      modelOwners.set(modelUrl, list);
    }

    const borrowerIds = new Set<number>();
    for (const id of STAND_IN_IDS) borrowerIds.add(id);

    for (const [url, ids] of modelOwners) {
      const unique = [...new Set(ids)];
      if (unique.length < 2) continue;
      const peers = unique.map((id) => {
        const p = parents.find((x) => x.id === id)!;
        const dims = parseDims(p.sku);
        return {
          wooProductId: id,
          familySku: p.sku ?? null,
          familyTitle: p.name ?? p.sku ?? String(id),
          catalogLIn: dims.l,
          catalogWIn: dims.w,
          catalogHIn: null as number | null,
        };
      });
      for (const v of classifySharedModelOwnership({ modelUrl: url, peers })) {
        if (v.role !== "owner_pass") borrowerIds.add(v.wooProductId);
      }
    }

    const ghostWapf: Array<{ id: number; name?: string; sku?: string }> = [];
    for (const p of parents) {
      const hit = detectDuplicateWapfPillowGroup({
        addonsJson: meta(p, "_ccpatio_addons_json"),
        wapfFieldgroup:
          meta(p, "_wapf_fieldgroup") ??
          meta(p, "wapf_fieldgroup") ??
          meta(p, "_wapf_fieldgroups"),
      });
      if (hit.hit) ghostWapf.push({ id: p.id, name: p.name, sku: p.sku });
    }

    const archive = await probeArchiveGrid({
      getHtml: (path) => sentinelPublicGetHtml(path),
    });

    console.log(
      JSON.stringify(
        {
          buyNowParents: parents.length,
          standInBorrowerCount: borrowerIds.size,
          standInBorrowerIds: [...borrowerIds].sort((a, b) => a - b),
          ghostWapfPillowCount: ghostWapf.length,
          ghostWapfPillowSkus: ghostWapf,
          archiveOk: archive.ok,
          archiveFound: archive.found,
          archiveIssues: archive.issues,
          wooWrites: 0,
        },
        null,
        2,
      ),
    );
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
