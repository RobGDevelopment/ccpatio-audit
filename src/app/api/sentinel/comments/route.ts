import { NextResponse } from "next/server";
import { embedKeyIsValid, getGhlEmbedSecret } from "@/lib/embed-auth";
import { authorizeEcommerceOperatorRequest } from "@/server/ecommerce/portal-route-auth";
import { resolveStaffSessionFromRequest } from "@/server/staff/staff-auth";
import {
  addFamilyComment,
  listOpenFamilyComments,
  resolveFamilyComment,
} from "@/server/sentinel/comments";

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
  const comments = await listOpenFamilyComments({
    wooProductId: Number.isFinite(wooProductId as number) ? wooProductId : null,
    familySku: url.searchParams.get("familySku"),
  });
  return NextResponse.json({ ok: true, comments });
}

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
      { ok: false, error: "Staff or Hub session required for notes." },
      { status: 403 },
    );
  }

  const email = staff?.email || (operator.ok ? operator.email : "");
  const name =
    staff?.displayName || (operator.ok ? operator.name || operator.email : "Staff");

  if (body.action === "resolve") {
    const commentId = typeof body.commentId === "string" ? body.commentId : "";
    const result = await resolveFamilyComment({
      commentId,
      resolvedByEmail: email,
      resolvedByName: name,
    });
    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  }

  const result = await addFamilyComment({
    wooProductId:
      typeof body.wooProductId === "number"
        ? body.wooProductId
        : Number(body.wooProductId) || null,
    familySku: typeof body.familySku === "string" ? body.familySku : null,
    authorName: name,
    authorEmail: email,
    body: typeof body.body === "string" ? body.body : "",
  });
  return NextResponse.json(result, { status: result.ok ? 200 : 400 });
}
