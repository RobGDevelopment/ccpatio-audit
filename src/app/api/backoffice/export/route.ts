import { NextResponse } from "next/server";
import { backofficeForbiddenPayload } from "@/server/backoffice/access";
import { proformaToCsv, proformaToJson } from "@/server/backoffice/export";
import { loadBackofficeProformaPackage } from "@/server/backoffice/hud-data";
import { probeBackofficeSession } from "@/server/backoffice/session";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { decision } = await probeBackofficeSession({ requireAal2: true });
  if (!decision.allowed) {
    return NextResponse.json(backofficeForbiddenPayload(decision.reason), {
      status: 403,
    });
  }

  const url = new URL(request.url);
  const format = (url.searchParams.get("format") ?? "json").toLowerCase();
  const { pkg } = await loadBackofficeProformaPackage({
    allowSyntheticFallback: true,
  });

  if (format === "csv") {
    return new NextResponse(proformaToCsv(pkg), {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition":
          'attachment; filename="ccpatio-yoy-proforma.csv"',
        "Cache-Control": "no-store",
      },
    });
  }

  return new NextResponse(proformaToJson(pkg), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition":
        'attachment; filename="ccpatio-yoy-proforma.json"',
      "Cache-Control": "no-store",
    },
  });
}
