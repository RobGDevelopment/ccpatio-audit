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
import type { ViewerSwatchSelection } from "@/components/viewer/PhotorealisticProductViewer";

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

  const db = getDb();
  const [row] = await db
    .select({
      globalSku: ecommerce_listings.global_sku,
      wooSku: ecommerce_listings.woo_sku,
      glbUrl: ecommerce_listings.model_3d_glb_url,
      usdzUrl: ecommerce_listings.model_3d_usdz_url,
      posterUrl: ecommerce_listings.model_3d_poster_url,
      materialSlots: ecommerce_listings.model_3d_material_slots,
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

  if (!row?.glbUrl) {
    return <EmptyGlbState sku={sku} embed={embed} />;
  }

  const rawSlots = Array.isArray(row.materialSlots) ? row.materialSlots : [];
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

  // Query params accept finish SKUs (preferred) or hex/CSS colors.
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

  return (
    <main
      className={
        embed
          ? "min-h-screen w-full bg-transparent"
          : "mx-auto flex min-h-screen max-w-5xl flex-col gap-4 bg-stone-50 px-4 py-6"
      }
    >
      {!embed ? (
        <header className="space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wide text-stone-500">
            CC Patio · Photorealistic 360°
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-stone-900">
            {row.wooSku?.trim() || row.globalSku}
          </h1>
          <p className="text-sm text-stone-600">
            Studio HDRI · ACESFilmicToneMapping · ground contact shadows · PBR slots (Frame Powder
            Coat, Cushion Fabric, Tabletop Stone, Accent / Welt) · AR Quick Look / Scene Viewer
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
        <PhotorealisticProductViewerLazy
          glbUrl={row.glbUrl}
          usdzUrl={row.usdzUrl}
          posterUrl={row.posterUrl}
          materialSlots={materialSlots}
          swatches={swatches}
          autoRotate={!embed}
          studioControlsEnabled={studioControlsEnabled}
        />
      </div>
    </main>
  );
}
