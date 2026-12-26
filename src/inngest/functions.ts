import { inngest } from "@/inngest/client";
import { assertKatanaDeferContext, runKatanaStep } from "./katana-step";
import { suggestProductSeo } from "./seo-suggest";
import {
  ORDER_APPROVED_EVENT,
  runApprovedFactoryOrder,
} from "@/server/ghl/push-factory-order";
import {
  autoReleaseExpiredHolds,
  sendHoldExpirationWarnings,
} from "@/server/inngest/inventory-holds";
import { executeReleaseCustomBuild } from "@/server/factory-bom/release-custom-build";
import { sweepExpiredInventoryHolds } from "@/server/stock/sweep-expired-holds";
import {
  createKatanaSalesOrder,
  createMakeToOrderManufacturingOrders,
  KatanaApiError,
  katanaFetch,
  mapGhlOpportunityToKatanaSalesOrder,
} from "@/lib/katana";
import {
  resolveOhCrapAdminEmail,
  resolveOhCrapFromEmail,
  sendOhCrapAlert,
} from "@/server/alerts/oh-crap";
import { GHL_OPPORTUNITY_WON_EVENT, ghlOpportunityIdempotencyKey } from "@/server/ghl/ingress";
import { syncCloverPayment, syncCloverPaymentVoid, syncCloverRefund } from "./clover-sync";
import { globalDlqHandler } from "./dlq";
import { retryUndeliveredAlerts } from "./alert-retry";
import {
  refreshKatanaPoBillVendor,
  syncKatanaPoReceived,
} from "./katana-po-received";
import {
  postKatanaPoBill,
  redriveKatanaPoBill,
  resolveKatanaPoBill,
} from "./katana-po-bill-post";
import {
  katanaMoDone,
  katanaOrderStatusReconcile,
  syncKatanaOrderStatus,
} from "./katana-order-status";
import { pushGhlFactoryStage } from "./ghl-factory-stage-push";
import { pushGhlEcomStage } from "./ghl-ecom-stage-push";
import { healKatanaVariantSkuFn } from "./katana-variant-heal";
import { processWooCommerceOrder, processWooOrderReversal } from "./woo-order";
import { settleWooStripeFee } from "./woo-stripe-fee";
import { wooGhlEcomUpsert } from "./woo-ghl-ecom-upsert";
import { wooPullReconciler } from "./woo-pull-reconciler";
import { storefrontDriftCanary } from "./storefront-drift-canary";
import { pathAReleaseToProduction } from "./path-a-release";
import { pathAGhlSync } from "./path-a-ghl-sync";
import {
  factoryAirlockMarkPushed,
  factoryAirlockRelease,
} from "./factory-airlock";
import { katanaCatalogReconcile } from "./katana-catalog-reconcile";
import { opsKeepaliveMonitor } from "./ops-keepalive-monitor";
import {
  sentinelDailyPhase1Sweep,
  sentinelPostSyncFamilyScan,
} from "./sentinel-scan";
import { sentinelSeoDailyProbe } from "./sentinel-seo-daily";
import { wooSiteTruthSnapshot } from "./woo-site-truth-snapshot";
import { publicImageExifSweeper } from "./public-image-exif-sweeper";
import {
  KATANA_CATALOG_BG_CONCURRENCY,
  KATANA_TENANT_CONCURRENCY,
  runWithKatanaCatalogBudget,
} from "@/server/sre/katana-throttle";
import {
  ghlOpportunitySyncSchema,
  type GhlOpportunitySync,
} from "@/server/ghl/ingress.schema";
import {
  canMutateKatanaOrders,
  getOrderPipelineMode,
  pipelineModeLabel,
  type OrderPipelineMode,
} from "@/server/pipeline/mode";
import {
  logIncomingWebhook,
  updateIncomingWebhookStatus,
} from "@/server/webhooks/incoming-log";

export type { GhlOpportunitySync };
export { ghlOpportunitySyncSchema } from "@/server/ghl/ingress.schema";

function ghlEventOpportunityPayload(data: unknown): unknown {
  if (!data || typeof data !== "object") return data;
  const record = data as Record<string, unknown>;
  return record.opportunity ?? data;
}

function formatKatanaFailure(error: unknown): string {
  if (error instanceof KatanaApiError) {
    return error.message;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "Katana sales order creation failed";
}

function firstSkuFromPayload(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const lineItems = (payload as { line_items?: unknown }).line_items;
  if (!Array.isArray(lineItems) || lineItems.length === 0) return undefined;
  const sku = (lineItems[0] as { sku?: unknown })?.sku;
  return typeof sku === "string" && sku.trim() ? sku.trim() : undefined;
}

async function alertPipelineFailure(input: {
  source: "ghl" | "woocommerce";
  externalId: string;
  sku?: string;
  message: string;
  reason:
    | "sku_not_in_dictionary"
    | "sku_not_in_katana"
    | "validation_failed"
    | "katana_rejected"
    | "missing_line_items"
    | "unknown";
  rawPayload?: unknown;
}): Promise<void> {
  await sendOhCrapAlert({
    ...input,
    resolutionPath: input.sku
      ? `/admin/dictionary?sku=${encodeURIComponent(input.sku)}`
      : `/admin/dictionary?source=${input.source}&externalId=${encodeURIComponent(input.externalId)}`,
  });
}

// The Woo paid-order saga lives in ./woo-order (Phase 10, roadmap step 6). Re-exported so existing
// imports keep working. It is REGISTERED below; it has no alerting onFailure (global DLQ alerts).
export {
  healKatanaVariantSkuFn,
  katanaMoDone,
  katanaOrderStatusReconcile,
  postKatanaPoBill,
  processWooCommerceOrder,
  processWooOrderReversal,
  pushGhlEcomStage,
  pushGhlFactoryStage,
  redriveKatanaPoBill,
  refreshKatanaPoBillVendor,
  resolveKatanaPoBill,
  settleWooStripeFee,
  storefrontDriftCanary,
  syncCloverPaymentVoid,
  syncCloverRefund,
  syncKatanaOrderStatus,
  syncKatanaPoReceived,
  wooGhlEcomUpsert,
  wooPullReconciler,
};

export const syncGhlOpportunity = inngest.createFunction(
  {
    id: "sync-ghl-opportunity",
    name: "Process GHL Opportunity Won",
    triggers: [{ event: GHL_OPPORTUNITY_WON_EVENT }],
    onFailure: async ({ error, event }) => {
      const data = ghlEventOpportunityPayload(event.data.event?.data) as {
        id?: unknown;
        line_items?: unknown;
        opportunity?: { id?: unknown; line_items?: unknown };
      } | undefined;
      await alertPipelineFailure({
        reason: "unknown",
        source: "ghl",
        externalId: String(data?.id ?? data?.opportunity?.id ?? "unknown"),
        sku: firstSkuFromPayload(data),
        message: error.message,
        rawPayload: event.data,
      });
    },
  },
  async ({ event, step }) => {
    const mode: OrderPipelineMode = getOrderPipelineMode();
    const opportunityPayload = ghlEventOpportunityPayload(event.data);
    const parsed = ghlOpportunitySyncSchema.safeParse(opportunityPayload);
    const opportunityId = parsed.success
      ? parsed.data.id
      : String(
          (opportunityPayload as { id?: unknown })?.id ??
            (event.data as { opportunityId?: unknown })?.opportunityId ??
            "unknown",
        );
    const idempotencyKey = ghlOpportunityIdempotencyKey(opportunityId);

    if (!parsed.success) {
      await step.run("log-invalid-ghl-opportunity", async () => {
        await logIncomingWebhook({
          source: "ghl",
          eventName: event.name,
          idempotencyKey: `${idempotencyKey}-worker-invalid`,
          payload: event.data,
          status: "failed",
          errorMessage: parsed.error.message,
        });
        await alertPipelineFailure({
          reason: "validation_failed",
          source: "ghl",
          externalId: opportunityId,
          message: parsed.error.message,
          rawPayload: event.data,
        });
      });
      return { ok: false, reason: "validation_failed", pipelineMode: mode };
    }

    const salesOrderPayload = mapGhlOpportunityToKatanaSalesOrder(parsed.data);
    if (!salesOrderPayload) {
      await step.run("mark-ghl-opportunity-processed-no-order", async () => {
        await updateIncomingWebhookStatus(
          idempotencyKey,
          "processed",
          "Skipped Katana sales order — opportunity not Won or missing line items.",
        );
      });

      return {
        ok: true,
        duplicate: false,
        opportunityId: parsed.data.id,
        pipelineStageId: parsed.data.pipeline_stage_id ?? null,
        katanaSalesOrderCreated: false,
        reason: "not_won_or_no_line_items",
        pipelineMode: mode,
      };
    }

    if (!canMutateKatanaOrders(mode)) {
      await step.run("mark-ghl-opportunity-log-only", async () => {
        await updateIncomingWebhookStatus(
          idempotencyKey,
          "processed",
          `ORDER_PIPELINE_MODE=${mode} — Katana SO/MTO skipped (${pipelineModeLabel(mode)}). Would create SO for ${salesOrderPayload.salesOrderRows.length} line(s).`,
        );
      });

      return {
        ok: true,
        duplicate: false,
        opportunityId: parsed.data.id,
        pipelineStageId: parsed.data.pipeline_stage_id ?? null,
        katanaSalesOrderCreated: false,
        dryRun: true,
        pipelineMode: mode,
        intendedLineCount: salesOrderPayload.salesOrderRows.length,
      };
    }

    try {
      const salesOrder = await step.run("create-katana-sales-order", async () =>
        createKatanaSalesOrder(salesOrderPayload),
      );

      const mtoOrders = await step.run("create-katana-mto-orders", async () => {
        if (salesOrder.salesOrderRowIds.length === 0) {
          throw new KatanaApiError(
            "Sales order created but no sales_order_row ids returned for MTO.",
            { status: 422 },
          );
        }
        return createMakeToOrderManufacturingOrders(salesOrder.salesOrderRowIds);
      });

      await step.run("mark-ghl-opportunity-processed", async () => {
        await updateIncomingWebhookStatus(idempotencyKey, "processed");
      });

      return {
        ok: true,
        duplicate: false,
        opportunityId: parsed.data.id,
        pipelineStageId: parsed.data.pipeline_stage_id ?? null,
        katanaSalesOrderCreated: true,
        katanaSalesOrderId: salesOrder.salesOrderId,
        katanaOrderNo: salesOrder.orderNo,
        manufacturingOrderIds: mtoOrders.map((mo) => mo.manufacturingOrderId),
        pipelineMode: mode,
      };
    } catch (error: unknown) {
      const message = formatKatanaFailure(error);
      const sku = salesOrderPayload.salesOrderRows[0]?.sku;
      await step.run("mark-ghl-opportunity-failed", async () => {
        await updateIncomingWebhookStatus(idempotencyKey, "failed", message);
        await alertPipelineFailure({
          reason: "katana_rejected",
          source: "ghl",
          externalId: parsed.data.id,
          sku,
          message,
          rawPayload: parsed.data,
        });
      });
      throw error instanceof Error ? error : new Error(message);
    }
  },
);

export async function sendStaffFeedbackDigestEmail(
  reportHTML: string,
  options?: {
    env?: NodeJS.Dict<string>;
    sendEmail?: (payload: {
      apiKey: string;
      from: string;
      to: string;
      subject: string;
      html: string;
    }) => Promise<void>;
  },
): Promise<{ sent: true; to: string; from: string }> {
  const env = options?.env ?? process.env;
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "RESEND_API_KEY is required to send the staff feedback digest email.",
    );
  }
  const to = resolveOhCrapAdminEmail(env);
  if (!to) {
    throw new Error(
      "OH_CRAP_ADMIN_EMAIL (or ADMIN_ALERT_EMAIL) is required to send the staff feedback digest email.",
    );
  }
  const from = resolveOhCrapFromEmail(env);
  const subject = "CC Patio PIM: Staff Feedback Digest";

  if (options?.sendEmail) {
    await options.sendEmail({ apiKey, from, to, subject, html: reportHTML });
  } else {
    const { Resend } = await import("resend");
    const resend = new Resend(apiKey);
    await resend.emails.send({
      from,
      to,
      subject,
      html: reportHTML,
    });
  }
  return { sent: true, to, from };
}

export const sendStaffFeedbackDigest = inngest.createFunction(
  {
    id: "send-staff-feedback-digest",
    name: "Send Daily Staff Feedback Digest",
    triggers: [{ cron: "0 16 * * *" }],
    priority: { run: "-50" },
    singleton: { mode: "skip" },
  },
  async ({ step }: any) => {
    const reportHTML = await step.run("fetch-and-compile-notes", async () => {
      const { getDb } = await import("@/server/db/client");
      const { staff_notes } = await import("@/server/db/schema");
      const { eq } = await import("drizzle-orm");
      
      const db = getDb();
      const pendingNotes = await db.query.staff_notes.findMany({
        where: eq(staff_notes.status, "pending"),
        orderBy: (notes: any, { desc }: any) => [desc(notes.created_at)],
      });

      if (pendingNotes.length === 0) {
        return null;
      }

      const listItems = pendingNotes.map((n: any) => 
        `<li><strong>${n.operator_email}</strong> [${n.panel_location}] (SKU: ${n.global_sku || 'N/A'}): ${n.note}</li>`
      ).join("");

      return `
        <h2>Daily Staff Feedback Digest</h2>
        <p>You have ${pendingNotes.length} pending requests from the staff:</p>
        <ul>${listItems}</ul>
      `;
    });

    if (reportHTML) {
      await step.run("send-digest-email", async () => {
        await sendStaffFeedbackDigestEmail(reportHTML);
      });
    }

    return { ok: true, sent: !!reportHTML };
  }
);

export async function runArchiveKatanaVariant(
  input: {
    event: { data?: Record<string, unknown> | null };
    step: { run: <T>(id: string, fn: () => Promise<T>) => Promise<T> };
  },
  deps: {
    lookupKatanaVariantId?: (globalSku: string) => Promise<number | null>;
    deleteVariant?: (variantId: number) => Promise<void>;
  } = {},
) {
  const globalSku = String(input.event.data?.globalSku ?? "").trim();
  if (!globalSku) {
    const { NonRetriableError } = await import("inngest");
    throw new NonRetriableError("katana/variant.archive requires event.data.globalSku");
  }

  return runKatanaStep<
    | { ok: true; globalSku: string; skipped: "no_katana_variant" | "already_absent" }
    | { ok: true; globalSku: string; archivedVariantId: number }
  >(input.step, "archive-variant-in-katana", async () => {
    assertKatanaDeferContext("archiveKatanaVariant");

    const variantId = deps.lookupKatanaVariantId
      ? await deps.lookupKatanaVariantId(globalSku)
      : await (async () => {
          const { getDb } = await import("@/server/db/client");
          const { sku_mappings } = await import("@/server/db/schema");
          const { eq } = await import("drizzle-orm");
          const db = getDb();
          const mapping = await db.query.sku_mappings.findFirst({
            where: eq(sku_mappings.global_sku, globalSku),
          });
          return mapping?.katana_variant_id ?? null;
        })();

    if (!variantId) {
      return { ok: true as const, globalSku, skipped: "no_katana_variant" as const };
    }

    try {
      if (deps.deleteVariant) {
        await deps.deleteVariant(variantId);
      } else {
        await katanaFetch<unknown>(`/variants/${variantId}`, { method: "DELETE" });
      }
      return { ok: true as const, globalSku, archivedVariantId: variantId };
    } catch (error) {
      if (error instanceof KatanaApiError) {
        if (error.status === 404) {
          return { ok: true as const, globalSku, skipped: "already_absent" as const };
        }
        if (
          error.status >= 400 &&
          error.status < 500 &&
          error.status !== 408 &&
          error.status !== 409 &&
          error.status !== 429
        ) {
          const { NonRetriableError } = await import("inngest");
          throw new NonRetriableError(error.message, { cause: error });
        }
      }
      throw error;
    }
  });
}

export const archiveKatanaVariant = inngest.createFunction(
  {
    id: "archive-katana-variant",
    name: "Archive Katana Variant on Discontinue",
    triggers: [{ event: "katana/variant.archive" }],
    // Phase 1 F6: catalog lifecycle work runs on the catalog lane + 30% budget.
    concurrency: KATANA_CATALOG_BG_CONCURRENCY,
  },
  async ({ event, step }) =>
    runArchiveKatanaVariant({
      event: { data: event.data as Record<string, unknown> },
      step: {
        run: <T>(id: string, fn: () => Promise<T>) =>
          (step.run as unknown as (id: string, fn: () => Promise<T>) => Promise<T>)(id, () =>
            runWithKatanaCatalogBudget(fn),
          ),
      },
    }),
);

/**
 * Phase 4 — durable catalog fan-out saga (Katana / Woo / Clover).
 * Binding SoT: docs/MDM_MASTER_BLUEPRINT.md §12.
 */
export const publishApprovedProduct = inngest.createFunction(
  {
    id: "publish-approved-product",
    name: "Publish Approved Product",
    triggers: [{ event: "product.approved" }],
    // Per-SKU serialization AND the catalog Katana lane (Inngest allows 2 entries). Phase 1 F6:
    // catalog fan-out no longer shares the live-order `katana-tenant` slot.
    concurrency: [
      {
        limit: 1,
        key: "event.data.globalSku",
      },
      KATANA_CATALOG_BG_CONCURRENCY,
    ],
    // No onFailure alert: the global DLQ (src/inngest/dlq.ts + dlq-context.ts) is the single
    // alert authority and carries the /admin/quarantine?sku= link. A second alert here would
    // double every exhausted run.
  },
  async ({ event, step }) => {
    const globalSku = String(event.data.globalSku ?? "").trim().toUpperCase();
    const exportId = String(event.data.exportId ?? "");

    if (!globalSku) {
      const { NonRetriableError } = await import("inngest");
      throw new NonRetriableError(
        "product.approved missing event.data.globalSku",
      );
    }

    const graph = await step.run("load-hub-state", async () => {
      const { loadHubProductGraph } = await import(
        "@/server/mdm/load-hub-product-graph"
      );
      return loadHubProductGraph(globalSku);
    });

    const staged = await step.run("validate-catalog-graph", async () => {
      const { NonRetriableError } = await import("inngest");
      const {
        KatanaCatalogPublishError,
        stageKatanaCatalogGraph,
      } = await import("@/mappers/katana-catalog-guard");
      try {
        return stageKatanaCatalogGraph(graph);
      } catch (error) {
        if (error instanceof KatanaCatalogPublishError) {
          throw new NonRetriableError(error.message, { cause: error });
        }
        throw error;
      }
    });

    const [katana, woocommerce, clover] = await Promise.all([
      runKatanaStep(step, "publish-katana", () =>
        runWithKatanaCatalogBudget(async () => {
          const { publishToKatana } = await import(
            "@/server/mdm/publish-channels"
          );
          return publishToKatana(staged.graph);
        }),
      ),
      step.run("publish-woocommerce", async () => {
        const { publishToWooCommerce } = await import(
          "@/server/mdm/publish-channels"
        );
        return publishToWooCommerce(graph, {
          approver: {
            email: typeof event.data.approvedBy === "string" ? event.data.approvedBy : null,
          },
        });
      }),
      step.run("publish-clover", async () => {
        const { publishToClover } = await import(
          "@/server/mdm/publish-channels"
        );
        return publishToClover(graph);
      }),
    ]);

    return {
      ok: true,
      globalSku,
      exportId,
      strippedColorwaySkus: staged.strippedColorwaySkus,
      warnings: staged.warnings,
      channels: { katana, woocommerce, clover },
    };
  },
);

/**
 * Phase 5 — daily authenticated pings for Katana / Woo / Clover tokens.
 * Binding SoT: docs/MDM_MASTER_BLUEPRINT.md §13.
 */
export const systemHealthPing = inngest.createFunction(
  {
    id: "system-health-ping",
    name: "system.health.ping",
    triggers: [{ cron: "0 6 * * *" }],
    priority: { run: "-50" },
    singleton: { mode: "skip" },
    // Pings Katana directly (raw fetch, outside katanaFetch): one daily background request,
    // serialized on the catalog lane (Phase 1 F6) so it never holds the live-order slot.
    concurrency: KATANA_CATALOG_BG_CONCURRENCY,
  },
  async ({ step }) => {
    return runKatanaStep(step, "ping-catalog-spokes", async () => {
      const { runSpokeTokenHealthCheck } = await import(
        "@/server/mdm/token-health"
      );
      return runSpokeTokenHealthCheck();
    });
  },
);

/**
 * Factory BOM CAD upload → draft BOM + secondary estimates (never live hub).
 * Binding: docs/CAD_UPLOAD_PIPELINE_PLAN.md
 */
export const processCadUpload = inngest.createFunction(
  {
    id: "process-cad-upload",
    name: "Process CAD Upload",
    triggers: [{ event: "cad/model.uploaded" }],
    concurrency: {
      limit: 1,
      key: "event.data.globalSku",
    },
    // Non-alert side effect only. The ALERT comes from the global DLQ (single authority,
    // carries the /admin/factory-bom?sku= link via dlq-context.ts).
    onFailure: async ({ event }) => {
      const original = event.data.event;
      const uploadId = String(
        (original?.data as { uploadId?: unknown } | undefined)?.uploadId ?? "",
      );
      const globalSku = String(
        (original?.data as { globalSku?: unknown } | undefined)?.globalSku ?? "",
      ).trim().toUpperCase();
      const errMsg =
        typeof event.data.error?.message === "string"
          ? event.data.error.message
          : "process-cad-upload exhausted retries";

      // Both side effects run and nothing is swallowed: a failure here is visible in the run
      // (QCA m1), instead of vanishing inside an empty catch.
      const { handleCadUploadFailure } = await import("@/inngest/cad-failure");
      await handleCadUploadFailure({ uploadId, globalSku, errMsg });
    },
  },
  async ({ event, step }) => {
    const data = {
      uploadId: String(event.data.uploadId ?? ""),
      globalSku: String(event.data.globalSku ?? "")
        .trim()
        .toUpperCase(),
      storagePath: String(event.data.storagePath ?? ""),
      ext: String(event.data.ext ?? "").toLowerCase() as "dae" | "skp" | "glb" | "blend",
      sha256:
        typeof event.data.sha256 === "string" ? event.data.sha256 : undefined,
      operatorEmail: String(event.data.operatorEmail ?? ""),
      replaceImage: Boolean(event.data.replaceImage),
    };

    if (!data.uploadId || !data.globalSku || !data.storagePath) {
      const { NonRetriableError } = await import("inngest");
      throw new NonRetriableError("cad/model.uploaded missing required fields");
    }

    if (data.ext !== "glb" && data.ext !== "dae" && data.ext !== "skp" && data.ext !== "blend") {
      const { NonRetriableError } = await import("inngest");
      throw new NonRetriableError(`Invalid CAD extension: ${data.ext}`);
    }

    // M4: guard + record EVERY extension, not just .blend. A re-upload past the release pause is
    // rejected as a change order here, and the saga/item rows exist before post-extract-advance.
    const { runCadIntake } = await import("@/inngest/cad-handoff");
    const intake = await runCadIntake({ step, data });

    let effectiveStoragePath = data.storagePath;
    let effectiveExt = data.ext;

    if (data.ext === "blend") {
      const { runCadConvertHandoff } = await import("@/inngest/cad-handoff");
      const handoffResult = await runCadConvertHandoff({ step, data });
      if (!handoffResult.ok) {
        const { NonRetriableError } = await import("inngest");
        throw new NonRetriableError(handoffResult.error);
      }
      effectiveStoragePath = handoffResult.glbStoragePath;
      effectiveExt = "glb";
    }

    const jobResult = await step.run("process-cad-bytes", async () => {
      const { processCadUploadJob } = await import(
        "@/lib/cad-upload/process-job"
      );
      return processCadUploadJob(
        {
          ...data,
          storagePath: effectiveStoragePath,
          ext: effectiveExt,
        },
        { allowSyncConvert: false },
      );
    });

    if (!jobResult.ok) {
      const { NonRetriableError } = await import("inngest");
      throw new NonRetriableError(jobResult.error);
    }

    const opportunityId = intake.opportunityId;
    if (opportunityId) {
      await step.run("post-extract-advance", async () => {
        const { advanceSagaAfterExtract } = await import(
          "@/inngest/cad-handoff"
        );
        const { createItemStore } = await import("@/server/path-a/item-store");
        const { createReleaseStore } = await import(
          "@/server/path-a/release-store"
        );
        await advanceSagaAfterExtract({
          globalSku: data.globalSku,
          opportunityId,
          itemStore: createItemStore(),
          releaseStore: createReleaseStore(),
        });
      });
    }

    return jobResult;
  },
);

export const releaseCustomJob = inngest.createFunction(
  {
    id: "release-custom-job",
    name: "Release Custom Job to Katana",
    triggers: [{ event: "factory.custom_job.released" }],
    concurrency: KATANA_TENANT_CONCURRENCY,
    retries: 3,
  },
  async ({ event, step }) => {
    const data = event.data as { globalSku?: string };
    const globalSku = data.globalSku;
    if (!globalSku) {
      throw new Error("Missing globalSku in factory.custom_job.released payload");
    }
    return runKatanaStep(step, "release-custom-job", () => executeReleaseCustomBuild(globalSku));
  },
);

export const pushApprovedFactoryOrder = inngest.createFunction(
  {
    id: "push-approved-factory-order",
    name: "Push approved GHL factory order to Katana",
    triggers: [{ event: ORDER_APPROVED_EVENT }],
    concurrency: KATANA_TENANT_CONCURRENCY,
    retries: 3,
  },
  async ({ event, step }) => {
    const data = event.data as { orderIntakeId?: string; version?: number };
    if (!data.orderIntakeId || !Number.isFinite(data.version)) {
      const { NonRetriableError } = await import("inngest");
      throw new NonRetriableError("order.approved requires orderIntakeId and version.");
    }
    return runApprovedFactoryOrder({
      orderIntakeId: data.orderIntakeId,
      version: data.version as number,
      step: {
        run: (id, fn) => step.run(id, fn),
      },
    });
  },
);

export const KATANA_AUTONOMOUS_SYNC_EVENT = "ccpatio/katana.sync.requested" as const;

export async function runQboTokenKeepalive(options?: {
  withinMs?: number;
  proactiveRefresh?: typeof import("@/server/integrations/qbo/token-refresh").proactivelyRefreshQboToken;
}) {
  const {
    proactivelyRefreshQboToken,
    QBO_KEEPALIVE_REFRESH_WINDOW_MS,
    QboAuthError,
    QboRefreshError,
  } = await import("@/server/integrations/qbo/token-refresh");
  const fn = options?.proactiveRefresh ?? proactivelyRefreshQboToken;
  const withinMs = options?.withinMs ?? QBO_KEEPALIVE_REFRESH_WINDOW_MS;
  try {
    const out = await fn({ withinMs });
    return {
      ok: true as const,
      refreshed: out.refreshed,
      realmId: out.row.realm_id,
      expiresAt: out.row.expires_at ? out.row.expires_at.toISOString() : null,
    };
  } catch (err) {
    if (
      err instanceof QboAuthError ||
      (err instanceof QboRefreshError &&
        (err.status === 400 || err.status === 401 || err.status === undefined))
    ) {
      return {
        ok: false as const,
        refreshed: false,
        reason: err.message,
      };
    }
    throw err;
  }
}

export const qboTokenKeepalive = inngest.createFunction(
  {
    id: "qbo-token-keepalive",
    name: "QBO Token 45-Minute Heartbeat",
    triggers: [{ cron: "*/45 * * * *" }],
    priority: { run: "-50" },
    singleton: { mode: "skip" },
    concurrency: { limit: 1 },
    retries: 2,
  },
  async ({ step }) =>
    step.run("refresh-qbo-token-within-20m", () => runQboTokenKeepalive()),
);

export async function runKatanaAutonomousHeartbeat(options?: {
  syncSnapshot?: () => Promise<{
    rowCount: number;
    lastSyncedAt: string | null;
  }>;
  flushNames?: typeof import("@/server/ecommerce/katana-ssot-flush").flushStagedKatanaFinishAlignments;
}) {
  const {
    awaitShowroomSyncUnderLock,
    expireStaleShowroomSyncLock,
    readShowroomSnapshotFromHub,
  } = await import("@/server/stock/showroom-snapshot");
  const { flushStagedKatanaFinishAlignments } = await import(
    "@/server/ecommerce/katana-ssot-flush"
  );

  await expireStaleShowroomSyncLock();
  const snap = options?.syncSnapshot
    ? await options.syncSnapshot()
    : await (async () => {
        const res = await awaitShowroomSyncUnderLock({
          priority: false,
          reason: "katana-autonomous-heartbeat",
        });
        if (!res.ok) {
          throw new Error(res.error);
        }
        return {
          rowCount: res.hub.rowCount,
          lastSyncedAt: res.hub.lastSyncedAt,
        };
      })();

  const alignmentFlush = await (
    options?.flushNames ?? flushStagedKatanaFinishAlignments
  )();
  const hubAfter = options?.syncSnapshot ? snap : await readShowroomSnapshotFromHub();
  return {
    ok: true as const,
    rowCount: hubAfter.rowCount,
    lastSyncedAt: hubAfter.lastSyncedAt,
    downstreamMutations: alignmentFlush.downstreamMutations,
    flushedNameUpdates: alignmentFlush.flushed,
    updatedSkus: alignmentFlush.updatedSkus,
  };
}

export const katanaAutonomousHeartbeat = inngest.createFunction(
  {
    id: "katana-autonomous-heartbeat",
    name: "Katana 3-Hour Autonomous Heartbeat",
    triggers: [
      { cron: "0 */3 * * *" },
      { event: KATANA_AUTONOMOUS_SYNC_EVENT },
    ],
    priority: { run: "-50" },
    singleton: { mode: "skip" },
    // Phase 1 F6: the 3h catalog/stock crawl runs on the catalog lane + 30% budget.
    concurrency: [{ limit: 1 }, KATANA_CATALOG_BG_CONCURRENCY],
    retries: 2,
  },
  async ({ step }) =>
    runKatanaStep(step, "sync-katana-showroom-and-alignments", () =>
      runWithKatanaCatalogBudget(() => runKatanaAutonomousHeartbeat()),
    ),
);

/**
 * Served by `/api/inngest`. The Woo paid-order saga (roadmap step 6) is registered; it is
 * dry-run unless ORDER_PIPELINE_MODE=live. The legacy GHL Won auto-push stays unregistered.
 * `order.approved` is the only GHL factory writer (§2.4).
 * Phase 11 Path A stateless Katana release and GHL sync are registered (default mode: log).
 */
export const inngestFunctions = [
  sendStaffFeedbackDigest,
  archiveKatanaVariant,
  publishApprovedProduct,
  systemHealthPing,
  processCadUpload,
  releaseCustomJob,
  pushApprovedFactoryOrder,
  sweepExpiredInventoryHolds,
  sendHoldExpirationWarnings,
  autoReleaseExpiredHolds,
  syncCloverPayment,
  syncCloverRefund,
  syncCloverPaymentVoid,
  syncKatanaPoReceived,
  refreshKatanaPoBillVendor,
  postKatanaPoBill,
  redriveKatanaPoBill,
  resolveKatanaPoBill,
  katanaMoDone,
  syncKatanaOrderStatus,
  katanaOrderStatusReconcile,
  pushGhlFactoryStage,
  pushGhlEcomStage,
  healKatanaVariantSkuFn,
  processWooCommerceOrder,
  processWooOrderReversal,
  settleWooStripeFee,
  wooGhlEcomUpsert,
  wooPullReconciler,
  storefrontDriftCanary,
  pathAReleaseToProduction,
  pathAGhlSync,
  factoryAirlockRelease,
  factoryAirlockMarkPushed,
  katanaCatalogReconcile,
  opsKeepaliveMonitor,
  qboTokenKeepalive,
  katanaAutonomousHeartbeat,
  globalDlqHandler,
  retryUndeliveredAlerts,
  sentinelPostSyncFamilyScan,
  sentinelDailyPhase1Sweep,
  sentinelSeoDailyProbe,
  wooSiteTruthSnapshot,
  publicImageExifSweeper,
];

export { katanaCatalogReconcile, opsKeepaliveMonitor, retryUndeliveredAlerts };

/**
 * Legacy GHL Won order pipeline — defined but NOT registered. Do not add this to
 * `inngestFunctions` or `serve()`. `order.approved` owns GHL factory orders.
 */
export const unregisteredTransactionalFunctions = [syncGhlOpportunity] as const;

/**
 * External LLM SEO assistant — defined but NOT registered. Catalog publish must not
 * invoke it. Do not add these to `inngestFunctions` or `serve()`.
 */
export const unregisteredSeoFunctions = [suggestProductSeo] as const;
