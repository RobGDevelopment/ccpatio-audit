"use client";

import { Canvas } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { useEffect, useMemo, useState } from "react";
import * as THREE from "three";
import {
  DEFAULT_ON_PRODUCT_LIGHTING,
  ON_PRODUCT_LIGHTING_PRESETS,
  onProductLightingConfig,
  onProductMaterialLabel,
  resolveOnProductMaterialClass,
  type OnProductLightingPreset,
  type OnProductMaterialClass,
} from "@/lib/swatch-on-product-preview";
import { swatchTuneCssFilter, type SwatchTuneAdjustments } from "@/lib/swatch-visual-tune";

export type SwatchOnProductPreviewProps = {
  imageUrl: string | null;
  tune: SwatchTuneAdjustments;
  finishCategory?: string | null;
  sku?: string | null;
  displayName?: string | null;
  lightingPreset?: OnProductLightingPreset;
  onLightingPresetChange?: (preset: OnProductLightingPreset) => void;
  disabled?: boolean;
};

/**
 * Inspection-only tuned canvas (never the bake/export File).
 * Uses CSS canvas filter so slider drags update the 3D wrap live.
 */
async function buildTunedPreviewCanvas(
  imageUrl: string,
  tune: SwatchTuneAdjustments,
  maxSide = 768,
): Promise<HTMLCanvasElement> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("on-product preview decode failed"));
    if (!imageUrl.startsWith("blob:") && !imageUrl.startsWith("data:")) {
      el.crossOrigin = "anonymous";
    }
    el.src = imageUrl;
  });
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
  const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2d context unavailable");
  ctx.filter = swatchTuneCssFilter(tune);
  ctx.drawImage(img, 0, 0, w, h);
  return canvas;
}

function useCanvasTexture(canvas: HTMLCanvasElement | null): THREE.CanvasTexture | null {
  const texture = useMemo(() => {
    if (!canvas) return null;
    const t = new THREE.CanvasTexture(canvas);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    t.needsUpdate = true;
    return t;
  }, [canvas]);

  useEffect(() => {
    return () => {
      texture?.dispose();
    };
  }, [texture]);

  useEffect(() => {
    if (texture && canvas) {
      texture.image = canvas;
      texture.needsUpdate = true;
    }
  }, [texture, canvas]);

  return texture;
}

function FabricCushion({ map }: { map: THREE.Texture }) {
  return (
    <group>
      <mesh castShadow receiveShadow position={[0, 0.08, 0]}>
        <boxGeometry args={[1.55, 0.22, 0.95]} />
        <meshStandardMaterial map={map} roughness={0.82} metalness={0.02} />
      </mesh>
      <mesh castShadow receiveShadow position={[0, 0.28, -0.28]} rotation={[0.35, 0, 0]}>
        <boxGeometry args={[1.55, 0.28, 0.42]} />
        <meshStandardMaterial map={map} roughness={0.82} metalness={0.02} />
      </mesh>
      <mesh castShadow receiveShadow position={[0, 0.22, 0.12]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.14, 0.14, 1.4, 24]} />
        <meshStandardMaterial map={map} roughness={0.8} metalness={0.02} />
      </mesh>
    </group>
  );
}

function PowderFrame({ map }: { map: THREE.Texture }) {
  return (
    <group rotation={[0.2, 0.6, 0]}>
      <mesh castShadow receiveShadow position={[-0.55, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.07, 0.07, 1.5, 32]} />
        <meshStandardMaterial map={map} roughness={0.38} metalness={0.72} envMapIntensity={1.1} />
      </mesh>
      <mesh castShadow receiveShadow position={[0.55, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.07, 0.07, 1.5, 32]} />
        <meshStandardMaterial map={map} roughness={0.38} metalness={0.72} envMapIntensity={1.1} />
      </mesh>
      <mesh castShadow receiveShadow position={[0, 0.35, 0]}>
        <boxGeometry args={[1.25, 0.08, 0.08]} />
        <meshStandardMaterial map={map} roughness={0.4} metalness={0.7} />
      </mesh>
      <mesh castShadow receiveShadow position={[0, -0.35, 0.2]}>
        <boxGeometry args={[1.2, 0.06, 0.35]} />
        <meshStandardMaterial map={map} roughness={0.42} metalness={0.68} />
      </mesh>
    </group>
  );
}

function StoneSlab({ map }: { map: THREE.Texture }) {
  return (
    <mesh castShadow receiveShadow rotation={[-0.35, 0.4, 0]}>
      <boxGeometry args={[1.7, 0.08, 1.05]} />
      <meshStandardMaterial map={map} roughness={0.55} metalness={0.08} envMapIntensity={0.65} />
    </mesh>
  );
}

function PreviewMesh({
  materialClass,
  map,
}: {
  materialClass: OnProductMaterialClass;
  map: THREE.Texture;
}) {
  if (materialClass === "powder") return <PowderFrame map={map} />;
  if (materialClass === "stone") return <StoneSlab map={map} />;
  return <FabricCushion map={map} />;
}

function SceneContent({
  canvas,
  materialClass,
  lighting,
}: {
  canvas: HTMLCanvasElement;
  materialClass: OnProductMaterialClass;
  lighting: OnProductLightingPreset;
}) {
  const map = useCanvasTexture(canvas);
  const lights = onProductLightingConfig(lighting);
  if (!map) return null;
  return (
    <>
      <color attach="background" args={["#e8edf3"]} />
      <ambientLight intensity={lights.ambient} />
      <directionalLight
        castShadow
        intensity={lights.key}
        color={lights.keyColor}
        position={[2.5, 4.2, 2.2]}
      />
      <directionalLight intensity={lights.fill} color={lights.fillColor} position={[-2.2, 1.5, -1.5]} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.55, 0]} receiveShadow>
        <circleGeometry args={[2.4, 48]} />
        <meshStandardMaterial color="#d5dde8" roughness={0.95} metalness={0} />
      </mesh>
      <PreviewMesh materialClass={materialClass} map={map} />
      <OrbitControls enablePan={false} minDistance={1.4} maxDistance={4.5} target={[0, 0.1, 0]} />
    </>
  );
}

export default function SwatchOnProductPreview({
  imageUrl,
  tune,
  finishCategory = null,
  sku = null,
  displayName = null,
  lightingPreset,
  onLightingPresetChange,
  disabled = false,
}: SwatchOnProductPreviewProps) {
  const [internalLighting, setInternalLighting] = useState<OnProductLightingPreset>(
    DEFAULT_ON_PRODUCT_LIGHTING,
  );
  const lighting = lightingPreset ?? internalLighting;
  const setLighting = (next: OnProductLightingPreset) => {
    onLightingPresetChange?.(next);
    if (lightingPreset == null) setInternalLighting(next);
  };

  const materialClass = useMemo(
    () => resolveOnProductMaterialClass({ finishCategory, sku, displayName }),
    [finishCategory, sku, displayName],
  );

  const [tunedCanvas, setTunedCanvas] = useState<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!imageUrl) {
      setTunedCanvas(null);
      return;
    }
    const handle = window.setTimeout(() => {
      void (async () => {
        try {
          const canvas = await buildTunedPreviewCanvas(imageUrl, tune);
          if (!cancelled) setTunedCanvas(canvas);
        } catch {
          if (!cancelled) setTunedCanvas(null);
        }
      })();
    }, 80);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [imageUrl, tune]);

  return (
    <section
      data-testid="staged-replace-on-product"
      className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-white p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-700">
            On-Product Preview
          </h3>
          <p className="text-[10px] text-slate-500" data-testid="staged-replace-on-product-class">
            {onProductMaterialLabel(materialClass)} · inspection only (not baked into export)
          </p>
        </div>
        <div
          className="inline-flex flex-wrap rounded-md border border-slate-200 bg-slate-50 p-0.5"
          data-testid="staged-replace-lighting-presets"
        >
          {ON_PRODUCT_LIGHTING_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              data-testid={`staged-replace-lighting-${p.id}`}
              disabled={disabled}
              onClick={() => setLighting(p.id)}
              className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                lighting === p.id
                  ? "bg-slate-900 text-white"
                  : "text-slate-700 hover:bg-slate-100"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      <div
        data-testid="staged-replace-on-product-canvas"
        className="relative aspect-[16/10] w-full overflow-hidden rounded-md border border-slate-200 bg-slate-100"
      >
        {!imageUrl || !tunedCanvas ? (
          <div className="flex h-full items-center justify-center text-[11px] text-slate-500">
            Stage a swatch to preview on product
          </div>
        ) : (
          <Canvas
            shadows
            dpr={[1, 1.75]}
            camera={{ position: [1.6, 1.2, 2.1], fov: 42 }}
            gl={{ antialias: true, alpha: false }}
          >
            <SceneContent canvas={tunedCanvas} materialClass={materialClass} lighting={lighting} />
          </Canvas>
        )}
      </div>
      <p className="text-[10px] text-slate-500">
        Drag to orbit. Lighting presets and wrapping never write into the committed swatch file.
      </p>
    </section>
  );
}
