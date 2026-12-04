import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { BANNED_TERMS_PATTERNS } from "@/lib/intake/copy";
import {
  inspectObjAndMtlText,
  sniffFileSignature,
  validateFileAgainstSelection,
  validateReadinessChecklist,
} from "@/lib/upload-intake/intake-inspector-pure";
import { compileObjBundleOnWorkstation } from "@/lib/upload-intake/workstation-asset-optimizer";
import { planPresignedUpload, validateCommitTarget } from "@/server/assets/presign-policy";

describe("Guided Asset Upload — Magic-Byte Signature Verification", () => {
  it("blocks a fake .png whose magic bytes are actually JPEG with a plain-English reason", () => {
    const fakePngBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
    expect(sniffFileSignature(fakePngBytes)).toBe("jpeg");

    const check = validateFileAgainstSelection({
      filename: "bravada-sofa-cutout.png",
      bytes: fakePngBytes,
      category: "product_image",
      imageFormat: "transparent_png",
    });

    expect(check.matchesSelection).toBe(false);
    expect(check.detected).toBe("jpeg");
    expect(check.mismatchReason).toContain(".png");
    expect(check.mismatchReason).toContain("JPEG photo without transparency");
    expect(check.suggestedAction?.imageFormat).toBe("jpeg_photo");
  });

  it("recognizes PNG, WebP, PDF, binary 3D, mobile AR ZIP, and plaintext .obj signatures", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    ]);
    const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
    const binary3d = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00]);
    const arZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
    const objBytes = new TextEncoder().encode(
      "o Sofa\nv 0 0 0\nv 72 0 0\nv 72 31 0\nf 1 2 3\n",
    );

    expect(sniffFileSignature(png)).toBe("png");
    expect(sniffFileSignature(webp)).toBe("webp");
    expect(sniffFileSignature(pdf)).toBe("pdf");
    expect(sniffFileSignature(binary3d)).toBe("binary_3d");
    expect(sniffFileSignature(arZip)).toBe("mobile_ar_zip");
    expect(sniffFileSignature(objBytes)).toBe("obj_text");

    expect(
      validateFileAgainstSelection({
        filename: "sofa.obj",
        bytes: objBytes,
        category: "studio_3d_model",
        model3dFormat: "obj_source_bundle",
      }).matchesSelection,
    ).toBe(true);

    expect(
      validateFileAgainstSelection({
        filename: "sofa-ar.pkg",
        bytes: arZip,
        category: "phone_ar_preview",
      }).matchesSelection,
    ).toBe(true);
  });
});

describe("Guided Asset Upload — .obj + .mtl Inspection & Heuristics", () => {
  it("counts triangles accurately for triangles, quads, and 5-gon faces and detects missing map_Kd textures", () => {
    const objText = [
      "mtllib bravada.mtl",
      "o Frame",
      "v 0 0 0",
      "v 72 0 0",
      "v 72 31 0",
      "v 0 31 0",
      "v 36 31 34",
      "vt 0 0",
      "vt 1 1",
      "usemtl SunbrellaCanvas",
      "f 1/1 2/2 3/2", // 1 tri
      "f 1/1 2/2 3/2 4/1", // quad -> 2 tris
      "f 1 2 3 4 5", // pentagon -> 3 tris
    ].join("\n");

    const mtlText = [
      "newmtl SunbrellaCanvas",
      "Kd 0.8 0.8 0.8",
      "map_Kd textures/canvas_diffuse.jpg",
      "map_Bump -bm 1.0 textures/canvas_normal.png",
    ].join("\n");

    const report = inspectObjAndMtlText({
      objText,
      mtlTexts: { "bravada.mtl": mtlText },
      providedFileNames: ["bravada.obj", "bravada.mtl", "canvas_diffuse.jpg"],
      catalogHint: { widthInches: 72, depthInches: 34, heightInches: 31 },
    });

    expect(report.vertexCount).toBe(5);
    expect(report.uvCount).toBe(2);
    expect(report.normalCount).toBe(0);
    expect(report.triangleCount).toBe(6); // 1 + 2 + 3
    expect(report.hasUVs).toBe(true);
    expect(report.hasNormals).toBe(false);
    expect(report.groupNames).toEqual(["Frame"]);
    expect(report.declaredMtlLibraries).toEqual(["bravada.mtl"]);
    expect(report.matchedMtlFiles).toEqual(["bravada.mtl"]);
    expect(report.missingMtlFiles).toEqual([]);
    expect(report.referencedTextureFiles).toEqual([
      "canvas_diffuse.jpg",
      "canvas_normal.png",
    ]);
    expect(report.matchedTextureFiles).toEqual(["canvas_diffuse.jpg"]);
    expect(report.missingTextureFiles).toEqual(["canvas_normal.png"]);
    expect(report.polyBudgetStatus).toBe("optimal");
  });

  it('infers millimeter, inch, and meter scales accurately against catalog 72" × 34" × 31"', () => {
    const hint = { widthInches: 72, depthInches: 34, heightInches: 31 };

    const makeBoxObj = (w: number, h: number, d: number) =>
      `v 0 0 0\nv ${w} ${h} ${d}\nf 1 2 1\n`;

    const mmReport = inspectObjAndMtlText({
      objText: makeBoxObj(1828.8, 787.4, 863.6),
      catalogHint: hint,
    });
    expect(mmReport.inferredUnit).toBe("millimeters");
    expect(mmReport.recommendedScaleToMeters).toBe(0.001);

    const inchReport = inspectObjAndMtlText({
      objText: makeBoxObj(72, 31, 34),
      catalogHint: hint,
    });
    expect(inchReport.inferredUnit).toBe("inches");
    expect(inchReport.recommendedScaleToMeters).toBe(0.0254);

    const meterReport = inspectObjAndMtlText({
      objText: makeBoxObj(1.8288, 0.7874, 0.8636),
      catalogHint: hint,
    });
    expect(meterReport.inferredUnit).toBe("meters");
    expect(meterReport.recommendedScaleToMeters).toBe(1);
  });

  it("detects CAD Z-up exports when W > H * 1.35 and raw dy > dz * 1.35", () => {
    const hint = { widthInches: 72, depthInches: 34, heightInches: 31 };

    // CAD Z-up export where Y spans 72" (width/depth) and Z spans 31" (height)
    const zUpObj = "v 0 0 0\nv 34 72 31\nf 1 2 1\n";
    const zUpReport = inspectObjAndMtlText({ objText: zUpObj, catalogHint: hint });
    expect(zUpReport.inferredUpAxis).toBe("Z-up");

    // Standard Y-up export where X=72, Y=31 (height), Z=34 (depth)
    const yUpObj = "v 0 0 0\nv 72 31 34\nf 1 2 1\n";
    const yUpReport = inspectObjAndMtlText({ objText: yUpObj, catalogHint: hint });
    expect(yUpReport.inferredUpAxis).toBe("Y-up");
  });

  it("flags oversized stray scene geometry (> 240 in equivalent)", () => {
    // 10 meters wide = ~393.7 inches (e.g. accidental room floor plane in mm = 10000mm)
    const hugeObj = "v 0 0 0\nv 10000 100 10000\nf 1 2 1\n";
    const report = inspectObjAndMtlText({ objText: hugeObj });
    expect(report.inferredUnit).toBe("millimeters");
    expect(report.appearsStraySceneGeometry).toBe(true);
  });
});

describe("Guided Asset Upload — Workstation .obj -> Binary 3D Compiler", () => {
  it("compiles .obj + .mtl into valid binary 3D magic bytes 0x46546C67, centered X/Z, grounded minY=0, normals & MeshStandardMaterial", async () => {
    // Uncentered, floating box in inches (no vn normals -> must auto-generate)
    // X: [10, 82] (width 72"), Y: [5, 36] (height 31"), Z: [20, 54] (depth 34")
    const objSource = [
      "mtllib sofa.mtl",
      "o SofaBox",
      "usemtl FrameAluminum",
      "v 10 5 20",
      "v 82 5 20",
      "v 82 36 20",
      "v 10 36 20",
      "v 10 5 54",
      "v 82 5 54",
      "v 82 36 54",
      "v 10 36 54",
      "f 1 2 3 4",
      "f 5 8 7 6",
      "f 1 5 6 2",
      "f 4 3 7 8",
      "f 1 4 8 5",
      "f 2 6 7 3",
    ].join("\n");

    const mtlSource = [
      "newmtl FrameAluminum",
      "Ka 0.2 0.2 0.2",
      "Kd 0.75 0.75 0.75",
      "Ks 0.1 0.1 0.1",
    ].join("\n");

    const objFile = new File([objSource], "bravada-sofa.obj", { type: "text/plain" });
    const mtlFile = new File([mtlSource], "sofa.mtl", { type: "text/plain" });

    const compiled = await compileObjBundleOnWorkstation({
      objFile,
      mtlFiles: [mtlFile],
      textureFiles: [],
      scaleFactor: 0.0254, // inches -> meters
      applyZUpToYUp: false,
      centerAndGround: true,
      outputBasename: "fin-brv-arm-sof-72x34",
    });

    // 1. Binary magic header 0x46546C67 (little-endian "glTF")
    expect(compiled.binaryBuffer.byteLength).toBeGreaterThan(64);
    const view = new DataView(compiled.binaryBuffer);
    expect(view.getUint32(0, true)).toBe(0x46546c67);
    expect(sniffFileSignature(new Uint8Array(compiled.binaryBuffer))).toBe("binary_3d");

    // 2. Centered X/Z and grounded minY === 0
    const [minX, minY, minZ] = compiled.boundsMeters.min;
    const [maxX, maxY, maxZ] = compiled.boundsMeters.max;
    expect(Math.abs((minX + maxX) / 2)).toBeLessThan(1e-4);
    expect(Math.abs((minZ + maxZ) / 2)).toBeLessThan(1e-4);
    expect(Math.abs(minY)).toBeLessThan(1e-4);

    // 3. True meter dimensions: 72" = 1.8288m, 31" = 0.7874m, 34" = 0.8636m
    expect(compiled.boundsMeters.size[0]).toBeCloseTo(72 * 0.0254, 3);
    expect(compiled.boundsMeters.size[1]).toBeCloseTo(31 * 0.0254, 3);
    expect(compiled.boundsMeters.size[2]).toBeCloseTo(34 * 0.0254, 3);
    expect(maxY).toBeCloseTo(31 * 0.0254, 3);

    // 4. Normals generated & MeshStandardMaterial conversion applied (also inspect binary header chunk)
    expect(compiled.meshCount).toBeGreaterThan(0);
    expect(compiled.generatedNormalsCount).toBeGreaterThan(0);
    expect(compiled.convertedMaterialsCount).toBeGreaterThan(0);
    expect(compiled.materialTypes).toContain("MeshStandardMaterial");

    const chunkLen = view.getUint32(12, true);
    const chunkText = new TextDecoder().decode(
      new Uint8Array(compiled.binaryBuffer, 20, chunkLen),
    );
    expect(chunkText).toContain('"NORMAL"');
    expect(chunkText).toContain('"pbrMetallicRoughness"');

    // 5. Companion source bundle preserved for /source/ archival
    expect(compiled.sourceFiles.map((f) => f.name)).toEqual([
      "bravada-sofa.obj",
      "sofa.mtl",
    ]);
  });

  it("supports /source/ storage prefix in presign-policy without schema changes", () => {
    const plan = planPresignedUpload(
      {
        kind: "product_3d",
        woo_sku: "FIN-BRV-ARM-SOF-72X34",
        slot: "source",
        filename: "bravada-sofa.obj",
        contentType: "text/plain",
        byteSize: 42_000,
      },
      { rand: "aabbcc112233" },
    );
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      expect(plan.bucket).toBe("cad-models");
      expect(plan.path).toBe("products/fin-brv-arm-sof-72x34/source/source-aabbcc112233.obj");

      const committed = validateCommitTarget({
        kind: "product_3d",
        woo_sku: "FIN-BRV-ARM-SOF-72X34",
        slot: "source",
        bucket: plan.bucket,
        path: plan.path,
      });
      expect(committed.ok).toBe(true);
    }
  });
});

describe("Guided Asset Upload — Readiness Checklist Gating & Copy Guard", () => {
  it("gates .obj uploads with missing .mtl/textures until explicit untextured confirmation is checked", () => {
    const objReport = inspectObjAndMtlText({
      objText: "mtllib missing.mtl\nv 0 0 0\nv 72 31 34\nf 1 2 1\n",
      providedFileNames: ["sofa.obj"],
      catalogHint: { widthInches: 72, depthInches: 34, heightInches: 31 },
    });

    const partial = validateReadinessChecklist({
      category: "studio_3d_model",
      model3dFormat: "obj_source_bundle",
      objReport,
      confirmations: {
        obj_materials: true,
        obj_scale_orientation: true,
        obj_clean_scene: true,
      },
    });
    expect(partial.canProceed).toBe(false);
    expect(partial.items.some((i) => i.id === "obj_ack_missing_materials")).toBe(true);
    expect(partial.warnings.some((w) => w.includes("missing.mtl"))).toBe(true);

    const unlocked = validateReadinessChecklist({
      category: "studio_3d_model",
      model3dFormat: "obj_source_bundle",
      objReport,
      confirmations: {
        obj_materials: true,
        obj_scale_orientation: true,
        obj_clean_scene: true,
        obj_ack_missing_materials: true,
      },
    });
    expect(unlocked.canProceed).toBe(true);
    expect(unlocked.blockingReasons).toEqual([]);
  });

  it("gates opaque PNG cutouts until solid background is acknowledged", () => {
    const blocked = validateReadinessChecklist({
      category: "product_image",
      imageFormat: "transparent_png",
      imageReport: { width: 2000, height: 2000, byteSize: 500_000, hasTransparency: false },
      confirmations: {
        image_quality_format: true,
        image_matches_product: true,
      },
    });
    expect(blocked.canProceed).toBe(false);
    expect(blocked.items.some((i) => i.id === "image_ack_solid_png")).toBe(true);

    const allowed = validateReadinessChecklist({
      category: "product_image",
      imageFormat: "transparent_png",
      imageReport: { width: 2000, height: 2000, byteSize: 500_000, hasTransparency: false },
      confirmations: {
        image_quality_format: true,
        image_matches_product: true,
        image_ack_solid_png: true,
      },
    });
    expect(allowed.canProceed).toBe(true);
  });

  it("enforces zero forbidden developer jargon (SSOT, ACF, JSON, API, payload, schema, GLB, USDZ) in GuidedAssetUploadModal.tsx", () => {
    const modalPath = path.resolve(
      process.cwd(),
      "src/components/upload/GuidedAssetUploadModal.tsx",
    );
    const code = fs.readFileSync(modalPath, "utf8");
    const sourceFile = ts.createSourceFile(modalPath, code, ts.ScriptTarget.Latest, true);

    const extraForbidden = [
      /\bSSOT\b/i,
      /\bACF\b/i,
      /\bJSON\b/i,
      /\bAPI\b/i,
      /\bpayload\b/i,
      /\bschema\b/i,
      /\bGLB\b/i,
      /\bUSDZ\b/i,
    ];
    const allPatterns = [...BANNED_TERMS_PATTERNS, ...extraForbidden];
    const violations: Array<{ text: string; pattern: string }> = [];

    function check(text: string) {
      for (const pattern of allPatterns) {
        if (pattern.test(text)) {
          violations.push({ text, pattern: pattern.toString() });
        }
      }
    }

    function visit(node: ts.Node) {
      if (
        ts.isImportDeclaration(node) ||
        ts.isExportDeclaration(node) ||
        ts.isImportEqualsDeclaration(node)
      ) {
        return;
      }
      if (ts.isJsxText(node)) {
        const text = node.getText().trim();
        if (text) check(text);
      }
      if (ts.isJsxAttribute(node)) {
        const attrName = node.name.getText(sourceFile);
        if (
          ["aria-label", "title", "placeholder", "alt", "label"].includes(attrName) &&
          node.initializer &&
          ts.isStringLiteral(node.initializer)
        ) {
          check(node.initializer.text);
        }
      }
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        const parent = node.parent;
        if (
          parent &&
          !ts.isImportDeclaration(parent) &&
          !ts.isExportDeclaration(parent) &&
          !ts.isTypeNode(parent)
        ) {
          if (ts.isJsxAttribute(parent)) {
            const name = parent.name.getText(sourceFile);
            if (["className", "id", "key", "href", "name", "role", "type", "data-testid"].includes(name)) {
              return;
            }
          }
          if (node.text.length > 2) check(node.text);
        }
      }
      ts.forEachChild(node, visit);
    }

    visit(sourceFile);
    expect(violations).toEqual([]);

    // Confirm plain-English terms are present
    expect(code).toContain("Interactive 3D Model");
    expect(code).toContain("Phone AR Preview File");
  });

  it("keeps Three.js dynamically imported and wires GuidedAssetUploadModal via next/dynamic({ ssr: false })", () => {
    const optimizer = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/upload-intake/workstation-asset-optimizer.ts"),
      "utf8",
    );
    expect(optimizer).not.toMatch(/^import\s+.*from\s+["']three/m);
    expect(optimizer).toContain('import("three")');
    expect(optimizer).toContain('import("three/examples/jsm/loaders/OBJLoader.js")');
    expect(optimizer).toContain('import("three/examples/jsm/loaders/MTLLoader.js")');
    expect(optimizer).toContain('import("three/examples/jsm/exporters/GLTFExporter.js")');

    for (const rel of [
      "src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx",
      "src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx",
      "src/app/embed/admin/master-catalog/ecommerce/StudioUploadShell.tsx",
    ]) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
      expect(src, rel).toContain("GuidedAssetUploadModal");
      expect(src, rel).toContain("ssr: false");
    }
  });
});
