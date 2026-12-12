/**
 * @ccpatio/viewer-3d — framework-agnostic Vanilla TS + Three.js PBR engine.
 * Exportable to Next.js 16 Hub and standalone WP ES bundles.
 */
export { CCPatioViewer } from "./CCPatioViewer";
export { LightingRig } from "./LightingRig";
export { ContactShadowStage } from "./ContactShadowStage";
export { MaterialController } from "./MaterialController";
export { IdleTAAController } from "./IdleTAAController";
export { ARExporter } from "./ARExporter";
export { AlbedoLRUCache, SubstrateCache, sharedSubstrateCache } from "./VRAMCache";
export type {
  SlotName,
  SlotFinish,
  LightingMode,
  ViewerDebugStats,
  CCPatioViewerOptions,
} from "./types";
export {
  VRAM_IOS_CEILING_MB,
  NEUTRAL_EXPOSURE,
  PILLOW_AO_TWEEN_MS,
  IDLE_TAA_DESKTOP_FRAMES,
  IDLE_TAA_MOBILE_FRAMES,
} from "./types";
