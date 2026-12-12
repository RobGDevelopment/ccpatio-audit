import { NextResponse } from "next/server";
import { clearStaffSessionCookie } from "@/server/staff/staff-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const response = NextResponse.json({ ok: true });
  clearStaffSessionCookie(response);
  return response;
}
