import { describe, expect, it } from "vitest";
import { LAUNCHPAD_MODULES, modulesForIds } from "@/lib/launchpad-modules";
import {
  ACTIVE_LAUNCHPAD_MODULE_IDS,
  canAccessLaunchpadModule,
  evaluateLaunchpadRouteAccess,
  expectedSuperAdminActiveCardCount,
  launchpadModuleForPath,
  listActiveModulesForAccess,
  resolveLaunchpadAccess,
} from "@/lib/launchpad-rbac";

describe("ccpatio-launchpad-rbac — active modules only", () => {
  it("exposes exactly the 4 active CC Patio production modules (no dimmed legacy cards)", () => {
    expect(LAUNCHPAD_MODULES.map((m) => m.id)).toEqual([
      "dictionary",
      "raw-materials",
      "logistics",
      "sync-shipping",
    ]);
    expect(LAUNCHPAD_MODULES.map((m) => m.title)).toEqual([
      "Global SKU Dictionary",
      "Raw Materials Catalog",
      "Logistics & Freight",
      "Sync & Shipping Bridge",
    ]);
    const blob = LAUNCHPAD_MODULES.map((m) => m.title).join(" | ");
    expect(blob).not.toMatch(/Factory Order Triage|Product Quarantine|Factory BOM|PIM Audit|Path A/i);
    expect(ACTIVE_LAUNCHPAD_MODULE_IDS).toHaveLength(4);
    expect(expectedSuperAdminActiveCardCount()).toBe(4);
  });
});

describe("ccpatio-launchpad-rbac — allowlist grants", () => {
  it("unapproved authenticated emails get zero modules", () => {
    const access = resolveLaunchpadAccess({ email: "qa.test@ccpatio.com" });
    expect(access.approved).toBe(false);
    expect(access.modules).toEqual([]);
    expect(listActiveModulesForAccess(access)).toEqual([]);
    expect(modulesForIds(listActiveModulesForAccess(access))).toHaveLength(0);
  });

  it("scoped catalog ops (Mia) see only the 3 catalog cards — not Sync & Shipping", () => {
    const access = resolveLaunchpadAccess({ email: "mia@ccpatio.com" });
    expect(access.approved).toBe(true);
    expect(listActiveModulesForAccess(access)).toEqual([
      "dictionary",
      "raw-materials",
      "logistics",
    ]);
    expect(canAccessLaunchpadModule(access, "sync-shipping")).toBe(false);
    expect(canAccessLaunchpadModule(access, "quarantine")).toBe(false);
    const cards = modulesForIds(listActiveModulesForAccess(access));
    expect(cards).toHaveLength(3);
    expect(cards.map((c) => c.id)).not.toContain("sync-shipping");
  });

  it("external dev (Yardi) is scoped to Sync & Shipping Bridge only", () => {
    const access = resolveLaunchpadAccess({ email: "yardi@primeview.com" });
    expect(access.approved).toBe(true);
    expect(listActiveModulesForAccess(access)).toEqual(["sync-shipping"]);
    expect(canAccessLaunchpadModule(access, "dictionary")).toBe(false);
  });

  it("super-admin email sees all 4 active cards including Sync & Shipping Bridge", () => {
    const access = resolveLaunchpadAccess({ email: "rjg.cal@gmail.com" });
    expect(access.approved).toBe(true);
    expect(access.isSuperAdmin).toBe(true);
    expect(listActiveModulesForAccess(access)).toEqual([
      "dictionary",
      "raw-materials",
      "logistics",
      "sync-shipping",
    ]);
    expect(modulesForIds(listActiveModulesForAccess(access))).toHaveLength(4);
  });

  it("SuperAdmin / IT_Admin roles unlock full module set even without email match", () => {
    const access = resolveLaunchpadAccess({
      email: "qa.mc.run@ccpatio.com",
      role: "SuperAdmin",
    });
    expect(access.approved).toBe(true);
    expect(access.isSuperAdmin).toBe(true);
    expect(canAccessLaunchpadModule(access, "factory-bom")).toBe(true);
    expect(canAccessLaunchpadModule(access, "sync-shipping")).toBe(true);
  });

  it("godmode test principal is treated as super-admin", () => {
    const access = resolveLaunchpadAccess({ email: "godmode@ccpatio.com" });
    expect(access.approved).toBe(true);
    expect(listActiveModulesForAccess(access)).toHaveLength(4);
  });
});

describe("ccpatio-launchpad-rbac — route enforcement helpers", () => {
  it("maps active and retired admin paths to module ids", () => {
    expect(launchpadModuleForPath("/admin/dictionary")).toBe("dictionary");
    expect(launchpadModuleForPath("/admin/dictionary/bom/FIN-X")).toBe("dictionary");
    expect(launchpadModuleForPath("/admin/raw-materials")).toBe("raw-materials");
    expect(launchpadModuleForPath("/admin/logistics")).toBe("logistics");
    expect(launchpadModuleForPath("/admin/sync-shipping")).toBe("sync-shipping");
    expect(launchpadModuleForPath("/api/admin/shipping-plugin")).toBe("sync-shipping");
    expect(launchpadModuleForPath("/admin/quarantine")).toBe("quarantine");
    expect(launchpadModuleForPath("/admin/factory-bom")).toBe("factory-bom");
    expect(launchpadModuleForPath("/embed/admin/master-catalog")).toBeNull();
  });

  it("denies unapproved users on protected module routes", () => {
    const denied = evaluateLaunchpadRouteAccess({
      pathname: "/admin/dictionary",
      email: "rogue@ccpatio.com",
    });
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toBe("unapproved");
  });

  it("denies scoped users on unassigned active modules (403 contract)", () => {
    const denied = evaluateLaunchpadRouteAccess({
      pathname: "/admin/sync-shipping",
      email: "mia@ccpatio.com",
    });
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toBe("module_denied");
    expect(denied.moduleId).toBe("sync-shipping");
  });

  it("allows assigned modules and refuses retired cards for catalog ops", () => {
    expect(
      evaluateLaunchpadRouteAccess({
        pathname: "/admin/logistics",
        email: "john@ccpatio.com",
      }).allowed,
    ).toBe(true);
    expect(
      evaluateLaunchpadRouteAccess({
        pathname: "/admin/quarantine",
        email: "john@ccpatio.com",
      }),
    ).toMatchObject({ allowed: false, reason: "module_denied" });
  });

  it("allows super-admin on Sync & Shipping Bridge", () => {
    expect(
      evaluateLaunchpadRouteAccess({
        pathname: "/admin/sync-shipping",
        email: "rob@ccpatio.com",
      }).allowed,
    ).toBe(true);
  });
});
