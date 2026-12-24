/**
 * Phase 2 `/m` Home (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §2.3, AC-2.4).
 *
 * - Website Sync pill from `assertCatalogWriteAllowed()` (pure env read, no network).
 * - Inventory Sync card: one bounded read of `katana_sync_meta` (LIMIT 1) whose `last_error` is
 *   passed to `resolveHubSyncBadge` as `syncError`, so a failed sync shows red (the 10 desktop
 *   callers still do not pass it; that is a separate follow-up).
 * - External partners never see Home: Layer 1 answers 403 and Layer 2 renders the same
 *   Partner-Restricted message (no redirect, so no sign-in bounce or loop).
 */
import { eq } from "drizzle-orm";
import Link from "next/link";
import { redirect } from "next/navigation";
import { findBannedUiJargon, M_COPY } from "@/lib/m/m-copy";
import { assertCatalogWriteAllowed } from "@/server/catalog/publish-guard";
import { getDb } from "@/server/db/client";
import { katana_sync_meta } from "@/server/db/schema";
import { requireMobileStaff } from "@/server/staff/m-route-auth";
import { deniedMobileTabs } from "@/server/staff/staff-access";
import {
  resolveHubSyncBadge,
  sanitizeShowroomSyncWarning,
  type HubSyncBadgeTone,
} from "@/server/stock/hub-sync-freshness";

export const dynamic = "force-dynamic";

const SHOWROOM_SYNC_META_ID = "showroom_inventory";

type SyncView =
  | { available: true; tone: HubSyncBadgeTone; statusLabel: string; message: string | null }
  | { available: false };

/** Plain-English sync error: sanitized, and replaced when it still names a vendor. */
function plainSyncMessage(raw: string | null | undefined): string | null {
  if (!raw?.trim()) return null;
  const clean = sanitizeShowroomSyncWarning(raw);
  if (!clean || findBannedUiJargon(clean).length > 0) return M_COPY.inventorySyncProblem;
  return clean;
}

async function loadSyncView(nowMs: number): Promise<SyncView> {
  try {
    const [row] = await getDb()
      .select({ lastSyncedAt: katana_sync_meta.last_synced_at, lastError: katana_sync_meta.last_error })
      .from(katana_sync_meta)
      .where(eq(katana_sync_meta.id, SHOWROOM_SYNC_META_ID))
      .limit(1);
    const badge = resolveHubSyncBadge(row?.lastSyncedAt ?? null, nowMs, { syncError: row?.lastError ?? null });
    return {
      available: true,
      tone: badge.tone,
      statusLabel: badge.statusLabel,
      message: plainSyncMessage(row?.lastError),
    };
  } catch {
    // Missing table/column (pre-migration) or a DB blip: show a neutral state, never a 500.
    return { available: false };
  }
}

export default async function MobileHomePage() {
  const auth = await requireMobileStaff("/m");
  if (!auth.ok) {
    if (auth.status === 401) redirect("/m/login?next=%2Fm");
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
  const { staff } = auth;
  const deniedTabs = deniedMobileTabs(staff.features);
  const canBrowseProducts = staff.features.includes("products");
  const publish = assertCatalogWriteAllowed();
  const sync = await loadSyncView(Date.now());

  return (
    <div className="m-page">
      <span data-m-active="home" hidden />
      {deniedTabs.map((tab) => (
        <span key={tab} data-m-deny-tab={tab} hidden />
      ))}
      <header>
        <h1 className="m-title">Hi, {staff.displayName.split(" ")[0] || "there"}</h1>
      </header>

      <section className="m-card" aria-label="Website sync">
        <span className="m-pill">
          <span className="m-dot" data-tone={publish.allowed ? "green" : "amber"} />
          {publish.allowed ? M_COPY.publishLiveMode : M_COPY.publishPracticeMode}
        </span>
        <p className="m-muted" style={{ marginTop: 8 }}>
          {publish.allowed ? M_COPY.publishLiveDetail : M_COPY.publishPracticeDetail}
        </p>
      </section>

      <section className="m-card" aria-label={M_COPY.inventorySync} data-sync-tone={sync.available ? sync.tone : "unknown"}>
          <h2 className="m-subtitle">{M_COPY.inventorySync}</h2>
          {sync.available ? (
            <>
              <span className="m-pill">
                <span className="m-dot" data-tone={sync.tone} />
                <span className={`m-tone-${sync.tone}`}>{sync.statusLabel}</span>
              </span>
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

      <nav className="m-row" aria-label="Shortcuts">
        {canBrowseProducts ? (
          <Link className="m-btn" data-variant="primary" href="/m/products">
            Browse products
          </Link>
        ) : null}
        <Link className="m-btn" href="/m/apps">
          Settings &amp; apps
        </Link>
      </nav>
    </div>
  );
}
