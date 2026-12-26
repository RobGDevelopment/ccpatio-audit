"use client";

/**
 * Phase 7 — Build & Ship Lead-Time Studio (Desktop Master Catalog).
 * Phase 8 — visual studio: four scope cards (Factory Default → Partner Brand → Product Family →
 * Single Product) fill a searchable picker from the loaded catalog (no raw `in_house` typing),
 * quick preset chips, and a Live Shopper Badge Preview of the line printed under the WooCommerce
 * price.
 *
 * Staff set how long a product takes to build and ship. Precedence: this product → its family →
 * its brand → the in-house / partner-brand default. Partners and non-approver staff see the same
 * numbers read-only (the server answers 403 to any save). Saving never touches the website; the
 * optional "Send to website now" runs the normal website push, which stays locked in Practice.
 * Server-side validation, RBAC and the save / sync actions are unchanged.
 */
import { Clock, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getLeadTimeForSkuAction,
  getLeadTimeStudioAction,
  normalizeCatalogVendorNamesAction,
  saveLeadTimeRuleAction,
  syncLeadTimesToWooAction,
} from "../lead-time-actions";
import {
  formatBusinessDays,
  LEAD_TIME_MAX_BUSINESS_DAYS,
  LEAD_TIME_MIN_BUSINESS_DAYS,
  type LeadTimeScopeType,
} from "@/server/ecommerce/lead-time-rules-pure";
import {
  buildLeadTimePickerOptions,
  filterLeadTimePickerOptions,
  LEAD_TIME_PRESETS,
  LEAD_TIME_SCOPE_CARDS,
  shopperBadgePreview,
  type LeadTimeCatalogItem,
} from "@/lib/catalog/lead-time-picker";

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
  /** Phase 8: the loaded catalog, used to fill the brand / family / product picker. */
  catalog?: readonly LeadTimeCatalogItem[];
};

function rowsOf(view: StudioView | null): RuleRow[] {
  if (!view || !("rules" in view) || !Array.isArray(view.rules)) return [];
  return view.rules as RuleRow[];
}

const optionSlug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export function LeadTimeStudioModal({ open, onClose, embedToken = null, focusSku = null, onToast, catalog = [] }: LeadTimeStudioModalProps) {
  const [view, setView] = useState<StudioView | null>(null);
  const [loading, setLoading] = useState(false);
  const [scopeType, setScopeType] = useState<LeadTimeScopeType>(focusSku ? "global_sku" : "origin_default");
  const [scopeKey, setScopeKey] = useState(focusSku ?? "in_house");
  const [pickerQuery, setPickerQuery] = useState("");
  const [minDays, setMinDays] = useState("30");
  const [maxDays, setMaxDays] = useState("40");
  const [label, setLabel] = useState("Built to order in 6–8 weeks");
  const [syncToWoo, setSyncToWoo] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);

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

  // Escape closes from anywhere while the studio is open; focus moves into the dialog once.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    document.addEventListener("keydown", onKey);
    dialogRef.current?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const pickerCatalog = useMemo<readonly LeadTimeCatalogItem[]>(() => {
    if (!focusSku || catalog.some((c) => c.globalSku.toUpperCase() === focusSku.toUpperCase())) return catalog;
    return [...catalog, { globalSku: focusSku, productName: focusSku }];
  }, [catalog, focusSku]);
  const options = useMemo(() => buildLeadTimePickerOptions(scopeType, pickerCatalog), [scopeType, pickerCatalog]);
  const shown = useMemo(() => filterLeadTimePickerOptions(options, pickerQuery), [options, pickerQuery]);
  const selectedOption = options.find((o) => o.value.toLowerCase() === scopeKey.toLowerCase()) ?? null;
  const badge = shopperBadgePreview({ minBusinessDays: Number(minDays), maxBusinessDays: Number(maxDays), customerLabel: label });

  if (!open) return null;

  const canEdit = Boolean(view && "canEdit" in view && view.canEdit);
  const isAdmin = Boolean(view && "isAdmin" in view && view.isAdmin);
  const pendingVendorRenameCount =
    view && "pendingVendorRenameCount" in view && typeof view.pendingVendorRenameCount === "number"
      ? view.pendingVendorRenameCount
      : null;
  const readOnlyReason = view && "readOnlyReason" in view ? view.readOnlyReason : null;
  const practice = view && "websiteMode" in view ? view.websiteMode !== "live" : true;
  const defaults = view && "defaults" in view && Array.isArray(view.defaults) ? view.defaults : [];
  const rules = rowsOf(view);

  function chooseScope(next: LeadTimeScopeType) {
    setScopeType(next);
    setPickerQuery("");
    if (next === "origin_default") setScopeKey("in_house");
    else if (next === "global_sku" && focusSku) setScopeKey(focusSku);
    else setScopeKey("");
  }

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

  async function unifyTenjamVendorName() {
    if (!isAdmin) return;
    const plannedText =
      pendingVendorRenameCount != null
        ? `${pendingVendorRenameCount} vendor row(s)`
        : "all matching vendor rows";
    if (
      typeof window !== "undefined" &&
      !window.confirm(
        `Unify vendor name to Tenjam for ${plannedText}? This updates catalog brand names in the Hub.`,
      )
    ) {
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const res = await normalizeCatalogVendorNamesAction(embedToken);
      const baseMsg =
        "message" in res && typeof res.message === "string"
          ? res.message
          : "error" in res && typeof res.error === "string"
            ? res.error
            : "Brand names could not be updated right now.";
      const changed = "changed" in res && typeof res.changed === "number" ? res.changed : null;
      const toastText = res.status === 200 && changed != null ? `${baseMsg} (${changed} changed)` : baseMsg;
      setMessage(toastText);
      onToast?.(toastText);
      if (res.status === 200) {
        await reload();
      }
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
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl outline-none"
      >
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

          {/* Phase 8: anyone can explore the cards, picker, presets and preview; only Save / Send need edit rights (the server re-checks). */}
          <fieldset className="space-y-4 rounded-xl border border-slate-200 p-3" aria-label="Change a lead time">
            {!canEdit && view ? (
              <p className="text-[11px] text-slate-600" data-testid="lead-time-preview-only">
                Preview only: try a setting and see the shopper badge. Saving is off for this view.
              </p>
            ) : null}
            {/* 1 · scope cards */}
            <div>
              <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">1 · What should this apply to?</p>
              <div className="grid gap-2 sm:grid-cols-4" role="group" aria-label="Applies to" data-testid="lead-time-scope-cards">
                {LEAD_TIME_SCOPE_CARDS.map((card) => {
                  const active = card.scopeType === scopeType;
                  return (
                    <button
                      key={card.scopeType}
                      type="button"
                      aria-pressed={active}
                      data-testid={`lead-time-scope-${card.scopeType}`}
                      onClick={() => chooseScope(card.scopeType)}
                      className={`min-h-11 rounded-xl border px-3 py-2 text-left transition ${
                        active ? "border-slate-900 bg-slate-900 text-white ring-2 ring-slate-900/15" : "border-slate-200 bg-white text-slate-900 hover:border-slate-400"
                      }`}
                    >
                      <span className="block text-xs font-semibold">{card.title}</span>
                      <span className={`block text-[10px] ${active ? "text-slate-200" : "text-slate-500"}`}>{card.hint}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 2 · searchable picker (no raw keys) */}
            <div>
              <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">2 · Choose it</p>
              {scopeType !== "origin_default" ? (
                <input
                  type="search"
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  placeholder={scopeType === "vendor" ? "Search partner brands…" : scopeType === "family_sku" ? "Search families or SKUs…" : "Search products or SKUs…"}
                  aria-label="Search the picker"
                  data-testid="lead-time-picker-search"
                  className="mb-2 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                />
              ) : null}
              {/* A plain list of toggle buttons (aria-pressed): a listbox may not hold buttons. */}
              <ul
                aria-label="Lead-time scope choices"
                data-testid="lead-time-picker-list"
                className="max-h-44 space-y-1 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 p-1"
              >
                {shown.length === 0 ? (
                  <li className="px-2 py-2 text-xs text-slate-600" data-testid="lead-time-picker-empty">
                    {options.length === 0
                      ? "Nothing to pick here yet. Open the studio from the catalog to see brands and families."
                      : "No matches. Try another word or SKU."}
                  </li>
                ) : (
                  shown.map((o) => {
                    const active = o.value.toLowerCase() === scopeKey.toLowerCase();
                    return (
                      <li key={`${o.group}:${o.value}`}>
                        <button
                          type="button"
                          aria-pressed={active}
                          onClick={() => setScopeKey(o.value)}
                          data-testid={`lead-time-option-${optionSlug(o.value)}`}
                          className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-xs ${
                            active ? "bg-white font-semibold text-slate-900 ring-2 ring-emerald-500" : "text-slate-800 hover:bg-white"
                          }`}
                        >
                          <span className="min-w-0">
                            <span className="block truncate">{o.label}</span>
                            <span className="block truncate text-[10px] font-normal text-slate-500">{o.group}</span>
                          </span>
                          <span className="shrink-0 text-[10px] font-normal text-slate-500">{o.detail}</span>
                        </button>
                      </li>
                    );
                  })
                )}
              </ul>
              <p className="mt-1 text-[11px] text-slate-600" data-testid="lead-time-picked">
                {scopeKey
                  ? `Applies to: ${SCOPE_LABELS[scopeType]} · ${selectedOption?.label ?? scopeKey}`
                  : "Pick one from the list above."}
              </p>
            </div>

            {/* 3 · presets + fine tune */}
            <div>
              <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">3 · How long?</p>
              <div className="mb-2 flex flex-wrap gap-1.5" role="group" aria-label="Quick presets">
                {LEAD_TIME_PRESETS.map((p) => {
                  const active = Number(minDays) === p.minBusinessDays && Number(maxDays) === p.maxBusinessDays && label === p.customerLabel;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      aria-pressed={active}
                      data-testid={`lead-time-preset-${p.id}`}
                      onClick={() => {
                        setMinDays(String(p.minBusinessDays));
                        setMaxDays(String(p.maxBusinessDays));
                        setLabel(p.customerLabel);
                      }}
                      className={`min-h-9 rounded-full border px-3 py-1 text-[11px] font-semibold ${
                        active ? "border-emerald-600 bg-emerald-600 text-white" : "border-slate-300 bg-white text-slate-800 hover:border-slate-500"
                      }`}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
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
                <label className="text-xs text-slate-600">
                  What shoppers read
                  <input
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                    maxLength={80}
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                  />
                </label>
              </div>
            </div>

            {/* Live Shopper Badge Preview */}
            <div className="rounded-xl border border-dashed border-slate-300 bg-[#FBFAF6] px-4 py-3" data-testid="lead-time-badge-preview" aria-live="polite">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Live shopper badge preview</p>
              <p className="mt-1 text-lg font-semibold text-slate-900">$2,450.00</p>
              <p className="mt-1 inline-flex items-center gap-1.5 rounded-md bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-900 ring-1 ring-emerald-200">
                <Clock className="h-3.5 w-3.5" aria-hidden />
                <span data-testid="lead-time-badge-text">{badge.text}</span>
              </p>
              <p className="mt-1 text-[11px] text-slate-600">
                {badge.businessDays} · shown under the price on the website{syncToWoo ? "" : " (hidden: “Show on the website” is off)"}
              </p>
              {badge.problem ? (
                <p className="mt-1 text-[11px] font-semibold text-amber-900" data-testid="lead-time-badge-problem">
                  {badge.problem}
                </p>
              ) : null}
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-600">
              <input type="checkbox" checked={syncToWoo} onChange={(e) => setSyncToWoo(e.target.checked)} />
              Show on the website
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void save()}
                disabled={!scopeKey || !canEdit || busy}
                className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                data-testid="lead-time-save"
              >
                Save lead time
              </button>
              {focusSku ? (
                <button
                  type="button"
                  onClick={() => void sendToWebsite()}
                  disabled={!canEdit || busy}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                  data-testid="lead-time-sync"
                  title={practice ? "Website publishing is locked (Practice)" : undefined}
                >
                  {practice ? "Send to website (locked in Practice)" : "Send to website now"}
                </button>
              ) : null}
              {isAdmin ? (
                <button
                  type="button"
                  onClick={() => void unifyTenjamVendorName()}
                  disabled={busy}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                  data-testid="lead-time-unify-tenjam"
                >
                  Unify vendor name to Tenjam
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
