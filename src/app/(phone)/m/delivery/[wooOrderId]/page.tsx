/**
 * Phase 5 `/m/delivery/[wooOrderId]` detail screen.
 *
 * Exact Phase 2.6 Layer 2 guard order FIRST, then pilot check (`notFound()`).
 * Renders net furniture dims, HighLevel hand-off bar (`tel:` / `sms:` / HighLevel),
 * QC checklist, crate audit delta card, proof photo capture, and status update confirm sheet.
 */
import Link from "next/link";
import { forbidden, notFound, redirect } from "next/navigation";
import { DeliveryOrderOpsClient } from "@/components/m/OfflineQueueBanner";
import { buildGhlMobileHandoff } from "@/lib/m/ghl-mobile-handoff";
import { M_COPY, safeMobileNextTarget } from "@/lib/m/m-copy";
import {
  loadMobileOrder,
  mobileDeliveryPilotEnabled,
  mobileOrderOpsWriteMode,
} from "@/server/orders/mobile-order-ops-service";
import { requireMobileStaff } from "@/server/staff/m-route-auth";
import { deniedMobileTabs } from "@/server/staff/staff-access";

export const dynamic = "force-dynamic";

export default async function MobileDeliveryDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ wooOrderId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { wooOrderId } = await params;
  const auth = await requireMobileStaff("/m/delivery/[wooOrderId]", { requiredFeature: "orders_delivery" });
  if (!auth.ok) {
    if (auth.status === 401) {
      const nextPath = safeMobileNextTarget(`/m/delivery/${encodeURIComponent(wooOrderId)}`);
      redirect(`/m/login?next=${encodeURIComponent(nextPath)}`);
    }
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

  if (!mobileDeliveryPilotEnabled()) notFound();

  const loaded = await loadMobileOrder(wooOrderId, { viewerRole: auth.staff.role });
  if (loaded.status === "not_found") notFound();

  const deniedTabs = deniedMobileTabs(auth.staff.features);
  const query = await searchParams;
  const rawConfirm = Array.isArray(query.confirm) ? query.confirm[0] : query.confirm;
  const writeMode = mobileOrderOpsWriteMode();

  if (loaded.status === "unavailable") {
    return (
      <div className="m-page">
        <span data-m-active="orders" hidden />
        {deniedTabs.map((tab) => (
          <span key={tab} data-m-deny-tab={tab} hidden />
        ))}
        <Link className="m-btn" href="/m/delivery">
          {M_COPY.ordersBackToList}
        </Link>
        <p className="m-notice" data-tone="err">
          {M_COPY.ordersUnavailable}
        </p>
      </div>
    );
  }

  const { order } = loaded;
  const handoff = buildGhlMobileHandoff({
    contactId: order.ghlContactId,
    opportunityId: order.ghlOpportunityId,
    phone: order.piiMasked ? null : order.customerPhone,
  });

  return (
    <div className="m-page" data-m-delivery-detail={order.wooOrderId}>
      <span data-m-active="orders" hidden />
      {deniedTabs.map((tab) => (
        <span key={tab} data-m-deny-tab={tab} hidden />
      ))}

      <div>
        <Link className="m-btn" href="/m/delivery">
          {M_COPY.ordersBackToList}
        </Link>
      </div>

      <header>
        <h1 className="m-title">WOO-#{order.wooOrderId}</h1>
        <p className="m-muted">
          {order.fulfillmentLabel} · {order.stageLabel}
        </p>
        {order.trackingOrBol ? <p className="m-meta">{order.trackingOrBol}</p> : null}
      </header>

      {loaded.sidecarStatus === "pending_migration" ? (
        <p className="m-notice" data-tone="warn" data-m-migration-pending="true">
          {M_COPY.migrationPending}
        </p>
      ) : null}

      {writeMode !== "live" ? (
        <p className="m-notice" data-m-orders-log-mode="true">
          {M_COPY.ordersLogModeNotice}
        </p>
      ) : null}

      {order.piiMasked ? (
        <p className="m-notice" data-m-pii-masked="true">
          {M_COPY.ordersPiiMaskedNotice}
          {order.cityZip ? ` ${order.cityZip}` : ""}
        </p>
      ) : null}

      <section className="m-card" aria-labelledby="m-order-lines">
        <h2 id="m-order-lines" className="m-subtitle">{M_COPY.ordersLinesTitle}</h2>
        <p className="m-muted" style={{ marginBottom: 10 }}>{M_COPY.productNetDimsNote}</p>
        {order.lines.length === 0 ? (
          <p className="m-muted">{M_COPY.ordersNoLines}</p>
        ) : (
          <ul className="m-list">
            {order.lines.map((line, i) => (
              <li
                key={`${line.sku ?? line.name}-${i}`}
                style={{
                  borderTop: i > 0 ? "1px solid var(--m-border-strong)" : undefined,
                  paddingTop: i > 0 ? 10 : 0,
                }}
              >
                <p className="m-product-name">
                  {line.qty && line.qty > 1 ? `${line.qty}× ` : ""}
                  {line.name}
                </p>
                {line.sku ? <p className="m-meta">{line.sku}</p> : null}
                {line.netDimsLabel ? <p className="m-meta">{line.netDimsLabel}</p> : null}
                {line.finishes.length > 0 ? (
                  <p className="m-meta">
                    {line.finishes.map((f) => `${f.slot}: ${f.label}`).join(" · ")}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="m-card" data-m-handoff-card="true" aria-labelledby="m-handoff-heading">
        <h2 id="m-handoff-heading" className="m-subtitle">{M_COPY.ordersHandoffTitle}</h2>
        {!order.piiMasked && order.customerName ? (
          <p data-m-customer-name="true" style={{ margin: "0 0 8px", fontWeight: 700 }}>{order.customerName}</p>
        ) : null}
        {!order.piiMasked && order.streetAddress ? (
          <p className="m-meta" data-m-customer-street="true" style={{ marginBottom: 4 }}>{order.streetAddress}</p>
        ) : null}
        {order.cityZip ? (
          <p className="m-meta" style={{ marginBottom: 10 }}>{order.cityZip}</p>
        ) : null}
        <div className="m-row">
          <a
            className="m-btn"
            href={handoff.primaryUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            {M_COPY.ordersOpenInHighLevel}
          </a>
          {handoff.telHref ? (
            <a className="m-btn" href={handoff.telHref}>
              {M_COPY.ordersCallCustomer}
            </a>
          ) : null}
          {handoff.smsHref ? (
            <a className="m-btn" href={handoff.smsHref}>
              {M_COPY.ordersTextCustomer}
            </a>
          ) : null}
        </div>
      </section>

      <DeliveryOrderOpsClient
        wooOrderId={order.wooOrderId}
        writeMode={writeMode}
        hasGhlContact={Boolean(order.ghlContactId)}
        solverLegacy={order.solverLegacySummary}
        solverAuto={order.solverAutoSummary}
        statusPreviewSubject={order.statusPreview.subject}
        statusPreviewBody={order.statusPreview.plainText}
        proofs={order.proofs}
        initialConfirmOpen={rawConfirm === "1"}
      />
    </div>
  );
}
