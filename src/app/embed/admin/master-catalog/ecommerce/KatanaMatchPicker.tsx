"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Link2, Loader2, Lock, Search, Unlink, X } from "lucide-react";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import { saveKatanaExplicitMatchAction } from "../actions";
import type {
  KatanaCandidate,
  KatanaCandidateKind,
} from "@/server/ecommerce/katana-match-ranking";

export type KatanaMatchState = {
  katanaVariantId: number | null;
  katanaMatchedSku: string | null;
  katanaMatchedName: string | null;
  katanaMatchLocked: boolean;
};

type Props = {
  hubSku: string;
  hubName?: string | null;
  /** Prior / suggested SKUs so size remints still find factory matches. */
  aliasSkus?: string[] | null;
  targetKind: KatanaCandidateKind;
  variant?: "card" | "compact";
  katanaVariantId?: number | null;
  katanaMatchedSku?: string | null;
  katanaMatchedName?: string | null;
  katanaMatchLocked?: boolean;
  onMatched?: (next: KatanaMatchState) => void;
  onToast?: (msg: string) => void;
};

export default function KatanaMatchPicker({
  hubSku,
  hubName,
  aliasSkus = null,
  targetKind,
  variant = "card",
  katanaVariantId = null,
  katanaMatchedSku = null,
  katanaMatchedName = null,
  katanaMatchLocked = false,
  onMatched,
  onToast,
}: Props) {
  const { embedFetch, embedToken } = useEmbedSession();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [candidates, setCandidates] = useState<KatanaCandidate[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [localMatch, setLocalMatch] = useState<KatanaMatchState>({
    katanaVariantId: katanaVariantId ?? null,
    katanaMatchedSku: katanaMatchedSku ?? null,
    katanaMatchedName: katanaMatchedName ?? null,
    katanaMatchLocked: Boolean(katanaMatchLocked),
  });

  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setLocalMatch({
      katanaVariantId: katanaVariantId ?? null,
      katanaMatchedSku: katanaMatchedSku ?? null,
      katanaMatchedName: katanaMatchedName ?? null,
      katanaMatchLocked: Boolean(katanaMatchLocked),
    });
  }, [hubSku, katanaVariantId, katanaMatchedSku, katanaMatchedName, katanaMatchLocked]);

  const fetchCandidates = useCallback(
    async (q: string) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          q: q.trim(),
          targetSku: hubSku,
          targetName: hubName ?? "",
          kind: targetKind,
        });
        const aliases = (aliasSkus ?? [])
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean);
        if (aliases.length) {
          params.set("aliasSkus", aliases.join(","));
        }
        const res = await embedFetch(`/api/ecommerce/katana-candidates?${params.toString()}`);
        const json = (await res.json()) as
          | { ok: true; candidates: KatanaCandidate[] }
          | { ok: false; error: string };
        if (!res.ok || !json.ok) {
          setError(!json.ok ? json.error : `HTTP ${res.status}`);
          setCandidates([]);
        } else {
          setCandidates(json.candidates);
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : "Failed to search Katana");
      } finally {
        setLoading(false);
      }
    },
    [embedFetch, hubSku, hubName, aliasSkus, targetKind],
  );

  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => {
      void fetchCandidates(query);
    }, query ? 140 : 0);
    return () => window.clearTimeout(t);
  }, [open, query, fetchCandidates]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  async function pickCandidate(c: KatanaCandidate) {
    setSaving(true);
    const res = await saveKatanaExplicitMatchAction({
      hubSku,
      targetKind,
      katanaVariantId: c.variantId,
      katanaSku: c.katanaSku,
      katanaName: c.katanaName,
      embedToken,
    });
    setSaving(false);
    if (!res.ok) {
      onToast?.(res.error);
      return;
    }
    const next: KatanaMatchState = {
      katanaVariantId: res.katanaVariantId,
      katanaMatchedSku: res.katanaMatchedSku,
      katanaMatchedName: res.katanaMatchedName,
      katanaMatchLocked: res.katanaMatchLocked,
    };
    setLocalMatch(next);
    setOpen(false);
    setQuery("");
    onMatched?.(next);
    onToast?.(`Katana matched ${hubSku} -> ${c.katanaSku} (#${c.variantId})`);
  }

  async function clearMatch() {
    setSaving(true);
    const res = await saveKatanaExplicitMatchAction({
      hubSku,
      targetKind,
      clear: true,
      embedToken,
    });
    setSaving(false);
    if (!res.ok) {
      onToast?.(res.error);
      return;
    }
    const next: KatanaMatchState = {
      katanaVariantId: res.katanaVariantId,
      katanaMatchedSku: null,
      katanaMatchedName: null,
      katanaMatchLocked: false,
    };
    setLocalMatch(next);
    onMatched?.(next);
    onToast?.(`Cleared Katana explicit lock on ${hubSku}`);
  }

  const matchedCandidate = candidates.find(
    (c) => localMatch.katanaVariantId != null && c.variantId === localMatch.katanaVariantId,
  );
  const linked = localMatch.katanaVariantId != null || Boolean(localMatch.katanaMatchedSku);

  const dropdownPanel = open ? (
    <div
      data-testid={`katana-match-dropdown-${hubSku}`}
      className="z-40 mt-1.5 w-full min-w-[20rem] rounded-xl border border-slate-300 bg-white p-2.5 shadow-xl"
    >
      <div className="flex items-center gap-1.5">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search Katana SKU, name, or category…"
            data-testid={`katana-match-search-${hubSku}`}
            className="h-8 w-full rounded-lg border border-slate-300 bg-white pl-8 pr-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none"
          />
        </div>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="rounded-md p-1.5 text-slate-600 hover:bg-slate-100"
          aria-label="Close Katana picker"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <p className="mt-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
        {query.trim() ? "Matching Katana items" : `Suggested Katana matches for ${hubSku}`}
      </p>

      {loading ? (
        <div className="flex items-center gap-2 py-4 text-xs text-slate-600">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Searching Katana snapshot…
        </div>
      ) : error ? (
        <p className="py-2 text-xs text-rose-800">{error}</p>
      ) : candidates.length === 0 ? (
        <p className="py-3 text-xs text-slate-600">No matching Katana items found.</p>
      ) : (
        <ul className="mt-1 max-h-60 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
          {candidates.map((c) => {
            const isSelected = localMatch.katanaVariantId === c.variantId;
            return (
              <li key={c.variantId}>
                <button
                  type="button"
                  disabled={saving}
                  data-testid={`katana-candidate-${c.katanaSku}`}
                  onClick={() => void pickCandidate(c)}
                  className={`flex w-full items-start justify-between gap-2 px-2.5 py-2 text-left text-xs transition hover:bg-slate-50 ${
                    isSelected ? "bg-emerald-50" : "bg-white"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[11px] font-semibold text-slate-900">
                        {c.katanaSku}
                      </span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[9px] text-slate-700">
                        #{c.variantId}
                      </span>
                      {isSelected ? (
                        <Check className="h-3 w-3 text-emerald-700" />
                      ) : null}
                    </div>
                    <p className="truncate text-[11px] text-slate-700">{c.katanaName}</p>
                    {c.category ? (
                      <p className="truncate text-[10px] text-slate-500">{c.category}</p>
                    ) : null}
                  </div>
                  <div className="shrink-0 text-right">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        c.inStock > 0
                          ? "border border-emerald-300 bg-emerald-50 text-emerald-900"
                          : "border border-slate-200 bg-slate-50 text-slate-600"
                      }`}
                    >
                      {c.inStock > 0 ? `Stock: ${c.inStock}` : "0 in stock"}
                    </span>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  ) : null;

  if (variant === "compact") {
    return (
      <div
        ref={containerRef}
        className="relative inline-block"
        data-testid={`katana-match-compact-${hubSku}`}
      >
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          disabled={saving}
          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] font-semibold transition ${
            linked
              ? "border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
              : "border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100"
          }`}
          title={
            localMatch.katanaMatchedName
              ? `${localMatch.katanaMatchedName} (#${localMatch.katanaVariantId ?? "—"})`
              : "Click to match Katana item"
          }
        >
          {localMatch.katanaMatchLocked ? (
            <Lock className="h-2.5 w-2.5" />
          ) : (
            <Link2 className="h-2.5 w-2.5" />
          )}
          <span className="max-w-[115px] truncate font-mono">
            {localMatch.katanaMatchedSku ||
              (localMatch.katanaVariantId != null
                ? `#${localMatch.katanaVariantId}`
                : "Link Katana")}
          </span>
        </button>
        {open ? (
          <div className="absolute right-0 top-full z-40 mt-1 w-80">{dropdownPanel}</div>
        ) : null}
      </div>
    );
  }

  return (
    <section
      ref={containerRef}
      className="rounded-xl border border-slate-200 bg-slate-50 p-4"
      data-testid={`katana-match-card-${hubSku}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-700">
            Katana Factory Match
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-600">
            Binds this Hub item to Christian&apos;s exact Katana SKU for Live Stock media and order translation.
          </p>
        </div>
        <span
          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${
            linked
              ? "border-emerald-300 bg-emerald-50 text-emerald-900"
              : "border-amber-300 bg-amber-50 text-amber-950"
          }`}
          data-testid={`katana-match-status-${hubSku}`}
        >
          {localMatch.katanaMatchLocked ? <Lock className="h-3 w-3" /> : null}
          {linked ? "Katana Linked" : "Unlinked"}
        </span>
      </div>

      <div className="mt-3 rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs">
        {linked ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-mono font-semibold text-slate-900">
                  {localMatch.katanaMatchedSku || hubSku}
                </span>
                {localMatch.katanaVariantId != null ? (
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
                    Variant #{localMatch.katanaVariantId}
                  </span>
                ) : null}
                {matchedCandidate ? (
                  <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-900">
                    In Stock: {matchedCandidate.inStock}
                  </span>
                ) : null}
              </div>
              {localMatch.katanaMatchedName ? (
                <p className="mt-0.5 truncate text-[11px] text-slate-700">
                  {localMatch.katanaMatchedName}
                </p>
              ) : null}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                disabled={saving}
                data-testid={`katana-match-change-${hubSku}`}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-50"
              >
                Re-Match
              </button>
              {localMatch.katanaMatchLocked ? (
                <button
                  type="button"
                  onClick={() => void clearMatch()}
                  disabled={saving}
                  data-testid={`katana-match-clear-${hubSku}`}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                  title="Clear explicit Katana match lock"
                >
                  <Unlink className="h-3 w-3" /> Clear
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-600">No Katana item linked yet.</span>
            <button
              type="button"
              onClick={() => setOpen(true)}
              data-testid={`katana-match-open-${hubSku}`}
              className="rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-slate-800"
            >
              Match Katana Item…
            </button>
          </div>
        )}
      </div>

      {dropdownPanel}
    </section>
  );
}
