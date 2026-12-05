"use client";

import { useTransition } from "react";
import { signOutEmbedSessionAction } from "@/app/embed/sign-out-action";
import { EMBED_TOKEN_HEADER } from "@/lib/embed-auth";
import { getSupabaseBrowser } from "@/lib/supabase-browser";

export function EmbedTopBarSignOutButton() {
  const [pending, startTransition] = useTransition();

  function handleSignOut() {
    startTransition(async () => {
      try {
        if (typeof document !== "undefined") {
          document.cookie = `${EMBED_TOKEN_HEADER}=; Path=/; Max-Age=0`;
          document.cookie = `${EMBED_TOKEN_HEADER}=; Path=/; Max-Age=0; Secure; SameSite=None; Partitioned`;
        }
        const supabase = getSupabaseBrowser();
        if (supabase) {
          await supabase.auth.signOut();
        }
      } catch {
        // Always complete server-side cookie clear + navigation.
      }
      await signOutEmbedSessionAction();
    });
  }

  return (
    <button
      type="button"
      data-testid="embed-topbar-sign-out"
      onClick={handleSignOut}
      disabled={pending}
      className="rounded border border-slate-600 bg-slate-800/90 px-2 py-0.5 text-[10px] font-semibold text-slate-100 transition hover:border-slate-400 hover:bg-slate-700 disabled:opacity-60"
    >
      {pending ? "Signing out…" : "Sign Out"}
    </button>
  );
}
