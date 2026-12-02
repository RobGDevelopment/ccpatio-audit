/**
 * Phase E — Adaptive Studio Step 1 upload-type catalog (pure).
 * Photos / Media is folded into Swatch + New Product (no fifth card).
 */

export type StudioUploadType = "swatch" | "product" | "addon" | "model3d";

export type StudioUploadTypeDef = {
  id: StudioUploadType;
  label: string;
  shortBlurb: string;
  /** Concise next-step chips shown under the selector after pick. */
  steps: readonly string[];
  testId: string;
};

export const STUDIO_UPLOAD_TYPES: readonly StudioUploadTypeDef[] = [
  {
    id: "swatch",
    label: "Swatch",
    shortBlurb: "Fabric, Dekton, or powder-coat tile → crop → certify.",
    steps: ["Drop square photo", "Crop 1:1", "Classify & promote"],
    testId: "studio-upload-type-swatch",
  },
  {
    id: "product",
    label: "New Product",
    shortBlurb: "FIN- finished good naming + SketchUp mesh for dual approval.",
    steps: ["Name FIN- SKU", "Drop .dae / .glb", "Approve Visuals & BOM"],
    testId: "studio-upload-type-product",
  },
  {
    id: "addon",
    label: "New Add-On",
    shortBlurb: "ADDON- pillow / cover / accessory mesh (never mix FAB/PWD/DKT).",
    steps: ["Name ADDON- SKU", "Drop .dae / .glb", "Approve Visuals & BOM"],
    testId: "studio-upload-type-addon",
  },
  {
    id: "model3d",
    label: "3D Model",
    shortBlurb: "Dropzone-first CAD ingest when the filename is already correct.",
    steps: ["Drop .dae / .glb", "Confirm naming", "Approve Visuals & BOM"],
    testId: "studio-upload-type-model3d",
  },
] as const;

/** Explicit product decision: do not add a 5th Photos/Media Step 1 card. */
export const STUDIO_PHOTOS_MEDIA_FOLD =
  "Photos / Media folds into Swatch (finish tiles) and New Product (gallery / dims) — no fifth Step 1 option.";

export function studioUploadTypeDef(
  id: StudioUploadType | null | undefined,
): StudioUploadTypeDef | null {
  if (!id) return null;
  return STUDIO_UPLOAD_TYPES.find((t) => t.id === id) ?? null;
}

export function isStudioUploadType(value: unknown): value is StudioUploadType {
  return (
    value === "swatch" ||
    value === "product" ||
    value === "addon" ||
    value === "model3d"
  );
}

/** Cad helper kind forced by Step 1 (swatch has no Cad kind). */
export function cadAssetKindForUploadType(
  type: StudioUploadType,
): "product" | "addon" | null {
  if (type === "addon") return "addon";
  if (type === "product" || type === "model3d") return "product";
  return null;
}

export function cadLayoutForUploadType(
  type: StudioUploadType,
): "standard" | "dropzone_first" | null {
  if (type === "model3d") return "dropzone_first";
  if (type === "product" || type === "addon") return "standard";
  return null;
}
