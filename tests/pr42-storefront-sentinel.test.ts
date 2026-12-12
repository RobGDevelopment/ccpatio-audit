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
  hammingDistanceHex,
  isNearDuplicateDhash,
  DHASH_NEAR_DUP_THRESHOLD,
} from "@/server/sentinel/dhash";
import {
  STAND_IN_3D_ENTRIES,
  STAND_IN_WOO_PRODUCT_IDS,
  TAYLOR_CHAIR_STUDIO_SUSPECT,
  formatStandInDeltaDetail,
} from "@/server/sentinel/standIns";
import {
  buyOnlineLegendLabel,
  phase1ScopePillLabel,
  PHASE1_FAMILY_COUNT,
  PHASE1_SKU_COUNT,
  STOREFRONT_COMMERCE_BADGE_LABELS,
} from "@/server/ecommerce/launch-phase";

const root = process.cwd();
function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

describe("PR #42 — Phase-1 pill copy", () => {
  it("labels 41 Families · 112 SKUs", () => {
    expect(PHASE1_FAMILY_COUNT).toBe(41);
    expect(PHASE1_SKU_COUNT).toBe(112);
    expect(phase1ScopePillLabel()).toContain("41 Families");
    expect(phase1ScopePillLabel()).toContain("112 SKUs");
    expect(buyOnlineLegendLabel()).toBe("BUY ONLINE · 41 FAMILIES · 112 SKUs");
    expect(STOREFRONT_COMMERCE_BADGE_LABELS.buy_online).toContain("41 FAMILIES");
  });

  it("portal uses phase1ScopePillLabel", () => {
    const portal = read(
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    expect(portal).toContain("phase1ScopePillLabel");
    expect(portal).toContain("SentinelNeedsReviewInbox");
    expect(portal).toContain("sentinelIssues");
  });
});

describe("PR #42 — check codes & stand-ins", () => {
  it("defines Day-1 check codes and locks hard blocks", () => {
    expect(SENTINEL_CHECK_CODES).toContain("shared_hero_photo");
    expect(SENTINEL_CHECK_CODES).toContain("shared_secondary_collection_photo");
    expect(SENTINEL_CHECK_CODES).toContain("stand_in_3d_geometry");
    expect(SENTINEL_HARD_BLOCK_CHECK_CODES.has("stand_in_3d_geometry")).toBe(true);
    expect(canAcceptCheckCode("stand_in_3d_geometry")).toBe(false);
    expect(canAcceptCheckCode("shared_secondary_collection_photo")).toBe(true);
    expect(SENTINEL_INBOX_FILTERS.some((f) => f.id === "standin")).toBe(true);
  });

  it("lists exactly 7 stand-in Woo products + Taylor #28191", () => {
    expect(STAND_IN_3D_ENTRIES).toHaveLength(7);
    expect(STAND_IN_WOO_PRODUCT_IDS.size).toBe(7);
    expect(STAND_IN_WOO_PRODUCT_IDS.has(30390)).toBe(true);
    expect(STAND_IN_WOO_PRODUCT_IDS.has(27687)).toBe(true);
    expect(TAYLOR_CHAIR_STUDIO_SUSPECT.wooProductId).toBe(28191);
    expect(formatStandInDeltaDetail(STAND_IN_3D_ENTRIES[0]!)).toMatch(/ΔL/);
  });
});

describe("PR #42 — dHash helpers", () => {
  it("computes Hamming distance and near-dup threshold", () => {
    expect(hammingDistanceHex("ffffffffffffffff", "ffffffffffffffff")).toBe(0);
    expect(hammingDistanceHex("0000000000000000", "ffffffffffffffff")).toBe(64);
    expect(DHASH_NEAR_DUP_THRESHOLD).toBe(3);
    expect(isNearDuplicateDhash("aaaaaaaaaaaaaaaa", "aaaaaaaaaaaaaaaa")).toBe(true);
  });
});

describe("PR #42 — API + UI contracts", () => {
  it("ships sentinel API routes and scanner module", () => {
    for (const rel of [
      "src/server/sentinel/tier1Scanner.ts",
      "src/server/sentinel/wooReadonly.ts",
      "src/app/api/sentinel/scan/route.ts",
      "src/app/api/sentinel/issues/route.ts",
      "src/app/api/sentinel/accept/route.ts",
      "src/app/api/sentinel/undo-accept/route.ts",
      "src/app/api/sentinel/comments/route.ts",
      "src/app/embed/admin/master-catalog/ecommerce/SentinelCenterCard.tsx",
      "src/app/embed/admin/master-catalog/ecommerce/SentinelNeedsReviewInbox.tsx",
    ]) {
      expect(fs.existsSync(path.join(root, rel))).toBe(true);
    }
    const woo = read("src/server/sentinel/wooReadonly.ts");
    expect(woo).toContain("www.ccpatio.com");
    expect(woo).toContain("vendor_credentials");
    expect(woo).toContain('method: "GET"');
    const scan = read("src/server/sentinel/tier1Scanner.ts");
    expect(scan).toContain("wooWrites: 0");
    expect(scan).toContain("shared_hero_photo");
    expect(scan).toContain("shared_secondary_collection_photo");
  });

  it("WebsiteFamilyCards mounts SentinelCenterCard in the header gap", () => {
    const cards = read(
      "src/app/embed/admin/master-catalog/ecommerce/WebsiteFamilyCards.tsx",
    );
    expect(cards).toContain("SentinelCenterCard");
    expect(cards).toContain("onSentinelScanFamily");
  });
});
