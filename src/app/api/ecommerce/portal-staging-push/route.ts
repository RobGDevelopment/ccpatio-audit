/**
 * POST /api/ecommerce/portal-staging-push
 * Staging / authorized catalog push actions that never flip ERP env flags.
 * Auth: GHL embed session OR PIM session OR PrimeView Partner Token.
 */
import { NextResponse } from "next/server";
import {
  extractEmbedTokenFromHeaders,
  getGhlEmbedSecret,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import { getPimSession } from "@/lib/pim-audit";
import { runPortalStagingPush } from "@/app/embed/admin/master-catalog/actions";
import { shippingSecretMatches } from "@/server/shipping/woo-checkout-quote";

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

async function authorizePortalApi(request: Request): Promise<boolean> {
  if (await getPimSession()) return true;
  if (partnerTokenOk(request)) return true;
  const secret = getGhlEmbedSecret();
  const token = extractEmbedTokenFromHeaders((n) => request.headers.get(n));
  return Boolean(await verifyEmbedSessionToken(token, secret));
}

export async function POST(request: Request) {
  if (!(await authorizePortalApi(request))) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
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
    confirmLiveCatalogPush: body.confirmLiveCatalogPush === true,
    overwrite_legacy_media: body.overwrite_legacy_media === true,
    authorizedByApiRoute: true,
    cursor: typeof body.cursor === "number" ? body.cursor : 0,
    limit: typeof body.limit === "number" ? body.limit : 8,
  });
  return NextResponse.json(result, { status: result.ok ? 200 : 400 });
}
