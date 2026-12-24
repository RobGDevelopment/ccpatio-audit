/**
 * Phase 2 `/m/products`: read-only product list (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §2.3).
 *
 * - One bounded query (LIMIT 30, no N+1, no external calls): unarchived `ecommerce_listings`
 *   joined to `finished_goods_catalog` and `catalog_ship_profiles` on `global_sku`.
 * - Dimensions are NET build dims via `resolveRosterNetDims` (Phase 0d rule): a crated ship
 *   profile never reaches the card.
 * - No cost, vendor or wholesale column is selected for anyone, so partner approvers see the
 *   same public fields as staff (stricter than `redactListingForPartner`).
 * - Photos open in the in-DOM `AssetSheet`, never at top level.
 */
import { and, asc, eq, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import Link from "next/link";
import { forbidden, redirect } from "next/navigation";
import { AssetThumbButton } from "@/components/m/AssetSheet";
import { isMobileSkuParam, M_COPY } from "@/lib/m/m-copy";
import { getDb } from "@/server/db/client";
import { catalog_ship_profiles, ecommerce_listings, finished_goods_catalog } from "@/server/db/schema";
import { resolveRosterNetDims } from "@/server/ecommerce/build-dims";
import { requireMobileStaff } from "@/server/staff/m-route-auth";
import { deniedMobileTabs } from "@/server/staff/staff-access";

export const dynamic = "force-dynamic";

const MOBILE_PRODUCTS_PAGE_LIMIT = 30;
const SEARCH_MAX_CHARS = 60;

type ProductCard = {
  id: string;
  sku: string;
  name: string;
  collection: string;
  msrp: string | null;
  dims: string | null;
  photoUrl: string | null;
};

function escapeLike(raw: string): string {
  return raw.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function formatMsrp(raw: string | null): string | null {
  if (raw == null) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

function formatNetDims(d: { length: string | null; depth: string | null; height: string | null }): string | null {
  const parts = [
    d.length ? `W ${d.length}` : null,
    d.depth ? `D ${d.depth}` : null,
    d.height ? `H ${d.height}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? `${parts.join(" × ")} in` : null;
}

async function loadProducts(search: string): Promise<ProductCard[] | null> {
  const filters: SQL[] = [isNull(ecommerce_listings.archived_at)];
  if (search) {
    const pattern = `%${escapeLike(search)}%`;
    const match = or(
      ilike(ecommerce_listings.global_sku, pattern),
      ilike(ecommerce_listings.product_name, pattern),
      ilike(ecommerce_listings.storefront_display_title, pattern),
    );
    if (match) filters.push(match);
  }
  try {
    const orderClauses: SQL[] = search
      ? [asc(ecommerce_listings.product_name), asc(ecommerce_listings.global_sku)]
      : [
          sql`CASE WHEN (${ecommerce_listings.gallery_image_urls}->>0 LIKE 'https://%' AND ${ecommerce_listings.aluminum_msrp} IS NOT NULL) THEN 0 WHEN (${ecommerce_listings.gallery_image_urls}->>0 LIKE 'https://%' OR ${ecommerce_listings.aluminum_msrp} IS NOT NULL) THEN 1 ELSE 2 END`,
          sql`(${ecommerce_listings.global_sku} LIKE '3P-%') ASC`,
          asc(ecommerce_listings.product_name),
          asc(ecommerce_listings.global_sku),
        ];

    const rows = await getDb()
      .select({
        id: ecommerce_listings.id,
        sku: ecommerce_listings.global_sku,
        productName: ecommerce_listings.product_name,
        displayTitle: ecommerce_listings.storefront_display_title,
        collection: ecommerce_listings.collection_label,
        msrp: ecommerce_listings.aluminum_msrp,
        gallery: ecommerce_listings.gallery_image_urls,
        legacyLength: finished_goods_catalog.length,
        legacyDepth: finished_goods_catalog.depth,
        legacyHeight: finished_goods_catalog.height,
        overallWidthIn: finished_goods_catalog.overall_width_in,
        overallDepthIn: finished_goods_catalog.overall_depth_in,
        overallHeightIn: finished_goods_catalog.overall_height_in,
        diameterIn: finished_goods_catalog.diameter_in,
        shipLengthIn: catalog_ship_profiles.length_in,
        shipWidthIn: catalog_ship_profiles.width_in,
        shipHeightIn: catalog_ship_profiles.height_in,
        freightAutoDerived: catalog_ship_profiles.freight_auto_derived,
      })
      .from(ecommerce_listings)
      .leftJoin(finished_goods_catalog, eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku))
      .leftJoin(catalog_ship_profiles, eq(catalog_ship_profiles.global_sku, ecommerce_listings.global_sku))
      .where(and(...filters))
      .orderBy(...orderClauses)
      .limit(MOBILE_PRODUCTS_PAGE_LIMIT);

    return rows.map((r) => {
      const net = resolveRosterNetDims({
        legacyLength: r.legacyLength,
        legacyDepth: r.legacyDepth,
        legacyHeight: r.legacyHeight,
        overallWidthIn: r.overallWidthIn,
        overallDepthIn: r.overallDepthIn,
        overallHeightIn: r.overallHeightIn,
        diameterIn: r.diameterIn,
        shipLengthIn: r.shipLengthIn,
        shipWidthIn: r.shipWidthIn,
        shipHeightIn: r.shipHeightIn,
        freightAutoDerived: r.freightAutoDerived,
        globalSku: r.sku,
      });
      const gallery = Array.isArray(r.gallery) ? r.gallery : [];
      const first = gallery.find((u): u is string => typeof u === "string" && u.startsWith("https://")) ?? null;
      return {
        id: r.id,
        sku: r.sku,
        name: r.displayTitle?.trim() || r.productName?.trim() || r.sku,
        collection: r.collection,
        msrp: formatMsrp(r.msrp),
        dims: formatNetDims(net),
        photoUrl: first,
      };
    });
  } catch {
    // Pre-migration column or a DB blip: render an empty, non-500 state.
    return null;
  }
}

export default async function MobileProductsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const auth = await requireMobileStaff("/m/products", { requiredFeature: "products" });
  if (!auth.ok) {
    if (auth.status === 401) redirect("/m/login?next=%2Fm%2Fproducts");
    // Partner check first: forbidden.tsx renders inside the internal /m layout, so a partner
    // must never reach it (Stage 4 R5).
    if (auth.reason === "partner_isolated") {
      return (
        <div className="m-page" data-m-partner-restricted="true">
          <span data-m-hide-tabs="true" hidden />
          <h1 className="m-title">{M_COPY.partnerBlockedTitle}</h1>
          <p className="m-muted">{M_COPY.partnerBlockedBody}</p>
          <a className="m-btn" data-block="true" href="/m/login">
            {M_COPY.partnerBlockedSwitchAccount}
          </a>
        </div>
      );
    }
    if (auth.reason === "access_unavailable") {
      return (
        <div className="m-page" data-m-access-unavailable="true">
          <span data-m-deny-tab="products" hidden />
          <span data-m-deny-tab="capture" hidden />
          <span data-m-deny-tab="orders" hidden />
          <h1 className="m-title">{M_COPY.accessUnavailableTitle}</h1>
          <p className="m-muted">{M_COPY.accessUnavailableBody}</p>
          <Link className="m-btn" data-variant="primary" data-block="true" href="/m">
            {M_COPY.backToHome}
          </Link>
        </div>
      );
    }
    // Only `feature_not_granted` remains: 403 via forbidden.tsx (outside any try/catch).
    forbidden();
  }
  const deniedTabs = deniedMobileTabs(auth.staff.features);
  const params = await searchParams;
  const rawQ = Array.isArray(params.q) ? params.q[0] : params.q;
  const q = (rawQ ?? "").trim().slice(0, SEARCH_MAX_CHARS);
  const products = await loadProducts(q);

  return (
    <div className="m-page">
      <span data-m-active="products" hidden />
      {deniedTabs.map((tab) => (
        <span key={tab} data-m-deny-tab={tab} hidden />
      ))}
      <header>
        <h1 className="m-title">{M_COPY.tabProducts}</h1>
        <p className="m-muted">Sizes shown are the furniture itself, not the shipping crate.</p>
      </header>

      <form className="m-card" method="get" action="/m/products" role="search">
        <label className="m-label" htmlFor="m-products-q">
          Search by name or SKU
        </label>
        <div className="m-row" style={{ flexWrap: "nowrap" }}>
          <input
            id="m-products-q"
            className="m-input"
            type="search"
            name="q"
            defaultValue={q}
            maxLength={SEARCH_MAX_CHARS}
            autoComplete="off"
            enterKeyHint="search"
          />
          <button className="m-btn" data-variant="primary" type="submit">
            Search
          </button>
        </div>
      </form>

      {products === null ? (
        <div className="m-notice" data-tone="warn" role="status">
          Products are not available right now. Please try again in a minute.
        </div>
      ) : products.length === 0 ? (
        <p className="m-muted">No products match that search.</p>
      ) : (
        <ul className="m-list" aria-label="Products">
          {products.map((p) => (
            <li key={p.id} className="m-card m-product" data-sku={p.sku}>
              <AssetThumbButton
                label={p.name}
                item={p.photoUrl ? { url: p.photoUrl, title: p.name, kind: "image" } : null}
              />
              {isMobileSkuParam(p.sku) ? (
                <Link
                  href={`/m/products/${encodeURIComponent(p.sku)}`}
                  style={{
                    display: "block",
                    minWidth: 48,
                    minHeight: 48,
                    color: "inherit",
                    textDecoration: "none",
                  }}
                >
                  <p className="m-product-name">{p.name}</p>
                  <p className="m-meta">
                    {p.sku} · {p.collection}
                  </p>
                  {p.dims ? (
                    <p className="m-meta" data-net-dims="true">
                      {p.dims}
                    </p>
                  ) : null}
                  {p.msrp ? <p className="m-meta">From {p.msrp}</p> : null}
                </Link>
              ) : (
                <div style={{ minWidth: 0 }}>
                  <p className="m-product-name">{p.name}</p>
                  <p className="m-meta">
                    {p.sku} · {p.collection}
                  </p>
                  {p.dims ? (
                    <p className="m-meta" data-net-dims="true">
                      {p.dims}
                    </p>
                  ) : null}
                  {p.msrp ? <p className="m-meta">From {p.msrp}</p> : null}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {products && products.length === MOBILE_PRODUCTS_PAGE_LIMIT ? (
        <p className="m-muted">Showing the first {MOBILE_PRODUCTS_PAGE_LIMIT}. Search to narrow the list.</p>
      ) : null}
    </div>
  );
}
