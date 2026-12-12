/**
 * PR #46 — @ccpatio/viewer-3d engine contracts + candidate routing helpers.
 */
import { describe, expect, it } from "vitest";
import {
  IDLE_TAA_DESKTOP_FRAMES,
  IDLE_TAA_MOBILE_FRAMES,
  NEUTRAL_EXPOSURE,
  PILLOW_AO_TWEEN_MS,
  VRAM_IOS_CEILING_MB,
} from "@ccpatio/viewer-3d";
import { AlbedoLRUCache } from "@/lib/viewer-3d/VRAMCache";
import * as THREE from "three";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("PR #46 — Cylindo-class engine constants", () => {
  it("locks NeutralToneMapping exposure, idle TAA, VRAM ceiling, pillow AO tween", () => {
    expect(NEUTRAL_EXPOSURE).toBe(1.06);
    expect(THREE.NeutralToneMapping).toBeDefined();
    expect(IDLE_TAA_DESKTOP_FRAMES).toBe(16);
    expect(IDLE_TAA_MOBILE_FRAMES).toBe(8);
    expect(PILLOW_AO_TWEEN_MS).toBe(180);
    expect(VRAM_IOS_CEILING_MB).toBe(48.2);
  });

  it("AlbedoLRUCache retains shared sources and tracks gpuTexturesLive", () => {
    const cache = new AlbedoLRUCache();
    const t1 = new THREE.Texture();
    const t2 = new THREE.Texture();
    cache.retain("a", t1, 1024 * 1024);
    cache.retain("b", t2, 1024 * 1024);
    expect(cache.gpuTexturesLive).toBe(2);
    cache.activeSlots.add("Cushion");
    cache.activeSlots.add("Pillows");
    expect(cache.activeSlots.has("Cushion")).toBe(true);
    cache.release("a");
    expect(cache.gpuTexturesLive).toBeGreaterThanOrEqual(1);
  });
});

describe("PR #46 — Hub candidate route wiring is present", () => {
  it("viewer page supports ?version=v2_candidate / ?candidate=1", () => {
    const src = readFileSync(
      join(process.cwd(), "src/app/viewer/3d/[sku]/page.tsx"),
      "utf8",
    );
    expect(src).toMatch(/v2_candidate/);
    expect(src).toMatch(/CCPatioViewerHostLazy/);
    expect(src).toMatch(/v2_candidate_glb_url/);
  });

  it("API route returns candidate payload without mutating live engine", () => {
    const src = readFileSync(
      join(process.cwd(), "src/app/api/viewer/3d/[sku]/route.ts"),
      "utf8",
    );
    expect(src).toMatch(/hub_glb_v2_candidate/);
    expect(src).toMatch(/v2_candidate_ao_ktx2_url/);
    expect(src).not.toMatch(/woocommerce/i);
  });
});

describe("PR #46 — package export surface", () => {
  it("exports CCPatioViewer + LightingRig + ARExporter from @ccpatio/viewer-3d", async () => {
    const mod = await import("@ccpatio/viewer-3d");
    expect(mod.CCPatioViewer).toBeTypeOf("function");
    expect(mod.LightingRig).toBeTypeOf("function");
    expect(mod.ARExporter).toBeTypeOf("function");
    expect(mod.IdleTAAController).toBeTypeOf("function");
    expect(mod.MaterialController).toBeTypeOf("function");
  });
});
