import { describe, expect, it } from "vitest";
import { snapSection, STOCK_SNAP_TOL_IN } from "@/lib/obj-cutlist/profile-crosswalk";
import {
  buildBoxTriangles,
  classifyExtrusion,
  classifyPart,
  evaluateCadDimensionGate,
  measureByFaceNormals,
  parseDaeWeldmentFromXml,
  transformPointRowMajor,
  type InstanceHit,
} from "@/lib/sketchup-cutlist";

type V3 = [number, number, number];

function daeWrap(body: string, unitMeter = "0.0254", up = "Z_UP"): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
  <asset>
    <unit name="inch" meter="${unitMeter}"/>
    <up_axis>${up}</up_axis>
  </asset>
  ${body}
</COLLADA>`;
}

function boxGeometryXml(id: string, min: V3, max: V3): string {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const positions = [
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ].join(" ");
  // 12 triangles, VERTEX only (offset 0)
  const p = [
    0, 1, 2, 0, 2, 3,
    4, 6, 5, 4, 7, 6,
    0, 4, 5, 0, 5, 1,
    1, 5, 6, 1, 6, 2,
    2, 6, 7, 2, 7, 3,
    3, 7, 4, 3, 4, 0,
  ].join(" ");
  return `
  <geometry id="${id}">
    <mesh>
      <source id="${id}-pos">
        <float_array id="${id}-pos-array" count="24">${positions}</float_array>
        <technique_common>
          <accessor source="#${id}-pos-array" count="8" stride="3">
            <param name="X" type="float"/>
            <param name="Y" type="float"/>
            <param name="Z" type="float"/>
          </accessor>
        </technique_common>
      </source>
      <vertices id="${id}-vtx">
        <input semantic="POSITION" source="#${id}-pos"/>
      </vertices>
      <triangles count="12">
        <input semantic="VERTEX" source="#${id}-vtx" offset="0"/>
        <p>${p}</p>
      </triangles>
    </mesh>
  </geometry>`;
}

/** Row-major translate matrix with tx at index 3. */
function translateMatrix(tx: number, ty: number, tz: number): string {
  return `1 0 0 ${tx} 0 1 0 ${ty} 0 0 1 ${tz} 0 0 0 1`;
}

describe("COLLADA row-major matrix math", () => {
  it("reads translation from m[3], m[7], m[11] (not m[12..14])", () => {
    const m = [
      1, 0, 0, 70,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ] as const;
    const p = transformPointRowMajor([...m], [0, 0, 0]);
    expect(p[0]).toBeCloseTo(70, 6);
    expect(p[1]).toBeCloseTo(0, 6);
    expect(p[2]).toBeCloseTo(0, 6);
  });

  it("translated instances: two legs 70in apart → span ~72, not local 2in", () => {
    const xml = daeWrap(`
      <library_geometries>
        ${boxGeometryXml("leg", [0, 0, 0], [2, 2, 30])}
      </library_geometries>
      <library_visual_scenes>
        <visual_scene id="scene">
          <node id="legA" name="LEG_A">
            <matrix>${translateMatrix(0, 0, 0)}</matrix>
            <instance_geometry url="#leg"/>
          </node>
          <node id="legB" name="LEG_B">
            <matrix>${translateMatrix(70, 0, 0)}</matrix>
            <instance_geometry url="#leg"/>
          </node>
        </visual_scene>
      </library_visual_scenes>
    `);
    const result = parseDaeWeldmentFromXml(xml, "FIN-TEST-LEG-72X30.dae");
    expect(result.walker.overall.lengthIn).toBeCloseTo(72, 0);
    expect(result.walker.overall.lengthIn).not.toBeCloseTo(2, 0);
    expect(result.hits).toHaveLength(2);
    expect(result.hits.every((h) => h.longPointIn != null && h.longPointIn >= 29)).toBe(true);
  });

  it("honors library_nodes / instance_node", () => {
    const xml = daeWrap(`
      <library_geometries>
        ${boxGeometryXml("rail", [0, 0, 0], [1.5, 0.75, 40])}
      </library_geometries>
      <library_nodes>
        <node id="shared_rail" name="SHARED_RAIL">
          <instance_geometry url="#rail"/>
        </node>
      </library_nodes>
      <library_visual_scenes>
        <visual_scene id="scene">
          <node id="inst1" name="RAIL_1">
            <matrix>${translateMatrix(0, 0, 0)}</matrix>
            <instance_node url="#shared_rail"/>
          </node>
          <node id="inst2" name="RAIL_2">
            <matrix>${translateMatrix(0, 20, 0)}</matrix>
            <instance_node url="#shared_rail"/>
          </node>
        </visual_scene>
      </library_visual_scenes>
    `);
    const result = parseDaeWeldmentFromXml(xml, "library-nodes.dae");
    expect(result.hits.length).toBeGreaterThanOrEqual(2);
    expect(result.walker.overall.depthIn).toBeGreaterThan(19);
  });
});

describe("face-normal measurement & stock snap", () => {
  it("measures a 45° rotated rail long/short point independent of world rotation", () => {
    const { positions, triangles } = buildBoxTriangles([0, 0, 0], [40, 1.5, 0.75]);
    const angle = Math.PI / 4;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const rotated: V3[] = positions.map(([x, y, z]) => [
      x * cos - y * sin,
      x * sin + y * cos,
      z,
    ]);
    const measured = measureByFaceNormals(rotated, triangles, false);
    expect(measured).not.toBeNull();
    expect(measured!.longPointIn).toBeCloseTo(40, 0);
    expect(Math.max(measured!.sectionMajorIn, measured!.sectionMinorIn)).toBeCloseTo(1.5, 1);
    expect(Math.min(measured!.sectionMajorIn, measured!.sectionMinorIn)).toBeCloseTo(0.75, 1);
  });

  it("snaps 0.75 and 0.125 stock instead of roundHalf → 1.0 / 0", () => {
    expect(STOCK_SNAP_TOL_IN).toBeCloseTo(1 / 32, 8);
    const tube = snapSection(1.5, 0.75);
    expect(tube.profileCode).toBe("RT1.5x0.75-16");
    expect(tube.flag).toBeNull();

    const flat = snapSection(1.5, 0.125);
    expect(flat.profileCode).toBe("FB1.5x0.125");
    expect(flat.flag).toBeNull();

    // roundHalf would have destroyed these
    expect(Math.round(0.75 * 2) / 2).toBe(1);
    expect(Math.round(0.125 * 2) / 2).toBe(0);

    const c = classifyExtrusion([1.5, 0.75, 36]);
    expect(c?.shortAxes).toEqual([1.5, 0.75]);
    expect(c?.profile).toBe("1.5x0.75");
  });

  it("classifies waterfall shell as plate — not an exact_cad cut stick", () => {
    const { positions, triangles } = buildBoxTriangles([0, 0, 0], [96, 28, 1]);
    const measured = measureByFaceNormals(positions, triangles, false);
    const cls = classifyPart({
      nodeName: "WATERFALL_SHELL",
      measured,
      localSize: [96, 28, 1],
    });
    expect(cls.partClass).toBe("plate");
    expect(cls.reason).toMatch(/plate|shell/i);

    const xml = daeWrap(`
      <library_geometries>
        ${boxGeometryXml("shell", [0, 0, 0], [96, 28, 1])}
        ${boxGeometryXml("leg", [0, 0, 0], [2, 2, 30])}
      </library_geometries>
      <library_visual_scenes>
        <visual_scene id="scene">
          <node id="shell" name="WATERFALL_SHELL">
            <instance_geometry url="#shell"/>
          </node>
          <node id="leg" name="LEG">
            <matrix>${translateMatrix(0, 0, 0)}</matrix>
            <instance_geometry url="#leg"/>
          </node>
        </visual_scene>
      </library_visual_scenes>
    `);
    const result = parseDaeWeldmentFromXml(xml, "FIN-WFT-DIN-TAB-96X28.dae");
    const shellHit = result.hits.find((h) => /shell/i.test(h.nodeName));
    expect(shellHit?.partClass).toBe("plate");
    expect(result.rollup.every((r) => r.length < 90)).toBe(true);
    expect(result.reviewQueue.some((r) => r.partClass === "plate")).toBe(true);
  });
});

describe("extractCadDimensions gating", () => {
  function hit(partial: Partial<InstanceHit>): InstanceHit {
    return {
      nodeName: "n",
      nodeId: "n",
      geometryId: "g",
      localSize: [2, 2, 30],
      scaledSize: [2, 2, 30],
      scale: [1, 1, 1],
      path: ["n"],
      mirrored: false,
      nonUniformScale: false,
      partClass: "stick",
      classReason: "one_near_zero_eigen_stick",
      longPointIn: 30,
      shortPointIn: 30,
      miterDegA: 90,
      miterDegB: 90,
      sectionMajorIn: 2,
      sectionMinorIn: 2,
      stockSnap: null,
      provenance: "exact_cad",
      faceCount: 12,
      ...partial,
    };
  }

  it("allows write when envelope matches filename tokens", () => {
    const gate = evaluateCadDimensionGate({
      overall: { lengthIn: 72, depthIn: 28, heightIn: 30 },
      sourceLabel: "uploads/FIN-WFT-DIN-TAB-72X28.dae",
      hits: [hit({})],
    });
    expect(gate.allowed).toBe(true);
    expect(gate.envelopeMatch).toBe(true);
  });

  it("blocks mirrored / non-uniform / envelope mismatch and surfaces W/D swap", () => {
    const mirrored = evaluateCadDimensionGate({
      overall: { lengthIn: 72, depthIn: 28, heightIn: 30 },
      sourceLabel: "FIN-WFT-DIN-TAB-72X28.dae",
      hits: [hit({ mirrored: true, provenance: "needs_review" })],
    });
    expect(mirrored.allowed).toBe(false);
    expect(mirrored.mirrored).toBe(true);

    const nonUniform = evaluateCadDimensionGate({
      overall: { lengthIn: 72, depthIn: 28, heightIn: 30 },
      sourceLabel: "FIN-WFT-DIN-TAB-72X28.dae",
      hits: [hit({ nonUniformScale: true, provenance: "needs_review" })],
    });
    expect(nonUniform.allowed).toBe(false);
    expect(nonUniform.nonUniformScale).toBe(true);

    const swap = evaluateCadDimensionGate({
      overall: { lengthIn: 28, depthIn: 72, heightIn: 30 },
      sourceLabel: "FIN-WFT-DIN-TAB-72X28.dae",
      hits: [hit({})],
    });
    expect(swap.allowed).toBe(false);
    expect(swap.widthDepthSwap).toBe(true);
    expect(swap.reviewFlags).toContain("width_depth_swap");

    const mismatch = evaluateCadDimensionGate({
      overall: { lengthIn: 60, depthIn: 20, heightIn: 30 },
      sourceLabel: "FIN-WFT-DIN-TAB-72X28.dae",
      hits: [hit({})],
    });
    expect(mismatch.allowed).toBe(false);
    expect(mismatch.reviewFlags).toContain("envelope_mismatch");
  });

  it("parseDaeWeldmentFromXml attaches dimensionGate on matching fixture", () => {
    const xml = daeWrap(`
      <library_geometries>
        ${boxGeometryXml("body", [0, 0, 0], [72, 28, 30])}
      </library_geometries>
      <library_visual_scenes>
        <visual_scene id="scene">
          <node id="body" name="BODY">
            <instance_geometry url="#body"/>
          </node>
        </visual_scene>
      </library_visual_scenes>
    `);
    const parsed = parseDaeWeldmentFromXml(xml, "FIN-WFT-DIN-TAB-72X28.dae");
    expect(parsed.dimensionGate.envelopeMatch).toBe(true);
    expect(parsed.dimensionGate.allowed).toBe(true);
  });
});
