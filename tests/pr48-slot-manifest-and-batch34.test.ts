/**
 * PR #48 — Tier-1 SKU Slot Manifest + Gate A required swatch coverage.
 * Tier-3 UnclassifiedMaterialSlotError remains fail-closed (never weakened).
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { evaluateGateA } from "@/server/cad/gateA";
import {
  clearSkuSlotOverridesCache,
  getSkuSlotOverride,
  loadSkuSlotOverrides,
  materialMapFromBindings,
  requiredSlotsForArchetype,
  skuSlotOverridesPath,
} from "@/server/cad/skuSlotManifest";

describe("PR #48 — Tier-1 skuSlotOverrides.json manifest", () => {
  it("commits a 34-SKU Tier-1 manifest with wooWrites:0", () => {
    clearSkuSlotOverridesCache();
    const path = skuSlotOverridesPath();
    expect(existsSync(path)).toBe(true);
    const file = loadSkuSlotOverrides();
    expect(file.wooWrites).toBe(0);
    expect(file.liveObjOverwrites).toBe(0);
    expect(Object.keys(file.skus).length).toBeGreaterThanOrEqual(34);

    const bravada = getSkuSlotOverride("FIN-BRV-CLB-CHA-34X34");
    expect(bravada).toBeTruthy();
    expect(bravada!.requiredSlots).toEqual(
      expect.arrayContaining(["Frame", "Cushion"]),
    );
    expect(bravada!.archetype).toBe("chair");
    // Bindings may be empty when Finisher node-name promotion is authoritative,
    // but when present they must map to canonical slots only.
    for (const [src, dest] of Object.entries(bravada!.bindings ?? {})) {
      expect(src.length).toBeGreaterThan(0);
      expect([
        "Frame",
        "Cushion",
        "Pillows",
        "Top",
        "Body",
        "Ironwood",
        "Arms",
        "Fixed_Accent_Dark",
      ]).toContain(dest);
    }
  });

  it("materialMapFromBindings seeds canonical→source for Finisher CLI", () => {
    const map = materialMapFromBindings({
      Material_26: "Cushion",
      Material_0: "Frame",
      Material_1: "Frame",
    });
    expect(map.Frame).toBe("Material_0");
    expect(map.Cushion).toBe("Material_26");
  });

  it("keeps archetype required-slot contracts fail-closed", () => {
    expect(requiredSlotsForArchetype("chair")).toEqual(["Frame", "Cushion"]);
    expect(requiredSlotsForArchetype("table")).toEqual(["Frame", "Top"]);
    expect(requiredSlotsForArchetype("bench")).toEqual(["Frame"]);
    expect(requiredSlotsForArchetype("resin")).toEqual(["Body"]);
  });
});

describe("PR #48 — Gate A required swatch slot coverage", () => {
  it("fails closed when Frame+Cushion seating GLB is missing Cushion", () => {
    const report = evaluateGateA({
      sku: "FIN-BRV-CLB-CHA-34X34",
      targetLwh: [34, 34, 32],
      measuredLwh: [34, 34, 32],
      minY: 0.01,
      uv: { hasTexcoord0: true, hasTexcoord1: true },
      materials: {
        names: ["Frame"],
        requiredSlots: ["Frame", "Cushion"],
      },
      heroPoster: { bytes: 40_000, uniformLuminance: false },
    });
    expect(report.ok).toBe(false);
    expect(
      report.errors.some((e) => e.includes("missing_required_slot:Cushion")),
    ).toBe(true);
  });

  it("passes when required Frame+Cushion are both present", () => {
    const report = evaluateGateA({
      sku: "FIN-BRV-CLB-CHA-34X34",
      targetLwh: [34, 34, 32],
      measuredLwh: [34, 34, 32],
      minY: 0.01,
      uv: { hasTexcoord0: true, hasTexcoord1: true },
      materials: {
        names: ["Frame", "Cushion", "Pillows"],
        requiredSlots: ["Frame", "Cushion"],
      },
      heroPoster: { bytes: 40_000, uniformLuminance: false },
    });
    expect(report.ok).toBe(true);
  });
});

describe("PR #48 — Finisher Tier-1 wiring (static)", () => {
  it("hub-3d-finisher.py loads skuSlotOverrides + node-name promotion", () => {
    const py = readFileSync(
      join(process.cwd(), "scripts", "cad", "hub-3d-finisher.py"),
      "utf8",
    );
    expect(py).toContain("_load_sku_slot_override_bindings");
    expect(py).toContain("_promote_materials_from_object_names");
    expect(py).toContain("UnclassifiedMaterialSlotError");
    expect(py).toContain("sku-slot-overrides");
    expect(py).toContain("required-slots");
    // Fail-closed Tier-3 threshold must remain 15%
    expect(py).toContain("area_frac >= 0.15");
  });

  it("qa-assert-glb.py accepts --required-slots", () => {
    const py = readFileSync(
      join(process.cwd(), "scripts", "cad", "qa-assert-glb.py"),
      "utf8",
    );
    expect(py).toContain("--required-slots");
    expect(py).toContain("missing_required_slot:");
  });
});
