"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { Loader2, Search, X } from "lucide-react";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import type { KatanaCandidate } from "@/server/ecommerce/katana-match-ranking";
import {
  FAMILY_CONFIG_OPTIONS,
  inheritedFamilySummary,
  planFamilyVariants,
  suggestStartingMsrp,
  type FamilyConfigMode,
} from "@/server/ecommerce/family-variant-builder-pure";
import type { WebsiteFamilyCard } from "@/server/ecommerce/website-families";
import { addFamilyVariantSkusAction } from "../actions";
import type { Phase1Listing } from "./Phase1PortalViews";

type Props = {
  open: boolean;
  family: WebsiteFamilyCard | null;
  /** Every live listing (used for the seed, sibling prices and the instant collision hint). */
  listings: Phase1Listing[];
  onClose: () => void;
  onToast: (msg: string) => void;
  /** Called after a successful mint so the portal refreshes the family card in place. */
  onCreated: (result: { familyKey: string; skus: string[] }) => void;
};

function numOrNull(v: string): number | null {
  const n = Number(v.trim());
  return v.trim() !== "" && Number.isFinite(n) && n > 0 ? n : null;
}

function surfaceProfileOf(listing: Phase1Listing | null): string | null {
  const attrs = (listing?.attributes ?? {}) as Record<string, unknown>;
  return typeof attrs.surface_profile === "string" ? attrs.surface_profile : null;
}

const INPUT =
  "mt-0.5 block h-9 w-full rounded border border-slate-300 bg-white px-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none";
const LABEL = "text-[10px] font-semibold uppercase tracking-wide text-slate-700";

export default function AddFamilyVariantModal({
  open,
  family,
  listings,
  onClose,
  onToast,
  onCreated,
}: Props) {
  const { embedToken, embedFetch } = useEmbedSession();
  const [seedSku, setSeedSku] = useState("");
  const [round, setRound] = useState(false);
  const [width, setWidth] = useState("");
  const [depth, setDepth] = useState("");
  const [height, setHeight] = useState("");
  const [diameter, setDiameter] = useState("");
  const [configMode, setConfigMode] = useState<FamilyConfigMode>("standard");
  const [msrp, setMsrp] = useState("");
  const [customSku, setCustomSku] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [katanaQuery, setKatanaQuery] = useState("");
  const [katanaHits, setKatanaHits] = useState<KatanaCandidate[]>([]);
  const [katana, setKatana] = useState<{ id: number; sku: string; name: string } | null>(null);
  const [busy, start] = useTransition();

  const familySkus = useMemo(
    () => new Set((family?.children ?? []).map((c) => c.globalSku.toUpperCase())),
    [family],
  );
  const familyListings = useMemo(
    () => listings.filter((l) => familySkus.has(l.globalSku.toUpperCase())),
    [listings, familySkus],
  );
  const seed = useMemo(
    () =>
      familyListings.find((l) => l.globalSku === seedSku) ?? familyListings[0] ?? null,
    [familyListings, seedSku],
  );

  // Reset the form whenever a different family opens.
  useEffect(() => {
    if (!open || !family) return;
    const first = familyListings[0] ?? null;
    setSeedSku(first?.globalSku ?? "");
    setRound(false);
    setWidth("");
    setDepth("");
    setHeight(first?.overallHeightIn ? String(Number(first.overallHeightIn)) : "");
    setDiameter("");
    setConfigMode("standard");
    setCustomSku("");
    setError(null);
    setKatana(null);
    setKatanaQuery("");
    setKatanaHits([]);
    setMsrp(
      String(
        suggestStartingMsrp(
          first?.aluminumMsrpValue ?? null,
          familyListings.map((l) => l.aluminumMsrpValue),
        ) ?? "",
      ),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, family?.familyKey]);

  // Optional Katana search (read-only; the match is saved together with the new SKU).
  useEffect(() => {
    if (!open || !seed || katanaQuery.trim().length < 2) {
      setKatanaHits([]);
      return;
    }
    const t = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          q: katanaQuery.trim(),
          targetSku: seed.globalSku,
          targetName: seed.productName,
          kind: "product",
        });
        const res = await embedFetch(`/api/ecommerce/katana-candidates?${params.toString()}`);
        const json = (await res.json()) as
          | { ok: true; candidates: KatanaCandidate[] }
          | { ok: false; error: string };
        setKatanaHits(json.ok ? json.candidates.slice(0, 6) : []);
      } catch {
        setKatanaHits([]);
      }
    }, 160);
    return () => window.clearTimeout(t);
  }, [open, seed, katanaQuery, embedFetch]);

  const dims = {
    widthIn: round ? null : numOrNull(width),
    depthIn: round ? null : numOrNull(depth),
    heightIn: numOrNull(height),
    diameterIn: round ? numOrNull(diameter) : null,
  };

  const knownSkus = useMemo(
    () => new Set(listings.flatMap((l) => [l.globalSku.toUpperCase(), (l.wooSku ?? "").toUpperCase()])),
    [listings],
  );
  const knownNames = useMemo(
    () => new Set(listings.map((l) => l.productName.toUpperCase())),
    [listings],
  );

  const plan = useMemo(() => {
    if (!seed) return null;
    return planFamilyVariants(
      seed,
      { ...dims, configMode, customSkuOverride: customSku || null },
      { skus: knownSkus, productNames: knownNames },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed, width, depth, height, diameter, round, configMode, customSku, knownSkus, knownNames]);

  const generated = useMemo(() => {
    if (!seed) return [] as string[];
    const p = planFamilyVariants(
      seed,
      { ...dims, configMode, customSkuOverride: null },
      { skus: new Set() },
    );
    return p.ok ? p.variants.map((v) => v.sku) : [];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed, width, depth, height, diameter, round, configMode]);

  if (!open || !family) return null;

  const summary = inheritedFamilySummary({
    collectionLabel: seed?.collectionLabel ?? null,
    surfaceProfile: surfaceProfileOf(seed),
    assignedAddons: seed?.assignedAddons ?? null,
  });
  const msrpNum = numOrNull(msrp);
  const hasSize = round ? dims.diameterIn != null : dims.widthIn != null;
  const canCreate = Boolean(seed && plan?.ok && msrpNum != null && hasSize && !busy);
  const inlineProblem = plan && !plan.ok && hasSize ? plan.error : null;

  function submit() {
    if (!seed || !msrpNum) return;
    setError(null);
    start(async () => {
      const res = await addFamilyVariantSkusAction({
        seedListingId: seed.id,
        seedGlobalSku: seed.globalSku,
        ...dims,
        configMode,
        aluminumMsrp: msrpNum,
        customSkuOverride: customSku.trim() || null,
        katanaVariantId: katana?.id ?? null,
        katanaMatchedSku: katana?.sku ?? null,
        katanaMatchedName: katana?.name ?? null,
        embedToken,
      });
      if (!res.ok) {
        setError(res.error);
        onToast(res.error);
        return;
      }
      const skus = res.created.map((c) => c.globalSku);
      onToast(
        `Added ${skus.length === 1 ? "1 SKU" : `${skus.length} SKUs`} to ${family!.familyTitle}: ${skus.join(", ")}${res.katanaNote ? ` — ${res.katanaNote}` : ""}`,
      );
      onCreated({ familyKey: res.familyKey, skus });
      onClose();
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 p-4"
      data-testid="add-family-variant-modal"
      role="dialog"
      aria-modal="true"
    >
      <div className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              + Add Size / Arm / Left-Right
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-700">{family.familyTitle}</p>
            <p className="mt-1 text-[11px] text-slate-600" data-testid="add-variant-axes-hint">
              Same axes as New Product: Size, Arm, or Left / Right. Single SKUs stay one row until you
              add an axis.
            </p>
            <p
              data-testid="add-variant-inherited-summary"
              className="mt-2 inline-flex rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-[10px] font-medium text-slate-800"
            >
              Inherits · {summary}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-md p-1 text-slate-700 hover:bg-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="space-y-4 px-5 py-4">
          {familyListings.length > 1 ? (
            <label className={LABEL}>
              Copy family details from
              <select
                data-testid="add-variant-seed"
                value={seed?.globalSku ?? ""}
                onChange={(e) => setSeedSku(e.target.value)}
                className="mt-0.5 block h-9 w-full rounded border border-slate-300 bg-white px-2 font-mono text-xs text-slate-900"
              >
                {familyListings.map((l) => (
                  <option key={l.globalSku} value={l.globalSku}>
                    {l.globalSku}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          <div>
            <div className="flex items-center justify-between">
              <p className={LABEL}>Size</p>
              <label className="flex items-center gap-1.5 text-[10px] font-medium text-slate-800">
                <input
                  type="checkbox"
                  data-testid="add-variant-round"
                  checked={round}
                  onChange={(e) => setRound(e.target.checked)}
                />
                Round (diameter)
              </label>
            </div>
            {round ? (
              <label className={`${LABEL} mt-1 block`}>
                Diameter (in)
                <input
                  data-testid="add-variant-diameter"
                  inputMode="decimal"
                  value={diameter}
                  onChange={(e) => setDiameter(e.target.value)}
                  placeholder="48"
                  className={INPUT}
                />
              </label>
            ) : (
              <div className="mt-1 grid grid-cols-3 gap-2">
                {(
                  [
                    ["Width (in)", width, setWidth, "add-variant-width", "108"],
                    ["Depth (in)", depth, setDepth, "add-variant-depth", "34"],
                    ["Height (in)", height, setHeight, "add-variant-height", "31"],
                  ] as const
                ).map(([label, value, set, tid, ph]) => (
                  <label key={tid} className={LABEL}>
                    {label}
                    <input
                      data-testid={tid}
                      inputMode="decimal"
                      value={value}
                      onChange={(e) => set(e.target.value)}
                      placeholder={ph}
                      className={INPUT}
                    />
                  </label>
                ))}
              </div>
            )}
            {round ? (
              <label className={`${LABEL} mt-2 block`}>
                Height (in)
                <input
                  data-testid="add-variant-height"
                  inputMode="decimal"
                  value={height}
                  onChange={(e) => setHeight(e.target.value)}
                  placeholder="17"
                  className={INPUT}
                />
              </label>
            ) : null}
          </div>

          <label className={`${LABEL} block`}>
            Configuration
            <select
              data-testid="add-variant-config"
              value={configMode}
              onChange={(e) => setConfigMode(e.target.value as FamilyConfigMode)}
              className="mt-0.5 block h-9 w-full rounded border border-slate-300 bg-white px-2 text-xs text-slate-900"
            >
              {FAMILY_CONFIG_OPTIONS.map((o) => (
                <option key={o.mode} value={o.mode}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>

          <label className={`${LABEL} block`}>
            Aluminum MSRP ($)
            <input
              data-testid="add-variant-msrp"
              inputMode="decimal"
              value={msrp}
              onChange={(e) => setMsrp(e.target.value)}
              placeholder="2495"
              className={INPUT}
            />
          </label>

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <p className={LABEL}>New FIN-* SKU{generated.length > 1 ? "s" : ""} (auto-generated)</p>
            <p
              data-testid="add-variant-sku-preview"
              className="mt-1 font-mono text-[11px] text-slate-900"
            >
              {generated.length ? generated.join("  ·  ") : "Enter a size to preview the SKU"}
            </p>
            <label className={`${LABEL} mt-2 block`}>
              Custom code (optional — leave blank to use the generated one)
              <input
                data-testid="add-variant-custom-sku"
                value={customSku}
                onChange={(e) => setCustomSku(e.target.value.toUpperCase())}
                placeholder={generated[0] ?? "FIN-XXX-XXX-108X34"}
                className={INPUT}
              />
            </label>
          </div>

          <div className="rounded-xl border border-slate-200 p-3">
            <p className={LABEL}>Katana match (optional)</p>
            {katana ? (
              <p className="mt-1 flex items-center justify-between text-[11px] text-slate-900">
                <span className="font-mono">
                  #{katana.id} · {katana.sku}
                </span>
                <button
                  type="button"
                  onClick={() => setKatana(null)}
                  className="text-[10px] font-semibold text-slate-700 underline"
                >
                  Clear
                </button>
              </p>
            ) : (
              <div className="relative mt-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  data-testid="add-variant-katana-search"
                  value={katanaQuery}
                  onChange={(e) => setKatanaQuery(e.target.value)}
                  placeholder="Search Katana SKU or name…"
                  className="h-8 w-full rounded-lg border border-slate-300 bg-white pl-8 pr-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none"
                />
                {katanaHits.length > 0 ? (
                  <ul className="mt-1 max-h-40 overflow-y-auto rounded-lg border border-slate-200 bg-white text-[11px]">
                    {katanaHits.map((c) => (
                      <li key={c.variantId}>
                        <button
                          type="button"
                          onClick={() => {
                            setKatana({ id: c.variantId, sku: c.katanaSku, name: c.katanaName });
                            setKatanaHits([]);
                            setKatanaQuery("");
                          }}
                          className="block w-full px-2 py-1.5 text-left hover:bg-slate-50"
                        >
                          <span className="font-mono text-slate-900">{c.katanaSku}</span>{" "}
                          <span className="text-slate-700">{c.katanaName}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            )}
            {generated.length > 1 ? (
              <p className="mt-1 text-[10px] text-slate-700">
                A Katana variant can only bind one SKU — match each side from its row after creating the pair.
              </p>
            ) : null}
          </div>

          {inlineProblem || error ? (
            <p
              data-testid="add-variant-error"
              className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-[11px] text-rose-900"
            >
              {error ?? inlineProblem}
            </p>
          ) : null}
        </div>

        <footer className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="add-variant-create"
            disabled={!canCreate}
            onClick={submit}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            Create &amp; Add to Family
          </button>
        </footer>
      </div>
    </div>
  );
}
