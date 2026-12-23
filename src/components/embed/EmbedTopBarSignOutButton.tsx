"use client";

import { useTransition } from "react";
import { signOutEmbedSessionAction } from "@/app/embed/sign-out-action";
import { clearClientSessionStorage } from "@/components/embed/EmbedSessionProvider";
import { getSupabaseBrowser } from "@/lib/supabase-browser";

export function EmbedTopBarSignOutButton() {
  const [pending, startTransition] = useTransition();

  function handleSignOut() {
    startTransition(async () => {
      try {
        // Staff token (localStorage) + JS-visible embed token mirror, both
        // partitioned and unpartitioned copies.
        clearClientSessionStorage();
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
      className="rounded border border-slate-600 bg-slate-800/90 px-2 py-0.5 text-[10px] font-semibold text-slate-100 transition hover:border-slate-400 hover:bg-slate-700 disabled:opacity-60 max-md:min-h-11 max-md:px-3 max-md:text-xs"
    >
      {pending ? "Signing out…" : "Sign Out"}
    </button>
  );
}
