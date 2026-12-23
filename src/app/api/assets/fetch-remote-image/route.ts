import { NextResponse } from "next/server";
import { authenticateAssetStudioRequest } from "@/server/assets/asset-studio-auth";
import { assertSafeRemoteImageUrl } from "@/server/assets/ssrf-guard";
import { IMAGE_MAX_BYTES } from "@/server/assets/presign-policy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** 50 MiB — same cap as the product-images bucket (Packet F3). */
const MAX_BYTES = IMAGE_MAX_BYTES;
const MAX_REDIRECTS = 3;

function bad(status: number, error: string) {
  return NextResponse.json({ ok: false, error }, { status });
}

/** Raster image types the staged picker can tune/crop; SVG is refused (script-capable). */
function resolveImageContentType(raw: string | null): string | null {
  const type = (raw || "").split(";")[0]!.trim().toLowerCase();
  if (!type || type === "application/octet-stream" || type === "binary/octet-stream") {
    return "image/jpeg";
  }
  if (type === "image/svg+xml") return null;
  return type.startsWith("image/") ? type : null;
}

/**
 * Counts bytes as they stream and errors the body past `limit`, so an upstream that lies
 * about (or omits) Content-Length can never push more than the cap through the Hub.
 */
function byteCapStream(limit: number): TransformStream<Uint8Array, Uint8Array> {
  let seen = 0;
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > limit) {
        controller.error(new Error(`Remote image exceeds ${limit} byte limit`));
        return;
      }
      controller.enqueue(chunk);
    },
    flush(controller) {
      if (seen === 0) controller.error(new Error("Remote image was empty"));
    },
  });
}

/**
 * POST /api/assets/fetch-remote-image
 * Body: { url: string, token? }
 *
 * Server-side fetch for CORS-blocked CDN / Woo / Hub Storage image URLs so the staged picker
 * can load existing images for tune/crop.
 *
 * P0-4: the image is STREAMED back as a binary `Response` (Content-Type = the image type).
 * The old base64-in-JSON reply buffered ~1.33x the image in memory and tripped the 4.5 MB
 * function response limit (413) on photos above ~3.3 MB. Errors stay JSON `{ ok:false, error }`.
 *
 * SSRF hard lock (every redirect hop re-validated): HTTPS + hostname allowlist + post-DNS
 * private/metadata IP deny, `redirect: "manual"`, 50 MiB cap (Content-Length and streamed).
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

    let res: Response;
    try {
      res = await fetch(guarded.url.toString(), {
        method: "GET",
        redirect: "manual",
        headers: {
          Accept: "image/*,*/*;q=0.8",
          "User-Agent": "CCPatio-Hub-PhotoPicker/1.0",
        },
        signal: AbortSignal.timeout(25_000),
      });
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : "Remote fetch failed";
      return bad(502, `Could not load existing image: ${msg}`);
    }

    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined);
      const location = res.headers.get("location");
      if (!location) return bad(502, "Redirect without Location header");
      if (hop === MAX_REDIRECTS) {
        return bad(400, "Too many redirects while fetching remote image");
      }
      currentUrl = new URL(location, guarded.url).toString();
      continue;
    }

    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => undefined);
      return bad(502, `Remote image fetch failed (HTTP ${res.status})`);
    }

    const contentType = resolveImageContentType(res.headers.get("content-type"));
    if (!contentType) {
      await res.body.cancel().catch(() => undefined);
      return bad(415, "Remote URL did not return a raster image");
    }

    const declared = Number(res.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > MAX_BYTES) {
      await res.body.cancel().catch(() => undefined);
      return bad(413, `Remote image exceeds ${MAX_BYTES} byte limit`);
    }

    const headers = new Headers({
      "Content-Type": contentType,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "attachment",
      "X-Remote-Image-Url": encodeURI(guarded.url.toString()),
    });
    // No Content-Length passthrough: fetch() decodes Content-Encoding, so the upstream length
    // may not match the bytes sent. The response streams chunked; the cap is enforced above.
    return new Response(res.body.pipeThrough(byteCapStream(MAX_BYTES)), {
      status: 200,
      headers,
    });
  }

  return bad(400, "Too many redirects while fetching remote image");
}
