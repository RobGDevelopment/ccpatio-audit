"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { useToast } from "@/app/admin/shared/ToastProvider";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import {
  formatHoldExpiry,
  SHOWROOM_HOLD_TTL_DAYS,
} from "@/lib/inventory-holds";
import { formatQty } from "@/lib/stock-display";
import { isDektonSlabSku } from "@/lib/dekton-sku";
import {
  extendShowroomHold,
  releaseShowroomHold,
  type ActiveShowroomHold,
} from "../actions";
import type { DektonHoldMutationResult } from "./PlaceHoldModal";

const releaseButton =
  "inline-flex items-center gap-2 rounded-xl border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-700 transition-colors hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-40";
const extendButton =
  "inline-flex items-center gap-2 rounded-xl border border-emerald-500 bg-white px-3 py-1.5 text-xs font-medium text-blue-700 transition-colors hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-40";

function useMinuteNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

export function HoldLifecycleControls({
  hold,
  uom,
  ghlUserId,
  ghlUserEmail,
  disabled,
  onOptimisticRelease,
  onReleaseFailed,
  onReleased,
  onExtended,
}: {
  hold: ActiveShowroomHold;
  uom?: string;
  ghlUserId?: string;
  ghlUserEmail?: string;
  disabled?: boolean;
  onOptimisticRelease: () => void;
  onReleaseFailed: () => void;
  onReleased: (result?: DektonHoldMutationResult) => void;
  onExtended: (expiresAt: string, result?: DektonHoldMutationResult) => void;
}) {
  const { embedToken, embedFetch } = useEmbedSession();
  const toast = useToast();
  const now = useMinuteNow();
  const inflight = useRef(false);
  const [pending, setPending] = useState<"extend" | null>(null);
  const locked = disabled || pending !== null;
  const useDektonRest = Boolean(embedToken && isDektonSlabSku(hold.sku));

  async function release() {
    if (inflight.current || disabled) return;
    inflight.current = true;
    onOptimisticRelease();
    if (useDektonRest) {
      try {
        const res = await embedFetch("/api/embed/showroom/dekton-hold", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "release",
            holdId: hold.id,
            ghlUserId,
            ghlUserEmail,
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          error?: string;
          availableCount?: number;
          holds?: DektonHoldMutationResult["holds"];
        };
        if (!res.ok || !data.ok) {
          inflight.current = false;
          onReleaseFailed();
          toast.error(data.error ?? "Could not release hold.");
          return;
        }
        onReleased({ availableCount: data.availableCount, holds: data.holds });
        return;
      } catch (error: unknown) {
        inflight.current = false;
        onReleaseFailed();
        toast.error(
          error instanceof Error ? error.message : "Could not release hold.",
        );
        return;
      }
    }
    const result = await releaseShowroomHold({
      holdId: hold.id,
      ghlUserId,
      ghlUserEmail,
      embedToken,
    });
    if (!result.ok) {
      inflight.current = false;
      onReleaseFailed();
      toast.error(result.error);
      return;
    }
    onReleased();
  }

  async function extend() {
    if (inflight.current || disabled) return;
    inflight.current = true;
    setPending("extend");
    if (useDektonRest) {
      try {
        const res = await embedFetch("/api/embed/showroom/dekton-hold", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "extend",
            holdId: hold.id,
            days: SHOWROOM_HOLD_TTL_DAYS,
            ghlUserId,
            ghlUserEmail,
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          error?: string;
          expiresAt?: string;
          availableCount?: number;
          holds?: DektonHoldMutationResult["holds"];
        };
        inflight.current = false;
        setPending(null);
        if (!res.ok || !data.ok || !data.expiresAt) {
          toast.error(data.error ?? "Could not extend hold.");
          return;
        }
        toast.success(
          `Hold extended 14 days. ${formatHoldExpiry(data.expiresAt)}.`,
        );
        onExtended(data.expiresAt, {
          availableCount: data.availableCount,
          holds: data.holds,
        });
        return;
      } catch (error: unknown) {
        inflight.current = false;
        setPending(null);
        toast.error(
          error instanceof Error ? error.message : "Could not extend hold.",
        );
        return;
      }
    }
    const result = await extendShowroomHold({
      holdId: hold.id,
      days: SHOWROOM_HOLD_TTL_DAYS,
      ghlUserId,
      ghlUserEmail,
      embedToken,
    });
    inflight.current = false;
    setPending(null);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    toast.success(
      `Hold extended 14 days. ${formatHoldExpiry(result.expiresAt)}.`,
    );
    onExtended(result.expiresAt);
  }

  return (
    <div className="mt-2">
      {uom ? (
        <p className="text-xs text-slate-600" data-testid="hold-lifecycle-uom">
          Held qty: {formatQty(Number(hold.qty))} {uom}
        </p>
      ) : null}
      <p className="text-xs text-slate-600">
        {formatHoldExpiry(hold.expiresAt, new Date(now))}
        <span className="text-slate-400">
          {" "}
          · {new Date(hold.expiresAt).toLocaleString()}
        </span>
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="hold-release"
          disabled={locked}
          onClick={() => {
            void release();
          }}
          className={releaseButton}
        >
          Release Hold
        </button>
        <button
          type="button"
          data-testid="hold-extend"
          disabled={locked}
          onClick={() => {
            void extend();
          }}
          className={extendButton}
        >
          {pending === "extend" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : null}
          Extend 14 Days
        </button>
      </div>
    </div>
  );
}
