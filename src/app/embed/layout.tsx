import { headers } from "next/headers";
import {
  EMBED_KEY_HEADER,
  EMBED_TOKEN_HEADER,
  embedKeyIsValid,
  getGhlEmbedSecret,
  mintEmbedSessionToken,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import { EmbedSessionProvider } from "@/components/embed/EmbedSessionProvider";
import {
  buildEnvGuardrailsBadgeSnapshot,
  classifyWooTargetEnvironment,
} from "@/server/pipeline/ledger-mode";

function modePillClass(mode: "log" | "live"): string {
  return mode === "live"
    ? "border-amber-400/60 bg-amber-500/15 text-amber-100"
    : "border-slate-600 bg-slate-800/80 text-slate-300";
}

function EmbedEnvironmentBadge() {
  const snap = buildEnvGuardrailsBadgeSnapshot();
  const wooClass = classifyWooTargetEnvironment(snap.wooEnvHost);
  const wooLabel =
    wooClass === "Unknown"
      ? snap.wooEnvHost
        ? `Woo · ${snap.wooEnvHost}`
        : "Woo · not configured"
      : `Woo · ${wooClass}${snap.wooEnvHost ? ` · ${snap.wooEnvHost}` : ""}`;

  return (
    <div
      className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-slate-800 bg-[#0d121c] px-3 py-1.5 text-[10px] font-semibold tracking-wide text-slate-300"
      data-testid="embed-env-guardrails-badge"
      role="status"
      aria-label="Environment guardrails"
    >
      <span
        className="rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 text-sky-100"
        data-testid="env-badge-hub"
      >
        Hub · {snap.hubEnvironment}
      </span>
      <span
        className={`rounded border px-1.5 py-0.5 ${
          wooClass === "Production"
            ? "border-rose-400/50 bg-rose-500/15 text-rose-100"
            : wooClass === "Staging"
              ? "border-emerald-400/40 bg-emerald-500/10 text-emerald-100"
              : "border-slate-600 bg-slate-800/80 text-slate-300"
        }`}
        data-testid="env-badge-woo-target"
        data-woo-environment={wooClass}
      >
        {wooLabel}
      </span>
      <span
        className={`rounded border px-1.5 py-0.5 ${
          snap.downstreamMutations
            ? "border-rose-400/50 bg-rose-500/15 text-rose-100"
            : "border-slate-600 bg-slate-800/80 text-slate-300"
        }`}
        data-testid="env-badge-downstream"
        data-downstream={snap.downstreamMutations ? "true" : "false"}
        title={`DOWNSTREAM_MUTATIONS=${snap.downstreamMutationsRaw}`}
      >
        Downstream mutations · {snap.downstreamMutations ? "on" : "off"}
      </span>
      <span
        className={`rounded border px-1.5 py-0.5 ${modePillClass(snap.wooLedgerMode)}`}
        data-testid="env-badge-woo-ledger"
        title={`WOO_LEDGER_MODE=${snap.wooLedgerMode}`}
      >
        Woo ledger · {snap.wooLedgerMode}
      </span>
      <span
        className={`rounded border px-1.5 py-0.5 ${modePillClass(snap.qboLedgerMode)}`}
        data-testid="env-badge-qbo-ledger"
        title={`QBO_LEDGER_MODE=${snap.qboLedgerMode}`}
      >
        QBO ledger · {snap.qboLedgerMode}
      </span>
      <span
        className={`rounded border px-1.5 py-0.5 ${modePillClass(snap.cloverLedgerMode)}`}
        data-testid="env-badge-clover-ledger"
        title={`CLOVER_LEDGER_MODE=${snap.cloverLedgerMode}`}
      >
        Clover ledger · {snap.cloverLedgerMode}
      </span>
    </div>
  );
}

export default async function EmbedLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const hdrs = await headers();
  const secret = getGhlEmbedSecret();
  const existing = hdrs.get(EMBED_TOKEN_HEADER);
  let embedToken: string | null = null;
  if (existing && (await verifyEmbedSessionToken(existing, secret))) {
    embedToken = existing;
  } else if (embedKeyIsValid(hdrs.get(EMBED_KEY_HEADER), secret)) {
    embedToken = await mintEmbedSessionToken(secret);
  }

  return (
    <EmbedSessionProvider embedToken={embedToken}>
      <div className="flex h-[100dvh] max-h-[100dvh] min-h-0 flex-col overflow-hidden bg-[#0b0f17] text-slate-100">
        <EmbedEnvironmentBadge />
        <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      </div>
    </EmbedSessionProvider>
  );
}
