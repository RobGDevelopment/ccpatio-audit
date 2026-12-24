/**
 * Phase 6 public feed dispatcher (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §6.3).
 *
 * GET only:
 *   /api/feeds/google-merchant.xml   Google Merchant (RSS 2.0)
 *   /api/feeds/llms.txt              short Markdown summary for AI assistants
 *   /api/feeds/llms-full.txt         full Markdown product list
 *   /api/feeds/jsonld/{wooProductId} structured data for one product family
 * Anything else is a 404. Every body comes from the allow-listed public catalog view and says
 * "CC Patio" only. `ALL_EO_MODE=live` sends a shared-cache header; any other value sends `no-store`
 * plus `X-Robots-Tag: noindex`, so a CDN never keeps a preview. When the catalog cannot be read the
 * answer is a non-cacheable 503 (nothing is published fail-open). No external calls, no writes.
 */
import {
  buildJsonLdForWooProduct,
  buildLlmsFullTxt,
  buildLlmsTxt,
  buildMerchantXml,
  loadPublicCatalog,
} from "@/server/seo/public-catalog-feeds";
import { allEoMode, serializeJsonLd } from "@/server/seo/all-eo-entity-graph";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LIVE_CACHE = "public, s-maxage=3600, stale-while-revalidate=86400";

function headersFor(contentType: string): Headers {
  const headers = new Headers({ "content-type": contentType, "x-content-type-options": "nosniff" });
  if (allEoMode() === "live") {
    headers.set("cache-control", LIVE_CACHE);
  } else {
    headers.set("cache-control", "no-store");
    headers.set("x-robots-tag", "noindex");
  }
  return headers;
}

function plain(status: number, body: string, extra?: Record<string, string>): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...extra },
  });
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ feed: string[] }> },
): Promise<Response> {
  const { feed } = await context.params;
  const segments = Array.isArray(feed) ? feed : [];
  const [first, second] = segments;

  const isJsonLd = segments.length === 2 && first === "jsonld" && /^[0-9]{1,10}$/.test(second ?? "");
  const isFile =
    segments.length === 1 && (first === "google-merchant.xml" || first === "llms.txt" || first === "llms-full.txt");
  if (!isJsonLd && !isFile) return plain(404, "Not found");

  const catalog = await loadPublicCatalog();
  if (catalog.status !== "ok") {
    return plain(503, "This feed is temporarily unavailable.", { "retry-after": "300" });
  }

  if (isJsonLd) {
    const graph = buildJsonLdForWooProduct(catalog.items, Number(second));
    if (!graph) return plain(404, "Not found");
    return new Response(serializeJsonLd(graph), {
      status: 200,
      headers: headersFor("application/ld+json; charset=utf-8"),
    });
  }
  if (first === "google-merchant.xml") {
    return new Response(buildMerchantXml(catalog.items), {
      status: 200,
      headers: headersFor("application/xml; charset=utf-8"),
    });
  }
  const body = first === "llms.txt" ? buildLlmsTxt(catalog.items) : buildLlmsFullTxt(catalog.items);
  return new Response(body, { status: 200, headers: headersFor("text/markdown; charset=utf-8") });
}
