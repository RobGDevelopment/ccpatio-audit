import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  detectPollutedSwatchFrame,
  detectSyntheticThreeBandStripe,
} from "../scripts/ops/lib/swatch-pollution-detect";
import {
  finishSkuLookupKeys,
  resolveUltraleatherSku,
} from "@/server/ecommerce/katana-ssot-bridge";
import {
  buildInventoryMediaContext,
  resolveInventoryMedia,
} from "@/server/showroom/resolve-inventory-media";
import { portalFetch, resolvePortalEmbedToken } from "@/lib/ecommerce/portal-fetch";

const ROOT = process.cwd();

function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

/** Contrast ratio of two sRGB hex colors (WCAG relative luminance). */
function contrastRatio(fgHex: string, bgHex: string): number {
  const toLin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const lum = (hex: string) => {
    const h = hex.replace("#", "");
    const r = toLin(parseInt(h.slice(0, 2), 16));
    const g = toLin(parseInt(h.slice(2, 4), 16));
    const b = toLin(parseInt(h.slice(4, 6), 16));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const L1 = lum(fgHex);
  const L2 = lum(bgHex);
  const lighter = Math.max(L1, L2);
  const darker = Math.min(L1, L2);
  return (lighter + 0.05) / (darker + 0.05);
}

const PORTAL_UI_FILES = [
  "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
  "src/components/shipping/ShippingTaxjarConsole.tsx",
  "src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx",
  "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
  "src/app/embed/admin/master-catalog/ecommerce/NewStorefrontProductModal.tsx",
  "src/app/partner/primeview-handoff/PartnerHandoffClient.tsx",
  "src/app/embed/admin/master-catalog/ecommerce/FullResImageLightbox.tsx",
  "src/app/embed/admin/master-catalog/ecommerce/MiaResolutionCards.tsx",
  "src/app/embed/admin/master-catalog/ecommerce/ActivityUndoDrawer.tsx",
] as const;

describe("contrast-instant-ui-and-clean-media", () => {
  describe("1 · high-contrast metal-white audit", () => {
    it("ShippingTaxjarConsole + PortalProductDrawer have zero bg-slate-950 / #111827 panels", () => {
      const ship = read("src/components/shipping/ShippingTaxjarConsole.tsx");
      const drawer = read(
        "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
      );
      expect(ship).not.toMatch(/bg-slate-950/);
      expect(ship).not.toMatch(/bg-\[#0b0f17\]/);
      expect(drawer).not.toMatch(/bg-slate-950/);
      expect(drawer).not.toMatch(/bg-\[#111827\]/);
    });

    it("portal UI surfaces ban unreadable pastel text on light cards", () => {
      for (const rel of PORTAL_UI_FILES) {
        const src = read(rel);
        // Dark panel leftovers on these metal-white surfaces.
        expect(src, rel).not.toMatch(/bg-\[#111827\]/);
        expect(src, rel).not.toMatch(/bg-\[#0b0f17\]/);
        // Pastel-on-light pill ink (allow text-white only on solid dark buttons).
        expect(src, rel).not.toMatch(/text-emerald-200\b/);
        expect(src, rel).not.toMatch(/text-emerald-300\b/);
        expect(src, rel).not.toMatch(/text-amber-200\b/);
        expect(src, rel).not.toMatch(/text-sky-200\b/);
        expect(src, rel).not.toMatch(/text-slate-100\b/);
        expect(src, rel).not.toMatch(/text-slate-200\b/);
      }
    });

    it("status pill contracts use high-contrast emerald/amber ink", () => {
      const portal = read(
        "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      );
      expect(portal).toMatch(/bg-emerald-50/);
      expect(portal).toMatch(/text-emerald-900/);
      expect(portal).toMatch(/bg-amber-50/);
      expect(portal).toMatch(/text-amber-950/);
      const ship = read("src/components/shipping/ShippingTaxjarConsole.tsx");
      expect(ship).toMatch(/bg-emerald-50 text-emerald-900/);
      expect(ship).toMatch(/bg-amber-50 text-amber-950/);
    });

    it("WCAG AA contrast: slate-900 on white and emerald-900 on emerald-50", () => {
      expect(contrastRatio("#0F172A", "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio("#064E3B", "#ECFDF5")).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio("#451A03", "#FFFBEB")).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio("#334155", "#F1F5F9")).toBeGreaterThanOrEqual(4.5);
    });

    it("Mia option cards format SKU/MSRP without raw sku= dumps", () => {
      const src = read(
        "src/app/embed/admin/master-catalog/ecommerce/MiaResolutionCards.tsx",
      );
      expect(src).toMatch(/Storefront MSRP/);
      expect(src).not.toMatch(/sku=\$\{/);
      expect(src).not.toMatch(/aluminum_msrp=\$/);
    });

    it("Swatch Studio crop stage is height-constrained", () => {
      const studio = read(
        "src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx",
      );
      expect(studio).toMatch(/max-h-\[520px\]/);
    });
  });

  describe("2 · 0ms instant drawer + portalFetch", () => {
    it("PortalProductDrawer seeds from initialListing and never blocks on Loading product…", () => {
      const drawer = read(
        "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
      );
      expect(drawer).toMatch(/initialListing/);
      expect(drawer).toMatch(/buildSeedDetail|Hydrating/);
      expect(drawer).not.toMatch(/Loading product/);
      const client = read(
        "src/app/embed/admin/master-catalog/MasterCatalogClient.tsx",
      );
      expect(client).toMatch(/initialListing=\{portalEditListing\}/);
    });

    it("portal-product route is single-SKU and accepts embed auth", () => {
      const route = read("src/app/api/ecommerce/portal-product/route.ts");
      expect(route).toMatch(/getPortalProductDetail/);
      expect(route).toMatch(
        /verifyEmbedSessionToken|extractEmbedTokenFromHeaders|authorizeEcommerceOperatorRequest|portal-route-auth/,
      );
      expect(route).toMatch(/searchParams\.get\(["']sku["']\)/);
      const actions = read("src/app/embed/admin/master-catalog/actions.ts");
      const fnStart = actions.indexOf("export async function getPortalProductDetail");
      expect(fnStart).toBeGreaterThan(0);
      const slice = actions.slice(fnStart, fnStart + 2500);
      expect(slice).not.toMatch(/loadEcommerceRoster|listAllListings/);
      expect(slice).toMatch(/resolveGroupedSkuCandidates|global_sku/);
    });

    it("portalFetch helper forwards embed token + credentials", () => {
      expect(existsSync(join(ROOT, "src/lib/ecommerce/portal-fetch.ts"))).toBe(true);
      const src = read("src/lib/ecommerce/portal-fetch.ts");
      expect(src).toMatch(/resolvePortalEmbedToken/);
      expect(src).toMatch(/portalFetch/);
      expect(src).toMatch(/EMBED_TOKEN_HEADER/);
      expect(src).toMatch(/credentials/);
      expect(typeof portalFetch).toBe("function");
      expect(typeof resolvePortalEmbedToken).toBe("function");
    });

    it("ActivityUndoDrawer + IntakeMediaStudio use embed-aware fetch", () => {
      const undo = read(
        "src/app/embed/admin/master-catalog/ecommerce/ActivityUndoDrawer.tsx",
      );
      expect(undo).toMatch(/embedFetch|portalFetch/);
      const studio = read(
        "src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx",
      );
      expect(studio).toMatch(/portalFetch|embedFetch/);
    });
  });

  describe("3 · swatch pollution detection + repair script", () => {
    it("detectPollutedSwatchFrame flags baked mask+ring+handles", () => {
      const W = 128;
      const clean = Buffer.alloc(W * W * 3, 140);
      expect(detectPollutedSwatchFrame(clean, W, W).polluted).toBe(false);

      const polluted = Buffer.from(clean);
      const inset = Math.round(W * 0.12);
      for (let y = 0; y < W; y++) {
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 3;
          const inside = x >= inset && x < W - inset && y >= inset && y < W - inset;
          if (!inside) {
            polluted[i] = 30;
            polluted[i + 1] = 30;
            polluted[i + 2] = 30;
          } else if (
            x < inset + 3 ||
            x >= W - inset - 3 ||
            y < inset + 3 ||
            y >= W - inset - 3
          ) {
            polluted[i] = 250;
            polluted[i + 1] = 250;
            polluted[i + 2] = 40;
          }
        }
      }
      // Corner grips
      for (const [cx, cy] of [
        [inset + 2, inset + 2],
        [W - inset - 6, inset + 2],
        [inset + 2, W - inset - 6],
        [W - inset - 6, W - inset - 6],
      ] as const) {
        for (let dy = 0; dy < 8; dy++) {
          for (let dx = 0; dx < 8; dx++) {
            const i = ((cy + dy) * W + (cx + dx)) * 3;
            polluted[i] = 255;
            polluted[i + 1] = 255;
            polluted[i + 2] = 255;
          }
        }
      }
      const hit = detectPollutedSwatchFrame(polluted, W, W);
      expect(hit.polluted).toBe(true);
    });

    it("detectSyntheticThreeBandStripe catches 3-bar fallbacks", () => {
      const W = 96;
      const buf = Buffer.alloc(W * W * 3);
      for (let y = 0; y < W; y++) {
        const band = y < W / 3 ? 40 : y < (2 * W) / 3 ? 160 : 220;
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 3;
          buf[i] = band;
          buf[i + 1] = band;
          buf[i + 2] = band;
        }
      }
      expect(detectSyntheticThreeBandStripe(buf, W, W)).toBe(true);
    });

    it("repair-polluted-swatch-images script exists with dry-run default + apply", () => {
      const rel = "scripts/ops/repair-polluted-swatch-images.ts";
      expect(existsSync(join(ROOT, rel))).toBe(true);
      const src = read(rel);
      expect(src).toMatch(/--dry-run|--apply/);
      expect(src).toMatch(/detectPollutedSwatchFrame/);
      expect(src).toMatch(/\?v=/);
      expect(src).toMatch(/portal_audit_log|writePortalAuditEntry/);
    });

    it("crop path never persists overlay canvas blobs", () => {
      const studio = read(
        "src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx",
      );
      const codeOnly = studio
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      expect(codeOnly).not.toMatch(/toBlob\s*\(/);
      expect(codeOnly).not.toMatch(/toDataURL\s*\(/);
      expect(studio).toMatch(/\/api\/ecommerce\/intake-crop/);
      expect(studio).toMatch(/Never persist overlay chrome/);
    });
  });

  describe("4 · inventory media cascade + woo harvest photos", () => {
    it("ULT-* / FAB-UL-* resolve to ultraleather roster SKUs", () => {
      expect(resolveUltraleatherSku("ULT-BEACON")).toBe("FAB-BEA-ULT");
      expect(finishSkuLookupKeys("ULT-BEACON")).toEqual(
        expect.arrayContaining(["FAB-BEA-ULT"]),
      );
    });

    it("resolveInventoryMedia bridges STN-DKT, ULT, aliases, and FIN family siblings", () => {
      const ctx = buildInventoryMediaContext({
        catalog: [
          {
            sku: "FIN-BRV-SOFA-LS",
            imageUrl: "https://cdn/bravada-sofa.jpg",
            seoTitle: "Bravada Sofa",
          },
        ],
        productAssetUrls: [],
        finishes: [
          {
            sku: "DKT-ALDEM",
            displayName: "Aldem",
            category: "dekton",
            thumb: "https://cdn/aldem-thumb.jpg",
            texture: "https://cdn/aldem-2k.jpg",
            sourceFilename: null,
            uploadedBy: "ecommerce:operator",
          },
          {
            sku: "FAB-BEA-ULT",
            displayName: "Beacon",
            category: "fabric",
            thumb: "https://cdn/beacon.jpg",
            texture: "https://cdn/beacon-2k.jpg",
            sourceFilename: null,
            uploadedBy: "ecommerce:operator",
          },
        ],
        intakeVendorSkus: [],
        skuAliases: [],
        listings: [
          {
            globalSku: "FIN-BRV-SOFA-LS",
            wooSku: "FIN-BRV-SOFA-LS",
            productName: "Bravada Sofa Left-Side",
            storefrontDisplayTitle: "Bravada Sofa",
            katanaVariantId: 11,
            catalogImageUrl: "https://cdn/bravada-sofa.jpg",
          },
          {
            globalSku: "FIN-BRV-SOFA-RS",
            wooSku: "FIN-BRV-SOFA-RS",
            productName: "Bravada Sofa Right-Side",
            storefrontDisplayTitle: "Bravada Sofa Right-Side",
            katanaVariantId: 12,
            catalogImageUrl: null,
          },
        ],
      });

      const dekton = resolveInventoryMedia(
        { sku: "STN-DKT-ALD", name: "Aldem Slab" },
        ctx,
      );
      expect(dekton.ecommerceCertified).toBe(true);
      expect(dekton.imageUrl).toContain("aldem");

      const ult = resolveInventoryMedia(
        { sku: "ULT-BEACON", name: "Beacon Ultraleather" },
        ctx,
      );
      expect(ult.ecommerceCertified).toBe(true);
      expect(ult.imageUrl).toContain("beacon");

      const sofa = resolveInventoryMedia(
        { sku: "FIN-BRV-SOFA-RS", variantId: 12, name: "Bravada Sofa RS" },
        ctx,
      );
      expect(sofa.imageUrl).toBe("https://cdn/bravada-sofa.jpg");
      expect(sofa.matchKey).toMatch(/family:/);
    });

    it("woo-harvest pulls product photos into empty catalog image_url", () => {
      const src = read("src/server/ecommerce/woo-harvest-3d.ts");
      expect(src).toMatch(/pickHarvestImage|imagesUpdated|matchedImageSkus/);
      expect(src).toMatch(/image_url/);
      expect(src).toMatch(/finished_goods_catalog/);
    });

    it("showroom media revalidate helper exists and is wired", () => {
      expect(
        existsSync(join(ROOT, "src/server/showroom/revalidate-showroom-media.ts")),
      ).toBe(true);
      const helper = read("src/server/showroom/revalidate-showroom-media.ts");
      expect(helper).toMatch(/\/embed\/showroom/);
      const finish = read("src/server/ecommerce/finish-intake.ts");
      expect(finish).toMatch(/revalidateShowroomMedia|revalidate-showroom-media/);
    });
  });
});
