import * as THREE from "three";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import type { SlotFinish, SlotName } from "./types";
import { PILLOW_AO_TWEEN_MS } from "./types";
import { AlbedoLRUCache } from "./VRAMCache";
import {
  FIXED_ACCENT_DARK_PRESET,
  MATERIAL_PRESETS,
  type MeshPhysicalPreset,
} from "@/lib/3d/materialPresets";

type SlotMat = {
  materials: THREE.MeshPhysicalMaterial[];
  finishSku?: string | null;
  visible: boolean;
  currentMapUrl?: string | null;
};

function hexToColor(hex?: string | null): THREE.Color {
  const c = new THREE.Color();
  if (hex) {
    try {
      c.set(hex);
    } catch {
      c.set(0xcccccc);
    }
  } else {
    c.set(0xcccccc);
  }
  // White albedo linear ceiling 0.84
  const maxC = Math.max(c.r, c.g, c.b);
  if (maxC > 0.84) c.multiplyScalar(0.84 / maxC);
  return c;
}

function presetForSlot(slot: SlotName): MeshPhysicalPreset {
  switch (slot) {
    case "Cushion":
    case "Pillows":
      return MATERIAL_PRESETS.sunbrella_cloth;
    case "Top":
      return MATERIAL_PRESETS.dekton_stone;
    case "Ironwood":
      return MATERIAL_PRESETS.ironwood_hardwood;
    case "Body":
      return MATERIAL_PRESETS.tenjam_rotomold_pe;
    case "Fixed_Accent_Dark":
      return FIXED_ACCENT_DARK_PRESET;
    case "Frame":
    case "Arms":
    default:
      return MATERIAL_PRESETS.powdercoat_matte;
  }
}

export class MaterialController {
  private readonly slots = new Map<SlotName, SlotMat>();
  private readonly cache = new AlbedoLRUCache();
  private ktx2: KTX2Loader | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private aoMap: THREE.Texture | null = null;
  private uPillowsVisible = { value: 1.0 };
  private uArmsVisible = { value: 1.0 };
  private pillowTween: number | null = null;
  private readonly mobile: boolean;

  constructor(mobile: boolean) {
    this.mobile = mobile;
  }

  get albedoCache(): AlbedoLRUCache {
    return this.cache;
  }

  attachRenderer(
    renderer: THREE.WebGLRenderer,
    transcoderPath?: string | null,
  ): void {
    this.renderer = renderer;
    const fallback =
      "https://unpkg.com/three@0.186.1/examples/jsm/libs/basis/";
    const path =
      transcoderPath && transcoderPath.length > 0
        ? transcoderPath.endsWith("/")
          ? transcoderPath
          : `${transcoderPath}/`
        : fallback;
    this.ktx2 = new KTX2Loader().setTranscoderPath(path).detectSupport(renderer);
  }

  bindRoot(root: THREE.Object3D): void {
    this.slots.clear();
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mats = (
        Array.isArray(obj.material) ? obj.material : [obj.material]
      ).filter(Boolean) as THREE.Material[];
      for (const raw of mats) {
        const name = (raw.name || obj.name || "") as string;
        const slot = this.resolveSlot(name, obj.name);
        if (!slot) continue;
        let phys: THREE.MeshPhysicalMaterial;
        if (raw instanceof THREE.MeshPhysicalMaterial) {
          phys = raw;
        } else {
          phys = new THREE.MeshPhysicalMaterial({
            color: (raw as THREE.MeshStandardMaterial).color ?? 0xffffff,
            map: (raw as THREE.MeshStandardMaterial).map ?? null,
            roughness: 0.5,
            metalness: 0.0,
          });
          phys.name = raw.name || slot;
          if (Array.isArray(obj.material)) {
            const idx = obj.material.indexOf(raw);
            if (idx >= 0) obj.material[idx] = phys;
          } else {
            obj.material = phys;
          }
        }
        this.applyPreset(phys, slot);
        const entry = this.slots.get(slot) ?? {
          materials: [],
          visible: true,
        };
        entry.materials.push(phys);
        this.slots.set(slot, entry);
        // Fixed accent locked
        if (slot === "Fixed_Accent_Dark") {
          phys.color.set("#18181A");
          phys.roughness = 0.58;
          phys.metalness = 0.05;
          phys.map = null;
        }
      }
      // Optional node visibility by name
      if (/^Addon_Pillows/i.test(obj.name)) {
        const entry = this.slots.get("Pillows") ?? {
          materials: [],
          visible: true,
        };
        this.slots.set("Pillows", entry);
      }
    });
  }

  private resolveSlot(matName: string, objName: string): SlotName | null {
    const n = `${matName} ${objName}`.toLowerCase();
    if (n.includes("fixed_accent")) return "Fixed_Accent_Dark";
    if (n.includes("pillow") || n.includes("addon_pillows")) return "Pillows";
    if (n.includes("cushion")) return "Cushion";
    if (n.includes("ironwood")) return "Ironwood";
    if (n.includes("frame")) return "Frame";
    if (n.includes("top")) return "Top";
    if (n.includes("body")) return "Body";
    if (n.includes("arm")) return "Arms";
    const exact = matName as SlotName;
    const known: SlotName[] = [
      "Frame",
      "Top",
      "Cushion",
      "Pillows",
      "Body",
      "Ironwood",
      "Arms",
      "Fixed_Accent_Dark",
    ];
    return known.includes(exact) ? exact : null;
  }

  private applyPreset(mat: THREE.MeshPhysicalMaterial, slot: SlotName): void {
    const p = presetForSlot(slot);
    mat.roughness = p.roughness;
    mat.metalness = p.metalness;
    mat.normalScale.set(p.normalScale[0], p.normalScale[1]);
    mat.ior = p.ior;
    mat.specularIntensity = p.specularIntensity;
    mat.sheen = p.sheen;
    mat.sheenRoughness = p.sheenRoughness;
    mat.clearcoat = p.clearcoat;
    mat.clearcoatRoughness = p.clearcoatRoughness;
    mat.envMapIntensity = p.envMapIntensity;
    mat.aoMapIntensity = p.aoMapIntensity;
  }

  async setAoMap(url: string | null | undefined): Promise<void> {
    if (!url || !this.ktx2) return;
    const tex = await this.ktx2.loadAsync(url);
    tex.colorSpace = THREE.NoColorSpace;
    tex.channel = 1; // UV1
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    this.aoMap = tex;
    for (const entry of this.slots.values()) {
      for (const mat of entry.materials) {
        mat.aoMap = tex;
        this.injectDynamicAo(mat);
        mat.needsUpdate = true;
      }
    }
  }

  private injectDynamicAo(mat: THREE.MeshPhysicalMaterial): void {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uPillowsVisible = this.uPillowsVisible;
      shader.uniforms.uArmsVisible = this.uArmsVisible;
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
uniform float uPillowsVisible;
uniform float uArmsVisible;`,
        )
        .replace(
          "#include <aomap_fragment>",
          `
#ifdef USE_AOMAP
  vec3 aoSample = texture2D( aoMap, vAoMapUv ).rgb;
  float dynamicAO = aoSample.r
    * mix( 1.0, aoSample.g, uPillowsVisible )
    * mix( 1.0, aoSample.b, uArmsVisible );
  float ambientOcclusion = ( dynamicAO - 1.0 ) * aoMapIntensity + 1.0;
  reflectedLight.indirectDiffuse *= ambientOcclusion;
  #ifdef USE_ENVMAP
    float dotNV = saturate( dot( geometryNormal, geometryViewDir ) );
    reflectedLight.indirectSpecular *= computeSpecularOcclusion( dotNV, ambientOcclusion, material.roughness );
  #endif
#endif
`,
        );
    };
    mat.customProgramCacheKey = () => "ccpatio_dyn_ao_v1";
  }

  async setSlotFinish(slot: SlotName, finish: SlotFinish): Promise<void> {
    if (slot === "Fixed_Accent_Dark") return;
    const entry = this.slots.get(slot);
    if (!entry) return;
    entry.finishSku = finish.sku ?? null;
    const color = hexToColor(finish.hex);
    const solid = finish.solidCalibrated || (!finish.mapUrl && !!finish.hex);
    const { seq, signal } = this.cache.beginSwap(slot);

    let map: THREE.Texture | null = null;
    if (!solid && finish.mapUrl) {
      map = await this.loadAlbedo(finish.mapUrl, signal);
      if (!this.cache.isCurrent(slot, seq)) return;
      if (map) {
        const rx = 1 / Math.max(0.01, finish.repeatInchesX ?? 8);
        const ry = 1 / Math.max(0.01, finish.repeatInchesY ?? 8);
        map.repeat.set(rx, ry);
        map.wrapS = map.wrapT = THREE.RepeatWrapping;
        map.colorSpace = THREE.SRGBColorSpace;
      }
    }

    for (const mat of entry.materials) {
      mat.color.copy(color);
      if (entry.currentMapUrl) this.cache.release(entry.currentMapUrl);
      mat.map = map;
      if (mat.sheen > 0) {
        const sheen = color.clone().lerp(new THREE.Color(1, 1, 1), 0.35);
        mat.sheenColor.copy(sheen);
      }
      if (this.aoMap) {
        mat.aoMap = this.aoMap;
        this.injectDynamicAo(mat);
      }
      mat.needsUpdate = true;
    }
    entry.currentMapUrl = map && finish.mapUrl ? finish.mapUrl : null;
  }

  private async loadAlbedo(
    url: string,
    signal: AbortSignal,
  ): Promise<THREE.Texture | null> {
    if (signal.aborted) return null;
    const isKtx2 = /\.ktx2($|\?)/i.test(url);
    let tex: THREE.Texture;
    if (isKtx2 && this.ktx2) {
      tex = await this.ktx2.loadAsync(url);
    } else {
      tex = await new THREE.TextureLoader().loadAsync(url);
    }
    if (signal.aborted) {
      tex.dispose();
      return null;
    }
    const dim = this.mobile ? 1024 : 2048;
    const bytesEst = dim * dim * 1.4; // UASTC estimate
    return this.cache.retain(url, tex, bytesEst);
  }

  setSlotVisibility(slot: SlotName, visible: boolean, root?: THREE.Object3D): void {
    const entry = this.slots.get(slot);
    if (entry) entry.visible = visible;
    if (root) {
      root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const n = `${obj.name} ${(obj.material as THREE.Material)?.name || ""}`;
        if (slot === "Pillows" && /pillow|Addon_Pillows/i.test(n)) {
          obj.visible = visible;
        }
        if (slot === "Arms" && /arm/i.test(n) && !/armless/i.test(n)) {
          obj.visible = visible;
        }
        // Structural cushions NEVER hide with Pillows toggle
        if (slot === "Pillows" && /cushion/i.test(n) && !/pillow/i.test(n)) {
          obj.visible = true;
        }
      });
    }
    if (slot === "Pillows") this.tweenUniform(this.uPillowsVisible, visible ? 1 : 0);
    if (slot === "Arms") this.tweenUniform(this.uArmsVisible, visible ? 1 : 0);
  }

  private tweenUniform(
    uniform: { value: number },
    target: number,
  ): void {
    if (this.pillowTween) cancelAnimationFrame(this.pillowTween);
    const start = uniform.value;
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / PILLOW_AO_TWEEN_MS);
      const s = t * t * (3 - 2 * t);
      uniform.value = start + (target - start) * s;
      if (t < 1) this.pillowTween = requestAnimationFrame(step);
      else this.pillowTween = null;
    };
    this.pillowTween = requestAnimationFrame(step);
  }

  getSlotStates(): Record<string, { visible: boolean; finishSku?: string | null }> {
    const out: Record<string, { visible: boolean; finishSku?: string | null }> =
      {};
    for (const [k, v] of this.slots) {
      out[k] = { visible: v.visible, finishSku: v.finishSku };
    }
    return out;
  }

  dispose(): void {
    this.aoMap?.dispose();
    this.ktx2?.dispose();
  }
}
