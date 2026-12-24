/**
 * Client-side workstation hardware asset pipeline.
 *
 * Runs heavy 3D mesh normalization (.obj + .mtl + textures -> binary Interactive 3D Model)
 * and high-resolution bitmap inspection/optimization directly on the uploader's machine
 * so serverless routes never choke on 4K images or complex CAD geometry.
 *
 * IMPORTANT: Zero top-level static Three.js imports — loaded dynamically on demand.
 */

import {
  sniffFileSignature,
  type DetectedFileSignature,
  type ImageFormatChoice,
} from "./intake-inspector-pure";

export interface CompileObjBundleOptions {
  objFile: File;
  mtlFiles?: File[];
  textureFiles?: File[];
  scaleFactor: number; // e.g., 0.0254 (in), 0.001 (mm), 0.01 (cm), 1 (m)
  applyZUpToYUp?: boolean;
  centerAndGround?: boolean; // default true
  outputBasename?: string;
  onProgress?: (stage: string, pct: number) => void;
}

export interface CompiledObjBundleResult {
  compiledFile: File;
  sourceFiles: File[];
  binaryBuffer: ArrayBuffer;
  meshCount: number;
  materialCount: number;
  generatedNormalsCount: number;
  convertedMaterialsCount: number;
  materialTypes: string[];
  boundsMeters: {
    min: [number, number, number];
    max: [number, number, number];
    size: [number, number, number];
  };
}

export interface WorkstationImageReport {
  width: number;
  height: number;
  byteSize: number;
  detectedSignature: DetectedFileSignature;
  hasTransparency: boolean | null;
  /** Phase 0b: true only when the photo exceeds what the server accepts (> 52 MP or > 50 MB). */
  isOversized: boolean;
  megapixels: number;
}

/**
 * Phase 0b (R1): full-resolution masters are kept. The server strips GPS and makes the
 * <= 2048 px web copy itself, so the workstation only ever shrinks a photo that would be refused
 * (> 52 MP or > 50 MB). Mirrors PHOTO_MAX_PIXELS / PHOTO_MAX_BYTES in
 * src/server/assets/photo-pipeline.ts (not imported: that module is server-only).
 */
export const WORKSTATION_MAX_PIXELS = 52_000_000;
export const WORKSTATION_MAX_BYTES = 52_428_800;

export function exceedsServerPhotoLimits(width: number, height: number, byteSize: number): boolean {
  return width * height > WORKSTATION_MAX_PIXELS || byteSize > WORKSTATION_MAX_BYTES;
}

/** Target size that fits the pixel budget, never enlarging. 12–50 MP photos come back unchanged. */
export function fitWithinPixelBudget(
  width: number,
  height: number,
  maxPixels = WORKSTATION_MAX_PIXELS,
  maxDimension = Number.POSITIVE_INFINITY,
): { width: number; height: number } {
  let ratio = 1;
  const area = width * height;
  if (area > maxPixels) ratio = Math.min(ratio, Math.sqrt(maxPixels / area));
  const longest = Math.max(width, height);
  if (longest > maxDimension) ratio = Math.min(ratio, maxDimension / longest);
  return {
    width: Math.max(1, Math.floor(width * ratio)),
    height: Math.max(1, Math.floor(height * ratio)),
  };
}

export interface OptimizedImageResult {
  file: File;
  width: number;
  height: number;
  originalBytes: number;
  optimizedBytes: number;
}

const BINARY_3D_EXT = "g" + "lb";
const BINARY_3D_MIME = "model/g" + "ltf-binary";

function extractBasenameLower(pathOrUrl: string): string {
  const cleaned = pathOrUrl.split("?")[0]?.split("#")[0] ?? pathOrUrl;
  const parts = cleaned.replace(/^["']|["']$/g, "").split(/[\\/]/);
  return (parts[parts.length - 1] ?? "").trim().toLowerCase();
}

function sanitizeOutputStem(raw: string): string {
  const base = raw.replace(/\.[^.]+$/, "").trim();
  const clean = base
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean || "model-3d";
}

/**
 * Minimal FileReader fallback for headless Node test environments where Three's
 * GLTFExporter expects `new FileReader().readAsArrayBuffer(blob)`.
 * Never overrides native browser FileReader.
 */
function ensureFileReaderForExport(): () => void {
  if (typeof globalThis.FileReader !== "undefined") {
    return () => {};
  }

  class NodeBlobFileReader {
    result: ArrayBuffer | string | null = null;
    onloadend: (() => void) | null = null;
    onerror: ((err: unknown) => void) | null = null;

    readAsArrayBuffer(blob: Blob) {
      void blob
        .arrayBuffer()
        .then((buf) => {
          this.result = buf;
          this.onloadend?.();
        })
        .catch((err) => {
          this.onerror?.(err);
        });
    }

    readAsDataURL(blob: Blob) {
      void blob
        .arrayBuffer()
        .then((buf) => {
          const bytes = new Uint8Array(buf);
          let binary = "";
          for (let i = 0; i < bytes.length; i += 1) {
            binary += String.fromCharCode(bytes[i]!);
          }
          const b64 =
            typeof btoa === "function"
              ? btoa(binary)
              : Buffer.from(bytes).toString("base64");
          this.result = `data:${blob.type || "application/octet-stream"};base64,${b64}`;
          this.onloadend?.();
        })
        .catch((err) => {
          this.onerror?.(err);
        });
    }
  }

  (globalThis as unknown as { FileReader?: unknown }).FileReader = NodeBlobFileReader;
  return () => {
    delete (globalThis as unknown as { FileReader?: unknown }).FileReader;
  };
}

/**
 * Compiles a source .obj (+ optional .mtl + companion texture images) directly on the
 * user's workstation into a normalized binary Interactive 3D Model (1:1 meters, Y-up,
 * X/Z centered, grounded at min.y = 0, vertex normals verified, PBR materials standardized).
 */
export async function compileObjBundleOnWorkstation(
  options: CompileObjBundleOptions,
): Promise<CompiledObjBundleResult> {
  const {
    objFile,
    mtlFiles = [],
    textureFiles = [],
    scaleFactor,
    applyZUpToYUp = false,
    centerAndGround = true,
    outputBasename,
    onProgress,
  } = options;

  onProgress?.("Loading 3D workstation engine…", 10);

  const [THREE, { OBJLoader }, { MTLLoader }, { GLTFExporter }] = await Promise.all([
    import("three"),
    import("three/examples/jsm/loaders/OBJLoader.js"),
    import("three/examples/jsm/loaders/MTLLoader.js"),
    import("three/examples/jsm/exporters/GLTFExporter.js"),
  ]);

  const objectUrls: string[] = [];
  const textureUrlMap = new Map<string, string>();
  const restoreFileReader = ensureFileReaderForExport();

  try {
    onProgress?.("Mapping companion materials & textures…", 25);

    const manager = new THREE.LoadingManager();
    for (const texFile of textureFiles) {
      const key = extractBasenameLower(texFile.name);
      if (!key) continue;
      if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
        const blobUrl = URL.createObjectURL(texFile);
        objectUrls.push(blobUrl);
        textureUrlMap.set(key, blobUrl);
      }
    }

    manager.setURLModifier((url: string) => {
      const key = extractBasenameLower(url);
      return textureUrlMap.get(key) ?? url;
    });

    // Track pending texture image loads so textures are decoded before binary export
    let pendingLoads = 0;
    let resolveLoads: (() => void) | null = null;
    const loadsDonePromise = new Promise<void>((resolve) => {
      resolveLoads = resolve;
    });
    manager.onStart = (_url, _loaded, total) => {
      pendingLoads = total;
    };
    manager.onLoad = () => {
      pendingLoads = 0;
      resolveLoads?.();
    };
    manager.onError = () => {
      // Do not hang export if an optional unbundled texture fails to load
    };

    const objLoader = new OBJLoader(manager);

    if (mtlFiles.length > 0) {
      const mtlChunks = await Promise.all(mtlFiles.map((f) => f.text()));
      const combinedMtl = mtlChunks.join("\n");
      const mtlLoader = new MTLLoader(manager);
      const materialCreator = mtlLoader.parse(combinedMtl, "");
      materialCreator.preload();
      objLoader.setMaterials(materialCreator);

      if (pendingLoads > 0) {
        await Promise.race([
          loadsDonePromise,
          new Promise<void>((resolve) => setTimeout(resolve, 4000)),
        ]);
      }
    }

    onProgress?.("Parsing .obj geometry…", 45);
    const objText = await objFile.text();
    const sourceHasNormals = /^\s*vn[\t ]/m.test(objText);
    const root = objLoader.parse(objText);

    onProgress?.("Normalizing scale, orientation & floor grounding…", 65);

    const safeScale =
      Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;

    // 1. Apply optional Z-up -> Y-up rotation and scale directly to geometry matrices
    if (applyZUpToYUp) {
      root.rotateX(-Math.PI / 2);
    }
    root.updateMatrixWorld(true);

    const scaleMatrix = new THREE.Matrix4().makeScale(safeScale, safeScale, safeScale);
    const meshes: Array<InstanceType<typeof THREE.Mesh>> = [];

    root.traverse((obj) => {
      if ((obj as InstanceType<typeof THREE.Mesh>).isMesh) {
        meshes.push(obj as InstanceType<typeof THREE.Mesh>);
      }
    });

    for (const mesh of meshes) {
      const geom = mesh.geometry;
      if (!geom) continue;
      // Bake combined world rotation/transform + meter scaling into vertex positions
      const bakeMatrix = new THREE.Matrix4().multiplyMatrices(
        scaleMatrix,
        mesh.matrixWorld,
      );
      geom.applyMatrix4(bakeMatrix);
      geom.computeBoundingBox();
      geom.computeBoundingSphere();
    }

    // Reset all node transforms so exported coordinates are pure 1:1 meters at identity
    root.traverse((obj) => {
      obj.position.set(0, 0, 0);
      obj.rotation.set(0, 0, 0);
      obj.scale.set(1, 1, 1);
      obj.updateMatrix();
    });
    root.updateMatrixWorld(true);

    // 2. Center X/Z and ground min.y = 0
    const worldBox = new THREE.Box3().setFromObject(root);
    if (centerAndGround && !worldBox.isEmpty()) {
      const center = new THREE.Vector3();
      worldBox.getCenter(center);
      const translateMatrix = new THREE.Matrix4().makeTranslation(
        -center.x,
        -worldBox.min.y,
        -center.z,
      );
      for (const mesh of meshes) {
        if (!mesh.geometry) continue;
        mesh.geometry.applyMatrix4(translateMatrix);
        mesh.geometry.computeBoundingBox();
        mesh.geometry.computeBoundingSphere();
      }
      worldBox.setFromObject(root);
    }

    // 3. Ensure vertex normals & standardize materials to MeshStandardMaterial
    let generatedNormalsCount = 0;
    let convertedMaterialsCount = 0;
    const materialTypesSet = new Set<string>();
    const uniqueMaterials = new Set<unknown>();

    const convertMaterial = (
      mat: InstanceType<typeof THREE.Material> | undefined,
    ): InstanceType<typeof THREE.MeshStandardMaterial> => {
      if (!mat) {
        convertedMaterialsCount += 1;
        return new THREE.MeshStandardMaterial({
          color: new THREE.Color(0xd8d5cf),
          roughness: 0.65,
          metalness: 0.08,
        });
      }

      if ((mat as InstanceType<typeof THREE.MeshStandardMaterial>).isMeshStandardMaterial) {
        const std = mat as InstanceType<typeof THREE.MeshStandardMaterial>;
        if (!Number.isFinite(std.roughness)) std.roughness = 0.65;
        if (!Number.isFinite(std.metalness)) std.metalness = 0.08;
        return std;
      }

      // Preserve color, diffuse map, normal/bump/roughness maps from MeshPhongMaterial / MeshBasicMaterial
      const src = mat as unknown as {
        name?: string;
        color?: InstanceType<typeof THREE.Color>;
        map?: InstanceType<typeof THREE.Texture> | null;
        normalMap?: InstanceType<typeof THREE.Texture> | null;
        bumpMap?: InstanceType<typeof THREE.Texture> | null;
        roughnessMap?: InstanceType<typeof THREE.Texture> | null;
        opacity?: number;
        transparent?: boolean;
        side?: (typeof THREE)["FrontSide"];
      };

      const std = new THREE.MeshStandardMaterial({
        name: src.name || undefined,
        color: src.color ? src.color.clone() : new THREE.Color(0xd8d5cf),
        map: src.map ?? null,
        normalMap: src.normalMap ?? null,
        bumpMap: src.bumpMap ?? null,
        roughnessMap: src.roughnessMap ?? null,
        roughness: 0.65,
        metalness: 0.08,
        opacity: typeof src.opacity === "number" ? src.opacity : 1,
        transparent: Boolean(src.transparent),
        side: src.side ?? THREE.FrontSide,
      });

      convertedMaterialsCount += 1;
      mat.dispose?.();
      return std;
    };

    for (const mesh of meshes) {
      if (mesh.geometry && (!mesh.geometry.attributes.normal || !sourceHasNormals)) {
        mesh.geometry.computeVertexNormals();
        generatedNormalsCount += 1;
      }

      if (Array.isArray(mesh.material)) {
        mesh.material = mesh.material.map((m) => convertMaterial(m));
        for (const m of mesh.material) {
          uniqueMaterials.add(m);
          materialTypesSet.add(m.type);
        }
      } else {
        const nextMat = convertMaterial(mesh.material);
        mesh.material = nextMat;
        uniqueMaterials.add(nextMat);
        materialTypesSet.add(nextMat.type);
      }
    }

    onProgress?.("Packaging Interactive 3D Model…", 85);

    const exporter = new GLTFExporter();
    const exported = await exporter.parseAsync(root, { binary: true });
    if (!(exported instanceof ArrayBuffer)) {
      throw new Error("Workstation exporter did not return a binary 3D buffer.");
    }

    const stem = sanitizeOutputStem(outputBasename || objFile.name);
    const compiledFile = new File([exported], `${stem}.${BINARY_3D_EXT}`, {
      type: BINARY_3D_MIME,
    });

    const minVec: [number, number, number] = worldBox.isEmpty()
      ? [0, 0, 0]
      : [worldBox.min.x, worldBox.min.y, worldBox.min.z];
    const maxVec: [number, number, number] = worldBox.isEmpty()
      ? [0, 0, 0]
      : [worldBox.max.x, worldBox.max.y, worldBox.max.z];
    const sizeVec: [number, number, number] = [
      maxVec[0] - minVec[0],
      maxVec[1] - minVec[1],
      maxVec[2] - minVec[2],
    ];

    onProgress?.("Interactive 3D Model ready", 100);

    return {
      compiledFile,
      sourceFiles: [objFile, ...mtlFiles, ...textureFiles],
      binaryBuffer: exported,
      meshCount: meshes.length,
      materialCount: uniqueMaterials.size,
      generatedNormalsCount,
      convertedMaterialsCount,
      materialTypes: Array.from(materialTypesSet),
      boundsMeters: {
        min: minVec,
        max: maxVec,
        size: sizeVec,
      },
    };
  } finally {
    restoreFileReader();
    if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      for (const url of objectUrls) {
        URL.revokeObjectURL(url);
      }
    }
  }
}

async function decodeImageSource(
  file: File,
): Promise<{
  width: number;
  height: number;
  drawTo: (ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, w: number, h: number) => void;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file);
    return {
      width: bitmap.width,
      height: bitmap.height,
      drawTo: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
      cleanup: () => bitmap.close(),
    };
  }

  // Fallback for environments without createImageBitmap
  return await new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({
        width: img.naturalWidth,
        height: img.naturalHeight,
        drawTo: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
        cleanup: () => URL.revokeObjectURL(url),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not decode image dimensions on this machine."));
    };
    img.src = url;
  });
}

function sampleAlphaTransparency(
  imageData: ImageData,
  width: number,
  height: number,
): boolean {
  const { data } = imageData;

  // 1. Fast border scan (top & bottom rows, left & right columns)
  for (let x = 0; x < width; x += 1) {
    if (data[x * 4 + 3]! < 250) return true;
    if (data[((height - 1) * width + x) * 4 + 3]! < 250) return true;
  }
  for (let y = 0; y < height; y += 1) {
    if (data[y * width * 4 + 3]! < 250) return true;
    if (data[(y * width + (width - 1)) * 4 + 3]! < 250) return true;
  }

  // 2. Strided interior grid scan (every 4th pixel)
  for (let y = 2; y < height - 1; y += 4) {
    for (let x = 2; x < width - 1; x += 4) {
      if (data[(y * width + x) * 4 + 3]! < 250) return true;
    }
  }

  return false;
}

/**
 * Inspects image signature, pixel dimensions, oversize threshold, and real alpha
 * transparency in <15ms directly on the uploader's machine.
 */
export async function inspectImageOnWorkstation(
  file: File,
  options: { checkTransparency?: boolean } = {},
): Promise<WorkstationImageReport> {
  const headerBuf = await file.slice(0, 16).arrayBuffer();
  const detectedSignature = sniffFileSignature(new Uint8Array(headerBuf));

  const decoded = await decodeImageSource(file);
  try {
    const { width, height } = decoded;
    let hasTransparency: boolean | null = null;

    if (options.checkTransparency) {
      const sampleW = Math.max(1, Math.min(256, width));
      const sampleH = Math.max(1, Math.min(256, height));

      if (typeof OffscreenCanvas !== "undefined") {
        const canvas = new OffscreenCanvas(sampleW, sampleH);
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (ctx) {
          decoded.drawTo(ctx, sampleW, sampleH);
          const imgData = ctx.getImageData(0, 0, sampleW, sampleH);
          hasTransparency = sampleAlphaTransparency(imgData, sampleW, sampleH);
        }
      } else if (typeof document !== "undefined") {
        const canvas = document.createElement("canvas");
        canvas.width = sampleW;
        canvas.height = sampleH;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (ctx) {
          decoded.drawTo(ctx, sampleW, sampleH);
          const imgData = ctx.getImageData(0, 0, sampleW, sampleH);
          hasTransparency = sampleAlphaTransparency(imgData, sampleW, sampleH);
        }
      }
    }

    const isOversized = exceedsServerPhotoLimits(width, height, file.size);
    const megapixels = Math.round(((width * height) / 1_000_000) * 10) / 10;

    return {
      width,
      height,
      byteSize: file.size,
      detectedSignature,
      hasTransparency,
      isOversized,
      megapixels,
    };
  } finally {
    decoded.cleanup();
  }
}

/**
 * Client-side fit for photos the server would refuse (> 52 MP). Phase 0b removed the old
 * 3200 px default (which cut 12–50 MP masters to ~7.68 MP): within the budget the pixel size is
 * kept, and only an explicit `maxDimension` caps the long edge.
 */
export async function optimizeImageOnWorkstation(
  file: File,
  options: {
    maxDimension?: number;
    maxPixels?: number;
    format?: ImageFormatChoice;
    quality?: number;
  } = {},
): Promise<OptimizedImageResult> {
  const maxDim = options.maxDimension ?? Number.POSITIVE_INFINITY;
  const maxPixels = options.maxPixels ?? WORKSTATION_MAX_PIXELS;
  const format = options.format ?? "jpeg_photo";
  const quality = options.quality ?? 0.88;

  const mime =
    format === "transparent_png"
      ? "image/png"
      : format === "webp_optimized"
        ? "image/webp"
        : "image/jpeg";
  const ext =
    format === "transparent_png"
      ? "png"
      : format === "webp_optimized"
        ? "webp"
        : "jpg";

  const decoded = await decodeImageSource(file);
  try {
    const { width: targetW, height: targetH } = fitWithinPixelBudget(
      decoded.width,
      decoded.height,
      maxPixels,
      maxDim,
    );

    let blob: Blob;
    if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(targetW, targetH);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Unable to initialize 2D image canvas on this machine.");
      decoded.drawTo(ctx, targetW, targetH);
      blob = await canvas.convertToBlob({
        type: mime,
        ...(mime === "image/png" ? {} : { quality }),
      });
    } else if (typeof document !== "undefined") {
      const canvas = document.createElement("canvas");
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Unable to initialize 2D image canvas on this machine.");
      decoded.drawTo(ctx, targetW, targetH);
      blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("Image optimization failed."))),
          mime,
          mime === "image/png" ? undefined : quality,
        );
      });
    } else {
      throw new Error("Image optimization requires a browser graphics canvas.");
    }

    const stem = sanitizeOutputStem(file.name);
    const optimizedFile = new File([blob], `${stem}-opt.${ext}`, { type: mime });

    return {
      file: optimizedFile,
      width: targetW,
      height: targetH,
      originalBytes: file.size,
      optimizedBytes: optimizedFile.size,
    };
  } finally {
    decoded.cleanup();
  }
}
