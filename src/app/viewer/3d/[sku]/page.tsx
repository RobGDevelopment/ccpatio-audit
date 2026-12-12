import Link from "next/link";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ecommerce_listings } from "@/server/db/schema";
import {
  canonicalizeMaterialSlotKey,
  HUB_MATERIAL_SLOT_DEFS,
} from "@/server/ecommerce/woo-3d-asset-pipeline";
import {
  resolveViewerFinishPbr,
  type ViewerFinishPbrMaps,
} from "@/server/assets/finish-assets";
import {
  canActivate,
  loadOperatorCapabilities,
} from "@/server/ecommerce/operator-capabilities";
import PhotorealisticProductViewerLazy from "@/components/viewer/PhotorealisticProductViewerLazy";
import CCPatioViewerHostLazy from "@/components/viewer/CCPatioViewerHostLazy";
import type { ViewerSwatchSelection } from "@/components/viewer/PhotorealisticProductViewer";
import type { SlotFinish, SlotName } from "@ccpatio/viewer-3d";

export const dynamicParams = true;
export const revalidate = 60;

type PageProps = {
  params: Promise<{ sku: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function pickSwatch(sp: Record<string, string | string[] | undefined>, key: string) {
  const v = sp[key];
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function wantsV2Candidate(
  sp: Record<string, string | string[] | undefined>,
): boolean {
  const version = pickSwatch(sp, "version");
  const candidate = pickSwatch(sp, "candidate");
  return (
    version === "v2_candidate" ||
    version === "v2" ||
    candidate === "1" ||
    candidate === "true"
  );
}

function toSlotMaps(pbr: ViewerFinishPbrMaps) {
  return {
    sku: pbr.sku,
    hex: pbr.hex,
    texture_2k_url: pbr.texture_2k_url,
    normal_map_url: pbr.normal_map_url,
    roughness_map_url: pbr.roughness_map_url,
  };
}

function EmptyGlbState({ sku, embed }: { sku: string; embed: boolean }) {
  return (
    <main
      className={
        embed
          ? "flex min-h-screen w-full items-center justify-center bg-stone-50 p-6"
          : "mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-4 bg-stone-50 px-4 py-10"
      }
      data-testid="viewer-3d-empty-state"
    >
      <div className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-wide text-stone-500">
          CC Patio · 3D Viewer
        </p>
        <h1 className="mt-1 text-xl font-semibold text-stone-900">
          3D model not ready for {sku}
        </h1>
        <p className="mt-2 text-sm text-stone-600">
          This SKU does not have a verified .GLB yet. Stage a model in Catalog media (3D &amp;
          Gallery Studio), wait for the paired .USDZ to verify, then reopen Preview 3D / AR.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link
            href="/embed/admin/master-catalog?tab=intake"
            className="inline-flex items-center rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white hover:bg-slate-800"
            data-testid="viewer-3d-empty-cta"
          >
            Open 3D media staging
          </Link>
          <Link
            href="/embed/admin/master-catalog"
            className="inline-flex items-center rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm font-medium text-stone-700 hover:bg-stone-50"
          >
            Back to catalog
          </Link>
        </div>
      </div>
    </main>
  );
}

export default async function Product3dViewerPage({ params, searchParams }: PageProps) {
  const { sku: raw } = await params;
  const sp = await searchParams;
  const sku = (raw ?? "").trim().toUpperCase();
  if (!sku) {
    return <EmptyGlbState sku="(missing SKU)" embed={false} />;
  }

  const embed = pickSwatch(sp, "embed") === "1";
  const useCandidate = wantsV2Candidate(sp);

  const db = getDb();
  const [row] = await db
    .select({
      globalSku: ecommerce_listings.global_sku,
      wooSku: ecommerce_listings.woo_sku,
      glbUrl: ecommerce_listings.model_3d_glb_url,
      usdzUrl: ecommerce_listings.model_3d_usdz_url,
      posterUrl: ecommerce_listings.model_3d_poster_url,
      materialSlots: ecommerce_listings.model_3d_material_slots,
      v2Glb: ecommerce_listings.v2_candidate_glb_url,
      v2Ao: ecommerce_listings.v2_candidate_ao_ktx2_url,
      v2Poster: ecommerce_listings.v2_candidate_poster_webp_url,
      v2Status: ecommerce_listings.v2_candidate_status,
      viewerEngine: ecommerce_listings.viewer_3d_engine,
    })
    .from(ecommerce_listings)
    .where(
      and(
        isNull(ecommerce_listings.archived_at),
        or(
          eq(sql`upper(${ecommerce_listings.global_sku})`, sku),
          eq(sql`upper(coalesce(${ecommerce_listings.woo_sku}, ''))`, sku),
        ),
      ),
    )
    .limit(1);

  const candidateReady =
    useCandidate &&
    !!row?.v2Glb &&
    (row.v2Status === "candidate_ready" || row.v2Status === "approved");

  if (!candidateReady && !row?.glbUrl) {
    return <EmptyGlbState sku={sku} embed={embed} />;
  }
  if (useCandidate && !candidateReady) {
    return <EmptyGlbState sku={`${sku} (v2 candidate)`} embed={embed} />;
  }

  const rawSlots = Array.isArray(row?.materialSlots) ? row!.materialSlots : [];
  const materialSlots = HUB_MATERIAL_SLOT_DEFS.map((def) => {
    const hit = rawSlots.find((s) => {
      if (!s || typeof s !== "object") return false;
      const slot = (s as { slot?: string }).slot;
      return canonicalizeMaterialSlotKey(slot) === def.key;
    }) as { mesh_name?: string | null } | undefined;
    return {
      slot: def.key,
      label: def.label,
      mesh_name: hit?.mesh_name?.trim() || null,
    };
  });

  const frameRaw = pickSwatch(sp, "frame") ?? pickSwatch(sp, "powder");
  const fabricRaw = pickSwatch(sp, "fabric") ?? pickSwatch(sp, "cushion");
  const dektonRaw = pickSwatch(sp, "dekton") ?? pickSwatch(sp, "stone");
  const accentRaw = pickSwatch(sp, "accent") ?? pickSwatch(sp, "welt");

  const [framePbr, fabricPbr, dektonPbr, accentPbr] = await Promise.all([
    resolveViewerFinishPbr(frameRaw),
    resolveViewerFinishPbr(fabricRaw),
    resolveViewerFinishPbr(dektonRaw),
    resolveViewerFinishPbr(accentRaw),
  ]);

  const swatches: ViewerSwatchSelection = {
    framePowderCoat: framePbr.hex ?? frameRaw,
    framePowderCoatMaps: toSlotMaps(framePbr),
    cushionFabric: fabricPbr.hex ?? fabricRaw,
    cushionFabricMap: fabricPbr.texture_2k_url,
    cushionFabricMaps: toSlotMaps(fabricPbr),
    tabletopStone: dektonPbr.hex ?? dektonRaw,
    tabletopStoneMap: dektonPbr.texture_2k_url,
    tabletopStoneMaps: toSlotMaps(dektonPbr),
    accentWelt: accentPbr.hex ?? accentRaw,
    accentWeltMaps: toSlotMaps(accentPbr),
  };

  const caps = await loadOperatorCapabilities().catch(() => null);
  const studioControlsEnabled = caps
    ? canActivate("3d_viewer_studio_controls", caps).ok
    : false;

  const initialFinishes: Partial<Record<SlotName, SlotFinish>> = {
    Frame: {
      sku: framePbr.sku ?? undefined,
      hex: framePbr.hex,
      mapUrl: framePbr.texture_2k_url,
      solidCalibrated: !framePbr.texture_2k_url,
    },
    Cushion: {
      sku: fabricPbr.sku ?? undefined,
      hex: fabricPbr.hex,
      mapUrl: fabricPbr.texture_2k_url,
    },
    Top: {
      sku: dektonPbr.sku ?? undefined,
      hex: dektonPbr.hex,
      mapUrl: dektonPbr.texture_2k_url,
    },
  };

  return (
    <main
      className={
        embed
          ? "min-h-screen w-full bg-transparent"
          : "mx-auto flex min-h-screen max-w-5xl flex-col gap-4 bg-stone-50 px-4 py-6"
      }
      data-viewer-engine={candidateReady ? "hub_glb_v2_candidate" : "legacy"}
    >
      {!embed ? (
        <header className="space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wide text-stone-500">
            CC Patio · {candidateReady ? "PBR v2.1 Candidate" : "Photorealistic 360°"}
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-stone-900">
            {row?.wooSku?.trim() || row?.globalSku}
          </h1>
          <p className="text-sm text-stone-600">
            {candidateReady
              ? "NeutralToneMapping · UV1 RGB AO · Studio/Patio lighting · Idle TAA · @ccpatio/viewer-3d"
              : "Studio HDRI · legacy viewer · ground contact shadows · PBR slots"}
          </p>
          <ul className="flex flex-wrap gap-1.5 pt-1 text-[10px] text-stone-500">
            {materialSlots.map((s) => (
              <li
                key={s.slot}
                className="rounded-full border border-stone-200 bg-white px-2 py-0.5"
                title={s.mesh_name ?? undefined}
              >
                {s.label}
                {s.mesh_name ? ` · ${s.mesh_name}` : ""}
              </li>
            ))}
          </ul>
        </header>
      ) : null}

      <div
        className={
          embed
            ? "h-screen w-full"
            : "h-[70vh] overflow-hidden rounded-2xl border border-stone-200 shadow-sm"
        }
      >
        {candidateReady ? (
          <CCPatioViewerHostLazy
            glbUrl={row!.v2Glb!}
            aoMapUrl={row!.v2Ao}
            posterUrl={row!.v2Poster ?? row!.posterUrl}
            initialFinishes={initialFinishes}
          />
        ) : (
          <PhotorealisticProductViewerLazy
            glbUrl={row!.glbUrl!}
            usdzUrl={row!.usdzUrl}
            posterUrl={row!.posterUrl}
            materialSlots={materialSlots}
            swatches={swatches}
            autoRotate={!embed}
            studioControlsEnabled={studioControlsEnabled}
          />
        )}
      </div>
    </main>
  );
}
