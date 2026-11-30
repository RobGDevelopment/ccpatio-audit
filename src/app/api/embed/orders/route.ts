/**
 * Read-only Live Orders lookup for the GHL `/embed/orders` iframe.
 * Auth: same embed cookie / session token pattern as showroom inventory.
 */
import { NextResponse } from "next/server";
import { authorizeEmbedRequest } from "@/server/showroom/embed-route-auth";
import { parseLiveOrdersUrlFilters } from "@/server/ecommerce/live-orders-lookup";
import { lookupLiveOrders } from "@/server/ecommerce/live-orders-query";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!(await authorizeEmbedRequest(request))) {
    return NextResponse.json(
      { ok: false, error: "Unauthorized embed session." },
      { status: 401 },
    );
  }

  try {
    const url = new URL(request.url);
    const filters = parseLiveOrdersUrlFilters(url.searchParams);
    const result = await lookupLiveOrders(filters);
    return NextResponse.json(result);
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Could not load live orders.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
