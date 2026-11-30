/**
 * Packet ghl-ecom-4/5 — DB-backed read-only Live Orders lookup (server-only).
 * Do not import this module from Client Components.
 */

import { and, desc, eq, type SQL } from "drizzle-orm";
import { getDb, type MiddlewareDb } from "@/server/db/client";
import { ecommerce_order_mirrors } from "@/server/db/schema";
import type { EcomCrmContext } from "@/server/ecommerce/ecom-order-stage";
import {
  LIVE_ORDERS_MAX_LIMIT,
  liveOrderMatchesFilters,
  parseLiveOrdersUrlFilters,
  projectListItem,
  projectLiveOrderDetail,
  type LiveOrderDetail,
  type LiveOrderListItem,
  type LiveOrdersUrlFilters,
} from "@/server/ecommerce/live-orders-lookup";

export type LiveOrdersLookupResult = {
  ok: true;
  filters: LiveOrdersUrlFilters;
  orders: LiveOrderListItem[];
  selected: LiveOrderDetail | null;
};

function asMoIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
}

function buildSqlPredicates(filters: LiveOrdersUrlFilters): SQL[] {
  const parts: SQL[] = [];
  if (filters.contactId) {
    parts.push(eq(ecommerce_order_mirrors.ghl_contact_id, filters.contactId));
  }
  if (filters.wooOrderId) {
    parts.push(eq(ecommerce_order_mirrors.woo_order_id, filters.wooOrderId));
  }
  if (filters.opportunityId) {
    parts.push(eq(ecommerce_order_mirrors.ghl_opportunity_id, filters.opportunityId));
  }
  return parts;
}

/**
 * Read-only hub lookup for `/embed/orders` + `GET /api/embed/orders`.
 * Exact URL filters hit SQL; free-text `q` filters in-process over the page.
 */
export async function lookupLiveOrders(
  filtersInput: LiveOrdersUrlFilters | URLSearchParams | Record<string, string | string[] | undefined>,
  deps: { db?: MiddlewareDb } = {},
): Promise<LiveOrdersLookupResult> {
  const filters =
    "contactId" in filtersInput && typeof (filtersInput as LiveOrdersUrlFilters).limit === "number"
      ? (filtersInput as LiveOrdersUrlFilters)
      : parseLiveOrdersUrlFilters(
          filtersInput as URLSearchParams | Record<string, string | string[] | undefined>,
        );

  const db = deps.db ?? getDb();
  const predicates = buildSqlPredicates(filters);
  const fetchLimit = filters.q
    ? Math.min(LIVE_ORDERS_MAX_LIMIT * 2, 200)
    : filters.limit;

  const rows = await db
    .select()
    .from(ecommerce_order_mirrors)
    .where(predicates.length > 0 ? and(...predicates) : undefined)
    .orderBy(desc(ecommerce_order_mirrors.updated_at))
    .limit(fetchLimit);

  const matched = rows.filter((row) =>
    liveOrderMatchesFilters(
      {
        woo_order_id: row.woo_order_id,
        ghl_contact_id: row.ghl_contact_id,
        ghl_opportunity_id: row.ghl_opportunity_id,
        katana_so_id: row.katana_so_id,
        katana_mo_ids: asMoIds(row.katana_mo_ids),
        crm_context: row.crm_context as EcomCrmContext | null,
      },
      filters,
    ),
  );

  const page = matched.slice(0, filters.limit);
  const orders = page.map(projectListItem);

  let selected: LiveOrderDetail | null = null;
  if (filters.wooOrderId || filters.opportunityId) {
    const hit = page[0] ?? null;
    if (hit) {
      const full = matched.find((r) => r.id === hit.id);
      if (full) selected = projectLiveOrderDetail(full);
    }
  } else if (filters.contactId && page.length === 1) {
    selected = projectLiveOrderDetail(matched[0]!);
  }

  return { ok: true, filters, orders, selected };
}
