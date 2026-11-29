import ExecutiveAuthGate from "@/app/embed/admin/master-catalog/ecommerce/ExecutiveAuthGate";
import { TrainingHub } from "@/components/mission-control/TrainingHub";
import { getPimSession } from "@/lib/pim-audit";
import { resolveMasterCatalogEmbedAuth } from "@/server/ecommerce/master-catalog-embed-auth";
import { isPartnerSession } from "@/server/ecommerce/partner-portal-access";

export const dynamic = "force-dynamic";

export default async function EmbedTrainingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const auth = await resolveMasterCatalogEmbedAuth(params);
  if (!auth.ok) {
    return <ExecutiveAuthGate message={auth.message} setupUrl={auth.setupUrl} />;
  }
  const session = await getPimSession(auth.embedToken);
  if (isPartnerSession(session)) {
    return (
      <ExecutiveAuthGate
        message="Training Hub is restricted to CC Patio internal operators."
        setupUrl="/embed/training?key=<GHL_EMBED_SECRET>"
      />
    );
  }

  return (
    <main className="h-full min-h-0 flex-1 overflow-y-auto bg-[#FAFAFA] text-slate-900">
      <div className="mx-auto max-w-6xl space-y-8 px-4 py-6 sm:px-6 sm:py-8">
        <TrainingHub />
      </div>
    </main>
  );
}
