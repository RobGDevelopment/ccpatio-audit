/**
 * POST /api/ecommerce/woo-harvest-3d
 * Pull .glb / .usdz URLs and primary product photos from WooCommerce into Hub SSOT
 * (empty unlocked fields only; photos land in finished_goods_catalog.image_url).
 * Auth: GHL Admin / PIM session / embed token OR PrimeView Partner Token.
 * Body: { mode: "dry_run" | "apply" }
 */
import { NextResponse } from "next/server";
import { authorizeEcommerceOperatorRequest } from "@/server/ecommerce/portal-route-auth";
import { revalidateShowroomMedia } from "@/server/showroom/revalidate-showroom-media";
import {
  runWooHarvest3d,
  type Harvest3dMode,
} from "@/server/ecommerce/woo-harvest-3d";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  const actor = await authorizeEcommerceOperatorRequest(request);
  if (!actor.ok) {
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
