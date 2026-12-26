/**
 * PR #47 — On-demand Gate C Liz Vision check.
 * Non-blocking when the vision model key is absent. ZERO Woo writes.
 *
 * Phase 0 P0.2: staff-only (GHL embed principal allowed; partners 403). Image URLs
 * must be https on ccpatio.com or the Hub's Supabase public storage path, so the
 * model is never pointed at internal or third-party hosts.
 */
import { NextResponse } from "next/server";
import { getSupabaseUrl } from "@/lib/supabase-env";
import {
  gateCReadyBadge,
  runVision3dQaGate,
} from "@/server/liz/vision3dQaGate";
import {
  authorizeStudioStaffRequest,
  studioAuthFailureResponse,
} from "@/server/studio/studio-staff-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const URL_MAX_CHARS = 2048;
const SUPABASE_PUBLIC_STORAGE_PREFIX = "/storage/v1/object/public/";
const CCPATIO_HOSTS = new Set(["www.ccpatio.com", "ccpatio.com"]);

function supabaseHost(): string | null {
  const raw = getSupabaseUrl();
  if (!raw) return null;
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function isAllowedVisionImageUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || !raw || raw.length > URL_MAX_CHARS) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
  const host = u.hostname.toLowerCase();
  if (CCPATIO_HOSTS.has(host)) return true;
  const sb = supabaseHost();
  return Boolean(sb && host === sb && u.pathname.startsWith(SUPABASE_PUBLIC_STORAGE_PREFIX));
}

function parseDimensions(raw: unknown): [number, number, number] | null | "invalid" {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw) || raw.length !== 3) return "invalid";
  const nums = raw.map((v) => (typeof v === "number" ? v : Number.NaN));
  if (!nums.every((n) => Number.isFinite(n) && n >= 0 && n <= 1000)) return "invalid";
  return [nums[0]!, nums[1]!, nums[2]!];
}

function shortText(raw: unknown, fallback: string): string {
  return typeof raw === "string" && raw.trim() ? raw.trim().slice(0, 200) : fallback;
}

function badRequest(error: string, badge: ReturnType<typeof gateCReadyBadge>) {
  return NextResponse.json({ ok: false, error, ...badge, wooWrites: 0 }, { status: 400 });
}

export async function POST(req: Request) {
  const auth = await authorizeStudioStaffRequest(req, { requireNamedIdentity: false });
  if (!auth.ok) return studioAuthFailureResponse(auth);
  const badge = gateCReadyBadge();

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return badRequest("invalid_json", badge);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return badRequest("invalid_json", badge);
  }
  const body = raw as Record<string, unknown>;
  const contactSheetUrl = body.contactSheetUrl;
  if (!contactSheetUrl) return badRequest("contactSheetUrl_required", badge);
  if (!isAllowedVisionImageUrl(contactSheetUrl)) {
    return badRequest("contactSheetUrl_not_allowed", badge);
  }
  const legacy = body.legacyObjThumbUrl;
  if (legacy !== undefined && legacy !== null && !isAllowedVisionImageUrl(legacy)) {
    return badRequest("legacyObjThumbUrl_not_allowed", badge);
  }
  const dims = parseDimensions(body.dimensionsIn);
  if (dims === "invalid") return badRequest("invalid_dimensions", badge);

  try {
    const report = await runVision3dQaGate({
      contactSheetUrl,
      familyName: shortText(body.familyName, "Unknown"),
      expectedPieceType: shortText(body.expectedPieceType, "Furniture"),
      dimensionsIn: dims ?? [0, 0, 0],
      legacyObjThumbUrl: typeof legacy === "string" ? legacy : null,
    });
    return NextResponse.json({ ...report, ...badge, wooWrites: 0 });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        wooWrites: 0,
      },
      { status: 500 },
    );
  }
}

export async function GET(req: Request) {
  const auth = await authorizeStudioStaffRequest(req, { requireNamedIdentity: false });
  if (!auth.ok) return studioAuthFailureResponse(auth);
  return NextResponse.json({ ...gateCReadyBadge(), wooWrites: 0 });
}
