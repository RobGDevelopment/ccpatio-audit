/**
 * Private staff PDF viewer for the `/m` Docs Center: streams a customer document (draft or live)
 * or a product PDF asset. Staff session + `docs` tool required; partners 403 first. Bytes are
 * streamed with `Cache-Control: private, no-store`; no redirect, no storage URL.
 */
import { M_COPY } from "@/lib/m/m-copy";
import {
  buildDocStreamResponse,
  docsEgressBlocked,
  PRIVATE_DOC_CACHE_CONTROL,
  resolveDocObjectFetcher,
  resolvePrivateDocument,
  sanitizeIfRangeHeader,
  sanitizeRangeHeader,
} from "@/server/docs/unified-docs-service";
import { mobileAuthErrorResponse, requireMobileStaff } from "@/server/staff/m-route-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Params = Promise<{ docId: string; filename: string }>;

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

async function serve(request: Request, params: Params, method: "GET" | "HEAD"): Promise<Response> {
  const auth = await requireMobileStaff("/api/m/docs/private/[docId]/[filename]", { requiredFeature: "docs" });
  if (!auth.ok) return mobileAuthErrorResponse(auth);

  const { docId } = await params;
  let doc;
  try {
    doc = await resolvePrivateDocument(String(docId ?? ""));
  } catch {
    return jsonResponse({ ok: false, error: "unavailable", message: M_COPY.docsUnavailable }, 503);
  }
  if (!doc) return jsonResponse({ ok: false, error: "not_found", message: M_COPY.docsErrorNotFound }, 404);

  if (docsEgressBlocked()) {
    return jsonResponse({ ok: false, error: "storage_paused", message: M_COPY.docsStoragePaused }, 503);
  }

  try {
    const { fetcher } = resolveDocObjectFetcher();
    const upstream = await fetcher({
      bucket: doc.bucket,
      path: doc.storagePath,
      method,
      range: sanitizeRangeHeader(request.headers.get("range")),
      ifRange: sanitizeIfRangeHeader(request.headers.get("if-range")),
    });
    if (upstream.status === 404 || upstream.status === 400) {
      return jsonResponse({ ok: false, error: "not_found", message: M_COPY.docsErrorNotFound }, 404);
    }
    const response = buildDocStreamResponse(upstream, {
      method,
      filename: doc.filename,
      cacheControl: PRIVATE_DOC_CACHE_CONTROL,
    });
    return response ?? jsonResponse({ ok: false, error: "unavailable", message: M_COPY.docsUnavailable }, 502);
  } catch {
    return jsonResponse({ ok: false, error: "unavailable", message: M_COPY.docsUnavailable }, 502);
  }
}

export async function GET(request: Request, context: { params: Params }): Promise<Response> {
  return serve(request, context.params, "GET");
}

export async function HEAD(request: Request, context: { params: Params }): Promise<Response> {
  return serve(request, context.params, "HEAD");
}
