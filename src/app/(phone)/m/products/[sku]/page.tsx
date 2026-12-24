/**
 * Phase 3 `/m/products/[sku]` single-segment detail page.
 * Keyed by `global_sku` (validated with `isMobileSkuParam`), net dims only,
 * zero cost/margin/supplier columns, gallery in `AssetSheet`, "Shoot photos"
 * link gated on `capture`, and 1:1 AR anchors suppressed for stand-ins.
 */
import { and, asc, eq, isNull, ne } from "drizzle-orm";
import Link from "next/link";
import { forbidden, notFound, redirect } from "next/navigation";
import { AssetThumbButton } from "@/components/m/AssetSheet";
import { isMobileSkuParam, M_COPY } from "@/lib/m/m-copy";
import { getDb } from "@/server/db/client";
import {
  catalog_ship_profiles,
  ecommerce_listings,
  finished_goods_catalog,
  sku_mappings,
} from "@/server/db/schema";
import { resolveRosterNetDims } from "@/server/ecommerce/build-dims";
import { STAND_IN_3D_ENTRIES, standInByWooId } from "@/server/sentinel/standIns";
import { requireMobileStaff } from "@/server/staff/m-route-auth";
import { deniedMobileTabs } from "@/server/staff/staff-access";

export const dynamic = "force-dynamic";

const SIBLINGS_LIMIT = 10;

type DetailResult =
  | { status: "ok"; product: ProductDetail; siblings: SiblingRow[] }
  | { status: "not_found" }
  | { status: "error" };

type ProductDetail = {
  id: string;
  sku: string;
  name: string;
  collection: string;
  drawingSection: string;
  msrp: string | null;
  dims: string | null;
  gallery: string[];
  glbUrl: string | null;
  usdzUrl: string | null;
  posterUrl: string | null;
  showAr: boolean;
  canonicalSkuShared: boolean;
};

type SiblingRow = {
  id: string;
  name: string;
  msrp: string | null;
};

function isHttpsUrl(raw: string | null | undefined): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("https://")) return false;
  try {
    return new URL(trimmed).protocol === "https:";
  } catch {
    return false;
  }
}

function formatMsrp(raw: string | null): string | null {
  if (raw == null) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

function formatNetDims(d: {
  length: string | null;
  depth: string | null;
  height: string | null;
}): string | null {
  const parts = [
    d.length ? `W ${d.length}` : null,
    d.depth ? `D ${d.depth}` : null,
    d.height ? `H ${d.height}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? `${parts.join(" × ")} in` : null;
}

function buildAndroidSceneViewerIntent(glbUrl: string, title: string): string {
  return (
    `intent://arvr.google.com/scene-viewer/1.0?file=${encodeURIComponent(glbUrl)}` +
    `&mode=ar_only&resizable=false&title=${encodeURIComponent(title)}` +
    `#Intent;scheme=https;package=com.google.ar.core;action=android.intent.action.VIEW;` +
    `S.browser_fallback_url=${encodeURIComponent(glbUrl)};end;`
  );
}

async function loadProductDetail(sku: string): Promise<DetailResult> {
  try {
    const db = getDb();
    const [row] = await db
      .select({
        id: ecommerce_listings.id,
        sku: ecommerce_listings.global_sku,
        productName: ecommerce_listings.product_name,
        displayTitle: ecommerce_listings.storefront_display_title,
        collection: ecommerce_listings.collection_label,
        drawingSection: ecommerce_listings.drawing_section,
        msrp: ecommerce_listings.aluminum_msrp,
        gallery: ecommerce_listings.gallery_image_urls,
        glbUrl: ecommerce_listings.model_3d_glb_url,
        usdzUrl: ecommerce_listings.model_3d_usdz_url,
        posterUrl: ecommerce_listings.model_3d_poster_url,
        canonicalSkuShared: ecommerce_listings.canonical_sku_shared,
        wooProductId: sku_mappings.woo_product_id,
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
      .leftJoin(
        finished_goods_catalog,
        eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku),
      )
      .leftJoin(
        catalog_ship_profiles,
        eq(catalog_ship_profiles.global_sku, ecommerce_listings.global_sku),
      )
      .leftJoin(sku_mappings, eq(sku_mappings.global_sku, ecommerce_listings.global_sku))
      .where(
        and(eq(ecommerce_listings.global_sku, sku), isNull(ecommerce_listings.archived_at)),
      )
      .orderBy(asc(ecommerce_listings.sheet_order))
      .limit(1);

    if (!row) return { status: "not_found" };

    const net = resolveRosterNetDims({
      legacyLength: row.legacyLength,
      legacyDepth: row.legacyDepth,
      legacyHeight: row.legacyHeight,
      overallWidthIn: row.overallWidthIn,
      overallDepthIn: row.overallDepthIn,
      overallHeightIn: row.overallHeightIn,
      diameterIn: row.diameterIn,
      shipLengthIn: row.shipLengthIn,
      shipWidthIn: row.shipWidthIn,
      shipHeightIn: row.shipHeightIn,
      freightAutoDerived: row.freightAutoDerived,
      globalSku: row.sku,
    });

    const gallery = Array.isArray(row.gallery)
      ? row.gallery.filter((u): u is string => isHttpsUrl(u))
      : [];
    const glbUrl = isHttpsUrl(row.glbUrl) ? row.glbUrl.trim() : null;
    const usdzUrl = isHttpsUrl(row.usdzUrl) ? row.usdzUrl.trim() : null;
    const posterUrl = isHttpsUrl(row.posterUrl) ? row.posterUrl.trim() : null;

    const rawWooId = row.wooProductId?.trim() ?? "";
    const parsedWooId = rawWooId ? Number(rawWooId) : Number.NaN;
    const isStandIn =
      (Number.isFinite(parsedWooId) && standInByWooId(parsedWooId) !== null) ||
      STAND_IN_3D_ENTRIES.some((e) => e.familySku === row.sku);

    let siblings: SiblingRow[] = [];
    if (row.canonicalSkuShared) {
      const sibRows = await db
        .select({
          id: ecommerce_listings.id,
          productName: ecommerce_listings.product_name,
          displayTitle: ecommerce_listings.storefront_display_title,
          msrp: ecommerce_listings.aluminum_msrp,
        })
        .from(ecommerce_listings)
        .where(
          and(
            eq(ecommerce_listings.global_sku, sku),
            ne(ecommerce_listings.id, row.id),
            isNull(ecommerce_listings.archived_at),
          ),
        )
        .orderBy(asc(ecommerce_listings.sheet_order))
        .limit(SIBLINGS_LIMIT);
      siblings = sibRows.map((s) => ({
        id: s.id,
        name: s.displayTitle?.trim() || s.productName?.trim() || sku,
        msrp: formatMsrp(s.msrp),
      }));
    }

    return {
      status: "ok",
      product: {
        id: row.id,
        sku: row.sku,
        name: row.displayTitle?.trim() || row.productName?.trim() || row.sku,
        collection: row.collection,
        drawingSection: row.drawingSection,
        msrp: formatMsrp(row.msrp),
        dims: formatNetDims(net),
        gallery,
        glbUrl,
        usdzUrl,
        posterUrl,
        showAr: Boolean(glbUrl && usdzUrl && !isStandIn),
        canonicalSkuShared: row.canonicalSkuShared,
      },
      siblings,
    };
  } catch {
    return { status: "error" };
  }
}

export default async function MobileProductDetailPage({
  params,
}: {
  params: Promise<{ sku: string }>;
}) {
  const auth = await requireMobileStaff("/m/products/[sku]", { requiredFeature: "products" });
  if (!auth.ok) {
    if (auth.status === 401) redirect("/m/login?next=%2Fm%2Fproducts");
    // Exact Phase 2.6 failure order: partner_isolated -> access_unavailable -> forbidden().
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
    forbidden();
  }

  const { sku: rawSku } = await params;
  let decodedSku = "";
  let decodeFailed = false;
  try {
    decodedSku = decodeURIComponent(rawSku).trim().toUpperCase();
  } catch {
    decodeFailed = true;
  }
  if (decodeFailed || !isMobileSkuParam(decodedSku)) {
    notFound();
  }

  const result = await loadProductDetail(decodedSku);
  if (result.status === "not_found") {
    notFound();
  }

  const deniedTabs = deniedMobileTabs(auth.staff.features);
  const canCapture = auth.staff.features.includes("capture");

  if (result.status === "error") {
    return (
      <div className="m-page">
        <span data-m-active="products" hidden />
        {deniedTabs.map((tab) => (
          <span key={tab} data-m-deny-tab={tab} hidden />
        ))}
        <Link className="m-btn" href="/m/products">
          {M_COPY.productBackToList}
        </Link>
        <div className="m-notice" data-tone="warn" role="status">
          {M_COPY.productUnavailable}
        </div>
      </div>
    );
  }

  const { product, siblings } = result;
  const arPreviewThumb = product.posterUrl ?? product.gallery[0] ?? "/m/icon/192";

  return (
    <div className="m-page">
      <span data-m-active="products" hidden />
      {deniedTabs.map((tab) => (
        <span key={tab} data-m-deny-tab={tab} hidden />
      ))}

      <div className="m-row" style={{ justifyContent: "space-between" }}>
        <Link className="m-btn" href="/m/products">
          {M_COPY.productBackToList}
        </Link>
        {canCapture ? (
          <Link
            className="m-btn"
            data-variant="primary"
            href={`/m/capture?sku=${encodeURIComponent(product.sku)}`}
          >
            {M_COPY.productShootPhotos}
          </Link>
        ) : null}
      </div>

      <section className="m-card" aria-label={M_COPY.productDetailsTitle}>
        <h1 className="m-title" style={{ marginBottom: 6 }}>
          {product.name}
        </h1>
        <p className="m-meta">
          {product.sku} · {product.collection}
        </p>
        {product.drawingSection ? <p className="m-meta">{product.drawingSection}</p> : null}
        {product.dims ? (
          <p className="m-meta" data-net-dims="true" style={{ marginTop: 8, fontWeight: 700 }}>
            {product.dims}
          </p>
        ) : null}
        <p className="m-muted" style={{ fontSize: 14, marginTop: 4 }}>
          {M_COPY.productNetDimsNote}
        </p>
        {product.msrp ? (
          <p style={{ margin: "12px 0 0", fontSize: 20, fontWeight: 700 }}>
            From {product.msrp}
          </p>
        ) : null}
      </section>

      {product.showAr && product.usdzUrl && product.glbUrl ? (
        <section className="m-card" aria-label={M_COPY.productArTitle} data-ar-section="true">
          <h2 className="m-subtitle">{M_COPY.productArTitle}</h2>
          <div className="m-row">
            {/* iOS AR Quick Look requires <img> as the first child of <a rel="ar">. */}
            <a
              rel="ar"
              href={product.usdzUrl}
              className="m-btn"
              data-variant="primary"
              data-ar-ios="true"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={arPreviewThumb}
                alt=""
                width={24}
                height={24}
                style={{ width: 24, height: 24, borderRadius: 4, objectFit: "cover" }}
              />
              <span>{M_COPY.productArIos}</span>
            </a>
            <a
              href={buildAndroidSceneViewerIntent(product.glbUrl, product.name)}
              className="m-btn"
              data-ar-android="true"
            >
              {M_COPY.productArAndroid}
            </a>
          </div>
        </section>
      ) : null}

      <section className="m-card" aria-label={M_COPY.productGalleryTitle}>
        <h2 className="m-subtitle">{M_COPY.productGalleryTitle}</h2>
        {product.gallery.length === 0 ? (
          <p className="m-muted">{M_COPY.productNoPhotos}</p>
        ) : (
          <div className="m-row">
            {product.gallery.map((url, idx) => (
              <AssetThumbButton
                key={`${url}-${idx}`}
                label={`${product.name} photo ${idx + 1}`}
                item={{ url, title: `${product.name} (${idx + 1})`, kind: "image" }}
              />
            ))}
          </div>
        )}
      </section>

      {siblings.length > 0 ? (
        <section className="m-card" aria-label={M_COPY.productSiblingsTitle}>
          <h2 className="m-subtitle">{M_COPY.productSiblingsTitle}</h2>
          <ul className="m-list">
            {siblings.map((sib) => (
              <li key={sib.id} className="m-meta">
                {sib.name}
                {sib.msrp ? ` · From ${sib.msrp}` : ""}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
