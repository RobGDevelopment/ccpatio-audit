"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { EMBED_TOKEN_HEADER } from "@/lib/embed-auth";
import { STAFF_TOKEN_HEADER } from "@/server/staff/roles";

const REFRESH_INTERVAL_MS = 45 * 60 * 1000;
/** Retry delays after a network drop / 5xx (airplane Wi-Fi): 30s, 1m, 2m, 5m, then 5m. */
const DROPOUT_RETRY_MS = [30_000, 60_000, 120_000, 300_000] as const;

/** localStorage key for the cookieless staff identity token (Staff Sign-In). */
export const STAFF_TOKEN_STORAGE_KEY = "ccpatio.staffToken.v1";

type StoredStaffToken = { token: string; exp: number };

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
  } catch {
    // Safari private mode / blocked storage
    return null;
  }
}

/** Keep the signed staff token client-side (cookieless iPhone Safari / LeadConnector WebView). */
export function saveStaffToken(token: string, expSec: number): void {
  const store = storage();
  if (!store || !token || !Number.isFinite(expSec)) return;
  try {
    store.setItem(STAFF_TOKEN_STORAGE_KEY, JSON.stringify({ token, exp: expSec }));
  } catch {
    // quota / blocked storage: the CHIPS cookie still works where allowed
  }
}

/** The stored staff token, or null when missing, malformed or past its `exp` (then removed). */
export function readStaffToken(nowSec = Math.floor(Date.now() / 1000)): string | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(STAFF_TOKEN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredStaffToken>;
    if (typeof parsed.token !== "string" || !parsed.token || typeof parsed.exp !== "number") {
      store.removeItem(STAFF_TOKEN_STORAGE_KEY);
      return null;
    }
    if (parsed.exp <= nowSec) {
      store.removeItem(STAFF_TOKEN_STORAGE_KEY);
      return null;
    }
    return parsed.token;
  } catch {
    return null;
  }
}

export function clearStaffToken(): void {
  try {
    storage()?.removeItem(STAFF_TOKEN_STORAGE_KEY);
  } catch {
    // ignore
  }
}

/**
 * Airplane Wi-Fi dropout guard. Only an explicit 401/403 from our own auth
 * endpoint proves a token is invalid. A network error (`null`), offline timeout,
 * 408/429 or any 5xx is transient: keep the token and retry later.
 */
export function classifyAuthResponse(status: number | null): "keep" | "clear" {
  return status === 401 || status === 403 ? "clear" : "keep";
}

/** Same-origin only: the staff token never leaves hub.ccpatio.com. */
function isSameOriginRequest(input: RequestInfo | URL): boolean {
  if (typeof window === "undefined") return false;
  try {
    const href =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : (input as Request).url;
    return new URL(href, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

/** RequestInit with `x-ccpatio-staff-token` added for same-origin calls when a staff token is stored. */
export function withStaffTokenHeader(
  input: RequestInfo | URL,
  init?: RequestInit,
): RequestInit | undefined {
  const token = readStaffToken();
  if (!token || !isSameOriginRequest(input)) return init;
  const base =
    init?.headers ??
    (typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined);
  const headers = new Headers(base);
  if (headers.has(STAFF_TOKEN_HEADER)) return init;
  headers.set(STAFF_TOKEN_HEADER, token);
  return { ...init, headers };
}

type PatchedFetch = typeof fetch & { __ccpatioStaffToken?: true };

/**
 * Server Actions are plain same-origin `fetch` POSTs made by the Next router at
 * call time, so one scoped wrapper carries the verified staff identity on every
 * Server Action and API call (approvals) without threading a new argument.
 */
export function installStaffTokenFetch(): void {
  if (typeof window === "undefined") return;
  const current = window.fetch as PatchedFetch;
  if (current.__ccpatioStaffToken) return;
  const original = current.bind(window);
  const patched = ((input: RequestInfo | URL, init?: RequestInit) =>
    original(input, withStaffTokenHeader(input, init))) as PatchedFetch;
  patched.__ccpatioStaffToken = true;
  window.fetch = patched;
}

// Install before any child effect runs (children's effects fire before the provider's).
if (typeof window !== "undefined") installStaffTokenFetch();

function expireClientCookie(name: string) {
  if (typeof document === "undefined") return;
  document.cookie = `${name}=; Path=/; Max-Age=0`;
  document.cookie = `${name}=; Path=/; Max-Age=0; Secure; SameSite=None; Partitioned`;
}

/** Sign-out hygiene: drop every client-held credential (storage + JS-visible CHIPS mirror). */
export function clearClientSessionStorage(): void {
  clearStaffToken();
  expireClientCookie(EMBED_TOKEN_HEADER);
}

type EmbedSessionContextValue = {
  embedToken: string | null;
  /** Live mutable headers for cookie-independent auth (avoids stale closures). */
  getEmbedHeaders: () => HeadersInit;
  /** Attach the HMAC embed token header for cookie-independent auth. */
  withEmbedAuth: (init?: RequestInit) => RequestInit;
  embedFetch: (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => Promise<Response>;
};

const EmbedSessionContext = createContext<EmbedSessionContextValue>({
  embedToken: null,
  getEmbedHeaders: () => ({}),
  withEmbedAuth: (init) => init ?? {},
  embedFetch: (input, init) => fetch(input, init),
});

function writeMirrorCookie(token: string) {
  if (typeof document === "undefined") return;
  const maxAge = 60 * 60 * 2;
  document.cookie = `${EMBED_TOKEN_HEADER}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; Secure; SameSite=None; Partitioned`;
}

export function EmbedSessionProvider({
  embedToken: initialToken,
  children,
}: {
  embedToken: string | null;
  children: ReactNode;
}) {
  const [embedToken, setEmbedToken] = useState<string | null>(initialToken);
  /** Always holds the freshest token so fetch helpers never close over a stale value. */
  const tokenRef = useRef<string | null>(initialToken);
  /** Set once the server says the refresh chain hit its absolute cap. */
  const chainClosedRef = useRef(false);
  const retryRef = useRef<{ attempt: number; handle: number | null }>({
    attempt: 0,
    handle: null,
  });

  useEffect(() => {
    installStaffTokenFetch();
  }, []);

  useEffect(() => {
    // Avoid churn loops: keep the in-memory token when SSR remounts with the same string,
    // and never clear a live token just because a transient SSR pass sent null.
    if (!initialToken) return;
    if (initialToken === tokenRef.current) return;
    tokenRef.current = initialToken;
    chainClosedRef.current = false;
    setEmbedToken(initialToken);
  }, [initialToken]);

  useEffect(() => {
    tokenRef.current = embedToken;
    if (!embedToken || typeof document === "undefined") return;
    writeMirrorCookie(embedToken);
  }, [embedToken]);

  const getEmbedHeaders = useCallback((): HeadersInit => {
    const token = tokenRef.current;
    if (!token) return {};
    return {
      [EMBED_TOKEN_HEADER]: token,
      Authorization: `Bearer ${token}`,
    };
  }, []);

  const refreshToken = useCallback(async (): Promise<void> => {
    const current = tokenRef.current;
    if (!current || chainClosedRef.current) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      scheduleRetry();
      return;
    }
    let status: number | null = null;
    try {
      const res = await fetch("/api/embed/refresh-token", {
        method: "POST",
        credentials: "include",
        headers: { [EMBED_TOKEN_HEADER]: current },
      });
      status = res.status;
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        token?: string;
        error?: string;
      };
      if (res.ok && data.ok && typeof data.token === "string" && data.token) {
        retryRef.current.attempt = 0;
        tokenRef.current = data.token;
        setEmbedToken(data.token);
        writeMirrorCookie(data.token);
        return;
      }
      if (data.error === "refresh_chain_expired") {
        // The current token still works until its own exp; just stop refreshing.
        chainClosedRef.current = true;
        return;
      }
    } catch {
      status = null; // offline / DNS / captive-portal timeout
    }
    if (classifyAuthResponse(status) === "clear") {
      // Explicit invalid-token verdict from our server: drop the dead token.
      tokenRef.current = null;
      setEmbedToken(null);
      expireClientCookie(EMBED_TOKEN_HEADER);
      return;
    }
    // Network drop or 5xx: KEEP the token, retry with backoff.
    scheduleRetry();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function scheduleRetry() {
    if (typeof window === "undefined") return;
    const r = retryRef.current;
    if (r.handle !== null) return;
    const delay = DROPOUT_RETRY_MS[Math.min(r.attempt, DROPOUT_RETRY_MS.length - 1)];
    r.attempt += 1;
    r.handle = window.setTimeout(() => {
      r.handle = null;
      void refreshToken();
    }, delay);
  }

  useEffect(() => {
    if (!embedToken || typeof window === "undefined") return;
    const handle = window.setInterval(() => {
      void refreshToken();
    }, REFRESH_INTERVAL_MS);
    const onVisibility = () => {
      if (document.visibilityState === "visible") void refreshToken();
    };
    const onOnline = () => {
      retryRef.current.attempt = 0;
      void refreshToken();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    return () => {
      window.clearInterval(handle);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
      const retry = retryRef.current;
      if (retry.handle !== null) {
        window.clearTimeout(retry.handle);
        retry.handle = null;
      }
    };
  }, [embedToken, refreshToken]);

  const withEmbedAuth = useCallback((init?: RequestInit): RequestInit => {
    const token = tokenRef.current;
    if (!token) return init ?? {};
    const headers = new Headers(init?.headers);
    headers.set(EMBED_TOKEN_HEADER, token);
    headers.set("Authorization", `Bearer ${token}`);
    return { ...init, headers, credentials: init?.credentials ?? "include" };
  }, []);

  const embedFetch = useCallback(
    (input: RequestInfo | URL, init?: RequestInit) =>
      fetch(input, withEmbedAuth(init)),
    [withEmbedAuth],
  );

  const value = useMemo(
    () => ({ embedToken, getEmbedHeaders, withEmbedAuth, embedFetch }),
    [embedToken, getEmbedHeaders, withEmbedAuth, embedFetch],
  );

  return (
    <EmbedSessionContext.Provider value={value}>
      {children}
    </EmbedSessionContext.Provider>
  );
}

export function useEmbedSession(): EmbedSessionContextValue {
  return useContext(EmbedSessionContext);
}
