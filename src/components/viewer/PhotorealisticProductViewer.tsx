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
import { Canvas, useThree } from "@react-three/fiber";
import {
  ContactShadows,
  Environment,
  OrbitControls,
  useGLTF,
  Center,
} from "@react-three/drei";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import * as THREE from "three";

export type ViewerSwatchSelection = {
  /** Frame Powder Coat — hex or css color */
  framePowderCoat?: string | null;
  /** Cushion Fabric — hex tint or texture URL */
  cushionFabric?: string | null;
  cushionFabricMap?: string | null;
  /** Tabletop Stone (Dekton) */
  tabletopStone?: string | null;
  tabletopStoneMap?: string | null;
  /** Accent / Welt */
  accentWelt?: string | null;
};

export type ViewerMaterialSlot = {
  slot: string;
  label: string;
  mesh_name: string | null;
};

type Props = {
  glbUrl: string;
  usdzUrl?: string | null;
  posterUrl?: string | null;
  materialSlots?: ViewerMaterialSlot[];
  swatches?: ViewerSwatchSelection;
  className?: string;
  autoRotate?: boolean;
};

type CameraPose = {
  position: THREE.Vector3;
  target: THREE.Vector3;
  near: number;
  far: number;
  minDistance: number;
  maxDistance: number;
};

const SLOT_PBR: Record<
  string,
  {
    metalness: number;
    roughness: number;
    envMapIntensity: number;
    clearcoat?: number;
    clearcoatRoughness?: number;
  }
> = {
  frame_finish: {
    metalness: 0.55,
    roughness: 0.38,
    envMapIntensity: 1.1,
  },
  cushion_fabric: {
    metalness: 0.0,
    roughness: 0.82,
    envMapIntensity: 0.35,
  },
  table_top: {
    metalness: 0.08,
    roughness: 0.28,
    envMapIntensity: 1.25,
    clearcoat: 0.55,
    clearcoatRoughness: 0.2,
  },
  accent_accents: {
    metalness: 0.02,
    roughness: 0.72,
    envMapIntensity: 0.45,
  },
};

function applySlotMaterials(
  root: THREE.Object3D,
  slots: ViewerMaterialSlot[],
  swatches: ViewerSwatchSelection,
) {
  const nameToSlot = new Map<string, string>();
  for (const s of slots) {
    if (s.mesh_name) nameToSlot.set(s.mesh_name.toLowerCase(), s.slot);
  }

  const colorForSlot = (slot: string): string | null => {
    if (slot === "frame_finish") return swatches.framePowderCoat ?? null;
    if (slot === "cushion_fabric") return swatches.cushionFabric ?? null;
    if (slot === "table_top") return swatches.tabletopStone ?? null;
    if (slot === "accent_accents") return swatches.accentWelt ?? null;
    return null;
  };

  root.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    const candidates = [mesh.name, (mesh.material as THREE.Material)?.name].filter(
      Boolean,
    ) as string[];
    let slotKey: string | null = null;
    for (const c of candidates) {
      const hit = nameToSlot.get(c.toLowerCase());
      if (hit) {
        slotKey = hit;
        break;
      }
    }
    if (!slotKey) {
      // Heuristic fallback when mesh_name bindings are sparse.
      const joined = candidates.join(" ").toLowerCase();
      if (/frame|powder|metal|alu/.test(joined)) slotKey = "frame_finish";
      else if (/cushion|fabric|seat|sunbrella/.test(joined)) slotKey = "cushion_fabric";
      else if (/dekton|stone|table/.test(joined)) slotKey = "table_top";
      else if (/accent|welt|pillow|piping/.test(joined)) slotKey = "accent_accents";
    }
    if (!slotKey) return;
    const pbr = SLOT_PBR[slotKey];
    if (!pbr) return;

    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (!mat || !(mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) continue;
      const std = mat as THREE.MeshStandardMaterial;
      std.metalness = pbr.metalness;
      std.roughness = pbr.roughness;
      std.envMapIntensity = pbr.envMapIntensity;
      if ("clearcoat" in std && pbr.clearcoat !== undefined) {
        (std as THREE.MeshPhysicalMaterial).clearcoat = pbr.clearcoat;
        (std as THREE.MeshPhysicalMaterial).clearcoatRoughness =
          pbr.clearcoatRoughness ?? 0.25;
      }
      // Fabric weave: bump roughness slightly + keep map if present for weave detail.
      if (slotKey === "cushion_fabric" || slotKey === "accent_accents") {
        std.roughness = Math.min(1, std.roughness + 0.08);
        if (std.normalMap) std.normalScale = new THREE.Vector2(0.65, 0.65);
      }
      // TGIC powder coat: slightly matte-metallic response.
      if (slotKey === "frame_finish") {
        std.roughness = Math.max(0.28, Math.min(0.55, std.roughness));
      }
      const tint = colorForSlot(slotKey);
      if (tint) {
        try {
          std.color = new THREE.Color(tint);
        } catch {
          /* ignore invalid css color */
        }
      }
      std.needsUpdate = true;
    }
  });
}

/** Compute a full-product framing pose from world-space bounds (meters). */
function computeFitPose(
  root: THREE.Object3D,
  camera: THREE.PerspectiveCamera,
): CameraPose | null {
  const box = new THREE.Box3().setFromObject(root);
  if (box.isEmpty()) return null;

  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z, 0.08);
  const fov = (camera.fov * Math.PI) / 180;
  // Fit the longest axis with padding so walls/planes are not clipped at rest.
  const fitDist = (maxDim * 0.72) / Math.tan(fov / 2);
  const dist = Math.max(fitDist * 1.65, maxDim * 1.8);

  const near = Math.max(maxDim / 250, 0.001);
  const far = Math.max(maxDim * 80, dist * 12, 80);
  // Keep zoom from diving into cushions / back planes; still allow close inspection.
  const minDistance = Math.max(maxDim * 0.95, 0.35);
  const maxDistance = Math.max(maxDim * 14, dist * 2.4);

  const position = new THREE.Vector3(
    center.x + dist * 0.7,
    center.y + dist * 0.38,
    center.z + dist * 0.82,
  );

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

function CameraFitController({
  root,
  controlsRef,
  resetRef,
}: {
  root: THREE.Object3D | null;
  controlsRef: React.MutableRefObject<OrbitControlsImpl | null>;
  resetRef: React.MutableRefObject<(() => void) | null>;
}) {
  const camera = useThree((s) => s.camera);
  const poseRef = useRef<CameraPose | null>(null);

  const fit = useCallback(() => {
    if (!root) return;
    const perspective = camera as THREE.PerspectiveCamera;
    if (!perspective.isPerspectiveCamera) return;
    // Wait a frame so <Center> has applied its offset.
    root.updateWorldMatrix(true, true);
    const pose = computeFitPose(root, perspective);
    if (!pose) return;
    poseRef.current = pose;
    applyPose(perspective, controlsRef.current, pose);
  }, [root, camera, controlsRef]);

  const reset = useCallback(() => {
    const pose = poseRef.current;
    if (!pose) {
      fit();
      return;
    }
    applyPose(camera as THREE.PerspectiveCamera, controlsRef.current, pose);
  }, [camera, controlsRef, fit]);

  useLayoutEffect(() => {
    const id = requestAnimationFrame(() => fit());
    return () => cancelAnimationFrame(id);
  }, [fit]);

  useEffect(() => {
    resetRef.current = reset;
    return () => {
      resetRef.current = null;
    };
  }, [reset, resetRef]);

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
}: {
  url: string;
  slots: ViewerMaterialSlot[];
  swatches: ViewerSwatchSelection;
  controlsRef: React.MutableRefObject<OrbitControlsImpl | null>;
  resetRef: React.MutableRefObject<(() => void) | null>;
}) {
  const gltf = useGLTF(url, true, true);
  const wrapperRef = useRef<THREE.Group>(null);
  const [framedRoot, setFramedRoot] = useState<THREE.Object3D | null>(null);

  useEffect(() => {
    applySlotMaterials(gltf.scene, slots, swatches);
  }, [gltf.scene, slots, swatches]);

  useEffect(() => {
    return () => {
      useGLTF.clear(url);
    };
  }, [url]);

  useLayoutEffect(() => {
    // After Center mounts, the wrapper holds the world-space framed product.
    const id = requestAnimationFrame(() => {
      setFramedRoot(wrapperRef.current);
    });
    return () => cancelAnimationFrame(id);
  }, [gltf.scene]);

  return (
    <group ref={wrapperRef}>
      <Center>
        <primitive object={gltf.scene} />
      </Center>
      <CameraFitController
        root={framedRoot}
        controlsRef={controlsRef}
        resetRef={resetRef}
      />
    </group>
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
}: Props) {
  const [contextLost, setContextLost] = useState(false);
  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const resetRef = useRef<(() => void) | null>(null);
  const ar = useMemo(
    () => buildArHref({ glbUrl, usdzUrl }),
    [glbUrl, usdzUrl],
  );
  void posterUrl;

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
    >
      <Canvas
        dpr={[1, 1.75]}
        gl={{
          antialias: true,
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1.05,
          powerPreference: "high-performance",
        }}
        camera={{ position: [2.4, 1.6, 2.8], fov: 40, near: 0.01, far: 200 }}
        onCreated={({ gl }) => {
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
        <color attach="background" args={["#e8eef2"]} />
        <ambientLight intensity={0.25} />
        <directionalLight
          position={[4, 8, 2]}
          intensity={0.55}
          castShadow
          shadow-mapSize-width={1024}
          shadow-mapSize-height={1024}
        />
        <Suspense fallback={null}>
          {/* Studio / outdoor HDRI environment for PBR reflections */}
          <Environment preset="park" background={false} environmentIntensity={0.85} />
          <ProductModel
            url={glbUrl}
            slots={materialSlots}
            swatches={swatches}
            controlsRef={controlsRef}
            resetRef={resetRef}
          />
          <ContactShadows
            position={[0, -0.001, 0]}
            opacity={0.45}
            scale={16}
            blur={2.4}
            far={8}
          />
        </Suspense>
        <OrbitControls
          ref={controlsRef}
          makeDefault
          enablePan={false}
          // Defaults replaced by CameraFitController after mesh bounds resolve.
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
          onClick={() => resetRef.current?.()}
          title="Reset camera framing (R)"
        >
          Reset view [R]
        </button>
      </div>

      {ar ? (
        <a
          href={ar.href}
          rel="ar"
          // iOS Quick Look: rel="ar" + .usdz; Android uses Scene Viewer intent.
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
