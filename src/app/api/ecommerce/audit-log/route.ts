import { NextRequest, NextResponse } from "next/server";
import { getPimSession } from "@/lib/pim-audit";
import { isPartnerSession } from "@/server/ecommerce/partner-portal-access";
import {
  listPortalAuditEntries,
  undoPortalAuditBatch,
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
  if (isPartnerSession(session)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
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
  if (isPartnerSession(session)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = (await req.json()) as { auditId?: string; batchId?: string };
  const actor = {
    email: session.email,
    label: resolvePortalActorLabel(session.email, session.name),
  };

  if (typeof body.batchId === "string" && body.batchId.trim()) {
    const result = await undoPortalAuditBatch(body.batchId.trim(), actor);
    if (!result.ok) {
      return NextResponse.json(result, { status: 400 });
    }
    return NextResponse.json({ ok: true, undone: result.undone });
  }

  if (!body.auditId || typeof body.auditId !== "string") {
    return NextResponse.json(
      { ok: false, error: "Missing auditId or batchId" },
      { status: 400 },
    );
  }

  const result = await undoPortalAuditEntry(body.auditId, actor);

  if (!result.ok) {
    return NextResponse.json(result, { status: 400 });
  }

  return NextResponse.json({ ok: true });
}
