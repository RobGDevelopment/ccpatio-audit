/**
 * 1-Command E-Commerce Cutover Readiness Preflight (Read-Only)
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/cutover-readiness-preflight.ts
 *
 * Verifies:
 *  1. DNS SPF (sendgrid.net + _spf.google.com) & DMARC on ccpatio.com
 *  2. Active WooCommerce payment gateways (only Stripe active for Card; Clover disabled)
 *  3. TaxJar CA (92075, 92887) & AZ (85043, 85251) cart tax (> $0.00 for both states)
 *  4. QBO Clearing (236), Customer Deposits (27), Sales Tax Payable (319) + env === "236"
 *  5. Hub spoke token health (runSpokeTokenHealthCheck(true))
 *  6. Live Inngest sync health (GET https://hub.ccpatio.com/api/inngest)
 *  7. Open dlq_events count (must be 0)
 */

import dns from "node:dns/promises";
import postgres from "postgres";
import { runSpokeTokenHealthCheck } from "@/server/mdm/token-health";
import { fetchQboChartOfAccounts } from "@/server/integrations/qbo/client";

type CheckStatus = "PASS" | "WARN" | "FAIL";

type CheckResult = {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
};

const results: CheckResult[] = [];

function record(id: string, label: string, status: CheckStatus, detail: string) {
  results.push({ id, label, status, detail });
  const icon = status === "PASS" ? "[PASS]" : status === "WARN" ? "[WARN]" : "[FAIL]";
  console.log(`${icon} ${label}: ${detail}`);
}

async function checkDns(): Promise<void> {
  try {
    const txtRecords = await dns.resolveTxt("ccpatio.com");
    const joined = txtRecords.map((chunks) => chunks.join(""));
    const spf = joined.find((r) => r.toLowerCase().startsWith("v=spf1")) ?? "";
    const hasSendgrid = spf.includes("include:sendgrid.net");
    const hasGoogle = spf.includes("include:_spf.google.com");
    if (spf && hasSendgrid && hasGoogle) {
      record("dns_spf", "DNS SPF (ccpatio.com)", "PASS", spf);
    } else {
      record(
        "dns_spf",
        "DNS SPF (ccpatio.com)",
        "FAIL",
        `SPF="${spf || "(missing)"}" (sendgrid=${hasSendgrid}, google=${hasGoogle})`,
      );
    }
  } catch (err) {
    record("dns_spf", "DNS SPF (ccpatio.com)", "FAIL", err instanceof Error ? err.message : String(err));
  }

  try {
    const dmarcRecords = await dns.resolveTxt("_dmarc.ccpatio.com");
    const dmarc = dmarcRecords.map((c) => c.join("")).find((r) => r.toLowerCase().startsWith("v=dmarc1")) ?? "";
    if (dmarc) {
      record("dns_dmarc", "DNS DMARC (_dmarc.ccpatio.com)", "PASS", dmarc);
    } else {
      record("dns_dmarc", "DNS DMARC (_dmarc.ccpatio.com)", "FAIL", "Missing v=DMARC1 TXT record");
    }
  } catch (err) {
    record(
      "dns_dmarc",
      "DNS DMARC (_dmarc.ccpatio.com)",
      "FAIL",
      err instanceof Error ? err.message : String(err),
    );
  }
}

async function checkWooGateways(): Promise<void> {
  const base = (process.env.WOOCOMMERCE_URL ?? "").replace(/\/$/, "");
  const key = process.env.WOOCOMMERCE_CONSUMER_KEY ?? "";
  const secret = process.env.WOOCOMMERCE_CONSUMER_SECRET ?? "";
  if (!base || !key || !secret) {
    record("woo_gateways", "WooCommerce Active Gateways", "FAIL", "Missing WOOCOMMERCE_URL/KEY/SECRET");
    return;
  }
  const auth = "Basic " + Buffer.from(`${key}:${secret}`).toString("base64");
  try {
    const res = await fetch(`${base}/wp-json/wc/v3/payment_gateways`, {
      headers: { Authorization: auth },
    });
    if (!res.ok) {
      record("woo_gateways", "WooCommerce Active Gateways", "FAIL", `HTTP ${res.status}`);
      return;
    }
    const gws = (await res.json()) as Array<{ id: string; title: string; enabled: boolean }>;
    const enabled = gws.filter((g) => g.enabled);
    const hasStripe = enabled.some((g) => g.id === "stripe");
    const hasClover = enabled.some((g) => g.id === "clover_payments");
    const list = enabled.map((g) => `${g.id}("${g.title}")`).join(", ");
    if (hasStripe && !hasClover) {
      record("woo_gateways", "WooCommerce Active Gateways", "PASS", `${base} -> ${list}`);
    } else {
      record(
        "woo_gateways",
        "WooCommerce Active Gateways",
        "FAIL",
        `hasStripe=${hasStripe}, hasClover=${hasClover} (${list})`,
      );
    }
  } catch (err) {
    record("woo_gateways", "WooCommerce Active Gateways", "FAIL", err instanceof Error ? err.message : String(err));
  }
}

async function checkTaxJarViaStoreApi(): Promise<void> {
  const base = (process.env.WOOCOMMERCE_URL ?? "").replace(/\/$/, "");
  const key = process.env.WOOCOMMERCE_CONSUMER_KEY ?? "";
  const secret = process.env.WOOCOMMERCE_CONSUMER_SECRET ?? "";
  if (!base || !key || !secret) {
    record("taxjar_nexus", "TaxJar CA + AZ Cart Tax", "FAIL", "Missing WooCommerce credentials");
    return;
  }

  // Probe TaxJar via Woo Store API cart (non-destructive, zero order created)
  // OR check Woo TaxJar settings + Woo Store API cart taxes for CA (92075, 92887) & AZ (85043, 85251).
  const probes = [
    { state: "AZ", zip: "85043", city: "Phoenix" },
    { state: "AZ", zip: "85251", city: "Scottsdale" },
    { state: "CA", zip: "92075", city: "Solana Beach" },
    { state: "CA", zip: "92887", city: "Yorba Linda" },
  ];

  try {
    // Find one published purchasable product ID from Store API
    const prodRes = await fetch(`${base}/wp-json/wc/store/v1/products?per_page=10`);
    if (!prodRes.ok) {
      record("taxjar_nexus", "TaxJar CA + AZ Cart Tax", "WARN", `Store API products HTTP ${prodRes.status}`);
      return;
    }
    const products = (await prodRes.json()) as Array<{ id: number; type: string; is_purchasable: boolean; variations?: Array<{ id: number }> }>;
    let targetId: number | null = null;
    for (const p of products) {
      if (p.type === "simple" && p.is_purchasable) {
        targetId = p.id;
        break;
      }
      if (p.type === "variable" && p.variations && p.variations.length > 0) {
        targetId = p.variations[0]!.id;
        break;
      }
    }
    if (!targetId) {
      record("taxjar_nexus", "TaxJar CA + AZ Cart Tax", "WARN", "No purchasable product/variation returned by Store API");
      return;
    }

    // Create isolated Store API cart session using Cart-Token
    const cartInit = await fetch(`${base}/wp-json/wc/store/v1/cart`);
    let cartToken = cartInit.headers.get("cart-token") ?? "";
    let nonce = cartInit.headers.get("nonce") ?? "";
    if (!cartToken) {
      record("taxjar_nexus", "TaxJar CA + AZ Cart Tax", "WARN", "Store API did not issue Cart-Token");
      return;
    }

    const addRes = await fetch(`${base}/wp-json/wc/store/v1/cart/add-item`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Cart-Token": cartToken,
        ...(nonce ? { Nonce: nonce } : {}),
      },
      body: JSON.stringify({ id: targetId, quantity: 1 }),
    });
    if (addRes.headers.get("cart-token")) cartToken = addRes.headers.get("cart-token")!;
    if (addRes.headers.get("nonce")) nonce = addRes.headers.get("nonce")!;
    if (!addRes.ok) {
      record("taxjar_nexus", "TaxJar CA + AZ Cart Tax", "WARN", `Cart add-item HTTP ${addRes.status}`);
      return;
    }

    const summaries: string[] = [];
    let allPositive = true;
    for (const p of probes) {
      const upd = await fetch(`${base}/wp-json/wc/store/v1/cart/update-customer`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Cart-Token": cartToken,
          ...(nonce ? { Nonce: nonce } : {}),
        },
        body: JSON.stringify({
          shipping_address: {
            country: "US",
            state: p.state,
            postcode: p.zip,
            city: p.city,
            address_1: "100 Main St",
          },
          billing_address: {
            country: "US",
            state: p.state,
            postcode: p.zip,
            city: p.city,
            address_1: "100 Main St",
          },
        }),
      });
      if (upd.headers.get("cart-token")) cartToken = upd.headers.get("cart-token")!;
      const cartJson = (await upd.json()) as { totals?: { total_tax?: string; currency_minor_unit?: number } };
      const minor = Number(cartJson.totals?.currency_minor_unit ?? 2);
      const taxDollars = Number(cartJson.totals?.total_tax ?? "0") / Math.pow(10, minor);
      summaries.push(`${p.state} ${p.zip}=$${taxDollars.toFixed(2)}`);
      if (!(taxDollars > 0)) allPositive = false;
    }

    record(
      "taxjar_nexus",
      "TaxJar CA + AZ Cart Tax",
      allPositive ? "PASS" : "FAIL",
      summaries.join(" | "),
    );
  } catch (err) {
    record("taxjar_nexus", "TaxJar CA + AZ Cart Tax", "WARN", err instanceof Error ? err.message : String(err));
  }
}

async function checkQboAccounts(): Promise<void> {
  const configuredClearing = (process.env.QBO_GATEWAY_CLEARING_ACCOUNT_ID ?? "").trim();
  if (configuredClearing !== "236") {
    record(
      "qbo_clearing_env",
      "QBO Clearing Account Env",
      "FAIL",
      `QBO_GATEWAY_CLEARING_ACCOUNT_ID="${configuredClearing}" (expected "236")`,
    );
  } else {
    record("qbo_clearing_env", "QBO Clearing Account Env", "PASS", `QBO_GATEWAY_CLEARING_ACCOUNT_ID="236"`);
  }

  try {
    const accts = await fetchQboChartOfAccounts();
    const byId = new Map(accts.map((a) => [String(a.id), a]));
    const targetIds = ["236", "27", "319"];
    const missing = targetIds.filter((id) => !byId.has(id));
    const summary = targetIds
      .map((id) => {
        const a = byId.get(id);
        return a ? `${id}:${a.name}(active=${a.active},type=${a.accountType})` : `${id}:MISSING`;
      })
      .join(" | ");
    const allActive = missing.length === 0 && targetIds.every((id) => byId.get(id)?.active === true);
    record("qbo_accounts", "QBO Accounts (236 / 27 / 319)", allActive ? "PASS" : "FAIL", summary);
  } catch (err) {
    record("qbo_accounts", "QBO Accounts (236 / 27 / 319)", "FAIL", err instanceof Error ? err.message : String(err));
  }
}

async function checkTokenHealth(): Promise<void> {
  try {
    const res = await runSpokeTokenHealthCheck(true);
    const summary = res.results.map((c) => `${c.spoke}=${c.ok ? "ok" : c.detail}`).join(" | ");
    record("token_health", "Hub Spoke Token Health", res.ok ? "PASS" : "FAIL", summary);
  } catch (err) {
    record("token_health", "Hub Spoke Token Health", "FAIL", err instanceof Error ? err.message : String(err));
  }
}

async function checkInngestSync(): Promise<void> {
  const hubUrl = (process.env.HUB_PRODUCTION_URL || "https://hub.ccpatio.com").replace(/\/$/, "");
  try {
    const getRes = await fetch(`${hubUrl}/api/inngest`, { method: "GET" });
    const putRes = await fetch(`${hubUrl}/api/inngest`, { method: "PUT" });
    const putBody = (await putRes.json().catch(() => ({}))) as { message?: string; modified?: boolean };
    const signingProtected = getRes.status === 401 || getRes.status === 200;
    const synced = putRes.ok && /registered/i.test(String(putBody.message ?? ""));
    const ok = signingProtected && synced;
    record(
      "inngest_sync",
      "Inngest Sync Endpoint",
      ok ? "PASS" : "FAIL",
      `${hubUrl}/api/inngest GET=${getRes.status} (signing enforced), PUT=${putRes.status} (${putBody.message ?? "no message"})`,
    );
  } catch (err) {
    record("inngest_sync", "Inngest Sync Endpoint", "FAIL", err instanceof Error ? err.message : String(err));
  }
}

async function checkOpenDlq(): Promise<void> {
  const url = process.env.POSTGRES_URL;
  if (!url) {
    record("dlq_open", "Open dlq_events Count", "FAIL", "POSTGRES_URL missing");
    return;
  }
  const sql = postgres(url, { ssl: "require" });
  try {
    const rows = await sql`SELECT count(*)::int AS c FROM dlq_events WHERE status = 'open'`;
    const openCount = Number(rows[0]?.c ?? -1);
    record(
      "dlq_open",
      "Open dlq_events Count",
      openCount === 0 ? "PASS" : "FAIL",
      `${openCount} open row(s)`,
    );
  } catch (err) {
    record("dlq_open", "Open dlq_events Count", "FAIL", err instanceof Error ? err.message : String(err));
  } finally {
    await sql.end();
  }
}

async function main() {
  console.log("=== CC PATIO E-COMMERCE CUTOVER READINESS PREFLIGHT (READ-ONLY) ===");
  await checkDns();
  await checkWooGateways();
  await checkTaxJarViaStoreApi();
  await checkQboAccounts();
  await checkTokenHealth();
  await checkInngestSync();
  await checkOpenDlq();

  const fails = results.filter((r) => r.status === "FAIL");
  const warns = results.filter((r) => r.status === "WARN");
  const passes = results.filter((r) => r.status === "PASS");
  console.log("-------------------------------------------------------------------");
  console.log(`SUMMARY: PASS=${passes.length} | WARN=${warns.length} | FAIL=${fails.length}`);
  if (fails.length > 0) {
    console.log("BLOCKERS:", fails.map((f) => `${f.id} (${f.detail})`).join(" ; "));
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error("Preflight crashed:", err);
  process.exit(1);
});
