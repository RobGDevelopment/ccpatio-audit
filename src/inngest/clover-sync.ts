import { inngest } from "@/inngest/client";
import { fetchCloverOrder } from "@/server/integrations/clover/client";
import { pushToQBO } from "@/server/integrations/qbo/client";
import { getDb } from "@/server/db/client";
import { pos_receipts, sku_mappings } from "@/server/db/schema";
import { eq } from "drizzle-orm";
import { canPostToQbo } from "@/server/pipeline/ledger-mode";
import {
  isSolanaBeachExcluded,
  solanaBeachSkipped,
} from "@/server/ledger/solana-beach-exclusion";

const WOO_GATEWAY_ORDER_RE =
  /\bwoo(?:commerce)?[-\s#:]*\d+|\bccpatio\.com\b|\bccpatiodev\d*\.primeview\.com\b/i;

function isWooCommerceCloverOrder(cloverOrder: Record<string, unknown>): boolean {
  const hay = [
    cloverOrder.note,
    cloverOrder.title,
    cloverOrder.externalReferenceId,
    (cloverOrder.orderType as { label?: unknown } | undefined)?.label,
  ]
    .filter((v) => typeof v === "string")
    .join(" ");
  if (WOO_GATEWAY_ORDER_RE.test(hay)) return true;
  const items =
    (
      cloverOrder.lineItems as
        | { elements?: Array<{ name?: unknown; note?: unknown }> }
        | undefined
    )?.elements ?? [];
  return items.some((it) =>
    WOO_GATEWAY_ORDER_RE.test(`${String(it?.name ?? "")} ${String(it?.note ?? "")}`),
  );
}

/**
 * Handler body, exported so the ledger containment gate can be unit tested
 * without an Inngest runtime.
 */
export async function runCloverPaymentSync({
  event,
  step,
}: {
  event: { data: unknown };
  step: { run: <T>(id: string, fn: () => Promise<T>) => Promise<T> };
}) {
    const { merchantId, paymentId } = event.data as { merchantId: string, paymentId: string };
    // Schema and Clover REST API require bare Clover payment ids (never raw webhook `P:` prefix).
    const barePaymentId = paymentId.startsWith("P:") ? paymentId.slice(2) : paymentId;

    // Step 1: Hydrate using barePaymentId so `/payments/${barePaymentId}` never 404s on `P:...`.
    const cloverOrder = await step.run("fetch-clover-order", async () => {
      return await fetchCloverOrder(merchantId, barePaymentId);
    }) as Awaited<ReturnType<typeof fetchCloverOrder>>;

    // Deterministic QBO requestId derived from bare Clover payment ID
    const qboRequestId = `clover-${barePaymentId}`;
    const allowed = canPostToQbo("clover");
    const mode = allowed ? ("live" as const) : ("log" as const);

    // Step 2: Translate + deduplicate WooCommerce gateway orders / non-POS payments cleanly.
    const translation = await step.run("translate-line-items", async () => {
      const orderRecord = (cloverOrder ?? {}) as Record<string, unknown>;
      // Arizona single-realm boundary: Solana Beach Clover terminal never posts to AZ QBO.
      if (
        isSolanaBeachExcluded({
          cloverMerchantId: merchantId,
        })
      ) {
        const skip = solanaBeachSkipped();
        return {
          skipped: true as const,
          reason: skip.reason,
          items: [] as Array<{ qboItemId: string; name: string; price: number; qty: number }>,
        };
      }
      if (isWooCommerceCloverOrder(orderRecord)) {
        return {
          skipped: true as const,
          reason: "woocommerce_gateway_order" as const,
          items: [] as Array<{ qboItemId: string; name: string; price: number; qty: number }>,
        };
      }

      const lineItems = cloverOrder?.lineItems?.elements || [];
      if (lineItems.length === 0) {
        return {
          skipped: true as const,
          reason: "no_pos_line_items" as const,
          items: [] as Array<{ qboItemId: string; name: string; price: number; qty: number }>,
        };
      }

      const translated: Array<{ qboItemId: string, name: string, price: number, qty: number }> = [];
      const db = getDb();

      for (const item of lineItems) {
        if (!item?.id) {
          return {
            skipped: true as const,
            reason: "unmapped_custom_pos_item" as const,
            items: [] as Array<{ qboItemId: string; name: string; price: number; qty: number }>,
          };
        }
        const [mapping] = await db
          .select({ qbo_item_id: sku_mappings.qbo_item_id })
          .from(sku_mappings)
          .where(eq(sku_mappings.clover_item_id, item.id))
          .limit(1);

        if (!mapping || !mapping.qbo_item_id) {
          return {
            skipped: true as const,
            reason: "missing_clover_item_mapping" as const,
            items: [] as Array<{ qboItemId: string; name: string; price: number; qty: number }>,
          };
        }

        translated.push({
          qboItemId: mapping.qbo_item_id,
          name: item.name,
          price: item.price,
          qty: item.unitQty || 1,
        });
      }
      return { skipped: false as const, reason: null, items: translated };
    });

    if (translation.skipped) {
      await step.run("record-pos-receipt-ignored", async () => {
        const db = getDb();
        await db
          .insert(pos_receipts)
          .values({
            merchant_id: merchantId,
            clover_payment_id: barePaymentId,
            clover_order_id: cloverOrder?.id ?? null,
            status: "ignored",
            amount_cents: null,
            currency: "USD",
            qbo_request_id: qboRequestId,
            last_error: translation.reason,
          })
          .onConflictDoNothing();
      });
      return {
        success: true as const,
        dryRun: !allowed,
        mode,
        skipped: true as const,
        reason: translation.reason,
      };
    }

    const translatedLineItems = translation.items;

    // Step 3: Format — resolve CustomerRef (block hardcoded "1" in live mode)
    const qboPayload = await step.run("format-qbo-payload", async () => {
      const resolvedCustomerId = process.env.QBO_POS_WALKIN_CUSTOMER_ID?.trim() || "";

      // In live mode, a hardcoded "1" or empty customer ref is a config error.
      if (allowed && (!resolvedCustomerId || resolvedCustomerId === "1")) {
        throw new Error(
          "QBO_POS_WALKIN_CUSTOMER_ID is missing or still set to '1'. " +
          "Configure a real QBO Customer Id before enabling live Clover→QBO posting.",
        );
      }

      return {
        Line: translatedLineItems.map(item => ({
          DetailType: "SalesItemLineDetail",
          Amount: item.price / 100,
          SalesItemLineDetail: {
            ItemRef: {
              value: item.qboItemId
            },
            Qty: item.qty,
            UnitPrice: item.price / 100
          }
        })),
        CustomerRef: {
          value: resolvedCustomerId || "1"
        }
      };
    });

    // Record pos_receipt idempotently (onConflict on merchant_id + clover_payment_id)
    const totalCents = translatedLineItems.reduce(
      (sum, item) => sum + item.price * (item.qty || 1),
      0,
    );
    await step.run("record-pos-receipt", async () => {
      const db = getDb();
      await db
        .insert(pos_receipts)
        .values({
          merchant_id: merchantId,
          clover_payment_id: barePaymentId,
          clover_order_id: cloverOrder.id ?? null,
          status: allowed ? "pending" : "ignored",
          amount_cents: totalCents > 0 ? totalCents : null,
          currency: "USD",
          qbo_request_id: qboRequestId,
        })
        .onConflictDoNothing();
    });

    if (!allowed) {
      console.log(
        JSON.stringify({
          tag: "ledger-containment",
          fn: "clover-payment-sync",
          mode,
          dryRun: true,
          paymentId,
          lineCount: translatedLineItems.length,
        }),
      );
      return { success: true as const, dryRun: true as const, mode, qboPayload };
    }

    // Step 4: Push with deterministic requestId
    const result = await step.run("push-to-qbo", async () => {
      return await pushToQBO(qboPayload, { requestId: qboRequestId });
    });

    return { success: true as const, dryRun: false as const, mode, qboResult: result };
}

export const syncCloverPayment = inngest.createFunction(
  {
    id: 'clover-payment-sync',
    idempotency: "event.data.paymentId",
    triggers: [{ event: 'clover/payment.created' }]
  },
  async ({ event, step }) => runCloverPaymentSync({ event, step: step as never }),
);
