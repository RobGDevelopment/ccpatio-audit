/**
 * POST /api/ecommerce/woo-provision
 * Store readiness audit (read-only) or 1-click auto-provision (apply).
 * Auth: GHL Admin / PIM session / embed token OR PrimeView Partner Token.
 * Live Woo writes require { mode: "apply", confirmLiveStoreProvision: true }.
 * Partner sessions may only apply against a verified Staging host.
 * Never flips DOWNSTREAM_MUTATIONS or *_LEDGER_MODE.
 */
import { NextResponse } from "next/server";
import { authorizeEcommerceOperatorRequest } from "@/server/ecommerce/portal-route-auth";
import {
  runWooStoreProvision,
  type WooProvisionMode,
} from "@/server/ecommerce/woo-store-provisioner";
import { partnerWooWriteBlockReason } from "@/server/pipeline/ledger-mode";
import { resolveWooConnection } from "@/server/woocommerce/woo-catalog-sync";
import { hydrateWooConnectionFromDb } from "@/server/woocommerce/woo-credentials-store";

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

  if (mode === "apply" && actor.isPartner) {
    await hydrateWooConnectionFromDb().catch(() => undefined);
    const conn = resolveWooConnection();
    const blockReason = partnerWooWriteBlockReason({
      activeHost: conn.configured ? conn.host : null,
      requireVerifiedStaging: true,
    });
    if (blockReason) {
      return NextResponse.json(
        { ok: false, error: "partner_staging_only", message: blockReason },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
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
