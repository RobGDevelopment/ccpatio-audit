import { NextResponse } from "next/server";
import { embedKeyIsValid, getGhlEmbedSecret } from "@/lib/embed-auth";
import { resolvePortalActorLabel } from "@/server/ecommerce/portal-audit-log";
import { resolveStaffSessionFromRequest } from "@/server/staff/staff-auth";
import { authorizeEcommerceOperatorRequest } from "@/server/ecommerce/portal-route-auth";
import {
  acceptSentinelIssue,
  batchAcceptSecondaryCollectionShots,
} from "@/server/sentinel/suppressions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Accept / suppress requires verified staff session OR Hub operator session.
 * Shared embed key alone is NOT enough for writes.
 */
async function requireWriteActor(request: Request, body: Record<string, unknown>) {
  const staff = await resolveStaffSessionFromRequest(request);
  if (staff) {
    return {
      ok: true as const,
      email: staff.email,
      label: staff.displayName,
    };
  }
  const operator = await authorizeEcommerceOperatorRequest(request);
  if (operator.ok && !operator.email.includes("ghl-embed@")) {
    return {
      ok: true as const,
      email: operator.email,
      label: resolvePortalActorLabel(operator.email, operator.name),
    };
  }
  void body;
  return {
    ok: false as const,
    error:
      "Sign in via Staff Identity (OTP / Admin Passkey) or Hub session before Accept.",
  };
}

export async function POST(request: Request) {
  const secret = getGhlEmbedSecret();
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  const key =
    request.headers.get("x-ccpatio-embed-key")?.trim() ||
    (typeof body.key === "string" ? body.key : "") ||
    "";
  // Embed key still required as iframe gate, but not sufficient alone.
  if (!embedKeyIsValid(key, secret)) {
    const operator = await authorizeEcommerceOperatorRequest(request);
    if (!operator.ok) {
      return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
    }
  }

  const actor = await requireWriteActor(request, body);
  if (!actor.ok) {
    return NextResponse.json({ ok: false, error: actor.error }, { status: 403 });
  }

  if (body.mode === "batch_secondary") {
    const items = Array.isArray(body.items) ? body.items : [];
    const parsed = items
      .map((item) => {
        const row = item as Record<string, unknown>;
        const wooProductId = Number(row.wooProductId);
        const artifactFingerprint =
          typeof row.artifactFingerprint === "string" ? row.artifactFingerprint : "";
        if (!Number.isFinite(wooProductId) || !artifactFingerprint) return null;
        return {
          wooProductId,
          artifactFingerprint,
          familySku: typeof row.familySku === "string" ? row.familySku : null,
        };
      })
      .filter(Boolean) as Array<{
      wooProductId: number;
      artifactFingerprint: string;
      familySku: string | null;
    }>;

    const result = await batchAcceptSecondaryCollectionShots({
      actorEmail: actor.email,
      actorLabel: actor.label,
      items: parsed,
    });
    return NextResponse.json(result);
  }

  const wooProductId = Number(body.wooProductId);
  const checkCode = typeof body.checkCode === "string" ? body.checkCode : "";
  const artifactFingerprint =
    typeof body.artifactFingerprint === "string" ? body.artifactFingerprint : "";
  if (!Number.isFinite(wooProductId) || !checkCode || !artifactFingerprint) {
    return NextResponse.json(
      { ok: false, error: "wooProductId, checkCode, artifactFingerprint required" },
      { status: 400 },
    );
  }

  const result = await acceptSentinelIssue({
    wooProductId,
    checkCode,
    artifactFingerprint,
    reason: typeof body.reason === "string" ? body.reason : null,
    actorEmail: actor.email,
    actorLabel: actor.label,
    familySku: typeof body.familySku === "string" ? body.familySku : null,
  });
  return NextResponse.json(result, { status: result.ok ? 200 : 400 });
}
