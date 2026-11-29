/**
 * POST /api/ecommerce/woo-sync
 * Authenticated bulk / single WooCommerce catalog sync entrypoint.
 * Supports confirmLiveCatalogPush for storefront catalog writes without
 * flipping ERP DOWNSTREAM_MUTATIONS.
 */
import { NextResponse } from "next/server";
import { syncApprovedToWoo, runPortalStagingPush } from "@/app/embed/admin/master-catalog/actions";
import { authorizeEcommerceOperatorRequest } from "@/server/ecommerce/portal-route-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function authorize(request: Request): Promise<boolean> {
  const actor = await authorizeEcommerceOperatorRequest(request);
  return actor.ok;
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
