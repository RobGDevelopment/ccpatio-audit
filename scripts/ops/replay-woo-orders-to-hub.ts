/**
 * Replay paid Woo orders into Hub Path B ingress (`/api/webhooks/woocommerce`)
 * so GHL ecom upsert + QBO ledger listeners can run again.
 *
 * Fetches each order from the Woo REST API, signs the body with
 * WOOCOMMERCE_WEBHOOK_SECRET, and POSTs with x-wc-webhook-source set to the
 * active store host (required after the cutover guard).
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/replay-woo-orders-to-hub.ts --orders=30360,30258
 *   npx dotenv -e .env.local -- tsx scripts/ops/replay-woo-orders-to-hub.ts --orders=30360 --hub=https://hub.ccpatio.com
 *
 * Prerequisites for Opportunities + QBO visibility:
 *   GHL_ECOM_SYNC_MODE=live + pipeline/stage env vars
 *   WOO_LEDGER_MODE=live + QBO_LEDGER_MODE=live
 *   Active store host aligned with x-wc-webhook-source
 *   (portal DB host, e.g. ccpatiodev.primeview.com, OR env WOOCOMMERCE_URL)
 */
import { createHmac, randomUUID } from "node:crypto";
import { loadWooCredentialsFromDbDirect } from "@/server/woocommerce/woo-credentials-store";

function argValue(flag: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`${flag}=`));
  return hit ? hit.slice(flag.length + 1).trim() : undefined;
}

function parseOrderIds(): string[] {
  const raw = argValue("--orders") ?? "";
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^\d+$/.test(s));
}

function basicAuth(key: string, secret: string): string {
  return `Basic ${Buffer.from(`${key}:${secret}`).toString("base64")}`;
}

function signBody(body: string, secret: string): string {
  return createHmac("sha256", secret).update(body, "utf8").digest("base64");
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return url
      .replace(/^https?:\/\//i, "")
      .split("/")[0]!
      .toLowerCase()
      .replace(/^www\./, "");
  }
}

async function main(): Promise<void> {
  const orderIds = parseOrderIds();
  if (orderIds.length === 0) {
    console.error("Pass --orders=30360,30258");
    process.exit(1);
  }

  const db = await loadWooCredentialsFromDbDirect();
  const wooBase = (db?.baseUrl || process.env.WOOCOMMERCE_URL || "").replace(
    /\/$/,
    "",
  );
  const wooKey = (db?.consumerKey || process.env.WOOCOMMERCE_CONSUMER_KEY || "").trim();
  const wooSecret = (
    db?.consumerSecret ||
    process.env.WOOCOMMERCE_CONSUMER_SECRET ||
    ""
  ).trim();
  const webhookSecret = process.env.WOOCOMMERCE_WEBHOOK_SECRET?.trim() ?? "";
  const hubBase = (
    argValue("--hub") ||
    process.env.HUB_PUBLIC_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    "https://hub.ccpatio.com"
  ).replace(/\/$/, "");

  if (!wooBase || !wooKey || !wooSecret) {
    console.error("Missing WOOCOMMERCE_URL / CONSUMER_KEY / CONSUMER_SECRET (env or portal DB)");
    process.exit(1);
  }
  if (!webhookSecret) {
    console.error("Missing WOOCOMMERCE_WEBHOOK_SECRET");
    process.exit(1);
  }

  const sourceHost = hostnameOf(wooBase);
  console.log(
    JSON.stringify(
      {
        credSource: db ? "portal_db" : "env",
        wooBase,
        sourceHost,
        hubWebhook: `${hubBase}/api/webhooks/woocommerce`,
        orderIds,
        modes: {
          GHL_ECOM_SYNC_MODE: process.env.GHL_ECOM_SYNC_MODE ?? "log",
          WOO_LEDGER_MODE: process.env.WOO_LEDGER_MODE ?? "log",
          QBO_LEDGER_MODE: process.env.QBO_LEDGER_MODE ?? "log",
          ORDER_PIPELINE_MODE: process.env.ORDER_PIPELINE_MODE ?? "log",
        },
      },
      null,
      2,
    ),
  );

  for (const id of orderIds) {
    const fetchUrl = `${wooBase}/wp-json/wc/v3/orders/${id}`;
    const fetched = await fetch(fetchUrl, {
      headers: {
        Authorization: basicAuth(wooKey, wooSecret),
        Accept: "application/json",
      },
    });
    const text = await fetched.text();
    if (!fetched.ok) {
      console.error(`[${id}] Woo fetch failed ${fetched.status}: ${text.slice(0, 300)}`);
      continue;
    }

    const signature = signBody(text, webhookSecret);
    const deliveryId = randomUUID();
    const res = await fetch(`${hubBase}/api/webhooks/woocommerce`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-wc-webhook-signature": signature,
        "x-wc-webhook-topic": "order.updated",
        "x-wc-webhook-source": `https://${sourceHost}/`,
        "x-wc-webhook-delivery-id": deliveryId,
        "x-wc-webhook-resource": "order",
        "x-wc-webhook-event": "updated",
      },
      body: text,
    });
    const body = await res.text();
    console.log(
      JSON.stringify({
        orderId: id,
        httpStatus: res.status,
        deliveryId,
        sourceHost,
        response: body.slice(0, 500),
      }),
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
