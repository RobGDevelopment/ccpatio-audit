import { getPimSession } from "@/lib/pim-audit";
import { readActorFromSearchRecord } from "@/lib/embed-actor-params";
import {
  embedKeyFromSearchRecord,
  embedKeyIsValid,
  getEmbedSessionSigningSecret,
  getEmbedSessionVerifySecrets,
  getGhlEmbedSecret,
  mintEmbedSessionToken,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import { getShowroomFeatureFlags } from "@/lib/showroom-feature-flags";
import { SalesStockView } from "@/app/showroom/stock/SalesStockView";
import { loadShowroomSalesInventory } from "@/server/showroom/stock";
import {
  SHOWROOM_DEFAULT_SALES_TAB,
  type SalesStockCard,
  type ShowroomSalesTab,
} from "@/server/showroom/sales-projection";
import type { HubSyncBadge } from "@/server/stock/hub-sync-freshness";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function firstSearchParam(value: string | string[] | undefined): string | null {
  const raw = (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
  return raw.length > 0 ? raw : null;
}

export default async function EmbedShowroomPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Prefer explicit iframe token / key from the URL — third-party cookies are unreliable in GHL.
  const params = await searchParams;
  const urlKey = getGhlEmbedSecret();
  const signingSecret = getEmbedSessionSigningSecret();
  const verifySecrets = getEmbedSessionVerifySecrets();
  let embedToken = firstSearchParam(params.embedToken);
  if (embedToken) {
    const verified = await verifyEmbedSessionToken(embedToken, verifySecrets);
    if (!verified) embedToken = null;
  }
  // Reuse a valid signed token; mint ONLY with the proxy-aligned signing secret.
  if (!embedToken) {
    const key = embedKeyFromSearchRecord(params);
    if (key && embedKeyIsValid(key, urlKey) && signingSecret) {
      embedToken = await mintEmbedSessionToken(signingSecret);
    }
  }
  const session = await getPimSession(embedToken);
  if (!session) {
    return (
      <main className="flex h-full min-h-0 flex-1 items-center justify-center bg-[#FAFAFA] px-6 text-sm text-slate-700">
        This embed link is missing a valid access key (?key= / ?access_key= /
        ?embedKey=).
      </main>
    );
  }

  const actor = readActorFromSearchRecord(params);
  const featureFlags = getShowroomFeatureFlags();

  let initialCards: SalesStockCard[] = [];
  let initialSyncedAt: string | null = null;
  let initialBadge: HubSyncBadge | undefined;
  let initialSyncError: string | null = null;
  let initialTabCounts: Partial<Record<ShowroomSalesTab, number>> | undefined;
  let initialCertifiedCount: number | undefined;
  try {
    const snapshot = await loadShowroomSalesInventory({
      tab: SHOWROOM_DEFAULT_SALES_TAB,
      inStockOnly: true,
    });
    if (snapshot.ok) {
      initialCards = snapshot.cards;
      initialSyncedAt = snapshot.syncedAt;
      initialBadge = snapshot.badge;
      initialSyncError = snapshot.syncErrored ? "sync_failed" : null;
      initialTabCounts = snapshot.tabCounts;
      initialCertifiedCount = snapshot.certifiedTotalCount;
    }
  } catch {
    // Client reload still available.
  }

  return (
    <div className="h-full min-h-0 flex-1 overflow-auto bg-[#FAFAFA] text-slate-900">
      <div className="mx-auto max-w-6xl px-4 py-6">
        <SalesStockView
          initialCards={initialCards}
          initialSyncedAt={initialSyncedAt}
          initialBadge={initialBadge}
          initialSyncError={initialSyncError}
          initialTab={SHOWROOM_DEFAULT_SALES_TAB}
          initialTabCounts={initialTabCounts}
          initialCertifiedCount={initialCertifiedCount}
          featureFlags={featureFlags}
          ghlUserId={actor.ghlUserId}
          ghlUserEmail={actor.ghlUserEmail}
        />
      </div>
    </div>
  );
}
