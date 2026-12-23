"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  EMBED_AUTH_COOKIE,
  EMBED_TOKEN_HEADER,
  embedAuthCookieOptions,
} from "@/lib/embed-auth";
import {
  PARTNER_CHECKIN_COOKIE,
  partnerCheckInCookieOptions,
} from "@/server/ecommerce/partner-portal-access";
import { STAFF_SESSION_COOKIE } from "@/server/staff/session-cookie";
import { createClient } from "@/utils/supabase/server";

export async function signOutEmbedSessionAction(): Promise<void> {
  try {
    const supabase = await createClient();
    await supabase.auth.signOut();
  } catch {
    // Continue clearing embed cookies and redirecting even if Supabase client is unavailable.
  }

  try {
    const jar = await cookies();
    // CHIPS cookies live in a per-top-site partition: only a Set-Cookie that is
    // itself `Partitioned` (with the same Path) can expire them. A plain
    // `jar.delete()` leaves the partitioned copy alive inside the GHL iframe.
    const expired = { ...embedAuthCookieOptions(), maxAge: 0, expires: new Date(0) };
    jar.set(EMBED_AUTH_COOKIE, "", expired);
    jar.set(EMBED_TOKEN_HEADER, "", { ...expired, httpOnly: false });
    jar.set(STAFF_SESSION_COOKIE, "", expired);
    // The partner check-in cookie is first-party SameSite=Lax (not partitioned).
    jar.set(PARTNER_CHECKIN_COOKIE, "", {
      ...partnerCheckInCookieOptions(),
      maxAge: 0,
      expires: new Date(0),
    });
  } catch {
    // Best-effort cookie cleanup.
  }

  redirect("/");
}
