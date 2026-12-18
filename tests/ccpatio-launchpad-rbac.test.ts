import { describe, expect, it } from "vitest";
import { LAUNCHPAD_MODULES, modulesForIds } from "@/lib/launchpad-modules";
import {
  ACTIVE_LAUNCHPAD_MODULE_IDS,
  DEFERRED_LAUNCHPAD_MODULE_IDS,
  canAccessLaunchpadModule,
  evaluateLaunchpadRouteAccess,
  expectedSuperAdminActiveCardCount,
  launchpadModuleForPath,
  listActiveModulesForAccess,
  resolveLaunchpadAccess,
} from "@/lib/launchpad-rbac";

describe("ccpatio-launchpad-rbac — active modules only", () => {
  it("exposes exactly WOOHUB + GHLHUB on the launchpad (deferred catalog cards hidden)", () => {
    expect(LAUNCHPAD_MODULES.map((m) => m.id)).toEqual(["woohub", "ghlhub"]);
    expect(LAUNCHPAD_MODULES.map((m) => m.title)).toEqual(["WOOHUB", "GHLHUB"]);
    expect(LAUNCHPAD_MODULES.find((m) => m.id === "woohub")?.href).toBe(
      "/admin/sync-shipping",
    );
    expect(LAUNCHPAD_MODULES.find((m) => m.id === "ghlhub")?.href).toBe(
      "/embed/admin/master-catalog",
    );
    const blob = LAUNCHPAD_MODULES.map((m) => m.title).join(" | ");
    expect(blob).not.toMatch(
      /Global SKU Dictionary|Raw Materials|Logistics|Factory Order Triage|Product Quarantine|Factory BOM|PIM Audit|Path A|Sync & Shipping/i,
    );
    expect(ACTIVE_LAUNCHPAD_MODULE_IDS).toHaveLength(2);
    expect(DEFERRED_LAUNCHPAD_MODULE_IDS).toEqual([
      "dictionary",
      "raw-materials",
      "logistics",
    ]);
    expect(expectedSuperAdminActiveCardCount()).toBe(2);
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

  it("scoped catalog ops (Mia) see GHLHUB only — deferred catalog grants remain for deep links", () => {
    const access = resolveLaunchpadAccess({ email: "mia@ccpatio.com" });
    expect(access.approved).toBe(true);
    expect(listActiveModulesForAccess(access)).toEqual(["ghlhub"]);
    expect(canAccessLaunchpadModule(access, "woohub")).toBe(false);
    expect(canAccessLaunchpadModule(access, "dictionary")).toBe(true);
    expect(canAccessLaunchpadModule(access, "raw-materials")).toBe(true);
    expect(canAccessLaunchpadModule(access, "logistics")).toBe(true);
    expect(canAccessLaunchpadModule(access, "quarantine")).toBe(false);
    const cards = modulesForIds(listActiveModulesForAccess(access));
    expect(cards).toHaveLength(1);
    expect(cards.map((c) => c.id)).toEqual(["ghlhub"]);
  });

  it("external dev (Yardi) is scoped to WOOHUB + storefront catalog (GHLHUB) only", () => {
    // HOTFIX-YARDI-ACCESS: Yardi is now a scoped Storefront Partner as well.
    for (const email of ["yardi@primeview.com", "yardi+pv@primeview.com"]) {
      const access = resolveLaunchpadAccess({ email });
      expect(access.approved).toBe(true);
      expect(access.isSuperAdmin).toBe(false);
      expect(access.isStorefrontPartner).toBe(true);
      expect(listActiveModulesForAccess(access)).toEqual(["woohub", "ghlhub"]);
      expect(canAccessLaunchpadModule(access, "dictionary")).toBe(false);
      expect(canAccessLaunchpadModule(access, "quarantine")).toBe(false);
    }
  });

  it("super-admin email sees both active cards (WOOHUB + GHLHUB)", () => {
    const access = resolveLaunchpadAccess({ email: "rjg.cal@gmail.com" });
    expect(access.approved).toBe(true);
    expect(access.isSuperAdmin).toBe(true);
    expect(listActiveModulesForAccess(access)).toEqual(["woohub", "ghlhub"]);
    expect(modulesForIds(listActiveModulesForAccess(access))).toHaveLength(2);
  });

  it("SuperAdmin / IT_Admin roles unlock full module set even without email match", () => {
    const access = resolveLaunchpadAccess({
      email: "qa.mc.run@ccpatio.com",
      role: "SuperAdmin",
    });
    expect(access.approved).toBe(true);
    expect(access.isSuperAdmin).toBe(true);
    expect(canAccessLaunchpadModule(access, "factory-bom")).toBe(true);
    expect(canAccessLaunchpadModule(access, "woohub")).toBe(true);
    expect(canAccessLaunchpadModule(access, "ghlhub")).toBe(true);
  });

  it("godmode test principal is treated as super-admin", () => {
    const access = resolveLaunchpadAccess({ email: "godmode@ccpatio.com" });
    expect(access.approved).toBe(true);
    expect(listActiveModulesForAccess(access)).toHaveLength(2);
  });
});

describe("ccpatio-launchpad-rbac — route enforcement helpers", () => {
  it("maps active, deferred, and retired admin paths to module ids", () => {
    expect(launchpadModuleForPath("/admin/dictionary")).toBe("dictionary");
    expect(launchpadModuleForPath("/admin/dictionary/bom/FIN-X")).toBe("dictionary");
    expect(launchpadModuleForPath("/admin/raw-materials")).toBe("raw-materials");
    expect(launchpadModuleForPath("/admin/logistics")).toBe("logistics");
    expect(launchpadModuleForPath("/admin/sync-shipping")).toBe("woohub");
    expect(launchpadModuleForPath("/api/admin/shipping-plugin")).toBe("woohub");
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
    expect(denied.moduleId).toBe("woohub");
  });

  it("allows deferred catalog routes and refuses retired cards for catalog ops", () => {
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

  it("allows super-admin on WOOHUB", () => {
    expect(
      evaluateLaunchpadRouteAccess({
        pathname: "/admin/sync-shipping",
        email: "rob@ccpatio.com",
      }).allowed,
    ).toBe(true);
  });
});
