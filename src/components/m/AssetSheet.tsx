"use client";

/**
 * Phase 2 `/m` in-DOM asset viewer (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §2.3, AC-2.6).
 *
 * Inside an installed (standalone) web app, opening an image or PDF at top level leaves the user
 * with no Back button. Every `/m` photo / PDF therefore opens in this `<dialog>` sheet instead:
 * it never changes `location`, has a >= 48px close bar, and shares through `navigator.share` with a
 * clipboard fallback.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { M_COPY } from "@/lib/m/m-copy";

export type AssetSheetItem = {
  /** Public https URL (images in Phase 2; PDFs from Phase 4). */
  url: string;
  title: string;
  kind: "image" | "pdf";
};

function isSafeAssetUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:";
  } catch {
    return false;
  }
}

export function AssetSheet({
  item,
  open,
  onClose,
}: {
  item: AssetSheetItem | null;
  open: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    if (!open) setCopied(false);
  }, [open]);

  const share = useCallback(async () => {
    if (!item) return;
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: item.title, url: item.url });
        return;
      }
    } catch {
      // user cancelled or share failed: fall through to copy
    }
    try {
      await navigator.clipboard.writeText(item.url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }, [item]);

  const safe = item && isSafeAssetUrl(item.url) ? item : null;

  return (
    <dialog
      ref={ref}
      className="m-sheet"
      aria-label={safe?.title ?? "Viewer"}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="m-sheet-inner">
        <div className="m-sheet-bar">
          <button className="m-btn" type="button" onClick={onClose}>
            {M_COPY.closeViewer}
          </button>
          <span className="m-sheet-title">{safe?.title ?? ""}</span>
          <button className="m-btn" type="button" onClick={() => void share()} disabled={!safe}>
            {copied ? M_COPY.linkCopied : M_COPY.shareFile}
          </button>
        </div>
        <div className="m-sheet-body">
          {open && safe ? (
            safe.kind === "pdf" ? (
              <iframe title={safe.title} src={safe.url} />
            ) : (
              <img src={safe.url} alt={safe.title} />
            )
          ) : null}
        </div>
      </div>
    </dialog>
  );
}

/** Thumbnail button that opens its image in the sheet (no top-level navigation). */
export function AssetThumbButton({ item, label }: { item: AssetSheetItem | null; label: string }) {
  const [open, setOpen] = useState(false);
  if (!item || !isSafeAssetUrl(item.url)) {
    return (
      <span className="m-thumb" aria-label={`${label}: no photo yet`}>
        No photo
      </span>
    );
  }
  return (
    <>
      <button
        type="button"
        className="m-thumb"
        aria-label={`View photo: ${label}`}
        onClick={() => setOpen(true)}
        data-asset-thumb="true"
      >
        <img src={item.url} alt="" loading="lazy" decoding="async" />
      </button>
      <AssetSheet item={item} open={open} onClose={() => setOpen(false)} />
    </>
  );
}
