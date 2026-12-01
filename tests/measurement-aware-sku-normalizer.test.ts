import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertSafeForAllDownstream,
  buildUniformFinSku,
  guardDownstreamDispatch,
  isAmbiguousGenericFinStem,
  normalizeAndResolveSku,
  parseProductMeasurements,
  resolveInboundProductToHubSku,
  type HubSkuRosterEntry,
} from "@/server/ecommerce/measurement-aware-sku-normalizer";

const ROOT = process.cwd();
function read(rel: string): string {
  return readFileSync(join(ROOT, rel), "utf8");
}

const BRAVADA_72_HUB: HubSkuRosterEntry = {
  globalSku: "FIN-BRV-ARM-SOF-72X34",
  productName: 'BRAVADA ARMLESS SOFA 72" x 34" x 31" BH',
  slug: "bravada-armless-sofa-72",
  wooSku: "FIN-BRV-ARM-SOF-72X34",
  lengthIn: 72,
  depthIn: 34,
  heightIn: 31,
  steelMsrp: 2880,
  aluminumMsrp: 3312,
  aliases: ["FIN-BRV-ARM-SOF-72X34-ALU"],
};

describe("parseProductMeasurements", () => {
  it("parses L×D×H, BH, and collection/type for Bravada armless sofa", () => {
    const parsed = parseProductMeasurements({
      title: 'BRAVADA ARMLESS SOFA 72" x 34" x 31" BH',
      collection: "Bravada",
    });
    expect(parsed.collectionCode).toBe("BRV");
    expect(parsed.typeCode).toBe("ARM-SOF");
    expect(parsed.lengthIn).toBe(72);
    expect(parsed.depthIn).toBe(34);
    expect(parsed.heightIn).toBe(31);
    expect(parsed.dimsToken).toBe("72X34");
    expect(parsed.titleKey).toContain("BRAVADA ARMLESS SOFA 72");
  });

  it("parses diameter for round daybeds", () => {
    const parsed = parseProductMeasurements({
      title: 'BRAVADA ROUND DAYBED 84" DIAMETER',
      collection: "Bravada",
    });
    expect(parsed.diameterIn).toBe(84);
    expect(parsed.typeCode).toBe("DYB");
    expect(parsed.dimsToken).toBe("84X84");
  });

  it("parses bar vs counter height and seat height", () => {
    const bar = parseProductMeasurements({
      title: 'FLY LEG BARSTOOL (BAR HEIGHT) 18" x 18" x 30" SH',
      collection: "Ocean",
    });
    expect(bar.heightSpec).toBe("BAR");
    expect(bar.seatHeightIn).toBe(30);
    expect(bar.dimsToken).toBe("18X18");
    expect(bar.typeCode).toBe("FLY-BST");

    const cnt = parseProductMeasurements({
      title: 'FLY LEG BARSTOOL (COUNTER HEIGHT) 18" x 18" x 24" SH',
      collection: "Ocean",
    });
    expect(cnt.heightSpec).toBe("CNT");
    expect(cnt.seatHeightIn).toBe(24);
  });

  it("extracts Kindle / Tenjam item tokens instead of collapsing to MIS/CHA", () => {
    expect(
      parseProductMeasurements({ title: "KINDLE LIVING HEATER (Allison)" }).itemToken,
    ).toBe("HEATER");
    expect(
      parseProductMeasurements({ title: "KINDLE LIVING LUMEN LAMP" }).itemToken,
    ).toBe("LAMP");
    expect(parseProductMeasurements({ title: "TENJAM FREELO CHAIR" }).itemToken).toBe(
      "FREELO",
    );
    expect(parseProductMeasurements({ title: "TENJAM MOON CHAIR" }).itemToken).toBe(
      "MOON",
    );
    expect(
      parseProductMeasurements({ title: 'LAYLO LOUNGER W/4" Risers' }).itemToken,
    ).toBe("LAYLO");
  });

  it("parses left/right facing", () => {
    expect(
      parseProductMeasurements({
        title: 'BROOKLYN CORNER CHAISE 72" x 34" (right-side Facing)',
      }).facing,
    ).toBe("RS");
    expect(
      parseProductMeasurements({
        title: "FIN-BRV-COR-SOF-72X34-LS",
        externalSku: "FIN-BRV-COR-SOF-72X34-LS",
      }).facing,
    ).toBe("LS");
  });
});

describe("buildUniformFinSku", () => {
  it("builds FIN-[COL]-[TYPE]-[DIMS][-SPEC]", () => {
    const sofa = parseProductMeasurements({
      title: 'BRAVADA ARMLESS SOFA 72" x 34" x 31" BH',
      collection: "Bravada",
    });
    expect(buildUniformFinSku(sofa)).toBe("FIN-BRV-ARM-SOF-72X34");

    const bar = parseProductMeasurements({
      title: 'FLY LEG BARSTOOL (BAR HEIGHT) 18" x 18"',
      collection: "Ocean",
    });
    expect(buildUniformFinSku(bar)).toBe("FIN-OCN-FLY-BST-18X18-BAR");

    const heater = parseProductMeasurements({
      title: "KINDLE LIVING HEATER",
      collection: "Kindle",
    });
    expect(buildUniformFinSku(heater)).toBe("FIN-KIN-MIS-HEATER");

    const moon = parseProductMeasurements({
      title: "TENJAM MOON CHAIR",
      collection: "Tenjam",
    });
    expect(buildUniformFinSku(moon)).toBe("FIN-TJM-CHA-MOON");
  });
});

describe("normalizeAndResolveSku — alias + collision fail-safe", () => {
  it("reuses Hub FIN-* for whitespace-variant titles when prices match Row 16 (no duplicate mint)", () => {
    const result = normalizeAndResolveSku(
      {
        title: 'BRAVADA ARMLESS SOFA 72" x 34"  x 31" BH',
        collection: "Bravada",
        steelMsrp: 2880,
        aluminumMsrp: 3312,
      },
      [BRAVADA_72_HUB],
    );
    // Proposed SKU equals Hub canonical → reuse (not a second Hub product).
    expect(result.action).toBe("reuse");
    expect(result.canonicalSku).toBe("FIN-BRV-ARM-SOF-72X34");
    expect(result.proposedSku).toBe("FIN-BRV-ARM-SOF-72X34");
    expect(result.blockDownstream).toBe(false);
    expect(result.collision).toBe("exact_canonical");
  });

  it("quarantines Row 19 price conflict against Hub Row 16 SSOT without minting a duplicate", () => {
    const result = normalizeAndResolveSku(
      {
        title: 'BRAVADA ARMLESS SOFA 72" x 34" x 31" BH',
        collection: "Bravada",
        externalSku: "FIN-BRV-ARM-SOF-72X34",
        steelMsrp: 3360,
        aluminumMsrp: 3864,
      },
      [BRAVADA_72_HUB],
    );
    expect(result.action).toBe("quarantine");
    expect(result.collision).toBe("price_conflict");
    expect(result.blockDownstream).toBe(true);
    expect(result.canonicalSku).toBe("FIN-BRV-ARM-SOF-72X34");
  });

  it("maps blank-SKU Yardi slug onto Hub FIN-* without creating a duplicate product", () => {
    const result = normalizeAndResolveSku(
      {
        title: 'BRAVADA ARMLESS SOFA 72" x 34" x 31" BH',
        slug: "bravada-armless-sofa-72",
        steelMsrp: 2880,
        aluminumMsrp: 3312,
      },
      [BRAVADA_72_HUB],
    );
    expect(["reuse", "alias"]).toContain(result.action);
    expect(result.canonicalSku).toBe("FIN-BRV-ARM-SOF-72X34");
    expect(result.blockDownstream).toBe(false);
    expect(result.aliasCandidates).toContain("bravada-armless-sofa-72");
  });

  it("keeps bar and counter height stools on unique SKUs (no silent FIN-*-BST collapse)", () => {
    const roster: HubSkuRosterEntry[] = [
      {
        globalSku: "FIN-OCN-FLY-BST-18X18-CNT",
        productName: 'FLY LEG BARSTOOL (COUNTER HEIGHT) 18" x 18"',
        lengthIn: 18,
        depthIn: 18,
        steelMsrp: 780,
      },
    ];
    const bar = normalizeAndResolveSku(
      {
        title: 'FLY LEG BARSTOOL (BAR HEIGHT) 18" x 18"',
        collection: "Ocean",
        steelMsrp: 810,
      },
      roster,
    );
    expect(bar.proposedSku).toBe("FIN-OCN-FLY-BST-18X18-BAR");
    expect(bar.action).toBe("mint");
    expect(bar.blockDownstream).toBe(false);
    expect(bar.proposedSku).not.toBe(roster[0]!.globalSku);
  });

  it("quarantines bare FIN-*-MIS / FIN-*-CHA without item or dims", () => {
    const kindle = normalizeAndResolveSku({
      title: "KINDLE LIVING ACCESSORY",
      collection: "Kindle",
    });
    expect(kindle.action).toBe("quarantine");
    expect(kindle.collision).toBe("generic_stem_collision");
    expect(kindle.blockDownstream).toBe(true);

    const tenjam = normalizeAndResolveSku({
      title: "TENJAM CHAIR",
      collection: "Tenjam",
    });
    expect(tenjam.action).toBe("quarantine");
    expect(tenjam.blockDownstream).toBe(true);
  });

  it("mints distinct Kindle heater / lamp and Tenjam Freelo / Moon identities", () => {
    const heater = normalizeAndResolveSku({
      title: "KINDLE LIVING HEATER",
      collection: "Kindle",
      steelMsrp: 4995,
    });
    const lamp = normalizeAndResolveSku({
      title: "KINDLE LIVING LUMEN LAMP",
      collection: "Kindle",
      steelMsrp: 4975,
    });
    expect(heater.proposedSku).toBe("FIN-KIN-MIS-HEATER");
    expect(lamp.proposedSku).toBe("FIN-KIN-MIS-LAMP");
    expect(heater.proposedSku).not.toBe(lamp.proposedSku);
    expect(heater.action).toBe("mint");
    expect(lamp.action).toBe("mint");

    const freelo = normalizeAndResolveSku({
      title: "TENJAM FREELO CHAIR",
      collection: "Tenjam",
      steelMsrp: 499.99,
    });
    const moon = normalizeAndResolveSku({
      title: "TENJAM MOON CHAIR",
      collection: "Tenjam",
      steelMsrp: 749.99,
    });
    expect(freelo.proposedSku).toBe("FIN-TJM-CHA-FREELO");
    expect(moon.proposedSku).toBe("FIN-TJM-CHA-MOON");
    expect(freelo.proposedSku).not.toBe(moon.proposedSku);
  });

  it("quarantines dimension conflicts against an existing Hub SKU", () => {
    const result = normalizeAndResolveSku(
      {
        title: 'BRAVADA ARMLESS SOFA 84" x 34" x 31" BH',
        externalSku: "FIN-BRV-ARM-SOF-72X34",
        lengthIn: 84,
        depthIn: 34,
        steelMsrp: 2880,
      },
      [BRAVADA_72_HUB],
    );
    expect(result.action).toBe("quarantine");
    expect(result.collision).toBe("dimension_conflict");
    expect(result.blockDownstream).toBe(true);
  });

  it("aliases external non-FIN SKU onto canonical when dims/prices agree", () => {
    const result = normalizeAndResolveSku(
      {
        title: 'BRAVADA ARMLESS SOFA 72" x 34" x 31" BH',
        externalSku: "YARDI-BRV-72-ARMLESS",
        steelMsrp: 2880,
        aluminumMsrp: 3312,
      },
      [BRAVADA_72_HUB],
    );
    expect(result.action).toBe("alias");
    expect(result.canonicalSku).toBe("FIN-BRV-ARM-SOF-72X34");
    expect(result.aliasCandidates).toContain("YARDI-BRV-72-ARMLESS");
  });
});

describe("factory / order downstream guardrails", () => {
  it("blocks Katana, factory, QBO, and GHL when collision is quarantined", () => {
    const quarantined = normalizeAndResolveSku(
      {
        title: 'BRAVADA ARMLESS SOFA 72" x 34" x 31" BH',
        steelMsrp: 3360,
        aluminumMsrp: 3864,
      },
      [BRAVADA_72_HUB],
    );
    for (const channel of ["katana", "factory", "qbo", "ghl", "woocommerce"] as const) {
      const gate = guardDownstreamDispatch(quarantined, channel);
      expect(gate.allowed).toBe(false);
      expect(gate.channel).toBe(channel);
    }
  });

  it("allows deterministic resolved FIN-* through all downstream channels", () => {
    const ok = normalizeAndResolveSku(
      {
        title: 'BRAVADA ARMLESS SOFA 72" x 34" x 31" BH',
        steelMsrp: 2880,
        aluminumMsrp: 3312,
      },
      [BRAVADA_72_HUB],
    );
    expect(assertSafeForAllDownstream(
      {
        title: 'BRAVADA ARMLESS SOFA 72" x 34" x 31" BH',
        steelMsrp: 2880,
        aluminumMsrp: 3312,
      },
      [BRAVADA_72_HUB],
    ).canonicalSku).toBe("FIN-BRV-ARM-SOF-72X34");

    for (const channel of ["katana", "factory", "qbo", "ghl"] as const) {
      expect(guardDownstreamDispatch(ok, channel).allowed).toBe(true);
    }
  });

  it("assertSafeForAllDownstream throws on unresolved Kindle MIS stem", () => {
    expect(() =>
      assertSafeForAllDownstream({
        title: "KINDLE LIVING ACCESSORY",
        collection: "Kindle",
      }),
    ).toThrow(/sku-normalizer/);
  });

  it("resolveInboundProductToHubSku quarantines Row 19 price conflict without minting", () => {
    const hit = resolveInboundProductToHubSku(
      {
        title: 'BRAVADA ARMLESS SOFA 72" x 34" x 31" BH',
        externalSku: "FIN-BRV-ARM-SOF-72X34",
        steelMsrp: 3360,
        aluminumMsrp: 3864,
      },
      [BRAVADA_72_HUB],
    );
    expect(hit.quarantine).toBe(true);
    expect(hit.hubSku).toBe("FIN-BRV-ARM-SOF-72X34");
    expect(hit.result.collision).toBe("price_conflict");
  });

  it("isAmbiguousGenericFinStem detects bare MIS/CHA only", () => {
    expect(isAmbiguousGenericFinStem("FIN-KIN-MIS")).toBe(true);
    expect(isAmbiguousGenericFinStem("FIN-KIN-MIS-HEATER")).toBe(false);
    expect(isAmbiguousGenericFinStem("FIN-BRV-ARM-SOF-72X34")).toBe(false);
  });
});

describe("live harvest + order ingress + factory wiring", () => {
  it("wires normalizer into woo-harvest-3d / catalog / sku-resolver / resolve-linked-sku", () => {
    const harvest3d = read("src/server/ecommerce/woo-harvest-3d.ts");
    expect(harvest3d).toContain("resolveInboundProductToHubSku");
    expect(harvest3d).toContain("loadHubSkuRoster");
    expect(harvest3d).toContain("normalizer_");

    const harvest = read("src/server/ecommerce/woo-harvest-catalog.ts");
    expect(harvest).toContain("resolveInboundProductToHubSku");
    expect(harvest).toContain("loadHubSkuRoster");
    expect(harvest).toContain("skipped_quarantine");
    expect(harvest).toContain("WOO_HARVEST_SSOT_DENYLIST");

    const resolver = read("src/server/woocommerce/sku-resolver.ts");
    expect(resolver).toContain("resolveInboundProductToHubSku");
    expect(resolver).toContain("guardDownstreamDispatch");
    expect(resolver).toContain("isAmbiguousGenericFinStem");
    expect(resolver).toContain("measurement-aware collision guard");

    const factory = read("src/server/factory-bom/resolve-linked-sku.ts");
    expect(factory).toContain("assertFactorySkuSafeForDownstream");
    expect(factory).toContain("resolveInboundProductToHubSku");
    expect(factory).toContain("guardDownstreamDispatch");

    expect(
      existsSync(join(ROOT, "src/server/ecommerce/hub-sku-roster.ts")),
    ).toBe(true);
    expect(
      existsSync(
        join(ROOT, "scripts/ops/preview-measurement-aware-sku-normalizer.ts"),
      ),
    ).toBe(true);
  });
});
