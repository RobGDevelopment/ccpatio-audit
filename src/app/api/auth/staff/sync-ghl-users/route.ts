import { NextResponse } from "next/server";
import { embedKeyIsValid, getGhlEmbedSecret } from "@/lib/embed-auth";
import {
  probeGhlStaffAuthScopes,
  syncGhlUsersIntoHubStaff,
} from "@/server/staff/ghl-staff-sync";
import {
  resolveStaffSessionFromRequest,
} from "@/server/staff/staff-auth";
import { staffRoleCanManageRoster } from "@/server/staff/roles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  const secret = getGhlEmbedSecret();
  const url = new URL(request.url);
  const key =
    request.headers.get("x-ccpatio-embed-key")?.trim() ||
    url.searchParams.get("key") ||
    "";
  if (!embedKeyIsValid(key, secret)) {
    return NextResponse.json({ ok: false, error: "Embed key required." }, { status: 401 });
  }

  const session = await resolveStaffSessionFromRequest(request);
  if (!session || !staffRoleCanManageRoster(session.role)) {
    return NextResponse.json(
      { ok: false, error: "Exec Admin staff session required to sync GHL users." },
      { status: 403 },
    );
  }

  const scopes = await probeGhlStaffAuthScopes();
  const sync = await syncGhlUsersIntoHubStaff();
  return NextResponse.json({
    ok: sync.ok,
    imported: sync.imported,
    updated: sync.updated,
    error: sync.error ?? null,
    scopeDenied: sync.scopeDenied ?? false,
    scopes,
  });
}

/** Read-only scope probe (no roster mutation). */
export async function GET(request: Request) {
  const secret = getGhlEmbedSecret();
  const url = new URL(request.url);
  const key =
    request.headers.get("x-ccpatio-embed-key")?.trim() ||
    url.searchParams.get("key") ||
    "";
  if (!embedKeyIsValid(key, secret)) {
    return NextResponse.json({ ok: false, error: "Embed key required." }, { status: 401 });
  }
  const scopes = await probeGhlStaffAuthScopes();
  return NextResponse.json({ ok: true, scopes });
}
