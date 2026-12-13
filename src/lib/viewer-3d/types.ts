export type SlotName =
  | "Frame"
  | "Top"
  | "Cushion"
  | "Pillows"
  | "Body"
  | "Ironwood"
  | "Arms"
  | "Fixed_Accent_Dark";

export type LightingMode = "studio_showroom" | "scottsdale_patio_sun";

export type SlotFinish = {
  sku?: string;
  hex?: string | null;
  /** Albedo URL (KTX2/JPEG/PNG). Null → solid calibrated hex. */
  mapUrl?: string | null;
  normalMapUrl?: string | null;
  roughnessMapUrl?: string | null;
  repeatInchesX?: number;
  repeatInchesY?: number;
  /** Solid powder / Tenjam: force map=null. */
  solidCalibrated?: boolean;
};

export type ViewerDebugStats = {
  gpuTexturesLive: number;
  idleLoopFrozen: boolean;
  activeLightingMode: LightingMode;
  slotStates: Record<string, { visible: boolean; finishSku?: string | null }>;
  dpr: number;
  vramBudgetMb: number;
};

export type CCPatioViewerOptions = {
  container: HTMLElement;
  /** Optional at construct time — bridge may call `loadGlb` after mount. */
  glbUrl?: string;
  aoMapUrl?: string | null;
  posterUrl?: string | null;
  initialLighting?: LightingMode;
  studioHdrUrl?: string;
  /** Directory URL ending in `/` for KTX2 basis_transcoder.{js,wasm}. */
  decoderPath?: string;
  /** Full URL to basis_transcoder.wasm (dirname used when decoderPath omitted). */
  decoderWasmUrl?: string;
  meshoptWasmUrl?: string;
  autoRotate?: boolean;
  /** Mobile: force 1024 albedo tier. */
  forceMobile?: boolean;
};

export const VRAM_IOS_CEILING_MB = 48.2;
export const NEUTRAL_EXPOSURE = 1.06;
export const PILLOW_AO_TWEEN_MS = 180;
export const IDLE_TAA_DESKTOP_FRAMES = 16;
export const IDLE_TAA_MOBILE_FRAMES = 8;
export const IDLE_REST_MS = 120;
