import { NextResponse } from "next/server";
import { embedKeyIsValid, getGhlEmbedSecret } from "@/lib/embed-auth";
import { requestStaffOtp } from "@/server/staff/staff-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

function readEmbedKey(request: Request, body: Record<string, unknown>): string | null {
  const header =
    request.headers.get("x-ccpatio-embed-key")?.trim() ||
    request.headers.get("x-ccpatio-embed-auth")?.trim() ||
    "";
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
      { ok: false, error: "Embed key required for staff OTP." },
      { status: 401 },
    );
  }

  const email = typeof body.email === "string" ? body.email : "";
  const preferredChannel =
    body.preferredChannel === "SMS" || body.channel === "SMS" ? "SMS" : "Email";

  const result = await requestStaffOtp({ email, preferredChannel });
  if (!result.ok) {
    const status = result.code === "not_on_roster" ? 404 : 400;
    return NextResponse.json(result, { status });
  }
  return NextResponse.json(result);
}
