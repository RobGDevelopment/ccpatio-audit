/**
 * PR #47 — Approval Studio candidate queue (read-only Hub Postgres).
 * ZERO Woo writes.
 *
 * Phase 0 P0.2: staff-only read (the GHL embed principal is allowed; partners 403).
 * A DB failure is a real 500: no fabricated canary rows, never ok:true on error.
 */
import { NextResponse } from "next/server";
import { and, isNotNull, isNull, or, eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ecommerce_listings } from "@/server/db/schema";
import {
  buildCc3dPreviewUrl,
  dimensionDeltaIn,
  gateCStatusFromReport,
  readGateADims,
  type ApprovalCandidateView,
} from "@/server/cad/approvalStudio";
import { STAND_IN_3D_ENTRIES } from "@/server/sentinel/standIns";
import {
  authorizeStudioStaffRequest,
  studioAuthFailureResponse,
} from "@/server/studio/studio-staff-auth";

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

export async function GET(req: Request) {
  const auth = await authorizeStudioStaffRequest(req, { requireNamedIdentity: false });
  if (!auth.ok) return studioAuthFailureResponse(auth);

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
      // Real dims from the stored Gate A report (camelCase TS or snake_case Python writer).
      const dims = readGateADims(r.gateA);
      const haveDims = dims.targetLwh !== null && dims.measuredLwh !== null;
      bySku.set(sku, {
        sku,
        wooProductId: prior?.wooProductId ?? null,
        familyName: String(r.productName ?? prior?.familyName ?? sku),
        status: String(r.status ?? prior?.status ?? "none"),
        isStandIn: prior?.isStandIn ?? false,
        catalogLwh: dims.targetLwh ?? prior?.catalogLwh ?? [0, 0, 0],
        measuredLwh: haveDims ? dims.measuredLwh : (prior?.measuredLwh ?? null),
        deltaIn: haveDims
          ? dimensionDeltaIn(dims.targetLwh!, dims.measuredLwh!)
          : (prior?.deltaIn ?? null),
        // Unknown stays unknown: a candidate_ready status is NOT a Gate A pass.
        gateAOk: typeof gateA.ok === "boolean" ? gateA.ok : (prior?.gateAOk ?? null),
        gateBOk: typeof gateB.ok === "boolean" ? gateB.ok : (prior?.gateBOk ?? null),
        gateCStatus: gateCStatusFromReport(r.gateC),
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
    console.error(
      "[approval-queue] Hub query failed",
      err instanceof Error ? err.message : String(err),
    );
    return NextResponse.json(
      { ok: false, error: "approval_queue_unavailable", wooWrites: 0 },
      { status: 500 },
    );
  }
}
