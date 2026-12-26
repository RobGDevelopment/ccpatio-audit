/**
 * Gate C — Multimodal 2×2 contact-sheet Vision QA.
 * Non-blocking when API key is absent (badge + on-demand Run).
 */
import { generateObject } from "ai";
import { z } from "zod";
import {
  getLizModelConfig,
  isLizVisionReady,
} from "@/server/liz/providerFactory";

export const Vision3DQARubricSchema = z.object({
  overallPhotorealismScore: z.number().int().min(1).max(10),
  verdict: z.enum([
    "PASS_READY_FOR_REVIEW",
    "WARN_NEEDS_HUMAN_CHECK",
    "BLOCK_DEFECT_DETECTED",
  ]),
  pieceArchetypeMatch: z.object({
    matchesExpectedCatalogType: z.boolean(),
    observedPieceDescription: z.string(),
  }),
  uvAndGrainChecks: z.object({
    fabricStripeContinuityOk: z.boolean(),
    ironwoodGrainLongitudinalOk: z.boolean(),
    uvDistortionOrShearingDetected: z.boolean(),
    details: z.string(),
  }),
  geometryAndShadingChecks: z.object({
    floatingCushionGapDetected: z.boolean(),
    meltedFlutesOrBrokenNormalsDetected: z.boolean(),
    cavityOrHardwareBleedDetected: z.boolean(),
    pillowContactShadowPresent: z.boolean(),
    details: z.string(),
  }),
  alejandraSketchUpFixRecipe: z.array(z.string()).max(5),
});

export type Vision3DQAResult = z.infer<typeof Vision3DQARubricSchema>;

export type Vision3DQAGateReport =
  | {
      ok: true;
      ready: true;
      result: Vision3DQAResult;
      model: string;
    }
  | {
      ok: true;
      ready: false;
      deferred: true;
      badge: "Gate C Vision: Ready once the vision model key is added";
      wooWrites: 0;
    }
  | {
      ok: false;
      ready: true;
      error: string;
    };

export function gateCReadyBadge(): {
  ready: boolean;
  badge: string;
} {
  if (isLizVisionReady()) {
    return { ready: true, badge: "Gate C Vision: Liz ready" };
  }
  return {
    ready: false,
    badge: "Gate C Vision: Ready once the vision model key is added",
  };
}

export async function runVision3dQaGate(input: {
  contactSheetUrl: string;
  familyName: string;
  expectedPieceType: string;
  dimensionsIn: [number, number, number];
  legacyObjThumbUrl?: string | null;
}): Promise<Vision3DQAGateReport> {
  if (!isLizVisionReady()) {
    return {
      ok: true,
      ready: false,
      deferred: true,
      badge: "Gate C Vision: Ready once the vision model key is added",
      wooWrites: 0,
    };
  }

  try {
    const { model } = getLizModelConfig("deep_audit_or_vision");
    const prompt = [
      "You are Liz, CC Patio's multimodal 3D QA assistant.",
      `Family: ${input.familyName}`,
      `Expected piece type: ${input.expectedPieceType}`,
      `Catalog dimensions (in): ${input.dimensionsIn.join(" × ")}`,
      "Inspect the 2×2 diagnostic contact sheet (Front-3/4 w/ pillows, Rear-3/4 grazing, Side ortho grounding, Macro seam/cavity).",
      "Return the structured rubric only. Fail closed on melted flutes, floating cushions, or cavity bleed.",
    ].join("\n");

    const { object } = await generateObject({
      model,
      schema: Vision3DQARubricSchema,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image", image: new URL(input.contactSheetUrl) },
            ...(input.legacyObjThumbUrl
              ? ([
                  {
                    type: "image" as const,
                    image: new URL(input.legacyObjThumbUrl),
                  },
                ] as const)
              : []),
          ],
        },
      ],
    });

    const result = Vision3DQARubricSchema.parse(object);
    return {
      ok: true,
      ready: true,
      result,
      model: String((model as { modelId?: string }).modelId ?? "gemini"), // hygiene-allow
    };
  } catch (err) {
    return {
      ok: false,
      ready: true,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
