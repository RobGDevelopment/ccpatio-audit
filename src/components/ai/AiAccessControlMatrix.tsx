"use client";

/**
 * Mia's AI Access Control Matrix — CBAC checkboxes, supervisor tagging,
 * sign-off gates, presets, FinOps caps, model lanes. Root-only caps locked.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ALL_CAPABILITIES,
  MIA_GRANTABLE_CAPABILITIES,
  ROOT_ONLY_CAPABILITIES,
  ROLE_PRESETS,
  SIGNOFF_GATES,
  applyRolePreset,
  type AiCapability,
  type RolePresetId,
  type SignoffGate,
} from "@/lib/ai/capabilities";

type PolicyRow = {
  email: string;
  displayName: string | null;
  isEnabled: boolean;
  isAiSuperAdmin: boolean;
  isRootOwner: boolean;
  capabilities: string[];
  dailyUsdCap: number;
  monthlyUsdCap: number;
  allowHaiku: boolean;
  allowSonnet: boolean;
  allowExtendedThinkingVision: boolean;
  canApproveSupervisedWork: boolean;
  supervisorEmail: string | null;
  fallbackSupervisorEmail: string | null;
  signoffGates: string[];
};

type MatrixProps = {
  actorIsRootOwner: boolean;
  actorEmail: string;
};

const CAP_GROUPS: { title: string; caps: readonly AiCapability[] }[] = [
  {
    title: "Catalog, Quotes & Comms",
    caps: [
      "catalog.retail_read",
      "pricing.trade_discount_read",
      "quotes.deterministic_calc",
      "quotes.rfq_stage",
      "comms.draft_stage",
      "ghl.commit_staged_writes",
      "tearsheet.retail_pdf",
      "tearsheet.trade_pdf",
      "tearsheet.ghl_attach_stage",
    ],
  },
  {
    title: "Marketing, Ops & Shop",
    caps: [
      "marketing.copy_stage",
      "marketing.qbo_spend_attribution_read",
      "katana.queues_read",
      "katana.po_eta_read",
      "cad.certified_bom_cutsheet_read",
      "logistics.vision_ltl_claim_stage",
    ],
  },
  {
    title: "Print Shop, Showroom Signage & Catalog Studio",
    caps: [
      "studio.print_collateral_builder",
      "studio.business_cards_builder",
      "studio.direct_mailers_stage",
      "studio.catalog_and_book_builder",
      "studio.reference_design_upload",
      "studio.manage_custom_print_presets",
      "studio.export_prepress_package",
      "studio.publish_digital_flipbook",
    ],
  },
  {
    title: "Admin",
    caps: [
      "ai_admin.manage_team_permissions",
      "ai_admin.approve_supervised_work",
    ],
  },
  {
    title: "Root-only (Rob / Hamid)",
    caps: [...ROOT_ONLY_CAPABILITIES],
  },
];

const SIGNOFF_LABELS: Record<SignoffGate, string> = {
  "signoff.public_marketing_and_print": "Public marketing & print",
  "signoff.digital_flipbook_publish": "Digital flipbook publish",
  "signoff.external_customer_comms_and_quotes": "External customer comms & quotes",
  "signoff.sensitive_pricing_or_terms": "Sensitive pricing / terms",
};

export default function AiAccessControlMatrix(props: MatrixProps) {
  const [policies, setPolicies] = useState<PolicyRow[]>([]);
  const [selectedEmail, setSelectedEmail] = useState<string>("");
  const [draft, setDraft] = useState<PolicyRow | null>(null);
  const [status, setStatus] = useState<string>("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/ai/admin/policies");
      const json = (await res.json()) as {
        policies?: PolicyRow[];
        error?: string;
      };
      if (!res.ok) {
        setStatus(json.error ?? "Failed to load policies");
        setPolicies([]);
        return;
      }
      setPolicies(json.policies ?? []);
      setStatus("");
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "Load failed");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!selectedEmail) {
      setDraft(null);
      return;
    }
    const row = policies.find((p) => p.email === selectedEmail);
    setDraft(
      row
        ? { ...row, capabilities: [...row.capabilities] }
        : {
            email: selectedEmail,
            displayName: null,
            isEnabled: false,
            isAiSuperAdmin: false,
            isRootOwner: false,
            capabilities: [],
            dailyUsdCap: 2,
            monthlyUsdCap: 40,
            allowHaiku: true,
            allowSonnet: false,
            allowExtendedThinkingVision: false,
            canApproveSupervisedWork: false,
            supervisorEmail: "mia@ccpatio.com",
            fallbackSupervisorEmail: "rjg.cal@gmail.com",
            signoffGates: [...SIGNOFF_GATES],
          },
    );
  }, [selectedEmail, policies]);

  const supervisorOptions = useMemo(() => {
    return policies
      .filter((p) => p.canApproveSupervisedWork || p.isAiSuperAdmin || p.isRootOwner)
      .map((p) => p.email);
  }, [policies]);

  function toggleCap(cap: AiCapability) {
    if (!draft) return;
    if (
      (ROOT_ONLY_CAPABILITIES as readonly string[]).includes(cap) &&
      !props.actorIsRootOwner
    ) {
      setStatus(`Root-only lock: ${cap}`);
      return;
    }
    const has = draft.capabilities.includes(cap);
    setDraft({
      ...draft,
      capabilities: has
        ? draft.capabilities.filter((c) => c !== cap)
        : [...draft.capabilities, cap],
    });
  }

  function applyPreset(preset: RolePresetId) {
    if (!draft) return;
    if (preset === "exec_cfo" && !props.actorIsRootOwner) {
      setStatus("Only root_owner can apply Executive CFO preset");
      return;
    }
    const applied = applyRolePreset(preset);
    setDraft({
      ...draft,
      isEnabled: true,
      capabilities: [...applied.capabilities],
      allowHaiku: applied.allowHaiku,
      allowSonnet: applied.allowSonnet,
      allowExtendedThinkingVision: applied.allowExtendedThinkingVision,
      dailyUsdCap: applied.dailyUsdCap,
      monthlyUsdCap: applied.monthlyUsdCap,
    });
  }

  async function save() {
    if (!draft) return;
    setStatus("Saving…");
    const res = await fetch("/api/ai/admin/policies", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: draft.email,
        patch: {
          isEnabled: draft.isEnabled,
          isAiSuperAdmin: draft.isAiSuperAdmin,
          isRootOwner: draft.isRootOwner,
          capabilities: draft.capabilities,
          dailyUsdCap: draft.dailyUsdCap,
          monthlyUsdCap: draft.monthlyUsdCap,
          allowHaiku: draft.allowHaiku,
          allowSonnet: draft.allowSonnet,
          allowExtendedThinkingVision: draft.allowExtendedThinkingVision,
          canApproveSupervisedWork: draft.canApproveSupervisedWork,
          supervisorEmail: draft.supervisorEmail,
          fallbackSupervisorEmail: draft.fallbackSupervisorEmail,
          signoffGates: draft.signoffGates,
        },
      }),
    });
    const json = (await res.json()) as { error?: string; code?: string };
    if (!res.ok) {
      setStatus(`${json.code ?? "ERROR"}: ${json.error ?? res.statusText}`);
      return;
    }
    setStatus("Saved");
    await load();
  }

  return (
    <div
      className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-800"
      data-testid="ai-access-control-matrix"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            AI Access Control Matrix
          </h2>
          <p className="text-xs text-slate-500">
            Default deny. External partners are hard-blocked. Root-only caps
            locked for non-owners.
          </p>
        </div>
        <span className="rounded border border-slate-200 px-2 py-1 text-[10px] font-medium text-slate-600">
          Actor: {props.actorEmail}
          {props.actorIsRootOwner ? " · root_owner" : " · ai_super_admin"}
        </span>
      </div>

      {loading ? (
        <p className="text-xs text-slate-500">Loading policies…</p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[240px_1fr]">
          <div className="space-y-2">
            <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Team member
            </label>
            <select
              className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
              value={selectedEmail}
              onChange={(e) => setSelectedEmail(e.target.value)}
              data-testid="ai-matrix-user-select"
            >
              <option value="">Select…</option>
              {policies.map((p) => (
                <option key={p.email} value={p.email}>
                  {p.displayName ? `${p.displayName} (${p.email})` : p.email}
                </option>
              ))}
            </select>
            <input
              className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
              placeholder="Or type @ccpatio.com email"
              onBlur={(e) => {
                const v = e.target.value.trim().toLowerCase();
                if (v.includes("@")) setSelectedEmail(v);
              }}
              data-testid="ai-matrix-user-email"
            />
            <div className="flex flex-wrap gap-1 pt-1">
              {(Object.keys(ROLE_PRESETS) as RolePresetId[]).map((id) => (
                <button
                  key={id}
                  type="button"
                  className="rounded border border-slate-300 bg-slate-50 px-2 py-1 text-[10px] font-medium hover:bg-slate-100"
                  onClick={() => applyPreset(id)}
                  data-testid={`ai-preset-${id}`}
                >
                  {ROLE_PRESETS[id].label}
                </button>
              ))}
            </div>
          </div>

          {draft ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5 text-xs">
                  <input
                    type="checkbox"
                    checked={draft.isEnabled}
                    onChange={(e) =>
                      setDraft({ ...draft, isEnabled: e.target.checked })
                    }
                  />
                  Enabled
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs">
                  <input
                    type="checkbox"
                    checked={draft.isAiSuperAdmin}
                    onChange={(e) =>
                      setDraft({ ...draft, isAiSuperAdmin: e.target.checked })
                    }
                  />
                  AI Super Admin
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs">
                  <input
                    type="checkbox"
                    checked={draft.isRootOwner}
                    disabled={!props.actorIsRootOwner}
                    onChange={(e) =>
                      setDraft({ ...draft, isRootOwner: e.target.checked })
                    }
                  />
                  Root Owner
                  {!props.actorIsRootOwner ? (
                    <span className="text-[10px] text-amber-700">locked</span>
                  ) : null}
                </label>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-xs">
                  Primary supervisor
                  <select
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5"
                    value={draft.supervisorEmail ?? ""}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        supervisorEmail: e.target.value || null,
                      })
                    }
                    data-testid="ai-matrix-supervisor"
                  >
                    <option value="">None</option>
                    {supervisorOptions.map((email) => (
                      <option key={email} value={email}>
                        {email}
                      </option>
                    ))}
                    <option value="mia@ccpatio.com">mia@ccpatio.com</option>
                    <option value="rjg.cal@gmail.com">rjg.cal@gmail.com</option>
                  </select>
                </label>
                <label className="text-xs">
                  Fallback supervisor
                  <select
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5"
                    value={draft.fallbackSupervisorEmail ?? ""}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        fallbackSupervisorEmail: e.target.value || null,
                      })
                    }
                    data-testid="ai-matrix-fallback-supervisor"
                  >
                    <option value="">None</option>
                    <option value="rjg.cal@gmail.com">rjg.cal@gmail.com</option>
                    <option value="hamid@ccpatio.com">hamid@ccpatio.com</option>
                    {supervisorOptions.map((email) => (
                      <option key={`fb-${email}`} value={email}>
                        {email}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div>
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Sign-off gates (default ON)
                </div>
                <div className="flex flex-wrap gap-3">
                  {SIGNOFF_GATES.map((gate) => (
                    <label key={gate} className="inline-flex items-center gap-1.5 text-xs">
                      <input
                        type="checkbox"
                        checked={draft.signoffGates.includes(gate)}
                        onChange={(e) => {
                          setDraft({
                            ...draft,
                            signoffGates: e.target.checked
                              ? [...draft.signoffGates, gate]
                              : draft.signoffGates.filter((g) => g !== gate),
                          });
                        }}
                        data-testid={`ai-signoff-${gate}`}
                      />
                      {SIGNOFF_LABELS[gate]}
                    </label>
                  ))}
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-4">
                <label className="text-xs">
                  Daily $ cap
                  <input
                    type="number"
                    min={0}
                    step={0.5}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5"
                    value={draft.dailyUsdCap}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        dailyUsdCap: Number(e.target.value),
                      })
                    }
                  />
                </label>
                <label className="text-xs">
                  Monthly $ cap
                  <input
                    type="number"
                    min={0}
                    step={1}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5"
                    value={draft.monthlyUsdCap}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        monthlyUsdCap: Number(e.target.value),
                      })
                    }
                  />
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs self-end pb-2">
                  <input
                    type="checkbox"
                    checked={draft.allowHaiku}
                    onChange={(e) =>
                      setDraft({ ...draft, allowHaiku: e.target.checked })
                    }
                  />
                  Haiku
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs self-end pb-2">
                  <input
                    type="checkbox"
                    checked={draft.allowSonnet}
                    onChange={(e) =>
                      setDraft({ ...draft, allowSonnet: e.target.checked })
                    }
                  />
                  Sonnet
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs">
                  <input
                    type="checkbox"
                    checked={draft.allowExtendedThinkingVision}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        allowExtendedThinkingVision: e.target.checked,
                      })
                    }
                  />
                  Extended thinking / vision
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs">
                  <input
                    type="checkbox"
                    checked={draft.canApproveSupervisedWork}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        canApproveSupervisedWork: e.target.checked,
                      })
                    }
                  />
                  Can approve supervised work
                </label>
              </div>

              {CAP_GROUPS.map((group) => (
                <div key={group.title}>
                  <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    {group.title}
                  </div>
                  <div className="grid gap-1 sm:grid-cols-2">
                    {group.caps.map((cap) => {
                      const rootOnly = (
                        ROOT_ONLY_CAPABILITIES as readonly string[]
                      ).includes(cap);
                      const locked = rootOnly && !props.actorIsRootOwner;
                      const grantable = (
                        MIA_GRANTABLE_CAPABILITIES as readonly string[]
                      ).includes(cap);
                      if (
                        !grantable &&
                        !rootOnly &&
                        !(ALL_CAPABILITIES as readonly string[]).includes(cap)
                      ) {
                        return null;
                      }
                      return (
                        <label
                          key={cap}
                          className={`inline-flex items-start gap-1.5 rounded border px-2 py-1 text-[11px] ${
                            locked
                              ? "border-amber-200 bg-amber-50 text-amber-900"
                              : "border-slate-200 bg-slate-50"
                          }`}
                        >
                          <input
                            type="checkbox"
                            className="mt-0.5"
                            checked={draft.capabilities.includes(cap)}
                            disabled={locked}
                            onChange={() => toggleCap(cap)}
                            data-testid={`ai-cap-${cap}`}
                          />
                          <span>
                            {cap}
                            {locked ? (
                              <span className="ml-1 font-semibold">🔒 root</span>
                            ) : null}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                  onClick={() => void save()}
                  data-testid="ai-matrix-save"
                >
                  Save policy
                </button>
                {status ? (
                  <span className="text-xs text-slate-600" data-testid="ai-matrix-status">
                    {status}
                  </span>
                ) : null}
              </div>
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              Select or enter a team member to edit capabilities.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
