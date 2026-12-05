"use client";

import { useEffect, useRef, useState } from "react";

const CHECK_INTERVAL_MS = 90_000;
const EDITING_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

export function isActivelyEditingDom(doc: Document | undefined = typeof document !== "undefined" ? document : undefined): boolean {
  if (!doc) return false;
  if (doc.querySelector('[role="dialog"]')) return true;
  const activeTag = doc.activeElement?.tagName?.toUpperCase() ?? "";
  return EDITING_TAGS.has(activeTag);
}

export default function BuildVersionGuard() {
  const initialBuildIdRef = useRef<string | null>(null);
  const bannerShownRef = useRef(false);
  const inFlightRef = useRef(false);
  const [updateAvailable, setUpdateAvailable] = useState(false);

  useEffect(() => {
    let active = true;

    async function fetchBuildId(): Promise<string | null> {
      try {
        const res = await fetch("/api/build-version", { cache: "no-store" });
        if (!res.ok) return null;
        const data = (await res.json()) as { buildId?: unknown };
        return typeof data?.buildId === "string" && data.buildId.trim()
          ? data.buildId.trim()
          : null;
      } catch {
        return null;
      }
    }

    async function checkVersion(isInitial: boolean) {
      if (!active || inFlightRef.current) return;
      inFlightRef.current = true;
      try {
        const latestBuildId = await fetchBuildId();
        if (!active || !latestBuildId) return;

        if (isInitial || initialBuildIdRef.current === null) {
          initialBuildIdRef.current = latestBuildId;
          return;
        }

        const initialBuildId = initialBuildIdRef.current;
        if (initialBuildId === "local-dev" || latestBuildId === initialBuildId) {
          return;
        }

        if (!isActivelyEditingDom() && !bannerShownRef.current) {
          window.location.reload();
          return;
        }

        bannerShownRef.current = true;
        setUpdateAvailable(true);
      } finally {
        inFlightRef.current = false;
      }
    }

    void checkVersion(true);

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void checkVersion(false);
      }
    };
    const onFocus = () => {
      void checkVersion(false);
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onFocus);
    const intervalId = window.setInterval(() => {
      void checkVersion(false);
    }, CHECK_INTERVAL_MS);

    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onFocus);
      window.clearInterval(intervalId);
    };
  }, []);

  if (!updateAvailable) return null;

  return (
    <div
      role="status"
      data-testid="build-version-update-banner"
      className="sticky top-0 z-50 flex flex-wrap items-center justify-between gap-3 border-b border-amber-300 bg-amber-50 px-5 py-2.5 text-xs font-medium text-amber-950 shadow-sm"
    >
      <span>
        A new Hub update is live. Finish saving your current item, then click Reload Now so your screen stays current.
      </span>
      <button
        type="button"
        data-testid="build-version-reload-btn"
        onClick={() => window.location.reload()}
        className="shrink-0 rounded-md bg-amber-900 px-3 py-1 text-xs font-semibold text-white transition hover:bg-amber-800"
      >
        Reload Now
      </button>
    </div>
  );
}
