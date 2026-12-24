/**
 * Phase 4 `/m/docs` Docs Center: two shelves over the existing document homes (ADR-4.1).
 * Read-only (open + share) while 0097 is pending or `COLLECTION_DOCS_PICKER` is not `on`.
 */
import Link from "next/link";
import { forbidden, redirect } from "next/navigation";
import { DocPublishButton, DocShareSheetButton, DocsUploadForm } from "@/components/m/ReviewDiffCard";
import { M_COPY } from "@/lib/m/m-copy";
import { collectionDocsPickerMode, loadDocsShelves, type DocsShelfItem } from "@/server/docs/unified-docs-service";
import { CUSTOMER_DOCUMENT_TYPE_LABELS, CUSTOMER_DOCUMENT_TYPES } from "@/server/ecommerce/customer-documents";
import { canEditCatalogMerchandising } from "@/server/ecommerce/ecommerce-32-finish-roster";
import { requireMobileStaff } from "@/server/staff/m-route-auth";
import { deniedMobileTabs } from "@/server/staff/staff-access";

export const dynamic = "force-dynamic";

function ShelfList({ items, canPublish }: { items: DocsShelfItem[]; canPublish: boolean }) {
  if (items.length === 0) return <p className="m-muted">{M_COPY.docsEmptyShelf}</p>;
  return (
    <ul className="m-list" style={{ gap: 12 }}>
      {items.map((item) => (
        <li key={item.key} className="m-card" data-doc-item={item.source}>
          <div className="m-row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
            <div style={{ minWidth: 0, flex: "1 1 200px" }}>
              <p className="m-product-name" style={{ overflowWrap: "anywhere" }}>
                {item.title}
              </p>
              <p className="m-meta">
                {item.kindLabel}
                {item.collectionLabel ? ` · ${item.collectionLabel}` : ""}
                {item.appliesTo != null
                  ? ` · ${M_COPY.docsAppliesToPrefix} ${item.appliesTo} ${M_COPY.docsAppliesToSuffix}`
                  : ""}
              </p>
            </div>
            {item.source === "customer_document" ? (
              <span className="m-pill" data-doc-state={item.isPublished ? "live" : "draft"}>
                {item.isPublished ? M_COPY.docsLiveBadge : M_COPY.docsDraftBadge}
              </span>
            ) : null}
          </div>
          <div style={{ marginTop: 12, display: "grid", gap: 8 }}>
            <DocShareSheetButton title={item.title} viewPath={item.viewPath} sharePath={item.sharePath} />
            {canPublish && item.source === "customer_document" && !item.isPublished && item.versionNumber != null ? (
              <DocPublishButton documentId={item.id} versionNumber={item.versionNumber} />
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

export default async function MobileDocsPage() {
  const auth = await requireMobileStaff("/m/docs", { requiredFeature: "docs" });
  if (!auth.ok) {
    if (auth.status === 401) redirect("/m/login?next=%2Fm%2Fdocs");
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
  const shelves = await loadDocsShelves();
  const pickerOn = collectionDocsPickerMode() === "on";
  const canEdit = canEditCatalogMerchandising({
    email: auth.staff.email,
    role: null,
    embedSession: false,
    partnerSession: false,
  });
  const writesOpen = pickerOn && shelves.status === "ok" && canEdit;
  const documentTypes = CUSTOMER_DOCUMENT_TYPES.map((value) => ({ value, label: CUSTOMER_DOCUMENT_TYPE_LABELS[value] }));

  return (
    <div className="m-page" data-m-docs-status={shelves.status}>
      <span data-m-active="apps" hidden />
      {deniedTabs.map((tab) => (
        <span key={tab} data-m-deny-tab={tab} hidden />
      ))}

      <header>
        <h1 className="m-title">{M_COPY.docsTitle}</h1>
        <p className="m-muted">{M_COPY.docsSubtitle}</p>
      </header>

      {shelves.status === "pending_migration" ? (
        <p className="m-notice" data-tone="warn" data-m-migration-pending="true">
          {M_COPY.migrationPending}
        </p>
      ) : null}
      {shelves.status === "unavailable" ? (
        <p className="m-notice" data-tone="err">
          {M_COPY.docsUnavailable}
        </p>
      ) : null}
      {shelves.status === "ok" && !pickerOn ? (
        <p className="m-notice" data-m-docs-readonly="true">
          {M_COPY.docsReadonlyNotice}
        </p>
      ) : null}

      <section className="m-card" aria-labelledby="m-docs-customer">
        <h2 id="m-docs-customer" className="m-subtitle">
          {M_COPY.docsCustomerShelf}
        </h2>
        <p className="m-muted" style={{ marginBottom: 12 }}>
          {M_COPY.docsCustomerShelfNote}
        </p>
        <ShelfList items={shelves.customer} canPublish={false} />
      </section>

      <section className="m-card" aria-labelledby="m-docs-shop">
        <h2 id="m-docs-shop" className="m-subtitle">
          {M_COPY.docsShopShelf}
        </h2>
        <p className="m-muted" style={{ marginBottom: 12 }}>
          {M_COPY.docsShopShelfNote}
        </p>
        <ShelfList items={shelves.shop} canPublish={writesOpen} />
      </section>

      {shelves.collections.length > 0 ? (
        <section className="m-card" aria-labelledby="m-docs-collections">
          <h2 id="m-docs-collections" className="m-subtitle">
            {M_COPY.docsCollectionsTitle}
          </h2>
          <p className="m-muted" style={{ marginBottom: 12 }}>
            {M_COPY.docsCollectionsNote}
          </p>
          <ul className="m-list">
            {shelves.collections.slice(0, 40).map((c) => (
              <li key={c.label} className="m-row" style={{ justifyContent: "space-between" }}>
                <span style={{ overflowWrap: "anywhere" }}>{c.label}</span>
                <span className="m-meta">
                  {M_COPY.docsAppliesToPrefix} {c.appliesTo} {M_COPY.docsAppliesToSuffix}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {writesOpen ? (
        <section className="m-card" aria-labelledby="m-docs-upload">
          <h2 id="m-docs-upload" className="m-subtitle">
            {M_COPY.docsUploadTitle}
          </h2>
          <DocsUploadForm documentTypes={documentTypes} collections={shelves.collections.map((c) => c.label)} />
        </section>
      ) : null}
    </div>
  );
}
