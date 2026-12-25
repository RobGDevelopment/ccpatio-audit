import { headers } from "next/headers";
import {
  EMBED_KEY_HEADER,
  EMBED_TOKEN_HEADER,
  type EmbedSessionClaims,
  embedKeyIsValid,
  getEmbedSessionSigningSecret,
  getEmbedSessionVerifySecrets,
  getGhlEmbedSecret,
  mintEmbedSessionToken,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import { EmbedSessionProvider } from "@/components/embed/EmbedSessionProvider";
import { EmbedTopBarSignOutButton } from "@/components/embed/EmbedTopBarSignOutButton";
import {
  EmbedSystemStatusProvider,
  EmbedSystemStatusStrip,
} from "@/components/embed/EmbedSystemStatus";
import { displayNameFromEmail } from "@/lib/privacy/actor-display-name";
import { shouldHideInternalLedgerPillsForEmbedTopBar } from "@/lib/internal-route-guard";
import {
  buildEnvGuardrailsBadgeSnapshot,
  classifyWooTargetEnvironment,
} from "@/server/pipeline/ledger-mode";
import { createClient } from "@/utils/supabase/server";

function modePillClass(mode: "log" | "live"): string {
  return mode === "live"
    ? "border-amber-400/60 bg-amber-500/15 text-amber-100"
    : "border-slate-600 bg-slate-800/80 text-slate-300";
}

function wooTargetLabelFor(snap: ReturnType<typeof buildEnvGuardrailsBadgeSnapshot>): {
  wooClass: ReturnType<typeof classifyWooTargetEnvironment>;
  wooLabel: string;
} {
  const wooClass = classifyWooTargetEnvironment(snap.wooEnvHost);
  const wooLabel =
    wooClass === "Unknown"
      ? snap.wooEnvHost
        ? `Woo · ${snap.wooEnvHost}`
        : "Woo · not configured"
      : `Woo · ${wooClass}${snap.wooEnvHost ? ` · ${snap.wooEnvHost}` : ""}`;
  return { wooClass, wooLabel };
}

/**
 * Full environment & ledger pills. Phase 8: shown only when someone opens "System Status"
 * (layout strip, or the Master Catalog System Pulse bar), not as a permanent strip.
 */
function EmbedEnvironmentBadge({
  hideInternalLedgerPills,
}: {
  hideInternalLedgerPills: boolean;
}) {
  const snap = buildEnvGuardrailsBadgeSnapshot();
  const { wooClass, wooLabel } = wooTargetLabelFor(snap);

  return (
    <div
      className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-slate-800 bg-[#0d121c] px-3 py-1.5 text-[10px] font-semibold tracking-wide text-slate-300"
      data-testid="embed-env-guardrails-badge"
      role="status"
      aria-label="Environment guardrails"
    >
      <span
        className="rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 text-sky-100"
        data-testid="env-badge-hub"
      >
        Hub · {snap.hubEnvironment}
      </span>
      <span
        className={`rounded border px-1.5 py-0.5 ${
          wooClass === "Production"
            ? "border-rose-400/50 bg-rose-500/15 text-rose-100"
            : wooClass === "Staging"
              ? "border-emerald-400/40 bg-emerald-500/10 text-emerald-100"
              : "border-slate-600 bg-slate-800/80 text-slate-300"
        }`}
        data-testid="env-badge-woo-target"
        data-woo-environment={wooClass}
      >
        {wooLabel}
      </span>
      {!hideInternalLedgerPills ? (
        <>
          <span
            className={`rounded border px-1.5 py-0.5 ${
              snap.downstreamMutations
                ? "border-rose-400/50 bg-rose-500/15 text-rose-100"
                : "border-slate-600 bg-slate-800/80 text-slate-300"
            }`}
            data-testid="env-badge-downstream"
            data-downstream={snap.downstreamMutations ? "true" : "false"}
            title={`DOWNSTREAM_MUTATIONS=${snap.downstreamMutationsRaw}`}
          >
            Downstream mutations · {snap.downstreamMutations ? "on" : "off"}
          </span>
          <span
            className={`rounded border px-1.5 py-0.5 ${modePillClass(snap.wooLedgerMode)}`}
            data-testid="env-badge-woo-ledger"
            title={`WOO_LEDGER_MODE=${snap.wooLedgerMode}`}
          >
            Woo ledger · {snap.wooLedgerMode}
          </span>
          <span
            className={`rounded border px-1.5 py-0.5 ${modePillClass(snap.qboLedgerMode)}`}
            data-testid="env-badge-qbo-ledger"
            title={`QBO_LEDGER_MODE=${snap.qboLedgerMode}`}
          >
            QBO ledger · {snap.qboLedgerMode}
          </span>
          <span
            className={`rounded border px-1.5 py-0.5 ${modePillClass(snap.cloverLedgerMode)}`}
            data-testid="env-badge-clover-ledger"
            title={`CLOVER_LEDGER_MODE=${snap.cloverLedgerMode}`}
          >
            Clover ledger · {snap.cloverLedgerMode}
          </span>
        </>
      ) : null}
    </div>
  );
}

/**
 * Phase 8 (O-6): the signed-in user is shown by display name only. The email itself never
 * reaches the page (the testid is kept for existing hooks).
 */
function EmbedTopBarSession({ signedInEmail }: { signedInEmail: string | null }) {
  if (!signedInEmail) return null;
  return (
    <div className="flex items-center gap-2" data-testid="embed-topbar-session">
      <span
        className="rounded border border-slate-700 bg-slate-900/80 px-2 py-0.5 text-[10px] font-medium text-slate-200"
        data-testid="embed-topbar-user-email"
      >
        {displayNameFromEmail(signedInEmail)}
      </span>
      <EmbedTopBarSignOutButton />
    </div>
  );
}

async function resolveEmbedTopBarContext(
  embedClaims: EmbedSessionClaims | null,
): Promise<{
  signedInEmail: string | null;
  hideInternalLedgerPills: boolean;
}> {
  let supabaseEmail: string | null = null;
  let supabaseRole: string | null = null;
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (user?.email) {
      supabaseEmail = user.email.trim().toLowerCase();
      const { data: roleData } = await supabase
        .from("user_roles")
        .select("role")
        .eq("id", user.id)
        .single();
      supabaseRole = roleData?.role ?? null;
    }
  } catch {
    // Missing Supabase env or anonymous GHL iframe without Supabase session.
  }

  return {
    signedInEmail: supabaseEmail,
    hideInternalLedgerPills: shouldHideInternalLedgerPillsForEmbedTopBar({
      supabaseEmail,
      supabaseRole,
      embedClaims,
    }),
  };
}

export default async function EmbedLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const hdrs = await headers();
  const urlKey = getGhlEmbedSecret();
  const signingSecret = getEmbedSessionSigningSecret();
  const verifySecrets = getEmbedSessionVerifySecrets();
  const existing = hdrs.get(EMBED_TOKEN_HEADER);
  let embedToken: string | null = null;
  let embedClaims: EmbedSessionClaims | null = null;
  // Reuse a still-valid signed token (proxy + client) — never remint on every SSR.
  if (existing) {
    const verified = await verifyEmbedSessionToken(existing, verifySecrets);
    if (verified) {
      embedToken = existing;
      embedClaims = verified;
    }
  }
  if (
    !embedToken &&
    embedKeyIsValid(hdrs.get(EMBED_KEY_HEADER), urlKey) &&
    signingSecret
  ) {
    embedToken = await mintEmbedSessionToken(signingSecret);
    if (embedToken) {
      embedClaims = await verifyEmbedSessionToken(embedToken, verifySecrets);
    }
  }

  const { signedInEmail, hideInternalLedgerPills } =
    await resolveEmbedTopBarContext(embedClaims);
  const snap = buildEnvGuardrailsBadgeSnapshot();
  const { wooClass, wooLabel } = wooTargetLabelFor(snap);

  return (
    <EmbedSessionProvider embedToken={embedToken}>
      <EmbedSystemStatusProvider
        hubEnvironment={snap.hubEnvironment}
        storeTargetLabel={wooLabel}
        storeEnvironment={wooClass}
        statusPills={<EmbedEnvironmentBadge hideInternalLedgerPills={hideInternalLedgerPills} />}
        userControls={<EmbedTopBarSession signedInEmail={signedInEmail} />}
      >
        <div className="flex h-[100dvh] max-h-[100dvh] min-h-0 flex-col overflow-hidden bg-[#0b0f17] text-slate-100">
          <EmbedSystemStatusStrip />
          <div className="flex min-h-0 flex-1 flex-col">{children}</div>
        </div>
      </EmbedSystemStatusProvider>
    </EmbedSessionProvider>
  );
}
