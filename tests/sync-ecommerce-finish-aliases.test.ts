import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import { describe, expect, it } from "vitest";
import { inArray } from "drizzle-orm";
import {
  ecommerceFinishAliasRecords,
  ECOMMERCE_32_FINISHES,
  resolveEcommerceFinishSku,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  buildEcommerceFinishAliasSyncPlan,
  expectedDektonEntzoNiliumAliases,
  planEcommerceFinishAliasSync,
  ROSTER_ALIAS_REASON_PREFIX,
} from "@/server/ecommerce/sync-ecommerce-finish-aliases";

const HAS_DB = Boolean(
  process.env.DATABASE_URL?.trim() || process.env.POSTGRES_URL?.trim(),
);

describe("ecommerceFinishAliasRecords → sku_aliases parity", () => {
  it("emits unique alias→canonical pairs for every roster alias", () => {
    const records = ecommerceFinishAliasRecords();
    expect(records.length).toBeGreaterThan(20);
    const seen = new Set<string>();
    for (const r of records) {
      expect(r.aliasSku).toBe(r.aliasSku.toUpperCase());
      expect(r.canonicalSku).toMatch(/^(DKT|FAB|PWD)-/);
      expect(r.reason.startsWith(ROSTER_ALIAS_REASON_PREFIX)).toBe(true);
      expect(seen.has(r.aliasSku), `duplicate alias ${r.aliasSku}`).toBe(false);
      seen.add(r.aliasSku);
    }
  });

  it("includes Dekton STN-DKT-EDORA / STN-DKT-NILIUM and Entzo bridges → DKT-*", () => {
    const records = ecommerceFinishAliasRecords();
    const byAlias = new Map(records.map((r) => [r.aliasSku, r.canonicalSku]));
    expect(byAlias.get("STN-DKT-EDORA")).toBe("DKT-EDORA");
    expect(byAlias.get("STN-DKT-ENTZO")).toBe("DKT-EDORA");
    expect(byAlias.get("DKT-ENTZO")).toBe("DKT-EDORA");
    expect(byAlias.get("STN-DKT-NILIUM")).toBe("DKT-NILIUM");
    expect(byAlias.get("STN-DKT-EDO1.2")).toBe("DKT-EDORA");
    expect(byAlias.get("STN-DKT-NIL2.0")).toBe("DKT-NILIUM");

    const edora = ECOMMERCE_32_FINISHES.find((f) => f.sku === "DKT-EDORA");
    expect(edora?.displayName).toBe("Entzo");
    expect(resolveEcommerceFinishSku("STN-DKT-EDORA")).toBe("DKT-EDORA");
    expect(resolveEcommerceFinishSku("STN-DKT-NILIUM")).toBe("DKT-NILIUM");
  });

  it("includes Ultraleather fabric alias bridges", () => {
    const byAlias = new Map(
      ecommerceFinishAliasRecords().map((r) => [r.aliasSku, r.canonicalSku]),
    );
    expect(byAlias.get("ULT-BEACON")).toBe("FAB-BEA-ULT");
    expect(byAlias.get("ULT-SNOWCAP")).toBe("FAB-SNO-CAP");
    expect(byAlias.get("ULT-SAVANNA")).toBe("FAB-SAV-ULT");
    expect(byAlias.get("FAB-UL-BEA")).toBe("FAB-BEA-ULT");
  });
});

describe("planEcommerceFinishAliasSync", () => {
  const sample = ecommerceFinishAliasRecords().filter((r) =>
    ["STN-DKT-EDORA", "STN-DKT-NILIUM", "ULT-BEACON", "FAB-BEA-BEA", "PWD-BEIGE"].includes(
      r.aliasSku,
    ),
  );

  it("plans inserts for missing aliases when canonicals exist", () => {
    const plan = planEcommerceFinishAliasSync({
      records: sample,
      existingAliases: new Map(),
      existingCanonicals: new Set([
        "DKT-EDORA",
        "DKT-NILIUM",
        "FAB-BEA-ULT",
        "PWD-LITE-BEIGE",
      ]),
      activeMappingAliasSkus: new Set(["FAB-BEA-BEA"]),
    });
    expect(plan.counts.insert).toBeGreaterThanOrEqual(3);
    expect(
      plan.rows.find((r) => r.aliasSku === "STN-DKT-EDORA")?.action,
    ).toBe("insert");
    expect(
      plan.rows.find((r) => r.aliasSku === "FAB-BEA-BEA")?.action,
    ).toBe("skip_active_mapping_collision");
  });

  it("noops when alias already maps to the roster canonical", () => {
    const plan = planEcommerceFinishAliasSync({
      records: sample.filter((r) => r.aliasSku === "STN-DKT-EDORA"),
      existingAliases: new Map([
        [
          "STN-DKT-EDORA",
          {
            canonicalSku: "DKT-EDORA",
            reason: `${ROSTER_ALIAS_REASON_PREFIX}Entzo`,
          },
        ],
      ]),
      existingCanonicals: new Set(["DKT-EDORA"]),
      activeMappingAliasSkus: new Set(),
    });
    expect(plan.counts.noop).toBe(1);
    expect(plan.counts.insert).toBe(0);
  });

  it("updates roster-owned aliases that point at the wrong canonical", () => {
    const plan = planEcommerceFinishAliasSync({
      records: sample.filter((r) => r.aliasSku === "STN-DKT-NILIUM"),
      existingAliases: new Map([
        [
          "STN-DKT-NILIUM",
          {
            canonicalSku: "DKT-ALDEM",
            reason: `${ROSTER_ALIAS_REASON_PREFIX}stale`,
          },
        ],
      ]),
      existingCanonicals: new Set(["DKT-NILIUM", "DKT-ALDEM"]),
      activeMappingAliasSkus: new Set(),
    });
    expect(plan.counts.update).toBe(1);
    expect(plan.rows[0]?.existingCanonical).toBe("DKT-ALDEM");
  });

  it("skips when canonical is missing from sku_mappings", () => {
    const plan = planEcommerceFinishAliasSync({
      records: sample.filter((r) => r.aliasSku === "STN-DKT-EDORA"),
      existingAliases: new Map(),
      existingCanonicals: new Set(),
      activeMappingAliasSkus: new Set(),
    });
    expect(plan.counts.skip_missing_canonical).toBe(1);
  });

  it("expectedDektonEntzoNiliumAliases covers EDORA/ENTZO/NILIUM bridges", () => {
    const spot = expectedDektonEntzoNiliumAliases();
    const aliases = spot.map((s) => s.aliasSku);
    expect(aliases).toContain("STN-DKT-EDORA");
    expect(aliases).toContain("STN-DKT-ENTZO");
    expect(aliases).toContain("STN-DKT-NILIUM");
    expect(spot.every((s) => s.canonicalSku === "DKT-EDORA" || s.canonicalSku === "DKT-NILIUM")).toBe(
      true,
    );
  });
});

describe.runIf(HAS_DB)("sku_aliases DB re-seed parity", () => {
  it("plan is idempotent after sync (zero inserts/updates for writable aliases)", async () => {
    const plan = await buildEcommerceFinishAliasSyncPlan();
    expect(plan.counts.insert).toBe(0);
    expect(plan.counts.update).toBe(0);
    expect(plan.counts.skip_missing_canonical).toBe(0);
  });

  it("spot-checks STN-DKT-EDORA / STN-DKT-NILIUM / Ultraleather in sku_aliases", async () => {
    const { getDb, closeDb } = await import("@/server/db/client");
    const { sku_aliases } = await import("@/server/db/schema");
    const db = getDb();
    try {
      const spot = [
        "STN-DKT-EDORA",
        "STN-DKT-ENTZO",
        "STN-DKT-NILIUM",
        "ULT-BEACON",
        "ULT-SNOWCAP",
      ];
      const rows = await db
        .select({
          alias: sku_aliases.alias_sku,
          canonical: sku_aliases.canonical_sku,
        })
        .from(sku_aliases)
        .where(inArray(sku_aliases.alias_sku, spot));
      const byAlias = new Map(rows.map((r) => [r.alias, r.canonical]));
      expect(byAlias.get("STN-DKT-EDORA")).toBe("DKT-EDORA");
      expect(byAlias.get("STN-DKT-ENTZO")).toBe("DKT-EDORA");
      expect(byAlias.get("STN-DKT-NILIUM")).toBe("DKT-NILIUM");
      expect(byAlias.get("ULT-BEACON")).toBe("FAB-BEA-ULT");
      expect(byAlias.get("ULT-SNOWCAP")).toBe("FAB-SNO-CAP");
    } finally {
      await closeDb();
    }
  });
});
