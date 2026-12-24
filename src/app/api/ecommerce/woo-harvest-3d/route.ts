/**
 * POST /api/ecommerce/woo-harvest-3d
 * Pull Copy + Photos/Galleries + 3D + Slugs from WooCommerce into Hub SSOT
 * (empty unlocked fields only). Auth: GHL Admin / PIM / embed / PrimeView Partner.
 * Body: { mode: "dry_run" | "apply", fieldGroups?: string[], catalog?: boolean }
 * Partner sessions may dry-run anything and, since Phase 5.1, APPLY the catalog
 * harvest (`catalog: true`) when they pass `canEditCatalogMerchandising`; the legacy
 * non-catalog 3D `apply` stays internal-only.
 */
import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { canEditCatalogMerchandising } from "@/server/ecommerce/ecommerce-32-finish-roster";
import { authorizeEcommerceOperatorRequest } from "@/server/ecommerce/portal-route-auth";
import { bustWooPullFeedCache } from "@/server/ecommerce/pull-feed-cache-bust";
import { revalidateShowroomMedia } from "@/server/showroom/revalidate-showroom-media";
import {
  runWooHarvest3d,
  type Harvest3dMode,
} from "@/server/ecommerce/woo-harvest-3d";
import {
  runWooHarvestCatalog,
  type HarvestFieldGroup,
} from "@/server/ecommerce/woo-harvest-catalog";
import { resolvePortalActorLabel } from "@/server/ecommerce/portal-audit-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const VALID_GROUPS = new Set<HarvestFieldGroup>([
  "descriptions",
  "gallery",
  "models_3d",
  "slugs",
]);

/** Phase 5.1: partner `apply` is allowed for the catalog harvest only, and only for editors. */
function canPartnerApplyCatalogHarvest(input: {
  catalog: unknown;
  email: string | null | undefined;
}): boolean {
  if (input.catalog !== true) return false;
  return canEditCatalogMerchandising({ email: input.email ?? null, partnerSession: true });
}

export async function POST(request: Request) {
  const actor = await authorizeEcommerceOperatorRequest(request);
  if (!actor.ok) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  let body: {
    mode?: string;
    fieldGroups?: string[];
    catalog?: boolean;
  } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  const mode: Harvest3dMode = body.mode === "apply" ? "apply" : "dry_run";
  // Phase 5.1: a verified partner catalog editor may APPLY the catalog harvest
  // (`catalog: true` — fill-empty-only, lock-aware, batch-undoable). The legacy
  // non-catalog 3D harvest stays CC Patio internal-only.
  if (
    mode === "apply" &&
    actor.isPartner &&
    !canPartnerApplyCatalogHarvest({ catalog: body.catalog, email: actor.email })
  ) {
    return NextResponse.json(
      {
        ok: false,
        error: "internal_only",
        message:
          body.catalog === true
            ? "Your login cannot apply a WooCommerce catalog pull. Ask a CC Patio catalog admin."
            : "Only CC Patio internal operators may apply the legacy 3D-only WooCommerce harvest. Use the catalog pull instead.",
      },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }
  const useCatalog =
    body.catalog === true ||
    (Array.isArray(body.fieldGroups) && body.fieldGroups.length > 0);

  if (useCatalog) {
    const fieldGroups = (body.fieldGroups ?? [])
      .map((g) => g as HarvestFieldGroup)
      .filter((g) => VALID_GROUPS.has(g));
    const result = await runWooHarvestCatalog({
      mode,
      fieldGroups: fieldGroups.length ? fieldGroups : undefined,
      actor: {
        email: actor.email ?? null,
        label: resolvePortalActorLabel(actor.email, actor.name),
      },
    });
    if (mode === "apply" && result.updated > 0) {
      revalidateShowroomMedia();
      revalidatePath("/embed/admin/master-catalog");
      await bustWooPullFeedCache();
    }
    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const result = await runWooHarvest3d({ mode });
  if (mode === "apply" && (result.updated > 0 || result.imagesUpdated > 0)) {
    revalidateShowroomMedia();
  }

  return NextResponse.json(result, {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
