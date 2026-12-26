/**
 * Liz vision model provider factory.
 * Zero-code corporate handoff: rotate LIZ_GOOGLE_API_KEY / LIZ_DEFAULT_MODEL only.
 */
import { createGoogleGenerativeAI } from "@ai-sdk/google";

export type LizTaskTier = "fast_lookup" | "deep_audit_or_vision";

export function getLizGoogleApiKey(): string | null {
  const key =
    process.env.LIZ_GOOGLE_API_KEY?.trim() ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() ||
    "";
  return key || null;
}

export function isLizVisionReady(): boolean {
  return Boolean(getLizGoogleApiKey());
}

export function createLizProvider() {
  const apiKey = getLizGoogleApiKey();
  if (!apiKey) {
    throw new Error("LIZ_CONFIG_ERROR: Missing LIZ_GOOGLE_API_KEY");
  }
  return createGoogleGenerativeAI({ apiKey });
}

export function getLizModelConfig(tier: LizTaskTier) {
  const google = createLizProvider();
  const modelId =
    tier === "deep_audit_or_vision"
      ? (process.env.LIZ_REASONING_MODEL ??
        process.env.LIZ_MODEL ??
        "gemini-2.5-pro") // hygiene-allow
      : (process.env.LIZ_FAST_MODEL ??
        process.env.LIZ_MODEL ??
        "gemini-2.5-flash"); // hygiene-allow

  return {
    model: google(modelId),
    providerOptions: {
      google: {
        thinkingConfig:
          tier === "deep_audit_or_vision"
            ? { thinkingBudget: 8192 }
            : undefined,
      },
    },
  };
}
