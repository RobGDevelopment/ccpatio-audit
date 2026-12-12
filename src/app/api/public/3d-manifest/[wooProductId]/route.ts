/**
 * Public CORS manifest for storefront ?cc3d_preview=v2 boot.
 * Read-only — never mutates Woo or Hub rows.
 */
import { NextResponse } from "next/server";
import postgres from "postgres";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ wooProductId: string }> },
) {
  const { wooProductId } = await ctx.params;
  const id = Number(wooProductId);
  if (!Number.isFinite(id) || id <= 0) {
    return NextResponse.json(
      { ok: false, error: "invalid_woo_product_id" },
      { status: 400, headers: CORS },
    );
  }

  const url = process.env.POSTGRES_URL ?? process.env.DATABASE_URL;
  if (!url) {
    return NextResponse.json(
      { ok: false, error: "db_unavailable" },
      { status: 503, headers: CORS },
    );
  }

  const sql = postgres(url, {
    max: 1,
    prepare: false,
    ssl: url.includes("localhost") ? false : "require",
  });

  try {
    const rows = await sql<{
      woo_sku: string | null;
      product_name: string | null;
      viewer_3d_engine: string | null;
      v2_candidate_status: string | null;
      v2_candidate_glb_url: string | null;
      v2_candidate_poster_webp_url: string | null;
      v2_candidate_ao_ktx2_url: string | null;
      v2_candidate_sha8: string | null;
      model_3d_glb_url: string | null;
      model_3d_usdz_url: string | null;
    }[]>`
      SELECT
        e.woo_sku,
        e.product_name,
        e.viewer_3d_engine,
        e.v2_candidate_status,
        e.v2_candidate_glb_url,
        e.v2_candidate_poster_webp_url,
        e.v2_candidate_ao_ktx2_url,
        e.v2_candidate_sha8,
        e.model_3d_glb_url,
        e.model_3d_usdz_url
      FROM ecommerce_listings e
      LEFT JOIN sku_mappings s ON s.global_sku = e.global_sku
      WHERE s.woo_product_id::text = ${String(id)}
        AND e.archived_at IS NULL
      ORDER BY
        CASE WHEN e.v2_candidate_status IN ('candidate_ready','approved_staged') THEN 0 ELSE 1 END,
        e.updated_at DESC NULLS LAST
      LIMIT 1
    `;

    const row = rows[0];
    if (!row) {
      return NextResponse.json(
        { ok: false, error: "not_found", wooProductId: id },
        { status: 404, headers: CORS },
      );
    }

    const engine =
      row.viewer_3d_engine === "hub_glb_v2" ? "hub_glb_v2" : "legacy_obj";

    return NextResponse.json(
      {
        ok: true,
        wooProductId: id,
        sku: row.woo_sku,
        name: row.product_name,
        engine,
        candidateStatus: row.v2_candidate_status,
        sha8: row.v2_candidate_sha8,
        glbUrl: row.v2_candidate_glb_url ?? row.model_3d_glb_url,
        posterUrl: row.v2_candidate_poster_webp_url,
        aoKtx2Url: row.v2_candidate_ao_ktx2_url,
        usdzUrl: row.model_3d_usdz_url,
        build: "1.8.12-pbr3d-zero-trust",
      },
      { headers: CORS },
    );
  } finally {
    await sql.end({ timeout: 5 });
  }
}
