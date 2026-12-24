/**
 * Phase 2 `/m` phone shell: the one plain-English copy dictionary for staff screens.
 * Pure (no imports), so the proxy, server components and client components can share it.
 * Also holds the pure `/m` login `next` validator, because client code must never import
 * `@/lib/internal-route-guard` (it would ship the staff email allow-lists to the browser).
 * Staff never see vendor or infrastructure names; storage is always "HUB".
 */

/** `/m` theme cookie (ADR-2.3): `dark` (default) or `daylight`, Path=/m, readable by the toggle. */
export const MOBILE_THEME_COOKIE = "ccpatio_m_theme";
export type MobileTheme = "dark" | "daylight";

/** Vendor / infrastructure words that must never appear in rendered `/m` staff UI. */
export const BANNED_STAFF_UI_JARGON = [
  "Supabase",
  "Inngest",
  "DLQ",
  "Katana",
  "QBO",
  "QuickBooks",
  "Drizzle",
  "Postgres",
  "PostgreSQL",
  "SHA-256",
  "SHA256",
] as const;

export const M_COPY = {
  appName: "CC Patio HUB",
  appShortName: "CC Patio",
  appDescription: "CC Patio HUB for showroom, shop and catalog staff.",
  storageBadge: "HUB",
  publishPracticeMode: "Website Sync: Practice Mode",
  publishLiveMode: "Website Sync: Live",
  publishPracticeDetail: "Changes stay in the HUB. Nothing is sent to the website.",
  publishLiveDetail: "Approved changes can be published to the website.",
  inventorySync: "Inventory Sync",
  inventorySyncProblem: "Inventory Sync had a problem. The team has been notified.",
  inventorySyncUnavailable: "Inventory Sync status is not available right now.",
  otpPausedNotice:
    "Email sign-in codes are paused right now. Please sign in from a showroom computer or ask Rob.",
  otpUnavailableNotice: "Sign-in is not available right now. Please try again in a few minutes.",
  otpTooManyNotice: "Too many tries. Please wait a few minutes and try again.",
  otpBadCodeNotice: "That code is not valid or has expired. Request a new one.",
  otpEmailLabel: "Work email",
  otpCodeLabel: "6-digit code",
  otpSendCode: "Send code",
  otpVerify: "Sign in",
  otpResend: "Send a new code",
  otpUseDifferentEmail: "Use a different email",
  signOut: "Sign out",
  partnerBlockedTitle: "This page is for CC Patio staff",
  partnerBlockedBody:
    "Partner accounts can't use the CC Patio staff phone app. Please keep using the Partner Portal link CC Patio sent you, on your computer.",
  partnerBlockedSwitchAccount: "Sign in with a different account",
  migrationPending: "Database upgrade pending — saving is paused.",
  tabHome: "Home",
  tabProducts: "Products",
  tabApps: "Apps",
  themeDark: "Showroom Dark",
  themeDaylight: "Arizona Daylight",
  openHighLevel: "Open the HighLevel app",
  closeViewer: "Close",
  shareFile: "Share",
  copyLink: "Copy link",
  linkCopied: "Link copied",
} as const;

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Banned words found in rendered text (case-insensitive, whole word; "SHA-256" also matches "SHA 256"). */
export function findBannedUiJargon(renderedText: string): string[] {
  const text = renderedText ?? "";
  return BANNED_STAFF_UI_JARGON.filter((term) => {
    const pattern = escapeRegExp(term).replace("-", "[-\\s]?");
    return new RegExp(`\\b${pattern}\\b`, "i").test(text);
  });
}

/**
 * Open-redirect-safe `next` for `/m/login`: only `/m` or `/m/*` (never `/m/login` itself),
 * never protocol-relative, backslash or embedded `//` forms. Anything else becomes `/m`.
 */
export function safeMobileNextTarget(raw: string | null | undefined): string {
  const value = (raw ?? "").trim();
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/m";
  if (value.slice(1).includes("//")) return "/m";
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return "/m";
  }
  if (decoded.startsWith("//") || decoded.includes("\\") || decoded.slice(1).includes("//")) return "/m";
  let parsed: URL;
  try {
    parsed = new URL(value, "https://hub.invalid");
  } catch {
    return "/m";
  }
  if (parsed.origin !== "https://hub.invalid") return "/m";
  const p = parsed.pathname;
  if (!(p === "/m" || p.startsWith("/m/"))) return "/m";
  if (p === "/m/login" || p.startsWith("/m/login/")) return "/m";
  return `${p}${parsed.search}`;
}
