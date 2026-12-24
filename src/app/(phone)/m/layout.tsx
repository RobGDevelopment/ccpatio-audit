/**
 * Phase 2 `/m` phone shell layout (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §2.3, ADR-2.3).
 *
 * - The theme comes from the `ccpatio_m_theme` cookie and is rendered on the server, so there is
 *   no flash on load.
 * - Performs NO auth of its own: layouts do not re-run on client navigation. The proxy (Layer 1)
 *   and the Layer 2 roster check in every page do that.
 * - Tabs: Home · Products · Capture · Apps. Later phases add tabs. The active tab and partner/login tab
 *   visibility come from markers each page renders (CSS `:has()`), so the shell needs no client JS.
 */
import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import {
  ANVIL_APP_DESCRIPTION,
  ANVIL_APP_NAME,
  ANVIL_SHORT_NAME,
  ANVIL_WORKSPACE_BADGE,
} from "@/lib/brand/anvil-config";
import { OfflineQueueBanner } from "@/components/m/OfflineQueueBanner";
import { M_COPY, MOBILE_THEME_COOKIE, type MobileTheme } from "@/lib/m/m-copy";
import { mobileDeliveryPilotEnabled } from "@/server/orders/mobile-order-ops-service";
import "./m-theme.css";

export const metadata: Metadata = {
  title: { default: ANVIL_APP_NAME, template: `%s · ${ANVIL_SHORT_NAME}` },
  description: ANVIL_APP_DESCRIPTION,
  robots: { index: false, follow: false, nocache: true },
  appleWebApp: { capable: true, title: ANVIL_SHORT_NAME, statusBarStyle: "black-translucent" },
  formatDetection: { telephone: false },
  icons: {
    icon: [
      { url: "/m/icon/192", sizes: "192x192", type: "image/png" },
      { url: "/m/icon/512", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/m/icon/192", sizes: "192x192", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#0c0e12" },
    { media: "(prefers-color-scheme: light)", color: "#faf7f2" },
  ],
};

function readTheme(raw: string | undefined): MobileTheme {
  return raw === "daylight" ? "daylight" : "dark";
}

export default async function MobileLayout({ children }: { children: React.ReactNode }) {
  const theme = readTheme((await cookies()).get(MOBILE_THEME_COOKIE)?.value);
  const showOrdersTab = mobileDeliveryPilotEnabled();
  return (
    <div data-m-theme={theme} data-m-shell="true">
      <header
        data-m-brand-bar="true"
        style={{
          flex: "0 0 auto",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          padding:
            "calc(env(safe-area-inset-top) + 10px) calc(env(safe-area-inset-right) + 16px) 10px calc(env(safe-area-inset-left) + 16px)",
          borderBottom: "1px solid var(--m-border-strong)",
          background: "var(--m-bg-surface)",
        }}
      >
        <strong style={{ fontSize: 16, fontWeight: 700 }}>{ANVIL_SHORT_NAME}</strong>
        <span
          style={{
            background: "var(--m-bg-elevated)",
            border: "1px solid var(--m-border-strong)",
            borderRadius: 999,
            padding: "2px 10px",
            fontSize: 13,
            color: "var(--m-text-secondary)",
            whiteSpace: "nowrap",
          }}
        >
          {ANVIL_WORKSPACE_BADGE}
        </span>
      </header>
      <main className="m-main" style={{ paddingTop: 16 }}>
        <OfflineQueueBanner />
        {children}
      </main>
      <style
        dangerouslySetInnerHTML={{
          __html:
            '[data-m-theme]:has([data-m-active="capture"]) .m-tab[data-tab="capture"], [data-m-theme]:has([data-m-active="orders"]) .m-tab[data-tab="orders"] { color: var(--m-accent-on-primary); background: var(--m-accent-primary); }',
        }}
      />
      <nav className="m-tabbar" aria-label="Main">
        <Link className="m-tab" data-tab="home" href="/m">
          {M_COPY.tabHome}
        </Link>
        <Link className="m-tab" data-tab="products" href="/m/products">
          {M_COPY.tabProducts}
        </Link>
        <Link className="m-tab" data-tab="capture" href="/m/capture">
          {M_COPY.tabCapture}
        </Link>
        {showOrdersTab ? (
          <Link className="m-tab" data-tab="orders" href="/m/delivery">
            {M_COPY.tabOrders}
          </Link>
        ) : null}
        <Link className="m-tab" data-tab="apps" href="/m/apps">
          {M_COPY.tabApps}
        </Link>
      </nav>
    </div>
  );
}
