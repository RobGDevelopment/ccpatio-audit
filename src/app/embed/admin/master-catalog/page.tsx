import { cookies } from "next/headers";
import {
  EMBED_AUTH_COOKIE,
  EMBED_TOKEN_HEADER,
  embedAuthCookieOptions,
} from "@/lib/embed-auth";
import { EmbedSessionProvider } from "@/components/embed/EmbedSessionProvider";
import { resolveMasterCatalogEmbedAuth } from "@/server/ecommerce/master-catalog-embed-auth";
import {
  probeFailedStackLayers,
  type StackLayerPill,
} from "@/server/ecommerce/executive-stack-health";
import ExecutiveAuthGate from "./ecommerce/ExecutiveAuthGate";
import MasterCatalogClient from "./MasterCatalogClient";
import {
  listFinishAssetsForPortal,
  listFinishIntakeAction,
  listOpenMiaResolutions,
  listStorefrontAddonsAction,
  type FinishAssetView,
  type MiaResolutionRow,
} from "./actions";
import type { StorefrontAddonView } from "@/server/ecommerce/storefront-addons";
import type { FinishIntakeView } from "@/server/ecommerce/finish-intake";
import { stagingPushGuardrailMessage } from "@/server/ecommerce/portal-readiness";
import { scrubActorEmails } from "@/lib/privacy/actor-display-name";

export const dynamic = "force-dynamic";
/** Katana inbound sync Server Actions need headroom on Vercel. */
export const maxDuration = 60;

export default async function MasterCatalogPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const auth = await resolveMasterCatalogEmbedAuth(params);
  const stagingGuardrail = stagingPushGuardrailMessage();

  if (!auth.ok) {
    return (
      <ExecutiveAuthGate message={auth.message} setupUrl={auth.setupUrl} />
    );
  }

  // CHIPS cookie fallback for Chrome cross-origin GHL iframes.
  if (auth.embedToken && auth.embedAuthCookie) {
    try {
      const jar = await cookies();
      jar.set(EMBED_AUTH_COOKIE, auth.embedAuthCookie, embedAuthCookieOptions());
      jar.set(EMBED_TOKEN_HEADER, auth.embedToken, {
        ...embedAuthCookieOptions(),
        httpOnly: false,
      });
    } catch {
      // cookies().set may be restricted during RSC render; client mirror + proxy still apply.
    }
  }

  let initialAssets: FinishAssetView[] = [];
  const initialStackLayers: StackLayerPill[] = probeFailedStackLayers("Checking live stack…");

  let initialIntake: FinishIntakeView[] = [];
  let initialMiaResolutions: MiaResolutionRow[] = [];
  let initialAddons: StorefrontAddonView[] = [];

  const SSR_TIMEOUT_MS = 4_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ssrLoad = Promise.all([
    listFinishAssetsForPortal(auth.embedToken, { readOnly: true }).catch(() => null),
    listFinishIntakeAction({ embedToken: auth.embedToken, readOnly: true }).catch(() => null),
    listOpenMiaResolutions(auth.embedToken).catch(() => null),
    listStorefrontAddonsAction(auth.embedToken).catch(() => null),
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
    const [finishes, intake, miaRes, addonsRes] = ssrResult;
    if (finishes && finishes.ok) {
      initialAssets = scrubActorEmails(finishes.assets);
    }
    if (intake && intake.ok) {
      initialIntake = scrubActorEmails(intake.items);
    }
    if (miaRes && miaRes.ok) {
      initialMiaResolutions = scrubActorEmails(miaRes.items);
    }
    if (addonsRes && addonsRes.ok) {
      initialAddons = scrubActorEmails(addonsRes.addons);
    }
  }

  // Phase 8 (O-6): page props are serialized into the HTML (RSC payload). Actor fields carry a
  // display name only; sign-in and permissions keep reading the signed session, never these props.
  return (
    <EmbedSessionProvider embedToken={auth.embedToken}>
      <MasterCatalogClient
        initialCanAccess={auth.canAccess}
        initialCanFullCatalog={auth.canFullCatalog}
        initialCanEditPrices={auth.canEditPrices}
        stagingGuardrail={stagingGuardrail}
        initialAssets={initialAssets}
        initialStackLayers={initialStackLayers}
        initialIntake={initialIntake}
        initialMiaResolutions={initialMiaResolutions}
        initialAddons={initialAddons}
      />
    </EmbedSessionProvider>
  );
}
