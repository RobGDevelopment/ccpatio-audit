import { NextResponse } from "next/server";
import { authenticateAssetStudioRequest } from "@/server/assets/asset-studio-auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BYTES = 25 * 1024 * 1024;
const ALLOWED_HOST_HINT =
  /supabase\.co|ccpatio|woocommerce|wp-content|cdn\.|cloudfront|imgix|shopify|katana/i;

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

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(urlRaw);
  } catch {
    return bad(400, "url must be an absolute http(s) URL");
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return bad(400, "Only http(s) image URLs are allowed");
  }
  if (/\.(glb|gltf|usdz)(\?|$)/i.test(parsedUrl.pathname)) {
    return bad(400, "Mesh URLs are not images");
  }

  try {
    const res = await fetch(parsedUrl.toString(), {
      method: "GET",
      redirect: "follow",
      headers: {
        Accept: "image/*,*/*;q=0.8",
        "User-Agent": "CCPatio-Hub-PhotoPicker/1.0",
      },
      signal: AbortSignal.timeout(25_000),
    });
    if (!res.ok) {
      return bad(
        502,
        `Remote image fetch failed (HTTP ${res.status})${
          ALLOWED_HOST_HINT.test(parsedUrl.host) ? "" : " — host may block server fetch"
        }`,
      );
    }
    const contentType = (res.headers.get("content-type") || "image/jpeg").split(";")[0]!.trim();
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
      url: parsedUrl.toString(),
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : "Remote fetch failed";
    return bad(502, `Could not load existing image: ${msg}`);
  }
}
