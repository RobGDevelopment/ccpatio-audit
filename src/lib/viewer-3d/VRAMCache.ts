/**
 * PR #46 — reference-counted albedo LRU + substrate singleton clone wrappers.
 * texture.source is shared (0 MB extra); repeat/uvTransform stay per-slot.
 */
import * as THREE from "three";
import type { SlotName } from "./types";
import { VRAM_IOS_CEILING_MB } from "./types";

type CacheEntry = {
  texture: THREE.Texture;
  refCount: number;
  lastUsed: number;
  bytesEst: number;
  url: string;
};

const MAX_ALBEDO_SLOTS = 6;

export class SubstrateCache {
  private readonly base = new Map<string, THREE.Texture>();

  setBase(id: string, tex: THREE.Texture): void {
    this.base.set(id, tex);
  }

  /** Lightweight clone sharing .source / image — isolated repeat matrix. */
  cloneForSlot(id: string): THREE.Texture | null {
    const src = this.base.get(id);
    if (!src) return null;
    const c = src.clone();
    c.needsUpdate = true;
    return c;
  }
}

export class AlbedoLRUCache {
  private readonly entries = new Map<string, CacheEntry>();
  readonly activeSlots = new Set<SlotName>();
  private readonly abortBySlot = new Map<SlotName, AbortController>();
  private readonly swapSeq = new Map<SlotName, number>();
  private liveBytes = 0;

  get gpuTexturesLive(): number {
    return this.entries.size;
  }

  get vramMb(): number {
    return this.liveBytes / (1024 * 1024);
  }

  beginSwap(slot: SlotName): { seq: number; signal: AbortSignal } {
    const prev = this.abortBySlot.get(slot);
    prev?.abort();
    const ac = new AbortController();
    this.abortBySlot.set(slot, ac);
    const seq = (this.swapSeq.get(slot) ?? 0) + 1;
    this.swapSeq.set(slot, seq);
    this.activeSlots.add(slot);
    return { seq, signal: ac.signal };
  }

  isCurrent(slot: SlotName, seq: number): boolean {
    return this.swapSeq.get(slot) === seq;
  }

  retain(url: string, texture: THREE.Texture, bytesEst: number): THREE.Texture {
    const existing = this.entries.get(url);
    if (existing) {
      existing.refCount += 1;
      existing.lastUsed = Date.now();
      return existing.texture;
    }
    this.entries.set(url, {
      texture,
      refCount: 1,
      lastUsed: Date.now(),
      bytesEst,
      url,
    });
    this.liveBytes += bytesEst;
    this.evictIfNeeded();
    return texture;
  }

  release(url: string): void {
    const e = this.entries.get(url);
    if (!e) return;
    e.refCount = Math.max(0, e.refCount - 1);
    this.evictIfNeeded();
  }

  private evictIfNeeded(): void {
    while (
      this.entries.size > MAX_ALBEDO_SLOTS ||
      this.vramMb > VRAM_IOS_CEILING_MB
    ) {
      let victim: CacheEntry | null = null;
      for (const e of this.entries.values()) {
        if (e.refCount > 0) continue;
        // Never dispose textures still bound to active shared slots (Cushion+Pillows)
        if (victim == null || e.lastUsed < victim.lastUsed) victim = e;
      }
      if (!victim) break;
      victim.texture.dispose();
      this.liveBytes -= victim.bytesEst;
      this.entries.delete(victim.url);
    }
  }
}

export const sharedSubstrateCache = new SubstrateCache();
