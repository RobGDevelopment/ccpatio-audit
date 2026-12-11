import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
function read(rel: string): string {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

const LAYOUT_PREVIEW =
  "src/app/embed/admin/master-catalog/ecommerce/StorefrontLayoutPreview.tsx";

describe("PR #27 StorefrontLayoutPreview View 3D — zero modelviewer.dev", () => {
  it("contains 0 occurrences of modelviewer.dev / shishkebab", () => {
    const src = read(LAYOUT_PREVIEW);
    expect(src.toLowerCase()).not.toContain("modelviewer.dev");
    expect(src.toLowerCase()).not.toContain("shishkebab");
    expect(src.toLowerCase()).not.toContain("shish-kebab");
  });

  it("binds View 3D to selected variation model3dGlbUrl + /viewer/3d/ route", () => {
    const src = read(LAYOUT_PREVIEW);
    expect(src).toContain("product.model3dGlbUrl");
    expect(src).toContain("/viewer/3d/");
    expect(src).toContain("encodeURIComponent(product.sku)");
    expect(src).toContain('data-testid="layout-preview-view-3d-toggle"');
    expect(src).toContain('data-testid="layout-preview-model-viewer"');
    expect(src).toContain("data-model3d-glb-url={glbUrl}");
    expect(src).not.toMatch(/modelviewer\.dev/i);
  });

  it("leaves 0 modelviewer.dev references anywhere under src/", () => {
    const srcRoot = path.join(root, "src");
    const hits: string[] = [];
    function walk(dir: string) {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (ent.name === "node_modules" || ent.name === ".next") continue;
          walk(full);
          continue;
        }
        if (!/\.(tsx?|jsx?|mjs|cjs|css|md|json)$/i.test(ent.name)) continue;
        const text = fs.readFileSync(full, "utf8");
        if (/modelviewer\.dev/i.test(text)) {
          hits.push(path.relative(root, full).replace(/\\/g, "/"));
        }
      }
    }
    walk(srcRoot);
    expect(hits).toEqual([]);
  });
});
