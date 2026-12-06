/**
 * Strike J — family-variants-builder-and-dekton-swatch-truth
 *
 *  1. Dekton master mapping (all 6 stones) + anti-synthetic-wave / sharpness detector.
 *  2. `[Fin-...]` case-insensitive Website Family grouping.
 *  3. WebsiteFamilyCards axis logic (Size vs Configuration) incl. hydrated columns.
 *  4. `addFamilyVariantSkusAction` SKU generation, collision guard, inheritance.
 *  5. Filter guidance banner + single policy line.
 */
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  FORBIDDEN_LUMINA_SHA_PREFIXES,
  NO_MASTER_PLACEHOLDER_SKUS,
  RAW_FINISH_SPECS,
} from "../scripts/ops/lib/dekton-master-map";
import {
  detectPollutedSwatchFrame,
  detectSwatchEdgeBorderOrSliver,
} from "../scripts/ops/lib/swatch-pollution-detect";
import {
  detectSyntheticWaveOrGradient,
  measureSwatchSharpness,
} from "../scripts/ops/lib/swatch-sharpness-detect";
import { ECOMMERCE_32_FINISHES } from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  buildFamilyVariantRowPayloads,
  configPlanFor,
  deriveFamilyStem,
  inheritedFamilySummary,
  planFamilyVariants,
  previewFamilyVariantSkus,
  suggestStartingMsrp,
  type FamilySeedBundle,
} from "@/server/ecommerce/family-variant-builder-pure";
import { deriveFreightFromBuildDims } from "@/server/ecommerce/build-dims";
import { deriveCleanFamilyTitle } from "@/server/ecommerce/title-clean";
import {
  buildWebsiteFamilyCards,
  stripFinBrackets,
  websiteFamilyKeyFor,
  type WebsiteFamilySourceRow,
} from "@/server/ecommerce/website-families";
import WebsiteFamilyCards from "@/app/embed/admin/master-catalog/ecommerce/WebsiteFamilyCards";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const HIGH_REZ = "C:\\Workspace\\ccpatio-media-staging\\HighRezImages";

/* ───────────────────────── synthetic pixel helpers ───────────────────────── */

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(r: () => number): number {
  const u = Math.max(r(), 1e-9);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
}

function makeRgb(
  w: number,
  h: number,
  fn: (x: number, y: number, r: () => number) => [number, number, number],
  seed = 7,
): Buffer {
  const r = rng(seed);
  const buf = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [rr, gg, bb] = fn(x, y, r);
      const i = (y * w + x) * 3;
      buf[i] = Math.max(0, Math.min(255, Math.round(rr)));
      buf[i + 1] = Math.max(0, Math.min(255, Math.round(gg)));
      buf[i + 2] = Math.max(0, Math.min(255, Math.round(bb)));
    }
  }
  return buf;
}

const N = 256;

describe("1 · Dekton mapping, sharpness + anti-synthetic-wave detector", () => {
  const EXPECTED: Record<string, { raw: string; identity: RegExp }> = {
    "DKT-EDORA": { raw: "Dekton/PV205008.JPG", identity: /ivory.*golden-brown/i },
    "DKT-AURA": { raw: "Dekton/PV204981.JPG", identity: /white.*marble/i },
    "DKT-STRATO": { raw: "Dekton/PV204977.JPG", identity: /grey cement/i },
    "DKT-ALDEM": { raw: "Dekton/PV204994.JPG", identity: /grey-taupe.*wood/i },
    "DKT-LUMINA": { raw: "Dekton/PV205002.JPG", identity: /warm taupe/i },
    "DKT-NILIUM": { raw: "Dekton/PV104825 copy.jpg", identity: /silver-cream/i },
  };

  it("maps all 6 DKT-* roster stones to their visually verified raw masters", () => {
    const dektons = ECOMMERCE_32_FINISHES.filter((f) => f.family === "dekton").map((f) => f.sku);
    expect(dektons.sort()).toEqual(Object.keys(EXPECTED).sort());
    const rawFiles = new Set<string>();
    for (const [sku, exp] of Object.entries(EXPECTED)) {
      const spec = RAW_FINISH_SPECS.find((s) => s.sku === sku);
      expect(spec, sku).toBeTruthy();
      expect(spec!.rawFile).toBe(exp.raw);
      expect(spec!.identity).toMatch(exp.identity);
      rawFiles.add(spec!.rawFile);
      // Roster display name drives the stored display_name (Entzo keeps the DKT-EDORA key).
      const def = ECOMMERCE_32_FINISHES.find((f) => f.sku === sku)!;
      expect(spec!.displayName).toBe(def.displayName);
      // Crop is a clean square fully inside the raw frame.
      const { left, top, width, height } = spec!.crop;
      expect(width).toBe(height);
      expect(width).toBeGreaterThanOrEqual(2048);
      expect(left + width).toBeLessThanOrEqual(spec!.rawWidth);
      expect(top + height).toBeLessThanOrEqual(spec!.rawHeight);
      // STN-DKT-* alias rows mirror the canonical URLs.
      expect(spec!.aliasSkus.some((a) => a.startsWith("STN-DKT-"))).toBe(true);
    }
    // One distinct master per stone: Aura/Strato/Aldem/Entzo/Nilium/Lumina can never swap again.
    expect(rawFiles.size).toBe(6);
    expect(FORBIDDEN_LUMINA_SHA_PREFIXES.some((p) => "db7cb5bcfc43".startsWith(p))).toBe(true);
  });

  it("flags noise-free diagonal sine waves (the fake DKT-LUMINA)", () => {
    const wave = makeRgb(N, N, (x, y) => {
      const v = 78 + 38 * Math.sin((x + y) / 22);
      return [v, v, v + 4];
    });
    const res = detectSyntheticWaveOrGradient(wave, N, N);
    expect(res.flagged).toBe(true);
    expect(["synthetic_wave", "synthetic_gradient", "noise_free_pattern"]).toContain(res.kind);
    expect(res.metrics.noiseFloorP10).toBeLessThan(1.5); // 8-bit rounding only — no photographic grain
  });

  it("flags noise-free radial gradients / vignettes (the fake PWD-FANUC-GRAY)", () => {
    const grad = makeRgb(N, N, (x, y) => {
      const d = Math.hypot(x - N / 2, y - N / 2) / (N / 2);
      const v = 190 - 90 * d * d;
      return [v, v, v + 2];
    });
    const res = detectSyntheticWaveOrGradient(grad, N, N);
    expect(res.flagged).toBe(true);
  });

  it("flags grain-poor wave overlays (stripe + faint dither, like the fake Ultraleathers)", () => {
    const overlay = makeRgb(N, N, (x, y, r) => {
      const v = 200 + 14 * Math.sin((2 * Math.PI * 2 * (x + y)) / N) + gauss(r) * 0.15;
      return [v, v - 4, v - 14];
    });
    expect(detectSyntheticWaveOrGradient(overlay, N, N).flagged).toBe(true);
  });

  it("passes real photographic textures (stone speckle + sensor noise)", () => {
    const stone = makeRgb(N, N, (x, y, r) => {
      const speck = r() < 0.025 ? -55 : 0;
      const v = 150 + gauss(r) * 9 + speck;
      return [v, v + 1, v + 3];
    });
    const res = detectSyntheticWaveOrGradient(stone, N, N);
    expect(res.flagged).toBe(false);
    expect(res.metrics.noiseFloorP10).toBeGreaterThan(1.5);
  });

  it("passes real woven fabric (high-frequency weave)", () => {
    const weave = makeRgb(N, N, (x, y, r) => {
      const v = 128 + (((x >> 1) + (y >> 1)) % 2 ? 22 : -22) + gauss(r) * 4;
      return [v, v - 3, v - 8];
    });
    expect(detectSyntheticWaveOrGradient(weave, N, N).flagged).toBe(false);
  });

  it("passes a smooth real photo with light sensor noise (smooth taupe stone)", () => {
    const taupe = makeRgb(N, N, (x, y, r) => {
      const v = 112 + (x / N) * 6 + gauss(r) * 1.6;
      return [v + 8, v, v - 10];
    });
    expect(detectSyntheticWaveOrGradient(taupe, N, N).flagged).toBe(false);
  });

  it("reports a pure flat solid as a flat placeholder, not as a wave", () => {
    const flat = makeRgb(N, N, () => [196, 168, 130]);
    const res = detectSyntheticWaveOrGradient(flat, N, N);
    expect(res.flagged).toBe(false);
    expect(res.flatSolid).toBe(true);
    expect(measureSwatchSharpness(flat, N, N).lapMean).toBeLessThan(0.1);
  });

  it("rejects tiny / short buffers safely", () => {
    expect(detectSyntheticWaveOrGradient(Buffer.alloc(10), 4, 4).flagged).toBe(false);
  });

  // Real masters: only runs on the workstation that holds the 8640x5760 DSLR files.
  for (const spec of RAW_FINISH_SPECS) {
    const abs = path.join(HIGH_REZ, spec.rawFile);
    it.skipIf(!fs.existsSync(abs))(
      `${spec.sku} raw-master crop is sharp, un-synthetic and border-free`,
      async () => {
        const { data, info } = await sharp(abs, { limitInputPixels: false })
          .rotate()
          .extract(spec.crop)
          .resize(768, 768, { kernel: "lanczos3" })
          .removeAlpha()
          .toColourspace("srgb")
          .raw()
          .toBuffer({ resolveWithObject: true });
        expect(detectSyntheticWaveOrGradient(data, info.width, info.height).flagged).toBe(false);
        expect(
          detectPollutedSwatchFrame(data, info.width, info.height, { maxInsetFrac: 0.12, minStepLuma: 14 })
            .polluted,
        ).toBe(false);
        expect(detectSwatchEdgeBorderOrSliver(data, info.width, info.height).flagged).toBe(false);
      },
      120_000,
    );
  }

  it("placeholder policy: only master-less finishes (4 Ultraleather + Gray) may be flat placeholders", () => {
    expect([...NO_MASTER_PLACEHOLDER_SKUS].sort()).toEqual(
      ["FAB-BEA-ULT", "FAB-BLA-MOO", "FAB-SAV-ULT", "FAB-SNO-CAP", "PWD-FANUC-GRAY"].sort(),
    );
    const script = read("scripts/ops/remediate-dekton-swatches-and-family-grouping.ts");
    expect(script).toContain("--apply");
    expect(script).toContain("await closeDb()");
    expect(script).toContain("process.exit(");
    expect(script).toContain('cacheControl: "31536000"');
    expect(script).toContain("quality: 92");
    expect(script).toContain("quality: 90");
    expect(script).toContain('kernel: "lanczos3"');
    expect(script).toContain("finish_intake");
    expect(script).toContain("writePortalAuditEntry");
    expect(script).toContain(String.raw`\[fin-`);
    expect(script).not.toMatch(/\b(?:DROP|TRUNCATE)\s+(?:TABLE|DATABASE|SCHEMA)/i);
  });
});

describe("2 · [Fin-...] case-insensitive family grouping", () => {
  const bravada = (sku: string, name: string, extra: Partial<WebsiteFamilySourceRow> = {}) =>
    ({ globalSku: sku, productName: name, storefrontDisplayTitle: null, ...extra }) as WebsiteFamilySourceRow;

  it("strips [FIN-…] in any casing", () => {
    expect(stripFinBrackets('Bravada Coffee Table [Fin-Brv-Cof-Tab-28X42]')).toBe("Bravada Coffee Table");
    expect(stripFinBrackets("X [FIN-A-1] Y [fin-b-2]")).toBe("X Y");
    expect(deriveCleanFamilyTitle('BRAVADA COFFEE TABLE 28" x 42" x 17" [Fin-Brv-Cof-Tab-28X42]')).toBe(
      "Bravada Coffee Table",
    );
  });

  it("groups FIN-BRV-COF-TAB-28X42 inside the Bravada Coffee Table family (never stranded)", () => {
    const clean = websiteFamilyKeyFor({
      globalSku: "FIN-BRV-COF-TAB-36X36",
      productName: 'Bravada Coffee Table 36" X 36"',
      storefrontDisplayTitle: 'Bravada Coffee Table 36" X 36"',
    });
    for (const name of [
      'BRAVADA COFFEE TABLE 28" x 42" x 17" [FIN-BRV-COF-TAB-28X42]',
      'BRAVADA COFFEE TABLE 28" x 42" x 17" [Fin-Brv-Cof-Tab-28X42]',
      'BRAVADA COFFEE TABLE 28" x 42" x 17" [fin-brv-cof-tab-28x42]',
    ]) {
      expect(
        websiteFamilyKeyFor({ globalSku: "FIN-BRV-COF-TAB-28X42", productName: name, storefrontDisplayTitle: null }),
      ).toBe(clean);
    }
    // Bracket only on the storefront title is scrubbed too.
    expect(
      websiteFamilyKeyFor({
        globalSku: "FIN-BRV-COF-TAB-28X42",
        productName: "",
        storefrontDisplayTitle: "Bravada Coffee Table [Fin-Brv-Cof-Tab-28X42]",
      }),
    ).toBe(clean);

    const cards = buildWebsiteFamilyCards([
      bravada("FIN-BRV-COF-TAB-28X42", 'BRAVADA COFFEE TABLE 28" x 42" x 17" [Fin-Brv-Cof-Tab-28X42]'),
      bravada("FIN-BRV-COF-TAB-36X56", 'BRAVADA COFFEE TABLE 36" x 56" x 17" [FIN-BRV-COF-TAB-36X56]'),
      bravada("FIN-BRV-COF-TAB-42X56", 'BRAVADA COFFEE TABLE 42" x 56" x 17"'),
      bravada("FIN-BRV-COF-TAB-36X36", 'Bravada Coffee Table 36" X 36"'),
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.familyTitle).toBe("Bravada Coffee Table");
    expect(cards[0]!.familyTitle).not.toMatch(/\[fin/i);
    expect(cards[0]!.familyKey).not.toMatch(/\[fin/i);
    expect(cards[0]!.children.map((c) => c.globalSku)).toContain("FIN-BRV-COF-TAB-28X42");
    expect(cards[0]!.axisMode).toBe("size_only");
  });

  it("title-clean strips brackets before parsing and the scrub SQL is case-insensitive", () => {
    const script = read("scripts/ops/remediate-dekton-swatches-and-family-grouping.ts");
    expect(script).toContain("storefront_display_title");
    expect(script).toContain("'gi'");
    expect(read("src/server/ecommerce/title-clean.ts")).toContain("/\\[fin-[^\\]]*\\]/gi");
    expect(read("src/server/ecommerce/website-families.ts")).toContain("/\\[fin-[^\\]]*\\]/gi");
  });
});

describe("3 · WebsiteFamilyCards Size vs Configuration axes", () => {
  const row = (
    sku: string,
    name: string,
    extra: Partial<WebsiteFamilySourceRow> = {},
  ): WebsiteFamilySourceRow => ({
    globalSku: sku,
    productName: name,
    storefrontDisplayTitle: null,
    miaApproved: true,
    aluminumMsrpValue: 1000,
    ...extra,
  });

  const simple = [
    row("FIN-OCN-MIN-LOV-48X34", 'OCEAN MINI LOVESEAT 48" x 34" x 31" BH [FIN-OCN-MIN-LOV-48X34]', {
      overallWidthIn: "48",
      overallDepthIn: "34",
      overallHeightIn: "31",
    }),
  ];
  const sizeOnly = [72, 84, 96].map((len) =>
    row(`FIN-WFT-DIN-BCH-${len}X22`, `DINING BENCH w/NO ARMS ${len}" x 22" x 18" SH [FIN-WFT-DIN-BCH-${len}X22]`),
  );
  const twoAxis = [84, 96].flatMap((len) => [
    row(`FIN-BRV-COR-${len}-LS`, `BRAVADA CORNER SOFA ${len}" Left-Side Facing`),
    row(`FIN-BRV-COR-${len}-RS`, `BRAVADA CORNER SOFA ${len}" Right-Side Facing`),
  ]);
  const configOnly = [
    row("FIN-TJM-MIS-LAYLO-4R", 'LAYLO LOUNGER W/4" RISERS'),
    row("FIN-TJM-MIS-LAYLO-NR", "LAYLO LOUNGER, NO RISERS"),
  ];

  it("1-SKU Simple: static spec pill, no dropdowns", () => {
    const [card] = buildWebsiteFamilyCards(simple);
    expect(card!.axisMode).toBe("simple");
    expect(card!.specLabel).toBe('48" × 34" × 31"');
    const html = renderToStaticMarkup(React.createElement(WebsiteFamilyCards, { rows: simple }));
    expect(html).toContain("website-family-spec-");
    expect(html).toContain("48&quot; × 34&quot; × 31&quot;");
    expect(html).not.toContain("website-family-size-ocean");
    expect(html).not.toMatch(/website-family-(size|config)-/);
    expect(html).not.toContain("<select");
  });

  it("Size-only variable family: SIZE dropdown, CONFIGURATION hidden, configuration never copies size", () => {
    const [card] = buildWebsiteFamilyCards(sizeOnly);
    expect(card!.axisMode).toBe("size_only");
    expect(card!.sizeOptions).toEqual(['72" × 22"', '84" × 22"', '96" × 22"']);
    expect(card!.configurationOptions).toEqual(["Armless"]);
    for (const c of card!.children) {
      expect(c.configurationLabel).toBe("Armless");
      expect(c.configurationLabel).not.toBe(c.sizeLabel);
    }
    const html = renderToStaticMarkup(React.createElement(WebsiteFamilyCards, { rows: sizeOnly }));
    expect(html).toMatch(/website-family-size-/);
    expect(html).not.toMatch(/website-family-config-/);
    expect(html).toContain("Size");
    expect(html).not.toContain("Configuration<select");
  });

  it("Size-only family with no second axis keeps configuration empty (never copies sizeLabel)", () => {
    const rows = [72, 96].map((len) => row(`FIN-X-TAB-${len}`, `GRAND TABLE ${len}" x 40" x 30"`));
    const [card] = buildWebsiteFamilyCards(rows);
    expect(card!.axisMode).toBe("size_only");
    expect(card!.configurationOptions).toEqual([]);
    expect(card!.children.every((c) => c.configurationLabel == null)).toBe(true);
    expect(card!.children[0]!.sizeConfigLabel).toBe('72" × 40"');
  });

  it("2-axis variable family: SIZE and CONFIGURATION both render", () => {
    const [card] = buildWebsiteFamilyCards(twoAxis);
    expect(card!.axisMode).toBe("two_axis");
    expect(card!.sizeOptions).toEqual(['84"', '96"']);
    expect(card!.configurationOptions).toEqual(["Left-Side", "Right-Side"]);
    expect(card!.variationSummary).toMatch(/Left\/Right|Orientation/i);
    const html = renderToStaticMarkup(React.createElement(WebsiteFamilyCards, { rows: twoAxis }));
    expect(html).toMatch(/website-family-size-/);
    expect(html).toMatch(/website-family-config-/);
    expect(card!.children.map((c) => c.sizeConfigLabel)).toContain('84" · Left-Side');
  });

  it("2-axis barstool family: sizes × Counter / Bar Height", () => {
    const rows = [
      row("FIN-FLY-CNT-BST-18X18-CNT", 'FLY LEG BARSTOOL (COUNTER HEIGHT) 18" x 18" x 24" SH'),
      row("FIN-FLY-BAR-BST-18X18-BAR", 'FLY LEG BARSTOOL (BAR HEIGHT) 18" x 18" x 30" SH'),
      row("FIN-FLY-CNT-BST-20X20-CNT", 'FLY LEG BARSTOOL (COUNTER HEIGHT) 20" x 20" x 24" SH'),
      row("FIN-FLY-BAR-BST-20X20-BAR", 'FLY LEG BARSTOOL (BAR HEIGHT) 20" x 20" x 30" SH'),
    ];
    const [card] = buildWebsiteFamilyCards(rows);
    expect(card!.axisMode).toBe("two_axis");
    expect(card!.configurationOptions).toEqual(["Bar Height", "Counter Height"]);
    expect(card!.sizeOptions).toEqual(['18" × 18"', '20" × 20"']);
  });

  it("Configuration-only family (Laylo No Risers vs With 4\" Risers): CONFIGURATION only", () => {
    const cards = buildWebsiteFamilyCards(configOnly);
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    expect(card.axisMode).toBe("config_only");
    expect(card.sizeOptions).toEqual([]);
    expect(card.configurationOptions).toEqual(["No Risers", 'With 4" Risers']);
    // The 4" riser height is a configuration, never mistaken for a size.
    expect(card.children.every((c) => c.sizeLabel == null)).toBe(true);
    const html = renderToStaticMarkup(React.createElement(WebsiteFamilyCards, { rows: configOnly }));
    expect(html).toMatch(/website-family-config-/);
    expect(html).not.toMatch(/website-family-size-/);
  });

  it("child rows render hydrated KATANA VARIANT, BUILD DIMS, distinct CRATE DIMS, media + Edit", () => {
    const rows: WebsiteFamilySourceRow[] = [
      row("FIN-BRV-ARM-SOF-108X34", 'BRAVADA ARMLESS SOFA 108" x 34" x 31" BH', {
        overallWidthIn: "108",
        overallDepthIn: "34",
        overallHeightIn: "31",
        shipLengthIn: "112",
        shipWidthIn: "38",
        shipHeightIn: "35",
        shipWeightLb: "240",
        katanaVariantId: 4242,
        katanaMatchedSku: "KAT-ARM-SOF-108",
        katanaMatchedName: "Armless Sofa 108",
        imageUrl: "https://cdn.example/sofa.jpg",
        model3dGlbUrl: "https://cdn.example/sofa.glb",
        id: "listing-1",
      }),
      row("FIN-BRV-ARM-SOF-120X34", 'BRAVADA ARMLESS SOFA 120" x 34" x 31" BH', {
        overallWidthIn: "120",
        overallDepthIn: "34",
        overallHeightIn: "31",
        shipLengthIn: "124",
        shipWidthIn: "38",
        shipHeightIn: "35",
        shipWeightLb: "265",
        id: "listing-2",
      }),
    ];
    const [card] = buildWebsiteFamilyCards(rows);
    const first = card!.children[0]!;
    expect(first.katanaVariantId).toBe("4242");
    expect(first.katanaMatchedSku).toBe("KAT-ARM-SOF-108");
    expect(first.buildDimsLabel).toBe('108" × 34" × 31"');
    expect(first.crateDimsLabel).toBe('112" × 38" × 35" · 240 lbs');
    expect(first.crateDimsLabel).not.toBe(first.buildDimsLabel);
    expect(card!.children[1]!.crateDimsLabel).toBe('124" × 38" × 35" · 265 lbs');
    expect(card!.children[1]!.crateDimsLabel).not.toBe(card!.children[1]!.buildDimsLabel);

    let opened: string | null = null;
    const html = renderToStaticMarkup(
      React.createElement(WebsiteFamilyCards, {
        rows,
        defaultOpen: true,
        onOpenChild: (sku: string) => {
          opened = sku;
        },
        onAddVariant: () => undefined,
      }),
    ).replace(/&quot;/g, '"');
    expect(opened).toBeNull();
    expect(html).toContain("Size / Config");
    expect(html).not.toMatch(/>Config</);
    expect(html).toContain("#4242 · KAT-ARM-SOF-108");
    expect(html).toContain('108" × 34" × 31"');
    expect(html).toContain('112" × 38" × 35" · 240 lbs');
    expect(html).toContain(">Photo<");
    expect(html).toContain(">3D<");
    expect(html).toContain(">Edit<");
    expect(html).toContain("Add Size / Arm / Left-Right");
    expect(html).toContain("add-variant");
  });

  it("WebsiteFamilyCards wires Add Size / Config next to Sync Family and keeps loading guard", () => {
    const src = read("src/app/embed/admin/master-catalog/ecommerce/WebsiteFamilyCards.tsx");
    const addIdx = src.indexOf("onAddVariant ? (");
    const syncIdx = src.indexOf("onSyncFamily ? (");
    expect(addIdx).toBeGreaterThan(-1);
    expect(addIdx).toBeLessThan(syncIdx);
    expect(src).toContain("Size / Config");
    expect(src.indexOf("if (loading && rows.length === 0)")).toBeLessThan(src.indexOf("if (cards.length === 0)"));
  });
});

describe("4 · addFamilyVariantSkusAction SKU generation, collision guard, inheritance", () => {
  const seed = {
    globalSku: "FIN-BRV-ARM-SOF-96X34",
    productName: 'BRAVADA ARMLESS SOFA 96" x 34" x 31" BH [FIN-BRV-ARM-SOF-96X34]',
    storefrontDisplayTitle: 'Bravada Armless Sofa 96" × 34" × 31"',
  };
  const none = { skus: new Set<string>() };

  const mint = (mode: Parameters<typeof configPlanFor>[0], over: Record<string, unknown> = {}) => {
    const res = planFamilyVariants(seed, { widthIn: 108, depthIn: 34, heightIn: 31, configMode: mode, ...over }, none);
    if (!res.ok) throw new Error(res.error);
    return res;
  };

  it("derives the family stem by stripping size / facing / height suffixes", () => {
    expect(deriveFamilyStem("FIN-BRV-ARM-SOF-96X34")).toBe("FIN-BRV-ARM-SOF");
    expect(deriveFamilyStem("FIN-BRV-COR-84X36-LS")).toBe("FIN-BRV-COR");
    expect(deriveFamilyStem("FIN-BRK-BAR-TAB-36X36-BAR")).toBe("FIN-BRK-BAR-TAB");
  });

  it("standard → FIN-BRV-ARM-SOF-108X34", () => {
    const res = mint("standard");
    expect(res.variants.map((v) => v.sku)).toEqual(["FIN-BRV-ARM-SOF-108X34"]);
    expect(res.variants[0]!.configLabel).toBeNull();
    expect(res.variants[0]!.sizeLabel).toBe('108" × 34"');
  });

  it("ls / rs → -LS / -RS", () => {
    expect(mint("ls").variants.map((v) => v.sku)).toEqual(["FIN-BRV-ARM-SOF-108X34-LS"]);
    expect(mint("rs").variants.map((v) => v.sku)).toEqual(["FIN-BRV-ARM-SOF-108X34-RS"]);
  });

  it("ls_rs_pair mints BOTH -LS and -RS in one click", () => {
    const res = mint("ls_rs_pair");
    expect(res.variants.map((v) => v.sku)).toEqual([
      "FIN-BRV-ARM-SOF-108X34-LS",
      "FIN-BRV-ARM-SOF-108X34-RS",
    ]);
    expect(res.variants.map((v) => v.configLabel)).toEqual(["Left-Side", "Right-Side"]);
    expect(previewFamilyVariantSkus(seed, { widthIn: 108, depthIn: 34, configMode: "ls_rs_pair" })).toHaveLength(2);
  });

  it("counter / bar swap the height-tier token and suffix", () => {
    const tableSeed = {
      globalSku: "FIN-BRK-BAR-TAB-36X36-BAR",
      productName: 'STAR LEG TABLE (BAR HEIGHT) 36" x 36" x 42" [FIN-BRK-BAR-TAB-36X36-BAR]',
      storefrontDisplayTitle: null,
    };
    const counter = planFamilyVariants(tableSeed, { widthIn: 42, depthIn: 42, heightIn: 36, configMode: "counter" }, none);
    expect(counter.ok && counter.variants[0]!.sku).toBe("FIN-BRK-CNT-TAB-42X42-CNT");
    const bar = planFamilyVariants(tableSeed, { widthIn: 42, depthIn: 42, heightIn: 42, configMode: "bar" }, none);
    expect(bar.ok && bar.variants[0]!.sku).toBe("FIN-BRK-BAR-TAB-42X42-BAR");
    expect(counter.ok && counter.variants[0]!.productName).toContain("(Counter Height)");
    expect(counter.ok && counter.variants[0]!.configLabel).toBe("Counter Height");
  });

  it("round sizes mint a single-diameter token", () => {
    const res = planFamilyVariants(
      { globalSku: "FIN-OCN-SID-TAB-36", productName: 'OCEAN ROUND SIDE TABLE 36" Diameter', storefrontDisplayTitle: null },
      { diameterIn: 48, heightIn: 17, configMode: "standard" },
      none,
    );
    expect(res.ok && res.variants[0]!.sku).toBe("FIN-OCN-SID-TAB-48");
    expect(res.ok && res.variants[0]!.sizeLabel).toBe('48" Round');
  });

  it("minted names group into the exact same Website Family card as the seed", () => {
    for (const mode of ["standard", "ls", "rs", "ls_rs_pair"] as const) {
      const res = mint(mode);
      const seedKey = websiteFamilyKeyFor(seed);
      expect(res.familyKey).toBe(seedKey);
      for (const v of res.variants) {
        expect(v.storefrontDisplayTitle).not.toMatch(/\[fin/i);
        expect(
          websiteFamilyKeyFor({ globalSku: v.sku, productName: v.productName, storefrontDisplayTitle: v.storefrontDisplayTitle }),
        ).toBe(seedKey);
      }
    }
  });

  it("collision guard refuses duplicates instead of silently suffixing", () => {
    const res = planFamilyVariants(
      seed,
      { widthIn: 108, depthIn: 34, configMode: "ls_rs_pair" },
      { skus: new Set(["FIN-BRV-ARM-SOF-108X34-RS"]) },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.collisions).toEqual(["FIN-BRV-ARM-SOF-108X34-RS"]);
      expect(res.error).toMatch(/already exists/i);
    }
    const nameHit = planFamilyVariants(seed, { widthIn: 108, depthIn: 34, heightIn: 31, configMode: "standard" }, {
      skus: new Set(),
      productNames: new Set([mint("standard").variants[0]!.productName.toUpperCase()]),
    });
    expect(nameHit.ok).toBe(false);
  });

  it("requires a size and a canonical FIN-* seed; validates custom codes", () => {
    expect(planFamilyVariants(seed, { configMode: "standard" }, none).ok).toBe(false);
    expect(
      planFamilyVariants({ globalSku: "3P-KIN-HTR-X", productName: "Heater" }, { widthIn: 10, depthIn: 10, configMode: "standard" }, none).ok,
    ).toBe(false);
    expect(planFamilyVariants(seed, { widthIn: 108, depthIn: 34, configMode: "standard", customSkuOverride: "bad code" }, none).ok).toBe(false);
    const custom = planFamilyVariants(seed, { widthIn: 108, depthIn: 34, configMode: "standard", customSkuOverride: "fin-brv-arm-sof-108x34-xl" }, none);
    expect(custom.ok && custom.variants[0]!.sku).toBe("FIN-BRV-ARM-SOF-108X34-XL");
    const customPair = planFamilyVariants(seed, { widthIn: 108, depthIn: 34, configMode: "ls_rs_pair", customSkuOverride: "FIN-BRV-ARM-SOF-108X34" }, none);
    expect(customPair.ok && customPair.variants.map((v) => v.sku)).toEqual([
      "FIN-BRV-ARM-SOF-108X34-LS",
      "FIN-BRV-ARM-SOF-108X34-RS",
    ]);
  });

  const bundle: FamilySeedBundle = {
    listing: {
      id: "seed-1",
      globalSku: seed.globalSku,
      productName: seed.productName,
      storefrontDisplayTitle: seed.storefrontDisplayTitle,
      collectionLabel: "Bravada",
      drawingSection: "Seating",
      marketingDescription: "<p>Modular armless sofa</p>",
      constructionDetails: "Marine-grade aluminum",
      productArchetype: "sectional",
      geometryShape: "rectangular",
      sheetOrder: 120,
      aluminumMsrp: "3100",
      assignedAddons: [
        { addonSku: "ADD-PILLOW-SQ", enabled: true },
        { addonSku: "ADD-COVER", enabled: false },
      ],
      model3dMaterialSlots: [{ slot: "cushion", finishCategory: "fabric" }],
      tags: ["storefront-mint", "Cushion + Frame", '96" × 34"'],
    },
    mapping: {
      category: "Bravada",
      attributes: {
        surface_profile: "Cushion + Frame",
        mia_phase1_approved: false,
        katana_variant_id: "999",
        _ccpatio_katana_variant_id: "999",
        size_label: '96" × 34"',
        wood_note: "keep",
      },
    },
    fgc: { overallWidthIn: 96, overallDepthIn: 34, overallHeightIn: 31, netWeightLbs: 100, isWebVisible: true },
    ship: { lengthIn: 100, widthIn: 38, heightIn: 35, weightLb: 120 },
  };

  it("inherits family traits and derives crate dims + weight from build dims", () => {
    const input = {
      seedListingId: "seed-1",
      seedGlobalSku: seed.globalSku,
      widthIn: 108,
      depthIn: 34,
      heightIn: 31,
      configMode: "ls_rs_pair" as const,
      aluminumMsrp: 3495,
      katanaVariantId: 5150,
      katanaMatchedSku: "KAT-1",
    };
    const plan = mint("ls_rs_pair");
    const payloads = buildFamilyVariantRowPayloads(bundle, input, plan.variants);
    expect(payloads).toHaveLength(2);
    const freight = deriveFreightFromBuildDims({
      overallWidthIn: 108,
      overallDepthIn: 34,
      overallHeightIn: 31,
      netWeightLbs: 113, // 100 lb × (108×34)/(96×34)
    });
    for (const p of payloads) {
      // sku_mappings
      expect(p.skuMapping.item_type).toBe("finished_good");
      expect(p.skuMapping.is_active).toBe(true);
      expect(p.skuMapping.sync_to_woo).toBe(true);
      expect(p.skuMapping.product_origin).toBe("manufactured");
      expect(p.skuMapping.attributes.mia_phase1_approved).toBe(true);
      expect(p.skuMapping.attributes.surface_profile).toBe("Cushion + Frame");
      expect(p.skuMapping.attributes.wood_note).toBe("keep");
      expect(p.skuMapping.attributes.katana_variant_id).toBeUndefined();
      expect(p.skuMapping.attributes._ccpatio_katana_variant_id).toBeUndefined();
      // a LS/RS pair never shares one Katana variant
      expect(p.skuMapping.katana_variant_id).toBeNull();
      expect(p.logisticsProfile).toBeNull();
      // listing inherits copy, collection, archetype, add-ons, 3D slots
      expect(p.listing.collection_label).toBe("Bravada");
      expect(p.listing.marketing_description).toBe("<p>Modular armless sofa</p>");
      expect(p.listing.product_archetype).toBe("sectional");
      expect(p.listing.assigned_addons).toEqual(bundle.listing.assignedAddons);
      expect(p.listing.model_3d_material_slots).toEqual(bundle.listing.model3dMaterialSlots);
      expect(p.listing.tags).not.toContain('96" × 34"');
      expect(p.listing.woo_sku).toBe(p.sku);
      expect(p.listing.aluminum_msrp).toBe("3495");
      expect(p.listing.sheet_order).toBeGreaterThan(120);
      // build dims + freight
      expect(p.finishedGood.overall_width_in).toBe("108");
      expect(p.finishedGood.overall_depth_in).toBe("34");
      expect(p.finishedGood.msrp).toBe("3495");
      expect(p.shipProfile.length_in).toBe(String(freight.lengthIn));
      expect(p.shipProfile.width_in).toBe(String(freight.widthIn));
      expect(p.shipProfile.height_in).toBe(String(freight.heightIn));
      expect(p.shipProfile.weight_lb).toBe(String(freight.weightLb));
      expect(p.shipProfile.freight_auto_derived).toBe(true);
      expect(p.shipProfile.length_in).not.toBe(p.finishedGood.overall_width_in);
    }
    // Single SKU + Katana variant → bound with a logistics profile.
    const single = buildFamilyVariantRowPayloads(bundle, input, mint("standard").variants)[0]!;
    expect(single.skuMapping.katana_variant_id).toBe(5150);
    expect(single.skuMapping.katana_matched_sku).toBe("KAT-1");
    expect(single.logisticsProfile?.katana_variant_id).toBe(5150);
    expect(single.logisticsProfile?.variant_sku).toBe("FIN-BRV-ARM-SOF-108X34");
  });

  it("inherited summary pill + MSRP suggestion helpers", () => {
    expect(
      inheritedFamilySummary({
        collectionLabel: "Bravada",
        surfaceProfile: "Cushion + Frame",
        assignedAddons: bundle.listing.assignedAddons,
      }),
    ).toBe("Bravada · Cushion + Frame · 1 add-on");
    expect(suggestStartingMsrp(null, [1200, null, 1800])).toBe(1800);
    expect(suggestStartingMsrp(2495, [1200])).toBe(2495);
    expect(suggestStartingMsrp(null, [])).toBeNull();
  });

  it("server action, DB module, audit undo and modal are wired", () => {
    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    expect(actions).toContain("export async function addFamilyVariantSkusAction");
    expect(actions).toContain("resolvePortalSession(input.embedToken)");
    expect(actions).toMatch(/shipLengthIn\?: string \| null;/);

    const server = read("src/server/ecommerce/family-variant-builder.ts");
    expect(server).toContain("db.transaction");
    expect(server).toContain("findExistingSkuCollisions");
    expect(server).toContain('actionType: "product_family_variants_added"');
    expect(server).toContain("undoable: true");
    expect(server).toContain("catalog_ship_profiles");
    expect(server).toContain("logistics_profiles");

    const audit = read("src/server/ecommerce/portal-audit-log.ts");
    expect(audit).toContain("restoreCreatedFamilyVariants");
    expect(audit).toContain("created_family_variant_skus");

    const modal = read("src/app/embed/admin/master-catalog/ecommerce/AddFamilyVariantModal.tsx");
    for (const needle of [
      "Create &amp; Add to Family",
      "FAMILY_CONFIG_OPTIONS",
      "Width (in)",
      "Depth (in)",
      "Height (in)",
      "Diameter (in)",
      "Aluminum MSRP ($)",
      "add-variant-sku-preview",
      "add-variant-inherited-summary",
      "add-variant-custom-sku",
      "Katana match (optional)",
    ]) {
      expect(modal).toContain(needle);
    }
    const labels = read("src/server/ecommerce/family-variant-builder-pure.ts");
    for (const label of [
      "Standard (Size Only)",
      "Left-Side Facing (-LS)",
      "Right-Side Facing (-RS)",
      "Both Left & Right Pair (-LS & -RS)",
      'Counter Height (24" SH)',
      'Bar Height (30" SH)',
    ]) {
      expect(labels).toContain(label);
    }
    const portal = read("src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx");
    expect(portal).toContain("<AddFamilyVariantModal");
    expect(portal).toContain("onAddVariant={(family) => setAddVariantFamily(family)}");
    expect(portal).toContain("katanaMatchedSku: row.katanaMatchedSku ?? null");
    expect(portal).toContain("shipLengthIn: row.shipLengthIn ?? null");
  });
});

describe("5 · Portal guidance banner + single policy line", () => {
  const portal = read("src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx");

  it('blue filter guidance only shows on tab === "products" and never says "from Tab 1"', () => {
    expect(portal).toContain('{guidance && tab === "products" ? (');
    expect(portal).toContain("Filtered to products needing photos or dimensions.");
    expect(portal).not.toContain("from Tab 1");
    expect(portal).not.toContain("missing media/dims");
  });

  it("Finishes (32) shows ONE yellow policy line instead of repeating the sentence", () => {
    expect(portal).not.toContain("Canonical Mia Approved Aluminum MSRP");
    const banner = portal.match(/\{STOREFRONT_POLICY_BANNER\}/g) ?? [];
    expect(banner).toHaveLength(1);
    // The policy button now holds just the banner line (no second stacked span).
    const idx = portal.indexOf("{STOREFRONT_POLICY_BANNER}");
    const after = portal.slice(idx, idx + 120);
    expect(after).toMatch(/^\{STOREFRONT_POLICY_BANNER\}\s*<\/button>/);
  });
});

describe("6 · Prior-phase guard rails", () => {
  it("phase.lock stays inside allowed_files and BOM-free", () => {
    const raw = fs.readFileSync(path.join(ROOT, ".cursor/phase.lock"));
    expect(raw[0]).not.toBe(0xef);
    const lock = JSON.parse(raw.toString("utf8"));
    expect(typeof lock.phase_id).toBe("string");
    expect(lock.phase_id.length).toBeGreaterThan(0);
    expect(Array.isArray(lock.allowed_files)).toBe(true);
    expect(lock.allowed_files.length).toBeGreaterThan(0);
    expect(lock.allowed_files).not.toContain(".env");
  });
});
