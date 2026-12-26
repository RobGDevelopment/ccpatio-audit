"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { Box, Download, Loader2, Package, ShieldCheck, Truck } from "lucide-react";
import ActionGuideTooltip from "@/components/ui/ActionGuideTooltip";
import { getShippingConsoleStatusAction } from "@/app/embed/admin/master-catalog/actions";
import { HUB_SHIPPING_PLUGIN_VERSION } from "@/server/shipping/hub-shipping-plugin-version";

export type ShippingSimulatorSku = {
  sku: string;
  label: string;
};

type QuoteRate = {
  id: string;
  label: string;
  cost: number;
  taxable: boolean;
  rateSource: string;
  estimatedTransitDays: number | null;
};

type QuoteResponse = {
  ok?: boolean;
  quoteId?: string;
  originZip?: string;
  fedexEnvironment?: "sandbox" | "production";
  palletSummary?: {
    palletCount: number;
    totalWeightLbs: number;
    usedFallbackDims?: boolean;
  };
  integrity?: {
    dimsVerified?: boolean;
    ltlRateVerified?: boolean;
    quoteVerified?: boolean;
    reasons?: string[];
  };
  fallbackReason?: string | null;
  rates?: QuoteRate[];
  error?: string;
};

type ConsoleMethod = {
  id: string;
  label: string;
  costLabel: string;
  taxable: boolean;
  alwaysOn: boolean;
};

/** Static catalog so partner handoff (no embed action) still shows active methods. */
const STATIC_METHOD_CATALOG: ConsoleMethod[] = [
  {
    id: "ccpatio_fedex_ltl_curbside",
    label: "FedEx LTL Curbside Freight (Residential & Liftgate Included)",
    costLabel: "Live FedEx LTL (never silent $0)",
    taxable: true,
    alwaysOn: true,
  },
  {
    id: "ccpatio_willcall_factory_phoenix",
    label: "Will Call — Factory Phoenix, Arizona (85043)",
    costLabel: "$0",
    taxable: false,
    alwaysOn: true,
  },
];

type ProvisionCheckStatus = "ready" | "needs_fix" | "blocked" | "install_in_wp_admin";

type ProvisionCheckRow = {
  id: string;
  label: string;
  status: ProvisionCheckStatus;
  detail: string;
};

type ProvisionResponse = {
  ok?: boolean;
  mode?: string;
  applied?: boolean;
  blockedByWpHttp500?: boolean;
  checks?: ProvisionCheckRow[];
  remediations?: string[];
  errors?: string[];
  error?: string;
  /** Plain-English explanation sent with a refusal (for example the live-push allowlist). */
  message?: string;
  erpLocksIntact?: {
    DOWNSTREAM_MUTATIONS?: string;
    WOO_LEDGER_MODE?: string;
    QBO_LEDGER_MODE?: string;
    CLOVER_LEDGER_MODE?: string;
  };
};

const ZIP_PRESETS = [
  { label: "85254 Scottsdale", postcode: "85254", state: "AZ", city: "Scottsdale" },
  { label: "92075 Solana Beach", postcode: "92075", state: "CA", city: "Solana Beach" },
  { label: "10001 New York", postcode: "10001", state: "NY", city: "New York" },
] as const;

const STATUS_STYLES: Record<ProvisionCheckStatus, string> = {
  ready: "bg-emerald-50 text-emerald-900 border border-emerald-300",
  needs_fix: "bg-amber-50 text-amber-950 border border-amber-300",
  blocked: "bg-rose-50 text-rose-900 border border-rose-300",
  install_in_wp_admin: "bg-amber-50 text-amber-950 border border-amber-300",
};

const STATUS_LABELS: Record<ProvisionCheckStatus, string> = {
  ready: "Green Ready",
  needs_fix: "Amber Needs Auto-Fix",
  blocked: "Red Blocked by WP HTTP 500",
  install_in_wp_admin: "Install in WP Admin",
};

type Harvest3dResponse = {
  ok?: boolean;
  mode?: string;
  scanned?: number;
  matchedFinSkus?: number;
  wouldUpdate?: number;
  updated?: number;
  skippedLocked?: number;
  skippedHubHasValue?: number;
  error?: string;
  errors?: string[];
};

type Props = {
  /** Partner handoff token OR empty when GHL embed cookie/header auth is enough. */
  partnerToken?: string | null;
  /** GHL embed HMAC session token (iframe / CHIPS fallback). */
  embedToken?: string | null;
  skus: ShippingSimulatorSku[];
  /** Where the plugin ZIP is served from. */
  pluginHref: string;
  testIdPrefix?: string;
  /**
   * Show 1-click Hub 3D harvest (GHL Tab 4 admin). Partner portal passes false
   * for read-only / no Hub mutation surface.
   */
  allowHarvest3d?: boolean;
};

export default function ShippingTaxjarConsole({
  partnerToken,
  embedToken,
  skus,
  pluginHref,
  testIdPrefix = "shipping-taxjar",
  allowHarvest3d,
}: Props) {
  const showHarvest3d =
    allowHarvest3d === true ||
    (allowHarvest3d !== false && Boolean(embedToken) && !partnerToken);
  const skuOptions = useMemo(() => {
    if (skus.length > 0) return skus;
    return [{ sku: "FIN-BRV-84-LS", label: "Fallback certified seating SKU" }];
  }, [skus]);
  const [sku, setSku] = useState(skuOptions[0]?.sku ?? "FIN-BRV-84-LS");
  const [qty, setQty] = useState(1);
  const [presetIdx, setPresetIdx] = useState(0);
  const [customZip, setCustomZip] = useState("");
  const [busy, start] = useTransition();
  const [result, setResult] = useState<QuoteResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [jsonOpen, setJsonOpen] = useState(false);
  const [provisionBusy, startProvision] = useTransition();
  const [provision, setProvision] = useState<ProvisionResponse | null>(null);
  const [provisionError, setProvisionError] = useState<string | null>(null);
  const [archiveLegacy, setArchiveLegacy] = useState(false);
  const [harvestBusy, startHarvest] = useTransition();
  const [harvest, setHarvest] = useState<Harvest3dResponse | null>(null);
  const [harvestError, setHarvestError] = useState<string | null>(null);
  const [consoleMethods, setConsoleMethods] =
    useState<ConsoleMethod[]>(STATIC_METHOD_CATALOG);
  const [fedexEnvironment, setFedexEnvironment] = useState<
    "sandbox" | "production" | "unknown"
  >("unknown");
  const [fedexConfigured, setFedexConfigured] = useState<boolean | null>(null);
  const [originZipBadge, setOriginZipBadge] = useState("85043");
  const [solanaEnabled, setSolanaEnabled] = useState(false);

  useEffect(() => {
    if (!sku && skuOptions[0]?.sku) setSku(skuOptions[0].sku);
    if (sku && !skuOptions.some((s) => s.sku === sku) && skuOptions[0]?.sku) {
      setSku(skuOptions[0].sku);
    }
  }, [sku, skuOptions]);

  useEffect(() => {
    if (!embedToken) return;
    let cancelled = false;
    void getShippingConsoleStatusAction(embedToken).then((res) => {
      if (cancelled || !res.ok) return;
      setFedexEnvironment(res.fedexEnvironment);
      setFedexConfigured(res.fedexConfigured);
      setOriginZipBadge(res.originZip);
      setSolanaEnabled(res.allowSolanaBeachPickup);
      setConsoleMethods(res.activeMethods);
    });
    return () => {
      cancelled = true;
    };
  }, [embedToken]);

  const dest = useMemo(() => {
    // Custom ZIP: send postcode only — Hub resolves city/state from ZIP5
    // (avoids empty-string state/city poisoning FedEx place resolution).
    const zip = customZip.replace(/\D/g, "").slice(0, 5);
    if (zip) {
      return { postcode: zip, country: "US", residential: true as const };
    }
    const p = ZIP_PRESETS[presetIdx] ?? ZIP_PRESETS[0]!;
    return {
      postcode: p.postcode,
      state: p.state,
      city: p.city,
      country: "US",
      residential: true as const,
    };
  }, [customZip, presetIdx]);

  function authHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    if (partnerToken) {
      headers["X-CCPatio-Partner-Token"] = partnerToken;
    }
    if (embedToken) {
      headers["x-ccpatio-embed-token"] = embedToken;
    }
    return headers;
  }

  function authQuery(): string {
    const qs = new URLSearchParams();
    if (partnerToken) qs.set("token", partnerToken);
    if (embedToken) qs.set("embedToken", embedToken);
    return qs.toString();
  }

  function simulate() {
    setError(null);
    start(async () => {
      try {
        const q = authQuery();
        const url = q ? `/api/shipping/quote?${q}` : "/api/shipping/quote";
        const res = await fetch(url, {
          method: "POST",
          headers: authHeaders(),
          credentials: "include",
          body: JSON.stringify({
            currency: "USD",
            destination: dest,
            items: [{ sku, quantity: Math.max(1, qty) }],
          }),
        });
        const json = (await res.json()) as QuoteResponse;
        if (!res.ok) {
          setResult(null);
          setError(json.error || `HTTP ${res.status}`);
          return;
        }
        setResult(json);
        if (json.fedexEnvironment === "sandbox" || json.fedexEnvironment === "production") {
          setFedexEnvironment(json.fedexEnvironment);
        }
        if (json.originZip) setOriginZipBadge(json.originZip);
      } catch (e) {
        setResult(null);
        setError(e instanceof Error ? e.message : "Quote request failed");
      }
    });
  }

  function runProvision(mode: "audit" | "apply") {
    setProvisionError(null);
    startProvision(async () => {
      try {
        const q = authQuery();
        const url = q ? `/api/ecommerce/woo-provision?${q}` : "/api/ecommerce/woo-provision";
        const body: Record<string, unknown> = { mode };
        if (mode === "apply") {
          body.confirmLiveStoreProvision = true;
          body.archiveLegacyNonAluminum = archiveLegacy;
        }
        const res = await fetch(url, {
          method: "POST",
          headers: authHeaders(),
          credentials: "include",
          body: JSON.stringify(body),
        });
        const json = (await res.json()) as ProvisionResponse;
        if (res.status === 401) {
          setProvision(null);
          setProvisionError("unauthorized");
          return;
        }
        setProvision(json);
        if (json.ok === false && (json.message || json.error || json.errors?.[0])) {
          setProvisionError(json.message || json.error || json.errors?.[0] || "Provision check failed");
        } else if (json.error && !json.checks) {
          setProvisionError(json.message || json.error);
        }
      } catch (e) {
        setProvision(null);
        setProvisionError(e instanceof Error ? e.message : "Provision request failed");
      }
    });
  }

  function runHarvest3d(mode: "dry_run" | "apply") {
    setHarvestError(null);
    startHarvest(async () => {
      try {
        const q = authQuery();
        const url = q
          ? `/api/ecommerce/woo-harvest-3d?${q}`
          : "/api/ecommerce/woo-harvest-3d";
        const res = await fetch(url, {
          method: "POST",
          headers: authHeaders(),
          credentials: "include",
          body: JSON.stringify({ mode }),
        });
        const json = (await res.json()) as Harvest3dResponse;
        if (res.status === 401) {
          setHarvest(null);
          setHarvestError("unauthorized");
          return;
        }
        setHarvest(json);
        if (json.ok === false) {
          setHarvestError(
            json.error ||
              json.errors?.[0] ||
              "WooCommerce harvest failed — check Connect WooCommerce Store keys.",
          );
        } else if (json.error) {
          setHarvestError(json.error);
        }
      } catch (e) {
        setHarvest(null);
        setHarvestError(e instanceof Error ? e.message : "Harvest request failed");
      }
    });
  }

  return (
    <section
      className="rounded-2xl border border-slate-200 bg-white p-5"
      data-testid={`${testIdPrefix}-panel`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2
            className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-700"
            data-testid={`${testIdPrefix}-heading`}
          >
            <Truck className="h-4 w-4 text-slate-700" />
            Shipping Bridge &amp; TaxJar Checkout Integration
          </h2>
          <p className="mt-1 max-w-2xl text-xs text-slate-700">
            Hub owns FedEx LTL credentials, crate dims, and{" "}
            <code className="text-slate-900">90&quot; × 40&quot; × 45&quot;</code> pallet math.
            TaxJar Professional taxes (Subtotal + Shipping) inside Woo only — do{" "}
            <strong className="font-semibold text-amber-950">NOT</strong> connect QBO inside TaxJar.
          </p>
        </div>
        <ActionGuideTooltip
          stepBadge="Step 1"
          what={`Downloads the pre-configured CC Patio WordPress plugin (.zip v${HUB_SHIPPING_PLUGIN_VERSION} / zero-trust-sync-cart-pf25) with your Hub URL and shipping secret baked in.`}
          when="Before your first sync, or whenever CC Patio releases a new plugin version."
          expected="Your browser downloads ccpatio-hub-shipping.zip ready to upload in WP Admin → Plugins → Add New."
        >
          <a
            href={pluginHref}
            data-testid={`${testIdPrefix}-download-zip`}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800"
          >
            <Download className="h-4 w-4" />
            {`Download ccpatio-hub-shipping.zip (v${HUB_SHIPPING_PLUGIN_VERSION})`}
          </a>
        </ActionGuideTooltip>
      </div>

      <ol
        className="mt-4 list-decimal space-y-1.5 pl-5 text-xs text-slate-700"
        data-testid={`${testIdPrefix}-setup-steps`}
      >
        <li>
          Upload &amp; activate <code className="text-slate-900">{`ccpatio-hub-shipping.zip (v${HUB_SHIPPING_PLUGIN_VERSION} / zero-trust-sync-cart-pf25)`}</code> on WooCommerce;
          confirm Plugins shows Version <code className="text-slate-900">{HUB_SHIPPING_PLUGIN_VERSION}</code>; then run{" "}
          <strong className="font-semibold text-slate-900">WP Admin → WooCommerce → CC Patio Hub Sync → Pull &amp; Sync</strong>{" "}
          (also attaches <code className="text-slate-900">CC Patio Hub Freight</code>, Add-Ons cart pricing, and 32 finishes).
        </li>
        <li>
          Hub URL <code className="text-slate-900">https://hub.ccpatio.com</code> · header{" "}
          <code className="text-slate-900">X-CCPatio-Shipping-Secret</code> (= Hub{" "}
          <code className="text-slate-900">WOO_SHIPPING_QUOTE_SECRET</code>) · endpoint{" "}
          <code className="text-slate-900">POST /api/shipping/quote</code>.
        </li>
        <li>
          TaxJar Professional: ship-from Phoenix factory <code className="text-slate-900">85043</code>;
          nexus AZ Scottsdale + CA Solana Beach. Phoenix Factory Will Call is a tax-exempt shipping line.
          Checkout only offers Phoenix Factory Will Call — Scottsdale and Solana Beach showroom pickups are no longer available.
        </li>
        <li>Do NOT connect QuickBooks Online inside TaxJar — Hub passes exact TaxJar totals to QBO.</li>
        <li>
          After Hub shipping policy or rate-label changes, download a fresh ZIP here and redeploy in WP Admin —
          Hub-config alone does not update the live storefront plugin.
        </li>
      </ol>

      <div
        className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-4"
        data-testid={`${testIdPrefix}-active-methods`}
      >
        <h3
          className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-700"
          data-testid={`${testIdPrefix}-active-methods-heading`}
        >
          <Truck className="h-3.5 w-3.5" />
          Active shipping / pickup methods
        </h3>
        <div
          className="mt-2 flex flex-wrap gap-2 text-[11px]"
          data-testid={`${testIdPrefix}-env-mode`}
        >
          <span className="rounded border border-slate-300 bg-white px-2 py-0.5 text-slate-800">
            FedEx path:{" "}
            <strong className="text-slate-900">
              {fedexEnvironment === "unknown" ? "unknown (simulate to refresh)" : fedexEnvironment}
            </strong>
            {fedexConfigured == null
              ? ""
              : fedexConfigured
                ? " · credentials present"
                : " · credentials missing"}
          </span>
          <span className="rounded border border-slate-300 bg-white px-2 py-0.5 text-slate-800">
            Origin ZIP: <strong className="text-slate-900">{originZipBadge}</strong>
          </span>
          <span className="rounded border border-slate-300 bg-white px-2 py-0.5 text-slate-800">
            Pickup:{" "}
            <strong className="text-slate-900">{`Phoenix Factory Will Call only (v${HUB_SHIPPING_PLUGIN_VERSION})`}</strong>
          </span>
        </div>
        <ul className="mt-3 space-y-1.5" data-testid={`${testIdPrefix}-method-list`}>
          {consoleMethods.map((m) => (
            <li
              key={m.id}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] text-slate-800"
              data-testid={`${testIdPrefix}-method-${m.id}`}
            >
              <span className="font-semibold text-slate-900">{m.label}</span>
              {" · "}
              {m.costLabel}
              {m.taxable ? " · taxable" : " · tax-exempt"}
              {m.alwaysOn ? "" : " · gated"}
            </li>
          ))}
          <li
            className="rounded-lg border border-dashed border-slate-300 bg-white/60 px-2.5 py-1.5 text-[11px] text-slate-600"
            data-testid={`${testIdPrefix}-method-showroom-pickups-retired`}
          >
            Scottsdale / Solana Beach showroom pickups — no longer offered at checkout (Phoenix Factory Will Call only)
            {solanaEnabled ? " · legacy Solana toggle still On (no storefront effect)" : ""}
          </li>
        </ul>
      </div>

      <div
        className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-4"
        data-testid={`${testIdPrefix}-store-readiness`}
      >
        <h3
          className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-700"
          data-testid={`${testIdPrefix}-store-readiness-heading`}
        >
          <ShieldCheck className="h-3.5 w-3.5" />
          WooCommerce Store Readiness &amp; 1-Click Auto-Provision
        </h3>
        <p className="mt-1 text-[11px] text-slate-700">
          Read-only audit first. Auto-configure requires explicit confirmation and never flips
          downstream mutation or ledger mode flags.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <ActionGuideTooltip
            stepBadge="Step 2"
            what="Runs read-only GET checks on WooCommerce units, Phoenix 85043 tax origin, shipping zones, webhooks, global attributes, and SKU collisions."
            when="After pasting Woo REST keys and installing the plugin ZIP, before pushing products."
            expected="Shows a green/amber checklist of every WooCommerce setting without changing anything on your store."
          >
            <button
              type="button"
              data-testid={`${testIdPrefix}-audit-store`}
              onClick={() => runProvision("audit")}
              disabled={provisionBusy}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            >
              {provisionBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              1. Run Store Readiness Audit (Read-Only)
            </button>
          </ActionGuideTooltip>
          <ActionGuideTooltip
            stepBadge="Step 3"
            what="Automatically sets WooCommerce units (lbs/in), Phoenix 85043 tax origin, US shipping zone, order webhooks, and global attributes."
            when="When Step 2 Readiness Audit flags any amber items that need auto-fix."
            expected="Applies safe WooCommerce configuration updates and refreshes the checklist to Green Ready."
          >
            <button
              type="button"
              data-testid={`${testIdPrefix}-apply-store`}
              onClick={() => runProvision("apply")}
              disabled={provisionBusy}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {provisionBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              2. Auto-Configure WooCommerce Store Now
            </button>
          </ActionGuideTooltip>
          <label
            className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg px-2 text-[11px] text-slate-700"
            data-testid={`${testIdPrefix}-archive-legacy`}
          >
            <input
              type="checkbox"
              checked={archiveLegacy}
              onChange={(e) => setArchiveLegacy(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-slate-300 bg-white text-slate-900"
            />
            Set legacy non-aluminum / teak posts to Draft
          </label>
        </div>
        {provisionError ? (
          <p
            className="mt-2 rounded-lg bg-rose-50 px-2 py-1 text-xs text-rose-900"
            data-testid={`${testIdPrefix}-provision-error`}
          >
            {provisionError}
          </p>
        ) : null}
        {provision?.checks?.length ? (
          <ul
            className="mt-3 space-y-1.5"
            data-testid={`${testIdPrefix}-provision-matrix`}
          >
            {provision.checks.map((row) => (
              <li
                key={row.id}
                className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                data-testid={`${testIdPrefix}-check-${row.id}`}
              >
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] font-semibold text-slate-900">{row.label}</p>
                  <p className="text-[10px] text-slate-700">{row.detail}</p>
                </div>
                <span
                  className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-semibold ${STATUS_STYLES[row.status]}`}
                >
                  {STATUS_LABELS[row.status]}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {provision?.erpLocksIntact ? (
          <p
            className="mt-3 text-[10px] text-slate-700"
            data-testid={`${testIdPrefix}-erp-locks-intact`}
            title={`DOWNSTREAM_MUTATIONS=${provision.erpLocksIntact.DOWNSTREAM_MUTATIONS ?? "false"}; WOO_LEDGER_MODE=${provision.erpLocksIntact.WOO_LEDGER_MODE ?? "log"}; QBO_LEDGER_MODE=${provision.erpLocksIntact.QBO_LEDGER_MODE ?? "log"}; CLOVER_LEDGER_MODE=${provision.erpLocksIntact.CLOVER_LEDGER_MODE ?? "log"}`}
          >
            ERP locks intact · Downstream mutations{" "}
            {(provision.erpLocksIntact.DOWNSTREAM_MUTATIONS ?? "false") === "true"
              ? "on"
              : "off"}{" "}
            · Woo ledger {provision.erpLocksIntact.WOO_LEDGER_MODE ?? "log"} · QBO
            ledger {provision.erpLocksIntact.QBO_LEDGER_MODE ?? "log"} · Clover
            ledger {provision.erpLocksIntact.CLOVER_LEDGER_MODE ?? "log"}
          </p>
        ) : null}
      </div>

      {showHarvest3d ? (
        <div
          className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-4"
          data-testid={`${testIdPrefix}-harvest-3d`}
        >
          <h3
            className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-700"
            data-testid={`${testIdPrefix}-harvest-3d-heading`}
          >
            <Box className="h-3.5 w-3.5" />
            Pull Existing Product Photos &amp; 3D (.glb) from WooCommerce
          </h3>
          <p className="mt-1 text-[11px] text-slate-700">
            Pull 3D (.glb) Models from WooCommerce after PrimeView wires .glb on staging, and bring
            existing product photos into Hub Catalog. Only fills empty unlocked Hub fields — never
            overwrites locked or existing Hub media.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <ActionGuideTooltip
              stepBadge="Step 5"
              what="Scans WooCommerce products (read-only) to preview which existing product photos and .glb/.usdz 3D model URLs would fill empty Hub slots."
              when="After PrimeView attaches 3D models or photos on WooCommerce and you want to verify before importing."
              expected="Reports how many FIN-* SKUs matched and would be updated without modifying the Hub database."
            >
              <button
                type="button"
                data-testid={`${testIdPrefix}-harvest-3d-dry`}
                onClick={() => runHarvest3d("dry_run")}
                disabled={harvestBusy}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
              >
                {harvestBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                Preview Harvest (Dry Run)
              </button>
            </ActionGuideTooltip>
            <ActionGuideTooltip
              stepBadge="Step 5"
              what="Imports WooCommerce product photos and .glb/.usdz 3D links into empty, unlocked Hub fields."
              when="After Preview Harvest confirms the matched SKUs look right."
              expected="Saves new media URLs into Hub Catalog while never overwriting locked or existing Hub photos/3D files."
            >
              <button
                type="button"
                data-testid={`${testIdPrefix}-harvest-3d-apply`}
                onClick={() => runHarvest3d("apply")}
                disabled={harvestBusy}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {harvestBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                Pull Photos &amp; 3D (.glb) Links from WooCommerce
              </button>
            </ActionGuideTooltip>
          </div>
          {harvestError ? (
            <p
              className="mt-2 rounded-lg bg-rose-50 px-2 py-1 text-xs text-rose-900"
              data-testid={`${testIdPrefix}-harvest-error`}
            >
              {harvestError}
            </p>
          ) : null}
          {harvest ? (
            <p
              className="mt-2 text-[11px] text-slate-700"
              data-testid={`${testIdPrefix}-harvest-summary`}
            >
              {harvest.mode === "apply" ? "Applied" : "Dry run"} · scanned {harvest.scanned ?? 0} ·
              matched {harvest.matchedFinSkus ?? 0} FIN-* ·{" "}
              {harvest.mode === "apply"
                ? `updated ${harvest.updated ?? 0}`
                : `would update ${harvest.wouldUpdate ?? 0}`}
              {" · "}skipped locked {harvest.skippedLocked ?? 0} · hub-has-value{" "}
              {harvest.skippedHubHasValue ?? 0}
            </p>
          ) : null}
        </div>
      ) : null}

      <div
        className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-4"
        data-testid={`${testIdPrefix}-simulator`}
      >
        <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-700">
          <Package className="h-3.5 w-3.5" />
          Interactive Live Checkout Shipping Quote Tester
        </h3>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="max-w-md flex-1 text-[10px] font-semibold uppercase tracking-wide text-slate-700">
            Certified SKU
            <select
              data-testid={`${testIdPrefix}-sku`}
              value={sku}
              onChange={(e) => setSku(e.target.value)}
              className="mt-0.5 block h-9 w-full max-w-md rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900"
            >
              {skuOptions.map((s) => (
                <option key={s.sku} value={s.sku}>
                  {s.label} · {s.sku}
                </option>
              ))}
            </select>
          </label>
          <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-700">
            Qty
            <input
              data-testid={`${testIdPrefix}-qty`}
              type="number"
              min={1}
              value={qty}
              onChange={(e) => setQty(Math.max(1, Number(e.target.value) || 1))}
              className="mt-0.5 block h-9 w-20 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-center font-mono text-xs text-slate-900 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
            />
          </label>
          <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-700">
            Destination preset
            <select
              data-testid={`${testIdPrefix}-preset`}
              value={presetIdx}
              onChange={(e) => {
                setPresetIdx(Number(e.target.value));
                setCustomZip("");
              }}
              className="mt-0.5 block h-9 w-52 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900"
            >
              {ZIP_PRESETS.map((p, i) => (
                <option key={p.postcode} value={i}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-700">
            Or custom ZIP
            <input
              data-testid={`${testIdPrefix}-zip`}
              value={customZip}
              maxLength={10}
              onChange={(e) => setCustomZip(e.target.value)}
              placeholder="e.g. 90210"
              className="mt-0.5 block h-9 w-28 rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400"
            />
          </label>
        </div>
        <ActionGuideTooltip
          what="Sends a live test cart to Hub's freight palletizer & FedEx LTL engine for the selected SKU, quantity, and destination ZIP."
          when="Whenever you want to verify live shipping rates and Phoenix Factory Will Call before checkout."
          expected="Displays pallet count, weight, FedEx LTL Curbside, and Will Call Factory Phoenix $0 (no showroom pickups)."
          className="mt-3"
        >
          <button
            type="button"
            data-testid={`${testIdPrefix}-simulate`}
            onClick={simulate}
            disabled={busy || !sku}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Simulate Checkout Quote
          </button>
        </ActionGuideTooltip>

        {error ? (
          <p
            className="mt-3 rounded-lg bg-rose-50 px-2 py-1 text-xs text-rose-900"
            data-testid={`${testIdPrefix}-error`}
          >
            {error}
          </p>
        ) : null}

        {!busy && !error && result && (!result.rates || result.rates.length === 0) ? (
          <div
            className="mt-3 rounded-lg border border-dashed border-slate-300 bg-white px-3 py-3 text-xs text-slate-700"
            data-testid={`${testIdPrefix}-rates-empty`}
          >
            <p className="font-semibold text-slate-900">No checkout rates returned</p>
            <p className="mt-1">
              Hub quote parity expects FedEx LTL Curbside plus Phoenix Factory Will Call $0.
              Confirm SKU freight dims, destination ZIP, and that TaxJar stays on Woo only (do not connect QBO inside TaxJar).
            </p>
          </div>
        ) : null}

        {result?.rates && result.rates.length > 0 ? (
          <div className="mt-4 space-y-3" data-testid={`${testIdPrefix}-result`}>
            <div className="flex flex-wrap gap-3 text-xs text-slate-700">
              <span>
                Pallets:{" "}
                <strong className="text-slate-900">{result.palletSummary?.palletCount ?? "—"}</strong>
              </span>
              <span>
                Weight:{" "}
                <strong className="text-slate-900">
                  {result.palletSummary?.totalWeightLbs ?? "—"} lbs
                </strong>
              </span>
              <span>
                Origin: <strong className="text-slate-900">{result.originZip ?? "—"}</strong>
              </span>
              <span>
                FedEx:{" "}
                <strong className="text-slate-900">
                  {result.fedexEnvironment ?? fedexEnvironment}
                </strong>
              </span>
              <span>
                Quote: <code className="text-slate-900">{result.quoteId}</code>
              </span>
              <span
                className="rounded border border-slate-300 bg-white px-2 py-0.5 text-slate-800"
                data-testid={`${testIdPrefix}-taxjar-parity`}
              >
                TaxJar: Woo checkout totals only · Hub → QBO exact amounts
              </span>
              {result.palletSummary?.usedFallbackDims ? (
                <span
                  className="rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-amber-950"
                  data-testid={`${testIdPrefix}-missing-dims-warning`}
                >
                  Missing freight dims — category fallback used. This is NOT a $0 freight quote;
                  fix Build/Crate dims in Catalog before trusting live rates.
                </span>
              ) : null}
              {result.integrity && result.integrity.quoteVerified === false ? (
                <span
                  className="rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-amber-950"
                  data-testid={`${testIdPrefix}-unverified-quote-warning`}
                >
                  UNVERIFIED LTL estimate
                  {result.fallbackReason
                    ? ` — ${result.fallbackReason}`
                    : result.integrity.reasons?.length
                      ? ` — ${result.integrity.reasons.join(", ")}`
                      : ""}
                  . Do not treat as a verified live FedEx rate.
                </span>
              ) : null}
            </div>
            <ul className="space-y-2" data-testid={`${testIdPrefix}-rates`}>
              {result.rates.map((r) => (
                <li
                  key={r.id}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900"
                  data-testid={`${testIdPrefix}-rate-${r.id}`}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-medium">{r.label}</span>
                    <span className="tabular-nums font-semibold text-slate-900">
                      ${Number(r.cost).toFixed(2)}
                      {r.taxable ? " · taxable" : " · tax-exempt"}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-700">
                    source=<code className="text-slate-900">{r.rateSource}</code>
                    {r.estimatedTransitDays != null
                      ? ` · ~${r.estimatedTransitDays} day(s)`
                      : ""}
                  </p>
                </li>
              ))}
            </ul>
            <button
              type="button"
              className="text-[11px] font-semibold text-slate-800 underline underline-offset-2 hover:text-slate-900"
              data-testid={`${testIdPrefix}-toggle-json`}
              onClick={() => setJsonOpen((v) => !v)}
            >
              {jsonOpen ? "Hide" : "Show"} expandable JSON
            </button>
            {jsonOpen ? (
              <pre
                data-testid={`${testIdPrefix}-json`}
                className="max-h-72 overflow-auto rounded-lg border border-slate-200 bg-slate-100 p-3 text-[11px] text-slate-800"
              >
                {JSON.stringify(result, null, 2)}
              </pre>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
