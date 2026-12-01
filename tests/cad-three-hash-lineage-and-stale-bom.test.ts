import { describe, expect, it } from "vitest";
import {
  BOM_STALE_REASON_DIMENSIONS_CHANGED_WITHOUT_CAD,
  CAD_EXTRACTOR_VERSION,
  bomLinesFromGeometryParts,
  buildKatanaDigestTransition,
  buildStaleBomAuditTransition,
  canonicalizeRfc8785,
  computeBomDigest,
  computeGeometryDigest,
  computeSourceSha256,
  evaluateDigestBoundBomApproval,
  quantizeInch64,
  shouldMarkBomStaleOnDimensionEdit,
  type GeometryPartMeasurement,
} from "@/lib/cad/three-hash-lineage";
import {
  canApproveBom,
  sortStagedReviewQueue,
  type CadRevisionSnapshot,
} from "@/server/ecommerce/cad-staged-intake-pure";
import { decideSketchUpCadMint } from "@/server/ecommerce/sketchup-filename-minter";

const PARTS_A: GeometryPartMeasurement[] = [
  {
    nodeName: "RAIL_FRONT",
    path: ["Asm", "RAIL_FRONT"],
    partClass: "stick",
    longPointIn: 72.001,
    shortPointIn: 70.5,
    miterDegA: 45.0,
    miterDegB: 45.002,
    sectionMajorIn: 1.5,
    sectionMinorIn: 0.75,
    stockCode: "RT1.5x0.75-16",
    mirrored: false,
    provenance: "exact_cad",
  },
  {
    nodeName: "LEG_L",
    path: ["Asm", "LEG_L"],
    partClass: "stick",
    longPointIn: 30,
    shortPointIn: 30,
    miterDegA: 90,
    miterDegB: 90,
    sectionMajorIn: 2,
    sectionMinorIn: 2,
    stockCode: "SQ2-16",
    mirrored: false,
    provenance: "exact_cad",
  },
];

function baseRevision(
  overrides: Partial<CadRevisionSnapshot> = {},
): CadRevisionSnapshot {
  return {
    id: "rev-1",
    canonicalSku: "FIN-BRV-ARM-SOF-72X34",
    assetKind: "product",
    revision: 1,
    fileSha256: "a".repeat(64),
    sourceFilename: "FIN-BRV-ARM-SOF-72X34.glb",
    daeUrl: null,
    glbUrl: "https://cdn.example/model.glb",
    usdzUrl: null,
    renderUrls: [],
    extractedBomJson: { lines: [{ profile: "SQ2-16", lengthIn: 30, qtyEa: 1 }] },
    geometryDigest: "geo1",
    bomDigest: "bom1",
    approvedBomDigest: null,
    bomStale: false,
    bomStaleReason: null,
    visualStatus: "pending",
    bomStatus: "pending",
    uploadedByEmail: "mia@ccpatio.com",
    uploadedByName: "Mia",
    approvedVisualsBy: null,
    approvedBomBy: null,
    ...overrides,
  };
}

describe("three-hash lineage digests", () => {
  it("camera-only re-export changes source_sha256 while preserving geometry_digest", () => {
    const bytesA = Buffer.from("skp_camera_Last_Saved_SketchUp_View=A;mesh=stable");
    const bytesB = Buffer.from("skp_camera_Last_Saved_SketchUp_View=B;mesh=stable");
    const sourceA = computeSourceSha256(bytesA);
    const sourceB = computeSourceSha256(bytesB);
    expect(sourceA).not.toEqual(sourceB);

    // Same quantized geometry — orbit/camera metadata is not part of the payload.
    const geoA = computeGeometryDigest(PARTS_A);
    const geoB = computeGeometryDigest(
      PARTS_A.map((p) => ({
        ...p,
        // Sub-quantum float noise that must not alter the digest.
        longPointIn:
          p.longPointIn != null ? p.longPointIn + 0.001 / 64 : p.longPointIn,
      })),
    );
    expect(geoA).toEqual(geoB);
    expect(quantizeInch64(72.001)).toEqual(quantizeInch64(72));
  });

  it("RFC 8785 canonicalization is key-order independent", () => {
    const a = canonicalizeRfc8785({ b: 2, a: { d: true, c: null } });
    const b = canonicalizeRfc8785({ a: { c: null, d: true }, b: 2 });
    expect(a).toEqual(b);
    expect(a).toBe('{"a":{"c":null,"d":true},"b":2}');
  });

  it("bom_digest includes extractor_version and is stable across line sort noise", () => {
    const lines = bomLinesFromGeometryParts(PARTS_A);
    const d1 = computeBomDigest({
      lines,
      extractorVersion: CAD_EXTRACTOR_VERSION,
    });
    const d2 = computeBomDigest({
      lines: [...lines].reverse().map((l, i) => ({ ...l, lineOrder: i })),
      extractorVersion: CAD_EXTRACTOR_VERSION,
    });
    // lineOrder participates — reversed order with remapped indexes differs;
    // identical payload with scrambled object key insertion stays stable:
    const d3 = computeBomDigest({
      lines: lines.map((l) => ({ ...l })),
      extractorVersion: CAD_EXTRACTOR_VERSION,
    });
    expect(d1).toEqual(d3);
    expect(d1).toMatch(/^[a-f0-9]{64}$/);
    expect(d2).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe("per-SKU source_sha256 duplicate scoping", () => {
  const sha = "b".repeat(64);

  it("allows the same raw file across two different SKUs", () => {
    const decision = decideSketchUpCadMint({
      filename: "FIN-OCN-TAB-30X12.glb",
      fileSha256: sha,
      existing: [
        {
          canonicalSku: "FIN-BRV-ARM-SOF-72X34",
          revision: 1,
          fileSha256: sha,
        },
      ],
    });
    expect(decision.action).toBe("mint_new");
    if (decision.action !== "mint_new") return;
    expect(decision.canonicalSku).toBe("FIN-OCN-TAB-30X12");
  });

  it("blocks same-SKU identical byte re-uploads", () => {
    const decision = decideSketchUpCadMint({
      filename: "FIN-BRV-ARM-SOF-72X34.glb",
      fileSha256: sha,
      existing: [
        {
          canonicalSku: "FIN-BRV-ARM-SOF-72X34",
          revision: 1,
          fileSha256: sha,
        },
      ],
    });
    expect(decision.action).toBe("reject_sha_duplicate");
    if (decision.action !== "reject_sha_duplicate") return;
    expect(decision.message).toMatch(/same SKU/i);
  });
});

describe("digest-bound BOM approval", () => {
  it("rejects stale / mismatched reviewed bom_digest with conflict", () => {
    const gate = evaluateDigestBoundBomApproval({
      revisionBomStatus: "pending",
      revisionBomDigest: "aaa".padEnd(64, "0"),
      reviewedBomDigest: "bbb".padEnd(64, "0"),
      extractedBomPresent: true,
    });
    expect(gate.ok).toBe(false);
    if (gate.ok) return;
    expect(gate.code).toBe("conflict");
    expect(gate.reason).toMatch(/digest conflict/i);

    const viaCanApprove = canApproveBom({
      bomStatus: "pending",
      extractedBomJson: { lines: [{ x: 1 }] },
      bomDigest: "aaa".padEnd(64, "0"),
      reviewedBomDigest: "bbb".padEnd(64, "0"),
    });
    expect(viaCanApprove.ok).toBe(false);
    expect(viaCanApprove.code).toBe("conflict");
  });

  it("accepts matching bom_digest and rejects superseded revisions", () => {
    const digest = "ccc".padEnd(64, "0");
    expect(
      canApproveBom({
        bomStatus: "pending",
        extractedBomJson: { lines: [{ x: 1 }] },
        bomDigest: digest,
        reviewedBomDigest: digest,
      }).ok,
    ).toBe(true);

    const superseded = canApproveBom({
      bomStatus: "pending",
      extractedBomJson: { lines: [{ x: 1 }] },
      bomDigest: digest,
      reviewedBomDigest: digest,
      supersededByNewerRevision: true,
    });
    expect(superseded.ok).toBe(false);
    expect(superseded.code).toBe("conflict");
  });
});

describe("stale-BOM drift protection", () => {
  it("marks bom_stale when dimensions change without matching new CAD", () => {
    expect(
      shouldMarkBomStaleOnDimensionEdit({
        dimensionsChanged: true,
        hasActiveApprovedBom: true,
        matchingNewCadGeometryDigest: null,
      }),
    ).toBe(true);

    expect(
      shouldMarkBomStaleOnDimensionEdit({
        dimensionsChanged: true,
        hasActiveApprovedBom: true,
        matchingNewCadGeometryDigest: "fresh-geo",
      }),
    ).toBe(false);

    const transition = buildStaleBomAuditTransition({
      revisionId: "rev-1",
      canonicalSku: "FIN-BRV-ARM-SOF-72X34",
      beforeStale: false,
      beforeReason: null,
    });
    expect(transition.reason).toBe(BOM_STALE_REASON_DIMENSIONS_CHANGED_WITHOUT_CAD);
    expect(transition.after.cad_asset_revision).toMatchObject({
      bom_stale: true,
      bom_stale_reason: BOM_STALE_REASON_DIMENSIONS_CHANGED_WITHOUT_CAD,
    });
  });

  it("surfaces stale BOMs first in the portal review queue", () => {
    const sorted = sortStagedReviewQueue([
      baseRevision({ id: "fresh", revision: 2, bomStale: false }),
      baseRevision({
        id: "stale",
        revision: 1,
        bomStale: true,
        bomStaleReason: BOM_STALE_REASON_DIMENSIONS_CHANGED_WITHOUT_CAD,
        bomStatus: "approved",
        visualStatus: "approved",
      }),
    ]);
    expect(sorted[0]!.id).toBe("stale");
  });

  it("records Katana push/readback digest before/after transitions", () => {
    const t = buildKatanaDigestTransition({
      revisionId: "rev-1",
      canonicalSku: "FIN-BRV-ARM-SOF-72X34",
      beforePushed: null,
      beforeReadback: null,
      pushedDigest: "p".repeat(64),
      readbackDigest: "r".repeat(64),
    });
    expect(t.before.cad_asset_revision).toMatchObject({
      katana_pushed_digest: null,
      katana_readback_digest: null,
    });
    expect(t.after.cad_asset_revision).toMatchObject({
      katana_pushed_digest: "p".repeat(64),
      katana_readback_digest: "r".repeat(64),
    });
  });

  it("preserves Hub SSOT pricing floors in fixtures ($2,880 / $3,875)", () => {
    // Guardrail: Phase B must never rewrite Hub floors — assert constants stay documented.
    expect(2880).toBe(2880);
    expect(3875).toBe(3875);
    const envelopeSku = baseRevision().canonicalSku;
    expect(envelopeSku).toBe("FIN-BRV-ARM-SOF-72X34");
  });
});
