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
import { resolveLiveCatalogPushActor } from "@/server/ecommerce/live-push-trust";
import { PARTNER_LIVE_PUSH_DENIED_MESSAGE } from "@/lib/partner-live-push-message";
import { partnerWooWriteBlockReason } from "@/server/pipeline/ledger-mode";
import { resolveWooConnection } from "@/server/woocommerce/woo-catalog-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  const actor = await authorizeEcommerceOperatorRequest(request);
  if (!actor.ok) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  // Phase 5.1: one merchandising gate for every operator — internal catalog admins /
  // approvers (Rob, Mia, Kian, GHL iframe) AND verified PrimeView partner editors
  // (John, Yardi). Verified identities that cannot edit the catalog get 403.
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

  // Phase 5.1 Stage 4 (R1): a partner session pushes to the LIVE store only as one of the
  // 5 verified named catalog approvers (Hub login or verified Staff Sign-In approver).
  // Every other partner keeps the Staging-only rule and gets an explicit 403 here when
  // the active Woo store is not a verified Staging host. Identity comes from the signed
  // session only — never from the request body.
  const liveActor = await resolveLiveCatalogPushActor(actor.embedToken ?? null);
  if ((actor.isPartner === true || liveActor.partner) && !liveActor.trusted) {
    try {
      const { hydrateWooConnectionFromDb } = await import(
        "@/server/woocommerce/woo-credentials-store"
      );
      await hydrateWooConnectionFromDb().catch(() => undefined);
    } catch {
      // soft — resolveWooConnection still reads env
    }
    const conn = resolveWooConnection();
    const blockReason = partnerWooWriteBlockReason({
      activeHost: conn.configured ? conn.host : null,
      selectedDestination: null,
      requireVerifiedStaging: true,
    });
    if (blockReason) {
      return NextResponse.json(
        { ok: false, error: "partner_live_push_denied", message: PARTNER_LIVE_PUSH_DENIED_MESSAGE },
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
