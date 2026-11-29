import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  deriveStorefrontDisplayTitle,
  hasAllCapsFactoryWords,
  isLikelyOperatorCustomTitle,
} from "@/server/ecommerce/title-clean";
import { storefrontDisplayTitle } from "@/server/ecommerce/portal-readiness";

function read(rel: string): string {
  return fs.readFileSync(path.join(process.cwd(), rel), "utf8");
}

describe("Strike G — WS1: Single-Pass <1.5s Roster Bundle & Loading Guard", () => {
  it("actions.ts exports getInitialEcommerceBundleAction calling getEcommerceRoster and sku_mappings ONCE", () => {
    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    const idx = actions.indexOf("export async function getInitialEcommerceBundleAction(");
    expect(idx).toBeGreaterThan(-1);
    const body = actions.slice(idx, idx + 3200);
    expect(body.match(/getEcommerceRoster\(embedToken\)/g)?.length).toBe(1);
    expect(body.match(/\.from\(sku_mappings\)/g)?.length).toBe(1);
    expect(body.match(/\.from\(channel_sync\)/g)?.length).toBe(1);
    expect(body).toContain("liveListings");
    expect(body).toContain("phase2Listings");
  });

  it("MasterCatalogClient boots with ecommerceLoading=true, 20s timeout, single-pass bundle, and no duplicate activeTab==='live' mount fetch", () => {
    const client = read("src/app/embed/admin/master-catalog/MasterCatalogClient.tsx");
    expect(client).toContain("const [ecommerceLoading, setEcommerceLoading] = useState(true)");
    expect(client).toContain("getInitialEcommerceBundleAction(phase2Filter, embedToken)");
    expect(client).toContain("20_000");
    expect(client).not.toMatch(/Promise\.all\(\[\s*getEcommerceRoster\(embedToken\),\s*getLiveEcommerceRows\(embedToken\),\s*getPhase2PortalRows\(phase2Filter,\s*embedToken\)/);
    expect(client).not.toContain('if (activeTab !== "live") return;');
  });

  it("EcommerceCertificationPortal checks listingsLoading before WebsiteFamilyCards and before '0 items match this filter'", () => {
    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    const loadingIdx = portal.indexOf('data-testid="portal-products-loading"');
    const familiesIdx = portal.indexOf("<WebsiteFamilyCards");
    const emptyIdx = portal.indexOf("0 items match this filter");
    expect(loadingIdx).toBeGreaterThan(-1);
    expect(familiesIdx).toBeGreaterThan(-1);
    expect(emptyIdx).toBeGreaterThan(-1);
    expect(loadingIdx).toBeLessThan(familiesIdx);
    expect(loadingIdx).toBeLessThan(emptyIdx);
    expect(portal).toContain("Loading certified catalog…");
    // Skips redundant mount calls when SSR initialAssets / initialIntake are populated
    expect(portal).toContain("if (!initialAssets || initialAssets.length === 0)");
    expect(portal).toContain("if (!initialIntake || initialIntake.length === 0) void refreshIntake()");
  });

  it("WebsiteFamilyCards guards loading state before 'No website families match this filter.'", () => {
    const families = read(
      "src/app/embed/admin/master-catalog/ecommerce/WebsiteFamilyCards.tsx",
    );
    const loadingIdx = families.indexOf("if (loading && rows.length === 0)");
    const emptyIdx = families.indexOf("if (cards.length === 0)");
    expect(loadingIdx).toBeGreaterThan(-1);
    expect(emptyIdx).toBeGreaterThan(-1);
    expect(loadingIdx).toBeLessThan(emptyIdx);
    expect(families).toContain("Loading certified catalog…");
  });
});

describe("Strike G — WS2: Mixed ALL-CAPS Factory Title Scrubbing", () => {
  const MIXED_FACTORY_CASES: Array<[string, string]> = [
    [
      'FLY LEG BARSTOOL (COUNTER HEIGHT) 18" x 18" x 24" SH',
      'Fly Leg Barstool (Counter Height) 18" × 18" × 24"',
    ],
    [
      'TAYLOR BARSTOOL w/ARMS (BAR HEIGHT) 24" x 23" x 30" SH',
      'Taylor Barstool With Arms (Bar Height) 24" × 23" × 30"',
    ],
    [
      'BRAVADA CORNER CHAISE 84" x 34" x 31" BH (Right-Side Facing)',
      'Bravada Corner Chaise 84" × 34" × 31" (Right-Side)',
    ],
    [
      'DINING BENCH w/NO ARMS 72" x 22" x 18" SH',
      'Dining Bench Without Arms 72" × 22" × 18"',
    ],
    [
      'BRAVADA ARMLESS MINI LOVESEAT 48" x 34" x 31" BH',
      'Bravada Armless Mini Loveseat 48" × 34" × 31"',
    ],
    [
      "KINDLE LIVING HEATER (Allison)",
      "Kindle Living Heater (Allison)",
    ],
    [
      "CANTILEVER UMBRELLA w/BASE",
      "Cantilever Umbrella With Base",
    ],
  ];

  it("hasAllCapsFactoryWords detects mixed ALL-CAPS factory titles and rejects operator titles / acronyms", () => {
    for (const [raw] of MIXED_FACTORY_CASES) {
      expect(hasAllCapsFactoryWords(raw), raw).toBe(true);
      expect(isLikelyOperatorCustomTitle(raw), raw).toBe(false);
    }

    expect(hasAllCapsFactoryWords("Bravada Club Chair")).toBe(false);
    expect(isLikelyOperatorCustomTitle("Bravada Club Chair")).toBe(true);

    expect(hasAllCapsFactoryWords("Outdoor BBQ Island with LED Lighting")).toBe(false);
    expect(isLikelyOperatorCustomTitle("Outdoor BBQ Island with LED Lighting")).toBe(true);

    expect(hasAllCapsFactoryWords("Bravada Table (dining Height)")).toBe(false);
    expect(isLikelyOperatorCustomTitle("Bravada Table (dining Height)")).toBe(true);
  });

  it("deriveStorefrontDisplayTitle & storefrontDisplayTitle convert all mixed ALL-CAPS factory cases cleanly", () => {
    for (const [raw, expected] of MIXED_FACTORY_CASES) {
      expect(deriveStorefrontDisplayTitle(raw), raw).toBe(expected);
      expect(storefrontDisplayTitle(raw), raw).toBe(expected);
    }
  });
});
