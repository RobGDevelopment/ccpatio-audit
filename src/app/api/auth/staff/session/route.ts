import { NextResponse } from "next/server";
import {
  resolveStaffSessionFromRequest,
} from "@/server/staff/staff-auth";
import { ensureBootstrapExecAdmins } from "@/server/staff/seed";
import { HUB_STAFF_ROLE_LABELS } from "@/server/staff/roles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  await ensureBootstrapExecAdmins().catch(() => 0);
  const session = await resolveStaffSessionFromRequest(request);
  if (!session) {
    return NextResponse.json({ authenticated: false, staff: null });
  }
  return NextResponse.json({
    authenticated: true,
    staff: {
      staffId: session.staffId,
      email: session.email,
      displayName: session.displayName,
      role: session.role,
      roleLabel: HUB_STAFF_ROLE_LABELS[session.role],
      exp: session.exp,
    },
  });
}
