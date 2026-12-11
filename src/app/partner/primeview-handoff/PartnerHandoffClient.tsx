"use client";

/**
 * @deprecated QUARANTINED ORPHAN.
 * The mounted `/partner/primeview-handoff` route renders MasterCatalogClient.
 * Production code must import the layout panel from
 * `./PartnerStorefrontLayoutHandoffPanel`, never this default export.
 */
export { PartnerStorefrontLayoutHandoffPanel } from "./PartnerStorefrontLayoutHandoffPanel";

import { useMemo, useState, useTransition } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Package,
  Palette,
  RefreshCw,
  Search,
  ShoppingBag,
} from "lucide-react";
import FullResImageLightbox from "@/app/embed/admin/master-catalog/ecommerce/FullResImageLightbox";
import { formatFinishRepeatScaleLabel } from "@/lib/finish-physical-scale";
import {
  ECOMMERCE_32_FINISH_COUNT,
  ECOMMERCE_32_FINISHES,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import { HUB_SHIPPING_PLUGIN_VERSION } from "@/server/shipping/hub-shipping-plugin-version";
import {
  PHASE1_PARENT_COUNT,
  PHASE1_PURCHASABLE_SKU_COUNT,
  PHASE1_SIMPLE_COUNT,
  PHASE1_SOW_ITEM_COUNT,
  PHASE1_VARIATION_COUNT,
} from "@/server/ecommerce/phase1-portal";
import type {
  PartnerFinishView,
  PartnerProductView,
  PartnerStorefrontLayoutHandoff,
  PartnerWooProbe,
} from "@/server/ecommerce/primeview-handoff-ssot";
import {
  partnerCopyWooDiagnostic,
  partnerDryRunPayload,
  partnerRetestWooStaging,
} from "./actions";
import ShippingTaxjarConsole from "@/components/shipping/ShippingTaxjarConsole";
import WebsiteFamilyCards from "@/app/embed/admin/master-catalog/ecommerce/WebsiteFamilyCards";

type PartnerTab = "finishes" | "products" | "sync";
type FinishSubFilter =
  | "all_active"
  | "sunbrella"
  | "ultraleather"
  | "dekton"
  | "powder"
  | "addons";
type CatalogShapeFilter =
  | "all"
  | "parents"
  | "variations"
  | "simple"
  | "purchasable"
  | "certified"
  | "needs_attention"
  | "families";
type ReadinessFilter = "none" | "has_media" | "missing_dims";

const LEGACY_PARTNER_TIMESTAMP_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Phoenix",
  dateStyle: "medium",
  timeStyle: "short",
});

type Props = {
  token: string;
  generatedAtUtc: string;
  generatedAtMst: string;
  webhookUrl: string;
  finishes: PartnerFinishView[];
  products: PartnerProductView[];
  finishCount: number;
  parentCount: number;
  variationCount: number;
  simpleCount: number;
  purchasableSkuCount: number;
  miaApprovedCount: number;
  sowItemCount: number;
  miaLatestApprovedAt: string | null;
  powderDedupOk: boolean;
  initialWooProbe: PartnerWooProbe;
  finishesError?: string | null;
  productsError?: string | null;
  storefrontLayout?: PartnerStorefrontLayoutHandoff | null;
};

type Artifact =
  | "finishes-json"
  | "finishes-csv"
  | "products-csv"
  | "products-json"
  | "addons-json"
  | "spec";

function downloadHref(artifact: Artifact, token: string) {
  return `/api/partner/primeview-handoff/download?artifact=${artifact}&token=${encodeURIComponent(token)}`;
}

/** Plain-English storefront layout handoff for Yardi & John (live partner path + legacy client). */
function LegacyPartnerStorefrontLayoutHandoffPanel(props: {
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
        {layout.updatedAt
          ? ` · ${LEGACY_PARTNER_TIMESTAMP_FORMATTER.format(new Date(layout.updatedAt))}`
          : ""}
      </p>
    </section>
  );
}

function chip(active: boolean) {
  return `rounded-full border px-3 py-1.5 text-xs font-semibold transition-all ${
    active
      ? "border-slate-900 bg-slate-900 text-white"
      : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50"
  }`;
}

const STOREFRONT_ADDONS = [
  { title: "Cushion Core/Fill", desc: "Foam density, quick-dry fill, Dacron wrap options." },
  { title: "Accent Pillows", desc: "Lumbar & throw pillow pairings per finish family." },
  { title: "Protective Covers", desc: "All-weather covers matched to product dimensions." },
  { title: "Dekton Tabletop Rules", desc: "Slab size constraints and edge-profile selections." },
  { title: "Umbrella Bases", desc: "Weight & bolt-down base pairings per umbrella SKU." },
] as const;

const FAMILY_GROUPS = [
  {
    key: "sunbrella" as const,
    title: "Sunbrella Fabrics",
    count: 16,
  },
  {
    key: "ultraleather" as const,
    title: "Ultraleather",
    count: 4,
  },
  {
    key: "dekton" as const,
    title: "Dekton Stones",
    count: 6,
  },
  {
    key: "powder" as const,
    title: "Aluminum Frame Powder Coats",
    count: 6,
  },
];

function LegacyPartnerHandoffClient(props: Props) {
  const [tab, setTab] = useState<PartnerTab>("finishes");
  const [finishSubFilter, setFinishSubFilter] = useState<FinishSubFilter>("all_active");
  const [finishQuery, setFinishQuery] = useState("");
  const [catalogShape, setCatalogShape] = useState<CatalogShapeFilter>("all");
  const [readiness, setReadiness] = useState<ReadinessFilter>("none");
  const [productQuery, setProductQuery] = useState("");
  const [collection, setCollection] = useState<string>("all");
  const [lightboxSku, setLightboxSku] = useState<string | null>(null);
  const [drawerSku, setDrawerSku] = useState<string | null>(null);
  const [wooProbe, setWooProbe] = useState<PartnerWooProbe>(props.initialWooProbe);
  const [probing, setProbing] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [syncQuery, setSyncQuery] = useState("");
  const [syncSku, setSyncSku] = useState("");
  const [payloadJson, setPayloadJson] = useState<string | null>(null);
  const [payloadBusy, startPayload] = useTransition();

  const powderCount = props.finishes.filter((f) => f.family === "powder").length;
  const sunbrellaCount = props.finishes.filter((f) => f.family === "sunbrella").length;
  const ultraleatherCount = props.finishes.filter((f) => f.family === "ultraleather").length;
  const dektonCount = props.finishes.filter((f) => f.family === "dekton").length;

  const collections = useMemo(() => {
    const set = new Set(props.products.map((p) => p.collectionLabel).filter(Boolean));
    return ["all", ...[...set].sort()];
  }, [props.products]);

  const filteredFinishes = useMemo(() => {
    const q = finishQuery.trim().toLowerCase();
    return props.finishes.filter((f) => {
      if (finishSubFilter === "addons") return false;
      if (finishSubFilter !== "all_active" && f.family !== finishSubFilter) return false;
      if (!q) return true;
      return (
        f.sku.toLowerCase().includes(q) ||
        f.displayName.toLowerCase().includes(q) ||
        (f.vendorSku ?? "").toLowerCase().includes(q)
      );
    });
  }, [props.finishes, finishSubFilter, finishQuery]);

  const lightboxList = filteredFinishes.length ? filteredFinishes : props.finishes;
  const lightboxAsset = lightboxSku
    ? lightboxList.find((f) => f.sku === lightboxSku) ??
      props.finishes.find((f) => f.sku === lightboxSku) ??
      null
    : null;
  const lightboxIdx = lightboxAsset
    ? lightboxList.findIndex((f) => f.sku === lightboxAsset.sku)
    : -1;

  const filteredProducts = useMemo(() => {
    const q = productQuery.trim().toLowerCase();
    return props.products.filter((p) => {
      if (collection !== "all" && p.collectionLabel !== collection) return false;
      if (catalogShape === "parents" && !p.isParent) return false;
      if (catalogShape === "variations" && !p.isVariation) return false;
      if (catalogShape === "simple" && !p.isSimple) return false;
      if (catalogShape === "purchasable" && !(p.isSimple || p.isVariation || p.isParent))
        return false;
      if (catalogShape === "certified" && !p.miaApproved) return false;
      if (
        catalogShape === "needs_attention" &&
        p.miaApproved &&
        !p.missingFreightDims &&
        p.hasMedia
      ) {
        return false;
      }
      if (readiness === "has_media" && !p.hasMedia) return false;
      if (readiness === "missing_dims" && !p.missingFreightDims) return false;
      if (!q) return true;
      return (
        p.wooSku.toLowerCase().includes(q) ||
        p.globalSku.toLowerCase().includes(q) ||
        p.storefrontTitle.toLowerCase().includes(q) ||
        p.collectionLabel.toLowerCase().includes(q)
      );
    });
  }, [props.products, catalogShape, readiness, productQuery, collection]);

  const drawerProduct = drawerSku
    ? props.products.find((p) => p.wooSku === drawerSku || p.globalSku === drawerSku) ?? null
    : null;

  const missingDimsCount = props.products.filter((p) => p.missingFreightDims).length;

  const syncOptions = useMemo(() => {
    const q = syncQuery.trim().toLowerCase();
    const finishOpts = props.finishes.map((f) => ({
      sku: f.sku,
      label: f.displayName,
      kind: "finish" as const,
    }));
    const productOpts = props.products.map((p) => ({
      sku: p.wooSku,
      label: p.storefrontTitle,
      kind: "product" as const,
    }));
    const all = [...productOpts, ...finishOpts];
    if (!q) return all.slice(0, 40);
    return all
      .filter(
        (o) =>
          o.sku.toLowerCase().includes(q) || o.label.toLowerCase().includes(q),
      )
      .slice(0, 40);
  }, [props.finishes, props.products, syncQuery]);

  function showToast(msg: string) {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2800);
  }

  async function retestStaging() {
    setProbing(true);
    const res = await partnerRetestWooStaging(props.token);
    setProbing(false);
    if (!res.ok) {
      showToast(res.error);
      return;
    }
    setWooProbe(res.probe);
    showToast(res.probe.state === "ok" ? "Staging connection healthy" : res.probe.reason);
  }

  async function copyDiagnostic() {
    const res = await partnerCopyWooDiagnostic(props.token);
    if (!res.ok) {
      showToast(res.error);
      return;
    }
    try {
      await navigator.clipboard.writeText(res.report);
      showToast("CCP-DIAG-WOO diagnostic copied");
    } catch {
      showToast("Clipboard blocked — open console for report");
      console.info(res.report);
    }
  }

  function loadPayload(sku: string) {
    startPayload(async () => {
      const res = await partnerDryRunPayload(props.token, sku);
      if (!res.ok) {
        showToast(res.error);
        return;
      }
      setPayloadJson(JSON.stringify(res.preview, null, 2));
      setSyncSku(sku);
    });
  }

  return (
    <div
      className="min-h-screen bg-slate-100 text-slate-900"
      data-testid="partner-handoff-portal"
      data-force-dynamic="true"
    >
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
        <header className="border-b border-slate-200 pb-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-700">
                CC Patio · Certified E-Commerce Handoff &amp; WooCommerce Spec
              </p>
              <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl">
                CC Patio × PrimeView Certified Storefront Handoff Portal
              </h1>
              <p className="mt-2 max-w-3xl text-sm text-slate-700">
                Read-only live catalog for Yardi &amp; John on{" "}
                <span className="font-mono text-slate-700">
                  {wooProbe.host || "connected WooCommerce store"}
                </span>
                . Aluminum-only · locked product codes · no Hub changes from this page.
              </p>
            </div>
            <div className="flex flex-col items-end gap-2">
              <p className="text-[11px] text-slate-700" data-testid="partner-last-synced">
                Last synced from Hub (UTC):{" "}
                <span className="font-mono text-slate-700">{props.generatedAtUtc}</span>
                <span className="ml-2 text-slate-700">· {props.generatedAtMst} MST</span>
              </p>
              <button
                type="button"
                data-testid="partner-refresh-live"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-slate-400"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Refresh Live Data
              </button>
            </div>
          </div>

          {props.storefrontLayout ? (
            <div className="mt-5">
              <LegacyPartnerStorefrontLayoutHandoffPanel
                storefrontLayout={props.storefrontLayout}
              />
            </div>
          ) : null}

          {/* Staging telemetry banner */}
          <div
            data-testid="partner-staging-banner"
            data-woo-state={wooProbe.state}
            className={`mt-5 flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3 ${
              wooProbe.state === "ok"
                ? "border-emerald-300 bg-emerald-50 border border-emerald-300 text-emerald-900"
                : "border-rose-300 bg-rose-50 border border-rose-300 text-rose-900"
            }`}
          >
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold" data-testid="partner-staging-status">
                {wooProbe.state === "ok"
                  ? `${wooProbe.host || "WooCommerce"}: Connected · Store link healthy — ready for sync`
                  : wooProbe.reason}
              </p>
              <p className="mt-0.5 text-[11px] opacity-80">
                Live probe · HTTP {wooProbe.httpStatus ?? "—"} · {wooProbe.checkedAt}
              </p>
            </div>
            <button
              type="button"
              data-testid="partner-retest-staging"
              disabled={probing}
              onClick={() => void retestStaging()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            >
              {probing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Re-Test Staging Connection
            </button>
            <button
              type="button"
              data-testid="partner-copy-diagnostic"
              onClick={() => void copyDiagnostic()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              <Copy className="h-3.5 w-3.5" />
              Copy Technical Diagnostic Report
            </button>
          </div>

          <p className="mt-3 text-[11px] font-semibold uppercase tracking-wide text-slate-700">
            Storefront Policy: Aluminum-Only · Locked Canonical SKUs
            {props.powderDedupOk ? " · Powder Coats 6/6 deduped" : ""}
          </p>

          {/* KPI strip */}
          <dl className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6" data-testid="partner-kpi-cards">
            <button
              type="button"
              data-testid="partner-kpi-finishes"
              onClick={() => {
                setTab("finishes");
                setFinishSubFilter("all_active");
              }}
              className="rounded-lg bg-white px-3 py-2 text-left ring-1 ring-slate-200 hover:ring-slate-400"
            >
              <dt className="text-[11px] uppercase tracking-wide text-slate-700">
                Certified Finishes
              </dt>
              <dd className="text-lg font-semibold text-slate-900">
                {props.finishCount || ECOMMERCE_32_FINISH_COUNT}
              </dd>
              <dd className="text-[10px] text-slate-700">
                {powderCount}/6 Powder · {sunbrellaCount} Sunbrella · {ultraleatherCount}{" "}
                Ultraleather · {dektonCount} Dekton
              </dd>
            </button>
            {(
              [
                ["Parents", props.parentCount || PHASE1_PARENT_COUNT, "parents"],
                ["Variations", props.variationCount || PHASE1_VARIATION_COUNT, "variations"],
                ["Simple", props.simpleCount || PHASE1_SIMPLE_COUNT, "simple"],
                [
                  "Purchasable Aluminum SKUs",
                  props.purchasableSkuCount || PHASE1_PURCHASABLE_SKU_COUNT,
                  "purchasable",
                ],
              ] as const
            ).map(([label, n, shape]) => (
              <button
                key={label}
                type="button"
                data-testid={`partner-kpi-${shape}`}
                onClick={() => {
                  setTab("products");
                  setCatalogShape(shape);
                  setReadiness("none");
                }}
                className="rounded-lg bg-white px-3 py-2 text-left ring-1 ring-slate-200 hover:ring-slate-400"
              >
                <dt className="text-[11px] uppercase tracking-wide text-slate-700">{label}</dt>
                <dd className="text-lg font-semibold text-slate-900">{n}</dd>
              </button>
            ))}
            <button
              type="button"
              data-testid="partner-kpi-mia"
              onClick={() => {
                setTab("products");
                setCatalogShape("all");
              }}
              className="rounded-lg bg-white px-3 py-2 text-left ring-1 ring-slate-200 hover:ring-slate-400"
            >
              <dt className="text-[11px] uppercase tracking-wide text-slate-700">Mia Approved</dt>
              <dd className="text-lg font-semibold text-emerald-900">
                {props.miaApprovedCount} / {props.sowItemCount || PHASE1_SOW_ITEM_COUNT}
              </dd>
            </button>
          </dl>
        </header>

        {toast ? (
          <p
            className="mt-3 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-800"
            data-testid="partner-toast"
          >
            {toast}
          </p>
        ) : null}

        <nav
          className="sticky top-0 z-20 mt-6 flex flex-wrap gap-2 bg-slate-100/95 py-2 backdrop-blur"
          role="tablist"
          data-testid="partner-pill-tabs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "finishes"}
            data-testid="partner-tab-finishes"
            onClick={() => setTab("finishes")}
            className={chip(tab === "finishes")}
          >
            <span className="inline-flex items-center gap-1.5">
              <Palette className="h-3.5 w-3.5" />
              Certified Finishes, Swatches &amp; Add-Ons ({props.finishCount || 32} Active)
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "products"}
            data-testid="partner-tab-products"
            onClick={() => setTab("products")}
            className={chip(tab === "products")}
          >
            <span className="inline-flex items-center gap-1.5">
              <Package className="h-3.5 w-3.5" />
              Certified Aluminum Products ({props.purchasableSkuCount || 107} SKUs)
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "sync"}
            data-testid="partner-tab-sync"
            onClick={() => setTab("sync")}
            className={chip(tab === "sync")}
          >
            <span className="inline-flex items-center gap-1.5">
              <ShoppingBag className="h-3.5 w-3.5" />
              WooCommerce Sync &amp; Downloads
            </span>
          </button>
        </nav>

        {/* ───── Tab 1: Finishes ───── */}
        {tab === "finishes" ? (
          <div className="mt-6 space-y-5" data-testid="partner-panel-finishes">
            <div className="flex flex-wrap gap-2" data-testid="partner-finish-subfilters">
              {(
                [
                  ["all_active", `All Active (${props.finishes.length})`],
                  ["sunbrella", `Sunbrella (${sunbrellaCount})`],
                  ["ultraleather", `Ultraleather (${ultraleatherCount})`],
                  ["dekton", `Dekton (${dektonCount})`],
                  ["powder", `Powder Coats (${powderCount})`],
                  ["addons", `Storefront Add-Ons (${STOREFRONT_ADDONS.length})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  data-testid={`partner-finish-subfilter-${key}`}
                  onClick={() => setFinishSubFilter(key)}
                  className={chip(finishSubFilter === key)}
                >
                  {label}
                </button>
              ))}
            </div>

            {finishSubFilter !== "addons" ? (
              <div className="relative max-w-md">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-700" />
                <input
                  value={finishQuery}
                  onChange={(e) => setFinishQuery(e.target.value)}
                  placeholder="Search finish SKU or display name…"
                  data-testid="partner-finish-search"
                  className="w-full rounded-xl border border-slate-300 bg-slate-50 py-2 pl-8 pr-3 text-sm text-slate-900 placeholder:text-slate-400"
                />
              </div>
            ) : null}

            {props.finishesError ? (
              <p className="rounded-lg bg-rose-50 border border-rose-300 p-3 text-xs text-rose-900">
                {props.finishesError}
              </p>
            ) : null}

            {finishSubFilter === "addons" ? (
              <section
                className="rounded-2xl border border-slate-200 bg-white p-5"
                data-testid="partner-storefront-addons"
              >
                <h2 className="text-sm font-semibold text-slate-900">Certified Storefront Add-Ons</h2>
                <p className="mt-1 text-xs text-slate-700">
                  Read-only matrix for PrimeView storefront configuration.
                </p>
                <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {STOREFRONT_ADDONS.map((addon) => (
                    <div
                      key={addon.title}
                      className="rounded-xl border border-slate-200 bg-white p-4"
                    >
                      <h3 className="text-xs font-semibold text-slate-900">{addon.title}</h3>
                      <p className="mt-1 text-[11px] text-slate-700">{addon.desc}</p>
                    </div>
                  ))}
                </div>
              </section>
            ) : (
              FAMILY_GROUPS.filter((g) =>
                finishSubFilter === "all_active" ? true : finishSubFilter === g.key,
              ).map((group) => {
                const rows = filteredFinishes.filter((f) => f.family === group.key);
                return (
                  <section
                    key={group.key}
                    className="overflow-hidden rounded-2xl border border-slate-200 bg-white"
                    data-testid={`partner-finish-group-${group.key}`}
                  >
                    <header className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
                      <h2 className="text-sm font-semibold text-slate-900">{group.title}</h2>
                      <span
                        className="text-xs text-slate-700"
                        data-testid={`partner-finish-group-count-${group.key}`}
                      >
                        {rows.length} / {group.count}
                      </span>
                    </header>
                    <div className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                      {rows.map((asset) => (
                        <article
                          key={asset.sku}
                          data-testid={`partner-finish-card-${asset.sku}`}
                          className="rounded-xl border border-slate-200 bg-white p-3"
                        >
                          <button
                            type="button"
                            data-testid={`partner-swatch-${asset.sku}`}
                            onClick={() => setLightboxSku(asset.sku)}
                            className="block w-full overflow-hidden rounded-lg border border-slate-200"
                          >
                            {asset.swatchThumbUrl || asset.texture2kUrl ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={asset.swatchThumbUrl || asset.texture2kUrl || ""}
                                alt={asset.displayName}
                                className="aspect-square w-full object-cover"
                                onError={(e) => {
                                  (e.currentTarget as HTMLImageElement).style.display = "none";
                                }}
                              />
                            ) : (
                              <span
                                className="block aspect-square w-full"
                                style={{ backgroundColor: asset.hexCode ?? "#334155" }}
                              />
                            )}
                          </button>
                          <div className="mt-2 space-y-1">
                            <p className="font-mono text-[11px] font-semibold text-slate-700">
                              {asset.sku}
                            </p>
                            <p className="text-sm font-semibold text-slate-900">{asset.displayName}</p>
                            {asset.factorySkuRef ? (
                              <p className="text-[10px] text-slate-700">
                                Factory/mill ref: {asset.factorySkuRef}
                              </p>
                            ) : null}
                            <button
                              type="button"
                              title={`Copy APF slot ${asset.apfSlotKey}`}
                              onClick={async () => {
                                try {
                                  await navigator.clipboard.writeText(asset.apfSlotKey);
                                  showToast(`Copied ${asset.apfSlotKey}`);
                                } catch {
                                  showToast(asset.apfSlotKey);
                                }
                              }}
                              className="rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-950"
                              data-testid={`partner-apf-${asset.sku}`}
                            >
                              {asset.apfGroup}
                            </button>
                            <p className="text-[10px] text-slate-700">
                              Pattern Repeat:{" "}
                              {asset.patternRepeatWIn != null && asset.patternRepeatHIn != null
                                ? `${asset.patternRepeatWIn}" × ${asset.patternRepeatHIn}"`
                                : "Solid / N/A"}
                              {" · "}
                              Texture Scale: {asset.textureScale}
                            </p>
                            <div className="flex flex-wrap gap-1.5 pt-1">
                              {(asset.textureWidthPx ?? 0) >= 2048 &&
                              (asset.textureHeightPx ?? 0) >= 2048 ? (
                                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-300 px-2 py-0.5 text-[10px] font-medium text-emerald-900">
                                  <CheckCircle2 className="h-3 w-3" /> 2048px Ready
                                </span>
                              ) : asset.qualityStatus === "photoshoot_verified" ? (
                                <span className="rounded-full bg-emerald-50 border border-emerald-300 px-2 py-0.5 text-[10px] font-medium text-emerald-900">
                                  Photoshoot Verified
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-300 px-2 py-0.5 text-[10px] font-medium text-amber-950">
                                  <AlertTriangle className="h-3 w-3" /> Pending Hi-Res
                                </span>
                              )}
                              {asset.texture2kUrl ? (
                                <a
                                  href={asset.texture2kUrl}
                                  download
                                  className="rounded-lg border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-50"
                                >
                                  Download 2048px
                                </a>
                              ) : null}
                              {asset.texture2kUrl || asset.swatchThumbUrl ? (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const url = asset.texture2kUrl || asset.swatchThumbUrl || "";
                                    try {
                                      await navigator.clipboard.writeText(url);
                                      showToast("URL copied");
                                    } catch {
                                      showToast(url);
                                    }
                                  }}
                                  className="rounded-lg border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-50"
                                >
                                  Copy URL
                                </button>
                              ) : null}
                            </div>
                          </div>
                        </article>
                      ))}
                    </div>
                  </section>
                );
              })
            )}
          </div>
        ) : null}

        {/* ───── Tab 2: Products ───── */}
        {tab === "products" ? (
          <div className="mt-6 space-y-4" data-testid="partner-panel-products">
            {props.productsError ? (
              <p className="rounded-lg bg-rose-50 border border-rose-300 p-3 text-xs text-rose-900">
                {props.productsError}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[220px] flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-700" />
                <input
                  value={productQuery}
                  onChange={(e) => setProductQuery(e.target.value)}
                  placeholder="Search Title or FIN-* SKU…"
                  data-testid="partner-product-search"
                  className="w-full rounded-xl border border-slate-300 bg-slate-50 py-2 pl-8 pr-3 text-sm"
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-2" data-testid="partner-product-type-pills">
              {(
                [
                  ["all", "All Products (Default)"],
                  ["certified", "Certified & Complete"],
                  ["needs_attention", "Needs Attention (Amber)"],
                  ["families", "Grouped Website Families"],
                  ["parents", `Parents (${props.parentCount || PHASE1_PARENT_COUNT})`],
                  ["variations", `Variations (${props.variationCount || PHASE1_VARIATION_COUNT})`],
                  ["simple", `Simple (${props.simpleCount || PHASE1_SIMPLE_COUNT})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  data-testid={`partner-product-type-${key}`}
                  onClick={() => setCatalogShape(key)}
                  className={chip(catalogShape === key)}
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                data-testid="partner-readiness-has_media"
                onClick={() =>
                  setReadiness((r) => (r === "has_media" ? "none" : "has_media"))
                }
                className={chip(readiness === "has_media")}
              >
                Has Media / 3D
              </button>
              <button
                type="button"
                data-testid="partner-readiness-missing_dims"
                onClick={() =>
                  setReadiness((r) => (r === "missing_dims" ? "none" : "missing_dims"))
                }
                className={chip(readiness === "missing_dims")}
              >
                Missing Freight Dims ({missingDimsCount})
              </button>
            </div>
            <div className="flex flex-wrap gap-2" data-testid="partner-collection-pills">
              {collections.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setCollection(c)}
                  className={chip(collection === c)}
                >
                  {c === "all" ? "All Collections" : c}
                </button>
              ))}
            </div>

            {catalogShape === "families" ? (
              <WebsiteFamilyCards
                testIdPrefix="partner-family"
                rows={filteredProducts.map((p) => ({
                  id: p.id,
                  globalSku: p.globalSku,
                  wooSku: p.wooSku,
                  productName: p.productName || p.storefrontTitle,
                  storefrontDisplayTitle: p.storefrontTitle,
                  aluminumMsrpValue: null,
                  aluminumMsrp: p.aluminumMsrp ?? p.msrp,
                  hubWeight: p.weightLb,
                  hubLength: p.lengthIn,
                  hubDepth: p.widthIn,
                  hubHeight: p.heightIn,
                  imageUrl: p.imageUrl,
                  model3dGlbUrl: p.model3dGlbUrl,
                  miaApproved: p.miaApproved,
                  collectionLabel: p.collectionLabel,
                }))}
                onOpenChild={(sku) => setDrawerSku(sku)}
              />
            ) : (
            <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
              <table className="min-w-full text-left text-sm" data-testid="partner-products-table">
                <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-700">
                  <tr>
                    <th className="px-3 py-2.5">Hero</th>
                    <th className="px-3 py-2.5">SKU / Title</th>
                    <th className="px-3 py-2.5">Type</th>
                    <th className="px-3 py-2.5">MSRP</th>
                    <th className="px-3 py-2.5">Surface</th>
                    <th className="px-3 py-2.5">Freight</th>
                    <th className="px-3 py-2.5">Media</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredProducts.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-3 py-10 text-center text-slate-700">
                        No products match.
                      </td>
                    </tr>
                  ) : (
                    filteredProducts.map((row) => (
                      <tr
                        key={row.id || row.wooSku}
                        data-testid={`partner-product-row-${row.globalSku}`}
                        className="cursor-pointer border-t border-slate-200 hover:bg-slate-50"
                        onClick={() => setDrawerSku(row.wooSku)}
                      >
                        <td className="px-3 py-2">
                          {row.imageUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={row.imageUrl}
                              alt=""
                              className="h-10 w-10 rounded-md object-cover"
                            />
                          ) : (
                            <span className="grid h-10 w-10 place-items-center rounded-md border border-slate-300 bg-slate-100 text-[10px] text-slate-700">
                              —
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <p className="font-mono text-[11px] text-slate-700">{row.wooSku}</p>
                          <p className="font-semibold text-slate-900">{row.storefrontTitle}</p>
                        </td>
                        <td className="px-3 py-2">
                          <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                            {row.typeBadge}
                          </span>
                        </td>
                        <td className="px-3 py-2 tabular-nums text-slate-900">
                          {row.aluminumMsrp ?? row.msrp}
                        </td>
                        <td className="px-3 py-2 text-xs text-slate-700">{row.surfaceProfile}</td>
                        <td className="px-3 py-2 text-xs text-slate-700">
                          {row.weightLb ? `${row.weightLb} lbs` : "—"}
                          {row.lengthIn || row.widthIn || row.heightIn
                            ? ` · ${row.lengthIn ?? "—"}×${row.widthIn ?? "—"}×${row.heightIn ?? "—"} in`
                            : ""}
                          {row.missingFreightDims ? (
                            <span className="ml-1 text-amber-950">Missing</span>
                          ) : null}
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex flex-wrap gap-1">
                            {row.imageUrl ? (
                              <span className="rounded-full bg-slate-100 border border-slate-300 px-2 py-0.5 text-[10px] font-medium text-slate-800">
                                Photos
                              </span>
                            ) : null}
                            {row.productVideoUrl ? (
                              <span className="rounded-full bg-slate-100 border border-slate-300 px-2 py-0.5 text-[10px] font-medium text-slate-800">
                                MP4 Video
                              </span>
                            ) : null}
                            {row.model3dGlbUrl ? (
                              <span className="rounded-full bg-emerald-50 border border-emerald-300 px-2 py-0.5 text-[10px] font-medium text-emerald-900">
                                3D model ready
                              </span>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            )}
          </div>
        ) : null}

        {/* ───── Tab 3: Sync / Downloads ───── */}
        {tab === "sync" ? (
          <div className="mt-6 space-y-6" data-testid="partner-panel-sync">
            <section className="rounded-2xl border border-slate-200 bg-white p-5">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-700">
                Zero-Code WooCommerce Push
              </h2>
              <p className="mt-1 text-xs text-slate-700">
                Authorized storefront catalog push — Hub stays read-safe (no live order writes from this
                screen). If the store blocks inbound Hub calls, run{" "}
                <strong className="font-semibold text-slate-900">
                  WP Admin → WooCommerce → CC Patio Hub Sync → Pull &amp; Sync
                </strong>{" "}
                from <code className="text-slate-900">{`ccpatio-hub-shipping.zip (v${HUB_SHIPPING_PLUGIN_VERSION})`}</code>.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  data-testid="partner-push-certified-catalog"
                  onClick={async () => {
                    try {
                      type StagingPushJson = {
                        ok?: boolean;
                        error?: string;
                        simulated?: boolean;
                        summary?: {
                          nextCursor?: number | null;
                          totalFamilies?: number;
                          completedFamilies?: number;
                          mutationMode?: string;
                        };
                      };
                      let cursor: number | null = 0;
                      let lastJson: StagingPushJson | null = null;
                      while (cursor != null) {
                        const completed = lastJson?.summary?.completedFamilies ?? 0;
                        const total = lastJson?.summary?.totalFamilies ?? 0;
                        if (total > 0) {
                          showToast(`Pushing certified families ${completed} / ${total}...`);
                        }
                        const res = await fetch(
                          `/api/ecommerce/portal-staging-push?token=${encodeURIComponent(props.token)}`,
                          {
                            method: "POST",
                            headers: {
                              "Content-Type": "application/json",
                              "X-CCPatio-Partner-Token": props.token,
                            },
                            body: JSON.stringify({
                              kind: "certified_catalog",
                              mode: "catalog",
                              confirmLiveCatalogPush: true,
                              overwrite_legacy_media: true,
                              cursor,
                              limit: 8,
                            }),
                          },
                        );
                        const json = (await res.json()) as StagingPushJson;
                        lastJson = json;
                        if (!json.ok) {
                          showToast(json.error || `HTTP ${res.status}`);
                          return;
                        }
                        cursor =
                          typeof json.summary?.nextCursor === "number"
                            ? json.summary.nextCursor
                            : null;
                      }
                      showToast(
                        lastJson?.ok
                          ? `Catalog push ${lastJson.simulated ? "simulated" : "complete"} · ${lastJson.summary?.totalFamilies ?? 0} families`
                          : lastJson?.error || "Push failed",
                      );
                    } catch (e) {
                      showToast(e instanceof Error ? e.message : "Push failed");
                    }
                  }}
                  className="rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  Push Certified Catalog to WooCommerce
                </button>
              </div>
            </section>
            <section className="rounded-2xl border border-slate-200 bg-white p-5">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-700">
                Searchable SKU / Finish Preview
              </h2>
              <div className="relative mt-3 max-w-md">
                <input
                  value={syncQuery || syncSku}
                  onChange={(e) => {
                    setSyncQuery(e.target.value);
                    setSyncSku("");
                  }}
                  placeholder="Search any of 107 SKUs or 32 Finishes…"
                  data-testid="partner-sync-sku-combobox"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900"
                />
                {syncQuery ? (
                  <ul
                    data-testid="partner-sync-sku-list"
                    className="absolute z-30 mt-1 max-h-56 w-full overflow-auto rounded-lg border border-slate-300 bg-white py-1 shadow-xl"
                  >
                    {syncOptions.map((o) => (
                      <li key={`${o.kind}-${o.sku}`}>
                        <button
                          type="button"
                          className="flex w-full flex-col px-3 py-1.5 text-left hover:bg-amber-100"
                          onClick={() => {
                            setSyncSku(o.sku);
                            setSyncQuery("");
                            loadPayload(o.sku);
                          }}
                        >
                          <span className="font-mono text-[11px] text-slate-700">{o.sku}</span>
                          <span className="text-[10px] text-slate-700">
                            {o.kind} · {o.label}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
              {payloadBusy ? (
                <p className="mt-3 flex items-center gap-2 text-xs text-slate-700">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Building dry-run preview…
                </p>
              ) : null}
              {payloadJson ? (
                <pre
                  data-testid="partner-payload-json"
                  className="mt-3 max-h-80 overflow-auto rounded-xl bg-slate-50 p-3 text-[11px] text-slate-700 ring-1 ring-slate-200"
                >
                  {payloadJson}
                </pre>
              ) : (
                <p className="mt-3 text-xs text-slate-700">
                  Select a SKU to preview the live WooCommerce product record Hub would send
                  (finish swatches, video link, and add-on prices).
                </p>
              )}
            </section>

            <ShippingTaxjarConsole
              partnerToken={props.token}
              allowHarvest3d={false}
              testIdPrefix="partner-shipping-taxjar"
              pluginHref={`/api/partner/primeview-handoff/shipping-plugin?token=${encodeURIComponent(props.token)}`}
              skus={(props.products.length
                ? props.products
                : []
              )
                .slice(0, 107)
                .map((p) => ({
                  sku: p.wooSku || p.globalSku,
                  label: p.storefrontTitle || p.productName,
                }))}
            />

            <section className="rounded-2xl border border-slate-200 bg-white p-5">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-700">
                1-Click Certified Exports
              </h2>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <a
                  href={downloadHref("finishes-json", props.token)}
                  data-testid="partner-download-finishes-json"
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-3 text-sm font-semibold text-white hover:bg-slate-800"
                >
                  <Download className="h-4 w-4" />
                  Download 32 Certified Finishes (structured file)
                </a>
                <a
                  href={downloadHref("finishes-csv", props.token)}
                  data-testid="partner-download-finishes-csv"
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Download className="h-4 w-4" />
                  Download 32 Certified Finishes (CSV)
                </a>
                <a
                  href={downloadHref("products-csv", props.token)}
                  data-testid="partner-download-products-csv"
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Download className="h-4 w-4" />
                  Download 107 Certified Aluminum Products (WooCommerce CSV)
                </a>
                <a
                  href={downloadHref("products-json", props.token)}
                  data-testid="partner-download-products-json"
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Download className="h-4 w-4" />
                  Download 107 Certified Aluminum Products (structured file)
                </a>
                <a
                  href={downloadHref("addons-json", props.token)}
                  data-testid="partner-download-addons-json"
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Download className="h-4 w-4" />
                  Download Storefront Add-Ons &amp; Finish Slot Mapping
                </a>
                <a
                  href={downloadHref("spec", props.token)}
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Download className="h-4 w-4" />
                  Download Technical Handoff Spec (.md)
                </a>
              </div>
              <p className="mt-3 text-xs text-slate-700">
                Production webhook:{" "}
                <code className="rounded bg-slate-50 px-1.5 py-0.5 font-mono text-slate-700">
                  {props.webhookUrl}
                </code>
              </p>
              {/* Explicitly no legacy 38-finish download */}
            </section>
          </div>
        ) : null}
      </div>

      {/* Read-only product drawer */}
      {drawerProduct ? (
        <div
          className="fixed inset-0 z-40 flex justify-end bg-slate-900/40"
          data-testid="partner-product-drawer"
          onClick={() => setDrawerSku(null)}
        >
          <aside
            className="h-full w-full max-w-lg overflow-y-auto border-l border-slate-200 bg-white p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-mono text-xs text-slate-700">{drawerProduct.wooSku}</p>
                <h2 className="mt-1 text-lg font-semibold text-slate-900">
                  {drawerProduct.storefrontTitle}
                </h2>
                <p className="mt-1 text-xs text-slate-700">{drawerProduct.typeBadge}</p>
              </div>
              <button
                type="button"
                onClick={() => setDrawerSku(null)}
                className="rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-700"
              >
                Close
              </button>
            </div>
            {drawerProduct.marketingDescription ? (
              <p className="mt-4 text-sm text-slate-700">{drawerProduct.marketingDescription}</p>
            ) : null}
            <dl className="mt-4 grid grid-cols-2 gap-3 text-xs">
              <div>
                <dt className="text-slate-700">Aluminum MSRP</dt>
                <dd className="text-slate-900">
                  {drawerProduct.aluminumMsrp ?? drawerProduct.msrp}
                </dd>
              </div>
              <div>
                <dt className="text-slate-700">Surface Profile</dt>
                <dd className="text-slate-900">{drawerProduct.surfaceProfile}</dd>
              </div>
              <div>
                <dt className="text-slate-700">Freight</dt>
                <dd className="text-slate-900">
                  {drawerProduct.weightLb ?? "—"} lbs · {drawerProduct.lengthIn ?? "—"}×
                  {drawerProduct.widthIn ?? "—"}×{drawerProduct.heightIn ?? "—"} in
                </dd>
              </div>
              <div>
                <dt className="text-slate-700">Mia</dt>
                <dd className="text-slate-900">
                  {drawerProduct.miaApproved ? "Approved" : "Pending"}
                </dd>
              </div>
            </dl>
            {drawerProduct.productVideoUrl ? (
              <video
                className="mt-4 w-full rounded-lg border border-slate-200"
                controls
                src={drawerProduct.productVideoUrl}
                data-testid="partner-product-video"
              />
            ) : null}
            {drawerProduct.model3dGlbUrl ? (
              <a
                href={drawerProduct.model3dGlbUrl}
                className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-amber-950"
                target="_blank"
                rel="noreferrer"
              >
                Download 3D model <ExternalLink className="h-3 w-3" />
              </a>
            ) : null}
            {drawerProduct.imageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={drawerProduct.imageUrl}
                alt=""
                className="mt-4 w-full rounded-lg border border-slate-200 object-cover"
                data-testid="partner-product-hero"
              />
            ) : null}
            <dl className="mt-4 grid grid-cols-2 gap-3 text-xs">
              <div>
                <dt className="text-slate-700">Build Dims</dt>
                <dd className="text-slate-900" data-testid="partner-inspector-build-dims">
                  {(drawerProduct as { overallWidthIn?: number | null }).overallWidthIn ?? "—"}×
                  {(drawerProduct as { overallDepthIn?: number | null }).overallDepthIn ?? "—"}×
                  {(drawerProduct as { overallHeightIn?: number | null }).overallHeightIn ?? "—"} in
                </dd>
              </div>
              <div>
                <dt className="text-slate-700">Katana Variant</dt>
                <dd className="font-mono text-slate-900">
                  {(drawerProduct as { katanaVariantId?: string | null }).katanaVariantId || "—"}
                </dd>
              </div>
            </dl>
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                data-testid="partner-inspect-woo-json"
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                onClick={() => {
                  setTab("sync");
                  loadPayload(drawerProduct.wooSku);
                  setDrawerSku(null);
                }}
              >
                Inspect Woo product preview
              </button>
              <button
                type="button"
                data-testid="partner-sync-this-product"
                className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                onClick={async () => {
                  try {
                    const res = await fetch(
                      `/api/ecommerce/woo-sync?token=${encodeURIComponent(props.token)}`,
                      {
                        method: "POST",
                        headers: {
                          "Content-Type": "application/json",
                          "X-CCPatio-Partner-Token": props.token,
                        },
                        body: JSON.stringify({
                          skus: [drawerProduct.wooSku || drawerProduct.globalSku],
                          confirmLiveCatalogPush: true,
                          overwrite_legacy_media: true,
                          mode: "sku",
                          sku: drawerProduct.wooSku || drawerProduct.globalSku,
                        }),
                      },
                    );
                    const json = (await res.json()) as { ok?: boolean; error?: string; simulated?: boolean };
                    showToast(
                      json.ok
                        ? `Synced ${drawerProduct.globalSku} (${json.simulated ? "simulated" : "live"})`
                        : json.error || `HTTP ${res.status}`,
                    );
                  } catch (e) {
                    showToast(e instanceof Error ? e.message : "Sync failed");
                  }
                }}
              >
                Sync This Product to WooCommerce
              </button>
            </div>
          </aside>
        </div>
      ) : null}

      {lightboxAsset ? (
        <FullResImageLightbox
          open
          onClose={() => setLightboxSku(null)}
          sku={lightboxAsset.sku}
          displayName={lightboxAsset.displayName}
          category={lightboxAsset.finishCategory}
          apfGroup={lightboxAsset.apfGroup}
          sourceProvenance={
            lightboxAsset.sourceType === "studio_photo"
              ? `Studio Photo: ${lightboxAsset.sourceFilename ?? "unknown"}`
              : lightboxAsset.sourceType === "synthetic_fallback"
                ? "Synthetic Fallback"
                : "—"
          }
          repeatScale={formatFinishRepeatScaleLabel({
            sku: lightboxAsset.sku,
            textureScale: lightboxAsset.textureScale,
            patternRepeatWIn: lightboxAsset.patternRepeatWIn,
            patternRepeatHIn: lightboxAsset.patternRepeatHIn,
          })}
          sha256={lightboxAsset.textureSha256}
          thumbUrl={lightboxAsset.swatchThumbUrl}
          fullResUrl={lightboxAsset.texture2kUrl}
          hasPrev={lightboxIdx > 0}
          hasNext={lightboxIdx >= 0 && lightboxIdx < lightboxList.length - 1}
          onPrev={() => {
            if (lightboxIdx > 0) setLightboxSku(lightboxList[lightboxIdx - 1]!.sku);
          }}
          onNext={() => {
            if (lightboxIdx >= 0 && lightboxIdx < lightboxList.length - 1) {
              setLightboxSku(lightboxList[lightboxIdx + 1]!.sku);
            }
          }}
        />
      ) : null}

      {/* Hard assertion surface for tests: roster length constants */}
      <span className="hidden" data-testid="partner-roster-constants">
        finishes={ECOMMERCE_32_FINISH_COUNT};products={PHASE1_PURCHASABLE_SKU_COUNT};mia=
        {PHASE1_SOW_ITEM_COUNT};roster={ECOMMERCE_32_FINISHES.length}
      </span>
    </div>
  );
}

/**
 * @deprecated This client is intentionally quarantined. The live route mounts
 * MasterCatalogClient and EcommerceCertificationPortal instead.
 */
export default function DeprecatedPartnerHandoffClient() {
  return (
    <div
      role="alert"
      data-testid="partner-handoff-client-quarantined"
      className="min-h-screen bg-slate-100 p-8 text-slate-900"
    >
      Deprecated partner client quarantined. Open the mounted PrimeView handoff portal.
    </div>
  );
}
