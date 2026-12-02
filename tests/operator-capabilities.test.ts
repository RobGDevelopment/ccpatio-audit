import { describe, expect, it, beforeEach } from "vitest";
import {
  OPERATOR_CAPABILITY_MANIFEST,
  canActivate,
  healthCheck,
  isCapabilityEnabled,
  listCapabilityCheckboxState,
  setOperatorCapabilitiesOverrideForTest,
  type OperatorCapabilitiesPolicy,
} from "@/server/ecommerce/operator-capabilities";
import {
  DEFAULT_SHIPPING_PICKUP_POLICY,
  SOLANA_BEACH_SHOWROOM_ADDRESS,
  SHIPPING_METHOD_CATALOG,
  listActiveDeskDispatchMethods,
  listActiveShippingMethods,
  pluginZipDeployRequiredForPolicyChange,
} from "@/server/ecommerce/shipping-pickup-policy";
import {
  CONTINUE_AS_SHOWROOM_OPERATOR_LABEL,
  SHOWROOM_OPERATOR_ACTOR_ID,
  SHOWROOM_OPERATOR_DISPLAY_NAME,
  showroomOperatorFallbackAllowed,
} from "@/server/ghl/hold-actor";
import {
  formatCustomerDisplayName,
  resolveCatCode,
  resolveCatDisplayLabel,
} from "@/lib/sku-engine";

describe("operator capability registry (fail-closed)", () => {
  beforeEach(() => {
    setOperatorCapabilitiesOverrideForTest(null);
  });

  it("registers the G1 capability ids with cad_cut_list_and_build_plan default OFF", () => {
    const ids = OPERATOR_CAPABILITY_MANIFEST.map((d) => d.id);
    expect(ids).toEqual([
      "3d_viewer_studio_controls",
      "batch_glb_auto_match",
      "order_desk_operator_fallback",
      "verbose_health_probe_details",
      "cad_cut_list_and_build_plan",
    ]);
    const cad = OPERATOR_CAPABILITY_MANIFEST.find(
      (d) => d.id === "cad_cut_list_and_build_plan",
    );
    expect(cad?.defaultEnabled).toBe(false);
    expect(isCapabilityEnabled("cad_cut_list_and_build_plan")).toBe(false);
    expect(canActivate("cad_cut_list_and_build_plan").ok).toBe(false);
  });

  it("never enables capabilities from empty / malformed policy JSON semantics", () => {
    const empty: OperatorCapabilitiesPolicy = {
      enabled: {},
      updatedAt: "",
      updatedByEmail: null,
    };
    for (const def of OPERATOR_CAPABILITY_MANIFEST) {
      expect(isCapabilityEnabled(def.id, empty)).toBe(def.defaultEnabled);
      if (!def.defaultEnabled) {
        expect(canActivate(def.id, empty)).toEqual({
          ok: false,
          reason: `${def.label} is turned off.`,
        });
      }
    }
  });

  it("activates only when explicitly enabled and reports health", () => {
    const policy: OperatorCapabilitiesPolicy = {
      enabled: {
        order_desk_operator_fallback: true,
        cad_cut_list_and_build_plan: false,
      },
      updatedAt: "2026-12-01T00:00:00.000Z",
      updatedByEmail: "ops@ccpatio.com",
    };
    expect(canActivate("order_desk_operator_fallback", policy)).toEqual({ ok: true });
    expect(healthCheck("order_desk_operator_fallback", policy).healthy).toBe(true);
    expect(canActivate("cad_cut_list_and_build_plan", policy).ok).toBe(false);
    expect(showroomOperatorFallbackAllowed(policy)).toBe(true);
    expect(showroomOperatorFallbackAllowed(emptyPolicy())).toBe(false);

    const boxes = listCapabilityCheckboxState(policy);
    expect(boxes.find((b) => b.id === "order_desk_operator_fallback")?.enabled).toBe(
      true,
    );
    expect(boxes.find((b) => b.id === "cad_cut_list_and_build_plan")?.enabled).toBe(
      false,
    );
  });

  it("exposes Continue as Showroom Operator constants without silent ghost ids", () => {
    expect(CONTINUE_AS_SHOWROOM_OPERATOR_LABEL).toBe("Continue as Showroom Operator");
    expect(SHOWROOM_OPERATOR_DISPLAY_NAME).toBe("Showroom Operator");
    expect(SHOWROOM_OPERATOR_ACTOR_ID).toBe("showroom-operator");
    expect(SHOWROOM_OPERATOR_ACTOR_ID.toLowerCase()).not.toContain("ghost");
  });
});

describe("shipping pickup policy capability toggles", () => {
  it("keeps Solana Beach address for history and gates White Glove as desk-only", () => {
    expect(SOLANA_BEACH_SHOWROOM_ADDRESS).toBe("312 S. Cedros Ave");
    const solana = SHIPPING_METHOD_CATALOG.find((m) => m.id === "ccpatio_pickup_solana");
    expect(solana?.label).toContain("312 S. Cedros Ave");
    expect(solana?.surface).toBe("retired_historical");

    const whiteGlove = SHIPPING_METHOD_CATALOG.find(
      (m) => m.id === "ccpatio_white_glove_inside_placement",
    );
    expect(whiteGlove?.surface).toBe("desk_only");
    expect(whiteGlove?.notes.toLowerCase()).toContain("never");
    expect(whiteGlove?.notes.toLowerCase()).toContain("$0");

    const off = listActiveShippingMethods(DEFAULT_SHIPPING_PICKUP_POLICY);
    expect(off.map((m) => m.id)).toEqual([
      "ccpatio_fedex_ltl_curbside",
      "ccpatio_willcall_factory_phoenix",
    ]);
    expect(off.map((m) => m.id)).not.toContain("ccpatio_pickup_solana");
    expect(off.map((m) => m.id)).not.toContain("ccpatio_pickup_scottsdale");
    expect(off.map((m) => m.id)).not.toContain(
      "ccpatio_white_glove_inside_placement",
    );
    expect(listActiveDeskDispatchMethods(DEFAULT_SHIPPING_PICKUP_POLICY)).toEqual([]);

    const on = listActiveDeskDispatchMethods({
      ...DEFAULT_SHIPPING_PICKUP_POLICY,
      allowWhiteGloveDeskDispatch: true,
    });
    expect(on.map((m) => m.id)).toEqual(["ccpatio_white_glove_inside_placement"]);
  });

  it("Solana toggle no longer requires plugin ZIP (retired from Woo checkout)", () => {
    const solanaFlip = pluginZipDeployRequiredForPolicyChange(
      { ...DEFAULT_SHIPPING_PICKUP_POLICY, allowSolanaBeachPickup: false },
      { ...DEFAULT_SHIPPING_PICKUP_POLICY, allowSolanaBeachPickup: true },
    );
    expect(solanaFlip.required).toBe(false);
    expect(solanaFlip.reason.toLowerCase()).toContain("retired");

    const whiteGloveFlip = pluginZipDeployRequiredForPolicyChange(
      { ...DEFAULT_SHIPPING_PICKUP_POLICY, allowWhiteGloveDeskDispatch: false },
      { ...DEFAULT_SHIPPING_PICKUP_POLICY, allowWhiteGloveDeskDispatch: true },
    );
    expect(whiteGloveFlip.required).toBe(false);
    expect(whiteGloveFlip.reason.toLowerCase()).toContain("desk");
  });
});

describe("sku / copy helpers used by G1 toggles", () => {
  it("splits Half Back vs Fly Leg stems and title-cases customer display names", () => {
    expect(resolveCatCode("HALF BACK BARSTOOL (BAR HEIGHT) 17 x 21")).toBe("HAF-BST");
    expect(resolveCatCode("FLY LEG BARSTOOL (COUNTER HEIGHT) 18 x 18")).toBe("FLY-BST");
    expect(resolveCatDisplayLabel("HAF-BST")).toBe("Half Back Barstool");
    expect(resolveCatDisplayLabel("FLY-BST")).toBe("Fly Leg Barstool");

    expect(formatCustomerDisplayName("JANE DOE")).toBe("Jane Doe");
    expect(formatCustomerDisplayName("jane doe")).toBe("Jane Doe");
    // Search stays case-insensitive — callers compare lowered forms separately.
    expect(formatCustomerDisplayName("jane doe").toLowerCase()).toBe("jane doe");
  });
});

function emptyPolicy(): OperatorCapabilitiesPolicy {
  return { enabled: {}, updatedAt: "", updatedByEmail: null };
}
