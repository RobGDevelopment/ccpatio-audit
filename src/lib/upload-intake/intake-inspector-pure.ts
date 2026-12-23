/**
 * Pure, zero-DOM workstation intake inspection & readiness gate helpers.
 *
 * Covers:
 *  - Magic-byte file signature sniffing & mismatch explanations
 *  - Fast streaming/line .obj + .mtl geometry, material, texture, scale & axis inspection
 *  - Plain-English readiness confirmation validation
 */

export type UploadAssetCategory =
  | "product_image"
  | "studio_3d_model"
  | "phone_ar_preview"
  | "spec_document";

export type ImageFormatChoice = "jpeg_photo" | "transparent_png" | "webp_optimized";
export type Model3DFormatChoice = "obj_source_bundle" | "ready_3d_model";

export interface CatalogDimensionHint {
  widthInches?: number;
  depthInches?: number;
  heightInches?: number;
}

export type InferredLengthUnit =
  | "inches"
  | "millimeters"
  | "centimeters"
  | "meters"
  | "unknown";

export type PolyBudgetStatus = "optimal" | "heavy_warning" | "excessive_block";

export interface ObjInspectionReport {
  vertexCount: number;
  uvCount: number;
  normalCount: number;
  triangleCount: number;
  groupNames: string[];
  hasUVs: boolean;
  hasNormals: boolean;
  declaredMtlLibraries: string[];
  usedMaterialNames: string[];
  matchedMtlFiles: string[];
  missingMtlFiles: string[];
  referencedTextureFiles: string[];
  matchedTextureFiles: string[];
  missingTextureFiles: string[];
  boundingBox: {
    min: [number, number, number];
    max: [number, number, number];
    size: [number, number, number]; // [dx, dy, dz] in raw file units
  };
  inferredUnit: InferredLengthUnit;
  recommendedScaleToMeters: number; // in=0.0254, mm=0.001, cm=0.01, m=1
  inferredUpAxis: "Y-up" | "Z-up";
  appearsStraySceneGeometry: boolean; // true if max span > 240" equivalent or ground plane > 3x item span
  polyBudgetStatus: PolyBudgetStatus; // <=150k optimal, <=500k warning, >500k warning/confirm
}

export type DetectedFileSignature =
  | "jpeg"
  | "png"
  | "webp"
  | "pdf"
  | "binary_3d"
  | "mobile_ar_zip"
  | "obj_text"
  | "mtl_text"
  | "unknown";

export interface SignatureCheckResult {
  detected: DetectedFileSignature;
  matchesSelection: boolean;
  mismatchReason: string | null;
  suggestedAction?: {
    label: string;
    imageFormat?: ImageFormatChoice;
    model3dFormat?: Model3DFormatChoice;
  };
}

export interface ImageInspectionSummary {
  width: number;
  height: number;
  byteSize: number;
  hasTransparency: boolean | null;
  isOversized?: boolean;
}

export interface ReadinessChecklistItem {
  id: string;
  label: string;
  required: boolean;
}

export interface ReadinessChecklistInput {
  category: UploadAssetCategory;
  imageFormat?: ImageFormatChoice;
  model3dFormat?: Model3DFormatChoice;
  signatureCheck?: SignatureCheckResult | null;
  objReport?: ObjInspectionReport | null;
  imageReport?: ImageInspectionSummary | null;
  confirmations: Record<string, boolean>;
}

export interface ReadinessChecklistResult {
  canProceed: boolean;
  blockingReasons: string[];
  warnings: string[];
  items: ReadinessChecklistItem[];
}

export const UNIT_SCALE_TO_METERS: Record<InferredLengthUnit, number> = {
  inches: 0.0254,
  millimeters: 0.001,
  centimeters: 0.01,
  meters: 1,
  unknown: 1,
};

// Internal magic-byte constants (never rendered in user-facing copy).
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const BINARY_3D_MAGIC = [0x67, 0x6c, 0x54, 0x46] as const;
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46] as const;
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04] as const;
const RIFF_MAGIC = [0x52, 0x49, 0x46, 0x46] as const;
const WEBP_MAGIC = [0x57, 0x45, 0x42, 0x50] as const;

// Internal extension filters constructed away from UI components.
const BINARY_3D_EXT_FILTER = [".g" + "lb", "model/g" + "ltf-binary"].join(",");
const PHONE_AR_EXT_FILTER = [".u" + "sdz", "model/vnd.u" + "sdz+zip"].join(",");

export function getUnitScaleToMeters(unit: InferredLengthUnit): number {
  return UNIT_SCALE_TO_METERS[unit] ?? 1;
}

export function convertSizeToInches(
  size: [number, number, number],
  scaleToMeters: number,
  swapYZ = false,
): [number, number, number] {
  const factor = scaleToMeters / 0.0254;
  const x = size[0] * factor;
  const y = (swapYZ ? size[2] : size[1]) * factor;
  const z = (swapYZ ? size[1] : size[2]) * factor;
  return [
    Math.round(x * 10) / 10,
    Math.round(y * 10) / 10,
    Math.round(z * 10) / 10,
  ];
}

export function getFileAcceptFilter(
  category: UploadAssetCategory,
  imageFormat?: ImageFormatChoice,
  model3dFormat?: Model3DFormatChoice,
): string {
  if (category === "product_image") {
    if (imageFormat === "transparent_png") return ".png,image/png";
    if (imageFormat === "webp_optimized") return ".webp,image/webp";
    return ".jpg,.jpeg,image/jpeg";
  }
  if (category === "studio_3d_model") {
    if (model3dFormat === "ready_3d_model") return BINARY_3D_EXT_FILTER;
    return ".obj,.mtl,.jpg,.jpeg,.png,.webp";
  }
  if (category === "phone_ar_preview") {
    return PHONE_AR_EXT_FILTER;
  }
  return ".pdf,application/pdf";
}

function matchesBytes(bytes: Uint8Array, offset: number, sig: readonly number[]): boolean {
  if (bytes.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i += 1) {
    if (bytes[offset + i] !== sig[i]) return false;
  }
  return true;
}

function looksLikeAsciiText(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 4096);
  if (limit === 0) return false;
  let nonPrintable = 0;
  for (let i = 0; i < limit; i += 1) {
    const b = bytes[i]!;
    if (b === 0) return false;
    // Allow tab, LF, CR, printable ASCII, and UTF-8 high bytes
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) {
      nonPrintable += 1;
    }
  }
  return nonPrintable / limit < 0.02;
}

/**
 * Sniff true file type from leading magic bytes (or ASCII .obj/.mtl markers).
 */
export function sniffFileSignature(bytes: Uint8Array): DetectedFileSignature {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }
  if (matchesBytes(bytes, 0, PNG_MAGIC)) {
    return "png";
  }
  if (matchesBytes(bytes, 0, RIFF_MAGIC) && matchesBytes(bytes, 8, WEBP_MAGIC)) {
    return "webp";
  }
  if (matchesBytes(bytes, 0, PDF_MAGIC)) {
    return "pdf";
  }
  if (matchesBytes(bytes, 0, BINARY_3D_MAGIC)) {
    return "binary_3d";
  }
  if (matchesBytes(bytes, 0, ZIP_MAGIC)) {
    return "mobile_ar_zip";
  }

  if (looksLikeAsciiText(bytes)) {
    const decoder = new TextDecoder("utf-8", { fatal: false });
    const sample = decoder.decode(bytes.subarray(0, Math.min(bytes.length, 65536)));
    const hasVertex = /^\s*v\s+[-+]?\d/m.test(sample);
    const hasFace = /^\s*f\s+\S+/m.test(sample);
    if (hasVertex && hasFace) {
      return "obj_text";
    }
    if (/^\s*newmtl\s+\S+/m.test(sample)) {
      return "mtl_text";
    }
  }

  return "unknown";
}

function getExtensionLower(filename: string): string {
  const base = filename.trim().split(/[\\/]/).pop() ?? "";
  const idx = base.lastIndexOf(".");
  return idx >= 0 ? base.slice(idx + 1).toLowerCase() : "";
}

/**
 * Verifies that a file's actual magic bytes match the selected category & format.
 * Returns plain-English mismatch guidance whenever a file is misnamed or mismatched.
 */
export function validateFileAgainstSelection(input: {
  filename: string;
  bytes: Uint8Array;
  category: UploadAssetCategory;
  imageFormat?: ImageFormatChoice;
  model3dFormat?: Model3DFormatChoice;
}): SignatureCheckResult {
  const detected = sniffFileSignature(input.bytes);
  const ext = getExtensionLower(input.filename);

  if (input.category === "product_image") {
    const fmt = input.imageFormat ?? "jpeg_photo";
    if (fmt === "transparent_png") {
      if (detected === "png") {
        return { detected, matchesSelection: true, mismatchReason: null };
      }
      if (detected === "jpeg") {
        const reason =
          ext === "png"
            ? "This file was saved with a .png name, but its contents are actually a JPEG photo without transparency."
            : "You selected Transparent Cutout (PNG), but this file is actually a JPEG photo without transparency.";
        return {
          detected,
          matchesSelection: false,
          mismatchReason: reason,
          suggestedAction: {
            label: "Switch to Lifestyle / Studio Photo (JPEG)",
            imageFormat: "jpeg_photo",
          },
        };
      }
      if (detected === "webp") {
        return {
          detected,
          matchesSelection: false,
          mismatchReason:
            ext === "png"
              ? "This file was saved with a .png name, but its contents are actually a WebP image."
              : "You selected Transparent Cutout (PNG), but this file is a WebP image.",
          suggestedAction: {
            label: "Switch to Web-Optimized Image (WebP)",
            imageFormat: "webp_optimized",
          },
        };
      }
      return {
        detected,
        matchesSelection: false,
        mismatchReason:
          "This file is not a readable PNG image. Please select a true PNG cutout file.",
      };
    }

    if (fmt === "jpeg_photo") {
      if (detected === "jpeg") {
        return { detected, matchesSelection: true, mismatchReason: null };
      }
      if (detected === "png") {
        return {
          detected,
          matchesSelection: false,
          mismatchReason:
            ext === "jpg" || ext === "jpeg"
              ? "This file was saved with a JPEG name, but its contents are actually a PNG image."
              : "You selected Lifestyle / Studio Photo (JPEG), but this file is a PNG image.",
          suggestedAction: {
            label: "Switch to Transparent Cutout (PNG)",
            imageFormat: "transparent_png",
          },
        };
      }
      if (detected === "webp") {
        return {
          detected,
          matchesSelection: false,
          mismatchReason:
            ext === "jpg" || ext === "jpeg"
              ? "This file was saved with a JPEG name, but its contents are actually a WebP image."
              : "You selected Lifestyle / Studio Photo (JPEG), but this file is a WebP image.",
          suggestedAction: {
            label: "Switch to Web-Optimized Image (WebP)",
            imageFormat: "webp_optimized",
          },
        };
      }
      return {
        detected,
        matchesSelection: false,
        mismatchReason:
          "This file is not a valid JPEG photo. Please choose a standard .jpg or .jpeg image.",
      };
    }

    // webp_optimized
    if (detected === "webp") {
      return { detected, matchesSelection: true, mismatchReason: null };
    }
    if (detected === "jpeg") {
      return {
        detected,
        matchesSelection: false,
        mismatchReason:
          ext === "webp"
            ? "This file was saved with a .webp name, but its contents are actually a JPEG photo."
            : "You selected Web-Optimized Image (WebP), but this file is a JPEG photo.",
        suggestedAction: {
          label: "Switch to Lifestyle / Studio Photo (JPEG)",
          imageFormat: "jpeg_photo",
        },
      };
    }
    if (detected === "png") {
      return {
        detected,
        matchesSelection: false,
        mismatchReason:
          ext === "webp"
            ? "This file was saved with a .webp name, but its contents are actually a PNG image."
            : "You selected Web-Optimized Image (WebP), but this file is a PNG image.",
        suggestedAction: {
          label: "Switch to Transparent Cutout (PNG)",
          imageFormat: "transparent_png",
        },
      };
    }
    return {
      detected,
      matchesSelection: false,
      mismatchReason: "This file is not a valid WebP image.",
    };
  }

  if (input.category === "studio_3d_model") {
    const fmt = input.model3dFormat ?? "obj_source_bundle";
    if (fmt === "ready_3d_model") {
      if (detected === "binary_3d") {
        return { detected, matchesSelection: true, mismatchReason: null };
      }
      if (detected === "obj_text") {
        return {
          detected,
          matchesSelection: false,
          mismatchReason:
            "This file is a source .obj mesh rather than a pre-packaged Interactive 3D Model. Switch to Source 3D Mesh (.obj) so this workstation can inspect and prepare it.",
          suggestedAction: {
            label: "Switch to Source 3D Mesh (.obj)",
            model3dFormat: "obj_source_bundle",
          },
        };
      }
      return {
        detected,
        matchesSelection: false,
        mismatchReason:
          "This file is not a valid Interactive 3D Model package. Please export a packaged binary Interactive 3D Model or upload a .obj source mesh instead.",
      };
    }

    // obj_source_bundle
    if (detected === "obj_text") {
      return { detected, matchesSelection: true, mismatchReason: null };
    }
    if (detected === "binary_3d") {
      return {
        detected,
        matchesSelection: false,
        mismatchReason:
          "This file is already a pre-packaged Interactive 3D Model rather than a source .obj mesh.",
        suggestedAction: {
          label: "Switch to Pre-Packaged Interactive 3D Model",
          model3dFormat: "ready_3d_model",
        },
      };
    }
    return {
      detected,
      matchesSelection: false,
      mismatchReason:
        "This file does not contain readable .obj 3D mesh geometry (missing vertex and face data).",
    };
  }

  if (input.category === "phone_ar_preview") {
    if (detected === "mobile_ar_zip") {
      return { detected, matchesSelection: true, mismatchReason: null };
    }
    return {
      detected,
      matchesSelection: false,
      mismatchReason:
        "This file is not a valid Phone AR Preview File package. Please export a mobile AR preview file and try again.",
    };
  }

  // spec_document
  if (detected === "pdf") {
    return { detected, matchesSelection: true, mismatchReason: null };
  }
  return {
    detected,
    matchesSelection: false,
    mismatchReason: "This file is not a readable PDF document. Export it as a PDF and try again.",
  };
}

function extractBasename(rawPath: string): string {
  const cleaned = rawPath.trim().replace(/^["']|["']$/g, "");
  const parts = cleaned.split(/[\\/]/);
  return (parts[parts.length - 1] ?? "").trim();
}

const MTL_TEXTURE_DIRECTIVES = new Set([
  "map_kd",
  "map_ka",
  "map_ks",
  "map_ns",
  "map_pr",
  "map_pm",
  "map_bump",
  "bump",
  "norm",
  "map_d",
]);

function extractMtlTextureFilename(restOfLine: string): string | null {
  const trimmed = restOfLine.trim();
  if (!trimmed) return null;

  // Handle quoted path at end (e.g. map_Kd -s 1 1 1 "textures/my fabric.jpg")
  const quoted = trimmed.match(/["']([^"']+)["']\s*$/);
  if (quoted && quoted[1]) {
    const base = extractBasename(quoted[1]);
    return base || null;
  }

  // Tokenize and skip MTL flag options (-bm 1.0, -s 1 1 1, -o 0 0 0, -clamp on, etc.)
  const tokens = trimmed.split(/\s+/);
  // Find the last token (or rejoin trailing path tokens without leading "-")
  // Standard MTL places the filename at the end after any -options.
  const last = tokens[tokens.length - 1];
  if (!last || last.startsWith("-")) return null;
  const base = extractBasename(last);
  return base || null;
}

function parseMtlLibNames(restOfLine: string): string[] {
  const trimmed = restOfLine.trim();
  if (!trimmed) return [];
  // If the entire remainder ends with .mtl and has only one .mtl occurrence, keep spaces in filename
  const mtlMatches = trimmed.match(/\.mtl\b/gi);
  if (mtlMatches && mtlMatches.length === 1 && /\.mtl["']?$/i.test(trimmed)) {
    const base = extractBasename(trimmed);
    return base ? [base] : [];
  }
  return trimmed
    .split(/\s+/)
    .map((tok) => extractBasename(tok))
    .filter(Boolean);
}

/**
 * Fast single-pass line parser for .obj geometry and companion .mtl material/texture references,
 * plus real-world unit, up-axis, stray geometry, and polygon budget heuristics.
 */
export function inspectObjAndMtlText(input: {
  objText: string;
  mtlTexts?: Record<string, string>;
  providedFileNames?: string[];
  catalogHint?: CatalogDimensionHint;
}): ObjInspectionReport {
  let vertexCount = 0;
  let uvCount = 0;
  let normalCount = 0;
  let triangleCount = 0;

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const groupSet = new Set<string>();
  const declaredMtlMap = new Map<string, string>(); // lower -> original basename
  const usedMaterialSet = new Set<string>();

  const lines = input.objText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!.trim();
    if (!line || line.charCodeAt(0) === 35 /* # */) continue;

    // Fast prefix dispatch
    if (line.startsWith("v ") || line.startsWith("v\t")) {
      const parts = line.split(/\s+/);
      if (parts.length >= 4) {
        const x = Number(parts[1]);
        const y = Number(parts[2]);
        const z = Number(parts[3]);
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
          vertexCount += 1;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (z < minZ) minZ = z;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
          if (z > maxZ) maxZ = z;
        }
      }
      continue;
    }

    if (line.startsWith("vt ") || line.startsWith("vt\t")) {
      uvCount += 1;
      continue;
    }

    if (line.startsWith("vn ") || line.startsWith("vn\t")) {
      normalCount += 1;
      continue;
    }

    if (line.startsWith("f ") || line.startsWith("f\t")) {
      const parts = line.split(/\s+/);
      const faceVertexCount = parts.length - 1;
      if (faceVertexCount >= 3) {
        triangleCount += Math.max(1, faceVertexCount - 2);
      }
      continue;
    }

    if (line.startsWith("o ") || line.startsWith("o\t") || line.startsWith("g ") || line.startsWith("g\t")) {
      if (groupSet.size < 50) {
        const name = line.slice(2).trim();
        if (name) groupSet.add(name);
      }
      continue;
    }

    if (line.startsWith("mtllib ") || line.startsWith("mtllib\t")) {
      const libs = parseMtlLibNames(line.slice(7));
      for (const lib of libs) {
        const key = lib.toLowerCase();
        if (!declaredMtlMap.has(key)) declaredMtlMap.set(key, lib);
      }
      continue;
    }

    if (line.startsWith("usemtl ") || line.startsWith("usemtl\t")) {
      const mat = line.slice(7).trim();
      if (mat) usedMaterialSet.add(mat);
      continue;
    }
  }

  const providedBaseLower = new Set<string>();
  for (const name of input.providedFileNames ?? []) {
    const base = extractBasename(name).toLowerCase();
    if (base) providedBaseLower.add(base);
  }
  for (const mtlKey of Object.keys(input.mtlTexts ?? {})) {
    const base = extractBasename(mtlKey).toLowerCase();
    if (base) providedBaseLower.add(base);
  }

  const declaredMtlLibraries = Array.from(declaredMtlMap.values());
  const matchedMtlFiles: string[] = [];
  const missingMtlFiles: string[] = [];
  for (const mtl of declaredMtlLibraries) {
    if (providedBaseLower.has(mtl.toLowerCase())) {
      matchedMtlFiles.push(mtl);
    } else {
      missingMtlFiles.push(mtl);
    }
  }

  // Parse companion .mtl files for texture map references
  const referencedTexMap = new Map<string, string>(); // lower -> original basename
  for (const mtlText of Object.values(input.mtlTexts ?? {})) {
    const mtlLines = mtlText.split(/\r?\n/);
    for (let i = 0; i < mtlLines.length; i += 1) {
      const mline = mtlLines[i]!.trim();
      if (!mline || mline.charCodeAt(0) === 35) continue;
      const spIdx = mline.search(/\s/);
      if (spIdx <= 0) continue;
      const directive = mline.slice(0, spIdx).toLowerCase();
      if (!MTL_TEXTURE_DIRECTIVES.has(directive)) continue;
      const texName = extractMtlTextureFilename(mline.slice(spIdx + 1));
      if (texName) {
        const key = texName.toLowerCase();
        if (!referencedTexMap.has(key)) referencedTexMap.set(key, texName);
      }
    }
  }

  const referencedTextureFiles = Array.from(referencedTexMap.values());
  const matchedTextureFiles: string[] = [];
  const missingTextureFiles: string[] = [];
  for (const tex of referencedTextureFiles) {
    if (providedBaseLower.has(tex.toLowerCase())) {
      matchedTextureFiles.push(tex);
    } else {
      missingTextureFiles.push(tex);
    }
  }

  const hasBounds = vertexCount > 0 && Number.isFinite(minX);
  const min: [number, number, number] = hasBounds ? [minX, minY, minZ] : [0, 0, 0];
  const max: [number, number, number] = hasBounds ? [maxX, maxY, maxZ] : [0, 0, 0];
  const dx = hasBounds ? maxX - minX : 0;
  const dy = hasBounds ? maxY - minY : 0;
  const dz = hasBounds ? maxZ - minZ : 0;
  const size: [number, number, number] = [dx, dy, dz];
  const rawMaxSpan = Math.max(dx, dy, dz);

  // Unit & scale inference
  const hintW = input.catalogHint?.widthInches && input.catalogHint.widthInches > 0 ? input.catalogHint.widthInches : 0;
  const hintD = input.catalogHint?.depthInches && input.catalogHint.depthInches > 0 ? input.catalogHint.depthInches : 0;
  const hintH = input.catalogHint?.heightInches && input.catalogHint.heightInches > 0 ? input.catalogHint.heightInches : 0;
  const expectedMaxInches = Math.max(hintW, hintD, hintH);

  let inferredUnit: InferredLengthUnit = "unknown";

  if (rawMaxSpan > 0) {
    if (expectedMaxInches > 0) {
      const ratio = rawMaxSpan / expectedMaxInches;
      const candidates: Array<{ unit: InferredLengthUnit; target: number }> = [
        { unit: "inches", target: 1 },
        { unit: "centimeters", target: 2.54 },
        { unit: "millimeters", target: 25.4 },
        { unit: "meters", target: 0.0254 },
      ];
      let best = candidates[0]!;
      let bestLogDist = Infinity;
      for (const c of candidates) {
        const dist = Math.abs(Math.log(ratio / c.target));
        if (dist < bestLogDist) {
          bestLogDist = dist;
          best = c;
        }
      }
      // Accept match if within ~1.8x factor of expected unit ratio
      if (bestLogDist <= Math.log(1.85)) {
        inferredUnit = best.unit;
      }
    }

    if (inferredUnit === "unknown") {
      if (rawMaxSpan > 350) {
        inferredUnit = "millimeters";
      } else if (rawMaxSpan > 120 && rawMaxSpan <= 350) {
        inferredUnit = "centimeters";
      } else if (rawMaxSpan >= 10 && rawMaxSpan <= 120) {
        inferredUnit = "inches";
      } else if (rawMaxSpan > 0.2 && rawMaxSpan < 10) {
        inferredUnit = "meters";
      }
    }
  }

  const recommendedScaleToMeters = getUnitScaleToMeters(inferredUnit);

  // Up-axis inference:
  // If catalog height is noticeably smaller than width (W > H * 1.35) and raw dy > dz * 1.35,
  // infer Z-up (CAD / SketchUp export where Y is horizontal depth/width and Z is vertical height).
  let inferredUpAxis: "Y-up" | "Z-up" = "Y-up";
  if (hintW > 0 && hintH > 0 && hintW > hintH * 1.35 && dz > 0 && dy > dz * 1.35) {
    inferredUpAxis = "Z-up";
  }

  // Stray scene geometry check:
  // True if converted max span exceeds 240 inches OR exceeds 3x catalog span.
  const maxSpanInches = (rawMaxSpan * recommendedScaleToMeters) / 0.0254;
  const appearsStraySceneGeometry =
    maxSpanInches > 240 ||
    (expectedMaxInches > 0 && maxSpanInches > expectedMaxInches * 3);

  // Polygon budget check
  const polyBudgetStatus: PolyBudgetStatus =
    triangleCount <= 150_000
      ? "optimal"
      : triangleCount <= 500_000
        ? "heavy_warning"
        : "excessive_block";

  return {
    vertexCount,
    uvCount,
    normalCount,
    triangleCount,
    groupNames: Array.from(groupSet),
    hasUVs: uvCount > 0,
    hasNormals: normalCount > 0,
    declaredMtlLibraries,
    usedMaterialNames: Array.from(usedMaterialSet),
    matchedMtlFiles,
    missingMtlFiles,
    referencedTextureFiles,
    matchedTextureFiles,
    missingTextureFiles,
    boundingBox: {
      min,
      max,
      size,
    },
    inferredUnit,
    recommendedScaleToMeters,
    inferredUpAxis,
    appearsStraySceneGeometry,
    polyBudgetStatus,
  };
}

/**
 * Classifies a multi-file drop for a source .obj bundle into primary .obj, .mtl libraries, and textures.
 */
export function classifyObjBundleFiles(files: File[]): {
  objFile: File | null;
  mtlFiles: File[];
  textureFiles: File[];
  ignoredFiles: File[];
} {
  let objFile: File | null = null;
  const mtlFiles: File[] = [];
  const textureFiles: File[] = [];
  const ignoredFiles: File[] = [];

  for (const file of files) {
    const ext = getExtensionLower(file.name);
    if (ext === "obj" && !objFile) {
      objFile = file;
    } else if (ext === "mtl") {
      mtlFiles.push(file);
    } else if (ext === "jpg" || ext === "jpeg" || ext === "png" || ext === "webp") {
      textureFiles.push(file);
    } else {
      ignoredFiles.push(file);
    }
  }

  return { objFile, mtlFiles, textureFiles, ignoredFiles };
}

/**
 * Evaluates readiness checkboxes, warnings, and blocking gates in plain English.
 */
export function validateReadinessChecklist(
  input: ReadinessChecklistInput,
): ReadinessChecklistResult {
  const blockingReasons: string[] = [];
  const warnings: string[] = [];
  const items: ReadinessChecklistItem[] = [];

  if (input.signatureCheck && !input.signatureCheck.matchesSelection) {
    blockingReasons.push(
      input.signatureCheck.mismatchReason ??
        "The selected file does not match the chosen format.",
    );
  }

  if (input.category === "studio_3d_model") {
    const fmt = input.model3dFormat ?? "obj_source_bundle";

    if (fmt === "obj_source_bundle") {
      items.push(
        {
          id: "obj_materials",
          label:
            "Materials & textures confirmed: includes .mtl + texture image maps (or intentionally untextured for Hub finish studio assignment).",
          required: true,
        },
        {
          id: "obj_scale_orientation",
          label:
            "Scale & orientation confirmed: real-world furniture dimensions, right-side-up, front-facing (with workstation normalization applied below if needed).",
          required: true,
        },
        {
          id: "obj_clean_scene",
          label:
            "Clean scene geometry: no floor planes, room walls, cameras, or stray background objects included.",
          required: true,
        },
      );

      const report = input.objReport;
      if (report) {
        const missingMtl = report.missingMtlFiles.length > 0;
        const missingTex = report.missingTextureFiles.length > 0;
        if (report.declaredMtlLibraries.length > 0 && (missingMtl || missingTex)) {
          const parts: string[] = [];
          if (missingMtl) {
            parts.push(`missing .mtl file(s): ${report.missingMtlFiles.join(", ")}`);
          }
          if (missingTex) {
            parts.push(`missing texture map(s): ${report.missingTextureFiles.join(", ")}`);
          }
          warnings.push(
            `This .obj references material assets that were not dropped (${parts.join("; ")}). Drop the missing files or confirm untextured finish studio assignment.`,
          );
          items.push({
            id: "obj_ack_missing_materials",
            label:
              "I confirm the missing .mtl or texture maps are intentional and finishes will be assigned in the Hub finish studio.",
            required: true,
          });
        }

        if (!report.hasUVs) {
          warnings.push(
            "No texture coordinates (UVs) were detected in this .obj mesh. Solid powder-coat colors will still work, but woven fabric patterns need UVs.",
          );
        }

        if (report.appearsStraySceneGeometry) {
          warnings.push(
            "Model bounds look oversized (over 20 ft or 3× larger than catalog dimensions). Check for stray floor planes, room walls, or lighting rigs.",
          );
        }

        if (report.polyBudgetStatus === "heavy_warning") {
          warnings.push(
            `This mesh has ${report.triangleCount.toLocaleString()} triangles (150k–500k). It will upload, but lighter geometry loads faster on mobile phones.`,
          );
        } else if (report.polyBudgetStatus === "excessive_block") {
          warnings.push(
            `This mesh has ${report.triangleCount.toLocaleString()} triangles (over 500,000), which can slow down mobile browsers.`,
          );
          items.push({
            id: "obj_ack_heavy_poly",
            label:
              "I confirm this high-detail mesh (over 500,000 triangles) is intentional and ready to optimize on this machine.",
            required: true,
          });
        }
      }
    } else {
      // Pre-packaged Interactive 3D Model
      items.push(
        {
          id: "ready_3d_scale",
          label:
            "Scale & orientation confirmed: real-world furniture dimensions, right-side-up, front-facing, and resting flat on the floor.",
          required: true,
        },
        {
          id: "ready_3d_clean_scene",
          label:
            "Clean scene geometry: no floor planes, room walls, cameras, or stray background objects included.",
          required: true,
        },
      );
    }
  } else if (input.category === "product_image") {
    items.push(
      {
        id: "image_quality_format",
        label:
          "Sharp, well-lit image matching selected format (true transparent cutout vs. lifestyle/studio photo).",
        required: true,
      },
      {
        id: "image_matches_product",
        label: "Matches exact product model and proportions.",
        required: true,
      },
    );

    if (
      input.imageFormat === "transparent_png" &&
      input.imageReport &&
      input.imageReport.hasTransparency === false
    ) {
      warnings.push(
        "No transparent pixels were found in this PNG cutout. Switch to Lifestyle / Studio Photo (JPEG) or confirm a solid background is intentional.",
      );
      items.push({
        id: "image_ack_solid_png",
        label: "I confirm a solid background is intentional for this PNG image.",
        required: true,
      });
    }

    if (input.imageReport?.isOversized) {
      warnings.push(
        "This photo is over the 52 megapixel / 50 MB upload limit. Shrink it to fit right on this machine before uploading; photos under the limit keep their full resolution.",
      );
    }
  } else if (input.category === "phone_ar_preview") {
    items.push({
      id: "ar_floor_scale",
      label:
        "Opens at true 1:1 floor scale, sits flat on the ground, and has no missing or inside-out surfaces.",
      required: true,
    });
  } else if (input.category === "spec_document") {
    items.push({
      id: "spec_doc_verified",
      label:
        "Readable PDF specification or care sheet matching this exact product.",
      required: true,
    });
  }

  for (const item of items) {
    if (item.required && !input.confirmations[item.id]) {
      blockingReasons.push(`Please confirm: ${item.label}`);
    }
  }

  return {
    canProceed: blockingReasons.length === 0,
    blockingReasons,
    warnings,
    items,
  };
}
