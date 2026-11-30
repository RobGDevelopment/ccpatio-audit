/**
 * GET /api/viewer/3d/:sku
 * Public (storefront) payload for the photorealistic 360° PBR + AR viewer.
 * Returns Hub .GLB / .USDZ URLs + material slot bindings. No auth — URLs are
 * already on the public cad-models bucket.
 */
import { NextResponse } from "next/server";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ecommerce_listings } from "@/server/db/schema";
import { HUB_MATERIAL_SLOT_DEFS } from "@/server/ecommerce/woo-3d-asset-pipeline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ sku: string }> };

export async function GET(_request: Request, { params }: Params) {
  const { sku: raw } = await params;
  const sku = (raw ?? "").trim().toUpperCase();
  if (!sku || sku.length > 80) {
    return NextResponse.json({ ok: false, error: "invalid_sku" }, { status: 400 });
  }

  try {
    const db = getDb();
    const [row] = await db
      .select({
        globalSku: ecommerce_listings.global_sku,
        wooSku: ecommerce_listings.woo_sku,
        glbUrl: ecommerce_listings.model_3d_glb_url,
        usdzUrl: ecommerce_listings.model_3d_usdz_url,
        posterUrl: ecommerce_listings.model_3d_poster_url,
        materialSlots: ecommerce_listings.model_3d_material_slots,
        fileSize: ecommerce_listings.model_3d_file_size,
      })
      .from(ecommerce_listings)
      .where(
        and(
          isNull(ecommerce_listings.archived_at),
          or(
            eq(sql`upper(${ecommerce_listings.global_sku})`, sku),
            eq(sql`upper(coalesce(${ecommerce_listings.woo_sku}, ''))`, sku),
          ),
        ),
      )
      .limit(1);

    if (!row) {
      return NextResponse.json({ ok: false, error: "not_found" }, { status: 404 });
    }
    if (!row.glbUrl && !row.usdzUrl) {
      return NextResponse.json(
        { ok: false, error: "no_3d_assets" },
        { status: 404 },
      );
    }

    const rawSlots = Array.isArray(row.materialSlots) ? row.materialSlots : [];
    const slots = HUB_MATERIAL_SLOT_DEFS.map((def) => {
      const hit = rawSlots.find(
        (s) =>
          s &&
          typeof s === "object" &&
          (s as { slot?: string }).slot === def.key,
      ) as { mesh_name?: string | null } | undefined;
      return {
        slot: def.key,
        label: def.label,
        mesh_name: hit?.mesh_name?.trim() || null,
      };
    });

    return NextResponse.json({
      ok: true,
      sku: row.wooSku?.trim() || row.globalSku,
      globalSku: row.globalSku,
      glbUrl: row.glbUrl,
      usdzUrl: row.usdzUrl,
      posterUrl: row.posterUrl,
      fileSize: row.fileSize,
      materialSlots: slots,
      viewerPath: `/viewer/3d/${encodeURIComponent(row.wooSku?.trim() || row.globalSku)}`,
      ar: {
        iosQuickLook: row.usdzUrl,
        androidSceneViewer: row.glbUrl,
      },
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "viewer_lookup_failed",
      },
      { status: 500 },
    );
  }
}
