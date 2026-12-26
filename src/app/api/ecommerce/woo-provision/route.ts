/**
 * POST /api/ecommerce/woo-provision
 * Store readiness audit (read-only) or 1-click auto-provision (apply).
 * Auth: GHL Admin / PIM session / embed token OR PrimeView Partner Token.
 * Live Woo writes require { mode: "apply", confirmLiveStoreProvision: true }.
 * Partner sessions, and anyone off the live-push allowlist, may only apply against a
 * verified Staging host.
 * Never flips DOWNSTREAM_MUTATIONS or *_LEDGER_MODE.
 */
import { NextResponse } from "next/server";
import { authorizeEcommerceOperatorRequest } from "@/server/ecommerce/portal-route-auth";
import {
  runWooStoreProvision,
  type WooProvisionMode,
} from "@/server/ecommerce/woo-store-provisioner";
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
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  let body: {
    mode?: string;
    confirmLiveStoreProvision?: boolean;
    archiveLegacyNonAluminum?: boolean;
  } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  const mode: WooProvisionMode = body.mode === "apply" ? "apply" : "audit";

  if (mode === "apply" && body.confirmLiveStoreProvision !== true) {
    return NextResponse.json(
      {
        ok: false,
        error: "confirmLiveStoreProvision_required",
        message:
          'Apply mode requires { confirmLiveStoreProvision: true }. Use mode: "audit" for read-only checks.',
      },
      { status: 400 },
    );
  }

  // Apply writes store settings to the active Woo store. Off the live-push allowlist (Rob, Mia,
  // Yardi; partner handoff claims always) it may only target a verified Staging host. Identity
  // comes from the signed session, never from the body.
  if (mode === "apply") {
    const liveActor = await resolveLiveCatalogPushActor(actor.embedToken ?? null);
    const partner = actor.isPartner === true || liveActor.partner;
    if (!liveActor.allowed) {
      const blockReason = partnerWooWriteBlockReason({
        activeHost: await resolveActiveWooHost(),
        requireVerifiedStaging: true,
      });
      if (blockReason) {
        return NextResponse.json(
          {
            ok: false,
            error: partner ? "partner_staging_only" : "live_push_not_allowed",
            message: liveCatalogPushDeniedMessage(liveActor.session, { partner, access: liveActor }),
          },
          { status: 403, headers: { "Cache-Control": "no-store" } },
        );
      }
    }
  }

  const result = await runWooStoreProvision({
    mode,
    confirmLiveStoreProvision: body.confirmLiveStoreProvision === true,
    archiveLegacyNonAluminum: body.archiveLegacyNonAluminum === true,
  });

  return NextResponse.json(result, {
    status: result.blockedByWpHttp500 ? 200 : result.ok ? 200 : 200,
    headers: { "Cache-Control": "no-store" },
  });
}
