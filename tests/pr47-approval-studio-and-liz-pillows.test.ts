/**
 * PR #47 — Finisher v2.1.1 flute guard, Gate A Fixed_Accent ≤12%,
 * standard pillows confirmation, Stand-In approval hard-block, Liz labels.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  azimuthalSpanDeg,
  isolateRecessedHandlePockets,
  makeFluteRingFixture,
  makeHandlePocketFixture,
} from "@/server/cad/cavityIsolation";
import { evaluateGateA } from "@/server/cad/gateA";
import { evaluateGateB, GATE_B_CONTRACT } from "@/server/cad/gateB";
import {
  countApprovalQueue,
  stageApproveCandidate,
  isStandInBlocked,
  type ApprovalCandidateView,
} from "@/server/cad/approvalStudio";
import { FINISHER_V21_CONTRACT } from "@/server/cad/v2CandidatePaths";
import {
  backfillIncludesStandardPillows,
  confirmStandardPillows,
  detectStandardPillowsIssues,
} from "@/server/sentinel/standardPillows";
import {
  SENTINEL_CHECK_CODES,
  SENTINEL_HARD_BLOCK_CHECK_CODES,
  canAcceptCheckCode,
} from "@/server/sentinel/checkCodes";
import {
  ADDITIONAL_PILLOW_FABRIC_LABEL,
  ADDITIONAL_THROW_PILLOWS_LABEL,
} from "@/server/ecommerce/pillow-fabric-config-pure";
import { portalSubTabsForWorkspace } from "@/server/ecommerce/two-tab-portal";
import { gateCReadyBadge } from "@/server/liz/vision3dQaGate";

describe("PR #47 — azimuthal handle-pocket vs 360° flute isolation", () => {
  it("rejects a full flute ring (Δθ ≈ 360°) → 0% Fixed_Accent_Dark", () => {
    const faces = makeFluteRingFixture(24);
    const span = azimuthalSpanDeg(
      faces.map((f) => ({ x: f.x, z: f.z })),
      0,
      0,
    );
    expect(span).toBeGreaterThanOrEqual(95);
    const result = isolateRecessedHandlePockets(faces);
    expect(result.totalFixedAccentPct).toBe(0);
    expect(result.acceptedFaceIds).toEqual([]);
    expect(
      result.clusters.every(
        (c) => !c.accepted && c.reason?.includes("delta_theta"),
      ),
    ).toBe(true);
  });

  it("accepts a localized grab-handle pocket (Δθ < 75°, mid elevation)", () => {
    const faces = makeHandlePocketFixture();
    const result = isolateRecessedHandlePockets(faces);
    expect(result.acceptedFaceIds.length).toBeGreaterThan(0);
    expect(result.totalFixedAccentPct).toBeGreaterThan(0);
    expect(result.totalFixedAccentPct).toBeLessThanOrEqual(10);
    expect(
      result.clusters.some((c) => c.accepted && c.deltaThetaDeg < 95),
    ).toBe(true);
  });

  it("Gate A fails closed when Fixed_Accent_Dark > 12%", () => {
    const report = evaluateGateA({
      sku: "FIN-TJM-TAB",
      targetLwh: [18, 18, 16],
      measuredLwh: [18, 18, 16],
      minY: 0.02,
      uv: { hasTexcoord0: true, hasTexcoord1: true },
      materials: {
        names: ["Body", "Fixed_Accent_Dark"],
        requireFixedAccentDark: true,
        fixedAccentDarkAreaPct: 37.5,
      },
    });
    expect(report.ok).toBe(false);
    expect(report.errors.some((e) => e.includes("fixed_accent_dark_area"))).toBe(
      true,
    );
  });

  it("Gate A fails closed on blank hero poster (< 15 KB)", () => {
    const report = evaluateGateA({
      sku: "FIN-TJM-TAB",
      targetLwh: [18, 18, 16],
      measuredLwh: [18, 18, 16],
      minY: 0.02,
      uv: { hasTexcoord0: true, hasTexcoord1: true },
      materials: {
        names: ["Body", "Fixed_Accent_Dark"],
        requireFixedAccentDark: true,
        fixedAccentDarkAreaPct: 4.2,
      },
      heroPoster: { bytes: 3476, uniformLuminance: true },
    });
    expect(report.ok).toBe(false);
    expect(report.errors.some((e) => e.includes("hero_poster"))).toBe(true);
  });

  it("locks Finisher v2.1.1 contract constants", () => {
    expect(FINISHER_V21_CONTRACT.version).toBe("2.1.1");
    expect(FINISHER_V21_CONTRACT.poster.clipEnd).toBe(2500);
    expect(FINISHER_V21_CONTRACT.gateA.fixedAccentDarkAreaMaxPct).toBe(12);
    expect(FINISHER_V21_CONTRACT.gateA.heroPosterMinBytes).toBe(15_000);
    expect(FINISHER_V21_CONTRACT.gateA.heroPosterMaxBytes).toBe(120_000);
    expect(FINISHER_V21_CONTRACT.cavityIsolation.maxAzimuthalSpanDeg).toBe(95);
  });
});

describe("PR #47 — Gate B textured KTX2 swatch contract", () => {
  it("requires gpuTexturesLive in (0,12] and fabric+dekton codes", () => {
    const ok = evaluateGateB({
      sku: "FIN-BRV-COF-TAB-28X42",
      webglErrorCount: 0,
      gpuTexturesLive: 6,
      swatchSwapCount: 20,
      texturedSwatchCodes: [...GATE_B_CONTRACT.texturedSwatchCodes],
      contactSheetBytes: 120_000,
      cavityIsolationOk: true,
    });
    expect(ok.ok).toBe(true);

    const bad = evaluateGateB({
      sku: "FIN-OCN-SOF-72X38",
      webglErrorCount: 0,
      gpuTexturesLive: 0,
      swatchSwapCount: 20,
      texturedSwatchCodes: ["PWD-BLK"],
      contactSheetBytes: 120_000,
    });
    expect(bad.ok).toBe(false);
  });
});

describe("PR #47 — standard pillows confirmation (0 Woo writes)", () => {
  const wapfWithPillow = {
    fields: [{ label: "Pillow *", options: [{ label: "Sunbrella" }, { label: "Ultraleather" }] }],
  };

  it("backfills includes_standard_pillows from live WAPF Pillow* presence", () => {
    expect(backfillIncludesStandardPillows(wapfWithPillow)).toBe(true);
    expect(backfillIncludesStandardPillows({ fields: [{ label: "Frame Color" }] })).toBe(
      false,
    );
  });

  it("emits calm confirmation + missing swatch issues (not duplicate_wapf hard block)", () => {
    const issues = detectStandardPillowsIssues({
      includesStandardPillows: true,
      confirmationStatus: "needs_confirmation",
      wapfFieldgroup: wapfWithPillow,
    });
    expect(issues.map((i) => i.checkCode)).toContain(
      "standard_pillows_needs_confirmation",
    );
    expect(issues.map((i) => i.checkCode)).toContain(
      "standard_pillow_missing_color_swatches",
    );
    expect(SENTINEL_CHECK_CODES).toContain("standard_pillows_needs_confirmation");
    expect(SENTINEL_HARD_BLOCK_CHECK_CODES.has("duplicate_wapf_pillow_group")).toBe(
      false,
    );
    expect(canAcceptCheckCode("standard_pillows_needs_confirmation" as never)).toBe(
      true,
    );
  });

  it("confirm Yes/No transitions Hub state only", () => {
    const yes = confirmStandardPillows({
      includes: true,
      count: 2,
      actorEmail: "mia@ccpatio.com",
    });
    expect(yes.confirmationStatus).toBe("confirmed");
    expect(yes.includesStandardPillows).toBe(true);
    expect(yes.standardPillowsCount).toBe(2);

    const no = confirmStandardPillows({
      includes: false,
      actorEmail: "mia@ccpatio.com",
    });
    expect(no.includesStandardPillows).toBe(false);
    expect(no.standardPillowsCount).toBeNull();
  });

  it("0089 migration is additive + expands approved_staged", () => {
    const sql = readFileSync(
      join(
        process.cwd(),
        "src/server/db/migrations/0089_pr47_standard_pillows_and_approval.sql",
      ),
      "utf8",
    );
    expect(sql).toMatch(/includes_standard_pillows/);
    expect(sql).toMatch(/approved_staged/);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS/);
    expect(sql).not.toMatch(/DROP COLUMN/i);
  });

  it("Hub addon label copy uses Additional Throw / Pillow Fabric", () => {
    expect(ADDITIONAL_THROW_PILLOWS_LABEL).toBe("Additional Throw Pillows");
    expect(ADDITIONAL_PILLOW_FABRIC_LABEL).toBe("Additional Pillow Fabric");
    const addons = readFileSync(
      join(process.cwd(), "src/server/ecommerce/storefront-addons.ts"),
      "utf8",
    );
    expect(addons).toMatch(/Additional Throw Pillow/);
  });
});

describe("PR #47 — Stand-In approval hard-block + Approval Studio", () => {
  it("blocks Approve on Stand-In / > ±1.5 in delta with 0 Woo writes", () => {
    expect(
      isStandInBlocked({
        isStandIn: true,
        catalogLwh: [79, 58, 14],
        measuredLwh: [107, 58, 14],
      }),
    ).toBe(true);

    const blocked = stageApproveCandidate({
      hasCandidate: true,
      isStandIn: true,
      catalogLwh: [79, 58, 14],
      measuredLwh: [107, 58, 14],
      gateAOk: true,
      productUrl: "https://www.ccpatio.com/product/x/",
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.reason).toBe("stand_in_mesh_blocked");
      expect(blocked.wooWrites).toBe(0);
    }

    const ok = stageApproveCandidate({
      hasCandidate: true,
      isStandIn: false,
      catalogLwh: [18, 18, 16],
      measuredLwh: [18.1, 17.9, 16],
      gateAOk: true,
      productUrl: "https://www.ccpatio.com/product/ripple/",
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.status).toBe("approved_staged");
      expect(ok.wooWrites).toBe(0);
      expect(ok.previewQrUrl).toMatch(/cc3d_preview=v2/);
    }
  });

  it("queue counters + Approval Studio sub-tab exist", () => {
    const candidates: ApprovalCandidateView[] = [
      {
        sku: "A",
        familyName: "A",
        status: "candidate_ready",
        isStandIn: false,
        catalogLwh: [1, 1, 1],
        measuredLwh: [1, 1, 1],
        deltaIn: [0, 0, 0],
        gateAOk: true,
        gateBOk: true,
        gateCStatus: "ready_no_key",
        beforeObjUrl: null,
        afterGlbUrl: "https://x/a.glb",
        posterUrl: null,
        contactSheetUrl: null,
        previewQrUrl: null,
      },
      {
        sku: "B",
        familyName: "B",
        status: "none",
        isStandIn: true,
        catalogLwh: [1, 1, 1],
        measuredLwh: [30, 1, 1],
        deltaIn: [29, 0, 0],
        gateAOk: false,
        gateBOk: null,
        gateCStatus: null,
        beforeObjUrl: null,
        afterGlbUrl: null,
        posterUrl: null,
        contactSheetUrl: null,
        previewQrUrl: null,
      },
    ];
    const counts = countApprovalQueue(candidates);
    expect(counts.candidatesReady).toBe(1);
    expect(counts.standInBlocked).toBe(1);
    const tabs = portalSubTabsForWorkspace("studio3d");
    expect(tabs.some((t) => t.id === "approval_studio")).toBe(true);
  });
});

describe("PR #47 — Liz UI branding (no Storefront Sentinel user labels)", () => {
  it("center card + needs review copy say Liz", () => {
    const card = readFileSync(
      join(
        process.cwd(),
        "src/app/embed/admin/master-catalog/ecommerce/SentinelCenterCard.tsx",
      ),
      "utf8",
    );
    const inbox = readFileSync(
      join(
        process.cwd(),
        "src/app/embed/admin/master-catalog/ecommerce/SentinelNeedsReviewInbox.tsx",
      ),
      "utf8",
    );
    expect(card).toMatch(/Verified by Liz/);
    expect(card).toMatch(/Have Liz Re-Check/);
    expect(inbox).toMatch(/Needs Review · Liz/);
    expect(inbox).toMatch(/Have Liz Scan All 41/);
    expect(inbox).not.toMatch(/Storefront Sentinel/);
  });

  it("Gate C badge is non-blocking without API key", () => {
    const prev = process.env.LIZ_GOOGLE_API_KEY;
    const prev2 = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    delete process.env.LIZ_GOOGLE_API_KEY;
    delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    const badge = gateCReadyBadge();
    expect(badge.ready).toBe(false);
    expect(badge.badge).toMatch(/Ready once the vision model key is added/);
    if (prev) process.env.LIZ_GOOGLE_API_KEY = prev;
    if (prev2) process.env.GOOGLE_GENERATIVE_AI_API_KEY = prev2;
  });
});
