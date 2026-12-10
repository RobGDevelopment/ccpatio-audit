import { NextResponse } from "next/server";
import { authenticateAssetStudioRequest } from "@/server/assets/asset-studio-auth";
import { assertSafeRemoteImageUrl } from "@/server/assets/ssrf-guard";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BYTES = 25 * 1024 * 1024;
const MAX_REDIRECTS = 3;

function bad(status: number, error: string) {
  return NextResponse.json({ ok: false, error }, { status });
}

/**
 * POST /api/assets/fetch-remote-image
 * Body: { url: string, token? }
 *
 * Server-side fetch for CORS-blocked CDN / Woo / Hub Storage image URLs so the
 * staged picker can load existing images for tune/crop without a false
 * "Network error during upload".
 *
 * SSRF hard lock: HTTPS hostname allowlist + post-DNS private/metadata IP deny
 * + redirect: 'error' (manual re-validation of every hop).
 */
export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return bad(400, "JSON object body required");
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return bad(400, "Invalid JSON body");
  }

  const auth = await authenticateAssetStudioRequest(request, {
    bodyToken: typeof body.token === "string" ? body.token : null,
  });
  if (!auth.ok) return bad(auth.status, auth.reason);

  const urlRaw = typeof body.url === "string" ? body.url.trim() : "";
  if (!urlRaw) return bad(400, "url is required");

  let currentUrl = urlRaw;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const guarded = await assertSafeRemoteImageUrl(currentUrl);
    if (!guarded.ok) return bad(guarded.status, guarded.error);

    try {
      const res = await fetch(guarded.url.toString(), {
        method: "GET",
        redirect: "manual",
        headers: {
          Accept: "image/*,*/*;q=0.8",
          "User-Agent": "CCPatio-Hub-PhotoPicker/1.0",
        },
        signal: AbortSignal.timeout(25_000),
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location) return bad(502, "Redirect without Location header");
        if (hop === MAX_REDIRECTS) {
          return bad(400, "Too many redirects while fetching remote image");
        }
        currentUrl = new URL(location, guarded.url).toString();
        continue;
      }

      if (!res.ok) {
        return bad(502, `Remote image fetch failed (HTTP ${res.status})`);
      }
      const contentType = (res.headers.get("content-type") || "image/jpeg")
        .split(";")[0]!
        .trim();
      if (
        contentType &&
        !contentType.startsWith("image/") &&
        !contentType.includes("octet-stream")
      ) {
        return bad(415, `Remote URL did not return an image (got ${contentType})`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.byteLength) return bad(502, "Remote image was empty");
      if (buf.byteLength > MAX_BYTES) {
        return bad(413, `Remote image exceeds ${MAX_BYTES} byte limit`);
      }
      const b64 = buf.toString("base64");
      return NextResponse.json({
        ok: true,
        contentType: contentType.startsWith("image/") ? contentType : "image/jpeg",
        byteSize: buf.byteLength,
        base64: b64,
        url: guarded.url.toString(),
      });
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : "Remote fetch failed";
      return bad(502, `Could not load existing image: ${msg}`);
    }
  }

  return bad(400, "Too many redirects while fetching remote image");
}
