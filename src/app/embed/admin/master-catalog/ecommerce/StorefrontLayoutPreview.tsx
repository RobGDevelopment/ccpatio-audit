"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { Loader2, Monitor, RotateCcw, Smartphone } from "lucide-react";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import type {
  LayoutPreviewProductDescriptor,
  LayoutPreviewProductId,
  StorefrontLayoutGuidance,
  StorefrontLayoutId,
  StorefrontLayoutPolicy,
} from "@/server/ecommerce/storefront-layout-policy";
import {
  getStorefrontLayoutPreviewBundleAction,
  setStorefrontLayoutPolicyAction,
} from "./actions";

/** Keep in sync with `guidedStepShowsDekton` in storefront-layout-policy (client-safe copy). */
function guidedStepShowsDekton(
  guidedStep: number | undefined,
  dektonRequired: boolean,
): boolean {
  if (!dektonRequired) return false;
  return guidedStep === 3 || guidedStep === 4;
}

type PreviewViewport = "desktop" | "mobile";
type FabricFamily = "sunbrella" | "ultraleather";
type ShowroomPanel = "finishes" | "extras";

type SelectionState = {
  frameSku: string;
  fabricFamily: FabricFamily;
  fabricSku: string;
  pillowSku: string | null;
  dektonSku: string | null;
  selectedAddonSkus: string[];
};

function money(n: number): string {
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatWhen(iso: string | null | undefined): string {
  if (!iso) return "Not set yet";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Not set yet";
  return d.toLocaleString();
}

function layoutLabel(
  layoutId: StorefrontLayoutId,
  guidance: readonly StorefrontLayoutGuidance[],
): string {
  return guidance.find((g) => g.layoutId === layoutId)?.label ?? layoutId;
}

function defaultSelection(product: LayoutPreviewProductDescriptor): SelectionState {
  return {
    frameSku: product.frames[0]?.sku ?? "",
    fabricFamily: "sunbrella",
    fabricSku: product.sunbrella[0]?.sku ?? product.ultraleather[0]?.sku ?? "",
    pillowSku: null,
    dektonSku: null,
    selectedAddonSkus: [],
  };
}

function selectionRequiresDekton(
  product: LayoutPreviewProductDescriptor,
  selectedAddonSkus: readonly string[],
): boolean {
  if (product.productRequiresDekton) return true;
  return selectedAddonSkus.some(
    (sku) => product.addons.find((a) => a.addonSku === sku)?.requiresDektonFinish === true,
  );
}

function SwatchButton(props: {
  label: string;
  hex: string;
  selected: boolean;
  onClick: () => void;
  testId?: string;
}) {
  return (
    <button
      type="button"
      data-testid={props.testId}
      title={props.label}
      aria-pressed={props.selected}
      onClick={props.onClick}
      className={`flex w-[4.5rem] flex-col items-center gap-1 rounded-lg border p-1.5 text-[10px] ${
        props.selected
          ? "border-slate-900 bg-slate-900 text-white"
          : "border-slate-300 bg-white text-slate-800 hover:border-slate-500"
      }`}
    >
      <span
        className="h-8 w-full rounded-md border border-black/10"
        style={{ backgroundColor: props.hex }}
        aria-hidden
      />
      <span className="line-clamp-2 text-center leading-tight">{props.label}</span>
    </button>
  );
}

function DetailsCare(props: { items: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-t border-slate-200 pt-3" data-testid="layout-preview-details-care">
      <button
        type="button"
        className="flex w-full items-center justify-between text-left text-sm font-semibold text-slate-900"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        Details &amp; Care
        <span className="text-xs font-normal text-slate-600">{open ? "Hide" : "Show"}</span>
      </button>
      {open ? (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-slate-700">
          {props.items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function OptionBlocks(props: {
  product: LayoutPreviewProductDescriptor;
  selection: SelectionState;
  setSelection: (next: SelectionState) => void;
  showDekton: boolean;
  mode: "stacked" | "guided-step" | "showroom";
  guidedStep?: number;
}) {
  const { product, selection, setSelection, showDekton } = props;
  const fabricSwatches =
    selection.fabricFamily === "sunbrella" ? product.sunbrella : product.ultraleather;

  const showFrames =
    props.mode === "stacked" ||
    props.mode === "showroom" ||
    props.guidedStep === 1;
  const showFabric =
    props.mode === "stacked" ||
    props.mode === "showroom" ||
    props.guidedStep === 2;
  const showDektonBlock =
    showDekton &&
    (props.mode === "stacked" ||
      props.mode === "showroom" ||
      guidedStepShowsDekton(props.guidedStep, showDekton));
  const showExtras = props.mode === "stacked" || props.guidedStep === 4;

  return (
    <div className="space-y-4">
      {showFrames ? (
        <section data-testid="layout-preview-frames">
          <h4 className="text-sm font-semibold text-slate-900">{product.frameSectionLabel}</h4>
          {product.coastalFrameNote ? (
            <p className="mt-1 text-[11px] text-slate-600">{product.coastalFrameNote}</p>
          ) : null}
          <div className="mt-2 flex flex-wrap gap-2">
            {product.frames.map((f) => (
              <SwatchButton
                key={f.sku}
                label={f.displayName}
                hex={f.hex}
                selected={selection.frameSku === f.sku}
                testId={`layout-preview-frame-${f.displayName.toLowerCase()}`}
                onClick={() => setSelection({ ...selection, frameSku: f.sku })}
              />
            ))}
          </div>
        </section>
      ) : null}

      {showFabric ? (
        <section data-testid="layout-preview-fabric">
          <h4 className="text-sm font-semibold text-slate-900">
            {product.upholsteryLabel} / Fabric
          </h4>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                selection.fabricFamily === "sunbrella"
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-300 bg-white text-slate-800"
              }`}
              onClick={() =>
                setSelection({
                  ...selection,
                  fabricFamily: "sunbrella",
                  fabricSku: product.sunbrella[0]?.sku ?? selection.fabricSku,
                })
              }
            >
              Sunbrella®
            </button>
            <button
              type="button"
              className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                selection.fabricFamily === "ultraleather"
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-300 bg-white text-slate-800"
              }`}
              onClick={() =>
                setSelection({
                  ...selection,
                  fabricFamily: "ultraleather",
                  fabricSku: product.ultraleather[0]?.sku ?? selection.fabricSku,
                })
              }
            >
              Ultraleather®
            </button>
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            {fabricSwatches.map((f) => (
              <SwatchButton
                key={f.sku}
                label={f.displayName}
                hex={f.hex}
                selected={selection.fabricSku === f.sku}
                testId={`layout-preview-fabric-${f.sku}`}
                onClick={() => setSelection({ ...selection, fabricSku: f.sku })}
              />
            ))}
          </div>
        </section>
      ) : null}

      {showDektonBlock ? (
        <section data-testid="layout-preview-dekton">
          <h4 className="text-sm font-semibold text-slate-900">Dekton Surface</h4>
          <p className="mt-1 text-[11px] text-amber-900">
            Needed for this order because a checked add-on requires a Dekton finish.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {product.dekton.map((f) => (
              <SwatchButton
                key={f.sku}
                label={f.displayName}
                hex={f.hex}
                selected={selection.dektonSku === f.sku}
                testId={`layout-preview-dekton-${f.sku}`}
                onClick={() => setSelection({ ...selection, dektonSku: f.sku })}
              />
            ))}
          </div>
        </section>
      ) : null}

      {showExtras ? (
        <>
          <section data-testid="layout-preview-addons">
            <h4 className="text-sm font-semibold text-slate-900">Optional Add-Ons</h4>
            <ul className="mt-2 space-y-2">
              {product.addons.map((addon) => {
                const checked = selection.selectedAddonSkus.includes(addon.addonSku);
                return (
                  <li key={addon.addonSku}>
                    <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={checked}
                        data-testid={`layout-preview-addon-${addon.addonSku}`}
                        onChange={() => {
                          const next = checked
                            ? selection.selectedAddonSkus.filter((s) => s !== addon.addonSku)
                            : [...selection.selectedAddonSkus, addon.addonSku];
                          setSelection({
                            ...selection,
                            selectedAddonSkus: next,
                            dektonSku: selectionRequiresDekton(product, next)
                              ? selection.dektonSku ?? product.dekton[0]?.sku ?? null
                              : null,
                          });
                        }}
                      />
                      <span className="flex-1">
                        <span className="font-semibold">{addon.label}</span>{" "}
                        <span className="text-emerald-800">{addon.priceLabel}</span>
                        {addon.requiresDektonFinish ? (
                          <span className="mt-0.5 block text-[10px] text-slate-600">
                            Checking this turns Dekton on for this product.
                          </span>
                        ) : null}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </section>

          {product.pillowLabel ? (
            <section data-testid="layout-preview-pillow">
              <h4 className="text-sm font-semibold text-slate-900">{product.pillowLabel}</h4>
              <p className="mt-1 text-[11px] text-slate-600">
                Choose Sunbrella® or Ultraleather® colors above; pillow extras stay listed with
                upfront prices in Optional Add-Ons.
              </p>
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function PriceCartBar(props: {
  basePriceUsd: number;
  runningTotal: number;
  compact?: boolean;
}) {
  return (
    <div
      className={`rounded-xl border border-slate-300 bg-slate-50 p-3 ${props.compact ? "" : "sticky bottom-0"}`}
      data-testid="layout-preview-price-cart"
    >
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-[11px] text-slate-600">Base price {money(props.basePriceUsd)}</p>
          <p className="text-lg font-semibold text-slate-900" data-testid="layout-preview-running-total">
            Running total {money(props.runningTotal)}
          </p>
        </div>
        <button
          type="button"
          className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white"
          data-testid="layout-preview-add-to-cart"
        >
          Add To Cart
        </button>
      </div>
      <p className="mt-1 text-[10px] text-slate-500">Preview only — does not place a real order.</p>
    </div>
  );
}

function PreviewShell(props: {
  layoutId: StorefrontLayoutId;
  viewport: PreviewViewport;
  product: LayoutPreviewProductDescriptor;
  selection: SelectionState;
  setSelection: (next: SelectionState) => void;
  runningTotal: number;
  showDekton: boolean;
}) {
  const [guidedStep, setGuidedStep] = useState(1);
  const [showroomPanel, setShowroomPanel] = useState<ShowroomPanel>("finishes");
  const frame = props.viewport === "mobile" ? "max-w-[390px]" : "max-w-4xl";

  const titleBlock = (
    <div>
      <h3 className="text-xl font-semibold text-slate-900" data-testid="layout-preview-product-title">
        {props.product.title}
      </h3>
      <p className="text-sm text-slate-600">Base {money(props.product.basePriceUsd)}</p>
    </div>
  );

  if (props.layoutId === "guided") {
    return (
      <div
        className={`mx-auto w-full ${frame} space-y-3 rounded-2xl border border-slate-300 bg-white p-4 shadow-sm`}
        data-testid="layout-preview-shell-guided"
        data-viewport={props.viewport}
      >
        {titleBlock}
        <div className="flex flex-wrap gap-2">
          {[1, 2, 3, 4].map((step) => (
            <button
              key={step}
              type="button"
              onClick={() => setGuidedStep(step)}
              className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                guidedStep === step
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-300 bg-white text-slate-700"
              }`}
            >
              Step {step}
            </button>
          ))}
        </div>
        <div className={props.viewport === "mobile" ? "space-y-3" : "grid gap-4 md:grid-cols-[1fr_240px]"}>
          <OptionBlocks
            product={props.product}
            selection={props.selection}
            setSelection={props.setSelection}
            showDekton={props.showDekton}
            mode="guided-step"
            guidedStep={guidedStep}
          />
          <aside className="rounded-xl border border-slate-200 bg-slate-50 p-3" data-testid="layout-preview-your-choices">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">Your choices</p>
            <ul className="mt-2 space-y-1 text-xs text-slate-800">
              <li>
                Frame:{" "}
                {props.product.frames.find((f) => f.sku === props.selection.frameSku)?.displayName ??
                  "—"}
              </li>
              <li>
                Fabric:{" "}
                {[...props.product.sunbrella, ...props.product.ultraleather].find(
                  (f) => f.sku === props.selection.fabricSku,
                )?.displayName ?? "—"}
              </li>
              <li>Add-ons: {props.selection.selectedAddonSkus.length}</li>
              {props.showDekton ? (
                <li>
                  Dekton:{" "}
                  {props.product.dekton.find((f) => f.sku === props.selection.dektonSku)
                    ?.displayName ?? "Pick a color"}
                </li>
              ) : null}
            </ul>
            <div className="mt-3">
              <PriceCartBar
                basePriceUsd={props.product.basePriceUsd}
                runningTotal={props.runningTotal}
                compact
              />
            </div>
          </aside>
        </div>
        <DetailsCare items={props.product.detailsCare} />
      </div>
    );
  }

  if (props.layoutId === "showroom") {
    return (
      <div
        className={`mx-auto w-full ${frame} space-y-3 rounded-2xl border border-slate-300 bg-white p-4 shadow-sm`}
        data-testid="layout-preview-shell-showroom"
        data-viewport={props.viewport}
      >
        <div
          className={
            props.viewport === "mobile" ? "space-y-4" : "grid gap-4 md:grid-cols-[280px_1fr]"
          }
        >
          <aside className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
            {titleBlock}
            <PriceCartBar
              basePriceUsd={props.product.basePriceUsd}
              runningTotal={props.runningTotal}
              compact
            />
            <DetailsCare items={props.product.detailsCare} />
          </aside>
          <div>
            <div className="mb-3 flex gap-2">
              <button
                type="button"
                className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                  showroomPanel === "finishes"
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-300 bg-white"
                }`}
                onClick={() => setShowroomPanel("finishes")}
              >
                Finishes
              </button>
              <button
                type="button"
                className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                  showroomPanel === "extras"
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-300 bg-white"
                }`}
                onClick={() => setShowroomPanel("extras")}
              >
                Extras
              </button>
            </div>
            {showroomPanel === "finishes" ? (
              <OptionBlocks
                product={props.product}
                selection={props.selection}
                setSelection={props.setSelection}
                showDekton={props.showDekton}
                mode="showroom"
              />
            ) : (
              <OptionBlocks
                product={props.product}
                selection={props.selection}
                setSelection={props.setSelection}
                showDekton={props.showDekton}
                mode="guided-step"
                guidedStep={4}
              />
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`mx-auto w-full ${frame} space-y-4 rounded-2xl border border-slate-300 bg-white p-4 shadow-sm`}
      data-testid="layout-preview-shell-stacked"
      data-viewport={props.viewport}
    >
      {titleBlock}
      <OptionBlocks
        product={props.product}
        selection={props.selection}
        setSelection={props.setSelection}
        showDekton={props.showDekton}
        mode="stacked"
      />
      <PriceCartBar
        basePriceUsd={props.product.basePriceUsd}
        runningTotal={props.runningTotal}
      />
      <DetailsCare items={props.product.detailsCare} />
    </div>
  );
}

type Props = {
  onToast?: (msg: string) => void;
};

export default function StorefrontLayoutPreview({ onToast }: Props) {
  const { embedToken } = useEmbedSession();
  const [savedPolicy, setSavedPolicy] = useState<StorefrontLayoutPolicy | null>(null);
  const [guidance, setGuidance] = useState<readonly StorefrontLayoutGuidance[]>([]);
  const [consequenceWarning, setConsequenceWarning] = useState("");
  const [descriptors, setDescriptors] = useState<LayoutPreviewProductDescriptor[]>([]);
  const [draftLayoutId, setDraftLayoutId] = useState<StorefrontLayoutId>("stacked");
  const [productId, setProductId] = useState<LayoutPreviewProductId>("club_chair");
  const [viewport, setViewport] = useState<PreviewViewport>("desktop");
  const [selectionByProduct, setSelectionByProduct] = useState<
    Partial<Record<LayoutPreviewProductId, SelectionState>>
  >({});
  const [loading, setLoading] = useState(true);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void getStorefrontLayoutPreviewBundleAction(embedToken).then((res) => {
      if (cancelled) return;
      if (!res.ok) {
        setError(res.error);
        setLoading(false);
        return;
      }
      setSavedPolicy(res.policy);
      setDraftLayoutId(res.policy.layoutId);
      setGuidance(res.guidance);
      setConsequenceWarning(res.consequenceWarning);
      setDescriptors(res.products);
      const nextSel: Partial<Record<LayoutPreviewProductId, SelectionState>> = {};
      for (const product of res.products) {
        nextSel[product.id] = defaultSelection(product);
      }
      setSelectionByProduct(nextSel);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [embedToken]);

  const product = descriptors.find((d) => d.id === productId) ?? descriptors[0];
  const selection =
    (product ? selectionByProduct[product.id] : undefined) ??
    (product ? defaultSelection(product) : null);

  const showDekton = product && selection
    ? selectionRequiresDekton(product, selection.selectedAddonSkus)
    : false;

  const runningTotal = useMemo(() => {
    if (!product || !selection) return 0;
    const addonSum = product.addons
      .filter((a) => selection.selectedAddonSkus.includes(a.addonSku))
      .reduce((sum, a) => sum + a.priceDelta, 0);
    return Math.round((product.basePriceUsd + addonSum) * 100) / 100;
  }, [product, selection]);

  function setSelection(next: SelectionState) {
    if (!product) return;
    setSelectionByProduct((prev) => ({ ...prev, [product.id]: next }));
  }

  function resetToSaved() {
    if (!savedPolicy) return;
    setDraftLayoutId(savedPolicy.layoutId);
    onToast?.("Preview reset to the saved storefront layout.");
  }

  function saveLayout() {
    startTransition(() => {
      void setStorefrontLayoutPolicyAction({
        layoutId: draftLayoutId,
        embedToken,
      }).then((res) => {
        setConfirmOpen(false);
        if (!res.ok) {
          setError(res.error);
          onToast?.(res.error);
          return;
        }
        setSavedPolicy(res.policy);
        setDraftLayoutId(res.policy.layoutId);
        onToast?.(
          `${layoutLabel(res.policy.layoutId, guidance)} is now the storefront layout.`,
        );
      });
    });
  }

  if (loading || !product || !selection) {
    return (
      <div className="flex items-center gap-2 px-5 py-8 text-sm text-slate-700" data-testid="layout-preview-loading">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading layout preview…
      </div>
    );
  }

  return (
    <div className="space-y-5 px-5 py-6" data-testid="portal-panel-layout-preview">
      <div
        className="rounded-xl border border-slate-300 bg-white p-4"
        data-testid="layout-preview-status-banner"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
              Currently Active Layout
            </p>
            <p className="text-lg font-semibold text-slate-900" data-testid="layout-preview-active-label">
              {savedPolicy
                ? layoutLabel(savedPolicy.layoutId, guidance)
                : "Clean Stacked Sections"}
            </p>
            <p className="mt-1 text-xs text-slate-700">
              <span className="font-semibold">Set By:</span>{" "}
              {savedPolicy?.updatedByEmail || "Not set yet"}
              <span className="mx-2 text-slate-400">·</span>
              <span className="font-semibold">Date:</span> {formatWhen(savedPolicy?.updatedAt)}
            </p>
          </div>
          <button
            type="button"
            data-testid="layout-preview-reset"
            onClick={resetToSaved}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-white"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset to saved layout
          </button>
        </div>
      </div>

      {error ? (
        <p className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900">
          {error}
        </p>
      ) : null}

      <div className="grid gap-3 lg:grid-cols-3">
        {guidance.map((card) => {
          const selected = draftLayoutId === card.layoutId;
          return (
            <button
              key={card.layoutId}
              type="button"
              data-testid={`layout-preview-card-${card.layoutId}`}
              onClick={() => setDraftLayoutId(card.layoutId)}
              className={`rounded-xl border p-4 text-left transition ${
                selected
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-300 bg-white text-slate-900 hover:border-slate-500"
              }`}
            >
              <p className="text-sm font-semibold">{card.label}</p>
              <p className={`mt-2 text-[11px] font-semibold uppercase tracking-wide ${selected ? "text-slate-300" : "text-slate-600"}`}>
                Best For
              </p>
              <p className={`mt-0.5 text-xs ${selected ? "text-slate-100" : "text-slate-700"}`}>
                {card.bestFor}
              </p>
              <p className={`mt-2 text-[11px] font-semibold uppercase tracking-wide ${selected ? "text-slate-300" : "text-slate-600"}`}>
                What Shoppers See
              </p>
              <p className={`mt-0.5 text-xs ${selected ? "text-slate-100" : "text-slate-700"}`}>
                {card.whatShoppersSee}
              </p>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-slate-300 bg-white p-1" role="group" aria-label="Preview product">
          {descriptors.map((d) => (
            <button
              key={d.id}
              type="button"
              data-testid={`layout-preview-product-${d.id}`}
              onClick={() => setProductId(d.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
                productId === d.id ? "bg-slate-900 text-white" : "text-slate-800"
              }`}
            >
              {d.title}
            </button>
          ))}
        </div>
        <div className="inline-flex rounded-lg border border-slate-300 bg-white p-1" role="group" aria-label="Desktop or Mobile preview">
          <button
            type="button"
            data-testid="layout-preview-viewport-desktop"
            onClick={() => setViewport("desktop")}
            className={`inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-xs font-semibold ${
              viewport === "desktop" ? "bg-slate-900 text-white" : "text-slate-800"
            }`}
          >
            <Monitor className="h-3.5 w-3.5" /> Desktop
          </button>
          <button
            type="button"
            data-testid="layout-preview-viewport-mobile"
            onClick={() => setViewport("mobile")}
            className={`inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-xs font-semibold ${
              viewport === "mobile" ? "bg-slate-900 text-white" : "text-slate-800"
            }`}
          >
            <Smartphone className="h-3.5 w-3.5" /> Mobile
          </button>
        </div>
        <button
          type="button"
          data-testid="layout-preview-set-layout"
          disabled={pending}
          onClick={() => setConfirmOpen(true)}
          className="ml-auto rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white disabled:opacity-60"
        >
          Set as storefront layout
        </button>
      </div>

      <PreviewShell
        layoutId={draftLayoutId}
        viewport={viewport}
        product={product}
        selection={selection}
        setSelection={setSelection}
        runningTotal={runningTotal}
        showDekton={showDekton}
      />

      <details className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-3 text-xs text-slate-600">
        <summary className="cursor-pointer font-semibold text-slate-800">Developer details</summary>
        <p className="mt-2">
          Preview product codes and sync key stay hidden from the main screen. Theme build uses the
          layout Mia sets here after Hub sync.
        </p>
      </details>

      {confirmOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          data-testid="layout-preview-consequence-modal"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-300 bg-white p-5 shadow-xl">
            <h3 className="text-lg font-semibold text-slate-900">Set as storefront layout?</h3>
            <p className="mt-2 text-sm text-slate-700">{consequenceWarning}</p>
            <p className="mt-3 text-sm font-semibold text-slate-900">
              {layoutLabel(draftLayoutId, guidance)}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold"
                onClick={() => setConfirmOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="layout-preview-confirm-save"
                disabled={pending}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
                onClick={saveLayout}
              >
                {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                Confirm layout
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
