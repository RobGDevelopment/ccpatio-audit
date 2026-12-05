"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  EMBED_AUTH_COOKIE,
  EMBED_TOKEN_HEADER,
  embedAuthCookieOptions,
} from "@/lib/embed-auth";
import { PARTNER_CHECKIN_COOKIE } from "@/server/ecommerce/partner-portal-access";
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
    const expiredEmbed = { ...embedAuthCookieOptions(), maxAge: 0 };
    jar.set(EMBED_AUTH_COOKIE, "", expiredEmbed);
    jar.set(EMBED_TOKEN_HEADER, "", { ...expiredEmbed, httpOnly: false });
    jar.delete(EMBED_AUTH_COOKIE);
    jar.delete(EMBED_TOKEN_HEADER);
    jar.delete(PARTNER_CHECKIN_COOKIE);
  } catch {
    // Best-effort cookie cleanup.
  }

  redirect("/");
}
