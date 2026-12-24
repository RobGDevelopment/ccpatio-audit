/**
 * Phase 5 browser-only offline queue (ADR-5.3).
 *
 * Uses IndexedDB `ccpatio_upload_outbox_v1` with two object stores:
 *   - `actions`: small ID-only envelopes (< 16 KB, zero customer PII)
 *   - `photos`: at most 3 blobs / 45 MB total
 *
 * Single-flight ordered foreground replay (triggered on `online`, `visibilitychange`, and
 * manual tap — no Service Worker Background Sync, which iOS lacks).
 * Purged whenever `/m/login` renders (covering sign-out and session expiry, AC-5.9).
 *
 * Pure browser/universal module with no server imports or web-storage usage.
 */

export const OFFLINE_DB_NAME = "ccpatio_upload_outbox_v1";
export const OFFLINE_DB_VERSION = 1;
export const OFFLINE_ACTIONS_STORE = "actions";
export const OFFLINE_PHOTOS_STORE = "photos";
export const OFFLINE_ACTION_MAX_BYTES = 16 * 1024;
export const OFFLINE_PHOTO_MAX_COUNT = 3;
export const OFFLINE_PHOTO_MAX_TOTAL_BYTES = 45 * 1024 * 1024;
export const OFFLINE_QUEUE_TTL_MS = 24 * 60 * 60 * 1000;

export type OfflineActionKind = "qc" | "proof" | "status" | "crate";

export interface PendingMobileAction {
  clientKey: string; // UUIDv4 minted at tap time
  wooOrderId: string; // IDs only — never names, addresses or phone numbers
  action: OfflineActionKind;
  payload: Record<string, unknown>;
  createdAtMs: number;
  expiresAtMs: number; // createdAtMs + 24h
  attemptCount: number;
  lastError: string | null;
}

export interface PendingPhotoBlob {
  clientKey: string;
  wooOrderId: string;
  mime: string;
  byteSize: number;
  blob: Blob;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface QueueStorage {
  put(a: PendingMobileAction): Promise<void>;
  list(): Promise<PendingMobileAction[]>;
  remove(clientKey: string): Promise<void>;
  clear(): Promise<void>;
}

export interface PhotoBlobStorage {
  put(p: PendingPhotoBlob): Promise<void>;
  list(): Promise<PendingPhotoBlob[]>;
  remove(clientKey: string): Promise<void>;
  clear(): Promise<void>;
}

export type QueueReplayOutcome =
  | { kind: "done" }
  | { kind: "drop"; error: string }
  | { kind: "retry"; error: string };

export type QueueActionSender = (action: PendingMobileAction) => Promise<QueueReplayOutcome>;

const PII_KEY_RE =
  /^(customerName|name|firstName|lastName|email|customerEmail|phone|customerPhone|mobile|address|street|streetAddress|line1|line2|city|state|zip|postalCode)$/i;

const PROOF_STAGE_SET = new Set([
  "pre_release_qc",
  "dock_staged",
  "delivered_placed",
  "assembly_complete",
]);
const CHANNEL_SET = new Set(["auto", "sms", "email"]);
const WOO_ORDER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Throws if any key in an object looks like customer PII (defense-in-depth for IDB envelopes). */
export function assertNoOfflinePii(value: Record<string, unknown>): void {
  for (const key of Object.keys(value)) {
    if (PII_KEY_RE.test(key)) {
      throw new Error(`Offline queue refuses PII field: ${key}`);
    }
    const nested = value[key];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      assertNoOfflinePii(nested as Record<string, unknown>);
    }
  }
}

/**
 * Strip anything outside the strict ID/code/measurement allow-list for each action so
 * customer names, streets, emails, and phone numbers can never enter IndexedDB.
 */
export function sanitizeOfflinePayload(
  action: OfflineActionKind,
  raw: Record<string, unknown>,
): Record<string, unknown> {
  if (action === "qc") {
    return {
      weldFinishOk: raw.weldFinishOk === true,
      cushionsOk: raw.cushionsOk === true,
      stoneTopOk: raw.stoneTopOk === true,
      hardwareCoversOk: raw.hardwareCoversOk === true,
    };
  }
  if (action === "proof") {
    const stage = typeof raw.proofStage === "string" && PROOF_STAGE_SET.has(raw.proofStage)
      ? raw.proofStage
      : "delivered_placed";
    return {
      proofStage: stage,
    };
  }
  if (action === "status") {
    const channel = typeof raw.channel === "string" && CHANNEL_SET.has(raw.channel)
      ? raw.channel
      : "auto";
    return {
      channel,
      confirmed: raw.confirmed === true,
    };
  }
  const strictNum = (v: unknown): number => {
    if (typeof v === "number") return v;
    if (typeof v === "string" && v.trim() !== "") return Number(v);
    return Number.NaN;
  };
  return {
    actualLengthIn: strictNum(raw.actualLengthIn),
    actualWidthIn: strictNum(raw.actualWidthIn),
    actualHeightIn: strictNum(raw.actualHeightIn),
    actualWeightLbs: strictNum(raw.actualWeightLbs),
  };
}

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).byteLength;
  }
  return text.length;
}

function mintUuidV4(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/* -------------------------------------------------------------------------- */
/* Injectable in-memory adapters (for Vitest — zero new deps)                 */
/* -------------------------------------------------------------------------- */

export function createInMemoryQueueStorage(): QueueStorage {
  const map = new Map<string, PendingMobileAction>();
  return {
    async put(action) {
      map.set(action.clientKey, {
        ...action,
        payload: structuredClone(action.payload),
      });
    },
    async list() {
      return [...map.values()]
        .sort((a, b) => a.createdAtMs - b.createdAtMs || a.clientKey.localeCompare(b.clientKey))
        .map((a) => ({ ...a, payload: structuredClone(a.payload) }));
    },
    async remove(clientKey) {
      map.delete(clientKey);
    },
    async clear() {
      map.clear();
    },
  };
}

export function createInMemoryPhotoStorage(): PhotoBlobStorage {
  const map = new Map<string, PendingPhotoBlob>();
  return {
    async put(photo) {
      map.set(photo.clientKey, photo);
    },
    async list() {
      return [...map.values()].sort((a, b) => a.createdAtMs - b.createdAtMs);
    },
    async remove(clientKey) {
      map.delete(clientKey);
    },
    async clear() {
      map.clear();
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Browser IndexedDB adapter (`ccpatio_upload_outbox_v1`)                     */
/* -------------------------------------------------------------------------- */

function openOutboxDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(OFFLINE_ACTIONS_STORE)) {
        db.createObjectStore(OFFLINE_ACTIONS_STORE, { keyPath: "clientKey" });
      }
      if (!db.objectStoreNames.contains(OFFLINE_PHOTOS_STORE)) {
        db.createObjectStore(OFFLINE_PHOTOS_STORE, { keyPath: "clientKey" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Could not open offline queue"));
  });
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Offline queue request failed"));
  });
}

function idbTxDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Offline queue transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("Offline queue transaction aborted"));
  });
}

export function createIndexedDbQueueStorage(): {
  actions: QueueStorage;
  photos: PhotoBlobStorage;
} {
  const withStore = async <T>(
    storeName: string,
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => Promise<T>,
  ): Promise<T> => {
    const db = await openOutboxDb();
    try {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      const result = await run(store);
      await idbTxDone(tx);
      return result;
    } finally {
      db.close();
    }
  };

  const actions: QueueStorage = {
    async put(action) {
      await withStore(OFFLINE_ACTIONS_STORE, "readwrite", async (store) => {
        await idbRequest(store.put(action));
      });
    },
    async list() {
      const all = await withStore(OFFLINE_ACTIONS_STORE, "readonly", async (store) => {
        return (await idbRequest(store.getAll())) as PendingMobileAction[];
      });
      return all.sort(
        (a, b) => a.createdAtMs - b.createdAtMs || a.clientKey.localeCompare(b.clientKey),
      );
    },
    async remove(clientKey) {
      await withStore(OFFLINE_ACTIONS_STORE, "readwrite", async (store) => {
        await idbRequest(store.delete(clientKey));
      });
    },
    async clear() {
      await withStore(OFFLINE_ACTIONS_STORE, "readwrite", async (store) => {
        await idbRequest(store.clear());
      });
    },
  };

  const photos: PhotoBlobStorage = {
    async put(photo) {
      await withStore(OFFLINE_PHOTOS_STORE, "readwrite", async (store) => {
        await idbRequest(store.put(photo));
      });
    },
    async list() {
      const all = await withStore(OFFLINE_PHOTOS_STORE, "readonly", async (store) => {
        return (await idbRequest(store.getAll())) as PendingPhotoBlob[];
      });
      return all.sort((a, b) => a.createdAtMs - b.createdAtMs);
    },
    async remove(clientKey) {
      await withStore(OFFLINE_PHOTOS_STORE, "readwrite", async (store) => {
        await idbRequest(store.delete(clientKey));
      });
    },
    async clear() {
      await withStore(OFFLINE_PHOTOS_STORE, "readwrite", async (store) => {
        await idbRequest(store.clear());
      });
    },
  };

  return { actions, photos };
}

/* -------------------------------------------------------------------------- */
/* Controller: single-flight replay, TTL, caps, purge on /m/login             */
/* -------------------------------------------------------------------------- */

export class MobileOfflineQueueController {
  private readonly actions: QueueStorage;
  private readonly photos: PhotoBlobStorage;
  private readonly now: () => number;
  private readonly mintKey: () => string;
  private inFlight: Promise<{ sent: number; dropped: number; remaining: number }> | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(deps: {
    storage: QueueStorage;
    photoStorage?: PhotoBlobStorage;
    now?: () => number;
    mintKey?: () => string;
  }) {
    this.actions = deps.storage;
    this.photos = deps.photoStorage ?? createInMemoryPhotoStorage();
    this.now = deps.now ?? (() => Date.now());
    this.mintKey = deps.mintKey ?? mintUuidV4;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  async purgeExpired(nowMs = this.now()): Promise<number> {
    let removed = 0;
    const [items, blobs] = await Promise.all([this.actions.list(), this.photos.list()]);
    for (const item of items) {
      if (nowMs >= item.expiresAtMs) {
        await this.actions.remove(item.clientKey);
        removed += 1;
      }
    }
    for (const blob of blobs) {
      if (nowMs >= blob.expiresAtMs) {
        await this.photos.remove(blob.clientKey);
        removed += 1;
      }
    }
    if (removed > 0) this.notify();
    return removed;
  }

  async list(): Promise<PendingMobileAction[]> {
    await this.purgeExpired();
    return this.actions.list();
  }

  async count(): Promise<number> {
    return (await this.list()).length;
  }

  async enqueue(input: {
    wooOrderId: string;
    action: OfflineActionKind;
    payload: Record<string, unknown>;
    clientKey?: string;
  }): Promise<PendingMobileAction> {
    const wooOrderId = input.wooOrderId.trim();
    if (!WOO_ORDER_ID_RE.test(wooOrderId)) {
      throw new Error("Invalid order id for offline queue");
    }
    const cleanPayload = sanitizeOfflinePayload(input.action, input.payload);
    assertNoOfflinePii(cleanPayload);
    const createdAtMs = this.now();
    const entry: PendingMobileAction = {
      clientKey: input.clientKey?.trim() || this.mintKey(),
      wooOrderId,
      action: input.action,
      payload: cleanPayload,
      createdAtMs,
      expiresAtMs: createdAtMs + OFFLINE_QUEUE_TTL_MS,
      attemptCount: 0,
      lastError: null,
    };
    const serialized = JSON.stringify(entry);
    if (utf8ByteLength(serialized) >= OFFLINE_ACTION_MAX_BYTES) {
      throw new Error("Offline queue item exceeds 16 KB limit");
    }
    await this.actions.put(entry);
    this.notify();
    return entry;
  }

  async enqueuePhoto(input: {
    clientKey: string;
    wooOrderId: string;
    blob: Blob;
    mime: string;
  }): Promise<PendingPhotoBlob> {
    await this.purgeExpired();
    const existing = await this.photos.list();
    if (existing.length >= OFFLINE_PHOTO_MAX_COUNT) {
      throw new Error("Offline photo queue is full (max 3 photos).");
    }
    const usedBytes = existing.reduce((sum, p) => sum + p.byteSize, 0);
    if (usedBytes + input.blob.size > OFFLINE_PHOTO_MAX_TOTAL_BYTES) {
      throw new Error("Offline photo queue exceeds 45 MB limit.");
    }
    const createdAtMs = this.now();
    const item: PendingPhotoBlob = {
      clientKey: input.clientKey,
      wooOrderId: input.wooOrderId.trim(),
      mime: input.mime,
      byteSize: input.blob.size,
      blob: input.blob,
      createdAtMs,
      expiresAtMs: createdAtMs + OFFLINE_QUEUE_TTL_MS,
    };
    await this.photos.put(item);
    this.notify();
    return item;
  }

  async listPhotos(): Promise<PendingPhotoBlob[]> {
    await this.purgeExpired();
    return this.photos.list();
  }

  async removePhoto(clientKey: string): Promise<void> {
    await this.photos.remove(clientKey);
    this.notify();
  }

  async clear(): Promise<void> {
    await Promise.all([this.actions.clear(), this.photos.clear()]);
    this.notify();
  }

  /**
   * Single-flight ordered replay. Concurrent `online` + `visibilitychange` triggers
   * share the same in-flight pass so each `clientKey` is sent once per pass.
   */
  replayAll(
    sender: QueueActionSender,
  ): Promise<{ sent: number; dropped: number; remaining: number }> {
    if (this.inFlight) return this.inFlight;
    const run = (async () => {
      let sent = 0;
      let dropped = 0;
      try {
        await this.purgeExpired();
        const items = await this.actions.list();
        for (const item of items) {
          const outcome = await sender(item);
          if (outcome.kind === "done") {
            await this.actions.remove(item.clientKey);
            sent += 1;
          } else if (outcome.kind === "drop") {
            await this.actions.remove(item.clientKey);
            dropped += 1;
          } else {
            await this.actions.put({
              ...item,
              attemptCount: item.attemptCount + 1,
              lastError: outcome.error.slice(0, 200),
            });
          }
        }
        const remaining = (await this.actions.list()).length;
        this.notify();
        return { sent, dropped, remaining };
      } finally {
        this.inFlight = null;
      }
    })();
    this.inFlight = run;
    return run;
  }
}

let browserController: MobileOfflineQueueController | null = null;

export function getBrowserOfflineQueue(): MobileOfflineQueueController {
  if (!browserController) {
    const canIdb = typeof indexedDB !== "undefined";
    const idb = canIdb ? createIndexedDbQueueStorage() : null;
    browserController = new MobileOfflineQueueController({
      storage: idb ? idb.actions : createInMemoryQueueStorage(),
      photoStorage: idb ? idb.photos : createInMemoryPhotoStorage(),
    });
  }
  return browserController;
}

export function setBrowserOfflineQueueForTests(
  controller: MobileOfflineQueueController | null,
): void {
  browserController = controller;
}

/** Defensive storage persistence request for installed iOS PWAs. */
export function requestPersistentQueueStorage(): void {
  try {
    if (
      typeof navigator !== "undefined" &&
      navigator.storage &&
      typeof navigator.storage.persist === "function"
    ) {
      void navigator.storage.persist().catch(() => undefined);
    }
  } catch {
    // ignore in restricted WebViews
  }
}
