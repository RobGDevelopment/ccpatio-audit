/** Pure comparison logic of the read-only finish vs W3D seed parity audit (no DB). */
import { describe, expect, it } from "vitest";
import { compareFinishToSeed } from "../scripts/audit/check-finish-w3d-parity";
import { W3D_SWATCH_REGISTRY } from "../src/server/shipping/w3d-swatch-registry-v1821";

const seed = (sku: string) => W3D_SWATCH_REGISTRY.find((r) => r.sku === sku)!;
const row = (over: Record<string, string | null>) => ({
  sku: "FAB-CAN-NAV",
  display_name: "Canvas Navy",
  finish_category: "fabric",
  material_family: "sunbrella_cloth",
  texture_2k_url: seed("FAB-CAN-NAV").url,
  pattern_repeat_w_in: "12.000",
  repeat_inches_x: "8.00",
  uploaded_by: null,
  ...over,
});

describe("compareFinishToSeed", () => {
  it("a calibrated row matching the seed has no drift and no live change", () => {
    const r = compareFinishToSeed(row({}), seed("FAB-CAN-NAV"));
    expect(r).toMatchObject({ status: "active", nameDrift: "none", textureDrift: "none", scaleDrift: "none" });
    expect(r.liveWouldChange).toEqual([]);
  });

  it("flags missing rows, Entzo -> Edora names and Dekton scale as n/a", () => {
    expect(compareFinishToSeed(undefined, seed("FAB-CAN-NAV")).status).toBe("missing");
    const dkt = compareFinishToSeed(
      row({ sku: "DKT-EDORA", display_name: "Entzo", finish_category: "dekton", texture_2k_url: seed("DKT-EDORA").url }),
      seed("DKT-EDORA"),
    );
    expect(dkt).toMatchObject({ nameDrift: "name", scaleDrift: "n/a", liveWouldChange: [] });
  });

  it("uncalibrated or poisoned rows fall back to the seed instead of changing live", () => {
    const r = compareFinishToSeed(
      row({ texture_2k_url: "https://www.ccpatio.com/x/metallic_single_map.jpg", pattern_repeat_w_in: null, repeat_inches_x: null }),
      seed("FAB-CAN-NAV"),
    );
    expect(r).toMatchObject({ textureDrift: "poison", scaleDrift: "missing", liveWouldChange: [] });
    expect(r.calibrationFallback.length).toBe(2);
  });

  it("reports a live scale change when the Hub repeat differs from the seed", () => {
    const r = compareFinishToSeed(row({ pattern_repeat_w_in: "54.000" }), seed("FAB-CAN-NAV"));
    expect(r.scaleDrift).toBe("differs");
    expect(r.liveWouldChange).toEqual(["scale 12 -> 54"]);
  });

  it("disabled rows report a tombstone", () => {
    const r = compareFinishToSeed(row({ uploaded_by: "ecommerce:disabled" }), seed("FAB-CAN-NAV"));
    expect(r.status).toBe("disabled");
    expect(r.liveWouldChange).toEqual(["tombstone (finish disabled in Hub)"]);
  });
});
