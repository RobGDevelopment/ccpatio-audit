import { EMBED_TOKEN_HEADER } from "@/lib/embed-auth";

/**
 * Embed auth for client components that run OUTSIDE (or before) `EmbedSessionProvider`.
 *
 * Inside the provider, `useEmbedSession().embedFetch` remains PREFERRED: it always carries the
 * freshest (auto-refreshed) HMAC token. `portalFetch` is the fallback for components/helpers
 * that cannot reach the React context — it re-derives the token from the page URL or the
 * mirrored cookie the provider writes.
 */

const TOKEN_QUERY_KEYS = ["token", "embedToken", "ghl_token", "ghl_embed_token"] as const;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Forward GHL embed auth from the current page URL + cookies for iframe API calls. */
export function resolvePortalEmbedToken(): string | null {
  if (typeof window === "undefined") return null;

  const params = new URLSearchParams(window.location.search);
  for (const key of TOKEN_QUERY_KEYS) {
    const value = params.get(key)?.trim();
    if (value) return value;
  }

  // Cookie mirror written by EmbedSessionProvider.
  if (typeof document !== "undefined") {
    const match = document.cookie.match(
      new RegExp(`(?:^|;\\s*)${escapeRegExp(EMBED_TOKEN_HEADER)}=([^;]+)`),
    );
    if (match?.[1]) {
      try {
        return decodeURIComponent(match[1]);
      } catch {
        return match[1];
      }
    }
  }
  return null;
}

export async function portalFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const headers = new Headers(init?.headers);
  const token = resolvePortalEmbedToken();
  if (token) {
    headers.set(EMBED_TOKEN_HEADER, token);
    headers.set("Authorization", `Bearer ${token}`);
  }
  return fetch(input, { ...init, headers, credentials: init?.credentials ?? "include" });
}
