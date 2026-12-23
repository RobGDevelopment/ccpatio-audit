import { NextResponse } from "next/server";
import { embedKeyIsValid, getGhlEmbedSecret } from "@/lib/embed-auth";
import {
  applyStaffSessionCookie,
  verifyAdminPasskeyLogin,
  verifyStaffOtp,
} from "@/server/staff/staff-auth";
import { HUB_STAFF_ROLE_LABELS, STAFF_TOKEN_HEADER } from "@/server/staff/roles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function readEmbedKey(request: Request, body: Record<string, unknown>): string | null {
  const header = request.headers.get("x-ccpatio-embed-key")?.trim() || "";
  if (header) return header;
  const url = new URL(request.url);
  const fromQuery =
    url.searchParams.get("key") ||
    url.searchParams.get("access_key") ||
    url.searchParams.get("embedKey");
  if (fromQuery?.trim()) return fromQuery.trim();
  const fromBody = typeof body.key === "string" ? body.key.trim() : "";
  return fromBody || null;
}

export async function POST(request: Request) {
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }

  const secret = getGhlEmbedSecret();
  const key = readEmbedKey(request, body);
  if (!embedKeyIsValid(key, secret)) {
    return NextResponse.json(
      { ok: false, error: "Embed key required for staff verification." },
      { status: 401 },
    );
  }

  const email = typeof body.email === "string" ? body.email : "";
  const mode = body.mode === "admin_passkey" ? "admin_passkey" : "otp";

  const result =
    mode === "admin_passkey"
      ? await verifyAdminPasskeyLogin({
          email,
          passkey: typeof body.passkey === "string" ? body.passkey : "",
        })
      : await verifyStaffOtp({
          email,
          code: typeof body.code === "string" ? body.code : "",
          challengeId:
            typeof body.challengeId === "string" ? body.challengeId : null,
        });

  if (!result.ok) {
    return NextResponse.json(result, { status: 400 });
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
      // P0-7 / P1-22: cookieless iPhone Safari + LeadConnector WebView block the
      // CHIPS cookie, so the same signed staff token is returned for the client
      // to keep (localStorage, expiry-checked) and send as x-ccpatio-staff-token.
      staffToken: result.cookieValue,
      staffTokenHeader: STAFF_TOKEN_HEADER,
      staffTokenExpiresAt: result.claims.exp,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
  applyStaffSessionCookie(response, result.cookieValue);
  return response;
}
