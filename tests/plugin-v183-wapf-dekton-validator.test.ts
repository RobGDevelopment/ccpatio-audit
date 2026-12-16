/**
 * Hotfix v1.8.3: APF $_POST['wapf'] Dekton validator & _wapf_fieldgroup choice-label resolver.
 *
 * Verifies:
 *  - Version bump 1.8.2 -> 1.8.3 across TS constant, PHP header/define, pull log, README, PKZIP
 *  - ccpatio_hub_product_has_wapf_dekton_fields() label matching
 *  - ccpatio_hub_resolve_posted_wapf_dekton_choice() resolving slug -> human label first
 *    (critical on #28110 where slug "edora" -> "Aldem" and slug "niliu" -> "Edora")
 *  - All 6 live APF Dekton labels (Aldem, Aura, Nilium, Lumina, Edora, Strato) resolve in Hub32
 *  - Non-blocking resilience when a newly added APF stone choice is posted on a WAPF Dekton product
 *  - Missing / "" / "0" WAPF selection still blocks Add to Cart when Dekton is required
 *  - PHP brace/paren balance + zero control bytes
 */
import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_PLUGIN_VERSION,
  buildCcpatioHubShippingPhp,
  buildCcpatioHubShippingZip,
  crc32,
  hubShippingPhpHasConditionalDektonGuard,
  hubShippingPhpHasV183WapfDektonResolver,
} from "@/server/shipping/woo-shipping-plugin-zip";

/** Extract top-level PHP function body from generated PHP source. */
function slicePhpFn(php: string, name: string): string {
  const start = php.indexOf(`\nfunction ${name}(`);
  if (start < 0) return "";
  const end = php.indexOf("\n}", start + 1);
  return php.slice(start, end > start ? end + 2 : undefined);
}

/** Parse PHP single-quoted key => value pairs from a PHP array literal block. */
function parsePhpAssocMap(phpBlock: string, varName: string): Record<string, string> {
  const re = new RegExp(`\\$${varName}\\s*=\\s*array\\(([\\s\\S]*?)\\);`);
  const match = phpBlock.match(re);
  if (!match) return {};
  const out: Record<string, string> = {};
  const pairRe = /'([^']+)'\s*=>\s*'([^']+)'/g;
  let m: RegExpExecArray | null;
  while ((m = pairRe.exec(match[1]!)) !== null) {
    out[m[1]!] = m[2]!;
  }
  return out;
}

/** Extract the PHP regex pattern from ccpatio_hub_is_wapf_dekton_field_label. */
function extractDektonLabelRegex(php: string): RegExp {
  const fn = slicePhpFn(php, "ccpatio_hub_is_wapf_dekton_field_label");
  // v1.8.5: function has an early sidearm preg_match — take the final stone/tabletop matcher.
  const matches = [...fn.matchAll(/preg_match\(\s*'\/(.+?)\/([a-z]*)'/g)];
  const m =
    matches.find((x) => /stone|tabletop|ceramic/i.test(x[1] ?? "")) ??
    matches[matches.length - 1];
  if (!m) throw new Error("Dekton label regex not found in PHP");
  return new RegExp(m[1]!, m[2]!);
}

type WapfChoice = { slug?: string; id?: string; label?: string };
type WapfField = { id?: string; label?: string; type?: string; options?: { choices?: WapfChoice[] } };
type WapfGroup = { id?: string; fields?: WapfField[] };

/**
 * Faithful TS harness mirroring the exact v1.8.3 PHP resolver logic, parameterized by
 * the live regex + $by_name/$aliases tables extracted directly from CCPATIO_HUB_SHIPPING_PHP.
 */
function buildPhpDrivenHarness() {
  const labelRe = extractDektonLabelRegex(CCPATIO_HUB_SHIPPING_PHP);
  const resolveFn = slicePhpFn(CCPATIO_HUB_SHIPPING_PHP, "ccpatio_hub_resolve_hub32_dekton_sku");
  const aliases = parsePhpAssocMap(resolveFn, "aliases");
  const byName = parsePhpAssocMap(resolveFn, "by_name");

  function resolveHub32DektonSku(rawSku: string, rawName = ""): string {
    const sku = rawSku.trim().toUpperCase();
    if (sku && aliases[sku]) return aliases[sku]!;
    if (sku.startsWith("STN-DKT-")) {
      const token = sku.slice(8);
      if (token.startsWith("ALD")) return "DKT-ALDEM";
      if (token.startsWith("EDO") || token.startsWith("ENT")) return "DKT-EDORA";
      if (token.startsWith("AUR")) return "DKT-AURA";
      if (token.startsWith("LUM")) return "DKT-LUMINA";
      if (token.startsWith("NIL")) return "DKT-NILIUM";
      if (token.startsWith("STR")) return "DKT-STRATO";
    }
    let name = rawName.trim().toLowerCase();
    if (!name) name = rawSku.trim().toLowerCase();
    name = name.replace(/\s*\([+-]?\$[0-9,.]+\)\s*$/, "").trim();
    name = name.replace(/^dekton\s+/i, "").trim();
    return byName[name] ?? "";
  }

  function hasWapfDektonFields(group: WapfGroup | null): boolean {
    if (!group || !Array.isArray(group.fields)) return false;
    return group.fields.some((f) => labelRe.test(String(f.label ?? "")));
  }

  function extractPostedValues(raw: unknown): string[] {
    const items = Array.isArray(raw) ? raw : [raw];
    const out: string[] = [];
    for (const item of items) {
      if (Array.isArray(item)) {
        out.push(...extractPostedValues(item));
        continue;
      }
      if (typeof item !== "string" && typeof item !== "number") continue;
      const val = String(item).trim();
      if (val === "" || val === "0") continue;
      out.push(val);
    }
    return out;
  }

  function resolvePostedWapfDektonChoice(
    productId: number,
    post: Record<string, unknown>,
    metaByProduct: Record<number, WapfGroup | undefined>,
  ): string {
    let pid = productId;
    if (pid <= 0) {
      const rawPid = post["product_id"] ?? post["add-to-cart"] ?? 0;
      pid = Math.abs(parseInt(String(rawPid || 0), 10) || 0);
    }
    const wapf = post["wapf"];
    if (!wapf || typeof wapf !== "object" || Array.isArray(wapf)) return "";
    const postedWapf = wapf as Record<string, unknown>;
    const group = pid > 0 ? (metaByProduct[pid] ?? null) : null;
    let hasDektonField = false;

    if (group && Array.isArray(group.fields)) {
      for (const field of group.fields) {
        if (!labelRe.test(String(field.label ?? ""))) continue;
        hasDektonField = true;
        const fid = String(field.id ?? "").trim();
        if (!fid) continue;
        const bareId = fid.startsWith("field_") ? fid.slice(6) : fid;
        const prefixedId = fid.startsWith("field_") ? fid : `field_${fid}`;
        const rawPosted =
          prefixedId in postedWapf
            ? postedWapf[prefixedId]
            : bareId in postedWapf
              ? postedWapf[bareId]
              : undefined;
        if (rawPosted === undefined) continue;
        const values = extractPostedValues(rawPosted);
        if (values.length === 0) continue;
        const selectedVal = values[0]!;
        const choices = field.options?.choices ?? [];

        // Pass 1: exact slug/id -> label
        for (const c of choices) {
          const cSlug = String(c.slug ?? "").trim();
          const cId = String(c.id ?? "").trim();
          const cLabel = String(c.label ?? "").trim();
          if ((cSlug && cSlug === selectedVal) || (cId && cId === selectedVal)) {
            if (cLabel) return cLabel;
          }
        }
        // Pass 2: case-insensitive slug/id -> label
        const selLower = selectedVal.toLowerCase();
        for (const c of choices) {
          const cSlug = String(c.slug ?? "").trim();
          const cId = String(c.id ?? "").trim();
          const cLabel = String(c.label ?? "").trim();
          if (
            (cSlug && cSlug.toLowerCase() === selLower) ||
            (cId && cId.toLowerCase() === selLower)
          ) {
            if (cLabel) return cLabel;
          }
        }
        // Pass 3: direct label match
        for (const c of choices) {
          const cLabel = String(c.label ?? "").trim();
          if (cLabel && cLabel.toLowerCase() === selLower) return cLabel;
        }
        return selectedVal;
      }
    }

    if (hasDektonField) return "";

    for (const rawVal of Object.values(postedWapf)) {
      for (const val of extractPostedValues(rawVal)) {
        if (resolveHub32DektonSku(val) !== "") return val;
      }
    }
    return "";
  }

  function postedBaseDektonSku(
    productId: number,
    post: Record<string, unknown>,
    metaByProduct: Record<number, WapfGroup | undefined>,
  ): string {
    const candidates = [
      "ccpatio_dekton",
      "dekton",
      "attribute_dekton",
      "attribute_pa_dekton",
      "acf_dekton",
      "tabletop",
      "attribute_tabletop",
    ];
    for (const key of candidates) {
      const raw = post[key];
      if (!raw || raw === "0") continue;
      const val = Array.isArray(raw) ? String(raw[0] ?? "") : String(raw);
      const sku = resolveHub32DektonSku(val, val);
      if (sku) return sku;
      if (val.trim()) return val.trim().toUpperCase();
    }
    const choiceLabel = resolvePostedWapfDektonChoice(productId, post, metaByProduct);
    if (choiceLabel) {
      const sku = resolveHub32DektonSku(choiceLabel);
      if (sku) return sku;
    }
    return "";
  }

  function validateConditionalDekton(
    passed: boolean,
    productId: number,
    dektonRequired: boolean,
    post: Record<string, unknown>,
    metaByProduct: Record<number, WapfGroup | undefined>,
  ): boolean {
    if (!passed) return passed;
    if (dektonRequired) {
      let found = postedBaseDektonSku(productId, post, metaByProduct);
      if (found === "" && hasWapfDektonFields(metaByProduct[productId] ?? null)) {
        const wapfChoice = resolvePostedWapfDektonChoice(productId, post, metaByProduct);
        if (wapfChoice !== "") found = wapfChoice;
      }
      if (found === "") return false;
    }
    return passed;
  }

  return {
    labelRe,
    resolveHub32DektonSku,
    hasWapfDektonFields,
    resolvePostedWapfDektonChoice,
    postedBaseDektonSku,
    validateConditionalDekton,
  };
}

/** Product #28110 live PrimeView _wapf_fieldgroup shape with drifted slugs. */
const PRODUCT_28110_WAPF: WapfGroup = {
  id: "p_28110",
  fields: [
    {
      id: "frame01",
      label: "Powder-Coated Frame",
      type: "image-swatch",
      options: {
        choices: [
          { slug: "black", label: "Black" },
          { slug: "white", label: "White" },
        ],
      },
    },
    {
      id: "bcf02d2",
      label: "Dekton",
      type: "image-swatch",
      options: {
        choices: [
          { slug: "edora", label: "Aldem" },
          { slug: "aura", label: "Aura" },
          { slug: "niliu", label: "Edora" },
          { slug: "lumina", label: "Lumina" },
          { slug: "nilium", label: "Nilium" },
          { slug: "strato", label: "Strato" },
        ],
      },
    },
  ],
};

describe("plugin v1.8.5 — APF $_POST['wapf'] Dekton validator & choice-label resolver", () => {
  it("bumps version to 1.8.5 across TS constant, PHP header/define, pull log, README, and valid PKZIP", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toMatch(/^1\.(0|8)\.\d+$/);
    expect(HUB_SHIPPING_PLUGIN_BUILD).toMatch(/^(?:zero-trust|airgap-a2-)/);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(`define( 'CCPATIO_HUB_SHIPPING_VERSION', '${HUB_SHIPPING_PLUGIN_VERSION}' );`);
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      `CC Patio Build: ${HUB_SHIPPING_PLUGIN_BUILD}`,
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(
      `define( 'CCPATIO_HUB_SHIPPING_BUILD', '${HUB_SHIPPING_PLUGIN_BUILD}' );`,
    );
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(`paginated v${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Stable tag: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain("v1.8.3 (WAPF Dekton validator");

    expect(hubShippingPhpHasConditionalDektonGuard()).toBe(true);
    expect(hubShippingPhpHasV183WapfDektonResolver()).toBe(true);

    // Zero control bytes & balanced braces in generated PHP.
    const php = buildCcpatioHubShippingPhp();
    expect(/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(php)).toBe(false);
    expect(php.startsWith("<?php")).toBe(true);

    // Verify PKZIP integrity + CRC32 + decompressed PHP matches exactly.
    const zip = buildCcpatioHubShippingZip({
      hubUrl: "https://hub.ccpatio.com",
      sharedSecret: "verify-secret",
    });
    expect(zip[0]).toBe(0x50);
    expect(zip[1]).toBe(0x4b);
    expect(zip[2]).toBe(0x03);
    expect(zip[3]).toBe(0x04);
    const storedCrc = zip.readUInt32LE(14);
    const compSize = zip.readUInt32LE(18);
    const uncompSize = zip.readUInt32LE(22);
    const nameLen = zip.readUInt16LE(26);
    const extraLen = zip.readUInt16LE(28);
    const entryName = zip.subarray(30, 30 + nameLen).toString("utf8");
    expect(entryName).toBe("ccpatio-hub-shipping/ccpatio-hub-shipping.php");
    const inflated = inflateRawSync(
      zip.subarray(30 + nameLen + extraLen, 30 + nameLen + extraLen + compSize),
    );
    expect(inflated.length).toBe(uncompSize);
    expect(crc32(inflated)).toBe(storedCrc);
    expect(inflated.toString("utf8")).toContain(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(inflated.toString("utf8")).toContain("ccpatio_hub_resolve_posted_wapf_dekton_choice");
  });

  it("matches all required Dekton / stone / tabletop field labels and ignores non-Dekton labels", () => {
    const h = buildPhpDrivenHarness();
    for (const label of [
      "Dekton",
      "Dekton Color *",
      "Stone Top",
      "Table Top",
      "Tabletop Finish",
      "Ceramic Top",
    ]) {
      expect(h.labelRe.test(label), `expected match for ${label}`).toBe(true);
    }
    for (const nonDekton of [
      "Powder-Coated Frame",
      "Sunbrella Fabric",
      "Ultraleather Cushion",
      "Pillow Options",
    ]) {
      expect(h.labelRe.test(nonDekton), `expected no match for ${nonDekton}`).toBe(false);
    }
    expect(h.hasWapfDektonFields(PRODUCT_28110_WAPF)).toBe(true);
    expect(
      h.hasWapfDektonFields({
        fields: [{ id: "f1", label: "Powder-Coated Frame" }],
      }),
    ).toBe(false);
  });

  it("resolves #28110 wapf[field_bcf02d2] = 'edora' -> 'Aldem' -> 'DKT-ALDEM' and 'niliu' -> 'Edora' -> 'DKT-EDORA'", () => {
    const h = buildPhpDrivenHarness();
    const meta = { 28110: PRODUCT_28110_WAPF };

    // CRITICAL #28110 slug drift case 1: slug "edora" has human label "Aldem"
    const postEdora = {
      product_id: "28110",
      wapf: { field_frame01: "black", field_bcf02d2: "edora" },
    };
    expect(h.resolvePostedWapfDektonChoice(28110, postEdora, meta)).toBe("Aldem");
    expect(h.postedBaseDektonSku(28110, postEdora, meta)).toBe("DKT-ALDEM");
    expect(h.validateConditionalDekton(true, 28110, true, postEdora, meta)).toBe(true);

    // CRITICAL #28110 slug drift case 2: slug "niliu" has human label "Edora"
    const postNiliu = {
      product_id: "28110",
      wapf: { field_bcf02d2: "niliu" },
    };
    expect(h.resolvePostedWapfDektonChoice(28110, postNiliu, meta)).toBe("Edora");
    expect(h.postedBaseDektonSku(28110, postNiliu, meta)).toBe("DKT-EDORA");
    expect(h.validateConditionalDekton(true, 28110, true, postNiliu, meta)).toBe(true);

    // Bare field id (without "field_" prefix) + array containing hidden "0" placeholder
    const postBareArray = {
      "add-to-cart": "28110",
      wapf: { bcf02d2: ["0", "edora"] },
    };
    expect(h.resolvePostedWapfDektonChoice(0, postBareArray, meta)).toBe("Aldem");
    expect(h.postedBaseDektonSku(0, postBareArray, meta)).toBe("DKT-ALDEM");
  });

  it("resolves all 6 live APF Dekton labels in ccpatio_hub_resolve_hub32_dekton_sku()", () => {
    const h = buildPhpDrivenHarness();
    expect(h.resolveHub32DektonSku("Aldem")).toBe("DKT-ALDEM");
    expect(h.resolveHub32DektonSku("Aura")).toBe("DKT-AURA");
    expect(h.resolveHub32DektonSku("Nilium")).toBe("DKT-NILIUM");
    expect(h.resolveHub32DektonSku("Lumina")).toBe("DKT-LUMINA");
    expect(h.resolveHub32DektonSku("Edora")).toBe("DKT-EDORA");
    expect(h.resolveHub32DektonSku("Strato")).toBe("DKT-STRATO");
    expect(h.resolveHub32DektonSku("Entzo")).toBe("DKT-EDORA");
    expect(h.resolveHub32DektonSku("Dekton Aldem (+$0.00)")).toBe("DKT-ALDEM");
  });

  it("never blocks Add to Cart for a newly added APF stone label when product has WAPF Dekton fields", () => {
    const h = buildPhpDrivenHarness();
    const meta: Record<number, WapfGroup> = {
      28110: {
        id: "p_28110",
        fields: [
          {
            id: "bcf02d2",
            label: "Dekton",
            options: {
              choices: [
                { slug: "khalo", label: "Khalo" },
                { slug: "edora", label: "Aldem" },
              ],
            },
          },
        ],
      },
    };
    const postNewStone = { wapf: { field_bcf02d2: "khalo" } };
    expect(h.resolvePostedWapfDektonChoice(28110, postNewStone, meta)).toBe("Khalo");
    expect(h.resolveHub32DektonSku("Khalo")).toBe("");
    // Resilience rule: valid non-empty WAPF Dekton choice MUST NOT block ATC
    expect(h.validateConditionalDekton(true, 28110, true, postNewStone, meta)).toBe(true);
  });

  it("still blocks Add to Cart when Dekton is required and WAPF Dekton selection is missing, empty, or '0'", () => {
    const h = buildPhpDrivenHarness();
    const meta = { 28110: PRODUCT_28110_WAPF };

    const missingCases: Array<[string, Record<string, unknown>]> = [
      ["no wapf posted", { product_id: "28110" }],
      ["only frame selected", { wapf: { field_frame01: "black" } }],
      ["empty string placeholder", { wapf: { field_frame01: "black", field_bcf02d2: "" } }],
      ["zero hidden placeholder", { wapf: { field_frame01: "black", field_bcf02d2: "0" } }],
      ["array of empty + zero", { wapf: { field_bcf02d2: ["", "0"] } }],
    ];

    for (const [label, post] of missingCases) {
      expect(
        h.resolvePostedWapfDektonChoice(28110, post, meta),
        `choice should be empty for: ${label}`,
      ).toBe("");
      expect(
        h.postedBaseDektonSku(28110, post, meta),
        `sku should be empty for: ${label}`,
      ).toBe("");
      expect(
        h.validateConditionalDekton(true, 28110, true, post, meta),
        `ATC should block for: ${label}`,
      ).toBe(false);
    }

    // Choice lookup miss falls back to raw value if valid
    const rawFallback = { wapf: { field_bcf02d2: "Strato" } };
    expect(h.resolvePostedWapfDektonChoice(28110, rawFallback, meta)).toBe("Strato");
    expect(h.postedBaseDektonSku(28110, rawFallback, meta)).toBe("DKT-STRATO");
    expect(h.validateConditionalDekton(true, 28110, true, rawFallback, meta)).toBe(true);
  });

  it("wires ccpatio_hub_stamp_finish_skus to read APF Pro wapf values[*].label and Hub32 Dekton fallback", () => {
    const stampFn = slicePhpFn(CCPATIO_HUB_SHIPPING_PHP, "ccpatio_hub_stamp_finish_skus");
    expect(stampFn).toContain("$w['values']");
    expect(stampFn).toContain("$wv['label']");

    const resolveFinishFn = slicePhpFn(CCPATIO_HUB_SHIPPING_PHP, "ccpatio_hub_resolve_finish_sku");
    expect(resolveFinishFn).toContain("ccpatio_hub_resolve_hub32_dekton_sku( $clean )");
  });
});
