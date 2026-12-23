"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, Upload, X } from "lucide-react";
import { useToast } from "@/app/admin/shared/ToastProvider";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import {
  IMAGE_PICKER_ACCEPT,
  IMAGE_UPLOAD_CAP_LABEL,
  uploadImageViaSignedUrl,
} from "@/lib/image-upload";
import { attachShowroomStockImage, requestVariantImageUpload } from "../actions";
import type { ShowroomPhotoTarget } from "@/server/showroom/showroom-photos";

/** Chosen by the uploader at upload time; nothing is preselected. */
const TARGET_OPTIONS: ReadonlyArray<{ value: ShowroomPhotoTarget; title: string; detail: string }> = [
  {
    value: "showroom",
    title: "Showroom only",
    detail: "Shows on showroom stock cards. The website photo is not changed.",
  },
  {
    value: "showroom_and_website",
    title: "Showroom + website",
    detail: "Also replaces the catalog photo, which goes to the website on the next import.",
  },
];

type ImageUploadModalProps = {
  isOpen: boolean;
  onClose: () => void;
  sku: string;
  variantName: string;
  /** Receives the persisted, cache-busted URL so the card renders the new photo at once. */
  onUploaded?: (imageUrl: string) => void;
};

export function ImageUploadModal({
  isOpen,
  onClose,
  sku,
  variantName,
  onUploaded,
}: ImageUploadModalProps) {
  const toast = useToast();
  const { embedToken } = useEmbedSession();
  const titleId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [target, setTarget] = useState<ShowroomPhotoTarget | null>(null);
  const targetName = useId();
  onCloseRef.current = onClose;
  pendingRef.current = pending;

  useEffect(() => {
    if (!isOpen) return;
    setMessage(null);
    setDragOver(false);
    setTarget(null);
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !pendingRef.current) onCloseRef.current();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen]);

  function fail(text: string) {
    setMessage(text);
    toast.error(text);
  }

  /**
   * P1-13: HEIC -> JPEG, signed PUT to a versioned key, then persist per the uploader's choice
   * (showroom only, or showroom + website catalog). Staff only, enforced server-side.
   * Never touches the root `{SKU}.jpg`.
   */
  async function upload(file: File, chosen: ShowroomPhotoTarget) {
    setPending(true);
    setMessage(null);
    try {
      const result = await uploadImageViaSignedUrl({
        file,
        request: (meta) => requestVariantImageUpload({ sku, embedToken, target: chosen, ...meta }),
        attach: (path) => attachShowroomStockImage({ sku, path, target: chosen, embedToken }),
      });
      if (!result.ok || !("imageUrl" in result)) {
        fail("error" in result && result.error ? result.error : "Upload failed");
        return;
      }
      toast.success(
        chosen === "showroom"
          ? `Showroom photo saved for ${sku} (website unchanged)`
          : `Photo saved for ${sku} on the showroom and the website catalog`,
      );
      onUploaded?.(result.imageUrl);
      onClose();
    } catch (error: unknown) {
      fail(error instanceof Error ? error.message : "Upload failed");
    } finally {
      setPending(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  function takeFile(file: File | undefined) {
    if (!file || pending) return;
    if (!target) {
      setMessage("Choose where this photo should show first.");
      return;
    }
    void upload(file, target);
  }

  if (!isOpen || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 max-md:items-end max-md:p-0"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !pending) onClose();
      }}
    >
      <div className="absolute inset-0 bg-slate-950/40 backdrop-blur-md" aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="image-upload-modal"
        className="relative w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-[0_24px_80px_-24px_rgba(15,23,42,0.45)] max-md:max-h-[90dvh] max-md:max-w-none max-md:overflow-y-auto max-md:rounded-b-none max-md:p-4 max-md:pb-[max(1rem,env(safe-area-inset-bottom))]"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 id={titleId} className="text-lg font-semibold tracking-tight text-slate-900">
              Add photo
            </h2>
            <p className="mt-1 break-words text-sm text-slate-600">{variantName}</p>
            <p className="mt-0.5 break-all font-mono text-xs text-slate-500">{sku}</p>
          </div>
          <button
            type="button"
            className="shrink-0 rounded-full p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40 max-md:flex max-md:h-11 max-md:w-11 max-md:items-center max-md:justify-center"
            onClick={onClose}
            disabled={pending}
            aria-label="Close"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <fieldset className="mt-5" data-testid="image-upload-target" disabled={pending}>
          <legend className="text-sm font-medium text-slate-800">Where should this photo show?</legend>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {TARGET_OPTIONS.map((option) => {
              const checked = target === option.value;
              return (
                <label
                  key={option.value}
                  data-testid={`image-upload-target-${option.value}`}
                  className={`flex min-h-11 cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition ${
                    checked
                      ? "border-[#C5A059] bg-amber-50/70 ring-1 ring-[#C5A059]"
                      : "border-slate-200 bg-white hover:border-slate-300"
                  }`}
                >
                  <input
                    type="radio"
                    name={targetName}
                    value={option.value}
                    checked={checked}
                    onChange={() => {
                      setTarget(option.value);
                      setMessage(null);
                    }}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-[#C5A059] max-md:h-5 max-md:w-5"
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-slate-900">{option.title}</span>
                    <span className="mt-0.5 block break-words text-xs text-slate-600">
                      {option.detail}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <button
          type="button"
          disabled={pending || !target}
          data-testid="image-upload-dropzone"
          onClick={() => inputRef.current?.click()}
          onDragOver={(event) => {
            event.preventDefault();
            if (!pending && target) setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragOver(false);
            takeFile(event.dataTransfer.files?.[0]);
          }}
          className={`mt-4 flex w-full flex-col items-center justify-center gap-2 rounded-2xl border border-dashed px-6 py-10 text-center transition max-md:px-4 max-md:py-8 ${
            dragOver
              ? "border-[#C5A059] bg-amber-50/60"
              : "border-slate-300 bg-slate-50 hover:border-slate-400"
          } disabled:cursor-not-allowed ${target ? "" : "opacity-60"}`}
        >
          {pending ? (
            <>
              <Loader2 className="h-8 w-8 animate-spin text-slate-500" aria-hidden="true" />
              <span className="text-sm text-slate-600">Uploading…</span>
            </>
          ) : (
            <>
              <Upload className="h-8 w-8 text-slate-400" aria-hidden="true" />
              <span className="text-sm font-medium text-slate-800">
                {target
                  ? "Drop a JPG, PNG, WebP or HEIC here, or browse"
                  : "Choose where it shows (above) first"}
              </span>
              <span className="text-xs text-slate-500" data-testid="image-upload-caps">
                {IMAGE_UPLOAD_CAP_LABEL} maximum. HEIC converts to JPEG. Saved as a new version
                and shown on this card right away.
              </span>
            </>
          )}
        </button>
        <input
          ref={inputRef}
          type="file"
          accept={IMAGE_PICKER_ACCEPT}
          className="sr-only"
          aria-label={`Upload photo for ${variantName}`}
          onChange={(event) => {
            takeFile(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
        {message ? (
          <p role="alert" data-testid="image-upload-error" className="mt-3 break-words text-sm text-rose-700">
            {message}
          </p>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
