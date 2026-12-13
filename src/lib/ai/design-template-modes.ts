/**
 * Legacy design upload modes + collateral zone editability contracts.
 * Pure TypeScript — zero I/O.
 */

export const DESIGN_GENERATION_MODES = [
  "legacy_refresh",
  "legacy_evolved",
  "net_new_concepts",
] as const;

export type DesignGenerationMode = (typeof DESIGN_GENERATION_MODES)[number];

export const ALLOWED_REFERENCE_MIME_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
] as const;

export const MAX_REFERENCE_UPLOAD_BYTES = 10 * 1024 * 1024;

export type LockedSsotFields = {
  global_sku: string;
  dimensions: { w: string; d: string; h: string };
  finish_codes: string[];
  finish_labels: string[];
  retail_msrp: string | null;
  trade_net: string | null;
  lead_time_terms: string | null;
  qr_destination_url: string | null;
};

export type EditableCreativeZones = {
  headline?: string;
  subheadline?: string;
  lifestyle_narrative?: string;
  bullet_callouts?: string[];
  cta_label?: string;
  theme_tokens?: Record<string, string>;
  vault_photo_variant?: string;
};

export type CollateralDraftPayload = {
  generation_mode: DesignGenerationMode;
  editable_creative_zones: EditableCreativeZones;
  locked_ssot_fields: LockedSsotFields;
  pricing_mode: "retail" | "trade";
  format_preset_id: string;
  reference_upload?: {
    mime: string;
    bytes: number;
    storage_path?: string;
  };
};

export function isDesignGenerationMode(v: string): v is DesignGenerationMode {
  return (DESIGN_GENERATION_MODES as readonly string[]).includes(v);
}

export function validateReferenceUploadMeta(input: {
  mime: string;
  bytes: number;
}): { ok: true } | { ok: false; code: "MIME_NOT_ALLOWED" | "FILE_TOO_LARGE" } {
  if (
    !(ALLOWED_REFERENCE_MIME_TYPES as readonly string[]).includes(input.mime)
  ) {
    return { ok: false, code: "MIME_NOT_ALLOWED" };
  }
  if (input.bytes <= 0 || input.bytes > MAX_REFERENCE_UPLOAD_BYTES) {
    return { ok: false, code: "FILE_TOO_LARGE" };
  }
  return { ok: true };
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
          a.localeCompare(b),
        ),
      );
    }
    return v;
  });
}

/**
 * Allow creative-zone patches; reject any mutation of locked SSOT fields
 * away from the Hub-hydrated baseline (422 SSOT_FIELD_LOCKED).
 */
export function validateCollateralFieldEdits(input: {
  baseline: CollateralDraftPayload;
  patch: {
    editable_creative_zones?: EditableCreativeZones;
    locked_ssot_fields?: Partial<LockedSsotFields>;
    pricing_mode?: "retail" | "trade";
  };
}):
  | { ok: true; next: CollateralDraftPayload }
  | { ok: false; code: "SSOT_FIELD_LOCKED" | "INVALID_PRICING_MODE"; detail: string } {
  if (input.patch.locked_ssot_fields) {
    const nextLocked = {
      ...input.baseline.locked_ssot_fields,
      ...input.patch.locked_ssot_fields,
    };
    if (
      stableJson(nextLocked) !== stableJson(input.baseline.locked_ssot_fields)
    ) {
      return {
        ok: false,
        code: "SSOT_FIELD_LOCKED",
        detail:
          "locked_ssot_fields cannot be free-text edited; rehydrate from Hub SSOT or toggle authorized Retail vs Trade mode",
      };
    }
  }

  let pricing_mode = input.baseline.pricing_mode;
  if (input.patch.pricing_mode) {
    if (
      input.patch.pricing_mode !== "retail" &&
      input.patch.pricing_mode !== "trade"
    ) {
      return {
        ok: false,
        code: "INVALID_PRICING_MODE",
        detail: "pricing_mode must be retail|trade",
      };
    }
    pricing_mode = input.patch.pricing_mode;
  }

  const editable_creative_zones: EditableCreativeZones = {
    ...input.baseline.editable_creative_zones,
    ...(input.patch.editable_creative_zones ?? {}),
  };

  return {
    ok: true,
    next: {
      ...input.baseline,
      editable_creative_zones,
      pricing_mode,
      locked_ssot_fields: { ...input.baseline.locked_ssot_fields },
    },
  };
}

export type DraftLifecycleStatus =
  | "draft_editing"
  | "pending_supervisor_signoff"
  | "approved_for_release"
  | "changes_requested"
  | "released";

/**
 * While draft_editing or pending_supervisor_signoff, previews stay open but
 * clean export / public publish / external dispatch require watermark unlock.
 */
export function shouldEnforceDraftWatermark(status: DraftLifecycleStatus): boolean {
  return status === "draft_editing" || status === "pending_supervisor_signoff";
}

export const DRAFT_WATERMARK_TEXT =
  "INTERNAL DRAFT — PENDING SUPERVISOR SIGN-OFF" as const;
