"use client";

import { LogoutButton } from "@/app/admin/LogoutButton";

type LaunchpadUnauthorizedProps = {
  operatorEmail: string;
  operatorName?: string;
  reason?: "unapproved" | "module_denied";
  deniedModuleTitle?: string | null;
};

export function LaunchpadUnauthorized({
  operatorEmail,
  operatorName,
  reason = "unapproved",
  deniedModuleTitle,
}: LaunchpadUnauthorizedProps) {
  const title =
    reason === "module_denied"
      ? "Module access not assigned"
      : "Unauthorized / Access Not Assigned";
  const body =
    reason === "module_denied"
      ? deniedModuleTitle
        ? `Your account does not include “${deniedModuleTitle}”. Ask a CC Patio administrator to assign this module.`
        : "Your account does not include this module. Ask a CC Patio administrator to update your allowlist."
      : "Your signed-in email is authenticated but is not on the CC Patio Hub allowlist. No modules are available.";

  return (
    <main
      className="pim-carbon-shell flex min-h-screen items-center justify-center text-zinc-50"
      data-testid="launchpad-unauthorized"
    >
      <div className="pim-glass mx-4 w-full max-w-lg rounded-xl px-6 py-8 sm:px-8">
        <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-zinc-500">
          CC Patio · Enterprise PIM Terminal
        </p>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight text-zinc-50">
          {title}
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-zinc-400">{body}</p>
        <p className="mt-4 text-sm text-zinc-500">
          Signed in as{" "}
          <span className="font-medium text-zinc-300">
            {operatorName?.trim() || operatorEmail}
          </span>{" "}
          <span className="text-zinc-600">({operatorEmail})</span>
        </p>
        <div className="mt-8 flex items-center justify-between gap-3">
          <p className="text-xs text-zinc-600" data-testid="launchpad-card-count">
            0 modules available
          </p>
          <LogoutButton />
        </div>
      </div>
    </main>
  );
}
