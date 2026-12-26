"use server";

/**
 * Phase 7 — Lead-Time Studio + Tenjam brand unification Server Actions (Desktop Master Catalog).
 *
 * Thin wrappers over `@/server/ecommerce/lead-time-studio`: the identity is the signed portal
 * session (`getPimSession`, upgraded by a verified Staff Sign-In approver token exactly like the
 * product-approval actions), never a client field. Every result carries the HTTP-style `status`
 * (401 / 403 partner / 400 / 423 Practice / 503 pending_migration / 200).
 */
import { getPimSession } from "@/lib/pim-audit";
import { liveCatalogPushBlockReason, sessionCanApproveCatalog } from "@/server/ecommerce/live-push-trust";
import {
  getLeadTimeForProduct,
  getLeadTimeStudioView,
  normalizeCatalogVendorNames,
  saveLeadTimeRule,
  syncLeadTimesToWoo,
  type LeadTimeActor,
} from "@/server/ecommerce/lead-time-studio";
import type { LeadTimeRuleInput } from "@/server/ecommerce/lead-time-rules-pure";
import { upgradeToVerifiedCatalogApprover } from "@/server/staff/staff-auth";

async function resolveLeadTimeActor(embedToken?: string | null): Promise<LeadTimeActor> {
  const base = await getPimSession(embedToken ?? undefined);
  if (!base) return null;
  try {
    const upgraded = await upgradeToVerifiedCatalogApprover(base, sessionCanApproveCatalog);
    if (upgraded?.email) return { email: upgraded.email, name: upgraded.name ?? null, ghl_role: upgraded.ghl_role ?? null };
  } catch {
    // Fail closed: a staff-token lookup error never elevates.
  }
  return { email: base.email, name: base.name, ghl_role: base.ghl_role ?? null };
}

export async function getLeadTimeStudioAction(embedToken?: string | null) {
  const res = await getLeadTimeStudioView(await resolveLeadTimeActor(embedToken));
  return { status: res.status, ...res.body };
}

export async function getLeadTimeForSkuAction(
  input: { globalSku: string; familySku?: string | null; vendorName?: string | null; productName?: string | null; collectionLabel?: string | null },
  embedToken?: string | null,
) {
  const res = await getLeadTimeForProduct(await resolveLeadTimeActor(embedToken), input);
  return { status: res.status, ...res.body };
}

export async function saveLeadTimeRuleAction(input: LeadTimeRuleInput, embedToken?: string | null) {
  const res = await saveLeadTimeRule(await resolveLeadTimeActor(embedToken), input);
  return { status: res.status, ...res.body };
}

/**
 * 1-click website sync for specific products. Practice (log) mode answers 423 before anything else;
 * then the live-push allowlist answers 403 unless the active store is a verified Staging host.
 */
export async function syncLeadTimesToWooAction(input: { skus: string[] }, embedToken?: string | null) {
  const res = await syncLeadTimesToWoo(await resolveLeadTimeActor(embedToken), input, {
    livePushBlockReason: async () => liveCatalogPushBlockReason(await getPimSession(embedToken ?? undefined)),
    pushSku: async (sku) => {
      const { pushSkuToWoo } = await import("./actions");
      const r = await pushSkuToWoo(sku, embedToken ?? null);
      return { ok: r.ok, practice: "practice" in r ? r.practice === true : false, error: "error" in r ? r.error : undefined };
    },
  });
  return { status: res.status, ...res.body };
}

/**
 * Workstream 1: idempotent "Tenjam Baja Furniture" → "Tenjam" rename on `third_party_sources`.
 * Internal catalog approvers / admins only; audited in `portal_audit_log`. Run on go-live.
 */
export async function normalizeCatalogVendorNamesAction(embedToken?: string | null) {
  const res = await normalizeCatalogVendorNames(await resolveLeadTimeActor(embedToken));
  return { status: res.status, ...res.body };
}
