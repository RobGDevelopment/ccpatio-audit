import { LiveOrdersPortal } from "@/app/embed/orders/LiveOrdersPortal";
import {
  readActorFromSearchRecord,
  readContactIdFromSearchRecord,
  readOpportunityIdFromSearchRecord,
} from "@/lib/embed-actor-params";
import { getPimSession } from "@/lib/pim-audit";
import { parseLiveOrdersUrlFilters } from "@/server/ecommerce/live-orders-lookup";
import { lookupLiveOrders } from "@/server/ecommerce/live-orders-query";
import { loadOrderLedgerPipelineStatuses } from "@/app/embed/admin/master-catalog/actions";
import type { OrderLedgerPipelineView } from "@/app/embed/orders/OrderLedgerStatusStrip";

export const dynamic = "force-dynamic";

/**
 * GoHighLevel custom menu / deep link:
 * /embed/orders?embedKey=<GHL_EMBED_SECRET>&ghlUserId={{user.id}}&ghlUserEmail={{user.email}}
 *   &contactId={{contact.id}}&opportunityId={{opportunity.id}}&wooOrderId=12345
 *
 * Auth mirrors `/embed/order-desk` (GHL embed key / session cookie — not master-catalog executive allowlist).
 */
export default async function EmbedLiveOrdersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getPimSession();
  if (!session) {
    return (
      <main className="flex min-h-screen flex-1 items-center justify-center bg-[#FAFAFA] px-6">
        <p
          role="alert"
          data-testid="live-orders-unauthorized"
          className="max-w-md rounded-2xl border border-rose-200 bg-rose-50 px-5 py-4 text-sm font-medium text-rose-700"
        >
          This embed link is missing a valid access key.
        </p>
      </main>
    );
  }

  const params = await searchParams;
  const actor = readActorFromSearchRecord(params);
  const filters = parseLiveOrdersUrlFilters(params);

  // Prefer explicit URL filters; also accept actor-params helpers for contact/opportunity.
  if (!filters.contactId) {
    filters.contactId = readContactIdFromSearchRecord(params) ?? null;
  }
  if (!filters.opportunityId) {
    filters.opportunityId = readOpportunityIdFromSearchRecord(params) ?? null;
  }

  let initialOrders: Awaited<ReturnType<typeof lookupLiveOrders>>["orders"] = [];
  let initialSelected: Awaited<ReturnType<typeof lookupLiveOrders>>["selected"] = null;
  let initialPipelines: Record<string, OrderLedgerPipelineView> = {};
  let loadError: string | null = null;
  try {
    const result = await lookupLiveOrders(filters);
    initialOrders = result.orders;
    initialSelected = result.selected;
    const wooIds = [
      ...new Set(
        [
          ...result.orders.map((o) => o.wooOrderId),
          result.selected?.wooOrderId,
        ].filter((id): id is string => Boolean(id)),
      ),
    ];
    if (wooIds.length > 0) {
      const qs = new URLSearchParams();
      if (actor.ghlUserId) qs.set("ghlUserId", actor.ghlUserId);
      if (actor.ghlUserEmail) qs.set("ghlUserEmail", actor.ghlUserEmail);
      const enriched = await loadOrderLedgerPipelineStatuses(wooIds, {
        embedQuery: qs.toString(),
        alreadyAuthorized: true,
      });
      if (enriched.ok) initialPipelines = enriched.byOrderId;
    }
  } catch (error: unknown) {
    loadError = error instanceof Error ? error.message : "Could not load live orders.";
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-[#FAFAFA] text-slate-900">
      <LiveOrdersPortal
        initialOrders={initialOrders}
        initialSelected={initialSelected}
        initialPipelines={initialPipelines}
        initialFilters={filters}
        loadError={loadError}
        ghlUserId={actor.ghlUserId}
        ghlUserEmail={actor.ghlUserEmail}
      />
    </div>
  );
}
