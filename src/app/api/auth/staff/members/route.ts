import { NextResponse } from "next/server";
import { embedKeyIsValid, getGhlEmbedSecret } from "@/lib/embed-auth";
import {
  listActiveStaffMembers,
  resolveStaffSessionFromRequest,
  updateStaffRole,
} from "@/server/staff/staff-auth";
import { isHubStaffRole, staffRoleCanManageRoster } from "@/server/staff/roles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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

  const session = await resolveStaffSessionFromRequest(request);
  if (!session) {
    return NextResponse.json(
      { ok: false, error: "Staff session required." },
      { status: 401 },
    );
  }

  const members = await listActiveStaffMembers();
  return NextResponse.json({
    ok: true,
    members,
    canManage: staffRoleCanManageRoster(session.role),
  });
}

export async function PATCH(request: Request) {
  const secret = getGhlEmbedSecret();
  const url = new URL(request.url);
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  const key =
    request.headers.get("x-ccpatio-embed-key")?.trim() ||
    url.searchParams.get("key") ||
    (typeof body.key === "string" ? body.key : "") ||
    "";
  if (!embedKeyIsValid(key, secret)) {
    return NextResponse.json({ ok: false, error: "Embed key required." }, { status: 401 });
  }

  const session = await resolveStaffSessionFromRequest(request);
  if (!session || !staffRoleCanManageRoster(session.role)) {
    return NextResponse.json(
      { ok: false, error: "Exec Admin staff session required." },
      { status: 403 },
    );
  }

  const staffId = typeof body.staffId === "string" ? body.staffId : "";
  const role = body.role;
  if (!staffId || !isHubStaffRole(role)) {
    return NextResponse.json(
      { ok: false, error: "staffId and valid role are required." },
      { status: 400 },
    );
  }

  const result = await updateStaffRole({ staffId, role, actor: session });
  if (!result.ok) {
    return NextResponse.json(result, { status: 400 });
  }
  return NextResponse.json(result);
}
