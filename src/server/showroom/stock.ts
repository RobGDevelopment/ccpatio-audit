import { getPimSession, type PimSession } from "@/lib/pim-audit";
import type { StockRow } from "@/lib/stock-display";
import { getDb } from "@/server/db/client";
import { loadInventoryMediaContext } from "@/server/showroom/load-inventory-media-context";
import { resolveInventoryMedia } from "@/server/showroom/resolve-inventory-media";
import { loadShowroomPhotoMap } from "@/server/showroom/showroom-photos";
import {
  listCatalogCategoryItems,
  listStockCollections,
  searchKatanaStock,
  type StockCollectionResult,
  type StockSearchResult,
} from "@/server/stock/search-katana-stock";
import {
  matchesTypeFilter,
  type KatanaInventoryRow,
} from "@/server/stock/katana-inventory";
import {
  enqueueBackgroundShowroomSync,
  readShowroomSnapshotFromHub,
} from "@/server/stock/showroom-snapshot";
import {
  resolveHubSyncBadge,
  sanitizeShowroomSyncWarning,
  type HubSyncBadge,
} from "@/server/stock/hub-sync-freshness";
import { asc, eq } from "drizzle-orm";
import { inventory_holds } from "@/server/db/schema";
import { displayStockUom } from "@/lib/hold-quantity";
import {
  filterProjectedSalesCards,
  IN_STOCK_DEFAULT_TABS,
  projectShowroomSalesView,
  SHOWROOM_SALES_TABS,
  type ActiveHoldInput,
  type ProjectShowroomSalesInput,
  type SalesStockCard,
  type ShowroomSalesTab,
} from "@/server/showroom/sales-projection";

export async function resolveStockSession(embedToken?: string | null): Promise<PimSession | null> {
  // getPimSession(embedToken) already verifies the explicit iframe token against the
  // session verify secrets (cookie-independent for GHL third-party iframes). There is
  // deliberately NO second fallback here (Packet F2): a raw-URL-key HMAC must never mint
  // a session, and a token getPimSession rejected (e.g. a partner while the Partner
  // Portal is paused) must not be re-admitted as the generic GHL embed principal.
  return getPimSession(embedToken);
}

/** Katana category_name shown as a live-stock tab. */
export type ShowroomStockFilter = string;

export type ShowroomCategoryResult =
  | { ok: true; items: { category: string }[] }
  | { ok: false; error: string };

/**
 * Cross-fill image / Title-Case name / vendor mill / E-Commerce Certified badge
 * from finished_goods_catalog, product_assets, ecommerce_finish_assets, and
 * ecommerce_listings. Matching lives in `resolveInventoryMedia` (canonical SKU,
 * STN-DKT↔DKT, ULT/FAB-UL aliases, sku_aliases, mill codes, display names,
 * and Website Family sibling inheritance).
 */
async function overlayPimImages(rows: StockRow[]): Promise<StockRow[]> {
  if (rows.length === 0) return rows;
  const [ctx, showroomPhotos] = await Promise.all([
    loadInventoryMediaContext(rows),
    // P1-13: the photo a staff member uploaded from the showroom (showroom-only or
    // showroom + website) wins on showroom cards. Soft: empty map before migration 0093.
    loadShowroomPhotoMap(rows.map((row) => row.sku)),
  ]);
  return rows.map((row) => {
    const media = resolveInventoryMedia(
      { sku: row.sku, variantId: row.variantId, name: row.name, imageUrl: row.imageUrl },
      ctx,
    );
    const showroomPhoto = showroomPhotos.get(row.sku?.trim().toUpperCase() ?? "") ?? null;
    return {
      ...row,
      imageUrl: showroomPhoto ?? media.imageUrl,
      fullResImageUrl: showroomPhoto ?? media.fullResImageUrl,
      name: media.name ?? row.name,
      vendorMillCode: media.vendorMillCode ?? null,
      ecommerceCertified: media.ecommerceCertified,
    };
  });
}

export async function listShowroomCategoryItems(embedToken?: string | null): Promise<ShowroomCategoryResult> {
  const session = await resolveStockSession(embedToken);
  if (!session) return { ok: false, error: "Sign in to view live stock." };
  try {
    return { ok: true, items: await listCatalogCategoryItems() };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Could not read Katana categories.";
    return { ok: false, error: message };
  }
}

export async function listShowroomCollections(
  filter: ShowroomStockFilter,
  embedToken?: string | null,
): Promise<StockCollectionResult> {
  const session = await resolveStockSession(embedToken);
  if (!session) return { ok: false, error: "Sign in to view live stock." };
  return listStockCollections({ category: filter });
}

export async function searchShowroomStock(input: {
  query?: string;
  filter?: ShowroomStockFilter;
  collection?: string;
  embedToken?: string | null;
}): Promise<StockSearchResult> {
  const session = await resolveStockSession(input.embedToken);
  if (!session) return { ok: false, error: "Sign in to view live stock." };

  const result = await searchKatanaStock({
    query: input.query,
    collection: input.collection,
    category: input.filter,
  });
  if (!result.ok) return result;
  return { ok: true, rows: await overlayPimImages(result.rows) };
}

export type OpsInventoryResult =
  | {
      ok: true;
      rows: StockRow[];
      syncedAt: string;
      stale: boolean;
      warning: string | null;
    }
  | { ok: false; error: string; syncedAt?: string };

function toStockRow(row: KatanaInventoryRow): StockRow {
  return {
    variantId: row.variantId,
    sku: row.sku,
    name: row.name,
    variantLabel: null,
    inStock: row.inStock,
    committed: row.committed,
    expected: row.expected,
    available: row.available,
    uom: displayStockUom(row.sku, row.uom),
    imageUrl: null,
    locationName: row.locationName,
    itemType: row.itemType,
    category: row.category,
  };
}

/**
 * Full inventory for the GHL Current Inventory tab.
 * Default: Hub Postgres snapshot only (instant). `force` refreshes from Katana
 * into Hub then returns the new snapshot — never blocks SSR on live Katana.
 */
export async function loadOpsKatanaInventory(input?: {
  force?: boolean;
  embedToken?: string | null;
  typeFilter?: "all" | "finished" | "fabrics_powders" | "subassemblies_materials";
}): Promise<OpsInventoryResult> {
  const session = await resolveStockSession(input?.embedToken);
  if (!session) return { ok: false, error: "Sign in to view live stock." };
  try {
    // `force` enqueues a non-blocking sync and still returns Hub cache immediately
    // so ops UI never blocks on the shared Katana bucket.
    if (input?.force) {
      await enqueueBackgroundShowroomSync({
        force: true,
        priority: true,
        reason: "ops-force-refresh",
      });
    }
    const snapshot = await readShowroomSnapshotFromHub();
    const badge = resolveHubSyncBadge(snapshot.lastSyncedAt, Date.now(), {
      syncError: snapshot.syncErrored ? "sync_failed" : null,
    });
    const filter = input?.typeFilter ?? "all";
    const rows = snapshot.rows
      .filter((row) => matchesTypeFilter(row.itemType, filter))
      .map(toStockRow);
    return {
      ok: true,
      rows: await overlayPimImages(rows),
      syncedAt: snapshot.lastSyncedAt ?? new Date(0).toISOString(),
      stale: badge.tone !== "green",
      warning: sanitizeShowroomSyncWarning(snapshot.error),
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Could not read Hub inventory snapshot.",
    };
  }
}

export type SalesInventoryResult =
  | {
      ok: true;
      cards: SalesStockCard[];
      rows: StockRow[];
      syncedAt: string;
      stale: boolean;
      warning: string | null;
      elapsedMs: number;
      badge: HubSyncBadge;
      syncErrored?: boolean;
      backgroundSyncQueued: boolean;
      tabCounts: Partial<Record<ShowroomSalesTab, number>>;
      certifiedTotalCount: number;
    }
  | { ok: false; error: string; elapsedMs?: number };

async function loadActiveHoldsForSales(): Promise<ActiveHoldInput[]> {
  const db = getDb();
  const rows = await db
    .select({
      id: inventory_holds.id,
      variantId: inventory_holds.katana_variant_id,
      sku: inventory_holds.sku,
      qty: inventory_holds.qty,
      salesperson: inventory_holds.ghl_user_name,
      opportunityName: inventory_holds.ghl_opportunity_name,
      note: inventory_holds.note,
      expiresAt: inventory_holds.expires_at,
      orderNo: inventory_holds.order_no,
      createdAt: inventory_holds.created_at,
    })
    .from(inventory_holds)
    .where(eq(inventory_holds.status, "active"))
    .orderBy(asc(inventory_holds.expires_at));
  return rows.map((row) => ({
    id: row.id,
    variantId: row.variantId,
    sku: row.sku,
    qty: row.qty,
    salesperson: row.salesperson,
    opportunityName: row.opportunityName,
    note: row.note,
    expiresAt: row.expiresAt,
    orderNo: row.orderNo,
    createdAt: row.createdAt,
  }));
}

/**
 * Sales-curated showroom: Hub snapshot + active holds → CPU projection.
 * Never calls Katana. Never reads the ecommerce listing table.
 */
export async function loadShowroomSalesInventory(input?: {
  embedToken?: string | null;
  tab?: ShowroomSalesTab | null;
  inStockOnly?: boolean;
  ecommerceWebsiteOnly?: boolean;
  query?: string;
}): Promise<SalesInventoryResult> {
  const started = Date.now();
  const session = await resolveStockSession(input?.embedToken);
  if (!session) {
    return { ok: false, error: "Sign in to view live stock.", elapsedMs: Date.now() - started };
  }
  try {
    const [snapshot, holds] = await Promise.all([
      readShowroomSnapshotFromHub(),
      loadActiveHoldsForSales(),
    ]);
    const badge = resolveHubSyncBadge(snapshot.lastSyncedAt, Date.now(), {
      syncError: snapshot.syncErrored ? "sync_failed" : null,
    });
    let backgroundSyncQueued = false;
    if (badge.shouldQueueBackgroundSync) {
      // Never await Katana — fire-and-forget deduped sync only.
      const queued = await enqueueBackgroundShowroomSync({
        reason: "showroom-sales-read",
      });
      backgroundSyncQueued = queued.queued;
    }
    const projectInput: ProjectShowroomSalesInput = {
      rows: snapshot.rows,
      holds,
      lastSyncedAt: snapshot.lastSyncedAt,
      tab: null,
      inStockOnly: false,
      query: input?.query,
    };
    const allCards = projectShowroomSalesView(projectInput);
    const withImages = await overlayPimImages(allCards);
    const enrichedAll: SalesStockCard[] = allCards.map((card, i) => {
      const over = withImages[i];
      return {
        ...card,
        imageUrl: over?.imageUrl ?? card.imageUrl,
        fullResImageUrl: over?.fullResImageUrl ?? card.fullResImageUrl,
        name: over?.name ?? card.name,
        vendorMillCode: over?.vendorMillCode ?? card.vendorMillCode,
        ecommerceCertified: over?.ecommerceCertified ?? card.ecommerceCertified,
      };
    });

    const activeTab = input?.tab ?? null;
    const activeInStock =
      activeTab === "mto_catalog" || activeTab === "active_holds"
        ? false
        : Boolean(input?.inStockOnly);
    const activeTabAll = filterProjectedSalesCards(enrichedAll, {
      tab: activeTab,
      inStockOnly: activeInStock,
      query: input?.query,
      ecommerceWebsiteOnly: false,
    });
    const certifiedTotalCount = activeTabAll.filter((c) => c.ecommerceCertified === true).length;
    const merged = input?.ecommerceWebsiteOnly
      ? activeTabAll.filter((c) => c.ecommerceCertified === true)
      : activeTabAll;

    const tabCounts: Partial<Record<ShowroomSalesTab, number>> = {};
    for (const t of SHOWROOM_SALES_TABS) {
      const tabInStock = IN_STOCK_DEFAULT_TABS.has(t) ? Boolean(input?.inStockOnly) : false;
      tabCounts[t] = filterProjectedSalesCards(enrichedAll, {
        tab: t,
        inStockOnly: tabInStock,
        query: input?.query,
        ecommerceWebsiteOnly: Boolean(input?.ecommerceWebsiteOnly),
      }).length;
    }

    return {
      ok: true,
      cards: merged,
      rows: merged,
      syncedAt: snapshot.lastSyncedAt ?? new Date(0).toISOString(),
      stale: badge.tone !== "green",
      warning: sanitizeShowroomSyncWarning(snapshot.error),
      elapsedMs: Date.now() - started,
      badge,
      syncErrored: snapshot.syncErrored,
      backgroundSyncQueued,
      tabCounts,
      certifiedTotalCount,
    };
  } catch (error: unknown) {
    const raw = error instanceof Error ? error.message : "Could not project sales inventory.";
    return {
      ok: false,
      error: sanitizeShowroomSyncWarning(raw) ?? "Could not load Hub inventory snapshot.",
      elapsedMs: Date.now() - started,
    };
  }
}

/** All active holds (for Active Customer Holds tab / badge overlay). */
export async function listAllActiveShowroomHolds(
  embedToken?: string | null,
): Promise<{ ok: true; holds: ActiveHoldInput[] } | { ok: false; error: string }> {
  const session = await resolveStockSession(embedToken);
  if (!session) return { ok: false, error: "Sign in to view holds." };
  try {
    return { ok: true, holds: await loadActiveHoldsForSales() };
  } catch (error: unknown) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Could not read holds.",
    };
  }
}
