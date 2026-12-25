"use client";

/**
 * Phase 7 — Build & Ship Lead-Time Studio (Desktop Master Catalog).
 *
 * Staff set how long a product takes to build and ship. Precedence: this product → its family →
 * its brand → the in-house / partner-brand default. Partners and non-approver staff see the same
 * numbers read-only (the server answers 403 to any save). Saving never touches the website; the
 * optional "Send to website now" runs the normal website push, which stays locked in Practice.
 */
import { Clock, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  getLeadTimeForSkuAction,
  getLeadTimeStudioAction,
  saveLeadTimeRuleAction,
  syncLeadTimesToWooAction,
} from "../lead-time-actions";
import {
  formatBusinessDays,
  LEAD_TIME_MAX_BUSINESS_DAYS,
  LEAD_TIME_MIN_BUSINESS_DAYS,
  type LeadTimeScopeType,
} from "@/server/ecommerce/lead-time-rules-pure";

type StudioView = Awaited<ReturnType<typeof getLeadTimeStudioAction>>;
type RuleRow = { scopeType: string; scopeKey: string; minBusinessDays: number; maxBusinessDays: number; customerLabel: string; syncToWoo: boolean };

const SCOPE_LABELS: Record<LeadTimeScopeType, string> = {
  global_sku: "This product",
  family_sku: "Whole product family",
  vendor: "Brand",
  origin_default: "Default (in-house / partner brand)",
};

const SOURCE_LABELS: Record<string, string> = {
  global_sku: "Set for this product",
  family_sku: "Set for this family",
  vendor: "Set for this brand",
  origin_default: "Default",
  default: "Default",
};

export type LeadTimeStudioModalProps = {
  open: boolean;
  onClose: () => void;
  embedToken?: string | null;
  /** When opened from a product drawer: pre-fill a product rule and allow "Send to website now". */
  focusSku?: string | null;
  onToast?: (message: string) => void;
};

function rowsOf(view: StudioView | null): RuleRow[] {
  if (!view || !("rules" in view) || !Array.isArray(view.rules)) return [];
  return view.rules as RuleRow[];
}

export function LeadTimeStudioModal({ open, onClose, embedToken = null, focusSku = null, onToast }: LeadTimeStudioModalProps) {
  const [view, setView] = useState<StudioView | null>(null);
  const [loading, setLoading] = useState(false);
  const [scopeType, setScopeType] = useState<LeadTimeScopeType>(focusSku ? "global_sku" : "origin_default");
  const [scopeKey, setScopeKey] = useState(focusSku ?? "in_house");
  const [minDays, setMinDays] = useState("30");
  const [maxDays, setMaxDays] = useState("40");
  const [label, setLabel] = useState("Built to order in 6–8 weeks");
  const [syncToWoo, setSyncToWoo] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setView(await getLeadTimeStudioAction(embedToken));
    } catch {
      setMessage("Lead times could not be loaded right now.");
    } finally {
      setLoading(false);
    }
  }, [embedToken]);

  useEffect(() => {
    if (!open) return;
    setMessage(null);
    if (focusSku) {
      setScopeType("global_sku");
      setScopeKey(focusSku);
    }
    void reload();
  }, [open, focusSku, reload]);

  if (!open) return null;

  const canEdit = Boolean(view && "canEdit" in view && view.canEdit);
  const readOnlyReason = view && "readOnlyReason" in view ? view.readOnlyReason : null;
  const practice = view && "websiteMode" in view ? view.websiteMode !== "live" : true;
  const defaults = view && "defaults" in view && Array.isArray(view.defaults) ? view.defaults : [];
  const rules = rowsOf(view);

  async function save() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await saveLeadTimeRuleAction(
        {
          scopeType,
          scopeKey,
          minBusinessDays: Number(minDays),
          maxBusinessDays: Number(maxDays),
          customerLabel: label,
          syncToWoo,
        },
        embedToken,
      );
      const text = "message" in res && typeof res.message === "string" ? res.message : "error" in res ? String(res.error) : "";
      setMessage(text || null);
      if (res.status === 200) {
        onToast?.(text);
        await reload();
      }
    } finally {
      setBusy(false);
    }
  }

  async function sendToWebsite() {
    if (!focusSku) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await syncLeadTimesToWooAction({ skus: [focusSku] }, embedToken);
      setMessage(
        res.status === 423
          ? "Website publishing is locked (Practice). The new lead time will go out with the next live push."
          : res.status === 200 && "ok" in res && res.ok
            ? "Sent to the website."
            : "error" in res && typeof res.error === "string"
              ? res.error
              : "The website push did not finish.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      data-testid="lead-time-studio-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="lead-time-studio-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Website · Shipping promise</p>
            <h2 id="lead-time-studio-title" className="mt-0.5 text-sm font-semibold text-slate-900">
              Build &amp; Ship Lead Times
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              The time shown to shoppers before an order leaves us. A product setting beats its family, then its brand,
              then the default.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            aria-label="Close lead times"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="space-y-4 px-5 py-4">
          {loading && !view ? <p className="text-xs text-slate-500">Loading lead times…</p> : null}

          <section aria-label="Defaults" className="grid gap-2 sm:grid-cols-2">
            {defaults.map((d) => (
              <div key={d.originKind} className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2" data-testid={`lead-time-default-${d.originKind}`}>
                <p className="text-[11px] font-medium text-slate-500">{d.label}</p>
                <p className="text-sm font-semibold text-slate-900">{formatBusinessDays(d)}</p>
                <p className="text-[11px] text-slate-600">“{d.customerLabel}”</p>
              </div>
            ))}
          </section>

          {readOnlyReason ? (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900" data-testid="lead-time-read-only">
              {readOnlyReason}
            </p>
          ) : null}

          {rules.length > 0 ? (
            <section aria-label="Saved lead times">
              <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Saved settings</p>
              <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                {rules.map((r) => (
                  <li key={`${r.scopeType}:${r.scopeKey}`} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                    <span className="min-w-0 truncate text-slate-700">
                      {SCOPE_LABELS[r.scopeType as LeadTimeScopeType] ?? r.scopeType} · <span className="font-mono">{r.scopeKey}</span>
                    </span>
                    <span className="shrink-0 text-slate-900">{formatBusinessDays(r)}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <fieldset disabled={!canEdit || busy} className="space-y-3 rounded-xl border border-slate-200 p-3 disabled:opacity-60" aria-label="Change a lead time">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs text-slate-600">
                Applies to
                <select
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                  value={scopeType}
                  onChange={(e) => setScopeType(e.target.value as LeadTimeScopeType)}
                >
                  {(Object.keys(SCOPE_LABELS) as LeadTimeScopeType[]).map((k) => (
                    <option key={k} value={k}>
                      {SCOPE_LABELS[k]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-slate-600">
                {scopeType === "origin_default" ? "Which default (in_house or third_party)" : scopeType === "vendor" ? "Brand name" : "SKU"}
                <input
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 font-mono text-sm"
                  value={scopeKey}
                  onChange={(e) => setScopeKey(e.target.value)}
                />
              </label>
              <label className="text-xs text-slate-600">
                Fastest (business days)
                <input
                  type="number"
                  min={LEAD_TIME_MIN_BUSINESS_DAYS}
                  max={LEAD_TIME_MAX_BUSINESS_DAYS}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                  value={minDays}
                  onChange={(e) => setMinDays(e.target.value)}
                />
              </label>
              <label className="text-xs text-slate-600">
                Slowest (business days)
                <input
                  type="number"
                  min={LEAD_TIME_MIN_BUSINESS_DAYS}
                  max={LEAD_TIME_MAX_BUSINESS_DAYS}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                  value={maxDays}
                  onChange={(e) => setMaxDays(e.target.value)}
                />
              </label>
            </div>
            <label className="block text-xs text-slate-600">
              What shoppers read
              <input
                className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                maxLength={80}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-600">
              <input type="checkbox" checked={syncToWoo} onChange={(e) => setSyncToWoo(e.target.checked)} />
              Show on the website
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void save()}
                className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                data-testid="lead-time-save"
              >
                Save lead time
              </button>
              {focusSku ? (
                <button
                  type="button"
                  onClick={() => void sendToWebsite()}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                  data-testid="lead-time-sync"
                  title={practice ? "Website publishing is locked (Practice)" : undefined}
                >
                  {practice ? "Send to website (locked in Practice)" : "Send to website now"}
                </button>
              ) : null}
            </div>
          </fieldset>

          {message ? (
            <p className="text-xs text-slate-700" role="status" data-testid="lead-time-message">
              {message}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export type LeadTimeDrawerControlProps = {
  sku: string;
  familySku?: string | null;
  vendorName?: string | null;
  productName?: string | null;
  collectionLabel?: string | null;
  embedToken?: string | null;
  onToast?: (message: string) => void;
};

/** Product drawer read-out: the resolved lead time plus a button into the studio. */
export function LeadTimeDrawerControl({
  sku,
  familySku = null,
  vendorName = null,
  productName = null,
  collectionLabel = null,
  embedToken = null,
  onToast,
}: LeadTimeDrawerControlProps) {
  const [summary, setSummary] = useState<{ text: string; source: string; label: string } | null>(null);
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await getLeadTimeForSkuAction({ globalSku: sku, familySku, vendorName, productName, collectionLabel }, embedToken);
      if (res.status === 200 && "resolved" in res && res.resolved) {
        setSummary({
          text: formatBusinessDays(res.resolved),
          source: SOURCE_LABELS[res.resolved.source] ?? "Default",
          label: res.resolved.customerLabel,
        });
      }
    } catch {
      setSummary(null);
    }
  }, [sku, familySku, vendorName, productName, collectionLabel, embedToken]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="rounded-xl border border-slate-200 bg-white px-4 py-3" data-testid="lead-time-drawer-control" aria-label="Build and ship lead time">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Clock className="h-4 w-4 shrink-0 text-slate-500" aria-hidden />
          <div className="min-w-0">
            <p className="text-xs font-semibold text-slate-900">Build &amp; ship time</p>
            <p className="truncate text-[11px] text-slate-600">
              {summary ? `${summary.text} · ${summary.source} · “${summary.label}”` : "Loading…"}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="shrink-0 rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-50"
          data-testid="lead-time-drawer-open"
        >
          Lead time
        </button>
      </div>
      <LeadTimeStudioModal
        open={open}
        onClose={() => {
          setOpen(false);
          void load();
        }}
        embedToken={embedToken}
        focusSku={sku}
        onToast={onToast}
      />
    </section>
  );
}
