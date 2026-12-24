/**
 * Phase 5 `/m/open` GoHighLevel deep-link resolver.
 *
 * Internal staff only (every partner gets terminal 403). Preserves query string across
 * `/m/login?next=` via `safeMobileNextTarget()`.
 */
import Link from "next/link";
import { forbidden, redirect } from "next/navigation";
import { buildGhlMobileHandoff, isSafeGhlRecordId } from "@/lib/m/ghl-mobile-handoff";
import { M_COPY, safeMobileNextTarget } from "@/lib/m/m-copy";
import {
  isValidWooOrderId,
  loadMobileOrder,
  mobileDeliveryPilotEnabled,
} from "@/server/orders/mobile-order-ops-service";
import { requireMobileStaff } from "@/server/staff/m-route-auth";
import { deniedMobileTabs } from "@/server/staff/staff-access";

export const dynamic = "force-dynamic";

function buildNextQuery(params: Record<string, string | string[] | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    const val = Array.isArray(v) ? v[0] : v;
    if (typeof val === "string" && val.length > 0 && val.length <= 128) {
      qs.set(k, val);
    }
  }
  const encoded = qs.toString();
  return safeMobileNextTarget(encoded ? `/m/open?${encoded}` : "/m/open");
}

export default async function MobileOpenPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const auth = await requireMobileStaff("/m/open", { requiredFeature: "orders_delivery" });
  if (!auth.ok) {
    if (auth.status === 401) {
      const nextTarget = buildNextQuery(params);
      redirect(`/m/login?next=${encodeURIComponent(nextTarget)}`);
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

  const deniedTabs = deniedMobileTabs(auth.staff.features);
  const rawOrder = Array.isArray(params.wooOrderId) ? params.wooOrderId[0] : params.wooOrderId;
  const rawContact = Array.isArray(params.contactId) ? params.contactId[0] : params.contactId;
  const rawOpp = Array.isArray(params.opportunityId) ? params.opportunityId[0] : params.opportunityId;

  const pilotOn = mobileDeliveryPilotEnabled();
  const orderResult =
    rawOrder && isValidWooOrderId(rawOrder)
      ? await loadMobileOrder(rawOrder, { viewerRole: auth.staff.role })
      : null;

  const matchedOrder = orderResult && orderResult.status === "ok" ? orderResult.order : null;
  const contactId = matchedOrder?.ghlContactId ?? (isSafeGhlRecordId(rawContact) ? rawContact : null);
  const opportunityId =
    matchedOrder?.ghlOpportunityId ?? (isSafeGhlRecordId(rawOpp) ? rawOpp : null);
  const handoff =
    contactId || opportunityId
      ? buildGhlMobileHandoff({
          contactId,
          opportunityId,
          phone: matchedOrder && !matchedOrder.piiMasked ? matchedOrder.customerPhone : null,
        })
      : null;

  return (
    <div className="m-page" data-m-open-page="true">
      <span data-m-active="orders" hidden />
      {deniedTabs.map((tab) => (
        <span key={tab} data-m-deny-tab={tab} hidden />
      ))}

      <header>
        <h1 className="m-title">{M_COPY.ordersOpenTitle}</h1>
        <p className="m-muted">{M_COPY.ordersOpenSubtitle}</p>
      </header>

      {handoff ? (
        <section className="m-card" style={{ display: "grid", gap: 12 }}>
          {matchedOrder ? (
            <div>
              <p className="m-product-name">WOO-#{matchedOrder.wooOrderId}</p>
              <p className="m-meta">
                {matchedOrder.fulfillmentLabel} · {matchedOrder.stageLabel}
              </p>
            </div>
          ) : null}
          <a
            className="m-btn"
            data-variant="primary"
            data-block="true"
            href={handoff.primaryUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            {M_COPY.ordersOpenInHighLevel}
          </a>
          {matchedOrder && pilotOn ? (
            <Link
              className="m-btn"
              data-block="true"
              href={`/m/delivery/${encodeURIComponent(matchedOrder.wooOrderId)}`}
            >
              {M_COPY.ordersOpenOrderInHub}
            </Link>
          ) : null}
          {handoff.telHref ? (
            <a className="m-btn" data-block="true" href={handoff.telHref}>
              {M_COPY.ordersCallCustomer}
            </a>
          ) : null}
          {handoff.smsHref ? (
            <a className="m-btn" data-block="true" href={handoff.smsHref}>
              {M_COPY.ordersTextCustomer}
            </a>
          ) : null}
        </section>
      ) : (
        <p className="m-notice" data-tone="warn">
          {M_COPY.ordersOpenNotFound}
        </p>
      )}

      <Link className="m-btn" data-block="true" href="/m">
        {M_COPY.backToHome}
      </Link>
    </div>
  );
}
