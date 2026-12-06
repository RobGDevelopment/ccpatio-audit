/**
 * Best-effort WooCommerce dispatch writeback when an E-Commerce order reaches `dispatched`
 * (MO = DONE / Ready to Ship).
 *
 * Lock #2 (MANDATORY):
 *  - Default production mode is strictly `note_only` (`customer_note: false` private staff note
 *    via `POST /wp-json/wc/v3/orders/{id}/notes`).
 *  - Do NOT default to `status_and_note` / `completed`, because `MO = DONE` maps to Ready to Ship
 *    before physical delivery and marking Woo `completed` prematurely triggers WooCommerce's
 *    "Order Complete" customer email.
 *  - `status_and_note` is opt-in ONLY via explicit `WOO_DISPATCH_WRITEBACK_MODE=status_and_note`.
 *  - Unit tests (`VITEST === "true"`) default to `off` unless explicitly overridden in env.
 *  - Strictly best-effort: caller wraps in try/catch (and this helper never throws on missing config)
 *    so Woo outages never block GHL stage sync.
 */

import { logStructured } from "@/lib/log/structured";
import {
  getCachedWooCredentialsOverride,
  hydrateWooConnectionFromDb,
  normalizeWooBaseUrl,
} from "./woo-credentials-store";

export type WooDispatchWritebackMode = "off" | "note_only" | "status_and_note";

export function resolveWooDispatchWritebackMode(
  env: Record<string, string | undefined> = process.env,
): WooDispatchWritebackMode {
  const raw = (env.WOO_DISPATCH_WRITEBACK_MODE ?? "").trim().toLowerCase();
  if (raw === "off" || raw === "false" || raw === "0" || raw === "disabled") {
    return "off";
  }
  if (raw === "status_and_note") {
    return "status_and_note";
  }
  if (raw === "note_only") {
    return "note_only";
  }
  // Unit tests default to `off` so existing stage-sync unit tests do not attempt live Woo HTTP calls.
  if (env.VITEST === "true") {
    return "off";
  }
  // Production / runtime default strictly locked to `note_only` (private staff note, customer_note: false).
  return "note_only";
}

export type WooDispatchWritebackInput = {
  wooOrderId: string;
  trackingOrBol?: string | null;
  katanaSoId?: number | null;
  katanaMoIds?: readonly number[] | null;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
};

export type WooDispatchWritebackResult =
  | {
      ok: true;
      mode: WooDispatchWritebackMode;
      skipped: true;
      reason: "mode_off" | "invalid_order_id" | "woo_unconfigured";
    }
  | {
      ok: true;
      mode: "note_only" | "status_and_note";
      skipped: false;
      notePosted: boolean;
      statusUpdated: boolean;
    }
  | {
      ok: false;
      mode: "note_only" | "status_and_note";
      error: string;
    };

export function buildWooDispatchStaffNote(input: {
  wooOrderId: string;
  trackingOrBol?: string | null;
  katanaSoId?: number | null;
  katanaMoIds?: readonly number[] | null;
}): string {
  const parts = [
    `[CC Patio Hub] Order WOO-#${input.wooOrderId} reached Ready to Ship / Dispatched (Katana fabrication complete).`,
  ];
  if (input.katanaSoId) {
    parts.push(`Katana SO: #${input.katanaSoId}`);
  }
  if (input.katanaMoIds && input.katanaMoIds.length > 0) {
    parts.push(`MOs: ${input.katanaMoIds.join(", ")}`);
  }
  if (input.trackingOrBol?.trim()) {
    parts.push(`Tracking / BOL: ${input.trackingOrBol.trim()}`);
  }
  return parts.join(" | ");
}

async function resolveWooRestConfig(
  env: Record<string, string | undefined>,
): Promise<{ baseUrl: string; consumerKey: string; consumerSecret: string } | null> {
  const envUrl = normalizeWooBaseUrl(env.WOOCOMMERCE_URL ?? "");
  const envKey = (env.WOOCOMMERCE_CONSUMER_KEY ?? "").trim();
  const envSecret = (env.WOOCOMMERCE_CONSUMER_SECRET ?? "").trim();
  if (envUrl && envKey && envSecret) {
    return { baseUrl: envUrl, consumerKey: envKey, consumerSecret: envSecret };
  }
  const cached = getCachedWooCredentialsOverride() ?? (await hydrateWooConnectionFromDb());
  if (cached?.baseUrl && cached.consumerKey && cached.consumerSecret) {
    return {
      baseUrl: cached.baseUrl,
      consumerKey: cached.consumerKey,
      consumerSecret: cached.consumerSecret,
    };
  }
  return null;
}

/**
 * Posts a private staff order note (`customer_note: false`) to WooCommerce when an order
 * advances to `dispatched`. Only updates Woo order status to `completed` when explicitly
 * opted in via `WOO_DISPATCH_WRITEBACK_MODE=status_and_note`.
 */
export async function writeWooDispatchUpdate(
  input: WooDispatchWritebackInput,
): Promise<WooDispatchWritebackResult> {
  const env = input.env ?? process.env;
  const mode = resolveWooDispatchWritebackMode(env);
  if (mode === "off") {
    return { ok: true, mode, skipped: true, reason: "mode_off" };
  }

  const numericOrderId = String(input.wooOrderId ?? "").replace(/^WOO-#?/i, "").trim();
  if (!/^\d+$/.test(numericOrderId)) {
    return { ok: true, mode, skipped: true, reason: "invalid_order_id" };
  }

  const creds = await resolveWooRestConfig(env);
  if (!creds) {
    return { ok: true, mode, skipped: true, reason: "woo_unconfigured" };
  }

  const doFetch = input.fetch ?? fetch;
  const auth =
    "Basic " + Buffer.from(`${creds.consumerKey}:${creds.consumerSecret}`).toString("base64");
  const headers = {
    Authorization: auth,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  const note = buildWooDispatchStaffNote({
    wooOrderId: numericOrderId,
    trackingOrBol: input.trackingOrBol,
    katanaSoId: input.katanaSoId,
    katanaMoIds: input.katanaMoIds,
  });

  try {
    const noteRes = await doFetch(
      `${creds.baseUrl}/wp-json/wc/v3/orders/${numericOrderId}/notes`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          note,
          customer_note: false,
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!noteRes.ok) {
      const msg = `Woo dispatch note HTTP ${noteRes.status}`;
      logStructured("warn", "woo-dispatch-writeback-note-failed", {
        wooOrderId: numericOrderId,
        mode,
        status: noteRes.status,
      });
      return { ok: false, mode, error: msg };
    }

    let statusUpdated = false;
    if (mode === "status_and_note") {
      const statusRes = await doFetch(
        `${creds.baseUrl}/wp-json/wc/v3/orders/${numericOrderId}`,
        {
          method: "PUT",
          headers,
          body: JSON.stringify({ status: "completed" }),
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (!statusRes.ok) {
        logStructured("warn", "woo-dispatch-writeback-status-failed", {
          wooOrderId: numericOrderId,
          mode,
          status: statusRes.status,
        });
        return { ok: false, mode, error: `Woo dispatch status HTTP ${statusRes.status}` };
      }
      statusUpdated = true;
    }

    return {
      ok: true,
      mode,
      skipped: false,
      notePosted: true,
      statusUpdated,
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    logStructured("warn", "woo-dispatch-writeback-error", {
      wooOrderId: numericOrderId,
      mode,
      error: message.slice(0, 200),
    });
    return { ok: false, mode, error: message };
  }
}
