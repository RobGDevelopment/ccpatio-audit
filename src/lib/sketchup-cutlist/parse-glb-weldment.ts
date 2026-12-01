import { NodeIO, type mat4, type vec3 } from "@gltf-transform/core";
import { evaluateComponentHygiene, isStructuralNode, type ProfileType } from "./component-hygiene";
import { calculatePowder, calculateWeight, calculateJoinery, calculateArgon, calculateSand, calculateFreight } from "./derived-heuristics";
import { measureInchPrism } from "@/lib/obj-cutlist/parse-obj-weldment";
import {
  mapConfidenceToSourceAccuracy,
  type SourceAccuracy,
} from "@/lib/intake/glb-mesh-inspect";

export type GlbCutListLine = {
  role: string;
  profile: string;
  lengthIn: number;
  endA: "45" | "90";
  endB: "45" | "90";
  qtyEa: number;
  lengthConvention: string;
  sourceName: string;
  confidence: string;
  sourceAccuracy: SourceAccuracy;
};

export type GlbShopBuildPlanStep = {
  sequence: number;
  title: string;
  detail: string;
  sourceAccuracy: SourceAccuracy;
};

export function extractGlbCutList(
  components: Array<{
    name: string;
    role?: string;
    profile?: string;
    lengthIn?: number;
    endA?: string | null;
    endB?: string | null;
    lengthConvention?: string;
    confidence?: string;
    sourceAccuracy?: SourceAccuracy;
  }>,
): GlbCutListLine[] {
  const lines: GlbCutListLine[] = [];
  for (const comp of components) {
    if (!comp.profile || comp.lengthIn == null) continue;
    const confidence = comp.confidence ?? "inferred";
    const sourceAccuracy =
      comp.sourceAccuracy ?? mapConfidenceToSourceAccuracy(confidence, "glb");
    lines.push({
      role: comp.role ?? "FRM",
      profile: comp.profile,
      lengthIn: comp.lengthIn,
      endA: comp.endA === "45" ? "45" : "90",
      endB: comp.endB === "45" ? "45" : "90",
      qtyEa: 1,
      lengthConvention: comp.lengthConvention ?? "square",
      sourceName: comp.name,
      confidence,
      sourceAccuracy,
    });
  }
  return lines;
}

export function extractGlbShopBuildPlan(cutList: GlbCutListLine[]): GlbShopBuildPlanStep[] {
  const exact = cutList.filter((c) => c.sourceAccuracy === "exact_cad").length;
  const estimate = cutList.filter((c) => c.sourceAccuracy === "glb_mesh_estimate").length;
  const dominant: SourceAccuracy =
    exact > 0 && estimate === 0 ? "exact_cad" : "glb_mesh_estimate";
  return [
    {
      sequence: 10,
      title: "Verify source accuracy",
      detail: `${exact} exact CAD length(s), ${estimate} GLB mesh estimate(s). Do not treat estimates as verified factory lengths.`,
      sourceAccuracy: dominant,
    },
    {
      sequence: 20,
      title: "Cut schedule",
      detail: `Cut ${cutList.length} member(s) per tagged lengths/profiles; prefer paired DAE when estimates dominate.`,
      sourceAccuracy: dominant,
    },
    {
      sequence: 30,
      title: "Weld / assemble",
      detail: "Follow role order (LEG → FRM → ARM → SEAT/BACK). Ends from hygiene tokens when present.",
      sourceAccuracy: dominant,
    },
    {
      sequence: 40,
      title: "Stage for factory review",
      detail: "Output stays in airlock / cut-card staging — no silent Katana MRP or Woo publish.",
      sourceAccuracy: dominant,
    },
  ];
}

function transformPoint(matrix: mat4, point: vec3): vec3 {
  const [x, y, z] = point;
  const w = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
  const rw = w === 0 ? 1 : 1 / w;
  return [
    (matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12]) * rw,
    (matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13]) * rw,
    (matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14]) * rw,
  ];
}

const METER_TO_INCH = 39.37007874;

export async function parseGlbWeldment(glbBuffer: Uint8Array) {
  const io = new NodeIO();
  const document = await io.readBinary(glbBuffer);
  const root = document.getRoot();

  const components: any[] = [];
  const failures: Array<{ name: string; reason: string }> = [];
  const flags: Array<{ name: string; kind: "fused_mesh" | "non_prism"; reason: string }> = [];

  let globalUnion: { min: [number, number, number]; max: [number, number, number] } = {
    min: [Infinity, Infinity, Infinity],
    max: [-Infinity, -Infinity, -Infinity],
  };
  let cushionUnion: { min: [number, number, number]; max: [number, number, number] } = {
    min: [Infinity, Infinity, Infinity],
    max: [-Infinity, -Infinity, -Infinity],
  };

  for (const node of root.listNodes()) {
    const name = node.getName() || "Unnamed";
    const isStructural = isStructuralNode(name);
    const isCushion = name.toUpperCase().includes("CUSH");

    const mesh = node.getMesh();
    if (!mesh) continue;

    const worldMatrix = node.getWorldMatrix();
    let min: vec3 = [Infinity, Infinity, Infinity];
    let max: vec3 = [-Infinity, -Infinity, -Infinity];
    let meshMin: [number, number, number] = [Infinity, Infinity, Infinity];
    let meshMax: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    const inchVerts: Array<[number, number, number]> = [];
    const inchFaces: number[][] = [];

    for (const prim of mesh.listPrimitives()) {
      const position = prim.getAttribute("POSITION");
      if (!position) continue;
      const base = inchVerts.length;
      for (let i = 0; i < position.getCount(); i++) {
        const localPos = position.getElement(i, [0, 0, 0]) as vec3;
        const worldPos = transformPoint(worldMatrix, localPos);
        
        // Convert to inches
        const xIn = worldPos[0] * METER_TO_INCH;
        const yIn = worldPos[1] * METER_TO_INCH;
        const zIn = worldPos[2] * METER_TO_INCH;
        inchVerts.push([xIn, yIn, zIn]);

        if (xIn < min[0]) min[0] = xIn;
        if (yIn < min[1]) min[1] = yIn;
        if (zIn < min[2]) min[2] = zIn;
        if (xIn > max[0]) max[0] = xIn;
        if (yIn > max[1]) max[1] = yIn;
        if (zIn > max[2]) max[2] = zIn;

        if (xIn < meshMin[0]) meshMin[0] = xIn;
        if (yIn < meshMin[1]) meshMin[1] = yIn;
        if (zIn < meshMin[2]) meshMin[2] = zIn;
        if (xIn > meshMax[0]) meshMax[0] = xIn;
        if (yIn > meshMax[1]) meshMax[1] = yIn;
        if (zIn > meshMax[2]) meshMax[2] = zIn;
      }

      const indices = prim.getIndices();
      if (indices && indices.getCount() >= 3) {
        for (let i = 0; i + 2 < indices.getCount(); i += 3) {
          inchFaces.push([
            base + indices.getScalar(i),
            base + indices.getScalar(i + 1),
            base + indices.getScalar(i + 2),
          ]);
        }
      } else {
        for (let i = 0; i + 2 < position.getCount(); i += 3) {
          inchFaces.push([base + i, base + i + 1, base + i + 2]);
        }
      }
    }

    if (meshMin[0] === Infinity) continue;

    // Expand global union
    if (meshMin[0] < globalUnion.min[0]) globalUnion.min[0] = meshMin[0];
    if (meshMin[1] < globalUnion.min[1]) globalUnion.min[1] = meshMin[1];
    if (meshMin[2] < globalUnion.min[2]) globalUnion.min[2] = meshMin[2];
    if (meshMax[0] > globalUnion.max[0]) globalUnion.max[0] = meshMax[0];
    if (meshMax[1] > globalUnion.max[1]) globalUnion.max[1] = meshMax[1];
    if (meshMax[2] > globalUnion.max[2]) globalUnion.max[2] = meshMax[2];

    if (isCushion) {
      if (meshMin[0] < cushionUnion.min[0]) cushionUnion.min[0] = meshMin[0];
      if (meshMin[1] < cushionUnion.min[1]) cushionUnion.min[1] = meshMin[1];
      if (meshMin[2] < cushionUnion.min[2]) cushionUnion.min[2] = meshMin[2];
      if (meshMax[0] > cushionUnion.max[0]) cushionUnion.max[0] = meshMax[0];
      if (meshMax[1] > cushionUnion.max[1]) cushionUnion.max[1] = meshMax[1];
      if (meshMax[2] > cushionUnion.max[2]) cushionUnion.max[2] = meshMax[2];
    }

    if (!isStructural) {
      if (!isCushion) {
        const measured = measureInchPrism(inchVerts, inchFaces);
        if (measured.kind === "stick") {
          const confidence = "inferred" as const;
          components.push({
            name,
            role: "FRM",
            material: "ALUM",
            profile: measured.profile as ProfileType,
            lengthIn: measured.lengthIn,
            statedLengthIn: null,
            lengthSource: "edge",
            confidence,
            sourceAccuracy: mapConfidenceToSourceAccuracy(confidence, "glb"),
            aabb: { min: meshMin, max: meshMax },
            endA: measured.endA === 45 ? "45" : "90",
            endB: measured.endB === 45 ? "45" : "90",
            lengthConvention: measured.lengthConvention,
            droppedMiterFacesIn: measured.droppedMiterFacesIn,
          });
        } else if (measured.kind === "fused_mesh" || measured.kind === "non_prism") {
          flags.push({ name, kind: measured.kind, reason: measured.reason });
        }
      }
      continue;
    }

    const dx = max[0] - min[0];
    const dy = max[1] - min[1];
    const dz = max[2] - min[2];
    const aabbLongAxisIn = Math.max(dx, dy, dz);

    const hygieneResult = evaluateComponentHygiene(name, aabbLongAxisIn);

    if (!hygieneResult.isValid) {
      failures.push({ name, reason: hygieneResult.reason || "Invalid component" });
    }

    components.push({
      name,
      role: hygieneResult.role,
      material: hygieneResult.material,
      profile: hygieneResult.profile,
      lengthIn: hygieneResult.lengthIn,
      statedLengthIn: hygieneResult.statedLengthIn,
      lengthSource: hygieneResult.lengthSource,
      confidence: hygieneResult.confidence,
      sourceAccuracy: mapConfidenceToSourceAccuracy(hygieneResult.confidence, "glb"),
      aabb: { min, max },
      endA: hygieneResult.endA,
      endB: hygieneResult.endB,
      lengthConvention: hygieneResult.lengthConvention,
    });
  }

  const hasFailures = failures.length > 0;
  const noStructural = components.length === 0;
  const disposition: "hygiene" | "fused_mesh" | "non_prism" =
    !hasFailures && flags.some((flag) => flag.kind === "fused_mesh")
      ? "fused_mesh"
      : !hasFailures && flags.some((flag) => flag.kind === "non_prism")
        ? "non_prism"
        : "hygiene";
  
  if (hasFailures || noStructural || flags.length > 0) {
    const flagFailures = flags.map((flag) => ({ name: flag.name, reason: flag.reason }));
    const cutList = extractGlbCutList(components);
    return {
      unit: "inch",
      hygiene: "fail",
      disposition,
      failures:
        !hasFailures && flagFailures.length > 0
          ? flagFailures
          : noStructural && !hasFailures
            ? [{ name: "File", reason: "Zero structural nodes" }]
            : failures,
      flags,
      components,
      cutList,
      buildPlan: extractGlbShopBuildPlan(cutList),
      derived: null
    };
  }

  const derivedComps = components.map(c => ({
    ...c,
    profile: c.profile as ProfileType,
  }));

  const powder = calculatePowder(derivedComps.filter(c => c.material === "ALUM" || c.material === "STL"));
  const weight = calculateWeight(derivedComps);
  const joinery = calculateJoinery(derivedComps);
  
  const argon = calculateArgon(joinery.jointCount);
  const sand = calculateSand(derivedComps);
  const freight = calculateFreight(globalUnion, weight.aluminumLbs);

  const cutList = extractGlbCutList(components);
  return {
    unit: "inch",
    hygiene: "pass",
    disposition: "hygiene",
    failures: [],
    flags,
    components,
    cutList,
    buildPlan: extractGlbShopBuildPlan(cutList),
    globalAabb: globalUnion,
    cushionAabb: cushionUnion.min[0] !== Infinity ? cushionUnion : null,
    derived: {
      powder,
      weight,
      joinery,
      argon,
      sand,
      freight,
    }
  };
}
