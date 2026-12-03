/**
 * Phase E — per-order Woo / Hub ledger / Katana / QBO visibility.
 * Pure presentation + plain-English mapping (no DB I/O).
 */

import {
  classifyOrderOpsVisibility,
  type OpsVisibilityFlag,
} from "@/server/ecommerce/ops-triage-visibility";

export type OrderLedgerLaneKey = "woo" | "hub" | "katana" | "qbo";

export type OrderLedgerLaneTone = "ok" | "warn" | "error" | "neutral" | "staged";

export type OrderLedgerLaneStatus = {
  key: OrderLedgerLaneKey;
  label: string;
  state: string;
  tone: OrderLedgerLaneTone;
};

export type OrderLedgerPipelineView = {
  wooOrderId: string;
  correlationKey: string;
  ecommerceStageLabel: string | null;
  lanes: OrderLedgerLaneStatus[];
  sagaStatus: string | null;
  currentStep: string | null;
  lastError: string | null;
  quarantineId: number | null;
  quarantineStatus: string | null;
  katanaSoId: number | null;
  katanaMoIds: number[];
  canPostToQbo: boolean;
  wooLedgerMode: "log" | "live";
  qboLedgerMode: "log" | "live";
  /** Plain English: dry-run vs live posting when an operator retries. */
  retryModeLabel: string;
  summary: string;
  liveOrdersHref: string;
  /** Launch prep: TEST-SMOKE / DO NOT BUILD markers from Woo ingress audit. */
  isTestOrder?: boolean;
  testOrderBadge?: string | null;
  /** False when triage / provisional / quarantine / penny drift remain open. */
  verifiedComplete: boolean;
  opsFlags: OpsVisibilityFlag[];
  /** null when baseline has no penny telemetry yet. */
  pennyBalanceOk: boolean | null;
};

const LANE_LABELS: Record<OrderLedgerLaneKey, string> = {
  woo: "WooCommerce",
  hub: "Hub ledger",
  katana: "Katana",
  qbo: "QuickBooks Online",
};

function toneClass(tone: OrderLedgerLaneTone): string {
  switch (tone) {
    case "ok":
      return "bg-emerald-50 text-emerald-900 ring-1 ring-emerald-200";
    case "staged":
      return "bg-sky-50 text-sky-950 ring-1 ring-sky-200";
    case "warn":
      return "bg-amber-50 text-amber-950 ring-1 ring-amber-200";
    case "error":
      return "bg-rose-50 text-rose-900 ring-1 ring-rose-200";
    default:
      return "bg-slate-50 text-slate-700 ring-1 ring-slate-200";
  }
}

export function plainEnglishSagaStatus(status: string | null | undefined): string {
  switch (status) {
    case "PENDING":
      return "Queued — waiting to start";
    case "IN_PROGRESS":
      return "In progress";
    case "COMPLETED":
      return "Completed";
    case "COMPENSATING":
      return "Rolling back a failed step";
    case "COMPENSATED":
      return "Rolled back — needs review";
    case "AWAITING_DEPOSIT":
      return "Awaiting deposit";
    case "SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION":
      return "Failed — requires manual intervention";
    case null:
    case undefined:
    case "":
      return "No saga yet";
    default:
      return status;
  }
}

export function plainEnglishLedgerStep(step: string | null | undefined): string {
  switch (step) {
    case "ledger_staged_for_qbo":
      return "Staged for QuickBooks (ledger_staged_for_qbo)";
    case "ledger_triaged_for_qbo":
      return "Parked in ledger_triage — QBO unresolved (ledger_triaged_for_qbo)";
    case "so_created":
      return "Sales order created in Katana";
    case "mo_created":
      return "Manufacturing orders created in Katana";
    case null:
    case undefined:
    case "":
      return "No ledger step recorded";
    default:
      return step.replace(/_/g, " ");
  }
}

export function buildRetryModeLabel(input: {
  canPostToQbo: boolean;
  wooLedgerMode: "log" | "live";
  qboLedgerMode: "log" | "live";
}): string {
  if (input.canPostToQbo) {
    return "Live QBO posting enabled (WOO + QBO ledger modes are live)";
  }
  return `Dry-run / log mode only — retry will not post to QuickBooks (WOO=${input.wooLedgerMode}, QBO=${input.qboLedgerMode})`;
}

export function buildOrderLedgerPipelineView(input: {
  wooOrderId: string;
  correlationKey?: string | null;
  ecommerceStageLabel?: string | null;
  sagaStatus?: string | null;
  currentStep?: string | null;
  lastError?: string | null;
  quarantineId?: number | null;
  quarantineStatus?: string | null;
  katanaSoId?: number | null;
  katanaMoIds?: number[] | null;
  canPostToQbo: boolean;
  wooLedgerMode: "log" | "live";
  qboLedgerMode: "log" | "live";
  embedQuery?: string;
  isTestOrder?: boolean;
  testOrderBadge?: string | null;
  /** Count of Make lines that resolved as provisional_shell. */
  provisionalShellLines?: number | null;
  /** Finish / recipe SKUs (e.g. RM-FAB-GENERIC) for provisional risk detection. */
  finishSkus?: ReadonlyArray<string | null | undefined> | null;
  /** Result of assertPennyExactOrderBalance — false when tax/shipping/fees drift. */
  pennyBalanceOk?: boolean | null;
  /** Operator-facing penny mismatch detail (Δ, fees) when present. */
  pennyBalanceMessage?: string | null;
}): OrderLedgerPipelineView {
  const wooOrderId = String(input.wooOrderId);
  const correlationKey = (input.correlationKey ?? wooOrderId).trim() || wooOrderId;
  const katanaMoIds = Array.isArray(input.katanaMoIds)
    ? input.katanaMoIds.filter((n) => typeof n === "number" && Number.isFinite(n))
    : [];
  const quarantineId = input.quarantineId ?? null;
  const quarantineStatus = input.quarantineStatus ?? null;
  const sagaStatus = input.sagaStatus ?? null;
  const currentStep = input.currentStep ?? null;
  const failed =
    sagaStatus === "SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION" ||
    sagaStatus === "COMPENSATED";
  const held = quarantineId != null;
  const ops = classifyOrderOpsVisibility({
    sagaStatus,
    currentStep,
    quarantineId,
    provisionalShellLines: input.provisionalShellLines,
    finishSkus: input.finishSkus,
    pennyBalanceOk: input.pennyBalanceOk,
    pennyBalanceMessage: input.pennyBalanceMessage,
  });
  const triaged = currentStep === "ledger_triaged_for_qbo";
  const provisionalWarn = ops.flags.some((f) => f.code === "provisional_shell_mo");

  const wooLane: OrderLedgerLaneStatus = {
    key: "woo",
    label: LANE_LABELS.woo,
    state: held
      ? quarantineStatus === "post_payment_edit"
        ? "Held — post-payment edit"
        : "Held in quarantine"
      : "Paid order mirrored",
    tone: held ? "warn" : "ok",
  };

  let hubTone: OrderLedgerLaneTone = "neutral";
  let hubState = plainEnglishSagaStatus(sagaStatus);
  if (held) {
    hubTone = "warn";
    hubState = "Quarantined — replay from Sync & Health";
  } else if (failed) {
    hubTone = "error";
  } else if (triaged) {
    hubTone = "warn";
    hubState = plainEnglishLedgerStep(currentStep);
  } else if (sagaStatus === "COMPLETED") {
    hubTone = currentStep === "ledger_staged_for_qbo" ? "staged" : "ok";
    if (currentStep === "ledger_staged_for_qbo") {
      hubState = plainEnglishLedgerStep(currentStep);
    }
  } else if (sagaStatus === "IN_PROGRESS" || sagaStatus === "PENDING") {
    hubTone = "warn";
    if (currentStep) hubState = `${hubState} · ${plainEnglishLedgerStep(currentStep)}`;
  }

  const hubLane: OrderLedgerLaneStatus = {
    key: "hub",
    label: LANE_LABELS.hub,
    state: hubState,
    tone: hubTone,
  };

  const katanaLane: OrderLedgerLaneStatus = {
    key: "katana",
    label: LANE_LABELS.katana,
    state:
      provisionalWarn && input.katanaSoId != null
        ? `SO ${input.katanaSoId}${katanaMoIds.length ? ` · MO ${katanaMoIds.join(", ")}` : ""} · PROVISIONAL SHELL`
        : input.katanaSoId != null
          ? `SO ${input.katanaSoId}${katanaMoIds.length ? ` · MO ${katanaMoIds.join(", ")}` : ""}`
          : sagaStatus === "IN_PROGRESS" || sagaStatus === "PENDING"
            ? "Waiting for sales order"
            : "No Katana sales order yet",
    tone:
      provisionalWarn
        ? "warn"
        : input.katanaSoId != null
          ? "ok"
          : failed || held
            ? "warn"
            : "neutral",
  };

  let qboTone: OrderLedgerLaneTone = "neutral";
  let qboState: string;
  if (triaged) {
    qboTone = "warn";
    qboState = "Ledger triage open — QBO not verified";
  } else if (currentStep === "ledger_staged_for_qbo") {
    qboTone = input.canPostToQbo ? "staged" : "staged";
    qboState = input.canPostToQbo
      ? "Staged — ready for live QBO post when enabled"
      : "Staged for QBO (ledger modes are log — dry-run only)";
  } else if (sagaStatus === "COMPLETED" && input.canPostToQbo) {
    qboTone = "ok";
    qboState = "Ledger leg completed (CC Patio Scottsdale LLC)";
  } else if (failed) {
    qboTone = "error";
    qboState = "Blocked until Hub saga is fixed";
  } else if (!input.canPostToQbo) {
    qboTone = "neutral";
    qboState = "Dry-run / log — no live QBO posts";
  } else {
    qboTone = "neutral";
    qboState = "Not posted yet";
  }

  const qboLane: OrderLedgerLaneStatus = {
    key: "qbo",
    label: LANE_LABELS.qbo,
    state: qboState,
    tone: qboTone,
  };

  const lanes = [wooLane, hubLane, katanaLane, qboLane];
  const retryModeLabel = buildRetryModeLabel({
    canPostToQbo: input.canPostToQbo,
    wooLedgerMode: input.wooLedgerMode,
    qboLedgerMode: input.qboLedgerMode,
  });

  const isTestOrder = input.isTestOrder === true;
  const testOrderBadge = isTestOrder
    ? (input.testOrderBadge?.trim() || "TEST ORDER — DO NOT BUILD")
    : null;

  let summary: string;
  if (isTestOrder) {
    summary =
      "TEST ORDER marker detected — Path B Katana SO/MO manufacturing is gated. Void/refund any residual across Woo · Katana · QBO.";
  } else if (held) {
    summary =
      "Order is held in quarantine. Fix the SKU/finish issue, then replay from Sync & Health (pre-flight required).";
  } else if (sagaStatus === "SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION") {
    summary =
      "Saga failed and needs manual intervention. Do not delete the paid order — retry the ledger leg after fixing the root cause.";
  } else if (triaged) {
    summary =
      "Hub saga may show COMPLETED but QBO is parked in ledger_triage — accounting is NOT verified until triage is resolved.";
  } else if (provisionalWarn) {
    summary =
      "Provisional-shell MO detected (RM-FAB-GENERIC / RM-PWD-GENERIC). Complete Factory BOM before treating manufacturing as verified.";
  } else if (currentStep === "ledger_staged_for_qbo") {
    summary = input.canPostToQbo
      ? "Hub marked this order ledger_staged_for_qbo. Live QBO posting is allowed by current modes."
      : "Hub marked this order ledger_staged_for_qbo. Retries stay dry-run until WOO and QBO ledger modes are both live.";
  } else if (sagaStatus === "COMPLETED" && ops.verifiedComplete) {
    summary = "Path B saga completed across Hub → Katana → ledger.";
  } else if (sagaStatus === "COMPLETED" && !ops.verifiedComplete) {
    summary =
      "Saga marked COMPLETED but open ops flags remain — do not treat as verified until triage/provisional/penny issues clear.";
  } else if (!sagaStatus) {
    summary = "Mirror exists but Path B saga has not started yet.";
  } else {
    summary = `Pipeline ${plainEnglishSagaStatus(sagaStatus).toLowerCase()}.`;
  }

  const qs = new URLSearchParams();
  qs.set("wooOrderId", wooOrderId);
  if (input.embedQuery?.trim()) {
    // Preserve caller-supplied actor/embed fragments when provided as a query string.
    const extra = new URLSearchParams(
      input.embedQuery.startsWith("?") ? input.embedQuery.slice(1) : input.embedQuery,
    );
    for (const [k, v] of extra.entries()) {
      if (!qs.has(k) && v) qs.set(k, v);
    }
  }

  return {
    wooOrderId,
    correlationKey,
    ecommerceStageLabel: input.ecommerceStageLabel ?? null,
    lanes,
    sagaStatus,
    currentStep,
    lastError: input.lastError ?? null,
    quarantineId,
    quarantineStatus,
    katanaSoId: input.katanaSoId ?? null,
    katanaMoIds,
    canPostToQbo: input.canPostToQbo,
    wooLedgerMode: input.wooLedgerMode,
    qboLedgerMode: input.qboLedgerMode,
    retryModeLabel,
    summary,
    liveOrdersHref: `/embed/orders?${qs.toString()}`,
    isTestOrder,
    testOrderBadge,
    verifiedComplete: isTestOrder ? false : ops.verifiedComplete,
    opsFlags: ops.flags,
    pennyBalanceOk:
      typeof input.pennyBalanceOk === "boolean" ? input.pennyBalanceOk : null,
  };
}

/** Extract a Woo order id from a DLQ original_event payload when present. */
export function extractWooOrderIdFromDlqEvent(original: unknown): string | null {
  if (!original || typeof original !== "object") return null;
  const root = original as Record<string, unknown>;
  const data =
    root.data && typeof root.data === "object"
      ? (root.data as Record<string, unknown>)
      : root;
  const candidates = [data.id, data.order_id, data.wooOrderId, data.woo_order_id, root.id];
  for (const c of candidates) {
    if (typeof c === "number" && Number.isFinite(c)) return String(c);
    if (typeof c === "string" && /^\d+$/.test(c.trim())) return c.trim();
    if (typeof c === "string") {
      const m = c.trim().match(/^(?:WOO-?#?)(\d+)$/i);
      if (m?.[1]) return m[1];
    }
  }
  return null;
}

export function OrderLedgerStatusStrip({
  pipeline,
  compact = false,
}: {
  pipeline: OrderLedgerPipelineView;
  compact?: boolean;
}) {
  return (
    <section
      data-testid="order-ledger-status-strip"
      data-woo-order-id={pipeline.wooOrderId}
      data-saga-status={pipeline.sagaStatus ?? ""}
      data-can-post-to-qbo={pipeline.canPostToQbo ? "true" : "false"}
      data-is-test-order={pipeline.isTestOrder ? "true" : "false"}
      data-penny-balance-ok={
        pipeline.pennyBalanceOk === true
          ? "true"
          : pipeline.pennyBalanceOk === false
            ? "false"
            : "unknown"
      }
      className={
        compact
          ? "rounded-xl border border-slate-200 bg-white px-3 py-2.5"
          : "rounded-2xl border border-slate-200 bg-white px-4 py-4 shadow-sm"
      }
      aria-label="Order ledger pipeline status"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
            Order · Ledger pipeline
          </p>
          <p className="mt-0.5 text-sm font-semibold text-slate-900">
            WOO-#{pipeline.wooOrderId}
            {pipeline.ecommerceStageLabel ? ` · ${pipeline.ecommerceStageLabel}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {pipeline.isTestOrder ? (
            <span
              data-testid="order-ledger-test-order-badge"
              className="rounded-full bg-rose-100 px-2.5 py-1 text-[11px] font-semibold tracking-wide text-rose-950 uppercase"
            >
              {pipeline.testOrderBadge ?? "TEST ORDER — DO NOT BUILD"}
            </span>
          ) : null}
          <p
            data-testid="order-ledger-retry-mode"
            className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${
              pipeline.canPostToQbo
                ? "bg-emerald-100 text-emerald-900"
                : "bg-amber-100 text-amber-950"
            }`}
          >
            {pipeline.canPostToQbo ? "Retry → live QBO" : "Retry → dry-run / log"}
          </p>
        </div>
      </div>

      <ol
        className={`mt-3 grid gap-2 ${compact ? "grid-cols-2" : "sm:grid-cols-2 lg:grid-cols-4"}`}
      >
        {pipeline.lanes.map((lane) => (
          <li
            key={lane.key}
            data-testid={`order-ledger-lane-${lane.key}`}
            data-lane-tone={lane.tone}
            className={`rounded-xl px-3 py-2 ${toneClass(lane.tone)}`}
          >
            <p className="text-[10px] font-semibold tracking-wide uppercase opacity-80">
              {lane.label}
            </p>
            <p className="mt-0.5 text-xs font-medium leading-snug">{lane.state}</p>
          </li>
        ))}
      </ol>

      <p
        data-testid="order-ledger-summary"
        className="mt-3 text-xs leading-relaxed text-slate-600"
      >
        {pipeline.summary}
      </p>
      <p
        data-testid="order-ledger-verified-complete"
        data-verified-complete={pipeline.verifiedComplete ? "true" : "false"}
        className={`mt-1 text-[11px] font-medium ${
          pipeline.verifiedComplete ? "text-emerald-800" : "text-amber-950"
        }`}
      >
        {pipeline.verifiedComplete
          ? "Ops status: verified complete"
          : "Ops status: NOT verified — open triage / provisional / quarantine flags"}
      </p>
      {pipeline.opsFlags.length > 0 ? (
        <ul
          data-testid="order-ledger-ops-flags"
          className="mt-2 space-y-1"
          aria-label="Open ops triage flags"
        >
          {pipeline.opsFlags.map((flag) => (
            <li
              key={flag.code}
              data-testid={`order-ledger-ops-flag-${flag.code}`}
              data-severity={flag.severity}
              className={`rounded-lg px-2.5 py-1.5 text-[11px] ${
                flag.severity === "error"
                  ? "bg-rose-50 text-rose-900"
                  : "bg-amber-50 text-amber-950"
              }`}
            >
              {flag.message}
            </li>
          ))}
        </ul>
      ) : null}
      <p
        data-testid="order-ledger-retry-mode-detail"
        className="mt-1 text-[11px] text-slate-500"
      >
        {pipeline.retryModeLabel}
      </p>
      {pipeline.lastError ? (
        <p
          role="alert"
          data-testid="order-ledger-last-error"
          className="mt-2 rounded-lg bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-800"
        >
          {pipeline.lastError}
        </p>
      ) : null}
    </section>
  );
}
