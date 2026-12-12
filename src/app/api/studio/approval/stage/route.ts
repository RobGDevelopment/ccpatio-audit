/**
 * PR #47 — Stage approve / flag CAD fix.
 * Writes Hub Postgres only. ZERO WooCommerce / live .obj mutations.
 */
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ecommerce_listings } from "@/server/db/schema";
import { stageApproveCandidate } from "@/server/cad/approvalStudio";
import { writePortalAuditEntry } from "@/server/ecommerce/portal-audit-log";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      sku?: string;
      action?: "approve_staged" | "flag_cad_fix";
      note?: string;
      actorEmail?: string;
      isStandIn?: boolean;
      catalogLwh?: [number, number, number];
      measuredLwh?: [number, number, number] | null;
      gateAOk?: boolean;
      productUrl?: string;
    };
    const sku = String(body.sku ?? "").trim().toUpperCase();
    if (!sku) {
      return NextResponse.json({ ok: false, error: "sku_required" }, { status: 400 });
    }
    const action = body.action ?? "approve_staged";
    const db = getDb();
    const rows = await db
      .select({
        id: ecommerce_listings.id,
        glb: ecommerce_listings.v2_candidate_glb_url,
        status: ecommerce_listings.v2_candidate_status,
        gateA: ecommerce_listings.v2_gate_a_report_json,
        productUrl: ecommerce_listings.product_url,
      })
      .from(ecommerce_listings)
      .where(eq(ecommerce_listings.woo_sku, sku))
      .limit(1);
    const row = rows[0];
    if (!row) {
      return NextResponse.json(
        { ok: false, error: "listing_not_found", wooWrites: 0 },
        { status: 404 },
      );
    }

    const actorEmail = body.actorEmail ?? "hub-staff@ccpatio.com";

    if (action === "flag_cad_fix") {
      await db
        .update(ecommerce_listings)
        .set({ v2_candidate_status: "flagged_cad_fix" })
        .where(eq(ecommerce_listings.id, row.id));
      try {
        await writePortalAuditEntry({
          actor: { email: actorEmail, label: actorEmail },
          actionType: "v2_candidate_flag_cad_fix",
          entityType: "ecommerce_listing",
          entityId: row.id,
          entitySku: sku,
          summary: `Flagged CAD fix for ${sku}: ${body.note ?? ""}`.trim(),
          beforeState: { status: row.status },
          afterState: { status: "flagged_cad_fix", note: body.note ?? "" },
          undoable: true,
        });
      } catch {
        /* audit soft */
      }
      return NextResponse.json({
        ok: true,
        status: "flagged_cad_fix",
        wooWrites: 0,
        liveObjOverwrites: 0,
      });
    }

    const staged = stageApproveCandidate({
      hasCandidate: Boolean(row.glb),
      isStandIn: Boolean(body.isStandIn),
      catalogLwh: body.catalogLwh ?? [0, 0, 0],
      measuredLwh: body.measuredLwh ?? null,
      gateAOk:
        body.gateAOk ?? (row.gateA as { ok?: boolean } | null)?.ok !== false,
      productUrl:
        body.productUrl ||
        row.productUrl ||
        `https://www.ccpatio.com/?sku=${encodeURIComponent(sku)}`,
    });
    if (!staged.ok) {
      return NextResponse.json({ ...staged, wooWrites: 0 }, { status: 409 });
    }

    await db
      .update(ecommerce_listings)
      .set({ v2_candidate_status: "approved_staged" })
      .where(eq(ecommerce_listings.id, row.id));

    try {
      await writePortalAuditEntry({
        actor: { email: actorEmail, label: actorEmail },
        actionType: "v2_candidate_approved_staged",
        entityType: "ecommerce_listing",
        entityId: row.id,
        entitySku: sku,
        summary: `Approved staged ${sku} (0 Woo writes; PR #48 cutover pending)`,
        beforeState: { status: row.status },
        afterState: {
          status: "approved_staged",
          previewQrUrl: staged.previewQrUrl,
          wooWrites: 0,
        },
        undoable: true,
      });
    } catch {
      /* audit soft */
    }

    return NextResponse.json({
      ok: true,
      status: "approved_staged",
      previewQrUrl: staged.previewQrUrl,
      wooWrites: 0,
      liveObjOverwrites: 0,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        wooWrites: 0,
      },
      { status: 500 },
    );
  }
}
