"use client";

import { useMemo } from "react";
import { ExternalLink, Package, ShoppingCart } from "lucide-react";

/**
 * Orders & Fulfillment shell — navigation only.
 * Catalog mutation controls must never appear here (Phase A isolation).
 */
export default function OrdersFulfillmentWorkspace() {
  const query = useMemo(() => {
    if (typeof window === "undefined") return "";
    return window.location.search || "";
  }, []);

  const liveOrdersHref = `/embed/orders${query}`;
  const orderDeskHref = `/embed/order-desk${query}`;

  return (
    <div className="mt-6 space-y-5 px-5" data-testid="portal-panel-orders">
      <div className="rounded-2xl border border-slate-200 bg-white px-5 py-5">
        <h2 className="text-sm font-semibold text-slate-900">Orders &amp; Fulfillment</h2>
        <p className="mt-1 max-w-2xl text-sm text-slate-700">
          This workspace opens order tools only. Product editing, swatches, and staging sync stay in
          Catalog or Sync &amp; Health so catalog work cannot collide with live order processing.
        </p>
        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          <a
            href={liveOrdersHref}
            data-testid="workspace-open-live-orders"
            className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-4 text-left transition hover:border-slate-400 hover:bg-white"
          >
            <ShoppingCart className="mt-0.5 h-5 w-5 shrink-0 text-slate-800" />
            <span>
              <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                Live Orders
                <ExternalLink className="h-3.5 w-3.5 text-slate-500" />
              </span>
              <span className="mt-1 block text-xs text-slate-700">
                Look up WooCommerce / Hub orders, fulfillment status, and customer matches.
              </span>
            </span>
          </a>
          <a
            href={orderDeskHref}
            data-testid="workspace-open-order-desk"
            className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-4 text-left transition hover:border-slate-400 hover:bg-white"
          >
            <Package className="mt-0.5 h-5 w-5 shrink-0 text-slate-800" />
            <span>
              <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                Order Desk
                <ExternalLink className="h-3.5 w-3.5 text-slate-500" />
              </span>
              <span className="mt-1 block text-xs text-slate-700">
                Quote packages and showroom / GHL order desk flows — separate from catalog drawers.
              </span>
            </span>
          </a>
        </div>
        <p
          className="mt-4 text-xs text-slate-600"
          data-testid="orders-test-order-check-hint"
        >
          Need a no-code connection, tagged{" "}
          <code className="font-mono text-[11px]">TEST-SMOKE</code> intake check, or one-click
          simulated paid pipeline proof? Run it from{" "}
          <strong className="font-semibold text-slate-800">Sync &amp; Health → WooCommerce Sync</strong>{" "}
          so ledger modes stay untouched. Hub deletes do not remove QBO or Katana entries.
        </p>
      </div>
    </div>
  );
}
