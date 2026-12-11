/**
 * Plugin + feed v1.8.1 flea fly-through remediation gates.
 */
import { describe, expect, it } from "vitest";
import {
  buildCcpatioHubShippingPhp,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_PLUGIN_VERSION,
  hubShippingPhpHasV180TwoModeCommerce,
  hubShippingPhpHasV181FleaRemediation,
} from "@/server/shipping/woo-shipping-plugin-zip";
import {
  assertBindTargetsDisjointFromDrafts,
  dedupeFamilyBindTargets,
  familyRequiresDedicatedParent,
  isInternalJobSku,
  isKeepStorefrontThirdPartySku,
  isUncuratedSkuShellTitle,
  isVerifiedCcpatioHeroUrl,
  resolveCommerceMode,
  resolveFamilyCommerceMode,
  resolveWooPullFeedBindTarget,
  shouldIncludeInWooPullFeed,
  WOO_PULL_FEED_BIND_OVERRIDES,
  WOO_PULL_FEED_DRAFT_POST_IDS,
  WOO_PULL_FEED_FORCE_SHOWROOM_SKUS,
  WOO_PULL_FEED_HERO_OVERRIDES,
} from "@/server/ecommerce/woo-pull-feed";

const php = buildCcpatioHubShippingPhp({
  hubUrl: "https://hub.ccpatio.com",
  sharedSecret: "test-secret",
});

function extractPureScripts(source: string): Array<{ offset: number; body: string }> {
  const out: Array<{ offset: number; body: string }> = [];
  for (const m of source.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    let body = m[1] ?? "";
    if (body.includes("<?php")) continue;
    body = body.replace(/'\s*\.\s*'/g, "");
    if (/'\s*\.\s*[$a-z_]/i.test(body)) continue;
    body = body.replace(/\\(['\\])/g, "$1");
    out.push({ offset: m.index ?? 0, body });
  }
  return out;
}

describe("v1.8.1 metadata", () => {
  it("ships Version 1.8.1 across TS constant, PHP header, define, pull log and README", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toMatch(/^1\.(0|8)\.\d+$/);
    expect(php).toContain(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(php).toContain(`define( 'CCPATIO_HUB_SHIPPING_VERSION', '${HUB_SHIPPING_PLUGIN_VERSION}' )`);
    expect(php).toContain(`paginated v${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Stable tag: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Version ${HUB_SHIPPING_PLUGIN_VERSION}`);
  });

  it("v1.8.0 + v1.8.1 predicates hold", () => {
    expect(hubShippingPhpHasV180TwoModeCommerce(php)).toBe(true);
    expect(hubShippingPhpHasV181FleaRemediation(php)).toBe(true);
  });
});

describe("v1.8.1 inline JS new Function() parse", () => {
  it("every pure <script> body compiles", () => {
    for (const s of extractPureScripts(php)) {
      expect(() => new Function(s.body), `script @${s.offset}`).not.toThrow();
    }
  });
});

describe("SYNC-FLOOD feed ringfence", () => {
  it("excludes FIN-JOB-* and hero-less vendor 3P-* / SKU shells", () => {
    expect(isInternalJobSku("FIN-JOB-COM")).toBe(true);
    expect(
      shouldIncludeInWooPullFeed({
        globalSku: "FIN-JOB-COM",
        productName: "FIN-JOB-COM",
        heroImageUrl: null,
      }),
    ).toBe(false);
    expect(
      shouldIncludeInWooPullFeed({
        globalSku: "3P-B25835-56-110",
        productName: "3P-B25835-56-110",
        heroImageUrl: null,
      }),
    ).toBe(false);
    expect(isKeepStorefrontThirdPartySku("3P-TJM-CHA-MOON")).toBe(true);
    expect(
      shouldIncludeInWooPullFeed({
        globalSku: "3P-TJM-CHA-MOON",
        productName: "Moon Chair",
        heroImageUrl:
          "https://www.ccpatio.com/wp-content/uploads/2026/05/moon-chair-with-cup-holders-image-2.jpg",
      }),
    ).toBe(true);
    expect(isUncuratedSkuShellTitle("FIN-DAI-COF-TAB-56X42", "FIN-DAI-COF-TAB-56X42")).toBe(
      true,
    );
    expect(
      shouldIncludeInWooPullFeed({
        globalSku: "FIN-DAI-COF-TAB-56X42",
        productName: "FIN-DAI-COF-TAB-56X42",
        heroImageUrl: null,
      }),
    ).toBe(false);
  });

  it("requires verified www.ccpatio.com or Supabase public-storage heroes", () => {
    expect(isVerifiedCcpatioHeroUrl("https://www.ccpatio.com/wp-content/uploads/x.jpg")).toBe(
      true,
    );
    expect(
      isVerifiedCcpatioHeroUrl(
        "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/x.jpg",
      ),
    ).toBe(true);
    expect(
      isVerifiedCcpatioHeroUrl(
        "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/private/x.jpg",
      ),
    ).toBe(false);
    expect(isVerifiedCcpatioHeroUrl("https://evil.example/x.jpg")).toBe(false);
    expect(isVerifiedCcpatioHeroUrl("")).toBe(false);
  });

  it("family commerceMode stays ecommerce when any phase_1 child is purchasable", () => {
    const hero = "https://www.ccpatio.com/wp-content/uploads/bravada.jpg";
    expect(
      resolveFamilyCommerceMode({
        familyHeroImageUrl: hero,
        anchorSku: "FIN-BRV-ARM-SOF-34X34",
        anchorLaunchPhase: "later",
        children: [
          { globalSku: "FIN-BRV-ARM-SOF-34X34", launchPhase: "later" },
          { globalSku: "FIN-BRV-ARM-SOF-72X34", launchPhase: "phase_1" },
          { globalSku: "FIN-BRV-ARM-SOF-96X34", launchPhase: "phase_1" },
        ],
      }),
    ).toBe("ecommerce");
    expect(
      resolveFamilyCommerceMode({
        familyHeroImageUrl: hero,
        anchorSku: "FIN-BRV-ARM-SOF-34X34",
        anchorLaunchPhase: "later",
        children: [
          { globalSku: "FIN-KIN-MIS-KINDLELIVING", launchPhase: "phase_1" },
        ],
      }),
    ).toBe("ecommerce");
    // Family is showroom only when every child is force-showroom.
    expect(
      resolveFamilyCommerceMode({
        familyHeroImageUrl: hero,
        anchorSku: "FIN-KIN-MIS-KINDLELIVING",
        children: [{ globalSku: "FIN-KIN-MIS-KINDLELIVING", launchPhase: "phase_1" }],
      }),
    ).toBe("showroom_inquiry");
  });
});


describe("DAI-COLLIDE / BRK-MULTI / bind invariants", () => {
  it("forces dedicated parent for Daisy oval and binds round/brooklyn/lido/woosah/kindle", () => {
    expect(familyRequiresDedicatedParent(["FIN-DAI-TAB-108X56"])).toBe(true);
    expect(familyRequiresDedicatedParent(["FIN-DAI-DIN-TAB-42X30"])).toBe(false);
    expect(resolveWooPullFeedBindTarget({ anchorSku: "FIN-DAI-DIN-TAB-42X30" })).toBe(27959);
    expect(resolveWooPullFeedBindTarget({ anchorSku: "FIN-BRK-COR-SOF-84X34-LS" })).toBe(27767);
    expect(resolveWooPullFeedBindTarget({ anchorSku: "FIN-TJM-MIS-WOOSAH" })).toBe(28334);
    expect(resolveWooPullFeedBindTarget({ anchorSku: "FIN-KIN-MIS-HEATER" })).toBe(28311);
    expect(resolveWooPullFeedBindTarget({ anchorSku: "FIN-TJM-UMB" })).toBe(28337);
    expect(WOO_PULL_FEED_BIND_OVERRIDES["FIN-BRV-BCH-96X34"]).toBe(28202);
  });

  it("enforces 0 Woo post ID collisions across families", () => {
    const families = dedupeFamilyBindTargets([
      { familyKey: "round", targetWooPostId: 27959 },
      { familyKey: "oval", targetWooPostId: 27959, forceDedicatedParent: true },
      { familyKey: "brk-a", targetWooPostId: 27767 },
      { familyKey: "brk-b", targetWooPostId: 27767 },
    ]);
    const claimed = families
      .map((f) => f.targetWooPostId)
      .filter((id): id is number => typeof id === "number" && id > 0);
    expect(new Set(claimed).size).toBe(claimed.length);
    expect(families.find((f) => f.familyKey === "oval")?.targetWooPostId ?? null).toBeNull();
    expect(families.find((f) => f.familyKey === "brk-b")?.targetWooPostId ?? null).toBeNull();
  });
});

describe("WOOSAH-TWIN / KINDLE-CROSS", () => {
  it("drafts -2 / lamp twin and keeps clean winners out of draftPostIds", () => {
    expect(WOO_PULL_FEED_DRAFT_POST_IDS).toEqual([
      31098, 28315, 28296, 28136, 30724, 31351,
    ]);
    expect(WOO_PULL_FEED_DRAFT_POST_IDS).not.toContain(28334);
    expect(WOO_PULL_FEED_DRAFT_POST_IDS).not.toContain(28311);
    expect(WOO_PULL_FEED_DRAFT_POST_IDS).not.toContain(30439);
    expect(resolveWooPullFeedBindTarget({ anchorSku: "FIN-BRK-SGL-CHS-38X79" })).toBe(
      30439,
    );
    expect(resolveWooPullFeedBindTarget({ anchorSku: "FIN-WFT-FIR-TAB-56X36" })).toBe(
      28127,
    );
    expect(resolveWooPullFeedBindTarget({ anchorSku: "3P-TJM-CHA-MIBSTER" })).toBe(28333);
    expect(resolveWooPullFeedBindTarget({ anchorSku: "FIN-ESY-MIS" })).toBe(28302);
    expect(resolveWooPullFeedBindTarget({ anchorSku: "FIN-FLE-ZEN-NO-BAS" })).toBe(28305);
    // Live #28334 Woosah / #28311 Heater resolve as ecommerce; Kindle stays showroom.
    expect(WOO_PULL_FEED_FORCE_SHOWROOM_SKUS.has("FIN-TJM-MIS-WOOSAH")).toBe(false);
    expect(WOO_PULL_FEED_FORCE_SHOWROOM_SKUS.has("FIN-KIN-MIS-HEATER")).toBe(false);
    expect(WOO_PULL_FEED_FORCE_SHOWROOM_SKUS.has("FIN-KIN-MIS-KINDLELIVING")).toBe(true);
    expect(
      resolveCommerceMode({
        launchPhase: "phase_1",
        heroImageUrl: WOO_PULL_FEED_HERO_OVERRIDES["FIN-KIN-MIS-HEATER"],
        globalSku: "FIN-KIN-MIS-HEATER",
      }),
    ).toBe("ecommerce");
  });

  it("bindTargets ∩ draftPostIds === ∅", () => {
    const families = Object.entries(WOO_PULL_FEED_BIND_OVERRIDES).map(([sku, id]) => ({
      familyKey: sku,
      targetWooPostId: id,
    }));
    const check = assertBindTargetsDisjointFromDrafts({
      families,
      draftPostIds: WOO_PULL_FEED_DRAFT_POST_IDS,
    });
    expect(check.ok).toBe(true);
    expect(check.overlap).toEqual([]);
  });

  it("plugin releases DRAFT-DUP SKUs before family upsert", () => {
    expect(php).toContain("ccpatio_hub_draft_release_twins_before_bind");
    expect(php).toContain("DRAFT-DUP-");
    expect(php).toContain("ccpatio_hub_release_sku_for_claim");
  });
});

describe("OVERWRITE-GALLERY / F34 / SHOW-OOS / F10", () => {
  it("preserves non-empty gallery semantics and ignores hidden inputs", () => {
    expect(php).toContain("ALWAYS overwrite gallery");
    expect(php).toMatch(/if \( ! empty\( \$gallery_ids \) \) \{/);
    const validatorStart = php.indexOf("function ccpatio_hub_required_swatch_validator_script");
    const validator = php.slice(validatorStart, validatorStart + 2500);
    const isFilledStart = validator.indexOf("function isFilled(");
    const isFilled = validator.slice(
      isFilledStart,
      validator.indexOf("function missingGroups(", isFilledStart),
    );
    expect(isFilled).not.toContain("input[type=hidden]");
    expect(isFilled).toContain(".wapf-checked");
  });

  it("showroom availability filters + OOS scrub + F10 MutationObserver", () => {
    expect(php).toContain("woocommerce_product_is_in_stock");
    expect(php).toContain("woocommerce_get_availability");
    expect(php).toContain("/currently out of stock and unavailable/i");
    expect(php).toContain(".stock.out-of-stock");
    expect(php).toContain("new MutationObserver(");
    expect(php).toContain(".wapf-product-totals");
  });

  it("forceDedicatedParent skips foreign variable adopt (DAI-COLLIDE)", () => {
    expect(php).toContain("forceDedicatedParent");
    expect(php).toContain("$force_dedicated = ! empty( $family['forceDedicatedParent'] )");
  });
});
