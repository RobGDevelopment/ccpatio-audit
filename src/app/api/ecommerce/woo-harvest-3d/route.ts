/**
 * POST /api/ecommerce/woo-harvest-3d
 * Pull .glb / .usdz URLs and primary product photos from WooCommerce into Hub SSOT
 * (empty unlocked fields only; photos land in finished_goods_catalog.image_url).
 * Auth: GHL Admin / PIM session / embed token OR PrimeView Partner Token.
 * Body: { mode: "dry_run" | "apply" }
 */
import { NextResponse } from "next/server";
import {
  extractEmbedTokenFromHeaders,
  getGhlEmbedSecret,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import { getPimSession } from "@/lib/pim-audit";
import { revalidateShowroomMedia } from "@/server/showroom/revalidate-showroom-media";
import { shippingSecretMatches } from "@/server/shipping/woo-checkout-quote";
import {
  runWooHarvest3d,
  type Harvest3dMode,
} from "@/server/ecommerce/woo-harvest-3d";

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

  let body: { mode?: string } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  const mode: Harvest3dMode = body.mode === "apply" ? "apply" : "dry_run";
  const result = await runWooHarvest3d({ mode });
  if (mode === "apply" && (result.updated > 0 || result.imagesUpdated > 0)) {
    revalidateShowroomMedia();
  }

  return NextResponse.json(result, {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
