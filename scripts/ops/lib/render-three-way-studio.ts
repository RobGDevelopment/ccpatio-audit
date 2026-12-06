/**
 * Self-Contained Interactive Visual Approval Studio HTML Generator
 *
 * Outputs `tmp/three-way-harvest/review-studio.html` with embedded JSON so it
 * opens directly via `file:///` offline with zero CORS, localStorage auto-save,
 * click-to-zoom lightbox, parent/family grouping, strictly read-only pricing,
 * 4 dedicated tabs, CSV punch-list export, and 1-click `approved-hub-decisions.json` export.
 */

import type { ScrubDiff } from "./three-way-scrubber";

export type FieldProposal = {
  field:
    | "storefront_display_title"
    | "subheader_text"
    | "marketing_description"
    | "construction_details"
    | "image_url"
    | "gallery_image_urls"
    | "slug"
    | "seo_title"
    | "seo_description"
    | "product_url"
    | "warranty_term_months"
    | "warranty_covers"
    | "collection_label";
  table: "ecommerce_listings" | "finished_goods_catalog";
  currentHub: string | string[] | number | null;
  proposedValue: string | string[] | number | null;
  source: string;
  safeFill: boolean;
  operatorLocked: boolean;
  scrubDiffs: ScrubDiff[];
  note?: string;
};

export type ConflictItem = {
  globalSku: string;
  listingId: string | null;
  familyKey: string;
  familyTitle: string;
  field:
    | "storefront_display_title"
    | "marketing_description"
    | "image_url"
    | "gallery_image_urls"
    | "dimensions";
  hubValue: string | string[] | null;
  stagingValue: string | string[] | null;
  liveValue: string | string[] | null;
  defaultChoice: "hub" | "staging" | "live";
  operatorLocked: boolean;
  scrubDiffs: ScrubDiff[];
  readOnlyPrices: {
    hubAluminumMsrp: number | null;
    hubFgMsrp: number | null;
    hubCost: number | null;
    stagingPrice: number | null;
    livePrice: number | null;
    staleStorefrontPrice: boolean;
  };
};

export type UnlistedSyncedSkuAudit = {
  globalSku: string;
  originalName: string;
  category: string;
  classification: "active_child_variation" | "standalone_uncurated";
  stagingParentId: number | null;
  stagingParentName: string | null;
  stagingParentSlug: string | null;
  stagingVariationId: number | null;
  stagingAttributes: string[];
  recommendedAction: string;
  readinessLocked: boolean;
  failingGates: string[];
  readOnlyMsrp: number | null;
  readOnlyCost: number | null;
};

export type CatalogGateRow = {
  globalSku: string;
  listingId: string | null;
  familyKey: string;
  productName: string;
  cleanTitle: string;
  category: string;
  productOrigin: string | null;
  hasListing: boolean;
  isUnlistedSynced12: boolean;
  unlistedClassification: "active_child_variation" | "standalone_uncurated" | null;
  unlistedParentNote: string | null;
  syncToWoo: boolean;
  launchPhase: string | null;
  katanaVariantId: number | null;
  shipProfileComplete: boolean;
  readinessLocked: boolean;
  failingGates: string[];
  /** Strictly read-only display fields — never exported in decisions JSON. */
  readOnlyAluminumMsrp: number | null;
  readOnlyFgMsrp: number | null;
  readOnlyCost: number | null;
  readOnlyMarginUsd: number | null;
  stagingPrice: number | null;
  livePrice: number | null;
  matchTier: string | null;
  imageUrl: string | null;
  suggestedStage: boolean;
};

export type OrphanRecord = {
  source: "staging" | "live";
  externalId: string | number;
  sku: string | null;
  slug: string | null;
  name: string;
  url: string | null;
  imageUrl: string | null;
  readOnlyPrice: number | null;
  type: string;
  reason: string;
};

export type ContradictionRecord = {
  id: string;
  severity: "critical" | "warning" | "info";
  category:
    | "stale_pu_price_popup"
    | "legacy_steel_claim"
    | "humid_climate_holdover"
    | "stray_sitemap_url"
    | "broken_image"
    | "staging_media_non_200"
    | "hub_copy_typo"
    | "swatch_hover_gap"
    | "stale_storefront_price";
  url: string;
  sku: string | null;
  summary: string;
  evidence: string;
  recommendedFix: string;
};

export type FamilyBackfillGroup = {
  familyKey: string;
  cleanFamilyTitle: string;
  collectionLabel: string;
  skuCount: number;
  globalSkus: string[];
  listingIds: string[];
  heroImageUrl: string | null;
  readOnlyPriceRange: string;
  sharedProposals: FieldProposal[];
  perSkuProposals: Array<{
    globalSku: string;
    listingId: string | null;
    productName: string;
    proposals: FieldProposal[];
  }>;
};

export type MatrixFieldCoverage = {
  number: number;
  label: string;
  hubTarget: string;
  populatedCount: number;
  totalCount: number;
  notes: string;
};

export type ThreeWayHarvestPayload = {
  generatedAt: string;
  mode: {
    playwrightRan: boolean;
    stagingConnected: boolean;
    liveReachable: boolean;
  };
  baselineCounts: {
    skuMappingsTotal: number;
    skuMappingsFinishedGood: number;
    skuMappingsActive: number;
    skuMappingsSyncToWooTrue: number;
    skuMappingsSyncToWooFalse: number;
    finishedGoodsCatalogTotal: number;
    ecommerceListingsLive: number;
    ecommerceListingsPhase1: number;
    ecommerceListingsLater: number;
    catalogShipProfilesTotal: number;
    thirdPartySourcesTotal: number;
    productBomLines: number;
    skuAliasesTotal: number;
    productAssetsTotal: number;
    finishAssetsTotal: number;
    storefrontAddonsActive: number;
    stagingParentsTotal: number;
    stagingVariationsTotal: number;
    stagingWapfCount: number;
    liveSitemapProducts: number;
    liveStoreApiProducts: number;
    livePagesCount: number;
    livePostsCount: number;
    brandReservoirPassages: number;
    unlistedSynced12Count: number;
    katanaUnsyncedStagingCount: number;
    mediaRewritesVerified200: number;
    mediaRewritesFailed: number;
  };
  fieldMatrix22: MatrixFieldCoverage[];
  extraHubColumnsDiscovered: Array<{
    table: string;
    column: string;
    populated: number;
    purpose: string;
  }>;
  tab1Families: FamilyBackfillGroup[];
  tab2Conflicts: ConflictItem[];
  tab3CatalogRows: CatalogGateRow[];
  tab3UnlistedSynced12: UnlistedSyncedSkuAudit[];
  tab3Orphans: OrphanRecord[];
  tab4Contradictions: ContradictionRecord[];
};

function escapeJsonForHtmlScript(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function renderThreeWayStudioHtml(payload: ThreeWayHarvestPayload): string {
  const embeddedJson = escapeJsonForHtmlScript(payload);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>CC Patio — 3-Way Master Catalog Approval Studio</title>
<style>
  :root {
    --bg: #0b1020;
    --panel: #12192e;
    --card: #18213a;
    --border: #2a3659;
    --text: #e6ecff;
    --muted: #98a6cc;
    --accent: #38bdf8;
    --green: #22c55e;
    --amber: #f59e0b;
    --red: #ef4444;
    --purple: #a855f7;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: var(--bg);
    color: var(--text);
    line-height: 1.45;
  }
  header {
    position: sticky;
    top: 0;
    z-index: 40;
    background: rgba(11, 16, 32, 0.96);
    backdrop-filter: blur(8px);
    border-bottom: 1px solid var(--border);
    padding: 14px 20px;
  }
  .top-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  h1 { margin: 0; font-size: 18px; letter-spacing: 0.2px; }
  .subtitle { font-size: 12px; color: var(--muted); margin-top: 2px; }
  .pill-bar { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    padding: 4px 10px;
    border-radius: 999px;
    background: var(--card);
    border: 1px solid var(--border);
    color: var(--text);
  }
  .pill.lock { border-color: rgba(239,68,68,.55); background: rgba(239,68,68,.12); color: #fca5a5; font-weight: 600; }
  .pill.ok { border-color: rgba(34,197,94,.5); background: rgba(34,197,94,.12); color: #86efac; }
  .pill.warn { border-color: rgba(245,158,11,.55); background: rgba(245,158,11,.14); color: #fcd34d; }
  .pill.ro { border-color: rgba(168,85,247,.55); background: rgba(168,85,247,.14); color: #d8b4fe; font-weight: 600; }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  button {
    cursor: pointer;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--card);
    color: var(--text);
    padding: 8px 13px;
    font-size: 13px;
    font-weight: 600;
  }
  button:hover:not(:disabled) { border-color: var(--accent); }
  button.primary { background: #0284c7; border-color: #38bdf8; color: #fff; }
  button.success { background: #15803d; border-color: #22c55e; color: #fff; }
  button.danger { background: #991b1b; border-color: #ef4444; color: #fff; }
  button:disabled { opacity: 0.45; cursor: not-allowed; }
  .tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 12px 20px 0;
    border-bottom: 1px solid var(--border);
    background: var(--panel);
  }
  .tab-btn {
    border: 1px solid transparent;
    border-bottom: none;
    border-radius: 8px 8px 0 0;
    padding: 10px 16px;
    background: transparent;
    color: var(--muted);
    font-size: 13px;
  }
  .tab-btn.active {
    background: var(--bg);
    color: var(--text);
    border-color: var(--border);
  }
  .badge {
    display: inline-block;
    padding: 2px 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 700;
    margin-left: 6px;
    background: var(--card);
    color: var(--accent);
  }
  .badge.red { background: rgba(239,68,68,.2); color: #fca5a5; border: 1px solid rgba(239,68,68,.5); }
  .badge.amber { background: rgba(245,158,11,.2); color: #fcd34d; border: 1px solid rgba(245,158,11,.5); }
  .badge.green { background: rgba(34,197,94,.2); color: #86efac; border: 1px solid rgba(34,197,94,.5); }
  main { padding: 18px 20px 80px; max-width: 1680px; margin: 0 auto; }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 14px;
    padding: 12px;
    border-radius: 10px;
    background: var(--panel);
    border: 1px solid var(--border);
  }
  input[type="text"], input[type="search"], select, textarea {
    background: #0d1428;
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 7px;
    padding: 7px 10px;
    font-size: 13px;
  }
  textarea { width: 100%; min-height: 70px; font-family: inherit; }
  .card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 10px;
    margin-bottom: 14px;
    overflow: hidden;
  }
  .card-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 12px 14px;
    background: var(--card);
    border-bottom: 1px solid var(--border);
  }
  .card-body { padding: 12px 14px; }
  .thumb {
    width: 56px;
    height: 56px;
    object-fit: cover;
    border-radius: 6px;
    border: 1px solid var(--border);
    cursor: zoom-in;
    background: #090d1a;
  }
  .thumb-sm {
    width: 40px;
    height: 40px;
    object-fit: cover;
    border-radius: 5px;
    border: 1px solid var(--border);
    cursor: zoom-in;
  }
  .prop-row {
    display: grid;
    grid-template-columns: 30px 180px 1fr 1fr;
    gap: 10px;
    padding: 10px 0;
    border-bottom: 1px solid rgba(42,54,89,.55);
    align-items: start;
  }
  .prop-row:last-child { border-bottom: none; }
  .diff-amber {
    margin-top: 6px;
    padding: 6px 8px;
    border-radius: 6px;
    background: rgba(245,158,11,.13);
    border: 1px solid rgba(245,158,11,.45);
    font-size: 12px;
    color: #fde68a;
  }
  .conflict-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
    margin-top: 8px;
  }
  .conflict-col {
    background: #0e162b;
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 10px;
    font-size: 12px;
  }
  .conflict-col.selected {
    border-color: var(--accent);
    box-shadow: 0 0 0 1px var(--accent);
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12.5px;
  }
  th, td {
    text-align: left;
    padding: 8px 10px;
    border-bottom: 1px solid rgba(42,54,89,.55);
    vertical-align: top;
  }
  th { background: var(--card); color: var(--muted); font-weight: 700; position: sticky; top: 0; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
  .muted { color: var(--muted); font-size: 12px; }
  .price-ro {
    display: inline-flex;
    gap: 6px;
    flex-wrap: wrap;
    font-size: 11.5px;
    padding: 3px 8px;
    border-radius: 6px;
    background: rgba(168,85,247,.12);
    border: 1px solid rgba(168,85,247,.38);
    color: #e9d5ff;
  }
  .stale-price {
    background: rgba(239,68,68,.16);
    border-color: rgba(239,68,68,.55);
    color: #fecaca;
  }
  details summary { cursor: pointer; font-weight: 600; color: var(--accent); }
  #lightbox {
    display: none;
    position: fixed;
    inset: 0;
    z-index: 90;
    background: rgba(4, 7, 15, 0.9);
    align-items: center;
    justify-content: center;
    flex-direction: column;
    gap: 10px;
    padding: 20px;
  }
  #lightbox.open { display: flex; }
  #lightbox img { max-width: 92vw; max-height: 82vh; border-radius: 10px; border: 1px solid var(--border); }
  .matrix-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
    gap: 8px;
    margin-top: 10px;
  }
  .matrix-cell {
    background: #0e162b;
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 12px;
  }
  .matrix-panel {
    padding: 10px 20px;
    background: var(--panel);
    border-bottom: 1px solid var(--border);
  }
  .hidden { display: none !important; }
  #bootErrorBanner {
    background: #7f1d1d;
    border-bottom: 2px solid #ef4444;
    color: #fef2f2;
    padding: 12px 20px;
    font-size: 13px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    white-space: pre-wrap;
    position: relative;
    z-index: 100;
  }
  @media (max-width: 960px) {
    .prop-row { grid-template-columns: 28px 1fr; }
    .conflict-grid { grid-template-columns: 1fr; }
  }
</style>
</head>
<body>
<div id="bootErrorBanner" class="hidden" role="alert"></div>
<header>
  <div class="top-row">
    <div>
      <h1>CC Patio — 3-Way Master Catalog Approval Studio</h1>
      <div class="subtitle" id="metaSubtitle"></div>
    </div>
    <div class="actions">
      <span class="pill ro">PRICING 100% READ-ONLY (ADMIN-ONLY IN HUB)</span>
      <button class="success" id="btnExportDecisions">Export approved-hub-decisions.json (<span id="approvedCounter">0</span>)</button>
      <button id="btnResetDraft">Reset Local Draft</button>
    </div>
  </div>
  <div class="pill-bar" id="summaryPills"></div>
</header>

<section class="matrix-panel">
  <details id="matrixDetails">
    <summary>22-Field PDP + Hub Control Matrix &amp; Extra Discovered Hub Columns</summary>
    <div class="matrix-grid" id="matrixGrid"></div>
    <div style="margin-top:10px;" id="extraColsWrap"></div>
  </details>
</section>

<nav class="tabs">
  <button class="tab-btn active" data-tab="tab1">Tab 1 · Missing in Hub (Safe Backfill)<span class="badge" id="countTab1">0</span></button>
  <button class="tab-btn" data-tab="tab2">Tab 2 · 3-Way Conflicts (Hub vs Staging vs Live)<span class="badge amber" id="countTab2">0</span></button>
  <button class="tab-btn" data-tab="tab3">Tab 3 · Catalog ON/OFF Gate, 12 Unlisted &amp; Staging<span class="badge red" id="countTab3">0</span></button>
  <button class="tab-btn" data-tab="tab4">Tab 4 · ccpatio.com Contradictions &amp; Punch-List<span class="badge red" id="countTab4">0</span></button>
</nav>

<main>
  <!-- TAB 1 -->
  <section id="tab1">
    <div class="toolbar">
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
        <button class="primary" id="btnApproveAllSafe">Approve All Safe Fills</button>
        <button id="btnClearTab1">Clear Tab 1 Approvals</button>
        <input type="search" id="searchTab1" placeholder="Filter family, SKU, field..." style="min-width:260px;" />
        <label style="font-size:12px;"><input type="checkbox" id="filterScrubOnly" /> Only show Amber Policy-Scrubbed diffs</label>
      </div>
      <div class="muted" id="tab1Stats"></div>
    </div>
    <div id="tab1List"></div>
  </section>

  <!-- TAB 2 -->
  <section id="tab2" class="hidden">
    <div class="toolbar">
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
        <input type="search" id="searchTab2" placeholder="Filter SKU, family, field..." style="min-width:260px;" />
        <select id="filterConflictField">
          <option value="">All Fields</option>
          <option value="storefront_display_title">Clean Title (#4)</option>
          <option value="marketing_description">Marketing Description (#14)</option>
          <option value="image_url">Primary Hero Photo (#2)</option>
          <option value="gallery_image_urls">Gallery Strip (#1)</option>
          <option value="dimensions">Dimensions (ERP Default)</option>
        </select>
        <label style="font-size:12px;"><input type="checkbox" id="filterStalePriceOnly" /> Only Stale Storefront Price Warnings</label>
      </div>
      <div class="muted">Prices are displayed strictly Read-Only. Hub ERP remains the pricing &amp; dimension SSOT.</div>
    </div>
    <div id="tab2List"></div>
  </section>

  <!-- TAB 3 -->
  <section id="tab3" class="hidden">
    <div class="card" id="unlisted12Banner" style="border-color:rgba(245,158,11,.6);"></div>
    <div class="toolbar">
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
        <select id="filterTab3Mode">
          <option value="unlisted12">12 Unlisted sync_to_woo=true SKUs</option>
          <option value="all_listings">Active E-Com Listings</option>
          <option value="katana_staging">Katana Unsynced Staging Candidates</option>
          <option value="locked">LOCKED FOR E-COM SKUs</option>
          <option value="all">All Hub Finished Goods</option>
        </select>
        <input type="search" id="searchTab3" placeholder="Filter SKU, name, category..." style="min-width:260px;" />
        <button class="primary" id="btnStageAllKatana">Stage All Shown Katana Candidates (sync_to_woo=false, later)</button>
      </div>
      <div class="muted" id="tab3Stats"></div>
    </div>
    <div class="card">
      <div style="overflow-x:auto;max-height:620px;">
        <table>
          <thead>
            <tr>
              <th>SKU / Family</th>
              <th>Status / Classification</th>
              <th>E-Com Readiness Gate</th>
              <th>Read-Only Pricing (Hub vs Staging vs Live)</th>
              <th>Stage Listing (later)</th>
              <th>sync_to_woo ON/OFF</th>
            </tr>
          </thead>
          <tbody id="tab3Tbody"></tbody>
        </table>
      </div>
    </div>
    <div class="card">
      <div class="card-head">
        <strong>Storefront Orphans (Unmatched Staging / Live Products)</strong>
        <span class="badge amber" id="orphanCountBadge">0</span>
      </div>
      <div class="card-body" id="orphansWrap" style="overflow-x:auto;max-height:420px;"></div>
    </div>
  </section>

  <!-- TAB 4 -->
  <section id="tab4" class="hidden">
    <div class="toolbar">
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
        <select id="filterTab4Cat">
          <option value="">All Categories</option>
          <option value="stale_pu_price_popup">Stale Elementor .pu-price Popups</option>
          <option value="legacy_steel_claim">Legacy "Steel" Claims</option>
          <option value="humid_climate_holdover">"Humid Climates" Holdovers</option>
          <option value="stray_sitemap_url">Stray -sync / -2 Sitemap URLs</option>
          <option value="broken_image">Broken Images</option>
          <option value="staging_media_non_200">Staging Media Non-200 Rewrites</option>
          <option value="hub_copy_typo">Hub Copy Typos (e.g. 4' Risers)</option>
          <option value="swatch_hover_gap">Swatch / Hover Preview Gaps</option>
          <option value="stale_storefront_price">Stale Storefront Prices</option>
        </select>
        <input type="search" id="searchTab4" placeholder="Search URL, SKU, evidence..." style="min-width:260px;" />
      </div>
      <button class="primary" id="btnExportCsv">Export PrimeView Punch-List CSV</button>
    </div>
    <div class="card">
      <div style="overflow-x:auto;max-height:680px;">
        <table>
          <thead>
            <tr>
              <th>Severity</th>
              <th>Category</th>
              <th>SKU / URL</th>
              <th>Summary &amp; Evidence</th>
              <th>Recommended Fix</th>
            </tr>
          </thead>
          <tbody id="tab4Tbody"></tbody>
        </table>
      </div>
    </div>
  </section>
</main>

<div id="lightbox">
  <img id="lightboxImg" src="" alt="Preview" />
  <div id="lightboxCaption" class="muted"></div>
  <button id="btnCloseLightbox" type="button">Close</button>
</div>

<script id="harvest-data" type="application/json">${embeddedJson}</script>
<script>
${STUDIO_BOOT_GUARD_JS}
</script>
<script>
${STUDIO_CLIENT_JS}
</script>
</body>
</html>`;
}

const STUDIO_BOOT_GUARD_JS = String.raw`(function () {
  function showBootError(label, detail) {
    try {
      var banner = document.getElementById('bootErrorBanner');
      if (!banner) return;
      banner.classList.remove('hidden');
      var existing = banner.textContent ? banner.textContent + '\n' : '';
      banner.textContent = existing + '[Studio Boot Error] ' + label + (detail ? ': ' + detail : '');
    } catch (_) {}
  }
  window.__ccpatioShowBootError = showBootError;
  window.addEventListener('error', function (evt) {
    var msg = evt && evt.message ? evt.message : String(evt || 'Unknown script error');
    var loc = evt && evt.lineno ? ' (line ' + evt.lineno + (evt.colno ? ':' + evt.colno : '') + ')' : '';
    showBootError('Uncaught Error' + loc, msg);
  });
  window.addEventListener('unhandledrejection', function (evt) {
    var reason = evt && evt.reason ? (evt.reason.message || String(evt.reason)) : 'Unhandled promise rejection';
    showBootError('Unhandled Rejection', reason);
  });
})();`;

const STUDIO_CLIENT_JS = String.raw`(function () {
  try {
    const dataEl = document.getElementById('harvest-data');
    if (!dataEl || !dataEl.textContent) {
      throw new Error('Missing embedded #harvest-data JSON payload.');
    }
    const DATA = JSON.parse(dataEl.textContent);
    const STORAGE_KEY = 'ccpatio_three_way_studio_v1_' + String(DATA.generatedAt || '').slice(0, 10);

    // file:/// localStorage guard with in-memory fallback
    const memoryFallback = new Map();
    const safeStorage = {
      getItem: function (key) {
        try {
          if (typeof window !== 'undefined' && window.localStorage) {
            return window.localStorage.getItem(key);
          }
        } catch (_) {}
        return memoryFallback.has(key) ? memoryFallback.get(key) : null;
      },
      setItem: function (key, val) {
        memoryFallback.set(key, String(val));
        try {
          if (typeof window !== 'undefined' && window.localStorage) {
            window.localStorage.setItem(key, String(val));
          }
        } catch (_) {}
      },
      removeItem: function (key) {
        memoryFallback.delete(key);
        try {
          if (typeof window !== 'undefined' && window.localStorage) {
            window.localStorage.removeItem(key);
          }
        } catch (_) {}
      },
    };

    const FORBIDDEN_PRICE_KEYS = new Set([
      'msrp', 'cost', 'aluminum_msrp', 'steel_msrp', 'sale_price', 'base_cost',
      'wholesale_cost', 'price', 'regular_price', 'price_delta'
    ]);

    function defaultState() {
      return {
        // key: sku::field -> { approved: boolean, customValue?: any, table: string }
        tab1: {},
        // key: sku::field -> { choice: 'hub'|'staging'|'live'|'custom', customValue?: string }
        tab2: {},
        // key: globalSku -> { syncToWoo?: boolean, launchPhase?: string, stageListing?: boolean }
        tab3: {},
      };
    }

    function loadState() {
      try {
        const raw = safeStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          return { tab1: parsed.tab1 || {}, tab2: parsed.tab2 || {}, tab3: parsed.tab3 || {} };
        }
      } catch (_) {}
      return defaultState();
    }

    let state = loadState();

    function saveState() {
      try {
        safeStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch (_) {}
      updateApprovedCounter();
    }

    function esc(s) {
      return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function fmtMoney(v) {
      if (v == null || !isFinite(Number(v))) return '—';
      return '$' + Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function openZoom(url, caption) {
      if (!url) return;
      document.getElementById('lightboxImg').src = url;
      document.getElementById('lightboxCaption').textContent = caption || url;
      document.getElementById('lightbox').classList.add('open');
    }
    window.openZoom = openZoom;

    function closeZoom() {
      document.getElementById('lightbox').classList.remove('open');
    }

    document.getElementById('btnCloseLightbox').addEventListener('click', closeZoom);
    document.getElementById('lightbox').addEventListener('click', function (evt) {
      if (evt.target === document.getElementById('lightbox')) closeZoom();
    });
    document.addEventListener('keydown', function (evt) {
      if (evt.key === 'Escape') closeZoom();
    });
    document.addEventListener('click', function (evt) {
      const target = evt.target && evt.target.closest ? evt.target.closest('[data-zoom-url]') : null;
      if (!target) return;
      openZoom(target.getAttribute('data-zoom-url'), target.getAttribute('data-zoom-caption') || '');
    });

    // Header & Summary
    const b = DATA.baselineCounts || {};
    const mode = DATA.mode || {};
    document.getElementById('metaSubtitle').textContent =
      'Generated ' + (DATA.generatedAt || 'unknown') +
      ' · Playwright: ' + (mode.playwrightRan ? 'LIVE SWEEP' : 'SKIPPED') +
      ' · Staging Woo: ' + (mode.stagingConnected ? 'CONNECTED' : 'UNREACHABLE') +
      ' · Live ccpatio.com: ' + (mode.liveReachable ? 'CONNECTED' : 'UNREACHABLE');

    const pills = [
      ['Hub Listings', (b.ecommerceListingsLive || 0) + ' (' + (b.ecommerceListingsPhase1 || 0) + ' phase_1 / ' + (b.ecommerceListingsLater || 0) + ' later)', 'ok'],
      ['Hub FG Catalog', (b.finishedGoodsCatalogTotal || 0) + ' total · ' + (b.skuMappingsSyncToWooTrue || 0) + ' sync_to_woo=true', ''],
      ['12 Unlisted Synced', (b.unlistedSynced12Count || 0) + ' audited', (b.unlistedSynced12Count || 0) > 0 ? 'warn' : 'ok'],
      ['Katana Staging Pool', (b.katanaUnsyncedStagingCount || 0) + ' FGs without listing', ''],
      ['Woo Staging', (b.stagingParentsTotal || 0) + ' parents + ' + (b.stagingVariationsTotal || 0) + ' vars (' + (b.stagingWapfCount || 0) + ' WAPF)', ''],
      ['Live ccpatio.com', (b.liveSitemapProducts || 0) + ' sitemap / ' + (b.liveStoreApiProducts || 0) + ' Store API · ' + (b.livePagesCount || 0) + ' pages · ' + (b.livePostsCount || 0) + ' posts', ''],
      ['Media 200 Upgrades', (b.mediaRewritesVerified200 || 0) + ' verified / ' + (b.mediaRewritesFailed || 0) + ' failed', (b.mediaRewritesFailed || 0) > 0 ? 'warn' : 'ok'],
      ['Brand Reservoir', (b.brandReservoirPassages || 0) + ' policy-scrubbed passages', 'ok'],
    ];
    document.getElementById('summaryPills').innerHTML = pills
      .map(function (item) {
        return '<span class="pill ' + item[2] + '"><strong>' + esc(item[0]) + ':</strong> ' + esc(item[1]) + '</span>';
      })
      .join('');

    document.getElementById('matrixGrid').innerHTML = (DATA.fieldMatrix22 || []).map(function (m) {
      return '<div class="matrix-cell"><strong>#' + m.number + ' ' + esc(m.label) + '</strong>' +
        '<div class="mono muted">' + esc(m.hubTarget) + '</div>' +
        '<div style="margin-top:4px;"><span class="badge green">' + m.populatedCount + ' / ' + m.totalCount + '</span> ' +
        '<span class="muted">' + esc(m.notes) + '</span></div></div>';
    }).join('');

    document.getElementById('extraColsWrap').innerHTML =
      '<div class="muted" style="margin-bottom:4px;"><strong>Additional Discovered Hub Columns (' + (DATA.extraHubColumnsDiscovered || []).length + '):</strong></div>' +
      '<div style="display:flex;flex-wrap:wrap;gap:6px;">' +
      (DATA.extraHubColumnsDiscovered || []).map(function (c) {
        return '<span class="pill"><span class="mono">' + esc(c.table + '.' + c.column) + '</span> (' + c.populated + ')</span>';
      }).join('') + '</div>';

    // Tab switching
    document.querySelectorAll('.tab-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        document.querySelectorAll('.tab-btn').forEach(function (x) { x.classList.remove('active'); });
        btn.classList.add('active');
        const target = btn.dataset.tab;
        ['tab1', 'tab2', 'tab3', 'tab4'].forEach(function (id) {
          document.getElementById(id).classList.toggle('hidden', id !== target);
        });
      });
    });

    // TAB 1 RENDER
    function renderValPreview(field, val) {
      if (val == null || val === '' || (Array.isArray(val) && val.length === 0)) {
        return '<span class="muted">(blank)</span>';
      }
      if (field === 'image_url' && typeof val === 'string') {
        return '<div style="display:flex;gap:8px;align-items:center;">' +
          '<img class="thumb-sm" src="' + esc(val) + '" data-zoom-url="' + esc(val) + '" data-zoom-caption="Hero Image" />' +
          '<span class="mono" style="word-break:break-all;">' + esc(val) + '</span></div>';
      }
      if (field === 'gallery_image_urls' && Array.isArray(val)) {
        return '<div style="display:flex;gap:5px;flex-wrap:wrap;">' +
          val.slice(0, 8).map(function (u, idx) {
            return '<img class="thumb-sm" src="' + esc(u) + '" data-zoom-url="' + esc(u) + '" data-zoom-caption="Gallery #' + (idx + 1) + '" />';
          }).join('') +
          (val.length > 8 ? '<span class="pill">+' + (val.length - 8) + ' more</span>' : '') +
          '</div>';
      }
      return '<div style="white-space:pre-wrap;font-size:12.5px;">' + esc(String(val)) + '</div>';
    }

    function renderTab1() {
      const q = (document.getElementById('searchTab1').value || '').toLowerCase();
      const scrubOnly = document.getElementById('filterScrubOnly').checked;
      let totalProposals = 0;
      const html = [];

      for (const fam of DATA.tab1Families || []) {
        const famMatchesQuery = !q ||
          String(fam.cleanFamilyTitle || '').toLowerCase().includes(q) ||
          (fam.globalSkus || []).some(function (s) { return String(s).toLowerCase().includes(q); }) ||
          (fam.sharedProposals || []).some(function (p) { return String(p.field).toLowerCase().includes(q); });
        if (!famMatchesQuery) continue;

        const shared = (fam.sharedProposals || []).filter(function (p) {
          return !scrubOnly || (p.scrubDiffs && p.scrubDiffs.length > 0);
        });
        const perSku = (fam.perSkuProposals || [])
          .map(function (s) {
            return {
              ...s,
              proposals: (s.proposals || []).filter(function (p) {
                return !scrubOnly || (p.scrubDiffs && p.scrubDiffs.length > 0);
              }),
            };
          })
          .filter(function (s) { return s.proposals.length > 0; });
        if (shared.length === 0 && perSku.length === 0) continue;

        totalProposals += shared.length + perSku.reduce(function (a, s) { return a + s.proposals.length; }, 0);

        const sharedRows = shared.map(function (p) {
          const key = 'FAM::' + fam.familyKey + '::' + p.field;
          const st = state.tab1[key] || { approved: false };
          const diffHtml = (p.scrubDiffs || []).length
            ? '<div class="diff-amber"><strong>Policy Scrubber Diffs:</strong> ' +
              p.scrubDiffs.map(function (d) {
                return '[' + esc(d.rule) + '] <s>' + esc(d.original) + '</s> → <strong>' + esc(d.replacement || '(removed)') + '</strong>';
              }).join(' · ') +
              '</div>'
            : '';
          return '<div class="prop-row">' +
            '<input type="checkbox" data-t1-key="' + esc(key) + '" data-t1-scope="family" data-fam="' + esc(fam.familyKey) + '" data-field="' + esc(p.field) + '" ' + (st.approved ? 'checked' : '') + ' />' +
            '<div><strong class="mono">' + esc(p.field) + '</strong>' +
              '<div class="muted">' + esc(p.source) + '</div>' +
              (p.operatorLocked ? '<span class="badge red">operator_locked</span>' : (p.safeFill ? '<span class="badge green">safe fill</span>' : '<span class="badge amber">upgrade</span>')) +
            '</div>' +
            '<div><div class="muted">Current Hub</div>' + renderValPreview(p.field, p.currentHub) + '</div>' +
            '<div><div class="muted">Proposed Backfill (applies to ' + fam.skuCount + ' SKU(s))</div>' +
              renderValPreview(p.field, st.customValue !== undefined ? st.customValue : p.proposedValue) +
              diffHtml +
            '</div>' +
          '</div>';
        }).join('');

        const skuOverrideHtml = perSku.length ? '<details style="margin-top:8px;"><summary>Per-SKU Proposals (' + perSku.length + ' SKUs)</summary>' +
          perSku.map(function (sk) {
            return '<div style="margin-top:8px;padding:8px;background:#0e162b;border:1px solid var(--border);border-radius:8px;">' +
              '<div class="mono"><strong>' + esc(sk.globalSku) + '</strong> · ' + esc(sk.productName) + '</div>' +
              sk.proposals.map(function (p) {
                const key = 'SKU::' + sk.globalSku + '::' + p.field;
                const st = state.tab1[key] || { approved: false };
                return '<div class="prop-row">' +
                  '<input type="checkbox" data-t1-key="' + esc(key) + '" data-t1-scope="sku" data-sku="' + esc(sk.globalSku) + '" data-field="' + esc(p.field) + '" ' + (st.approved ? 'checked' : '') + ' />' +
                  '<div><strong class="mono">' + esc(p.field) + '</strong><div class="muted">' + esc(p.source) + '</div></div>' +
                  '<div>' + renderValPreview(p.field, p.currentHub) + '</div>' +
                  '<div>' + renderValPreview(p.field, p.proposedValue) + '</div>' +
                '</div>';
              }).join('') +
              '</div>';
          }).join('') + '</details>' : '';

        html.push(
          '<div class="card">' +
            '<div class="card-head">' +
              '<div style="display:flex;gap:10px;align-items:center;">' +
                (fam.heroImageUrl ? '<img class="thumb" src="' + esc(fam.heroImageUrl) + '" data-zoom-url="' + esc(fam.heroImageUrl) + '" data-zoom-caption="' + esc(fam.cleanFamilyTitle) + '" />' : '') +
                '<div>' +
                  '<div><strong>' + esc(fam.cleanFamilyTitle) + '</strong> <span class="badge">' + esc(fam.collectionLabel) + '</span> <span class="badge green">' + fam.skuCount + ' SKU(s)</span></div>' +
                  '<div class="mono muted">' + esc((fam.globalSkus || []).slice(0, 6).join(', ')) + ((fam.globalSkus || []).length > 6 ? ' +' + (fam.globalSkus.length - 6) + ' more' : '') + '</div>' +
                '</div>' +
              '</div>' +
              '<span class="price-ro">Read-Only Hub Price: ' + esc(fam.readOnlyPriceRange) + '</span>' +
            '</div>' +
            '<div class="card-body">' + sharedRows + skuOverrideHtml + '</div>' +
          '</div>'
        );
      }

      document.getElementById('countTab1').textContent = String((DATA.tab1Families || []).length);
      document.getElementById('tab1Stats').textContent = totalProposals + ' field proposals shown across ' + html.length + ' families';
      document.getElementById('tab1List').innerHTML = html.length ? html.join('') : '<div class="card"><div class="card-body muted">No matching proposals.</div></div>';

      document.querySelectorAll('[data-t1-key]').forEach(function (cb) {
        cb.addEventListener('change', function (e) {
          const key = e.target.dataset.t1Key;
          state.tab1[key] = { ...(state.tab1[key] || {}), approved: e.target.checked };
          saveState();
        });
      });
    }

    document.getElementById('btnApproveAllSafe').addEventListener('click', function () {
      for (const fam of DATA.tab1Families || []) {
        for (const p of fam.sharedProposals || []) {
          if (p.safeFill && !p.operatorLocked) {
            state.tab1['FAM::' + fam.familyKey + '::' + p.field] = { approved: true };
          }
        }
        for (const sk of fam.perSkuProposals || []) {
          for (const p of sk.proposals || []) {
            if (p.safeFill && !p.operatorLocked) {
              state.tab1['SKU::' + sk.globalSku + '::' + p.field] = { approved: true };
            }
          }
        }
      }
      saveState();
      renderTab1();
    });

    document.getElementById('btnClearTab1').addEventListener('click', function () {
      state.tab1 = {};
      saveState();
      renderTab1();
    });

    // TAB 2 RENDER
    function renderTab2() {
      const q = (document.getElementById('searchTab2').value || '').toLowerCase();
      const fieldFilter = document.getElementById('filterConflictField').value;
      const staleOnly = document.getElementById('filterStalePriceOnly').checked;

      const items = (DATA.tab2Conflicts || []).filter(function (c) {
        if (fieldFilter && c.field !== fieldFilter) return false;
        if (staleOnly && !(c.readOnlyPrices && c.readOnlyPrices.staleStorefrontPrice)) return false;
        if (!q) return true;
        return String(c.globalSku || '').toLowerCase().includes(q) ||
          String(c.familyTitle || '').toLowerCase().includes(q) ||
          String(c.field || '').toLowerCase().includes(q);
      });

      document.getElementById('countTab2').textContent = String((DATA.tab2Conflicts || []).length);

      document.getElementById('tab2List').innerHTML = items.slice(0, 150).map(function (c) {
        const key = c.globalSku + '::' + c.field;
        const st = state.tab2[key] || { choice: c.defaultChoice };
        const rp = c.readOnlyPrices || {};
        const priceBadge =
          '<span class="price-ro ' + (rp.staleStorefrontPrice ? 'stale-price' : '') + '">' +
          'RO Prices · Hub Alu: ' + fmtMoney(rp.hubAluminumMsrp) +
          ' · FG MSRP: ' + fmtMoney(rp.hubFgMsrp) +
          ' · Staging: ' + fmtMoney(rp.stagingPrice) +
          ' · Live: ' + fmtMoney(rp.livePrice) +
          (rp.staleStorefrontPrice ? ' [STALE STOREFRONT — HUB OVERWRITES]' : '') +
          '</span>';

        const cols = [
          ['hub', 'Hub Postgres (SSOT)', c.hubValue],
          ['staging', 'Woo Staging (ccpatiodev2)', c.stagingValue],
          ['live', 'Live www.ccpatio.com', c.liveValue],
        ];

        return '<div class="card">' +
          '<div class="card-head">' +
            '<div><strong class="mono">' + esc(c.globalSku) + '</strong> · ' + esc(c.familyTitle) +
              ' <span class="badge amber">' + esc(c.field) + '</span>' +
              (c.operatorLocked ? ' <span class="badge red">operator_locked</span>' : '') +
            '</div>' +
            priceBadge +
          '</div>' +
          '<div class="card-body">' +
            '<div class="conflict-grid">' +
              cols.map(function (col) {
                const id = col[0], label = col[1], val = col[2];
                return '<label class="conflict-col ' + (st.choice === id ? 'selected' : '') + '">' +
                  '<input type="radio" name="c_' + esc(key) + '" value="' + id + '" data-t2-key="' + esc(key) + '" ' + (st.choice === id ? 'checked' : '') + ' /> ' +
                  '<strong>' + label + '</strong>' +
                  '<div style="margin-top:6px;">' + renderValPreview(c.field, val) + '</div>' +
                '</label>';
              }).join('') +
            '</div>' +
            '<div style="margin-top:8px;">' +
              '<label style="font-size:12px;"><input type="radio" name="c_' + esc(key) + '" value="custom" data-t2-key="' + esc(key) + '" ' + (st.choice === 'custom' ? 'checked' : '') + ' /> Custom Override (non-price):</label>' +
              '<textarea data-t2-custom="' + esc(key) + '" placeholder="Optional custom value (scrubbed before apply)...">' + esc(st.customValue || '') + '</textarea>' +
            '</div>' +
          '</div>' +
        '</div>';
      }).join('') || '<div class="card"><div class="card-body muted">No matching conflicts.</div></div>';

      document.querySelectorAll('[data-t2-key]').forEach(function (r) {
        r.addEventListener('change', function (e) {
          const key = e.target.dataset.t2Key;
          state.tab2[key] = { ...(state.tab2[key] || {}), choice: e.target.value };
          saveState();
          renderTab2();
        });
      });
      document.querySelectorAll('[data-t2-custom]').forEach(function (ta) {
        ta.addEventListener('input', function (e) {
          const key = e.target.dataset.t2Custom;
          state.tab2[key] = { ...(state.tab2[key] || {}), choice: 'custom', customValue: e.target.value };
          saveState();
        });
      });
    }

    // TAB 3 RENDER
    function renderUnlisted12Banner() {
      const items = DATA.tab3UnlistedSynced12 || [];
      const childCount = items.filter(function (x) { return x.classification === 'active_child_variation'; }).length;
      const standaloneCount = items.filter(function (x) { return x.classification === 'standalone_uncurated'; }).length;
      document.getElementById('unlisted12Banner').innerHTML =
        '<div class="card-head">' +
          '<div><strong>Explicit Audit: ' + items.length + ' Unlisted sync_to_woo = true SKUs (missing ecommerce_listings)</strong></div>' +
          '<div><span class="badge amber">' + childCount + ' Active Child Size/Facing Variations</span> <span class="badge red">' + standaloneCount + ' Standalone Uncurated</span></div>' +
        '</div>' +
        '<div class="card-body">' +
          '<div class="muted" style="margin-bottom:8px;">Child variations of live Woo variable parents are flagged in AMBER so we NEVER accidentally drop a size from an active parent\'s Select Size dropdown without explicit owner sign-off.</div>' +
          '<table><thead><tr><th>SKU</th><th>Name</th><th>Classification</th><th>Woo Staging Parent / Variation</th><th>Read-Only MSRP / Cost</th><th>Recommended Action</th></tr></thead><tbody>' +
          items.map(function (x) {
            return '<tr>' +
              '<td class="mono"><strong>' + esc(x.globalSku) + '</strong></td>' +
              '<td>' + esc(x.originalName) + '</td>' +
              '<td>' + (x.classification === 'active_child_variation'
                ? '<span class="badge amber">ACTIVE CHILD VARIATION</span>'
                : '<span class="badge red">STANDALONE UNCURATED</span>') + '</td>' +
              '<td>' + (x.stagingParentName
                ? esc(x.stagingParentName) + ' <span class="mono muted">(#' + x.stagingParentId + ' / var #' + x.stagingVariationId + ' · ' + esc((x.stagingAttributes || []).join(', ')) + ')</span>'
                : '<span class="muted">Not on Staging as variation</span>') + '</td>' +
              '<td class="mono">' + fmtMoney(x.readOnlyMsrp) + ' / ' + fmtMoney(x.readOnlyCost) + '</td>' +
              '<td>' + esc(x.recommendedAction) + '</td>' +
            '</tr>';
          }).join('') +
          '</tbody></table>' +
        '</div>';
    }

    function renderTab3() {
      const mode = document.getElementById('filterTab3Mode').value;
      const q = (document.getElementById('searchTab3').value || '').toLowerCase();

      const rows = (DATA.tab3CatalogRows || []).filter(function (r) {
        if (mode === 'unlisted12' && !r.isUnlistedSynced12) return false;
        if (mode === 'all_listings' && !r.hasListing) return false;
        if (mode === 'katana_staging' && r.hasListing) return false;
        if (mode === 'locked' && !r.readinessLocked) return false;
        if (!q) return true;
        return String(r.globalSku || '').toLowerCase().includes(q) ||
          String(r.productName || '').toLowerCase().includes(q) ||
          String(r.category || '').toLowerCase().includes(q);
      });

      document.getElementById('countTab3').textContent =
        String((DATA.tab3CatalogRows || []).filter(function (r) { return r.readinessLocked; }).length) + ' locked';
      document.getElementById('tab3Stats').textContent = 'Showing ' + Math.min(rows.length, 300) + ' of ' + rows.length + ' rows';

      document.getElementById('tab3Tbody').innerHTML = rows.slice(0, 300).map(function (r) {
        const st = state.tab3[r.globalSku] || {};
        const desiredSync = st.syncToWoo !== undefined ? st.syncToWoo : r.syncToWoo;
        const stageChecked = Boolean(st.stageListing);
        const gateHtml = r.readinessLocked
          ? '<span class="badge red">LOCKED FOR E-COM</span><div class="muted" style="color:#fca5a5;margin-top:3px;">' + esc((r.failingGates || []).join(' · ')) + '</div>'
          : '<span class="badge green">READY FOR E-COM</span><div class="muted">Katana #' + esc(r.katanaVariantId) + ' · Ship OK</div>';

        const statusBadges = [
          r.hasListing ? '<span class="badge green">Listing: ' + esc(r.launchPhase || 'later') + '</span>' : '<span class="badge">No Listing (Katana FG)</span>',
          r.isUnlistedSynced12
            ? (r.unlistedClassification === 'active_child_variation'
              ? '<span class="badge amber">12-AUDIT: CHILD VAR</span>'
              : '<span class="badge red">12-AUDIT: STANDALONE</span>')
            : '',
        ].filter(Boolean).join(' ');

        return '<tr>' +
          '<td><div class="mono"><strong>' + esc(r.globalSku) + '</strong></div><div>' + esc(r.cleanTitle) + '</div><div class="muted">' + esc(r.category) + '</div></td>' +
          '<td>' + statusBadges + (r.unlistedParentNote ? '<div class="muted" style="margin-top:3px;">' + esc(r.unlistedParentNote) + '</div>' : '') + '</td>' +
          '<td>' + gateHtml + '</td>' +
          '<td><div class="price-ro">Alu: ' + fmtMoney(r.readOnlyAluminumMsrp) + ' · FG: ' + fmtMoney(r.readOnlyFgMsrp) + ' · Cost: ' + fmtMoney(r.readOnlyCost) + ' · Margin: ' + fmtMoney(r.readOnlyMarginUsd) + '</div>' +
            (r.stagingPrice != null || r.livePrice != null ? '<div class="muted" style="margin-top:3px;">Staging: ' + fmtMoney(r.stagingPrice) + ' · Live: ' + fmtMoney(r.livePrice) + '</div>' : '') +
          '</td>' +
          '<td>' + (r.hasListing
            ? '<span class="muted">In Hub PIM</span>'
            : '<label><input type="checkbox" data-t3-stage="' + esc(r.globalSku) + '" ' + (stageChecked ? 'checked' : '') + ' /> Stage (later)</label>') +
          '</td>' +
          '<td>' +
            '<label title="' + esc(r.readinessLocked ? 'LOCKED FOR E-COM: ' + (r.failingGates || []).join('; ') : 'Toggle sync_to_woo') + '">' +
              '<input type="checkbox" data-t3-sync="' + esc(r.globalSku) + '" ' + (desiredSync ? 'checked' : '') + ' ' + (r.readinessLocked && !r.syncToWoo ? 'disabled' : '') + ' /> ' +
              (desiredSync ? 'ON' : 'OFF') +
            '</label>' +
            (r.readinessLocked && r.syncToWoo ? '<div class="muted" style="color:#fca5a5;">Currently ON — can turn OFF; cannot re-enable until gates pass</div>' : '') +
          '</td>' +
        '</tr>';
      }).join('');

      document.querySelectorAll('[data-t3-stage]').forEach(function (cb) {
        cb.addEventListener('change', function (e) {
          const sku = e.target.dataset.t3Stage;
          state.tab3[sku] = { ...(state.tab3[sku] || {}), stageListing: e.target.checked };
          saveState();
        });
      });

      document.querySelectorAll('[data-t3-sync]').forEach(function (cb) {
        cb.addEventListener('change', function (e) {
          const sku = e.target.dataset.t3Sync;
          state.tab3[sku] = { ...(state.tab3[sku] || {}), syncToWoo: e.target.checked };
          saveState();
        });
      });

      const orphans = DATA.tab3Orphans || [];
      document.getElementById('orphanCountBadge').textContent = String(orphans.length);
      document.getElementById('orphansWrap').innerHTML = orphans.length
        ? '<table><thead><tr><th>Source</th><th>SKU</th><th>Name / Slug</th><th>RO Price</th><th>Reason</th></tr></thead><tbody>' +
          orphans.map(function (o) {
            return '<tr><td><span class="badge amber">' + esc(o.source) + '</span></td>' +
              '<td class="mono">' + esc(o.sku || '—') + '</td>' +
              '<td>' + (o.url ? '<a href="' + esc(o.url) + '" target="_blank" style="color:var(--accent);">' + esc(o.name) + '</a>' : esc(o.name)) + '<div class="mono muted">' + esc(o.slug || '') + '</div></td>' +
              '<td class="mono">' + fmtMoney(o.readOnlyPrice) + '</td>' +
              '<td class="muted">' + esc(o.reason) + '</td></tr>';
          }).join('') + '</tbody></table>'
        : '<div class="muted">Zero orphans found.</div>';
    }

    document.getElementById('btnStageAllKatana').addEventListener('click', function () {
      for (const r of DATA.tab3CatalogRows || []) {
        if (!r.hasListing) {
          state.tab3[r.globalSku] = { ...(state.tab3[r.globalSku] || {}), stageListing: true, syncToWoo: false, launchPhase: 'later' };
        }
      }
      saveState();
      renderTab3();
    });

    // TAB 4 RENDER
    function filteredContradictions() {
      const cat = document.getElementById('filterTab4Cat').value;
      const q = (document.getElementById('searchTab4').value || '').toLowerCase();
      return (DATA.tab4Contradictions || []).filter(function (x) {
        if (cat && x.category !== cat) return false;
        if (!q) return true;
        return String(x.url || '').toLowerCase().includes(q) ||
          String(x.sku || '').toLowerCase().includes(q) ||
          String(x.summary || '').toLowerCase().includes(q) ||
          String(x.evidence || '').toLowerCase().includes(q);
      });
    }

    function renderTab4() {
      const items = filteredContradictions();
      document.getElementById('countTab4').textContent = String((DATA.tab4Contradictions || []).length);
      document.getElementById('tab4Tbody').innerHTML = items.slice(0, 400).map(function (x) {
        return '<tr>' +
          '<td><span class="badge ' + (x.severity === 'critical' ? 'red' : (x.severity === 'warning' ? 'amber' : '')) + '">' + esc(String(x.severity || 'info').toUpperCase()) + '</span></td>' +
          '<td class="mono">' + esc(x.category) + '</td>' +
          '<td>' + (x.sku ? '<div class="mono"><strong>' + esc(x.sku) + '</strong></div>' : '') +
            '<a href="' + esc(x.url) + '" target="_blank" style="color:var(--accent);word-break:break-all;">' + esc(x.url) + '</a></td>' +
          '<td><strong>' + esc(x.summary) + '</strong><div class="muted" style="margin-top:3px;">' + esc(x.evidence) + '</div></td>' +
          '<td>' + esc(x.recommendedFix) + '</td>' +
        '</tr>';
      }).join('') || '<tr><td colspan="5" class="muted">No matching contradictions.</td></tr>';
    }

    document.getElementById('btnExportCsv').addEventListener('click', function () {
      const rows = filteredContradictions();
      const csvEsc = function (v) { return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; };
      const lines = [['Severity', 'Category', 'SKU', 'URL', 'Summary', 'Evidence', 'Recommended Fix'].map(csvEsc).join(',')];
      for (const r of rows) {
        lines.push([r.severity, r.category, r.sku || '', r.url, r.summary, r.evidence, r.recommendedFix].map(csvEsc).join(','));
      }
      downloadText('ccpatio-primeview-contradictions.csv', lines.join('\n'), 'text/csv;charset=utf-8');
    });

    // Build & Export approved-hub-decisions.json (ZERO price fields!)
    function buildDecisionsArtifact() {
      const fieldUpdates = [];
      const stageListings = [];
      const syncGateChanges = [];

      // Tab 1 approved proposals
      for (const fam of DATA.tab1Families || []) {
        for (const p of fam.sharedProposals || []) {
          const st = state.tab1['FAM::' + fam.familyKey + '::' + p.field];
          if (!st || !st.approved) continue;
          if (FORBIDDEN_PRICE_KEYS.has(p.field)) continue;
          for (const sku of fam.globalSkus || []) {
            fieldUpdates.push({
              globalSku: sku,
              table: p.table,
              field: p.field,
              value: st.customValue !== undefined ? st.customValue : p.proposedValue,
              source: 'tab1_family:' + p.source,
            });
          }
        }
        for (const sk of fam.perSkuProposals || []) {
          for (const p of sk.proposals || []) {
            const st = state.tab1['SKU::' + sk.globalSku + '::' + p.field];
            if (!st || !st.approved) continue;
            if (FORBIDDEN_PRICE_KEYS.has(p.field)) continue;
            fieldUpdates.push({
              globalSku: sk.globalSku,
              table: p.table,
              field: p.field,
              value: st.customValue !== undefined ? st.customValue : p.proposedValue,
              source: 'tab1_sku:' + p.source,
            });
          }
        }
      }

      // Tab 2 conflict resolutions (only non-hub choices or explicit custom)
      for (const c of DATA.tab2Conflicts || []) {
        const st = state.tab2[c.globalSku + '::' + c.field];
        if (!st || st.choice === 'hub') continue;
        if (c.field === 'dimensions') continue; // Hub ERP dims are SSOT unless manually edited in ERP
        if (FORBIDDEN_PRICE_KEYS.has(c.field)) continue;
        const val = st.choice === 'staging' ? c.stagingValue
          : st.choice === 'live' ? c.liveValue
          : String(st.customValue || '').trim();
        if (val == null || val === '') continue;
        fieldUpdates.push({
          globalSku: c.globalSku,
          table: c.field === 'image_url' ? 'finished_goods_catalog' : 'ecommerce_listings',
          field: c.field,
          value: val,
          source: 'tab2_conflict:' + st.choice,
        });
      }

      // Tab 3 staging & sync_to_woo decisions
      for (const r of DATA.tab3CatalogRows || []) {
        const st = state.tab3[r.globalSku];
        if (!st) continue;
        if (st.stageListing && !r.hasListing) {
          stageListings.push({
            globalSku: r.globalSku,
            productName: r.productName,
            storefrontDisplayTitle: r.cleanTitle,
            collectionLabel: r.category || 'CC Patio',
            drawingSection: r.category || 'Outdoor Furniture',
            launchPhase: 'later',
            syncToWoo: false,
          });
        }
        if (st.syncToWoo !== undefined && st.syncToWoo !== r.syncToWoo) {
          syncGateChanges.push({
            globalSku: r.globalSku,
            syncToWoo: Boolean(st.syncToWoo),
            launchPhase: st.syncToWoo ? (r.launchPhase || 'later') : 'later',
          });
        }
      }

      return {
        schemaVersion: 'three-way-hub-decisions-v1',
        generatedAt: new Date().toISOString(),
        harvestGeneratedAt: DATA.generatedAt,
        pricingPolicy: 'READ_ONLY_ZERO_PRICE_MUTATIONS',
        fieldUpdates,
        stageListings,
        syncGateChanges,
      };
    }

    function updateApprovedCounter() {
      const art = buildDecisionsArtifact();
      const n = art.fieldUpdates.length + art.stageListings.length + art.syncGateChanges.length;
      document.getElementById('approvedCounter').textContent = String(n);
    }

    function downloadText(filename, content, mime) {
      const a = document.createElement('a');
      a.download = filename;
      a.style.display = 'none';
      let objectUrl = null;
      try {
        const blob = new Blob([content], { type: mime });
        objectUrl = URL.createObjectURL(blob);
        a.href = objectUrl;
      } catch (_) {
        a.href = 'data:' + mime + ';charset=utf-8,' + encodeURIComponent(content);
      }
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      if (objectUrl) {
        setTimeout(function () {
          try { URL.revokeObjectURL(objectUrl); } catch (_) {}
        }, 1500);
      }
    }

    document.getElementById('btnExportDecisions').addEventListener('click', function () {
      const artifact = buildDecisionsArtifact();
      downloadText('approved-hub-decisions.json', JSON.stringify(artifact, null, 2), 'application/json');
    });

    document.getElementById('btnResetDraft').addEventListener('click', function () {
      if (!confirm('Reset all local approval checkboxes and overrides?')) return;
      state = defaultState();
      safeStorage.removeItem(STORAGE_KEY);
      saveState();
      renderTab1();
      renderTab2();
      renderTab3();
    });

    function bindFilter(ids, handler) {
      ids.forEach(function (id) {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener('input', handler);
        el.addEventListener('change', handler);
      });
    }

    bindFilter(['searchTab1', 'filterScrubOnly'], renderTab1);
    bindFilter(['searchTab2', 'filterConflictField', 'filterStalePriceOnly'], renderTab2);
    bindFilter(['filterTab3Mode', 'searchTab3'], renderTab3);
    bindFilter(['filterTab4Cat', 'searchTab4'], renderTab4);

    renderUnlisted12Banner();
    renderTab1();
    renderTab2();
    renderTab3();
    renderTab4();
    updateApprovedCounter();
  } catch (err) {
    if (window.__ccpatioShowBootError) {
      window.__ccpatioShowBootError('Fatal Studio Boot Exception', err && err.stack ? err.stack : String(err));
    }
    throw err;
  }
})();`;
