/**
 * Convert .GLB → .USDZ using Three.js USDZExporter (Node-safe via parseAsync).
 * Optional Blender fallback lives in a dynamically imported helper so Next.js
 * Turbopack does not trace child_process.spawn into the server bundle.
 */

import {
  inspectGlbBytes,
  validateMeshScaleAgainstDisplayDims,
  type CatalogDisplayDimsInches,
  type GlbMeshInspect,
  type MeshScaleValidation,
} from "@/lib/intake/glb-mesh-inspect";
import { floorPivotOffsetY } from "@/server/ecommerce/woo-3d-asset-pipeline";

export type GlbToUsdzResult = {
  ok: true;
  usdz: Uint8Array;
  inspect: GlbMeshInspect;
  scale: MeshScaleValidation;
  engine: "three-usdz-exporter" | "blender";
} | {
  ok: false;
  error: string;
  inspect: GlbMeshInspect;
  scale: MeshScaleValidation;
};

/**
 * Floor-pivot normalize a loaded glTF root so AABB min.y = 0 before USDZ export.
 * Keeps Quick Look / Scene Viewer products grounded on the real-world floor plane.
 */
export function applyFloorPivotToObject3D(
  root: {
    position: { y: number };
    updateMatrixWorld?: (force?: boolean) => void;
  },
  boundsMinY: number,
): number {
  const dy = floorPivotOffsetY(boundsMinY);
  root.position.y += dy;
  root.updateMatrixWorld?.(true);
  return dy;
}

async function convertWithThree(glbBytes: Uint8Array): Promise<Uint8Array> {
  const THREE = await import("three");
  const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
  const { USDZExporter } = await import("three/examples/jsm/exporters/USDZExporter.js");

  const loader = new GLTFLoader();
  const ab = glbBytes.buffer.slice(
    glbBytes.byteOffset,
    glbBytes.byteOffset + glbBytes.byteLength,
  ) as ArrayBuffer;

  const gltf = await new Promise<{ scene: InstanceType<typeof THREE.Group> }>(
    (resolve, reject) => {
      loader.parse(
        ab,
        "",
        (result) => resolve(result as { scene: InstanceType<typeof THREE.Group> }),
        (err) => reject(err instanceof Error ? err : new Error(String(err))),
      );
    },
  );

  // Asset prep: ground the mesh (y = 0) so AR pairs match Hub viewer ContactShadows.
  gltf.scene.updateWorldMatrix(true, true);
  const box = new THREE.Box3().setFromObject(gltf.scene);
  if (!box.isEmpty()) {
    gltf.scene.position.y += floorPivotOffsetY(box.min.y);
    gltf.scene.updateWorldMatrix(true, true);
  }

  const scene = new THREE.Scene();
  scene.add(gltf.scene);

  const exporter = new USDZExporter();
  const out = await exporter.parseAsync(scene, { maxTextureSize: 2048 });
  if (!(out instanceof Uint8Array) && !Buffer.isBuffer(out)) {
    throw new Error("USDZExporter returned unexpected type");
  }
  return out instanceof Uint8Array ? out : new Uint8Array(out);
}

/**
 * Convert GLB bytes to USDZ. Prefers Three.js exporter; optional Blender when
 * `THREE_USDZ_USE_BLENDER=1` (CLI / ops only — dynamic import keeps spawn out of
 * the Next.js route graph).
 *
 * Optional `displayDimsInches` runs real-world scale validation (warn/reject)
 * without ever writing freight packaging cubes.
 */
export async function convertGlbToUsdz(
  glbBytes: Uint8Array | Buffer,
  opts?: { displayDimsInches?: CatalogDisplayDimsInches | null },
): Promise<GlbToUsdzResult> {
  const bytes: Uint8Array = Buffer.isBuffer(glbBytes)
    ? new Uint8Array(glbBytes.buffer, glbBytes.byteOffset, glbBytes.byteLength)
    : glbBytes;
  const inspect = inspectGlbBytes(bytes);
  const scale = validateMeshScaleAgainstDisplayDims({
    boundsMeters: inspect.boundsMeters ?? null,
    unitsLookOdd: inspect.unitsLookOdd,
    displayDimsInches: opts?.displayDimsInches ?? null,
  });
  if (!inspect.valid) {
    return { ok: false, error: inspect.reason ?? "INVALID_GLB", inspect, scale };
  }
  // Scale severity is advisory here: harvest/commit keep prior URLs until the
  // operator accepts a warn/reject result. Never block USDZ bytes on warn alone.
  if (
    scale.severity === "reject" &&
    opts?.displayDimsInches &&
    opts.displayDimsInches.widthIn != null &&
    opts.displayDimsInches.depthIn != null
  ) {
    return {
      ok: false,
      error: `SCALE_REJECTED:${scale.reason ?? "MESH_SCALE"}`,
      inspect,
      scale,
    };
  }

  const preferBlender = process.env.THREE_USDZ_USE_BLENDER === "1";
  // Never spawn Blender inside Vercel serverless — only Three.js exporter there.
  const allowBlenderFallback =
    preferBlender ||
    (process.env.VERCEL !== "1" && process.env.THREE_USDZ_ALLOW_BLENDER !== "0");

  try {
    if (preferBlender && allowBlenderFallback) {
      const { convertGlbToUsdzWithBlender } = await import(
        "@/server/ecommerce/glb-usdz-blender"
      );
      const usdz = await convertGlbToUsdzWithBlender(bytes);
      return { ok: true, usdz, inspect, scale, engine: "blender" };
    }
    const usdz = await convertWithThree(bytes);
    return { ok: true, usdz, inspect, scale, engine: "three-usdz-exporter" };
  } catch (primaryErr) {
    const a = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
    if (!allowBlenderFallback) {
      return {
        ok: false,
        error: `USDZ conversion failed (three: ${a})`,
        inspect,
        scale,
      };
    }
    try {
      const { convertGlbToUsdzWithBlender } = await import(
        "@/server/ecommerce/glb-usdz-blender"
      );
      const usdz = await convertGlbToUsdzWithBlender(bytes);
      return { ok: true, usdz, inspect, scale, engine: "blender" };
    } catch (blenderErr) {
      const b = blenderErr instanceof Error ? blenderErr.message : String(blenderErr);
      return {
        ok: false,
        error: `USDZ conversion failed (three: ${a}; blender: ${b})`,
        inspect,
        scale,
      };
    }
  }
}

/**
 * After a Hub GLB commit: convert + upload USDZ to cad-models and return public URL + digests.
 */
export async function generateAndUploadUsdzPair(input: {
  globalSku: string;
  glbBytes: Uint8Array | Buffer;
  glbSha256: string;
  upload: (path: string, bytes: Uint8Array, contentType: string) => Promise<string>;
  storagePathFor: (ext: "usdz", sha: string) => string;
  displayDimsInches?: CatalogDisplayDimsInches | null;
}): Promise<
  | {
      ok: true;
      usdzUrl: string;
      usdzSha256: string;
      usdzByteSize: number;
      engine: string;
      inspect: GlbMeshInspect;
      scale: MeshScaleValidation;
    }
  | { ok: false; error: string; inspect: GlbMeshInspect; scale: MeshScaleValidation }
> {
  const converted = await convertGlbToUsdz(input.glbBytes, {
    displayDimsInches: input.displayDimsInches,
  });
  if (!converted.ok) return converted;
  const { sha256HexOfBytes, harvestedModelStoragePath } = await import(
    "@/server/ecommerce/woo-3d-asset-pipeline"
  );
  const usdzSha = sha256HexOfBytes(converted.usdz);
  const path =
    input.storagePathFor("usdz", usdzSha) ||
    harvestedModelStoragePath(input.globalSku, "usdz", usdzSha);
  const usdzUrl = await input.upload(path, converted.usdz, "model/vnd.usdz+zip");
  return {
    ok: true,
    usdzUrl,
    usdzSha256: usdzSha,
    usdzByteSize: converted.usdz.byteLength,
    engine: converted.engine,
    inspect: converted.inspect,
    scale: converted.scale,
  };
}
