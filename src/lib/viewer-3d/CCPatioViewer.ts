import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { LightingRig } from "./LightingRig";
import { ContactShadowStage } from "./ContactShadowStage";
import { MaterialController } from "./MaterialController";
import { IdleTAAController } from "./IdleTAAController";
import { ARExporter } from "./ARExporter";
import type {
  CCPatioViewerOptions,
  LightingMode,
  SlotFinish,
  SlotName,
  ViewerDebugStats,
} from "./types";
import { NEUTRAL_EXPOSURE, VRAM_IOS_CEILING_MB } from "./types";

declare global {
  interface Window {
    __ccpatioViewer?: CCPatioViewer;
  }
}

const UNPKG_BASIS_PATH =
  "https://unpkg.com/three@0.186.1/examples/jsm/libs/basis/";

function resolveBasisTranscoderPath(opts: CCPatioViewerOptions): string {
  if (opts.decoderPath && opts.decoderPath.length > 0) {
    return opts.decoderPath.endsWith("/")
      ? opts.decoderPath
      : `${opts.decoderPath}/`;
  }
  if (opts.decoderWasmUrl && opts.decoderWasmUrl.length > 0) {
    const slash = opts.decoderWasmUrl.lastIndexOf("/");
    if (slash >= 0) return opts.decoderWasmUrl.slice(0, slash + 1);
  }
  return UNPKG_BASIS_PATH;
}

export class CCPatioViewer {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly lighting: LightingRig;
  private readonly shadows: ContactShadowStage;
  private readonly materials: MaterialController;
  private readonly taa: IdleTAAController;
  private root: THREE.Object3D | null = null;
  private readonly container: HTMLElement;
  private readonly mobile: boolean;
  private disposed = false;
  /** Settles when constructor boot() finishes (lighting + optional initial GLB/AO). */
  readonly ready: Promise<void>;

  constructor(opts: CCPatioViewerOptions) {
    this.container = opts.container;
    this.mobile =
      opts.forceMobile ??
      (typeof window !== "undefined" &&
        (window.innerWidth < 1024 || "ontouchstart" in window));

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = NEUTRAL_EXPOSURE;
    this.container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(35, 1, 0.1, 5000);
    this.camera.position.set(90, 55, 110);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.target.set(0, 12, 0);
    this.controls.addEventListener("start", () => this.taa.markInteraction());
    this.controls.addEventListener("change", () => this.taa.markInteraction());

    this.lighting = new LightingRig(this.scene, this.renderer, opts.studioHdrUrl);
    this.shadows = new ContactShadowStage();
    this.scene.add(this.shadows.group);

    this.materials = new MaterialController(this.mobile);
    this.materials.attachRenderer(
      this.renderer,
      resolveBasisTranscoderPath(opts),
    );

    this.taa = new IdleTAAController({
      camera: this.camera,
      mobile: this.mobile,
      width: () => this.renderer.domElement.width || 1,
      height: () => this.renderer.domElement.height || 1,
      onRender: () => this.renderFrame(),
    });

    this.resize();
    window.addEventListener("resize", this.onResize);

    if (typeof window !== "undefined") {
      window.__ccpatioViewer = this;
    }

    this.ready = this.boot(opts).catch((err) => {
      console.warn("[CCPatioViewer] boot failed", err);
    });
  }

  private async boot(opts: CCPatioViewerOptions): Promise<void> {
    await this.lighting.init();
    if (opts.initialLighting === "scottsdale_patio_sun") {
      await this.lighting.setMode("scottsdale_patio_sun");
    }
    // Bridge may construct without glbUrl then call public loadGlb — never load undefined.
    if (opts.glbUrl && opts.glbUrl.length > 0) {
      await this.loadGlb(opts.glbUrl);
    }
    if (opts.aoMapUrl) await this.materials.setAoMap(opts.aoMapUrl);
    this.taa.start();
  }

  async loadGlb(url: string): Promise<void> {
    if (!url || typeof url !== "string") {
      throw new Error("CCPatioViewer.loadGlb: url required");
    }
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const gltf = await loader.loadAsync(url);
    if (this.root) this.scene.remove(this.root);
    this.root = gltf.scene;
    this.scene.add(this.root);
    this.materials.bindRoot(this.root);
    this.fitCamera();
    this.taa.invalidate();
  }

  private fitCamera(): void {
    if (!this.root) return;
    const box = new THREE.Box3().setFromObject(this.root);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    this.controls.target.copy(center);
    const radius = Math.max(size.x, size.y, size.z) * 0.75;
    this.camera.position.set(
      center.x + radius * 1.4,
      center.y + radius * 0.85,
      center.z + radius * 1.6,
    );
    this.controls.update();
  }

  private renderFrame(): void {
    if (this.disposed) return;
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  private onResize = (): void => this.resize();

  resize(): void {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.taa.invalidate();
  }

  async setLightingMode(
    mode: LightingMode | "studio" | "patio" | "patio_sun",
  ): Promise<void> {
    const normalized: LightingMode =
      mode === "studio" || mode === "studio_showroom"
        ? "studio_showroom"
        : "scottsdale_patio_sun";
    await this.lighting.setMode(normalized);
    this.taa.invalidate();
  }

  async setSlotFinish(slot: SlotName, finish: SlotFinish): Promise<void> {
    await this.materials.setSlotFinish(slot, finish);
    this.taa.invalidate();
  }

  setSlotVisibility(slot: SlotName, visible: boolean): void {
    this.materials.setSlotVisibility(slot, visible, this.root ?? undefined);
    this.taa.invalidate();
  }

  async exportUsdz(
    finishes?: Partial<Record<SlotName, SlotFinish>>,
  ): Promise<Blob> {
    if (!this.root) throw new Error("No model loaded");
    return ARExporter.buildUsdzBlob(this.root, finishes);
  }

  /** Project a material-slot centroid to 2D screen CSS pixels (Gate B helper). */
  projectSlotCentroid(slot: SlotName): { x: number; y: number } | null {
    if (!this.root) return null;
    const box = new THREE.Box3();
    let found = false;
    this.root.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const hit = mats.some(
        (m) => m && (m.name === slot || (m.name || "").includes(slot)),
      );
      const nameHit =
        slot === "Fixed_Accent_Dark"
          ? /fixed_accent|Addon_Pillows/i.test(o.name) === false &&
            /fixed_accent/i.test(`${o.name} ${mats.map((m) => m?.name).join(" ")}`)
          : false;
      if (hit || nameHit || (slot === "Fixed_Accent_Dark" && mats.some((m) => m?.name === "Fixed_Accent_Dark"))) {
        box.expandByObject(o);
        found = true;
      }
    });
    if (!found) return null;
    const c = box.getCenter(new THREE.Vector3());
    c.project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    return {
      x: (c.x * 0.5 + 0.5) * rect.width,
      y: (-c.y * 0.5 + 0.5) * rect.height,
    };
  }

  /** Sample canvas luminance at CSS pixel (Gate B cavity proof). */
  sampleLuminance(x: number, y: number, radius = 2): number {
    const canvas = this.renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    const sx = Math.floor((x / rect.width) * canvas.width);
    const sy = Math.floor((y / rect.height) * canvas.height);
    const buf = new Uint8Array(4 * (radius * 2 + 1) ** 2);
    const gl = this.renderer.getContext();
    // Need a fresh render into the default framebuffer
    this.renderFrame();
    let sum = 0;
    let n = 0;
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        gl.readPixels(
          sx + dx,
          canvas.height - (sy + dy),
          1,
          1,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          buf,
        );
        const r = buf[0] / 255;
        const g = buf[1] / 255;
        const b = buf[2] / 255;
        sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
        n += 1;
      }
    }
    return n ? sum / n : 0;
  }

  getDebugStats(): ViewerDebugStats {
    return {
      gpuTexturesLive: this.materials.albedoCache.gpuTexturesLive,
      idleLoopFrozen: this.taa.idleLoopFrozen,
      activeLightingMode: this.lighting.activeMode,
      slotStates: this.materials.getSlotStates(),
      dpr: this.renderer.getPixelRatio(),
      vramBudgetMb: VRAM_IOS_CEILING_MB,
    };
  }

  /** Average linear RGB for a slot's MeshPhysicalMaterials (Gate B cavity isolation). */
  getSlotAlbedoLinear(slot: SlotName): { r: number; g: number; b: number; count: number } | null {
    if (!this.root) return null;
    let r = 0;
    let g = 0;
    let b = 0;
    let count = 0;
    this.root.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!(m instanceof THREE.MeshPhysicalMaterial)) continue;
        if (m.name !== slot && !m.name?.includes(slot)) continue;
        r += m.color.r;
        g += m.color.g;
        b += m.color.b;
        count += 1;
      }
    });
    if (!count) return null;
    return { r: r / count, g: g / count, b: b / count, count };
  }

  dispose(): void {
    this.disposed = true;
    window.removeEventListener("resize", this.onResize);
    this.taa.dispose();
    this.lighting.dispose();
    this.shadows.dispose();
    this.materials.dispose();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    if (window.__ccpatioViewer === this) delete window.__ccpatioViewer;
  }
}
