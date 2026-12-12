import * as THREE from "three";
import {
  IDLE_REST_MS,
  IDLE_TAA_DESKTOP_FRAMES,
  IDLE_TAA_MOBILE_FRAMES,
} from "./types";

/** Halton(2,3) low-discrepancy sequence for sub-pixel jitter. */
function halton(index: number, base: number): number {
  let f = 1;
  let r = 0;
  let i = index;
  while (i > 0) {
    f /= base;
    r += f * (i % base);
    i = Math.floor(i / base);
  }
  return r;
}

/**
 * "Cylindo Snap": 60fps direct during drag; after 120ms rest accumulate
 * Halton TAA frames then freeze rAF completely (0% idle GPU).
 */
export class IdleTAAController {
  private interacting = false;
  private restTimer: ReturnType<typeof setTimeout> | null = null;
  private accumulating = false;
  private frame = 0;
  private frozen = true;
  private raf = 0;
  private readonly targetFrames: number;
  private readonly onRender: (jitter?: { x: number; y: number } | null) => void;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly width: () => number;
  private readonly height: () => number;

  constructor(opts: {
    camera: THREE.PerspectiveCamera;
    mobile: boolean;
    width: () => number;
    height: () => number;
    onRender: (jitter?: { x: number; y: number } | null) => void;
  }) {
    this.camera = opts.camera;
    this.targetFrames = opts.mobile
      ? IDLE_TAA_MOBILE_FRAMES
      : IDLE_TAA_DESKTOP_FRAMES;
    this.width = opts.width;
    this.height = opts.height;
    this.onRender = opts.onRender;
  }

  get idleLoopFrozen(): boolean {
    return this.frozen;
  }

  markInteraction(): void {
    this.interacting = true;
    this.accumulating = false;
    this.frame = 0;
    this.frozen = false;
    if (this.restTimer) clearTimeout(this.restTimer);
    this.ensureLoop();
    this.restTimer = setTimeout(() => {
      this.interacting = false;
      this.accumulating = true;
      this.frame = 0;
      this.ensureLoop();
    }, IDLE_REST_MS);
  }

  /** Force a wake (swatch / visibility tween). */
  invalidate(): void {
    this.frozen = false;
    this.accumulating = true;
    this.frame = 0;
    this.ensureLoop();
  }

  private ensureLoop(): void {
    if (this.raf) return;
    const tick = () => {
      this.raf = 0;
      if (this.frozen) return;

      if (this.interacting) {
        this.onRender(null);
        this.raf = requestAnimationFrame(tick);
        return;
      }

      if (this.accumulating) {
        const i = this.frame + 1;
        const jx = (halton(i, 2) - 0.5) / this.width();
        const jy = (halton(i, 3) - 0.5) / this.height();
        // Sub-pixel jitter via projection matrix tweak
        const cam = this.camera;
        cam.projectionMatrix.elements[8] += jx * 2;
        cam.projectionMatrix.elements[9] += jy * 2;
        this.onRender({ x: jx, y: jy });
        cam.updateProjectionMatrix();
        this.frame += 1;
        if (this.frame >= this.targetFrames) {
          this.accumulating = false;
          this.frozen = true;
          return; // freeze rAF — 0% idle GPU
        }
        this.raf = requestAnimationFrame(tick);
        return;
      }

      this.frozen = true;
    };
    this.raf = requestAnimationFrame(tick);
  }

  start(): void {
    this.frozen = false;
    this.accumulating = true;
    this.frame = 0;
    this.ensureLoop();
  }

  dispose(): void {
    if (this.restTimer) clearTimeout(this.restTimer);
    if (this.raf) cancelAnimationFrame(this.raf);
    this.frozen = true;
  }
}
