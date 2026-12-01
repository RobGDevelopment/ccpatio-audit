import Link from "next/link";
import { connection } from "next/server";
import { canvas } from "@/app/admin/factory-bom/factory-bom-ui";
import { listPendingAirlockBuilds } from "@/server/factory-bom/airlock-actions";
import { loadChildMeta } from "@/server/factory-bom/intake/child-meta";
import { loadIntakeSnapshot } from "@/server/factory-bom/load-airlock-snapshot";
import {
  loadCadCutListGenerationGate,
  formatAccuracySummary,
} from "@/server/factory-bom/cut-card-token";
import {
  mapConfidenceToSourceAccuracy,
  summarizeSourceAccuracy,
  SOURCE_ACCURACY_LABELS,
  type SourceAccuracy,
} from "@/lib/intake/glb-mesh-inspect";
import { AirlockQueue } from "./AirlockQueue";

export const dynamic = "force-dynamic";

function extractAccuracyFromSnapshot(
  snapshot: Awaited<ReturnType<typeof loadIntakeSnapshot>> | null,
): { exact_cad: number; glb_mesh_estimate: number; lines: Array<{ name: string; accuracy: SourceAccuracy }> } {
  if (!snapshot?.cadUpload) {
    return { exact_cad: 0, glb_mesh_estimate: 0, lines: [] };
  }
  const ext = String(snapshot.cadUpload.ext ?? "").toLowerCase() === "dae" ? "dae" : "glb";
  const geom = snapshot.cadUpload.geometry_snapshot as {
    components?: Array<{ name?: string; confidence?: string; sourceAccuracy?: SourceAccuracy }>;
    cutList?: Array<{ sourceName?: string; sourceAccuracy?: SourceAccuracy; confidence?: string }>;
  } | null;
  const lines: Array<{ name: string; accuracy: SourceAccuracy }> = [];
  if (Array.isArray(geom?.cutList) && geom.cutList.length > 0) {
    for (const cut of geom.cutList) {
      const accuracy =
        cut.sourceAccuracy ??
        mapConfidenceToSourceAccuracy(cut.confidence, ext);
      lines.push({ name: cut.sourceName ?? "cut", accuracy });
    }
  } else if (Array.isArray(geom?.components)) {
    for (const comp of geom.components) {
      if (!comp?.name) continue;
      const accuracy =
        comp.sourceAccuracy ??
        mapConfidenceToSourceAccuracy(comp.confidence, ext);
      lines.push({ name: comp.name, accuracy });
    }
  }
  const summary = summarizeSourceAccuracy(lines.map((l) => ({ sourceAccuracy: l.accuracy })));
  return { ...summary, lines };
}

export default async function FactoryAirlockPage({
  searchParams,
}: {
  searchParams: Promise<{ sku?: string }>;
}) {
  await connection();
  const pending = await listPendingAirlockBuilds();
  const cutListGate = await loadCadCutListGenerationGate();

  if (!pending.ok && pending.error === "not_authorized") {
    return (
      <main className={`flex min-h-screen items-center justify-center px-6 ${canvas}`}>
        <div className="max-w-md rounded-2xl border border-rose-200 bg-white p-8">
          <p className="text-xs font-semibold uppercase tracking-wide text-rose-700">401 Unauthorized</p>
          <h1 className="mt-2 text-lg font-semibold text-slate-900">Factory Manager session required</h1>
          <p className="mt-2 text-sm text-slate-600">
            Approve and reject are limited to a signed-in Ops Manager or SuperAdmin. The GoHighLevel
            embed key is not that session.
          </p>
        </div>
      </main>
    );
  }

  const builds = pending.ok ? pending.builds : [];
  const schemaPending = !pending.ok && pending.error === "airlock_schema_pending";
  const params = await searchParams;
  const selectedSku = params.sku?.trim().toUpperCase() || "";
  const selected = builds.find((build) => build.rootSku === selectedSku) ?? null;

  let snapshot = null;
  let products: Awaited<ReturnType<typeof loadChildMeta>> = [];
  if (selected) {
    snapshot = await loadIntakeSnapshot(selected.rootSku);
    const skus = Array.from(
      new Set([
        snapshot.rootSku,
        ...snapshot.lines.map((line) => line.child_sku),
        ...snapshot.lines.map((line) => line.parent_sku),
      ]),
    );
    products = await loadChildMeta(skus);
  }

  const accuracy = extractAccuracyFromSnapshot(snapshot);

  return (
    <div className={`flex min-h-screen flex-col font-sans ${canvas}`}>
      <header className="flex h-14 shrink-0 items-center gap-4 border-b border-slate-200 bg-white px-6">
        <Link href="/" className="text-sm font-medium text-slate-500 hover:text-slate-800">
          ← Launchpad
        </Link>
        <div className="h-4 w-px bg-slate-200" />
        <h1 className="text-sm font-semibold uppercase tracking-wide text-slate-800">
          Factory Airlock
        </h1>
        <span className="text-xs text-slate-500">{builds.length} waiting for review</span>
      </header>

      <div className="border-b border-slate-200 bg-white px-6 py-3">
        {cutListGate.ok ? (
          <p className="text-sm text-slate-700">
            CAD cut-list / shop build-plan generation is enabled. Outputs stay{" "}
            <span className="font-semibold">staged for factory review</span> — no silent Katana MRP
            writes and no Woo auto-publish. Accuracy:{" "}
            <span className="font-medium">{SOURCE_ACCURACY_LABELS.exact_cad}</span> vs{" "}
            <span className="font-medium">{SOURCE_ACCURACY_LABELS.glb_mesh_estimate}</span>.
          </p>
        ) : (
          <p className="text-sm text-amber-900">
            CAD cut-list / shop build-plan generation is locked ({cutListGate.reason}). Enable{" "}
            <span className="font-semibold">cad_cut_list_and_build_plan</span> on Sync &amp; Health
            to unlock generation. Existing airlock drafts remain review-only.
          </p>
        )}
        {selected && accuracy.lines.length > 0 ? (
          <p className="mt-1 text-xs text-slate-500">
            Selected draft: {formatAccuracySummary(accuracy)}
            {accuracy.lines.slice(0, 4).map((line) => (
              <span key={`${line.name}-${line.accuracy}`} className="ml-2 inline-block">
                {line.name}: {SOURCE_ACCURACY_LABELS[line.accuracy]}
              </span>
            ))}
          </p>
        ) : null}
      </div>

      <AirlockQueue
        builds={builds}
        schemaPending={schemaPending}
        selected={selected}
        snapshot={snapshot}
        products={products}
      />
    </div>
  );
}
