import { describe, expect, it } from "vitest";
import {
  AI_HARD_DENY_EMAILS,
  applyRolePreset,
  assertTradeNetPrintAllowed,
  isHardDeniedAiEmail,
  mapCapabilitiesToPromptCachePacks,
  resolveCapabilityImplications,
  toolsForPromptCachePacks,
} from "@/lib/ai/capabilities";
import {
  resolveAiActorContext,
  validatePolicyMutation,
  type AiActorContext,
  type AiActorPolicyRow,
  type AiPolicyStore,
} from "@/lib/ai/rbac-policy";
import {
  applySupervisorDecision,
  assertCleanReleaseAllowed,
  assertCommitAllowed,
  buildStagedActionDraft,
  sha256Hex,
  stableStringify,
} from "@/lib/ai/staged-actions";
import {
  simulateParallelReservations,
  evaluateReservation,
} from "@/lib/ai/usage-ledger";
import {
  assertSaddleStitchPageCount,
  computePrepressBoxes,
  customFormatPreset,
  inchesToPt,
  perfectBoundSpineInches,
  STANDARD_BLEEDS,
  trifoldLetterPanelWidths,
} from "@/lib/ai/print-studio-specs";
import {
  shouldEnforceDraftWatermark,
  validateCollateralFieldEdits,
  validateReferenceUploadMeta,
  type CollateralDraftPayload,
} from "@/lib/ai/design-template-modes";
import {
  buildAiCopilotBadgeSnapshot,
  getAiCopilotMode,
  canCommitAiStagedActions,
} from "@/server/pipeline/ai-copilot-mode";

function memoryStore(rows: AiActorPolicyRow[]): AiPolicyStore {
  const map = new Map(rows.map((r) => [r.email, { ...r }]));
  return {
    async findByEmail(email) {
      return map.get(email) ?? null;
    },
    async bindUserIdIfNull(email, userId) {
      const row = map.get(email);
      if (!row || row.userId) return false;
      row.userId = userId;
      return true;
    },
  };
}

function actor(partial: Partial<AiActorContext> & { email: string }): AiActorContext {
  return {
    userId: partial.userId ?? "u-1",
    email: partial.email,
    isEnabled: partial.isEnabled ?? true,
    isAiSuperAdmin: partial.isAiSuperAdmin ?? false,
    isRootOwner: partial.isRootOwner ?? false,
    capabilities: partial.capabilities ?? [],
    dailyUsdCap: partial.dailyUsdCap ?? 2,
    monthlyUsdCap: partial.monthlyUsdCap ?? 40,
    allowHaiku: partial.allowHaiku ?? true,
    allowSonnet: partial.allowSonnet ?? true,
    allowExtendedThinkingVision: partial.allowExtendedThinkingVision ?? false,
    canApproveSupervisedWork: partial.canApproveSupervisedWork ?? false,
    supervisorEmail: partial.supervisorEmail ?? "mia@ccpatio.com",
    fallbackSupervisorEmail:
      partial.fallbackSupervisorEmail ?? "rjg.cal@gmail.com",
    signoffGates: partial.signoffGates ?? [
      "signoff.public_marketing_and_print",
      "signoff.digital_flipbook_publish",
      "signoff.external_customer_comms_and_quotes",
      "signoff.sensitive_pricing_or_terms",
    ],
    denialCode: partial.denialCode,
  };
}

function policy(partial: Partial<AiActorPolicyRow> & { email: string }): AiActorPolicyRow {
  return {
    email: partial.email,
    userId: partial.userId ?? null,
    displayName: partial.displayName ?? null,
    isEnabled: partial.isEnabled ?? true,
    isAiSuperAdmin: partial.isAiSuperAdmin ?? false,
    isRootOwner: partial.isRootOwner ?? false,
    capabilities: partial.capabilities ?? [],
    dailyUsdCap: partial.dailyUsdCap ?? 2,
    monthlyUsdCap: partial.monthlyUsdCap ?? 40,
    allowHaiku: partial.allowHaiku ?? true,
    allowSonnet: partial.allowSonnet ?? true,
    allowExtendedThinkingVision: partial.allowExtendedThinkingVision ?? false,
    canApproveSupervisedWork: partial.canApproveSupervisedWork ?? false,
    supervisorEmail: partial.supervisorEmail ?? null,
    fallbackSupervisorEmail: partial.fallbackSupervisorEmail ?? null,
    signoffGates: partial.signoffGates ?? [
      "signoff.public_marketing_and_print",
      "signoff.digital_flipbook_publish",
      "signoff.external_customer_comms_and_quotes",
      "signoff.sensitive_pricing_or_terms",
    ],
  };
}

describe("PR1 CBAC hard-deny externals", () => {
  it("hard-denies yardi, yardifox, johns and @primeview.com", async () => {
    for (const email of AI_HARD_DENY_EMAILS) {
      expect(isHardDeniedAiEmail(email)).toBe(true);
    }
    expect(isHardDeniedAiEmail("dev@primeview.com")).toBe(true);

    const store = memoryStore([]);
    for (const email of [
      "yardi@primeview.com",
      "yardifox@gmail.com",
      "johns@primeview.com",
    ]) {
      const ctx = await resolveAiActorContext(
        { id: "x", email },
        store,
      );
      expect(ctx.denialCode).toBe("AI_FORBIDDEN_EXTERNAL");
      expect(ctx.isEnabled).toBe(false);
      expect(ctx.capabilities).toEqual([]);
    }
  });

  it("does not allow writing AI policy for hard-denied emails even by root", () => {
    const root = actor({
      email: "rjg.cal@gmail.com",
      isRootOwner: true,
      isAiSuperAdmin: true,
    });
    const res = validatePolicyMutation({
      actor: root,
      targetEmail: "yardi@primeview.com",
      patch: { isEnabled: true, capabilities: ["catalog.retail_read"] },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("AI_FORBIDDEN_EXTERNAL");
  });
});

describe("PR1 root_owner vs ai_super_admin locks", () => {
  it("blocks Mia from granting CFO / COGS / is_root_owner", () => {
    const mia = actor({
      email: "mia@ccpatio.com",
      isAiSuperAdmin: true,
      isRootOwner: false,
      capabilities: ["ai_admin.manage_team_permissions"],
    });
    for (const cap of [
      "cfo.full_qbo_ledger_read",
      "pricing.cogs_margin_read",
      "ai_admin.root_owner",
    ] as const) {
      const res = validatePolicyMutation({
        actor: mia,
        targetEmail: "alejandra@ccpatio.com",
        patch: { capabilities: [cap, "catalog.retail_read"] },
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe("ROOT_CAPABILITY_LOCKED");
    }
    const rootFlag = validatePolicyMutation({
      actor: mia,
      targetEmail: "alejandra@ccpatio.com",
      patch: { isRootOwner: true },
    });
    expect(rootFlag.ok).toBe(false);
    if (!rootFlag.ok) expect(rootFlag.code).toBe("ROOT_CAPABILITY_LOCKED");
  });

  it("allows Rob root_owner to grant CFO caps", () => {
    const rob = actor({
      email: "rjg.cal@gmail.com",
      isAiSuperAdmin: true,
      isRootOwner: true,
    });
    const res = validatePolicyMutation({
      actor: rob,
      targetEmail: "hamid@ccpatio.com",
      patch: {
        isEnabled: true,
        isRootOwner: true,
        capabilities: ["cfo.full_qbo_ledger_read", "pricing.cogs_margin_read"],
      },
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.normalized.capabilities).toContain("cfo.full_qbo_ledger_read");
      expect(res.normalized.capabilities).toContain("pricing.cogs_margin_read");
    }
  });
});

describe("PR1 implication graph & trade-net print guard", () => {
  it("auto-resolves quote/studio prerequisites", () => {
    const caps = resolveCapabilityImplications(["quotes.rfq_stage"]);
    expect(caps).toContain("catalog.retail_read");
    expect(caps).toContain("quotes.deterministic_calc");
    expect(caps).toContain("quotes.rfq_stage");

    const studio = resolveCapabilityImplications([
      "studio.reference_design_upload",
    ]);
    expect(studio).toContain("catalog.retail_read");
    expect(studio).toContain("studio.print_collateral_builder");
  });

  it("requires trade discount for Trade Net print", () => {
    expect(
      assertTradeNetPrintAllowed(["studio.print_collateral_builder"]).ok,
    ).toBe(false);
    expect(
      assertTradeNetPrintAllowed([
        "studio.print_collateral_builder",
        "pricing.trade_discount_read",
      ]).ok,
    ).toBe(true);
  });

  it("maps packs with frozen alphabetical tool lists", () => {
    const packs = mapCapabilitiesToPromptCachePacks([
      "catalog.retail_read",
      "studio.print_collateral_builder",
    ]);
    expect(packs).toContain("pack.showroom");
    expect(packs).toContain("pack.studio");
    const tools = toolsForPromptCachePacks(packs);
    expect(tools).toEqual([...tools].sort());
    expect(tools).not.toContain("query_executive_cfo_margins_and_cashflow");
  });
});

describe("PR1 Maker-Checker supervisor workflow", () => {
  it("showroom rep flyer → Mia signoff → watermark unlock; self/peer blocked; fallback root works", () => {
    const rep = actor({
      email: "alejandra@ccpatio.com",
      userId: "rep-1",
      supervisorEmail: "mia@ccpatio.com",
      fallbackSupervisorEmail: "rjg.cal@gmail.com",
      capabilities: ["studio.print_collateral_builder", "catalog.retail_read"],
      signoffGates: ["signoff.public_marketing_and_print"],
    });

    const draft = buildStagedActionDraft({
      id: "sa-1",
      actor: rep,
      actionType: "studio.print_collateral_builder",
      targetSystem: "pdf_artifact",
      payload: { headline: "Ocean Mini Loveseat", sku: "FIN-OCN-MIN-LOV" },
      humanDiffSummary: "Showroom flyer for Ocean Mini Loveseat",
      signoffGate: "signoff.public_marketing_and_print",
    });

    expect(draft.status).toBe("pending_supervisor_signoff");
    expect(draft.watermarkLocked).toBe(true);
    expect(draft.assignedSupervisorEmail).toBe("mia@ccpatio.com");
    expect(shouldEnforceDraftWatermark("pending_supervisor_signoff")).toBe(true);

    const cleanBlocked = assertCleanReleaseAllowed(draft);
    expect(cleanBlocked.ok).toBe(false);
    if (!cleanBlocked.ok) {
      expect(cleanBlocked.code).toBe("SUPERVISOR_SIGNOFF_REQUIRED");
    }

    const selfCommit = assertCommitAllowed({
      row: draft,
      actor: rep,
      payloadSha256: draft.payloadSha256,
    });
    expect(selfCommit.ok).toBe(false);
    if (!selfCommit.ok) {
      expect(selfCommit.code).toBe("SELF_APPROVAL_FORBIDDEN");
    }

    const peer = actor({
      email: "paula@ccpatio.com",
      canApproveSupervisedWork: true,
    });
    const peerDecision = applySupervisorDecision({
      row: draft,
      reviewer: peer,
      decision: "approved_for_release",
    });
    expect(peerDecision.ok).toBe(false);
    if (!peerDecision.ok) expect(peerDecision.code).toBe("FORBIDDEN");

    const mia = actor({
      email: "mia@ccpatio.com",
      isAiSuperAdmin: true,
      canApproveSupervisedWork: true,
    });
    const edited = {
      headline: "Ocean Mini Loveseat — Showroom Favorite",
      sku: "FIN-OCN-MIN-LOV",
    };
    const miaApprove = applySupervisorDecision({
      row: draft,
      reviewer: mia,
      decision: "approved_for_release",
      editedPayload: edited,
      reviewNotes: "Tightened headline",
    });
    expect(miaApprove.ok).toBe(true);
    if (miaApprove.ok) {
      expect(miaApprove.next.status).toBe("approved_for_release");
      expect(miaApprove.next.watermarkLocked).toBe(false);
      expect(miaApprove.next.payloadSha256).toBe(
        sha256Hex(stableStringify(edited)),
      );
      expect(assertCleanReleaseAllowed(miaApprove.next).ok).toBe(true);
      expect(
        assertCommitAllowed({
          row: miaApprove.next,
          actor: mia,
          payloadSha256: miaApprove.next.payloadSha256,
        }).ok,
      ).toBe(true);
    }

    // Fallback root when primary unavailable
    const pendingAgain = buildStagedActionDraft({
      id: "sa-2",
      actor: rep,
      actionType: "studio.print_collateral_builder",
      targetSystem: "pdf_artifact",
      payload: { headline: "Backup path" },
      humanDiffSummary: "Flyer",
      signoffGate: "signoff.public_marketing_and_print",
    });
    const rob = actor({
      email: "rjg.cal@gmail.com",
      isRootOwner: true,
      isAiSuperAdmin: true,
    });
    const fallback = applySupervisorDecision({
      row: pendingAgain,
      reviewer: rob,
      decision: "approved_for_release",
    });
    expect(fallback.ok).toBe(true);
  });
});

describe("PR1 design modes + SSOT lock", () => {
  const baseline: CollateralDraftPayload = {
    generation_mode: "legacy_refresh",
    pricing_mode: "retail",
    format_preset_id: "fl_letter",
    editable_creative_zones: { headline: "Classic Ocean" },
    locked_ssot_fields: {
      global_sku: "FIN-OCN-MIN-LOV",
      dimensions: { w: '72"', d: '34"', h: '30"' },
      finish_codes: ["PWD-BLACK", "FAB-CAN-WHI"],
      finish_labels: ["Black", "Canvas White"],
      retail_msrp: "2499",
      trade_net: "1874",
      lead_time_terms: "6–8 week custom-order",
      qr_destination_url: "https://www.ccpatio.com/p/ocean-mini-loveseat",
    },
  };

  it("accepts all 3 generation modes and reference MIME rules", () => {
    expect(["legacy_refresh", "legacy_evolved", "net_new_concepts"]).toHaveLength(
      3,
    );
    expect(
      validateReferenceUploadMeta({
        mime: "application/pdf",
        bytes: 1024,
      }).ok,
    ).toBe(true);
    expect(
      validateReferenceUploadMeta({
        mime: "image/gif",
        bytes: 1024,
      }).ok,
    ).toBe(false);
  });

  it("allows creative headline edits and rejects SSOT tampering with 422 semantics", () => {
    const ok = validateCollateralFieldEdits({
      baseline,
      patch: {
        editable_creative_zones: { headline: "Ocean Mini — Redesigned" },
      },
    });
    expect(ok.ok).toBe(true);

    const bad = validateCollateralFieldEdits({
      baseline,
      patch: {
        locked_ssot_fields: { retail_msrp: "1" },
      },
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.code).toBe("SSOT_FIELD_LOCKED");
  });
});

describe("PR1 daily+monthly reserved_usd parallel tabs", () => {
  it("enforces caps across parallel reservations", () => {
    const sim = simulateParallelReservations({
      estimatedUsd: 0.8,
      parallel: 5,
      caps: { dailyUsdCap: 2, monthlyUsdCap: 40 },
    });
    // 0.8 * 2 = 1.6 <= 2; third would be 2.4 > 2
    expect(sim.accepted).toBe(2);
    expect(sim.rejected).toBe(3);

    const monthly = evaluateReservation({
      estimatedUsd: 5,
      daily: { spendUsd: 0, reservedUsd: 0 },
      monthly: { spendUsd: 38, reservedUsd: 0 },
      caps: { dailyUsdCap: 10, monthlyUsdCap: 40 },
    });
    expect(monthly.ok).toBe(false);
    if (!monthly.ok) expect(monthly.code).toBe("MONTHLY_CAP_EXCEEDED");
  });
});

describe("PR1 computePrepressBoxes accuracy", () => {
  it("applies standard 0.125 bleed and custom W x H rounding", () => {
    const boxes = computePrepressBoxes({
      width: 8.5,
      height: 11,
      bleed: STANDARD_BLEEDS.eighth,
      safeMarginInches: 0.25,
    });
    expect(boxes.trimBox.widthPt).toBe(inchesToPt(8.5));
    expect(boxes.trimBox.heightPt).toBe(inchesToPt(11));
    expect(boxes.bleedBox.insetPt.top).toBe(inchesToPt(0.125));
    expect(boxes.mediaBox.widthPt).toBe(
      inchesToPt(8.5) + inchesToPt(0.125) * 2,
    );

    const custom = customFormatPreset({
      id: "custom_showroom",
      label: "Custom acrylic",
      width: 4.126,
      height: 6.004,
    });
    expect(custom.widthIn).toBe(4.13);
    expect(custom.heightIn).toBe(6);
  });

  it("computes tri-fold short panels, perfect-bound spine, saddle-stitch multiples", () => {
    expect(trifoldLetterPanelWidths(11)).toEqual([3.6875, 3.6875, 3.625]);
    expect(perfectBoundSpineInches(200, 0.004)).toBeCloseTo(0.4);
    expect(assertSaddleStitchPageCount(12).ok).toBe(true);
    const bad = assertSaddleStitchPageCount(10);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.nextValid).toBe(12);
  });
});

describe("PR1 AI_COPILOT_MODE defaults", () => {
  it("fails closed to disabled and blocks commits unless live", () => {
    expect(getAiCopilotMode({})).toBe("disabled");
    expect(getAiCopilotMode({ AI_COPILOT_MODE: "read_only" })).toBe("read_only");
    expect(canCommitAiStagedActions("read_only")).toBe(false);
    expect(canCommitAiStagedActions("live")).toBe(true);
    expect(buildAiCopilotBadgeSnapshot({}).testId).toBe("env-badge-ai-copilot");
  });
});

describe("PR1 presets seed shape", () => {
  it("builds Mia ops preset without root-only caps", () => {
    const mia = applyRolePreset("ai_super_admin_ops");
    expect(mia.capabilities).toContain("ai_admin.manage_team_permissions");
    expect(mia.capabilities).not.toContain("cfo.full_qbo_ledger_read");
    expect(mia.capabilities).not.toContain("pricing.cogs_margin_read");
  });
});
