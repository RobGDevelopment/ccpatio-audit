/**
 * PR #29 — Hub 3D finisher URL allowlist + QA contract.
 */
import { describe, expect, it } from "vitest";
import {
  HUB3D_QA_CONTRACT,
  SUPABASE_CAD_MODELS_PUBLIC_PREFIX,
  assertQaContract,
  buildCanonicalMaterialsArg,
  classifyW3dModelUrlForAllowlist,
  type Hub3dFinisherQa,
} from "@/server/cad/hub3dFinisher";
import {
  resolveW3dModelUrlMetaValue,
  W3D_SUPABASE_CAD_MODELS_PUBLIC_PREFIX,
  buildSurgicalWooPayload,
  type HubParentInput,
} from "@/server/woocommerce/woo-catalog-sync";

const units = { weightUnit: "lb" as const, dimensionUnit: "in" as const };

function parent(overrides: Partial<HubParentInput> = {}): HubParentInput {
  return {
    sku: "FIN-BRV-COF-TAB-28X42-PARENT",
    name: "Bravada Coffee Table",
    status: "publish",
    productType: "variable",
    variations: [
      {
        sku: "FIN-BRV-COF-TAB-28X42",
        regularPrice: "1890",
        weightLb: 40,
        lengthIn: 42,
        widthIn: 28,
        heightIn: 16,
      },
    ],
    ...overrides,
  };
}

describe("PR #29 — W3D URL allowlist (www + Supabase cad-models)", () => {
  it("exports matching Supabase cad-models public prefix constants", () => {
    expect(SUPABASE_CAD_MODELS_PUBLIC_PREFIX).toBe(
      W3D_SUPABASE_CAD_MODELS_PUBLIC_PREFIX,
    );
    expect(SUPABASE_CAD_MODELS_PUBLIC_PREFIX).toContain(
      "nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/",
    );
  });

  it("classifyW3dModelUrlForAllowlist accepts www .obj and rewrites bare/staging hosts", () => {
    const a = classifyW3dModelUrlForAllowlist(
      "https://www.ccpatio.com/wp-content/uploads/2026/05/28-Bravada-coffee-table-42-x-28.obj",
    );
    expect(a.allowed).toBe(true);
    if (a.allowed) expect(a.host).toBe("www");

    const b = classifyW3dModelUrlForAllowlist(
      "https://ccpatio.com/wp-content/uploads/x.obj",
    );
    expect(b.allowed).toBe(true);
    if (b.allowed) {
      expect(b.normalized).toContain("https://www.ccpatio.com/");
    }
  });

  it("classifyW3dModelUrlForAllowlist accepts Supabase cad-models finished .obj", () => {
    const url = `${SUPABASE_CAD_MODELS_PUBLIC_PREFIX}finished/FIN-TJM-TAB/FIN-TJM-TAB.obj`;
    const d = classifyW3dModelUrlForAllowlist(url);
    expect(d).toEqual({ allowed: true, normalized: url, host: "supabase" });
  });

  it("refuses non-cad-models supabase paths, non-obj, and unrelated hosts", () => {
    expect(
      classifyW3dModelUrlForAllowlist(
        "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/x.obj",
      ).allowed,
    ).toBe(false);
    expect(
      classifyW3dModelUrlForAllowlist(
        `${SUPABASE_CAD_MODELS_PUBLIC_PREFIX}finished/X/X.glb`,
      ).allowed,
    ).toBe(false);
    expect(
      classifyW3dModelUrlForAllowlist("https://evil.example/cad.obj").allowed,
    ).toBe(false);
  });

  it("resolveW3dModelUrlMetaValue preserves Supabase cad-models .obj (PR #29)", () => {
    const url = `${W3D_SUPABASE_CAD_MODELS_PUBLIC_PREFIX}finished/FIN-WFT-DIN-BCH-72X22/FIN-WFT-DIN-BCH-72X22.obj`;
    expect(resolveW3dModelUrlMetaValue({ hubValue: url })).toBe(url);
    expect(
      resolveW3dModelUrlMetaValue({
        hubValue: null,
        existingMeta: [{ key: "_w3d_model_url", value: url }],
      }),
    ).toBe(url);
  });

  it("resolveW3dModelUrlMetaValue still rewrites www hosts and omits unrelated supabase", () => {
    expect(
      resolveW3dModelUrlMetaValue({
        hubValue:
          "https://ccpatiodev2.primeview.com/wp-content/uploads/2026/05/30-OCEAN-coffe-table-56-x-28.obj",
      }),
    ).toBe(
      "https://www.ccpatio.com/wp-content/uploads/2026/05/30-OCEAN-coffe-table-56-x-28.obj",
    );
    expect(
      resolveW3dModelUrlMetaValue({
        hubValue:
          "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/other-bucket/x.obj",
      }),
    ).toBeNull();
  });

  it("buildSurgicalWooPayload emits Supabase finished .obj without rewriting host", () => {
    const url = `${W3D_SUPABASE_CAD_MODELS_PUBLIC_PREFIX}finished/FIN-BRV-COF-TAB-28X42/FIN-BRV-COF-TAB-28X42.obj`;
    const { product } = buildSurgicalWooPayload(
      parent({ w3dEnabled: "yes", w3dModelUrl: url }),
      units,
    );
    const meta = product.meta_data as Array<{ key: string; value: unknown }>;
    expect(meta.find((m) => m.key === "_w3d_enabled")?.value).toBe("yes");
    expect(meta.find((m) => m.key === "_w3d_model_url")?.value).toBe(url);
  });
});

describe("PR #29 — Hub 3D finisher QA contract", () => {
  it("exposes fail-closed bevel / floor / export contract constants", () => {
    expect(HUB3D_QA_CONTRACT.bevelMm).toBe(2);
    expect(HUB3D_QA_CONTRACT.bevelSegments).toBe(2);
    expect(HUB3D_QA_CONTRACT.angleLimitDeg).toBe(30);
    expect(HUB3D_QA_CONTRACT.upAxis).toBe("Y-up");
    expect(HUB3D_QA_CONTRACT.requiredExportExts).toEqual([".obj", ".mtl", ".glb"]);
  });

  it("buildCanonicalMaterialsArg emits Canonical=Source pairs", () => {
    expect(
      buildCanonicalMaterialsArg({
        Frame: "_Color_M06_4",
        Top: "_Carrera_Marble_14",
      }),
    ).toBe("Frame=_Color_M06_4,Top=_Carrera_Marble_14");
  });

  it("assertQaContract passes a green QA payload and rejects floor/usemtl failures", () => {
    const ok: Hub3dFinisherQa = {
      ok: true,
      stage4: {
        final_up: "Y-up",
        bbox_min: [0, 0, 0],
        bbox_size: [42, 16, 28],
        usemtl: ["Frame", "Top"],
      },
    };
    expect(() => assertQaContract(ok)).not.toThrow();

    expect(() =>
      assertQaContract({
        ok: false,
        qa_errors: ["missing_usemtl:Frame"],
      }),
    ).toThrow(/Hub3D QA failed/);

    expect(() =>
      assertQaContract({
        ok: true,
        stage4: { final_up: "Y-up", bbox_min: [0, 1.2, 0] },
      }),
    ).toThrow(/floor origin/);
  });
});
