"use client";

/**
 * Phase G2 — Batch .GLB Matcher + retired single-SKU 3D drawer.
 *
 * 3D entry is single-path via PortalProductDrawer ("Edit Details" → 3D & Gallery Studio).
 * This module keeps a thin Product3dMediaDrawer default export for any remount, and exports
 * BatchGlbMatcher (filename → SKU preview + mesh bounds) for IntakeMediaStudio.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Box, Loader2, UploadCloud, X } from "lucide-react";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import {
  canAutoFillWooMatch,
  pickBestWooMatch,
  stripParentSuffix,
  type HubMatchTarget,
  type WooMatchResult,
} from "@/server/ecommerce/woo-sku-matcher";
import {
  inspectGlbBytes,
  metersToInches,
  validateMeshScaleAgainstDisplayDims,
  type CatalogDisplayDimsInches,
  type MeshScaleValidation,
} from "@/lib/intake/glb-mesh-inspect";
import { DropButton, uploadEmbedAsset } from "./SwatchesFinishesDrawer";

/* ───────────────────────── pure helpers (batch match) ───────────────────────── */

/** Strip extension + path noise from a .glb filename into an uppercase SKU-ish stem. */
export function skuHintFromGlbFilename(filename: string): string {
  const base = String(filename ?? "")
    .trim()
    .replace(/^.*[\\/]/, "")
    .replace(/\.(glb|gltf)$/i, "");
  return stripParentSuffix(base.replace(/[_\s]+/g, "-"));
}

export type GlbMatchCatalogRow = {
  globalSku: string;
  wooSku?: string | null;
  productName?: string | null;
  collectionLabel?: string | null;
  lengthIn?: number | string | null;
  depthIn?: number | string | null;
  widthIn?: number | string | null;
  hubHeight?: number | string | null;
};

export type GlbFilenameMatchPreview = {
  filename: string;
  skuHint: string;
  match: WooMatchResult;
  suggestedSku: string | null;
  autoFill: boolean;
};

/** Preview filename → Hub SKU using the shared Woo/Hub matcher. */
export function matchGlbFilenameToCatalog(
  filename: string,
  catalog: GlbMatchCatalogRow[],
): GlbFilenameMatchPreview {
  const skuHint = skuHintFromGlbFilename(filename);
  const candidate = { sku: skuHint, name: skuHint };
  let best: WooMatchResult = {
    tier: 0,
    confidence: 0,
    reason: "no_candidates",
    candidate: null,
  };
  let bestTarget: HubMatchTarget | null = null;
  for (const row of catalog) {
    const target: HubMatchTarget = {
      globalSku: row.globalSku,
      wooSku: row.wooSku ?? null,
      productName: row.productName ?? null,
      collectionLabel: row.collectionLabel ?? null,
      lengthIn: row.lengthIn ?? null,
      depthIn: row.depthIn ?? row.widthIn ?? null,
      widthIn: row.widthIn ?? null,
    };
    const scored = pickBestWooMatch(target, [candidate]);
    if (
      scored.confidence > best.confidence ||
      (scored.confidence === best.confidence &&
        scored.tier > 0 &&
        (best.tier === 0 || scored.tier < best.tier))
    ) {
      best = scored;
      bestTarget = target;
    }
  }
  const suggestedSku =
    best.candidate && bestTarget
      ? bestTarget.wooSku?.trim() || bestTarget.globalSku
      : skuHint || null;
  return {
    filename,
    skuHint,
    match: best,
    suggestedSku,
    autoFill: canAutoFillWooMatch(best),
  };
}

export type GlbMeshPreview = {
  valid: boolean;
  reason?: string;
  boundsMeters: [number, number, number] | null;
  boundsInchesLabel: string | null;
  scale: MeshScaleValidation;
};

/** Client-side mesh bounds / scale preview before commit (freight-safe). */
export function previewGlbMeshBytes(
  bytes: ArrayBuffer | Uint8Array,
  displayDims?: CatalogDisplayDimsInches | null,
): GlbMeshPreview {
  const inspect = inspectGlbBytes(bytes);
  const scale = validateMeshScaleAgainstDisplayDims({
    boundsMeters: inspect.boundsMeters ?? null,
    unitsLookOdd: inspect.unitsLookOdd,
    displayDimsInches: displayDims ?? null,
  });
  const bounds = inspect.boundsMeters ?? null;
  const boundsInchesLabel = bounds
    ? bounds
        .map((m) => `${metersToInches(m).toFixed(1)}"`)
        .join(" × ")
    : null;
  return {
    valid: inspect.valid,
    ...(inspect.reason ? { reason: inspect.reason } : {}),
    boundsMeters: bounds,
    boundsInchesLabel,
    scale,
  };
}

type PreviewRow = {
  id: string;
  file: File;
  filename: string;
  sku: string;
  match: GlbFilenameMatchPreview;
  mesh: GlbMeshPreview | null;
  status: "preview" | "uploading" | "done" | "error" | "skipped";
  error?: string;
};

function formatScalePill(scale: MeshScaleValidation): {
  label: string;
  className: string;
} {
  if (scale.severity === "reject") {
    return {
      label: scale.reason ?? "Scale reject",
      className: "border-rose-300 bg-rose-50 text-rose-900",
    };
  }
  if (scale.severity === "warn") {
    return {
      label: scale.reason ?? "Scale warn",
      className: "border-amber-300 bg-amber-50 text-amber-950",
    };
  }
  return {
    label: scale.reason === "no_bounds" ? "No mesh bounds" : "Scale OK",
    className: "border-emerald-300 bg-emerald-50 text-emerald-900",
  };
}

/**
 * Batch .GLB Matcher — preview filename→SKU + mesh bounds, then commit on confirm.
 * Gated by `batch_glb_auto_match` (fail-closed when capability / prop is off).
 */
export function BatchGlbMatcher({
  catalog,
  embedToken,
  capabilityEnabled = false,
  onToast,
  onCommitted,
}: {
  catalog: GlbMatchCatalogRow[];
  embedToken: string | null;
  /**
   * Gate for `batch_glb_auto_match`. Fail-closed when omitted/false.
   * Parent must pass true after reading operator-capabilities server-side
   * (never import that DB module into this client file).
   */
  capabilityEnabled?: boolean;
  onToast?: (msg: string) => void;
  onCommitted?: (sku: string) => void;
}) {
  const enabled = capabilityEnabled === true;
  const [rows, setRows] = useState<PreviewRow[]>([]);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const stageFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files).filter((f) => /\.glb$/i.test(f.name));
      if (list.length === 0) {
        onToast?.("Choose one or more .glb files.");
        return;
      }
      const next: PreviewRow[] = [];
      for (const file of list) {
        const match = matchGlbFilenameToCatalog(file.name, catalog);
        let mesh: GlbMeshPreview | null = null;
        try {
          const buf = await file.arrayBuffer();
          const dimsRow = catalog.find(
            (c) =>
              c.globalSku.toUpperCase() === (match.suggestedSku ?? "").toUpperCase() ||
              (c.wooSku ?? "").toUpperCase() === (match.suggestedSku ?? "").toUpperCase(),
          );
          const toIn = (v: number | string | null | undefined): number | null => {
            if (v == null || v === "") return null;
            const n = typeof v === "number" ? v : Number(String(v).replace(/[^0-9.]/g, ""));
            return Number.isFinite(n) && n > 0 ? n : null;
          };
          mesh = previewGlbMeshBytes(buf, {
            widthIn: toIn(dimsRow?.lengthIn),
            depthIn: toIn(dimsRow?.depthIn ?? dimsRow?.widthIn),
            heightIn: toIn(dimsRow?.hubHeight),
          });
        } catch {
          mesh = null;
        }
        next.push({
          id: `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(36).slice(2, 7)}`,
          file,
          filename: file.name,
          sku: match.suggestedSku ?? match.skuHint,
          match,
          mesh,
          status: "preview",
        });
      }
      setRows((prev) => [...next, ...prev]);
    },
    [catalog, onToast],
  );

  async function commitSelected() {
    const pending = rows.filter(
      (r) => r.status === "preview" && r.sku.trim() && r.mesh?.scale.severity !== "reject",
    );
    if (pending.length === 0) {
      onToast?.("Nothing to commit — fix SKUs or scale rejects first.");
      return;
    }
    setBusy(true);
    for (const row of pending) {
      setRows((prev) =>
        prev.map((r) => (r.id === row.id ? { ...r, status: "uploading", error: undefined } : r)),
      );
      const res = await uploadEmbedAsset({
        embedToken,
        kind: "product_3d",
        slot: "glb",
        sku: row.sku.trim(),
        file: row.file,
      });
      if (!res.ok) {
        setRows((prev) =>
          prev.map((r) =>
            r.id === row.id ? { ...r, status: "error", error: res.error } : r,
          ),
        );
        onToast?.(res.error);
        continue;
      }
      setRows((prev) =>
        prev.map((r) => (r.id === row.id ? { ...r, status: "done" } : r)),
      );
      onCommitted?.(row.sku.trim());
      onToast?.(`Attached .glb → ${row.sku.trim()}`);
    }
    setBusy(false);
  }

  if (!enabled) {
    return (
      <section
        data-testid="batch-glb-matcher-locked"
        className="rounded-xl border border-slate-200 bg-slate-50 p-4"
      >
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
          Batch .GLB Matcher
        </h3>
        <p className="mt-2 text-xs text-slate-600">
          Turn on <span className="font-semibold">Batch GLB Auto-Match</span> in operator
          capabilities to preview filename → SKU matches and mesh scale warnings before attach.
          No silent overwrite while this gate is off.
        </p>
      </section>
    );
  }

  return (
    <section
      data-testid="batch-glb-matcher"
      className="space-y-3 rounded-xl border border-slate-200 bg-white p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
            Batch .GLB Matcher
          </h3>
          <p className="mt-1 text-[11px] text-slate-600">
            Preview filename → SKU matches and mesh bounds/scale before commit. Prior URLs stay until
            the new pair verifies. No auto-Approve.
          </p>
        </div>
        <button
          type="button"
          data-testid="batch-glb-pick"
          onClick={() => inputRef.current?.click()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
        >
          <UploadCloud className="h-3.5 w-3.5" />
          Add .GLB files
        </button>
        <input
          ref={inputRef}
          type="file"
          accept=".glb,model/gltf-binary"
          multiple
          className="hidden"
          data-testid="batch-glb-file-input"
          onChange={(e) => {
            const files = e.target.files;
            if (files?.length) void stageFiles(files);
            e.target.value = "";
          }}
        />
      </div>

      {rows.length === 0 ? (
        <p className="text-[11px] text-slate-500" data-testid="batch-glb-empty">
          Drop or choose .glb files named like the Hub / Woo SKU (e.g. FIN-BRV-SOF-96X34.glb).
        </p>
      ) : (
        <ul className="space-y-2" data-testid="batch-glb-preview-list">
          {rows.map((row) => {
            const scalePill = row.mesh
              ? formatScalePill(row.mesh.scale)
              : { label: "Inspect pending", className: "border-slate-300 bg-slate-100 text-slate-700" };
            return (
              <li
                key={row.id}
                data-testid={`batch-glb-row-${row.filename}`}
                className="rounded-lg border border-slate-200 bg-slate-50 p-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[11px] font-semibold text-slate-900">
                    {row.filename}
                  </span>
                  <span className="text-[10px] text-slate-500">→</span>
                  <input
                    value={row.sku}
                    data-testid={`batch-glb-sku-${row.filename}`}
                    onChange={(e) =>
                      setRows((prev) =>
                        prev.map((r) =>
                          r.id === row.id ? { ...r, sku: e.target.value.toUpperCase() } : r,
                        ),
                      )
                    }
                    className="w-48 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-[11px] text-slate-900"
                  />
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                      row.match.autoFill
                        ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                        : "border-amber-300 bg-amber-50 text-amber-950"
                    }`}
                  >
                    {row.match.autoFill
                      ? `Match ${Math.round(row.match.match.confidence * 100)}%`
                      : row.match.match.confidence > 0
                        ? `Review ${Math.round(row.match.match.confidence * 100)}%`
                        : "No auto match"}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${scalePill.className}`}
                  >
                    {scalePill.label}
                  </span>
                  <span className="text-[10px] font-semibold uppercase text-slate-500">
                    {row.status}
                  </span>
                </div>
                {row.mesh?.boundsInchesLabel ? (
                  <p className="mt-1 text-[10px] text-slate-600">
                    Mesh bounds (in): {row.mesh.boundsInchesLabel}
                    {row.mesh.scale.freightSafe ? " · freight dims untouched" : ""}
                  </p>
                ) : null}
                {row.error ? (
                  <p className="mt-1 text-[11px] text-rose-700">{row.error}</p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="batch-glb-commit"
          disabled={busy || rows.every((r) => r.status !== "preview")}
          onClick={() => void commitSelected()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          Commit matched .GLB attaches
        </button>
        <button
          type="button"
          data-testid="batch-glb-clear"
          disabled={busy || rows.length === 0}
          onClick={() => setRows([])}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Clear preview
        </button>
      </div>
    </section>
  );
}

/**
 * @deprecated Prefer PortalProductDrawer focusSection="media".
 * Kept as a remount-safe shim so Master Catalog imports stay typed; no parallel 3D path.
 */
export default function Product3dMediaDrawer({
  open,
  sku,
  productName,
  onClose,
  onChanged,
  onToast,
}: {
  open: boolean;
  sku: string | null;
  productName?: string;
  onClose: () => void;
  onChanged?: () => void;
  onToast?: (msg: string) => void;
}) {
  const { embedToken } = useEmbedSession();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open && sku) {
      /* intentional no-op load — single-path studio lives in PortalProductDrawer */
    }
  }, [open, sku]);

  if (!open || !sku) return null;
  const boundSku = sku;

  async function uploadGlb(file: File) {
    setBusy(true);
    const res = await uploadEmbedAsset({
      embedToken,
      kind: "product_3d",
      slot: "glb",
      sku: boundSku,
      file,
    });
    setBusy(false);
    if (!res.ok) {
      onToast?.(res.error);
      return;
    }
    onToast?.(`${boundSku}: .glb uploaded`);
    onChanged?.();
  }

  return (
    <div
      className="print:hidden fixed inset-0 z-50 flex justify-end bg-slate-900/30 backdrop-blur-xs"
      onClick={onClose}
    >
      <aside
        data-testid="product-3d-drawer"
        className="flex h-full w-full max-w-md flex-col bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-start justify-between border-b border-slate-100 px-5 py-3">
          <div className="min-w-0">
            <h3 className="flex items-center gap-2 text-sm font-bold text-slate-800">
              <Box className="h-4 w-4 text-sky-600" /> 3D Media (retired)
            </h3>
            <p className="truncate text-[11px] text-slate-500">
              {productName ? `${productName} · ` : ""}
              <span className="font-mono">{sku}</span>
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-slate-400 hover:text-slate-700">
            <X className="h-5 w-5" />
          </button>
        </header>
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <p
            className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950"
            data-testid="product-3d-drawer-retired-banner"
          >
            3D &amp; Gallery Studio now lives in <strong>Edit Details</strong>. Use row{" "}
            <strong>Attach / Upload .GLB</strong> or open Edit Details → 3D &amp; Gallery Studio.
            This shim only accepts a quick .glb attach with SKU pre-filled.
          </p>
          <DropButton
            label="Attach / Upload .GLB"
            accept=".glb,model/gltf-binary"
            busy={busy}
            disabled={busy}
            onFile={(f) => void uploadGlb(f)}
            testId="upload-glb"
          />
        </div>
      </aside>
    </div>
  );
}

/** Catalog rows derived from Intake “needs media” list for matcher preview. */
export function catalogRowsFromNeedsMedia(
  products: Array<{ wooSku: string; title: string }>,
): GlbMatchCatalogRow[] {
  return products.map((p) => ({
    globalSku: p.wooSku,
    wooSku: p.wooSku,
    productName: p.title,
  }));
}
