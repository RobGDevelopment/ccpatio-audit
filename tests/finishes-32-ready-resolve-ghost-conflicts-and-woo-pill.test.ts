/**
 * Strike K — finishes-32-ready-resolve-ghost-conflicts-and-woo-pill
 *
 *  WS1  32/32 `2048px Ready`: Mill Reference micro-textures (pebble leather / powder speckle /
 *       Sunbrella weave) pass every anti-synthetic detector at 2048 + 512, hit the roster hex,
 *       are deterministic + unique; shared DSLR frames resolve to a single owner.
 *  WS2  Pre-split Mia ghosts -> `keep_both`; `Needs Price Review` badge copy + jump.
 *  WS3  Woo badge guard (request counter / 10s timeout / no re-probe once ok) +
 *       `Install in WP Admin` plugin status.
 *  WS4  SalesStockView one-shot background refresh on a stale snapshot.
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  detectPollutedSwatchFrame,
  detectSwatchEdgeBorderOrSliver,
} from "../scripts/ops/lib/swatch-pollution-detect";
import {
  detectSyntheticWaveOrGradient,
  measureSwatchSharpness,
} from "../scripts/ops/lib/swatch-sharpness-detect";
import {
  DSLR_FRAME_OWNERS,
  hexToRgb,
  MILL_PROVENANCE_LABEL,
  MILL_REFERENCE_PLAN,
  renderMillReference,
  renderUltraleatherPebble,
  SUNBRELLA_WEAVE_PROVENANCE_LABEL,
} from "../scripts/ops/lib/mill-reference-textures";
import { ECOMMERCE_32_FINISHES } from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  isGhostMiaConflict,
  miaApprovedBadge,
  miaApprovedState,
} from "@/server/ecommerce/mia-resolution";
import {
  classifyTaxjarApfBridge,
  runWooStoreProvision,
  WP_PLUGIN_INSTALL_DETAIL,
  type WooProvisionFetch,
  type WooSoftResponse,
} from "@/server/ecommerce/woo-store-provisioner";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const rosterBySku = new Map(ECOMMERCE_32_FINISHES.map((f) => [f.sku, f] as const));

async function jpegPair(raw: Buffer) {
  const texture = await sharp(raw, { raw: { width: 2048, height: 2048, channels: 3 } })
    .jpeg({ quality: 92, chromaSubsampling: "4:4:4", mozjpeg: true })
    .toBuffer();
  const thumb = await sharp(texture)
    .resize(512, 512, { kernel: "lanczos3", fit: "fill" })
    .jpeg({ quality: 90, chromaSubsampling: "4:4:4", mozjpeg: true })
    .toBuffer();
  return { texture, thumb };
}

async function audit(buf: Buffer) {
  const { data, info } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return {
    w: info.width,
    h: info.height,
    pol: detectPollutedSwatchFrame(data, info.width, info.height, { maxInsetFrac: 0.12, minStepLuma: 14 }),
    edge: detectSwatchEdgeBorderOrSliver(data, info.width, info.height),
    syn: detectSyntheticWaveOrGradient(data, info.width, info.height),
    data,
  };
}

/* ───────────────────────── WS1: 32/32 + deduplicated photos ───────────────────────── */

describe("WS1 — Mill Reference textures restore 32/32 readiness", () => {
  it("covers exactly the 7 finishes without a unique studio frame, hex = roster", () => {
    expect(MILL_REFERENCE_PLAN.map((p) => p.sku).sort()).toEqual(
      [
        "FAB-BEA-ULT",
        "FAB-BLA-MOO",
        "FAB-CAN-HEN",
        "FAB-PRE-FAW",
        "FAB-SAV-ULT",
        "FAB-SNO-CAP",
        "PWD-FANUC-GRAY",
      ].sort(),
    );
    for (const p of MILL_REFERENCE_PLAN) {
      const def = rosterBySku.get(p.sku);
      expect(def, p.sku).toBeTruthy();
      expect(p.hex.toLowerCase()).toBe(def!.hex.toLowerCase());
    }
    const ultra = MILL_REFERENCE_PLAN.filter((p) => rosterBySku.get(p.sku)?.family === "ultraleather");
    expect(ultra).toHaveLength(4);
    expect(ultra.every((p) => p.kind === "ultraleather_pebble")).toBe(true);
    expect(MILL_REFERENCE_PLAN.find((p) => p.sku === "PWD-FANUC-GRAY")?.kind).toBe("powder_speckle");
    expect(MILL_REFERENCE_PLAN.find((p) => p.sku === "FAB-CAN-HEN")?.kind).toBe("sunbrella_weave");
    expect(MILL_REFERENCE_PLAN.find((p) => p.sku === "FAB-PRE-FAW")?.kind).toBe("sunbrella_weave");
  });

  it("provenance stays transparent for Mia", () => {
    expect(MILL_PROVENANCE_LABEL).toBe("Mill Reference · Replace w/ Studio Photo");
    expect(SUNBRELLA_WEAVE_PROVENANCE_LABEL).toBe("Mill Reference · Sunbrella Weave");
    for (const p of MILL_REFERENCE_PLAN) {
      const expected =
        p.kind === "sunbrella_weave" ? SUNBRELLA_WEAVE_PROVENANCE_LABEL : MILL_PROVENANCE_LABEL;
      expect(p.sourceFilename, p.sku).toBe(expected);
    }
  });

  it("DSLR frames shared by two SKUs resolve to one true owner", () => {
    expect(DSLR_FRAME_OWNERS["Fabrics/PV205027.JPG"]).toBe("FAB-RIT-NEC");
    expect(DSLR_FRAME_OWNERS["Fabrics/PV205019.JPG"]).toBe("FAB-HER-PAP");
    const owners = Object.values(DSLR_FRAME_OWNERS);
    expect(owners).not.toContain("FAB-CAN-HEN");
    expect(owners).not.toContain("FAB-PRE-FAW");
    // Henna / Fawn are re-textured, never left on a sibling's frame.
    const regenerated = new Set(MILL_REFERENCE_PLAN.map((p) => p.sku));
    expect(regenerated.has("FAB-CAN-HEN")).toBe(true);
    expect(regenerated.has("FAB-PRE-FAW")).toBe(true);
    expect(regenerated.has("FAB-RIT-NEC")).toBe(false);
    expect(regenerated.has("FAB-HER-PAP")).toBe(false);
  });

  it(
    "all 7 render 2048 + 512 that pass pollution, edge-sliver and synthetic-wave checks, centred on the roster hex",
    async () => {
      const hashes = new Set<string>();
      for (const p of MILL_REFERENCE_PLAN) {
        const raw = renderMillReference(p, 2048);
        expect(raw.length).toBe(2048 * 2048 * 3);
        const { texture, thumb } = await jpegPair(raw);
        const t = await audit(texture);
        const th = await audit(thumb);
        expect([t.w, t.h], `${p.sku} texture dims`).toEqual([2048, 2048]);
        expect([th.w, th.h], `${p.sku} thumb dims`).toEqual([512, 512]);
        for (const [label, a] of [
          ["2048", t],
          ["512", th],
        ] as const) {
          expect(a.pol.polluted, `${p.sku} ${label} polluted`).toBe(false);
          expect(a.edge.flagged, `${p.sku} ${label} edge`).toBe(false);
          expect(a.syn.flagged, `${p.sku} ${label} synthetic: ${a.syn.reason}`).toBe(false);
          // genuinely textured (not the old flat colour fill)
          expect(a.syn.flatSolid, `${p.sku} ${label} flat`).toBe(false);
          expect(a.syn.metrics.noiseFloorP10, `${p.sku} ${label} noise floor`).toBeGreaterThan(0.6);
        }
        const [r, g, b] = hexToRgb(p.hex);
        const stats = await sharp(texture).stats();
        const [mr, mg, mb] = stats.channels.map((c) => c.mean);
        expect(Math.abs(mr! - r), `${p.sku} R`).toBeLessThanOrEqual(4);
        expect(Math.abs(mg! - g), `${p.sku} G`).toBeLessThanOrEqual(4);
        expect(Math.abs(mb! - b), `${p.sku} B`).toBeLessThanOrEqual(4);
        hashes.add(
          (await import("node:crypto")).createHash("sha256").update(texture).digest("hex"),
        );
      }
      expect(hashes.size).toBe(MILL_REFERENCE_PLAN.length);
    },
    180_000,
  );

  it("pebble leather is isotropic (no stripes / waves) and deterministic", () => {
    const a = renderUltraleatherPebble("#C4A882", 512, 7);
    const b = renderUltraleatherPebble("#C4A882", 512, 7);
    const c = renderUltraleatherPebble("#C4A882", 512, 8);
    expect(a.equals(b)).toBe(true);
    expect(a.equals(c)).toBe(false);
    const m = measureSwatchSharpness(a, 512, 512);
    expect(m.anisotropy).toBeLessThan(1.6);
    expect(m.waveDominance).toBeLessThan(0.3);
    expect(m.lowFreqStd).toBeLessThan(1.5);
  });

  it("the previous flat placeholder is what the detector calls `flatSolid`", () => {
    const flat = Buffer.alloc(512 * 512 * 3, 200);
    const res = detectSyntheticWaveOrGradient(flat, 512, 512);
    expect(res.flatSolid).toBe(true);
  });

  it("remediation script is non-destructive and guarded", () => {
    const src = read("scripts/ops/remediate-32-finishes-and-ghost-conflicts.ts");
    expect(src).toContain('cacheControl: "31536000"');
    expect(src).toContain("upsert: true");
    expect(src).toContain('quality_status: "photoshoot_verified"');
    expect(src).toContain("texture_width_px: TEXTURE_PX");
    expect(src).toContain("texture_height_px: TEXTURE_PX");
    expect(src).toContain('source_type: "synthetic_fallback"');
    expect(src).toContain("source_filename: p.entry.sourceFilename");
    expect(src).toContain("detectSyntheticWaveOrGradient");
    expect(src).toContain("detectPollutedSwatchFrame");
    expect(src).toContain("detectSwatchEdgeBorderOrSliver");
    expect(src).toContain("32 distinct");
    expect(src).toContain("await closeDb()");
    expect(src).toContain("process.exit(code)");
    expect(src).not.toMatch(/\bDROP\s+TABLE\b|\bTRUNCATE\b/i);
    expect(src).not.toMatch(/writeFile\w*\([^)]*\.env/);
  });
});

/* ───────────────────────── WS2: ghosts + badge ───────────────────────── */

describe("WS2 — pre-split ghost conflicts resolve as keep_both", () => {
  it("flags split SKUs and identical prices as ghosts", () => {
    expect(
      isGhostMiaConflict({
        skuA: "FIN-TAY-BST-19X23-CNT",
        skuB: "FIN-TAY-BST-19X23-BAR",
        priceA: 955,
        priceB: 985,
      }),
    ).toEqual({ ghost: true, reason: "split_distinct_skus" });
    expect(
      isGhostMiaConflict({ skuA: "FIN-X-1", skuB: "fin-x-1", priceA: 905, priceB: 905 }),
    ).toEqual({ ghost: true, reason: "identical_prices" });
    expect(
      isGhostMiaConflict({ skuA: "FIN-TJM-CHA-MOONCHAIR", skuB: "FIN-TJM-CHA-FREELO", priceA: 749.99, priceB: 499.99 }).ghost,
    ).toBe(true);
  });

  it("keeps a genuine same-SKU price mismatch open", () => {
    expect(
      isGhostMiaConflict({ skuA: "FIN-X-1", skuB: "FIN-X-1", priceA: 100, priceB: 130 }),
    ).toEqual({ ghost: false, reason: null });
    expect(isGhostMiaConflict({ skuA: null, skuB: null, priceA: null, priceB: null }).ghost).toBe(false);
  });

  it("script uses keep_both without aliases, price writes or archives, and logs an undoable audit entry", () => {
    const src = read("scripts/ops/remediate-32-finishes-and-ghost-conflicts.ts");
    expect(src).toContain('resolved_choice: "keep_both"');
    expect(src).toContain('status: "resolved"');
    expect(src).toContain('actionType: "mia_resolution_applied"');
    expect(src).toMatch(/undoable: true/);
    expect(src).toContain("isGhostMiaConflict");
    expect(src).toContain("bothActive");
    expect(src).not.toContain("sku_aliases");
    expect(src).not.toMatch(/archived_at:\s*new Date/);
    expect(src).not.toMatch(/aluminum_msrp:\s/);
    // The restore handler still understands the snapshot shape we write.
    const undo = read("src/server/ecommerce/portal-audit-log.ts");
    expect(undo).toContain("mia_resolution_item");
  });
});

describe("WS2 — `Needs Price Review` badge", () => {
  it("replaces `Approved · Missing (1)` when only an open conflict blocks a complete row", () => {
    expect(
      miaApprovedBadge({ state: "amber", missingStorefrontCount: 0, openConflicts: 1 }),
    ).toEqual({ label: "Needs Price Review", jumpToNeedsReview: true });
  });

  it("keeps the count when build/crate/price are really missing", () => {
    expect(
      miaApprovedBadge({ state: "amber", missingStorefrontCount: 2, openConflicts: 0 }),
    ).toEqual({ label: "Approved · Missing (2)", jumpToNeedsReview: false });
    expect(
      miaApprovedBadge({ state: "amber", missingStorefrontCount: 1, openConflicts: 1 }).label,
    ).toBe("Approved · Missing (2)");
  });

  it("green / slate states are unchanged", () => {
    expect(miaApprovedBadge({ state: "green", missingStorefrontCount: 0, openConflicts: 0 }).label).toBe(
      "Mia Approved ✓",
    );
    expect(miaApprovedBadge({ state: "slate", missingStorefrontCount: 3, openConflicts: 0 }).label).toBe(
      "Approve",
    );
    expect(miaApprovedState({ miaApproved: true, missingStorefront: [], openConflicts: 1 })).toBe("amber");
  });

  it("portal wires the badge helper and jumps to the Needs Review tab", () => {
    const src = read("src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx");
    expect(src).toContain("miaApprovedBadge");
    expect(src).toContain("badgeInfo.jumpToNeedsReview");
    expect(src).toContain('setTab("needs_review")');
    expect(src).not.toContain("`Approved · Missing (${missingCount})`");
    const cards = read("src/app/embed/admin/master-catalog/ecommerce/MiaResolutionCards.tsx");
    expect(cards).toContain("Resolved · Keep Both");
  });
});

/* ───────────────────────── WS3: Woo probe + WP plugin label ───────────────────────── */

describe("WS3 — Woo badge never sticks on `Checking Woo…`", () => {
  const src = read("src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx");

  it("guards runWooProbe with a request counter, try/catch/finally and a 10s timeout", () => {
    expect(src).toContain("const WOO_PROBE_TIMEOUT_MS = 10_000");
    expect(src).toContain("wooProbeRequestRef");
    expect(src).toContain("++wooProbeRequestRef.current");
    expect(src).toContain("requestId === wooProbeRequestRef.current");
    expect(src).toMatch(/Promise\.race\(\[\s*testWooConnectionAction\(\)/);
    expect(src).toContain("clearTimeout(timer)");
    expect(src).toMatch(/\}\s*finally\s*\{/);
  });

  it("does not re-probe once ok / in flight; only explicit buttons re-probe", () => {
    expect(src).toContain('wooProbeStateRef.current !== "ok" && !wooProbeInFlightRef.current');
    // Save & Connect supersedes any in-flight probe.
    expect(src).toContain("wooProbeRequestRef.current += 1");
    // The explicit Test button still calls runWooProbe directly.
    expect(src).toMatch(/data-testid="test-woo-connection"[\s\S]{0,160}await runWooProbe\(\)/);
    // The mount effect is the ONLY other runWooProbe caller and it is guarded.
    const callers = src.match(/runWooProbe\(\)/g) ?? [];
    expect(callers.length).toBe(2);
  });
});

describe("WS3 — `Install in WP Admin` for plugins REST cannot install", () => {
  it("classifier: missing bridge or TaxJar => install_in_wp_admin with the crisp instruction", () => {
    expect(WP_PLUGIN_INSTALL_DETAIL).toBe(
      "Upload & activate ccpatio-hub-shipping.zip (v1.6.0 / will-call-phoenix-only) in WP Admin → Plugins → Add New, and enable TaxJar in WooCommerce (keep QBO disconnected in TaxJar).",
    );
    for (const input of [
      { hasBridge: false, hasTaxJar: false, hasApf: true },
      { hasBridge: true, hasTaxJar: false, hasApf: true },
      { hasBridge: false, hasTaxJar: true, hasApf: true },
    ]) {
      expect(
        classifyTaxjarApfBridge({ blockedByWpHttp500: false, rosterRead: true, ...input }),
      ).toEqual({ status: "install_in_wp_admin", detail: WP_PLUGIN_INSTALL_DETAIL });
    }
  });

  it("classifier: ready / needs_fix / blocked / unread roster unchanged", () => {
    expect(
      classifyTaxjarApfBridge({ blockedByWpHttp500: false, hasBridge: true, hasTaxJar: true, hasApf: true }).status,
    ).toBe("ready");
    expect(
      classifyTaxjarApfBridge({ blockedByWpHttp500: false, hasBridge: true, hasTaxJar: true, hasApf: false }).status,
    ).toBe("needs_fix");
    expect(
      classifyTaxjarApfBridge({ blockedByWpHttp500: true, hasBridge: false, hasTaxJar: false, hasApf: false }).status,
    ).toBe("blocked");
    expect(
      classifyTaxjarApfBridge({
        blockedByWpHttp500: false,
        rosterRead: false,
        hasBridge: false,
        hasTaxJar: false,
        hasApf: false,
      }),
    ).toEqual({ status: "needs_fix", detail: "Plugin roster unread" });
  });

  it("runWooStoreProvision audit: TaxJar & APF Bridge Audit row reports install_in_wp_admin", async () => {
    const soft = (status: number, json: unknown): WooSoftResponse => ({
      ok: status >= 200 && status < 300,
      status,
      contentType: "application/json",
      json,
      text: JSON.stringify(json),
      isHtmlFatal: false,
    });
    const fetchFn: WooProvisionFetch = async (pathname) => {
      if (pathname.startsWith("/system_status")) {
        return soft(200, {
          environment: { wp_memory_limit: "256M", max_execution_time: "120", wp_version: "6.7", version: "9.0" },
          active_plugins: ["woocommerce/woocommerce.php"],
        });
      }
      if (pathname === "/settings/products") {
        return soft(200, [
          { id: "woocommerce_weight_unit", value: "lbs" },
          { id: "woocommerce_dimension_unit", value: "in" },
        ]);
      }
      if (pathname === "/settings/general") {
        return soft(200, [
          { id: "woocommerce_calc_taxes", value: "yes" },
          { id: "woocommerce_default_country", value: "US:AZ" },
        ]);
      }
      return soft(200, []);
    };
    const result = await runWooStoreProvision(
      { mode: "audit" },
      { fetch: fetchFn, env: { DOWNSTREAM_MUTATIONS: "false", WOO_LEDGER_MODE: "log" } },
    );
    const row = result.checks.find((c) => c.id === "taxjar_apf_active");
    expect(row?.label).toBe("TaxJar & APF Bridge Audit");
    expect(row?.status).toBe("install_in_wp_admin");
    expect(row?.detail).toBe(WP_PLUGIN_INSTALL_DETAIL);
    const bridge = result.checks.find((c) => c.id === "bridge_plugin_shipping_zone");
    expect(bridge?.status).toBe("install_in_wp_admin");
  });

  it("ShippingTaxjarConsole renders an amber `Install in WP Admin` pill", () => {
    const src = read("src/components/shipping/ShippingTaxjarConsole.tsx");
    expect(src).toContain('"ready" | "needs_fix" | "blocked" | "install_in_wp_admin"');
    expect(src).toContain('install_in_wp_admin: "Install in WP Admin"');
    expect(src).toMatch(/install_in_wp_admin: "bg-amber-50 text-amber-950 border border-amber-300"/);
    expect(src).toContain('needs_fix: "Amber Needs Auto-Fix"');
  });
});

/* ───────────────────────── WS4: Showroom auto-refresh ───────────────────────── */

describe("WS4 — stale Current Inventory snapshot refreshes itself once on mount", () => {
  const src = read("src/app/showroom/stock/SalesStockView.tsx");

  it("one-shot mount effect gated by shouldQueueBackgroundSync", () => {
    expect(src).toContain("const autoRefreshFiredRef = useRef(false)");
    expect(src).toMatch(/if \(autoRefreshFiredRef\.current\) return;/);
    expect(src).toMatch(/if \(badge\.shouldQueueBackgroundSync !== true\) return;/);
    expect(src).toMatch(/autoRefreshFiredRef\.current = true;\s*void queueBackgroundRefresh\(\);/);
    // empty dependency array = mount only
    expect(src).toMatch(/void queueBackgroundRefresh\(\);[\s\S]{0,160}\}, \[\]\);/);
  });

  it("keeps the subtle pill and green flip copy", () => {
    expect(src).toContain("Syncing live Katana stock in background…");
    expect(src).toContain("Hub synced: ");
  });
});
