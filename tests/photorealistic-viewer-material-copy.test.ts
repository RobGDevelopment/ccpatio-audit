import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import { describe, expect, it } from "vitest";

describe("PhotorealisticProductViewer material upgrade", () => {
  it("copies a standard material into a physical material when clearcoatNormalScale is absent", () => {
    const standard = new THREE.MeshStandardMaterial({
      color: "#7a6652",
      roughness: 0.42,
      metalness: 0.18,
    });
    const physical = new THREE.MeshPhysicalMaterial();

    expect("clearcoatNormalScale" in standard).toBe(false);
    expect(() => {
      THREE.MeshStandardMaterial.prototype.copy.call(physical, standard);
    }).not.toThrow();
    expect(physical.color.getHex()).toBe(standard.color.getHex());
    expect(physical.roughness).toBe(standard.roughness);
    expect(physical.metalness).toBe(standard.metalness);

    standard.dispose();
    physical.dispose();
  });

  it("uses the standard-material copy path in the viewer upgrade", () => {
    const viewer = readFileSync(
      join(
        process.cwd(),
        "src/components/viewer/PhotorealisticProductViewer.tsx",
      ),
      "utf8",
    );
    expect(viewer).toContain("THREE.MeshStandardMaterial.prototype.copy.call(");
    expect(viewer).not.toContain(
      "physical.copy(mat as THREE.MeshStandardMaterial)",
    );
  });
});
