import Link from "next/link";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { MfaGate } from "@/app/backoffice/MfaGate";
import { readBackofficeNotificationsAndDlq } from "@/server/alerts/dlq-readonly";
import { backofficeForbiddenPayload } from "@/server/backoffice/access";
import { probeBackofficeSession } from "@/server/backoffice/session";
import { getDb } from "@/server/db/client";
import { user_roles } from "@/server/db/schema";

export const dynamic = "force-dynamic";

const SEVERITY_BADGE: Record<"info" | "warn" | "critical", string> = {
  info: "border-sky-700/60 bg-sky-950/60 text-sky-300",
  warn: "border-amber-700/60 bg-amber-950/60 text-amber-300",
  critical: "border-rose-700/60 bg-rose-950/60 text-rose-300",
};

function ForbiddenView({ message }: { message: string }) {
  return (
    <main
      className="mx-auto flex min-h-screen max-w-lg flex-col justify-center px-4"
      data-testid="backoffice-notifications-forbidden"
    >
      <h1 className="text-xl font-semibold text-zinc-100">403 — Forbidden</h1>
      <p className="mt-2 text-sm text-zinc-400">{message}</p>
      <Link href="/" className="mt-6 text-sm text-emerald-400 hover:underline">
        Return to launchpad
      </Link>
    </main>
  );
}

export default async function BackofficeNotificationsPage() {
  const { decision, userId } = await probeBackofficeSession({
    requireAal2: false,
  });

  if (!decision.allowed) {
    if (decision.reason === "unauthenticated") {
      redirect("/?next=/backoffice/notifications");
    }
    return (
      <ForbiddenView
        message={backofficeForbiddenPayload(decision.reason).message}
      />
    );
  }

  if (decision.needsMfa) {
    return (
      <MfaGate
        email={decision.email}
        hasTotpFactor={decision.hasTotpFactor}
      />
    );
  }

  let role: string | null = null;
  let roleLookupFailed = false;
  if (userId) {
    try {
      const [row] = await getDb()
        .select({ role: user_roles.role })
        .from(user_roles)
        .where(eq(user_roles.id, userId))
        .limit(1);
      role = row?.role ?? null;
    } catch {
      role = null;
      roleLookupFailed = true;
    }
  } else {
    roleLookupFailed = true;
  }

  // TODO(PR-08): migrate to shared isSuperAdmin
  const snapshot = await readBackofficeNotificationsAndDlq({
    email: decision.email,
    role,
    roleLookupFailed,
  });

  if (!snapshot.ok) {
    return <ForbiddenView message={snapshot.error} />;
  }

  return (
    <main
      className="mx-auto max-w-5xl px-6 py-10"
      data-testid="backoffice-notifications-page"
    >
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800 pb-6">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
            Back Office · SuperAdmin Read-Only
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-zinc-100">
            Hub Notifications &amp; DLQ Status
          </h1>
          <p className="mt-1 text-xs text-zinc-400">
            Read-only operational ledger. No portal may retry, archive, or redrive DLQ
            events; fixes replay only through the owning lane&apos;s idempotent key.
          </p>
        </div>
        <Link
          href="/backoffice"
          className="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
        >
          Back to Back Office
        </Link>
      </header>

      <section
        className="mt-8"
        data-testid="hub-notifications-section"
      >
        <h2 className="text-sm font-semibold uppercase tracking-wider text-zinc-400">
          Hub Notifications ({snapshot.notifications.length})
        </h2>
        {snapshot.notifications.length === 0 ? (
          <p className="mt-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 text-sm text-zinc-400">
            No notifications recorded.
          </p>
        ) : (
          <ul className="mt-3 space-y-3">
            {snapshot.notifications.map((n) => (
              <li
                key={n.id}
                className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded border px-2 py-0.5 text-[11px] font-semibold uppercase ${SEVERITY_BADGE[n.severity]}`}
                    >
                      {n.severity}
                    </span>
                    <span className="font-mono text-xs text-zinc-400">
                      {n.source}
                    </span>
                    <span className="font-mono text-[11px] text-zinc-500">
                      {n.sourceKey}
                    </span>
                  </div>
                  <time className="font-mono text-[11px] text-zinc-500">
                    {n.createdAt}
                  </time>
                </div>
                <p className="mt-2 text-sm font-medium text-zinc-100">{n.title}</p>
                {n.body ? (
                  <p className="mt-1 break-words text-xs text-zinc-400">{n.body}</p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section
        className="mt-10"
        data-testid="dlq-readonly-section"
      >
        <h2 className="text-sm font-semibold uppercase tracking-wider text-zinc-400">
          Dead-Letter Queue Status — Read-Only ({snapshot.dlqEvents.length})
        </h2>
        {snapshot.dlqEvents.length === 0 ? (
          <p className="mt-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 text-sm text-zinc-400">
            No DLQ events recorded.
          </p>
        ) : (
          <ul className="mt-3 space-y-3">
            {snapshot.dlqEvents.map((row) => (
              <li
                key={row.id}
                className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-zinc-100">
                      {row.functionId}
                    </span>
                    <span className="font-mono text-[11px] text-zinc-400">
                      {row.eventName}
                    </span>
                    <span className="rounded border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-300">
                      {row.status}
                    </span>
                    <span
                      className={`rounded border px-2 py-0.5 text-[11px] ${
                        row.alertSent
                          ? "border-emerald-700/60 bg-emerald-950/50 text-emerald-300"
                          : "border-amber-700/60 bg-amber-950/50 text-amber-300"
                      }`}
                    >
                      {row.alertSent
                        ? "Alert delivered"
                        : `Alert pending (${row.alertAttempts}/6)`}
                    </span>
                  </div>
                  <time className="font-mono text-[11px] text-zinc-500">
                    {row.createdAt}
                  </time>
                </div>
                <p className="mt-2 break-words text-xs text-rose-300">
                  {row.errorMessage}
                </p>
                {row.alertLastError ? (
                  <p className="mt-1 break-words text-[11px] text-amber-300/90">
                    Last alert error: {row.alertLastError}
                    {row.alertNextAt ? ` · Next retry: ${row.alertNextAt}` : ""}
                  </p>
                ) : null}
                <p className="mt-2 break-all rounded bg-zinc-950/80 px-2.5 py-1.5 font-mono text-[11px] text-zinc-500">
                  {row.payloadExcerpt}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
