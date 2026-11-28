/**
 * POST /api/ecommerce/woo-provision
 * Store readiness audit (read-only) or 1-click auto-provision (apply).
 * Auth: GHL Admin / PIM session / embed token OR PrimeView Partner Token.
 * Live Woo writes require { mode: "apply", confirmLiveStoreProvision: true }.
 * Never flips DOWNSTREAM_MUTATIONS or *_LEDGER_MODE.
 */
import { NextResponse } from "next/server";
import {
  extractEmbedTokenFromHeaders,
  getGhlEmbedSecret,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import { getPimSession } from "@/lib/pim-audit";
import { shippingSecretMatches } from "@/server/shipping/woo-checkout-quote";
import {
  runWooStoreProvision,
  type WooProvisionMode,
} from "@/server/ecommerce/woo-store-provisioner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function partnerTokenOk(request: Request): boolean {
  const expected = (process.env.PRIMEVIEW_HANDOFF_TOKEN ?? "").trim();
  if (!expected) return false;
  const url = new URL(request.url);
  const provided =
    request.headers.get("x-ccpatio-partner-token") ||
    url.searchParams.get("token") ||
    "";
  return shippingSecretMatches(provided, expected);
}

async function authorize(request: Request): Promise<boolean> {
  if (await getPimSession()) return true;
  if (partnerTokenOk(request)) return true;
  const secret = getGhlEmbedSecret();
  const token = extractEmbedTokenFromHeaders((n) => request.headers.get(n));
  return Boolean(await verifyEmbedSessionToken(token, secret));
}

export async function POST(request: Request) {
  if (!(await authorize(request))) {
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
