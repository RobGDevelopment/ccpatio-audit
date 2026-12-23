"use client";

import Link from "next/link";
import { LogoutButton } from "@/app/admin/LogoutButton";
import {
  STATUS_STYLES,
  type LaunchpadModule,
} from "@/lib/launchpad-modules";
import { cn } from "@/lib/utils";

type ExecutiveLaunchpadProps = {
  operatorEmail: string;
  operatorName: string;
  modules: LaunchpadModule[];
  /** Discreet footer link — only for rjg.cal@gmail.com (server-gated). */
  showBackofficeLink?: boolean;
};

function ModuleCard({ module }: { module: LaunchpadModule }) {
  const card = (
    <article
      data-testid={`launchpad-card-${module.id}`}
      className={cn(
        "group pim-glass flex h-full flex-col rounded-xl border-emerald-500/50 bg-zinc-900 p-5 shadow-[0_0_20px_rgba(16,185,129,0.15)] transition-all duration-300",
        "hover:border-emerald-500/80 hover:shadow-[0_0_30px_rgba(16,185,129,0.3)]",
      )}
    >
      <div className="mb-3 flex items-start justify-between gap-3">
        <h3 className="text-lg font-semibold tracking-tight text-zinc-100 group-hover:text-emerald-200">
          {module.title}
        </h3>
        <span
          className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${STATUS_STYLES[module.status]}`}
        >
          {module.status}
        </span>
      </div>
      <p className="flex-1 text-sm leading-relaxed text-zinc-400">
        {module.description}
      </p>
      <p className="mt-4 text-xs font-medium text-emerald-400/90 group-hover:text-emerald-300">
        Open module →
      </p>
    </article>
  );

  return <Link href={module.href}>{card}</Link>;
}

export function ExecutiveLaunchpad({
  operatorEmail,
  operatorName,
  modules,
  showBackofficeLink = false,
}: ExecutiveLaunchpadProps) {
  return (
    <main
      className="pim-carbon-shell min-h-screen text-zinc-50"
      data-testid="executive-launchpad"
    >
      <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 lg:py-14">
        <header className="pim-glass mb-8 rounded-xl px-6 py-5 sm:px-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-zinc-500">
                CC Patio · Enterprise PIM Terminal
              </p>
              <h1 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">
                Executive Launchpad
              </h1>
              <p className="mt-2 max-w-2xl text-sm text-zinc-400">
                Signed in as{" "}
                <span className="font-medium text-zinc-200">{operatorName}</span>{" "}
                <span className="text-zinc-500">({operatorEmail})</span>
              </p>
            </div>
            <LogoutButton />
          </div>
        </header>

        <section>
          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold uppercase tracking-[0.18em] text-zinc-500">
              Active modules
            </h2>
            <p
              className="text-xs text-zinc-600"
              data-testid="launchpad-card-count"
            >
              {modules.length} tools available
            </p>
          </div>
          {modules.length === 0 ? (
            <p
              className="rounded-xl border border-zinc-800/80 bg-zinc-950/40 px-4 py-6 text-sm text-zinc-400"
              data-testid="launchpad-empty-modules"
            >
              No modules are assigned to this account.
            </p>
          ) : (
            <div
              className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-2"
              data-testid="launchpad-module-grid"
            >
              {modules.map((module) => (
                <ModuleCard key={module.id} module={module} />
              ))}
            </div>
          )}
        </section>

        {showBackofficeLink ? (
          <footer className="mt-10 border-t border-zinc-900 pt-4">
            <Link
              href="/backoffice"
              className="text-[11px] tracking-wide text-zinc-600 hover:text-zinc-400"
              data-testid="launchpad-backoffice-link"
            >
              backoffice
            </Link>
          </footer>
        ) : null}
      </div>
    </main>
  );
}
