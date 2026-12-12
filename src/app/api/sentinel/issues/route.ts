import { NextResponse } from "next/server";
import { embedKeyIsValid, getGhlEmbedSecret } from "@/lib/embed-auth";
import { authorizeEcommerceOperatorRequest } from "@/server/ecommerce/portal-route-auth";
import { resolveStaffSessionFromRequest } from "@/server/staff/staff-auth";
import {
  isSentinelCheckCode,
  type SentinelCheckCode,
} from "@/server/sentinel/checkCodes";
import { listOpenSentinelIssues } from "@/server/sentinel/tier1Scanner";
import { listOpenFamilyComments } from "@/server/sentinel/comments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const secret = getGhlEmbedSecret();
  const url = new URL(request.url);
  const key =
    request.headers.get("x-ccpatio-embed-key")?.trim() ||
    url.searchParams.get("key") ||
    "";
  const staff = await resolveStaffSessionFromRequest(request);
  const operator = await authorizeEcommerceOperatorRequest(request);
  if (!embedKeyIsValid(key, secret) && !staff && !operator.ok) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const wooRaw = url.searchParams.get("wooProductId");
  const wooProductId = wooRaw ? Number(wooRaw) : null;
  const codesRaw = url.searchParams.get("codes");
  const checkCodes = codesRaw
    ? codesRaw
        .split(",")
        .map((c) => c.trim())
        .filter(isSentinelCheckCode)
    : null;

  const issues = await listOpenSentinelIssues({
    wooProductId: Number.isFinite(wooProductId as number) ? wooProductId : null,
    checkCodes: checkCodes as SentinelCheckCode[] | null,
  });
  const comments = await listOpenFamilyComments({
    wooProductId: Number.isFinite(wooProductId as number) ? wooProductId : null,
  });

  const byCode: Record<string, number> = {};
  for (const issue of issues) {
    byCode[issue.check_code] = (byCode[issue.check_code] ?? 0) + 1;
  }

  return NextResponse.json({
    ok: true,
    issues,
    comments,
    counts: {
      all: issues.length,
      notes: comments.length,
      byCode,
    },
  });
}
