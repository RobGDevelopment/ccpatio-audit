/**
 * POST /api/ecommerce/woo-sync
 * Authenticated bulk / single WooCommerce catalog sync entrypoint.
 * Supports confirmLiveCatalogPush for storefront catalog writes without
 * flipping ERP DOWNSTREAM_MUTATIONS.
 */
import { NextResponse } from "next/server";
import { syncApprovedToWoo, runPortalStagingPush } from "@/app/embed/admin/master-catalog/actions";
import { getPimSession } from "@/lib/pim-audit";
import {
  extractEmbedTokenFromHeaders,
  getGhlEmbedSecret,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import { shippingSecretMatches } from "@/server/shipping/woo-checkout-quote";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function partnerTokenOk(request: Request): boolean {
  const expected = (process.env.PRIMEVIEW_HANDOFF_TOKEN ?? "").trim();
  if (!expected) return false;
  const url = new URL(request.url);
  const provided =
    request.headers.get("x-ccpatio-partner-token") ||
    url.searchParams.get("token") ||
    "";
  return shippingSecretMatches(provided, expected);
}

async function authorize(request: Request): Promise<boolean> {
  if (await getPimSession()) return true;
  if (partnerTokenOk(request)) return true;
  const secret = getGhlEmbedSecret();
  const token = extractEmbedTokenFromHeaders((n) => request.headers.get(n));
  return Boolean(await verifyEmbedSessionToken(token, secret));
}

export async function POST(request: Request) {
  if (!(await authorize(request))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  let body: {
    skus?: string[];
    confirmLiveCatalogPush?: boolean;
    overwrite_legacy_media?: boolean;
    kind?: string;
    mode?: string;
    sku?: string;
    cursor?: number;
    limit?: number;
  } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  if (body.confirmLiveCatalogPush === true) {
    const kind =
      body.kind === "swatches_scales" || body.kind === "certified_catalog"
        ? body.kind
        : body.sku || (Array.isArray(body.skus) && body.skus.length === 1)
          ? "certified_catalog"
          : "certified_catalog";
    const mode =
      body.mode === "finishes" || body.mode === "sku" || body.mode === "catalog"
        ? body.mode
        : body.sku || (body.skus && body.skus.length === 1)
          ? "sku"
          : "catalog";
    const sku =
      typeof body.sku === "string"
        ? body.sku
        : Array.isArray(body.skus) && body.skus[0]
          ? body.skus[0]
          : null;
    const result = await runPortalStagingPush({
      kind,
      mode,
      sku,
      confirmLiveCatalogPush: true,
      overwrite_legacy_media: body.overwrite_legacy_media !== false,
      preserveWpImages: body.overwrite_legacy_media === false,
      authorizedByApiRoute: true,
      cursor: typeof body.cursor === "number" ? body.cursor : 0,
      limit: typeof body.limit === "number" ? body.limit : 8,
    });
    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  }

  const skus = Array.isArray(body.skus) ? body.skus : [];
  if (skus.length === 0) {
    return NextResponse.json({ error: "skus_required" }, { status: 400 });
  }
  const result = await syncApprovedToWoo(skus);
  return NextResponse.json(result);
}
