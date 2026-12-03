/**
 * Packet ghl-ecom-5 — cockpit line cards, MO stepper, CRM / fulfillment badges.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildCockpitCrmBadges,
  buildCockpitFulfillmentBadge,
  buildCockpitLineCards,
  buildCockpitMoStepper,
  buildCockpitViewModel,
  humanizeFinishLabel,
} from "@/server/ecommerce/live-orders-cockpit";
import { deriveMoStepperProgress } from "@/server/ecommerce/ecom-order-stage";
import type { LiveOrderDetail } from "@/server/ecommerce/live-orders-lookup";

const root = (...parts: string[]) => resolve(process.cwd(), ...parts);
const read = (...parts: string[]) => readFileSync(root(...parts), "utf8");

function detailFixture(overrides: Partial<LiveOrderDetail> = {}): LiveOrderDetail {
  const progress = deriveMoStepperProgress({
    moStatus: "IN_PROGRESS",
    operations: [
      { name: "Frame weld", status: "DONE", completed: true },
      { name: "Powder coat", status: "IN_PROGRESS" },
    ],
  });
  return {
    id: "mirror-1",
    wooOrderId: "10042",
    ecommerceStage: "in_production",
    stageLabel: "In Production",
    fulfillmentMode: "FEDEX_LTL",
    fulfillmentLabel: "FedEx LTL",
    needsAttention: true,
    ghlContactId: "contact-abc",
    ghlOpportunityId: "opp-xyz",
    katanaSoId: 7788,
    katanaMoIds: [9001],
    customerName: "Jordan Rivera",
    customerEmailMasked: "jo***@example.com",
    customerPhoneMasked: "***-***-1212",
    promisedBy: null,
    updatedAt: new Date().toISOString(),
    trackingOrBol: "PRO 123456789",
    moProgress: progress,
    lines: [
      {
        name: "Strike Lounge Chair",
        sku: "STRIKE-CHAIR",
        qty: 2,
        finishes: {
          powder: "Matte Black",
          fabric: "FAB-CAN-WHI",
        },
      },
    ],
    crmBadges: {
      isVip: true,
      isTradeOrDesigner: true,
      isRepeatBuyer: false,
      swatchTags: ["Swatch Requested"],
      assignedToName: "Mia",
    },
    ...overrides,
  };
}

describe("human CPQ finish labels", () => {
  it("maps roster SKUs to displayName and drops opaque hashes / Katana URLs", () => {
    expect(humanizeFinishLabel("FAB-CAN-WHI")).toBe("Canvas White");
    expect(humanizeFinishLabel("Matte Black")).toBe("Matte Black");
    expect(humanizeFinishLabel("abcdef0123456789abcdef0123456789")).toBeNull();
    expect(humanizeFinishLabel("https://app.katanamrp.com/sales_order/1")).toBeNull();
  });

  it("builds line cards with human finish specs only", () => {
    const cards = buildCockpitLineCards({
      lines: [
        {
          name: "Strike Lounge Chair",
          sku: "STRIKE-CHAIR",
          qty: 1,
          finishes: {
            powder: "Matte Black",
            fabric: "FAB-CAN-WHI",
            junk: "abcdef0123456789abcdef0123456789",
          },
          rawMeta: [{ key: "hash", value: "secret" }],
        },
      ],
    });
    expect(cards).toHaveLength(1);
    expect(cards[0]!.finishes.map((f) => f.displayName).sort()).toEqual([
      "Canvas White",
      "Matte Black",
    ]);
    expect(JSON.stringify(cards)).not.toContain("secret");
    expect(JSON.stringify(cards)).not.toContain("katanamrp");
  });
});

describe("4-step MO stepper", () => {
  it("projects labeled steps + percent from mo_progress", () => {
    const progress = deriveMoStepperProgress({ moStatus: "IN_PROGRESS" });
    const stepper = buildCockpitMoStepper(progress);
    expect(stepper.steps).toHaveLength(4);
    expect(stepper.steps.map((s) => s.label)).toEqual([
      "Materials Allocated",
      "Frame Fabrication & Powder Coat",
      "Cushion Cut & Sew",
      "Final Assembly & QC",
    ]);
    expect(stepper.percent).toBe(progress.percent);
    expect(stepper.steps[0]!.status).toBe("done");
    expect(stepper.steps[1]!.status).toBe("active");
  });

  it("falls back to materials-active when mo_progress is null", () => {
    const stepper = buildCockpitMoStepper(null);
    expect(stepper.percent).toBe(0);
    expect(stepper.currentKey).toBe("materials_allocated");
    expect(stepper.steps[0]!.status).toBe("active");
  });
});

describe("fulfillment + SLA + CRM badges", () => {
  it("distinguishes FEDEX_LTL vs FACTORY_DELIVERY_TEAM vs pickups", () => {
    expect(buildCockpitFulfillmentBadge("FEDEX_LTL").kind).toBe("fedex_ltl");
    expect(buildCockpitFulfillmentBadge("FACTORY_DELIVERY_TEAM").kind).toBe(
      "factory_delivery",
    );
    expect(buildCockpitFulfillmentBadge("SCOTTSDALE_PICKUP").kind).toBe(
      "scottsdale_pickup",
    );
    expect(buildCockpitFulfillmentBadge("SOLANA_BEACH_PICKUP").kind).toBe(
      "solana_beach_pickup",
    );
    expect(buildCockpitFulfillmentBadge("FACTORY_WILL_CALL_PHOENIX").kind).toBe(
      "factory_will_call_phoenix",
    );
    expect(buildCockpitFulfillmentBadge("SCOTTSDALE_PICKUP").label).toBe(
      "Scottsdale Pickup",
    );
    expect(buildCockpitFulfillmentBadge("SOLANA_BEACH_PICKUP").label).toBe(
      "Solana Beach Pickup",
    );
    expect(buildCockpitFulfillmentBadge("FACTORY_WILL_CALL_PHOENIX").label).toMatch(
      /Will Call/i,
    );
  });

  it("surfaces VIP / Trade / swatch badges for finish mismatch checks", () => {
    const badges = buildCockpitCrmBadges({
      isVip: true,
      isTradeOrDesigner: true,
      isRepeatBuyer: true,
      swatchTags: ["Swatch Requested"],
    });
    expect(badges.map((b) => b.key)).toEqual(["vip", "trade", "repeat", "swatch"]);
  });

  it("sets Needs Attention when detail.needsAttention is true", () => {
    const vm = buildCockpitViewModel(detailFixture({ needsAttention: true }));
    expect(vm.needsAttentionLabel).toBe("Needs Attention");
    expect(vm.katanaStaffUiHref).toBeNull();
    expect(vm.title).toContain("WOO-#10042");
    expect(vm.fulfillment.kind).toBe("fedex_ltl");
    expect(vm.lines[0]!.finishes.some((f) => f.displayName === "Canvas White")).toBe(
      true,
    );
  });
});

describe("cockpit UI wiring (smoke)", () => {
  it("renders stepper, line cards, and fulfillment badge without Katana UI links", () => {
    const cockpit = read("src/app/embed/orders/LiveOrdersCockpit.tsx");
    expect(cockpit).toContain("mo-progress-stepper");
    expect(cockpit).toContain("cockpit-line-cards");
    expect(cockpit).toContain("fulfillment-mode-badge");
    expect(cockpit).toContain("needs-attention-badge");
    expect(cockpit).toContain("needsAttentionLabel");
    expect(cockpit).not.toContain("katanamrp.com");
    expect(cockpit).not.toContain("app.katana");
  });

  it("portal mounts LiveOrdersCockpit for the selected mirror", () => {
    const portal = read("src/app/embed/orders/LiveOrdersPortal.tsx");
    expect(portal).toContain("LiveOrdersCockpit");
    expect(portal).toContain("loadDetail");
  });
});
