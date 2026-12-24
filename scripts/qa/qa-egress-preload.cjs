/**
 * QA egress preload for the isolated `:3105` QA server (Phase 0a, docs/PHONE_FIRST_APP_BUILD_PLAN.md §5).
 *
 * Load it with NODE_OPTIONS so it patches the process before Next.js starts:
 *
 *   QA_EGRESS_BLOCK=1 DISABLE_EXTERNAL_OAUTH_REFRESH=1 POSTGRES_POOL_MAX=2 \
 *   CATALOG_PUBLISH_MODE=log WOO_CATALOG_PUBLISH_MODE=log WOO_LEDGER_MODE=log \
 *   QBO_LEDGER_MODE=log CLOVER_LEDGER_MODE=log GHL_ECOM_SYNC_MODE=log ORDER_PIPELINE_MODE=log \
 *   NODE_OPTIONS=--require=./scripts/qa/qa-egress-preload.cjs  npx next start -p 3105
 *
 * Every outbound HTTP(S) request and raw TCP/TLS connect is logged to stderr as
 * `[qa-egress] <ALLOW|BLOCK> <method> <host><path>` (query strings are never logged).
 * With QA_EGRESS_BLOCK=1, any host that is not local or Supabase (database + storage) is
 * refused BEFORE a socket opens, so no vendor (Woo, Katana, GHL, Intuit, Clover, FedEx,
 * Resend, Inngest, …) receives a request. QA_EGRESS_BLOCK=1 also puts the catalog
 * publish guard (`src/server/catalog/publish-guard.ts`) into Practice mode.
 *
 * Optional: QA_EGRESS_ALLOW="host1,host2" adds exact hostnames to the allowlist.
 * Contains no secrets and no machine-specific paths.
 */
"use strict";

const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const tls = require("node:tls");

const MARK = Symbol.for("ccpatio.qaEgressPreload");
if (!globalThis[MARK]) {
  globalThis[MARK] = true;

  const BLOCK = process.env.QA_EGRESS_BLOCK === "1";
  const extraAllow = new Set(
    String(process.env.QA_EGRESS_ALLOW || "")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  );

  /** True for hosts the QA server may reach: loopback, Supabase, explicit extras. */
  const isAllowedHost = (rawHost) => {
    const host = String(rawHost || "")
      .trim()
      .toLowerCase()
      .replace(/^\[|\]$/g, "");
    if (!host) return true;
    if (host === "localhost" || host === "::1" || host === "0.0.0.0") return true;
    if (/^127(\.\d{1,3}){3}$/.test(host)) return true;
    if (host.endsWith(".localhost")) return true;
    if (/(^|\.)supabase\.co$/.test(host) || /(^|\.)supabase\.com$/.test(host)) return true;
    return extraAllow.has(host);
  };

  const log = (verdict, method, host, path) => {
    const safePath = String(path || "/").split("?")[0].slice(0, 80);
    process.stderr.write(`[qa-egress] ${verdict} ${method || "GET"} ${host}${safePath}\n`);
  };

  /** Decide, log, and throw when blocked. */
  const check = (method, host, path, ErrorCtor) => {
    const ok = isAllowedHost(host);
    log(ok || !BLOCK ? "ALLOW" : "BLOCK", method, host, path);
    if (!ok && BLOCK) {
      throw new ErrorCtor(`qa-egress blocked outbound request to ${host}`);
    }
  };

  // 1) WHATWG fetch (undici) — Next.js wraps whatever globalThis.fetch is at boot.
  const origFetch = globalThis.fetch;
  if (typeof origFetch === "function") {
    globalThis.fetch = async function qaFetch(input, init) {
      let url;
      try {
        url = new URL(typeof input === "string" || input instanceof URL ? String(input) : input && input.url);
      } catch {
        return origFetch(input, init);
      }
      if (url.protocol === "http:" || url.protocol === "https:") {
        const method = (init && init.method) || (input && typeof input === "object" && input.method) || "GET";
        check(String(method).toUpperCase(), url.hostname, url.pathname, TypeError);
      }
      return origFetch(input, init);
    };
  }

  // 2) node:http / node:https request + get.
  for (const mod of [http, https]) {
    for (const fn of ["request", "get"]) {
      const orig = mod[fn];
      mod[fn] = function qaRequest(...args) {
        let host = "";
        let path = "/";
        let method = "GET";
        const a0 = args[0];
        if (typeof a0 === "string" || a0 instanceof URL) {
          const u = new URL(String(a0));
          host = u.hostname;
          path = u.pathname;
          const o = args[1] && typeof args[1] === "object" ? args[1] : {};
          method = o.method || method;
        } else if (a0 && typeof a0 === "object") {
          host = a0.hostname || a0.host || "";
          path = a0.path || "/";
          method = a0.method || method;
        }
        check(String(method).toUpperCase(), String(host).replace(/:\d+$/, ""), path, Error);
        return orig.apply(this, args);
      };
    }
  }

  // 3) Raw TCP / TLS sockets (covers clients that bypass http/fetch). IPC paths pass.
  const socketHost = (args) => {
    const a0 = args[0];
    if (a0 && typeof a0 === "object") {
      if (a0.path) return null;
      return a0.host || a0.hostname || "localhost";
    }
    if (typeof a0 === "number" || /^\d+$/.test(String(a0))) {
      return typeof args[1] === "string" ? args[1] : "localhost";
    }
    return null; // string path → unix socket / named pipe
  };
  for (const [mod, names] of [
    [net, ["connect", "createConnection"]],
    [tls, ["connect"]],
  ]) {
    for (const fn of names) {
      const orig = mod[fn];
      if (typeof orig !== "function") continue;
      mod[fn] = function qaConnect(...args) {
        const host = socketHost(args);
        if (host !== null) check("CONNECT", host, "", Error);
        return orig.apply(this, args);
      };
    }
  }

  process.stderr.write(`[qa-egress] preload active block=${BLOCK}\n`);

  module.exports = { isAllowedHost, blocking: BLOCK };
} else {
  module.exports = { blocking: process.env.QA_EGRESS_BLOCK === "1" };
}
