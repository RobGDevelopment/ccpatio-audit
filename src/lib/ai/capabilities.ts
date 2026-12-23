/**
 * AI Copilot CBAC capability catalog, implication graph, presets, and
 * frozen prompt-cache pack mapper. Pure TypeScript — zero I/O.
 */

export const AI_HARD_DENY_EMAILS = [
  "yardi@primeview.com",
  "yardifox@gmail.com",
  "johns@primeview.com",
] as const;

export const AI_HARD_DENY_DOMAINS = ["primeview.com"] as const;

export const ROOT_ONLY_CAPABILITIES = [
  "pricing.cogs_margin_read",
  "cfo.full_qbo_ledger_read",
  "ai_admin.root_owner",
] as const;

export const MIA_GRANTABLE_CAPABILITIES = [
  "catalog.retail_read",
  "pricing.trade_discount_read",
  "quotes.deterministic_calc",
  "quotes.rfq_stage",
  "comms.draft_stage",
  "ghl.commit_staged_writes",
  "tearsheet.retail_pdf",
  "tearsheet.trade_pdf",
  "tearsheet.ghl_attach_stage",
  "marketing.copy_stage",
  "marketing.qbo_spend_attribution_read",
  "katana.queues_read",
  "katana.po_eta_read",
  "cad.certified_bom_cutsheet_read",
  "logistics.vision_ltl_claim_stage",
  "ai_admin.manage_team_permissions",
  "ai_admin.approve_supervised_work",
  "studio.print_collateral_builder",
  "studio.business_cards_builder",
  "studio.direct_mailers_stage",
  "studio.catalog_and_book_builder",
  "studio.reference_design_upload",
  "studio.manage_custom_print_presets",
  "studio.export_prepress_package",
  "studio.publish_digital_flipbook",
] as const;

export const ALL_CAPABILITIES = [
  ...MIA_GRANTABLE_CAPABILITIES,
  ...ROOT_ONLY_CAPABILITIES,
] as const;

export type AiCapability = (typeof ALL_CAPABILITIES)[number];

export const SIGNOFF_GATES = [
  "signoff.public_marketing_and_print",
  "signoff.digital_flipbook_publish",
  "signoff.external_customer_comms_and_quotes",
  "signoff.sensitive_pricing_or_terms",
] as const;

export type SignoffGate = (typeof SIGNOFF_GATES)[number];

export const DEFAULT_SIGNOFF_GATES: readonly SignoffGate[] = [...SIGNOFF_GATES];

/** Capability → required prerequisites (auto-implied on resolve). */
export const CAPABILITY_IMPLICATIONS: Readonly<
  Record<string, readonly AiCapability[]>
> = {
  "quotes.deterministic_calc": ["catalog.retail_read"],
  "quotes.rfq_stage": ["catalog.retail_read", "quotes.deterministic_calc"],
  "tearsheet.retail_pdf": ["catalog.retail_read"],
  "tearsheet.trade_pdf": [
    "catalog.retail_read",
    "tearsheet.retail_pdf",
    "pricing.trade_discount_read",
  ],
  "tearsheet.ghl_attach_stage": ["tearsheet.retail_pdf"],
  "ghl.commit_staged_writes": [],
  "studio.print_collateral_builder": ["catalog.retail_read"],
  "studio.direct_mailers_stage": ["catalog.retail_read"],
  "studio.catalog_and_book_builder": ["catalog.retail_read"],
  "studio.reference_design_upload": ["catalog.retail_read"],
  "studio.export_prepress_package": ["catalog.retail_read"],
  "studio.publish_digital_flipbook": ["catalog.retail_read"],
};

export type PromptCachePackId =
  | "pack.showroom"
  | "pack.shop"
  | "pack.ops_marketing"
  | "pack.studio"
  | "pack.exec_cfo"
  | "pack.ai_admin_ops";

/** Frozen, alphabetically ordered tool name lists for Breakpoint #2 cache stability. */
export const PROMPT_CACHE_PACK_TOOLS: Readonly<
  Record<PromptCachePackId, readonly string[]>
> = {
  "pack.showroom": [
    "calculate_deterministic_quote_math",
    "draft_customer_or_designer_communication",
    "generate_branded_tear_sheet_preview",
    "parse_unstructured_rfq_to_staged_quote",
    "search_catalog_ssot",
    "summarize_voip_or_showroom_interaction",
  ].sort(),
  "pack.shop": [
    "inspect_vendor_pos_and_material_eta",
    "query_katana_production_queues_and_bottlenecks",
    "retrieve_deterministic_bom_and_cut_sheet",
  ].sort(),
  "pack.ops_marketing": [
    "analyze_marketing_spend_and_funnel_attribution",
    "build_ltl_freight_damage_or_exception_claim",
    "generate_catalog_seo_and_campaign_copy",
    "inspect_vendor_pos_and_material_eta",
    "query_katana_production_queues_and_bottlenecks",
  ].sort(),
  "pack.studio": [
    "build_print_collateral_draft",
    "export_prepress_package",
    "manage_custom_print_presets",
    "publish_digital_flipbook",
    "upload_reference_design",
  ].sort(),
  "pack.exec_cfo": [
    "query_ai_copilot_governance_and_spend",
    "query_executive_cfo_margins_and_cashflow",
  ].sort(),
  "pack.ai_admin_ops": ["query_ai_copilot_governance_and_spend"].sort(),
};

const PACK_REQUIRED_CAPS: Readonly<
  Record<PromptCachePackId, readonly AiCapability[]>
> = {
  "pack.showroom": ["catalog.retail_read"],
  "pack.shop": ["katana.queues_read"],
  "pack.ops_marketing": ["marketing.copy_stage"],
  "pack.studio": ["studio.print_collateral_builder"],
  "pack.exec_cfo": ["cfo.full_qbo_ledger_read"],
  "pack.ai_admin_ops": ["ai_admin.manage_team_permissions"],
};

export type RolePresetId =
  | "showroom_starter"
  | "shop_starter"
  | "ops_marketing_starter"
  | "studio_starter"
  | "exec_cfo"
  | "ai_super_admin_ops";

function rolePresetOpsCaps(): AiCapability[] {
  return [
    "catalog.retail_read",
    "pricing.trade_discount_read",
    "quotes.deterministic_calc",
    "quotes.rfq_stage",
    "comms.draft_stage",
    "ghl.commit_staged_writes",
    "tearsheet.retail_pdf",
    "tearsheet.trade_pdf",
    "tearsheet.ghl_attach_stage",
    "marketing.copy_stage",
    "marketing.qbo_spend_attribution_read",
    "katana.queues_read",
    "katana.po_eta_read",
    "logistics.vision_ltl_claim_stage",
    "studio.print_collateral_builder",
    "studio.business_cards_builder",
    "studio.direct_mailers_stage",
    "studio.catalog_and_book_builder",
    "studio.reference_design_upload",
    "studio.export_prepress_package",
    "studio.publish_digital_flipbook",
  ];
}

export const ROLE_PRESETS: Readonly<
  Record<
    RolePresetId,
    {
      label: string;
      capabilities: readonly AiCapability[];
      allowHaiku: boolean;
      allowSonnet: boolean;
      allowExtendedThinkingVision: boolean;
      dailyUsdCap: number;
      monthlyUsdCap: number;
    }
  >
> = {
  showroom_starter: {
    label: "Showroom Starter",
    capabilities: [
      "catalog.retail_read",
      "quotes.deterministic_calc",
      "quotes.rfq_stage",
      "comms.draft_stage",
      "tearsheet.retail_pdf",
    ],
    allowHaiku: true,
    allowSonnet: true,
    allowExtendedThinkingVision: false,
    dailyUsdCap: 2,
    monthlyUsdCap: 40,
  },
  shop_starter: {
    label: "Shop Starter",
    capabilities: [
      "katana.queues_read",
      "katana.po_eta_read",
      "cad.certified_bom_cutsheet_read",
    ],
    allowHaiku: true,
    allowSonnet: true,
    allowExtendedThinkingVision: false,
    dailyUsdCap: 2,
    monthlyUsdCap: 40,
  },
  ops_marketing_starter: {
    label: "Ops / Marketing Starter",
    capabilities: [
      "catalog.retail_read",
      "quotes.deterministic_calc",
      "quotes.rfq_stage",
      "comms.draft_stage",
      "tearsheet.retail_pdf",
      "tearsheet.trade_pdf",
      "pricing.trade_discount_read",
      "marketing.copy_stage",
      "marketing.qbo_spend_attribution_read",
      "katana.queues_read",
      "katana.po_eta_read",
      "logistics.vision_ltl_claim_stage",
      "studio.print_collateral_builder",
      "studio.catalog_and_book_builder",
      "studio.export_prepress_package",
    ],
    allowHaiku: true,
    allowSonnet: true,
    allowExtendedThinkingVision: true,
    dailyUsdCap: 5,
    monthlyUsdCap: 100,
  },
  studio_starter: {
    label: "Print / Catalog Studio",
    capabilities: [
      "catalog.retail_read",
      "studio.print_collateral_builder",
      "studio.business_cards_builder",
      "studio.direct_mailers_stage",
      "studio.catalog_and_book_builder",
      "studio.reference_design_upload",
      "studio.manage_custom_print_presets",
      "studio.export_prepress_package",
      "studio.publish_digital_flipbook",
    ],
    allowHaiku: true,
    allowSonnet: true,
    allowExtendedThinkingVision: true,
    dailyUsdCap: 5,
    monthlyUsdCap: 80,
  },
  exec_cfo: {
    label: "Executive CFO",
    capabilities: [
      ...rolePresetOpsCaps(),
      "pricing.cogs_margin_read",
      "cfo.full_qbo_ledger_read",
    ],
    allowHaiku: true,
    allowSonnet: true,
    allowExtendedThinkingVision: true,
    dailyUsdCap: 10,
    monthlyUsdCap: 200,
  },
  ai_super_admin_ops: {
    label: "AI Super Admin Ops",
    capabilities: [
      ...rolePresetOpsCaps(),
      "ai_admin.manage_team_permissions",
      "ai_admin.approve_supervised_work",
      "studio.manage_custom_print_presets",
    ],
    allowHaiku: true,
    allowSonnet: true,
    allowExtendedThinkingVision: true,
    dailyUsdCap: 5,
    monthlyUsdCap: 100,
  },
};

export function normalizeEmail(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

export function isHardDeniedAiEmail(email: string | null | undefined): boolean {
  const clean = normalizeEmail(email);
  if (!clean) return true;
  if ((AI_HARD_DENY_EMAILS as readonly string[]).includes(clean)) return true;
  return AI_HARD_DENY_DOMAINS.some((d) => clean.endsWith(`@${d}`));
}

export function isRootOnlyCapability(cap: string): boolean {
  return (ROOT_ONLY_CAPABILITIES as readonly string[]).includes(cap);
}

export function isKnownCapability(cap: string): cap is AiCapability {
  return (ALL_CAPABILITIES as readonly string[]).includes(cap);
}

export function isKnownSignoffGate(gate: string): gate is SignoffGate {
  return (SIGNOFF_GATES as readonly string[]).includes(gate);
}

/**
 * Expand capabilities with prerequisites (fixed-point). Unknown caps dropped.
 * Root-only caps are kept only when `allowRootCaps` is true.
 */
export function resolveCapabilityImplications(
  input: readonly string[],
  opts?: { allowRootCaps?: boolean },
): AiCapability[] {
  const allowRoot = opts?.allowRootCaps === true;
  const out = new Set<AiCapability>();
  const queue: string[] = [...input];
  while (queue.length > 0) {
    const raw = queue.pop()!;
    if (!isKnownCapability(raw)) continue;
    if (isRootOnlyCapability(raw) && !allowRoot) continue;
    if (out.has(raw)) continue;
    out.add(raw);
    const reqs = CAPABILITY_IMPLICATIONS[raw] ?? [];
    for (const r of reqs) queue.push(r);
  }
  // studio.reference_design_upload also needs ≥1 studio builder
  if (out.has("studio.reference_design_upload")) {
    const builders: AiCapability[] = [
      "studio.print_collateral_builder",
      "studio.business_cards_builder",
      "studio.direct_mailers_stage",
      "studio.catalog_and_book_builder",
    ];
    if (!builders.some((b) => out.has(b))) {
      out.add("studio.print_collateral_builder");
      out.add("catalog.retail_read");
    }
  }
  // ghl.commit needs at least one staged writer source
  if (out.has("ghl.commit_staged_writes")) {
    const writers: AiCapability[] = [
      "quotes.rfq_stage",
      "comms.draft_stage",
      "tearsheet.ghl_attach_stage",
    ];
    if (!writers.some((w) => out.has(w))) {
      out.add("comms.draft_stage");
    }
  }
  return [...out].sort();
}

export function hasCapability(
  caps: readonly string[],
  needed: AiCapability,
): boolean {
  return caps.includes(needed);
}

/**
 * Trade Net on any print/digital collateral requires pricing.trade_discount_read
 * in addition to the studio builder capability.
 */
export function assertTradeNetPrintAllowed(caps: readonly string[]): {
  ok: boolean;
  code?: "TRADE_NET_PRINT_FORBIDDEN";
} {
  if (!hasCapability(caps, "pricing.trade_discount_read")) {
    return { ok: false, code: "TRADE_NET_PRINT_FORBIDDEN" };
  }
  return { ok: true };
}

/**
 * Map a user's resolved capability set to the frozen pack set used for
 * Anthropic Breakpoint #2 tool JSON. Execute-time CBAC still hard-gates.
 */
export function mapCapabilitiesToPromptCachePacks(
  caps: readonly string[],
): PromptCachePackId[] {
  const packs: PromptCachePackId[] = [];
  for (const packId of Object.keys(PACK_REQUIRED_CAPS) as PromptCachePackId[]) {
    const reqs = PACK_REQUIRED_CAPS[packId];
    if (reqs.every((c) => caps.includes(c))) {
      // exec_cfo only when CFO cap present
      if (packId === "pack.exec_cfo" && !caps.includes("cfo.full_qbo_ledger_read")) {
        continue;
      }
      packs.push(packId);
    }
  }
  // Prefer studio pack when any studio builder present
  if (
    caps.some((c) => c.startsWith("studio.")) &&
    !packs.includes("pack.studio")
  ) {
    if (caps.includes("catalog.retail_read")) packs.push("pack.studio");
  }
  return [...new Set(packs)].sort();
}

/** Alphabetical frozen tool list for the selected packs (union). */
export function toolsForPromptCachePacks(
  packs: readonly PromptCachePackId[],
): string[] {
  const tools = new Set<string>();
  for (const p of packs) {
    for (const t of PROMPT_CACHE_PACK_TOOLS[p] ?? []) tools.add(t);
  }
  return [...tools].sort();
}

export function applyRolePreset(preset: RolePresetId): {
  capabilities: AiCapability[];
  allowHaiku: boolean;
  allowSonnet: boolean;
  allowExtendedThinkingVision: boolean;
  dailyUsdCap: number;
  monthlyUsdCap: number;
  lastPreset: RolePresetId;
} {
  const p = ROLE_PRESETS[preset];
  const allowRoot = preset === "exec_cfo";
  return {
    capabilities: resolveCapabilityImplications([...p.capabilities], {
      allowRootCaps: allowRoot,
    }),
    allowHaiku: p.allowHaiku,
    allowSonnet: p.allowSonnet,
    allowExtendedThinkingVision: p.allowExtendedThinkingVision,
    dailyUsdCap: p.dailyUsdCap,
    monthlyUsdCap: p.monthlyUsdCap,
    lastPreset: preset,
  };
}

/** Seed templates — not DB writes; used by admin UI / migration comments. */
export const POLICY_SEED_TEMPLATES = [
  {
    email: "rjg.cal@gmail.com",
    displayName: "Rob",
    isEnabled: true,
    isAiSuperAdmin: true,
    isRootOwner: true,
    capabilities: resolveCapabilityImplications(
      [...ROLE_PRESETS.exec_cfo.capabilities, "ai_admin.manage_team_permissions", "ai_admin.approve_supervised_work", "ai_admin.root_owner"],
      { allowRootCaps: true },
    ),
    dailyUsdCap: 10,
    monthlyUsdCap: 200,
    allowHaiku: true,
    allowSonnet: true,
    allowExtendedThinkingVision: true,
    canApproveSupervisedWork: true,
    supervisorEmail: null as string | null,
    fallbackSupervisorEmail: null as string | null,
    signoffGates: [] as SignoffGate[],
  },
  {
    email: "hamid@ccpatio.com",
    displayName: "Hamid Salari",
    isEnabled: true,
    isAiSuperAdmin: true,
    isRootOwner: true,
    capabilities: resolveCapabilityImplications(
      [...ROLE_PRESETS.exec_cfo.capabilities, "ai_admin.manage_team_permissions", "ai_admin.approve_supervised_work", "ai_admin.root_owner"],
      { allowRootCaps: true },
    ),
    dailyUsdCap: 10,
    monthlyUsdCap: 200,
    allowHaiku: true,
    allowSonnet: true,
    allowExtendedThinkingVision: true,
    canApproveSupervisedWork: true,
    supervisorEmail: null as string | null,
    fallbackSupervisorEmail: null as string | null,
    signoffGates: [] as SignoffGate[],
  },
  {
    email: "mia@ccpatio.com",
    displayName: "Mia",
    isEnabled: true,
    isAiSuperAdmin: true,
    isRootOwner: false,
    capabilities: resolveCapabilityImplications(
      [...ROLE_PRESETS.ai_super_admin_ops.capabilities],
      { allowRootCaps: false },
    ),
    dailyUsdCap: 5,
    monthlyUsdCap: 100,
    allowHaiku: true,
    allowSonnet: true,
    allowExtendedThinkingVision: true,
    canApproveSupervisedWork: true,
    supervisorEmail: "rjg.cal@gmail.com" as string | null,
    fallbackSupervisorEmail: "hamid@ccpatio.com" as string | null,
    signoffGates: [] as SignoffGate[],
  },
] as const;
