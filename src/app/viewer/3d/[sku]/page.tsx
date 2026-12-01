import { notFound } from "next/navigation";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ecommerce_listings } from "@/server/db/schema";
import { HUB_MATERIAL_SLOT_DEFS } from "@/server/ecommerce/woo-3d-asset-pipeline";
import PhotorealisticProductViewerLazy from "@/components/viewer/PhotorealisticProductViewerLazy";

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

export default async function Product3dViewerPage({ params, searchParams }: PageProps) {
  const { sku: raw } = await params;
  const sp = await searchParams;
  const sku = (raw ?? "").trim().toUpperCase();
  if (!sku) notFound();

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

  if (!row?.glbUrl) notFound();

  const rawSlots = Array.isArray(row.materialSlots) ? row.materialSlots : [];
  const materialSlots = HUB_MATERIAL_SLOT_DEFS.map((def) => {
    const hit = rawSlots.find(
      (s) =>
        s && typeof s === "object" && (s as { slot?: string }).slot === def.key,
    ) as { mesh_name?: string | null } | undefined;
    return {
      slot: def.key,
      label: def.label,
      mesh_name: hit?.mesh_name?.trim() || null,
    };
  });

  const swatches = {
    framePowderCoat: pickSwatch(sp, "frame") ?? pickSwatch(sp, "powder"),
    cushionFabric: pickSwatch(sp, "fabric") ?? pickSwatch(sp, "cushion"),
    tabletopStone: pickSwatch(sp, "dekton") ?? pickSwatch(sp, "stone"),
    accentWelt: pickSwatch(sp, "accent") ?? pickSwatch(sp, "welt"),
  };

  const embed = pickSwatch(sp, "embed") === "1";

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
        />
      </div>
    </main>
  );
}
