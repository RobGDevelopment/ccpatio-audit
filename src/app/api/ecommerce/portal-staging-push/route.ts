/**
 * POST /api/ecommerce/portal-staging-push
 * Staging / authorized catalog push actions that never flip ERP env flags.
 * Auth: GHL embed session OR PIM session OR PrimeView Partner Token.
 */
import { NextResponse } from "next/server";
import { runPortalStagingPush } from "@/app/embed/admin/master-catalog/actions";
import { authorizeEcommerceOperatorRequest } from "@/server/ecommerce/portal-route-auth";
import { canEditCatalogMerchandising } from "@/server/ecommerce/ecommerce-32-finish-roster";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  const actor = await authorizeEcommerceOperatorRequest(request);
  if (!actor.ok) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  // Phase 5.1 Stage 4 (R2): same merchandising gate as /api/ecommerce/woo-sync — a
  // verified identity that cannot edit the catalog never reaches the push engine.
  if (
    !canEditCatalogMerchandising({
      email: actor.email,
      role: actor.role ?? null,
      embedSession: actor.embedSession === true,
      partnerSession: actor.isPartner === true,
    })
  ) {
    return NextResponse.json(
      { ok: false, error: "forbidden", message: "Your login cannot push catalog products to the website." },
      { status: 403 },
    );
  }
  let body: {
    kind?: string;
    preserveWpImages?: boolean;
    mode?: string;
    sku?: string;
    confirmLiveCatalogPush?: boolean;
    overwrite_legacy_media?: boolean;
    cursor?: number;
    limit?: number;
    phaseScope?: "phase1_only" | "all_phases" | null;
    selectedDestination?: string | null;
    typedEnvironmentConfirmation?: string | null;
    confirmPreflight?: boolean;
  } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }
  const kind =
    body.kind === "swatches_scales" || body.kind === "certified_catalog"
      ? body.kind
      : null;
  if (!kind) {
    return NextResponse.json({ ok: false, error: "kind_required" }, { status: 400 });
  }
  const mode =
    body.mode === "catalog" || body.mode === "finishes" || body.mode === "sku"
      ? body.mode
      : undefined;
  const result = await runPortalStagingPush({
    kind,
    preserveWpImages: body.preserveWpImages !== false && body.overwrite_legacy_media !== true,
    mode,
    sku: typeof body.sku === "string" ? body.sku : null,
    phaseScope:
      body.phaseScope === "phase1_only" || body.phaseScope === "all_phases"
        ? body.phaseScope
        : null,
    confirmLiveCatalogPush: body.confirmLiveCatalogPush === true,
    overwrite_legacy_media: body.overwrite_legacy_media === true,
    authorizedByApiRoute: true,
    partnerSession: actor.isPartner === true,
    // Phase 5.1: forward the verified token so trusted-live-push checks see the real session.
    embedToken: actor.embedToken ?? null,
    cursor: typeof body.cursor === "number" ? body.cursor : 0,
    limit: typeof body.limit === "number" ? body.limit : 8,
    selectedDestination: body.selectedDestination ?? null,
    typedEnvironmentConfirmation: body.typedEnvironmentConfirmation ?? null,
    confirmPreflight: body.confirmPreflight === true,
  });
  return NextResponse.json(result, { status: result.ok ? 200 : 400 });
}
