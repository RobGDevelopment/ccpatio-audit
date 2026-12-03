import { NextResponse } from "next/server";
import { backofficeForbiddenPayload } from "@/server/backoffice/access";
import { loadBackofficeProformaPackage } from "@/server/backoffice/hud-data";
import { probeBackofficeSession } from "@/server/backoffice/session";

export const dynamic = "force-dynamic";

export async function GET() {
  const { decision } = await probeBackofficeSession({ requireAal2: true });
  if (!decision.allowed) {
    return NextResponse.json(backofficeForbiddenPayload(decision.reason), {
      status: 403,
    });
  }

  const { pkg, source } = await loadBackofficeProformaPackage({
    allowSyntheticFallback: true,
  });

  return NextResponse.json({
    ok: true,
    source,
    package: pkg,
  });
}
