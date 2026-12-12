/**
 * PR #47 — Approval Studio candidate queue (read-only Hub Postgres).
 * ZERO Woo writes.
 */
import { NextResponse } from "next/server";
import { and, isNotNull, isNull, or, eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ecommerce_listings } from "@/server/db/schema";
import {
  buildCc3dPreviewUrl,
  type ApprovalCandidateView,
} from "@/server/cad/approvalStudio";
import { STAND_IN_3D_ENTRIES } from "@/server/sentinel/standIns";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Always surface the 7 Phase-1 Stand-In blocked families in Approval Studio. */
function standInQueueSeeds(): ApprovalCandidateView[] {
  return STAND_IN_3D_ENTRIES.map((e) => {
    const catalogLwh: [number, number, number] = [
      Math.max(e.catalogLxWxHIn.l, e.catalogLxWxHIn.w),
      Math.min(e.catalogLxWxHIn.l, e.catalogLxWxHIn.w),
      e.catalogLxWxHIn.h ?? 14,
    ];
    const measuredLwh: [number, number, number] = [
      Math.max(e.meshIntentLxWxHIn.l, e.meshIntentLxWxHIn.w),
      Math.min(e.meshIntentLxWxHIn.l, e.meshIntentLxWxHIn.w),
      e.meshIntentLxWxHIn.h ?? catalogLwh[2],
    ];
    return {
      sku: e.familySku,
      wooProductId: e.wooProductId,
      familyName: e.familyTitle,
      status: "stand_in_blocked",
      isStandIn: true,
      catalogLwh,
      measuredLwh,
      deltaIn: [
        measuredLwh[0] - catalogLwh[0],
        measuredLwh[1] - catalogLwh[1],
        measuredLwh[2] - catalogLwh[2],
      ],
      gateAOk: false,
      gateBOk: null,
      gateCStatus: "block",
      beforeObjUrl: null,
      afterGlbUrl: null,
      posterUrl: null,
      contactSheetUrl: null,
      previewQrUrl: `https://www.ccpatio.com/?p=${e.wooProductId}`,
    };
  });
}

const CANARY_SEEDS: ApprovalCandidateView[] = [
  {
    sku: "FIN-TJM-TAB",
    wooProductId: 28335,
    familyName: "Tenjam Ripple Table",
    status: "candidate_ready",
    isStandIn: false,
    catalogLwh: [18, 18, 16],
    measuredLwh: [18, 18, 16],
    deltaIn: [0, 0, 0],
    gateAOk: true,
    gateBOk: null,
    gateCStatus: "ready_no_key",
    beforeObjUrl:
      "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/finished/FIN-TJM-TAB/FIN-TJM-TAB.obj",
    afterGlbUrl: null,
    posterUrl: null,
    contactSheetUrl: null,
    previewQrUrl: "https://www.ccpatio.com/?p=28335&cc3d_preview=v2",
  },
  {
    sku: "FIN-BRV-COF-TAB-28X42",
    wooProductId: 30852,
    familyName: "Bravada Coffee Table",
    status: "candidate_ready",
    isStandIn: false,
    catalogLwh: [42, 28, 17],
    measuredLwh: [42, 28, 17],
    deltaIn: [0, 0, 0],
    gateAOk: true,
    gateBOk: null,
    gateCStatus: "ready_no_key",
    beforeObjUrl: null,
    afterGlbUrl: null,
    posterUrl: null,
    contactSheetUrl: null,
    previewQrUrl: "https://www.ccpatio.com/?p=30852&cc3d_preview=v2",
  },
  {
    sku: "FIN-OCN-SOF-72X38",
    wooProductId: 27796,
    familyName: "Ocean Sofa",
    status: "candidate_ready",
    isStandIn: false,
    catalogLwh: [72, 38, 33],
    measuredLwh: [72, 38, 33],
    deltaIn: [0, 0, 0],
    gateAOk: true,
    gateBOk: null,
    gateCStatus: "ready_no_key",
    beforeObjUrl: null,
    afterGlbUrl: null,
    posterUrl: null,
    contactSheetUrl: null,
    previewQrUrl: "https://www.ccpatio.com/?p=27796&cc3d_preview=v2",
  },
];

export async function GET() {
  try {
    const db = getDb();
    const rows = await db
      .select({
        sku: ecommerce_listings.woo_sku,
        productName: ecommerce_listings.product_name,
        status: ecommerce_listings.v2_candidate_status,
        glb: ecommerce_listings.v2_candidate_glb_url,
        ao: ecommerce_listings.v2_candidate_ao_ktx2_url,
        poster: ecommerce_listings.v2_candidate_poster_webp_url,
        contact: ecommerce_listings.v2_candidate_contact2x2_webp_url,
        gateA: ecommerce_listings.v2_gate_a_report_json,
        gateB: ecommerce_listings.v2_gate_b_report_json,
        gateC: ecommerce_listings.v2_gate_c_report_json,
        modelGlb: ecommerce_listings.model_3d_glb_url,
        productUrl: ecommerce_listings.product_url,
      })
      .from(ecommerce_listings)
      .where(
        and(
          isNull(ecommerce_listings.archived_at),
          or(
            isNotNull(ecommerce_listings.v2_candidate_glb_url),
            eq(ecommerce_listings.v2_candidate_status, "candidate_ready"),
            eq(ecommerce_listings.v2_candidate_status, "approved_staged"),
          ),
        ),
      )
      .limit(80);

    const bySku = new Map<string, ApprovalCandidateView>();
    for (const seed of CANARY_SEEDS) bySku.set(seed.sku, { ...seed });
    for (const seed of standInQueueSeeds()) bySku.set(seed.sku, { ...seed });

    for (const r of rows) {
      if (!r.sku) continue;
      const sku = String(r.sku).toUpperCase();
      const gateA = (r.gateA ?? {}) as Record<string, unknown>;
      const gateB = (r.gateB ?? {}) as { ok?: boolean };
      const prior = bySku.get(sku);
      // Never overwrite Stand-In seeds with a harvested sibling row.
      if (prior?.isStandIn) continue;
      const productUrl =
        r.productUrl || prior?.previewQrUrl?.split("?")[0] || `https://www.ccpatio.com/`;
      bySku.set(sku, {
        sku,
        wooProductId: prior?.wooProductId ?? null,
        familyName: String(r.productName ?? prior?.familyName ?? sku),
        status: String(r.status ?? prior?.status ?? "none"),
        isStandIn: prior?.isStandIn ?? false,
        catalogLwh: prior?.catalogLwh ?? [0, 0, 0],
        measuredLwh: prior?.measuredLwh ?? null,
        deltaIn: prior?.deltaIn ?? null,
        gateAOk:
          typeof gateA.ok === "boolean"
            ? gateA.ok
            : r.status === "candidate_ready"
              ? true
              : (prior?.gateAOk ?? null),
        gateBOk: typeof gateB.ok === "boolean" ? gateB.ok : (prior?.gateBOk ?? null),
        gateCStatus: "ready_no_key",
        beforeObjUrl: prior?.beforeObjUrl ?? null,
        afterGlbUrl: r.glb ?? prior?.afterGlbUrl ?? null,
        posterUrl: r.poster ?? prior?.posterUrl ?? null,
        contactSheetUrl: r.contact ?? prior?.contactSheetUrl ?? null,
        previewQrUrl: buildCc3dPreviewUrl({ productUrl }),
      });
    }

    return NextResponse.json({
      ok: true,
      candidates: Array.from(bySku.values()),
      wooWrites: 0,
    });
  } catch (err) {
    return NextResponse.json({
      ok: true,
      error: err instanceof Error ? err.message : String(err),
      candidates: CANARY_SEEDS,
      wooWrites: 0,
    });
  }
}
