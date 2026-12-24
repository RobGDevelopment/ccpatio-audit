/**
 * `/m/review` decisions (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §4.2 ADR-4.4).
 *
 * Order: bounded read → staff auth (`review`; partners 403 `partner_isolated` first) → named
 * approver on the DB-verified identity (403 `not_approver`, decide AND undo) → 413 →
 * `REVIEW_DECK_WRITES` readonly (423) → JSON → `decideReviewCard` / `undoReviewBatch`, which check
 * the approver allow-list AGAIN on the verified identity (defense in depth),
 * `assertNoPriceFieldsInDecision` (422), BATCH_ELIGIBLE (422), operator locks and the CAS token (409).
 *
 * `upgradeToVerifiedCatalogApprover` is not needed here: `requireMobileStaff` already re-resolved
 * the roster row (`resolveVerifiedStaffFromRequestContext`), which is exactly what the upgrade would
 * do, so the approver gate runs directly on that verified email. The `review` tool alone never
 * lets anyone decide or undo.
 *
 * This route never calls the website: Hub-applied SEO is a CAS update in the HUB, and every other
 * decision is recorded in the Activity Log for the next supervised push.
 */
import { isPartnerPrincipalForInternalRoutes } from "@/lib/internal-route-guard";
import { M_COPY } from "@/lib/m/m-copy";
import { logStructured } from "@/lib/log/structured";
import {
  decideReviewCard,
  reviewDeckWritesMode,
  undoReviewBatch,
  type DecideErrorCode,
} from "@/server/ecommerce/catalog-review-queue";
import { canApproveCatalogProducts } from "@/server/ecommerce/ecommerce-32-finish-roster";
import { mobileAuthErrorResponse, requireMobileStaff } from "@/server/staff/m-route-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_JSON_BODY_BYTES = 16384;

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

async function readBoundedText(request: Request): Promise<{ text: string; oversized: boolean }> {
  const declared = request.headers.get("content-length");
  const declaredLen = declared !== null && declared.trim() !== "" ? Number(declared) : Number.NaN;
  if (Number.isFinite(declaredLen) && declaredLen > MAX_JSON_BODY_BYTES) {
    return { text: "", oversized: true };
  }
  try {
    const text = await request.text();
    return { text, oversized: Buffer.byteLength(text, "utf8") > MAX_JSON_BODY_BYTES };
  } catch {
    return { text: "", oversized: false };
  }
}

const DECIDE_MESSAGES: Record<DecideErrorCode | "not_owner" | "batch_not_found", string> = {
  not_approver: M_COPY.reviewNotApprover,
  partner_isolated: M_COPY.partnerBlockedBody,
  invalid_request: M_COPY.reviewInvalidRequest,
  price_fields_forbidden: M_COPY.reviewPriceFieldsRefused,
  batch_not_allowed: M_COPY.reviewBatchNotAllowed,
  decision_not_allowed: M_COPY.reviewDecisionNotAllowed,
  card_not_found: M_COPY.reviewCardNotFound,
  cas_conflict: M_COPY.reviewConflict,
  operator_locked: M_COPY.reviewLockedRefused,
  not_owner: M_COPY.reviewUndoFailed,
  batch_not_found: M_COPY.reviewUndoFailed,
};

export async function POST(request: Request): Promise<Response> {
  const { text: rawText, oversized } = await readBoundedText(request);

  const auth = await requireMobileStaff("/api/m/review/decide", { requiredFeature: "review" });
  if (!auth.ok) return mobileAuthErrorResponse(auth);

  // Approver gate on the DB-verified identity, before any size/flag/body handling. Never the
  // principal's cached flag or anything from the request body.
  const verifiedEmail = auth.staff.email;
  if (isPartnerPrincipalForInternalRoutes({ email: verifiedEmail })) {
    return jsonResponse({ ok: false, error: "partner_isolated" }, 403);
  }
  if (!canApproveCatalogProducts({ email: verifiedEmail, role: null, embedSession: false, partnerSession: false })) {
    return jsonResponse({ ok: false, error: "not_approver", message: M_COPY.reviewNotApprover }, 403);
  }

  if (oversized) {
    return jsonResponse({ ok: false, error: "payload_too_large", message: M_COPY.reviewRequestTooLarge }, 413);
  }

  if (reviewDeckWritesMode() !== "on") {
    return jsonResponse({ ok: false, error: "review_readonly", message: M_COPY.reviewWritesPaused }, 423);
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse({ ok: false, error: "invalid_request", message: M_COPY.reviewInvalidRequest }, 422);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ ok: false, error: "invalid_request", message: M_COPY.reviewInvalidRequest }, 422);
  }

  const actor = { staffId: auth.staff.staffId, email: auth.staff.email, displayName: auth.staff.displayName };
  try {
    if (body.action === "undo") {
      const out = await undoReviewBatch(body.batchId, actor);
      if (out.ok) return jsonResponse({ ok: true, undone: out.undone, message: M_COPY.reviewUndone }, 200);
      return jsonResponse({ ok: false, error: out.error, message: DECIDE_MESSAGES[out.error] }, out.status);
    }
    const { action: _ignored, ...decision } = body;
    void _ignored;
    const out = await decideReviewCard(decision, actor);
    if (out.ok) {
      return jsonResponse(
        {
          ok: true,
          batchId: out.batchId,
          recorded: out.recorded,
          applied: out.applied,
          preview: out.preview,
          message: M_COPY.reviewSaved,
        },
        200,
      );
    }
    return jsonResponse(
      {
        ok: false,
        error: out.error,
        message: DECIDE_MESSAGES[out.error],
        ...(out.fresh ? { fresh: out.fresh } : {}),
        ...(out.batchId ? { batchId: out.batchId, recorded: out.recorded ?? 0 } : {}),
      },
      out.status,
    );
  } catch (error) {
    logStructured("error", "m_review_decide_failed", {
      errorName: error instanceof Error ? error.name : "unknown",
    });
    return jsonResponse({ ok: false, error: "review_failed", message: M_COPY.reviewErrorGeneric }, 500);
  }
}
