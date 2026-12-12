/**
 * PR #47 Gate B — WebGL / KTX2 textured-swatch stress + contact-sheet contract.
 */
export const GATE_B_CONTRACT = {
  version: "2.1.1",
  maxGpuTexturesLive: 12,
  minGpuTexturesLive: 1,
  swatchSwapCount: 20,
  contactSheet: {
    width: 1600,
    height: 1600,
    quadrants: [
      "front_34_pillows_on",
      "rear_34_grazing",
      "side_ortho_grounding",
      "macro_seam_cavity",
    ] as const,
  },
  /** Prefer textured UASTC KTX2 (not just solid powder coats). */
  texturedSwatchCodes: [
    "FAB-PRE-FAW",
    "FAB-NVY",
    "FAB-CHA",
    "FAB-RUST",
    "TOP-DEK-KAI",
    "TOP-DEK-DOM",
    "TOP-DEK-LAO",
    "PWD-BLK",
    "PWD-BON",
    "PWD-WHT",
  ] as const,
} as const;

export type GateBReport = {
  ok: boolean;
  sku?: string;
  errors: string[];
  webglErrorCount: number;
  gpuTexturesLive: number;
  swatchSwapCount: number;
  texturedSwatchCodes: string[];
  contactSheetUrl?: string | null;
  cavityIsolationOk?: boolean | null;
  contractVersion: string;
};

export function evaluateGateB(input: {
  sku?: string;
  webglErrorCount: number;
  gpuTexturesLive: number;
  swatchSwapCount: number;
  texturedSwatchCodes?: string[];
  contactSheetBytes?: number | null;
  cavityIsolationOk?: boolean | null;
}): GateBReport {
  const errors: string[] = [];
  if (input.webglErrorCount !== 0) {
    errors.push(`webgl_errors: ${input.webglErrorCount}`);
  }
  if (
    input.gpuTexturesLive < GATE_B_CONTRACT.minGpuTexturesLive ||
    input.gpuTexturesLive > GATE_B_CONTRACT.maxGpuTexturesLive
  ) {
    errors.push(
      `gpuTexturesLive: ${input.gpuTexturesLive} not in [${GATE_B_CONTRACT.minGpuTexturesLive}, ${GATE_B_CONTRACT.maxGpuTexturesLive}]`,
    );
  }
  if (input.swatchSwapCount < GATE_B_CONTRACT.swatchSwapCount) {
    errors.push(
      `swatch_swap_count: ${input.swatchSwapCount} < ${GATE_B_CONTRACT.swatchSwapCount}`,
    );
  }
  const textured = input.texturedSwatchCodes ?? [];
  const hasFabric = textured.some((c) => c.startsWith("FAB-"));
  const hasDekton = textured.some((c) => c.startsWith("TOP-DEK") || c.includes("DEK"));
  if (!hasFabric) errors.push("missing_textured_fabric_ktx2_swatch");
  if (!hasDekton && (input.sku ?? "").includes("TAB")) {
    errors.push("missing_dekton_ktx2_swatch");
  }
  if (
    typeof input.contactSheetBytes === "number" &&
    input.contactSheetBytes < 10_000
  ) {
    errors.push(`contact2x2_too_small: ${input.contactSheetBytes} B`);
  }
  if (input.cavityIsolationOk === false) {
    errors.push("cavity_isolation_failed");
  }
  return {
    ok: errors.length === 0,
    sku: input.sku,
    errors,
    webglErrorCount: input.webglErrorCount,
    gpuTexturesLive: input.gpuTexturesLive,
    swatchSwapCount: input.swatchSwapCount,
    texturedSwatchCodes: textured,
    cavityIsolationOk: input.cavityIsolationOk ?? null,
    contractVersion: GATE_B_CONTRACT.version,
  };
}
