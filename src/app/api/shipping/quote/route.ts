/**
 * POST /api/shipping/quote
 *
 * Hub LTL palletizer + FedEx Freight (live or deterministic fallback) + Phoenix
 * Factory Will Call for WooCommerce checkout (via ccpatio-hub-shipping bridge) and
 * interactive dry-runs in Partner / GHL portals.
 *
 * v1.6.0+ checkout rates: FedEx LTL Curbside + Will Call — Factory Phoenix (85043) $0
 * only. Scottsdale / Solana Beach showroom pickups are retired from Woo checkout
 * (historical rate IDs still recognized for ASC606 / order history). Factory will-call
 * uses origin ZIP 85043 (tax-exempt shipping line).
 *
 * When live FedEx fails, the JSON includes a non-secret `fallbackReason` (and the
 * LTL rate `meta.fallbackReason`) so operators can tell OAuth (`invalid_client`),
 * account linkage (`NOT.AUTHORIZED.ERROR`), or payload/endpoint issues apart.
 *
 * Catch-all forceFallback + missing/category dims always set `integrity.quoteVerified=false`
 * and mark the LTL rate label/meta as unverified — never silently “live verified.”
 */
import { NextResponse } from "next/server";
import {
  authorizeShippingQuoteRequest,
  buildWooCheckoutQuote,
  defaultLoadDims,
  defaultResolveAliases,
  parseQuoteRequest,
} from "@/server/shipping/woo-checkout-quote";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function isNoCacheFlag(raw: unknown): boolean {
  if (raw === true || raw === 1) return true;
  if (typeof raw === "string") {
    const v = raw.trim().toLowerCase();
    return v === "1" || v === "true";
  }
  return false;
}

export async function POST(request: Request) {
  const auth = await authorizeShippingQuoteRequest(request);
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: "unauthorized" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Body must be valid JSON" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const parsed = parseQuoteRequest(json);
  if (!parsed.ok) {
    return NextResponse.json(
      { ok: false, error: parsed.error },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const url = new URL(request.url);
  const bodyNoCache =
    json && typeof json === "object"
      ? (json as Record<string, unknown>).nocache
      : undefined;
  const nocache =
    isNoCacheFlag(url.searchParams.get("nocache")) || isNoCacheFlag(bodyNoCache);

  const startedAt = Date.now();
  try {
    const quote = await buildWooCheckoutQuote(parsed.data, {
      resolveAliases: defaultResolveAliases,
      loadDims: defaultLoadDims,
      nocache,
    });
    const cacheStatus = nocache ? "BYPASS" : quote.cacheHit ? "HIT" : "MISS";
    return NextResponse.json(quote, {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "X-CCPatio-Quote-Cache": cacheStatus,
        "X-CCPatio-Quote-Ms": String(Date.now() - startedAt),
      },
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        tag: "shipping-quote-failed",
        error: error instanceof Error ? error.message : "unknown",
      }),
    );
    // Last-resort: still never 500 a checkout — return fallback via force path.
    const quote = await buildWooCheckoutQuote(parsed.data, {
      resolveAliases: async (skus) => {
        const m = new Map<string, string>();
        for (const s of skus) m.set(s, s);
        return m;
      },
      loadDims: async () => new Map(),
      forceFallback: true,
      nocache: true,
    });
    return NextResponse.json(quote, {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "X-CCPatio-Quote-Cache": "BYPASS",
        "X-CCPatio-Quote-Ms": String(Date.now() - startedAt),
      },
    });
  }
}
