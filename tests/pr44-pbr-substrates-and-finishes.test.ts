import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  ALBEDO_LINEAR_WHITE_CEILING,
  IRONWOOD_FINISH,
  SUBSTRATE_IDS,
  TENJAM_SPLASH_FINISHES,
  UNIFIED_FINISH_BINDINGS,
  UNIFIED_FINISH_COUNT,
  finishBindingBySku,
} from "@/server/ecommerce/finish-material-registry";
import {
  MATERIAL_PRESETS,
  NEUTRAL_TONE_MAPPING_EXPOSURE,
  clampAlbedoLinear,
  sheenColorFromAlbedo,
  srgbHexToLinearRgb,
} from "@/lib/3d/materialPresets";
import { ECOMMERCE_32_FINISH_COUNT } from "@/server/ecommerce/ecommerce-32-finish-roster";

const root = process.cwd();

describe("PR #44 — unified finish registry", () => {
  it("covers 32 e-com + 16 Tenjam + Ironwood", () => {
    expect(ECOMMERCE_32_FINISH_COUNT).toBe(32);
    expect(TENJAM_SPLASH_FINISHES).toHaveLength(16);
    expect(IRONWOOD_FINISH.sku).toBe("ACC-IRONWOOD-NAT");
    expect(UNIFIED_FINISH_COUNT).toBe(49);
    expect(UNIFIED_FINISH_BINDINGS).toHaveLength(49);
    expect(finishBindingBySku("FAB-PRE-FAW")?.substrateId).toBe("sub_sunbrella_jacquard");
    expect(finishBindingBySku("FAB-PRE-FAW")?.repeatInchesX).toBe(8);
    expect(finishBindingBySku("PWD-BLACK")?.targetSlots).toEqual(["Frame"]);
    expect(finishBindingBySku("TJM-WHITE")?.renderMode).toBe("solid_calibrated");
    expect(finishBindingBySku("TJM-GRYGR")?.renderMode).toBe("speckled_pe_ktx2");
    expect(finishBindingBySku("ACC-IRONWOOD-NAT")?.substrateId).toBe("sub_ironwood_grain");
  });

  it("binds all 8 substrates", () => {
    expect(SUBSTRATE_IDS).toHaveLength(8);
    const used = new Set(UNIFIED_FINISH_BINDINGS.map((b) => b.substrateId));
    for (const id of SUBSTRATE_IDS) expect(used.has(id)).toBe(true);
  });
});

describe("PR #44 — NeutralToneMapping presets + white ceiling", () => {
  it("exports calibrated presets and clamps whites to 0.84 linear", () => {
    expect(NEUTRAL_TONE_MAPPING_EXPOSURE).toBe(1.06);
    expect(ALBEDO_LINEAR_WHITE_CEILING).toBe(0.84);
    expect(MATERIAL_PRESETS.sunbrella_cloth.sheen).toBe(0.78);
    expect(MATERIAL_PRESETS.sunbrella_cloth.sheenColorLerp).toBe(0.35);
    const white = srgbHexToLinearRgb("#FFFFFF");
    expect(Math.max(...white)).toBeGreaterThan(0.84);
    const clamped = clampAlbedoLinear(white);
    expect(Math.max(...clamped)).toBeLessThanOrEqual(0.84 + 1e-9);
    const sheen = sheenColorFromAlbedo(clamped, 0.35);
    expect(sheen[0]).toBeGreaterThan(clamped[0]);
  });
});

describe("PR #44 — schema + migration + toolchain artifacts", () => {
  it("ships additive migration and schema columns", () => {
    const mig = fs.readFileSync(
      path.join(root, "src/server/db/migrations/0087_unify_tenjam_ironwood_finish_assets.sql"),
      "utf8",
    );
    expect(mig).toContain("material_family");
    expect(mig).toContain("substrate_id");
    expect(mig).toContain("ktx2_1024_url");
    expect(mig).toContain("tenjam_rotomold_pe");

    const schema = fs.readFileSync(path.join(root, "src/server/db/schema.ts"), "utf8");
    expect(schema).toContain("ktx2_2048_url");
    expect(schema).toContain("cielab_delta_l95");
    expect(schema).toContain("ironwood_hardwood");
  });

  it("has substrate KTX2 + HDRI on disk (or marks synthesize required)", () => {
    const subDir = path.join(root, "public/3d/substrates");
    const hdri = path.join(root, "public/3d/hdri/studio_showroom.hdr");
    if (!fs.existsSync(subDir)) {
      expect(fs.existsSync(path.join(root, "scripts/materials/synthesize-substrates.py"))).toBe(
        true,
      );
      return;
    }
    const ktx = fs.readdirSync(subDir).filter((f) => f.endsWith(".ktx2"));
    expect(ktx.length).toBeGreaterThanOrEqual(16); // 8n + 8r
    for (const id of SUBSTRATE_IDS) {
      expect(ktx.some((f) => f.startsWith(`${id}_n`))).toBe(true);
      expect(ktx.some((f) => f.startsWith(`${id}_r`))).toBe(true);
    }
    expect(fs.existsSync(hdri)).toBe(true);
    expect(fs.statSync(hdri).size).toBeLessThanOrEqual(45_000);
  });
});

describe("PR #44 — CORS / HTTP contract (live CDN)", () => {
  it("documents immutable cache headers for CDN uploads", () => {
    const enc = fs.readFileSync(
      path.join(root, "scripts/materials/encode-finishes-ktx2.ts"),
      "utf8",
    );
    expect(enc).toContain("max-age=31536000, immutable");
    expect(enc).toContain("ALBEDO_LINEAR_WHITE_CEILING");
  });

  it("substrate KTX2 + HDRI URLs return HTTP 200 with CORS", async () => {
    const manifestPath = path.join(root, "public/3d/finishes/encode-manifest.json");
    expect(fs.existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      uploaded: Record<string, string | null>;
    };
    const urls = Object.values(manifest.uploaded).filter(
      (u): u is string => typeof u === "string" && u.startsWith("http"),
    );
    expect(urls.length).toBeGreaterThanOrEqual(17); // 16 ktx2 + hdr
    // Sample 3 substrate normals + HDRI for CORS/200
    const samples = [
      ...urls.filter((u) => u.includes("_n.ktx2")).slice(0, 3),
      ...urls.filter((u) => u.includes("studio_showroom.hdr")),
    ];
    for (const url of samples) {
      const res = await fetch(url, {
        method: "GET",
        headers: { Origin: "https://hub.ccpatio.com" },
      });
      expect(res.status, url).toBe(200);
      const acao = res.headers.get("access-control-allow-origin");
      expect(acao === "*" || acao === "https://hub.ccpatio.com" || acao != null).toBe(
        true,
      );
    }
  }, 60_000);
});
