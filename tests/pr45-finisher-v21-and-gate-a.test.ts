/**
 * PR #45 — Finisher v2.1 contracts + Gate A fail-closed Stand-In block.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  evaluateGateA,
  standInGateAFixture,
  assertGateADimensions,
} from "@/server/cad/gateA";
import {
  assertV2CandidateStoragePath,
  buildV2CandidateObjectPath,
  rankCadSourceCandidates,
  V2_CANDIDATES_PREFIX,
  LIVE_CAD_WRITE_DENY_PREFIXES,
} from "@/server/cad/v2CandidatePaths";
import {
  HUB3D_V21_QA_CONTRACT,
  preferRawCadSource,
  buildCanonicalMaterialsArg,
  assertQaContract,
  type Hub3dFinisherQa,
} from "@/server/cad/hub3dFinisher";

describe("PR #45 — v2 candidate path hygiene (zero live overwrites)", () => {
  it("allows only v2-candidates/ write roots", () => {
    const p = buildV2CandidateObjectPath("FIN-TJM-TAB", "abcdef12", "glb");
    expect(p).toBe("v2-candidates/FIN-TJM-TAB/FIN-TJM-TAB.abcdef12.glb");
    expect(assertV2CandidateStoragePath(p)).toBe(p);
    expect(V2_CANDIDATES_PREFIX).toBe("v2-candidates/");
  });

  it("refuses finished/ harvested/ live overwrite paths", () => {
    for (const deny of LIVE_CAD_WRITE_DENY_PREFIXES) {
      expect(() => assertV2CandidateStoragePath(`${deny}FIN-TJM-TAB/x.glb`)).toThrow(
        /Refuse|Refusing/,
      );
    }
    expect(() =>
      assertV2CandidateStoragePath("finished/FIN-TJM-TAB/FIN-TJM-TAB.obj"),
    ).toThrow();
  });

  it("ranks raw harvested multi-material sources above single-slot finished .obj", () => {
    const candidates = [
      {
        url: "https://x/cad-models/finished/FIN-TJM-TAB/FIN-TJM-TAB.obj",
        kind: "obj",
      },
      {
        url: "https://x/cad-models/harvested/FIN-OCN-SOF-96X38/source/19-OCEAN-sofa-72-1.obj",
        kind: "obj",
      },
      {
        url: "https://x/cad-models/harvested/FIN-OCN-SOF-96X38/model.glb",
        kind: "glb",
      },
      {
        url: "https://x/cad-models/raw/FIN-TJM-TAB/model.dae",
        kind: "dae",
      },
    ];
    const ranked = rankCadSourceCandidates(candidates);
    expect(ranked[0]?.kind).toBe("dae");
    expect(ranked[1]?.score).toBeGreaterThan(ranked[ranked.length - 1]!.score);
    const best = preferRawCadSource(candidates);
    expect(best?.kind).toBe("dae");
  });
});

describe("PR #45 — Finisher v2.1 contract constants", () => {
  it("locks OptiX/OIDN bake + gltfpack -vt 16 + cushion micro-tailoring numbers", () => {
    expect(HUB3D_V21_QA_CONTRACT.version).toMatch(/^2\.1/);
    expect(HUB3D_V21_QA_CONTRACT.samples).toBe(32);
    expect(HUB3D_V21_QA_CONTRACT.tileSize).toBe(1024);
    expect(HUB3D_V21_QA_CONTRACT.cushionCrownIn).toBe(0.28);
    expect(HUB3D_V21_QA_CONTRACT.weltWidthIn).toBe(0.16);
    expect(HUB3D_V21_QA_CONTRACT.weldBevelShaderMm).toBe(3.5);
    expect(HUB3D_V21_QA_CONTRACT.gltfpackArgs).toContain("-vt");
    expect(HUB3D_V21_QA_CONTRACT.gltfpackArgs).toContain("16");
    expect(HUB3D_V21_QA_CONTRACT.sharpEdgeDeg.Body).toBe(30);
    expect(HUB3D_V21_QA_CONTRACT.sharpEdgeDeg.Cushion).toBe(58);
    expect(HUB3D_V21_QA_CONTRACT.fixedAccentDarkHex).toBe("#18181A");
    expect(buildCanonicalMaterialsArg({ Body: "Color_008" })).toBe(
      "Body=Color_008",
    );
  });

  it("assertQaContract accepts v2.1 floor epsilon 0.15", () => {
    const ok: Hub3dFinisherQa = {
      ok: true,
      finisher_version: "2.1",
      stage4: {
        final_up: "Y-up",
        bbox_min: [0, 0.12, 0],
        bbox_size: [18, 16, 18],
        usemtl: ["Body", "Fixed_Accent_Dark"],
      },
    };
    expect(() => assertQaContract(ok)).not.toThrow();
  });
});

describe("PR #45 — Gate A fail-closed Stand-In block (~28 in mismatch)", () => {
  it("deterministically FAILS CLOSED on Bravada Double Chaise stand-in fixture", () => {
    const fixturePath = join(
      process.cwd(),
      "tests/fixtures/pr45-standin-gate-a.json",
    );
    const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as {
      targetLwh: [number, number, number];
      measuredLwh: [number, number, number];
      deltaL_in: number;
    };
    expect(fixture.deltaL_in).toBe(28);

    const report = evaluateGateA(standInGateAFixture());
    expect(report.ok).toBe(false);
    expect(report.errors.some((e) => e.startsWith("bbox_L:"))).toBe(true);
    const dimErrors = assertGateADimensions(standInGateAFixture());
    expect(dimErrors.length).toBeGreaterThan(0);
    expect(dimErrors[0]).toMatch(/delta=28/);
  });

  it("passes a dimension-locked canary within ±1.5 in", () => {
    const report = evaluateGateA({
      sku: "FIN-TJM-TAB",
      targetLwh: [18, 18, 16],
      measuredLwh: [18.2, 17.9, 16.1],
      minY: 0.02,
      uv: { hasTexcoord0: true, hasTexcoord1: true },
      materials: {
        names: ["Body", "Fixed_Accent_Dark"],
        requireFixedAccentDark: true,
        fixedAccentDarkAreaPct: 4.2,
      },
    });
    expect(report.ok).toBe(true);
    expect(report.errors).toEqual([]);
  });
});

describe("PR #45 — schema migration SQL is additive + idempotent", () => {
  it("0088 adds viewer_3d_engine + v2_candidate_* columns with IF NOT EXISTS", () => {
    const sql = readFileSync(
      join(
        process.cwd(),
        "src/server/db/migrations/0088_v2_candidate_tracking_columns.sql",
      ),
      "utf8",
    );
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS viewer_3d_engine/);
    expect(sql).toMatch(/v2_candidate_glb_url/);
    expect(sql).toMatch(/v2_candidate_ao_ktx2_url/);
    expect(sql).toMatch(/v2_candidate_poster_webp_url/);
    expect(sql).toMatch(/v2_gate_a_report_json/);
    expect(sql).not.toMatch(/DROP COLUMN/i);
    expect(sql).not.toMatch(/drizzle-kit push/i);
  });
});
