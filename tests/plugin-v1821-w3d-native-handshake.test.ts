/**
 * v1.8.21 W3D native handshake + prio-33 strip survival + V21-B dynamic Hub push.
 */
import { createHmac } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildCcpatioHubShippingPhp,
  CCPATIO_INLINE_NO_OPTIMIZE_ATTRS,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_PLUGIN_VERSION,
  V1818_FAB_ASSETS,
} from "../src/server/shipping/woo-shipping-plugin-zip";
import {
  fabTileInchesFromRegistry,
  isAllowedW3dTextureUrl,
  mergeW3dEffectiveRegistry,
  MOLDED_UNREGISTERED_LABELS,
  MOLDED_WHITE_STRIP_PRODUCT_IDS,
  PHASE1_52_PDP_IDS,
  W3D_ALLOWED_TEXTURE_HOSTS,
  W3D_SUPABASE_TEXTURE_HOST,
  W3D_SWATCH_REGISTRY,
  w3dActiveRegistryRows,
  w3dEffectiveRegistryHash,
  w3dSwatchRegistryHash,
} from "../src/server/shipping/w3d-swatch-registry-v1821";
import {
  EXPECTED_ASSET_VER,
  EXPECTED_BUILD,
  EXPECTED_HUB_VERSION,
} from "./helpers/expected-hub-version";

const php = buildCcpatioHubShippingPhp({
  hubUrl: "https://hub.ccpatio.com",
  sharedSecret: "v1821-handshake",
});

const TITLE_CASE = /^[A-Z][A-Za-z0-9]*(?: [A-Z][A-Za-z0-9]*)*$/;

function sliceFn(name: string): string {
  const start = php.indexOf(`function ${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  const next = php.indexOf("\nfunction ", start + 10);
  return php.slice(start, next > 0 ? next : start + 20_000);
}

describe("v1.8.21 registry SSOT", () => {
  it("has 32 unique Title Case rows with correct scales and FAB urls", () => {
    expect(W3D_SWATCH_REGISTRY).toHaveLength(32);
    const labels = W3D_SWATCH_REGISTRY.map((r) => r.label);
    expect(new Set(labels).size).toBe(32);
    for (const row of W3D_SWATCH_REGISTRY) {
      expect(row.label, row.label).toMatch(TITLE_CASE);
      if (row.group === "dekton") {
        expect(row.scale).toBeNull();
      } else {
        expect(Number.isFinite(row.scale)).toBe(true);
      }
      if (row.sku.startsWith("FAB-")) {
        expect(row.url).toBe(V1818_FAB_ASSETS[row.sku]!.texture);
      }
    }
    expect(w3dSwatchRegistryHash()).toBe(w3dSwatchRegistryHash());
    expect(PHASE1_52_PDP_IDS).toHaveLength(52);
    expect(MOLDED_UNREGISTERED_LABELS).toHaveLength(15);
    expect([...MOLDED_WHITE_STRIP_PRODUCT_IDS]).toEqual([28316, 28325, 28326, 28335]);
    expect(Object.keys(fabTileInchesFromRegistry())).toHaveLength(20);
  });

  it("dynamic overlay add/update/tombstone + effective hash (TS mirror)", () => {
    const base = mergeW3dEffectiveRegistry();
    expect(base).toHaveLength(32);
    const updated = mergeW3dEffectiveRegistry(W3D_SWATCH_REGISTRY, {
      Black: {
        label: "Black",
        url: "https://www.ccpatio.com/wp-content/uploads/2026/12/PWD-BLACK-black-45b5e83b-2048.jpg",
        scale: 14,
      },
      "New Fabric X": {
        label: "New Fabric X",
        group: "sunbrella",
        sku: "FAB-NEW-XXX",
        url: `https://${W3D_SUPABASE_TEXTURE_HOST}/storage/v1/object/public/product-images/finishes/FAB-NEW-XXX/texture-2048-aaaaaaaa.jpg`,
        scale: 12,
      },
      Bone: { label: "Bone", removed: true },
    });
    expect(updated).toHaveLength(33);
    const black = updated.find((r) => r.label === "Black");
    expect(black?.scale).toBe(14);
    const bone = updated.find((r) => r.label === "Bone");
    expect(bone?.removed).toBe(true);
    const active = w3dActiveRegistryRows(updated);
    expect(active.find((r) => r.label === "Bone")).toBeUndefined();
    expect(active.find((r) => r.label === "New Fabric X")).toBeTruthy();
    expect(active).toHaveLength(32);
    const h1 = w3dEffectiveRegistryHash(updated);
    const h2 = w3dEffectiveRegistryHash(updated);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(w3dSwatchRegistryHash());
  });

  it("URL host allowlist rejects non-ccpatio / non-project supabase hosts", () => {
    expect(W3D_ALLOWED_TEXTURE_HOSTS).toEqual([
      "www.ccpatio.com",
      "ccpatio.com",
      W3D_SUPABASE_TEXTURE_HOST,
    ]);
    expect(isAllowedW3dTextureUrl("https://www.ccpatio.com/a.jpg")).toBe(true);
    expect(isAllowedW3dTextureUrl("https://ccpatio.com/a.jpg")).toBe(true);
    expect(
      isAllowedW3dTextureUrl(`https://${W3D_SUPABASE_TEXTURE_HOST}/storage/v1/object/public/x.jpg`),
    ).toBe(true);
    expect(isAllowedW3dTextureUrl("http://www.ccpatio.com/a.jpg")).toBe(false);
    expect(isAllowedW3dTextureUrl("https://evil.example/a.jpg")).toBe(false);
    expect(isAllowedW3dTextureUrl("https://otherproject.supabase.co/a.jpg")).toBe(false);
  });
});

describe("v1.8.21 PHP contracts", () => {
  it("ships version/meta 1.8.21-airgap-a2-ux-polish", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe(EXPECTED_HUB_VERSION);
    expect(HUB_SHIPPING_PLUGIN_BUILD).toBe(EXPECTED_BUILD);
    expect(php).toContain(`Version: ${EXPECTED_HUB_VERSION}`);
    expect(php).toContain(
      `meta name="x-ccpatio-hub-build" content="${EXPECTED_HUB_VERSION}-${EXPECTED_BUILD}"`,
    );
    expect(php).toContain(`define( 'CCPATIO_HUB_SHIPPING_ASSET_VER', '${EXPECTED_ASSET_VER}' )`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Stable tag: ${EXPECTED_HUB_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`v${EXPECTED_HUB_VERSION} (airgap-a2-ux-polish):`);
  });

  it("exact active add_action priorities: wp_head 99 + wp_footer 33; no active wp_footer 99 duplicate", () => {
    expect(php).toMatch(
      /add_action\(\s*'wp_head',\s*function\(\)\{\s*ccpatio_hub_try_action\(\s*'ccpatio_hub_v1816_ux_polish_css_emit'\s*\);\s*\},\s*99\s*\)/,
    );
    const p33 = php.indexOf("}, 33 );");
    expect(p33).toBeGreaterThan(-1);
    const footerBlock = php.slice(Math.max(0, p33 - 1200), p33 + 10);
    expect(footerBlock).toContain("ccpatio_hub_legacy_w3d_swatch_guard");
    expect(footerBlock).toContain("ccpatio_hub_v1816_ux_polish");
    // v1815/v1819 contract anchor comment (slice boundary); no active wp_footer/99 registration.
    expect(php).toContain("// v1.8.16: emit UX polish on the SAME proven wp_footer/99 PDP path");
    expect(php).not.toMatch(
      /ccpatio_hub_try_action\(\s*'ccpatio_hub_legacy_w3d_swatch_guard'\s*\);\s*\},\s*99\s*\)/,
    );
    expect(php).not.toMatch(
      /add_action\(\s*'wp_footer',\s*function\(\)\{\s*ccpatio_hub_try_action\(\s*'ccpatio_hub_legacy_w3d_swatch_guard'/,
    );
    const footer99Active = [
      ...php.matchAll(/add_action\(\s*'wp_footer'[\s\S]{0,400}?,\s*99\s*\)/g),
    ].filter((m) => /ccpatio_hub_(legacy_w3d_swatch_guard|v1816_ux_polish)/.test(m[0]));
    expect(footer99Active).toHaveLength(0);
  });

  it("Gate-2: Legacy wp_footer/33 emits ux-polish once via guard only (no sibling double call)", () => {
    const p33 = php.indexOf("}, 33 );");
    expect(p33).toBeGreaterThan(-1);
    // Find the wp_footer/33 closure that owns the native/legacy dispatch.
    const footerStart = php.lastIndexOf("add_action( 'wp_footer'", p33);
    expect(footerStart).toBeGreaterThan(-1);
    const footer33 = php.slice(footerStart, p33 + 10);
    expect(footer33).toContain("ccpatio_hub_w3d_is_native");
    // Native branch: polish only.
    expect(footer33).toMatch(
      /if\s*\(\s*!\s*empty\(\s*\$native\['native'\]\s*\)\s*\)\s*\{[\s\S]*?ccpatio_hub_try_action\(\s*'ccpatio_hub_v1816_ux_polish'\s*\)[\s\S]*?return\s*;/,
    );
    // Legacy branch: guard once; no second try_action polish after the guard.
    const legacyHalf = footer33.slice(footer33.indexOf("return;"));
    expect(legacyHalf).toContain("ccpatio_hub_legacy_w3d_swatch_guard");
    expect(legacyHalf).not.toMatch(
      /ccpatio_hub_try_action\(\s*'ccpatio_hub_legacy_w3d_swatch_guard'[\s\S]*ccpatio_hub_try_action\(\s*'ccpatio_hub_v1816_ux_polish'/,
    );
    // Guard still calls polish exactly once (v1815 contract).
    const guard = sliceFn("ccpatio_hub_legacy_w3d_swatch_guard");
    const polishCalls = [...guard.matchAll(/ccpatio_hub_v1816_ux_polish\s*\(\s*\)/g)];
    expect(polishCalls).toHaveLength(1);
    expect(php).toContain('id="ccpatio-v1816-ux-polish"');
  });

  it("tombstone stores label+removed only (no 0.0 scale) and restore over tombstone requires url+scale", () => {
    const validate = sliceFn("ccpatio_hub_w3d_validate_swatch_push");
    expect(validate).toContain("'removed' => true");
    expect(validate).toContain("Tombstones store ONLY label + removed");
    // No float cast of scale on the removed path.
    expect(validate).not.toMatch(
      /if\s*\(\s*\$removed\s*\)[\s\S]{0,400}\(float\)\s*\$row\['scale'\]/,
    );
    expect(php).toContain("url and scale required when restoring a tombstoned label");
    expect(php).toContain("'removed' => true");
    // Tombstone merge stores only label + removed (no scale/url keys).
    expect(php).toMatch(
      /\$dyn\[\s*\$label\s*\]\s*=\s*array\(\s*'label'\s*=>\s*\$label\s*,\s*'removed'\s*=>\s*true\s*,?\s*\)/,
    );
  });

  it("HMAC auth reads dry_run only from signed JSON body (ignores unsigned query)", () => {
    expect(php).toContain("$via_admin = current_user_can( 'manage_woocommerce' )");
    expect(php).toContain("$dry = ! empty( $json['dry_run'] );");
    expect(php).toContain("dry_run ONLY from signed JSON body");
    // Admin path may still consult query; HMAC path must not OR get_param.
    const syncRoute = php.slice(
      php.indexOf("'/w3d-swatches/sync'"),
      php.indexOf("'/w3d-swatches/sync'") + 4500,
    );
    expect(syncRoute).toContain("if ( $via_admin )");
    expect(syncRoute).toMatch(
      /\$via_admin[\s\S]*?\$dry = ! empty\( \$json\['dry_run'\] \) \|\| \(bool\) \$req->get_param\( 'dry_run' \)/,
    );
    expect(syncRoute).toMatch(
      /else\s*\{\s*\$dry = ! empty\( \$json\['dry_run'\] \);\s*\}/,
    );
  });

  it("adapter shapes: ReflectionMethod/UnionType, Throwable, legacy2 notice, yardi4 args", () => {
    const adapter = sliceFn("ccpatio_hub_w3d_swatch_adapter");
    expect(adapter).toContain("ReflectionMethod");
    expect(php).toContain("ReflectionUnionType");
    expect(php).toContain("\\Throwable");
    expect(php).toContain(
      "PrimeView W3D_Swatches::upsert_swatch is the int-only build — update PrimeView; Hub stays in Legacy mode.",
    );
    expect(php).toContain("array( $label, 0, $url, $scale )");
  });

  it("sync body has no post/meta/wc/remote writes", () => {
    const sync = sliceFn("ccpatio_hub_w3d_swatch_sync");
    for (const bad of ["wp_update_post", "update_post_meta", "wp_insert_post", "wc_", "wp_remote_"]) {
      expect(sync.includes(bad), bad).toBe(false);
    }
  });

  it("native mode uses last_good_hash resilience; off forces legacy", () => {
    expect(php).toContain("get_option( 'ccpatio_hub_w3d_native_mode', 'live' )");
    const native = sliceFn("ccpatio_hub_w3d_is_native");
    expect(native).toContain("'off'");
    expect(native).toContain("legacy:off");
    expect(native).toContain("last_good_hash");
    expect(native).toContain("live+last_good_hash");
    expect(native).not.toContain("state['ok']");
    expect(native).not.toContain("hash mismatch");
    const sync = sliceFn("ccpatio_hub_w3d_swatch_sync");
    expect(sync).toContain("last_good_hash");
    expect(sync).toContain("prev_last_good");
    expect(sync).toContain("ccpatio_hub_w3d_active_registry_rows");
    expect(sync).toContain("ccpatio_hub_w3d_effective_hash");
  });

  it("native variant has zero forbidden tokens and Starting-at callout", () => {
    const body = sliceFn("ccpatio_hub_v1816_ux_polish_native");
    for (const tok of [
      "W3DViewer",
      "applySwatchTexture",
      "data-w3d-hires",
      "materialTargets",
      "applyPillowTexture",
    ]) {
      expect(body.includes(tok), tok).toBe(false);
    }
    expect(body).toContain("Starting at");
    expect(body).toContain(CCPATIO_INLINE_NO_OPTIMIZE_ATTRS);
  });

  it("B8 priority-999 strips molded White and overlay tombstones", () => {
    expect(php).toContain("'wapf/html/option_attributes'");
    const filterIdx = php.indexOf("'wapf/html/option_attributes'");
    expect(filterIdx).toBeGreaterThan(-1);
    const filterTail = php.slice(filterIdx, filterIdx + 3500);
    expect(filterTail).toMatch(/\b999\b/);
    expect(filterTail).toContain("ccpatio_hub_get_dynamic_swatches");
    expect(filterTail).toContain("removed");
    expect(filterTail).toContain("data-w3d-hires");
    expect(filterTail).toContain("data-w3d-scale");
    expect(filterTail).toContain("data-w3d-texture-scale");
    for (const id of MOLDED_WHITE_STRIP_PRODUCT_IDS) {
      expect(php).toContain(String(id));
    }
  });

  it("HMAC signature/timestamp/replay check + fail-closed empty secret", () => {
    const hmac = sliceFn("ccpatio_hub_w3d_verify_hub_hmac");
    expect(hmac).toContain("x-ccpatio-timestamp");
    expect(hmac).toContain("x-ccpatio-nonce");
    expect(hmac).toContain("x-ccpatio-signature");
    expect(hmac).toContain("hash_hmac( 'sha256'");
    expect(hmac).toContain("hash_equals");
    expect(hmac).toContain("ccpatio_w3d_n_");
    expect(hmac).toContain("set_transient( $nonce_key, '1', 600 )");
    expect(hmac).toContain("abs( time() - $ts_i ) > 300");
    expect(hmac).toContain("'status' => 401");
    expect(hmac).toContain("Hub sync secret not configured");
    expect(php).toContain("ccpatio_hub_w3d_hub_secret");
    expect(php).toContain("shared_secret");
    // Node-side proof of the PHP signing formula used by Hub.
    const secret = "v1821-handshake";
    const ts = "1700000000";
    const nonce = "abcdefghijklmnop";
    const raw = '{"dry_run":true}';
    const sig = createHmac("sha256", secret).update(`${ts}.${nonce}.${raw}`).digest("hex");
    expect(sig).toMatch(/^[a-f0-9]{64}$/);
    expect(php).toContain("$ts . '.' . $nonce . '.' . $raw");
  });

  it("REST sync: HMAC or manage_woocommerce; allowlist validation; no product push receiver", () => {
    expect(php).toContain("'/w3d-swatches/sync'");
    expect(php).toContain("ccpatio_hub_w3d_verify_hub_hmac");
    expect(php).toContain("ccpatio_hub_w3d_validate_swatch_push");
    expect(php).toContain("url host not allowlisted");
    expect(php).toContain("ccpatio_hub_w3d_allowed_texture_hosts");
    expect(php).toContain(W3D_SUPABASE_TEXTURE_HOST);
    expect(php).toContain("www.ccpatio.com");
    expect(php).toContain("update_option( 'ccpatio_hub_w3d_dynamic_swatches', $dyn, false )");
    expect(php).toContain("persisted");
    expect(php).toContain("synced");
    expect(php).toContain("ccpatio_hub_get_effective_w3d_registry");
    expect(php).toContain("ccpatio_hub_w3d_effective_hash");
    // No general Woo product/post push receiver.
    expect(php).not.toContain("/products/push");
    expect(php).not.toContain("/posts/push");
    expect(php).not.toContain("ccpatio_hub_product_push");
  });

  it("php -l on built PHP when php is available", () => {
    const bin = process.env.CCPATIO_PHP_BIN || "php";
    const probe = spawnSync(bin, ["-v"], { encoding: "utf8" });
    if (probe.error || probe.status !== 0) {
      console.warn("[v1821] php not available — skipping php -l");
      return;
    }
    const dir = mkdtempSync(path.join(tmpdir(), "v1821-php-"));
    const file = path.join(dir, "ccpatio-hub-shipping.php");
    try {
      writeFileSync(file, php, "utf8");
      const lint = spawnSync(bin, ["-l", file], { encoding: "utf8" });
      expect(lint.status, lint.stderr || lint.stdout).toBe(0);
      expect(lint.stdout).toMatch(/No syntax errors/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
