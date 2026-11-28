import { NextRequest, NextResponse } from "next/server";
import { getPimSession } from "@/lib/pim-audit";
import {
  listPortalAuditEntries,
  undoPortalAuditEntry,
  resolvePortalActorLabel,
} from "@/server/ecommerce/portal-audit-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const session = await getPimSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(req.url);
  const actorLabel = url.searchParams.get("actorLabel") ?? undefined;
  const actionType = url.searchParams.get("actionType") ?? undefined;
  const skuQuery = url.searchParams.get("skuQuery") ?? undefined;

  const entries = await listPortalAuditEntries({
    actorLabel,
    actionType,
    skuQuery,
    limit: 200,
  });

  return NextResponse.json({ entries });
}

export async function POST(req: NextRequest) {
  const session = await getPimSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await req.json()) as { auditId?: string };
  if (!body.auditId || typeof body.auditId !== "string") {
    return NextResponse.json(
      { ok: false, error: "Missing auditId" },
      { status: 400 },
    );
  }

  const result = await undoPortalAuditEntry(body.auditId, {
    email: session.email,
    label: resolvePortalActorLabel(session.email, session.name),
  });

  if (!result.ok) {
    return NextResponse.json(result, { status: 400 });
  }

  return NextResponse.json({ ok: true });
}
