/**
 * POST /api/ecommerce/woo-sync
 * Authenticated bulk / single WooCommerce catalog sync entrypoint.
 * Supports confirmLiveCatalogPush for storefront catalog writes without
 * flipping ERP DOWNSTREAM_MUTATIONS.
 */
import { NextResponse } from "next/server";
import { syncApprovedToWoo, runPortalStagingPush } from "@/app/embed/admin/master-catalog/actions";
import { authorizeEcommerceOperatorRequest } from "@/server/ecommerce/portal-route-auth";
import { canEditCatalogMerchandising } from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  assertCatalogWriteAllowed,
  CATALOG_PRACTICE_MESSAGE,
} from "@/server/catalog/publish-guard";
import {
  liveCatalogPushDeniedMessage,
  resolveActiveWooHost,
  resolveLiveCatalogPushActor,
} from "@/server/ecommerce/live-push-trust";
import { partnerWooWriteBlockReason } from "@/server/pipeline/ledger-mode";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  const actor = await authorizeEcommerceOperatorRequest(request);
  if (!actor.ok) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  // One merchandising gate for every operator — internal catalog admins / approvers
  // (Rob, Mia, Kian, GHL iframe) AND verified PrimeView partner editors (John, Yardi).
  // Verified identities that cannot edit the catalog get 403. Live (Production) pushes
  // have their own, stricter allowlist below.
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
    skus?: string[];
    confirmLiveCatalogPush?: boolean;
    overwrite_legacy_media?: boolean;
    kind?: string;
    mode?: string;
    sku?: string;
    cursor?: number;
    limit?: number;
  } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  // Phase 0a Website Push Lock: Practice answer before any Woo I/O or roster work.
  const lock = assertCatalogWriteAllowed();
  if (!lock.allowed) {
    return NextResponse.json(
      {
        ok: false,
        practice: true,
        mode: lock.mode,
        reasons: lock.reasons,
        error: CATALOG_PRACTICE_MESSAGE,
      },
      { status: 423 },
    );
  }

  // Live-push allowlist (Rob, Mia, Yardi), after the Practice answer and before any Woo I/O.
  // Identity comes from the signed session only (Hub login, verified embed token, or a verified
  // Staff Sign-In token), never from the request body. Callers off the list, partners included,
  // may still push when the active Woo store is a verified Staging host.
  const liveActor = await resolveLiveCatalogPushActor(actor.embedToken ?? null);
  if (!liveActor.allowed) {
    const partner = actor.isPartner === true || liveActor.partner;
    const blockReason = partnerWooWriteBlockReason({
      activeHost: await resolveActiveWooHost(),
      selectedDestination: null,
      requireVerifiedStaging: true,
    });
    if (blockReason) {
      return NextResponse.json(
        {
          ok: false,
          error: partner ? "partner_live_push_denied" : "live_push_not_allowed",
          message: liveCatalogPushDeniedMessage(liveActor.session, { partner, access: liveActor }),
        },
        { status: 403 },
      );
    }
  }

  if (body.confirmLiveCatalogPush === true) {
    const kind =
      body.kind === "swatches_scales" || body.kind === "certified_catalog"
        ? body.kind
        : body.sku || (Array.isArray(body.skus) && body.skus.length === 1)
          ? "certified_catalog"
          : "certified_catalog";
    const mode =
      body.mode === "finishes" || body.mode === "sku" || body.mode === "catalog"
        ? body.mode
        : body.sku || (body.skus && body.skus.length === 1)
          ? "sku"
          : "catalog";
    const sku =
      typeof body.sku === "string"
        ? body.sku
        : Array.isArray(body.skus) && body.skus[0]
          ? body.skus[0]
          : null;
    const result = await runPortalStagingPush({
      kind,
      mode,
      sku,
      confirmLiveCatalogPush: true,
      // Phase 0a: preserve the live WordPress gallery unless overwrite is explicitly requested.
      overwrite_legacy_media: body.overwrite_legacy_media === true,
      preserveWpImages: body.overwrite_legacy_media !== true,
      authorizedByApiRoute: true,
      partnerSession: actor.isPartner === true,
      // Phase 5.1: forward the verified token so the push resolves the same session
      // (trusted live-push checks see the real identity, not `null`).
      embedToken: actor.embedToken ?? null,
      cursor: typeof body.cursor === "number" ? body.cursor : 0,
      limit: typeof body.limit === "number" ? body.limit : 8,
    });
    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  }

  const skus = Array.isArray(body.skus) ? body.skus : [];
  if (skus.length === 0) {
    return NextResponse.json({ error: "skus_required" }, { status: 400 });
  }
  const result = await syncApprovedToWoo(skus, actor.embedToken ?? null);
  return NextResponse.json(result);
}
