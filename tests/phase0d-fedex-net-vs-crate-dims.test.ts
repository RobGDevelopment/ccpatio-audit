/**
 * Phase 0d — FedEx LTL double-pad + crate-dims leak fix (zero SQL migrations).
 *
 * `deriveFreightFromBuildDims` stores crated ship profiles (build + 4 per side, net + carton tare).
 * Before 0d the packaging solver padded those again, and the roster pushed them to Woo as product
 * size. Pure tests: no DB, no network.
 */
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/server/db/client", () => ({ getDb: vi.fn() }));

import {
  deriveFreightFromBuildDims,
  netWeightFromDerivedFreightLb,
  resolveRosterNetDims,
  resolveShipProfileDimsBasis,
  shipProfileBasisMode,
  unitPackagingTareLb,
  wooDimsLookCrated,
} from "@/server/ecommerce/build-dims";
import {
  classifyPackagingArchetype,
  packHandlingUnits,
  resolveProfileLtlClass,
  toNetPackagingUnit,
  type PackagingInputUnit,
} from "@/server/shipping/packaging-solver";
import { resolveCartItems, type CatalogDimRow } from "@/server/shipping/woo-checkout-quote";
import {
  computeWooHubRowDiffs,
  type HubRowSnapshot,
  type WooProductSnapshot,
} from "@/server/ecommerce/woo-row-discrepancy";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

/** A ship profile exactly as `deriveFreightFromBuildDims` writes it. */
function derivedProfile(sku: string, build: { w: number; d: number; h: number; net: number }) {
  const f = deriveFreightFromBuildDims({
    overallWidthIn: build.w,
    overallDepthIn: build.d,
    overallHeightIn: build.h,
    netWeightLbs: build.net,
  });
  return { sku, f };
}

function unit(sku: string, dims: { l: number; w: number; h: number; lb: number }, extra: Partial<PackagingInputUnit> = {}): PackagingInputUnit {
  return {
    sku,
    canonicalSku: sku,
    lengthIn: dims.l,
    widthIn: dims.w,
    heightIn: dims.h,
    weightLb: dims.lb,
    shipMode: "ltl",
    ...extra,
  };
}

/* ───────────────────────────────────────────────────────── basis detection */

describe("ship-profile basis: crated vs net", () => {
  it("auto-derived, build + 4, SKU + 4 → crated; operator-entered net freight → net", () => {
    expect(resolveShipProfileDimsBasis({ freightAutoDerived: true })).toEqual({ basis: "crated", reason: "freight_auto_derived" });
    // Bravada Daybed 84×84 round: manual profile, but 88 × 88 × 27 = build 84 × 84 × 23 + 4.
    expect(
      resolveShipProfileDimsBasis({
        freightAutoDerived: false,
        shipLengthIn: "88",
        shipWidthIn: "88",
        shipHeightIn: "27",
        overallWidthIn: "84",
        overallDepthIn: "84",
        overallHeightIn: "23",
        globalSku: "FIN-BRV-DYB-84X84-RND",
      }),
    ).toEqual({ basis: "crated", reason: "build_plus_4" });
    // Ocean Ottoman 72×22 with blank overall_*_in: footprint 76 × 26 = SKU size + 4.
    expect(
      resolveShipProfileDimsBasis({ shipLengthIn: 76, shipWidthIn: 26, shipHeightIn: 20, globalSku: "FIN-OCN-OTT-72X22" }),
    ).toEqual({ basis: "crated", reason: "sku_plus_4" });
    expect(
      resolveShipProfileDimsBasis({
        shipLengthIn: 56,
        shipWidthIn: 42,
        shipHeightIn: 17,
        overallWidthIn: 42,
        overallDepthIn: 56,
        overallHeightIn: 17,
        globalSku: "FIN-BRV-COF-TAB-42X56",
      }),
    ).toEqual({ basis: "net", reason: "net" });
  });

  it("FEDEX_SHIP_PROFILE_BASIS_MODE defaults to auto; legacy_double_pad is the rollback", () => {
    expect(shipProfileBasisMode(undefined)).toBe("auto");
    expect(shipProfileBasisMode("")).toBe("auto");
    expect(shipProfileBasisMode("auto")).toBe("auto");
    expect(shipProfileBasisMode(" LEGACY_DOUBLE_PAD ")).toBe("legacy_double_pad");
  });

  it("auto-derived weight: carton tare is removed exactly (inverse of net + max(8, 12%))", () => {
    for (const net of [5, 29, 40, 66, 67, 70, 71, 120, 250, 410]) {
      const gross = Math.round(net + unitPackagingTareLb(net));
      expect(netWeightFromDerivedFreightLb(gross), `net ${net}`).toBe(net);
    }
  });
});

/* ──────────────────────────────────────────────── single-pad LTL solver math */

describe("packaging solver pads crated profiles once", () => {
  it("auto-derived crated row packs exactly like its raw net row (skid +4/+4/+7 applied once)", () => {
    const { f } = derivedProfile("FIN-BRV-DYB-84X84", { w: 84, d: 84, h: 23, net: 250 });
    expect([f.lengthIn, f.widthIn, f.heightIn, f.weightLb]).toEqual([88, 88, 27, 280]);
    const crated = unit("FIN-BRV-DYB-84X84", { l: f.lengthIn, w: f.widthIn, h: f.heightIn, lb: f.weightLb }, { dimsBasis: "crated", weightBasis: "derived_gross" });
    const net = unit("FIN-BRV-DYB-84X84", { l: 84, w: 84, h: 23, lb: 250 });

    const fixed = packHandlingUnits([crated], "auto").handlingUnits[0]!;
    const fromNet = packHandlingUnits([net], "auto").handlingUnits[0]!;
    const legacy = packHandlingUnits([crated], "legacy_double_pad").handlingUnits[0]!;

    expect(fixed).toEqual(fromNet);
    expect([fixed.lengthIn, fixed.widthIn, fixed.heightIn]).toEqual([88, 88, 30]);
    expect([legacy.lengthIn, legacy.widthIn, legacy.heightIn]).toEqual([92, 92, 34]);
    expect(fixed.contentWeightLb).toBe(250);
    expect(legacy.contentWeightLb).toBe(280);
  });

  it("stone-top table crate (+6/+6/+8) is applied once to the Bravada Coffee Table 42×56", () => {
    const { f } = derivedProfile("FIN-BRV-COF-TAB-42X56", { w: 42, d: 56, h: 17, net: 160 });
    expect([f.lengthIn, f.widthIn, f.heightIn]).toEqual([60, 46, 21]);
    const crated = unit("FIN-BRV-COF-TAB-42X56", { l: 60, w: 46, h: 21, lb: f.weightLb }, { dimsBasis: "crated", weightBasis: "derived_gross" });
    const fixed = packHandlingUnits([crated], "auto").handlingUnits[0]!;
    const legacy = packHandlingUnits([crated], "legacy_double_pad").handlingUnits[0]!;
    expect(fixed.archetype).toBe("CRATED_STONE_TABLE");
    expect([fixed.lengthIn, fixed.widthIn, fixed.heightIn]).toEqual([62, 48, 25]);
    expect([legacy.lengthIn, legacy.widthIn, legacy.heightIn]).toEqual([66, 52, 29]);
    expect(fixed.cubicFeet).toBeLessThan(legacy.cubicFeet);
  });

  it("crate size no longer mis-classes a 34 × 38 swivel chair as an oversized frame", () => {
    const crated = unit("FIN-OCN-SWV-CHA-34X38", { l: 42, w: 38, h: 37, lb: 95 }, { dimsBasis: "crated" });
    expect(classifyPackagingArchetype(crated)).toBe("OVERSIZED_FRAME_BOOTH");
    expect(classifyPackagingArchetype(toNetPackagingUnit(crated, "auto"))).toBe("DEEP_SEATING_CLUB");
    expect(packHandlingUnits([crated], "auto").handlingUnits[0]!.archetype).toBe("DEEP_SEATING_CLUB");
    expect(packHandlingUnits([crated], "legacy_double_pad").handlingUnits[0]!.archetype).toBe("OVERSIZED_FRAME_BOOTH");
  });

  it("raw net rows (operator freight, builtins) are untouched in every mode", () => {
    const net = unit("FIN-BRV-OTT-34X34", { l: 34, w: 34, h: 16, lb: 55 });
    expect(toNetPackagingUnit(net, "auto")).toBe(net);
    expect(packHandlingUnits([net], "auto")).toEqual(packHandlingUnits([net], "legacy_double_pad"));
    const notShipped = unit("ADD-QDF-UPGRADE", { l: 0, w: 0, h: 0, lb: 0 }, { shipMode: "not_shipped", dimsBasis: "crated" });
    expect(toNetPackagingUnit(notShipped, "auto")).toBe(notShipped);
  });

  it("resolveProfileLtlClass (ltl_class backfill) classes the single-padded unit", () => {
    const base = { globalSku: "FIN-BRV-DYB-84X84", lengthIn: 88, widthIn: 88, heightIn: 27, weightLb: 280, shipMode: "ltl" };
    const fixed = resolveProfileLtlClass({ ...base, freightAutoDerived: true }, "auto");
    const legacy = resolveProfileLtlClass({ ...base, freightAutoDerived: true }, "legacy_double_pad");
    expect(fixed.packagedDims).toEqual({ lengthIn: 88, widthIn: 88, heightIn: 30 });
    expect(legacy.packagedDims).toEqual({ lengthIn: 92, widthIn: 92, heightIn: 34 });
  });

  it("checkout cart resolution tags only real ship-profile rows with their basis", () => {
    const dimMap = new Map<string, CatalogDimRow>([
      [
        "FIN-BRV-DYB-84X84",
        { globalSku: "FIN-BRV-DYB-84X84", lengthIn: 88, widthIn: 88, heightIn: 27, weightLb: 280, shipMode: "ltl", ltlClass: null, dimsBasis: "crated", freightAutoDerived: true },
      ],
      [
        "FIN-BRV-OTT-34X34",
        { globalSku: "FIN-BRV-OTT-34X34", lengthIn: 34, widthIn: 34, heightIn: 16, weightLb: 55, shipMode: "ltl", ltlClass: null, dimsBasis: "net", freightAutoDerived: false },
      ],
    ]);
    const resolved = resolveCartItems(
      [
        { sku: "FIN-BRV-DYB-84X84", quantity: 1 },
        { sku: "FIN-BRV-OTT-34X34", quantity: 2 },
      ],
      new Map(),
      dimMap,
    );
    expect(resolved.map((r) => [r.canonicalSku, r.dimsBasis, r.weightBasis])).toEqual([
      ["FIN-BRV-DYB-84X84", "crated", "derived_gross"],
      ["FIN-BRV-OTT-34X34", "net", "net"],
      ["FIN-BRV-OTT-34X34", "net", "net"],
    ]);
    const quoteSrc = read("src/server/shipping/woo-checkout-quote.ts");
    expect(quoteSrc).toMatch(/freightAutoDerived: catalog_ship_profiles\.freight_auto_derived/);
    expect(quoteSrc).toMatch(/resolveShipProfileDimsBasis\(/);
  });
});

/* ──────────────────────────────────────────── net-only roster / Woo dims */

describe("roster + Woo dimensions are net, never crate size", () => {
  it("populated build dims win over the crated ship profile (Bravada Coffee Table 42×56)", () => {
    const out = resolveRosterNetDims({
      legacyLength: '42"',
      legacyDepth: '56"',
      legacyHeight: '17"',
      legacyWeight: "160 lbs",
      overallWidthIn: "42",
      overallDepthIn: "56",
      overallHeightIn: "17",
      netWeightLbs: "160",
      shipLengthIn: "60",
      shipWidthIn: "46",
      shipHeightIn: "21",
      shipWeightLb: "179",
      freightAutoDerived: true,
      globalSku: "FIN-BRV-COF-TAB-42X56",
    });
    expect(out).toMatchObject({ length: "42", depth: "56", height: "17", weight: "160", basis: "crated" });
  });

  it("blank build dims: crate − 4 keeps a real height instead of null (Ocean Ottoman 72×22)", () => {
    const out = resolveRosterNetDims({
      shipLengthIn: "76",
      shipWidthIn: "26",
      shipHeightIn: "20",
      shipWeightLb: "71",
      freightAutoDerived: true,
      globalSku: "FIN-OCN-OTT-72X22",
    });
    expect(out).toMatchObject({ length: "72", depth: "22", height: "16", weight: "63", reason: "freight_auto_derived" });
    // Legacy FGC text that is a copy of the crate is ignored too.
    expect(
      resolveRosterNetDims({
        legacyLength: '76"',
        legacyDepth: '26"',
        legacyHeight: '20"',
        shipLengthIn: 76,
        shipWidthIn: 26,
        shipHeightIn: 20,
        globalSku: "FIN-OCN-OTT-72X22",
      }),
    ).toMatchObject({ length: "72", depth: "22", height: "16", basis: "crated", reason: "sku_plus_4" });
    // One side coinciding with the crate is not a crate copy (a 42 × 46 piece crates to 50 × 46).
    expect(
      resolveRosterNetDims({
        legacyLength: '42"',
        legacyDepth: '46"',
        shipLengthIn: 50,
        shipWidthIn: 46,
        shipHeightIn: 20,
        freightAutoDerived: true,
        globalSku: "FIN-TST-TAB-42X46",
      }),
    ).toMatchObject({ length: '42"', depth: '46"', height: "16" });
  });

  it("an operator-entered net ship profile still wins the roster (pre-0d behavior kept)", () => {
    expect(
      resolveRosterNetDims({
        legacyLength: '40"',
        legacyDepth: '30"',
        legacyHeight: '30"',
        legacyWeight: "70 lbs",
        shipLengthIn: "36",
        shipWidthIn: "30",
        shipHeightIn: "31",
        shipWeightLb: "45",
        freightAutoDerived: false,
        globalSku: "FIN-TJM-CHA-FREELO",
      }),
    ).toMatchObject({ length: "36", depth: "30", height: "31", weight: "45", basis: "net" });
  });

  it("getEcommerceRoster uses the net resolver; the Woo push keeps reading roster hub* dims", () => {
    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    expect(actions).toMatch(/const netDims = resolveRosterNetDims\(\{/);
    expect(actions).toMatch(/hubLength: netDims\.length,/);
    expect(actions).not.toMatch(/hubLength: preferShipOverLegacyDim\(r\.hubLength, r\.shipLengthIn\)/);
    expect(actions).toMatch(/shipFreightAutoDerived: catalog_ship_profiles\.freight_auto_derived/);
    // Variation dims + labels for the Woo push come from those same net hub* fields.
    expect(actions).toMatch(/lengthIn: s\.hubLength \? Number\(s\.hubLength\) : null,/);
  });
});

/* ───────────────────────────────────────────────── +8 backfill prevention */

describe("\"Use Woo\" backfill and hydrate never write crate size into net build dims", () => {
  const HUB: HubRowSnapshot = {
    id: "ocean-ott-72",
    globalSku: "FIN-OCN-OTT-72X22",
    wooSku: "FIN-OCN-OTT-72X22",
    productName: "Ocean Ottoman 72 x 22",
    storefrontDisplayTitle: "Ocean Ottoman",
    marketingDescription: null,
    seoDescription: null,
    slug: "ocean-ottoman",
    aluminumMsrp: 1890,
    imageUrl: null,
    galleryImageUrls: [],
    model3dGlbUrl: null,
    model3dUsdzUrl: null,
    isWebVisible: true,
    syncToWoo: true,
    collectionLabel: "Ocean",
    drawingSection: "Seating",
    overallWidthIn: null,
    overallDepthIn: null,
    overallHeightIn: null,
    netWeightLbs: null,
    operatorLockedFields: [],
    attributes: null,
  };
  const woo = (l: number, w: number, h: number, lb: number): WooProductSnapshot => ({
    wooProductId: 41001,
    sku: "FIN-OCN-OTT-72X22",
    name: "Ocean Ottoman",
    slug: "ocean-ottoman",
    regularPrice: 1890,
    description: null,
    shortDescription: null,
    imageUrl: null,
    galleryImageUrls: [],
    stockStatus: "instock",
    categoriesSummary: null,
    attributesSummary: null,
    dimensionsSummary: null,
    lengthIn: l,
    widthIn: w,
    heightIn: h,
    weightLb: lb,
    glbUrl: null,
    usdzUrl: null,
    productType: "simple",
    variations: [],
  });
  const dimsField = (w: WooProductSnapshot) =>
    computeWooHubRowDiffs({ hub: HUB, woo: w, hubVariations: [] }).fields.find((f) => f.field === "dimensions_summary");

  it("crate detection: SKU + 4, build + 4, or equal to a crated profile", () => {
    expect(wooDimsLookCrated({ globalSku: "FIN-OCN-OTT-72X22", lengthIn: 76, widthIn: 26 })).toBe(true);
    expect(wooDimsLookCrated({ globalSku: "FIN-OCN-OTT-72X22", lengthIn: 72, widthIn: 22 })).toBe(false);
    expect(wooDimsLookCrated({ globalSku: "FIN-TJM-TAB", lengthIn: 22, widthIn: 22, overallWidthIn: 18, overallDepthIn: 18 })).toBe(true);
    expect(
      wooDimsLookCrated({ globalSku: "FIN-TJM-TAB", lengthIn: 22, widthIn: 22, ship: { lengthIn: 22, widthIn: 22, basis: "crated" } }),
    ).toBe(true);
  });

  it("fill-empty Use Woo is refused for crate-size Woo dims, still allowed for net Woo dims", () => {
    const crate = dimsField(woo(76, 26, 20, 71));
    expect(crate?.differs).toBe(true);
    expect(crate?.acceptAllowed).toBe(false);
    const net = dimsField(woo(72, 22, 16, 63));
    expect(net?.acceptAllowed).toBe(true);
  });

  it("apply + hydrate paths carry the same guard (no +8 compounding)", () => {
    const disc = read("src/server/ecommerce/woo-row-discrepancy.ts");
    expect(disc).toMatch(/dimensions_summary_refused = "woo_dims_are_crate_size"/);
    expect(disc).toMatch(/applied\.pop\(\);/);
    const hydrate = read("scripts/ops/hydrate-full-catalog-ssot-v180.ts");
    expect(hydrate).toMatch(/wooDimsLookCrated\(\{/);
    expect(hydrate).toMatch(/woo_dims_crate_rebased_to_net/);
    // Re-deriving freight from the rebased net size reproduces the crate, not crate + 4.
    const rebased = deriveFreightFromBuildDims({ overallWidthIn: 76 - 4, overallDepthIn: 26 - 4, overallHeightIn: 20 - 4, netWeightLbs: 63 });
    expect([rebased.lengthIn, rebased.widthIn, rebased.heightIn, rebased.weightLb]).toEqual([76, 26, 20, 71]);
  });

  it("Phase 0d commit itself added no SQL migrations (journal / schema stay 0094 until Phase 1)", () => {
    let changed: string[] = [];
    try {
      // Compare the 0d commit to its parent, not the working tree: Phase 1 stacks 0095 on 0526d93.
      changed = execSync("git diff --name-only 0526d93^ 0526d93", { cwd: ROOT, encoding: "utf8" })
        .split(/\r?\n/)
        .filter(Boolean);
    } catch {
      return; // not a git checkout (CI tarball): nothing to compare
    }
    expect(changed.filter((f) => /src\/server\/db\/(?:migrations\/|schema\.ts)/.test(f))).toEqual([]);
  });
});

/* ─────────────────────────────────────── stash@{0} remains intact after Phase 1 restore */

describe("phase1-wip-before-phase0c stash stays intact after restore", () => {
  const stashRef = (() => {
    try {
      const list = execSync("git stash list", { cwd: ROOT, encoding: "utf8" });
      const line = list.split(/\r?\n/).find((l) => l.includes("phase1-wip-before-phase0c"));
      return line ? line.split(":")[0]!.trim() : null;
    } catch {
      return null;
    }
  })();

  it.skipIf(!stashRef)("stash@{0} is still listed and its untracked Phase 1 files are restored", () => {
    const list = execSync("git stash list", { cwd: ROOT, encoding: "utf8" });
    expect(list).toMatch(/phase1-wip-before-phase0c/);
    const untracked = execSync(`git ls-tree -r --name-only "${stashRef}^3"`, { cwd: ROOT, encoding: "utf8" })
      .split(/\r?\n/)
      .filter(Boolean);
    expect(untracked.length).toBeGreaterThan(0);
    for (const f of untracked) {
      const target = f === "docs/runbooks/DLQ_65_CLEARANCE.md" ? "docs/RUNBOOK.md" : f;
      expect(fs.existsSync(path.join(ROOT, target)), f).toBe(true);
    }
  });
});
