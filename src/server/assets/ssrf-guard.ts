/**
 * Strict SSRF guard for server-side image fetches.
 * HTTPS + hostname allowlist + post-DNS private/metadata IP denial.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const ALLOWED_HOST_SUFFIXES = [
  "ccpatio.com",
  "supabase.co",
  "supabase.in",
  "cloudfront.net",
  "imgix.net",
  "wp.com",
  "wordpress.com",
] as const;

const ALLOWED_EXACT_HOSTS = new Set([
  "www.ccpatio.com",
  "ccpatio.com",
  "ccpatiodev2.primeview.com",
]);

export type SsrfGuardResult =
  | { ok: true; url: URL }
  | { ok: false; status: 400 | 403; error: string };

function hostAllowed(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (!host) return false;
  if (ALLOWED_EXACT_HOSTS.has(host)) return true;
  return ALLOWED_HOST_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`),
  );
}

function ipv4Octets(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums;
}

/** True for private, loopback, link-local, and cloud-metadata ranges. */
export function isBlockedIpAddress(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) {
    const o = ipv4Octets(ip);
    if (!o) return true;
    const [a, b] = o;
    if (a === 10) return true; // 10/8
    if (a === 127) return true; // 127/8
    if (a === 0) return true; // 0/8
    if (a === 169 && b === 254) return true; // 169.254/16 link-local + metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
    if (a === 192 && b === 168) return true; // 192.168/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64/10 CGNAT
    if (a === 192 && b === 0 && o[2] === 0) return true; // 192.0.0.0/24
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (version === 6) {
    const normalized = ip.toLowerCase();
    if (normalized === "::" || normalized === "::1") return true;
    if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true; // ULA
    if (normalized.startsWith("fe80")) return true; // link-local
    if (normalized.startsWith("ff")) return true; // multicast
    // IPv4-mapped
    if (normalized.includes(".")) {
      const mapped = normalized.split(":").pop() ?? "";
      if (isIP(mapped) === 4) return isBlockedIpAddress(mapped);
    }
    return false;
  }
  return true;
}

export async function assertSafeRemoteImageUrl(
  raw: string,
): Promise<SsrfGuardResult> {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return { ok: false, status: 400, error: "url must be an absolute https URL" };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, status: 400, error: "Only https image URLs are allowed" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, status: 400, error: "Credentials in URL are not allowed" };
  }
  if (/\.(glb|gltf|usdz)(\?|$)/i.test(parsed.pathname)) {
    return { ok: false, status: 400, error: "Mesh URLs are not images" };
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!hostAllowed(hostname)) {
    return {
      ok: false,
      status: 403,
      error: "Image host is not on the approved allowlist",
    };
  }

  // Literal IP hostnames must still pass private-range checks.
  if (isIP(hostname)) {
    if (isBlockedIpAddress(hostname)) {
      return {
        ok: false,
        status: 403,
        error: "Private or metadata IP addresses are blocked",
      };
    }
    return { ok: true, url: parsed };
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    return { ok: false, status: 400, error: "Could not resolve image hostname" };
  }
  if (!addresses.length) {
    return { ok: false, status: 400, error: "Could not resolve image hostname" };
  }
  for (const entry of addresses) {
    if (isBlockedIpAddress(entry.address)) {
      return {
        ok: false,
        status: 403,
        error: "Resolved host points to a private or metadata address",
      };
    }
  }

  return { ok: true, url: parsed };
}
