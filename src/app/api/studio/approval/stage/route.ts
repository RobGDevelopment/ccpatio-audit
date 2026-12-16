/**
 * PR #47 — Stage approve / flag CAD fix.
 * Writes Hub Postgres only. ZERO WooCommerce / live .obj mutations.
 *
 * Phase 0 P0.2: staff-only with a NAMED identity (Staff OTP, Supabase, or a named
 * GHL embed token). The actor comes from the session; Gate A / stand-in / dimension
 * inputs come from the Hub row. Body fields other than sku / action / note are ignored.
 */
import { NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ecommerce_listings } from "@/server/db/schema";
import {
  deriveServerStageInputs,
  isStageApprovableStatus,
  stageApproveCandidate,
} from "@/server/cad/approvalStudio";
import { writePortalAuditEntry } from "@/server/ecommerce/portal-audit-log";
import {
  authorizeStudioStaffRequest,
  studioAuthFailureResponse,
} from "@/server/studio/studio-staff-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const NOTE_MAX_CHARS = 500;

type StageAction = "approve_staged" | "flag_cad_fix";

function badRequest(error: string) {
  return NextResponse.json({ ok: false, error, wooWrites: 0 }, { status: 400 });
}

export async function POST(req: Request) {
  const auth = await authorizeStudioStaffRequest(req, { requireNamedIdentity: true });
  if (!auth.ok) return studioAuthFailureResponse(auth);
  const actor = auth.actor;

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return badRequest("invalid_json");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return badRequest("invalid_json");
  }
  const body = raw as { sku?: unknown; action?: unknown; note?: unknown };
  const sku = typeof body.sku === "string" ? body.sku.trim().toUpperCase() : "";
  if (!sku) return badRequest("sku_required");
  const action: StageAction | null =
    body.action === undefined
      ? "approve_staged"
      : body.action === "approve_staged" || body.action === "flag_cad_fix"
        ? body.action
        : null;
  if (!action) return badRequest("invalid_action");
  const note = typeof body.note === "string" ? body.note.trim().slice(0, NOTE_MAX_CHARS) : "";

  try {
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
      .where(and(eq(ecommerce_listings.woo_sku, sku), isNull(ecommerce_listings.archived_at)))
      .limit(1);
    const row = rows[0];
    if (!row) {
      return NextResponse.json(
        { ok: false, error: "listing_not_found", wooWrites: 0 },
        { status: 404 },
      );
    }

    if (action === "flag_cad_fix") {
      await db
        .update(ecommerce_listings)
        .set({ v2_candidate_status: "flagged_cad_fix" })
        .where(eq(ecommerce_listings.id, row.id));
      try {
        await writePortalAuditEntry({
          actor: { email: actor.email, label: actor.label },
          actionType: "v2_candidate_flag_cad_fix",
          entityType: "ecommerce_listing",
          entityId: row.id,
          entitySku: sku,
          summary: `Flagged CAD fix for ${sku}: ${note}`.trim(),
          beforeState: { status: row.status },
          afterState: { status: "flagged_cad_fix", note, actorSource: actor.source },
          undoable: true,
        });
      } catch (err) {
        console.warn("[approval-stage] audit write failed (flag)", sku, err instanceof Error ? err.message : String(err));
      }
      return NextResponse.json({
        ok: true,
        status: "flagged_cad_fix",
        wooWrites: 0,
        liveObjOverwrites: 0,
      });
    }

    if (!isStageApprovableStatus(row.status)) {
      return NextResponse.json(
        {
          ok: false,
          blocked: true,
          reason: "candidate_not_ready",
          candidateStatus: row.status,
          wooWrites: 0,
        },
        { status: 409 },
      );
    }

    const staged = stageApproveCandidate(
      deriveServerStageInputs({
        sku,
        candidateGlbUrl: row.glb,
        gateAReport: row.gateA,
        productUrl: row.productUrl,
      }),
    );
    if (!staged.ok) {
      return NextResponse.json({ ...staged, wooWrites: 0 }, { status: 409 });
    }

    await db
      .update(ecommerce_listings)
      .set({ v2_candidate_status: "approved_staged" })
      .where(eq(ecommerce_listings.id, row.id));

    try {
      await writePortalAuditEntry({
        actor: { email: actor.email, label: actor.label },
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
          actorSource: actor.source,
        },
        undoable: true,
      });
    } catch (err) {
      console.warn("[approval-stage] audit write failed (approve)", sku, err instanceof Error ? err.message : String(err));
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
