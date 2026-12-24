"use client";

/**
 * Phase 2.5 exec-admin-only Team Access refresh card (ADR-2b.3).
 * Uses `useActionState` against the server action in `/m/apps/page.tsx`.
 * Shows display names and plain-English messages only — never emails, IDs, or digests.
 */
import { useActionState } from "react";
import { M_COPY } from "@/lib/m/m-copy";

export type TeamAccessActionState =
  | { status: "idle" }
  | { status: "error"; message: string }
  | {
      status: "abort";
      message: string;
      needsLargeRemovalConfirm: boolean;
    }
  | {
      status: "done";
      mode: "log" | "live";
      names: string[];
      removed: number;
    };

export interface TeamAccessRefreshProps {
  mode: "log" | "live";
  action: (
    prevState: TeamAccessActionState,
    formData: FormData,
  ) => Promise<TeamAccessActionState>;
}

const INITIAL_STATE: TeamAccessActionState = { status: "idle" };

export function TeamAccessRefresh({ mode, action }: TeamAccessRefreshProps) {
  const [state, formAction, pending] = useActionState(action, INITIAL_STATE);

  return (
    <section className="m-card" aria-label={M_COPY.teamAccessTitle} data-team-access-card="true">
      <h2 className="m-subtitle">{M_COPY.teamAccessTitle}</h2>
      <p className="m-muted" style={{ marginBottom: 8 }}>
        {M_COPY.teamAccessDescription}
      </p>
      <p className="m-muted" style={{ marginBottom: 12 }}>
        {mode === "live" ? M_COPY.teamAccessLiveModeNote : M_COPY.teamAccessPracticeModeNote}
      </p>

      {state.status === "error" ? (
        <div className="m-notice" data-tone="err" role="alert" style={{ marginBottom: 12 }}>
          {state.message}
        </div>
      ) : null}

      {state.status === "abort" ? (
        <div className="m-notice" data-tone="warn" role="alert" style={{ marginBottom: 12 }}>
          {state.message}
        </div>
      ) : null}

      {state.status === "done" ? (
        <div className="m-notice" role="status" style={{ marginBottom: 12 }}>
          {state.names.length === 0 ? (
            <p style={{ margin: 0 }}>{M_COPY.teamAccessNoChanges}</p>
          ) : (
            <>
              <p style={{ margin: 0, fontWeight: 700 }}>
                {state.mode === "live"
                  ? `${M_COPY.teamAccessRemovedPrefix} ${state.removed}`
                  : `${M_COPY.teamAccessPracticePrefix} ${state.names.length}`}
              </p>
              <ul style={{ margin: "6px 0 0", paddingLeft: 20 }}>
                {state.names.map((name, idx) => (
                  <li key={`${name}-${idx}`}>{name}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : null}

      <form action={formAction} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {state.status === "abort" && state.needsLargeRemovalConfirm ? (
          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              minHeight: 48,
              cursor: "pointer",
            }}
          >
            <input
              type="checkbox"
              name="confirmLargeRemoval"
              value="1"
              style={{ width: 24, height: 24, fontSize: 16, flex: "0 0 auto" }}
            />
            <span>{M_COPY.teamAccessConfirmLabel}</span>
          </label>
        ) : null}
        <button className="m-btn" type="submit" data-block="true" disabled={pending}>
          {pending ? M_COPY.teamAccessRefreshing : M_COPY.teamAccessRefreshButton}
        </button>
      </form>
    </section>
  );
}
