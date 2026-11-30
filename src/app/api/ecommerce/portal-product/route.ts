/**
 * GET /api/ecommerce/portal-product?sku=FIN-…
 * Cookie-independent product detail for GHL cross-origin iframes.
 * Accepts x-ccpatio-embed-token / Authorization Bearer alongside cookies.
 */
import { NextResponse } from "next/server";
import { getPortalProductDetail } from "@/app/embed/admin/master-catalog/actions";
import { authorizeEcommerceOperatorRequest } from "@/server/ecommerce/portal-route-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function authorizePortalApi(request: Request): Promise<boolean> {
  const actor = await authorizeEcommerceOperatorRequest(request);
  return actor.ok;
}

export async function GET(request: Request) {
  if (!(await authorizePortalApi(request))) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const url = new URL(request.url);
  const sku = url.searchParams.get("sku")?.trim() ?? "";
  const listingId = url.searchParams.get("listingId")?.trim() || null;
  if (!sku && !listingId) {
    return NextResponse.json({ ok: false, error: "sku_required" }, { status: 400 });
  }
  const result = await getPortalProductDetail(sku, listingId, {
    alreadyAuthorized: true,
  });
  if (!result.ok) {
    const status = result.error.toLowerCase().includes("unauthorized") ? 401 : 404;
    return NextResponse.json(result, { status });
  }
  return NextResponse.json(result);
}
