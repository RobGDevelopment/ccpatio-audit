"use client";

import React, {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import {
  ContactShadows,
  Environment,
  OrbitControls,
  useGLTF,
  Center,
} from "@react-three/drei";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import * as THREE from "three";

/** Canonical Hub slots (mirrors server `HUB_MATERIAL_SLOT_DEFS` — client-safe copy). */
type HubMaterialSlotKey =
  | "frame_finish"
  | "cushion_fabric"
  | "table_top"
  | "accent_accents";

const LEGACY_SLOT_ALIASES: Record<string, HubMaterialSlotKey> = {
  frame_metal: "frame_finish",
  frame_powder: "frame_finish",
  powder_coat: "frame_finish",
  powder: "frame_finish",
  fabric: "cushion_fabric",
  cushion: "cushion_fabric",
  stone_top: "table_top",
  dekton: "table_top",
  tabletop: "table_top",
  accent_pillow: "accent_accents",
  accent_welt: "accent_accents",
  welt: "accent_accents",
  pillow: "accent_accents",
};

function canonicalizeMaterialSlotKey(
  raw: string | null | undefined,
): HubMaterialSlotKey | null {
  if (!raw?.trim()) return null;
  const key = raw.trim().toLowerCase();
  if (
    key === "frame_finish" ||
    key === "cushion_fabric" ||
    key === "table_top" ||
    key === "accent_accents"
  ) {
    return key;
  }
  return LEGACY_SLOT_ALIASES[key] ?? null;
}

function floorPivotOffsetY(boundsMinY: number): number {
  if (!Number.isFinite(boundsMinY)) return 0;
  const dy = -boundsMinY;
  return Object.is(dy, -0) ? 0 : dy;
}

export type ViewerSlotPbrMaps = {
  sku?: string | null;
  hex?: string | null;
  texture_2k_url?: string | null;
  normal_map_url?: string | null;
  roughness_map_url?: string | null;
};

export type ViewerSwatchSelection = {
  /** Frame Powder Coat — hex or css color */
  framePowderCoat?: string | null;
  framePowderCoatMaps?: ViewerSlotPbrMaps | null;
  /** Cushion Fabric — hex tint or texture URL */
  cushionFabric?: string | null;
  cushionFabricMap?: string | null;
  cushionFabricMaps?: ViewerSlotPbrMaps | null;
  /** Tabletop Stone (Dekton) */
  tabletopStone?: string | null;
  tabletopStoneMap?: string | null;
  tabletopStoneMaps?: ViewerSlotPbrMaps | null;
  /** Accent / Welt */
  accentWelt?: string | null;
  accentWeltMaps?: ViewerSlotPbrMaps | null;
};

export type ViewerMaterialSlot = {
  slot: string;
  label: string;
  mesh_name: string | null;
};

export type LightingPresetId = "outdoor_patio" | "showroom_studio" | "soft_daylight";
export type CameraPresetId = "three_quarter" | "front" | "top" | "reset";

type Props = {
  glbUrl: string;
  usdzUrl?: string | null;
  posterUrl?: string | null;
  materialSlots?: ViewerMaterialSlot[];
  swatches?: ViewerSwatchSelection;
  className?: string;
  autoRotate?: boolean;
  /** Gate for Phase G1 capability `3d_viewer_studio_controls`. */
  studioControlsEnabled?: boolean;
};

type CameraPose = {
  position: THREE.Vector3;
  target: THREE.Vector3;
  near: number;
  far: number;
  minDistance: number;
  maxDistance: number;
};

type SlotPbrProfile = {
  metalness: number;
  roughness: number;
  envMapIntensity: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  normalScale?: number;
};

const SLOT_PBR: Record<HubMaterialSlotKey, SlotPbrProfile> = {
  // TGIC powder: satin metallic + subtle clearcoat
  frame_finish: {
    metalness: 0.42,
    roughness: 0.36,
    envMapIntensity: 1.15,
    clearcoat: 0.35,
    clearcoatRoughness: 0.45,
    normalScale: 0.35,
  },
  // Fabric weave: dielectric, high roughness
  cushion_fabric: {
    metalness: 0.0,
    roughness: 0.88,
    envMapIntensity: 0.32,
    normalScale: 0.75,
  },
  // Dekton stone: grain + subtle clearcoat sheen
  table_top: {
    metalness: 0.05,
    roughness: 0.42,
    envMapIntensity: 1.2,
    clearcoat: 0.4,
    clearcoatRoughness: 0.28,
    normalScale: 0.55,
  },
  // Welt / piping contrast
  accent_accents: {
    metalness: 0.02,
    roughness: 0.78,
    envMapIntensity: 0.4,
    normalScale: 0.55,
  },
};

const LIGHTING_PRESETS: Record<
  LightingPresetId,
  {
    label: string;
    hdri: "park" | "apartment" | "dawn";
    envIntensity: number;
    ambient: number;
    key: { position: [number, number, number]; intensity: number };
    fill: { position: [number, number, number]; intensity: number };
    exposure: number;
    bg: string;
  }
> = {
  outdoor_patio: {
    label: "Outdoor Patio",
    hdri: "park",
    envIntensity: 0.9,
    ambient: 0.22,
    key: { position: [4, 8, 2], intensity: 0.6 },
    fill: { position: [-3, 3, -2], intensity: 0.28 },
    exposure: 1.05,
    bg: "#e8eef2",
  },
  showroom_studio: {
    label: "Showroom Studio",
    hdri: "apartment",
    envIntensity: 0.75,
    ambient: 0.35,
    key: { position: [3, 6, 4], intensity: 0.7 },
    fill: { position: [-4, 2, 1], intensity: 0.4 },
    exposure: 1.0,
    bg: "#eceae6",
  },
  soft_daylight: {
    label: "Soft Daylight",
    hdri: "dawn",
    envIntensity: 0.65,
    ambient: 0.4,
    key: { position: [2, 5, 3], intensity: 0.45 },
    fill: { position: [-2, 4, -3], intensity: 0.35 },
    exposure: 1.12,
    bg: "#f2f0eb",
  },
};

type LoadedSlotMaps = {
  map?: THREE.Texture;
  normalMap?: THREE.Texture;
  roughnessMap?: THREE.Texture;
};

function mapsForSlot(
  slot: HubMaterialSlotKey,
  swatches: ViewerSwatchSelection,
): ViewerSlotPbrMaps | null {
  if (slot === "frame_finish") return swatches.framePowderCoatMaps ?? null;
  if (slot === "cushion_fabric") {
    return (
      swatches.cushionFabricMaps ??
      (swatches.cushionFabricMap
        ? { texture_2k_url: swatches.cushionFabricMap, hex: swatches.cushionFabric }
        : null)
    );
  }
  if (slot === "table_top") {
    return (
      swatches.tabletopStoneMaps ??
      (swatches.tabletopStoneMap
        ? { texture_2k_url: swatches.tabletopStoneMap, hex: swatches.tabletopStone }
        : null)
    );
  }
  if (slot === "accent_accents") return swatches.accentWeltMaps ?? null;
  return null;
}

function colorForSlot(
  slot: HubMaterialSlotKey,
  swatches: ViewerSwatchSelection,
): string | null {
  const maps = mapsForSlot(slot, swatches);
  if (maps?.hex) return maps.hex;
  if (slot === "frame_finish") return swatches.framePowderCoat ?? null;
  if (slot === "cushion_fabric") return swatches.cushionFabric ?? null;
  if (slot === "table_top") return swatches.tabletopStone ?? null;
  if (slot === "accent_accents") return swatches.accentWelt ?? null;
  return null;
}

function disposeTexture(tex: THREE.Texture | undefined) {
  if (tex) tex.dispose();
}

function loadTexture(url: string): Promise<THREE.Texture> {
  return new Promise((resolve, reject) => {
    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin("anonymous");
    loader.load(
      url,
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.needsUpdate = true;
        resolve(tex);
      },
      undefined,
      (err) => reject(err),
    );
  });
}

async function loadSlotMapBundle(
  maps: ViewerSlotPbrMaps | null | undefined,
): Promise<LoadedSlotMaps> {
  if (!maps) return {};
  const out: LoadedSlotMaps = {};
  const tasks: Promise<void>[] = [];
  if (maps.texture_2k_url) {
    tasks.push(
      loadTexture(maps.texture_2k_url).then((t) => {
        out.map = t;
      }),
    );
  }
  if (maps.normal_map_url) {
    tasks.push(
      loadTexture(maps.normal_map_url).then((t) => {
        t.colorSpace = THREE.NoColorSpace;
        out.normalMap = t;
      }),
    );
  }
  if (maps.roughness_map_url) {
    tasks.push(
      loadTexture(maps.roughness_map_url).then((t) => {
        t.colorSpace = THREE.NoColorSpace;
        out.roughnessMap = t;
      }),
    );
  }
  await Promise.allSettled(tasks);
  return out;
}

function applySlotMaterials(
  root: THREE.Object3D,
  slots: ViewerMaterialSlot[],
  swatches: ViewerSwatchSelection,
  opts: {
    studioPbr: boolean;
    textureBundles: Partial<Record<HubMaterialSlotKey, LoadedSlotMaps>>;
  },
) {
  const nameToSlot = new Map<string, HubMaterialSlotKey>();
  for (const s of slots) {
    const canonical = canonicalizeMaterialSlotKey(s.slot);
    if (canonical && s.mesh_name) {
      nameToSlot.set(s.mesh_name.toLowerCase(), canonical);
    }
  }

  root.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    const candidates = [mesh.name, (mesh.material as THREE.Material)?.name].filter(
      Boolean,
    ) as string[];
    let slotKey: HubMaterialSlotKey | null = null;
    for (const c of candidates) {
      const hit = nameToSlot.get(c.toLowerCase());
      if (hit) {
        slotKey = hit;
        break;
      }
    }
    if (!slotKey) {
      const joined = candidates.join(" ").toLowerCase();
      if (/frame|powder|metal|alu/.test(joined)) slotKey = "frame_finish";
      else if (/cushion|fabric|seat|sunbrella/.test(joined)) slotKey = "cushion_fabric";
      else if (/dekton|stone|table/.test(joined)) slotKey = "table_top";
      else if (/accent|welt|pillow|piping/.test(joined)) slotKey = "accent_accents";
    }
    if (!slotKey) return;

    // Raw mode: leave authored GLB materials alone (comparison baseline).
    if (!opts.studioPbr) return;

    const pbr = SLOT_PBR[slotKey];
    if (!pbr) return;
    const bundle = opts.textureBundles[slotKey] ?? {};

    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (let i = 0; i < mats.length; i++) {
      const mat = mats[i];
      if (!mat) continue;
      const isStd =
        (mat as THREE.MeshStandardMaterial).isMeshStandardMaterial ||
        (mat as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial;
      if (!isStd) continue;

      let std = mat as THREE.MeshPhysicalMaterial;
      // Upgrade to physical when clearcoat is needed (powder / Dekton).
      if (
        pbr.clearcoat !== undefined &&
        !(mat as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial
      ) {
        const physical = new THREE.MeshPhysicalMaterial();
        THREE.MeshStandardMaterial.prototype.copy.call(
          physical,
          mat as THREE.MeshStandardMaterial,
        );
        physical.clearcoat = pbr.clearcoat;
        physical.clearcoatRoughness = pbr.clearcoatRoughness ?? 0.25;
        if (Array.isArray(mesh.material)) {
          mesh.material[i] = physical;
        } else {
          mesh.material = physical;
        }
        (mat as THREE.Material).dispose?.();
        std = physical;
      }

      std.metalness = pbr.metalness;
      std.roughness = pbr.roughness;
      std.envMapIntensity = pbr.envMapIntensity;
      if ("clearcoat" in std && pbr.clearcoat !== undefined) {
        std.clearcoat = pbr.clearcoat;
        std.clearcoatRoughness = pbr.clearcoatRoughness ?? 0.25;
      }

      if (bundle.map) {
        std.map = bundle.map;
        std.color = new THREE.Color("#ffffff");
      } else {
        const tint = colorForSlot(slotKey, swatches);
        if (tint) {
          try {
            std.color = new THREE.Color(tint);
          } catch {
            /* ignore invalid css color */
          }
        }
      }
      if (bundle.normalMap) {
        std.normalMap = bundle.normalMap;
        const n = pbr.normalScale ?? 0.5;
        std.normalScale = new THREE.Vector2(n, n);
      } else if (slotKey === "cushion_fabric" || slotKey === "accent_accents") {
        if (std.normalMap) std.normalScale = new THREE.Vector2(0.65, 0.65);
      }
      if (bundle.roughnessMap) {
        std.roughnessMap = bundle.roughnessMap;
      }

      if (slotKey === "cushion_fabric" || slotKey === "accent_accents") {
        std.roughness = Math.min(1, std.roughness + 0.06);
      }
      if (slotKey === "frame_finish") {
        std.roughness = Math.max(0.28, Math.min(0.55, std.roughness));
      }

      std.needsUpdate = true;
    }
  });
}

/** Compute a full-product framing pose from world-space bounds (meters). */
function computeFitPose(
  root: THREE.Object3D,
  camera: THREE.PerspectiveCamera,
  preset: CameraPresetId = "three_quarter",
): CameraPose | null {
  const box = new THREE.Box3().setFromObject(root);
  if (box.isEmpty()) return null;

  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z, 0.08);
  const fov = (camera.fov * Math.PI) / 180;
  const fitDist = (maxDim * 0.72) / Math.tan(fov / 2);
  const dist = Math.max(fitDist * 1.65, maxDim * 1.8);

  const near = Math.max(maxDim / 250, 0.001);
  const far = Math.max(maxDim * 80, dist * 12, 80);
  const minDistance = Math.max(maxDim * 0.95, 0.35);
  const maxDistance = Math.max(maxDim * 14, dist * 2.4);

  let position: THREE.Vector3;
  if (preset === "front") {
    position = new THREE.Vector3(center.x, center.y + dist * 0.12, center.z + dist);
  } else if (preset === "top") {
    position = new THREE.Vector3(center.x, center.y + dist * 1.15, center.z + dist * 0.05);
  } else {
    // 3/4 view (default / reset)
    position = new THREE.Vector3(
      center.x + dist * 0.7,
      center.y + dist * 0.38,
      center.z + dist * 0.82,
    );
  }

  return { position, target: center.clone(), near, far, minDistance, maxDistance };
}

function applyPose(
  camera: THREE.PerspectiveCamera,
  controls: OrbitControlsImpl | null | undefined,
  pose: CameraPose,
) {
  camera.near = pose.near;
  camera.far = pose.far;
  camera.position.copy(pose.position);
  camera.updateProjectionMatrix();
  if (controls) {
    controls.target.copy(pose.target);
    controls.minDistance = pose.minDistance;
    controls.maxDistance = pose.maxDistance;
    controls.update();
  }
}

function DemandInvalidator({ autoRotate }: { autoRotate: boolean }) {
  const invalidate = useThree((s) => s.invalidate);
  useFrame(() => {
    if (autoRotate) invalidate();
  });
  return null;
}

function CameraFitController({
  root,
  controlsRef,
  resetRef,
  cameraPresetRef,
  onPoseApplied,
}: {
  root: THREE.Object3D | null;
  controlsRef: React.MutableRefObject<OrbitControlsImpl | null>;
  resetRef: React.MutableRefObject<(() => void) | null>;
  cameraPresetRef: React.MutableRefObject<CameraPresetId>;
  onPoseApplied?: () => void;
}) {
  const camera = useThree((s) => s.camera);
  const invalidate = useThree((s) => s.invalidate);
  const poseRef = useRef<CameraPose | null>(null);

  const fit = useCallback(
    (preset: CameraPresetId = "three_quarter") => {
      if (!root) return;
      const perspective = camera as THREE.PerspectiveCamera;
      if (!perspective.isPerspectiveCamera) return;
      root.updateWorldMatrix(true, true);
      const pose = computeFitPose(root, perspective, preset === "reset" ? "three_quarter" : preset);
      if (!pose) return;
      poseRef.current = pose;
      applyPose(perspective, controlsRef.current, pose);
      invalidate();
      onPoseApplied?.();
    },
    [root, camera, controlsRef, invalidate, onPoseApplied],
  );

  const reset = useCallback(() => {
    cameraPresetRef.current = "reset";
    const pose = poseRef.current;
    if (!pose) {
      fit("three_quarter");
      return;
    }
    applyPose(camera as THREE.PerspectiveCamera, controlsRef.current, pose);
    invalidate();
  }, [camera, controlsRef, fit, invalidate, cameraPresetRef]);

  const applyPreset = useCallback(
    (preset: CameraPresetId) => {
      cameraPresetRef.current = preset;
      if (preset === "reset") {
        reset();
        return;
      }
      fit(preset);
    },
    [fit, reset, cameraPresetRef],
  );

  useLayoutEffect(() => {
    const id = requestAnimationFrame(() => fit(cameraPresetRef.current));
    return () => cancelAnimationFrame(id);
  }, [fit, cameraPresetRef]);

  useEffect(() => {
    resetRef.current = () => applyPreset("reset");
    (resetRef as React.MutableRefObject<((preset?: CameraPresetId) => void) | null>).current =
      ((preset?: CameraPresetId) => {
        if (!preset || preset === "reset") applyPreset("reset");
        else applyPreset(preset);
      }) as () => void;
    // Expose preset applier via a custom property for the toolbar.
    (resetRef as unknown as { applyCameraPreset?: (p: CameraPresetId) => void }).applyCameraPreset =
      applyPreset;
    return () => {
      resetRef.current = null;
      delete (resetRef as unknown as { applyCameraPreset?: unknown }).applyCameraPreset;
    };
  }, [applyPreset, resetRef]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "r" || e.key === "R") {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA") return;
        e.preventDefault();
        reset();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [reset]);

  return null;
}

function ProductModel({
  url,
  slots,
  swatches,
  controlsRef,
  resetRef,
  cameraPresetRef,
  studioPbr,
  onReady,
}: {
  url: string;
  slots: ViewerMaterialSlot[];
  swatches: ViewerSwatchSelection;
  controlsRef: React.MutableRefObject<OrbitControlsImpl | null>;
  resetRef: React.MutableRefObject<(() => void) | null>;
  cameraPresetRef: React.MutableRefObject<CameraPresetId>;
  studioPbr: boolean;
  onReady?: () => void;
}) {
  const gltf = useGLTF(url, true, true);
  const wrapperRef = useRef<THREE.Group>(null);
  const [framedRoot, setFramedRoot] = useState<THREE.Object3D | null>(null);
  const invalidate = useThree((s) => s.invalidate);
  const textureCacheRef = useRef<Partial<Record<HubMaterialSlotKey, LoadedSlotMaps>>>({});

  // Floor-pivot normalize: keep mesh bottom at y = 0 for ContactShadows grounding.
  useLayoutEffect(() => {
    const scene = gltf.scene;
    scene.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(scene);
    if (!box.isEmpty()) {
      scene.position.y += floorPivotOffsetY(box.min.y);
      scene.updateWorldMatrix(true, true);
    }
  }, [gltf.scene]);

  useEffect(() => {
    let cancelled = false;
    const keys: HubMaterialSlotKey[] = [
      "frame_finish",
      "cushion_fabric",
      "table_top",
      "accent_accents",
    ];
    (async () => {
      const next: Partial<Record<HubMaterialSlotKey, LoadedSlotMaps>> = {};
      await Promise.all(
        keys.map(async (key) => {
          const bundle = await loadSlotMapBundle(mapsForSlot(key, swatches));
          next[key] = bundle;
        }),
      );
      if (cancelled) {
        for (const b of Object.values(next)) {
          disposeTexture(b?.map);
          disposeTexture(b?.normalMap);
          disposeTexture(b?.roughnessMap);
        }
        return;
      }
      for (const b of Object.values(textureCacheRef.current)) {
        disposeTexture(b?.map);
        disposeTexture(b?.normalMap);
        disposeTexture(b?.roughnessMap);
      }
      textureCacheRef.current = next;
      applySlotMaterials(gltf.scene, slots, swatches, {
        studioPbr,
        textureBundles: next,
      });
      invalidate();
      onReady?.();
    })();
    return () => {
      cancelled = true;
    };
  }, [gltf.scene, slots, swatches, studioPbr, invalidate, onReady]);

  useEffect(() => {
    return () => {
      useGLTF.clear(url);
      for (const b of Object.values(textureCacheRef.current)) {
        disposeTexture(b?.map);
        disposeTexture(b?.normalMap);
        disposeTexture(b?.roughnessMap);
      }
      textureCacheRef.current = {};
    };
  }, [url]);

  useLayoutEffect(() => {
    const id = requestAnimationFrame(() => {
      setFramedRoot(wrapperRef.current);
      invalidate();
    });
    return () => cancelAnimationFrame(id);
  }, [gltf.scene, invalidate]);

  return (
    <group ref={wrapperRef}>
      {/* disableY keeps floor-pivot (y=0) intact while centering XZ */}
      <Center disableY>
        <primitive object={gltf.scene} />
      </Center>
      <CameraFitController
        root={framedRoot}
        controlsRef={controlsRef}
        resetRef={resetRef}
        cameraPresetRef={cameraPresetRef}
        onPoseApplied={onReady}
      />
    </group>
  );
}

function StudioEnvironment({
  lighting,
  envRotation,
}: {
  lighting: (typeof LIGHTING_PRESETS)[LightingPresetId];
  envRotation: number;
}) {
  // Keep literal `Environment preset="park"` for Outdoor Patio (storefront source guard).
  if (lighting.hdri === "park") {
    return (
      <Environment
        preset="park"
        background={false}
        environmentIntensity={lighting.envIntensity}
        environmentRotation={[0, envRotation, 0]}
      />
    );
  }
  if (lighting.hdri === "apartment") {
    return (
      <Environment
        preset="apartment"
        background={false}
        environmentIntensity={lighting.envIntensity}
        environmentRotation={[0, envRotation, 0]}
      />
    );
  }
  return (
    <Environment
      preset="dawn"
      background={false}
      environmentIntensity={lighting.envIntensity}
      environmentRotation={[0, envRotation, 0]}
    />
  );
}

function buildArHref(opts: {
  glbUrl: string;
  usdzUrl?: string | null;
}): { href: string; label: string } | null {
  if (typeof navigator === "undefined") return null;
  const ua = navigator.userAgent || "";
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);
  if (isIOS && opts.usdzUrl) {
    return { href: opts.usdzUrl, label: "View in AR (Quick Look)" };
  }
  if (isAndroid && opts.glbUrl) {
    const intent = `intent://arvr.google.com/scene-viewer/1.0?file=${encodeURIComponent(
      opts.glbUrl,
    )}&mode=ar_preferred#Intent;scheme=https;package=com.google.ar.core;action=android.intent.action.VIEW;S.browser_fallback_url=${encodeURIComponent(
      opts.glbUrl,
    )};end;`;
    return { href: intent, label: "View in AR (Scene Viewer)" };
  }
  if (opts.usdzUrl) {
    return { href: opts.usdzUrl, label: "Download AR model (.USDZ)" };
  }
  return { href: opts.glbUrl, label: "Open 3D model (.GLB)" };
}

export default function PhotorealisticProductViewer({
  glbUrl,
  usdzUrl,
  posterUrl,
  materialSlots = [],
  swatches = {},
  className,
  autoRotate = true,
  studioControlsEnabled = false,
}: Props) {
  const [contextLost, setContextLost] = useState(false);
  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const resetRef = useRef<(() => void) | null>(null);
  const cameraPresetRef = useRef<CameraPresetId>("three_quarter");
  const [lightingId, setLightingId] = useState<LightingPresetId>("outdoor_patio");
  const [exposure, setExposure] = useState(LIGHTING_PRESETS.outdoor_patio.exposure);
  const [envRotation, setEnvRotation] = useState(0);
  const [studioPbr, setStudioPbr] = useState(true);
  const lighting = LIGHTING_PRESETS[lightingId];
  const ar = useMemo(
    () => buildArHref({ glbUrl, usdzUrl }),
    [glbUrl, usdzUrl],
  );
  void posterUrl;

  const applyCameraPreset = useCallback((preset: CameraPresetId) => {
    const fn = (resetRef as unknown as { applyCameraPreset?: (p: CameraPresetId) => void })
      .applyCameraPreset;
    if (fn) fn(preset);
    else resetRef.current?.();
  }, []);

  useEffect(() => {
    setExposure(LIGHTING_PRESETS[lightingId].exposure);
  }, [lightingId]);

  if (contextLost) {
    return (
      <div
        className={`flex h-full min-h-[320px] flex-col items-center justify-center gap-2 bg-stone-100 text-sm text-stone-600 ${className ?? ""}`}
      >
        <p>3D graphics context was paused</p>
        <button
          type="button"
          className="text-amber-700 underline"
          onClick={() => setContextLost(false)}
        >
          Try again
        </button>
      </div>
    );
  }

  return (
    <div
      className={`relative h-full min-h-[360px] w-full overflow-hidden bg-gradient-to-b from-sky-100/80 via-stone-100 to-stone-200 ${className ?? ""}`}
      data-testid="photorealistic-product-viewer"
      data-studio-pbr={studioPbr ? "1" : "0"}
      data-lighting={lightingId}
    >
      <Canvas
        frameloop="demand"
        dpr={[1, 1.75]}
        gl={{
          antialias: true,
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: exposure,
          powerPreference: "high-performance",
        }}
        camera={{ position: [2.4, 1.6, 2.8], fov: 40, near: 0.01, far: 200 }}
        onCreated={({ gl }) => {
          gl.toneMappingExposure = exposure;
          gl.domElement.addEventListener(
            "webglcontextlost",
            (e) => {
              e.preventDefault();
              setContextLost(true);
            },
            false,
          );
        }}
      >
        <color attach="background" args={[lighting.bg]} />
        <ambientLight intensity={lighting.ambient} />
        <directionalLight
          position={lighting.key.position}
          intensity={lighting.key.intensity}
          castShadow
          shadow-mapSize-width={1024}
          shadow-mapSize-height={1024}
        />
        <directionalLight
          position={lighting.fill.position}
          intensity={lighting.fill.intensity}
        />
        <Suspense fallback={null}>
          <StudioEnvironment lighting={lighting} envRotation={envRotation} />
          <ProductModel
            key={glbUrl}
            url={glbUrl}
            slots={materialSlots}
            swatches={swatches}
            controlsRef={controlsRef}
            resetRef={resetRef}
            cameraPresetRef={cameraPresetRef}
            studioPbr={studioPbr}
          />
          <ContactShadows
            position={[0, 0, 0]}
            opacity={0.45}
            scale={16}
            blur={2.4}
            far={8}
          />
        </Suspense>
        <DemandInvalidator autoRotate={autoRotate} />
        <ExposureSync exposure={exposure} />
        <OrbitControlsInvalidateBridge controlsRef={controlsRef} />
        <OrbitControls
          ref={controlsRef}
          makeDefault
          enablePan={false}
          minDistance={0.5}
          maxDistance={40}
          zoomSpeed={0.72}
          maxPolarAngle={Math.PI * 0.495}
          autoRotate={autoRotate}
          autoRotateSpeed={0.55}
          target={[0, 0, 0]}
        />
      </Canvas>

      <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap items-center gap-2">
        <span className="rounded bg-black/45 px-2 py-1 text-[10px] text-white/90 backdrop-blur-sm">
          Drag to orbit · Scroll to zoom · R reset
        </span>
        <button
          type="button"
          data-testid="viewer-camera-reset"
          className="pointer-events-auto rounded bg-slate-900/85 px-2.5 py-1 text-[10px] font-semibold text-white shadow backdrop-blur hover:bg-slate-800"
          onClick={() => applyCameraPreset("reset")}
          title="Reset camera framing (R)"
        >
          Reset view [R]
        </button>
      </div>

      {studioControlsEnabled ? (
        <div
          className="pointer-events-auto absolute left-3 right-3 top-3 z-10 flex flex-wrap items-center gap-2 rounded-lg border border-stone-200/80 bg-white/90 p-2 text-[10px] shadow-md backdrop-blur"
          data-testid="viewer-studio-controls"
        >
          <label className="flex items-center gap-1 font-semibold text-stone-700">
            Lighting
            <select
              className="rounded border border-stone-300 bg-white px-1.5 py-0.5"
              value={lightingId}
              data-testid="viewer-lighting-preset"
              onChange={(e) => setLightingId(e.target.value as LightingPresetId)}
            >
              {(Object.keys(LIGHTING_PRESETS) as LightingPresetId[]).map((id) => (
                <option key={id} value={id}>
                  {LIGHTING_PRESETS[id].label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1 text-stone-600">
            Exposure
            <input
              type="range"
              min={0.6}
              max={1.6}
              step={0.05}
              value={exposure}
              data-testid="viewer-exposure"
              onChange={(e) => setExposure(Number(e.target.value))}
            />
          </label>
          <label className="flex items-center gap-1 text-stone-600">
            Env rot
            <input
              type="range"
              min={0}
              max={Math.PI * 2}
              step={0.05}
              value={envRotation}
              data-testid="viewer-env-rotation"
              onChange={(e) => setEnvRotation(Number(e.target.value))}
            />
          </label>
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                ["three_quarter", "3/4 View"],
                ["front", "Front"],
                ["top", "Top"],
                ["reset", "Reset [R]"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                data-testid={`viewer-camera-${id}`}
                className="rounded border border-stone-300 bg-stone-50 px-2 py-0.5 font-semibold text-stone-700 hover:bg-stone-100"
                onClick={() => applyCameraPreset(id)}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="ml-auto flex items-center gap-1.5 font-semibold text-stone-700">
            <input
              type="checkbox"
              checked={studioPbr}
              data-testid="viewer-raw-vs-studio"
              onChange={(e) => setStudioPbr(e.target.checked)}
            />
            Raw vs. Studio PBR
          </label>
        </div>
      ) : null}

      {ar ? (
        <a
          href={ar.href}
          rel="ar"
          className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 rounded-lg bg-slate-900/90 px-3 py-1.5 text-xs font-semibold text-white shadow-lg backdrop-blur hover:bg-slate-800"
          data-testid="viewer-ar-launch"
        >
          {usdzUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={usdzUrl} alt="" className="hidden" />
          ) : null}
          {ar.label}
        </a>
      ) : null}
    </div>
  );
}

function ExposureSync({ exposure }: { exposure: number }) {
  const gl = useThree((s) => s.gl);
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    gl.toneMappingExposure = exposure;
    invalidate();
  }, [gl, exposure, invalidate]);
  return null;
}

/** Invalidate the demand frameloop whenever orbit controls change. */
function OrbitControlsInvalidateBridge({
  controlsRef,
}: {
  controlsRef: React.MutableRefObject<OrbitControlsImpl | null>;
}) {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    const controls = controlsRef.current;
    if (!controls) return;
    const onChange = () => invalidate();
    controls.addEventListener("change", onChange);
    return () => controls.removeEventListener("change", onChange);
  }, [controlsRef, invalidate]);
  return null;
}
