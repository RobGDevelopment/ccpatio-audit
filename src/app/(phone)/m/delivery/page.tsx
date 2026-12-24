/**
 * Phase 5 `/m/delivery` list screen.
 *
 * Exact Phase 2.6 Layer 2 guard order FIRST:
 *   401 -> /m/login?next=%2Fm%2Fdelivery
 *   partner_isolated -> CC Patio restricted page
 *   access_unavailable -> retry card
 *   feature_not_granted -> forbidden()
 * Then `if (!mobileDeliveryPilotEnabled()) notFound();`.
 *
 * Reads `ecommerce_order_mirrors` strictly read-only (`LIMIT 25`).
 */
import Link from "next/link";
import { forbidden, notFound, redirect } from "next/navigation";
import { M_COPY } from "@/lib/m/m-copy";
import {
  isEcomFulfillmentMode,
  type EcomFulfillmentMode,
} from "@/server/ecommerce/ecom-order-stage";
import {
  listMobileOrders,
  mobileDeliveryPilotEnabled,
  mobileOrderOpsWriteMode,
} from "@/server/orders/mobile-order-ops-service";
import { requireMobileStaff } from "@/server/staff/m-route-auth";
import { deniedMobileTabs } from "@/server/staff/staff-access";

export const dynamic = "force-dynamic";

const LANE_FILTERS: Array<{ mode: EcomFulfillmentMode; label: string }> = [
  { mode: "FACTORY_DELIVERY_TEAM", label: M_COPY.ordersLaneWhiteGlove },
  { mode: "FEDEX_LTL", label: M_COPY.ordersLaneFedexLtl },
  { mode: "SCOTTSDALE_PICKUP", label: M_COPY.ordersLaneScottsdale },
  { mode: "SOLANA_BEACH_PICKUP", label: M_COPY.ordersLaneSolanaBeach },
  { mode: "FACTORY_WILL_CALL_PHOENIX", label: M_COPY.ordersLanePhoenixWillCall },
];

export default async function MobileDeliveryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const auth = await requireMobileStaff("/m/delivery", { requiredFeature: "orders_delivery" });
  if (!auth.ok) {
    if (auth.status === 401) redirect("/m/login?next=%2Fm%2Fdelivery");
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

  const params = await searchParams;
  const rawLane = Array.isArray(params.lane) ? params.lane[0] : params.lane;
  const lane = rawLane && isEcomFulfillmentMode(rawLane) ? rawLane : null;
  const rawAttention = Array.isArray(params.attention) ? params.attention[0] : params.attention;
  const needsAttention = rawAttention === "1";
  const rawCursor = Array.isArray(params.cursor) ? params.cursor[0] : params.cursor;
  const cursor = typeof rawCursor === "string" ? rawCursor : null;

  const deniedTabs = deniedMobileTabs(auth.staff.features);
  const result = await listMobileOrders({
    lane,
    needsAttention,
    cursor,
    viewerRole: auth.staff.role,
  });
  const writeMode = mobileOrderOpsWriteMode();

  const nextHref = result.nextCursor
    ? `/m/delivery?${new URLSearchParams({
        ...(lane ? { lane } : {}),
        ...(needsAttention ? { attention: "1" } : {}),
        cursor: result.nextCursor,
      }).toString()}`
    : null;

  return (
    <div className="m-page" data-m-delivery-status={result.sidecarStatus}>
      <span data-m-active="orders" hidden />
      {deniedTabs.map((tab) => (
        <span key={tab} data-m-deny-tab={tab} hidden />
      ))}

      <header>
        <h1 className="m-title">{M_COPY.ordersTitle}</h1>
        <p className="m-muted">{M_COPY.ordersSubtitle}</p>
      </header>

      {result.sidecarStatus === "pending_migration" ? (
        <p className="m-notice" data-tone="warn" data-m-migration-pending="true">
          {M_COPY.migrationPending}
        </p>
      ) : null}

      {writeMode !== "live" ? (
        <p className="m-notice" data-m-orders-log-mode="true">
          {M_COPY.ordersLogModeNotice}
        </p>
      ) : null}

      <nav className="m-row" aria-label="Fulfillment lanes" style={{ gap: 8 }}>
        <Link
          className="m-btn"
          href="/m/delivery"
          data-variant={!lane && !needsAttention ? "primary" : undefined}
        >
          {M_COPY.ordersFilterAll}
        </Link>
        <Link
          className="m-btn"
          href="/m/delivery?attention=1"
          data-variant={needsAttention ? "primary" : undefined}
        >
          {M_COPY.ordersFilterNeedsAttention}
        </Link>
        {LANE_FILTERS.map((item) => (
          <Link
            key={item.mode}
            className="m-btn"
            href={`/m/delivery?lane=${item.mode}`}
            data-variant={lane === item.mode ? "primary" : undefined}
            data-lane-filter={item.mode}
          >
            {item.label}
          </Link>
        ))}
      </nav>

      {result.status === "unavailable" ? (
        <p className="m-notice" data-tone="err">
          {M_COPY.ordersUnavailable}
        </p>
      ) : result.orders.length === 0 ? (
        <p className="m-muted">{M_COPY.ordersEmptyList}</p>
      ) : (
        <ul className="m-list">
          {result.orders.map((order) => (
            <li key={order.id} className="m-card" data-order-card={order.wooOrderId}>
              <div className="m-row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
                <div style={{ minWidth: 0, flex: "1 1 180px" }}>
                  <p className="m-product-name">WOO-#{order.wooOrderId}</p>
                  <p className="m-meta">
                    {order.fulfillmentLabel} · {order.stageLabel}
                  </p>
                  {order.customerLabel ? (
                    <p className="m-meta" data-m-customer-label="true">{order.customerLabel}</p>
                  ) : null}
                </div>
                {order.needsAttention ? (
                  <span className="m-pill">
                    <span className="m-dot" data-tone="amber" />
                    <span className="m-tone-amber">{M_COPY.ordersFilterNeedsAttention}</span>
                  </span>
                ) : null}
              </div>
              <div style={{ marginTop: 12 }}>
                <Link
                  className="m-btn"
                  data-block="true"
                  href={`/m/delivery/${encodeURIComponent(order.wooOrderId)}`}
                >
                  Open WOO-#{order.wooOrderId}
                </Link>
              </div>
            </li>
          ))}
        </ul>
      )}

      {nextHref ? (
        <Link className="m-btn" data-block="true" href={nextHref}>
          {M_COPY.ordersNextPage}
        </Link>
      ) : null}
    </div>
  );
}
