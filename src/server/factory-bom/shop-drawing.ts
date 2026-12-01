import { jsPDF } from "jspdf";
import { type AirlockCutLine } from "./airlock.schema";
import {
  SOURCE_ACCURACY_LABELS,
  mapConfidenceToSourceAccuracy,
  type SourceAccuracy,
} from "@/lib/intake/glb-mesh-inspect";

export type ShopBuildPlanStep = {
  sequence: number;
  title: string;
  detail: string;
  sourceAccuracy: SourceAccuracy;
};

export type ShopDrawingCutLine = AirlockCutLine & {
  sourceAccuracy?: SourceAccuracy;
};

export type ShopDrawingInput = {
  rootSku: string;
  originalName: string;
  cadExt: "dae" | "glb";
  cadSha256: string;
  cutList: ShopDrawingCutLine[];
  geometrySnapshot: {
    components: Array<{
      name: string;
      role?: string;
      material?: string;
      profile?: string;
      lengthIn?: number;
      confidence?: string;
      sourceAccuracy?: SourceAccuracy;
    }>;
  };
  /** Optional staged shop fabrication steps (Phase G4). */
  buildPlan?: ShopBuildPlanStep[];
};

function cmp(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function resolveCutAccuracy(
  cut: ShopDrawingCutLine,
  cadExt: "dae" | "glb",
): SourceAccuracy {
  if (cut.sourceAccuracy === "exact_cad" || cut.sourceAccuracy === "glb_mesh_estimate") {
    return cut.sourceAccuracy;
  }
  return mapConfidenceToSourceAccuracy(cut.confidence, cadExt);
}

/** Derive a staged shop build plan when callers omit one. */
export function deriveShopBuildPlan(input: {
  cadExt: "dae" | "glb";
  cutList: ShopDrawingCutLine[];
}): ShopBuildPlanStep[] {
  const accuracies = input.cutList.map((c) => resolveCutAccuracy(c, input.cadExt));
  const exact = accuracies.filter((a) => a === "exact_cad").length;
  const estimate = accuracies.filter((a) => a === "glb_mesh_estimate").length;
  const dominant: SourceAccuracy =
    input.cadExt === "dae" || (exact > 0 && estimate === 0)
      ? "exact_cad"
      : "glb_mesh_estimate";
  return [
    {
      sequence: 10,
      title: "Source accuracy review",
      detail: `${exact} exact CAD · ${estimate} GLB mesh estimate — estimates are not verified factory lengths.`,
      sourceAccuracy: dominant,
    },
    {
      sequence: 20,
      title: "Cut members",
      detail: `Cut ${input.cutList.length} line(s) per schedule; prefer paired DAE when mesh estimates dominate.`,
      sourceAccuracy: dominant,
    },
    {
      sequence: 30,
      title: "Weld / assemble / finish",
      detail: "Follow role order and finishing notes. Packet stays staged for factory review only.",
      sourceAccuracy: dominant,
    },
  ];
}

export function renderShopDrawingPdf(input: ShopDrawingInput): Uint8Array {
  // Deterministic creation (no timestamps, etc.)
  const doc = new jsPDF({
    orientation: "portrait",
    unit: "in",
    format: "letter",
    putOnlyUsedFonts: true,
  });

  // Set initial properties to ensure determinism
  doc.setCreationDate(new Date(0));

  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.text(`Shop Drawing: ${input.rootSku}`, 0.5, 0.5);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(12);
  doc.text(`Name: ${input.originalName}`, 0.5, 0.75);
  doc.text(`CAD Source: ${input.cadExt.toUpperCase()}`, 0.5, 0.95);
  doc.text(`SHA256: ${input.cadSha256}`, 0.5, 1.15);
  doc.setFontSize(9);
  doc.text(
    "STAGED FOR FACTORY REVIEW — not an auto-publish to Woo or live Katana MRP.",
    0.5,
    1.35,
  );

  let y = 1.65;

  // Render Cut Schedule. Sort by code point so the same cuts always land in the same order.
  doc.setFont("helvetica", "bold");
  doc.setFontSize(14);
  doc.text("Cut Schedule", 0.5, y);
  y += 0.25;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);

  const cuts = [...input.cutList].sort((a, b) => {
    const part = cmp(a.drawingPartNumber ?? "", b.drawingPartNumber ?? "");
    if (part !== 0) return part;
    const role = cmp(a.role, b.role);
    if (role !== 0) return role;
    const profile = cmp(a.profile, b.profile);
    if (profile !== 0) return profile;
    const source = cmp(a.sourceName, b.sourceName);
    if (source !== 0) return source;
    return a.lengthIn - b.lengthIn || a.qtyEa - b.qtyEa;
  });

  if (cuts.length === 0) {
    doc.text("No cuts found.", 0.5, y);
    y += 0.2;
  } else {
    doc.text("Part", 0.4, y);
    doc.text("Role", 1.2, y);
    doc.text("Profile", 1.7, y);
    doc.text("Len", 2.7, y);
    doc.text("A", 3.15, y);
    doc.text("B", 3.45, y);
    doc.text("Qty", 3.75, y);
    doc.text("Acc", 4.15, y);
    doc.text("Source", 5.35, y);
    y += 0.18;

    for (const cut of cuts) {
      if (y > 10) {
        doc.addPage();
        y = 0.5;
      }
      const accuracy = resolveCutAccuracy(cut, input.cadExt);
      doc.text(cut.drawingPartNumber ?? "", 0.4, y);
      doc.text(cut.role, 1.2, y);
      doc.text(cut.profile, 1.7, y);
      doc.text(cut.lengthIn.toFixed(2), 2.7, y);
      doc.text(String(cut.endA), 3.15, y);
      doc.text(String(cut.endB), 3.45, y);
      doc.text(String(cut.qtyEa), 3.75, y);
      doc.text(SOURCE_ACCURACY_LABELS[accuracy], 4.15, y);
      doc.text(cut.sourceName, 5.35, y);
      y += 0.18;
    }
  }

  y += 0.3;
  if (y > 10) {
    doc.addPage();
    y = 0.5;
  }

  // Shop build plan (fabrication sequence)
  const buildPlan =
    input.buildPlan && input.buildPlan.length > 0
      ? [...input.buildPlan].sort((a, b) => a.sequence - b.sequence)
      : deriveShopBuildPlan({ cadExt: input.cadExt, cutList: cuts });

  doc.setFont("helvetica", "bold");
  doc.setFontSize(14);
  doc.text("Shop Build Plan (staged)", 0.5, y);
  y += 0.25;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  for (const step of buildPlan) {
    if (y > 10) {
      doc.addPage();
      y = 0.5;
    }
    doc.setFont("helvetica", "bold");
    doc.text(
      `${step.sequence}. ${step.title} [${SOURCE_ACCURACY_LABELS[step.sourceAccuracy]}]`,
      0.5,
      y,
    );
    y += 0.18;
    doc.setFont("helvetica", "normal");
    const lines = doc.splitTextToSize(step.detail, 7.5) as string[];
    for (const line of lines) {
      if (y > 10) {
        doc.addPage();
        y = 0.5;
      }
      doc.text(line, 0.6, y);
      y += 0.16;
    }
    y += 0.08;
  }

  y += 0.2;
  if (y > 10) {
    doc.addPage();
    y = 0.5;
  }

  // Render Orthographic Stick Callouts
  doc.setFont("helvetica", "bold");
  doc.setFontSize(14);
  doc.text("Orthographic Stick Callouts", 0.5, y);
  y += 0.25;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);

  if (!input.geometrySnapshot?.components || input.geometrySnapshot.components.length === 0) {
    doc.text("No components found in geometry snapshot.", 0.5, y);
    y += 0.2;
  } else {
    // Header
    doc.text("Name", 0.5, y);
    doc.text("Length (in)", 3.0, y);
    doc.text("Accuracy", 4.5, y);
    y += 0.2;

    const components = [...input.geometrySnapshot.components].sort((a, b) => {
      const name = cmp(a.name, b.name);
      if (name !== 0) return name;
      return (a.lengthIn ?? 0) - (b.lengthIn ?? 0);
    });

    for (const comp of components) {
      if (y > 10) {
        doc.addPage();
        y = 0.5;
      }
      const accuracy =
        comp.sourceAccuracy ??
        mapConfidenceToSourceAccuracy(comp.confidence, input.cadExt);
      doc.text(comp.name, 0.5, y);
      doc.text(typeof comp.lengthIn === "number" ? comp.lengthIn.toFixed(2) : "N/A", 3.0, y);
      doc.text(SOURCE_ACCURACY_LABELS[accuracy], 4.5, y);
      y += 0.2;
    }
  }

  // Output as Uint8Array
  let outStr = doc.output();
  // jsPDF generates a random document ID. We need to normalize it to guarantee exact byte match.
  outStr = outStr.replace(/\/ID \[ <[0-9a-fA-F]{32}> <[0-9a-fA-F]{32}> \]/g, "/ID [ <00000000000000000000000000000000> <00000000000000000000000000000000> ]");

  // Since we only used standard ASCII fonts in this pure renderer, we can safely convert the string to Uint8Array.
  // We use charCodeAt to preserve raw bytes (jsPDF output string is effectively a byte string).
  const result = new Uint8Array(outStr.length);
  for (let i = 0; i < outStr.length; i++) {
    result[i] = outStr.charCodeAt(i) & 0xff;
  }
  return result;
}
