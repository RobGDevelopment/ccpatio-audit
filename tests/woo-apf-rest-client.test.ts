import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  classifyApfFieldSlot,
  hubApfSsotSnapshot,
  planHubApfSsotPush,
  syncHubApfSsotToProduct,
  type WooApfProductGroup,
} from "@/server/ecommerce/woo-apf-rest-client";

vi.mock("@/server/woocommerce/woo-catalog-sync", () => ({
  resolveWooConnection: () => ({
    configured: true,
    host: "ccpatiodev2.primeview.com",
    baseUrl: "https://ccpatiodev2.primeview.com",
    authHeader: "Basic dGVzdDp0ZXN0",
    consumerKey: "ck_test",
    consumerSecret: "cs_test",
    source: "env_default" as const,
  }),
}));

function sampleGroup(overrides?: Partial<WooApfProductGroup>): WooApfProductGroup {
  return {
    product_id: 30401,
    layout: { labels_position: "above" },
    variables: [],
    fields: [
      {
        id: "powder",
        label: "Powder-Coated Frames",
        type: "image-swatch",
        choices: [
          { id: "a", label: "Black" },
          { id: "b", label: "Extra Mystery Coat" },
        ],
      },
      {
        id: "sun",
        label: "Premium Sunbrella® Fabrics",
        type: "image-swatch",
        choices: [
          { id: "s1", label: "Canvas White" },
          { id: "s2", label: "Shelter White" },
        ],
      },
      {
        id: "ult",
        label: "Premium Ultraleather® Fabrics",
        type: "image-swatch",
        choices: [
          { id: "u1", label: "Beacon" },
          { id: "u2", label: "Not A Real Ultra" },
        ],
      },
      {
        id: "dek",
        label: "Dekton",
        type: "image-swatch",
        choices: [
          { id: "d1", label: "Aldem" },
          { id: "d2", label: "Mystery Stone" },
        ],
      },
      {
        id: "tier",
        label: "Cushion",
        type: "radio",
        choices: [
          { id: "t1", label: "Premium Sunbrella®" },
          { id: "t2", label: "Premium Ultraleather®" },
        ],
      },
    ],
    ...overrides,
  };
}

describe("woo-apf-rest-client Hub SSOT planning", () => {
  it("documents Hub SSOT counts: 6 powder / 16 sunbrella / 4 ultra / 6 dekton", () => {
    const snap = hubApfSsotSnapshot();
    expect(snap.powders).toHaveLength(6);
    expect(snap.sunbrella).toHaveLength(16);
    expect(snap.ultraleather).toHaveLength(4);
    expect(snap.dektons).toHaveLength(6);
  });

  it("classifies APF field slots from discovered staging labels", () => {
    expect(classifyApfFieldSlot({ label: "Powder-Coated Frames", type: "image-swatch" })).toBe(
      "powder",
    );
    expect(
      classifyApfFieldSlot({ label: "Premium Sunbrella® Fabrics", type: "image-swatch" }),
    ).toBe("sunbrella");
    expect(
      classifyApfFieldSlot({
        label: "Accent Pillow Ultraleather® Fabric",
        type: "image-swatch",
      }),
    ).toBe("ultraleather_pillow");
    expect(classifyApfFieldSlot({ label: "Dekton", type: "image-swatch" })).toBe("dekton");
    expect(classifyApfFieldSlot({ label: "Cushion", type: "radio" })).toBeNull();
  });

  it("plans non-empty Hub SSOT remaps for Frame / Fabric / Dekton", () => {
    const plan = planHubApfSsotPush({
      productId: 30401,
      globalSku: "FIN-BRV-ARM-SOF-72X34",
      group: sampleGroup(),
    });
    expect(plan.skippedReason).toBeNull();
    expect(plan.patches.length).toBeGreaterThanOrEqual(4);
    const powder = plan.patches.find((p) => p.slot === "powder");
    const sun = plan.patches.find((p) => p.slot === "sunbrella");
    const ultra = plan.patches.find((p) => p.slot === "ultraleather");
    const dek = plan.patches.find((p) => p.slot === "dekton");
    expect(powder?.afterLabels).toHaveLength(6);
    expect(sun?.afterLabels).toHaveLength(16);
    expect(ultra?.afterLabels).toHaveLength(4);
    expect(dek?.afterLabels).toHaveLength(6);
    expect(powder?.changed).toBe(true);
    expect(sun?.changed).toBe(true);
  });

  it("skips FIN-TJM-* / 3P-* molded resin (Finish/Hardware Only)", () => {
    const plan = planHubApfSsotPush({
      productId: 28333,
      globalSku: "3P-TJM-CHA-MIBSTER",
      group: sampleGroup({ product_id: 28333 }),
    });
    expect(plan.skippedReason).toMatch(/Finish\/Hardware Only/i);
    expect(plan.patches).toEqual([]);
  });
});

describe("woo-apf-rest-client dry-run gate", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    delete process.env.CCPATIO_APF_REST_LIVE;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.CCPATIO_APF_REST_LIVE;
  });

  it("defaults to dry-run and never PUT/PATCHes staging", async () => {
    fetchMock.mockResolvedValue({
      status: 200,
      json: async () => sampleGroup(),
    });
    const result = await syncHubApfSsotToProduct({
      productId: 30401,
      globalSku: "FIN-BRV-ARM-SOF-72X34",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dryRun).toBe(true);
      expect(result.applied).toBe(false);
      expect(result.plan.patches.some((p) => p.changed)).toBe(true);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain("/wp-json/wc-product-fields/v1/products/30401/group");
    expect(init?.method ?? "GET").toBe("GET");
  });

  it("refuses live apply without CCPATIO_APF_REST_LIVE=1 even when dryRun:false", async () => {
    fetchMock.mockResolvedValue({
      status: 200,
      json: async () => sampleGroup(),
    });
    const result = await syncHubApfSsotToProduct({
      productId: 30401,
      globalSku: "FIN-BRV-ARM-SOF-72X34",
      dryRun: false,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.applied).toBe(false);
      expect(result.dryRun).toBe(true);
    }
    expect(fetchMock.mock.calls.every((c) => (c[1]?.method ?? "GET") === "GET")).toBe(
      true,
    );
  });
});
