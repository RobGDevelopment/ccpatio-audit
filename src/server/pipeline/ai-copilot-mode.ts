/**
 * AI Copilot operational kill-switch. Fail-closed to "disabled".
 * Never read process.env at module scope.
 */

export type AiCopilotMode = "live" | "read_only" | "disabled";

export function getAiCopilotMode(
  env: Record<string, string | undefined> = process.env,
): AiCopilotMode {
  const v = (env.AI_COPILOT_MODE ?? "disabled").trim().toLowerCase();
  if (v === "live" || v === "read_only") return v;
  return "disabled";
}

export function canRunAiReads(mode: AiCopilotMode = getAiCopilotMode()): boolean {
  return mode === "live" || mode === "read_only";
}

export function canCommitAiStagedActions(
  mode: AiCopilotMode = getAiCopilotMode(),
): boolean {
  return mode === "live";
}

export type AiCopilotBadgeSnapshot = {
  mode: AiCopilotMode;
  label: string;
  testId: string;
};

export function buildAiCopilotBadgeSnapshot(
  env: Record<string, string | undefined> = process.env,
): AiCopilotBadgeSnapshot {
  const mode = getAiCopilotMode(env);
  return {
    mode,
    label: `AI Copilot · ${mode}`,
    testId: "env-badge-ai-copilot",
  };
}
