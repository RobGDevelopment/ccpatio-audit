/**
 * GET /api/viewer/3d/:sku
 * Public (storefront) payload for the photorealistic 360° PBR + AR viewer.
 * Returns Hub .GLB / .USDZ URLs + material slot bindings + optional finish PBR maps.
 * No auth — URLs are already on the public cad-models / finishes buckets.
 */
import { NextResponse } from "next/server";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ecommerce_listings } from "@/server/db/schema";
import {
  canonicalizeMaterialSlotKey,
  HUB_MATERIAL_SLOT_DEFS,
} from "@/server/ecommerce/woo-3d-asset-pipeline";
import { resolveViewerFinishPbr } from "@/server/assets/finish-assets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ sku: string }> };

function pickQuery(url: URL, key: string): string | null {
  const v = url.searchParams.get(key);
  return v?.trim() ? v.trim() : null;
}

export async function GET(request: Request, { params }: Params) {
  const { sku: raw } = await params;
  const sku = (raw ?? "").trim().toUpperCase();
  if (!sku || sku.length > 80) {
    return NextResponse.json({ ok: false, error: "invalid_sku" }, { status: 400 });
  }

  try {
    const db = getDb();
    const url = new URL(request.url);
    const wantCandidate =
      url.searchParams.get("version") === "v2_candidate" ||
      url.searchParams.get("candidate") === "1";

    const [row] = await db
      .select({
        globalSku: ecommerce_listings.global_sku,
        wooSku: ecommerce_listings.woo_sku,
        glbUrl: ecommerce_listings.model_3d_glb_url,
        usdzUrl: ecommerce_listings.model_3d_usdz_url,
        posterUrl: ecommerce_listings.model_3d_poster_url,
        materialSlots: ecommerce_listings.model_3d_material_slots,
        fileSize: ecommerce_listings.model_3d_file_size,
        v2Glb: ecommerce_listings.v2_candidate_glb_url,
        v2Ao: ecommerce_listings.v2_candidate_ao_ktx2_url,
        v2Poster: ecommerce_listings.v2_candidate_poster_webp_url,
        v2Status: ecommerce_listings.v2_candidate_status,
        v2Sha8: ecommerce_listings.v2_candidate_sha8,
        viewerEngine: ecommerce_listings.viewer_3d_engine,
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
    const candidateReady =
      wantCandidate &&
      !!row.v2Glb &&
      (row.v2Status === "candidate_ready" || row.v2Status === "approved");
    if (!candidateReady && !row.glbUrl && !row.usdzUrl) {
      return NextResponse.json(
        { ok: false, error: "no_3d_assets", emptyState: true },
        { status: 404 },
      );
    }
    if (wantCandidate && !candidateReady) {
      return NextResponse.json(
        { ok: false, error: "v2_candidate_unavailable", emptyState: true },
        { status: 404 },
      );
    }

    const rawSlots = Array.isArray(row.materialSlots) ? row.materialSlots : [];
    const slots = HUB_MATERIAL_SLOT_DEFS.map((def) => {
      const hit = rawSlots.find((s) => {
        if (!s || typeof s !== "object") return false;
        return canonicalizeMaterialSlotKey((s as { slot?: string }).slot) === def.key;
      }) as { mesh_name?: string | null } | undefined;
      return {
        slot: def.key,
        label: def.label,
        mesh_name: hit?.mesh_name?.trim() || null,
      };
    });

    const frameRaw = pickQuery(url, "frame") ?? pickQuery(url, "powder");
    const fabricRaw = pickQuery(url, "fabric") ?? pickQuery(url, "cushion");
    const dektonRaw = pickQuery(url, "dekton") ?? pickQuery(url, "stone");
    const accentRaw = pickQuery(url, "accent") ?? pickQuery(url, "welt");

    const [frame, fabric, dekton, accent] = await Promise.all([
      resolveViewerFinishPbr(frameRaw),
      resolveViewerFinishPbr(fabricRaw),
      resolveViewerFinishPbr(dektonRaw),
      resolveViewerFinishPbr(accentRaw),
    ]);

    const skuOut = row.wooSku?.trim() || row.globalSku;
    return NextResponse.json({
      ok: true,
      sku: skuOut,
      globalSku: row.globalSku,
      engine: candidateReady ? "hub_glb_v2_candidate" : "legacy",
      glbUrl: candidateReady ? row.v2Glb : row.glbUrl,
      aoMapUrl: candidateReady ? row.v2Ao : null,
      usdzUrl: row.usdzUrl,
      posterUrl: candidateReady ? row.v2Poster || row.posterUrl : row.posterUrl,
      fileSize: row.fileSize,
      v2Candidate: candidateReady
        ? {
            sha8: row.v2Sha8,
            status: row.v2Status,
            glbUrl: row.v2Glb,
            aoKtx2Url: row.v2Ao,
            posterUrl: row.v2Poster,
          }
        : null,
      materialSlots: slots,
      finishPbr: {
        frame_finish: frame,
        cushion_fabric: fabric,
        table_top: dekton,
        accent_accents: accent,
      },
      viewerPath: `/viewer/3d/${encodeURIComponent(skuOut)}${
        candidateReady ? "?version=v2_candidate" : ""
      }`,
      ar: {
        iosQuickLook: row.usdzUrl,
        androidSceneViewer: candidateReady ? row.v2Glb : row.glbUrl,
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
