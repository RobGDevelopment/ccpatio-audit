import { verifyCutCardToken, formatAccuracySummary, loadCadCutListGenerationGate } from "@/server/factory-bom/cut-card-token";
import { SOURCE_ACCURACY_LABELS } from "@/lib/intake/glb-mesh-inspect";
import { notFound } from "next/navigation";
import { getDb } from "@/server/db/client";
import { custom_build_jobs } from "@/server/db/schema";
import { eq } from "drizzle-orm";

export const dynamic = "force-dynamic";

export default async function CutCardPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const payload = verifyCutCardToken(token);
  if (!payload) return notFound();

  const db = getDb();
  const job = await db.query.custom_build_jobs.findFirst({
    where: eq(custom_build_jobs.id, payload.jobId),
  });

  if (!job) return notFound();

  const cutListGate = await loadCadCutListGenerationGate();
  const accuracyText = formatAccuracySummary(payload.sourceAccuracySummary);

  return (
    <div className="p-8 max-w-4xl mx-auto font-sans">
      <h1 className="text-3xl font-bold mb-2">Cut Card</h1>
      <h2 className="text-xl text-gray-700 mb-1">{job.display_name}</h2>
      <p className="text-gray-500 mb-4 text-sm font-mono">SKU: {payload.globalSku}</p>

      <div className="mb-6 rounded-lg border border-amber-200 bg-amber-50 p-4 text-amber-950">
        <p className="text-sm font-semibold">Staged for factory review</p>
        <p className="mt-1 text-sm">
          This cut card is a shop packet for Phoenix review. It does not auto-publish to WooCommerce
          and does not silently mutate live Katana MRP recipes.
        </p>
        <p className="mt-2 text-sm">
          Source accuracy: {accuracyText}. Prefer{" "}
          <span className="font-medium">{SOURCE_ACCURACY_LABELS.exact_cad}</span> lengths; treat{" "}
          <span className="font-medium">{SOURCE_ACCURACY_LABELS.glb_mesh_estimate}</span> as
          estimates only.
        </p>
        {!cutListGate.ok ? (
          <p className="mt-2 text-sm text-amber-900">
            Generation capability is currently off ({cutListGate.reason}). Viewing existing staged
            packets remains allowed.
          </p>
        ) : null}
      </div>

      {job.packet_storage_path ? (
        <iframe
          src={job.packet_storage_path}
          className="w-full h-[80vh] border border-gray-200 rounded-lg shadow-sm"
          title="Cut Card Document"
        />
      ) : (
        <div className="bg-amber-50 p-4 rounded-md text-amber-800 border border-amber-200">
          No PDF packet attached to this custom job.
        </div>
      )}
    </div>
  );
}
