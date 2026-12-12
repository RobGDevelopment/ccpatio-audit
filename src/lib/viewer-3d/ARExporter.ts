import * as THREE from "three";
import type { SlotFinish, SlotName } from "./types";

/**
 * Lazy-loaded Patio AR exporter.
 * Clones visible meshes only, scales 0.0254 (inches→meters), composites
 * finishes onto materials, returns in-memory .usdz Blob.
 */
export class ARExporter {
  static async buildUsdzBlob(
    root: THREE.Object3D,
    finishes: Partial<Record<SlotName, SlotFinish>> = {},
  ): Promise<Blob> {
    const { USDZExporter } = await import(
      "three/examples/jsm/exporters/USDZExporter.js"
    );
    const clone = root.clone(true);
    clone.scale.multiplyScalar(0.0254);
    clone.updateMatrixWorld(true);

    const toRemove: THREE.Object3D[] = [];
    clone.traverse((o) => {
      if (!o.visible) toRemove.push(o);
    });
    for (const o of toRemove) o.parent?.remove(o);

    // Bake solid finishes for AR (no KTX2 in USDZ)
    clone.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const mat of mats) {
        if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
        const slot = (mat.name || "") as SlotName;
        const finish = finishes[slot];
        if (!finish) continue;
        if (finish.hex) {
          mat.map = null;
          mat.color = new THREE.Color(finish.hex);
          mat.needsUpdate = true;
        }
      }
    });

    const exporter = new USDZExporter();
    const arraybuffer = await exporter.parseAsync(clone);
    return new Blob([arraybuffer], { type: "model/vnd.usdz+zip" });
  }
}
