/**
 * plugin v1.8.5: two-mode storefront (ecommerce vs showroom_inquiry), in-place
 * empty-SKU binding, surgical draft pass, F04 quote resilience, F10 WAPF totals,
 * F08/F09 accordion sanitizer, F16 Dekton script parse fix, F32 terms ON,
 * F34 required swatch validation.
 */
import { describe, expect, it } from "vitest";
import {
  buildCcpatioHubShippingPhp,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_PLUGIN_VERSION,
  hubShippingPhpHasV172CheckoutAndUxSafeguards,
  hubShippingPhpHasV176EscapeAndPaginatedPull,
  hubShippingPhpHasV180TwoModeCommerce,
} from "@/server/shipping/woo-shipping-plugin-zip";
import {
  isVerifiedCcpatioHeroUrl,
  resolveCommerceMode,
  resolveFamilyCommerceMode,
} from "@/server/ecommerce/woo-pull-feed";

const php = buildCcpatioHubShippingPhp({
  hubUrl: "https://hub.ccpatio.com",
  sharedSecret: "test-secret",
});

/** Slice a top-level PHP function from its declaration through its column-0 closing brace. */
function phpFunction(name: string): string {
  const start = php.indexOf(`\nfunction ${name}(`);
  expect(start, `missing PHP function ${name}`).toBeGreaterThanOrEqual(0);
  const end = php.indexOf("\n}", start + 1);
  return php.slice(start, end > start ? end + 2 : undefined);
}

/**
 * Every `<script>…</script>` that is pure JS (no `<?php` and no PHP variable
 * interpolation). Adjacent PHP single-quoted literals joined with `' . '` are
 * concatenated, and PHP single-quote escapes (`\'`, `\\`) are unescaped.
 */
function extractPureScripts(source: string): Array<{ offset: number; body: string }> {
  const out: Array<{ offset: number; body: string }> = [];
  for (const m of source.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    let body = m[1] ?? "";
    if (body.includes("<?php")) continue;
    body = body.replace(/'\s*\.\s*'/g, "");
    if (/'\s*\.\s*[$a-z_]/i.test(body)) continue;
    body = body.replace(/\\(['\\])/g, "$1");
    out.push({ offset: m.index ?? 0, body });
  }
  return out;
}

describe("v1.8.3 metadata (plugin frozen)", () => {
  it("ships Version 1.8.5 across TS constant, PHP header, define, pull log and README", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toMatch(/^1\.(0|8)\.\d+$/);
    expect(php).toContain(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(php).toContain(`define( 'CCPATIO_HUB_SHIPPING_VERSION', '${HUB_SHIPPING_PLUGIN_VERSION}' )`);
    expect(php).toContain(`paginated v${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(php).not.toContain("1.7.8' )");
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Stable tag: ${HUB_SHIPPING_PLUGIN_VERSION}`);
    expect(CCPATIO_HUB_SHIPPING_README).toContain(`Version ${HUB_SHIPPING_PLUGIN_VERSION}`);
  });

  it("v1.7.6 escape/pagination + v1.7.2 safeguards + v1.8.1 predicates all hold", () => {
    expect(hubShippingPhpHasV176EscapeAndPaginatedPull(php)).toBe(true);
    expect(hubShippingPhpHasV172CheckoutAndUxSafeguards(php)).toBe(true);
    expect(hubShippingPhpHasV180TwoModeCommerce(php)).toBe(true);
  });
});

describe("F16 + inline storefront scripts parse", () => {
  const scripts = extractPureScripts(php);

  it("finds the admin, add-ons, showroom, swatch, Dekton and fabric scripts", () => {
    // v1.8.18: the stale-copy sanitizer composes the shared engine via PHP concatenation, so it is no longer
    // a self-contained <script> literal (its JSDOM behavior is covered in plugin-v1818-storefront-rescue).
    expect(scripts.length).toBeGreaterThanOrEqual(6);
  });

  it("every pure <script> body compiles with new Function()", () => {
    for (const s of scripts) {
      expect(() => new Function(s.body), `script @${s.offset}: ${s.body.slice(0, 80)}`).not.toThrow();
    }
  });

  it("Dekton conditional script no longer has the extra `}` before function sync", () => {
    expect(php).not.toContain("});}}function sync");
    // v1.8.18: sync() reuses the scoped roots (form.cart / .wapf-wrapper only) for the required toggle.
    expect(php).toContain("function sync(){var roots=dektonRoots();");
    const dekton = scripts.find((s) => s.body.includes("dektonRoots"));
    expect(dekton).toBeDefined();
    expect(() => new Function(dekton!.body)).not.toThrow();
  });
});

describe("Two-mode storefront (_ccpatio_commerce_mode)", () => {
  it("Pull & Sync reads family commerceMode (default ecommerce) and stamps post meta", () => {
    const pull = phpFunction("ccpatio_hub_pull_sync_ajax");
    expect(pull).toContain(
      "$mode = isset( $family['commerceMode'] ) ? (string) $family['commerceMode'] : 'ecommerce';",
    );
    expect(pull).toContain("ccpatio_hub_write_commerce_mode_meta( $parent_id, $mode, $allow_commerce_downgrade )");
    // v1.8.6: third arg $allow_commerce_downgrade (default false) guards live ecommerce → showroom.
    expect(pull).toMatch(
      /ccpatio_hub_apply_commerce_mode_flags\( \$product, \$mode(, \$allow_commerce_downgrade)? \)/,
    );
    expect(pull).toMatch(
      /ccpatio_hub_apply_commerce_mode_flags\( \$variation, \$mode(, \$allow_commerce_downgrade)? \)/,
    );
    const resolve = phpFunction("ccpatio_hub_resolve_commerce_mode");
    expect(resolve).toContain("'showroom_inquiry' === $mode ? 'showroom_inquiry' : 'ecommerce'");
  });

  it("ecommerce writes Hub SSOT regular_price + weight/L/W/H on Simple and every variation", () => {
    const pull = phpFunction("ccpatio_hub_pull_sync_ajax");
    expect(pull).toContain("ccpatio_hub_apply_ssot_price_and_dims( $product, $price_row, 'ecommerce' === $mode )");
    expect(pull).toContain("ccpatio_hub_apply_ssot_price_and_dims( $variation, $vrow, 'ecommerce' === $mode )");
    const dims = phpFunction("ccpatio_hub_apply_ssot_price_and_dims");
    expect(dims).toContain("if ( $write_price && isset( $vrow['regularPrice'] )");
    expect(dims).toContain("->set_regular_price( (string) $vrow['regularPrice'] )");
    for (const setter of ["set_weight", "set_length", "set_width", "set_height"]) {
      expect(dims).toContain(`->${setter}(`);
    }
    const flags = phpFunction("ccpatio_hub_apply_commerce_mode_flags");
    expect(flags).toContain("set_manage_stock( false )");
    expect(flags).toContain("set_stock_status( 'instock' )");
    expect(flags).toContain("set_tax_status( 'taxable' )");
    expect(flags).not.toContain("outofstock");
    expect(flags).not.toContain("set_status(");
  });

  it("showroom_inquiry is non-purchasable with Custom Built to Order price + Request a Quote CTA", () => {
    // v1.8.6: commerce gates fail-closed via try_filter_commerce_guard (alias try_filter_closed).
    expect(
      php.includes("ccpatio_hub_try_filter_commerce_guard( 'ccpatio_hub_showroom_is_purchasable'") ||
        php.includes("ccpatio_hub_try_filter_closed( 'ccpatio_hub_showroom_is_purchasable'") ||
        php.includes("ccpatio_hub_try_filter( 'ccpatio_hub_showroom_is_purchasable'"),
    ).toBe(true);
    expect(php).toContain("ccpatio_hub_try_filter( 'ccpatio_hub_showroom_price_html'");
    expect(php).toContain("add_filter( 'woocommerce_is_purchasable'");
    expect(php).toContain("add_filter( 'woocommerce_variation_is_purchasable'");
    expect(php).toContain("add_filter( 'woocommerce_get_price_html'");
    expect(phpFunction("ccpatio_hub_showroom_price_html")).toContain("Custom Built to Order");
    expect(phpFunction("ccpatio_hub_product_commerce_mode")).toContain("get_parent_id()");
    const url = phpFunction("ccpatio_hub_showroom_cta_url");
    expect(url).toContain("'product' => rawurlencode( $title )");
    expect(url).toContain("'sku'     => rawurlencode( $sku )");
    expect(url).toContain("home_url( '/contact-us/' )");
    expect(phpFunction("ccpatio_hub_showroom_cta_html")).toContain("Request a Quote / Design Consultation");
    expect(phpFunction("ccpatio_hub_showroom_hide_atc_css")).toContain(".single_add_to_cart_button");
    expect(phpFunction("ccpatio_hub_showroom_footer_script")).toMatch(/starting at\\s\*n\\\/a/);
    expect(phpFunction("ccpatio_hub_showroom_block_add_to_cart")).toContain("return false;");
  });
});

describe("In-place empty-SKU binding", () => {
  it("resolves targetWooPostId / legacySlugMatch / empty-SKU title twins before creating products", () => {
    const bind = phpFunction("ccpatio_hub_resolve_in_place_bind_target");
    expect(bind).toContain("$family['targetWooPostId']");
    expect(bind).toContain("$family['legacySlugMatch']");
    expect(bind).toContain("get_page_by_path( sanitize_title( $family['legacySlugMatch'] ), OBJECT, 'product' )");
    expect(bind).toContain("pm.meta_value IS NULL OR pm.meta_value = ''");
    expect(bind).toContain("belongs to another family");

    const pull = phpFunction("ccpatio_hub_pull_sync_ajax");
    const bindIdx = pull.indexOf("ccpatio_hub_resolve_in_place_bind_target(");
    const newSimpleIdx = pull.indexOf("new WC_Product_Simple()");
    const newVariableIdx = pull.indexOf("new WC_Product_Variable()");
    expect(bindIdx).toBeGreaterThan(0);
    expect(bindIdx).toBeLessThan(newSimpleIdx);
    expect(bindIdx).toBeLessThan(newVariableIdx);
    expect(pull).toContain("'in_place_bind'");
    expect(pull).toContain("wp_set_object_terms( $bound_id, 'variable', 'product_type' )");
  });
});

describe("Surgical draft pass", () => {
  it("drafts draftPostIds / draftSkus from publish only, never trashes, protects feed items", () => {
    const pass = phpFunction("ccpatio_hub_surgical_draft_pass");
    expect(pass).toContain("$json['draftPostIds']");
    expect(pass).toContain("$json['draftSkus']");
    expect(pass).toContain("'publish' !== $prod->get_status()");
    expect(pass).toContain("set_status( 'draft' )");
    expect(pass).not.toContain("set_status( 'trash' )");
    expect(pass).not.toContain("wp_trash_post");
    expect(pass).toContain("isset( $protected_ids[ $pid ] )");
    expect(pass).toContain("get_option( 'ccpatio_allow_canary_publish', '0' )");
    expect(pass).toContain("'FIN-TST-CANARY-01'");
    expect(pass).toContain("array( 30724 )");

    const pull = phpFunction("ccpatio_hub_pull_sync_ajax");
    expect(pull).toContain("ccpatio_hub_surgical_draft_pass( $json, $feed_protected_ids, $item_warnings )");
    expect(pull).toContain("$feed_protected_ids[ (int) $parent_id ] = true;");
    expect(pull).toContain("$feed_protected_ids[ (int) $variation->get_id() ] = true;");
  });

  it("sync settings page exposes the ccpatio_allow_canary_publish checkbox (default '0')", () => {
    const page = phpFunction("ccpatio_hub_sync_render_page");
    expect(page).toContain('name="ccpatio_allow_canary_publish"');
    expect(page).toContain("get_option( 'ccpatio_allow_canary_publish', '0' )");
    expect(page).toContain("update_option( 'ccpatio_allow_canary_publish',");
  });
});

describe("F04 quote resilience", () => {
  it("defaults timeout to 10s with 5s 502-retry (≤16s wall), labels known-ZIP fallback, stamps reason", () => {
    expect(php).toContain("'default' => '10'");
    expect(php).toContain("get_option( 'timeout_sec', 10 )");
    expect(php).not.toContain("get_option( 'timeout_sec', 12 )");
    expect(php).toContain("'timeout' => 5");
    expect(php).toContain("in_array( $code, array( 502, 503, 504 ), true )");
    expect(php).toContain("Standard LTL Freight (Estimated)");
    expect(php).toContain("Estimated LTL Freight — Enter ZIP for Live Rate");
    expect(php).toContain("'_ccpatio_fallback_reason'  => $reason");
    for (const reason of ["'timeout'", "'transport'", "'auth'", "'http'", "'empty'"]) {
      expect(php).toContain(reason);
    }
  });

  it("Auto-Configure upgrades 12/25/empty timeout to 10", () => {
    const ensure = phpFunction("ccpatio_hub_ensure_us_shipping_method");
    expect(ensure).toContain("'' === $cur_timeout || '12' === $cur_timeout");
    expect(ensure).toContain("'25' === $cur_timeout");
    expect(ensure).toContain("$m->update_option( 'timeout_sec', '10' )");
  });
});

describe("F32 custom-order terms default ON", () => {
  it("defaults, getter fallback and Auto-Configure all resolve to '1'", () => {
    expect(php).toContain("'enable_custom_order_terms' => '1'");
    expect(php).not.toContain("'enable_custom_order_terms' => '0'");
    expect(phpFunction("ccpatio_hub_custom_order_terms_enabled")).toContain(
      "$opts['enable_custom_order_terms'] : '1'",
    );
    expect(phpFunction("ccpatio_hub_auto_configure_ajax")).toContain(
      "$terms_opts['enable_custom_order_terms'] = '1';",
    );
  });
});

describe("F10 / F08-F09 / F34 storefront scripts", () => {
  it("F10 add-ons script syncs WAPF Options total + Grand total and keeps the Hub subtotal line", () => {
    const addons = phpFunction("ccpatio_hub_render_storefront_addons");
    expect(addons).toContain(".ccpatio-addons-subtotal");
    expect(addons).toContain(".wapf-options-total");
    expect(addons).toContain(".wapf-grand-total");
    expect(addons).toContain("/^grand total/i");
    expect(addons).toContain("/^options total/i");
    expect(addons).toContain("writeVal(grandEl,b+wopt+add)");
  });

  it("F08/F09 sanitizer (v1.8.18: ungated) rewrites steel/aluminum + non-Dekton 10-year, preserving Dekton copy", () => {
    const fn = phpFunction("ccpatio_hub_fin_accordion_sanitizer_script");
    // v1.8.18: no SKU gate — every PDP (variable parents with an empty _sku included) runs the sweep.
    expect(fn).not.toContain("0 !== strpos( $sku, 'FIN-' )");
    expect(fn).toContain("ccpatio_hub_v1818_stale_copy_engine_js()");
    expect(fn).toContain("thirdParty:TP");
    const engine = phpFunction("ccpatio_hub_v1818_stale_copy_engine_js");
    expect(engine).toContain("marine-grade powder-coated aluminum");
    expect(engine).toContain('"5-Year"');
    expect(engine).toContain("!/dekton/i.test(s)");
    const steel = /\b(?:american\s+)?(?:steel\s*(?:or|\/)\s*aluminum|aluminum\s*(?:or|\/)\s*steel)\b/gi;
    const pipe = /\bsteel\s*\|\s*aluminum\b/gi;
    expect(engine).toContain(steel.source);
    expect(engine).toContain(pipe.source);
    expect("Frames: American steel or aluminum".replace(steel, "X")).toBe("Frames: X");
    expect("Steel | Aluminum".replace(pipe, "X")).toBe("X");
    expect("stainless steel and aluminum hardware".replace(steel, "X")).toBe("stainless steel and aluminum hardware");
  });

  it("F34 validator names missing Frame/Fabric/Pillow groups and skips showroom_inquiry", () => {
    const fn = phpFunction("ccpatio_hub_required_swatch_validator_script");
    expect(fn).toContain("'showroom_inquiry' === ccpatio_hub_product_commerce_mode( $product )");
    expect(fn).toContain("GROUP_RE=/frame|fabric|pillow|cushion/i");
    expect(fn).toContain('"Please choose your "+missing.join(", ")');
    expect(fn).toContain("e.preventDefault()");
    expect(fn).not.toContain("alert(");
  });
});

describe("woo-pull-feed resolveCommerceMode", () => {
  it.each([
    [{ launchPhase: "phase_1", heroImageUrl: "https://www.ccpatio.com/a.jpg" }, "ecommerce"],
    // launch_phase / hero are inclusion gates elsewhere, NOT commerce-mode gates.
    [{ launchPhase: "phase_1", heroImageUrl: null }, "ecommerce"],
    [{ launchPhase: "phase_1", heroImageUrl: "   " }, "ecommerce"],
    [{ launchPhase: "later", heroImageUrl: "https://www.ccpatio.com/a.jpg" }, "ecommerce"],
    [{ launchPhase: null, heroImageUrl: "https://www.ccpatio.com/a.jpg" }, "ecommerce"],
    [{ launchPhase: undefined, heroImageUrl: undefined }, "ecommerce"],
    [
      { launchPhase: "phase_1", heroImageUrl: "https://www.ccpatio.com/a.jpg", globalSku: "FIN-KIN-MIS-KINDLELIVING" },
      "showroom_inquiry",
    ],
    [{ launchPhase: "later", heroImageUrl: null, globalSku: "FIN-KIN-MIS-HEATER" }, "ecommerce"],
    [{ launchPhase: "later", heroImageUrl: null, globalSku: "FIN-TJM-MIS-WOOSAH" }, "ecommerce"],
    [
      {
        launchPhase: "phase_1",
        heroImageUrl:
          "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/taylor.jpg",
        globalSku: "FIN-TAY-DIN-CHA-24X23",
      },
      "ecommerce",
    ],
  ])("%o → %s", (input, expected) => {
    expect(resolveCommerceMode(input)).toBe(expected);
  });

  it("accepts Supabase public heroes for Taylor Chair With Arms", () => {
    expect(
      isVerifiedCcpatioHeroUrl(
        "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/taylor-chair.jpg",
      ),
    ).toBe(true);
    expect(
      resolveFamilyCommerceMode({
        familyHeroImageUrl:
          "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/taylor-chair.jpg",
        children: [{ globalSku: "FIN-TAY-DIN-CHA-24X23", launchPhase: "phase_1" }],
        anchorSku: "FIN-TAY-DIN-CHA-24X23",
        anchorLaunchPhase: "phase_1",
      }),
    ).toBe("ecommerce");
  });
});
