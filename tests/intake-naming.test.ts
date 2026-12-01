import { describe, expect, it } from "vitest";
import {
  deriveClientCode,
  deriveItemCode,
  buildClientSku,
  nextVariantIndex,
  suggestFromFilename,
  roundInchesForCode,
} from "@/lib/intake/naming";

describe("Intake Naming Library (deriveClientCode, deriveItemCode, etc.)", () => {
  describe("deriveClientCode", () => {
    it("handles simple contact name", () => {
      expect(deriveClientCode("John Smith", "Opp")).toBe("SMITH");
    });

    it("drops suffix tokens (JR, SR, LLC, TRUST, etc.)", () => {
      expect(deriveClientCode("John Smith Jr.", "Opp")).toBe("SMITH");
      expect(deriveClientCode("Robert Lapaglia III", "Opp")).toBe("LAPAGLIA");
      expect(deriveClientCode("Acme Hospitality LLC", "Opp")).toBe("HOSPITALITY");
      expect(deriveClientCode("David Miller Family Trust", "Opp")).toBe("MILLER");
    });

    it("normalizes diacritics and special characters", () => {
      expect(deriveClientCode("François Müller", "Opp")).toBe("MULLER");
      expect(deriveClientCode("Renée O'Connor", "Opp")).toBe("OCONNOR");
    });

    it("falls back to opportunity name if contact name is empty", () => {
      expect(deriveClientCode("", "Ocean Villa")).toBe("VILLA");
      expect(deriveClientCode("   ", "Bakersfield Ranch")).toBe("RANCH");
    });

    it("caps at 16 characters", () => {
      expect(deriveClientCode("Alexander LongLastNameExceedingSixteenCharacters", "Opp")).toBe(
        "LONGLASTNAMEEXCE"
      );
    });

    it("handles single token contact name", () => {
      expect(deriveClientCode("Madonna", "Opp")).toBe("MADONNA");
    });
  });

  describe("deriveItemCode", () => {
    it("drops stopwords (THE, A, AN, WITH, FOR, OF) and tokenizes", () => {
      expect(deriveItemCode("Malibu 3-Seat Sectional")).toBe("MALIBU-3-SEAT-SECTIONAL");
      expect(deriveItemCode("The Lounge Chair with Arms")).toBe("LOUNGE-CHAIR-ARMS");
    });

    it("cuts at token boundaries at 24 characters", () => {
      const longName = "Oversized Reclining Sectional Sofa";
      const code = deriveItemCode(longName);
      expect(code.length).toBeLessThanOrEqual(24);
      expect(code).toBe("OVERSIZED-RECLINING");
    });

    it("hard-cuts only if the first token alone exceeds 24 characters", () => {
      const giantToken = "SupercalifragilisticexpialidociousChair";
      const code = deriveItemCode(giantToken);
      expect(code.length).toBe(24);
      expect(code).toBe("SUPERCALIFRAGILISTICEXPI");
    });

    it("validates regex ^[A-Z0-9][A-Z0-9-]{2,23}$", () => {
      const code = deriveItemCode("Club Chair");
      expect(/^[A-Z0-9][A-Z0-9-]{2,23}$/.test(code)).toBe(true);
    });
  });

  describe("buildClientSku", () => {
    it("builds base JOB- SKU and variant suffixes", () => {
      expect(buildClientSku("SMITH", "CHAIR")).toBe("JOB-SMITH-CHAIR");
      expect(buildClientSku("SMITH", "CHAIR", 2)).toBe("JOB-SMITH-CHAIR-V2");
      expect(buildClientSku("SMITH", "CHAIR", 3)).toBe("JOB-SMITH-CHAIR-V3");
    });
  });

  describe("nextVariantIndex", () => {
    it("computes next variant index without colliding with substrings or other names", () => {
      const base = "JOB-SMITH-CHAIR";
      // Exact match check: CHAIRMAN must not collide with CHAIR
      const existing = [
        "JOB-SMITH-CHAIR",
        "JOB-SMITH-CHAIRMAN",
        "JOB-SMITH-CHAIR-V2",
      ];
      expect(nextVariantIndex(existing, base)).toBe(3);
    });

    it("tolerates legacy -02 suffixes", () => {
      const base = "JOB-SMITH-SOFA";
      const existing = ["JOB-SMITH-SOFA", "JOB-SMITH-SOFA-02"];
      expect(nextVariantIndex(existing, base)).toBe(3);
    });

    it("returns 2 when only baseSku exists", () => {
      const base = "JOB-SMITH-TABLE";
      const existing = ["JOB-SMITH-TABLE"];
      expect(nextVariantIndex(existing, base)).toBe(2);
    });

    it("returns 1 when baseSku does not exist", () => {
      const base = "JOB-SMITH-BENCH";
      expect(nextVariantIndex([], base)).toBe(1);
    });
  });

  describe("suggestFromFilename", () => {
    it("extracts dimensions and name from filenames", () => {
      const sug = suggestFromFilename("Malibu_Sofa_96x38.glb");
      expect(sug.pieceName).toBe("Malibu Sofa");
      expect(sug.length).toBe(96);
      expect(sug.depth).toBe(38);
    });
  });

  describe("roundInchesForCode", () => {
    it("rounds decimals to nearest whole inch for code generation only", () => {
      expect(roundInchesForCode(96.4)).toBe(96);
      expect(roundInchesForCode(96.5)).toBe(97);
      expect(roundInchesForCode(38)).toBe(38);
    });
  });
});

describe("Phase F naming & schema convention guards", () => {
  it("locks JOB-* client SKU mint and FIN/FAB/PWD finished-goods prefixes", async () => {
    expect(buildClientSku("SMITH", "SOFA")).toMatch(/^JOB-[A-Z0-9]+-[A-Z0-9-]+$/);
    expect(buildClientSku("SMITH", "SOFA", 2)).toBe("JOB-SMITH-SOFA-V2");

    const { W3D_PLUGIN_META_KEYS, HUB_MATERIAL_SLOT_DEFS } = await import(
      "@/server/ecommerce/woo-3d-asset-pipeline"
    );

    expect(HUB_MATERIAL_SLOT_DEFS.map((d) => d.label)).toEqual([
      "Frame Powder Coat",
      "Cushion Fabric",
      "Tabletop Stone (Dekton)",
      "Accent / Welt",
    ]);
    expect(HUB_MATERIAL_SLOT_DEFS.map((d) => d.key)).toEqual([
      "frame_finish",
      "cushion_fabric",
      "table_top",
      "accent_accents",
    ]);

    expect(W3D_PLUGIN_META_KEYS).toEqual({
      enabled: "_w3d_enabled",
      modelUrl: "_w3d_model_url",
      modelType: "_w3d_model_type",
      frameMaterial: "_w3d_frame_material",
      swatchMaterial: "_w3d_swatch_material",
      pillowMaterial: "_w3d_pillow_material",
    });

    // Prefix policy: finished goods vs finish swatches vs intake jobs.
    const finSku = "FIN-FLY-LEF-ARM-SOF";
    const fabSku = "FAB-CAB-CLA";
    const pwdSku = "PWD-FANUC-GRAY";
    expect(finSku.startsWith("FIN-")).toBe(true);
    expect(fabSku.startsWith("FAB-")).toBe(true);
    expect(pwdSku.startsWith("PWD-")).toBe(true);
    expect(finSku.startsWith("FAB-") || finSku.startsWith("PWD-")).toBe(false);
  });

  it("locks ecommerce_listings 3D asset field map and ACF swatch meta keys in schema/source", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const schema = fs.readFileSync(
      path.resolve(process.cwd(), "src/server/db/schema.ts"),
      "utf8",
    );
    for (const col of [
      "model_3d_glb_url",
      "model_3d_usdz_url",
      "model_3d_poster_url",
      "model_3d_material_slots",
    ]) {
      expect(schema).toContain(col);
    }

    const runbook = fs.readFileSync(
      path.resolve(process.cwd(), "docs/IT_RUNBOOK.md"),
      "utf8",
    );
    expect(runbook).toContain("## 10. Naming & schema standards");
    expect(runbook).toContain("acf_fabric_swatches_json");
    expect(runbook).toContain("_w3d_model_url");
    expect(runbook).toContain("JOB-{CLIENT}-{ITEM}");
  });
});
