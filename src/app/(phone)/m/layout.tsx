/**
 * Phase 2 `/m` phone shell layout (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §2.3, ADR-2.3).
 *
 * - The theme comes from the `ccpatio_m_theme` cookie and is rendered on the server, so there is
 *   no flash on load.
 * - Performs NO auth of its own: layouts do not re-run on client navigation. The proxy (Layer 1)
 *   and the Layer 2 roster check in every page do that.
 * - Tabs: Home · Products · Apps. Later phases add tabs. The active tab and partner/login tab
 *   visibility come from markers each page renders (CSS `:has()`), so the shell needs no client JS.
 */
import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { M_COPY, MOBILE_THEME_COOKIE, type MobileTheme } from "@/lib/m/m-copy";
import "./m-theme.css";

export const metadata: Metadata = {
  title: { default: M_COPY.appName, template: `%s · ${M_COPY.appShortName}` },
  description: M_COPY.appDescription,
  robots: { index: false, follow: false, nocache: true },
  appleWebApp: { capable: true, title: M_COPY.appShortName, statusBarStyle: "black-translucent" },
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
  return (
    <div data-m-theme={theme} data-m-shell="true">
      <main className="m-main">{children}</main>
      <nav className="m-tabbar" aria-label="Main">
        <Link className="m-tab" data-tab="home" href="/m">
          {M_COPY.tabHome}
        </Link>
        <Link className="m-tab" data-tab="products" href="/m/products">
          {M_COPY.tabProducts}
        </Link>
        <Link className="m-tab" data-tab="apps" href="/m/apps">
          {M_COPY.tabApps}
        </Link>
      </nav>
    </div>
  );
}
