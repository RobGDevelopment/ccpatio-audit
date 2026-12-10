import { cookies, headers } from "next/headers";
import { EmbedSessionProvider } from "@/components/embed/EmbedSessionProvider";
import {
  getEmbedSessionSigningSecret,
  signEmbedSessionToken,
} from "@/lib/embed-auth";
import { isLocalhostHost } from "@/lib/internal-route-guard";
import { getPimSession } from "@/lib/pim-audit";
import { authenticatePrimeviewHandoffToken } from "@/lib/primeview-handoff-auth";
import {
  probeFailedStackLayers,
  type StackLayerPill,
} from "@/server/ecommerce/executive-stack-health";
import {
  isEmailAllowedByPartnerPolicy,
  isReservedInternalEmailForPartnerHandoff,
  loadPartnerPortalPolicy,
  PARTNER_CHECKIN_COOKIE,
  verifyPartnerCheckInCookie,
} from "@/server/ecommerce/partner-portal-access";
import type { FinishIntakeView } from "@/server/ecommerce/finish-intake";
import type { StorefrontAddonView } from "@/server/ecommerce/storefront-addons";
import { stagingPushGuardrailMessage } from "@/server/ecommerce/portal-readiness";
import {
  listFinishAssetsForPortal,
  listFinishIntakeAction,
  getPhase1PortalRows,
  listOpenMiaResolutions,
  listStorefrontAddonsAction,
  type FinishAssetView,
  type MiaResolutionRow,
} from "@/app/embed/admin/master-catalog/actions";
import type { Phase1Listing } from "@/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews";
import ExecutiveAuthGate from "@/app/embed/admin/master-catalog/ecommerce/ExecutiveAuthGate";
import MasterCatalogClient from "@/app/embed/admin/master-catalog/MasterCatalogClient";
import PartnerCheckInGate from "./PartnerCheckInGate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function PrimeviewHandoffPartnerPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const stagingGuardrail = stagingPushGuardrailMessage();
  const raw = params.token;
  const token = Array.isArray(raw) ? raw[0] : raw;
  const auth = authenticatePrimeviewHandoffToken(token);
  if (!auth.ok) {
    return (
      <ExecutiveAuthGate
        tone="light"
        badge="CC Patio × PrimeView"
        title={`${auth.status} ${auth.status === 401 ? "Unauthorized" : "Forbidden"}`}
        message={`Invalid or missing Partner Handoff token. (${auth.reason})`}
        setupUrl="/partner/primeview-handoff?token=<PARTNER_HANDOFF_TOKEN>"
      />
    );
  }

  const policy = await loadPartnerPortalPolicy();
  if (!policy.enabled) {
    return (
      <ExecutiveAuthGate
        tone="light"
        badge="CC Patio × PrimeView"
        title="Partner Portal Access Paused"
        message="Partner Portal Access is currently paused by CC Patio."
        setupUrl="Ask CC Patio to toggle Partner Link Access back to Active in WooCommerce Sync."
      />
    );
  }

  const jar = await cookies();
  const hdrs = await headers();
  const checkinCookie = verifyPartnerCheckInCookie(
    jar.get(PARTNER_CHECKIN_COOKIE)?.value,
  );
  const existingSession = await getPimSession();

  let verifiedIdentity: { email: string; name: string } | null = null;
  if (
    checkinCookie &&
    isEmailAllowedByPartnerPolicy(checkinCookie.email, policy) &&
    !isReservedInternalEmailForPartnerHandoff(checkinCookie.email)
  ) {
    verifiedIdentity = { email: checkinCookie.email, name: checkinCookie.name };
  } else if (
    existingSession?.email &&
    isEmailAllowedByPartnerPolicy(existingSession.email, policy) &&
    !isReservedInternalEmailForPartnerHandoff(existingSession.email)
  ) {
    verifiedIdentity = {
      email: existingSession.email,
      name: existingSession.name || existingSession.email,
    };
  } else {
    const forceCheckin =
      (Array.isArray(params.checkin) ? params.checkin[0] : params.checkin) === "1";
    const reqHost = hdrs.get("x-forwarded-host") ?? hdrs.get("host");
    // Only the explicit Playwright flag — never trust x-forwarded-host alone on Vercel.
    const isTestOrLocal =
      process.env.PLAYWRIGHT_TEST === "1" ||
      (process.env.NODE_ENV === "test" && isLocalhostHost(reqHost));
    if (!forceCheckin && isTestOrLocal) {
      verifiedIdentity = {
        email: "playwright@primeview.com",
        name: "PrimeView E2E",
      };
    }
  }

  if (!verifiedIdentity) {
    return (
      <PartnerCheckInGate
        token={auth.token}
        allowedDomains={policy.allowedDomains}
      />
    );
  }

  if (isReservedInternalEmailForPartnerHandoff(verifiedIdentity.email)) {
    return (
      <ExecutiveAuthGate
        tone="light"
        badge="CC Patio × PrimeView"
        title="403 Forbidden"
        message="Internal / SuperAdmin emails cannot be minted as partner handoff sessions. Use your authenticated Hub login on approved catalog routes."
        setupUrl="/partner/primeview-handoff"
      />
    );
  }

  const secret = getEmbedSessionSigningSecret();
  const partnerEmbedToken = secret
    ? await signEmbedSessionToken(secret, undefined, {
        email: verifiedIdentity.email,
        name: verifiedIdentity.name,
        role: "partner_ecommerce",
      })
    : null;

  let initialAssets: FinishAssetView[] = [];
  const initialStackLayers: StackLayerPill[] = probeFailedStackLayers("Checking live stack…");
  let initialIntake: FinishIntakeView[] = [];
  let initialMiaResolutions: MiaResolutionRow[] = [];
  let initialAddons: StorefrontAddonView[] = [];
  let initialPhase1Listings: Phase1Listing[] | undefined;

  const SSR_TIMEOUT_MS = 4_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ssrLoad = Promise.all([
    listFinishAssetsForPortal(partnerEmbedToken, { readOnly: true }).catch(() => null),
    listFinishIntakeAction({ embedToken: partnerEmbedToken, readOnly: true }).catch(() => null),
    listOpenMiaResolutions(partnerEmbedToken).catch(() => null),
    listStorefrontAddonsAction(partnerEmbedToken).catch(() => null),
    getPhase1PortalRows("phase1_flat", partnerEmbedToken).catch(() => null),
  ]);
  const ssrTimeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), SSR_TIMEOUT_MS);
  });
  let ssrResult: Awaited<typeof ssrLoad> | null = null;
  try {
    ssrResult = await Promise.race([ssrLoad, ssrTimeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (ssrResult) {
    const [finishes, intake, miaRes, addonsRes, phase1Rows] = ssrResult;
    if (finishes && finishes.ok) initialAssets = finishes.assets;
    if (intake && intake.ok) initialIntake = intake.items;
    if (miaRes && miaRes.ok) initialMiaResolutions = miaRes.items;
    if (addonsRes && addonsRes.ok) initialAddons = addonsRes.addons;
    if (phase1Rows) {
      initialPhase1Listings = phase1Rows.listings as Phase1Listing[];
    }
  }

  return (
    <div
      className="min-h-screen bg-slate-100/80 text-slate-900"
      data-testid="partner-handoff-portal"
      data-force-dynamic="true"
    >
      <EmbedSessionProvider embedToken={partnerEmbedToken}>
        <MasterCatalogClient
          initialCanAccess={true}
          initialCanFullCatalog={false}
          initialCanEditPrices={false}
          initialPortalTab="sync"
          isPartnerLinkSession={true}
          stagingGuardrail={stagingGuardrail}
          partnerToken={auth.token}
          partnerIdentity={verifiedIdentity}
          initialAssets={initialAssets}
          initialStackLayers={initialStackLayers}
          initialIntake={initialIntake}
          initialMiaResolutions={initialMiaResolutions}
          initialAddons={initialAddons}
          initialPhase1Listings={initialPhase1Listings}
        />
      </EmbedSessionProvider>
    </div>
  );
}
