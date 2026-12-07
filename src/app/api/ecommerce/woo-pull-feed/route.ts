/**
 * GET /api/ecommerce/woo-pull-feed
 * Authenticated SSOT catalog pull for WordPress 1-click importer + partner tools.
 * Auth: X-CCPatio-Shipping-Secret OR Partner Token (?token= / X-CCPatio-Partner-Token).
 *
 * Query:
 * - includeUncertified=true → include non-Mia products (default: Mia-approved only)
 * - offset / limit → paginate families[] (default limit omitted = all; WP v1.7.8 uses limit=6)
 */
import { NextResponse } from "next/server";
import { loadPartnerPortalPolicy } from "@/server/ecommerce/partner-portal-access";
import { buildWooPullFeedBundle } from "@/server/ecommerce/woo-pull-feed";
import {
  resolveWooShippingQuoteSecret,
  shippingSecretMatches,
} from "@/server/shipping/woo-checkout-quote";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Vercel Pro function limit — keep cold paginated batches well under this. */
export const maxDuration = 60;

function partnerTokenMatches(provided: string | null | undefined): boolean {
  const expected = (process.env.PRIMEVIEW_HANDOFF_TOKEN ?? "").trim();
  if (!expected || !provided) return false;
  return shippingSecretMatches(provided, expected);
}

async function authorizePull(request: Request): Promise<boolean> {
  const secretHeader = request.headers.get("x-ccpatio-shipping-secret");
  const shipSecret = resolveWooShippingQuoteSecret().secret;
  if (shipSecret && shippingSecretMatches(secretHeader, shipSecret)) return true;

  const url = new URL(request.url);
  const token =
    request.headers.get("x-ccpatio-partner-token") ||
    url.searchParams.get("token") ||
    "";
  if (!partnerTokenMatches(token)) return false;
  const policy = await loadPartnerPortalPolicy();
  return policy.enabled;
}

export async function GET(request: Request) {
  if (!(await authorizePull(request))) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const startedAt = Date.now();
  try {
    const url = new URL(request.url);
    const includeUncertified =
      url.searchParams.get("includeUncertified") === "true" ||
      url.searchParams.get("includeUncertified") === "1";
    const offsetRaw = url.searchParams.get("offset");
    const limitRaw = url.searchParams.get("limit");
    const offset = offsetRaw != null && offsetRaw !== "" ? Number(offsetRaw) : 0;
    const limit =
      limitRaw != null && limitRaw !== "" ? Number(limitRaw) : null;
    const bundle = await buildWooPullFeedBundle({
      includeUncertified,
      offset: Number.isFinite(offset) ? offset : 0,
      limit: limit != null && Number.isFinite(limit) ? limit : null,
    });
    const elapsedMs = Date.now() - startedAt;
    return NextResponse.json(
      { ok: true, ...bundle },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
          "X-CCPatio-Pull-Feed-Ms": String(elapsedMs),
        },
      },
    );
  } catch (e) {
    return NextResponse.json(
      {
        ok: false,
        error: e instanceof Error ? e.message : "pull_feed_failed",
      },
      {
        status: 500,
        headers: {
          "Cache-Control": "no-store",
          "X-CCPatio-Pull-Feed-Ms": String(Date.now() - startedAt),
        },
      },
    );
  }
}
