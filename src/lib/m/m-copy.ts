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
  teamAccessTitle: "Team Access",
  teamAccessDescription: "Match the staff list with HighLevel and remove anyone who left.",
  teamAccessRefreshButton: "Refresh Team Access",
  teamAccessRefreshing: "Checking HighLevel…",
  teamAccessPracticeModeNote: "Practice run is on. Nothing in the staff list will be changed.",
  teamAccessLiveModeNote: "Live mode is on. Staff who left HighLevel will lose access right away.",
  teamAccessNoChanges: "Everyone on the staff list is still in HighLevel. Nothing changed.",
  teamAccessPracticePrefix: "Practice run: these people would lose access:",
  teamAccessRemovedPrefix: "Removed from the staff list:",
  teamAccessConfirmLabel: "I confirm removing more than 40% of linked staff",
  teamAccessNotAuthorized: "Only active Exec Admins can refresh team access.",
  teamAccessUnexpectedError: "Team Access check could not finish. Nothing was changed.",
  teamAccessAbortGhlFetchFailed: "HighLevel could not be reached. Nothing was changed.",
  teamAccessAbortGhlEmpty: "HighLevel returned an empty staff list. Nothing was changed.",
  teamAccessAbortGhlTooFewInternal: "HighLevel returned too few CC Patio staff accounts. Nothing was changed.",
  teamAccessAbortGhlPaginated: "HighLevel returned only part of the staff list. Nothing was changed.",
  teamAccessAbortRosterTooLarge: "The staff list is too large for an automatic refresh. Nothing was changed.",
  teamAccessAbortRemovalRatioExceeded:
    "More than 40% of linked staff would be removed. Stopped for safety — nothing was changed.",
  teamAccessAbortRemovalRatioSuperAdminHint:
    "More than 40% of linked staff would be removed. Check the box below and tap Refresh Team Access again to confirm.",
  featureProducts: "Products",
  featureCapture: "Capture",
  featureDocs: "Docs",
  featureReview: "Review",
  featureOrdersDelivery: "Orders & Delivery",
  featureFeedsSentinel: "Feeds & Sentinel",
  featureNotGrantedTitle: "Tool not enabled",
  featureNotGrantedBody: "Your account doesn't have access to this tool — ask a SuperAdmin.",
  accessUnavailableTitle: "Access check paused",
  accessUnavailableBody: "Your tools could not be checked right now. Try again.",
  backToHome: "Back to Home",
  teamTitle: "People & Tools",
  teamCardDescription: "Invite @ccpatio.com staff and choose which tools each person can use.",
  teamCardLink: "Manage People & Tools",
  teamInviteTitle: "Invite someone (@ccpatio.com)",
  teamInviteEmailLabel: "Work email (@ccpatio.com)",
  teamInviteNameLabel: "Display name",
  teamInviteToolsLabel: "Tools this person can use",
  teamInviteSubmit: "Send invite",
  teamInviteNoEmailSent: "No email is sent. Tell them to sign in on their phone with their 6-digit code.",
  teamRosterTitle: "Team list",
  teamRosterTooLarge: "The staff list is too large to manage on this screen.",
  teamPathProtected: "Protected",
  teamPathHighLevel: "HighLevel",
  teamPathInvited: "Invited",
  teamPathUnprovisioned: "Needs a SuperAdmin invite",
  teamStatusActive: "Active",
  teamStatusInactive: "Off",
  teamDeactivatedBySuperAdmin: "Switched off by a SuperAdmin",
  teamDeactivatedByHighLevel: "Removed in HighLevel",
  teamReactivateGhlHint: "Add them back in HighLevel first, or the next live Team Access refresh will remove them again.",
  teamSaveTools: "Save tools",
  teamUseRoleDefaults: "Use role defaults",
  teamSwitchOff: "Switch off",
  teamSwitchBackOn: "Switch back on",
  teamUsingRoleDefaults: "Using role defaults",
  teamBackToApps: "Back to Apps",
  teamBannerInvited: "Person invited and tools saved.",
  teamBannerFeaturesUpdated: "Tools updated.",
  teamBannerDeactivated: "Account switched off. Access ends on the next request.",
  teamBannerReactivated: "Account switched back on.",
  teamBannerPendingMigration: "Database upgrade pending — saving is paused.",
  teamBannerNotSuperAdmin: "Only an internal SuperAdmin can manage People & Tools.",
  teamBannerBadEmail: "Enter a valid email address.",
  teamBannerBadName: "Enter a display name between 1 and 80 characters.",
  teamBannerNotCcpatio: "Only @ccpatio.com addresses can be invited.",
  teamBannerReserved: "That system address cannot be invited.",
  teamBannerPartner: "Partner accounts cannot be invited to the staff phone app.",
  teamBannerAlreadyInHighLevel: "That person is already in HighLevel — use Save tools below instead.",
  teamBannerAlreadyInvitedInactive: "That person was already invited and is switched off — use Switch back on.",
  teamBannerAlreadyInvited: "That person already has an active invite — update their tools below.",
  teamBannerProtectedTarget: "Protected accounts cannot be edited or switched off here.",
  teamBannerSelfTarget: "You cannot edit or switch off your own account here.",
  teamBannerNoFeatures: "Pick at least one tool before saving.",
  teamBannerNotFound: "That account could not be found.",
  teamBannerRosterTooLarge: "The staff list is too large to manage on this screen.",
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
