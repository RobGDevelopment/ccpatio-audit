/**
 * Public customer PDF link: `/docs/specs/<slug>` (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md ADR-4.2).
 *
 * Streams the bytes of a published customer document from storage through this route: no
 * redirect, no `Location` header, no raw storage URL in any header or body. Supports `HEAD` and
 * single `Range` requests (200 / 206 / 416 passthrough). Unknown, invalid or draft slugs, and a
 * database where 0097 is still pending, all answer a plain 404.
 */
import {
  buildDocStreamResponse,
  docsEgressBlocked,
  PUBLIC_SPEC_CACHE_CONTROL,
  resolveDocObjectFetcher,
  resolvePublishedSpecBySlug,
  sanitizeIfRangeHeader,
  sanitizeRangeHeader,
} from "@/server/docs/unified-docs-service";
import { isValidCustomerSpecSlug } from "@/server/ecommerce/customer-documents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function plain(status: number, text: string): Response {
  return new Response(text, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

async function serve(request: Request, params: Promise<{ slug: string }>, method: "GET" | "HEAD"): Promise<Response> {
  const { slug: rawSlug } = await params;
  let slug = "";
  try {
    slug = decodeURIComponent(String(rawSlug ?? "")).trim().toLowerCase();
  } catch {
    return plain(404, "Not found");
  }
  if (!isValidCustomerSpecSlug(slug)) return plain(404, "Not found");

  let doc;
  try {
    doc = await resolvePublishedSpecBySlug(slug);
  } catch {
    return plain(503, "This document is not available right now. Please try again in a minute.");
  }
  if (!doc) return plain(404, "Not found");

  if (docsEgressBlocked()) {
    return plain(503, "This document is not available right now. Please try again in a minute.");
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
    if (upstream.status === 404 || upstream.status === 400) return plain(404, "Not found");
    const response = buildDocStreamResponse(upstream, {
      method,
      filename: doc.filename,
      cacheControl: PUBLIC_SPEC_CACHE_CONTROL,
    });
    return response ?? plain(502, "This document is not available right now. Please try again in a minute.");
  } catch {
    return plain(502, "This document is not available right now. Please try again in a minute.");
  }
}

export async function GET(request: Request, context: { params: Promise<{ slug: string }> }): Promise<Response> {
  return serve(request, context.params, "GET");
}

export async function HEAD(request: Request, context: { params: Promise<{ slug: string }> }): Promise<Response> {
  return serve(request, context.params, "HEAD");
}
