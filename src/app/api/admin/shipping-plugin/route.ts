/**
 * GET /api/admin/shipping-plugin
 *
 * Hub-native ZIP download for WOOHUB operators.
 * Requires launchpad `woohub` grant (not embed-only).
 */
import { NextResponse } from "next/server";
import { getPimSession } from "@/lib/pim-audit";
import {
  canAccessLaunchpadModule,
  resolveLaunchpadAccess,
} from "@/lib/launchpad-rbac";
import { launchpadForbiddenResponse } from "@/server/launchpad/require-module";
import { resolveWooShippingQuoteSecret } from "@/server/shipping/woo-checkout-quote";
import {
  buildCcpatioHubShippingZip,
  hubShippingZipFilename,
} from "@/server/shipping/woo-shipping-plugin-zip";
import { createClient } from "@/utils/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

async function resolveRole(): Promise<string | null> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return null;
    const { data: roleData } = await supabase
      .from("user_roles")
      .select("role")
      .eq("id", user.id)
      .single();
    return roleData?.role ?? null;
  } catch {
    return null;
  }
}

export async function GET() {
  const session = await getPimSession();
  if (!session?.email) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const role = await resolveRole();
  const access = resolveLaunchpadAccess({ email: session.email, role });
  if (!access.approved || !canAccessLaunchpadModule(access, "woohub")) {
    return launchpadForbiddenResponse("woohub");
  }

  // Same resolver as partner ZIP + POST /api/shipping/quote.
  const shippingSecret = resolveWooShippingQuoteSecret();
  if (!shippingSecret.secret) {
    return NextResponse.json(
      {
        error: "Shipping quote service is not configured.",
        readiness: shippingSecret.readinessWarning,
      },
      { status: 503 },
    );
  }
  const pullToken = (process.env.PRIMEVIEW_HANDOFF_TOKEN ?? "").trim();
  const zip = buildCcpatioHubShippingZip({
    hubUrl: "https://hub.ccpatio.com",
    sharedSecret: shippingSecret.secret,
    pullToken,
  });
  const filename = hubShippingZipFilename();

  return new NextResponse(new Uint8Array(zip), {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Content-Length": String(zip.length),
      "Cache-Control": "no-store",
    },
  });
}
