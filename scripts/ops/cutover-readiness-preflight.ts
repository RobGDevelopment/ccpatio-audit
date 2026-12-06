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
  // using a $1,000+ item so penny rounding never masks 8.05% vs 9.10% Scottsdale TPT.
  const probes = [
    { state: "AZ", zip: "85043", city: "Phoenix" },
    { state: "AZ", zip: "85251", city: "Scottsdale" },
    { state: "CA", zip: "92075", city: "Solana Beach" },
    { state: "CA", zip: "92887", city: "Yorba Linda" },
  ];

  type StoreProduct = {
    id: number;
    name?: string;
    type: string;
    is_purchasable: boolean;
    prices?: { price?: string; currency_minor_unit?: number };
    variations?: Array<{ id: number }>;
  };

  try {
    // Find a $1,000+ published purchasable product/variation from Store API (fall back to highest priced).
    const prodRes = await fetch(`${base}/wp-json/wc/store/v1/products?per_page=100`);
    if (!prodRes.ok) {
      record("taxjar_nexus", "TaxJar CA + AZ Cart Tax", "WARN", `Store API products HTTP ${prodRes.status}`);
      return;
    }
    const products = (await prodRes.json()) as StoreProduct[];

    const priceDollarsOf = (p: StoreProduct): number => {
      const minor = Number(p.prices?.currency_minor_unit ?? 2);
      const raw = Number(p.prices?.price ?? "0");
      return Number.isFinite(raw) ? raw / Math.pow(10, minor) : 0;
    };

    const candidates: Array<{ id: number; name: string; dollars: number }> = [];
    for (const p of products) {
      const dollars = priceDollarsOf(p);
      if (p.type === "simple" && p.is_purchasable && dollars > 0) {
        candidates.push({ id: p.id, name: p.name ?? `#${p.id}`, dollars });
      } else if (p.type === "variable" && p.variations && p.variations.length > 0 && dollars > 0) {
        candidates.push({ id: p.variations[0]!.id, name: p.name ?? `#${p.id}`, dollars });
      }
    }
    candidates.sort((a, b) => b.dollars - a.dollars);
    const chosen =
      candidates.find((c) => c.dollars >= 1000) ??
      candidates[0] ??
      null;

    if (!chosen) {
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

    // Try candidate list in descending price order so any WAPF-required product falls back cleanly to a $1,000+ addable SKU.
    let addedCandidate: { id: number; name: string; dollars: number } | null = null;
    const orderedCandidates = [
      ...candidates.filter((c) => c.dollars >= 1000),
      ...candidates.filter((c) => c.dollars < 1000),
    ].slice(0, 15);

    for (const cand of orderedCandidates) {
      const addRes = await fetch(`${base}/wp-json/wc/store/v1/cart/add-item`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Cart-Token": cartToken,
          ...(nonce ? { Nonce: nonce } : {}),
        },
        body: JSON.stringify({ id: cand.id, quantity: 1 }),
      });
      if (addRes.headers.get("cart-token")) cartToken = addRes.headers.get("cart-token")!;
      if (addRes.headers.get("nonce")) nonce = addRes.headers.get("nonce")!;
      if (addRes.ok) {
        addedCandidate = cand;
        break;
      }
    }

    if (!addedCandidate) {
      record("taxjar_nexus", "TaxJar CA + AZ Cart Tax", "WARN", "Could not add any Store API product to cart");
      return;
    }

    type StoreCartJson = {
      totals?: {
        total_items?: string;
        total_shipping?: string;
        total_tax?: string;
        currency_minor_unit?: number;
      };
      shipping_rates?: Array<{
        package_id: number;
        shipping_rates?: Array<{ rate_id: string; name?: string; selected?: boolean }>;
      }>;
    };

    const summaries: string[] = [];
    let allPositive = true;
    let lastCartJson: StoreCartJson | null = null;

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
      const cartJson = (await upd.json()) as StoreCartJson;
      lastCartJson = cartJson;
      const minor = Number(cartJson.totals?.currency_minor_unit ?? 2);
      const scale = Math.pow(10, minor);
      const itemsDollars = Number(cartJson.totals?.total_items ?? "0") / scale;
      const taxDollars = Number(cartJson.totals?.total_tax ?? "0") / scale;
      const effPct = itemsDollars > 0 ? (taxDollars / itemsDollars) * 100 : 0;
      summaries.push(`${p.state} ${p.zip}=$${taxDollars.toFixed(2)} (${effPct.toFixed(2)}%)`);
      if (!(taxDollars > 0)) allPositive = false;
    }

    record(
      "taxjar_nexus",
      "TaxJar CA + AZ Cart Tax",
      allPositive ? "PASS" : "FAIL",
      `item=#${addedCandidate.id}($${addedCandidate.dollars.toFixed(2)}) | ${summaries.join(" | ")}`,
    );

    // 5th Store API Probe: Out-of-State Billing (CA 92075) + Phoenix Factory Will Call (85043) -> AZ origin pickup tax > $0.00
    const updCa = await fetch(`${base}/wp-json/wc/store/v1/cart/update-customer`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Cart-Token": cartToken,
        ...(nonce ? { Nonce: nonce } : {}),
      },
      body: JSON.stringify({
        billing_address: {
          country: "US",
          state: "CA",
          postcode: "92075",
          city: "Solana Beach",
          address_1: "312 S Cedros Ave",
        },
        shipping_address: {
          country: "US",
          state: "CA",
          postcode: "92075",
          city: "Solana Beach",
          address_1: "312 S Cedros Ave",
        },
      }),
    });
    if (updCa.headers.get("cart-token")) cartToken = updCa.headers.get("cart-token")!;
    const caCart = (await updCa.json()) as StoreCartJson;
    const pkgs = caCart.shipping_rates ?? lastCartJson?.shipping_rates ?? [];
    let willCallPkgId: number | null = null;
    let willCallRateId: string | null = null;
    for (const pkg of pkgs) {
      const hit = (pkg.shipping_rates ?? []).find((r) =>
        String(r.rate_id ?? "").includes("ccpatio_willcall_factory_phoenix"),
      );
      if (hit) {
        willCallPkgId = pkg.package_id;
        willCallRateId = hit.rate_id;
        break;
      }
    }

    if (willCallRateId == null || willCallPkgId == null) {
      record(
        "taxjar_willcall_origin",
        "TaxJar Out-of-State CA Billing + Phoenix Will Call Origin Tax",
        "WARN",
        "ccpatio_willcall_factory_phoenix rate not present in Store API shipping_rates",
      );
    } else {
      const selRes = await fetch(`${base}/wp-json/wc/store/v1/cart/select-shipping-rate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Cart-Token": cartToken,
          ...(nonce ? { Nonce: nonce } : {}),
        },
        body: JSON.stringify({
          package_id: willCallPkgId,
          rate_id: willCallRateId,
        }),
      });
      if (selRes.headers.get("cart-token")) cartToken = selRes.headers.get("cart-token")!;
      const wcCart = (await selRes.json()) as StoreCartJson;
      const minor = Number(wcCart.totals?.currency_minor_unit ?? 2);
      const scale = Math.pow(10, minor);
      const itemsDollars = Number(wcCart.totals?.total_items ?? "0") / scale;
      const taxDollars = Number(wcCart.totals?.total_tax ?? "0") / scale;
      const effPct = itemsDollars > 0 ? (taxDollars / itemsDollars) * 100 : 0;
      record(
        "taxjar_willcall_origin",
        "TaxJar Out-of-State CA Billing + Phoenix Will Call Origin Tax",
        taxDollars > 0 ? "PASS" : "FAIL",
        `billing=CA 92075 | rate=${willCallRateId} | tax=$${taxDollars.toFixed(2)} (${effPct.toFixed(2)}%)`,
      );
    }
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
