import { NextResponse } from "next/server";
import { embedKeyIsValid, getGhlEmbedSecret } from "@/lib/embed-auth";
import { resolvePortalActorLabel } from "@/server/ecommerce/portal-audit-log";
import { authorizeEcommerceOperatorRequest } from "@/server/ecommerce/portal-route-auth";
import { resolveStaffSessionFromRequest } from "@/server/staff/staff-auth";
import {
  undoAcceptSuppression,
  undoBatchAcceptSecondary,
} from "@/server/sentinel/suppressions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const secret = getGhlEmbedSecret();
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  const key =
    request.headers.get("x-ccpatio-embed-key")?.trim() ||
    (typeof body.key === "string" ? body.key : "") ||
    "";

  const staff = await resolveStaffSessionFromRequest(request);
  const operator = await authorizeEcommerceOperatorRequest(request);
  if (!embedKeyIsValid(key, secret) && !staff && !operator.ok) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  if (!staff && !(operator.ok && !operator.email.includes("ghl-embed@"))) {
    return NextResponse.json(
      { ok: false, error: "Staff or Hub session required to undo Accept." },
      { status: 403 },
    );
  }

  const email = staff?.email || (operator.ok ? operator.email : "");
  const label =
    staff?.displayName ||
    (operator.ok ? resolvePortalActorLabel(operator.email, operator.name) : "Staff");

  if (body.mode === "batch_secondary") {
    const batchId = typeof body.batchId === "string" ? body.batchId : "";
    if (!batchId) {
      return NextResponse.json({ ok: false, error: "batchId required" }, { status: 400 });
    }
    const result = await undoBatchAcceptSecondary({
      batchId,
      actorEmail: email,
      actorLabel: label,
    });
    return NextResponse.json(result);
  }

  const suppressionId =
    typeof body.suppressionId === "string" ? body.suppressionId : "";
  if (!suppressionId) {
    return NextResponse.json(
      { ok: false, error: "suppressionId required" },
      { status: 400 },
    );
  }
  const result = await undoAcceptSuppression({
    suppressionId,
    actorEmail: email,
    actorLabel: label,
  });
  return NextResponse.json(result, { status: result.ok ? 200 : 400 });
}
