import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  canAcceptCheckCode,
  SENTINEL_CHECK_CODES,
  SENTINEL_HARD_BLOCK_CHECK_CODES,
  SENTINEL_INBOX_FILTERS,
} from "@/server/sentinel/checkCodes";
import {
  extractProductSlugsFromHtml,
  normalizeArchivePath,
  parseArchiveTotalPages,
  probeArchiveGrid,
} from "@/server/sentinel/archiveGrid";
import {
  classifySharedModelOwnership,
  parseMeshIntentFromBasename,
  STAND_IN_3D_ENTRIES,
  STAND_IN_WOO_PRODUCT_IDS,
  STAND_IN_DIM_DELTA_IN,
} from "@/server/sentinel/standIns";
import {
  detectDuplicateWapfPillowGroup,
  hasHubThrowPillowAddons,
  hasLegacyWapfPillowGroup,
} from "@/server/sentinel/wapfPillow";
import {
  formatMsrpDeltaLine,
  moneyDelta,
  msrpFixRoute,
} from "@/server/sentinel/msrpDiagnostic";
import {
  SENTINEL_DAILY_CRON,
  SENTINEL_FAMILY_SCAN_EVENT,
  SENTINEL_POST_SYNC_SLEEP,
} from "@/inngest/sentinel-scan";

const root = process.cwd();
function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

describe("PR #43 — stand-in owner vs borrower precision (13 → 7)", () => {
  it("keeps exactly 7 Accept-locked stand-ins", () => {
    expect(STAND_IN_3D_ENTRIES).toHaveLength(7);
    expect(STAND_IN_WOO_PRODUCT_IDS.size).toBe(7);
    expect(STAND_IN_DIM_DELTA_IN).toBe(1.5);
  });

  it("PASSes legitimate donors that share _w3d_model_url", () => {
    const url =
      "https://www.ccpatio.com/wp-content/uploads/w3d/8-BRAVADA-single-chaise-lounge-1.obj";
    const verdicts = classifySharedModelOwnership({
      modelUrl: url,
      peers: [
        {
          wooProductId: 27703,
          familySku: "FIN-BRV-SGL-CHS-30X79",
          familyTitle: "Bravada Single Chaise",
          catalogLIn: 30,
          catalogWIn: 79,
          catalogHIn: null,
        },
        {
          wooProductId: 30390,
          familySku: "FIN-BRV-DOU-CHS-58X79",
          familyTitle: "Bravada Double Chaise",
          catalogLIn: 58,
          catalogWIn: 79,
          catalogHIn: null,
        },
      ],
    });
    const donor = verdicts.find((v) => v.wooProductId === 27703);
    const borrower = verdicts.find((v) => v.wooProductId === 30390);
    expect(donor?.role).toBe("owner_pass");
    expect(borrower?.role).toBe("borrower_stand_in");
  });

  it("flags cross-collection Bravada→Brooklyn corner mesh", () => {
    const url =
      "https://www.ccpatio.com/wp-content/uploads/w3d/7-BROOKLYN-corner-chaise-72.obj";
    const verdicts = classifySharedModelOwnership({
      modelUrl: url,
      peers: [
        {
          wooProductId: 27687,
          familySku: "FIN-BRV-COR-CHS-72X34-LS-PARENT",
          familyTitle: "Bravada Corner Chaise",
          catalogLIn: 72,
          catalogWIn: 34,
          catalogHIn: null,
        },
      ],
    });
    expect(verdicts[0]?.role).toBe("cross_collection_stand_in");
  });

  it("parses mesh intent tokens from basename without serial false-length", () => {
    const parsed = parseMeshIntentFromBasename(
      "21-OCEAN-single-chaise-lounge-1.obj",
    );
    expect(parsed.collection).toBe("ocean");
    expect(parsed.archetype).toBe("single");
    expect(parsed.lengthIn).toBeNull(); // serial 21 stripped; no true size token

    const mini = parseMeshIntentFromBasename("20-OCEAN-mini-loveseat-48-1.obj");
    expect(mini.lengthIn).toBe(48);
    expect(mini.archetype).toBe("mini");
  });

  it("PASSes all six shared-URL donors while flagging only borrowers", () => {
    const pairs: Array<{
      url: string;
      donor: {
        id: number;
        sku: string;
        title: string;
        l: number | null;
      };
      borrower: {
        id: number;
        sku: string;
        title: string;
        l: number | null;
      };
    }> = [
      {
        url: "https://x/8-BRAVADA-single-chaise-lounge-1.obj",
        donor: { id: 27703, sku: "FIN-BRV-SGL-CHS-30X79", title: "Bravada Single Chaise", l: 30 },
        borrower: { id: 30390, sku: "FIN-BRV-DOU-CHS-58X79", title: "Bravada Double Chaise", l: 58 },
      },
      {
        url: "https://x/11-BROOKLYN-single-chaise-lounge-1.obj",
        donor: { id: 30439, sku: "FIN-BRK-SGL-CHS-38X79", title: "Brooklyn Single Chaise", l: 38 },
        borrower: { id: 8598, sku: "FIN-BRK-DOU-CHS-58X79", title: "Brooklyn Double Chaise", l: 58 },
      },
      {
        url: "https://x/21-OCEAN-single-chaise-lounge-1.obj",
        donor: { id: 30453, sku: "FIN-OCN-SGL-CHS-36X79", title: "Ocean Single Chaise", l: 36 },
        borrower: { id: 27816, sku: "FIN-OCN-DOU-CHS-58X79", title: "Ocean Double Chaise", l: 58 },
      },
      {
        url: "https://x/12-BROOKLYN-transitional-double-chaise-1.obj",
        donor: {
          id: 27748,
          sku: "FIN-BRK-TRA-DOU-CHS-48X72",
          title: "Brooklyn Transitional Double",
          l: 48,
        },
        borrower: {
          id: 30438,
          sku: "FIN-BRK-TRA-SGL-CHS-36X72",
          title: "Brooklyn Transitional Single",
          l: 36,
        },
      },
      {
        url: "https://x/20-OCEAN-mini-loveseat-48-1.obj",
        donor: { id: 30401, sku: "FIN-OCN-MIN-LOV-48X38-PARENT", title: "Ocean Mini Loveseat", l: 48 },
        borrower: { id: 27813, sku: "FIN-OCN-LOV-SOF-60X38", title: "Ocean Loveseat", l: 60 },
      },
      {
        url: "https://x/25-MILAN-double-sided-sofa-60-1.obj",
        donor: { id: 27849, sku: "FIN-MLN-SOF-60X62", title: "Milan Double-Sided Sofa", l: 60 },
        borrower: { id: 30467, sku: "FIN-MLN-SOF-62X42", title: "Milan T-Shaped Sofa", l: 62 },
      },
    ];

    for (const pair of pairs) {
      const verdicts = classifySharedModelOwnership({
        modelUrl: pair.url,
        peers: [
          {
            wooProductId: pair.donor.id,
            familySku: pair.donor.sku,
            familyTitle: pair.donor.title,
            catalogLIn: pair.donor.l,
            catalogWIn: null,
            catalogHIn: null,
          },
          {
            wooProductId: pair.borrower.id,
            familySku: pair.borrower.sku,
            familyTitle: pair.borrower.title,
            catalogLIn: pair.borrower.l,
            catalogWIn: null,
            catalogHIn: null,
          },
        ],
      });
      expect(
        verdicts.find((v) => v.wooProductId === pair.donor.id)?.role,
        pair.donor.title,
      ).toBe("owner_pass");
      expect(
        verdicts.find((v) => v.wooProductId === pair.borrower.id)?.role,
      ).not.toBe("owner_pass");
    }
  });
});

describe("PR #43 — archive-grid false-positive fix", () => {
  it("normalizes trailing slashes and dedupes slugs across pages", async () => {
    expect(normalizeArchivePath(1)).toBe("/online-products/");
    expect(normalizeArchivePath(2)).toBe("/online-products/page/2/");

    const page1 = `
      <ul class="products">
        <a href="https://www.ccpatio.com/product/ocean-sofa/">Ocean Sofa</a>
        <a href="/product/ocean-sofa">dup</a>
        <a href="/product/bravada-sofa/">Bravada Sofa</a>
      </ul>
      <nav class="woocommerce-pagination"><a href="/online-products/page/2/">2</a><a href="/online-products/page/4/">4</a></nav>
    `;
    const slugs = extractProductSlugsFromHtml(page1);
    expect(slugs).toEqual(["ocean-sofa", "bravada-sofa"]);
    expect(parseArchiveTotalPages(page1)).toBe(4);

    // Build 41 unique cards across 4 pages without false-positive overcount.
    const mk = (n: number) =>
      `<ul class="products">${Array.from({ length: n }, (_, i) => `<a href="/product/sku-${i}/">x</a>`).join("")}</ul>`;
    let page = 0;
    const result = await probeArchiveGrid({
      expected: 41,
      getHtml: async (p) => {
        page += 1;
        if (p.includes("/page/5")) return { status: 404, html: "gone" };
        if (page === 1) {
          return {
            status: 200,
            html:
              mk(12) +
              `<nav class="woocommerce-pagination"><a href="/online-products/page/4/">4</a></nav>`,
          };
        }
        if (page === 2) return { status: 200, html: mk(12).replace(/sku-/g, "p2-") };
        if (page === 3) return { status: 200, html: mk(12).replace(/sku-/g, "p3-") };
        return { status: 200, html: mk(5).replace(/sku-/g, "p4-") };
      },
    });
    expect(result.ok).toBe(true);
    expect(result.found).toBe(41);
    expect(result.issues).toEqual([]);
  });
});

describe("PR #43 — duplicate_wapf_pillow_group", () => {
  it("detects Hub throw pillows + legacy WAPF Pillow* group", () => {
    // PR #47: check code retained for fingerprint BC, but retired as hard block
    // in favor of standard_pillows_needs_confirmation.
    expect(SENTINEL_CHECK_CODES).toContain("duplicate_wapf_pillow_group");
    expect(SENTINEL_HARD_BLOCK_CHECK_CODES.has("duplicate_wapf_pillow_group")).toBe(
      false,
    );
    expect(canAcceptCheckCode("duplicate_wapf_pillow_group")).toBe(true);
    expect(SENTINEL_INBOX_FILTERS.some((f) => f.id === "wapf")).toBe(true);

    const addons = [
      { sku: "ADDON-THROW-PILLOW-SQUARE", label: "Throw Pillow Square" },
    ];
    const wapf = {
      fields: [{ label: "Pillow *", type: "radio", required: true }],
    };
    expect(hasHubThrowPillowAddons(addons)).toBe(true);
    expect(hasLegacyWapfPillowGroup(wapf)).toBe(true);
    expect(detectDuplicateWapfPillowGroup({ addonsJson: addons, wapfFieldgroup: wapf }).hit).toBe(
      true,
    );
    expect(
      detectDuplicateWapfPillowGroup({
        addonsJson: addons,
        wapfFieldgroup: { fields: [{ label: "Frame Color" }] },
      }).hit,
    ).toBe(false);
  });
});

describe("PR #43 — MSRP Fix deep-link + delta formatter", () => {
  it("routes aluminum_msrp_parity to variation pricing editor", () => {
    const route = msrpFixRoute("FIN-OCN-MIN-LOV-60X48", 999, 30401);
    expect(route.surface).toBe("pricing");
    expect(route.editor).toBe("aluminum_msrp_variation_table");
    expect(route.sku).toBe("FIN-OCN-MIN-LOV-60X48");
    expect(moneyDelta(1899, 1799)).toBe(100);
    expect(formatMsrpDeltaLine({
      sku: "FIN-OCN-MIN-LOV-60X48",
      hubAluminumMsrp: 1899,
      wooRegularPrice: 1799,
      wooPrice: 1799,
      deltaUsd: 100,
      variationId: 999,
      parentProductId: 30401,
    })).toMatch(/Hub Al MSRP \$1899\.00 vs Woo \$1799\.00/);
  });
});

describe("PR #43 — Inngest automation wiring", () => {
  it("registers 15s post-sync event + 5:30 AM MST cron", () => {
    expect(SENTINEL_FAMILY_SCAN_EVENT).toBe("sentinel/family.scan.requested");
    expect(SENTINEL_POST_SYNC_SLEEP).toBe("15s");
    expect(SENTINEL_DAILY_CRON).toBe("30 12 * * *");

    const fns = read("src/inngest/functions.ts");
    expect(fns).toContain("sentinelPostSyncFamilyScan");
    expect(fns).toContain("sentinelDailyPhase1Sweep");

    const scan = read("src/inngest/sentinel-scan.ts");
    expect(scan).toContain("wait-for-woo-propagation");
    expect(scan).toContain("runTier1FamilyScan");
    expect(scan).toContain("daily_cron");

    const actions = read("src/app/embed/admin/master-catalog/actions.ts");
    expect(actions).toContain("SENTINEL_FAMILY_SCAN_EVENT");
    expect(actions).toContain("post_sync");

    const scanner = read("src/server/sentinel/tier1Scanner.ts");
    expect(scanner).toContain("classifySharedModelOwnership");
    // PR #47: scanner emits standard_pillows_* instead of duplicate_wapf hard block
    expect(scanner).toContain("detectStandardPillowsIssues");
    expect(scanner).toContain("probeArchiveGrid");
    expect(scanner).toContain("msrpFixRoute");
  });
});
