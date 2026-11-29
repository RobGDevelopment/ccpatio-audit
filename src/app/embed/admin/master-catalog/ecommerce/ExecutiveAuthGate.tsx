/**
 * Clean Executive Auth Gate — never render a half-loaded portal shell.
 */
export default function ExecutiveAuthGate({
  message,
  setupUrl,
  tone = "dark",
  title = "Executive Control Center",
  badge = "Executive Auth Gate",
}: {
  message: string;
  setupUrl: string;
  tone?: "dark" | "light";
  title?: string;
  badge?: string;
}) {
  const isLight = tone === "light";
  return (
    <div
      className={`flex min-h-[100dvh] items-center justify-center px-4 py-10 ${
        isLight ? "bg-slate-100 text-slate-900" : "bg-[#0b0f17] text-slate-100"
      }`}
    >
      <div
        className={`mx-auto max-w-lg rounded-2xl border p-8 text-sm ${
          isLight
            ? "border-slate-200 bg-white text-slate-900 shadow-sm"
            : "border-amber-500/30 bg-[#111827] text-amber-100 ring-1 ring-amber-500/20"
        }`}
        data-testid="executive-auth-gate"
      >
        <p
          className={`text-xs font-semibold uppercase tracking-[0.2em] ${
            isLight ? "text-slate-600" : "text-amber-400/90"
          }`}
        >
          {badge}
        </p>
        <p
          className={`mt-3 text-base font-semibold ${
            isLight ? "text-slate-900" : "text-white"
          }`}
        >
          {title}
        </p>
        <p
          className={`mt-2 ${isLight ? "text-slate-700" : "text-slate-300"}`}
          data-testid="executive-auth-gate-message"
        >
          {message}
        </p>
        <p
          className={`mt-4 text-xs leading-relaxed ${
            isLight ? "text-slate-600" : "text-slate-400"
          }`}
        >
          {isLight ? "Access details:" : "Configure the GHL custom menu iframe URL as:"}
        </p>
        <code
          className={`mt-2 block break-all rounded-lg px-3 py-2 font-mono text-[11px] ${
            isLight
              ? "border border-slate-200 bg-slate-50 text-slate-800"
              : "bg-black/40 text-amber-100/90"
          }`}
          data-testid="executive-auth-gate-setup"
        >
          {setupUrl}
        </code>
        {!isLight ? (
          <p className="mt-3 text-[11px] text-slate-500">
            Accepted key aliases: <span className="font-mono">key</span>,{" "}
            <span className="font-mono">access_key</span>,{" "}
            <span className="font-mono">embedKey</span>. Email aliases:{" "}
            <span className="font-mono">email</span>,{" "}
            <span className="font-mono">user_email</span>,{" "}
            <span className="font-mono">ghlUserEmail</span>.
          </p>
        ) : null}
      </div>
    </div>
  );
}
