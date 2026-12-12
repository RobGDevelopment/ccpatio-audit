import { NextResponse } from "next/server";
import { embedKeyIsValid, getGhlEmbedSecret } from "@/lib/embed-auth";
import { resolveStaffSessionFromRequest } from "@/server/staff/staff-auth";
import { authorizeEcommerceOperatorRequest } from "@/server/ecommerce/portal-route-auth";
import { runTier1Scan } from "@/server/sentinel/tier1Scanner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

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
    new URL(request.url).searchParams.get("key") ||
    "";

  const staff = await resolveStaffSessionFromRequest(request);
  const operator = await authorizeEcommerceOperatorRequest(request);
  const keyOk = embedKeyIsValid(key, secret);

  // Read/scan allowed on shared embed key OR staff/operator session.
  if (!keyOk && !staff && !operator.ok) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const scope = body.scope === "family" ? "family" : "all";
  const wooProductId =
    typeof body.wooProductId === "number"
      ? body.wooProductId
      : typeof body.wooProductId === "string"
        ? Number(body.wooProductId)
        : null;

  if (scope === "family" && (!wooProductId || !Number.isFinite(wooProductId))) {
    return NextResponse.json(
      { ok: false, error: "wooProductId required for family scan" },
      { status: 400 },
    );
  }

  const triggeredBy =
    staff?.email ||
    (operator.ok ? operator.email : null) ||
    "embed";

  try {
    const result = await runTier1Scan({
      scope,
      wooProductId,
      triggeredBy,
      downloadImages: body.downloadImages !== false,
    });
    return NextResponse.json({
      ok: true,
      runId: result.runId,
      summary: result.summary,
      openIssueCount: result.openIssues.length,
      wooWrites: 0,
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
