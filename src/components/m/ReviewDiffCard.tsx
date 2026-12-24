"use client";

/**
 * Phase 4 `/m` client widgets (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §4.3).
 *
 * - `ReviewDiffCard`: before/after view with a 120–155 character count (no "..."), the price gap
 *   with a rounding vs major callout, and the Net vs Crate +4 size view.
 * - `ReviewDeck`: explicit buttons only (no swipe), batch buttons only for batch lists, an 8 s Undo
 *   toast, and the Practice Mode "what would change on the website" preview dialog.
 * - `DocShareSheetButton`, `DocsUploadForm`, `DocPublishButton`: the Docs Center openers and the
 *   upload / publish controls. PDFs open in the in-DOM `AssetSheet`, never by top-level navigation.
 *   They live in this file to hold the §4.3 17-file budget.
 *
 * Every visible string comes from `M_COPY`. Buttons are `.m-btn` (>= 48 px); inputs are `.m-input`
 * (16 px). No browser storage, no server imports, and raw error codes are never shown.
 */
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { AssetSheet, type AssetSheetItem } from "@/components/m/AssetSheet";
import { M_COPY } from "@/lib/m/m-copy";

/* -------------------------------------------------------------------------- */
/* Review                                                                     */
/* -------------------------------------------------------------------------- */

export type ReviewCardView = {
  cardId: string;
  casToken: string;
  globalSku: string;
  title: string;
  kind: "seo" | "price" | "dims" | "body";
  before: string | null;
  proposed: string | null;
  website: string | null;
  operatorLocked: boolean;
  proposedChars: number | null;
  lengthOk: boolean | null;
  priceGap: string | null;
  priceGapKind: "rounding" | "major" | null;
  netDims: string | null;
  crateDims: string | null;
  groupSkus: string[];
  previewWhen: "hub_now" | "next_website_push" | "decision_only";
};

export type ReviewDecisionOption = { decision: string; label: string };

export function ReviewDiffCard({ card }: { card: ReviewCardView }) {
  return (
    <div data-review-card={card.cardId} data-kind={card.kind}>
      <h3 className="m-subtitle" style={{ marginBottom: 4, overflowWrap: "anywhere" }}>
        {card.title}
      </h3>
      <p className="m-muted" style={{ marginBottom: 8, overflowWrap: "anywhere" }}>
        {card.globalSku}
      </p>
      {card.operatorLocked ? (
        <p className="m-notice" data-tone="warn" data-review-locked="true" style={{ marginBottom: 8 }}>
          {M_COPY.reviewLockedByOperator}
        </p>
      ) : null}

      {card.kind === "seo" ? (
        <div style={{ display: "grid", gap: 8 }}>
          <div>
            <strong>{M_COPY.reviewNow}</strong>
            <p className="m-muted" style={{ overflowWrap: "anywhere" }}>{card.before}</p>
          </div>
          <div>
            <strong>{M_COPY.reviewProposed}</strong>
            <p style={{ overflowWrap: "anywhere" }}>{card.proposed}</p>
            {card.proposedChars != null ? (
              <p className={card.lengthOk ? "m-tone-green" : "m-tone-amber"} data-char-count={card.proposedChars}>
                {card.proposedChars} {M_COPY.reviewCharactersSuffix} ·{" "}
                {card.lengthOk ? M_COPY.reviewLengthOk : M_COPY.reviewLengthNeedsPerson}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      {card.kind === "price" ? (
        <div style={{ display: "grid", gap: 6 }}>
          <p>
            <strong>{M_COPY.reviewHub}:</strong> {card.before ?? "—"}
          </p>
          <p>
            <strong>{M_COPY.reviewWebsite}:</strong> {card.website ?? "—"}
          </p>
          {card.priceGap ? (
            <p
              className={card.priceGapKind === "major" ? "m-tone-red" : "m-tone-amber"}
              data-price-gap={card.priceGapKind ?? "none"}
            >
              {M_COPY.reviewPriceGapLabel}: {card.priceGap} ·{" "}
              {card.priceGapKind === "major" ? M_COPY.reviewPriceMajorCallout : M_COPY.reviewPriceRoundingCallout}
            </p>
          ) : null}
          <p className="m-muted">{M_COPY.reviewPriceRecordOnly}</p>
        </div>
      ) : null}

      {card.kind === "dims" ? (
        <div style={{ display: "grid", gap: 6 }} data-dims-view="net-vs-crate">
          <p>
            <strong>{M_COPY.reviewFurnitureSize}:</strong> {card.netDims ?? "—"}
          </p>
          <p>
            <strong>{M_COPY.reviewWebsiteShows}:</strong> {card.crateDims ?? "—"}
          </p>
          <p className="m-muted">{M_COPY.reviewCrateNote}</p>
        </div>
      ) : null}

      {card.kind === "body" ? (
        <div>
          <strong>{M_COPY.reviewGroupSkus}</strong>
          <p className="m-muted" style={{ overflowWrap: "anywhere" }}>{card.groupSkus.join(", ")}</p>
        </div>
      ) : null}
    </div>
  );
}

type DeckNotice = { tone: "ok" | "warn" | "err"; text: string } | null;

const UNDO_WINDOW_MS = 8000;

function messageForStatus(status: number): string {
  if (status === 409) return M_COPY.reviewConflict;
  if (status === 403) return M_COPY.reviewNotApprover;
  if (status === 413) return M_COPY.reviewRequestTooLarge;
  if (status === 423) return M_COPY.reviewWritesPaused;
  if (status === 422) return M_COPY.reviewInvalidRequest;
  if (status === 401) return M_COPY.captureSignInAgain;
  return M_COPY.reviewErrorGeneric;
}

async function postDecide(body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch("/api/m/review/decide", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    credentials: "same-origin",
  });
  let json: Record<string, unknown> = {};
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    json = {};
  }
  return { status: res.status, json };
}

export function ReviewDeck({
  bucket,
  cards: initialCards,
  decisions,
  batchEligible,
  canDecide,
  practiceMode,
  initialPreviewOpen = false,
}: {
  bucket: string;
  cards: ReviewCardView[];
  decisions: ReviewDecisionOption[];
  batchEligible: boolean;
  /** Writes on AND verified approver. Otherwise the deck is read-only. */
  canDecide: boolean;
  practiceMode: boolean;
  initialPreviewOpen?: boolean;
}) {
  const router = useRouter();
  const [cards, setCards] = useState(initialCards);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<DeckNotice>(null);
  const [undo, setUndo] = useState<{ batchId: string } | null>(null);
  const [previewOpen, setPreviewOpen] = useState(initialPreviewOpen);
  const previewRef = useRef<HTMLDialogElement>(null);

  useEffect(() => setCards(initialCards), [initialCards]);

  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(null), UNDO_WINDOW_MS);
    return () => clearTimeout(timer);
  }, [undo]);

  useEffect(() => {
    const dialog = previewRef.current;
    if (!dialog) return;
    if (previewOpen && !dialog.open) dialog.showModal();
    if (!previewOpen && dialog.open) dialog.close();
  }, [previewOpen]);

  const decide = useCallback(
    async (decision: string, targets: ReviewCardView[]) => {
      if (!canDecide || targets.length === 0 || busy) return;
      setBusy(true);
      setNotice({ tone: "ok", text: M_COPY.reviewSaving });
      try {
        const { status, json } = await postDecide({
          bucket,
          decision,
          cardIds: targets.map((c) => c.cardId),
          casTokens: Object.fromEntries(targets.map((c) => [c.cardId, c.casToken])),
        });
        if (status === 200 && json.ok === true && typeof json.batchId === "string") {
          const done = new Set(targets.map((c) => c.cardId));
          setCards((prev) => prev.filter((c) => !done.has(c.cardId)));
          setUndo({ batchId: json.batchId });
          setNotice({ tone: "ok", text: M_COPY.reviewSaved });
        } else {
          const text = typeof json.message === "string" && json.message ? json.message : messageForStatus(status);
          setNotice({ tone: status === 409 ? "warn" : "err", text });
        }
      } catch {
        setNotice({ tone: "err", text: M_COPY.reviewErrorGeneric });
      } finally {
        setBusy(false);
      }
    },
    [bucket, busy, canDecide],
  );

  const runUndo = useCallback(async () => {
    if (!undo || busy) return;
    setBusy(true);
    try {
      const { status, json } = await postDecide({ action: "undo", batchId: undo.batchId });
      if (status === 200 && json.ok === true) {
        setNotice({ tone: "ok", text: M_COPY.reviewUndone });
        setUndo(null);
        router.refresh();
      } else {
        setNotice({ tone: "err", text: M_COPY.reviewUndoFailed });
      }
    } catch {
      setNotice({ tone: "err", text: M_COPY.reviewUndoFailed });
    } finally {
      setBusy(false);
    }
  }, [busy, router, undo]);

  const previewLabel = (when: ReviewCardView["previewWhen"]) =>
    when === "hub_now"
      ? M_COPY.reviewPreviewHubNow
      : when === "next_website_push"
        ? M_COPY.reviewPreviewNextPush
        : M_COPY.reviewPreviewDecisionOnly;

  return (
    <div style={{ display: "grid", gap: 12 }} data-review-deck={bucket}>
      <div className="m-row">
        <button className="m-btn" type="button" onClick={() => setPreviewOpen(true)} data-review-preview-open="true">
          {M_COPY.reviewPreviewButton}
        </button>
        {canDecide && batchEligible && cards.length > 1
          ? decisions.map((d) => (
              <button
                key={`batch-${d.decision}`}
                className="m-btn"
                type="button"
                disabled={busy}
                data-review-batch={d.decision}
                onClick={() => void decide(d.decision, cards.filter((c) => !(d.decision === "approve" && c.operatorLocked)))}
              >
                {d.label} {M_COPY.reviewBatchSuffix}
              </button>
            ))
          : null}
      </div>

      {notice ? (
        <p className="m-notice" data-tone={notice.tone === "ok" ? undefined : notice.tone} role="status">
          {notice.text}
        </p>
      ) : null}

      {cards.length === 0 ? <p className="m-muted">{M_COPY.reviewEmptyBucket}</p> : null}

      {cards.map((card) => (
        <section key={card.cardId} className="m-card" aria-label={card.title}>
          <ReviewDiffCard card={card} />
          {canDecide ? (
            <div className="m-row" style={{ marginTop: 12 }}>
              {decisions.map((d) => (
                <button
                  key={d.decision}
                  className="m-btn"
                  type="button"
                  data-variant={d.decision === "approve" || d.decision === "hub_right" ? "primary" : undefined}
                  disabled={busy || (d.decision === "approve" && card.operatorLocked)}
                  data-review-decision={d.decision}
                  onClick={() => void decide(d.decision, [card])}
                >
                  {d.label}
                </button>
              ))}
            </div>
          ) : null}
        </section>
      ))}

      {undo ? (
        <div
          className="m-notice"
          role="status"
          data-review-undo-toast="true"
          style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}
        >
          <span>{M_COPY.reviewSaved}</span>
          <button className="m-btn" type="button" onClick={() => void runUndo()} disabled={busy}>
            {M_COPY.reviewUndo}
          </button>
        </div>
      ) : null}

      <dialog
        ref={previewRef}
        className="m-sheet"
        aria-label={M_COPY.reviewPreviewTitle}
        data-review-preview="true"
        onClose={() => setPreviewOpen(false)}
        onCancel={(e) => {
          e.preventDefault();
          setPreviewOpen(false);
        }}
      >
        <div className="m-sheet-inner">
          <div className="m-sheet-bar">
            <button className="m-btn" type="button" onClick={() => setPreviewOpen(false)}>
              {M_COPY.closeViewer}
            </button>
            <span className="m-sheet-title">{M_COPY.reviewPreviewTitle}</span>
          </div>
          <div style={{ padding: 16, display: "grid", gap: 12, overflowY: "auto" }}>
            <span className="m-pill" data-practice-mode={practiceMode ? "true" : "false"}>
              {practiceMode ? M_COPY.publishPracticeMode : M_COPY.publishLiveMode}
            </span>
            <p className="m-muted">{practiceMode ? M_COPY.publishPracticeDetail : M_COPY.publishLiveDetail}</p>
            {cards.length === 0 ? <p className="m-muted">{M_COPY.reviewPreviewEmpty}</p> : null}
            <ul className="m-list" style={{ gap: 8 }}>
              {cards.map((card) => (
                <li key={`preview-${card.cardId}`} className="m-card" data-preview-when={card.previewWhen}>
                  <strong style={{ overflowWrap: "anywhere" }}>{card.globalSku}</strong>
                  <p className="m-muted">{previewLabel(card.previewWhen)}</p>
                  {card.previewWhen !== "decision_only" ? (
                    <p style={{ overflowWrap: "anywhere" }}>
                      {(card.kind === "dims" ? card.crateDims : card.before) ?? "—"} →{" "}
                      {(card.kind === "dims" ? card.netDims : card.proposed) ?? "—"}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </dialog>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Docs Center                                                                */
/* -------------------------------------------------------------------------- */

function absoluteUrl(path: string): string {
  if (typeof window === "undefined") return path;
  return new URL(path, window.location.origin).toString();
}

/** Opens a PDF in the in-DOM `AssetSheet`; customer PDFs also get a share-link button. */
export function DocShareSheetButton({
  title,
  viewPath,
  sharePath,
}: {
  title: string;
  viewPath: string;
  sharePath: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [item, setItem] = useState<AssetSheetItem | null>(null);
  const [copied, setCopied] = useState(false);

  const openSheet = useCallback(() => {
    setItem({ url: absoluteUrl(sharePath ?? viewPath), title, kind: "pdf" });
    setOpen(true);
  }, [sharePath, title, viewPath]);

  const share = useCallback(async () => {
    if (!sharePath) return;
    const url = absoluteUrl(sharePath);
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title, url });
        return;
      }
    } catch {
      // cancelled or unavailable: fall through to copy
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }, [sharePath, title]);

  return (
    <div className="m-row">
      <button className="m-btn" type="button" onClick={openSheet} data-doc-open="true">
        {M_COPY.docsOpen}
      </button>
      {sharePath ? (
        <button className="m-btn" type="button" onClick={() => void share()} data-doc-share="true">
          {copied ? M_COPY.linkCopied : M_COPY.docsShareLink}
        </button>
      ) : null}
      <AssetSheet item={item} open={open} onClose={() => setOpen(false)} />
    </div>
  );
}

type DocsApiResult = { status: number; json: Record<string, unknown> };

async function postDocs(body: Record<string, unknown>): Promise<DocsApiResult> {
  const res = await fetch("/api/m/docs/customer", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    credentials: "same-origin",
  });
  let json: Record<string, unknown> = {};
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    json = {};
  }
  return { status: res.status, json };
}

function docsMessage(result: DocsApiResult): string {
  if (typeof result.json.message === "string" && result.json.message) return result.json.message;
  if (result.status === 423) return M_COPY.docsPickerPaused;
  if (result.status === 403) return M_COPY.docsErrorEditorRequired;
  if (result.status === 409) return M_COPY.docsPublishConflict;
  if (result.status === 413) return M_COPY.docsRequestTooLarge;
  if (result.status === 401) return M_COPY.captureSignInAgain;
  return M_COPY.docsErrorGeneric;
}

const DOC_MAX_BYTES = 25 * 1024 * 1024;

export function DocsUploadForm({
  documentTypes,
  collections,
}: {
  documentTypes: Array<{ value: string; label: string }>;
  collections: string[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<DeckNotice>(null);

  const onSubmit = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (busy) return;
      const form = event.currentTarget;
      const data = new FormData(form);
      const file = data.get("file");
      const title = String(data.get("title") ?? "").trim();
      if (!(file instanceof File) || !/\.pdf$/i.test(file.name) || (file.type && file.type !== "application/pdf")) {
        setNotice({ tone: "err", text: M_COPY.docsErrorPdfOnly });
        return;
      }
      if (file.size > DOC_MAX_BYTES) {
        setNotice({ tone: "err", text: M_COPY.docsErrorTooLarge });
        return;
      }
      setBusy(true);
      setNotice({ tone: "ok", text: M_COPY.docsUploading });
      try {
        const signed = await postDocs({ action: "sign-upload", filename: file.name, byteSize: file.size });
        if (signed.status !== 200 || typeof signed.json.signedUrl !== "string") {
          setNotice({ tone: "err", text: docsMessage(signed) });
          return;
        }
        const put = await fetch(signed.json.signedUrl, {
          method: "PUT",
          headers: { "content-type": "application/pdf" },
          body: file,
        });
        if (!put.ok) {
          setNotice({ tone: "err", text: M_COPY.docsErrorGeneric });
          return;
        }
        const draft = await postDocs({
          action: "create-draft",
          documentId: signed.json.documentId,
          storagePath: signed.json.storagePath,
          filename: file.name,
          byteSize: file.size,
          title,
          documentType: String(data.get("documentType") ?? "other"),
          collectionLabel: String(data.get("collectionLabel") ?? "") || null,
        });
        if (draft.status !== 200) {
          setNotice({ tone: "err", text: docsMessage(draft) });
          return;
        }
        form.reset();
        setNotice({ tone: "ok", text: M_COPY.docsUploadSaved });
        router.refresh();
      } catch {
        setNotice({ tone: "err", text: M_COPY.docsErrorGeneric });
      } finally {
        setBusy(false);
      }
    },
    [busy, router],
  );

  return (
    <form onSubmit={(e) => void onSubmit(e)} style={{ display: "grid", gap: 12 }} data-docs-upload="true">
      <div>
        <label className="m-label" htmlFor="m-docs-title">
          {M_COPY.docsUploadTitleLabel}
        </label>
        <input id="m-docs-title" className="m-input" name="title" required maxLength={160} />
      </div>
      <div>
        <label className="m-label" htmlFor="m-docs-type">
          {M_COPY.docsUploadTypeLabel}
        </label>
        <select id="m-docs-type" className="m-input" name="documentType" defaultValue="care_guide">
          {documentTypes.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label className="m-label" htmlFor="m-docs-collection">
          {M_COPY.docsUploadCollectionLabel}
        </label>
        <select id="m-docs-collection" className="m-input" name="collectionLabel" defaultValue="">
          <option value="">{M_COPY.docsUploadCollectionNone}</option>
          {collections.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label className="m-label" htmlFor="m-docs-file">
          {M_COPY.docsUploadFileLabel}
        </label>
        <input id="m-docs-file" className="m-input" type="file" name="file" accept="application/pdf" required />
      </div>
      <button className="m-btn" data-variant="primary" data-block="true" type="submit" disabled={busy}>
        {M_COPY.docsUploadSubmit}
      </button>
      {notice ? (
        <p className="m-notice" data-tone={notice.tone === "ok" ? undefined : notice.tone} role="status">
          {notice.text}
        </p>
      ) : null}
    </form>
  );
}

export function DocPublishButton({ documentId, versionNumber }: { documentId: string; versionNumber: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<DeckNotice>(null);
  const publish = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const out = await postDocs({ action: "publish", documentId, expectedVersion: versionNumber });
      if (out.status === 200) {
        setNotice({ tone: "ok", text: M_COPY.docsPublished });
        router.refresh();
      } else {
        setNotice({ tone: out.status === 409 ? "warn" : "err", text: docsMessage(out) });
      }
    } catch {
      setNotice({ tone: "err", text: M_COPY.docsErrorGeneric });
    } finally {
      setBusy(false);
    }
  }, [busy, documentId, router, versionNumber]);
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <button className="m-btn" type="button" onClick={() => void publish()} disabled={busy} data-doc-publish="true">
        {M_COPY.docsPublish}
      </button>
      {notice ? (
        <p className="m-notice" data-tone={notice.tone === "ok" ? undefined : notice.tone} role="status">
          {notice.text}
        </p>
      ) : null}
    </div>
  );
}
