import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildHelperFilename,
  parseSketchUpFilename,
  validateCustomPieceCode,
  FILENAME_HELPER_PRODUCT_TYPES,
} from "@/server/ecommerce/sketchup-filename-minter";
import { buildAutoSku, cleanFurnitureTypeCode } from "@/server/ecommerce/auto-sku-engine";
import {
  buildFinSkuFilename,
  inferHumanCadFilename,
} from "@/lib/cad/human-cad-filename";
import { computeGlbBoundingBoxInches } from "@/lib/cad/glb-bounding-box";

const ROOT = process.cwd();

/** Prefer worktree-local copy; fall back to main Downloads/docs without mutating. */
function resolveBravadaGlb(): string | null {
  const candidates = [
    join(ROOT, "docs", "Bravada Dining Booth.glb"),
    join(ROOT, "Downloads", "Bravada Dining Booth.glb"),
    join("C:", "Workspace", "ccpatio-audit", "docs", "Bravada Dining Booth.glb"),
    join(
      "C:",
      "Workspace",
      "ccpatio-audit",
      "Downloads",
      "Bravada Dining Booth.glb",
    ),
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

describe("DIN-BTH piece taxonomy + smart intake", () => {
  it("registers DIN-BTH Dining Booth in shared piece catalog", () => {
    const hit = FILENAME_HELPER_PRODUCT_TYPES.find((t) => t.code === "DIN-BTH");
    expect(hit?.label).toBe("Dining Booth");
    expect(
      FILENAME_HELPER_PRODUCT_TYPES.some((t) => t.code === "DIN-BNC"),
    ).toBe(true);
    expect(
      FILENAME_HELPER_PRODUCT_TYPES.some((t) => t.code === "DIN-TBL"),
    ).toBe(true);
  });

  it("validates custom piece codes AAA / AAA-BBB", () => {
    expect(validateCustomPieceCode("din-bth")).toEqual({
      ok: true,
      code: "DIN-BTH",
    });
    expect(validateCustomPieceCode("BNC").ok).toBe(true);
    expect(validateCustomPieceCode("TOOLONG").ok).toBe(false);
    expect(validateCustomPieceCode("D1").ok).toBe(false);
  });

  it("preserves hyphenated type in FIN-* mint (not DINBTH)", () => {
    expect(cleanFurnitureTypeCode("din-bth")).toBe("DIN-BTH");
    const sku = buildAutoSku({
      origin: "manufactured",
      collectionCode: "BRV",
      furnitureTypeCode: "DIN-BTH",
      lengthIn: 72,
      depthIn: 28,
      collectionLabel: "Bravada",
      furnitureTypeLabel: "Dining Booth",
    });
    expect(sku.sku).toBe("FIN-BRV-DIN-BTH-72X28");
  });

  it("parses and builds FIN-BRV-DIN-BTH-72X28.glb", () => {
    const built = buildHelperFilename({
      assetKind: "product",
      collectionCode: "BRV",
      typeOrCatCode: "DIN-BTH",
      widthIn: 72,
      depthIn: 28,
      extension: "glb",
    });
    expect(built).toBe("FIN-BRV-DIN-BTH-72X28.glb");
    const parsed = parseSketchUpFilename(built);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.canonicalSku).toBe("FIN-BRV-DIN-BTH-72X28");
    expect(parsed.collectionCode).toBe("BRV");
    expect(parsed.typeOrCatCode).toBe("DIN-BTH");
  });

  it("keeps legacy FIN-BRV-ARM-SOF-72X34 regression", () => {
    const parsed = parseSketchUpFilename("FIN-BRV-ARM-SOF-72X34.dae");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.canonicalSku).toBe("FIN-BRV-ARM-SOF-72X34");
  });

  it('infers BRV + DIN-BTH from "Bravada Dining Booth.glb"', () => {
    const inf = inferHumanCadFilename("Bravada Dining Booth.glb");
    expect(inf.collectionCode).toBe("BRV");
    expect(inf.pieceTypeCode).toBe("DIN-BTH");
    expect(inf.cleanStorefrontTitle).toMatch(/Bravada/i);
    expect(inf.cleanStorefrontTitle).toMatch(/Booth/i);
    expect(
      buildFinSkuFilename({
        collectionCode: "BRV",
        pieceTypeCode: "DIN-BTH",
        widthIn: 72,
        depthIn: 28,
      }),
    ).toBe("FIN-BRV-DIN-BTH-72X28.glb");
  });
});

describe("GLB bounding box (Bravada Dining Booth — read-only)", () => {
  const path = resolveBravadaGlb();

  it.skipIf(!path)(
    "extracts W×D×H inches + prints FIN-BRV-DIN-BTH-<W>X<D>.glb",
    () => {
      const bytes = new Uint8Array(readFileSync(path!));
      const box = computeGlbBoundingBoxInches(bytes);
      expect(box.widthIn).toBeGreaterThan(0);
      expect(box.depthIn).toBeGreaterThan(0);
      expect(box.heightIn).toBeGreaterThan(0);

      const inf = inferHumanCadFilename("Bravada Dining Booth.glb");
      const filename = buildFinSkuFilename({
        collectionCode: inf.collectionCode ?? "BRV",
        pieceTypeCode: inf.pieceTypeCode ?? "DIN-BTH",
        widthIn: box.widthIn,
        depthIn: box.depthIn,
      });

      // eslint-disable-next-line no-console
      console.log(
        [
          `Bravada GLB path: ${path}`,
          `W×D×H (in): ${box.widthIn} × ${box.depthIn} × ${box.heightIn}`,
          `collection: ${inf.collectionCode}`,
          `piece: ${inf.pieceTypeCode}`,
          `generated: ${filename}`,
        ].join("\n"),
      );

      expect(filename).toMatch(/^FIN-BRV-DIN-BTH-\d+X\d+\.glb$/);
    },
  );
});
