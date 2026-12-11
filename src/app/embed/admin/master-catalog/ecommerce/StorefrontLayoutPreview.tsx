"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { ChevronDown, Loader2, Monitor, Pencil, RotateCcw, Search, Smartphone } from "lucide-react";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import type {
  LayoutPreviewPickerOption,
  LayoutPreviewProductDescriptor,
  StorefrontLayoutGuidance,
  StorefrontLayoutId,
  StorefrontLayoutPolicy,
} from "@/server/ecommerce/storefront-layout-policy";
import {
  ARMS_ADDON_SKU,
  IRONWOOD_REQUIRES_ARMS_ADDON_SKUS,
  canonicalizeStorefrontAddonSku,
} from "@/server/ecommerce/storefront-addons";
import {
  getStorefrontLayoutPreviewBundleAction,
  getStorefrontLayoutPreviewProductAction,
  setStorefrontLayoutPolicyAction,
} from "./actions";
import type { Phase1Listing } from "./Phase1PortalViews";

/** Keep in sync with `guidedStepShowsDekton` in storefront-layout-policy (client-safe copy). */
function guidedStepShowsDekton(
  guidedStep: number | undefined,
  dektonRequired: boolean,
): boolean {
  if (!dektonRequired) return false;
  return guidedStep === 3 || guidedStep === 4;
}

function surfaceProfileSupportsUpholstery(surfaceProfile: string): boolean {
  return (
    surfaceProfile !== "Dekton Tabletop + Frame" &&
    surfaceProfile !== "Frame Only"
  );
}

function upholsteryHeading(label: string): string {
  const clean = label.trim();
  return !clean || clean.toLowerCase() === "fabric"
    ? "Fabric"
    : `${clean} / Fabric`;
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
  headrestFamily: FabricFamily;
  headrestSku: string | null;
  selectedAddonSkus: string[];
  view3d: boolean;
};

function withIronwoodArmsLock(selectedAddonSkus: readonly string[]): string[] {
  const armsOn = selectedAddonSkus.some(
    (s) => canonicalizeStorefrontAddonSku(s) === ARMS_ADDON_SKU,
  );
  if (armsOn) return [...selectedAddonSkus];
  return selectedAddonSkus.filter(
    (s) => !IRONWOOD_REQUIRES_ARMS_ADDON_SKUS.has(canonicalizeStorefrontAddonSku(s)),
  );
}

function money(n: number): string {
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const LAYOUT_TIMESTAMP_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Phoenix",
  dateStyle: "medium",
  timeStyle: "short",
});

function formatWhen(iso: string | null | undefined): string {
  if (!iso) return "Not set yet";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Not set yet";
  return LAYOUT_TIMESTAMP_FORMATTER.format(d);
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
    headrestFamily: "sunbrella",
    headrestSku: product.headrestSwatches?.sunbrella[0]?.sku ?? null,
    selectedAddonSkus: [],
    view3d: false,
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

function listingsSyncKey(listings: Phase1Listing[] | undefined): string {
  if (!listings?.length) return "0";
  return listings
    .slice(0, 120)
    .map(
      (l) =>
        `${l.globalSku}:${l.version}:${l.storefrontDisplayTitle ?? ""}:${l.imageUrl ?? ""}:${l.aluminumMsrpValue ?? ""}`,
    )
    .join("|");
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

function ProductVisuals(props: {
  product: LayoutPreviewProductDescriptor;
  activeImageUrl: string | null;
  onSelectImage: (url: string) => void;
  view3d: boolean;
  onToggle3d: (next: boolean) => void;
  compact?: boolean;
}) {
  const { product, activeImageUrl, onSelectImage } = props;
  const gallery = product.galleryImageUrls;
  const hasHero = Boolean(activeImageUrl);
  const glbUrl = product.model3dGlbUrl?.trim() || null;
  const show3d = Boolean(glbUrl) && props.view3d;

  return (
    <div className="space-y-3" data-testid="layout-preview-product-visuals">
      <div
        className={`overflow-hidden rounded-xl border border-slate-200 bg-slate-100 ${
          props.compact ? "aspect-[4/3]" : "aspect-[16/10]"
        }`}
        data-testid="layout-preview-hero"
      >
        {show3d && glbUrl ? (
          <iframe
            title={`${product.title} 3D`}
            src={`/viewer/3d/${encodeURIComponent(product.sku)}?embed=1`}
            className="h-full w-full border-0"
            data-testid="layout-preview-model-viewer"
            data-model3d-glb-url={glbUrl}
            data-viewer-sku={product.sku}
          />
        ) : hasHero ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={activeImageUrl!}
            alt={product.title}
            className="h-full w-full object-cover"
            data-testid="layout-preview-hero-image"
          />
        ) : (
          <div
            className="flex h-full w-full items-center justify-center px-4 text-center text-sm text-slate-600"
            data-testid="layout-preview-hero-placeholder"
          >
            No main photo yet — add one in Edit Details.
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {glbUrl ? (
          <button
            type="button"
            data-testid="layout-preview-view-3d-toggle"
            aria-pressed={props.view3d}
            onClick={() => props.onToggle3d(!props.view3d)}
            className={`rounded-full border px-3 py-1 text-xs font-semibold ${
              props.view3d
                ? "border-sky-600 bg-sky-50 text-sky-900"
                : "border-slate-300 bg-white text-slate-800"
            }`}
          >
            {props.view3d ? "View Photos" : "View 3D"}
          </button>
        ) : null}
      </div>

      {gallery.length > 1 ? (
        <div
          className="flex gap-2 overflow-x-auto pb-1"
          data-testid="layout-preview-gallery-strip"
          role="list"
        >
          {gallery.map((url, idx) => {
            const selected = url === activeImageUrl && !props.view3d;
            return (
              <button
                key={`${url}-${idx}`}
                type="button"
                role="listitem"
                data-testid={`layout-preview-gallery-thumb-${idx}`}
                aria-pressed={selected}
                onClick={() => {
                  props.onToggle3d(false);
                  onSelectImage(url);
                }}
                className={`h-14 w-14 shrink-0 overflow-hidden rounded-lg border ${
                  selected ? "border-slate-900 ring-2 ring-slate-900/20" : "border-slate-300"
                }`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={url} alt="" className="h-full w-full object-cover" />
              </button>
            );
          })}
        </div>
      ) : gallery.length === 0 ? (
        <p className="text-[11px] text-slate-500" data-testid="layout-preview-gallery-placeholder">
          No extra photos yet — add them in Edit Details.
        </p>
      ) : null}
    </div>
  );
}

function ProductStoryAndSpecs(props: {
  product: LayoutPreviewProductDescriptor;
  compact?: boolean;
}) {
  const { product } = props;
  const story = product.description.trim();
  return (
    <div className="space-y-3" data-testid="layout-preview-story-specs">
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">SKU</p>
        <p className="text-sm font-medium text-slate-900" data-testid="layout-preview-product-sku">
          {product.sku}
        </p>
        <p className="mt-1 text-sm text-slate-700" data-testid="layout-preview-product-price">
          Base {money(product.basePriceUsd)}
        </p>
      </div>

      <div>
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
          Product story
        </p>
        {story ? (
          <p
            className={`mt-1 whitespace-pre-line text-sm text-slate-800 ${
              props.compact ? "line-clamp-6" : ""
            }`}
            data-testid="layout-preview-product-description"
          >
            {story}
          </p>
        ) : (
          <p
            className="mt-1 text-sm text-slate-500"
            data-testid="layout-preview-product-description-placeholder"
          >
            No product story yet — add one in Edit Details.
          </p>
        )}
      </div>

      <div data-testid="layout-preview-product-specs">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
          Product details
        </p>
        {/*
          Mobile preview is a fixed 390px frame inside a desktop browser, so Tailwind
          sm:/md: breakpoints still fire. Force a single column when compact.
        */}
        <dl
          className={`mt-1 grid gap-1.5 text-xs text-slate-800 ${
            props.compact ? "grid-cols-1" : "sm:grid-cols-2"
          }`}
        >
          {product.specs.map((row) => (
            <div
              key={row.label}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5"
              data-testid={`layout-preview-spec-${row.label.toLowerCase().replace(/\s+/g, "-")}`}
            >
              <dt className="font-semibold text-slate-700">{row.label}</dt>
              <dd className="break-words">{row.value}</dd>
            </div>
          ))}
        </dl>
        {product.activeNotes.length > 0 ? (
          <ul
            className="mt-2 list-disc space-y-1 pl-5 text-xs text-slate-700"
            data-testid="layout-preview-active-notes"
          >
            {product.activeNotes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        ) : null}
      </div>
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
  const upholstered = surfaceProfileSupportsUpholstery(product.surfaceProfile);

  const showFrames =
    props.mode === "stacked" ||
    props.mode === "showroom" ||
    props.guidedStep === 1;
  const showFabric =
    upholstered &&
    (props.mode === "stacked" ||
      props.mode === "showroom" ||
      props.guidedStep === 2);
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
            {upholsteryHeading(product.upholsteryLabel)}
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

      {showFabric && product.headrestSwatches ? (
        <section data-testid="layout-preview-headrest-fabric">
          <h4 className="text-sm font-semibold text-slate-900">Headrest Fabric</h4>
          <p className="mt-1 text-[11px] text-slate-600">
            $0 · 0% surcharge — choose Sunbrella® or Ultraleather® for the chaise headrest cushion.
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                selection.headrestFamily === "sunbrella"
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-300 bg-white text-slate-800"
              }`}
              onClick={() =>
                setSelection({
                  ...selection,
                  headrestFamily: "sunbrella",
                  headrestSku: product.headrestSwatches?.sunbrella[0]?.sku ?? null,
                })
              }
            >
              Sunbrella® ({product.headrestSwatches.sunbrella.length})
            </button>
            <button
              type="button"
              className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                selection.headrestFamily === "ultraleather"
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-300 bg-white text-slate-800"
              }`}
              onClick={() =>
                setSelection({
                  ...selection,
                  headrestFamily: "ultraleather",
                  headrestSku: product.headrestSwatches?.ultraleather[0]?.sku ?? null,
                })
              }
            >
              Ultraleather® ({product.headrestSwatches.ultraleather.length})
            </button>
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            {(selection.headrestFamily === "sunbrella"
              ? product.headrestSwatches.sunbrella
              : product.headrestSwatches.ultraleather
            ).map((f) => (
              <SwatchButton
                key={`hr-${f.sku}`}
                label={f.displayName}
                hex={f.hex}
                selected={selection.headrestSku === f.sku}
                testId={`layout-preview-headrest-${f.sku}`}
                onClick={() => setSelection({ ...selection, headrestSku: f.sku })}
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
                const skuKey = canonicalizeStorefrontAddonSku(addon.addonSku);
                const ironwoodLocked =
                  IRONWOOD_REQUIRES_ARMS_ADDON_SKUS.has(skuKey) &&
                  !selection.selectedAddonSkus.some(
                    (s) => canonicalizeStorefrontAddonSku(s) === ARMS_ADDON_SKU,
                  );
                return (
                  <li key={addon.addonSku}>
                    <label
                      className={`flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 ${
                        ironwoodLocked ? "opacity-60" : ""
                      }`}
                    >
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={checked}
                        disabled={ironwoodLocked && !checked}
                        data-testid={`layout-preview-addon-${addon.addonSku}`}
                        onChange={() => {
                          let next = checked
                            ? selection.selectedAddonSkus.filter((s) => s !== addon.addonSku)
                            : [...selection.selectedAddonSkus, addon.addonSku];
                          next = withIronwoodArmsLock(next);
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
                        {addon.description ? (
                          <span className="mt-0.5 block text-[10px] text-slate-600">
                            {addon.description}
                          </span>
                        ) : null}
                        {ironwoodLocked ? (
                          <span className="mt-0.5 block text-[10px] text-amber-800">
                            Requires Arms to be selected.
                          </span>
                        ) : null}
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

          {upholstered && product.pillowLabel ? (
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

function BuyBoxExtras(props: {
  product: LayoutPreviewProductDescriptor;
  onQuickEdit?: () => void;
}) {
  const { product } = props;
  return (
    <div className="space-y-3 border-t border-slate-200 pt-3" data-testid="layout-preview-buybox-extras">
      {product.disclaimerHtml ? (
        <div data-testid="layout-preview-disclaimer">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
            Storefront Disclaimer
          </p>
          <div
            className="mt-1 text-xs text-slate-700"
            dangerouslySetInnerHTML={{ __html: product.disclaimerHtml }}
          />
        </div>
      ) : null}
      {product.installPdfUrl ? (
        <a
          href={product.installPdfUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex text-xs font-semibold text-sky-800 underline"
          data-testid="layout-preview-install-pdf"
        >
          Installation PDF
        </a>
      ) : null}
      {product.faqs.length > 0 ? (
        <div data-testid="layout-preview-faqs">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">FAQs</p>
          <ul className="mt-1 space-y-2">
            {product.faqs.map((faq) => (
              <li key={faq.question} className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2">
                <p className="text-xs font-semibold text-slate-900">{faq.question}</p>
                <p className="mt-0.5 text-[11px] text-slate-700">{faq.answer}</p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {props.onQuickEdit ? (
        <button
          type="button"
          onClick={props.onQuickEdit}
          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800"
          data-testid="layout-preview-buybox-quick-edit"
        >
          Quick Edit Details
        </button>
      ) : null}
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
  activeImageUrl: string | null;
  onSelectImage: (url: string) => void;
  onVariationChange?: (sku: string) => void;
  onQuickEdit?: () => void;
}) {
  const [guidedStep, setGuidedStep] = useState(1);
  const [showroomPanel, setShowroomPanel] = useState<ShowroomPanel>("finishes");
  const isMobile = props.viewport === "mobile";
  const frame = isMobile ? "max-w-[390px]" : "max-w-4xl";
  const shellChrome = `mx-auto w-full ${frame} overflow-hidden rounded-2xl border border-slate-300 bg-white p-4 shadow-sm`;

  const titleBlock = (
    <div className="space-y-2">
      <h3
        className={`${isMobile ? "text-lg" : "text-xl"} font-semibold text-slate-900`}
        data-testid="layout-preview-product-title"
      >
        {props.product.title}
      </h3>
      <p className="text-sm text-slate-600">Base {money(props.product.basePriceUsd)}</p>
      {props.product.variations.length > 1 ? (
        <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-600">
          Size / Configuration
          <select
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium normal-case text-slate-900"
            data-testid="layout-preview-variation-select"
            value={props.product.sku}
            onChange={(e) => props.onVariationChange?.(e.target.value)}
          >
            {props.product.variations.map((v) => (
              <option key={v.sku} value={v.sku}>
                {v.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </div>
  );

  const mediaAndStory = (
    <div className="space-y-3">
      <ProductVisuals
        product={props.product}
        activeImageUrl={props.activeImageUrl}
        onSelectImage={props.onSelectImage}
        view3d={props.selection.view3d}
        onToggle3d={(next) =>
          props.setSelection({ ...props.selection, view3d: next })
        }
        compact={isMobile}
      />
      <ProductStoryAndSpecs product={props.product} compact={isMobile} />
    </div>
  );

  if (props.layoutId === "guided") {
    return (
      <div
        className={`${shellChrome} space-y-3`}
        data-testid="layout-preview-shell-guided"
        data-viewport={props.viewport}
        data-mobile-frame={isMobile ? "390" : undefined}
      >
        {titleBlock}
        {mediaAndStory}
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
        {/* Stack on mobile preview regardless of browser viewport breakpoints. */}
        <div className={isMobile ? "space-y-3" : "grid gap-4 md:grid-cols-[1fr_240px]"}>
          {guidedStep === 3 && !props.showDekton ? (
            <section
              className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4"
              data-testid="layout-preview-guided-step3-empty"
            >
              <h4 className="text-sm font-semibold text-slate-900">Dekton Surface</h4>
              <p className="mt-1 text-xs text-slate-600">
                Dekton is not active for this product. Choose an add-on that requires a
                Dekton finish to turn this step on.
              </p>
            </section>
          ) : (
            <OptionBlocks
              product={props.product}
              selection={props.selection}
              setSelection={props.setSelection}
              showDekton={props.showDekton}
              mode="guided-step"
              guidedStep={guidedStep}
            />
          )}
          <aside
            className="rounded-xl border border-slate-200 bg-slate-50 p-3"
            data-testid="layout-preview-your-choices"
          >
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
              Your choices
            </p>
            <ul className="mt-2 space-y-1 text-xs text-slate-800">
              <li>
                Frame:{" "}
                {props.product.frames.find((f) => f.sku === props.selection.frameSku)?.displayName ??
                  "—"}
              </li>
              {surfaceProfileSupportsUpholstery(props.product.surfaceProfile) ? (
                <li>
                  Fabric:{" "}
                  {[...props.product.sunbrella, ...props.product.ultraleather].find(
                    (f) => f.sku === props.selection.fabricSku,
                  )?.displayName ?? "—"}
                </li>
              ) : null}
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
        <BuyBoxExtras product={props.product} onQuickEdit={props.onQuickEdit} />
      </div>
    );
  }

  if (props.layoutId === "showroom") {
    return (
      <div
        className={`${shellChrome} space-y-3`}
        data-testid="layout-preview-shell-showroom"
        data-viewport={props.viewport}
        data-mobile-frame={isMobile ? "390" : undefined}
      >
        <div className={isMobile ? "space-y-4" : "grid gap-4 md:grid-cols-[280px_1fr]"}>
          <aside className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
            {titleBlock}
            <ProductVisuals
              product={props.product}
              activeImageUrl={props.activeImageUrl}
              onSelectImage={props.onSelectImage}
              view3d={props.selection.view3d}
              onToggle3d={(next) =>
                props.setSelection({ ...props.selection, view3d: next })
              }
              compact
            />
            <ProductStoryAndSpecs product={props.product} compact />
            <PriceCartBar
              basePriceUsd={props.product.basePriceUsd}
              runningTotal={props.runningTotal}
              compact
            />
            <DetailsCare items={props.product.detailsCare} />
            <BuyBoxExtras product={props.product} onQuickEdit={props.onQuickEdit} />
          </aside>
          <div className="min-w-0">
            <div className="mb-3 flex flex-wrap gap-2">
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
      className={`${shellChrome} space-y-4`}
      data-testid="layout-preview-shell-stacked"
      data-viewport={props.viewport}
      data-mobile-frame={isMobile ? "390" : undefined}
    >
      {titleBlock}
      {mediaAndStory}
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
      <BuyBoxExtras product={props.product} onQuickEdit={props.onQuickEdit} />
    </div>
  );
}

function ProductPickerDropdown(props: {
  options: LayoutPreviewPickerOption[];
  selectedSku: string;
  selectedTitle: string;
  onSelect: (sku: string) => void;
  loading?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return props.options;
    return props.options.filter(
      (o) =>
        o.title.toLowerCase().includes(q) ||
        o.sku.toLowerCase().includes(q),
    );
  }, [props.options, query]);

  const featured = filtered.filter((o) => o.isFeatured);
  const rest = filtered.filter((o) => !o.isFeatured);

  return (
    <div className="relative min-w-[16rem] flex-1" ref={rootRef} data-testid="layout-preview-product-picker">
      <button
        type="button"
        data-testid="layout-preview-product-picker-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-left text-xs font-semibold text-slate-900"
      >
        <span className="truncate">
          <span className="block text-[10px] font-semibold uppercase tracking-wide text-slate-600">
            Choose a product to preview
          </span>
          {props.selectedTitle}
        </span>
        {props.loading ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5 shrink-0" />
        )}
      </button>
      {open ? (
        <div
          className="absolute z-30 mt-1 w-full min-w-[18rem] rounded-xl border border-slate-300 bg-white p-2 shadow-xl"
          data-testid="layout-preview-product-picker-menu"
        >
          <div className="relative mb-2">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by name or SKU"
              data-testid="layout-preview-product-search"
              className="w-full rounded-lg border border-slate-300 py-1.5 pl-7 pr-2 text-xs text-slate-900"
              autoFocus
            />
          </div>
          <div className="max-h-72 overflow-y-auto" role="listbox">
            {featured.length > 0 ? (
              <div className="mb-2">
                <p className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-600">
                  Favorites
                </p>
                {featured.map((o) => (
                  <button
                    key={`feat-${o.sku}`}
                    type="button"
                    role="option"
                    aria-selected={o.sku === props.selectedSku}
                    data-testid={`layout-preview-product-${o.featuredId ?? o.sku}`}
                    onClick={() => {
                      props.onSelect(o.sku);
                      setOpen(false);
                      setQuery("");
                    }}
                    className={`flex w-full flex-col rounded-lg px-2 py-1.5 text-left text-xs ${
                      o.sku === props.selectedSku
                        ? "bg-slate-900 text-white"
                        : "text-slate-800 hover:bg-slate-100"
                    }`}
                  >
                    <span className="font-semibold">{o.title}</span>
                    <span className={o.sku === props.selectedSku ? "text-slate-300" : "text-slate-500"}>
                      {o.sku}
                    </span>
                  </button>
                ))}
              </div>
            ) : null}
            <div>
              <p className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-600">
                All Master Catalog products
              </p>
              {rest.length === 0 ? (
                <p className="px-2 py-2 text-xs text-slate-600">No products match that search.</p>
              ) : (
                rest.map((o) => (
                  <button
                    key={o.sku}
                    type="button"
                    role="option"
                    aria-selected={o.sku === props.selectedSku}
                    data-testid={`layout-preview-product-${o.sku}`}
                    onClick={() => {
                      props.onSelect(o.sku);
                      setOpen(false);
                      setQuery("");
                    }}
                    className={`flex w-full flex-col rounded-lg px-2 py-1.5 text-left text-xs ${
                      o.sku === props.selectedSku
                        ? "bg-slate-900 text-white"
                        : "text-slate-800 hover:bg-slate-100"
                    }`}
                  >
                    <span className="font-semibold">{o.title}</span>
                    <span className={o.sku === props.selectedSku ? "text-slate-300" : "text-slate-500"}>
                      {o.sku}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

type Props = {
  onToast?: (msg: string) => void;
  listings?: Phase1Listing[];
  canSetLayout?: boolean;
  readOnly?: boolean;
  onOpenProductEdit?: (
    listing: Phase1Listing,
    focus?: "general" | "freight" | "dims" | "media" | "surface" | "title" | "katana" | "addons",
  ) => void;
};

export default function StorefrontLayoutPreview({
  onToast,
  listings,
  canSetLayout = true,
  readOnly = false,
  onOpenProductEdit,
}: Props) {
  const { embedToken } = useEmbedSession();
  const [savedPolicy, setSavedPolicy] = useState<StorefrontLayoutPolicy | null>(null);
  const [guidance, setGuidance] = useState<readonly StorefrontLayoutGuidance[]>([]);
  const [consequenceWarning, setConsequenceWarning] = useState("");
  const [pickerOptions, setPickerOptions] = useState<LayoutPreviewPickerOption[]>([]);
  const [product, setProduct] = useState<LayoutPreviewProductDescriptor | null>(null);
  const [selectedSku, setSelectedSku] = useState("FIN-BRV-CLB-CHA-34X34");
  const [activeImageUrl, setActiveImageUrl] = useState<string | null>(null);
  const [draftLayoutId, setDraftLayoutId] = useState<StorefrontLayoutId>("stacked");
  const [viewport, setViewport] = useState<PreviewViewport>("desktop");
  const [selectionBySku, setSelectionBySku] = useState<Record<string, SelectionState>>({});
  const [loading, setLoading] = useState(true);
  const [productLoading, setProductLoading] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saveConfirmation, setSaveConfirmation] = useState<string | null>(null);
  const syncKey = listingsSyncKey(listings);
  const syncKeyRef = useRef(syncKey);
  syncKeyRef.current = syncKey;
  const lastSyncedSkuRef = useRef<string>("");
  /**
   * Local preview selection must stay independent of the saved policy until Save or Reset.
   * Without this, a late/re-run bundle load (saved = showroom) snaps Option 1/2 back to Option 3.
   */
  const userPickedDraftLayoutRef = useRef(false);

  const applyProduct = useCallback((next: LayoutPreviewProductDescriptor) => {
    setProduct(next);
    setSelectedSku(next.sku);
    setActiveImageUrl(next.heroImageUrl ?? next.galleryImageUrls[0] ?? null);
    setSelectionBySku((prev) => ({
      ...prev,
      [next.sku]: prev[next.sku] ?? defaultSelection(next),
    }));
  }, []);

  const loadProductBySku = useCallback(
    async (sku: string, opts?: { quiet?: boolean }) => {
      if (!opts?.quiet) setProductLoading(true);
      const res = await getStorefrontLayoutPreviewProductAction({ sku, embedToken });
      if (!opts?.quiet) setProductLoading(false);
      if (!res.ok) {
        setError(res.error);
        onToast?.(res.error);
        return null;
      }
      applyProduct(res.product);
      lastSyncedSkuRef.current = `${res.product.sku}::${syncKeyRef.current}`;
      return res.product;
    },
    [applyProduct, embedToken, onToast],
  );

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
      // Never overwrite a layout the operator already clicked in this session.
      if (!userPickedDraftLayoutRef.current) {
        setDraftLayoutId(res.policy.layoutId);
      }
      setGuidance(res.guidance);
      setConsequenceWarning(res.consequenceWarning);
      setPickerOptions(res.pickerOptions);
      const initial =
        res.products.find((p) => p.sku === "FIN-BRV-CLB-CHA-34X34") ?? res.products[0] ?? null;
      if (initial) applyProduct(initial);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [embedToken, applyProduct]);

  // Live refresh after Catalog "Edit Details" saves update the roster.
  useEffect(() => {
    if (loading || !selectedSku) return;
    if (lastSyncedSkuRef.current === `${selectedSku}::${syncKey}`) return;
    lastSyncedSkuRef.current = `${selectedSku}::${syncKey}`;
    void loadProductBySku(selectedSku, { quiet: true });
  }, [syncKey, selectedSku, loading, loadProductBySku]);

  const selection =
    (product ? selectionBySku[product.sku] : undefined) ??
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
    setSelectionBySku((prev) => ({ ...prev, [product.sku]: next }));
  }

  function selectDraftLayout(layoutId: StorefrontLayoutId) {
    userPickedDraftLayoutRef.current = true;
    setDraftLayoutId(layoutId);
  }

  function resetToSaved() {
    if (!savedPolicy) return;
    userPickedDraftLayoutRef.current = false;
    setDraftLayoutId(savedPolicy.layoutId);
    setSaveConfirmation(null);
    onToast?.("Preview reset to the saved storefront layout.");
  }

  function saveLayout() {
    if (readOnly || !canSetLayout) return;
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
        userPickedDraftLayoutRef.current = false;
        setSavedPolicy(res.policy);
        setDraftLayoutId(res.policy.layoutId);
        const label = layoutLabel(res.policy.layoutId, guidance);
        const when = formatWhen(res.policy.updatedAt);
        const notice = `${label} is now the storefront layout · Saved ${when}`;
        setSaveConfirmation(notice);
        setError(null);
        onToast?.(notice);
      });
    });
  }

  function openQuickEdit() {
    if (!product || !onOpenProductEdit) {
      onToast?.("Open Edit Details from the Products list if this preview cannot edit yet.");
      return;
    }
    const hit =
      listings?.find(
        (l) =>
          l.globalSku.trim().toUpperCase() === product.sku ||
          (l.wooSku || "").trim().toUpperCase() === product.sku ||
          (product.listingId != null && l.id === product.listingId),
      ) ?? null;
    if (hit) {
      onOpenProductEdit(hit, "title");
      onToast?.("Opened Edit Details — save there and this preview updates automatically.");
      return;
    }
    if (product.listingId) {
      onOpenProductEdit(
        {
          id: product.listingId,
          globalSku: product.sku,
          wooSku: product.sku,
          productName: product.title,
          storefrontDisplayTitle: product.title,
          imageUrl: product.heroImageUrl,
          galleryImageUrls: product.galleryImageUrls,
          marketingDescription: product.description,
          aluminumMsrpValue: product.basePriceUsd,
          aluminumMsrp: money(product.basePriceUsd),
          msrp: money(product.basePriceUsd),
          msrpValue: product.basePriceUsd,
          assignedAddons: [],
          version: 0,
        } as unknown as Phase1Listing,
        "title",
      );
      onToast?.("Opened Edit Details — save there and this preview updates automatically.");
      return;
    }
    onToast?.(
      "This product is not in the current Products list yet. Open it from Products to edit details.",
    );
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

      {saveConfirmation ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="layout-preview-save-confirmation"
          className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-950"
        >
          {saveConfirmation}
        </div>
      ) : null}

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
              data-selected={selected ? "true" : "false"}
              onClick={() => selectDraftLayout(card.layoutId)}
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
        <ProductPickerDropdown
          options={pickerOptions}
          selectedSku={product.sku}
          selectedTitle={product.title}
          loading={productLoading}
          onSelect={(sku) => {
            void loadProductBySku(sku);
          }}
        />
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
          data-testid="layout-preview-quick-edit"
          onClick={openQuickEdit}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900 hover:bg-slate-50"
        >
          <Pencil className="h-3.5 w-3.5" />
          Quick Edit Details
        </button>
        {!readOnly && canSetLayout ? (
          <button
            type="button"
            data-testid="layout-preview-set-layout"
            disabled={pending}
            onClick={() => setConfirmOpen(true)}
            className="ml-auto rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white disabled:opacity-60"
          >
            Set as storefront layout
          </button>
        ) : null}
      </div>

      <div
        className={
          viewport === "mobile"
            ? "mx-auto w-full max-w-[390px]"
            : "w-full"
        }
        data-testid="layout-preview-frame"
        data-viewport={viewport}
      >
        <PreviewShell
          layoutId={draftLayoutId}
          viewport={viewport}
          product={product}
          selection={selection}
          setSelection={setSelection}
          runningTotal={runningTotal}
          showDekton={showDekton}
          activeImageUrl={activeImageUrl}
          onSelectImage={setActiveImageUrl}
          onVariationChange={(sku) => {
            void loadProductBySku(sku);
          }}
          onQuickEdit={openQuickEdit}
        />
      </div>

      {confirmOpen && !readOnly && canSetLayout ? (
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
