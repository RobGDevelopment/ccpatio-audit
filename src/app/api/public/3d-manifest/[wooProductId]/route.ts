/**
 * Public CORS manifest for storefront ?cc3d_preview=v2 boot.
 * Read-only — never mutates Woo or Hub rows.
 *
 * Phase 0 P0.4: the v2 candidate is served ONLY after staff approval
 * (approved_staged / approved). Otherwise the live legacy glb/usdz/poster trio is
 * served. A candidate GLB is never paired with the legacy USDZ: approved v2 rows
 * return usdzUrl null until a paired v2 USDZ exists.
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

const CORS_NO_STORE = { ...CORS, "Cache-Control": "no-store" };

const APPROVED_V2_STATUSES = new Set(["approved_staged", "approved"]);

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
      { status: 503, headers: CORS_NO_STORE },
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
      model_3d_poster_url: string | null;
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
        e.model_3d_usdz_url,
        e.model_3d_poster_url
      FROM ecommerce_listings e
      LEFT JOIN sku_mappings s ON s.global_sku = e.global_sku
      WHERE s.woo_product_id::text = ${String(id)}
        AND e.archived_at IS NULL
      ORDER BY
        CASE WHEN e.v2_candidate_status IN ('approved_staged','approved')
              AND e.v2_candidate_glb_url IS NOT NULL THEN 0 ELSE 1 END,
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
    const approvedV2 =
      APPROVED_V2_STATUSES.has(row.v2_candidate_status ?? "") &&
      Boolean(row.v2_candidate_glb_url);

    return NextResponse.json(
      {
        ok: true,
        wooProductId: id,
        sku: row.woo_sku,
        name: row.product_name,
        engine,
        candidateStatus: row.v2_candidate_status,
        source: approvedV2 ? "v2_approved" : "legacy",
        sha8: approvedV2 ? row.v2_candidate_sha8 : null,
        glbUrl: approvedV2 ? row.v2_candidate_glb_url : row.model_3d_glb_url,
        posterUrl: approvedV2 ? row.v2_candidate_poster_webp_url : row.model_3d_poster_url,
        aoKtx2Url: approvedV2 ? row.v2_candidate_ao_ktx2_url : null,
        usdzUrl: approvedV2 ? null : row.model_3d_usdz_url,
        build: "1.8.12-pbr3d-zero-trust",
      },
      { headers: CORS },
    );
  } catch (err) {
    console.error(
      "[3d-manifest] query failed",
      err instanceof Error ? err.message : String(err),
    );
    return NextResponse.json(
      { ok: false, error: "manifest_unavailable", wooProductId: id },
      { status: 503, headers: CORS_NO_STORE },
    );
  } finally {
    await sql.end({ timeout: 5 });
  }
}
