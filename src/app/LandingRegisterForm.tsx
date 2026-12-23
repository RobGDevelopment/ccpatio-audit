"use client";

import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { registerPimOperator, staffSignUpAction } from "./register-actions";

export function LandingRegisterForm({
  nextPath = "/",
}: {
  nextPath?: string;
}) {
  const [state, formAction, isPending] = useActionState(
    registerPimOperator,
    null,
  );

  const [signUpState, signUpFormAction, isSignUpPending] = useActionState(
    staffSignUpAction,
    null,
  );
  const [lastAction, setLastAction] = useState<"signin" | "signup" | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [isSigningUp, startSignUp] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    setHydrated(true);
  }, []);

  const activeError =
    lastAction === "signup"
      ? signUpState && !signUpState.ok
        ? signUpState.error
        : null
      : lastAction === "signin"
        ? state && !state.ok
          ? state.error
          : null
        : (state && !state.ok ? state.error : null) ||
          (signUpState && !signUpState.ok ? signUpState.error : null);

  function createAccount(): void {
    const form = formRef.current;
    if (!form) return;
    setLastAction("signup");
    startSignUp(() => {
      signUpFormAction(new FormData(form));
    });
  }

  return (
    <form
      ref={formRef}
      action={formAction}
      onSubmit={() => setLastAction("signin")}
      data-hydrated={hydrated ? "true" : "false"}
      className="space-y-4"
    >
      <input type="hidden" name="next" value={nextPath} />
      <label className="block">
        <span className="mb-1.5 block text-[11px] font-medium uppercase tracking-wider text-slate-400">
          Work or partner email
        </span>
        <input
          type="email"
          name="email"
          required
          autoComplete="email"
          placeholder="you@ccpatio.com or partner email"
          className="pim-input w-full py-2.5 text-base!"
        />
      </label>
      <label className="block">
        <span className="mb-1.5 block text-[11px] font-medium uppercase tracking-wider text-slate-400">
          Password
        </span>
        <input
          type="password"
          name="password"
          required
          autoComplete="current-password"
          placeholder="••••••••"
          className="pim-input w-full py-2.5 text-base!"
        />
      </label>
      {activeError ? (
        <p className="rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-500">
          {activeError}
        </p>
      ) : null}
      
      <div className="space-y-2 pt-2">
        <button
          type="submit"
          disabled={isPending || isSignUpPending}
          className="w-full rounded-lg bg-emerald-600 px-4 py-3 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-60"
        >
          {isPending ? "Signing in…" : "Enter Launchpad →"}
        </button>
        
        <button
          type="button"
          disabled={isPending || isSignUpPending || isSigningUp}
          onClick={createAccount}
          className="w-full rounded-lg border border-zinc-700 bg-zinc-800/50 px-4 py-3 text-sm font-semibold text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-60"
        >
          {isSignUpPending || isSigningUp
            ? "Creating Account…"
            : "Create @ccpatio.com Account (or Partner)"}
        </button>
      </div>

      <p className="text-center text-[11px] text-slate-500 pt-2">
        First time here? Enter your assigned email and choose a password, then
        click Create Account.
      </p>
    </form>
  );
}
