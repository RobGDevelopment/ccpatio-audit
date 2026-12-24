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
  tabCapture: "Capture",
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
  captureTitle: "Capture",
  captureSubtitle: "Take full-resolution photos, stage swatches, or scan a product tag.",
  captureTargetFloorStock: "Floor stock",
  captureTargetGallery: "Product angles",
  captureTargetSwatch: "Swatch",
  captureSkuLabel: "Product SKU",
  captureSkuPlaceholder: "Example: FIN-BRV-CLB-CHA-34X34",
  captureWebsiteLabel: "Also use as the website featured photo",
  captureAngleFront: "Front",
  captureAngleThreeQuarter: "Three-quarter",
  captureAngleDetail: "Detail",
  captureAngleLifestyle: "Lifestyle",
  captureTakePhoto: "Take photo",
  captureChoosePhoto: "Choose photo",
  captureTakeSwatchPhoto: "Take swatch photo",
  captureChooseSwatchPhoto: "Choose swatch photo",
  captureUploading: "Uploading photo…",
  captureRetrying: "Connection hiccup — retrying with a fresh upload link…",
  captureSaved: "Photo saved to the HUB.",
  captureSavedWithWarning: "Photo saved to the HUB with a sharpness or size warning.",
  captureBelowRecommendedWarning:
    "Photo saved, though it is below the recommended 12 MP. Reshoot closer for sharper detail if needed.",
  captureGalleryEditRequired: "Only catalog editors can add product angle photos or swatches.",
  captureQualityAdvisoryBadge: "Advisory checks on (below 6 MP blocked)",
  captureQualityEnforceBadge: "Strict size checks on (below 12 MP blocked)",
  captureSwatchTitle: "Stage a swatch",
  captureSwatchSubtitle: "New swatches go straight to review as Pending and never overwrite certified swatches.",
  captureSwatchNameLabel: "Display name",
  captureSwatchMaterialLabel: "Material type",
  captureSwatchVendorCodeLabel: "Vendor code (optional)",
  captureSwatchSampleWidthLabel: "Sample width (in)",
  captureSwatchSampleHeightLabel: "Sample height (in)",
  captureSwatchSolid: "Solid color",
  captureSwatchRepeat: "Repeating pattern",
  captureSwatchRepeatWidthLabel: "Repeat width (in)",
  captureSwatchRepeatHeightLabel: "Repeat height (in)",
  captureSwatchSaved: "Swatch staged for review as Pending.",
  captureSwatchError413: "Photos must be 50 MB or smaller.",
  captureSwatchError415:
    "That file type is not supported. Save the photo as a JPG, PNG, or WebP (iPhone: Settings → Camera → Formats → Most Compatible).",
  captureError422: "This photo did not meet the minimum size or details check. Retake at full resolution and try again.",
  captureStoragePaused: "Photo storage is paused during this local practice check.",
  captureUploadFailed: "Could not upload the photo right now. Check your connection and try again.",
  captureGalleryTooLarge:
    "Product angle photos must be 15 MB or smaller. Shoot at 12 MP (not 48 MP) or choose a smaller original.",
  captureSaveFailed: "The photo uploaded, but it could not be added to the product right now. Please try again.",
  captureRequestTooLarge: "Upload request is too large.",
  captureInvalidRequest: "Something went wrong with that upload. Please try again.",
  captureInvalidSku: "Enter a valid product SKU.",
  captureInvalidSlot: "Choose a valid photo angle.",
  captureSignInAgain: "Please sign in again to continue.",
  captureMaterialSunbrella: "Sunbrella fabric",
  captureMaterialUltraleather: "Ultraleather",
  captureMaterialDekton: "Dekton stone",
  captureMaterialPowder: "Powder coat",
  captureMaterialAddon: "Add-on material",
  scannerOpenButton: "Scan tag",
  scannerTitle: "Scan barcode or QR",
  scannerTorchOn: "Flashlight on",
  scannerTorchOff: "Flashlight",
  scannerTorchUnavailable: "Flashlight unavailable",
  scannerManualLabel: "Or enter SKU manually",
  scannerManualPlaceholder: "Example: FIN-BRV-SWG-96X32",
  scannerLookupButton: "Look up SKU",
  scannerChecking: "Looking up product…",
  scannerNotFound: "No product matched that code. Check the SKU and try again.",
  scannerCameraError: "Camera preview could not start. Enter the SKU manually below.",
  scannerScanningHint: "Point the camera at a barcode or QR tag.",
  productBackToList: "Back to Products",
  productShootPhotos: "Shoot photos",
  productDetailsTitle: "Product details",
  productGalleryTitle: "Photos",
  productNoPhotos: "No photos yet.",
  productArTitle: "1:1 real-size patio preview",
  productArIos: "View in your space (iPhone)",
  productArAndroid: "View in your space (Android)",
  productSiblingsTitle: "Related listings for this SKU",
  productNetDimsNote: "Sizes shown are the furniture itself, not the shipping crate.",
  productUnavailable: "This product is not available right now. Please try again in a minute.",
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

/** Matches `SKU_PATTERN` in `src/lib/product-image-url.ts`. */
export const MOBILE_SKU_PARAM_REGEX = /^[A-Z0-9][A-Z0-9._-]{0,79}$/;

/** True only for single-segment SKUs safe to route to `/m/products/[sku]`. */
export function isMobileSkuParam(raw: string | null | undefined): boolean {
  return typeof raw === "string" && MOBILE_SKU_PARAM_REGEX.test(raw) && !raw.includes("..");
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
