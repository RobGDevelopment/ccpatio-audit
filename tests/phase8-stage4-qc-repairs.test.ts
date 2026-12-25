/**
 * Phase 8 Stage 4 QC — regression tests for the repairs made during the adversarial audit.
 * Pure / static tests only: no network, no live database.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { shopperBadgePreview } from "../src/lib/catalog/lead-time-picker";
import { LEAD_TIME_MAX_BUSINESS_DAYS, LEAD_TIME_MIN_BUSINESS_DAYS } from "../src/server/ecommerce/lead-time-rules-pure";
import { maskLogEmails } from "./setup-mask-console-emails";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const PHASE7_SEAL = "1bf70f1";

describe("Phase 8 Stage 4 · QC repairs", () => {
  it("S4-1: vitest.config.ts keeps its original line endings, so the diff is only the mask wiring", () => {
    const numstat = execFileSync("git", ["diff", "--numstat", PHASE7_SEAL, "--", "vitest.config.ts"], {
      cwd: ROOT,
      encoding: "utf8",
    }).trim();
    const [added, removed] = numstat.split(/\s+/).map(Number);
    expect(added).toBeLessThanOrEqual(4);
    expect(removed).toBeLessThanOrEqual(1);
  });

  it("S4-2: the readiness lens is a group of toggle buttons, not half-built ARIA tabs", () => {
    const src = read("src/app/embed/admin/master-catalog/ecommerce/CascadingCatalogExplorer.tsx");
    expect(src).not.toContain('role="tablist"');
    expect(src).not.toContain('role="tab"');
    expect(src).not.toContain("aria-selected");
    expect(src).toMatch(/role="group"\s+aria-label="Readiness lens"/);
    expect(src).toContain("aria-pressed={active}");
  });

  it("S4-2b: the lead-time picker is a list of toggle buttons, not a listbox wrapping buttons", () => {
    const src = read("src/app/embed/admin/master-catalog/ecommerce/LeadTimeStudioModal.tsx");
    expect(src).not.toContain('role="listbox"');
    expect(src).not.toContain('role="option"');
    const at = src.indexOf("data-testid={`lead-time-option-");
    expect(at).toBeGreaterThan(0);
    expect(src.slice(at - 400, at)).toContain("aria-pressed={active}");
  });

  it("S4-3: the System Status chip only points aria-controls at the panel while it is rendered", () => {
    const src = read("src/components/embed/EmbedSystemStatus.tsx");
    expect(src).toContain('aria-controls={expanded ? "embed-system-status-panel" : undefined}');
    expect(src).not.toContain('aria-controls="embed-system-status-panel"');
  });

  it("S4-4: closing the tour returns focus to the button that opened it", () => {
    const src = read("src/app/embed/admin/master-catalog/ecommerce/HubInteractiveTourModal.tsx");
    expect(src).toContain("const opener =");
    expect(src).toMatch(/opener\.isConnected[^\n]*opener\.focus\(\)/);
  });

  it("S4-5: Take Me There never sends a partner to the staff-only phone app", () => {
    const src = read("src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx");
    const at = src.indexOf('case "phone-app":');
    expect(at).toBeGreaterThan(0);
    const block = src.slice(at, at + 500);
    expect(block.indexOf("isPartnerLinkSession")).toBeGreaterThan(0);
    expect(block.indexOf("isPartnerLinkSession")).toBeLessThan(block.indexOf('window.open("/m"'));
    // Tour navigation stays React state / window navigation only: no server action in the handler.
    const handler = src.slice(src.indexOf("onTakeMeThere={(destination"), src.indexOf("onTakeMeThere={(destination") + 1600);
    expect(handler).not.toMatch(/Action\(/);
  });

  it("S4-6: the shopper badge preview uses the same 1–180 business-day bounds as the server", () => {
    expect(LEAD_TIME_MIN_BUSINESS_DAYS).toBe(1);
    const ok = shopperBadgePreview({ minBusinessDays: 20, maxBusinessDays: LEAD_TIME_MAX_BUSINESS_DAYS, customerLabel: "Ships soon" });
    expect(ok.problem).toBeNull();
    const tooLong = shopperBadgePreview({ minBusinessDays: 20, maxBusinessDays: LEAD_TIME_MAX_BUSINESS_DAYS + 1, customerLabel: "Ships soon" });
    expect(tooLong.problem).toContain(String(LEAD_TIME_MAX_BUSINESS_DAYS));
    const zero = shopperBadgePreview({ minBusinessDays: 0, maxBusinessDays: 10, customerLabel: "Ships soon" });
    expect(zero.problem).not.toBeNull();
    expect(read("src/lib/catalog/lead-time-picker.ts")).not.toMatch(/max > 180|min < 1 /);
  });

  it("S4-7: the log mask leaves asset file names alone and never re-reads % placeholders", () => {
    expect(maskLogEmails("hero photo@2x.png and sofa@3x.webp")).toBe("hero photo@2x.png and sofa@3x.webp");
    const real = ["someone", "realdomain.com"].join("@");
    expect(maskLogEmails(`to ${real}`)).toBe("to masked@qa.invalid");
    const setup = read("tests/setup-mask-console-emails.ts");
    expect(setup).toContain('return original("%s", maskLogEmails(text));');
    // Masking only rewrites printed text; it never throws away a write or changes an exit code.
    expect(setup).not.toMatch(/process\.exit/);
    expect(setup).toContain("return original(chunk, ...rest);");
  });

  it("S4-8: the QC report's page-source email check fails when the page could not be read", () => {
    const gen = read("scripts/qa/generate-phase-qc-pdf.ts");
    expect(gen).toContain("if (rawStatus !== 200) domProblems.push(");
    expect(gen).toContain("const visibleEmails = serverHtmlEmailCount(text);");
  });

  it("S4-9: e2e specs open the collapsed filters / live zone (and accept the confirm) before clicking", () => {
    const stack = read("tests/e2e/embed-auth-ssr-stack-bar.spec.ts");
    expect(stack.indexOf('getByTestId("portal-advanced-filters")')).toBeGreaterThan(0);
    expect(stack.indexOf('getByTestId("portal-advanced-filters")')).toBeLessThan(stack.indexOf('getByTestId("portal-readiness-select")'));
    const push = read("tests/e2e/woocommerce-payload-pricing-integrity.spec.ts");
    const toggle = push.indexOf('getByTestId("sync-live-actions-zone-toggle")');
    const accept = push.indexOf('page.once("dialog"');
    const click = push.indexOf('getByTestId("push-catalog-staging").click()');
    expect(toggle).toBeGreaterThan(0);
    expect(accept).toBeGreaterThan(toggle);
    expect(click).toBeGreaterThan(accept);
  });
});
