/**
 * Normalize Woo 3D assets (Yardi `_w3d_model_url` .obj / .gltf) into .GLB bytes
 * using Three.js loaders + GLTFExporter (Node-safe).
 */
import type { Discovered3dModelFormat } from "@/server/ecommerce/woo-3d-asset-pipeline";

export type NormalizeToGlbResult =
  | { ok: true; glb: Uint8Array; sourceFormat: Discovered3dModelFormat; engine: "passthrough" | "three-gltf-exporter" }
  | { ok: false; error: string; sourceFormat: Discovered3dModelFormat };

/** Minimal FileReader polyfill — Three.js GLTFExporter expects browser APIs in Node. */
function ensureNodeFileReaderPolyfill() {
  if (typeof globalThis.FileReader !== "undefined") return;
  class NodeFileReader {
    result: ArrayBuffer | string | null = null;
    readyState = 0;
    onload: ((ev: { target: NodeFileReader }) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    onloadend: ((ev: { target: NodeFileReader }) => void) | null = null;

    readAsArrayBuffer(blob: Blob) {
      this.readyState = 1;
      void blob
        .arrayBuffer()
        .then((buf) => {
          this.result = buf;
          this.readyState = 2;
          const ev = { target: this };
          this.onload?.(ev);
          this.onloadend?.(ev);
        })
        .catch((err) => {
          this.readyState = 2;
          this.onerror?.(err);
          this.onloadend?.({ target: this });
        });
    }

    readAsDataURL(blob: Blob) {
      this.readyState = 1;
      void blob
        .arrayBuffer()
        .then((buf) => {
          const b64 = Buffer.from(buf).toString("base64");
          const type = blob.type || "application/octet-stream";
          this.result = `data:${type};base64,${b64}`;
          this.readyState = 2;
          const ev = { target: this };
          this.onload?.(ev);
          this.onloadend?.(ev);
        })
        .catch((err) => {
          this.readyState = 2;
          this.onerror?.(err);
          this.onloadend?.({ target: this });
        });
    }
  }
  (globalThis as { FileReader: typeof NodeFileReader }).FileReader = NodeFileReader;
}

async function exportSceneToGlb(sceneRoot: unknown): Promise<Uint8Array> {
  ensureNodeFileReaderPolyfill();
  const THREE = await import("three");
  const { GLTFExporter } = await import("three/examples/jsm/exporters/GLTFExporter.js");
  const scene = new THREE.Scene();
  // Prefer MeshStandardMaterial so GLTFExporter stays quiet in Node.
  const root = sceneRoot as {
    traverse?: (cb: (obj: unknown) => void) => void;
  };
  root.traverse?.((obj) => {
    const mesh = obj as {
      isMesh?: boolean;
      material?: unknown;
    };
    if (!mesh?.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const next = mats.map((mat) => {
      if (mat && typeof mat === "object" && "isMeshStandardMaterial" in (mat as object)) {
        return mat;
      }
      const color =
        mat && typeof mat === "object" && "color" in (mat as object)
          ? (mat as { color: unknown }).color
          : undefined;
      const std = new THREE.MeshStandardMaterial({
        color: color instanceof THREE.Color ? color : 0xcccccc,
        metalness: 0.1,
        roughness: 0.7,
      });
      return std;
    });
    mesh.material = next.length === 1 ? next[0] : next;
  });
  scene.add(sceneRoot as InstanceType<typeof THREE.Object3D>);
  const exporter = new GLTFExporter();
  const result = await exporter.parseAsync(scene, {
    binary: true,
    onlyVisible: false,
  });
  if (result instanceof ArrayBuffer) {
    return new Uint8Array(result);
  }
  if (result instanceof Uint8Array) return result;
  throw new Error("GLTFExporter did not return binary GLB");
}

async function convertObjTextToGlb(objText: string): Promise<Uint8Array> {
  const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
  const loader = new OBJLoader();
  const group = loader.parse(objText);
  return exportSceneToGlb(group);
}

async function convertGltfJsonToGlb(bytes: Uint8Array): Promise<Uint8Array> {
  const THREE = await import("three");
  const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
  const loader = new GLTFLoader();
  const ab = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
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
  return exportSceneToGlb(gltf.scene);
}

/**
 * If bytes are already GLB, return as-is. Otherwise convert OBJ/GLTF → GLB.
 */
export async function normalizeModelBytesToGlb(input: {
  bytes: Uint8Array | Buffer;
  format: Discovered3dModelFormat;
  sourceUrl?: string;
}): Promise<NormalizeToGlbResult> {
  const bytes: Uint8Array = Buffer.isBuffer(input.bytes)
    ? new Uint8Array(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength)
    : input.bytes;
  const format = input.format;

  if (format === "glb") {
    return { ok: true, glb: bytes, sourceFormat: format, engine: "passthrough" };
  }

  try {
    if (format === "obj") {
      const text = new TextDecoder("utf-8").decode(bytes);
      if (!text.trim()) {
        return { ok: false, error: "EMPTY_OBJ", sourceFormat: format };
      }
      const glb = await convertObjTextToGlb(text);
      return { ok: true, glb, sourceFormat: format, engine: "three-gltf-exporter" };
    }
    if (format === "gltf") {
      const glb = await convertGltfJsonToGlb(bytes);
      return { ok: true, glb, sourceFormat: format, engine: "three-gltf-exporter" };
    }
    return {
      ok: false,
      error: `UNSUPPORTED_FORMAT:${format}${input.sourceUrl ? `:${input.sourceUrl}` : ""}`,
      sourceFormat: format,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      sourceFormat: format,
    };
  }
}
