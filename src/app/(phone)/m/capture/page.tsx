/**
 * Phase 3 `/m/capture` hub: floor-stock photo, 4-angle product gallery,
 * physical swatch staging, and progressive barcode/QR tag scanner.
 */
import { and, eq, isNull } from "drizzle-orm";
import Link from "next/link";
import { forbidden, redirect } from "next/navigation";
import { BarcodeScannerModal, type ResolveSkuResult } from "@/components/m/BarcodeScannerModal";
import { GuidedCameraCapture } from "@/components/m/GuidedCameraCapture";
import { SwatchCaptureForm } from "@/components/m/SwatchCaptureForm";
import { qualityGateMode } from "@/lib/camera/quality-thresholds";
import { isMobileSkuParam, M_COPY } from "@/lib/m/m-copy";
import { getDb } from "@/server/db/client";
import { ecommerce_listings, sku_mappings } from "@/server/db/schema";
import { canEditCatalogMerchandising } from "@/server/ecommerce/ecommerce-32-finish-roster";
import { requireMobileStaff } from "@/server/staff/m-route-auth";
import { deniedMobileTabs } from "@/server/staff/staff-access";

export const dynamic = "force-dynamic";

function extractSkuCandidate(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return "";
  const urlMatch = /\/m\/products\/([^/?#]+)/i.exec(trimmed);
  if (urlMatch?.[1]) {
    try {
      return decodeURIComponent(urlMatch[1]).trim().toUpperCase();
    } catch {
      return "";
    }
  }
  return trimmed.toUpperCase();
}

async function resolveScannedSkuAction(rawInput: string): Promise<ResolveSkuResult> {
  "use server";
  const auth = await requireMobileStaff("/m/capture", { requiredFeature: "capture" });
  if (!auth.ok) {
    return {
      ok: false,
      error:
        auth.reason === "feature_not_granted"
          ? M_COPY.featureNotGrantedBody
          : auth.reason === "access_unavailable"
            ? M_COPY.accessUnavailableBody
            : M_COPY.captureSignInAgain,
    };
  }

  const candidate = extractSkuCandidate(rawInput);
  if (!isMobileSkuParam(candidate)) {
    return { ok: false, error: M_COPY.scannerNotFound };
  }

  try {
    const db = getDb();
    const [mapping] = await db
      .select({ sku: sku_mappings.global_sku })
      .from(sku_mappings)
      .where(eq(sku_mappings.global_sku, candidate))
      .limit(1);
    if (!mapping) return { ok: false, error: M_COPY.scannerNotFound };

    const [listing] = await db
      .select({
        sku: ecommerce_listings.global_sku,
        name: ecommerce_listings.product_name,
        displayTitle: ecommerce_listings.storefront_display_title,
      })
      .from(ecommerce_listings)
      .where(
        and(
          eq(ecommerce_listings.global_sku, mapping.sku),
          isNull(ecommerce_listings.archived_at),
        ),
      )
      .limit(1);

    if (!listing || !isMobileSkuParam(listing.sku)) {
      return { ok: false, error: M_COPY.scannerNotFound };
    }
    return {
      ok: true,
      globalSku: listing.sku,
      productName: listing.displayTitle?.trim() || listing.name?.trim() || listing.sku,
    };
  } catch {
    return { ok: false, error: M_COPY.productUnavailable };
  }
}

export default async function MobileCapturePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const auth = await requireMobileStaff("/m/capture", { requiredFeature: "capture" });
  if (!auth.ok) {
    if (auth.status === 401) redirect("/m/login?next=%2Fm%2Fcapture");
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

  const deniedTabs = deniedMobileTabs(auth.staff.features);
  const params = await searchParams;
  const rawSku = Array.isArray(params.sku) ? params.sku[0] : params.sku;
  const initialSku = rawSku && isMobileSkuParam(rawSku.trim().toUpperCase())
    ? rawSku.trim().toUpperCase()
    : "";
  const canEdit = canEditCatalogMerchandising({
    email: auth.staff.email,
    role: null,
    embedSession: false,
    partnerSession: false,
  });
  const mode = qualityGateMode();

  return (
    <div className="m-page">
      <span data-m-active="capture" hidden />
      {deniedTabs.map((tab) => (
        <span key={tab} data-m-deny-tab={tab} hidden />
      ))}

      <header className="m-row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <div style={{ minWidth: 0, flex: "1 1 200px" }}>
          <h1 className="m-title">{M_COPY.captureTitle}</h1>
          <p className="m-muted">{M_COPY.captureSubtitle}</p>
        </div>
        <BarcodeScannerModal resolveSku={resolveScannedSkuAction} />
      </header>

      <GuidedCameraCapture
        initialSku={initialSku}
        canEditGallery={canEdit}
        qualityMode={mode}
      />

      <SwatchCaptureForm canEditSwatch={canEdit} />
    </div>
  );
}
