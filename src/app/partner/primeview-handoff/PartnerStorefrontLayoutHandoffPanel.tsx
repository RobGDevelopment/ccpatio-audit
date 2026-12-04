"use client";

import type { PartnerStorefrontLayoutHandoff } from "@/server/ecommerce/primeview-handoff-ssot";

const PARTNER_TIMESTAMP_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Phoenix",
  dateStyle: "medium",
  timeStyle: "short",
});

function formatPartnerTimestamp(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Date unavailable"
    : PARTNER_TIMESTAMP_FORMATTER.format(date);
}

/** Live layout handoff shared by the mounted partner portal. */
export function PartnerStorefrontLayoutHandoffPanel(props: {
  storefrontLayout: PartnerStorefrontLayoutHandoff;
}) {
  const layout = props.storefrontLayout;
  const pendingDefault = layout.isDefaultPending;
  return (
    <section
      className="rounded-xl border border-slate-300 bg-white p-4"
      data-testid="partner-storefront-layout-handoff"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-700">
            Storefront layout for the PrimeView build
          </p>
          <h2
            className="mt-1 text-lg font-semibold text-slate-900"
            data-testid="partner-layout-label"
          >
            {layout.label}
          </h2>
        </div>
        <span
          className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
            pendingDefault
              ? "border-amber-300 bg-amber-50 text-amber-950"
              : "border-emerald-300 bg-emerald-50 text-emerald-900"
          }`}
          data-testid="partner-layout-status-badge"
        >
          {pendingDefault
            ? "Default pending Mia's final save"
            : "Mia's saved layout"}
        </span>
      </div>
      {pendingDefault ? (
        <p
          className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-950"
          data-testid="partner-layout-pending-warning"
        >
          Still on the default Clean Stacked Sections — waiting for Mia&apos;s final save
          before you bind the live product page.
        </p>
      ) : null}
      <p className="mt-2 text-sm text-slate-700">{layout.summary}</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div data-testid="partner-layout-section-order">
          <p className="text-[11px] font-semibold uppercase text-slate-600">Section order</p>
          <ol className="mt-1 list-decimal space-y-1 pl-4 text-xs text-slate-800">
            {layout.sectionOrder.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ol>
        </div>
        <div data-testid="partner-layout-always-visible">
          <p className="text-[11px] font-semibold uppercase text-slate-600">
            Always keep visible
          </p>
          <ul className="mt-1 list-disc space-y-1 pl-4 text-xs text-slate-800">
            {layout.alwaysVisible.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
        <div data-testid="partner-layout-moves-into-steps">
          <p className="text-[11px] font-semibold uppercase text-slate-600">
            What moves into steps or tabs
          </p>
          {layout.movesIntoStepsOrTabs.length > 0 ? (
            <ul className="mt-1 list-disc space-y-1 pl-4 text-xs text-slate-800">
              {layout.movesIntoStepsOrTabs.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-xs text-slate-700">
              Nothing moves into steps or tabs — keep the full page in one scroll.
            </p>
          )}
        </div>
        <div data-testid="partner-layout-notes">
          <p className="text-[11px] font-semibold uppercase text-slate-600">
            Build notes for Yardi &amp; John
          </p>
          <ul className="mt-1 list-disc space-y-1 pl-4 text-xs text-slate-800">
            {layout.notesForPrimeView.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      </div>
      <p className="mt-3 text-[11px] text-slate-600" data-testid="partner-layout-chosen-meta">
        {pendingDefault ? "Default layout on file" : "Mia's saved layout"}: {layout.label}
        {layout.updatedByEmail ? ` · Set by ${layout.updatedByEmail}` : ""}
        {layout.updatedAt ? ` · ${formatPartnerTimestamp(layout.updatedAt)}` : ""}
      </p>
    </section>
  );
}

export default PartnerStorefrontLayoutHandoffPanel;
