/**
 * Phase 1: standalone staff e-mail OTP for the Home-Screen app on hub.ccpatio.com.
 *   POST /api/auth/otp/request  { email }        → generic 200 (never reveals roster / limits)
 *   POST /api/auth/otp/verify   { email, code }  → session cookie + 30-day staff token JSON
 *   POST /api/auth/otp/logout                    → clears `ccpatio_m_session`
 * Off (404) unless ENABLE_STANDALONE_EMAIL_OTP=1. Never reads the GHL iframe embed key: every
 * key is derived from PIM_SESSION_SECRET (see staff-auth.ts).
 */
import { NextResponse } from "next/server";
import { HUB_STAFF_ROLE_LABELS, STAFF_TOKEN_HEADER } from "@/server/staff/roles";
import {
  applyStandaloneStaffSessionCookie,
  clearStandaloneStaffSessionCookie,
  padToStandaloneOtpFloor,
  readClientIp,
  requestStandaloneStaffOtp,
  STANDALONE_OTP_GENERIC_MESSAGE,
  verifyStandaloneStaffOtp,
} from "@/server/staff/staff-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const parsed = (await request.json()) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ action: string }> },
) {
  const { action } = await context.params;
  if (action === "logout") {
    const response = NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE });
    clearStandaloneStaffSessionCookie(response);
    return response;
  }
  if (action !== "request" && action !== "verify") {
    return NextResponse.json({ ok: false, error: "Not found." }, { status: 404, headers: NO_STORE });
  }
  const body = await readBody(request);
  const email = typeof body.email === "string" ? body.email : "";
  const ip = readClientIp(request);

  if (action === "request") {
    const startedAtMs = Date.now();
    const { outcome } = await requestStandaloneStaffOtp({ email, ip });
    if (outcome === "disabled") {
      return NextResponse.json({ ok: false, error: "Not found." }, { status: 404, headers: NO_STORE });
    }
    if (outcome === "not_configured") {
      return NextResponse.json(
        { ok: false, error: "Staff sign-in is not configured." },
        { status: 503, headers: NO_STORE },
      );
    }
    // Every roster-dependent outcome shares one body AND one minimum latency.
    await padToStandaloneOtpFloor(startedAtMs);
    return NextResponse.json(
      { ok: true, message: STANDALONE_OTP_GENERIC_MESSAGE },
      { status: 200, headers: NO_STORE },
    );
  }

  const result = await verifyStandaloneStaffOtp({
    email,
    code: typeof body.code === "string" ? body.code : "",
    ip,
  });
  if (!result.ok) {
    return NextResponse.json(
      { ok: false, error: result.error },
      { status: result.status, headers: NO_STORE },
    );
  }
  const response = NextResponse.json(
    {
      ok: true,
      staff: {
        staffId: result.claims.staffId,
        email: result.claims.email,
        displayName: result.claims.displayName,
        role: result.claims.role,
        roleLabel: HUB_STAFF_ROLE_LABELS[result.claims.role],
        exp: result.claims.exp,
      },
      // Same signed 30-day token as the cookie, for clients that cannot keep cookies.
      staffToken: result.cookieValue,
      staffTokenHeader: STAFF_TOKEN_HEADER,
      staffTokenExpiresAt: result.claims.exp,
    },
    { headers: NO_STORE },
  );
  applyStandaloneStaffSessionCookie(response, result.cookieValue);
  return response;
}
