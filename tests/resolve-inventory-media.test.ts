import { describe, expect, it } from "vitest";
import {
  bridgeDektonSku,
  finishSkuLookupKeys,
  resolveUltraleatherSku,
} from "@/server/ecommerce/katana-ssot-bridge";
import {
  buildInventoryMediaContext,
  extractMillCodes,
  resolveInventoryMedia,
  type InventoryMediaContextInput,
} from "@/server/showroom/resolve-inventory-media";
import { websiteFamilyKeyFor } from "@/server/ecommerce/website-families";
import {
  pickHarvestImage,
  runWooHarvest3d,
  type HarvestListingRow,
} from "@/server/ecommerce/woo-harvest-3d";
import { parseProducts } from "@/server/ecommerce/woo-store-provisioner";
import { summarizeMediaBackfill } from "../scripts/ops/backfill-inventory-and-catalog-media";

function finish(
  sku: string,
  displayName: string,
  extra: Partial<InventoryMediaContextInput["finishes"][number]> = {},
): InventoryMediaContextInput["finishes"][number] {
  return {
    sku,
    displayName,
    category: "fabric",
    thumb: `https://cdn/${sku}-thumb.jpg`,
    texture: `https://cdn/${sku}-2k.jpg`,
    sourceFilename: null,
    uploadedBy: "ecommerce:operator",
    ...extra,
  };
}

function ctxWith(partial: Partial<InventoryMediaContextInput>) {
  return buildInventoryMediaContext({
    catalog: [],
    productAssetUrls: [],
    finishes: [],
    intakeVendorSkus: [],
    skuAliases: [],
    listings: [],
    ...partial,
  });
}

describe("ultraleather SKU aliases", () => {
  it("resolves ULT-* and FAB-UL-* to the roster ultraleather SKUs", () => {
    expect(resolveUltraleatherSku("ULT-BEACON")).toBe("FAB-BEA-ULT");
    expect(resolveUltraleatherSku("FAB-UL-BEA")).toBe("FAB-BEA-ULT");
    expect(resolveUltraleatherSku("ULT-SNOWCAP")).toBe("FAB-SNO-CAP");
    expect(resolveUltraleatherSku("ULT-BLACK-MOOR")).toBe("FAB-BLA-MOO");
    expect(resolveUltraleatherSku("FAB-UL-SAV")).toBe("FAB-SAV-ULT");
    // Token-prefix fallback (not an explicit alias).
    expect(resolveUltraleatherSku("ULT-BEAC")).toBe("FAB-BEA-ULT");
    expect(resolveUltraleatherSku("ULT-ZZZ")).toBeNull();
    expect(resolveUltraleatherSku("FAB-CAN-WHI")).toBeNull();
  });

  it("finishSkuLookupKeys / bridgeDektonSku map ULT-* to the ultraleather roster", () => {
    expect(finishSkuLookupKeys("ult-beacon")).toEqual(
      expect.arrayContaining(["FAB-BEA-ULT", "ULT-BEACON", "FAB-UL-BEA"]),
    );
    expect(bridgeDektonSku("FAB-UL-SNO")).toBe("FAB-SNO-CAP");
    expect(bridgeDektonSku("STN-DKT-ALD")).toBe("DKT-ALDEM");
  });
});

describe("resolveInventoryMedia — finishes", () => {
  it("1/2: exact SKU and cross-prefix (STN-DKT↔DKT, ULT↔FAB)", () => {
    const ctx = ctxWith({
      finishes: [
        finish("DKT-ALDEM", "Aldem", { category: "dekton" }),
        finish("FAB-BEA-ULT", "Beacon"),
      ],
    });
    const exact = resolveInventoryMedia({ sku: "DKT-ALDEM", name: "x" }, ctx);
    expect(exact.matchKey).toBe("exact:DKT-ALDEM");
    expect(exact.imageUrl).toBe("https://cdn/DKT-ALDEM-thumb.jpg");
    expect(exact.fullResImageUrl).toBe("https://cdn/DKT-ALDEM-2k.jpg");

    const stn = resolveInventoryMedia({ sku: "STN-DKT-ALD", name: "Aldem 1.2" }, ctx);
    expect(stn.imageUrl).toBe("https://cdn/DKT-ALDEM-thumb.jpg");
    expect(stn.ecommerceCertified).toBe(true);

    const ult = resolveInventoryMedia({ sku: "ULT-BEACON", name: "Ultraleather Beacon" }, ctx);
    expect(ult.imageUrl).toBe("https://cdn/FAB-BEA-ULT-thumb.jpg");
    expect(ult.name).toBe("Beacon");
    const ul = resolveInventoryMedia({ sku: "FAB-UL-BEA", name: "" }, ctx);
    expect(ul.imageUrl).toBe("https://cdn/FAB-BEA-ULT-thumb.jpg");
  });

  it("3: sku_aliases table (forward) resolves legacy Katana SKUs", () => {
    const ctx = ctxWith({
      finishes: [finish("DKT-NILIUM", "Nilium", { category: "dekton" })],
      skuAliases: [{ alias: "LEGACY-NIL", canonical: "STN-DKT-NIL" }],
    });
    const r = resolveInventoryMedia({ sku: "legacy-nil", name: "" }, ctx);
    expect(r.imageUrl).toBe("https://cdn/DKT-NILIUM-thumb.jpg");
    expect(r.matchKey).toContain("sku_alias");
  });

  it("4: vendor mill code in Katana name matches finish source_filename / intake vendor_sku", () => {
    const ctx = ctxWith({
      finishes: [
        finish("FAB-CAN-WHI", "Canvas White", { sourceFilename: "Fabrics/PV205084.JPG" }),
        finish("FAB-SNO-CAP", "Snowcap"),
      ],
      intakeVendorSkus: [{ canonicalSku: "FAB-SNO-CAP", vendorSku: "4410-0002" }],
    });
    const viaFile = resolveInventoryMedia(
      { sku: "FAB-LEGACY-1", name: "Sunbrella 205084 54in" },
      ctx,
    );
    expect(viaFile.matchKey).toBe("mill:205084");
    expect(viaFile.imageUrl).toBe("https://cdn/FAB-CAN-WHI-thumb.jpg");
    expect(viaFile.ecommerceCertified).toBe(true);

    const viaIntake = resolveInventoryMedia(
      { sku: "FAB-LEGACY-2", name: "Ultraleather 4410-0002" },
      ctx,
    );
    expect(viaIntake.imageUrl).toBe("https://cdn/FAB-SNO-CAP-thumb.jpg");
    expect(extractMillCodes("Roll 4410–0002 x", false)).toEqual(["44100002"]);
  });

  it("5: normalized display name match, restricted to the SKU's finish category", () => {
    const ctx = ctxWith({
      finishes: [
        finish("FAB-BLA-MOO", "Black Moor"),
        finish("PWD-BLACK", "Black", { category: "powder" }),
      ],
    });
    const fab = resolveInventoryMedia({ sku: "FAB-OLD-BM", name: "Ultraleather Black Moor" }, ctx);
    expect(fab.matchKey).toBe("name:black-moor");
    expect(fab.imageUrl).toBe("https://cdn/FAB-BLA-MOO-thumb.jpg");
    const pwd = resolveInventoryMedia({ sku: "PWD-OLD-BLK", name: "Powder Coat Black" }, ctx);
    expect(pwd.imageUrl).toBe("https://cdn/PWD-BLACK-thumb.jpg");
    // Furniture never name-matches a finish.
    const fin = resolveInventoryMedia({ sku: "FIN-ABC-1", name: "Black Chair" }, ctx);
    expect(fin.imageUrl).toBeNull();
    expect(fin.ecommerceCertified).toBe(false);
  });

  it("certified count grows when aliases match (roster-only ULT-* with no asset)", () => {
    const ctx = ctxWith({});
    const r = resolveInventoryMedia({ sku: "ULT-SAVANNA", name: "Savanna" }, ctx);
    expect(r.ecommerceCertified).toBe(true);
    expect(r.imageUrl).toBeNull();
  });
});

describe("resolveInventoryMedia — furniture + family inheritance", () => {
  const listings = [
    {
      globalSku: "FIN-BRV-SOFA-LS",
      wooSku: "FIN-BRV-SOFA-LS",
      productName: "Bravada Sofa Left-Side",
      storefrontDisplayTitle: "Bravada Sofa",
      katanaVariantId: 11,
      catalogImageUrl: "https://hub/bravada-ls.jpg",
    },
    {
      globalSku: "FIN-BRV-SOFA-RS",
      wooSku: "FIN-BRV-SOFA-RS",
      productName: "Bravada Sofa Right-Side",
      storefrontDisplayTitle: "Bravada Sofa Right-Side",
      katanaVariantId: 12,
      catalogImageUrl: null,
    },
    {
      globalSku: "FIN-OTHER-1",
      wooSku: null,
      productName: "Other Chair",
      storefrontDisplayTitle: null,
      katanaVariantId: 13,
      catalogImageUrl: null,
    },
  ];

  it("exact catalog image wins; sibling in the same family fills a gap", () => {
    const ctx = ctxWith({
      catalog: [{ sku: "FIN-BRV-SOFA-LS", imageUrl: "https://hub/bravada-ls.jpg", seoTitle: null }],
      listings,
    });
    expect(
      websiteFamilyKeyFor({
        globalSku: "FIN-BRV-SOFA-RS",
        productName: "Bravada Sofa Right-Side",
        storefrontDisplayTitle: "Bravada Sofa Right-Side",
      }),
    ).toBe("bravada sofa");

    const own = resolveInventoryMedia({ sku: "FIN-BRV-SOFA-LS", variantId: 11, name: "x" }, ctx);
    expect(own.imageUrl).toBe("https://hub/bravada-ls.jpg");

    const sibling = resolveInventoryMedia({ sku: "FIN-BRV-SOFA-RS", variantId: 12, name: "x" }, ctx);
    expect(sibling.imageUrl).toBe("https://hub/bravada-ls.jpg");
    expect(sibling.matchKey).toBe("family:bravada sofa");
    expect(sibling.ecommerceCertified).toBe(true);

    const none = resolveInventoryMedia({ sku: "FIN-OTHER-1", variantId: 13, name: "x" }, ctx);
    expect(none.imageUrl).toBeNull();
  });

  it("legacy row image beats sibling inheritance", () => {
    const ctx = ctxWith({
      catalog: [{ sku: "FIN-BRV-SOFA-LS", imageUrl: "https://hub/bravada-ls.jpg", seoTitle: null }],
      listings,
    });
    const r = resolveInventoryMedia(
      { sku: "FIN-BRV-SOFA-RS", variantId: 12, name: "x", imageUrl: "https://wp/legacy.jpg" },
      ctx,
    );
    expect(r.imageUrl).toBe("https://wp/legacy.jpg");
  });

  it("product_assets image counts as the exact image", () => {
    const ctx = ctxWith({
      productAssetUrls: [{ sku: "fin-other-1", url: "https://hub/asset.jpg" }],
      listings,
    });
    expect(resolveInventoryMedia({ sku: "FIN-OTHER-1", variantId: 13 }, ctx).imageUrl).toBe(
      "https://hub/asset.jpg",
    );
  });
});

describe("backfill summary", () => {
  it("counts matcher gains by kind without touching a database", () => {
    const ctx = ctxWith({ finishes: [finish("FAB-BEA-ULT", "Beacon")] });
    const inputs = [
      { sku: "FAB-BEA-ULT", name: "Beacon" },
      { sku: "ULT-BEACON", name: "Beacon" },
      { sku: "FIN-NOPE", name: "Nope" },
    ];
    const summary = summarizeMediaBackfill(
      inputs.map((input) => ({ input, result: resolveInventoryMedia(input, ctx) })),
      5,
    );
    expect(summary.totalRows).toBe(3);
    expect(summary.withImage).toBe(2);
    expect(summary.gainedViaMatcher).toBe(1);
    expect(summary.byMatchKind.exact).toBe(1);
    expect(summary.samples[0]?.sku).toBe("ULT-BEACON");
  });
});

describe("woo-harvest photos", () => {
  const product = (sku: string, img?: string, id = 1) => ({
    id,
    sku,
    status: "publish",
    type: "simple",
    parent_id: 0,
    name: sku,
    meta_data: [] as Array<{ key: string; value: unknown }>,
    ...(img ? { primary_image_url: img } : {}),
  });

  it("parseProducts exposes images[0].src (and variation image.src)", () => {
    const [a, b, c] = parseProducts([
      { id: 1, sku: "fin-a", images: [{ src: "https://wp/a.jpg" }, { src: "https://wp/a2.jpg" }] },
      { id: 2, sku: "fin-b", image: { src: "https://wp/b.jpg" } },
      { id: 3, sku: "fin-c", images: [] },
    ]);
    expect(a?.primary_image_url).toBe("https://wp/a.jpg");
    expect(b?.primary_image_url).toBe("https://wp/b.jpg");
    expect(c && "primary_image_url" in c).toBe(false);
  });

  it("pickHarvestImage requires FIN-* and ignores Woo placeholders", () => {
    expect(pickHarvestImage(product("FIN-X", "https://wp/x.jpg"))?.imageUrl).toBe("https://wp/x.jpg");
    expect(pickHarvestImage(product("OTHER", "https://wp/x.jpg"))).toBeNull();
    expect(
      pickHarvestImage(product("FIN-X", "https://wp/woocommerce-placeholder.png")),
    ).toBeNull();
    expect(pickHarvestImage(product("FIN-X"))).toBeNull();
  });

  it("dry_run / apply fill only empty unlocked catalog images; 3D fields untouched", async () => {
    const base = {
      model_3d_glb_url: null,
      model_3d_usdz_url: null,
      operator_locked_fields: [] as string[],
      catalog_exists: true,
    };
    const listings: HarvestListingRow[] = [
      { ...base, id: "l1", global_sku: "FIN-EMPTY", woo_sku: "FIN-EMPTY", catalog_image_url: null },
      { ...base, id: "l2", global_sku: "FIN-HAS", woo_sku: "FIN-HAS", catalog_image_url: "https://hub/x.jpg" },
      {
        ...base,
        id: "l3",
        global_sku: "FIN-LOCKED",
        woo_sku: "FIN-LOCKED",
        catalog_image_url: null,
        operator_locked_fields: ["image_url"],
      },
      { ...base, id: "l4", global_sku: "FIN-NOCAT", woo_sku: "FIN-NOCAT", catalog_exists: false },
    ];
    const products = [
      product("FIN-EMPTY", "https://wp/empty.jpg", 1),
      product("FIN-HAS", "https://wp/has.jpg", 2),
      product("FIN-LOCKED", "https://wp/locked.jpg", 3),
      product("FIN-NOCAT", "https://wp/nocat.jpg", 4),
      product("FIN-NOLISTING", "https://wp/nolisting.jpg", 5),
    ];
    const writes: Array<{ globalSku: string; imageUrl: string }> = [];
    const threeD: unknown[] = [];
    const deps = {
      paginateProducts: async () => products as never,
      listListingsBySkus: async () => listings,
      updateListing3d: async (u: unknown) => {
        threeD.push(u);
      },
      updateCatalogImage: async (u: { globalSku: string; imageUrl: string }) => {
        writes.push(u);
        return true;
      },
    };

    const dry = await runWooHarvest3d({ mode: "dry_run" }, deps);
    expect(dry.matchedImageSkus).toBe(5);
    expect(dry.imagesWouldUpdate).toBe(1);
    expect(dry.imagesSkippedHubHasValue).toBe(1);
    expect(dry.imagesSkippedLocked).toBe(1);
    expect(dry.imagesSkippedNoCatalog).toBe(1);
    expect(dry.imagesSkippedNoListing).toBe(1);
    expect(dry.imagesUpdated).toBe(0);
    expect(writes).toHaveLength(0);
    // Existing 3D fields still present and zeroed.
    expect(dry.wouldUpdate).toBe(0);
    expect(dry.matchedFinSkus).toBe(0);

    const applied = await runWooHarvest3d({ mode: "apply" }, deps);
    expect(applied.imagesUpdated).toBe(1);
    expect(writes).toEqual([{ globalSku: "FIN-EMPTY", imageUrl: "https://wp/empty.jpg" }]);
    expect(threeD).toHaveLength(0);
    expect(applied.ok).toBe(true);
  });

  it("race: guarded catalog write that matches no row is reported as hub-has-value", async () => {
    const result = await runWooHarvest3d(
      { mode: "apply" },
      {
        paginateProducts: async () => [product("FIN-EMPTY", "https://wp/e.jpg")] as never,
        listListingsBySkus: async () => [
          {
            id: "l1",
            global_sku: "FIN-EMPTY",
            woo_sku: "FIN-EMPTY",
            model_3d_glb_url: null,
            model_3d_usdz_url: null,
            operator_locked_fields: [],
            catalog_image_url: null,
            catalog_exists: true,
          },
        ],
        updateCatalogImage: async () => false,
      },
    );
    expect(result.imagesUpdated).toBe(0);
    expect(result.imagesSkippedHubHasValue).toBe(1);
  });
});
