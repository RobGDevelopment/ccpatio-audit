/**
 * Phase 6 `GET /api/m/diagnostics/feeds` (internal staff only).
 *
 * Order: Layer 2 auth FIRST (`requiredFeature: "feeds_sentinel"`; every partner gets 403
 * `partner_isolated` with no `Location`, before any other check) → bounded read-only diagnostics.
 * Returns counts, exclusion reasons and the SKUs held back (SKUs are internal here and never on a
 * public feed). Messages come strictly from `M_COPY`; raw error text is never echoed. No request
 * body is read (GET only) and nothing is written or fetched from outside.
 */
import { logStructured } from "@/lib/log/structured";
import { M_COPY } from "@/lib/m/m-copy";
import { mobileAuthErrorResponse, requireMobileStaff } from "@/server/staff/m-route-auth";
import { FEED_EXCLUSION_REASON_COPY, loadFeedsDiagnostics } from "@/server/seo/public-catalog-feeds";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function json(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

export async function GET(): Promise<Response> {
  const auth = await requireMobileStaff("/api/m/diagnostics/feeds", { requiredFeature: "feeds_sentinel" });
  if (!auth.ok) return mobileAuthErrorResponse(auth);

  try {
    const diag = await loadFeedsDiagnostics();
    if (diag.status !== "ok") {
      return json({ ok: false, error: "feeds_unavailable", message: M_COPY.feedsUnavailable }, 503);
    }
    return json(
      {
        ok: true,
        mode: diag.mode,
        ready: diag.ready,
        excluded: diag.excluded,
        summary: `${diag.ready} ${M_COPY.feedsDiagnosticsSummaryReady}, ${diag.excluded} ${M_COPY.feedsDiagnosticsSummaryHeld}.`,
        excludedList: diag.excludedList.map((e) => ({ sku: e.sku, reason: e.reason, message: FEED_EXCLUSION_REASON_COPY[e.reason] })),
        excludedByReason: diag.excludedByReason,
        standIn3dSuppressed: diag.standIn3dSuppressed,
        seo: diag.seo,
        attribution:
          diag.attribution.status === "pending_migration"
            ? { status: "pending_migration", message: M_COPY.migrationPending }
            : diag.attribution,
      },
      200,
    );
  } catch (error) {
    logStructured("error", "m_feeds_diagnostics_failed", {
      errorName: error instanceof Error ? error.name : "unknown",
    });
    return json({ ok: false, error: "feeds_unavailable", message: M_COPY.feedsUnavailable }, 503);
  }
}
