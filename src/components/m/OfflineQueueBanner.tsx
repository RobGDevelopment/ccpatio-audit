"use client";

/**
 * Phase 5 client components (co-located to stay inside the 16-file manifest budget):
 * - `OfflineQueueBanner`: mounted in `/m/layout.tsx`. Watches `online` / `visibilitychange`,
 *   runs single-flight ordered replay, shows plain-English queue status, and purges the
 *   IndexedDB queue whenever `/m/login` renders (sign-out & session expiry, AC-5.9).
 * - `DeliveryOrderOpsClient`: QC checklist card, tape-measure crate audit card, private proof
 *   photo capture card, and customer status update card with confirmation `<dialog>`.
 *
 * Strictly no server imports, internal brand config imports, or web-storage usage.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { AssetSheet, type AssetSheetItem } from "@/components/m/AssetSheet";
import { detectHeicBrand } from "@/lib/camera/quality-thresholds";
import { HEIC_UNSUPPORTED_MESSAGE, putFileToSignedUrl } from "@/lib/image-upload";
import { M_COPY } from "@/lib/m/m-copy";
import {
  getBrowserOfflineQueue,
  requestPersistentQueueStorage,
  type OfflineActionKind,
  type PendingMobileAction,
  type QueueReplayOutcome,
} from "@/lib/m/offline-queue";

const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);

async function sendQueuedAction(action: PendingMobileAction): Promise<QueueReplayOutcome> {
  try {
    const res = await fetch(`/api/m/delivery/${encodeURIComponent(action.wooOrderId)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      body: JSON.stringify({
        action: action.action,
        clientKey: action.clientKey,
        payload: action.payload,
      }),
    });
    if (res.ok) return { kind: "done" };
    if (RETRYABLE_STATUSES.has(res.status) || res.status >= 500) {
      return { kind: "retry", error: M_COPY.ordersSaveFailed };
    }
    if (res.status === 401) {
      return { kind: "retry", error: M_COPY.captureSignInAgain };
    }
    return { kind: "drop", error: M_COPY.ordersInvalidRequest };
  } catch {
    return { kind: "retry", error: M_COPY.ordersOfflineQueued };
  }
}

export function OfflineQueueBanner() {
  const pathname = usePathname() ?? "";
  const isLoginRoute = pathname === "/m/login" || pathname.startsWith("/m/login/");
  const [pendingCount, setPendingCount] = useState(0);
  const [online, setOnline] = useState(true);
  const [sending, setSending] = useState(false);

  const refreshCount = useCallback(async () => {
    try {
      const queue = getBrowserOfflineQueue();
      setPendingCount(await queue.count());
    } catch {
      setPendingCount(0);
    }
  }, []);

  const triggerReplay = useCallback(async () => {
    if (isLoginRoute) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    const queue = getBrowserOfflineQueue();
    const count = await queue.count().catch(() => 0);
    if (count === 0) {
      setPendingCount(0);
      return;
    }
    setSending(true);
    try {
      const result = await queue.replayAll(sendQueuedAction);
      setPendingCount(result.remaining);
    } finally {
      setSending(false);
    }
  }, [isLoginRoute]);

  // AC-5.9: purge offline queue whenever /m/login renders (signOutAction or session expiry).
  useEffect(() => {
    const queue = getBrowserOfflineQueue();
    if (isLoginRoute) {
      void queue.clear().then(() => setPendingCount(0)).catch(() => setPendingCount(0));
    }
  }, [isLoginRoute]);

  useEffect(() => {
    if (typeof navigator !== "undefined") setOnline(navigator.onLine !== false);
    requestPersistentQueueStorage();
    const queue = getBrowserOfflineQueue();
    const unsub = queue.subscribe(() => {
      void refreshCount();
    });
    void refreshCount();

    const onOnline = () => {
      setOnline(true);
      void triggerReplay();
    };
    const onOffline = () => {
      setOnline(false);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible" && navigator.onLine !== false) {
        void triggerReplay();
      }
    };

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      unsub();
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refreshCount, triggerReplay]);

  if (isLoginRoute || (online && pendingCount === 0)) return null;

  const headline = sending
    ? M_COPY.ordersOfflineSending
    : pendingCount === 1
      ? M_COPY.ordersOfflineBannerSingle
      : pendingCount > 1
        ? `${pendingCount} ${M_COPY.ordersOfflineBannerPlural}`
        : M_COPY.ordersOfflineBannerOfflineOnly;

  return (
    <div
      className="m-notice"
      data-tone="warn"
      data-m-offline-banner="true"
      data-pending-count={pendingCount}
      role="status"
      style={{
        maxWidth: 640,
        margin: "0 auto 12px",
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
      }}
    >
      <span style={{ fontWeight: 700, overflowWrap: "anywhere" }}>{headline}</span>
      {pendingCount > 0 ? (
        <button
          type="button"
          className="m-btn"
          disabled={sending || !online}
          onClick={() => void triggerReplay()}
        >
          {M_COPY.ordersOfflineTapToSend}
        </button>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Order Detail Operations Client                                             */
/* -------------------------------------------------------------------------- */

export type DeliverySolverSummary = {
  unitCount: number;
  lengthIn: number;
  widthIn: number;
  heightIn: number;
  totalWeightLb: number;
};

export type DeliveryProofItem = {
  id: string;
  proofStage: "pre_release_qc" | "dock_staged" | "delivered_placed" | "assembly_complete";
  pixelWidth: number;
  pixelHeight: number;
  capturedAt: string;
  signedUrl: string | null;
};

type BannerState = { tone: "info" | "warn" | "err"; text: string } | null;

const PROOF_STAGE_LABEL_MAP: Record<DeliveryProofItem["proofStage"], string> = {
  pre_release_qc: M_COPY.ordersProofStagePreRelease,
  dock_staged: M_COPY.ordersProofStageDockStaged,
  delivered_placed: M_COPY.ordersProofStageDelivered,
  assembly_complete: M_COPY.ordersProofStageAssembly,
};

function mintClientKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function formatDelta(actual: number, expected: number, unit: string): string {
  const diff = Math.round((actual - expected) * 10) / 10;
  const sign = diff > 0 ? "+" : "";
  return `${sign}${diff} ${unit}`;
}

export function DeliveryOrderOpsClient({
  wooOrderId,
  writeMode,
  hasGhlContact,
  solverLegacy,
  solverAuto,
  statusPreviewBody,
  statusPreviewSubject,
  proofs,
  initialConfirmOpen = false,
}: {
  wooOrderId: string;
  writeMode: "log" | "live";
  hasGhlContact: boolean;
  solverLegacy: DeliverySolverSummary;
  solverAuto: DeliverySolverSummary;
  statusPreviewBody: string;
  statusPreviewSubject: string;
  proofs: DeliveryProofItem[];
  initialConfirmOpen?: boolean;
}) {
  // QC Checklist state
  const [weldFinishOk, setWeldFinishOk] = useState(false);
  const [cushionsOk, setCushionsOk] = useState(false);
  const [stoneTopOk, setStoneTopOk] = useState(false);
  const [hardwareCoversOk, setHardwareCoversOk] = useState(false);
  const [qcBusy, setQcBusy] = useState(false);
  const [qcNotice, setQcNotice] = useState<BannerState>(null);

  // Crate audit state
  const [actualLength, setActualLength] = useState(
    solverAuto.lengthIn > 0 ? String(solverAuto.lengthIn) : "",
  );
  const [actualWidth, setActualWidth] = useState(
    solverAuto.widthIn > 0 ? String(solverAuto.widthIn) : "",
  );
  const [actualHeight, setActualHeight] = useState(
    solverAuto.heightIn > 0 ? String(solverAuto.heightIn) : "",
  );
  const [actualWeight, setActualWeight] = useState(
    solverAuto.totalWeightLb > 0 ? String(solverAuto.totalWeightLb) : "",
  );
  const [crateBusy, setCrateBusy] = useState(false);
  const [crateNotice, setCrateNotice] = useState<BannerState>(null);

  // Proof photo state
  const [proofStage, setProofStage] = useState<DeliveryProofItem["proofStage"]>("delivered_placed");
  const [proofBusy, setProofBusy] = useState(false);
  const [proofNotice, setProofNotice] = useState<BannerState>(null);
  const [viewerItem, setViewerItem] = useState<AssetSheetItem | null>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const libraryInputRef = useRef<HTMLInputElement>(null);

  // Status update + confirm sheet state
  const [channel, setChannel] = useState<"auto" | "sms" | "email">("auto");
  const [confirmOpen, setConfirmOpen] = useState(initialConfirmOpen);
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusNotice, setStatusNotice] = useState<BannerState>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (confirmOpen && !dialog.open) dialog.showModal();
    if (!confirmOpen && dialog.open) dialog.close();
  }, [confirmOpen]);

  const postOrQueue = useCallback(
    async (
      action: OfflineActionKind,
      payload: Record<string, unknown>,
    ): Promise<BannerState> => {
      const clientKey = mintClientKey();
      const queue = getBrowserOfflineQueue();

      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        await queue.enqueue({ wooOrderId, action, payload, clientKey });
        return { tone: "warn", text: M_COPY.ordersOfflineQueued };
      }

      try {
        const res = await fetch(`/api/m/delivery/${encodeURIComponent(wooOrderId)}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          cache: "no-store",
          body: JSON.stringify({ action, clientKey, payload }),
        });
        let message = "";
        try {
          const json = (await res.json()) as { message?: unknown };
          message = typeof json.message === "string" ? json.message : "";
        } catch {
          message = "";
        }
        if (res.ok) {
          return { tone: "info", text: message || M_COPY.ordersQcSaved };
        }
        if (res.status === 401) {
          return { tone: "err", text: M_COPY.captureSignInAgain };
        }
        return { tone: "err", text: message || M_COPY.ordersSaveFailed };
      } catch {
        await queue.enqueue({ wooOrderId, action, payload, clientKey });
        return { tone: "warn", text: M_COPY.ordersOfflineQueued };
      }
    },
    [wooOrderId],
  );

  const handleSaveQc = async () => {
    setQcBusy(true);
    setQcNotice(null);
    try {
      const notice = await postOrQueue("qc", {
        weldFinishOk,
        cushionsOk,
        stoneTopOk,
        hardwareCoversOk,
      });
      setQcNotice(notice);
    } finally {
      setQcBusy(false);
    }
  };

  const handleSaveCrate = async () => {
    const l = actualLength.trim() !== "" ? Number(actualLength) : Number.NaN;
    const w = actualWidth.trim() !== "" ? Number(actualWidth) : Number.NaN;
    const h = actualHeight.trim() !== "" ? Number(actualHeight) : Number.NaN;
    const wt = actualWeight.trim() !== "" ? Number(actualWeight) : Number.NaN;
    if (
      !Number.isFinite(l) || l <= 0 || l > 300 ||
      !Number.isFinite(w) || w <= 0 || w > 150 ||
      !Number.isFinite(h) || h <= 0 || h > 150 ||
      !Number.isFinite(wt) || wt <= 0 || wt > 5000
    ) {
      setCrateNotice({ tone: "err", text: M_COPY.ordersInvalidRequest });
      return;
    }
    setCrateBusy(true);
    setCrateNotice(null);
    try {
      const notice = await postOrQueue("crate", {
        actualLengthIn: l,
        actualWidthIn: w,
        actualHeightIn: h,
        actualWeightLbs: wt,
      });
      setCrateNotice(notice);
    } finally {
      setCrateBusy(false);
    }
  };

  const handleProofFile = async (file: File | null) => {
    if (!file) return;
    setProofBusy(true);
    setProofNotice(null);
    try {
      const header = new Uint8Array(await file.slice(0, 32).arrayBuffer());
      if (detectHeicBrand(header) || /^image\/hei[cf]/i.test(file.type)) {
        setProofNotice({ tone: "err", text: HEIC_UNSUPPORTED_MESSAGE });
        return;
      }
      if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
        setProofNotice({ tone: "err", text: M_COPY.captureSwatchError415 });
        return;
      }

      const clientCaptureUuid = mintClientKey();
      if (writeMode !== "live") {
        const res = await fetch(`/api/m/delivery/${encodeURIComponent(wooOrderId)}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          cache: "no-store",
          body: JSON.stringify({
            action: "proof",
            clientKey: clientCaptureUuid,
            payload: { proofStage },
          }),
        });
        const json = (await res.json().catch(() => ({}))) as { message?: unknown };
        setProofNotice({
          tone: res.ok ? "info" : "err",
          text: typeof json.message === "string" ? json.message : M_COPY.ordersProofPreviewSaved,
        });
        return;
      }

      const signRes = await fetch("/api/m/photos/sign", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify({
          target: "proof",
          wooOrderId,
          clientCaptureUuid,
          mime: file.type,
          byteSize: file.size,
        }),
      });
      const signJson = (await signRes.json().catch(() => ({}))) as {
        signedUrl?: unknown;
        message?: unknown;
      };
      if (!signRes.ok || typeof signJson.signedUrl !== "string") {
        setProofNotice({
          tone: "err",
          text: typeof signJson.message === "string" ? signJson.message : M_COPY.captureUploadFailed,
        });
        return;
      }

      await putFileToSignedUrl(signJson.signedUrl, file, file.type);

      const commitRes = await fetch(`/api/m/delivery/${encodeURIComponent(wooOrderId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify({
          action: "proof",
          clientKey: clientCaptureUuid,
          payload: { proofStage },
        }),
      });
      const commitJson = (await commitRes.json().catch(() => ({}))) as { message?: unknown };
      setProofNotice({
        tone: commitRes.ok ? "info" : "err",
        text: typeof commitJson.message === "string" ? commitJson.message : M_COPY.ordersProofSaved,
      });
    } catch {
      setProofNotice({ tone: "err", text: M_COPY.captureUploadFailed });
    } finally {
      setProofBusy(false);
      if (cameraInputRef.current) cameraInputRef.current.value = "";
      if (libraryInputRef.current) libraryInputRef.current.value = "";
    }
  };

  const handleConfirmSendStatus = async () => {
    setStatusBusy(true);
    setStatusNotice(null);
    try {
      const notice = await postOrQueue("status", { channel, confirmed: true });
      setStatusNotice(notice);
      setConfirmOpen(false);
    } finally {
      setStatusBusy(false);
    }
  };

  const numL = Number(actualLength);
  const numW = Number(actualWidth);
  const numH = Number(actualHeight);
  const numWt = Number(actualWeight);
  const validActual =
    Number.isFinite(numL) && numL > 0 &&
    Number.isFinite(numW) && numW > 0 &&
    Number.isFinite(numH) && numH > 0 &&
    Number.isFinite(numWt) && numWt > 0;

  return (
    <>
      <section className="m-card" data-m-qc-card="true" aria-labelledby="m-qc-heading">
        <h2 id="m-qc-heading" className="m-subtitle">{M_COPY.ordersQcTitle}</h2>
        <p className="m-muted" style={{ marginBottom: 8 }}>{M_COPY.ordersQcSubtitle}</p>
        <div style={{ display: "grid", gap: 4 }}>
          <label className="m-check">
            <input type="checkbox" checked={weldFinishOk} onChange={(e) => setWeldFinishOk(e.target.checked)} />
            <span>{M_COPY.ordersQcWeldFinish}</span>
          </label>
          <label className="m-check">
            <input type="checkbox" checked={cushionsOk} onChange={(e) => setCushionsOk(e.target.checked)} />
            <span>{M_COPY.ordersQcCushions}</span>
          </label>
          <label className="m-check">
            <input type="checkbox" checked={stoneTopOk} onChange={(e) => setStoneTopOk(e.target.checked)} />
            <span>{M_COPY.ordersQcStoneTop}</span>
          </label>
          <label className="m-check">
            <input type="checkbox" checked={hardwareCoversOk} onChange={(e) => setHardwareCoversOk(e.target.checked)} />
            <span>{M_COPY.ordersQcHardwareCovers}</span>
          </label>
        </div>
        {qcNotice ? (
          <p className="m-notice" data-tone={qcNotice.tone} style={{ marginTop: 10 }}>
            {qcNotice.text}
          </p>
        ) : null}
        <button
          type="button"
          className="m-btn"
          data-variant="primary"
          data-block="true"
          data-testid="qc-save-btn"
          disabled={qcBusy}
          style={{ marginTop: 12 }}
          onClick={() => void handleSaveQc()}
        >
          {M_COPY.ordersQcSave}
        </button>
      </section>

      <section className="m-card" data-m-crate-card="true" aria-labelledby="m-crate-heading">
        <h2 id="m-crate-heading" className="m-subtitle">{M_COPY.ordersCrateTitle}</h2>
        <p className="m-muted" style={{ marginBottom: 12 }}>{M_COPY.ordersCrateSubtitle}</p>

        {solverAuto.unitCount > 0 ? (
          <div
            data-m-solver-compare="true"
            style={{
              display: "grid",
              gap: 8,
              padding: 12,
              borderRadius: 12,
              border: "1px solid var(--m-border-strong)",
              background: "var(--m-bg-elevated)",
              marginBottom: 12,
            }}
          >
            <div>
              <strong>{M_COPY.ordersCrateLegacyLabel}:</strong>{" "}
              {solverLegacy.lengthIn}×{solverLegacy.widthIn}×{solverLegacy.heightIn} in · {solverLegacy.totalWeightLb} lb
            </div>
            <div>
              <strong>{M_COPY.ordersCrateAutoLabel}:</strong>{" "}
              {solverAuto.lengthIn}×{solverAuto.widthIn}×{solverAuto.heightIn} in · {solverAuto.totalWeightLb} lb
            </div>
            {validActual ? (
              <div className="m-muted" data-m-solver-delta="true">
                <strong>{M_COPY.ordersCrateDeltaLabel} (auto):</strong>{" "}
                L {formatDelta(numL, solverAuto.lengthIn, "in")} ·{" "}
                W {formatDelta(numW, solverAuto.widthIn, "in")} ·{" "}
                H {formatDelta(numH, solverAuto.heightIn, "in")} ·{" "}
                Wt {formatDelta(numWt, solverAuto.totalWeightLb, "lb")}
              </div>
            ) : null}
          </div>
        ) : (
          <p className="m-notice" style={{ marginBottom: 12 }}>
            {M_COPY.ordersCrateNoSolverUnits}
          </p>
        )}

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <div>
            <label className="m-label" htmlFor="crate-len">{M_COPY.ordersCrateLengthLabel}</label>
            <input
              id="crate-len"
              className="m-input"
              type="number"
              inputMode="decimal"
              value={actualLength}
              onChange={(e) => setActualLength(e.target.value)}
            />
          </div>
          <div>
            <label className="m-label" htmlFor="crate-wid">{M_COPY.ordersCrateWidthLabel}</label>
            <input
              id="crate-wid"
              className="m-input"
              type="number"
              inputMode="decimal"
              value={actualWidth}
              onChange={(e) => setActualWidth(e.target.value)}
            />
          </div>
          <div>
            <label className="m-label" htmlFor="crate-hgt">{M_COPY.ordersCrateHeightLabel}</label>
            <input
              id="crate-hgt"
              className="m-input"
              type="number"
              inputMode="decimal"
              value={actualHeight}
              onChange={(e) => setActualHeight(e.target.value)}
            />
          </div>
          <div>
            <label className="m-label" htmlFor="crate-wgt">{M_COPY.ordersCrateWeightLabel}</label>
            <input
              id="crate-wgt"
              className="m-input"
              type="number"
              inputMode="decimal"
              value={actualWeight}
              onChange={(e) => setActualWeight(e.target.value)}
            />
          </div>
        </div>
        {crateNotice ? (
          <p className="m-notice" data-tone={crateNotice.tone} style={{ marginTop: 10 }}>
            {crateNotice.text}
          </p>
        ) : null}
        <button
          type="button"
          className="m-btn"
          data-block="true"
          disabled={crateBusy}
          style={{ marginTop: 12 }}
          onClick={() => void handleSaveCrate()}
        >
          {M_COPY.ordersCrateSave}
        </button>
      </section>

      <section className="m-card" data-m-proof-card="true" aria-labelledby="m-proof-heading">
        <h2 id="m-proof-heading" className="m-subtitle">{M_COPY.ordersProofTitle}</h2>
        <p className="m-muted" style={{ marginBottom: 12 }}>{M_COPY.ordersProofSubtitle}</p>
        <label className="m-label" htmlFor="proof-stage">{M_COPY.ordersProofStageLabel}</label>
        <select
          id="proof-stage"
          className="m-input"
          value={proofStage}
          onChange={(e) => setProofStage(e.target.value as DeliveryProofItem["proofStage"])}
        >
          <option value="pre_release_qc">{M_COPY.ordersProofStagePreRelease}</option>
          <option value="dock_staged">{M_COPY.ordersProofStageDockStaged}</option>
          <option value="delivered_placed">{M_COPY.ordersProofStageDelivered}</option>
          <option value="assembly_complete">{M_COPY.ordersProofStageAssembly}</option>
        </select>

        <input
          ref={cameraInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          capture="environment"
          hidden
          onChange={(e) => void handleProofFile(e.target.files?.[0] ?? null)}
        />
        <input
          ref={libraryInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          hidden
          onChange={(e) => void handleProofFile(e.target.files?.[0] ?? null)}
        />

        <div className="m-row" style={{ marginTop: 12 }}>
          <button
            type="button"
            className="m-btn"
            disabled={proofBusy}
            onClick={() => cameraInputRef.current?.click()}
          >
            {M_COPY.ordersProofTakePhoto}
          </button>
          <button
            type="button"
            className="m-btn"
            disabled={proofBusy}
            onClick={() => libraryInputRef.current?.click()}
          >
            {M_COPY.ordersProofChoosePhoto}
          </button>
        </div>

        {proofNotice ? (
          <p className="m-notice" data-tone={proofNotice.tone} style={{ marginTop: 10 }}>
            {proofNotice.text}
          </p>
        ) : null}

        {proofs.length === 0 ? (
          <p className="m-muted" style={{ marginTop: 10 }}>{M_COPY.ordersProofEmpty}</p>
        ) : (
          <ul className="m-list" style={{ marginTop: 12 }}>
            {proofs.map((p) => (
              <li key={p.id} className="m-row" style={{ justifyContent: "space-between" }}>
                <span className="m-meta">
                  {PROOF_STAGE_LABEL_MAP[p.proofStage]} · {p.pixelWidth}×{p.pixelHeight}
                </span>
                {p.signedUrl ? (
                  <button
                    type="button"
                    className="m-btn"
                    onClick={() =>
                      setViewerItem({
                        url: p.signedUrl!,
                        title: PROOF_STAGE_LABEL_MAP[p.proofStage],
                        kind: "image",
                      })
                    }
                  >
                    {M_COPY.docsOpen}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="m-card" data-m-status-card="true" aria-labelledby="m-status-heading">
        <h2 id="m-status-heading" className="m-subtitle">{M_COPY.ordersStatusTitle}</h2>
        <p className="m-muted" style={{ marginBottom: 12 }}>{M_COPY.ordersStatusSubtitle}</p>
        {!hasGhlContact ? (
          <p className="m-notice" data-tone="warn">{M_COPY.ordersStatusMissingContact}</p>
        ) : (
          <>
            <label className="m-label" htmlFor="status-channel">{M_COPY.ordersStatusChannelLabel}</label>
            <select
              id="status-channel"
              className="m-input"
              value={channel}
              onChange={(e) => setChannel(e.target.value as "auto" | "sms" | "email")}
            >
              <option value="auto">{M_COPY.ordersStatusChannelAuto}</option>
              <option value="sms">{M_COPY.ordersStatusChannelSms}</option>
              <option value="email">{M_COPY.ordersStatusChannelEmail}</option>
            </select>
            {statusNotice ? (
              <p className="m-notice" data-tone={statusNotice.tone} style={{ marginTop: 10 }}>
                {statusNotice.text}
              </p>
            ) : null}
            <button
              type="button"
              className="m-btn"
              data-variant="primary"
              data-block="true"
              style={{ marginTop: 12 }}
              onClick={() => setConfirmOpen(true)}
            >
              {M_COPY.ordersStatusOpenConfirm}
            </button>
          </>
        )}
      </section>

      <dialog
        ref={dialogRef}
        className="m-sheet"
        data-m-status-confirm="true"
        aria-label={M_COPY.ordersStatusConfirmTitle}
        onClose={() => setConfirmOpen(false)}
        onCancel={(e) => {
          e.preventDefault();
          setConfirmOpen(false);
        }}
      >
        <div className="m-sheet-inner">
          <div className="m-sheet-bar">
            <button type="button" className="m-btn" onClick={() => setConfirmOpen(false)}>
              {M_COPY.ordersStatusCancel}
            </button>
            <span className="m-sheet-title">{M_COPY.ordersStatusConfirmTitle}</span>
            <span style={{ width: 48 }} />
          </div>
          <div className="m-main" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <p className="m-muted">{M_COPY.ordersStatusConfirmBody}</p>
            <div className="m-card">
              <p style={{ fontWeight: 700, margin: "0 0 8px" }}>{statusPreviewSubject}</p>
              <pre
                style={{
                  margin: 0,
                  whiteSpace: "pre-wrap",
                  fontFamily: "inherit",
                  fontSize: 15,
                  overflowWrap: "anywhere",
                }}
              >
                {statusPreviewBody}
              </pre>
            </div>
            <button
              type="button"
              className="m-btn"
              data-variant="primary"
              data-block="true"
              disabled={statusBusy}
              onClick={() => void handleConfirmSendStatus()}
            >
              {M_COPY.ordersStatusConfirmSend}
            </button>
            <button
              type="button"
              className="m-btn"
              data-block="true"
              onClick={() => setConfirmOpen(false)}
            >
              {M_COPY.ordersStatusCancel}
            </button>
          </div>
        </div>
      </dialog>

      <AssetSheet
        item={viewerItem}
        open={viewerItem != null}
        onClose={() => setViewerItem(null)}
      />
    </>
  );
}
