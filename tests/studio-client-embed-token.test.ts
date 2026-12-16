/** Phase 0 P0.2-pre — Approval Studio fetches forward the signed embed session token. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const src = readFileSync(
  path.join(process.cwd(), "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx"),
  "utf8",
);

function between(start: string, end: string): string {
  const a = src.indexOf(start);
  expect(a, `missing anchor ${start}`).toBeGreaterThanOrEqual(0);
  const b = src.indexOf(end, a + start.length);
  expect(b, `missing anchor ${end}`).toBeGreaterThan(a);
  return src.slice(a, b);
}

describe("Approval Studio client auth headers (P0.2-pre)", () => {
  it("queue fetch sends x-ccpatio-embed-token and re-memoizes on token change", () => {
    const block = between("const refreshApprovalStudio = useCallback", "useEffect(");
    expect(block).toContain('studioHeaders["x-ccpatio-embed-token"] = embedToken');
    expect(block).toContain("}, [staffEmbedKey, embedToken]);");
  });

  it("approve and flag POSTs both send x-ccpatio-embed-token", () => {
    const approve = between("onApprove={async (sku) => {", "onFlag={async");
    const flag = between("onFlag={async (sku, note) => {", "onRunGateC=");
    for (const block of [approve, flag]) {
      expect(block).toContain('...(embedToken ? { "x-ccpatio-embed-token": embedToken } : {})');
      expect(block).toContain('credentials: "include"');
    }
  });

  it("never sends forged gate inputs from the client", () => {
    const approve = between("onApprove={async (sku) => {", "onFlag={async");
    expect(approve).toContain('body: JSON.stringify({ sku, action: "approve_staged" })');
    expect(approve).not.toMatch(/gateAOk|isStandIn|measuredLwh|actorEmail/);
  });
});
