/**
 * Phase 2.6 `/m/apps/team`: SuperAdmin-only People & Tools screen (ADR-2c.6).
 *
 * - Guard on the page AND every server action: `requireMobileStaff("/m/apps/team")` plus a DB
 *   re-read verifying `is_active = true` and `isInternalOffboardSuperAdmin(email)`.
 * - Plain `<form action>` server actions with zero client JS and zero `forbidden()` inside
 *   server actions or `try/catch`.
 * - Pre-0096 (`pending_migration`) shows the paused banner and disables all save actions.
 * - Emails are always masked (`maskEmail`), never displayed raw.
 */
import Link from "next/link";
import { forbidden, redirect } from "next/navigation";
import { M_COPY } from "@/lib/m/m-copy";
import { requireMobileStaff } from "@/server/staff/m-route-auth";
import {
  deniedMobileTabs,
  HUB_FEATURE_KEYS,
  inviteCcpatioStaff,
  listStaffAccessRoster,
  setStaffActive,
  updateStaffFeatureGrants,
  verifySuperAdminStaffId,
  type HubFeatureKey,
  type StaffAccessPath,
  type StaffAccessRosterItem,
  type StaffAdminResult,
} from "@/server/staff/staff-access";

export const dynamic = "force-dynamic";

const FEATURE_LABELS: Record<HubFeatureKey, string> = {
  products: M_COPY.featureProducts,
  capture: M_COPY.featureCapture,
  docs: M_COPY.featureDocs,
  review: M_COPY.featureReview,
  orders_delivery: M_COPY.featureOrdersDelivery,
  feeds_sentinel: M_COPY.featureFeedsSentinel,
};

const PATH_LABELS: Record<StaffAccessPath, string> = {
  protected: M_COPY.teamPathProtected,
  ghl: M_COPY.teamPathHighLevel,
  superadmin_invite: M_COPY.teamPathInvited,
  unprovisioned: M_COPY.teamPathUnprovisioned,
};

const STATUS_BANNERS: Record<
  StaffAdminResult["status"],
  { tone: "ok" | "warn" | "err"; text: string }
> = {
  invited: { tone: "ok", text: M_COPY.teamBannerInvited },
  features_updated: { tone: "ok", text: M_COPY.teamBannerFeaturesUpdated },
  deactivated: { tone: "ok", text: M_COPY.teamBannerDeactivated },
  reactivated: { tone: "ok", text: M_COPY.teamBannerReactivated },
  pending_migration: { tone: "warn", text: M_COPY.teamBannerPendingMigration },
  not_superadmin: { tone: "err", text: M_COPY.teamBannerNotSuperAdmin },
  bad_email: { tone: "err", text: M_COPY.teamBannerBadEmail },
  bad_name: { tone: "err", text: M_COPY.teamBannerBadName },
  not_ccpatio: { tone: "err", text: M_COPY.teamBannerNotCcpatio },
  reserved: { tone: "err", text: M_COPY.teamBannerReserved },
  partner: { tone: "err", text: M_COPY.teamBannerPartner },
  already_in_highlevel: { tone: "warn", text: M_COPY.teamBannerAlreadyInHighLevel },
  already_invited_inactive: { tone: "warn", text: M_COPY.teamBannerAlreadyInvitedInactive },
  already_invited: { tone: "warn", text: M_COPY.teamBannerAlreadyInvited },
  protected_target: { tone: "warn", text: M_COPY.teamBannerProtectedTarget },
  self_target: { tone: "warn", text: M_COPY.teamBannerSelfTarget },
  no_features: { tone: "err", text: M_COPY.teamBannerNoFeatures },
  not_found: { tone: "err", text: M_COPY.teamBannerNotFound },
  roster_too_large: { tone: "warn", text: M_COPY.teamBannerRosterTooLarge },
};

function readSelectedFeatures(formData: FormData): HubFeatureKey[] {
  const raw = formData.getAll("features");
  const valid = new Set<string>(HUB_FEATURE_KEYS);
  const out: HubFeatureKey[] = [];
  for (const item of raw) {
    if (typeof item === "string" && valid.has(item)) {
      out.push(item as HubFeatureKey);
    }
  }
  return out;
}

function teamRedirect(status: StaffAdminResult["status"]): never {
  redirect(`/m/apps/team?status=${encodeURIComponent(status)}`);
}

/**
 * Stage 4 R6: every server action re-reads the actor's active DB row (`LIMIT 1`) and checks
 * `isInternalOffboardSuperAdmin` itself, in addition to the same check inside each write helper.
 * A DB error counts as "not verified" (no write, no `forbidden()` inside an action).
 */
async function actorIsVerifiedSuperAdmin(staffId: string): Promise<boolean> {
  try {
    return (await verifySuperAdminStaffId(staffId)) !== null;
  } catch {
    return false;
  }
}

function AccessUnavailableCard() {
  return (
    <div className="m-page" data-m-access-unavailable="true">
      <span data-m-active="apps" hidden />
      <h1 className="m-title">{M_COPY.accessUnavailableTitle}</h1>
      <p className="m-muted">{M_COPY.accessUnavailableBody}</p>
      <Link className="m-btn" data-variant="primary" data-block="true" href="/m">
        {M_COPY.backToHome}
      </Link>
    </div>
  );
}

async function inviteStaffAction(formData: FormData) {
  "use server";
  const auth = await requireMobileStaff("/m/apps/team");
  if (!auth.ok) {
    teamRedirect("not_superadmin");
  }
  if (!(await actorIsVerifiedSuperAdmin(auth.staff.staffId))) {
    teamRedirect("not_superadmin");
  }
  const email = String(formData.get("email") ?? "");
  const displayName = String(formData.get("displayName") ?? "");
  const features = readSelectedFeatures(formData);
  const result = await inviteCcpatioStaff({
    actorStaffId: auth.staff.staffId,
    email,
    displayName,
    features,
  });
  teamRedirect(result.status);
}

async function updateStaffFeaturesAction(formData: FormData) {
  "use server";
  const auth = await requireMobileStaff("/m/apps/team");
  if (!auth.ok) {
    teamRedirect("not_superadmin");
  }
  if (!(await actorIsVerifiedSuperAdmin(auth.staff.staffId))) {
    teamRedirect("not_superadmin");
  }
  const targetStaffId = String(formData.get("targetStaffId") ?? "");
  const resetToDefaults = String(formData.get("intent") ?? "") === "reset_defaults";
  const features = resetToDefaults ? null : readSelectedFeatures(formData);
  const result = await updateStaffFeatureGrants({
    actorStaffId: auth.staff.staffId,
    targetStaffId,
    features,
  });
  teamRedirect(result.status);
}

async function setStaffActiveAction(formData: FormData) {
  "use server";
  const auth = await requireMobileStaff("/m/apps/team");
  if (!auth.ok) {
    teamRedirect("not_superadmin");
  }
  if (!(await actorIsVerifiedSuperAdmin(auth.staff.staffId))) {
    teamRedirect("not_superadmin");
  }
  const targetStaffId = String(formData.get("targetStaffId") ?? "");
  const active = String(formData.get("active") ?? "") === "1";
  const result = await setStaffActive({
    actorStaffId: auth.staff.staffId,
    targetStaffId,
    active,
  });
  teamRedirect(result.status);
}

function statusLabelFor(item: StaffAccessRosterItem): string {
  if (item.isActive) return M_COPY.teamStatusActive;
  if (item.deactivatedReason === "superadmin_disabled") return M_COPY.teamDeactivatedBySuperAdmin;
  if (item.deactivatedReason === "ghl_offboarded") return M_COPY.teamDeactivatedByHighLevel;
  return M_COPY.teamStatusInactive;
}

export default async function MobileTeamAccessPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const auth = await requireMobileStaff("/m/apps/team");
  if (!auth.ok) {
    if (auth.status === 401) redirect("/m/login?next=%2Fm%2Fapps%2Fteam");
    // Partner check first: forbidden.tsx renders inside the internal /m layout (Stage 4 R3).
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
    // 503 access_unavailable (or any other non-partner failure): in-page, no sign-in bounce.
    return <AccessUnavailableCard />;
  }

  // Stage 4 R4: a DB error renders the in-page unavailable card; `forbidden()` stays outside try.
  let actor: Awaited<ReturnType<typeof verifySuperAdminStaffId>> = null;
  try {
    actor = await verifySuperAdminStaffId(auth.staff.staffId);
  } catch {
    return <AccessUnavailableCard />;
  }
  if (!actor) forbidden();

  const deniedTabs = deniedMobileTabs(auth.staff.features);
  let roster: Awaited<ReturnType<typeof listStaffAccessRoster>>;
  try {
    roster = await listStaffAccessRoster();
  } catch {
    return <AccessUnavailableCard />;
  }
  const isPending = roster.schema === "pending_migration";

  const params = await searchParams;
  const rawStatus = Array.isArray(params.status) ? params.status[0] : params.status;
  const banner =
    rawStatus && Object.prototype.hasOwnProperty.call(STATUS_BANNERS, rawStatus)
      ? STATUS_BANNERS[rawStatus as StaffAdminResult["status"]]
      : null;

  return (
    <div className="m-page">
      <span data-m-active="apps" hidden />
      {deniedTabs.map((tab) => (
        <span key={tab} data-m-deny-tab={tab} hidden />
      ))}

      <header>
        <h1 className="m-title">{M_COPY.teamTitle}</h1>
        <p className="m-muted">{M_COPY.teamCardDescription}</p>
      </header>

      {isPending ? (
        <div className="m-notice" data-tone="warn" role="status" data-m-pending-migration="true">
          {M_COPY.migrationPending}
        </div>
      ) : null}

      {banner ? (
        <div
          className="m-notice"
          data-tone={banner.tone === "ok" ? undefined : banner.tone}
          role="status"
          data-m-team-banner={rawStatus}
        >
          {banner.text}
        </div>
      ) : null}

      <section className="m-card" aria-label={M_COPY.teamInviteTitle}>
        <h2 className="m-subtitle">{M_COPY.teamInviteTitle}</h2>
        <p className="m-muted" style={{ marginBottom: 12 }}>
          {M_COPY.teamInviteNoEmailSent}
        </p>
        <form action={inviteStaffAction}>
          <div style={{ marginBottom: 12 }}>
            <label className="m-label" htmlFor="m-team-invite-email">
              {M_COPY.teamInviteEmailLabel}
            </label>
            <input
              id="m-team-invite-email"
              className="m-input"
              type="email"
              name="email"
              required
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              disabled={isPending}
            />
          </div>
          <div style={{ marginBottom: 12 }}>
            <label className="m-label" htmlFor="m-team-invite-name">
              {M_COPY.teamInviteNameLabel}
            </label>
            <input
              id="m-team-invite-name"
              className="m-input"
              type="text"
              name="displayName"
              required
              minLength={1}
              maxLength={80}
              autoComplete="off"
              disabled={isPending}
            />
          </div>
          <fieldset style={{ border: 0, margin: "0 0 12px", padding: 0 }}>
            <legend className="m-label">{M_COPY.teamInviteToolsLabel}</legend>
            {HUB_FEATURE_KEYS.map((key) => (
              <label key={key} className="m-check">
                <input type="checkbox" name="features" value={key} disabled={isPending} />
                <span>{FEATURE_LABELS[key]}</span>
              </label>
            ))}
          </fieldset>
          <button
            className="m-btn"
            data-variant="primary"
            data-block="true"
            type="submit"
            disabled={isPending}
          >
            {M_COPY.teamInviteSubmit}
          </button>
        </form>
      </section>

      <section aria-label={M_COPY.teamRosterTitle}>
        <h2 className="m-subtitle" style={{ marginBottom: 10 }}>
          {M_COPY.teamRosterTitle}
        </h2>
        {roster.status === "roster_too_large" ? (
          <div className="m-notice" data-tone="warn" role="status">
            {M_COPY.teamRosterTooLarge}
          </div>
        ) : (
          <ul className="m-list">
            {roster.items.map((item) => {
              const isSelf = item.id === actor.id;
              const locked = item.isProtected || isSelf || isPending;
              const checkedSet = new Set<HubFeatureKey>(
                item.featureGrants !== null ? item.featureGrants : item.effectiveFeatures,
              );
              return (
                <li key={item.id} className="m-card" data-team-row={item.accessPath}>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginBottom: 6 }}>
                    <strong style={{ fontSize: 17 }}>{item.displayName}</strong>
                    <span className="m-pill">{PATH_LABELS[item.accessPath]}</span>
                  </div>
                  <p className="m-meta" data-m-masked-email="true">
                    {item.maskedEmail}
                  </p>
                  <p className="m-meta" style={{ marginTop: 4 }}>
                    <span className={item.isActive ? "m-tone-green" : "m-tone-red"}>
                      {statusLabelFor(item)}
                    </span>
                    {item.ghlLinked && item.featureGrants === null
                      ? ` · ${M_COPY.teamUsingRoleDefaults}`
                      : null}
                  </p>

                  {!item.isActive && item.ghlLinked ? (
                    <p className="m-muted" style={{ marginTop: 8 }}>
                      {M_COPY.teamReactivateGhlHint}
                    </p>
                  ) : null}

                  <form action={updateStaffFeaturesAction} style={{ marginTop: 12 }}>
                    <input type="hidden" name="targetStaffId" value={item.id} />
                    <fieldset style={{ border: 0, margin: "0 0 8px", padding: 0 }}>
                      <legend className="m-label">{M_COPY.teamInviteToolsLabel}</legend>
                      {HUB_FEATURE_KEYS.map((key) => (
                        <label key={key} className="m-check">
                          <input
                            type="checkbox"
                            name="features"
                            value={key}
                            defaultChecked={checkedSet.has(key)}
                            disabled={locked}
                          />
                          <span>{FEATURE_LABELS[key]}</span>
                        </label>
                      ))}
                    </fieldset>
                    {!item.isProtected && !isSelf ? (
                      <div className="m-row">
                        <button className="m-btn" type="submit" name="intent" value="save" disabled={isPending}>
                          {M_COPY.teamSaveTools}
                        </button>
                        {item.ghlLinked ? (
                          <button
                            className="m-btn"
                            type="submit"
                            name="intent"
                            value="reset_defaults"
                            disabled={isPending}
                          >
                            {M_COPY.teamUseRoleDefaults}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </form>

                  {!item.isProtected && !isSelf ? (
                    <form action={setStaffActiveAction} style={{ marginTop: 12 }}>
                      <input type="hidden" name="targetStaffId" value={item.id} />
                      <input type="hidden" name="active" value={item.isActive ? "0" : "1"} />
                      <button className="m-btn" data-block="true" type="submit" disabled={isPending}>
                        {item.isActive ? M_COPY.teamSwitchOff : M_COPY.teamSwitchBackOn}
                      </button>
                    </form>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <Link className="m-btn" data-block="true" href="/m/apps">
        {M_COPY.teamBackToApps}
      </Link>
    </div>
  );
}
