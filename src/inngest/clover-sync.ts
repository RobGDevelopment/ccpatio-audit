import { inngest } from "@/inngest/client";
import { fetchCloverOrder } from "@/server/integrations/clover/client";
import { pushToQBO } from "@/server/integrations/qbo/client";
import { getDb } from "@/server/db/client";
import { pos_receipts, sku_mappings } from "@/server/db/schema";
import { eq } from "drizzle-orm";
import { canPostToQbo } from "@/server/pipeline/ledger-mode";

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
    // Schema requires bare Clover payment ids (no webhook `P:` prefix).
    const barePaymentId = paymentId.startsWith("P:") ? paymentId.slice(2) : paymentId;

    // Step 1: Hydrate
    const cloverOrder = await step.run("fetch-clover-order", async () => {
      return await fetchCloverOrder(merchantId, paymentId);
    }) as Awaited<ReturnType<typeof fetchCloverOrder>>;

    // Step 2: Translate
    const translatedLineItems = await step.run("translate-line-items", async () => {
      const lineItems = cloverOrder.lineItems?.elements || [];
      const translated: Array<{ qboItemId: string, name: string, price: number, qty: number }> = [];
      const db = getDb();

      for (const item of lineItems) {
        // Query Drizzle's sku_mappings table
        const [mapping] = await db
          .select({ qbo_item_id: sku_mappings.qbo_item_id })
          .from(sku_mappings)
          .where(eq(sku_mappings.clover_item_id, item.id))
          .limit(1);

        if (!mapping || !mapping.qbo_item_id) {
          throw new Error(`Translation Failed: Clover Item ${item.id} is not mapped to a QBO Item. Halted for DLQ.`);
        }

        translated.push({
          qboItemId: mapping.qbo_item_id,
          name: item.name,
          price: item.price,
          qty: item.unitQty || 1,
        });
      }
      return translated;
    });

    // Step 3: Format — resolve CustomerRef (block hardcoded "1" in live mode)
    const qboPayload = await step.run("format-qbo-payload", async () => {
      const resolvedCustomerId = process.env.QBO_POS_WALKIN_CUSTOMER_ID?.trim() || "";

      // In live mode, a hardcoded "1" or empty customer ref is a config error.
      const allowed = canPostToQbo("clover");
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

    // Deterministic QBO requestId derived from bare Clover payment ID
    const qboRequestId = `clover-${barePaymentId}`;

    // LEDGER CONTAINMENT GATE (fail closed): requires both master QBO_LEDGER_MODE and
    // CLOVER_LEDGER_MODE (or legacy fallback) to resolve to "live".
    const allowed = canPostToQbo("clover");
    const mode = allowed ? ("live" as const) : ("log" as const);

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
