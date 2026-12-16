"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Lock, Loader2, Minus, Plus, Replace, Save, UploadCloud, X } from "lucide-react";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import { EMBED_TOKEN_HEADER } from "@/lib/embed-auth";
import { PHASE1_ADDON_ACF_KEYS } from "@/server/ecommerce/phase1-portal";
import { ECOMMERCE_32_FINISH_COUNT, isFinishSkuLocked } from "@/lib/ecommerce-roster";
import {
  addFinishRowForPortal,
  disableFinishRowForPortal,
  listFinishAssetsForPortal,
  remintFinishSkuFromDisplayNameAction,
  saveFinishCalibration,
  updateFinishDisplayForPortal,
  type FinishAssetCategory,
  type FinishAssetView,
} from "../actions";
import {
  isCertifiedRosterFinishSku,
  proposeFinishSkuFromDisplayName,
} from "@/server/ecommerce/fin-sku-name-remint-pure";
import StagedMediaReplacePanel from "./StagedMediaReplacePanel";
import LineItemQcNotepad from "./LineItemQcNotepad";

/* ───────────────────────── shared upload helper (embed) ───────────────────────── */

export type StudioUploadSlot = "thumb" | "texture_2k" | "glb" | "usdz" | "poster" | "dae" | "source";

export type StudioUploadResult =
  | { ok: true; publicUrl: string; byteSize: number | null; staged?: boolean }
  | { ok: false; error: string };

function readCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  for (const part of document.cookie.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0 || part.slice(0, idx).trim() !== name) continue;
    const raw = part.slice(idx + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

/**
 * Embed auth for Asset Studio calls. The signed session token comes from EmbedSessionProvider;
 * when it is not in React state the mirrored cookie is read. Cookies are always sent
 * (`credentials: "include"`) so the server-side cookie check still applies as a fallback.
 */
export function resolveEmbedUploadToken(embedToken: string | null): string | null {
  return embedToken || readCookie(EMBED_TOKEN_HEADER);
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function putWithProgress(
  url: string,
  file: File,
  contentType: string,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const xhr = new XMLHttpRequest();
    const onAbort = () => {
      xhr.abort();
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      signal?.removeEventListener("abort", onAbort);
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new Error(`Storage upload failed (HTTP ${xhr.status})`));
    };
    xhr.onerror = () => {
      signal?.removeEventListener("abort", onAbort);
      reject(new Error("Network error during upload"));
    };
    xhr.onabort = () => {
      signal?.removeEventListener("abort", onAbort);
      reject(new DOMException("Aborted", "AbortError"));
    };
    xhr.send(file);
  });
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * presign-upload → PUT to the signed Supabase URL → commit-upload.
 * `progress` is the PUT byte progress (0-100).
 */
export async function uploadEmbedAsset(opts: {
  embedToken: string | null;
  kind: "finish_swatch" | "product_3d";
  slot: StudioUploadSlot;
  sku?: string;
  wooSku?: string;
  file: File;
  onProgress?: (pct: number) => void;
  /** Mid-upload Cancel / Discard — aborts XHR + fetch; callers treat AbortError as silent. */
  signal?: AbortSignal;
  /** Phase 0 P0.4: commit verifies bytes only; the caller stages the CAD revision. */
  stageOnly?: boolean;
}): Promise<StudioUploadResult> {
  const token = resolveEmbedUploadToken(opts.embedToken);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers[EMBED_TOKEN_HEADER] = token;
  const base = {
    kind: opts.kind,
    slot: opts.slot,
    ...(opts.sku ? { sku: opts.sku } : {}),
    ...(opts.wooSku ? { woo_sku: opts.wooSku } : {}),
  };
  try {
    if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const presignRes = await fetch("/api/assets/presign-upload", {
      method: "POST",
      credentials: "include",
      headers,
      signal: opts.signal,
      body: JSON.stringify({
        ...base,
        filename: opts.file.name,
        contentType: opts.file.type || undefined,
        byteSize: opts.file.size,
      }),
    });
    const presign = await readJson(presignRes);
    if (!presignRes.ok || presign.ok !== true) {
      return { ok: false, error: String(presign.error ?? `Presign failed (HTTP ${presignRes.status})`) };
    }
    await putWithProgress(
      String(presign.signedUrl),
      opts.file,
      String(presign.contentType ?? (opts.file.type || "application/octet-stream")),
      opts.onProgress,
      opts.signal,
    );
    if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const commitRes = await fetch("/api/assets/commit-upload", {
      method: "POST",
      credentials: "include",
      headers,
      signal: opts.signal,
      body: JSON.stringify({
        ...base,
        bucket: presign.bucket,
        path: presign.path,
        byteSize: opts.file.size,
        ...(opts.stageOnly ? { stageOnly: true } : {}),
      }),
    });
    const commit = await readJson(commitRes);
    if (!commitRes.ok || commit.ok !== true) {
      return { ok: false, error: String(commit.error ?? `Commit failed (HTTP ${commitRes.status})`) };
    }
    return {
      ok: true,
      publicUrl: String(commit.publicUrl ?? presign.publicUrl ?? ""),
      byteSize: typeof commit.byteSize === "number" ? commit.byteSize : null,
      staged: commit.staged === true,
    };
  } catch (error: unknown) {
    if (isAbortError(error)) throw error;
    return { ok: false, error: error instanceof Error ? error.message : "Upload failed" };
  }
}

/* ───────────────────────── drag-drop button ───────────────────────── */

export function DropButton({
  label,
  accept,
  progress,
  busy,
  disabled,
  onFile,
  testId,
  variant = "light",
}: {
  label: string;
  accept: string;
  progress?: number | null;
  busy?: boolean;
  disabled?: boolean;
  onFile: (file: File) => void;
  testId?: string;
  /** Tab 1 ECC uses dark slate/amber; drawer keeps light. */
  variant?: "light" | "dark";
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [over, setOver] = useState(false);
  const dark = variant === "dark";
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        if (!busy && !disabled) setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (busy || disabled) return;
        const file = e.dataTransfer.files?.[0];
        if (file) onFile(file);
      }}
      className={`relative overflow-hidden rounded-lg border text-[11px] font-semibold ${
        dark
          ? over
            ? "border-amber-400 bg-slate-700"
            : "border-slate-600 bg-slate-800/90 hover:bg-slate-700"
          : over
            ? "border-sky-500 bg-sky-50 border-dashed"
            : "border-dashed border-slate-300 bg-white hover:border-sky-300"
      } ${disabled ? "opacity-50" : ""}`}
    >
      <button
        type="button"
        disabled={busy || disabled}
        data-testid={testId}
        onClick={() => inputRef.current?.click()}
        className={`flex w-full items-center justify-center gap-1.5 px-2 py-1.5 disabled:cursor-not-allowed ${
          dark ? "text-slate-100 hover:text-amber-300" : "text-slate-700"
        }`}
      >
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UploadCloud className="h-3.5 w-3.5" />}
        {busy && typeof progress === "number" ? `${label} · ${progress}%` : label}
      </button>
      {busy && typeof progress === "number" ? (
        <span
          className="absolute bottom-0 left-0 h-0.5 bg-sky-500 transition-all"
          style={{ width: `${progress}%` }}
        />
      ) : null}
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) onFile(file);
        }}
      />
    </div>
  );
}

/* ───────────────────────── drawer ───────────────────────── */

type TabKey = FinishAssetCategory | "addons";

const TAB_LABEL: Record<TabKey, string> = {
  fabric: "Fabrics",
  powder: "Powder Coats",
  dekton: "Dekton Stone",
  tenjam: "Tenjam Splash",
  ironwood: "Ironwood",
  accent: "Accents",
  addons: "Add-Ons",
};

const DEFAULT_COUNT: Partial<Record<TabKey, number>> = { fabric: 20, powder: 6, dekton: 6 };

const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp";

function QualityBadge({ status }: { status: FinishAssetView["qualityStatus"] }) {
  return status === "photoshoot_verified" ? (
    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
      <CheckCircle2 className="h-3 w-3" />
      Hi-Res 2K Verified
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-700">
      <AlertTriangle className="h-3 w-3" />
      Low-Res Placeholder
    </span>
  );
}

const CAL_FIELDS = [
  ["sampleWidthIn", "Sample W"],
  ["sampleHeightIn", "Sample H"],
  ["patternRepeatWIn", "Repeat W"],
  ["patternRepeatHIn", "Repeat H"],
] as const;

type CalDraft = Record<(typeof CAL_FIELDS)[number][0], string>;

function draftFromAsset(a: FinishAssetView): CalDraft {
  const f = (v: number | null) => (v == null ? "" : String(v));
  return {
    sampleWidthIn: f(a.sampleWidthIn),
    sampleHeightIn: f(a.sampleHeightIn),
    patternRepeatWIn: f(a.patternRepeatWIn),
    patternRepeatHIn: f(a.patternRepeatHIn),
  };
}

function parseDraft(v: string): number | null | "invalid" {
  const t = v.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : "invalid";
}

function FinishRow({
  asset,
  embedToken,
  onChanged,
  onToast,
  onRemove,
  onRequestReplace,
  onUpdateSwatchImage,
}: {
  asset: FinishAssetView;
  embedToken: string | null;
  onChanged: () => void;
  onToast: (msg: string) => void;
  onRemove: (sku: string) => void;
  onRequestReplace: (slot: "thumb" | "texture_2k", file: File) => void;
  /** Opens Update Swatch Image tuner without requiring a disk pick first. */
  onUpdateSwatchImage?: (slot: "thumb" | "texture_2k") => void;
}) {
  const [draft, setDraft] = useState<CalDraft>(() => draftFromAsset(asset));
  const [displayName, setDisplayName] = useState(asset.displayName);
  const [saving, setSaving] = useState(false);
  const [reminting, setReminting] = useState(false);
  const [note, setNote] = useState<{ tone: "ok" | "warn" | "err"; text: string } | null>(null);
  const skuLocked = isFinishSkuLocked(asset.sku);
  const rosterLocked = isCertifiedRosterFinishSku(asset.sku);
  const nameRemint = useMemo(
    () =>
      proposeFinishSkuFromDisplayName({
        currentSku: asset.sku,
        displayName,
        category: asset.finishCategory as FinishAssetCategory,
      }),
    [asset.sku, asset.finishCategory, displayName],
  );

  const calKey = [
    asset.sampleWidthIn,
    asset.sampleHeightIn,
    asset.patternRepeatWIn,
    asset.patternRepeatHIn,
  ].join("|");
  useEffect(() => {
    setDraft(draftFromAsset(asset));
    setDisplayName(asset.displayName);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calKey, asset.displayName]);

  async function save() {
    const parsed = {
      sample_width_in: parseDraft(draft.sampleWidthIn),
      sample_height_in: parseDraft(draft.sampleHeightIn),
      pattern_repeat_w_in: parseDraft(draft.patternRepeatWIn),
      pattern_repeat_h_in: parseDraft(draft.patternRepeatHIn),
    };
    if (Object.values(parsed).includes("invalid")) {
      setNote({ tone: "err", text: "Sizes must be non-negative numbers (inches)." });
      return;
    }
    setSaving(true);
    setNote(null);
    if (
      !rosterLocked &&
      displayName.trim() &&
      displayName.trim() !== asset.displayName
    ) {
      const renamed = await updateFinishDisplayForPortal(asset.sku, {
        displayName: displayName.trim(),
      });
      if (!renamed.ok) {
        setSaving(false);
        setNote({ tone: "err", text: renamed.error });
        return;
      }
    }
    const res = await saveFinishCalibration(asset.sku, {
      sample_width_in: parsed.sample_width_in as number | null,
      sample_height_in: parsed.sample_height_in as number | null,
      pattern_repeat_w_in: parsed.pattern_repeat_w_in as number | null,
      pattern_repeat_h_in: parsed.pattern_repeat_h_in as number | null,
    });
    setSaving(false);
    if (!res.ok) {
      setNote({ tone: "err", text: res.error });
      return;
    }
    setNote({ tone: "ok", text: "Saved (SKU locked)" });
    onChanged();
  }

  const noteClass =
    note?.tone === "err" ? "text-rose-600" : note?.tone === "warn" ? "text-amber-700" : "text-emerald-700";

  return (
    <li className="rounded-xl border border-slate-200 bg-white p-3" data-testid={`finish-row-${asset.sku}`}>
      <div className="flex items-start gap-3">
        {asset.swatchThumbUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={asset.swatchThumbUrl}
            alt={asset.displayName}
            className="h-12 w-12 shrink-0 rounded-lg border border-slate-200 object-cover"
          />
        ) : (
          <span
            className="h-12 w-12 shrink-0 rounded-lg border border-slate-200"
            style={{ backgroundColor: asset.hexCode ?? "#e2e8f0" }}
            title={asset.hexCode ?? "No swatch yet"}
          />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-slate-800"
              title="System-generated SKU — locked"
              data-testid={`finish-sku-locked-${asset.sku}`}
            >
              {skuLocked ? <Lock className="h-3 w-3 text-slate-400" /> : null}
              <input
                readOnly
                value={asset.sku}
                aria-readonly="true"
                className="w-36 cursor-not-allowed rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] text-slate-700"
              />
            </span>
            <QualityBadge status={asset.qualityStatus} />
            <button
              type="button"
              data-testid={`finish-row-remove-${asset.sku}`}
              title="Remove from e-commerce roster (−)"
              onClick={() => onRemove(asset.sku)}
              className="ml-auto inline-flex h-7 w-7 items-center justify-center rounded-lg border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
          </div>
          <label className="mt-1 block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            Display name
            <input
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              readOnly={rosterLocked}
              aria-readonly={rosterLocked}
              title={rosterLocked ? "Certified roster label — read-only" : undefined}
              data-testid={`finish-display-${asset.sku}`}
              className={`mt-0.5 block w-full max-w-xs rounded border border-slate-300 px-1.5 py-1 text-[12px] font-medium normal-case text-slate-900 ${
                rosterLocked ? "cursor-not-allowed bg-slate-50" : ""
              }`}
            />
          </label>
          {nameRemint.changed && !rosterLocked ? (
            <div
              className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-2"
              data-testid={`finish-name-sku-banner-${asset.sku}`}
            >
              <p className="text-[11px] font-semibold text-amber-950">
                Suggested SKU ({nameRemint.suggestedSku})
              </p>
              <p className="mt-0.5 text-[10px] text-amber-900">{nameRemint.reason}</p>
              <button
                type="button"
                data-testid={`finish-update-sku-to-match-name-${asset.sku}`}
                disabled={saving || reminting}
                onClick={() => {
                  const ok = window.confirm(
                    `Update finish SKU ${nameRemint.currentSku} → ${nameRemint.suggestedSku}?\n\nPrevious SKU is kept as a legacy alias. Certified roster finishes cannot remint.`,
                  );
                  if (!ok) return;
                  setReminting(true);
                  void (async () => {
                    const res = await remintFinishSkuFromDisplayNameAction({
                      currentSku: nameRemint.currentSku,
                      displayName: displayName.trim(),
                      suggestedSku: nameRemint.suggestedSku,
                      category: asset.finishCategory as FinishAssetCategory,
                    });
                    setReminting(false);
                    if (!res.ok) {
                      setNote({ tone: "err", text: res.error });
                      return;
                    }
                    setNote({
                      tone: "ok",
                      text: `SKU reminted ${res.fromSku} → ${res.toSku} (alias retained)`,
                    });
                    onChanged();
                  })();
                }}
                className="mt-1.5 rounded-md bg-amber-900 px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-amber-950 disabled:opacity-50"
              >
                {reminting ? "Updating…" : "Update SKU to Match Name"}
              </button>
            </div>
          ) : rosterLocked ? (
            <p
              className="mt-1 text-[10px] text-slate-600"
              data-testid={`finish-roster-sku-locked-note-${asset.sku}`}
            >
              Certified roster label and SKU are read-only.
            </p>
          ) : null}
        </div>
        <div className="flex w-64 shrink-0 flex-col gap-1.5">
          <button
            type="button"
            data-testid={`update-swatch-image-${asset.sku}`}
            disabled={saving}
            onClick={() =>
              onUpdateSwatchImage?.(
                asset.texture2kUrl || asset.swatchThumbUrl ? "texture_2k" : "thumb",
              )
            }
            className="inline-flex items-center justify-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-50"
            title="Update swatch image with visual tuning + fail-safe confirm"
          >
            <Replace className="h-3 w-3" />
            Update Swatch Image
          </button>
          <div
            className="flex flex-col gap-0.5"
            data-testid={`finish-quick-pick-${asset.sku}`}
          >
            <span className="text-[8px] font-semibold uppercase tracking-wide text-slate-500">
              Quick pick file
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              <DropButton
                label="UI Swatch"
                accept={IMAGE_ACCEPT}
                busy={false}
                disabled={saving}
                onFile={(f) => onRequestReplace("thumb", f)}
                testId={`upload-thumb-${asset.sku}`}
              />
              <DropButton
                label="3D Texture 2048px"
                accept={IMAGE_ACCEPT}
                busy={false}
                disabled={saving}
                onFile={(f) => onRequestReplace("texture_2k", f)}
                testId={`upload-texture-${asset.sku}`}
              />
            </div>
          </div>
          <p className="text-[9px] leading-snug text-slate-500">
            Thumb {asset.swatchThumbUrl ? "✓" : "—"} · 2K {asset.texture2kUrl ? "✓" : "—"} ·{" "}
            {asset.displayName}
          </p>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-end gap-2 border-t border-slate-100 pt-2">
        {CAL_FIELDS.map(([key, label]) => (
          <label key={key} className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            {label} (in)
            <input
              inputMode="decimal"
              value={draft[key]}
              onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
              data-testid={`cal-${key}-${asset.sku}`}
              className="mt-0.5 block w-16 rounded border border-slate-300 px-1.5 py-1 font-mono text-[11px] normal-case text-slate-900"
              placeholder="—"
            />
          </label>
        ))}
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving}
          data-testid={`cal-save-${asset.sku}`}
          className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
        >
          {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
          Save
        </button>
        {note ? <span className={`text-[11px] ${noteClass}`}>{note.text}</span> : null}
      </div>
      <div className="mt-2" data-testid={`finish-qc-notepad-wrap-${asset.sku}`}>
        <LineItemQcNotepad
          globalSku={asset.sku}
          entityKind="finish"
          onToast={onToast}
          compact
        />
      </div>
    </li>
  );
}

export default function SwatchesFinishesDrawer({
  open,
  onClose,
  onToast,
}: {
  open: boolean;
  onClose: () => void;
  onToast?: (msg: string) => void;
}) {
  const { embedToken } = useEmbedSession();
  const [tab, setTab] = useState<TabKey>("fabric");
  const [assets, setAssets] = useState<FinishAssetView[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [stagedReplace, setStagedReplace] = useState<{
    sku: string;
    slot: "thumb" | "texture_2k";
    currentUrl: string | null;
    currentThumbUrl: string | null;
    sourceUrl: string | null;
    displayName: string;
    finishCategory: string;
    filename: string | null;
    sha256: string | null;
    initialFile: File | null;
    preferLoadExisting: boolean;
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await listFinishAssetsForPortal();
    if (res.ok) {
      setAssets(res.assets);
      setError(null);
    } else {
      setError(res.error);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (open) void load();
    else setStagedReplace(null);
  }, [open, load]);

  useEffect(() => {
    setStagedReplace(null);
  }, [tab]);

  const counts = useMemo(() => {
    const c: Record<FinishAssetCategory, number> = {
      fabric: 0,
      powder: 0,
      dekton: 0,
      tenjam: 0,
      ironwood: 0,
      accent: 0,
    };
    for (const a of assets) c[a.finishCategory] += 1;
    return c;
  }, [assets]);

  const rows = useMemo(
    () => (tab === "addons" ? [] : assets.filter((a) => a.finishCategory === tab)),
    [assets, tab],
  );

  async function handleAdd() {
    if (tab === "addons") return;
    const name = newName.trim();
    if (!name) {
      setError("Enter a display name before adding a finish row.");
      return;
    }
    setAdding(true);
    const res = await addFinishRowForPortal({ category: tab, displayName: name });
    setAdding(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setNewName("");
    onToast?.(`Added ${res.asset.sku} (SKU locked)`);
    await load();
  }

  async function handleRemove(sku: string) {
    const res = await disableFinishRowForPortal(sku);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    onToast?.(`Removed ${sku} from e-commerce roster`);
    await load();
  }

  if (!open) return null;

  const tabs: TabKey[] = ["fabric", "powder", "dekton", "addons"];
  const tabLabel = (k: TabKey) =>
    k === "addons"
      ? `${PHASE1_ADDON_ACF_KEYS.length} Add-Ons`
      : `${TAB_LABEL[k]} (${assets.length ? counts[k] : (DEFAULT_COUNT[k] ?? counts[k])})`;

  return (
    <div
      className="print:hidden fixed inset-0 z-50 flex justify-end bg-slate-900/30 backdrop-blur-xs"
      onClick={onClose}
    >
      <aside
        data-testid="swatches-drawer"
        className="flex h-full w-full max-w-3xl flex-col bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
          <div>
            <h3 className="text-sm font-bold text-slate-800">
              E-Commerce Finishes ({ECOMMERCE_32_FINISH_COUNT})
            </h3>
            <p className="text-[11px] text-slate-500">
              Exact 32 storefront finishes · SKUs auto-generated &amp; locked · Aluminum frames only · Steel hidden on web.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-slate-400 hover:text-slate-700">
            <X className="h-5 w-5" />
          </button>
        </header>

        <nav className="flex flex-wrap gap-2 border-b border-slate-100 px-5 py-2">
          {tabs.map((k) => (
            <button
              key={k}
              type="button"
              data-testid={`finish-tab-${k}`}
              onClick={() => setTab(k)}
              className={`rounded-full border px-3 py-1 text-xs font-semibold transition-all ${
                tab === k
                  ? "border-sky-600 bg-sky-600 text-white"
                  : "border-slate-200 bg-white text-slate-600 hover:border-sky-300"
              }`}
            >
              {tabLabel(k)}
            </button>
          ))}
        </nav>

        <div className="flex-1 overflow-y-auto px-5 py-3">
          {error ? (
            <p className="rounded-lg bg-rose-50 p-3 text-xs text-rose-700">{error}</p>
          ) : loading && assets.length === 0 ? (
            <div className="flex items-center gap-2 py-10 text-sm text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading finishes…
            </div>
          ) : tab === "addons" ? (
            <div className="space-y-2">
              <p className="text-xs text-slate-500">
                Add-on prices are Hub-authoritative ACF meta; they have no swatch assets.
              </p>
              <ul className="grid grid-cols-2 gap-1.5">
                {PHASE1_ADDON_ACF_KEYS.map((key) => (
                  <li
                    key={key}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 font-mono text-[11px] text-slate-700"
                  >
                    {key}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="space-y-3">
              <div
                className="flex flex-wrap items-end gap-2 rounded-xl border border-dashed border-sky-300 bg-sky-50/60 p-3"
                data-testid="finish-row-add"
              >
                <label className="min-w-[12rem] flex-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  New {TAB_LABEL[tab].slice(0, -1)} display name
                  <input
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="e.g. Canvas Ivory"
                    data-testid="finish-add-name"
                    className="mt-0.5 block w-full rounded border border-slate-300 px-2 py-1.5 text-[12px] font-medium normal-case text-slate-900"
                  />
                </label>
                <button
                  type="button"
                  data-testid="finish-add-btn"
                  disabled={adding}
                  onClick={() => void handleAdd()}
                  className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
                >
                  {adding ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                  Add row (+)
                </button>
                <p className="w-full text-[10px] text-slate-500">
                  SKU is minted automatically (FAB-/PWD-/DKT-) and stays read-only.
                </p>
              </div>
              {rows.length === 0 ? (
                <p className="py-10 text-center text-xs text-slate-400">
                  No active {TAB_LABEL[tab].toLowerCase()} on the e-commerce roster. Use + to add one, or run the finish-assets seed.
                </p>
              ) : (
                <ul className="space-y-2">
                  {rows.map((a) => (
                    <FinishRow
                      key={a.sku}
                      asset={a}
                      embedToken={embedToken}
                      onChanged={() => void load()}
                      onToast={(m) => onToast?.(m)}
                      onRemove={(sku) => void handleRemove(sku)}
                      onRequestReplace={(slot, file) => {
                        setStagedReplace({
                          sku: a.sku,
                          slot,
                          currentUrl:
                            slot === "thumb" ? a.swatchThumbUrl : a.texture2kUrl,
                          currentThumbUrl: a.swatchThumbUrl,
                          sourceUrl: a.texture2kUrl || a.swatchThumbUrl,
                          displayName: a.displayName,
                          finishCategory: a.finishCategory,
                          filename: a.sourceFilename ?? null,
                          sha256: a.textureSha256 ?? null,
                          initialFile: file,
                          preferLoadExisting: false,
                        });
                      }}
                      onUpdateSwatchImage={(slot) => {
                        setStagedReplace({
                          sku: a.sku,
                          slot,
                          currentUrl:
                            slot === "thumb" ? a.swatchThumbUrl : a.texture2kUrl,
                          currentThumbUrl: a.swatchThumbUrl,
                          sourceUrl: a.texture2kUrl || a.swatchThumbUrl,
                          displayName: a.displayName,
                          finishCategory: a.finishCategory,
                          filename: a.sourceFilename ?? null,
                          sha256: a.textureSha256 ?? null,
                          initialFile: null,
                          preferLoadExisting: Boolean(
                            a.texture2kUrl || a.swatchThumbUrl,
                          ),
                        });
                      }}
                    />
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </aside>
      {stagedReplace ? (
        <StagedMediaReplacePanel
          open
          sku={stagedReplace.sku}
          slot={stagedReplace.slot}
          kind="finish_swatch"
          currentUrl={stagedReplace.currentUrl}
          currentThumbUrl={stagedReplace.currentThumbUrl}
          sourceUrl={stagedReplace.sourceUrl}
          preferLoadExisting={stagedReplace.preferLoadExisting}
          finishCategory={stagedReplace.finishCategory}
          currentMeta={{
            displayName: stagedReplace.displayName,
            filename: stagedReplace.filename,
            sha256: stagedReplace.sha256,
          }}
          embedToken={embedToken}
          initialFile={stagedReplace.initialFile}
          onClose={() => setStagedReplace(null)}
          onSuccess={() => {
            onToast?.(
              `${stagedReplace.sku}: ${
                stagedReplace.slot === "thumb" ? "UI swatch" : "3D texture"
              } replaced everywhere`,
            );
            setStagedReplace(null);
            void load();
          }}
        />
      ) : null}
    </div>
  );
}
