import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  canMutateKatanaCatalog,
  catalogPublishModeLabel,
  getCatalogPublishMode,
} from "@/server/pipeline/catalog-mode";
import {
  channelSyncIsCurrent,
  hashChannelPayload,
} from "@/server/mdm/channel-sync";

const KEYS = ["CATALOG_PUBLISH_MODE", "ORDER_PIPELINE_MODE", "KATANA_E2E_MIRROR"] as const;
type EnvKey = (typeof KEYS)[number];
let saved: Record<EnvKey, string | undefined>;

/** Sets exactly these keys; any key left out is deleted (never the string "undefined"). */
function setEnv(values: Partial<Record<EnvKey, string>>) {
  for (const key of KEYS) {
    const value = values[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

beforeEach(() => {
  saved = {
    CATALOG_PUBLISH_MODE: process.env.CATALOG_PUBLISH_MODE,
    ORDER_PIPELINE_MODE: process.env.ORDER_PIPELINE_MODE,
    KATANA_E2E_MIRROR: process.env.KATANA_E2E_MIRROR,
  };
});

afterEach(() => {
  setEnv(
    Object.fromEntries(
      KEYS.filter((k) => saved[k] !== undefined).map((k) => [k, saved[k] as string]),
    ) as Partial<Record<EnvKey, string>>,
  );
});

describe("catalog publish mode (Tier 1.2 + Phase 0 P0.3)", () => {
  it("defaults to log when nothing is set", () => {
    setEnv({});
    expect(getCatalogPublishMode()).toBe("log");
    expect(canMutateKatanaCatalog()).toBe(false);
  });

  it("P0.3: unset CATALOG_PUBLISH_MODE never inherits ORDER_PIPELINE_MODE=live", () => {
    setEnv({ ORDER_PIPELINE_MODE: "live" });
    expect(getCatalogPublishMode()).toBe("log");
    expect(canMutateKatanaCatalog()).toBe(false);
  });

  it.each(["", "   ", "approve", "LIVE-ish", "true", "1"])(
    "P0.3: CATALOG_PUBLISH_MODE=%j with ORDER_PIPELINE_MODE=live is log",
    (raw) => {
      setEnv({ CATALOG_PUBLISH_MODE: raw, ORDER_PIPELINE_MODE: "live" });
      expect(getCatalogPublishMode()).toBe("log");
      expect(canMutateKatanaCatalog()).toBe(false);
    },
  );

  it("honors CATALOG_PUBLISH_MODE=live over order log (case/space tolerant)", () => {
    setEnv({ CATALOG_PUBLISH_MODE: " LIVE ", ORDER_PIPELINE_MODE: "log" });
    expect(getCatalogPublishMode()).toBe("live");
    expect(canMutateKatanaCatalog()).toBe(true);
  });

  it("KATANA_E2E_MIRROR=true still allows mutations while the mode reads log", () => {
    setEnv({ KATANA_E2E_MIRROR: "true" });
    expect(getCatalogPublishMode()).toBe("log");
    expect(canMutateKatanaCatalog()).toBe(true);
    expect(catalogPublishModeLabel()).toBe("e2e-mirror (catalog mutations allowed)");
  });

  it("catalog-mode code never reads ORDER_PIPELINE_MODE", () => {
    const src = readFileSync(path.join(process.cwd(), "src/server/pipeline/catalog-mode.ts"), "utf8");
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(code).not.toMatch(/ORDER_PIPELINE_MODE/);
  });
});

describe("channel_sync payload hash (Tier 1.3)", () => {
  it("hashes stably and matches current success rows", () => {
    const a = hashChannelPayload({ sku: "FIN-X", rows: 2 });
    const b = hashChannelPayload({ sku: "FIN-X", rows: 2 });
    const c = hashChannelPayload({ sku: "FIN-X", rows: 3 });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(channelSyncIsCurrent({ status: "success", payload_hash: a }, a)).toBe(
      true,
    );
    expect(channelSyncIsCurrent({ status: "success", payload_hash: a }, c)).toBe(
      false,
    );
    expect(channelSyncIsCurrent({ status: "failed", payload_hash: a }, a)).toBe(
      false,
    );
  });
});
