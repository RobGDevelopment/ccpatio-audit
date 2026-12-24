/**
 * Phase 2 `/m/apps` (internal staff only).
 * docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §2.3, ADR-2.3, ADR-2.5.
 *
 * - External partners get the Partner-Restricted message (Layer 1 already answers 403).
 * - Theme toggle: a server action sets `ccpatio_m_theme` (Path=/m, 1 year, not HttpOnly).
 * - Inventory Sync detail: bounded `katana_sync_meta` read (LIMIT 1) with `syncError` wired in.
 * - "Open the HighLevel app" link only (the GHL hand-off builder ships with Phase 5).
 * - Sign out clears the first-party `ccpatio_m_session` cookie with the same attributes as
 *   POST /api/auth/otp/logout, then returns to `/m/login`.
 * - Phase 4: Docs and Review tiles, shown only for people with the `docs` / `review` tool;
 *   internal catalog approvers also see the number of review cards waiting.
 * - Phase 6: Feeds tile and its "Storefront Quality & Feeds" card, shown only with the
 *   `feeds_sentinel` tool (bounded read-only counts; never throws).
 */
import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { TeamAccessRefresh, type TeamAccessActionState } from "@/components/m/TeamAccessRefresh";
import { ANVIL_ATTRIBUTION } from "@/lib/brand/anvil-config";
import { findBannedUiJargon, M_COPY, MOBILE_THEME_COOKIE, type MobileTheme } from "@/lib/m/m-copy";
import { getDb } from "@/server/db/client";
import { katana_sync_meta } from "@/server/db/schema";
import { listReviewBuckets, pendingReviewCount } from "@/server/ecommerce/catalog-review-queue";
import {
  isInternalOffboardSuperAdmin,
  offboardSyncMode,
  type OffboardAbortReason,
} from "@/server/staff/ghl-offboard-policy";
import { refreshTeamAccess } from "@/server/staff/ghl-staff-sync";
import { requireMobileStaff } from "@/server/staff/m-route-auth";
import {
  FEED_EXCLUSION_REASON_COPY,
  loadFeedsDiagnostics,
  type FeedExclusionReason,
  type FeedsDiagnosticsResult,
} from "@/server/seo/public-catalog-feeds";
import { deniedMobileTabs } from "@/server/staff/staff-access";
import { STANDALONE_STAFF_SESSION_COOKIE } from "@/server/staff/staff-auth";
import {
  formatHubSyncAge,
  hubSyncAgeMs,
  resolveHubSyncBadge,
  sanitizeShowroomSyncWarning,
} from "@/server/stock/hub-sync-freshness";

export const dynamic = "force-dynamic";

const HIGHLEVEL_APP_URL = "https://app.gohighlevel.com/";
const THEME_MAX_AGE_SEC = 60 * 60 * 24 * 365;

async function setThemeAction(formData: FormData) {
  "use server";
  const auth = await requireMobileStaff("/m/apps");
  if (!auth.ok) return;
  const raw = formData.get("theme");
  const theme: MobileTheme = raw === "daylight" ? "daylight" : "dark";
  (await cookies()).set(MOBILE_THEME_COOKIE, theme, {
    path: "/m",
    sameSite: "lax",
    secure: true,
    httpOnly: false,
    maxAge: THEME_MAX_AGE_SEC,
  });
}

function abortMessageFor(reason: OffboardAbortReason, canConfirmLarge: boolean): string {
  switch (reason) {
    case "ghl_fetch_failed":
      return M_COPY.teamAccessAbortGhlFetchFailed;
    case "ghl_empty":
      return M_COPY.teamAccessAbortGhlEmpty;
    case "ghl_too_few_internal":
      return M_COPY.teamAccessAbortGhlTooFewInternal;
    case "ghl_paginated":
      return M_COPY.teamAccessAbortGhlPaginated;
    case "roster_too_large":
      return M_COPY.teamAccessAbortRosterTooLarge;
    case "removal_ratio_exceeded":
      return canConfirmLarge
        ? M_COPY.teamAccessAbortRemovalRatioSuperAdminHint
        : M_COPY.teamAccessAbortRemovalRatioExceeded;
  }
}

async function refreshTeamAccessAction(
  _prevState: TeamAccessActionState,
  formData: FormData,
): Promise<TeamAccessActionState> {
  "use server";
  const auth = await requireMobileStaff("/m/apps");
  if (!auth.ok || auth.staff.role !== "exec_admin") {
    return { status: "error", message: M_COPY.teamAccessNotAuthorized };
  }
  const confirmLargeRemoval = formData.get("confirmLargeRemoval") === "1";
  try {
    const out = await refreshTeamAccess({
      staffId: auth.staff.staffId,
      confirmLargeRemoval,
    });
    if (!out.ok) {
      return { status: "error", message: M_COPY.teamAccessNotAuthorized };
    }
    const offboard = out.result.offboard;
    if (!offboard) {
      return { status: "error", message: M_COPY.teamAccessUnexpectedError };
    }
    const canConfirmLarge = isInternalOffboardSuperAdmin(auth.staff.email);
    if (offboard.plan.status === "abort") {
      return {
        status: "abort",
        message: abortMessageFor(offboard.plan.reason, canConfirmLarge),
        needsLargeRemovalConfirm:
          offboard.plan.reason === "removal_ratio_exceeded" && canConfirmLarge,
      };
    }
    return {
      status: "done",
      mode: offboard.mode,
      names: offboard.plan.candidates.map((c) => c.displayName),
      removed: offboard.mode === "live" ? offboard.removed : 0,
    };
  } catch {
    return { status: "error", message: M_COPY.teamAccessUnexpectedError };
  }
}

async function signOutAction() {
  "use server";
  (await cookies()).set(STANDALONE_STAFF_SESSION_COOKIE, "", {
    path: "/",
    sameSite: "lax",
    secure: true,
    httpOnly: true,
    maxAge: 0,
  });
  redirect("/m/login");
}

/** Feed readiness counts for people with the Feeds tool (bounded, read-only; never throws). */
async function loadFeedsCard(show: boolean): Promise<FeedsDiagnosticsResult | null> {
  if (!show) return null;
  try {
    return await loadFeedsDiagnostics();
  } catch {
    return { status: "unavailable" };
  }
}

/** Pending review cards for internal approvers only (bounded, read-only; never throws). */
async function loadPendingReviewBadge(show: boolean): Promise<number | null> {
  if (!show) return null;
  try {
    const out = await listReviewBuckets();
    return out.status === "ok" ? pendingReviewCount(out.buckets) : null;
  } catch {
    return null;
  }
}

async function loadSyncDetail(nowMs: number) {
  try {
    const [row] = await getDb()
      .select({ lastSyncedAt: katana_sync_meta.last_synced_at, lastError: katana_sync_meta.last_error })
      .from(katana_sync_meta)
      .where(eq(katana_sync_meta.id, "showroom_inventory"))
      .limit(1);
    const badge = resolveHubSyncBadge(row?.lastSyncedAt ?? null, nowMs, { syncError: row?.lastError ?? null });
    let message: string | null = null;
    if (row?.lastError?.trim()) {
      const clean = sanitizeShowroomSyncWarning(row.lastError);
      message = clean && findBannedUiJargon(clean).length === 0 ? clean : M_COPY.inventorySyncProblem;
    }
    return { badge, age: formatHubSyncAge(hubSyncAgeMs(row?.lastSyncedAt ?? null, nowMs)), message };
  } catch {
    return null;
  }
}

export default async function MobileAppsPage() {
  const auth = await requireMobileStaff("/m/apps");
  if (!auth.ok) {
    if (auth.status === 401) redirect("/m/login?next=%2Fm%2Fapps");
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
  const deniedTabs = deniedMobileTabs(auth.staff.features);
  const theme: MobileTheme = (await cookies()).get(MOBILE_THEME_COOKIE)?.value === "daylight" ? "daylight" : "dark";
  const showDocsTile = auth.staff.features.includes("docs");
  const showReviewTile = auth.staff.features.includes("review");
  const showFeedsTile = auth.staff.features.includes("feeds_sentinel");
  const [sync, pendingReview, feeds] = await Promise.all([
    loadSyncDetail(Date.now()),
    loadPendingReviewBadge(showReviewTile && auth.staff.canApproveCatalog),
    loadFeedsCard(showFeedsTile),
  ]);

  return (
    <div className="m-page">
      <span data-m-active="apps" hidden />
      {deniedTabs.map((tab) => (
        <span key={tab} data-m-deny-tab={tab} hidden />
      ))}
      <header>
        <h1 className="m-title">{M_COPY.tabApps}</h1>
        <p className="m-muted">
          Signed in as {auth.staff.displayName}
        </p>
      </header>

      {showDocsTile ? (
        <section className="m-card" aria-label={M_COPY.featureDocs} data-m-app-tile="docs">
          <h2 className="m-subtitle">{M_COPY.featureDocs}</h2>
          <p className="m-muted" style={{ marginBottom: 12 }}>
            {M_COPY.appsDocsTileBody}
          </p>
          <Link className="m-btn" data-block="true" href="/m/docs">
            {M_COPY.appsDocsTileLink}
          </Link>
        </section>
      ) : null}

      {showReviewTile ? (
        <section className="m-card" aria-label={M_COPY.featureReview} data-m-app-tile="review">
          <div className="m-row" style={{ justifyContent: "space-between" }}>
            <h2 className="m-subtitle">{M_COPY.featureReview}</h2>
            {pendingReview != null ? (
              <span className="m-pill" data-m-review-pending={pendingReview}>
                {pendingReview} {M_COPY.appsReviewPendingSuffix}
              </span>
            ) : null}
          </div>
          <p className="m-muted" style={{ marginBottom: 12 }}>
            {M_COPY.appsReviewTileBody}
          </p>
          <Link className="m-btn" data-block="true" href="/m/review">
            {M_COPY.appsReviewTileLink}
          </Link>
        </section>
      ) : null}

      {showFeedsTile ? (
        <section className="m-card" aria-label={M_COPY.feedsCardTitle} data-m-app-tile="feeds">
          <h2 className="m-subtitle">{M_COPY.feedsCardTitle}</h2>
          <p className="m-muted" style={{ marginBottom: 12 }}>
            {M_COPY.appsFeedsTileBody}
          </p>
          {feeds && feeds.status === "ok" ? (
            <div data-m-feeds-card="ready">
              <p className="m-muted" data-m-feeds-mode={feeds.mode}>
                {feeds.mode === "live" ? M_COPY.feedsModeLive : M_COPY.feedsModePreview}
              </p>
              <div className="m-row" style={{ justifyContent: "space-between" }}>
                <span>{M_COPY.feedsReadyLabel}</span>
                <span className="m-pill" data-m-feeds-ready={feeds.ready}>{feeds.ready}</span>
              </div>
              <div className="m-row" style={{ justifyContent: "space-between" }}>
                <span>{M_COPY.feedsExcludedLabel}</span>
                <span className="m-pill" data-m-feeds-excluded={feeds.excluded}>{feeds.excluded}</span>
              </div>
              {feeds.excluded > 0 ? (
                <div data-m-feeds-reasons="true">
                  <p className="m-muted">{M_COPY.feedsHeldBackWhy}</p>
                  {(Object.entries(feeds.excludedByReason) as Array<[FeedExclusionReason, number]>)
                    .filter(([, n]) => n > 0)
                    .sort((a, b) => b[1] - a[1])
                    .map(([reason, n]) => (
                      <div
                        key={reason}
                        className="m-row"
                        style={{ justifyContent: "space-between", flexWrap: "nowrap" }}
                        data-m-feeds-reason={reason}
                      >
                        <span style={{ flex: "1 1 auto", minWidth: 0 }}>{FEED_EXCLUSION_REASON_COPY[reason]}</span>
                        <span className="m-pill" style={{ flex: "0 0 auto" }}>
                          {n}
                        </span>
                      </div>
                    ))}
                </div>
              ) : null}
              <div className="m-row" style={{ justifyContent: "space-between" }}>
                <span>{M_COPY.feedsStandInLabel}</span>
                <span className="m-pill">{feeds.standIn3dSuppressed}</span>
              </div>
              {feeds.seo ? (
                <>
                  <div className="m-row" style={{ justifyContent: "space-between" }}>
                    <span>{M_COPY.feedsSeoOpenLabel}</span>
                    <span className="m-pill">{feeds.seo.open}</span>
                  </div>
                  <div className="m-row" style={{ justifyContent: "space-between" }}>
                    <span>{M_COPY.feedsSeoBlocksLabel}</span>
                    <span className="m-pill">{feeds.seo.hardBlocks}</span>
                  </div>
                </>
              ) : (
                <p className="m-muted">{M_COPY.feedsChecksUnavailable}</p>
              )}
              {feeds.attribution.status === "pending_migration" ? (
                <p className="m-muted" data-m-feeds-pending="true">
                  {M_COPY.feedsAttributionLabel}: {M_COPY.migrationPending}
                </p>
              ) : feeds.attribution.status === "ok" ? (
                <p className="m-muted">
                  {M_COPY.feedsAttributionLabel}: {feeds.attribution.rows} {M_COPY.feedsAttributionRowsSuffix}
                </p>
              ) : (
                <p className="m-muted">{M_COPY.feedsAttributionUnavailable}</p>
              )}
            </div>
          ) : (
            <p className="m-muted" data-m-feeds-card="unavailable">
              {M_COPY.feedsUnavailable}
            </p>
          )}
        </section>
      ) : null}

      <section className="m-card" aria-label="Screen theme">
        <h2 className="m-subtitle">Screen theme</h2>
        <p className="m-muted" style={{ marginBottom: 12 }}>
          Use Arizona Daylight outdoors in bright sun.
        </p>
        <form action={setThemeAction} className="m-row">
          <button
            className="m-btn"
            type="submit"
            name="theme"
            value="dark"
            data-variant={theme === "dark" ? "primary" : undefined}
            aria-pressed={theme === "dark"}
          >
            {M_COPY.themeDark}
          </button>
          <button
            className="m-btn"
            type="submit"
            name="theme"
            value="daylight"
            data-variant={theme === "daylight" ? "primary" : undefined}
            aria-pressed={theme === "daylight"}
          >
            {M_COPY.themeDaylight}
          </button>
        </form>
      </section>

      <section className="m-card" aria-label={M_COPY.inventorySync} data-sync-tone={sync?.badge.tone ?? "unknown"}>
        <h2 className="m-subtitle">{M_COPY.inventorySync}</h2>
        {sync ? (
          <>
            <span className="m-pill">
              <span className="m-dot" data-tone={sync.badge.tone} />
              <span className={`m-tone-${sync.badge.tone}`}>{sync.badge.statusLabel}</span>
            </span>
            <p className="m-muted" style={{ marginTop: 8 }}>
              Last update: {sync.age}
            </p>
            {sync.message ? (
              <p className="m-muted" style={{ marginTop: 8 }} data-sync-message="true">
                {sync.message}
              </p>
            ) : null}
          </>
        ) : (
          <p className="m-muted">{M_COPY.inventorySyncUnavailable}</p>
        )}
      </section>

      <section className="m-card" aria-label="Other apps">
        <h2 className="m-subtitle">Other apps</h2>
        <a className="m-btn" data-block="true" href={HIGHLEVEL_APP_URL} target="_blank" rel="noopener noreferrer">
          {M_COPY.openHighLevel}
        </a>
      </section>

      {auth.staff.role === "exec_admin" ? (
        <TeamAccessRefresh mode={offboardSyncMode()} action={refreshTeamAccessAction} />
      ) : null}

      {auth.staff.isSuperAdmin ? (
        <section className="m-card" aria-label={M_COPY.teamTitle}>
          <h2 className="m-subtitle">{M_COPY.teamTitle}</h2>
          <p className="m-muted" style={{ marginBottom: 12 }}>
            {M_COPY.teamCardDescription}
          </p>
          <Link className="m-btn" data-block="true" href="/m/apps/team">
            {M_COPY.teamCardLink}
          </Link>
        </section>
      ) : null}

      <form action={signOutAction}>
        <button className="m-btn" data-block="true" type="submit">
          {M_COPY.signOut}
        </button>
      </form>

      <footer
        className="m-muted"
        data-m-attribution="true"
        style={{ fontSize: 12, textAlign: "center", paddingTop: 4 }}
      >
        {ANVIL_ATTRIBUTION}
      </footer>
    </div>
  );
}
