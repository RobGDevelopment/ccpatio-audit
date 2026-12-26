/**
 * Phase 7 — Build & Ship Lead-Time Studio API.
 *
 *   GET  /api/ecommerce/lead-times            defaults + stored rules (any operator; partners read-only)
 *   POST /api/ecommerce/lead-times            { action: "save", rule } → 200 / 400 / 403 partner / 503 pending_migration
 *                                             { action: "sync", skus } → 423 Practice first, then 403 (incl. the
 *                                               live-push allowlist off verified Staging) / 200
 *                                             { action: "normalize_vendors" } → 403 partner / 200
 *
 * Identity comes from the signed operator session (`authorizeEcommerceOperatorRequest`), never from
 * the body. Bodies are capped at 16 KB. No external calls except the existing Woo push path for
 * an explicit live sync (locked in Practice mode).
 */
import { NextResponse } from "next/server";
import { authorizeEcommerceOperatorRequest } from "@/server/ecommerce/portal-route-auth";
import {
  liveCatalogPushBlockReason,
  resolveLiveCatalogPushActor,
} from "@/server/ecommerce/live-push-trust";
import {
  getLeadTimeStudioView,
  normalizeCatalogVendorNames,
  saveLeadTimeRule,
  syncLeadTimesToWoo,
  type LeadTimeActor,
} from "@/server/ecommerce/lead-time-studio";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY_BYTES = 16 * 1024;

function json(status: number, body: unknown): Response {
  return NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });
}

async function actorFor(request: Request): Promise<{ actor: LeadTimeActor; embedToken: string | null }> {
  const auth = await authorizeEcommerceOperatorRequest(request);
  if (!auth.ok) return { actor: null, embedToken: null };
  return {
    actor: { email: auth.email, name: auth.name, ghl_role: auth.role ?? null, partner: auth.isPartner === true },
    embedToken: auth.embedToken ?? null,
  };
}

export async function GET(request: Request): Promise<Response> {
  const { actor } = await actorFor(request);
  const res = await getLeadTimeStudioView(actor);
  return json(res.status, res.body);
}

export async function POST(request: Request): Promise<Response> {
  const { actor, embedToken } = await actorFor(request);
  if (!actor) return json(401, { ok: false, error: "unauthorized" });
  const declared = Number.parseInt(request.headers.get("content-length") ?? "", 10);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return json(413, { ok: false, error: "too_large" });
  let body: { action?: unknown; rule?: unknown; skus?: unknown } = {};
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return json(413, { ok: false, error: "too_large" });
    body = text ? (JSON.parse(text) as typeof body) : {};
  } catch {
    return json(400, { ok: false, error: "invalid_json" });
  }
  if (body.action === "save") {
    const rule = body.rule && typeof body.rule === "object" ? (body.rule as Record<string, unknown>) : {};
    const res = await saveLeadTimeRule(actor, rule);
    return json(res.status, res.body);
  }
  if (body.action === "sync") {
    const res = await syncLeadTimesToWoo(actor, { skus: body.skus }, {
      livePushBlockReason: async () => {
        const live = await resolveLiveCatalogPushActor(embedToken);
        return liveCatalogPushBlockReason(live.session, { partner: actor.partner === true, access: live });
      },
      pushSku: async (sku) => {
        const { pushSkuToWoo } = await import("@/app/embed/admin/master-catalog/actions");
        const r = await pushSkuToWoo(sku, embedToken);
        return { ok: r.ok, practice: "practice" in r ? r.practice === true : false, error: "error" in r ? r.error : undefined };
      },
    });
    return json(res.status, res.body);
  }
  if (body.action === "normalize_vendors") {
    const res = await normalizeCatalogVendorNames(actor);
    return json(res.status, res.body);
  }
  return json(400, { ok: false, error: "unknown_action" });
}
