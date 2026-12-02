"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Search } from "lucide-react";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import { LiveOrdersCockpit } from "@/app/embed/orders/LiveOrdersCockpit";
import {
  OrderLedgerStatusStrip,
  type OrderLedgerPipelineView,
} from "@/app/embed/orders/OrderLedgerStatusStrip";
import { card, eyebrow } from "@/app/showroom/showroom-ui";
import type {
  LiveOrderDetail,
  LiveOrderListItem,
  LiveOrdersUrlFilters,
} from "@/server/ecommerce/live-orders-lookup";

const SEARCH_DEBOUNCE_MS = 220;

type Props = {
  initialOrders: LiveOrderListItem[];
  initialSelected: LiveOrderDetail | null;
  initialPipelines?: Record<string, OrderLedgerPipelineView>;
  initialFilters: LiveOrdersUrlFilters;
  loadError: string | null;
  ghlUserId?: string;
  ghlUserEmail?: string;
};

function stagePillClass(stage: string, needsAttention: boolean): string {
  if (needsAttention) {
    return "bg-amber-100 text-amber-900 ring-1 ring-amber-300";
  }
  switch (stage) {
    case "delivered":
      return "bg-emerald-100 text-emerald-800";
    case "dispatched":
      return "bg-sky-100 text-sky-800";
    case "qc_ready":
      return "bg-violet-100 text-violet-800";
    case "in_production":
      return "bg-orange-100 text-orange-900";
    case "queued_factory":
      return "bg-slate-200 text-slate-800";
    default:
      return "bg-slate-100 text-slate-700";
  }
}

export function LiveOrdersPortal({
  initialOrders,
  initialSelected,
  initialPipelines = {},
  initialFilters,
  loadError,
  ghlUserId,
  ghlUserEmail,
}: Props) {
  const { embedFetch } = useEmbedSession();
  const [query, setQuery] = useState(initialFilters.q ?? "");
  const [orders, setOrders] = useState(initialOrders);
  const [pipelines, setPipelines] = useState(initialPipelines);
  const [selectedId, setSelectedId] = useState<string | null>(
    initialSelected?.id ?? initialOrders[0]?.id ?? null,
  );
  const [selected, setSelected] = useState<LiveOrderDetail | null>(initialSelected);
  const [detailStatus, setDetailStatus] = useState<"idle" | "loading" | "error">("idle");
  const [status, setStatus] = useState<"idle" | "searching" | "error">("idle");
  const [error, setError] = useState<string | null>(loadError);

  const filtersKey = useMemo(
    () =>
      JSON.stringify({
        contactId: initialFilters.contactId,
        wooOrderId: initialFilters.wooOrderId,
        opportunityId: initialFilters.opportunityId,
      }),
    [initialFilters.contactId, initialFilters.opportunityId, initialFilters.wooOrderId],
  );

  const hasActiveLookup = Boolean(
    query.trim() ||
      initialFilters.contactId ||
      initialFilters.wooOrderId ||
      initialFilters.opportunityId,
  );

  const loadDetail = useCallback(
    async (wooOrderId: string) => {
      setDetailStatus("loading");
      try {
        const params = new URLSearchParams({ wooOrderId });
        const res = await embedFetch(`/api/embed/orders?${params.toString()}`, {
          method: "GET",
          credentials: "include",
        });
        const data = (await res.json()) as {
          ok?: boolean;
          error?: string;
          selected?: LiveOrderDetail | null;
          orders?: LiveOrderListItem[];
          pipelines?: Record<string, OrderLedgerPipelineView>;
          selectedPipeline?: OrderLedgerPipelineView | null;
        };
        if (!res.ok || data.ok === false) {
          setDetailStatus("error");
          return;
        }
        if (data.pipelines) {
          setPipelines((prev) => ({ ...prev, ...data.pipelines }));
        }
        if (data.selectedPipeline) {
          setPipelines((prev) => ({
            ...prev,
            [data.selectedPipeline!.wooOrderId]: data.selectedPipeline!,
          }));
        }
        if (data.selected) {
          setSelected(data.selected);
          setSelectedId(data.selected.id);
        } else if (data.orders?.[0]) {
          // List hit without selected projection — keep list row until detail arrives.
          setSelectedId(data.orders[0].id);
        }
        setDetailStatus("idle");
      } catch {
        setDetailStatus("error");
      }
    },
    [embedFetch],
  );

  const runSearch = useCallback(
    async (q: string) => {
      setStatus("searching");
      const params = new URLSearchParams();
      if (initialFilters.contactId) params.set("contactId", initialFilters.contactId);
      if (initialFilters.wooOrderId) params.set("wooOrderId", initialFilters.wooOrderId);
      if (initialFilters.opportunityId) {
        params.set("opportunityId", initialFilters.opportunityId);
      }
      const trimmed = q.trim();
      if (trimmed) params.set("q", trimmed);
      try {
        const res = await embedFetch(`/api/embed/orders?${params.toString()}`, {
          method: "GET",
          credentials: "include",
        });
        const data = (await res.json()) as {
          ok?: boolean;
          error?: string;
          orders?: LiveOrderListItem[];
          selected?: LiveOrderDetail | null;
          pipelines?: Record<string, OrderLedgerPipelineView>;
        };
        if (!res.ok || data.ok === false) {
          setStatus("error");
          setError(data.error ?? "Search failed.");
          return;
        }
        const nextOrders = data.orders ?? [];
        setOrders(nextOrders);
        if (data.pipelines) setPipelines((prev) => ({ ...prev, ...data.pipelines }));
        setError(null);
        setStatus("idle");
        if (data.selected) {
          setSelected(data.selected);
          setSelectedId(data.selected.id);
        } else if (nextOrders.length > 0) {
          const keep = nextOrders.find((o) => o.id === selectedId) ?? nextOrders[0]!;
          setSelectedId(keep.id);
          if (!selected || selected.id !== keep.id) {
            void loadDetail(keep.wooOrderId);
          }
        } else {
          setSelectedId(null);
          setSelected(null);
        }
      } catch {
        setStatus("error");
        setError("Search is not available right now.");
      }
    },
    [
      embedFetch,
      initialFilters.contactId,
      initialFilters.opportunityId,
      initialFilters.wooOrderId,
      loadDetail,
      selected,
      selectedId,
    ],
  );

  useEffect(() => {
    const handle = window.setTimeout(() => {
      const trimmed = query.trim();
      if (trimmed === (initialFilters.q ?? "").trim() && orders === initialOrders) {
        return;
      }
      void runSearch(query);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- debounce on query + filtersKey only
  }, [query, filtersKey]);

  // When SSR left a list selection without detail, hydrate cockpit.
  useEffect(() => {
    if (selected) return;
    const row = orders.find((o) => o.id === selectedId);
    if (row) void loadDetail(row.wooOrderId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot hydrate
  }, []);

  const selectedSummary =
    selected ?? orders.find((o) => o.id === selectedId) ?? null;

  return (
    <div
      data-testid="live-orders-portal"
      data-ghl-user-id={ghlUserId ?? ""}
      data-ghl-user-email={ghlUserEmail ?? ""}
      className="flex min-h-0 flex-1 flex-col"
    >
      <header className="shrink-0 border-b border-slate-200 bg-white px-4 py-4 sm:px-6">
        <p className={eyebrow}>E-Commerce</p>
        <h1 className="mt-0.5 text-xl font-semibold tracking-tight text-slate-900">
          Live Orders
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          Instant search across Woo order #, customer, GHL ids, and Katana MO/SO refs.
        </p>
        <div className="relative mt-4 max-w-xl">
          <Search
            className="pointer-events-none absolute top-3.5 left-3.5 h-4 w-4 text-slate-400"
            aria-hidden="true"
          />
          <input
            type="search"
            data-testid="live-orders-search"
            aria-label="Search live orders"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Woo #, name, email, phone, contact, MO/SO…"
            autoComplete="off"
            className="w-full rounded-xl border border-slate-200 bg-slate-50 py-3 pr-4 pl-10 text-sm text-slate-900 outline-none focus:border-slate-900 focus:bg-white"
          />
        </div>
        {(initialFilters.contactId ||
          initialFilters.wooOrderId ||
          initialFilters.opportunityId) && (
          <p
            data-testid="live-orders-auto-filter"
            className="mt-2 text-xs text-slate-500"
          >
            Filtered by
            {initialFilters.wooOrderId ? ` Woo #${initialFilters.wooOrderId}` : ""}
            {initialFilters.contactId ? ` contact ${initialFilters.contactId}` : ""}
            {initialFilters.opportunityId
              ? ` opportunity ${initialFilters.opportunityId}`
              : ""}
          </p>
        )}
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <aside
          data-testid="live-orders-list"
          className="flex min-h-0 w-full shrink-0 flex-col border-b border-slate-200 lg:w-[22rem] lg:border-r lg:border-b-0"
        >
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {status === "searching" ? (
              <p className="px-2 py-4 text-sm text-slate-500">Searching…</p>
            ) : null}
            {error ? (
              <p
                role="alert"
                data-testid="live-orders-error"
                className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700"
              >
                {error}
              </p>
            ) : null}
            {!error && orders.length === 0 ? (
              <div
                data-testid="live-orders-empty"
                className="space-y-2 px-2 py-6 text-sm text-slate-700"
              >
                <p className="font-semibold text-slate-900">No matching orders</p>
                <p>
                  {hasActiveLookup
                    ? "A search or URL filter is active. Clear the search or remove contact / opportunity filters to broaden results."
                    : "No orders have synced into this view yet. Confirm Woo ingress in Sync & Health, then try again."}
                </p>
              </div>
            ) : null}
            <ul className="space-y-2">
              {orders.map((order) => {
                const active = order.id === selectedId;
                return (
                  <li key={order.id}>
                    <button
                      type="button"
                      data-testid={`live-order-row-${order.wooOrderId}`}
                      onClick={() => {
                        setSelectedId(order.id);
                        void loadDetail(order.wooOrderId);
                      }}
                      className={`${card} w-full px-3 py-3 text-left transition ${
                        active ? "ring-2 ring-slate-900" : "hover:bg-slate-50"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-sm font-semibold text-slate-900">
                            WOO-#{order.wooOrderId}
                          </p>
                          <p className="mt-0.5 text-xs text-slate-500">
                            {order.customerName ?? "Customer"}
                            {order.customerEmailMasked
                              ? ` · ${order.customerEmailMasked}`
                              : ""}
                          </p>
                        </div>
                        {order.needsAttention ? (
                          <span
                            data-testid="list-needs-attention-badge"
                            className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-amber-900 uppercase"
                          >
                            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                            Needs Attention
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${stagePillClass(
                            order.ecommerceStage,
                            order.needsAttention,
                          )}`}
                        >
                          {order.stageLabel}
                        </span>
                        <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-slate-200">
                          {order.fulfillmentLabel}
                        </span>
                        {pipelines[order.wooOrderId]?.sagaStatus ===
                        "SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION" ? (
                          <span
                            data-testid="list-saga-failed-badge"
                            className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-900"
                          >
                            Saga failed
                          </span>
                        ) : null}
                        {pipelines[order.wooOrderId]?.quarantineId != null ? (
                          <span
                            data-testid="list-quarantine-badge"
                            className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-950"
                          >
                            Quarantine
                          </span>
                        ) : null}
                        {pipelines[order.wooOrderId]?.currentStep ===
                        "ledger_staged_for_qbo" ? (
                          <span
                            data-testid="list-ledger-staged-badge"
                            className="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-semibold text-sky-950"
                          >
                            Staged for QBO
                          </span>
                        ) : null}
                        {pipelines[order.wooOrderId]?.isTestOrder ? (
                          <span
                            data-testid="list-test-order-badge"
                            className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold tracking-wide text-rose-950 uppercase"
                          >
                            {pipelines[order.wooOrderId]?.testOrderBadge ??
                              "TEST ORDER — DO NOT BUILD"}
                          </span>
                        ) : null}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </aside>

        <section
          data-testid="live-orders-detail"
          className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6"
        >
          {!selectedSummary ? (
            <div className={`${card} px-6 py-10 text-center text-sm text-slate-500`}>
              Select an order to open the cockpit.
            </div>
          ) : detailStatus === "loading" && !selected ? (
            <div className={`${card} px-6 py-10 text-center text-sm text-slate-500`}>
              Loading cockpit…
            </div>
          ) : selected ? (
            <div className="space-y-4">
              {pipelines[selected.wooOrderId] ? (
                <OrderLedgerStatusStrip pipeline={pipelines[selected.wooOrderId]!} />
              ) : null}
              <LiveOrdersCockpit
                detail={selected}
                pipeline={pipelines[selected.wooOrderId] ?? null}
                ghlUserId={ghlUserId}
                ghlUserEmail={ghlUserEmail}
                embedFetch={embedFetch}
                onMutated={(wooOrderId) => {
                  void loadDetail(wooOrderId);
                  void runSearch(query);
                }}
              />
            </div>
          ) : (
            <div className={`${card} px-5 py-5 sm:px-6`}>
              <p className={eyebrow}>Order cockpit</p>
              <h2 className="mt-1 text-lg font-semibold text-slate-900">
                WOO-#{selectedSummary.wooOrderId}
                {selectedSummary.customerName
                  ? ` — ${selectedSummary.customerName}`
                  : ""}
              </h2>
              <p className="mt-3 text-sm text-slate-500">
                {detailStatus === "error"
                  ? "Could not load full cockpit details."
                  : "Loading line specs and MO progress…"}
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
