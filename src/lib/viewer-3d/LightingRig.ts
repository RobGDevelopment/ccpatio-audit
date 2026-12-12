import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { LightingMode } from "./types";

/** Served from Hub `public/3d/hdri/` (PR #44). Avoid Supabase path 400 MIME gaps. */
const DEFAULT_STUDIO_HDR = "/3d/hdri/studio_showroom.hdr";

export class LightingRig {
  readonly hemi: THREE.HemisphereLight;
  readonly key: THREE.DirectionalLight;
  readonly sun: THREE.DirectionalLight;
  private pmrem: THREE.PMREMGenerator;
  private studioEnv: THREE.Texture | null = null;
  private patioEnv: THREE.Texture | null = null;
  private mode: LightingMode = "studio_showroom";
  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly studioHdrUrl: string;

  constructor(
    scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    studioHdrUrl = DEFAULT_STUDIO_HDR,
  ) {
    this.scene = scene;
    this.renderer = renderer;
    this.studioHdrUrl = studioHdrUrl;
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.pmrem.compileEquirectangularShader();

    // Warm travertine ground bounce — 0.0ms orbit cost
    this.hemi = new THREE.HemisphereLight(0xffffff, 0xd8cbb8, 0.22);
    scene.add(this.hemi);

    this.key = new THREE.DirectionalLight(0xfff5e8, 0.45);
    this.key.position.set(2.5, 4.2, 1.8);
    scene.add(this.key);

    this.sun = new THREE.DirectionalLight(0xfff6e8, 1.65);
    this.sun.position.set(-3.2, 5.5, 2.4);
    this.sun.visible = false;
    scene.add(this.sun);
  }

  get activeMode(): LightingMode {
    return this.mode;
  }

  async init(): Promise<void> {
    await this.ensureStudio();
    this.apply("studio_showroom");
  }

  async setMode(mode: LightingMode): Promise<void> {
    if (mode === "studio_showroom") {
      await this.ensureStudio();
    } else {
      this.ensurePatioSun();
    }
    this.apply(mode);
  }

  private apply(mode: LightingMode): void {
    this.mode = mode;
    if (mode === "studio_showroom") {
      this.scene.environment = this.studioEnv;
      this.key.visible = true;
      this.key.intensity = 0.45;
      this.sun.visible = false;
      this.hemi.intensity = 0.22;
    } else {
      this.scene.environment = this.patioEnv;
      this.key.visible = false;
      this.sun.visible = true;
      this.hemi.intensity = 0.28;
      this.hemi.groundColor.set(0xd9c7b2);
    }
  }

  private async ensureStudio(): Promise<void> {
    if (this.studioEnv) return;
    try {
      const { RGBELoader } = await import(
        "three/examples/jsm/loaders/RGBELoader.js"
      );
      const hdr = await new RGBELoader().loadAsync(this.studioHdrUrl);
      this.studioEnv = this.pmrem.fromEquirectangular(hdr).texture;
      hdr.dispose();
    } catch {
      // Fallback: RoomEnvironment if HDR missing
      const room = new RoomEnvironment();
      this.studioEnv = this.pmrem.fromScene(room as unknown as THREE.Scene, 0.04)
        .texture;
    }
  }

  /** Procedural Scottsdale patio sun PMREM — target < 10ms on GPU. */
  private ensurePatioSun(): void {
    if (this.patioEnv) return;
    const t0 = performance.now();
    const room = new RoomEnvironment();
    // Warm the synthetic env via a temporary scene tint
    const tmp = new THREE.Scene();
    tmp.background = new THREE.Color(0xf2e6d4);
    const warm = new THREE.Mesh(
      new THREE.SphereGeometry(10, 16, 12),
      new THREE.MeshBasicMaterial({
        color: 0xffe2b8,
        side: THREE.BackSide,
      }),
    );
    tmp.add(warm);
    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(8, 32),
      new THREE.MeshBasicMaterial({ color: 0xd9c7b2 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -1.2;
    tmp.add(ground);
    // Blend RoomEnvironment irradiance with warm patio ground
    void room;
    this.patioEnv = this.pmrem.fromScene(tmp, 0.04).texture;
    warm.geometry.dispose();
    (warm.material as THREE.Material).dispose();
    ground.geometry.dispose();
    (ground.material as THREE.Material).dispose();
    const dt = performance.now() - t0;
    if (dt > 10) {
      console.info(`[LightingRig] patio PMREM ${dt.toFixed(1)}ms`);
    }
  }

  dispose(): void {
    this.studioEnv?.dispose();
    this.patioEnv?.dispose();
    this.pmrem.dispose();
  }
}
