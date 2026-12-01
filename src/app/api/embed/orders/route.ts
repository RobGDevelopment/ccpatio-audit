/**
 * Read-only Live Orders lookup for the GHL `/embed/orders` iframe.
 * Auth: same embed cookie / session token pattern as showroom inventory.
 * Phase E: attaches per-order ledger pipeline status (Woo / Hub / Katana / QBO).
 */
import { NextResponse } from "next/server";
import { authorizeEmbedRequest } from "@/server/showroom/embed-route-auth";
import { parseLiveOrdersUrlFilters } from "@/server/ecommerce/live-orders-lookup";
import { lookupLiveOrders } from "@/server/ecommerce/live-orders-query";
import { loadOrderLedgerPipelineStatuses } from "@/app/embed/admin/master-catalog/actions";
import type { OrderLedgerPipelineView } from "@/app/embed/orders/OrderLedgerStatusStrip";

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
    const wooIds = [
      ...new Set(
        [
          ...result.orders.map((o) => o.wooOrderId),
          result.selected?.wooOrderId,
        ].filter((id): id is string => Boolean(id)),
      ),
    ];
    let pipelines: Record<string, OrderLedgerPipelineView> = {};
    if (wooIds.length > 0) {
      const enriched = await loadOrderLedgerPipelineStatuses(wooIds, {
        embedQuery: url.search,
        alreadyAuthorized: true,
      });
      if (enriched.ok) pipelines = enriched.byOrderId;
    }
    return NextResponse.json({
      ...result,
      pipelines,
      selectedPipeline: result.selected
        ? (pipelines[result.selected.wooOrderId] ?? null)
        : null,
    });
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Could not load live orders.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
