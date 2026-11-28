import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { detectPollutedSwatchFrame } from "../scripts/ops/lib/swatch-pollution-detect";
import {
  buildInventoryMediaContext,
  cleanFinishNameTokens,
  resolveInventoryMedia,
} from "@/server/showroom/resolve-inventory-media";
import { websiteFamilyKeyFor } from "@/server/ecommerce/website-families";

const ROOT = process.cwd();
function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

/** Deterministic PRNG for pollution fixtures. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}

function make(
  w: number,
  h: number,
  pixel: (x: number, y: number, noise: number) => [number, number, number],
): Buffer {
  const rand = rng(42);
  const buf = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = pixel(x, y, rand() - 0.5);
      const i = (y * w + x) * 3;
      buf[i] = Math.max(0, Math.min(255, Math.round(r)));
      buf[i + 1] = Math.max(0, Math.min(255, Math.round(g)));
      buf[i + 2] = Math.max(0, Math.min(255, Math.round(b)));
    }
  }
  return buf;
}

describe("contrast-media-audit-remediation", () => {
  describe("Fix 1 · Metal-White contrast (no invisible white-on-white)", () => {
    const files = [
      "src/app/embed/admin/master-catalog/ecommerce/ExecutiveStackHealthStrip.tsx",
      "src/app/embed/admin/master-catalog/ecommerce/PendingCommitBar.tsx",
      "src/app/embed/admin/master-catalog/MasterCatalogClient.tsx",
    ] as const;

    it("bans translucent/dark pastel tokens that render invisible on white", () => {
      for (const rel of files) {
        const src = read(rel);
        expect(src, rel).not.toMatch(/bg-white\/10/);
        expect(src, rel).not.toMatch(/text-slate-100\b/);
        expect(src, rel).not.toMatch(/text-slate-200\b/);
        expect(src, rel).not.toMatch(/text-emerald-200\b/);
        expect(src, rel).not.toMatch(/text-amber-100\b/);
        expect(src, rel).not.toMatch(/text-amber-200\b/);
        expect(src, rel).not.toMatch(/bg-\[#0b0f17\]/);
      }
    });

    it("PendingCommitBar + StackHealth use Metal-White action contracts", () => {
      const bar = read(
        "src/app/embed/admin/master-catalog/ecommerce/PendingCommitBar.tsx",
      );
      expect(bar).toMatch(/bg-white.*border-t border-slate-300|border-t border-slate-300.*bg-white/);
      expect(bar).toMatch(/border-slate-300 bg-white.*text-slate-800/);
      expect(bar).toMatch(/bg-slate-900.*text-white/);

      const strip = read(
        "src/app/embed/admin/master-catalog/ecommerce/ExecutiveStackHealthStrip.tsx",
      );
      expect(strip).toMatch(/bg-emerald-50 text-emerald-900 border border-emerald-300/);
      expect(strip).toMatch(/bg-amber-50 text-amber-950 border border-amber-300/);
      expect(strip).toMatch(/bg-rose-50 text-rose-900 border border-rose-300/);
      expect(strip).toMatch(/border border-slate-300 bg-white.*text-slate-800|bg-slate-900.*text-white/);
    });

    it("MasterCatalogClient loading flash is slate-100 not black", () => {
      const src = read("src/app/embed/admin/master-catalog/MasterCatalogClient.tsx");
      expect(src).toMatch(/bg-slate-100 text-slate-700/);
      expect(src).toMatch(/text-slate-900/);
    });
  });

  describe("Fix 2 · Real 3-state Mia Approved + Model3dCell → media", () => {
    const src = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );

    it("computes real missingStorefront / openConflicts into a single Mia button", () => {
      expect(src).toMatch(/openConflictSkus/);
      expect(src).toMatch(/missingStorefront/);
      expect(src).toMatch(/aluminumMsrp \|\| row\.aluminumMsrpValue \? \[\] : \["price"\]/);
      expect(src).toMatch(/freightBadge === "Ready" \? \[\] : \["freight_dims"\]/);
      expect(src).toMatch(/miaApprovedState\(\{/);
      expect(src).toMatch(/Approved · Missing \(\$\{missingCount\}\)/);
      expect(src).toMatch(/bg-emerald-50 border border-emerald-300 text-emerald-900/);
      expect(src).toMatch(/bg-amber-50 border border-amber-300 text-amber-950/);
      expect(src).toMatch(/bg-slate-100 border border-slate-300 text-slate-800/);
      // Single interactive button — no duplicate read-only Mia <span> in Readiness.
      const readinessMiaSpans = src.match(
        /\{\/\* Mia Approved 3-state pill \*\/\}[\s\S]*?<span[\s\S]*?Mia Approved/,
      );
      expect(readinessMiaSpans).toBeNull();
      expect(src).toMatch(/data-testid=\{`mia-toggle-\$\{row\.globalSku\}`\}/);
    });

    it("Model3dCell onOpen calls onOpenProductEdit(row, \"media\")", () => {
      expect(src).toMatch(
        /<Model3dCell[\s\S]*?onOpen=\{\(\) => onOpenProductEdit\(row, "media"\)\}/,
      );
      expect(src).not.toMatch(
        /<Model3dCell[\s\S]*?onOpen=\{\(\) => \{[\s\S]*?setTab\("intake"\)/,
      );
    });
  });

  describe("Fix 3 · Build Dims always visible + Website Family sibling title", () => {
    const drawer = read(
      "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
    );
    const actions = read("src/app/embed/admin/master-catalog/actions.ts");

    it("PortalProductDrawer always renders Build Dimensions + height inputs", () => {
      expect(drawer).toMatch(/showBuildDims = true/);
      expect(drawer).toMatch(/portal-drawer-bd-seat-height/);
      expect(drawer).toMatch(/portal-drawer-bd-back-height/);
      expect(drawer).toMatch(/portal-drawer-bd-arm-height/);
      expect(drawer).toMatch(/portal-drawer-bd-table-height/);
      expect(drawer).toMatch(/seatHeightIn: parseBd\(bdSeatHeight\)/);
      expect(drawer).toMatch(/armHeightIn: parseBd\(bdArmHeight\)/);
    });

    it("savePortalProductDetail uses websiteFamilyKeyFor for sibling titles", () => {
      expect(actions).toMatch(/websiteFamilyKeyFor/);
      expect(actions).toMatch(/Apply clean family title to all Website Family siblings/);
      expect(actions).not.toMatch(
        /const familyKey = row\.globalSku\.replace\(\/-\(LS\|RS\)\$\/i/,
      );
    });
  });

  describe("Fix 4 · Inventory media false-positives + family key", () => {
    function finish(
      sku: string,
      displayName: string,
      extra: Record<string, unknown> = {},
    ) {
      return {
        sku,
        displayName,
        category: "fabric" as const,
        thumb: `https://cdn/${sku}-thumb.jpg`,
        texture: `https://cdn/${sku}-2k.jpg`,
        sourceFilename: null,
        uploadedBy: "ecommerce:operator",
        ...extra,
      };
    }

    it("rejects epoxy primer, Coast Savanna→Savanna, Wild Rice→White", () => {
      const ctx = buildInventoryMediaContext({
        catalog: [],
        productAssetUrls: [],
        finishes: [
          finish("PWD-FANUC-GRAY", "Gray", { category: "powder" }),
          finish("FAB-SAV-ULT", "Savanna"),
          finish("PWD-WHITE", "White", { category: "powder" }),
        ],
        intakeVendorSkus: [],
        skuAliases: [],
        listings: [],
      });

      const primer = resolveInventoryMedia(
        { sku: "PWD-GRAY-ZINC-EPOXY-PRIMER", name: "Gray Zinc Epoxy Primer" },
        ctx,
      );
      expect(primer.ecommerceCertified).toBe(false);
      expect(primer.imageUrl).toBeNull();
      expect(primer.matchKey).toBeUndefined();

      const coast = resolveInventoryMedia(
        { sku: "FAB-COA-SAV", name: "Coast Savanna" },
        ctx,
      );
      expect(coast.imageUrl).toBeNull();
      expect(coast.matchKey ?? "").not.toMatch(/name:savanna/);
      expect(coast.ecommerceCertified).toBe(false);

      const wild = resolveInventoryMedia(
        { sku: "PWD-WILD-RICE", name: "Wild Rice Powder" },
        ctx,
      );
      expect(wild.ecommerceCertified).toBe(false);
      expect(wild.name).toMatch(/Wild Rice/i);
      expect(wild.imageUrl).toBeNull();
    });

    it("matches STN-DKT-LUM2.0 → Lumina via exact cleaned tokens", () => {
      expect(cleanFinishNameTokens("LUMINA 2.0")).toEqual(["lumina"]);
      expect(cleanFinishNameTokens("COAST SAVANNA")).toEqual(["coast", "savanna"]);
      expect(cleanFinishNameTokens("GRAY ZINC EPOXY PRIMER")).toEqual([
        "gray",
        "zinc",
        "epoxy",
        "primer",
      ]);

      const ctx = buildInventoryMediaContext({
        catalog: [],
        productAssetUrls: [],
        finishes: [finish("DKT-LUMINA", "Lumina", { category: "dekton" })],
        intakeVendorSkus: [],
        skuAliases: [],
        listings: [],
      });
      const r = resolveInventoryMedia(
        { sku: "STN-DKT-LUM2.0", name: "Lumina 2.0" },
        ctx,
      );
      expect(r.imageUrl).toBe("https://cdn/DKT-LUMINA-thumb.jpg");
      expect(r.ecommerceCertified).toBe(true);
    });

    it("prioritizes finish.thumb over stale catalog.imageUrl on finishes", () => {
      const ctx = buildInventoryMediaContext({
        catalog: [
          {
            sku: "FAB-CAN-WHI",
            imageUrl: "https://stale/catalog-polluted.jpg",
            seoTitle: null,
          },
        ],
        productAssetUrls: [],
        finishes: [finish("FAB-CAN-WHI", "Canvas White")],
        intakeVendorSkus: [],
        skuAliases: [],
        listings: [],
      });
      const r = resolveInventoryMedia({ sku: "FAB-CAN-WHI", name: "Canvas White" }, ctx);
      expect(r.imageUrl).toBe("https://cdn/FAB-CAN-WHI-thumb.jpg");
    });

    it("groups seeded titles under one websiteFamilyKeyFor", () => {
      expect(
        websiteFamilyKeyFor({
          globalSku: "FIN-BRV-OTT-22X42",
          productName: "Bravada Ottoman",
          storefrontDisplayTitle: "Bravada Ottoman 22x42",
        }),
      ).toBe("bravada ottoman");
      expect(
        websiteFamilyKeyFor({
          globalSku: "FIN-BRV-OTT-32X32",
          productName: "Bravada Ottoman",
          storefrontDisplayTitle: "Bravada Ottoman 32x32",
        }),
      ).toBe("bravada ottoman");
    });
  });

  describe("Fix 5 · Dark-fabric colored crop ring detection", () => {
    const W = 640;

    it("catches amber/cyan crop ring on dark Canvas Black RGB(22,22,26)", () => {
      const inset = 0.15;
      const lo = Math.round(W * inset);
      const hi = W - 1 - lo;
      const ring = 5;
      // Alternating amber / cyan on the crop-box outline (colored chrome on dark fabric).
      const rgb = make(W, W, (x, y) => {
        const inside = x >= lo && x <= hi && y >= lo && y <= hi;
        const onRing =
          inside && (x < lo + ring || x > hi - ring || y < lo + ring || y > hi - ring);
        if (onRing) {
          return (x + y) % 2 === 0 ? [255, 180, 40] : [40, 220, 230];
        }
        return [22, 22, 26];
      });
      const r = detectPollutedSwatchFrame(rgb, W, W);
      expect(r.polluted).toBe(true);
      expect(r.reason).toMatch(/glow_ring|chroma|max-channel/i);
    });

    it("still passes clean solid black and Cabana stripes", () => {
      const black = make(W, W, () => [22, 22, 24]);
      expect(detectPollutedSwatchFrame(black, W, W).polluted).toBe(false);

      const cabana = make(W, W, (x) =>
        Math.floor(x / 40) % 2 === 0 ? [240, 240, 240] : [15, 15, 15],
      );
      expect(detectPollutedSwatchFrame(cabana, W, W).polluted).toBe(false);
    });
  });
});
