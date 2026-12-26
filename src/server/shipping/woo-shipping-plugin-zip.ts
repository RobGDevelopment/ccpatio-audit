/**
 * Self-contained WordPress shipping bridge plugin ZIP generator.
 * Pure Node zlib + CRC32 PKZIP — no external archive packages.
 */
import { deflateRawSync } from "node:zlib";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  fabTileInchesFromRegistry,
  MOLDED_WHITE_STRIP_PRODUCT_IDS,
  PHASE1_52_PDP_IDS,
  W3D_ALLOWED_TEXTURE_HOSTS,
  w3dSwatchRegistryCanonicalJson,
} from "./w3d-swatch-registry-v1821";

const PLUGIN_SLUG = "ccpatio-hub-shipping";
const PHP_PATH = `${PLUGIN_SLUG}/${PLUGIN_SLUG}.php`;
const README_PATH = `${PLUGIN_SLUG}/README.txt`;
const VIEWER_JS_PATH = `${PLUGIN_SLUG}/assets/js/ccpatio-viewer-3d.v1.8.12.js`;
const BRIDGE_JS_PATH = `${PLUGIN_SLUG}/assets/js/ccpatio-3d-bridge.v1.8.12.js`;
const BASIS_JS_PATH = `${PLUGIN_SLUG}/assets/basis/basis_transcoder.js`;
const BASIS_WASM_PATH = `${PLUGIN_SLUG}/assets/basis/basis_transcoder.wasm`;

/** Identifiable storefront plugin version — bump whenever checkout rate policy or Track A storefront contracts change. */
/** WordPress plugin Version header — v1.8.24 W3D frame highlight clear on both modes, v1.8.23 single-apply 3D texture guard + Hub JSON-LD bridge + llms.txt proxy + Build & Ship lead-time badge, v1.8.22 strip-proof w3d-viewer token split, v1.8.21 W3D native handshake + prio-33 survival, v1.8.20 strip-proof guard + photo-mode lock + SSR Starting-at callout, v1.8.19 storefront polish (Cast Ash + Tenjam swatch coverage, multi-pillow/accent sync, geometric lazy-boot camera zoom/near-plane clamp, WAPF hover suppression, Tabletop pill, Precise Fawn 23" repeat, zero-footprint mobile bridge), v1.8.18 storefront rescue, v1.8.17 seamless fabrics + CORS + AccessiBe pin, v1.8.16 UX polish + v1.8.14 Hub32 + v1.8.13 air-gap. */
export const HUB_SHIPPING_PLUGIN_VERSION: string = "1.8.24";
/** Alias kept for operator notes / Downloads zip labeling. */
export const HUB_SHIPPING_PLUGIN_PACKAGE_LABEL = HUB_SHIPPING_PLUGIN_VERSION;
/** Build stamp baked into PHP header so staging can prove the new ZIP is installed. */
export const HUB_SHIPPING_PLUGIN_BUILD: string = "airgap-a2-ux-polish";
/** Cache-bust stamp for enqueued JS/WASM URLs (WP Engine / CF / Nitro / Safari). */
export const HUB_SHIPPING_ASSET_VER: string = "1.8.24-ux";

function loadShippingAsset(fileName: string): Buffer {
  const abs = join(process.cwd(), "src", "server", "shipping", "assets", fileName);
  if (!existsSync(abs)) {
    throw new Error(`Missing shipping asset: ${abs} — run scripts/cad/bundle-viewer-3d-wp.mjs`);
  }
  return readFileSync(abs);
}

/** CRC-32 (ISO 3309 / PNG / ZIP). */
export function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i]!;
    for (let k = 0; k < 8; k += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(d = new Date()): { time: number; date: number } {
  const year = Math.max(1980, d.getFullYear());
  const time =
    ((d.getHours() & 0x1f) << 11) |
    ((d.getMinutes() & 0x3f) << 5) |
    ((Math.floor(d.getSeconds() / 2) & 0x1f) << 0);
  const date =
    (((year - 1980) & 0x7f) << 9) |
    (((d.getMonth() + 1) & 0xf) << 5) |
    (d.getDate() & 0x1f);
  return { time, date };
}

function u16(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n >>> 0, 0);
  return b;
}

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0, 0);
  return b;
}

type ZipEntry = {
  name: string;
  data: Buffer;
};

function buildLocalAndCentral(entries: ZipEntry[]): Buffer {
  const { time, date } = dosDateTime();
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const compressed = deflateRawSync(entry.data);
    const crc = crc32(entry.data);
    const method = 8; // deflate
    const gpFlag = 0;

    const local = Buffer.concat([
      u32(0x04034b50),
      u16(20), // version needed
      u16(gpFlag),
      u16(method),
      u16(time),
      u16(date),
      u32(crc),
      u32(compressed.length),
      u32(entry.data.length),
      u16(nameBuf.length),
      u16(0), // extra len
      nameBuf,
      compressed,
    ]);

    const central = Buffer.concat([
      u32(0x02014b50),
      u16(20), // version made by
      u16(20), // version needed
      u16(gpFlag),
      u16(method),
      u16(time),
      u16(date),
      u32(crc),
      u32(compressed.length),
      u32(entry.data.length),
      u16(nameBuf.length),
      u16(0), // extra
      u16(0), // comment
      u16(0), // disk start
      u16(0), // int attrs
      u32(0), // ext attrs
      u32(offset),
      nameBuf,
    ]);

    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }

  const localBlob = Buffer.concat(locals);
  const centralBlob = Buffer.concat(centrals);
  const end = Buffer.concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(entries.length),
    u16(entries.length),
    u32(centralBlob.length),
    u32(localBlob.length),
    u16(0),
  ]);

  return Buffer.concat([localBlob, centralBlob, end]);
}

export type HubShippingZipBakeOptions = {
  hubUrl?: string;
  sharedSecret?: string;
  pullToken?: string;
  webhookSecret?: string;
};

const BAKE_HUB_URL = "%%CCPATIO_BAKED_HUB_URL%%";
const BAKE_SHARED_SECRET = "%%CCPATIO_BAKED_SHARED_SECRET%%";
const BAKE_PULL_TOKEN = "%%CCPATIO_BAKED_PULL_TOKEN%%";
const BAKE_WEBHOOK_SECRET = "%%CCPATIO_BAKED_WEBHOOK_SECRET%%";

const V1818_FAB_BASE = "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes";
/**
 * v1.8.18 content-addressed Hub fabrics: SKU → [texture sha8, 512px thumb sha8] — first 8 hex of each
 * staged file's SHA-256 (reports/hub32-seamless/supabase-fab-urls-v1818.json, 40/40 byte-verified).
 */
export const V1818_FAB_ASSET_SHA8: Readonly<Record<string, readonly [string, string]>> = {
  "FAB-CAB-CLA": ["9ed4df5d", "c10e6139"],
  "FAB-CAN-BLA": ["b477daca", "58e7d436"],
  "FAB-CAN-HEN": ["80c6e763", "ec9bc503"],
  "FAB-CAN-NAV": ["730e2c74", "9d383f6d"],
  "FAB-CAN-WHI": ["7bbb57d3", "ac624012"],
  "FAB-CRU-ASH": ["cb719229", "d4b8aad6"],
  "FAB-DUM-STU": ["933bdd50", "803007b3"],
  "FAB-HER-PAP": ["b6fe647e", "a5c40e67"],
  "FAB-KIN-SIL": ["7c920cac", "c355474c"],
  "FAB-MET-CLO": ["f412d041", "afeac13b"],
  "FAB-POS-SAP": ["0d441220", "88a5b35a"],
  "FAB-PRE-FAW": ["9743e5c9", "3356a580"],
  "FAB-RIT-NEC": ["616d5968", "e2093091"],
  "FAB-RIT-ROS": ["06640259", "d06d7a08"],
  "FAB-RUE-COS": ["a9db9b71", "ca233e46"],
  "FAB-SHE-LIN": ["b34dd563", "6ece06d9"],
  "FAB-BEA-ULT": ["d517d1b1", "34f5d1ab"],
  "FAB-BLA-MOO": ["43d0f439", "52ed40e4"],
  "FAB-SAV-ULT": ["4cf43f5a", "726e7841"],
  "FAB-SNO-CAP": ["d306cee6", "d8f6375a"],
};
export const V1818_FAB_ASSETS: Readonly<Record<string, { texture: string; thumb: string }>> = Object.fromEntries(
  Object.entries(V1818_FAB_ASSET_SHA8).map(([sku, [tex, thumb]]) => [
    sku,
    {
      texture: `${V1818_FAB_BASE}/${sku}/texture-2048-${tex}.jpg`,
      thumb: `${V1818_FAB_BASE}/${sku}/swatch-512-${thumb}.jpg`,
    },
  ]),
);
const V1818_FAB_ASSETS_JSON = JSON.stringify(V1818_FAB_ASSETS);
/** v1.8.21: bake registry / phase-1 ids / molded-white ids / FAB tile map into PHP. */
const W3D_REGISTRY_JSON = w3dSwatchRegistryCanonicalJson().replace(/\\/g, "\\\\").replace(/'/g, "\\'");
/** Legacy contiguous map kept for v1814 substring contract; remaining FAB SKUs assigned after. */
const FAB_TILE_INCHES_LEGACY_JSON =
  '{"FAB-CAB-CLA":6.81,"FAB-RUE-COS":5.75,"FAB-PRE-FAW":23,"FAB-POS-SAP":6.5,"FAB-SHE-LIN":8.571,"FAB-CAN-HEN":12,"FAB-KIN-SIL":8,"FAB-BEA-ULT":12,"FAB-BLA-MOO":12,"FAB-SAV-ULT":12,"FAB-SNO-CAP":12}';
const FAB_TILE_INCHES_EXTRA_JSON = (() => {
  const all = fabTileInchesFromRegistry();
  const legacy = JSON.parse(FAB_TILE_INCHES_LEGACY_JSON) as Record<string, number>;
  const extra: Record<string, number> = {};
  for (const [k, v] of Object.entries(all)) {
    if (!(k in legacy)) extra[k] = v;
  }
  return JSON.stringify(extra);
})();
const PHASE1_52_PDP_IDS_JSON = JSON.stringify([...PHASE1_52_PDP_IDS]);
const MOLDED_WHITE_STRIP_IDS_JSON = JSON.stringify([...MOLDED_WHITE_STRIP_PRODUCT_IDS]);
const W3D_ALLOWED_TEXTURE_HOSTS_JSON = JSON.stringify([...W3D_ALLOWED_TEXTURE_HOSTS]);

/**
 * v1.8.20: optimizer-exclusion attributes for every Hub inline storefront tag. NitroPack (nitro-exclude),
 * LiteSpeed (data-no-optimize / data-no-defer) and Cloudflare Rocket Loader (data-cfasync) leave these
 * tags verbatim, so a future NitroPack-on-product-pages switch cannot defer or strip them.
 */
export const CCPATIO_INLINE_NO_OPTIMIZE_ATTRS =
  ' nitro-exclude data-nitro-exclude="true" class="nitro-exclude" data-cfasync="false" data-no-optimize="1" data-no-defer="1"';

export const CCPATIO_HUB_SHIPPING_PHP = `<?php
/**
 * Plugin Name: CC Patio Hub Shipping
 * Description: Hub freight quotes (POST /api/shipping/quote) + WooCommerce → CC Patio Hub Sync (1-Click Pull) + local 1-Click Auto-Configure Store + APF canonical SKU guard + native Storefront Add-Ons cart pricing.
 * Version: 1.8.24
 * Author: CC Patio
 * Requires at least: 5.8
 * Requires PHP: 7.4
 * WC requires at least: 6.0
 * Text Domain: ccpatio-hub-shipping
 * CC Patio Build: airgap-a2-ux-polish
 */

if ( ! defined( 'ABSPATH' ) ) {
        exit;
}

define( 'CCPATIO_HUB_SHIPPING_FILE', __FILE__ );
define( 'CCPATIO_HUB_SHIPPING_VERSION', '1.8.24' );
define( 'CCPATIO_HUB_SHIPPING_ASSET_VER', '1.8.24-ux' );
define( 'CCPATIO_HUB_SHIPPING_BUILD', 'airgap-a2-ux-polish' );
/** Hard air-gap: never boot Hub GLB v2 / enqueue viewer on www.ccpatio.com storefront. */
define( 'CCPATIO_3D_V2_STOREFRONT_ENABLED', false );
/** v1.8.18: Option A2 lifted — Hub Optional Add-Ons tray renders on storefront product pages. */
define( 'CCPATIO_STOREFRONT_ADDONS_ENABLED', true );
/** v1.8.18: legacy PrimeView .obj mobile bridge OFF — Optimizex's mobile .obj viewer runs natively. Hub GLB v2 paths are unaffected. */
define( 'CCPATIO_LEGACY_MOBILE_3D_BRIDGE_ENABLED', false );

/**
 * v1.8.6 (P0-4): declare WooCommerce HPOS + Cart/Checkout Blocks compatibility.
 */
add_action( 'before_woocommerce_init', function() {
        if ( class_exists( '\\Automattic\\WooCommerce\\Utilities\\FeaturesUtil' ) ) {
                \\Automattic\\WooCommerce\\Utilities\\FeaturesUtil::declare_compatibility( 'custom_order_tables', CCPATIO_HUB_SHIPPING_FILE, true );
                \\Automattic\\WooCommerce\\Utilities\\FeaturesUtil::declare_compatibility( 'cart_checkout_blocks', CCPATIO_HUB_SHIPPING_FILE, true );
        }
} );
define( 'CCPATIO_HUB_BAKED_HUB_URL', '${BAKE_HUB_URL}' );
define( 'CCPATIO_HUB_BAKED_SHARED_SECRET', '${BAKE_SHARED_SECRET}' );
define( 'CCPATIO_HUB_BAKED_PULL_TOKEN', '${BAKE_PULL_TOKEN}' );
define( 'CCPATIO_HUB_BAKED_WEBHOOK_SECRET', '${BAKE_WEBHOOK_SECRET}' );

/**
 * v1.8.5/v1.8.6 zero-trust: never let a storefront Throwable become Elementor's "Unknown error".
 */
function ccpatio_hub_try_action( $fn ) {
        if ( ! is_string( $fn ) || ! function_exists( $fn ) ) {
                return;
        }
        $args = func_get_args();
        array_shift( $args );
        try {
                call_user_func_array( $fn, $args );
        } catch ( \Throwable $e ) {
                if ( function_exists( 'error_log' ) ) {
                        error_log( '[ccpatio-hub-shipping] ' . $e->getMessage() );
                }
        }
}

function ccpatio_hub_try_filter( $fn ) {
        $args = func_get_args();
        array_shift( $args );
        if ( ! is_string( $fn ) || ! function_exists( $fn ) ) {
                return isset( $args[0] ) ? $args[0] : null;
        }
        try {
                return call_user_func_array( $fn, $args );
        } catch ( \Throwable $e ) {
                if ( function_exists( 'error_log' ) ) {
                        error_log( '[ccpatio-hub-shipping] ' . $e->getMessage() );
                }
                return isset( $args[0] ) ? $args[0] : null;
        }
}

/**
 * v1.8.6: fail-closed commerce guard for purchasable / ATC validation.
 * On Throwable returns false so showroom_inquiry cannot silently stay cartable.
 */
function ccpatio_hub_try_filter_commerce_guard( $fn ) {
        $args = func_get_args();
        array_shift( $args );
        if ( ! is_string( $fn ) || ! function_exists( $fn ) ) {
                return false;
        }
        try {
                return call_user_func_array( $fn, $args );
        } catch ( \Throwable $e ) {
                if ( function_exists( 'error_log' ) ) {
                        error_log( '[ccpatio-hub-shipping] commerce_guard ' . $e->getMessage() );
                }
                // Fail closed for commerce gates. Prefer showroom meta when product arg is present.
                $product_arg = null;
                foreach ( $args as $arg ) {
                        if ( is_object( $arg ) || ( is_numeric( $arg ) && (int) $arg > 0 ) ) {
                                $product_arg = $arg;
                                break;
                        }
                }
                if ( null !== $product_arg && function_exists( 'ccpatio_hub_product_commerce_mode' ) ) {
                        try {
                                if ( 'showroom_inquiry' === ccpatio_hub_product_commerce_mode( $product_arg ) ) {
                                        return false;
                                }
                        } catch ( \Throwable $ignored ) {
                                return false;
                        }
                }
                return false;
        }
}

/** @deprecated Alias — prefer ccpatio_hub_try_filter_commerce_guard. */
function ccpatio_hub_try_filter_closed( $fn ) {
        return call_user_func_array( 'ccpatio_hub_try_filter_commerce_guard', func_get_args() );
}

function ccpatio_hub_echo_build_meta_once() {
        static $printed = false;
        if ( $printed ) {
                return;
        }
        $printed = true;
        echo '<meta name="x-ccpatio-hub-build" content="1.8.24-airgap-a2-ux-polish" />' . "\\n";
}

function ccpatio_hub_zero_trust_build_meta() {
        try {
                ccpatio_hub_echo_build_meta_once();
                if ( function_exists( 'is_product' ) && is_product() && function_exists( 'ccpatio_hub_3d_engine_meta_tags' ) ) {
                        ccpatio_hub_3d_engine_meta_tags();
                }
                if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                        return;
                }
                $product = function_exists( 'ccpatio_hub_current_pdp_product' ) ? ccpatio_hub_current_pdp_product() : null;
                $mode = ( $product && function_exists( 'ccpatio_hub_product_commerce_mode' ) ) ? ccpatio_hub_product_commerce_mode( $product ) : 'ecommerce';
                if ( 'showroom_inquiry' === $mode ) {
                        return;
                }
                // Force-visible ecommerce ATC / APF shells only — never fight WAPF .wapf-hide conditionals.
                echo '<style id="ccpatio-hub-zero-trust-atc">'
                        . '.single-product .wapf-wrapper,'
                        . '.single-product .elementor-widget-woocommerce-product-add-to-cart,'
                        . '.single-product .product__item-add-to-cart,'
                        . '.single-product .elementor-add-to-cart,'
                        . '.single-product form.cart,'
                        . '.single-product .wp-block-woocommerce-add-to-cart-form{display:block!important;visibility:visible!important;opacity:1!important;}'
                        . '.single-product .single_add_to_cart_button{display:inline-block!important;visibility:visible!important;}'
                        . '</style>' . "\n";
        } catch ( \Throwable $e ) {
                if ( function_exists( 'error_log' ) ) {
                        error_log( '[ccpatio-hub-shipping] ' . $e->getMessage() );
                }
        }
}
add_action( 'wp_head', function(){ ccpatio_hub_try_action( 'ccpatio_hub_zero_trust_build_meta' ); }, 1 );

register_activation_hook( __FILE__, 'ccpatio_hub_shipping_activate' );

/**
 * On activate: lbs/in/calc_taxes + attach ccpatio_hub_shipping to US zone; seed baked auth.
 */
function ccpatio_hub_shipping_activate() {
        if ( function_exists( 'update_option' ) ) {
                update_option( 'woocommerce_weight_unit', 'lbs' );
                update_option( 'woocommerce_dimension_unit', 'in' );
                update_option( 'woocommerce_calc_taxes', 'yes' );
                if ( ! get_option( 'woocommerce_default_country' ) ) {
                        update_option( 'woocommerce_default_country', 'US:AZ' );
                }
                if ( ! get_option( 'woocommerce_store_city' ) ) {
                        update_option( 'woocommerce_store_city', 'Phoenix' );
                }
                if ( ! get_option( 'woocommerce_store_postcode' ) ) {
                        update_option( 'woocommerce_store_postcode', '85043' );
                }
                $opts = wp_parse_args( get_option( 'ccpatio_hub_sync_settings', array() ), ccpatio_hub_sync_defaults() );
                if ( CCPATIO_HUB_BAKED_HUB_URL && false === strpos( CCPATIO_HUB_BAKED_HUB_URL, '%%CCPATIO_' ) ) {
                        $opts['hub_url'] = CCPATIO_HUB_BAKED_HUB_URL;
                }
                if ( CCPATIO_HUB_BAKED_SHARED_SECRET && false === strpos( CCPATIO_HUB_BAKED_SHARED_SECRET, '%%CCPATIO_' ) ) {
                        $opts['shared_secret'] = CCPATIO_HUB_BAKED_SHARED_SECRET;
                }
                if ( CCPATIO_HUB_BAKED_PULL_TOKEN && false === strpos( CCPATIO_HUB_BAKED_PULL_TOKEN, '%%CCPATIO_' ) ) {
                        $opts['pull_token'] = CCPATIO_HUB_BAKED_PULL_TOKEN;
                }
                update_option( 'ccpatio_hub_sync_settings', $opts );
        }
        ccpatio_hub_ensure_us_shipping_method();
}

function ccpatio_hub_ensure_us_shipping_method() {
        if ( ! class_exists( 'WC_Shipping_Zones' ) ) {
                return;
        }
        $zones   = WC_Shipping_Zones::get_zones();
        $zone_id = 0;
        foreach ( $zones as $z ) {
                $zone = new WC_Shipping_Zone( isset( $z['id'] ) ? $z['id'] : 0 );
                $locs = $zone->get_zone_locations();
                foreach ( $locs as $loc ) {
                        if ( isset( $loc->code ) && 'US' === strtoupper( (string) $loc->code ) ) {
                                $zone_id = (int) $zone->get_id();
                                break 2;
                        }
                }
                $name = strtolower( (string) $zone->get_zone_name() );
                if ( false !== strpos( $name, 'united states' ) || 'us' === $name ) {
                        $zone_id = (int) $zone->get_id();
                        break;
                }
        }
        if ( ! $zone_id ) {
                $zone = new WC_Shipping_Zone();
                $zone->set_zone_name( 'United States' );
                $zone->add_location( 'US', 'country' );
                $zone_id = $zone->save();
        } else {
                $zone = new WC_Shipping_Zone( $zone_id );
        }
        $instance_id = 0;
        foreach ( $zone->get_shipping_methods( true ) as $method ) {
                if ( isset( $method->id ) && 'ccpatio_hub_shipping' === $method->id ) {
                        $instance_id = isset( $method->instance_id ) ? (int) $method->instance_id : 0;
                        break;
                }
        }
        if ( ! $instance_id ) {
                $instance_id = (int) $zone->add_shipping_method( 'ccpatio_hub_shipping' );
        }
        // Always sync hub_url + shared_secret (secret rotation / URL updates).
        if ( $instance_id && class_exists( 'WC_CCPatio_Hub_Shipping_Method' ) ) {
                $m = new WC_CCPatio_Hub_Shipping_Method( $instance_id );
                $opts = wp_parse_args( get_option( 'ccpatio_hub_sync_settings', array() ), ccpatio_hub_sync_defaults() );
                $m->update_option( 'hub_url', isset( $opts['hub_url'] ) ? $opts['hub_url'] : 'https://hub.ccpatio.com' );
                $m->update_option( 'shared_secret', isset( $opts['shared_secret'] ) ? $opts['shared_secret'] : '' );
                $m->update_option( 'enabled', 'yes' );
                // v1.8.6 (P0-6): cap quote timeout at 10s (legacy 12/25/empty → 10).
                $cur_timeout = trim( (string) $m->get_option( 'timeout_sec', '' ) );
                if ( '' === $cur_timeout || '12' === $cur_timeout || '25' === $cur_timeout ) {
                        $m->update_option( 'timeout_sec', '10' );
                }
        }
}

add_action( 'woocommerce_shipping_init', 'ccpatio_hub_shipping_init' );

function ccpatio_hub_shipping_init() {
        if ( ! class_exists( 'WC_Shipping_Method' ) ) {
                return;
        }

        class WC_CCPatio_Hub_Shipping_Method extends WC_Shipping_Method {
                public function __construct( $instance_id = 0 ) {
                        $this->id                 = 'ccpatio_hub_shipping';
                        $this->instance_id        = absint( $instance_id );
                        $this->method_title       = __( 'CC Patio Hub Freight', 'ccpatio-hub-shipping' );
                        $this->method_description = sprintf(
                                /* translators: 1: plugin version 2: build stamp */
                                __( 'Live Hub LTL quotes (FedEx + Phoenix Factory Will Call). Plugin v%s (%s).', 'ccpatio-hub-shipping' ),
                                CCPATIO_HUB_SHIPPING_VERSION,
                                CCPATIO_HUB_SHIPPING_BUILD
                        );
                        $this->supports           = array(
                                'shipping-zones',
                                'instance-settings',
                                'instance-settings-modal',
                        );
                        $this->init();
                }

                public function init() {
                        $this->init_form_fields();
                        $this->init_settings();
                        $this->title = $this->get_option( 'title', __( 'CC Patio Freight', 'ccpatio-hub-shipping' ) );
                        add_action(
                                'woocommerce_update_options_shipping_' . $this->id,
                                array( $this, 'process_admin_options' )
                        );
                }

                /**
                 * Resolve Hub URL — prefer instance setting, else baked constant, else production default.
                 * Prevents empty/stale shipping-method settings from forcing emergency_fallback.
                 */
                private function resolve_hub_url() {
                        $hub = untrailingslashit( (string) $this->get_option( 'hub_url', '' ) );
                        if ( '' === $hub && defined( 'CCPATIO_HUB_BAKED_HUB_URL' ) && CCPATIO_HUB_BAKED_HUB_URL && false === strpos( CCPATIO_HUB_BAKED_HUB_URL, '%%CCPATIO_' ) ) {
                                $hub = untrailingslashit( (string) CCPATIO_HUB_BAKED_HUB_URL );
                        }
                        if ( '' === $hub ) {
                                $hub = 'https://hub.ccpatio.com';
                        }
                        return $hub;
                }

                /**
                 * Resolve shared secret — prefer instance setting, else baked constant.
                 * Must match Hub env WOO_SHIPPING_QUOTE_SECRET.
                 */
                private function resolve_shared_secret() {
                        $secret = (string) $this->get_option( 'shared_secret', '' );
                        if ( '' === $secret && defined( 'CCPATIO_HUB_BAKED_SHARED_SECRET' ) && CCPATIO_HUB_BAKED_SHARED_SECRET && false === strpos( CCPATIO_HUB_BAKED_SHARED_SECRET, '%%CCPATIO_' ) ) {
                                $secret = (string) CCPATIO_HUB_BAKED_SHARED_SECRET;
                        }
                        return $secret;
                }

                public function init_form_fields() {
                        $baked_hub = 'https://hub.ccpatio.com';
                        if ( defined( 'CCPATIO_HUB_BAKED_HUB_URL' ) && CCPATIO_HUB_BAKED_HUB_URL && false === strpos( CCPATIO_HUB_BAKED_HUB_URL, '%%CCPATIO_' ) ) {
                                $baked_hub = (string) CCPATIO_HUB_BAKED_HUB_URL;
                        }
                        $this->instance_form_fields = array(
                                'title'                   => array(
                                        'title'   => __( 'Method title', 'ccpatio-hub-shipping' ),
                                        'type'    => 'text',
                                        'default' => __( 'CC Patio Freight', 'ccpatio-hub-shipping' ),
                                ),
                                'hub_url'                 => array(
                                        'title'       => __( 'Hub URL', 'ccpatio-hub-shipping' ),
                                        'type'        => 'text',
                                        'description' => sprintf(
                                                /* translators: %s: plugin version */
                                                __( 'Base URL for Hub Middleware (POST /api/shipping/quote). Plugin v%s.', 'ccpatio-hub-shipping' ),
                                                CCPATIO_HUB_SHIPPING_VERSION
                                        ),
                                        'default'     => $baked_hub,
                                        'desc_tip'    => true,
                                ),
                                'shared_secret'           => array(
                                        'title'       => __( 'Shared secret', 'ccpatio-hub-shipping' ),
                                        'type'        => 'password',
                                        'description' => __( 'Sent as X-CCPatio-Shipping-Secret. Must match Hub WOO_SHIPPING_QUOTE_SECRET.', 'ccpatio-hub-shipping' ),
                                        'default'     => '',
                                        'desc_tip'    => true,
                                ),
                                'timeout_sec'             => array(
                                        'title'   => __( 'Timeout (seconds)', 'ccpatio-hub-shipping' ),
                                        'type'    => 'number',
                                        'default' => '10',
                                        'description' => __( 'Primary Hub quote timeout. v1.8.6 retries once at 5s on 502/503/504 (≤16s wall).', 'ccpatio-hub-shipping' ),
                                ),
                                'emergency_fallback_cost' => array(
                                        'title'   => __( 'Emergency fallback cost', 'ccpatio-hub-shipping' ),
                                        'type'    => 'price',
                                        'default' => '395.00',
                                ),
                        );
                }

                /**
                 * Never leave checkout with zero rates (P0-10).
                 * Estimated LTL Freight $395 + $0 Phoenix Factory Will Call only (v1.7.2 / buyer-options-ssot).
                 * Scottsdale / Solana Beach showroom pickups are intentionally omitted.
                 * v1.8.0 (F04): when a 5-digit ZIP is known the label reads "Standard LTL Freight (Estimated)"
                 * and _ccpatio_fallback_reason records why (timeout/http/empty/auth/transport/no_zip/no_items).
                 */
                private function add_emergency_checkout_rates( $zip_known = false, $reason = '', $allow_zero_rate = false ) {
                        $fallback = (float) $this->get_option( 'emergency_fallback_cost', '395.00' );
                        $label    = $zip_known
                                ? __( 'Standard LTL Freight (Estimated)', 'ccpatio-hub-shipping' )
                                : __( 'Estimated LTL Freight — Enter ZIP for Live Rate', 'ccpatio-hub-shipping' );
                        $reason   = '' !== (string) $reason ? (string) $reason : ( $zip_known ? 'empty' : 'no_zip' );
                        $this->add_rate(
                                array(
                                        'id'        => $this->get_rate_id( 'emergency_fallback' ),
                                        'label'     => $label,
                                        'cost'      => $fallback,
                                        'taxes'     => '',
                                        'calc_tax'  => 'per_order',
                                        'meta_data' => array(
                                                '_ccpatio_quote_id'         => 'emergency',
                                                '_ccpatio_pallet_count'     => 1,
                                                '_ccpatio_total_weight_lbs' => 0,
                                                '_ccpatio_rate_source'      => 'emergency_fallback',
                                                '_ccpatio_fallback_reason'  => $reason,
                                                '_ccpatio_plugin_version'   => CCPATIO_HUB_SHIPPING_VERSION,
                                                '_ccpatio_plugin_build'     => CCPATIO_HUB_SHIPPING_BUILD,
                                        ),
                                )
                        );
                        // v1.8.6 (P0-6): never register a $0.00 rate on timeout/HTTP/error payloads
                        // unless Hub (or caller) explicitly allows zero rates. Incomplete ZIP / no-items
                        // may still offer Factory Will Call.
                        $error_reasons = array( 'timeout', 'http', 'auth', 'transport', 'empty' );
                        $may_zero = $allow_zero_rate || ! in_array( $reason, $error_reasons, true );
                        if ( ! $may_zero ) {
                                return;
                        }
                        $this->add_rate(
                                array(
                                        'id'        => $this->get_rate_id( 'ccpatio_willcall_factory_phoenix' ),
                                        'label'     => __( 'Will Call — Factory Phoenix, Arizona (85043)', 'ccpatio-hub-shipping' ),
                                        'cost'      => 0,
                                        'taxes'     => false,
                                        'calc_tax'  => 'per_order',
                                        'meta_data' => array(
                                                '_ccpatio_quote_id'      => 'emergency',
                                                '_ccpatio_rate_source'   => 'factory_will_call',
                                                '_ccpatio_plugin_version'=> CCPATIO_HUB_SHIPPING_VERSION,
                                                '_ccpatio_plugin_build'  => CCPATIO_HUB_SHIPPING_BUILD,
                                        ),
                                )
                        );
                }

                public function calculate_shipping( $package = array() ) {
                        $items = array();
                        if ( ! empty( $package['contents'] ) && is_array( $package['contents'] ) ) {
                                foreach ( $package['contents'] as $line ) {
                                        if ( empty( $line['data'] ) || ! is_object( $line['data'] ) ) {
                                                continue;
                                        }
                                        $product = $line['data'];
                                        if ( ! method_exists( $product, 'needs_shipping' ) || ! $product->needs_shipping() ) {
                                                continue;
                                        }
                                        $sku = method_exists( $product, 'get_sku' ) ? $product->get_sku() : '';
                                        if ( ! is_string( $sku ) || '' === trim( $sku ) ) {
                                                continue;
                                        }
                                        $qty = isset( $line['quantity'] ) ? (float) $line['quantity'] : 1;
                                        if ( $qty <= 0 ) {
                                                continue;
                                        }
                                        $items[] = array(
                                                'sku'      => $sku,
                                                'quantity' => $qty,
                                        );
                                        if ( ! empty( $line['_ccpatio_addons_selected'] ) && is_array( $line['_ccpatio_addons_selected'] ) ) {
                                                foreach ( $line['_ccpatio_addons_selected'] as $addon ) {
                                                        if ( ! is_array( $addon ) || empty( $addon['addonSku'] ) ) {
                                                                continue;
                                                        }
                                                        $mode = isset( $addon['pricingMode'] ) ? (string) $addon['pricingMode'] : 'flat';
                                                        // per_arm qty is arm count for price only — ship one parcel per cart line.
                                                        if ( 'per_arm' === $mode ) {
                                                                $arms = isset( $addon['qty'] ) ? (int) $addon['qty'] : 0;
                                                                if ( $arms <= 0 ) {
                                                                        continue;
                                                                }
                                                                $a_qty = 1;
                                                        } else {
                                                                $a_qty = isset( $addon['qty'] ) ? max( 1, (int) $addon['qty'] ) : 1;
                                                        }
                                                        $a_item = array(
                                                                'sku'      => (string) $addon['addonSku'],
                                                                'quantity' => $a_qty * $qty,
                                                        );
                                                        if ( isset( $addon['weightLb'] ) && is_numeric( $addon['weightLb'] ) && (float) $addon['weightLb'] > 0 ) {
                                                                $a_item['weightLb'] = (float) $addon['weightLb'];
                                                        }
                                                        $items[] = $a_item;
                                                }
                                        }
                                }
                        }

                        if ( empty( $items ) ) {
                                $this->add_emergency_checkout_rates();
                                return;
                        }

                        $dest = isset( $package['destination'] ) && is_array( $package['destination'] )
                                ? $package['destination']
                                : array();

                        // Normalize destination ZIP to digits-only ZIP5. Mid-keystroke
                        // (1–4 digits) must not hit Hub/FedEx with a partial postcode —
                        // show emergency rates until the shopper finishes typing.
                        $raw_postcode = isset( $dest['postcode'] ) ? (string) $dest['postcode'] : '';
                        $zip_digits   = preg_replace( '/\\D+/', '', $raw_postcode );
                        $zip5         = substr( (string) $zip_digits, 0, 5 );
                        if ( strlen( $zip5 ) < 5 ) {
                                $this->add_emergency_checkout_rates();
                                return;
                        }

                        // Do NOT forward Woo city/state — checkout AJAX often keeps the
                        // previous city/state after the shopper types a new ZIP, which
                        // poisoned FedEx recipient matching. Hub resolves place from ZIP5.
                        $req = array(
                                'currency'    => function_exists( 'get_woocommerce_currency' ) ? get_woocommerce_currency() : 'USD',
                                'destination' => array(
                                        'country'     => isset( $dest['country'] ) && '' !== (string) $dest['country'] ? $dest['country'] : 'US',
                                        'postcode'    => $zip5,
                                        'address_1'   => isset( $dest['address'] ) ? $dest['address'] : ( isset( $dest['address_1'] ) ? $dest['address_1'] : '' ),
                                        'address_2'   => isset( $dest['address_2'] ) ? $dest['address_2'] : '',
                                        'residential' => true,
                                ),
                                'items'       => $items,
                        );

                        $cache_key = 'ccp_ship_' . md5( wp_json_encode( $req ) );
                        $cached    = null;
                        if ( function_exists( 'WC' ) && WC()->session ) {
                                $cached = WC()->session->get( $cache_key );
                        }
                        if ( empty( $cached ) ) {
                                $cached = get_transient( $cache_key );
                        }

                        $body = null;
                        if ( is_array( $cached ) && ! empty( $cached['rates'] ) ) {
                                $body = $cached;
                        } else {
                                $hub_url = $this->resolve_hub_url();
                                $secret  = $this->resolve_shared_secret();
                                // v1.8.6 (P0-6): 10s primary + 5s single retry on 502/503/504 (<=16s wall).
                                $timeout_primary = max( 2, min( 10, (int) $this->get_option( 'timeout_sec', 10 ) ) );
                                $url     = $hub_url . '/api/shipping/quote';
                                $headers = array(
                                        'Content-Type'              => 'application/json',
                                        'Accept'                    => 'application/json',
                                        'X-CCPatio-Shipping-Secret'  => $secret,
                                );
                                $body_json = wp_json_encode( $req );

                                $response = wp_remote_post(
                                        $url,
                                        array(
                                                'timeout' => $timeout_primary,
                                                'headers' => $headers,
                                                'body'    => $body_json,
                                        )
                                );
                                $code = is_wp_error( $response ) ? 0 : (int) wp_remote_retrieve_response_code( $response );
                                if ( ! is_wp_error( $response ) && in_array( $code, array( 502, 503, 504 ), true ) ) {
                                        $response = wp_remote_post(
                                                $url,
                                                array(
                                                        'timeout' => 5,
                                                        'headers' => $headers,
                                                        'body'    => $body_json,
                                                )
                                        );
                                        $code = is_wp_error( $response ) ? 0 : (int) wp_remote_retrieve_response_code( $response );
                                }

                                if ( is_wp_error( $response ) ) {
                                        $err_msg = strtolower( (string) $response->get_error_message() );
                                        $reason  = ( false !== strpos( $err_msg, 'timed out' ) || false !== strpos( $err_msg, 'timeout' ) ) ? 'timeout' : 'transport';
                                        // Look-Ahead 1.4: never cache/register a $0 rate on hold/error — surface transient notice instead.
                                        ccpatio_hub_set_ship_hold( 'QUOTE_TRANSIENT_ERROR', '' );
                                        $this->add_emergency_checkout_rates( true, $reason, false );
                                        return;
                                }

                                $raw  = wp_remote_retrieve_body( $response );
                                $json = json_decode( $raw, true );
                                if ( $code < 200 || $code >= 300 ) {
                                        ccpatio_hub_set_ship_hold( 'QUOTE_TRANSIENT_ERROR', '' );
                                        $this->add_emergency_checkout_rates( true, ( 401 === $code || 403 === $code ) ? 'auth' : ( 504 === $code ? 'timeout' : 'http' ), false );
                                        return;
                                }
                                // Look-Ahead 1.4: Hub Zone 4 hard-hold (rates:[] + holdCode) — never invent $0 rates.
                                if ( is_array( $json ) && empty( $json['rates'] ) && ! empty( $json['holdCode'] ) ) {
                                        $hold_code = sanitize_text_field( (string) $json['holdCode'] );
                                        $hold_msg  = ! empty( $json['customerMessage'] ) ? sanitize_text_field( (string) $json['customerMessage'] ) : '';
                                        ccpatio_hub_set_ship_hold( $hold_code, $hold_msg );
                                        return;
                                }
                                if ( ! is_array( $json ) || ( empty( $json['rates'] ) && empty( $json['ltlBlockedReason'] ) ) ) {
                                        ccpatio_hub_set_ship_hold( 'QUOTE_TRANSIENT_ERROR', '' );
                                        $this->add_emergency_checkout_rates( true, 'empty', ! empty( $json['allowZeroRate'] ) );
                                        return;
                                }

                                $body = $json;
                                $quote_verified = ! empty( $body['integrity']['quoteVerified'] );
                                // v1.8.6 (P0-6): only cache verified quotes — never poison WC()->session on errors.
                                if ( $quote_verified ) {
                                        if ( function_exists( 'WC' ) && WC()->session ) {
                                                WC()->session->set( $cache_key, $body );
                                        }
                                        set_transient( $cache_key, $body, 900 );
                                }
                        }

                        if ( ! empty( $body['freightConciergeNotice'] ) && is_string( $body['freightConciergeNotice'] ) && function_exists( 'wc_add_notice' ) && function_exists( 'wc_has_notice' ) ) {
                                $notice = (string) $body['freightConciergeNotice'];
                                if ( ! wc_has_notice( $notice, 'notice' ) ) {
                                        wc_add_notice( $notice, 'notice' );
                                }
                        }

                        $quote_id     = isset( $body['quoteId'] ) ? (string) $body['quoteId'] : '';
                        $pallet_count = isset( $body['palletSummary']['palletCount'] ) ? (int) $body['palletSummary']['palletCount'] : 0;
                        $total_lbs    = isset( $body['palletSummary']['totalWeightLbs'] ) ? (float) $body['palletSummary']['totalWeightLbs'] : 0;

                        $added = 0;
                        foreach ( ( isset( $body['rates'] ) && is_array( $body['rates'] ) ? $body['rates'] : array() ) as $rate ) {
                                if ( ! is_array( $rate ) || empty( $rate['id'] ) ) {
                                        continue;
                                }
                                $cost     = isset( $rate['cost'] ) ? (float) $rate['cost'] : 0;
                                $taxable  = ! isset( $rate['taxable'] ) || false !== $rate['taxable'];
                                $label    = isset( $rate['label'] ) ? (string) $rate['label'] : (string) $rate['id'];
                                $source   = isset( $rate['rateSource'] ) ? (string) $rate['rateSource'] : '';

                                $this->add_rate(
                                        array(
                                                'id'        => $this->get_rate_id( (string) $rate['id'] ),
                                                'label'     => $label,
                                                'cost'      => $cost,
                                                // '' lets Woo/TaxJar compute shipping tax; false = tax-exempt pickup.
                                                'taxes'     => $taxable ? '' : false,
                                                'calc_tax'  => 'per_order',
                                                'meta_data' => array(
                                                        '_ccpatio_quote_id'         => $quote_id,
                                                        '_ccpatio_pallet_count'     => $pallet_count,
                                                        '_ccpatio_total_weight_lbs' => $total_lbs,
                                                        '_ccpatio_rate_source'      => $source,
                                                ),
                                        )
                                );
                                $added++;
                        }
                        if ( $added > 0 ) {
                                // Valid rates returned — clear any prior Zone 4 / transient hold.
                                ccpatio_hub_set_ship_hold( '', '' );
                        } elseif ( ! empty( $body['holdCode'] ) ) {
                                $hold_code = sanitize_text_field( (string) $body['holdCode'] );
                                $hold_msg  = ! empty( $body['customerMessage'] ) ? sanitize_text_field( (string) $body['customerMessage'] ) : '';
                                ccpatio_hub_set_ship_hold( $hold_code, $hold_msg );
                        } else {
                                ccpatio_hub_set_ship_hold( 'QUOTE_TRANSIENT_ERROR', '' );
                                $this->add_emergency_checkout_rates( true, 'empty' );
                        }
                }
        }
}

add_filter( 'woocommerce_shipping_methods', 'ccpatio_hub_shipping_add_method' );
add_filter( 'woocommerce_no_shipping_available_html', 'ccpatio_hub_no_shipping_available_html', 20 );
add_filter( 'woocommerce_cart_no_shipping_available_html', 'ccpatio_hub_no_shipping_available_html', 20 );

function ccpatio_hub_shipping_add_method( $methods ) {
        if ( class_exists( 'WC_CCPatio_Hub_Shipping_Method' ) ) {
                $methods['ccpatio_hub_shipping'] = 'WC_CCPatio_Hub_Shipping_Method';
        }
        return $methods;
}

/**
 * Verified Scottsdale showroom phone (GHL/Twilio DID +14809494500).
 * WP setting showroom_phone may override; never invent an unverified number.
 */
function ccpatio_hub_showroom_phone() {
        $defaults = function_exists( 'ccpatio_hub_sync_defaults' )
                ? ccpatio_hub_sync_defaults()
                : array( 'showroom_phone' => '480-949-4500' );
        $opts  = wp_parse_args( get_option( 'ccpatio_hub_sync_settings', array() ), $defaults );
        $phone = isset( $opts['showroom_phone'] ) ? trim( (string) $opts['showroom_phone'] ) : '';
        if ( '' === $phone ) {
                $phone = '480-949-4500';
        }
        return $phone;
}

/** Persist / clear Zone 4 Concierge or transient hold metadata in WC session. */
function ccpatio_hub_set_ship_hold( $hold_code, $hold_msg = '' ) {
        if ( ! function_exists( 'WC' ) || ! WC() || ! WC()->session ) {
                return;
        }
        $code = is_string( $hold_code ) ? trim( $hold_code ) : '';
        $msg  = is_string( $hold_msg ) ? trim( $hold_msg ) : '';
        if ( '' === $code ) {
                WC()->session->set( 'ccpatio_last_ship_hold_code', null );
                WC()->session->set( 'ccpatio_last_ship_hold_msg', null );
                return;
        }
        WC()->session->set( 'ccpatio_last_ship_hold_code', $code );
        WC()->session->set( 'ccpatio_last_ship_hold_msg', $msg );
}

/**
 * Look-Ahead 1.4: replace Woo's generic "No shipping options were found" with a
 * Concierge CTA (CONCIERGE_*) or a transient retry notice (QUOTE_TRANSIENT_ERROR).
 */
function ccpatio_hub_no_shipping_available_html( $html ) {
        $hold_code = '';
        $hold_msg  = '';
        if ( function_exists( 'WC' ) && WC() && WC()->session ) {
                $hold_code = (string) WC()->session->get( 'ccpatio_last_ship_hold_code' );
                $hold_msg  = (string) WC()->session->get( 'ccpatio_last_ship_hold_msg' );
        }
        $phone = ccpatio_hub_showroom_phone();
        $tel   = preg_replace( '/\\D+/', '', $phone );
        if ( '' !== $hold_code && 0 === strpos( $hold_code, 'CONCIERGE_' ) ) {
                $detail = '' !== $hold_msg
                        ? $hold_msg
                        : __( 'Your selection includes an oversized 120" piece or specialty delivery destination requiring custom crated White-Glove routing.', 'ccpatio-hub-shipping' );
                return '<div class="ccpatio-concierge-hold" style="border:1px solid #c4a574;background:#faf7f2;padding:16px 18px;border-radius:8px;line-height:1.45;">'
                        . '<strong style="display:block;margin-bottom:6px;">' . esc_html__( 'Custom White-Glove Freight Quote Required', 'ccpatio-hub-shipping' ) . '</strong>'
                        . '<p style="margin:0 0 8px;">' . esc_html( $detail ) . '</p>'
                        . '<p style="margin:0;">' . esc_html__( 'Please call our Scottsdale Showroom', 'ccpatio-hub-shipping' )
                        . ' <a href="tel:+1' . esc_attr( $tel ) . '" style="font-weight:700;color:#1c1917;">' . esc_html( $phone ) . '</a>'
                        . ' ' . esc_html__( 'or Solana Beach Showroom to finalize your custom freight quote and lock your production slot.', 'ccpatio-hub-shipping' )
                        . '</p></div>';
        }
        if ( 'QUOTE_TRANSIENT_ERROR' === $hold_code || '' === $hold_code ) {
                return '<div class="ccpatio-ship-transient" style="border:1px solid #a1a1aa;background:#fafafa;padding:16px 18px;border-radius:8px;line-height:1.45;">'
                        . '<strong style="display:block;margin-bottom:6px;">' . esc_html__( 'Live Freight Rating Temporarily Unavailable', 'ccpatio-hub-shipping' ) . '</strong>'
                        . '<p style="margin:0 0 8px;">' . esc_html__( 'Carrier servers took too long to respond. Please click Update Totals / re-enter your ZIP code in a moment, or contact our showroom to complete your order.', 'ccpatio-hub-shipping' ) . '</p>'
                        . '<p style="margin:0;">' . esc_html__( 'Showroom:', 'ccpatio-hub-shipping' )
                        . ' <a href="tel:+1' . esc_attr( $tel ) . '" style="font-weight:700;color:#1c1917;">' . esc_html( $phone ) . '</a></p></div>';
        }
        return $html;
}

/**
 * WooCommerce → CC Patio Hub Sync — 1-Click Pull & Sync importer
 * + 1-Click Auto-Configure Store (local PHP, firewall-proof).
 * Chunked WP AJAX batches; PHP 7.4–8.3 safe.
 */
add_action( 'admin_menu', 'ccpatio_hub_sync_admin_menu' );
add_action( 'wp_ajax_ccpatio_hub_pull_sync', 'ccpatio_hub_pull_sync_ajax' );
add_action( 'wp_ajax_ccpatio_hub_auto_configure', 'ccpatio_hub_auto_configure_ajax' );
add_action( 'woocommerce_checkout_create_order_line_item', 'ccpatio_hub_stamp_finish_skus', 20, 4 );

function ccpatio_hub_sync_admin_menu() {
        add_submenu_page(
                'woocommerce',
                __( 'CC Patio Hub Sync', 'ccpatio-hub-shipping' ),
                __( 'CC Patio Hub Sync', 'ccpatio-hub-shipping' ),
                'manage_woocommerce',
                'ccpatio-hub-sync',
                'ccpatio_hub_sync_render_page'
        );
}

function ccpatio_hub_sync_defaults() {
        $hub = 'https://hub.ccpatio.com';
        $secret = '';
        $token = '';
        $webhook_secret = '';
        if ( defined( 'CCPATIO_HUB_BAKED_HUB_URL' ) && CCPATIO_HUB_BAKED_HUB_URL && false === strpos( CCPATIO_HUB_BAKED_HUB_URL, '%%CCPATIO_' ) ) {
                $hub = CCPATIO_HUB_BAKED_HUB_URL;
        }
        if ( defined( 'CCPATIO_HUB_BAKED_SHARED_SECRET' ) && CCPATIO_HUB_BAKED_SHARED_SECRET && false === strpos( CCPATIO_HUB_BAKED_SHARED_SECRET, '%%CCPATIO_' ) ) {
                $secret = CCPATIO_HUB_BAKED_SHARED_SECRET;
        }
        if ( defined( 'CCPATIO_HUB_BAKED_PULL_TOKEN' ) && CCPATIO_HUB_BAKED_PULL_TOKEN && false === strpos( CCPATIO_HUB_BAKED_PULL_TOKEN, '%%CCPATIO_' ) ) {
                $token = CCPATIO_HUB_BAKED_PULL_TOKEN;
        }
        if ( defined( 'CCPATIO_HUB_BAKED_WEBHOOK_SECRET' ) && CCPATIO_HUB_BAKED_WEBHOOK_SECRET && false === strpos( CCPATIO_HUB_BAKED_WEBHOOK_SECRET, '%%CCPATIO_' ) ) {
                $webhook_secret = CCPATIO_HUB_BAKED_WEBHOOK_SECRET;
        }
        return array(
                'hub_url'                       => $hub,
                'shared_secret'                 => $secret,
                'pull_token'                    => $token,
                'webhook_secret'                => $webhook_secret,
                // Verified Scottsdale showroom main DID (GHL/Twilio +14809494500). Override in WP settings if needed.
                'showroom_phone'                => '480-949-4500',
                // v1.8.0 (F32): default ON — every FIN-* order is custom built-to-order and must acknowledge terms.
                'enable_custom_order_terms' => '1',
                // v1.7.3 (#5): Dynamic selected-size & dimensions subheader directly beneath product H1 (default ON).
                'enable_dynamic_size_subheader' => '1',
        );
}

function ccpatio_hub_sync_render_page() {
        if ( ! current_user_can( 'manage_woocommerce' ) ) {
                return;
        }
        $opts = wp_parse_args( get_option( 'ccpatio_hub_sync_settings', array() ), ccpatio_hub_sync_defaults() );
        if ( isset( $_POST['ccpatio_hub_sync_save'] ) && check_admin_referer( 'ccpatio_hub_sync_save' ) ) {
                $opts['hub_url']                       = isset( $_POST['hub_url'] ) ? esc_url_raw( wp_unslash( $_POST['hub_url'] ) ) : $opts['hub_url'];
                $opts['shared_secret']                 = isset( $_POST['shared_secret'] ) ? sanitize_text_field( wp_unslash( $_POST['shared_secret'] ) ) : '';
                $opts['pull_token']                    = isset( $_POST['pull_token'] ) ? sanitize_text_field( wp_unslash( $_POST['pull_token'] ) ) : ( isset( $opts['pull_token'] ) ? $opts['pull_token'] : '' );
                $opts['webhook_secret']                = isset( $_POST['webhook_secret'] ) ? sanitize_text_field( wp_unslash( $_POST['webhook_secret'] ) ) : ( isset( $opts['webhook_secret'] ) ? $opts['webhook_secret'] : '' );
                $opts['enable_custom_order_terms']     = ! empty( $_POST['enable_custom_order_terms'] ) ? '1' : '0';
                $opts['enable_dynamic_size_subheader'] = ! empty( $_POST['enable_dynamic_size_subheader'] ) ? '1' : '0';
                if ( isset( $_POST['showroom_phone'] ) ) {
                        $phone_raw = sanitize_text_field( wp_unslash( $_POST['showroom_phone'] ) );
                        $digits    = preg_replace( '/\\D+/', '', $phone_raw );
                        $opts['showroom_phone'] = ( 10 === strlen( (string) $digits ) )
                                ? ( substr( $digits, 0, 3 ) . '-' . substr( $digits, 3, 3 ) . '-' . substr( $digits, 6, 4 ) )
                                : ( '' !== $phone_raw ? $phone_raw : '480-949-4500' );
                }
                update_option( 'ccpatio_hub_sync_settings', $opts );
                update_option( 'ccpatio_allow_canary_publish', ! empty( $_POST['ccpatio_allow_canary_publish'] ) ? '1' : '0' );
                // v1.8.23 owner switches (default OFF): Hub JSON-LD in wp_head and the llms.txt proxy. Autoloaded
                // (Stage 4 QC): the proxy reads its switch on every front-end request, so it must not cost a query.
                update_option( 'ccpatio_hub_jsonld_live', ! empty( $_POST['ccpatio_hub_jsonld_live'] ) ? '1' : '0' );
                update_option( 'ccpatio_hub_llms_proxy', ! empty( $_POST['ccpatio_hub_llms_proxy'] ) ? '1' : '0' );
                if ( isset( $_POST['ccpatio_hub_w3d_native_mode'] ) ) {
                        $mode_in = sanitize_text_field( wp_unslash( $_POST['ccpatio_hub_w3d_native_mode'] ) );
                        if ( in_array( $mode_in, array( 'live', 'log', 'off' ), true ) ) {
                                $prev_mode = (string) get_option( 'ccpatio_hub_w3d_native_mode', 'live' );
                                update_option( 'ccpatio_hub_w3d_native_mode', $mode_in, false );
                                if ( $prev_mode !== $mode_in && function_exists( 'ccpatio_hub_purge_phase1_pdp_caches' ) ) {
                                        ccpatio_hub_purge_phase1_pdp_caches();
                                }
                        }
                }
                echo '<div class="notice notice-success"><p>' . esc_html__( 'Settings saved.', 'ccpatio-hub-shipping' ) . '</p></div>';
        }
        ?>
        <div class="wrap" id="ccpatio-hub-sync-page">
                <h1><?php echo esc_html__( 'WooCommerce → CC Patio Hub Sync', 'ccpatio-hub-shipping' ); ?></h1>
                <p><?php echo esc_html__( 'Pull certified finishes + products from CC Patio Hub and upsert Variable/Simple products, Size/Configuration variations, freight dims, Build Dim attributes, and APF swatches.', 'ccpatio-hub-shipping' ); ?></p>
                <form method="post">
                        <?php wp_nonce_field( 'ccpatio_hub_sync_save' ); ?>
                        <table class="form-table">
                                <tr>
                                        <th><label for="hub_url"><?php echo esc_html__( 'Hub URL', 'ccpatio-hub-shipping' ); ?></label></th>
                                        <td><input name="hub_url" id="hub_url" type="url" class="regular-text" value="<?php echo esc_attr( $opts['hub_url'] ); ?>" /></td>
                                </tr>
                                <tr>
                                        <th><label for="shared_secret"><?php echo esc_html__( 'Shared secret', 'ccpatio-hub-shipping' ); ?></label></th>
                                        <td><input name="shared_secret" id="shared_secret" type="password" class="regular-text" value="<?php echo esc_attr( $opts['shared_secret'] ); ?>" /></td>
                                </tr>
                                <tr>
                                        <th><label for="pull_token"><?php echo esc_html__( 'Pull-feed token (optional)', 'ccpatio-hub-shipping' ); ?></label></th>
                                        <td><input name="pull_token" id="pull_token" type="password" class="regular-text" value="<?php echo esc_attr( isset( $opts['pull_token'] ) ? $opts['pull_token'] : '' ); ?>" /></td>
                                </tr>
                                <tr>
                                        <th><label for="webhook_secret"><?php echo esc_html__( 'Order webhook secret (optional — preserves existing if blank)', 'ccpatio-hub-shipping' ); ?></label></th>
                                        <td><input name="webhook_secret" id="webhook_secret" type="password" class="regular-text" value="<?php echo esc_attr( isset( $opts['webhook_secret'] ) ? $opts['webhook_secret'] : '' ); ?>" /></td>
                                </tr>
                                <tr>
                                        <th><label for="showroom_phone"><?php echo esc_html__( 'Showroom phone (Concierge hold CTA)', 'ccpatio-hub-shipping' ); ?></label></th>
                                        <td>
                                                <input name="showroom_phone" id="showroom_phone" type="text" class="regular-text" value="<?php echo esc_attr( isset( $opts['showroom_phone'] ) ? (string) $opts['showroom_phone'] : '480-949-4500' ); ?>" />
                                                <p class="description"><?php echo esc_html__( 'Verified Scottsdale showroom default is 480-949-4500. Displayed on Zone 4 Concierge / transient freight notices.', 'ccpatio-hub-shipping' ); ?></p>
                                        </td>
                                </tr>
                                <tr>
                                        <th><label for="enable_custom_order_terms"><?php echo esc_html__( 'Custom-Order Terms Checkout Checkbox', 'ccpatio-hub-shipping' ); ?></label></th>
                                        <td>
                                                <label>
                                                        <input name="enable_custom_order_terms" id="enable_custom_order_terms" type="checkbox" value="1" <?php checked( '1', isset( $opts['enable_custom_order_terms'] ) ? (string) $opts['enable_custom_order_terms'] : '1' ); ?> />
                                                        <?php echo esc_html__( 'Require non-refundable / 6–8 week custom-order acknowledgment at checkout (default ON since v1.8.0 — Auto-Configure forces it ON).', 'ccpatio-hub-shipping' ); ?>
                                                </label>
                                        </td>
                                </tr>
                                <tr>
                                        <th><label for="ccpatio_allow_canary_publish"><?php echo esc_html__( 'Allow Canary Publish (FIN-TST-CANARY-01)', 'ccpatio-hub-shipping' ); ?></label></th>
                                        <td>
                                                <label>
                                                        <input name="ccpatio_allow_canary_publish" id="ccpatio_allow_canary_publish" type="checkbox" value="1" <?php checked( '1', (string) get_option( 'ccpatio_allow_canary_publish', '0' ) ); ?> />
                                                        <?php echo esc_html__( 'Keep the FIN-TST-CANARY-01 / #30724 canary published during the Pull & Sync surgical draft pass (default OFF — canary is drafted).', 'ccpatio-hub-shipping' ); ?>
                                                </label>
                                        </td>
                                </tr>
                                <tr>
                                        <th><label for="ccpatio_hub_w3d_native_mode"><?php echo esc_html__( '3D Swatch Mode (native handshake)', 'ccpatio-hub-shipping' ); ?></label></th>
                                        <td>
                                                <select name="ccpatio_hub_w3d_native_mode" id="ccpatio_hub_w3d_native_mode">
                                                        <?php $w3d_mode = (string) get_option( 'ccpatio_hub_w3d_native_mode', 'live' ); ?>
                                                        <option value="live" <?php selected( $w3d_mode, 'live' ); ?>>live</option>
                                                        <option value="log" <?php selected( $w3d_mode, 'log' ); ?>>log</option>
                                                        <option value="off" <?php selected( $w3d_mode, 'off' ); ?>>off</option>
                                                </select>
                                                <p class="description"><?php echo esc_html__( 'live = native once sync succeeds; log = dry testing with Legacy JS; off = force Legacy immediately.', 'ccpatio-hub-shipping' ); ?></p>
                                        </td>
                                </tr>
                                <tr>
                                        <th><label for="ccpatio_hub_jsonld_live"><?php echo esc_html__( 'Hub Product Structured Data (JSON-LD)', 'ccpatio-hub-shipping' ); ?></label></th>
                                        <td>
                                                <label>
                                                        <input name="ccpatio_hub_jsonld_live" id="ccpatio_hub_jsonld_live" type="checkbox" value="1" <?php checked( '1', (string) get_option( 'ccpatio_hub_jsonld_live', '0' ) ); ?> />
                                                        <?php echo esc_html__( 'Print the Hub product JSON-LD on product pages and hide duplicate WooCommerce / SASWP / Rank Math Product markup (default OFF).', 'ccpatio-hub-shipping' ); ?>
                                                </label>
                                        </td>
                                </tr>
                                <tr>
                                        <th><label for="ccpatio_hub_llms_proxy"><?php echo esc_html__( 'Serve /llms.txt from the Hub', 'ccpatio-hub-shipping' ); ?></label></th>
                                        <td>
                                                <label>
                                                        <input name="ccpatio_hub_llms_proxy" id="ccpatio_hub_llms_proxy" type="checkbox" value="1" <?php checked( '1', (string) get_option( 'ccpatio_hub_llms_proxy', '0' ) ); ?> />
                                                        <?php echo esc_html__( 'Answer /llms.txt and /llms-full.txt with the Hub feed (1 hour cache, Hub robots header kept). Default OFF.', 'ccpatio-hub-shipping' ); ?>
                                                </label>
                                        </td>
                                </tr>
                                <tr>
                                        <th><label for="enable_dynamic_size_subheader"><?php echo esc_html__( 'Dynamic Selected-Size Subheader (Under Product Title)', 'ccpatio-hub-shipping' ); ?></label></th>
                                        <td>
                                                <label>
                                                        <input name="enable_dynamic_size_subheader" id="enable_dynamic_size_subheader" type="checkbox" value="1" <?php checked( '1', isset( $opts['enable_dynamic_size_subheader'] ) ? (string) $opts['enable_dynamic_size_subheader'] : '1' ); ?> />
                                                        <?php echo esc_html__( 'Display selected variation size & dimensions (or default _ccpatio_subheader_text) directly beneath the product H1 and above price (default ON).', 'ccpatio-hub-shipping' ); ?>
                                                </label>
                                        </td>
                                </tr>
                        </table>
                        <p><button type="submit" name="ccpatio_hub_sync_save" class="button button-secondary"><?php echo esc_html__( 'Save settings', 'ccpatio-hub-shipping' ); ?></button></p>
                </form>
                <p>
                        <button type="button" class="button button-primary" id="ccpatio-hub-pull-sync-btn"
                                data-nonce="<?php echo esc_attr( wp_create_nonce( 'ccpatio_hub_pull_sync' ) ); ?>">
                                <?php echo esc_html__( 'Pull & Sync Certified Finishes + Products from CC Patio Hub', 'ccpatio-hub-shipping' ); ?>
                        </button>
                        <button type="button" class="button button-secondary" id="ccpatio-hub-auto-configure-btn"
                                data-nonce="<?php echo esc_attr( wp_create_nonce( 'ccpatio_hub_auto_configure' ) ); ?>"
                                style="margin-left:8px;">
                                <?php echo esc_html__( '1-Click Auto-Configure Store Settings, Webhooks, Shipping Zone & TaxJar Flags', 'ccpatio-hub-shipping' ); ?>
                        </button>
                </p>
                <pre id="ccpatio-hub-sync-log" style="max-height:320px;overflow:auto;background:#111;color:#eee;padding:12px;"></pre>
        </div>
        <script>
        (function () {
                var btn = document.getElementById('ccpatio-hub-pull-sync-btn');
                var autoBtn = document.getElementById('ccpatio-hub-auto-configure-btn');
                var log = document.getElementById('ccpatio-hub-sync-log');
                if (!log) return;
                function stripHtml(s) {
                        return String(s || '').replace(/<[^>]+>/g, ' ').replace(/\\s+/g, ' ').trim();
                }
                function parseAjaxJson(res, raw) {
                        try {
                                return JSON.parse(raw);
                        } catch (e) {
                                var clean = stripHtml(raw).slice(0, 220);
                                throw new Error('HTTP ' + res.status + ': ' + (clean || 'non-JSON response'));
                        }
                }
                function postAjax(fields) {
                        var body = new FormData();
                        Object.keys(fields).forEach(function (k) { body.append(k, fields[k]); });
                        return fetch(ajaxurl, { method: 'POST', credentials: 'same-origin', body: body })
                                .then(function (res) {
                                        return res.text().then(function (raw) {
                                                return { res: res, json: parseAjaxJson(res, raw), raw: raw };
                                        });
                                });
                }
                if (btn) {
                        btn.addEventListener('click', function () {
                                btn.disabled = true;
                                log.textContent = 'Pulling feed from Hub (paginated v1.8.24)…\\n';
                                var phase = 'finishes';
                                var offset = 0;
                                var limit = 6;
                                var lastFields = null;
                                var RETRY_DELAYS_MS = [2000, 4000, 8000];
                                function sleepMs(ms) {
                                        return new Promise(function (resolve) { setTimeout(resolve, ms); });
                                }
                                function isRetryablePullFailure(msg, err) {
                                        var text = String(msg || (err && err.message) || err || '');
                                        if (/Hub pull failed HTTP (502|503|504)/i.test(text)) return true;
                                        if (/HTTP (502|503|504)\\b/i.test(text)) return true;
                                        if (/timeout|timed out|network|Failed to fetch|Load failed/i.test(text)) return true;
                                        return false;
                                }
                                function runChunk(autoRetryAttempt) {
                                        var attempt = typeof autoRetryAttempt === 'number' ? autoRetryAttempt : 0;
                                        var fields = {
                                                action: 'ccpatio_hub_pull_sync',
                                                nonce: btn.getAttribute('data-nonce'),
                                                phase: phase
                                        };
                                        // Explicit append keys kept for contract tests + chunked resume.
                                        lastFields = fields;
                                        return fetch(ajaxurl, { method: 'POST', credentials: 'same-origin', body: (function () {
                                                var body = new FormData();
                                                Object.keys(fields).forEach(function (k) { body.append(k, fields[k]); });
                                                body.append('offset', String(offset));
                                                body.append('limit', String(limit));
                                                return body;
                                        })() })
                                                .then(function (res) {
                                                        return res.text().then(function (raw) {
                                                                return { res: res, json: parseAjaxJson(res, raw), raw: raw };
                                                        });
                                                })
                                                .then(function (pack) {
                                                        var json = pack.json;
                                                        if (!json || !json.success) {
                                                                var msg = (json && json.data && json.data.message) ? json.data.message : JSON.stringify(json);
                                                                if (json && json.data && json.data.file) {
                                                                        msg += ' (' + json.data.file + ':' + json.data.line + ')';
                                                                }
                                                                if (isRetryablePullFailure(msg) && attempt < RETRY_DELAYS_MS.length) {
                                                                        var delay = RETRY_DELAYS_MS[attempt];
                                                                        log.textContent += msg + ' — auto-retry ' + (attempt + 1) + '/' + RETRY_DELAYS_MS.length + ' in ' + (delay / 1000) + 's…\\n';
                                                                        return sleepMs(delay).then(function () { return runChunk(attempt + 1); });
                                                                }
                                                                log.textContent += msg + '\\n';
                                                                addRetry();
                                                                btn.disabled = false;
                                                                return;
                                                        }
                                                        var d = json.data || {};
                                                        if (d.item_warnings && d.item_warnings.length) {
                                                                log.textContent += 'Warnings: ' + d.item_warnings.join('; ') + '\\n';
                                                        }
                                                        if (d.sku_match_log && d.sku_match_log.length) {
                                                                log.textContent += 'SKU match (' + d.sku_match_log.length + '): ';
                                                                for (var mi = 0; mi < Math.min(d.sku_match_log.length, 12); mi++) {
                                                                        var m = d.sku_match_log[mi] || {};
                                                                        log.textContent += (m.parent_sku || '?') + '→' + (m.matched_via || '?') + (m.product_id ? ('#' + m.product_id) : '') + '; ';
                                                                }
                                                                if (d.sku_match_log.length > 12) {
                                                                        log.textContent += '…+' + (d.sku_match_log.length - 12) + ' more; ';
                                                                }
                                                                log.textContent += '\\n';
                                                        }
                                                        log.textContent += (d.message || 'Batch ok') + '\\n';
                                                        if (typeof d.completedFamilies === 'number' && typeof d.totalFamilies === 'number') {
                                                                log.textContent += 'Synced ' + d.completedFamilies + ' / ' + d.totalFamilies + ' families...\\n';
                                                        }
                                                        if (d.nextPhase) {
                                                                phase = String(d.nextPhase);
                                                                offset = typeof d.nextOffset === 'number' ? d.nextOffset : 0;
                                                                return runChunk();
                                                        }
                                                        if (d.nextOffset != null && d.nextOffset !== false && d.nextOffset !== '') {
                                                                offset = Number(d.nextOffset);
                                                                phase = 'products';
                                                                return runChunk();
                                                        }
                                                        log.textContent += 'Pull & Sync complete.\\n';
                                                        btn.disabled = false;
                                                })
                                                .catch(function (err) {
                                                        var emsg = String(err && err.message ? err.message : err);
                                                        if (isRetryablePullFailure(emsg, err) && attempt < RETRY_DELAYS_MS.length) {
                                                                var delay = RETRY_DELAYS_MS[attempt];
                                                                log.textContent += emsg + ' — auto-retry ' + (attempt + 1) + '/' + RETRY_DELAYS_MS.length + ' in ' + (delay / 1000) + 's…\\n';
                                                                return sleepMs(delay).then(function () { return runChunk(attempt + 1); });
                                                        }
                                                        log.textContent += emsg + '\\n';
                                                        addRetry();
                                                        btn.disabled = false;
                                                });
                                }
                                function addRetry() {
                                        if (document.getElementById('ccpatio-hub-retry-batch')) return;
                                        var retry = document.createElement('button');
                                        retry.type = 'button';
                                        retry.className = 'button';
                                        retry.id = 'ccpatio-hub-retry-batch';
                                        retry.textContent = 'Retry Batch';
                                        retry.style.marginLeft = '8px';
                                        retry.addEventListener('click', function () {
                                                retry.remove();
                                                btn.disabled = true;
                                                log.textContent += 'Retrying last batch…\\n';
                                                runChunk();
                                        });
                                        btn.parentNode.appendChild(retry);
                                }
                                runChunk();
                        });
                }
                if (autoBtn) {
                        autoBtn.addEventListener('click', function () {
                                autoBtn.disabled = true;
                                log.textContent = 'Auto-configuring WooCommerce store locally…\\n';
                                postAjax({
                                        action: 'ccpatio_hub_auto_configure',
                                        nonce: autoBtn.getAttribute('data-nonce')
                                })
                                        .then(function (pack) {
                                                var json = pack.json;
                                                log.textContent += (json && json.data && json.data.message) ? json.data.message : JSON.stringify(json);
                                                autoBtn.disabled = false;
                                        })
                                        .catch(function (err) {
                                                log.textContent += String(err && err.message ? err.message : err);
                                                autoBtn.disabled = false;
                                        });
                        });
                }
        })();
        </script>
        <?php
}

/**
 * Resolve a WooCommerce global attribute id by exact name (P1-4 — never create local dupes).
 */
function ccpatio_hub_global_attribute_id( $name ) {
        $name = (string) $name;
        if ( '' === $name || ! function_exists( 'wc_get_attribute_taxonomies' ) ) {
                return 0;
        }
        $taxonomies = wc_get_attribute_taxonomies();
        if ( ! is_array( $taxonomies ) ) {
                return 0;
        }
        foreach ( $taxonomies as $tax ) {
                if ( isset( $tax->attribute_label ) && strcasecmp( (string) $tax->attribute_label, $name ) === 0 ) {
                        return isset( $tax->attribute_id ) ? (int) $tax->attribute_id : 0;
                }
                if ( isset( $tax->attribute_name ) && 'pa_' . $tax->attribute_name === wc_attribute_taxonomy_name( sanitize_title( $name ) ) ) {
                        return isset( $tax->attribute_id ) ? (int) $tax->attribute_id : 0;
                }
        }
        return 0;
}

/**
 * Ensure a WooCommerce global product attribute exists; create via wc_create_attribute when missing.
 */
function ccpatio_hub_ensure_global_attribute( $name ) {
        $name = (string) $name;
        if ( '' === $name ) {
                return 0;
        }
        $id = ccpatio_hub_global_attribute_id( $name );
        if ( $id > 0 ) {
                return $id;
        }
        if ( ! function_exists( 'wc_create_attribute' ) ) {
                return 0;
        }
        $created = wc_create_attribute(
                array(
                        'name'         => $name,
                        'slug'         => sanitize_title( $name ),
                        'type'         => 'select',
                        'order_by'     => 'menu_order',
                        'has_archives' => false,
                )
        );
        if ( is_wp_error( $created ) ) {
                return 0;
        }
        $id = (int) $created;
        // Register taxonomy so taxonomy_exists / term insert work in this request.
        $tax_name = function_exists( 'wc_attribute_taxonomy_name_by_id' ) ? wc_attribute_taxonomy_name_by_id( $id ) : '';
        if ( $tax_name && ! taxonomy_exists( $tax_name ) && function_exists( 'register_taxonomy' ) ) {
                register_taxonomy( $tax_name, array( 'product' ), array( 'hierarchical' => false ) );
        }
        delete_transient( 'wc_attribute_taxonomies' );
        return $id;
}

function ccpatio_hub_ensure_attribute_terms( $tax_name, $labels ) {
        $term_ids   = array();
        $term_slugs = array();
        foreach ( (array) $labels as $label ) {
                $label = trim( (string) $label );
                if ( '' === $label ) {
                        continue;
                }
                $existing = term_exists( $label, $tax_name );
                if ( ! $existing ) {
                        $inserted = wp_insert_term( $label, $tax_name, array( 'slug' => sanitize_title( $label ) ) );
                        if ( is_wp_error( $inserted ) ) {
                                continue;
                        }
                        $term_ids[]   = (int) $inserted['term_id'];
                        $term         = get_term( (int) $inserted['term_id'], $tax_name );
                        $term_slugs[] = $term && ! is_wp_error( $term ) ? (string) $term->slug : sanitize_title( $label );
                } else {
                        $tid          = is_array( $existing ) ? (int) $existing['term_id'] : (int) $existing;
                        $term_ids[]   = $tid;
                        $term         = get_term( $tid, $tax_name );
                        $term_slugs[] = $term && ! is_wp_error( $term ) ? (string) $term->slug : sanitize_title( $label );
                }
        }
        return array( $term_ids, $term_slugs );
}

function ccpatio_hub_term_slug_for_label( $tax_name, $label ) {
        $label = trim( (string) $label );
        if ( '' === $label ) {
                return '';
        }
        if ( taxonomy_exists( $tax_name ) ) {
                $term = get_term_by( 'name', $label, $tax_name );
                if ( $term && ! is_wp_error( $term ) ) {
                        return (string) $term->slug;
                }
                $by_slug = get_term_by( 'slug', sanitize_title( $label ), $tax_name );
                if ( $by_slug && ! is_wp_error( $by_slug ) ) {
                        return (string) $by_slug->slug;
                }
        }
        return sanitize_title( $label );
}

function ccpatio_hub_build_product_attribute( $name, $options, $variation ) {
        $attribute = new WC_Product_Attribute();
        $id        = ccpatio_hub_ensure_global_attribute( $name );
        $labels    = array_values( array_filter( array_map( 'strval', (array) $options ) ) );
        if ( $id > 0 ) {
                $attribute->set_id( $id );
                $tax_name = wc_attribute_taxonomy_name_by_id( $id );
                $attribute->set_name( $tax_name );
                if ( $tax_name && taxonomy_exists( $tax_name ) ) {
                        list( $term_ids ) = ccpatio_hub_ensure_attribute_terms( $tax_name, $labels );
                        // Woo expects term IDs (int[]) for global taxonomy attributes.
                        $attribute->set_options( $term_ids );
                } else {
                        $attribute->set_options( $labels );
                }
        } else {
                $attribute->set_name( (string) $name );
                $attribute->set_options( $labels );
        }
        $attribute->set_visible( true );
        $attribute->set_variation( (bool) $variation );
        return $attribute;
}

/**
 * Remove local (non-taxonomy) product attributes whose label duplicates an active
 * global pa_* attribute (e.g. local "Select Facing" next to pa_select-facing).
 *
 * @param array $attrs keyed attribute map for WC_Product::set_attributes.
 * @return array
 */
function ccpatio_hub_strip_local_attrs_duplicating_global( $attrs ) {
        if ( ! is_array( $attrs ) || empty( $attrs ) ) {
                return is_array( $attrs ) ? $attrs : array();
        }
        $global_labels = array();
        foreach ( $attrs as $attr ) {
                if ( ! is_object( $attr ) || ! method_exists( $attr, 'get_id' ) || ! method_exists( $attr, 'is_taxonomy' ) ) {
                        continue;
                }
                if ( (int) $attr->get_id() > 0 || ( method_exists( $attr, 'is_taxonomy' ) && $attr->is_taxonomy() ) ) {
                        $label = method_exists( $attr, 'get_name' ) ? (string) $attr->get_name() : '';
                        // Taxonomy names are pa_*; resolve human label when possible.
                        if ( 0 === strpos( $label, 'pa_' ) && function_exists( 'wc_attribute_label' ) ) {
                                $label = (string) wc_attribute_label( $label );
                        }
                        if ( '' !== $label ) {
                                $global_labels[ strtolower( $label ) ] = true;
                                $global_labels[ strtolower( sanitize_title( $label ) ) ] = true;
                        }
                }
        }
        if ( empty( $global_labels ) ) {
                return $attrs;
        }
        $out = array();
        foreach ( $attrs as $key => $attr ) {
                if ( ! is_object( $attr ) || ! method_exists( $attr, 'get_id' ) ) {
                        $out[ $key ] = $attr;
                        continue;
                }
                $is_global = ( (int) $attr->get_id() > 0 ) || ( method_exists( $attr, 'is_taxonomy' ) && $attr->is_taxonomy() );
                if ( $is_global ) {
                        $out[ $key ] = $attr;
                        continue;
                }
                $local_name = method_exists( $attr, 'get_name' ) ? (string) $attr->get_name() : (string) $key;
                $local_key = strtolower( $local_name );
                $local_slug = strtolower( sanitize_title( $local_name ) );
                if ( isset( $global_labels[ $local_key ] ) || isset( $global_labels[ $local_slug ] ) ) {
                        continue;
                }
                $out[ $key ] = $attr;
        }
        return $out;
}

/**
 * Strip trailing -PARENT shell (case-insensitive) for single-SKU normalization.
 */
function ccpatio_hub_strip_parent_shell_suffix( $sku ) {
        $sku = strtoupper( trim( (string) $sku ) );
        if ( '' === $sku ) {
                return '';
        }
        return preg_replace( '/-PARENT$/i', '', $sku );
}

/**
 * Ordered ANCHOR ↔ ANCHOR-PARENT lookup candidates (deduped).
 * Simple: bare first; Variable: -PARENT shell first.
 */
function ccpatio_hub_catalog_sku_lookup_candidates( $sku, $is_variable = false ) {
        $raw = strtoupper( trim( (string) $sku ) );
        if ( '' === $raw ) {
                return array();
        }
        $bare  = ccpatio_hub_strip_parent_shell_suffix( $raw );
        $shell = '' !== $bare ? ( $bare . '-PARENT' ) : '';
        $ordered = $is_variable
                ? array( $raw, $shell, $bare )
                : array( $raw, $bare, $shell );
        $out = array();
        foreach ( $ordered as $cand ) {
                $cand = strtoupper( trim( (string) $cand ) );
                if ( '' === $cand || in_array( $cand, $out, true ) ) {
                        continue;
                }
                $out[] = $cand;
        }
        return $out;
}

/**
 * Resolve product ID by SKU across publish/draft/pending/private/trash (wpdb + WC helper).
 * Trashed posts with colliding _sku are suffix-cleared so set_sku never throws product_invalid_sku.
 */
function ccpatio_hub_resolve_product_id_by_sku( $sku ) {
        $sku = (string) $sku;
        if ( '' === $sku ) {
                return 0;
        }
        $by_wc = function_exists( 'wc_get_product_id_by_sku' ) ? (int) wc_get_product_id_by_sku( $sku ) : 0;
        if ( $by_wc > 0 ) {
                return $by_wc;
        }
        global $wpdb;
        if ( ! $wpdb ) {
                return 0;
        }
        // phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery,WordPress.DB.DirectDatabaseQuery.NoCaching
        $row = $wpdb->get_row(
                $wpdb->prepare(
                        "SELECT p.ID, p.post_status FROM {$wpdb->postmeta} pm
                        INNER JOIN {$wpdb->posts} p ON p.ID = pm.post_id
                        WHERE pm.meta_key = '_sku' AND pm.meta_value = %s
                        AND p.post_type IN ('product','product_variation')
                        AND p.post_status IN ('publish','draft','pending','private','trash')
                        ORDER BY FIELD(p.post_status,'publish','private','pending','draft','trash'), p.ID DESC
                        LIMIT 1",
                        $sku
                )
        );
        if ( ! $row || empty( $row->ID ) ) {
                return 0;
        }
        $post_id = (int) $row->ID;
        if ( isset( $row->post_status ) && 'trash' === $row->post_status ) {
                update_post_meta( $post_id, '_sku', $sku . '__trashed_' . $post_id );
                return 0;
        }
        return $post_id;
}

/**
 * Resolve existing product via ANCHOR ↔ ANCHOR-PARENT candidates.
 * Prefers top-level product posts over product_variation.
 * Returns array( product_id, matched_sku ) or array( 0, '' ).
 */
function ccpatio_hub_resolve_product_id_by_sku_candidates( $sku, $is_variable = false ) {
        $candidates = ccpatio_hub_catalog_sku_lookup_candidates( $sku, $is_variable );
        foreach ( $candidates as $cand ) {
                $pid = ccpatio_hub_resolve_product_id_by_sku( $cand );
                if ( $pid <= 0 ) {
                        continue;
                }
                $prod = wc_get_product( $pid );
                if ( ! $prod ) {
                        continue;
                }
                // Prefer top-level products for parent matching; skip orphan variations here.
                if ( $prod->is_type( 'variation' ) ) {
                        continue;
                }
                return array( $pid, $cand );
        }
        return array( 0, '' );
}

/**
 * If child FIN-* SKUs already live under an existing Variable parent, adopt that parent
 * so Elementor layout / description / gallery stay intact.
 */
function ccpatio_hub_adopt_variable_parent_for_children( $child_skus ) {
        $votes = array();
        foreach ( (array) $child_skus as $csku ) {
                $csku = (string) $csku;
                if ( '' === $csku ) {
                        continue;
                }
                $cid = ccpatio_hub_resolve_product_id_by_sku( $csku );
                if ( ! $cid ) {
                        continue;
                }
                $child = wc_get_product( $cid );
                if ( ! $child || ! $child->is_type( 'variation' ) ) {
                        continue;
                }
                $pid = (int) $child->get_parent_id();
                if ( $pid > 0 ) {
                        $votes[ $pid ] = isset( $votes[ $pid ] ) ? $votes[ $pid ] + 1 : 1;
                }
        }
        if ( empty( $votes ) ) {
                return 0;
        }
        arsort( $votes );
        $best = (int) array_key_first( $votes );
        $prod = $best ? wc_get_product( $best ) : null;
        return ( $prod && $prod->is_type( 'variable' ) ) ? $best : 0;
}

/**
 * Variation-first resolve: find product_variation by FIN-* SKU whose post_parent is WC_Product_Variable.
 * Returns array( variation_id, parent_id ) or array( 0, 0 ).
 */
function ccpatio_hub_find_variation_owned_by_variable( $sku ) {
        $sku = (string) $sku;
        if ( '' === $sku ) {
                return array( 0, 0 );
        }
        global $wpdb;
        if ( $wpdb ) {
                // phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery,WordPress.DB.DirectDatabaseQuery.NoCaching
                $row = $wpdb->get_row(
                        $wpdb->prepare(
                                "SELECT p.ID, p.post_parent FROM {$wpdb->postmeta} pm
                                INNER JOIN {$wpdb->posts} p ON p.ID = pm.post_id
                                INNER JOIN {$wpdb->posts} parent ON parent.ID = p.post_parent
                                WHERE pm.meta_key = '_sku' AND pm.meta_value = %s
                                AND p.post_type = 'product_variation'
                                AND p.post_status IN ('publish','draft','private','pending')
                                AND parent.post_type = 'product'
                                AND parent.post_status IN ('publish','draft','private','pending')
                                ORDER BY FIELD(p.post_status,'publish','private','pending','draft'), p.ID DESC
                                LIMIT 1",
                                $sku
                        )
                );
                if ( $row && ! empty( $row->ID ) && ! empty( $row->post_parent ) ) {
                        $parent = wc_get_product( (int) $row->post_parent );
                        if ( $parent && $parent->is_type( 'variable' ) ) {
                                return array( (int) $row->ID, (int) $row->post_parent );
                        }
                }
        }
        $cid = ccpatio_hub_resolve_product_id_by_sku( $sku );
        if ( $cid ) {
                $child = wc_get_product( $cid );
                if ( $child && $child->is_type( 'variation' ) ) {
                        $pid = (int) $child->get_parent_id();
                        $parent = $pid ? wc_get_product( $pid ) : null;
                        if ( $parent && $parent->is_type( 'variable' ) ) {
                                return array( $cid, $pid );
                        }
                }
        }
        return array( 0, 0 );
}

/**
 * Match an existing Elementor Variable parent by normalized title or slug.
 * v1.8.6 (P1-23): when $allowed_child_skus is provided, refuse adoption if the
 * candidate parent already owns foreign variation SKUs (DAI-COLLIDE class).
 */
function ccpatio_hub_find_variable_parent_by_title( $title, $allowed_child_skus = null ) {
        $title = trim( (string) $title );
        if ( '' === $title ) {
                return 0;
        }
        $slug = sanitize_title( $title );
        $allowed = array();
        if ( is_array( $allowed_child_skus ) ) {
                foreach ( $allowed_child_skus as $sku ) {
                        $u = strtoupper( trim( (string) $sku ) );
                        if ( '' !== $u ) {
                                $allowed[ $u ] = true;
                        }
                }
        }
        global $wpdb;
        if ( ! $wpdb ) {
                return 0;
        }
        // phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery,WordPress.DB.DirectDatabaseQuery.NoCaching
        $ids = $wpdb->get_col(
                $wpdb->prepare(
                        "SELECT ID FROM {$wpdb->posts}
                        WHERE post_type = 'product'
                        AND post_status IN ('publish','draft','private','pending')
                        AND ( post_title = %s OR post_name = %s )
                        ORDER BY FIELD(post_status,'publish','private','pending','draft'), ID DESC
                        LIMIT 10",
                        $title,
                        $slug
                )
        );
        foreach ( (array) $ids as $id ) {
                $prod = wc_get_product( (int) $id );
                if ( ! $prod || ! $prod->is_type( 'variable' ) ) {
                        continue;
                }
                if ( ! empty( $allowed ) && method_exists( $prod, 'get_children' ) ) {
                        $foreign = false;
                        foreach ( (array) $prod->get_children() as $vid ) {
                                $var = wc_get_product( (int) $vid );
                                if ( ! $var || ! $var->is_type( 'variation' ) ) {
                                        continue;
                                }
                                $vsku = strtoupper( trim( (string) $var->get_sku() ) );
                                if ( '' === $vsku ) {
                                        continue;
                                }
                                if ( ! isset( $allowed[ $vsku ] ) ) {
                                        $foreign = true;
                                        break;
                                }
                        }
                        if ( $foreign ) {
                                continue;
                        }
                }
                return (int) $id;
        }
        return 0;
}

/**
 * v1.8.0: two-mode storefront — Hub family commerceMode → 'ecommerce' | 'showroom_inquiry'.
 */
function ccpatio_hub_resolve_commerce_mode( $family ) {
        $mode = ( is_array( $family ) && isset( $family['commerceMode'] ) ) ? (string) $family['commerceMode'] : 'ecommerce';
        $mode = strtolower( trim( $mode ) );
        return 'showroom_inquiry' === $mode ? 'showroom_inquiry' : 'ecommerce';
}

/**
 * v1.8.0: Hub SSOT overwrite — regular_price (ecommerce only) + weight/L/W/H from feed freight/build.
 * L×W×H = BUILD specs; weight prefers freight so the shipping class stays LTL.
 */
function ccpatio_hub_apply_ssot_price_and_dims( $wc_product, $vrow, $write_price ) {
        if ( ! $wc_product || ! is_array( $vrow ) ) {
                return;
        }
        if ( $write_price && isset( $vrow['regularPrice'] ) && is_numeric( $vrow['regularPrice'] ) ) {
                $wc_product->set_regular_price( (string) $vrow['regularPrice'] );
        }
        $build_dims   = ( ! empty( $vrow['build'] ) && is_array( $vrow['build'] ) ) ? $vrow['build'] : null;
        $freight_dims = ( ! empty( $vrow['freight'] ) && is_array( $vrow['freight'] ) ) ? $vrow['freight'] : null;
        if ( $freight_dims && isset( $freight_dims['weightLb'] ) && is_numeric( $freight_dims['weightLb'] ) ) {
                $wc_product->set_weight( (string) $freight_dims['weightLb'] );
        } elseif ( $build_dims && isset( $build_dims['netWeightLbs'] ) && is_numeric( $build_dims['netWeightLbs'] ) ) {
                $wc_product->set_weight( (string) $build_dims['netWeightLbs'] );
        }
        if ( $build_dims && isset( $build_dims['overallWidthIn'] ) && is_numeric( $build_dims['overallWidthIn'] ) ) {
                $wc_product->set_length( (string) $build_dims['overallWidthIn'] );
        } elseif ( $freight_dims && isset( $freight_dims['lengthIn'] ) && is_numeric( $freight_dims['lengthIn'] ) ) {
                $wc_product->set_length( (string) $freight_dims['lengthIn'] );
        }
        if ( $build_dims && isset( $build_dims['overallDepthIn'] ) && is_numeric( $build_dims['overallDepthIn'] ) ) {
                $wc_product->set_width( (string) $build_dims['overallDepthIn'] );
        } elseif ( $freight_dims && isset( $freight_dims['widthIn'] ) && is_numeric( $freight_dims['widthIn'] ) ) {
                $wc_product->set_width( (string) $freight_dims['widthIn'] );
        }
        if ( $build_dims && isset( $build_dims['overallHeightIn'] ) && is_numeric( $build_dims['overallHeightIn'] ) ) {
                $wc_product->set_height( (string) $build_dims['overallHeightIn'] );
        } elseif ( $freight_dims && isset( $freight_dims['heightIn'] ) && is_numeric( $freight_dims['heightIn'] ) ) {
                $wc_product->set_height( (string) $freight_dims['heightIn'] );
        }
}

/**
 * v1.8.0/v1.8.6: stock/tax/meta flags per commerce mode. Both modes stay instock (never outofstock);
 * showroom_inquiry is made non-purchasable by the woocommerce_is_purchasable filter, not by stock.
 * Never silently downgrade live ecommerce → showroom_inquiry unless $allow_commerce_downgrade.
 */
function ccpatio_hub_apply_commerce_mode_flags( $wc_product, $mode, $allow_commerce_downgrade = false ) {
        if ( ! $wc_product ) {
                return;
        }
        $mode = 'showroom_inquiry' === $mode ? 'showroom_inquiry' : 'ecommerce';
        $existing = '';
        if ( method_exists( $wc_product, 'get_meta' ) ) {
                $existing = (string) $wc_product->get_meta( '_ccpatio_commerce_mode', true );
        }
        if ( '' === $existing && method_exists( $wc_product, 'get_id' ) && (int) $wc_product->get_id() > 0 ) {
                $existing = (string) get_post_meta( (int) $wc_product->get_id(), '_ccpatio_commerce_mode', true );
        }
        if ( 'ecommerce' === $existing && 'showroom_inquiry' === $mode && ! $allow_commerce_downgrade ) {
                $mode = 'ecommerce';
        }
        $wc_product->set_manage_stock( false );
        $wc_product->set_stock_status( 'instock' );
        if ( 'ecommerce' === $mode ) {
                $wc_product->set_tax_status( 'taxable' );
        }
        $wc_product->update_meta_data( '_ccpatio_commerce_mode', $mode );
}

/**
 * v1.8.6: single write site for post_meta commerce mode — refuses silent ecommerce→showroom
 * downgrade unless $allow_commerce_downgrade is true.
 */
function ccpatio_hub_write_commerce_mode_meta( $post_id, $mode, $allow_commerce_downgrade = false ) {
        $post_id = (int) $post_id;
        if ( $post_id <= 0 ) {
                return;
        }
        $mode = 'showroom_inquiry' === $mode ? 'showroom_inquiry' : 'ecommerce';
        $existing = (string) get_post_meta( $post_id, '_ccpatio_commerce_mode', true );
        if ( 'ecommerce' === $existing && 'showroom_inquiry' === $mode && ! $allow_commerce_downgrade ) {
                $mode = 'ecommerce';
        }
        update_post_meta( $post_id, '_ccpatio_commerce_mode', $mode );
}

/**
 * v1.8.0: in-place empty-SKU binding. Resolves family targetWooPostId / legacySlugMatch (then an
 * empty-SKU post with the same title/slug) so the Hub parentSku is stamped onto the existing post
 * instead of creating a "-2" clone. A post whose SKU belongs to a different family is never bound.
 */
function ccpatio_hub_resolve_in_place_bind_target( $family, $parent_sku, $child_skus, &$warnings ) {
        $cands = array();
        if ( isset( $family['targetWooPostId'] ) && is_numeric( $family['targetWooPostId'] ) && (int) $family['targetWooPostId'] > 0 ) {
                $cands[] = (int) $family['targetWooPostId'];
        }
        if ( ! empty( $family['legacySlugMatch'] ) && is_string( $family['legacySlugMatch'] ) ) {
                $legacy_post = get_page_by_path( sanitize_title( $family['legacySlugMatch'] ), OBJECT, 'product' );
                if ( $legacy_post && ! empty( $legacy_post->ID ) ) {
                        $cands[] = (int) $legacy_post->ID;
                }
        }
        $title = isset( $family['familyTitle'] ) ? trim( (string) $family['familyTitle'] ) : '';
        global $wpdb;
        if ( '' !== $title && $wpdb ) {
                // phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery,WordPress.DB.DirectDatabaseQuery.NoCaching
                $empty_ids = $wpdb->get_col(
                        $wpdb->prepare(
                                "SELECT p.ID FROM {$wpdb->posts} p
                                LEFT JOIN {$wpdb->postmeta} pm ON pm.post_id = p.ID AND pm.meta_key = '_sku'
                                WHERE p.post_type = 'product'
                                AND p.post_status IN ('publish','draft','private','pending')
                                AND ( p.post_title = %s OR p.post_name = %s )
                                AND ( pm.meta_value IS NULL OR pm.meta_value = '' )
                                ORDER BY FIELD(p.post_status,'publish','private','pending','draft'), p.ID ASC
                                LIMIT 5",
                                $title,
                                sanitize_title( $title )
                        )
                );
                foreach ( (array) $empty_ids as $eid ) {
                        $cands[] = (int) $eid;
                }
        }
        $allowed = array();
        foreach ( array_merge( ccpatio_hub_catalog_sku_lookup_candidates( $parent_sku, true ), (array) $child_skus ) as $ok_sku ) {
                $allowed[ strtoupper( trim( (string) $ok_sku ) ) ] = true;
        }
        foreach ( array_unique( $cands ) as $pid ) {
                $post = get_post( $pid );
                if ( ! $post || 'product' !== $post->post_type || 'trash' === $post->post_status ) {
                        continue;
                }
                $prod = wc_get_product( $pid );
                if ( ! $prod ) {
                        continue;
                }
                $cur = strtoupper( trim( (string) $prod->get_sku() ) );
                if ( '' !== $cur && ! isset( $allowed[ $cur ] ) ) {
                        $warnings[] = 'in_place_bind skipped #' . $pid . ': SKU ' . $cur . ' belongs to another family';
                        continue;
                }
                return (int) $pid;
        }
        return 0;
}

/**
 * v1.8.1 (WOOSAH-TWIN): IDs whose SKU was claimed (or that were synced) during this request.
 * ccpatio_hub_release_sku_for_claim never drafts a post in this registry.
 */
function ccpatio_hub_sku_claimed_ids( $add_id = 0 ) {
        static $claimed = array();
        if ( (int) $add_id > 0 ) {
                $claimed[ (int) $add_id ] = true;
        }
        return $claimed;
}

/**
 * v1.8.1 (WOOSAH-TWIN): move a duplicate twin out of the way — draft (private for a variation) and
 * prefix its _sku DRAFT-DUP-<postId>-<oldSku> through the product object so wc_product_meta_lookup
 * stays in sync. A Variable twin also releases every child variation SKU. Idempotent.
 */
function ccpatio_hub_draft_and_prefix_twin( $prod, &$warnings ) {
        if ( ! $prod ) {
                return false;
        }
        $pid           = (int) $prod->get_id();
        $target_status = $prod->is_type( 'variation' ) ? 'private' : 'draft';
        $changed       = false;
        if ( $target_status !== $prod->get_status() ) {
                $prod->set_status( $target_status );
                $changed = true;
        }
        $old_sku = (string) $prod->get_sku( 'edit' );
        if ( '' !== $old_sku && 0 !== strpos( $old_sku, 'DRAFT-DUP-' ) ) {
                $prod->set_sku( 'DRAFT-DUP-' . $pid . '-' . $old_sku );
                $changed = true;
        }
        if ( $changed ) {
                $prod->save();
        }
        if ( $prod->is_type( 'variable' ) ) {
                foreach ( (array) $prod->get_children() as $child_id ) {
                        $child = wc_get_product( (int) $child_id );
                        if ( ! $child ) {
                                continue;
                        }
                        $child_sku = (string) $child->get_sku( 'edit' );
                        if ( '' === $child_sku || 0 === strpos( $child_sku, 'DRAFT-DUP-' ) ) {
                                continue;
                        }
                        try {
                                $child->set_sku( 'DRAFT-DUP-' . (int) $child_id . '-' . $child_sku );
                                $child->save();
                        } catch ( \\Throwable $ce ) {
                                $warnings[] = 'DRAFT-DUP child #' . (int) $child_id . ': ' . $ce->getMessage();
                        }
                }
        }
        return $changed;
}

/**
 * v1.8.1 (WOOSAH-TWIN): release $sku from every other holder so $keep_id can claim it.
 * Trashed holders get __trashed_<id>; live holders (publish/draft/pending/private) are drafted and
 * prefixed DRAFT-DUP-<id>-. Never touches $keep_id, its parent, its children or sibling variations,
 * or any post claimed earlier in this request. $keep_id <= 0 releases trashed holders only.
 */
function ccpatio_hub_release_sku_for_claim( $sku, $keep_id, &$warnings ) {
        $sku     = (string) $sku;
        $keep_id = (int) $keep_id;
        $released = 0;
        global $wpdb;
        if ( '' === $sku || ! $wpdb ) {
                return 0;
        }
        // phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery,WordPress.DB.DirectDatabaseQuery.NoCaching
        $holders = $wpdb->get_col(
                $wpdb->prepare(
                        "SELECT p.ID FROM {$wpdb->postmeta} pm
                        INNER JOIN {$wpdb->posts} p ON p.ID = pm.post_id
                        WHERE pm.meta_key = '_sku' AND pm.meta_value = %s
                        AND p.post_type IN ('product','product_variation')
                        AND p.post_status IN ('publish','draft','pending','private','trash')",
                        $sku
                )
        );
        $keep        = $keep_id > 0 ? wc_get_product( $keep_id ) : null;
        $keep_parent = ( $keep && $keep->is_type( 'variation' ) ) ? (int) $keep->get_parent_id() : 0;
        $claimed     = ccpatio_hub_sku_claimed_ids();
        foreach ( (array) $holders as $hid ) {
                $hid = (int) $hid;
                if ( $hid <= 0 || $hid === $keep_id ) {
                        continue;
                }
                $other = wc_get_product( $hid );
                if ( ! $other ) {
                        continue;
                }
                if ( 'trash' === get_post_status( $hid ) ) {
                        $other->set_sku( $sku . '__trashed_' . $hid );
                        $other->save();
                        $released++;
                        continue;
                }
                if ( $keep_id <= 0 ) {
                        continue;
                }
                $other_parent = $other->is_type( 'variation' ) ? (int) $other->get_parent_id() : 0;
                if ( $hid === $keep_parent || $other_parent === $keep_id || ( $other_parent > 0 && $other_parent === $keep_parent ) ) {
                        continue;
                }
                if ( isset( $claimed[ $hid ] ) || ( $other_parent > 0 && isset( $claimed[ $other_parent ] ) ) ) {
                        $warnings[] = 'SKU ' . $sku . ' held by #' . $hid . ' (synced in this batch) — not released for #' . $keep_id;
                        continue;
                }
                try {
                        ccpatio_hub_draft_and_prefix_twin( $other, $warnings );
                        $released++;
                        $warnings[] = 'DRAFT-DUP released SKU ' . $sku . ' from #' . $hid . ' for #' . $keep_id;
                } catch ( \\Throwable $re ) {
                        $warnings[] = 'release SKU ' . $sku . ' from #' . $hid . ': ' . $re->getMessage();
                }
        }
        return $released;
}

/**
 * v1.8.1 (WOOSAH-TWIN): draft-before-bind. Runs BEFORE any family upsert / set_sku so every Hub
 * draftPostIds twin is drafted and its _sku prefixed DRAFT-DUP-<id>- — the canonical winner then
 * claims the SKU cleanly. Posts this batch binds (targetWooPostId / legacySlugMatch) are never drafted;
 * the FIN-TST-CANARY-01 / #30724 canary is left to the surgical pass (status only, SKU kept).
 */
function ccpatio_hub_draft_release_twins_before_bind( $json, $families, &$warnings ) {
        $released = 0;
        if ( ! is_array( $json ) || empty( $json['draftPostIds'] ) || ! is_array( $json['draftPostIds'] ) ) {
                return 0;
        }
        $canary_skus = array( 'FIN-TST-CANARY-01', 'FIN-TST-CANARY-01-PARENT' );
        $canary_ids  = array( 30724 );
        $keep        = array();
        foreach ( (array) $families as $family ) {
                if ( ! is_array( $family ) ) {
                        continue;
                }
                if ( isset( $family['targetWooPostId'] ) && is_numeric( $family['targetWooPostId'] ) && (int) $family['targetWooPostId'] > 0 ) {
                        $keep[ (int) $family['targetWooPostId'] ] = true;
                }
                if ( ! empty( $family['legacySlugMatch'] ) && is_string( $family['legacySlugMatch'] ) ) {
                        $legacy_post = get_page_by_path( sanitize_title( $family['legacySlugMatch'] ), OBJECT, 'product' );
                        if ( $legacy_post && ! empty( $legacy_post->ID ) ) {
                                $keep[ (int) $legacy_post->ID ] = true;
                        }
                }
        }
        foreach ( $json['draftPostIds'] as $draft_id ) {
                if ( ! is_numeric( $draft_id ) || (int) $draft_id <= 0 ) {
                        continue;
                }
                $pid  = (int) $draft_id;
                $prod = wc_get_product( $pid );
                if ( $prod && $prod->is_type( 'variation' ) ) {
                        $pid  = (int) $prod->get_parent_id();
                        $prod = $pid > 0 ? wc_get_product( $pid ) : null;
                }
                if ( ! $prod || 'trash' === $prod->get_status() ) {
                        continue;
                }
                if ( isset( $keep[ $pid ] ) ) {
                        $warnings[] = 'draft_before_bind skipped #' . $pid . ': bind target in this batch';
                        continue;
                }
                if ( in_array( $pid, $canary_ids, true ) || in_array( strtoupper( (string) $prod->get_sku( 'edit' ) ), $canary_skus, true ) ) {
                        continue;
                }
                try {
                        if ( ccpatio_hub_draft_and_prefix_twin( $prod, $warnings ) ) {
                                $released++;
                        }
                } catch ( \\Throwable $te ) {
                        $warnings[] = 'draft_before_bind #' . $pid . ': ' . $te->getMessage();
                }
        }
        return $released;
}

/**
 * v1.8.1: every published product / variation holding $sku (photo-gated draftSkus such as
 * FIN-BRV-SWG-72X12 / #30308 may have a draft twin that wc_get_product_id_by_sku returns first).
 */
function ccpatio_hub_publish_ids_for_sku( $sku ) {
        global $wpdb;
        if ( '' === (string) $sku || ! $wpdb ) {
                return array();
        }
        // phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery,WordPress.DB.DirectDatabaseQuery.NoCaching
        $ids = $wpdb->get_col(
                $wpdb->prepare(
                        "SELECT p.ID FROM {$wpdb->postmeta} pm
                        INNER JOIN {$wpdb->posts} p ON p.ID = pm.post_id
                        WHERE pm.meta_key = '_sku' AND UPPER(pm.meta_value) = %s
                        AND p.post_type IN ('product','product_variation')
                        AND p.post_status = 'publish'",
                        strtoupper( (string) $sku )
                )
        );
        return array_map( 'intval', (array) $ids );
}

/**
 * v1.8.0: surgical draft pass — Hub draftPostIds / draftSkus move duplicates from publish → draft.
 * Never trashes. Never drafts a post that the current feed families sync (ecommerce or showroom_inquiry).
 * The FIN-TST-CANARY-01 / #30724 canary is skipped when ccpatio_allow_canary_publish = '1'.
 */
function ccpatio_hub_surgical_draft_pass( $json, $protected_ids, &$warnings ) {
        $drafted = 0;
        if ( ! is_array( $json ) ) {
                return 0;
        }
        $allow_canary = '1' === (string) get_option( 'ccpatio_allow_canary_publish', '0' );
        $canary_skus  = array( 'FIN-TST-CANARY-01', 'FIN-TST-CANARY-01-PARENT' );
        $canary_ids   = array( 30724 );
        $targets      = array();
        if ( ! empty( $json['draftPostIds'] ) && is_array( $json['draftPostIds'] ) ) {
                foreach ( $json['draftPostIds'] as $draft_id ) {
                        if ( is_numeric( $draft_id ) && (int) $draft_id > 0 ) {
                                $targets[ (int) $draft_id ] = 'post_id';
                        }
                }
        }
        if ( ! empty( $json['draftSkus'] ) && is_array( $json['draftSkus'] ) ) {
                foreach ( $json['draftSkus'] as $draft_sku ) {
                        $draft_sku = strtoupper( trim( (string) $draft_sku ) );
                        if ( '' === $draft_sku ) {
                                continue;
                        }
                        if ( $allow_canary && in_array( $draft_sku, $canary_skus, true ) ) {
                                continue;
                        }
                        $sku_pids = ccpatio_hub_publish_ids_for_sku( $draft_sku );
                        $sku_pids[] = ccpatio_hub_resolve_product_id_by_sku( $draft_sku );
                        foreach ( $sku_pids as $sku_pid ) {
                                if ( $sku_pid > 0 && ! isset( $targets[ $sku_pid ] ) ) {
                                        $targets[ $sku_pid ] = 'sku:' . $draft_sku;
                                }
                        }
                }
        }
        foreach ( $targets as $pid => $via ) {
                if ( isset( $protected_ids[ $pid ] ) ) {
                        continue;
                }
                $prod = wc_get_product( $pid );
                if ( ! $prod ) {
                        continue;
                }
                if ( $prod->is_type( 'variation' ) ) {
                        $pid  = (int) $prod->get_parent_id();
                        $prod = $pid > 0 ? wc_get_product( $pid ) : null;
                        if ( ! $prod || isset( $protected_ids[ $pid ] ) ) {
                                continue;
                        }
                }
                if ( $allow_canary && ( in_array( (int) $pid, $canary_ids, true ) || in_array( strtoupper( (string) $prod->get_sku() ), $canary_skus, true ) ) ) {
                        continue;
                }
                if ( 'publish' !== $prod->get_status() ) {
                        continue;
                }
                try {
                        $prod->set_status( 'draft' );
                        $prod->save();
                        $drafted++;
                        // v1.8.1: duplicate twins (draftPostIds) also release their SKU; photo-gated draftSkus keep theirs.
                        if ( 'post_id' === $via && ! in_array( (int) $pid, $canary_ids, true ) ) {
                                ccpatio_hub_draft_and_prefix_twin( $prod, $warnings );
                        }
                } catch ( \\Throwable $de ) {
                        $warnings[] = 'draft #' . $pid . ' (' . $via . '): ' . $de->getMessage();
                }
        }
        return $drafted;
}

/**
 * Trash duplicate Simple products whose _sku matches an active product_variation under a Variable parent.
 * Renames _sku to $sku . '__dup_simple_' . $id first so future set_sku never collides.
 */
function ccpatio_hub_cleanup_duplicate_simple_products( $skus = null ) {
        $cleaned = 0;
        $sku_list = array();
        if ( is_array( $skus ) && ! empty( $skus ) ) {
                foreach ( $skus as $s ) {
                        $s = (string) $s;
                        if ( '' !== $s ) {
                                $sku_list[ $s ] = true;
                        }
                }
        } else {
                global $wpdb;
                if ( ! $wpdb ) {
                        return 0;
                }
                // phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery,WordPress.DB.DirectDatabaseQuery.NoCaching
                $rows = $wpdb->get_results(
                        "SELECT DISTINCT pm.meta_value AS sku
                        FROM {$wpdb->postmeta} pm
                        INNER JOIN {$wpdb->posts} p ON p.ID = pm.post_id
                        WHERE pm.meta_key = '_sku' AND pm.meta_value <> '' AND pm.meta_value NOT LIKE '%__dup_simple_%'
                        AND p.post_type = 'product_variation'
                        AND p.post_status IN ('publish','draft','private','pending')
                        LIMIT 500"
                );
                foreach ( (array) $rows as $row ) {
                        if ( ! empty( $row->sku ) ) {
                                $sku_list[ (string) $row->sku ] = true;
                        }
                }
        }
        global $wpdb;
        foreach ( array_keys( $sku_list ) as $sku ) {
                list( $vid, $pid ) = ccpatio_hub_find_variation_owned_by_variable( $sku );
                if ( ! $vid || ! $pid ) {
                        continue;
                }
                if ( ! $wpdb ) {
                        continue;
                }
                // phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery,WordPress.DB.DirectDatabaseQuery.NoCaching
                $simple_ids = $wpdb->get_col(
                        $wpdb->prepare(
                                "SELECT p.ID FROM {$wpdb->postmeta} pm
                                INNER JOIN {$wpdb->posts} p ON p.ID = pm.post_id
                                WHERE pm.meta_key = '_sku' AND pm.meta_value = %s
                                AND p.post_type = 'product'
                                AND p.post_status IN ('publish','draft','private','pending')",
                                $sku
                        )
                );
                foreach ( (array) $simple_ids as $sid ) {
                        $sid = (int) $sid;
                        if ( $sid <= 0 || $sid === (int) $pid ) {
                                continue;
                        }
                        $prod = wc_get_product( $sid );
                        if ( ! $prod || ! $prod->is_type( 'simple' ) ) {
                                continue;
                        }
                        try {
                                $prod->set_sku( $sku . '__dup_simple_' . $sid );
                        } catch ( \\Throwable $e ) {
                                update_post_meta( $sid, '_sku', $sku . '__dup_simple_' . $sid );
                        } catch ( \\Exception $e ) {
                                update_post_meta( $sid, '_sku', $sku . '__dup_simple_' . $sid );
                        }
                        $prod->set_status( 'trash' );
                        $prod->save();
                        if ( function_exists( 'wp_trash_post' ) ) {
                                wp_trash_post( $sid );
                        }
                        $cleaned++;
                }
        }
        return $cleaned;
}

/**
 * Trash orphan product_variation posts whose _sku ends with -PARENT (case-insensitive).
 * Parent Variable products keep *-PARENT on the product post; child variations must never.
 */
function ccpatio_hub_cleanup_orphan_parent_variations() {
        $cleaned = 0;
        global $wpdb;
        if ( ! $wpdb ) {
                return 0;
        }
        // phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery,WordPress.DB.DirectDatabaseQuery.NoCaching
        $rows = $wpdb->get_results(
                "SELECT p.ID, pm.meta_value AS sku
                FROM {$wpdb->posts} p
                INNER JOIN {$wpdb->postmeta} pm ON pm.post_id = p.ID AND pm.meta_key = '_sku'
                WHERE p.post_type = 'product_variation'
                AND p.post_status IN ('publish','draft','private','pending')
                AND pm.meta_value <> ''
                AND pm.meta_value LIKE '%-PARENT'
                LIMIT 500"
        );
        foreach ( (array) $rows as $row ) {
                $sku = isset( $row->sku ) ? (string) $row->sku : '';
                if ( '' === $sku || ! preg_match( '/-PARENT$/i', $sku ) ) {
                        continue;
                }
                $vid = isset( $row->ID ) ? (int) $row->ID : 0;
                if ( $vid <= 0 ) {
                        continue;
                }
                $prod = wc_get_product( $vid );
                if ( ! $prod || ! $prod->is_type( 'variation' ) ) {
                        continue;
                }
                try {
                        $prod->set_sku( $sku . '__orphan_parent_var_' . $vid );
                } catch ( \\Throwable $e ) {
                        update_post_meta( $vid, '_sku', $sku . '__orphan_parent_var_' . $vid );
                } catch ( \\Exception $e ) {
                        update_post_meta( $vid, '_sku', $sku . '__orphan_parent_var_' . $vid );
                }
                $prod->set_status( 'trash' );
                $prod->save();
                if ( function_exists( 'wp_trash_post' ) ) {
                        wp_trash_post( $vid );
                }
                $cleaned++;
        }
        return $cleaned;
}

function ccpatio_hub_safe_set_sku( $product, $sku, &$warnings ) {
        if ( ! $product || '' === (string) $sku ) {
                return;
        }
        try {
                // v1.8.1 (WOOSAH-TWIN): a new variation (no ID yet) claims on behalf of its parent.
                $self_id = (int) $product->get_id();
                $keep_id = $self_id > 0 ? $self_id : ( $product->is_type( 'variation' ) ? (int) $product->get_parent_id() : 0 );
                if ( (string) $product->get_sku( 'edit' ) !== (string) $sku ) {
                        ccpatio_hub_release_sku_for_claim( (string) $sku, $keep_id, $warnings );
                }
                $product->set_sku( (string) $sku );
                if ( $self_id > 0 ) {
                        ccpatio_hub_sku_claimed_ids( $self_id );
                }
        } catch ( \\Throwable $e ) {
                $warnings[] = 'SKU ' . $sku . ': ' . $e->getMessage();
        } catch ( \\Exception $e ) {
                $warnings[] = 'SKU ' . $sku . ': ' . $e->getMessage();
        }
}

/**
 * Reuse an existing Media Library attachment when the Hub gallery source URL
 * (or basename) already matches _ccpatio_source_url / guid / filename.
 * Prevents re-downloading hundreds of photos on repeat Pull & Sync.
 */
function ccpatio_hub_find_attachment_by_source_url( $url ) {
        $url = esc_url_raw( (string) $url );
        if ( '' === $url ) {
                return 0;
        }
        global $wpdb;
        if ( $wpdb ) {
                // phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery,WordPress.DB.DirectDatabaseQuery.NoCaching
                $by_meta = (int) $wpdb->get_var(
                        $wpdb->prepare(
                                "SELECT post_id FROM {$wpdb->postmeta} WHERE meta_key = '_ccpatio_source_url' AND meta_value = %s LIMIT 1",
                                $url
                        )
                );
                if ( $by_meta > 0 ) {
                        return $by_meta;
                }
                // phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery,WordPress.DB.DirectDatabaseQuery.NoCaching
                $by_guid = (int) $wpdb->get_var(
                        $wpdb->prepare(
                                "SELECT ID FROM {$wpdb->posts} WHERE post_type = 'attachment' AND guid = %s LIMIT 1",
                                $url
                        )
                );
                if ( $by_guid > 0 ) {
                        return $by_guid;
                }
                $path = (string) parse_url( $url, PHP_URL_PATH );
                $basename = wp_basename( $path );
                if ( $basename ) {
                        // Require a leading slash before the filename so image-2.jpg
                        // never collides with xyz-image-2.jpg. Then compare pathnames
                        // (ignoring host) so www vs staging twins reuse cleanly.
                        // phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery,WordPress.DB.DirectDatabaseQuery.NoCaching
                        $candidates = $wpdb->get_results(
                                $wpdb->prepare(
                                        "SELECT ID, guid FROM {$wpdb->posts} WHERE post_type = 'attachment' AND post_status != 'trash' AND guid LIKE %s LIMIT 20",
                                        '%/' . $wpdb->esc_like( $basename )
                                )
                        );
                        if ( is_array( $candidates ) ) {
                                $want_path = strtolower( rawurldecode( (string) $path ) );
                                $want_slash_name = '/' . strtolower( $basename );
                                foreach ( $candidates as $row ) {
                                        $cand_path = strtolower( rawurldecode( (string) parse_url( (string) $row->guid, PHP_URL_PATH ) ) );
                                        if ( $cand_path === $want_path ) {
                                                return (int) $row->ID;
                                        }
                                        if ( substr( $cand_path, -strlen( $want_slash_name ) ) === $want_slash_name ) {
                                                return (int) $row->ID;
                                        }
                                }
                        }
                }
        }
        return 0;
}

function ccpatio_hub_sideload_or_reuse_image( $img_url, $parent_id, &$warnings ) {
        $img_url = esc_url_raw( (string) $img_url );
        if ( '' === $img_url ) {
                return 0;
        }
        $existing = ccpatio_hub_find_attachment_by_source_url( $img_url );
        if ( $existing > 0 ) {
                return $existing;
        }
        if ( ! function_exists( 'media_sideload_image' ) ) {
                return 0;
        }
        try {
                $aid = media_sideload_image( $img_url, $parent_id, null, 'id' );
                if ( is_wp_error( $aid ) ) {
                        $warnings[] = 'image: ' . $aid->get_error_message();
                        return 0;
                }
                $aid = (int) $aid;
                if ( $aid > 0 ) {
                        update_post_meta( $aid, '_ccpatio_source_url', $img_url );
                }
                return $aid > 0 ? $aid : 0;
        } catch ( \\Throwable $ie ) {
                $warnings[] = 'image: ' . $ie->getMessage();
                return 0;
        }
}

function ccpatio_hub_pull_sync_ajax() {
        ob_start();
        @set_time_limit( 120 );
        if ( function_exists( 'wp_raise_memory_limit' ) ) {
                wp_raise_memory_limit( 'admin' );
        }
        if ( defined( 'ABSPATH' ) ) {
                require_once ABSPATH . 'wp-admin/includes/file.php';
                require_once ABSPATH . 'wp-admin/includes/media.php';
                require_once ABSPATH . 'wp-admin/includes/image.php';
        }
        $item_warnings = array();
        $fatal_sent = false;
        register_shutdown_function(
                function () use ( &$fatal_sent ) {
                        if ( $fatal_sent ) {
                                return;
                        }
                        $err = error_get_last();
                        if ( ! $err || ! in_array( $err['type'], array( E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR ), true ) ) {
                                return;
                        }
                        while ( ob_get_level() > 0 ) {
                                ob_end_clean();
                        }
                        if ( ! headers_sent() ) {
                                status_header( 200 );
                                header( 'Content-Type: application/json; charset=utf-8' );
                        }
                        echo wp_json_encode(
                                array(
                                        'success' => false,
                                        'data'    => array(
                                                'message' => isset( $err['message'] ) ? $err['message'] : 'fatal',
                                                'file'    => isset( $err['file'] ) ? basename( $err['file'] ) : '',
                                                'line'    => isset( $err['line'] ) ? (int) $err['line'] : 0,
                                        ),
                                )
                        );
                }
        );
        try {
        if ( ! current_user_can( 'manage_woocommerce' ) ) {
                while ( ob_get_level() > 0 ) { ob_end_clean(); }
                wp_send_json_error( array( 'message' => 'forbidden' ), 403 );
        }
        check_ajax_referer( 'ccpatio_hub_pull_sync', 'nonce' );
        $opts   = wp_parse_args( get_option( 'ccpatio_hub_sync_settings', array() ), ccpatio_hub_sync_defaults() );
        $hub    = untrailingslashit( $opts['hub_url'] ? $opts['hub_url'] : 'https://hub.ccpatio.com' );
        $secret = (string) $opts['shared_secret'];
        $token  = isset( $opts['pull_token'] ) ? (string) $opts['pull_token'] : '';
        $phase  = isset( $_POST['phase'] ) ? sanitize_key( wp_unslash( $_POST['phase'] ) ) : 'products';
        if ( ! in_array( $phase, array( 'finishes', 'products' ), true ) ) {
                $phase = 'products';
        }
        $offset = isset( $_POST['offset'] ) ? max( 0, (int) $_POST['offset'] ) : 0;
        $limit  = isset( $_POST['limit'] ) ? max( 1, min( 50, (int) $_POST['limit'] ) ) : 6;
        // Finishes phase: fetch first page only (roster is small) then hand off to products.
        if ( 'finishes' === $phase ) {
                $offset = 0;
                $limit  = 1;
        }
        $url    = $hub . '/api/ecommerce/woo-pull-feed';
        $url    = add_query_arg(
                array(
                        'offset' => $offset,
                        'limit'  => $limit,
                ),
                $url
        );
        if ( $token ) {
                $url = add_query_arg( 'token', rawurlencode( $token ), $url );
        }
        // v1.7.8: retry Hub 502/503/504 + transport timeouts with 2s/4s/8s backoff.
        $hub_retry_delays = array( 2, 4, 8 );
        $response         = null;
        $code             = 0;
        $json             = null;
        $last_error       = '';
        $max_hub_attempts = 1 + count( $hub_retry_delays );
        for ( $hub_attempt = 0; $hub_attempt < $max_hub_attempts; $hub_attempt++ ) {
                if ( $hub_attempt > 0 ) {
                        $delay = $hub_retry_delays[ $hub_attempt - 1 ];
                        sleep( $delay );
                }
                $response = wp_remote_get(
                        $url,
                        array(
                                'timeout' => 90,
                                'headers' => array(
                                        'Accept'                     => 'application/json',
                                        'X-CCPatio-Shipping-Secret'   => $secret,
                                        'X-CCPatio-Partner-Token'     => $token,
                                ),
                        )
                );
                if ( is_wp_error( $response ) ) {
                        $last_error = $response->get_error_message();
                        $code       = 0;
                        $json       = null;
                        if ( $hub_attempt < $max_hub_attempts - 1 && preg_match( '/timeout|timed out|connect/i', $last_error ) ) {
                                continue;
                        }
                        while ( ob_get_level() > 0 ) { ob_end_clean(); }
                        wp_send_json_error( array( 'message' => $last_error ) );
                }
                $code = (int) wp_remote_retrieve_response_code( $response );
                $json = json_decode( wp_remote_retrieve_body( $response ), true );
                if ( $code >= 200 && $code < 300 && is_array( $json ) && ! empty( $json['ok'] ) ) {
                        break;
                }
                $last_error = 'Hub pull failed HTTP ' . $code;
                if ( $hub_attempt < $max_hub_attempts - 1 && in_array( $code, array( 502, 503, 504 ), true ) ) {
                        continue;
                }
                while ( ob_get_level() > 0 ) { ob_end_clean(); }
                wp_send_json_error( array( 'message' => $last_error ) );
        }
        if ( ! is_array( $json ) || empty( $json['ok'] ) ) {
                while ( ob_get_level() > 0 ) { ob_end_clean(); }
                wp_send_json_error( array( 'message' => $last_error ? $last_error : 'Hub pull failed HTTP ' . $code ) );
        }
        if ( 'finishes' === $phase ) {
                if ( ! empty( $json['finishes32'] ) && is_array( $json['finishes32'] ) ) {
                        $map = array();
                        foreach ( $json['finishes32'] as $f ) {
                                if ( ! is_array( $f ) || empty( $f['sku'] ) ) {
                                        continue;
                                }
                                $map[] = array(
                                        'sku'          => (string) $f['sku'],
                                        'display_name' => isset( $f['displayName'] ) ? (string) $f['displayName'] : ( isset( $f['display_name'] ) ? (string) $f['display_name'] : '' ),
                                        'vendor_sku'   => isset( $f['vendorSku'] ) ? (string) $f['vendorSku'] : ( isset( $f['vendor_sku'] ) ? (string) $f['vendor_sku'] : '' ),
                                        'apf_group'    => isset( $f['apf_group'] ) ? (string) $f['apf_group'] : ( isset( $f['finishCategory'] ) ? (string) $f['finishCategory'] : ( isset( $f['family'] ) ? (string) $f['family'] : '' ) ),
                                        'sku_aliases'  => isset( $f['sku_aliases'] ) && is_array( $f['sku_aliases'] ) ? $f['sku_aliases'] : ( isset( $f['aliases'] ) && is_array( $f['aliases'] ) ? $f['aliases'] : array() ),
                                );
                        }
                        update_option( 'ccpatio_hub_finish_map', $map, false );
                }
                $finish_count = isset( $json['finishes32'] ) && is_array( $json['finishes32'] ) ? count( $json['finishes32'] ) : 0;
                while ( ob_get_level() > 0 ) { ob_end_clean(); }
                $fatal_sent = true;
                wp_send_json_success(
                        array(
                                'message'       => sprintf( 'Synced finishes roster (%d). Starting products…', $finish_count ),
                                'nextPhase'     => 'products',
                                'nextOffset'    => 0,
                                'totalFamilies' => isset( $json['totalFamilies'] ) ? (int) $json['totalFamilies'] : 0,
                                'item_warnings' => $item_warnings,
                        )
                );
                return;
        }
        // Cache 32 Certified Finishes lookup for APF → canonical SKU guard (first products chunk).
        if ( 0 === $offset && ! empty( $json['finishes32'] ) && is_array( $json['finishes32'] ) ) {
                $map = array();
                foreach ( $json['finishes32'] as $f ) {
                        if ( ! is_array( $f ) || empty( $f['sku'] ) ) {
                                continue;
                        }
                        $map[] = array(
                                'sku'          => (string) $f['sku'],
                                'display_name' => isset( $f['displayName'] ) ? (string) $f['displayName'] : ( isset( $f['display_name'] ) ? (string) $f['display_name'] : '' ),
                                'vendor_sku'   => isset( $f['vendorSku'] ) ? (string) $f['vendorSku'] : ( isset( $f['vendor_sku'] ) ? (string) $f['vendor_sku'] : '' ),
                                'apf_group'    => isset( $f['apf_group'] ) ? (string) $f['apf_group'] : ( isset( $f['finishCategory'] ) ? (string) $f['finishCategory'] : ( isset( $f['family'] ) ? (string) $f['family'] : '' ) ),
                                'sku_aliases'  => isset( $f['sku_aliases'] ) && is_array( $f['sku_aliases'] ) ? $f['sku_aliases'] : ( isset( $f['aliases'] ) && is_array( $f['aliases'] ) ? $f['aliases'] : array() ),
                        );
                }
                update_option( 'ccpatio_hub_finish_map', $map, false );
        }
        $created = 0;
        $updated = 0;
        $dup_simple_cleaned = 0;
        $orphan_parent_variations_cleaned = 0;
        $sku_match_log = array();
        $families = isset( $json['families'] ) && is_array( $json['families'] ) ? $json['families'] : array();
        $overwrite = ! empty( $json['overwrite_legacy_media'] );
        // v1.8.6: never silent-downgrade live ecommerce → showroom unless operator opts in.
        $allow_commerce_downgrade = ! empty( $_POST['allow_commerce_downgrade'] )
                || ! empty( $json['allow_commerce_downgrade'] );
        $total_families = isset( $json['totalFamilies'] ) ? (int) $json['totalFamilies'] : count( $families );
        $next_offset = array_key_exists( 'nextOffset', $json ) ? $json['nextOffset'] : null;
        add_filter( 'big_image_size_threshold', '__return_false', 100 );
        $all_child_skus = array();
        // v1.8.0: post IDs synced by this batch (ecommerce + showroom_inquiry) — never drafted by the surgical pass.
        $feed_protected_ids = array();
        // v1.8.1 (WOOSAH-TWIN): draft + DRAFT-DUP- release every Hub draftPostIds twin BEFORE any bind / set_sku.
        $twins_released = ccpatio_hub_draft_release_twins_before_bind( $json, $families, $item_warnings );
        // Auto-clean any existing orphan product_variation whose _sku ends with -PARENT.
        $orphan_parent_variations_cleaned += ccpatio_hub_cleanup_orphan_parent_variations();

        foreach ( $families as $family ) {
          try {
                if ( ! is_array( $family ) || empty( $family['familyTitle'] ) ) {
                        continue;
                }
                $variations = isset( $family['variations'] ) && is_array( $family['variations'] ) ? $family['variations'] : array();
                $child_skus = array();
                foreach ( $variations as $vrow ) {
                        if ( ! empty( $vrow['globalSku'] ) ) {
                                $csku = (string) $vrow['globalSku'];
                                // Never treat *-PARENT as a purchasable child variation SKU.
                                if ( preg_match( '/-PARENT$/i', $csku ) ) {
                                        continue;
                                }
                                $child_skus[] = $csku;
                                $all_child_skus[] = $csku;
                        }
                }
                // Anchor from first purchasable child — never a -PARENT shell row.
                $anchor = ! empty( $child_skus[0] )
                        ? (string) $child_skus[0]
                        : ( ! empty( $variations[0]['globalSku'] )
                                ? ccpatio_hub_strip_parent_shell_suffix( (string) $variations[0]['globalSku'] )
                                : sanitize_title( (string) $family['familyTitle'] ) );
                $anchor = ccpatio_hub_strip_parent_shell_suffix( $anchor );
                if ( '' === $anchor ) {
                        $anchor = sanitize_title( (string) $family['familyTitle'] );
                }

                $mode = isset( $family['commerceMode'] ) ? (string) $family['commerceMode'] : 'ecommerce';
                $mode = ccpatio_hub_resolve_commerce_mode( array( 'commerceMode' => $mode ) );

                // v1.8.0: in-place empty-SKU binding (targetWooPostId / legacySlugMatch / empty-SKU title match)
                // BEFORE any product instantiation so an existing storefront post is never cloned to "-2".
                $wants_variable = ( isset( $family['type'] ) && 'variable' === $family['type'] ) || count( $child_skus ) > 1;
                $bind_parent_hint = ! empty( $family['parentSku'] ) ? (string) $family['parentSku'] : $anchor;
                $bound_id = ccpatio_hub_resolve_in_place_bind_target( $family, $bind_parent_hint, $child_skus, $item_warnings );
                $bound_simple_id = 0;
                if ( $bound_id ) {
                        $bound_prod = wc_get_product( $bound_id );
                        if ( $bound_prod && $bound_prod->is_type( 'simple' ) && $wants_variable ) {
                                // Convert the bound post in place (same ID / slug / Elementor data) — never trash + recreate.
                                wp_set_object_terms( $bound_id, 'variable', 'product_type' );
                                clean_post_cache( $bound_id );
                                if ( function_exists( 'wc_delete_product_transients' ) ) {
                                        wc_delete_product_transients( $bound_id );
                                }
                                $bound_prod = wc_get_product( $bound_id );
                        }
                        if ( $bound_prod && $bound_prod->is_type( 'variable' ) ) {
                                $adopted_id = $bound_id;
                        } elseif ( $bound_prod && $bound_prod->is_type( 'simple' ) ) {
                                $adopted_id = 0;
                                $bound_simple_id = $bound_id;
                        } else {
                                $adopted_id = 0;
                                $bound_id = 0;
                        }
                } else {
                        $adopted_id = 0;
                }

                // v1.8.1 (DAI-COLLIDE): forceDedicatedParent skips child-SKU adopt so oval Daisy
                // never claims round parent #27959; safe_set_sku later releases the stray variation SKU.
                $force_dedicated = ! empty( $family['forceDedicatedParent'] );
                // Variation-first: adopt Variable parent by child FIN-* SKU OR normalized title/slug
                // BEFORE any Simple product instantiation — even for single-variant Hub families.
                if ( ! $force_dedicated && ! $adopted_id && ! $bound_simple_id ) {
                        $adopted_id = ccpatio_hub_adopt_variable_parent_for_children( $child_skus );
                }
                if ( ! $force_dedicated && ! $adopted_id && ! $bound_simple_id ) {
                        foreach ( $child_skus as $csku ) {
                                list( $vid_probe, $pid_probe ) = ccpatio_hub_find_variation_owned_by_variable( $csku );
                                if ( $vid_probe && $pid_probe ) {
                                        $adopted_id = $pid_probe;
                                        break;
                                }
                        }
                }
                if ( ! $force_dedicated && ! $adopted_id && ! $bound_simple_id ) {
                        // v1.8.6: title adopt only when candidate owns no foreign variation SKUs.
                        $adopted_id = ccpatio_hub_find_variable_parent_by_title( (string) $family['familyTitle'], $child_skus );
                }
                // v1.8.6: never let $adopted_id promote a Hub feed "simple" item to variable.
                $feed_wants_variable = ( isset( $family['type'] ) && 'variable' === $family['type'] )
                        || count( $child_skus ) > 1;
                if ( ! $feed_wants_variable && $adopted_id > 0 ) {
                        $adopted_id = 0;
                }
                $is_variable = $feed_wants_variable;
                $parent_sku = ! empty( $family['parentSku'] ) ? (string) $family['parentSku'] : ( $is_variable ? ( $anchor . '-PARENT' ) : $anchor );
                $parent_sku = $is_variable
                        ? ( ccpatio_hub_strip_parent_shell_suffix( $parent_sku ) . '-PARENT' )
                        : ccpatio_hub_strip_parent_shell_suffix( $parent_sku );
                // When forcing Variable path for a Hub "simple"/single-row family, never stamp child FIN-* as parent SKU.
                if ( $adopted_id && ( $parent_sku === $anchor || in_array( $parent_sku, $child_skus, true ) ) ) {
                        $parent_sku = $anchor . '-PARENT';
                }

                // Cleanup + pre-clear colliding Simple FIN-* SKUs that belong as variations.
                if ( $is_variable ) {
                        $dup_simple_cleaned += ccpatio_hub_cleanup_duplicate_simple_products( $child_skus );
                        foreach ( $variations as $vrow ) {
                                if ( empty( $vrow['globalSku'] ) ) {
                                        continue;
                                }
                                $vsku = (string) $vrow['globalSku'];
                                if ( preg_match( '/-PARENT$/i', $vsku ) ) {
                                        continue;
                                }
                                $eid  = ccpatio_hub_resolve_product_id_by_sku( $vsku );
                                if ( ! $eid ) {
                                        continue;
                                }
                                $probe = wc_get_product( $eid );
                                if ( $probe && $probe->is_type( 'simple' ) ) {
                                        $glb_keep = $probe->get_meta( '_ccpatio_glb_url', true );
                                        if ( ! $glb_keep ) {
                                                $glb_keep = $probe->get_meta( 'acf_3d_model_glb_url', true );
                                        }
                                        $probe->update_meta_data( '_ccpatio_superseded_sku', $vsku );
                                        if ( $glb_keep ) {
                                                $probe->update_meta_data( '_ccpatio_glb_url', esc_url_raw( (string) $glb_keep ) );
                                                $probe->update_meta_data( 'acf_3d_model_glb_url', esc_url_raw( (string) $glb_keep ) );
                                        }
                                        try {
                                                $probe->set_sku( $vsku . '__dup_simple_' . $eid );
                                        } catch ( \\Throwable $e ) {
                                                $item_warnings[] = $vsku . ' clear: ' . $e->getMessage();
                                        }
                                        $probe->set_status( 'trash' );
                                        $probe->save();
                                        if ( function_exists( 'wp_trash_post' ) ) {
                                                wp_trash_post( $eid );
                                        }
                                        $dup_simple_cleaned++;
                                }
                        }
                }

                // Prefer existing Elementor Variable parent that already owns these child FIN-* SKUs.
                // Else resolve via ANCHOR ↔ ANCHOR-PARENT candidates (single-SKU -PARENT dedupe).
                $matched_via = '';
                if ( $adopted_id ) {
                        $parent_id = $adopted_id;
                        $matched_via = ( $bound_id && $bound_id === $adopted_id ) ? 'in_place_bind' : 'adopted_variable_children';
                } elseif ( $bound_simple_id ) {
                        $parent_id = $bound_simple_id;
                        $matched_via = 'in_place_bind';
                } else {
                        list( $parent_id, $matched_via_sku ) = ccpatio_hub_resolve_product_id_by_sku_candidates( $parent_sku, $is_variable );
                        $matched_via = $matched_via_sku ? ( 'sku:' . $matched_via_sku ) : '';
                }
                $existing  = $parent_id ? wc_get_product( $parent_id ) : null;
                if ( $parent_id && $matched_via ) {
                        $sku_match_log[] = array(
                                'family'      => (string) $family['familyTitle'],
                                'parent_sku'  => $parent_sku,
                                'matched_via' => $matched_via,
                                'product_id'  => (int) $parent_id,
                                'woo_type'    => $existing ? $existing->get_type() : '',
                                'is_variable' => $is_variable ? 1 : 0,
                        );
                }
                // NEVER instantiate WC_Product_Simple when a Variable parent / product_variation owns the SKU.
                if ( $is_variable ) {
                        if ( $existing && $existing->is_type( 'variable' ) ) {
                                $product = $existing;
                        } elseif ( $existing && $existing->is_type( 'simple' ) ) {
                                // Legacy single-SKU stamped as Simple with *-PARENT: clear SKU so Variable can own shell.
                                $legacy_sku = (string) $existing->get_sku();
                                try {
                                        $existing->set_sku( $legacy_sku . '__dup_simple_' . $parent_id );
                                } catch ( \\Throwable $e ) {
                                        $item_warnings[] = $legacy_sku . ' clear: ' . $e->getMessage();
                                }
                                $existing->update_meta_data( '_ccpatio_superseded_sku', $legacy_sku );
                                $existing->set_status( 'trash' );
                                $existing->save();
                                if ( function_exists( 'wp_trash_post' ) ) {
                                        wp_trash_post( $parent_id );
                                }
                                $dup_simple_cleaned++;
                                $sku_match_log[] = array(
                                        'family'      => (string) $family['familyTitle'],
                                        'parent_sku'  => $parent_sku,
                                        'matched_via' => 'cleared_legacy_simple_for_variable',
                                        'product_id'  => (int) $parent_id,
                                        'woo_type'    => 'simple',
                                        'is_variable' => 1,
                                );
                                $product = new WC_Product_Variable();
                                $parent_id = 0;
                                $existing = null;
                        } else {
                                $product = new WC_Product_Variable();
                        }
                } elseif ( $existing && $existing->is_type( 'simple' ) ) {
                        $product = $existing;
                } elseif ( $existing && $existing->is_type( 'variable' ) ) {
                        // Single-SKU Hub simple matched a Variable shell — keep updating that Variable path.
                        $product = $existing;
                        $is_variable = true;
                        $parent_sku = $anchor . '-PARENT';
                        $sku_match_log[] = array(
                                'family'      => (string) $family['familyTitle'],
                                'parent_sku'  => $parent_sku,
                                'matched_via' => 'promoted_simple_feed_to_existing_variable',
                                'product_id'  => (int) $parent_id,
                                'woo_type'    => 'variable',
                                'is_variable' => 1,
                        );
                } else {
                        // Last-resort Simple only when no product_variation ownership exists for any child SKU.
                        $blocked_by_variation = false;
                        foreach ( $child_skus as $csku ) {
                                list( $vid_block ) = ccpatio_hub_find_variation_owned_by_variable( $csku );
                                if ( $vid_block ) {
                                        $blocked_by_variation = true;
                                        break;
                                }
                        }
                        if ( $blocked_by_variation ) {
                                $sku_match_log[] = array(
                                        'family'      => (string) $family['familyTitle'],
                                        'parent_sku'  => $parent_sku,
                                        'matched_via' => 'skipped_blocked_by_variation',
                                        'product_id'  => 0,
                                        'woo_type'    => '',
                                        'is_variable' => 0,
                                );
                                continue;
                        }
                        $product = new WC_Product_Simple();
                }
                if ( ! $product ) {
                        continue;
                }
                $was_existing = (bool) $product->get_id();
                // Preserve Elementor title/layout when adopting an existing Variable parent.
                if ( ! $adopted_id || ! $was_existing ) {
                        $product->set_name( (string) $family['familyTitle'] );
                }
                // Blank-only description fill — never overwrite Elementor long-form content.
                $existing_desc = trim( (string) $product->get_description() );
                if ( '' === $existing_desc && ! empty( $family['description'] ) && is_string( $family['description'] ) ) {
                        $product->set_description( wp_kses_post( $family['description'] ) );
                }
                if ( $adopted_id && $was_existing ) {
                        $keep_sku = (string) $product->get_sku();
                        if ( '' === $keep_sku ) {
                                ccpatio_hub_safe_set_sku( $product, $parent_sku, $item_warnings );
                        }
                } elseif ( ! $is_variable && $was_existing ) {
                        // Single-SKU: always normalize legacy *-PARENT Simple → bare ANCHOR.
                        ccpatio_hub_safe_set_sku( $product, $parent_sku, $item_warnings );
                        $cur = strtoupper( (string) $product->get_sku() );
                        if ( $cur !== strtoupper( $parent_sku ) ) {
                                $sku_match_log[] = array(
                                        'family'      => (string) $family['familyTitle'],
                                        'parent_sku'  => $parent_sku,
                                        'matched_via' => 'normalized_simple_parent_shell_to_anchor',
                                        'product_id'  => (int) $product->get_id(),
                                        'woo_type'    => 'simple',
                                        'is_variable' => 0,
                                );
                        }
                } else {
                        ccpatio_hub_safe_set_sku( $product, $parent_sku, $item_warnings );
                }
                if ( ! $is_variable ) {
                        $price_row = null;
                        foreach ( $variations as $vprice ) {
                                if ( empty( $vprice['globalSku'] ) || preg_match( '/-PARENT$/i', (string) $vprice['globalSku'] ) ) {
                                        continue;
                                }
                                $price_row = $vprice;
                                break;
                        }
                        if ( ! $price_row && ! empty( $variations[0] ) ) {
                                $price_row = $variations[0];
                        }
                        // v1.8.0: Hub SSOT regular_price (ecommerce) + freight weight / build L×W×H on Simple.
                        if ( $price_row ) {
                                ccpatio_hub_apply_ssot_price_and_dims( $product, $price_row, 'ecommerce' === $mode );
                        }
                }
                ccpatio_hub_apply_commerce_mode_flags( $product, $mode, $allow_commerce_downgrade );
                $mode = (string) $product->get_meta( '_ccpatio_commerce_mode', true );
                $mode = 'showroom_inquiry' === $mode ? 'showroom_inquiry' : 'ecommerce';

                $attrs = array();
                $term_attach = array(); // tax_name => term_slugs[]
                $size_tax = '';
                $face_tax = '';
                $conf_tax = '';
                // Hub already suppresses size-only Configuration + singleton axes; enforce count >= 2 here too.
                $size_opts = ( ! empty( $family['selectSizeOptions'] ) && is_array( $family['selectSizeOptions'] ) )
                        ? array_values( array_unique( array_filter( array_map( 'strval', $family['selectSizeOptions'] ) ) ) )
                        : array();
                $face_opts = ( ! empty( $family['selectFacingOptions'] ) && is_array( $family['selectFacingOptions'] ) )
                        ? array_values( array_unique( array_filter( array_map( 'strval', $family['selectFacingOptions'] ) ) ) )
                        : array();
                $conf_opts = ( ! empty( $family['selectConfigurationOptions'] ) && is_array( $family['selectConfigurationOptions'] ) )
                        ? array_values( array_unique( array_filter( array_map( 'strval', $family['selectConfigurationOptions'] ) ) ) )
                        : array();
                if ( count( $size_opts ) >= 2 ) {
                        $attrs['select-size'] = ccpatio_hub_build_product_attribute( 'Select Size', $size_opts, true );
                        $size_id = ccpatio_hub_ensure_global_attribute( 'Select Size' );
                        if ( $size_id > 0 ) {
                                $size_tax = wc_attribute_taxonomy_name_by_id( $size_id );
                                if ( $size_tax && taxonomy_exists( $size_tax ) ) {
                                        list( , $slugs ) = ccpatio_hub_ensure_attribute_terms( $size_tax, $size_opts );
                                        $term_attach[ $size_tax ] = $slugs;
                                }
                        }
                }
                if ( count( $face_opts ) >= 2 ) {
                        $attrs['select-facing'] = ccpatio_hub_build_product_attribute( 'Select Facing', $face_opts, true );
                        $face_id = ccpatio_hub_ensure_global_attribute( 'Select Facing' );
                        if ( $face_id > 0 ) {
                                $face_tax = wc_attribute_taxonomy_name_by_id( $face_id );
                                if ( $face_tax && taxonomy_exists( $face_tax ) ) {
                                        list( , $slugs ) = ccpatio_hub_ensure_attribute_terms( $face_tax, $face_opts );
                                        $term_attach[ $face_tax ] = $slugs;
                                }
                        }
                }
                if ( count( $conf_opts ) >= 2 ) {
                        $attrs['select-configuration'] = ccpatio_hub_build_product_attribute( 'Select Configuration', $conf_opts, true );
                        $conf_id = ccpatio_hub_ensure_global_attribute( 'Select Configuration' );
                        if ( $conf_id > 0 ) {
                                $conf_tax = wc_attribute_taxonomy_name_by_id( $conf_id );
                                if ( $conf_tax && taxonomy_exists( $conf_tax ) ) {
                                        list( , $slugs ) = ccpatio_hub_ensure_attribute_terms( $conf_tax, $conf_opts );
                                        $term_attach[ $conf_tax ] = $slugs;
                                }
                        }
                }
                if ( ! empty( $family['additionalInformation'] ) && is_array( $family['additionalInformation'] ) ) {
                        foreach ( $family['additionalInformation'] as $attr_name => $attr_val ) {
                                if ( null === $attr_val || '' === $attr_val ) {
                                        continue;
                                }
                                $attrs[ sanitize_title( (string) $attr_name ) ] = ccpatio_hub_build_product_attribute( (string) $attr_name, array( (string) $attr_val ), false );
                        }
                }
                // ALWAYS set_attributes (even empty) so leftover singleton Select Size /
                // Facing / Configuration attributes are deleted rather than orphaned.
                // Drop local (non-taxonomy) attributes that duplicate an active global pa_* label
                // (e.g. local "Select Facing" alongside pa_select-facing).
                $attrs = ccpatio_hub_strip_local_attrs_duplicating_global( $attrs );
                $product->set_attributes( $attrs );

                // Non-destructive 3D / video from first variation with URLs.
                foreach ( $variations as $vrow ) {
                        if ( ! empty( $vrow['glbUrl'] ) ) {
                                $product->update_meta_data( '_ccpatio_glb_url', esc_url_raw( (string) $vrow['glbUrl'] ) );
                                $product->update_meta_data( 'acf_3d_model_glb_url', esc_url_raw( (string) $vrow['glbUrl'] ) );
                        }
                        if ( ! empty( $vrow['usdzUrl'] ) ) {
                                $product->update_meta_data( '_ccpatio_usdz_url', esc_url_raw( (string) $vrow['usdzUrl'] ) );
                                $product->update_meta_data( 'acf_3d_model_usdz_url', esc_url_raw( (string) $vrow['usdzUrl'] ) );
                        }
                        if ( ! empty( $vrow['productVideoUrl'] ) ) {
                                $product->update_meta_data( '_ccpatio_product_video_url', esc_url_raw( (string) $vrow['productVideoUrl'] ) );
                        }
                        break;
                }

                // Persist surface_profile-filtered swatch JSON manifests on parent product.
                $surface_profile = isset( $family['surfaceProfile'] ) && is_string( $family['surfaceProfile'] ) && '' !== trim( $family['surfaceProfile'] )
                        ? trim( $family['surfaceProfile'] )
                        : 'Cushion + Frame';
                $raw_fab = isset( $family['acf_fabric_swatches_json'] ) && is_string( $family['acf_fabric_swatches_json'] ) ? $family['acf_fabric_swatches_json'] : '[]';
                $raw_pwd = isset( $family['acf_powder_swatches_json'] ) && is_string( $family['acf_powder_swatches_json'] ) ? $family['acf_powder_swatches_json'] : '[]';
                $raw_dkt = isset( $family['acf_dekton_swatches_json'] ) && is_string( $family['acf_dekton_swatches_json'] ) ? $family['acf_dekton_swatches_json'] : '[]';
                $filtered_swatches = ccpatio_hub_filter_swatches_by_profile( $surface_profile, $raw_fab, $raw_pwd, $raw_dkt );
                // Phase A3: Hub 32-only Dekton names; full roster when tabletop profile.
                $force_hub32 = ccpatio_hub_surface_profile_requires_dekton( $surface_profile );
                $sanitized_dkt = ccpatio_hub_sanitize_dekton_swatches_json( $filtered_swatches['dekton'], $force_hub32 );
                $dekton_required = isset( $family['_ccpatio_dekton_required'] )
                        ? ( ( true === $family['_ccpatio_dekton_required'] || 1 === $family['_ccpatio_dekton_required'] || '1' === (string) $family['_ccpatio_dekton_required'] ) ? '1' : '0' )
                        : ( $force_hub32 ? '1' : '0' );
                $product->update_meta_data( '_ccpatio_surface_profile', $surface_profile );
                $product->update_meta_data( '_ccpatio_dekton_required', $dekton_required );
                // Phase A4: keep Hub family-tagged fabric JSON; canonicalize powder Bone/Bronze labels.
                $product->update_meta_data( 'acf_fabric_swatches_json', $filtered_swatches['fabric'] );
                $product->update_meta_data( 'acf_powder_swatches_json', ccpatio_hub_sanitize_powder_swatches_json( $filtered_swatches['powder'] ) );
                $product->update_meta_data( 'acf_dekton_swatches_json', $sanitized_dkt );
                // v1.8.2: lock per-product WAPF Sunbrella/Ultraleather swatches to Hub curated 16+4.
                ccpatio_hub_prune_wapf_fabrics_to_hub_roster( (int) $product->get_id() );
                // Phase A4: unified section labels + coastal aluminum note.
                $product->update_meta_data( '_ccpatio_upholstery_label', isset( $family['_ccpatio_upholstery_label'] ) ? (string) $family['_ccpatio_upholstery_label'] : '' );
                $product->update_meta_data( '_ccpatio_pillow_label', isset( $family['_ccpatio_pillow_label'] ) ? (string) $family['_ccpatio_pillow_label'] : '' );
                $product->update_meta_data( '_ccpatio_frame_section_label', isset( $family['_ccpatio_frame_section_label'] ) ? (string) $family['_ccpatio_frame_section_label'] : 'Powder-Coated Frames' );
                $coastal_note = isset( $family['_ccpatio_coastal_frame_note'] )
                        ? ( ( true === $family['_ccpatio_coastal_frame_note'] || 1 === $family['_ccpatio_coastal_frame_note'] || '1' === (string) $family['_ccpatio_coastal_frame_note'] ) ? '1' : '0' )
                        : '0';
                $product->update_meta_data( '_ccpatio_coastal_frame_note', $coastal_note );
                // v1.8.9 / PR #18: strip coastal aluminum sub-note under Powder-Coated Frames.
                $coastal_text = '';
                $product->update_meta_data( '_ccpatio_coastal_frame_note_text', $coastal_text );
                $product->update_meta_data( '_ccpatio_coastal_frame_note', '0' );

                // Persist Mia Storefront Add-Ons payload (_ccpatio_addons_json) on parent product.
                if ( isset( $family['_ccpatio_addons_json'] ) && is_string( $family['_ccpatio_addons_json'] ) ) {
                        $product->update_meta_data( '_ccpatio_addons_json', $family['_ccpatio_addons_json'] );
                } elseif ( isset( $family['storefrontAddons'] ) && is_array( $family['storefrontAddons'] ) ) {
                        $product->update_meta_data( '_ccpatio_addons_json', wp_json_encode( $family['storefrontAddons'] ) );
                } else {
                        $product->update_meta_data( '_ccpatio_addons_json', '[]' );
                }
                // v1.8.9: Hub-managed disclaimer / install PDF / FAQs (anti-bulldozer — only when non-empty).
                if ( ! empty( $family['_ccpatio_disclaimer_html'] ) && is_string( $family['_ccpatio_disclaimer_html'] ) ) {
                        $product->update_meta_data( '_ccpatio_disclaimer_html', $family['_ccpatio_disclaimer_html'] );
                }
                if ( ! empty( $family['_ccpatio_install_pdf_url'] ) && is_string( $family['_ccpatio_install_pdf_url'] ) ) {
                        $product->update_meta_data( '_ccpatio_install_pdf_url', $family['_ccpatio_install_pdf_url'] );
                }
                if ( ! empty( $family['_ccpatio_faqs_json'] ) && is_string( $family['_ccpatio_faqs_json'] ) ) {
                        $product->update_meta_data( '_ccpatio_faqs_json', $family['_ccpatio_faqs_json'] );
                }
                // Hub exclusivity contract: when true, storefront uses only _ccpatio_addons_json (suppress ACF/APF option UI).
                $exclusive_raw = isset( $family['_ccpatio_addons_exclusive'] ) ? $family['_ccpatio_addons_exclusive'] : true;
                $exclusive = ( true === $exclusive_raw || 1 === $exclusive_raw || '1' === (string) $exclusive_raw || 'true' === strtolower( (string) $exclusive_raw ) );
                $product->update_meta_data( '_ccpatio_addons_exclusive', $exclusive ? '1' : '0' );

                // Meta-only layout stamp for PrimeView/theme bind — never inject layout CSS/classes.
                $layout = isset( $family['_ccpatio_storefront_layout'] )
                        ? sanitize_key( (string) $family['_ccpatio_storefront_layout'] )
                        : '';
                if ( in_array( $layout, array( 'stacked', 'guided', 'showroom' ), true ) ) {
                        $product->update_meta_data( '_ccpatio_storefront_layout', $layout );
                        update_option( 'ccpatio_storefront_layout', $layout, false );
                }

                // Optional Mia sub-header text rendered under the product title when non-empty.
                $subheader = '';
                if ( isset( $family['_ccpatio_subheader_text'] ) && is_string( $family['_ccpatio_subheader_text'] ) ) {
                        $subheader = trim( $family['_ccpatio_subheader_text'] );
                } elseif ( isset( $family['subheaderText'] ) && is_string( $family['subheaderText'] ) ) {
                        $subheader = trim( $family['subheaderText'] );
                }
                if ( '' !== $subheader ) {
                        $product->update_meta_data( '_ccpatio_subheader_text', $subheader );
                } else {
                        $product->update_meta_data( '_ccpatio_subheader_text', '' );
                }

                // v1.8.23: Hub Build & Ship lead time for the PDP badge (older Hubs send none → untouched).
                if ( function_exists( 'ccpatio_hub_apply_lead_time_meta' ) ) {
                        ccpatio_hub_apply_lead_time_meta( $product, $family );
                }

                // v1.7.8 (R3 P2-1): Pull-Sync WAF fallback meta parity for Materials & Care, Warranty & SEO.
                $materials_care   = ( isset( $family['materialsCare'] ) && is_string( $family['materialsCare'] ) ) ? trim( $family['materialsCare'] ) : '';
                $warranty_summary = ( isset( $family['warrantySummary'] ) && is_string( $family['warrantySummary'] ) ) ? trim( $family['warrantySummary'] ) : '';
                $seo_title        = ( isset( $family['seoTitle'] ) && is_string( $family['seoTitle'] ) ) ? trim( $family['seoTitle'] ) : '';
                $seo_desc         = ( isset( $family['seoDescription'] ) && is_string( $family['seoDescription'] ) ) ? trim( $family['seoDescription'] ) : '';
                if ( '' === $materials_care || '' === $warranty_summary || '' === $seo_title || '' === $seo_desc ) {
                        $flat_meta_rows = ( isset( $json['flatSkus'] ) && is_array( $json['flatSkus'] ) ) ? $json['flatSkus'] : array();
                        foreach ( $flat_meta_rows as $frow ) {
                                if ( empty( $frow['globalSku'] ) || ! in_array( (string) $frow['globalSku'], $child_skus, true ) ) {
                                        continue;
                                }
                                if ( '' === $materials_care && ! empty( $frow['materialsCare'] ) && is_string( $frow['materialsCare'] ) ) {
                                        $materials_care = trim( $frow['materialsCare'] );
                                }
                                if ( '' === $warranty_summary && ! empty( $frow['warrantySummary'] ) && is_string( $frow['warrantySummary'] ) ) {
                                        $warranty_summary = trim( $frow['warrantySummary'] );
                                }
                                if ( '' === $seo_title && ! empty( $frow['seoTitle'] ) && is_string( $frow['seoTitle'] ) ) {
                                        $seo_title = trim( $frow['seoTitle'] );
                                }
                                if ( '' === $seo_desc && ! empty( $frow['seoDescription'] ) && is_string( $frow['seoDescription'] ) ) {
                                        $seo_desc = trim( $frow['seoDescription'] );
                                }
                        }
                }
                $clean_materials_care   = '' !== $materials_care ? sanitize_textarea_field( wp_strip_all_tags( $materials_care ) ) : '';
                $clean_warranty_summary = '' !== $warranty_summary ? sanitize_textarea_field( wp_strip_all_tags( $warranty_summary ) ) : '';
                $clean_seo_title        = '' !== $seo_title ? sanitize_text_field( wp_strip_all_tags( $seo_title ) ) : '';
                $clean_seo_desc         = '' !== $seo_desc ? sanitize_textarea_field( wp_strip_all_tags( $seo_desc ) ) : '';
                if ( '' !== $clean_materials_care ) {
                        $product->update_meta_data( '_ccpatio_materials_care', $clean_materials_care );
                }
                if ( '' !== $clean_warranty_summary ) {
                        $product->update_meta_data( '_ccpatio_warranty', $clean_warranty_summary );
                }
                if ( '' !== $clean_seo_title ) {
                        $product->update_meta_data( '_ccpatio_seo_title', $clean_seo_title );
                        $product->update_meta_data( 'rank_math_title', $clean_seo_title );
                        $product->update_meta_data( '_yoast_wpseo_title', $clean_seo_title );
                }
                if ( '' !== $clean_seo_desc ) {
                        $product->update_meta_data( '_ccpatio_seo_description', $clean_seo_desc );
                        $product->update_meta_data( 'rank_math_description', $clean_seo_desc );
                        $product->update_meta_data( '_yoast_wpseo_metadesc', $clean_seo_desc );
                }

                $product->save();
                $parent_id = $product->get_id();
                if ( $parent_id > 0 ) {
                        $feed_protected_ids[ (int) $parent_id ] = true;
                        ccpatio_hub_sku_claimed_ids( (int) $parent_id );
                        ccpatio_hub_write_commerce_mode_meta( $parent_id, $mode, $allow_commerce_downgrade );
                        if ( $bound_id && (int) $bound_id === (int) $parent_id ) {
                                update_post_meta( $parent_id, '_ccpatio_in_place_bound_sku', (string) $product->get_sku() );
                        }
                        if ( '' !== $clean_materials_care ) {
                                update_post_meta( $parent_id, '_ccpatio_materials_care', $clean_materials_care );
                        }
                        if ( '' !== $clean_warranty_summary ) {
                                update_post_meta( $parent_id, '_ccpatio_warranty', $clean_warranty_summary );
                        }
                        if ( '' !== $clean_seo_title ) {
                                update_post_meta( $parent_id, '_ccpatio_seo_title', $clean_seo_title );
                                update_post_meta( $parent_id, 'rank_math_title', $clean_seo_title );
                                update_post_meta( $parent_id, '_yoast_wpseo_title', $clean_seo_title );
                        }
                        if ( '' !== $clean_seo_desc ) {
                                update_post_meta( $parent_id, '_ccpatio_seo_description', $clean_seo_desc );
                                update_post_meta( $parent_id, 'rank_math_description', $clean_seo_desc );
                                update_post_meta( $parent_id, '_yoast_wpseo_metadesc', $clean_seo_desc );
                        }
                }
                foreach ( $term_attach as $tax_name => $term_slugs ) {
                        if ( $parent_id && taxonomy_exists( $tax_name ) && ! empty( $term_slugs ) ) {
                                wp_set_object_terms( $parent_id, $term_slugs, $tax_name, false );
                        }
                }
                // Actively clear taxonomy term bindings for suppressed singleton axes
                // (count < 2) so Select Size leftovers cannot linger after re-pull.
                if ( $parent_id ) {
                        $prune_axes = array(
                                array( count( $size_opts ) < 2, 'Select Size', 'select-size' ),
                                array( count( $face_opts ) < 2, 'Select Facing', 'select-facing' ),
                                array( count( $conf_opts ) < 2, 'Select Configuration', 'select-configuration' ),
                        );
                        foreach ( $prune_axes as $prune_row ) {
                                if ( ! $prune_row[0] ) {
                                        continue;
                                }
                                $prune_id  = ccpatio_hub_global_attribute_id( $prune_row[1] );
                                $prune_tax = $prune_id > 0
                                        ? wc_attribute_taxonomy_name_by_id( $prune_id )
                                        : wc_attribute_taxonomy_name( $prune_row[2] );
                                if ( $prune_tax && taxonomy_exists( $prune_tax ) ) {
                                        wp_set_object_terms( $parent_id, array(), $prune_tax, false );
                                }
                        }
                }

                if ( $is_variable && $parent_id ) {
                        if ( '' === $size_tax ) {
                                $sid      = ccpatio_hub_global_attribute_id( 'Select Size' );
                                $size_tax = $sid > 0 ? wc_attribute_taxonomy_name_by_id( $sid ) : wc_attribute_taxonomy_name( 'select-size' );
                        }
                        if ( '' === $face_tax ) {
                                $fid      = ccpatio_hub_global_attribute_id( 'Select Facing' );
                                $face_tax = $fid > 0 ? wc_attribute_taxonomy_name_by_id( $fid ) : wc_attribute_taxonomy_name( 'select-facing' );
                        }
                        if ( '' === $conf_tax ) {
                                $cid      = ccpatio_hub_global_attribute_id( 'Select Configuration' );
                                $conf_tax = $cid > 0 ? wc_attribute_taxonomy_name_by_id( $cid ) : wc_attribute_taxonomy_name( 'select-configuration' );
                        }
                        foreach ( $variations as $vrow ) {
                                if ( empty( $vrow['globalSku'] ) ) {
                                        continue;
                                }
                                $vsku = (string) $vrow['globalSku'];
                                // NEVER create/update a WC_Product_Variation with a *-PARENT SKU.
                                if ( preg_match( '/-PARENT$/i', $vsku ) ) {
                                        continue;
                                }
                                try {
                                // Prefer existing product_variation under Variable parent — never promote a Simple.
                                list( $vid_owned ) = ccpatio_hub_find_variation_owned_by_variable( $vsku );
                                $vid = $vid_owned ? $vid_owned : ccpatio_hub_resolve_product_id_by_sku( $vsku );
                                $variation = null;
                                if ( $vid ) {
                                        $cand = wc_get_product( $vid );
                                        if ( $cand && $cand->is_type( 'variation' ) ) {
                                                $variation = $cand;
                                        }
                                }
                                if ( ! $variation ) {
                                        $variation = new WC_Product_Variation();
                                }
                                if ( ! $variation ) {
                                        continue;
                                }
                                $variation->set_parent_id( $parent_id );
                                ccpatio_hub_safe_set_sku( $variation, $vsku, $item_warnings );
                                $variation->set_backorders( 'no' );
                                // Woo storefront L×W×H = product BUILD specs (e.g. FIN-TAY-BST-19X23-BAR → 19×23×30).
                                // Weight prefers freight so shipping class stays LTL; Hub /api/shipping/quote still
                                // rates from catalog_ship_profiles crates — never from these Woo product dims.
                                // v1.8.0: ecommerce always overwrites Hub SSOT regular_price on every variation.
                                ccpatio_hub_apply_ssot_price_and_dims( $variation, $vrow, 'ecommerce' === $mode );
                                ccpatio_hub_apply_commerce_mode_flags( $variation, $mode, $allow_commerce_downgrade );
                                // Single taxonomy key → term slug only — NEVER dual Select Size + pa_select-size.
                                // Skip axes that were suppressed (size-only / singleton dropdowns).
                                $vattrs = array();
                                if ( count( $size_opts ) >= 2 && ! empty( $vrow['sizeLabel'] ) ) {
                                        $label = (string) $vrow['sizeLabel'];
                                        if ( $size_tax && taxonomy_exists( $size_tax ) ) {
                                                $vattrs[ $size_tax ] = ccpatio_hub_term_slug_for_label( $size_tax, $label );
                                        } else {
                                                $vattrs['select-size'] = $label;
                                        }
                                }
                                if ( count( $face_opts ) >= 2 && ! empty( $vrow['facing'] ) ) {
                                        $label = (string) $vrow['facing'];
                                        if ( $face_tax && taxonomy_exists( $face_tax ) ) {
                                                $vattrs[ $face_tax ] = ccpatio_hub_term_slug_for_label( $face_tax, $label );
                                        } else {
                                                $vattrs['select-facing'] = $label;
                                        }
                                }
                                if ( count( $conf_opts ) >= 2 && ! empty( $vrow['configLabel'] ) ) {
                                        $label = (string) $vrow['configLabel'];
                                        if ( $conf_tax && taxonomy_exists( $conf_tax ) ) {
                                                $vattrs[ $conf_tax ] = ccpatio_hub_term_slug_for_label( $conf_tax, $label );
                                        } else {
                                                $vattrs['select-configuration'] = $label;
                                        }
                                }
                                // Always set variation attributes (even empty) so singleton
                                // Select Size leftovers are pruned from child variations.
                                $variation->set_attributes( $vattrs );
                                if ( ! empty( $vrow['glbUrl'] ) ) {
                                        $variation->update_meta_data( '_ccpatio_glb_url', esc_url_raw( (string) $vrow['glbUrl'] ) );
                                }
                                if ( ! empty( $vrow['usdzUrl'] ) ) {
                                        $variation->update_meta_data( '_ccpatio_usdz_url', esc_url_raw( (string) $vrow['usdzUrl'] ) );
                                }
                                $variation->save();
                                if ( $variation->get_id() ) {
                                        $feed_protected_ids[ (int) $variation->get_id() ] = true;
                                        ccpatio_hub_sku_claimed_ids( (int) $variation->get_id() );
                                }
                                } catch ( \\Throwable $ve ) {
                                        $item_warnings[] = $vsku . ': ' . $ve->getMessage();
                                }
                        }
                        // Prune unmapped / leaked variations whose SKU is not on this family roster
                        // (e.g. leftover sizes from a broader collection sync).
                        $keep_skus = array();
                        foreach ( $child_skus as $keep_sku ) {
                                $keep_skus[ strtoupper( (string) $keep_sku ) ] = true;
                        }
                        $existing_children = ( method_exists( $product, 'is_type' ) && $product->is_type( 'variable' ) && method_exists( $product, 'get_children' ) )
                                ? $product->get_children()
                                : array();
                        if ( is_array( $existing_children ) ) {
                                foreach ( $existing_children as $exist_vid ) {
                                        $exist_vid = (int) $exist_vid;
                                        if ( $exist_vid <= 0 ) {
                                                continue;
                                        }
                                        $exist_var = wc_get_product( $exist_vid );
                                        if ( ! $exist_var || ! $exist_var->is_type( 'variation' ) ) {
                                                continue;
                                        }
                                        $exist_sku = strtoupper( (string) $exist_var->get_sku() );
                                        if ( '' === $exist_sku || isset( $keep_skus[ $exist_sku ] ) ) {
                                                continue;
                                        }
                                        try {
                                                $exist_var->set_status( 'trash' );
                                                $exist_var->save();
                                                if ( function_exists( 'wp_trash_post' ) ) {
                                                        wp_trash_post( $exist_vid );
                                                }
                                        } catch ( \\Throwable $pe ) {
                                                $item_warnings[] = $exist_sku . ': prune ' . $pe->getMessage();
                                        }
                                }
                        }
                        WC_Product_Variable::sync( $parent_id );
                }

                // Sideload hero + gallery; bind attachment IDs on the product.
                // Blank-only gallery fill when overwrite is off and Elementor parent has no image yet.
                $fill_blank_gallery = $overwrite || ( ! $product->get_image_id() && empty( $product->get_gallery_image_ids() ) );
                // v1.7.8: canonical family heroImageUrl + deduped galleryUrls; reuse Media Library
                // attachments by _ccpatio_source_url / guid / path-safe filename.
                // Never wipe WP product categories or inject Elementor/layout CSS — meta-only layout.
                if ( $fill_blank_gallery ) {
                        $flat = isset( $json['flatSkus'] ) && is_array( $json['flatSkus'] ) ? $json['flatSkus'] : array();
                        $gallery_ids = array();
                        $hero_id = 0;
                        $hero_url = '';
                        if ( ! empty( $family['heroImageUrl'] ) && is_string( $family['heroImageUrl'] ) ) {
                                $hero_url = esc_url_raw( (string) $family['heroImageUrl'] );
                        }
                        if ( '' === $hero_url ) {
                                // Fallback: anchor variation SKU's flatSku.heroImageUrl / image_url — never arbitrary first gallery.
                                $anchor_sku = '';
                                foreach ( $variations as $vrow ) {
                                        if ( empty( $vrow['globalSku'] ) || preg_match( '/-PARENT$/i', (string) $vrow['globalSku'] ) ) {
                                                continue;
                                        }
                                        $anchor_sku = (string) $vrow['globalSku'];
                                        break;
                                }
                                foreach ( $flat as $row ) {
                                        if ( empty( $row['globalSku'] ) || (string) $row['globalSku'] !== $anchor_sku ) {
                                                continue;
                                        }
                                        if ( ! empty( $row['heroImageUrl'] ) && is_string( $row['heroImageUrl'] ) ) {
                                                $hero_url = esc_url_raw( (string) $row['heroImageUrl'] );
                                        } elseif ( ! empty( $row['image_url'] ) && is_string( $row['image_url'] ) ) {
                                                $hero_url = esc_url_raw( (string) $row['image_url'] );
                                        }
                                        break;
                                }
                        }
                        if ( '' !== $hero_url ) {
                                $hero_id = ccpatio_hub_sideload_or_reuse_image( $hero_url, $parent_id, $item_warnings );
                                if ( $hero_id > 0 ) {
                                        update_post_meta( $parent_id, '_ccpatio_last_image_url', $hero_url );
                                }
                        }
                        $gallery_urls = array();
                        if ( ! empty( $family['galleryUrls'] ) && is_array( $family['galleryUrls'] ) ) {
                                $gallery_urls = $family['galleryUrls'];
                        } else {
                                foreach ( $flat as $row ) {
                                        if ( empty( $row['globalSku'] ) || empty( $row['highResImageUrls'] ) || ! is_array( $row['highResImageUrls'] ) ) {
                                                continue;
                                        }
                                        $in_family = false;
                                        foreach ( $variations as $vrow ) {
                                                if ( isset( $vrow['globalSku'] ) && (string) $vrow['globalSku'] === (string) $row['globalSku'] ) {
                                                        $in_family = true;
                                                        break;
                                                }
                                        }
                                        if ( ! $in_family ) {
                                                continue;
                                        }
                                        $gallery_urls = $row['highResImageUrls'];
                                        break;
                                }
                        }
                        $seen_ids = array();
                        if ( $hero_id > 0 ) {
                                $seen_ids[ $hero_id ] = true;
                        }
                        foreach ( $gallery_urls as $img_url ) {
                                if ( ! is_string( $img_url ) || '' === $img_url ) {
                                        continue;
                                }
                                $aid = ccpatio_hub_sideload_or_reuse_image( $img_url, $parent_id, $item_warnings );
                                if ( $aid <= 0 || isset( $seen_ids[ $aid ] ) ) {
                                        continue;
                                }
                                // Explicitly strip _thumbnail_id / hero from gallery IDs.
                                if ( $hero_id > 0 && (int) $aid === (int) $hero_id ) {
                                        continue;
                                }
                                $seen_ids[ $aid ] = true;
                                $gallery_ids[] = $aid;
                        }
                        // Cap AFTER dedupe so duplicates never consume the 8-slot budget.
                        if ( count( $gallery_ids ) > 8 ) {
                                $gallery_ids = array_slice( $gallery_ids, 0, 8 );
                        }
                        if ( $hero_id > 0 ) {
                                $product->set_image_id( $hero_id );
                        }
                        // When overwrite_legacy_media is on, ALWAYS overwrite gallery with the Hub gallery —
                        // but only when it is non-empty (v1.8.1 OVERWRITE-GALLERY): an empty Hub gallery keeps the
                        // existing Woo gallery, minus the hero (hero-in-gallery dedupe).
                        if ( $overwrite ) {
                                $strip_hero_id = $hero_id > 0 ? (int) $hero_id : (int) $product->get_image_id( 'edit' );
                                if ( ! empty( $gallery_ids ) ) {
                                        $product->set_gallery_image_ids( array_values( $gallery_ids ) );
                                } elseif ( $strip_hero_id > 0 ) {
                                        $kept_gallery = array();
                                        foreach ( (array) $product->get_gallery_image_ids( 'edit' ) as $existing_gid ) {
                                                if ( (int) $existing_gid > 0 && (int) $existing_gid !== $strip_hero_id ) {
                                                        $kept_gallery[] = (int) $existing_gid;
                                                }
                                        }
                                        $product->set_gallery_image_ids( $kept_gallery );
                                }
                                $product->save();
                        } elseif ( $hero_id > 0 || ! empty( $gallery_ids ) ) {
                                if ( ! empty( $gallery_ids ) ) {
                                        $product->set_gallery_image_ids( array_values( $gallery_ids ) );
                                }
                                $product->save();
                        }
                }

                if ( $was_existing ) {
                        $updated++;
                } else {
                        $created++;
                }
          } catch ( \\Throwable $fe ) {
                $item_warnings[] = ( isset( $family['familyTitle'] ) ? (string) $family['familyTitle'] : 'family' ) . ': ' . $fe->getMessage();
          }
        }

        remove_filter( 'big_image_size_threshold', '__return_false', 100 );
        // Explicit cleanup pass: trash any remaining Simple products whose SKU matches an active variation.
        $dup_simple_cleaned += ccpatio_hub_cleanup_duplicate_simple_products( $all_child_skus );
        // Final pass: remove any -PARENT variations that may have been created historically.
        $orphan_parent_variations_cleaned += ccpatio_hub_cleanup_orphan_parent_variations();
        // v1.8.0: surgical draft pass for Hub-flagged duplicates (draftPostIds / draftSkus) — draft, never trash.
        $surgical_drafted = ccpatio_hub_surgical_draft_pass( $json, $feed_protected_ids, $item_warnings );
        $finishes = isset( $json['finishes32'] ) && is_array( $json['finishes32'] ) ? count( $json['finishes32'] ) : 0;
        $completed = $offset + count( $families );
        $from = $offset + 1;
        $to = min( $completed, $total_families );
        while ( ob_get_level() > 0 ) { ob_end_clean(); }
        $fatal_sent = true;
        wp_send_json_success(
                array(
                        'message'           => sprintf(
                                'Synced families %d–%d of %d (created %d / updated %d; finishes roster %d; dup_simple_cleaned %d; orphan_parent_variations_cleaned %d; surgical_drafted %d; overwrite_legacy_media=%s).',
                                $from > $to ? $to : $from,
                                $to,
                                $total_families,
                                $created,
                                $updated,
                                $finishes,
                                $dup_simple_cleaned,
                                $orphan_parent_variations_cleaned,
                                $surgical_drafted,
                                $overwrite ? 'true' : 'false'
                        ),
                        'surgical_drafted'  => $surgical_drafted,
                        'twins_released'    => $twins_released,
                        'nextOffset'        => $next_offset,
                        'totalFamilies'     => $total_families,
                        'completedFamilies' => $completed,
                        'created'           => $created,
                        'updated'           => $updated,
                        'dup_simple_cleaned'=> $dup_simple_cleaned,
                        'orphan_parent_variations_cleaned' => $orphan_parent_variations_cleaned,
                        'item_warnings'     => $item_warnings,
                        'sku_match_log'     => $sku_match_log,
                )
        );
        } catch ( \\Throwable $e ) {
                while ( ob_get_level() > 0 ) { ob_end_clean(); }
                $fatal_sent = true;
                wp_send_json_error(
                        array(
                                'message' => $e->getMessage(),
                                'file'    => basename( $e->getFile() ),
                                'line'    => $e->getLine(),
                                'item_warnings' => $item_warnings,
                        )
                );
        }
}

/**
 * Local 1-Click Auto-Configure (firewall-proof — no inbound REST from Vercel required).
 */
function ccpatio_hub_auto_configure_ajax() {
        if ( ! current_user_can( 'manage_woocommerce' ) ) {
                wp_send_json_error( array( 'message' => 'forbidden' ), 403 );
        }
        check_ajax_referer( 'ccpatio_hub_auto_configure', 'nonce' );
        $log = array();
        update_option( 'woocommerce_weight_unit', 'lbs' );
        update_option( 'woocommerce_dimension_unit', 'in' );
        update_option( 'woocommerce_calc_taxes', 'yes' );
        update_option( 'woocommerce_default_country', 'US:AZ' );
        update_option( 'woocommerce_store_city', 'Phoenix' );
        update_option( 'woocommerce_store_postcode', '85043' );
        $log[] = 'Units lbs/in + calc_taxes=yes + Phoenix 85043 origin.';

        // Non-secret TaxJar flags — never overwrite api_token.
        $tj_keys = array( 'woocommerce_taxjar-integration_settings', 'taxjar_tax_calculation', 'taxjar_settings' );
        foreach ( $tj_keys as $key ) {
                $tj = get_option( $key, array() );
                if ( ! is_array( $tj ) ) {
                        continue;
                }
                $tj['enabled']          = isset( $tj['enabled'] ) ? $tj['enabled'] : 'yes';
                $tj['api_calcs']        = 'yes';
                $tj['save_rates']       = 'yes';
                $tj['taxjar_download']  = 'yes';
                update_option( $key, $tj );
                $log[] = 'TaxJar flags updated on ' . $key . ' (api_token preserved).';
                break;
        }

        $opts = wp_parse_args( get_option( 'ccpatio_hub_sync_settings', array() ), ccpatio_hub_sync_defaults() );
        // Never bake localhost / *.vercel.app into webhook delivery — force production Hub when ephemeral.
        $hub_raw = isset( $opts['hub_url'] ) ? (string) $opts['hub_url'] : 'https://hub.ccpatio.com';
        $hub_host = strtolower( (string) wp_parse_url( $hub_raw, PHP_URL_HOST ) );
        if ( ! $hub_host || 'localhost' === $hub_host || '127.0.0.1' === $hub_host || false !== strpos( $hub_host, '.vercel.app' ) ) {
                $hub_raw = 'https://hub.ccpatio.com';
        }
        $hub  = untrailingslashit( $hub_raw );
        // Order webhooks use WOOCOMMERCE_WEBHOOK_SECRET (separate from shipping quote shared_secret).
        // Never overwrite an existing non-empty Woo webhook secret with $opts['shared_secret']!
        $webhook_secret = isset( $opts['webhook_secret'] ) ? trim( (string) $opts['webhook_secret'] ) : '';
        $delivery = $hub . '/api/webhooks/woocommerce';
        $topics = array( 'order.created', 'order.updated' );
        if ( class_exists( 'WC_Webhook' ) ) {
                $existing = array();
                if ( function_exists( 'wc_get_webhooks' ) ) {
                        foreach ( (array) wc_get_webhooks( array( 'limit' => -1 ) ) as $wh ) {
                                if ( is_object( $wh ) && method_exists( $wh, 'get_delivery_url' ) ) {
                                        $existing[] = $wh;
                                }
                        }
                }
                foreach ( $topics as $topic ) {
                        $candidates = array();
                        foreach ( $existing as $wh ) {
                                if ( method_exists( $wh, 'get_topic' ) && $topic === $wh->get_topic()
                                        && false !== strpos( (string) $wh->get_delivery_url(), '/api/webhooks/woocommerce' ) ) {
                                        $candidates[] = $wh;
                                }
                        }
                        $primary = null;
                        foreach ( $candidates as $wh ) {
                                $du = untrailingslashit( (string) $wh->get_delivery_url() );
                                if ( strtolower( $du ) === strtolower( untrailingslashit( $delivery ) ) ) {
                                        $primary = $wh;
                                        break;
                                }
                        }
                        if ( ! $primary && ! empty( $candidates ) ) {
                                $primary = $candidates[0];
                        }
                        if ( $primary ) {
                                $stale = (string) $primary->get_delivery_url();
                                $primary->set_delivery_url( $delivery );
                                $primary->set_status( 'active' );
                                $existing_secret = method_exists( $primary, 'get_secret' ) ? trim( (string) $primary->get_secret() ) : '';
                                if ( '' !== $webhook_secret ) {
                                        $primary->set_secret( $webhook_secret );
                                } elseif ( '' !== $existing_secret ) {
                                        $log[] = 'Preserved existing non-empty webhook secret for ' . $topic;
                                }
                                $primary->save();
                                $log[] = 'Healed webhook ' . $topic . ' delivery_url (was ' . $stale . ')';
                                foreach ( $candidates as $dup ) {
                                        if ( method_exists( $dup, 'get_id' ) && method_exists( $primary, 'get_id' )
                                                && (int) $dup->get_id() !== (int) $primary->get_id() ) {
                                                $dup->set_status( 'paused' );
                                                $dup->save();
                                                $log[] = 'Paused duplicate Hub webhook ' . $topic . ' #' . $dup->get_id();
                                        }
                                }
                        } else {
                                $wh = new WC_Webhook();
                                $wh->set_name( 'CC Patio Hub · ' . $topic );
                                $wh->set_topic( $topic );
                                $wh->set_delivery_url( $delivery );
                                $wh->set_status( 'active' );
                                $wh->set_api_version( 'wp_api_v3' );
                                if ( '' !== $webhook_secret ) {
                                        $wh->set_secret( $webhook_secret );
                                }
                                $wh->save();
                                $log[] = 'Created webhook ' . $topic;
                        }
                }
        }

        ccpatio_hub_ensure_us_shipping_method();
        $log[] = 'US zone ccpatio_hub_shipping attached + settings synced (quote timeout_sec 12/25/empty → 10).';

        // v1.8.0 (F32): custom-order terms checkbox is forced ON by Auto-Configure.
        $terms_opts = wp_parse_args( get_option( 'ccpatio_hub_sync_settings', array() ), ccpatio_hub_sync_defaults() );
        $terms_opts['enable_custom_order_terms'] = '1';
        update_option( 'ccpatio_hub_sync_settings', $terms_opts );
        $log[] = 'Custom-order terms checkout checkbox forced ON (enable_custom_order_terms=1).';

        // Clear trashed FIN-* SKU collisions (standalone Simple→Variation clearance runs in Pull & Sync / Hub provisioner with SSOT child SKUs).
        $cleared = 0;
        if ( function_exists( 'wc_get_products' ) ) {
                $trashed = wc_get_products(
                        array(
                                'status' => 'trash',
                                'limit'  => 100,
                                'return' => 'objects',
                        )
                );
                foreach ( $trashed as $p ) {
                        $sku = method_exists( $p, 'get_sku' ) ? (string) $p->get_sku() : '';
                        if ( 0 === strpos( strtoupper( $sku ), 'FIN-' ) ) {
                                $p->set_sku( '' );
                                $p->save();
                                if ( method_exists( $p, 'delete' ) ) {
                                        $p->delete( true );
                                }
                                $cleared++;
                        }
                }
        }
        $log[] = 'Cleared ' . $cleared . ' trashed FIN-* SKU collision(s).';

        // Connectivity probes (local outbound — works even if staging blocks inbound REST).
        $health = wp_remote_get( $hub . '/api/health', array( 'timeout' => 8 ) );
        $health_ok = ! is_wp_error( $health ) && (int) wp_remote_retrieve_response_code( $health ) < 500;
        $log[] = 'Hub /api/health: ' . ( $health_ok ? 'OK' : 'FAIL' );
        $storage = wp_remote_get( 'https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/', array( 'timeout' => 8 ) );
        // Any non-transport response proves DNS/TLS reachability to Supabase Storage.
        $storage_ok = ! is_wp_error( $storage );
        $log[] = 'Supabase Storage probe: ' . ( $storage_ok ? 'reachable' : 'unreachable' );

        wp_send_json_success( array( 'message' => implode( "\\n", $log ) ) );
}

/**
 * Resolve APF / ACF finish selection → canonical Katana SKU order line meta.
 * PHP 7.4–8.3 safe.
 *
 * @param WC_Order_Item_Product $item
 * @param string                $cart_item_key
 * @param array                 $values
 * @param WC_Order              $order
 */
function ccpatio_hub_stamp_finish_skus( $item, $cart_item_key, $values, $order ) {
        $map = get_option( 'ccpatio_hub_finish_map', array() );
        if ( ! is_array( $map ) ) {
                $map = array();
        }
        $candidates = array();
        // Phase A4: Hub interactive fabric color wins over legacy APF tier-only values.
        if ( ! empty( $values['_ccpatio_fabric_sku'] ) && is_string( $values['_ccpatio_fabric_sku'] ) ) {
                $candidates[] = array(
                        'label' => 'Fabric Color',
                        'value' => (string) $values['_ccpatio_fabric_sku'],
                );
        }
        if ( isset( $values['wapf'] ) && is_array( $values['wapf'] ) ) {
                foreach ( $values['wapf'] as $w ) {
                        if ( is_array( $w ) && isset( $w['value'] ) && is_scalar( $w['value'] ) && '' !== trim( (string) $w['value'] ) ) {
                                $candidates[] = array(
                                        'label' => isset( $w['label'] ) ? (string) $w['label'] : ( isset( $w['name'] ) ? (string) $w['name'] : '' ),
                                        'value' => (string) $w['value'],
                                );
                        } elseif ( is_array( $w ) && ! empty( $w['values'] ) && is_array( $w['values'] ) ) {
                                $w_label = isset( $w['label'] ) ? (string) $w['label'] : ( isset( $w['name'] ) ? (string) $w['name'] : '' );
                                foreach ( $w['values'] as $wv ) {
                                        if ( is_array( $wv ) && ! empty( $wv['label'] ) && is_scalar( $wv['label'] ) ) {
                                                $candidates[] = array(
                                                        'label' => $w_label,
                                                        'value' => (string) $wv['label'],
                                                );
                                        }
                                }
                        } elseif ( is_string( $w ) ) {
                                $candidates[] = array( 'label' => '', 'value' => $w );
                        }
                }
        }
        if ( isset( $values['addons'] ) && is_array( $values['addons'] ) ) {
                foreach ( $values['addons'] as $a ) {
                        if ( is_array( $a ) ) {
                                $candidates[] = array(
                                        'label' => isset( $a['name'] ) ? (string) $a['name'] : ( isset( $a['key'] ) ? (string) $a['key'] : '' ),
                                        'value' => isset( $a['value'] ) ? (string) $a['value'] : '',
                                );
                        }
                }
        }
        if ( is_object( $item ) && method_exists( $item, 'get_meta_data' ) ) {
                foreach ( $item->get_meta_data() as $meta ) {
                        if ( ! is_object( $meta ) ) {
                                continue;
                        }
                        $data = method_exists( $meta, 'get_data' ) ? $meta->get_data() : array();
                        $candidates[] = array(
                                'label' => isset( $data['key'] ) ? (string) $data['key'] : '',
                                'value' => isset( $data['value'] ) ? ( is_scalar( $data['value'] ) ? (string) $data['value'] : '' ) : '',
                        );
                }
        }

        $cushion = '';
        $frame   = '';
        $table   = '';
        foreach ( $candidates as $c ) {
                $label = strtolower( $c['label'] );
                $val   = trim( $c['value'] );
                if ( '' === $val ) {
                        continue;
                }
                $slot_hint = ccpatio_hub_guess_finish_slot( $label, '' );
                $resolved  = ccpatio_hub_resolve_finish_sku( $val, $map, $slot_hint );
                $slot      = '' !== $slot_hint ? $slot_hint : ccpatio_hub_guess_finish_slot( $label, $resolved );
                if ( 'cushion' === $slot && ! $cushion ) {
                        $cushion = $resolved ? $resolved : $val;
                } elseif ( 'frame' === $slot && ! $frame ) {
                        $frame = $resolved ? $resolved : $val;
                } elseif ( 'tabletop' === $slot && ! $table ) {
                        $table = $resolved ? $resolved : $val;
                }
        }
        if ( $cushion ) {
                $item->add_meta_data( '_ccpatio_cushion_sku', strtoupper( $cushion ), true );
                // Phase A4: also stamp explicit fabric meta for ingress dual-read.
                if ( 0 === strpos( strtoupper( $cushion ), 'FAB-' ) ) {
                        $item->add_meta_data( '_ccpatio_fabric_sku', strtoupper( $cushion ), true );
                        if ( ! empty( $values['_ccpatio_fabric_label'] ) && is_string( $values['_ccpatio_fabric_label'] ) ) {
                                $item->add_meta_data( 'Fabric Color', (string) $values['_ccpatio_fabric_label'], true );
                        }
                }
        }
        if ( $frame ) {
                $item->add_meta_data( '_ccpatio_frame_sku', strtoupper( $frame ), true );
        }
        if ( $table ) {
                $item->add_meta_data( '_ccpatio_tabletop_sku', strtoupper( $table ), true );
        }
        if ( ! empty( $values['_ccpatio_addons_selected'] ) && is_array( $values['_ccpatio_addons_selected'] ) ) {
                $item->add_meta_data( '_ccpatio_addons_selected_json', wp_json_encode( array_values( $values['_ccpatio_addons_selected'] ) ), true );
                $human = array();
                $canonical_v2 = array();
                foreach ( $values['_ccpatio_addons_selected'] as $a ) {
                        if ( ! is_array( $a ) || empty( $a['label'] ) ) {
                                continue;
                        }
                        $aq = isset( $a['qty'] ) ? max( 1, (int) $a['qty'] ) : 1;
                        $up = isset( $a['unitPriceDelta'] ) ? (float) $a['unitPriceDelta'] : 0;
                        $choice = isset( $a['choice'] ) ? trim( (string) $a['choice'] ) : '';
                        if ( '' !== $choice ) {
                                $human[] = sprintf( '%s — %s (+$%0.2f)', (string) $a['label'], $choice, $up * $aq );
                        } else {
                                $human[] = sprintf( '%s x %d (+$%0.2f)', (string) $a['label'], $aq, $up * $aq );
                        }
                        $canonical_v2[] = array(
                                'sku'     => isset( $a['addonSku'] ) ? (string) $a['addonSku'] : '',
                                'qbo_sku' => isset( $a['qboItemSku'] ) ? (string) $a['qboItemSku'] : '',
                                'price'   => $up,
                                'qty'     => $aq,
                                'choice'  => $choice,
                        );
                }
                if ( ! empty( $human ) ) {
                        $item->add_meta_data( 'Selected Add-Ons', implode( '; ', $human ), true );
                }
                // Look-Ahead 2: HPOS-safe canonical JSON for Hub/Katana (Gray vs Tan distinct).
                if ( ! empty( $canonical_v2 ) ) {
                        $item->add_meta_data( '_ccpatio_selected_addons_v2', wp_json_encode( $canonical_v2 ), true );
                }
        }
        if ( ! empty( $values['_ccpatio_pillow_fabric_label'] ) ) {
                $item->add_meta_data( 'Throw Pillow Fabric', (string) $values['_ccpatio_pillow_fabric_label'], true );
                $item->add_meta_data( '_ccpatio_pillow_fabric_mode', (string) ( isset( $values['_ccpatio_pillow_fabric_mode'] ) ? $values['_ccpatio_pillow_fabric_mode'] : '' ), true );
                $item->add_meta_data( '_ccpatio_pillow_fabric_sku', (string) ( isset( $values['_ccpatio_pillow_fabric_sku'] ) ? $values['_ccpatio_pillow_fabric_sku'] : '' ), true );
                $item->add_meta_data( '_ccpatio_pillow_fabric_label', (string) $values['_ccpatio_pillow_fabric_label'], true );
        }
        unset( $cart_item_key, $order );
}

/**
 * Storefront Add-Ons v1.5.5: Product Picker, Tamper-Proof Cart Data,
 * Idempotent Price Calculation, and Cart/Checkout Display.
 */
add_action( 'woocommerce_before_add_to_cart_button', function(){ ccpatio_hub_try_action( 'ccpatio_hub_render_storefront_addons' ); }, 25 );
add_action( 'woocommerce_before_add_to_cart_button', function(){ ccpatio_hub_try_action( 'ccpatio_hub_conditional_dekton_storefront_ui' ); }, 26 );
add_action( 'woocommerce_before_add_to_cart_button', function(){ ccpatio_hub_try_action( 'ccpatio_hub_interactive_fabric_storefront_ui' ); }, 24 );
add_action( 'woocommerce_before_add_to_cart_button', function(){ ccpatio_hub_try_action( 'ccpatio_hub_coastal_frame_note_ui' ); }, 27 );
add_action( 'woocommerce_before_add_to_cart_button', function(){ ccpatio_hub_try_action( 'ccpatio_hub_v1820_starting_at_callout' ); }, 5 );
/**
 * v1.8.20: server-rendered "Starting at" callout for variable Buy Now PDPs (e.g. #27660), printed inside the
 * cart form so a bare $0.00 Product total never stands alone before a size is chosen. UX polish's
 * syncTotalsGuard() reuses this node (.cc-v1815-totals-callout), hiding it and restoring the WAPF totals
 * once a variation is found.
 */
function ccpatio_hub_v1820_starting_at_callout() {
        $product = function_exists( 'ccpatio_hub_current_pdp_product' ) ? ccpatio_hub_current_pdp_product() : null;
        if ( ! $product || ! method_exists( $product, 'is_type' ) || ! $product->is_type( 'variable' ) ) {
                return;
        }
        if ( 'ecommerce' !== ccpatio_hub_product_commerce_mode( $product ) ) {
                return;
        }
        $min = (float) $product->get_variation_price( 'min', true );
        if ( $min <= 0 ) {
                return;
        }
        $labels = array();
        foreach ( array_keys( (array) $product->get_variation_attributes() ) as $attr ) {
                $labels[] = wc_attribute_label( $attr, $product );
        }
        $joined = $labels ? implode( ' & ', $labels ) : 'your options';
        echo '<div class="cc-v1815-totals-callout is-visible cc-v1820-ssr" role="status" data-cc-v1820-min="' . esc_attr( $min ) . '">'
                . 'Starting at ' . wp_kses_post( wc_price( $min ) ) . ' — select ' . esc_html( $joined ) . ' above to calculate your exact total'
                . '</div>';
}
add_action( 'wp', function(){ ccpatio_hub_try_action( 'ccpatio_hub_suppress_legacy_addons_when_exclusive' ); }, 20 );
add_filter( 'woocommerce_product_addons_get_product_addons', function( $a=null, $b=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_filter_legacy_product_addons', $a, $b ); }, 100, 2 );
add_filter( 'woocommerce_product_addons_show_addons', function( $a=null, $b=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_maybe_hide_legacy_addons_ui', $a, $b ); }, 100, 2 );
add_filter( 'woocommerce_add_cart_item_data', function( $a=null, $b=null, $c=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_add_cart_item_addons', $a, $b, $c ); }, 20, 3 );
add_filter( 'woocommerce_add_cart_item_data', function( $a=null, $b=null, $c=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_add_cart_item_fabric', $a, $b, $c ); }, 21, 3 );
add_filter( 'woocommerce_add_cart_item_data', function( $a=null, $b=null, $c=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_strip_legacy_cart_addons_when_exclusive', $a, $b, $c ); }, 100, 3 );
// v1.8.6 (P0-3): priority-1 unwind strips prior Hub addon delta before WAPF (prio ~20);
// priority-9999 re-applies Hub delta after WAPF so multi-pass calculate_totals is idempotent.
add_action( 'woocommerce_before_calculate_totals', function( $a=null ){ ccpatio_hub_try_action( 'ccpatio_hub_unwind_hub_addon_delta', $a ); }, 1, 1 );
add_action( 'woocommerce_before_calculate_totals', function( $a=null ){ ccpatio_hub_try_action( 'ccpatio_hub_apply_addons_cart_pricing', $a ); }, 9999, 1 );
// v1.8.6 (P1-7): Store API / block cart-checkout recalculation parity (store_api_compat).
add_action( 'woocommerce_store_api_cart_errors', function( $a=null, $b=null ){ ccpatio_hub_try_action( 'ccpatio_hub_store_api_compat_noop', $a, $b ); }, 10, 2 );
add_filter( 'woocommerce_store_api_product_quantity_minimum', function( $a=null, $b=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_store_api_compat_passthrough', $a, $b ); }, 10, 2 );
add_action( 'woocommerce_store_api_calculate_totals', function( $a=null ){ ccpatio_hub_try_action( 'ccpatio_hub_unwind_hub_addon_delta', $a ); }, 1, 1 );
add_action( 'woocommerce_store_api_calculate_totals', function( $a=null ){ ccpatio_hub_try_action( 'ccpatio_hub_apply_addons_cart_pricing', $a ); }, 9999, 1 );
add_filter( 'woocommerce_get_item_data', function( $a=null, $b=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_display_cart_item_addons', $a, $b ); }, 20, 2 );
add_filter( 'woocommerce_get_item_data', function( $a=null, $b=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_display_cart_item_fabric', $a, $b ); }, 21, 2 );
add_filter( 'woocommerce_add_to_cart_validation', function( $a=null, $b=null, $c=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_validate_conditional_dekton', $a, $b, $c ); }, 25, 3 );
add_filter( 'woocommerce_add_to_cart_validation', function( $a=null, $b=null, $c=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_validate_interactive_fabric', $a, $b, $c ); }, 26, 3 );
add_filter( 'woocommerce_add_to_cart_validation', function( $a=null, $b=null, $c=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_validate_addon_choice', $a, $b, $c ); }, 27, 3 );
add_filter( 'woocommerce_add_to_cart_validation', function( $a=null, $b=null, $c=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_validate_pillow_fabric', $a, $b, $c ); }, 28, 3 );

/**
 * v1.7.3 (#5): Check whether the Dynamic Selected-Size Subheader is enabled
 * in CC Patio Hub Sync settings (default ON: '1').
 */
function ccpatio_hub_dynamic_size_subheader_enabled() {
        $opts = wp_parse_args( get_option( 'ccpatio_hub_sync_settings', array() ), ccpatio_hub_sync_defaults() );
        $raw  = isset( $opts['enable_dynamic_size_subheader'] ) ? (string) $opts['enable_dynamic_size_subheader'] : '1';
        $on   = ( '1' === $raw || 'yes' === $raw || 'true' === $raw );
        return (bool) apply_filters( 'ccpatio_enable_dynamic_size_subheader', $on );
}

/**
 * v1.7.3 (#5): Render a single idempotent subheader container directly beneath the
 * product title (woocommerce_single_product_summary priority 6, right after title at 5
 * and above price at 10). Shows _ccpatio_subheader_text by default or collapses cleanly
 * when blank, and updates live when the shopper picks a Select Size variation.
 */
add_action( 'woocommerce_single_product_summary', function(){ ccpatio_hub_try_action( 'ccpatio_hub_render_subheader_text' ); }, 6 );
function ccpatio_hub_render_subheader_text() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        $product_id = get_the_ID();
        if ( ! $product_id ) {
                return;
        }
        $raw  = get_post_meta( (int) $product_id, '_ccpatio_subheader_text', true );
        $text = is_string( $raw ) ? trim( $raw ) : '';
        if ( ! ccpatio_hub_dynamic_size_subheader_enabled() ) {
                if ( '' === $text ) {
                        return;
                }
                echo '<p class="ccpatio-product-subheader" style="margin:0.25rem 0 0.75rem;font-size:0.95em;opacity:0.85;">' . esc_html( $text ) . '</p>';
                return;
        }
        $style = '' === $text
                ? 'display:none;margin:0.25rem 0 0.75rem;font-size:0.95em;opacity:0.85;'
                : 'margin:0.25rem 0 0.75rem;font-size:0.95em;opacity:0.85;';
        echo '<div class="ccpatio-selected-size-subheader" data-ccpatio-subheader-host="1" data-default-subheader="' . esc_attr( $text ) . '" aria-live="polite" style="' . esc_attr( $style ) . '">' . esc_html( $text ) . '</div>';
}

/**
 * v1.7.3 (#5): Dynamic Selected-Size & Dimensions Subheader script.
 * Works on BOTH standard WooCommerce templates (reuses the priority-6 node) AND
 * Elementor Single Product templates (.elementor-widget-woocommerce-product-title h1 /
 * h1.product_title) with an idempotency guard so zero duplicate nodes ever render.
 * Listens to Woo found_variation, reset_data, AND <select name^="attribute_"> change.
 */
add_action( 'wp_footer', function(){ ccpatio_hub_try_action( 'ccpatio_hub_dynamic_size_subheader_script' ); }, 31 );
function ccpatio_hub_dynamic_size_subheader_script() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        if ( ! ccpatio_hub_dynamic_size_subheader_enabled() ) {
                return;
        }
        $product_id = get_the_ID();
        if ( ! $product_id ) {
                return;
        }
        $raw          = get_post_meta( (int) $product_id, '_ccpatio_subheader_text', true );
        $default_text = is_string( $raw ) ? trim( $raw ) : '';
        $default_json = wp_json_encode( $default_text );
        if ( ! is_string( $default_json ) ) {
                $default_json = '""';
        }
        echo "<script id=\\"ccpatio-hub-dynamic-size-subheader\\">\n";
        echo "(function () {\n";
        echo "  var defaultSubheader = " . $default_json . ";\n";
        echo "  function ensureSubheaderHost() {\n";
        echo "    var existing = document.querySelector('.ccpatio-selected-size-subheader[data-ccpatio-subheader-host=\\"1\\"]');\n";
        echo "    if (existing) { return existing; }\n";
        echo "    var titleEl = document.querySelector('.elementor-widget-woocommerce-product-title h1, h1.product_title');\n";
        echo "    if (!titleEl || !titleEl.parentNode) { return null; }\n";
        echo "    var el = document.createElement('div');\n";
        echo "    el.className = 'ccpatio-selected-size-subheader';\n";
        echo "    el.setAttribute('data-ccpatio-subheader-host', '1');\n";
        echo "    el.setAttribute('data-default-subheader', defaultSubheader);\n";
        echo "    el.setAttribute('aria-live', 'polite');\n";
        echo "    el.style.margin = '0.25rem 0 0.75rem';\n";
        echo "    el.style.fontSize = '0.95em';\n";
        echo "    el.style.opacity = '0.85';\n";
        echo "    if (titleEl.nextSibling) {\n";
        echo "      titleEl.parentNode.insertBefore(el, titleEl.nextSibling);\n";
        echo "    } else {\n";
        echo "      titleEl.parentNode.appendChild(el);\n";
        echo "    }\n";
        echo "    return el;\n";
        echo "  }\n";
        echo "  function renderSubheader(text) {\n";
        echo "    var host = ensureSubheaderHost();\n";
        echo "    if (!host) { return; }\n";
        echo "    var clean = String(text || '').trim();\n";
        echo "    if (!clean) {\n";
        echo "      host.textContent = '';\n";
        echo "      host.style.display = 'none';\n";
        echo "    } else {\n";
        echo "      host.textContent = clean;\n";
        echo "      host.style.display = '';\n";
        echo "    }\n";
        echo "  }\n";
        echo "  function parsePosNum(v) {\n";
        echo "    var n = parseFloat(String(v == null ? '' : v).replace(/[^0-9.]/g, ''));\n";
        echo "    return (isFinite(n) && n > 0) ? n : null;\n";
        echo "  }\n";
        echo "  function fmtDim(n) {\n";
        echo "    return (Math.round(n * 100) % 100 === 0) ? String(Math.round(n)) : String(Number(n.toFixed(1)));\n";
        echo "  }\n";
        echo "  function formatVariationDims(variation) {\n";
        echo "    if (!variation || !variation.dimensions) { return ''; }\n";
        echo "    var l = parsePosNum(variation.dimensions.length);\n";
        echo "    var w = parsePosNum(variation.dimensions.width);\n";
        echo "    var h = parsePosNum(variation.dimensions.height);\n";
        echo "    if (l && w && h) { return fmtDim(l) + '\\" W \\u00D7 ' + fmtDim(w) + '\\" D \\u00D7 ' + fmtDim(h) + '\\" H'; }\n";
        echo "    if (l && w) { return fmtDim(l) + '\\" W \\u00D7 ' + fmtDim(w) + '\\" D'; }\n";
        echo "    return '';\n";
        echo "  }\n";
        echo "  function readSelectedSizeLabel() {\n";
        echo "    var selects = document.querySelectorAll('form.variations_form select[name^=\\"attribute_\\"]');\n";
        echo "    var chosen = '';\n";
        echo "    for (var i = 0; i < selects.length; i++) {\n";
        echo "      var s = selects[i];\n";
        echo "      if (!s || !s.value) { continue; }\n";
        echo "      var opt = s.options && s.selectedIndex >= 0 ? s.options[s.selectedIndex] : null;\n";
        echo "      var label = (opt && opt.textContent ? opt.textContent : s.value).trim();\n";
        echo "      if (/size|dim/i.test(s.name || '')) { return label; }\n";
        echo "      if (!chosen) { chosen = label; }\n";
        echo "    }\n";
        echo "    return chosen;\n";
        echo "  }\n";
        echo "  function applyDefault() {\n";
        echo "    renderSubheader(defaultSubheader);\n";
        echo "  }\n";
        echo "  function init() {\n";
        echo "    applyDefault();\n";
        echo "    var selects = document.querySelectorAll('form.variations_form select[name^=\\"attribute_\\"]');\n";
        echo "    for (var i = 0; i < selects.length; i++) {\n";
        echo "      selects[i].addEventListener('change', function () {\n";
        echo "        var label = readSelectedSizeLabel();\n";
        echo "        if (label) { renderSubheader(label); } else { applyDefault(); }\n";
        echo "      });\n";
        echo "    }\n";
        echo "    if (window.jQuery) {\n";
        echo "      jQuery(document.body).on('found_variation', 'form.variations_form', function (_ev, variation) {\n";
        echo "        var dimText = formatVariationDims(variation);\n";
        echo "        var fallbackLabel = readSelectedSizeLabel();\n";
        echo "        renderSubheader(dimText || fallbackLabel || defaultSubheader);\n";
        echo "      });\n";
        echo "      jQuery(document.body).on('reset_data', 'form.variations_form', function () {\n";
        echo "        applyDefault();\n";
        echo "      });\n";
        echo "    }\n";
        echo "  }\n";
        echo "  if (document.readyState === 'loading') {\n";
        echo "    document.addEventListener('DOMContentLoaded', init);\n";
        echo "  } else {\n";
        echo "    init();\n";
        echo "  }\n";
        echo "})();\n";
        echo "</script>\n";
}

/**
 * Apply Hub product subtitle / size line to Elementor's under-title slot
 * (.product-item__price .price__changing-text), which normally shows the
 * selected size + " at" or the default "Starting at".
 */
add_action( 'wp_footer', function(){ ccpatio_hub_try_action( 'ccpatio_hub_subheader_price_line_script' ); }, 30 );
function ccpatio_hub_subheader_price_line_script() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        $product_id = get_the_ID();
        if ( ! $product_id ) {
                return;
        }
        $text = get_post_meta( (int) $product_id, '_ccpatio_subheader_text', true );
        if ( ! is_string( $text ) ) {
                return;
        }
        $text = trim( $text );
        if ( '' === $text ) {
                return;
        }
        // Match PrimeView's under-title pattern: "{size label} at" + price.
        $line = preg_match( '/\\b\\s*at\\s*$/i', $text ) ? $text : ( $text . ' at' );
        $json = wp_json_encode( $line );
        if ( ! is_string( $json ) || '' === $json ) {
                return;
        }
        echo '<script id="ccpatio-hub-subheader-price-line">' . "\\n";
        echo "(function () {\\n";
        echo "  var hubSubtitleLine = " . $json . ";\\n";
        echo "  function applyHubSubtitle() {\\n";
        echo "    var nodes = document.querySelectorAll('.product-item__price .price__changing-text');\\n";
        echo "    if (!nodes.length) { return; }\\n";
        echo "    for (var i = 0; i < nodes.length; i++) { nodes[i].textContent = hubSubtitleLine; }\\n";
        echo "  }\\n";
        echo "  if (document.readyState === 'loading') {\\n";
        echo "    document.addEventListener('DOMContentLoaded', applyHubSubtitle);\\n";
        echo "  } else {\\n";
        echo "    applyHubSubtitle();\\n";
        echo "  }\\n";
        echo "  if (window.jQuery) {\\n";
        echo "    jQuery(document.body).on('found_variation reset_data woocommerce_variation_has_changed', 'form.variations_form', function () { setTimeout(applyHubSubtitle, 0); });\\n";
        echo "    jQuery(document).on('change', '[name=\\"attribute_pa_size\\"]', function () { setTimeout(applyHubSubtitle, 0); });\\n";
        echo "  }\\n";
        echo "})();\\n";
        echo "</script>\\n";
}

/**
 * v1.7.3 (P0-4): Fallback SEO <title> from Hub _ccpatio_seo_title / _yoast_wpseo_title
 * when neither Yoast SEO nor RankMath has already overridden the document title.
 */
add_filter( 'pre_get_document_title', function( $a=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_fallback_seo_title', $a ); }, 20 );
function ccpatio_hub_fallback_seo_title( $title ) {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return $title;
        }
        if ( defined( 'WPSEO_VERSION' ) || defined( 'RANK_MATH_VERSION' ) ) {
                return $title;
        }
        if ( is_string( $title ) && '' !== trim( $title ) ) {
                return $title;
        }
        $product_id = get_the_ID();
        if ( ! $product_id ) {
                return $title;
        }
        $hub_title = get_post_meta( (int) $product_id, '_ccpatio_seo_title', true );
        if ( ! is_string( $hub_title ) || '' === trim( $hub_title ) ) {
                $hub_title = get_post_meta( (int) $product_id, '_yoast_wpseo_title', true );
        }
        $clean = is_string( $hub_title ) ? trim( wp_strip_all_tags( $hub_title ) ) : '';
        return '' !== $clean ? $clean : $title;
}

/**
 * v1.7.3 (P0-4): Fallback <meta name="description"> from Hub _ccpatio_seo_description /
 * _yoast_wpseo_metadesc on single product pages when Yoast/RankMath is not active.
 */
add_action( 'wp_head', function(){ ccpatio_hub_try_action( 'ccpatio_hub_fallback_seo_meta_description' ); }, 5 );
function ccpatio_hub_fallback_seo_meta_description() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        if ( defined( 'WPSEO_VERSION' ) || defined( 'RANK_MATH_VERSION' ) ) {
                return;
        }
        $product_id = get_the_ID();
        if ( ! $product_id ) {
                return;
        }
        $hub_desc = get_post_meta( (int) $product_id, '_ccpatio_seo_description', true );
        if ( ! is_string( $hub_desc ) || '' === trim( $hub_desc ) ) {
                $hub_desc = get_post_meta( (int) $product_id, '_yoast_wpseo_metadesc', true );
        }
        $clean = is_string( $hub_desc ) ? trim( wp_strip_all_tags( $hub_desc ) ) : '';
        if ( '' === $clean ) {
                return;
        }
        echo '<meta name="description" content="' . esc_attr( $clean ) . '" />' . "\n";
}

/**
 * v1.8.18: third-party catalog rows (3P-* / FIN-TJM-*) keep their manufacturer copy verbatim.
 */
function ccpatio_hub_v1818_is_third_party_sku( $sku ) {
        $s = strtoupper( trim( (string) $sku ) );
        return 0 === strpos( $s, '3P-' ) || 0 === strpos( $s, 'FIN-TJM-' );
}

function ccpatio_hub_v1818_product_sku( $product_id ) {
        $product_id = (int) $product_id;
        if ( $product_id <= 0 ) {
                return '';
        }
        return strtoupper( trim( (string) get_post_meta( $product_id, '_sku', true ) ) );
}

function ccpatio_hub_v1818_current_product_id() {
        $pid = function_exists( 'get_queried_object_id' ) ? (int) get_queried_object_id() : 0;
        if ( $pid <= 0 && function_exists( 'get_the_ID' ) ) {
                $pid = (int) get_the_ID();
        }
        return $pid;
}

/**
 * v1.8.18: CC Patio FIN-* products without Hub _ccpatio_warranty still show the house warranty.
 */
function ccpatio_hub_v1818_warranty_fallback( $sku ) {
        $s = strtoupper( trim( (string) $sku ) );
        if ( 0 !== strpos( $s, 'FIN-' ) || ccpatio_hub_v1818_is_third_party_sku( $s ) ) {
                return '';
        }
        return '5-Year Structural Powder-Coated Aluminum Frame Warranty & 5-Year Sunbrella® Cushion / 25-Year Dekton® Surface Limited Warranty.';
}

/**
 * v1.8.18: plain-text Product Details for PDPs whose Elementor panel renders empty.
 * Short description first, then the Hub materials summary minus its care steps
 * (care already has its own accordion item).
 */
function ccpatio_hub_v1818_product_details_fallback( $product_id, $materials ) {
        $post = function_exists( 'get_post' ) ? get_post( (int) $product_id ) : null;
        $excerpt = ( $post && isset( $post->post_excerpt ) ) ? trim( preg_replace( '/\\s+/', ' ', wp_strip_all_tags( (string) $post->post_excerpt ) ) ) : '';
        if ( '' !== $excerpt ) {
                return $excerpt;
        }
        $plain = trim( preg_replace( '/\\s+/', ' ', wp_strip_all_tags( (string) $materials ) ) );
        if ( '' === $plain ) {
                return '';
        }
        $keep = array();
        foreach ( preg_split( '/(?<=[.!?])\\s+/', $plain ) as $sentence ) {
                $sentence = trim( (string) $sentence );
                if ( '' === $sentence || preg_match( '/^(?:rinse|clean|wipe|wash|store|cover|avoid|apply|dry|hose)\\b/i', $sentence ) ) {
                        continue;
                }
                $keep[] = $sentence;
        }
        return empty( $keep ) ? $plain : implode( ' ', $keep );
}

/**
 * v1.8.18 stale-copy rewrite for one run of text (no markup):
 *  - "American steel or aluminum" / "steel or aluminum" / "aluminum or steel" -> marine-grade powder-coated aluminum
 *  - sentences naming 15 / fifteen miles of the coast or ocean are dropped
 *  - non-Dekton 10-year / ten-year warranty -> 5-Year (25-Year Dekton untouched)
 */
function ccpatio_hub_v1818_rewrite_stale_text( $text ) {
        $t = (string) $text;
        if ( '' === trim( $t ) || ! preg_match( '/steel|(?:10|ten)[\\s-]*(?:year|yr)|(?:15|fifteen)\\s+miles?/i', $t ) ) {
                return $t;
        }
        $t = preg_replace( '/\\bsteel\\s*\\|\\s*aluminum\\b/i', 'Marine-Grade Powder-Coated Aluminum', $t );
        $count = 0;
        $t = preg_replace_callback(
                '/\\b(?:american\\s+)?(?:steel\\s*(?:or|\\/)\\s*aluminum|aluminum\\s*(?:or|\\/)\\s*steel)\\b/i',
                function( $m ) use ( $t ) {
                        // Capitalize only at a sentence start ("American" is always capitalized mid-sentence).
                        $before = rtrim( substr( $t, 0, (int) $m[0][1] ) );
                        return ( '' === $before || preg_match( '/[.!?:]$/', $before ) ) ? 'Marine-grade powder-coated aluminum' : 'marine-grade powder-coated aluminum';
                },
                $t,
                -1,
                $count,
                PREG_OFFSET_CAPTURE
        );
        if ( ! preg_match( '/(?:15|fifteen)\\s+miles?|(?:10|ten)[\\s-]*(?:year|yr)/i', $t ) ) {
                return $t;
        }
        $parts = preg_split( '/([.!?]+)/', $t, -1, PREG_SPLIT_DELIM_CAPTURE );
        if ( ! is_array( $parts ) ) {
                return $t;
        }
        $out = '';
        for ( $i = 0, $n = count( $parts ); $i < $n; $i += 2 ) {
                $sentence = $parts[ $i ] . ( isset( $parts[ $i + 1 ] ) ? $parts[ $i + 1 ] : '' );
                if ( preg_match( '/\\b(?:15|fifteen)\\s+miles?\\s+(?:of|from)\\s+the\\s+(?:coast|ocean|shore|shoreline|beach)\\b/i', $sentence ) ) {
                        continue;
                }
                if ( preg_match( '/\\b(?:10|ten)[\\s-]*(?:year|yr)s?\\b/i', $sentence ) && preg_match( '/warrant/i', $sentence ) && ! preg_match( '/dekton/i', $sentence ) ) {
                        $sentence = preg_replace( '/\\b(?:10|ten)[\\s-]*(?:year|yr)s?\\b/i', '5-Year', $sentence );
                }
                $out .= $sentence;
        }
        return $out;
}

/**
 * v1.8.18 server-side stale-copy filter. Rewrites only text between tags — never attributes,
 * <script> / <style> bodies or comments — so WAPF / Elementor JSON stays byte-identical.
 * An element emptied by a dropped sentence is hidden (data-ccpatio-stale-stripped).
 * Fails open: any PCRE failure returns the original markup.
 */
function ccpatio_hub_v1818_filter_stale_html( $html ) {
        if ( ! is_string( $html ) || '' === $html || ! preg_match( '/steel|(?:10|ten)[\\s-]*(?:year|yr)|(?:15|fifteen)\\s+miles?/i', $html ) ) {
                return $html;
        }
        $tokens = preg_split( '/(<script\\b[^>]*>.*?<\\/script>|<style\\b[^>]*>.*?<\\/style>|<!--.*?-->|<[^>]+>)/is', $html, -1, PREG_SPLIT_DELIM_CAPTURE );
        if ( ! is_array( $tokens ) ) {
                return $html;
        }
        $out = '';
        foreach ( $tokens as $i => $tok ) {
                if ( 1 === ( $i % 2 ) || '' === $tok ) {
                        $out .= $tok;
                        continue;
                }
                $new = ccpatio_hub_v1818_rewrite_stale_text( $tok );
                if ( $new !== $tok && '' !== trim( $tok ) && '' === trim( $new ) ) {
                        $new = '<!--ccpatio-stale-stripped-->';
                }
                $out .= $new;
        }
        $hidden = preg_replace(
                '/<(p|h[1-6]|div|span|li|strong|em|small)((?:\\s[^>]*)?)>\\s*<!--ccpatio-stale-stripped-->\\s*<\\/\\1>/i',
                '<$1$2 hidden data-ccpatio-stale-stripped="1"></$1>',
                $out
        );
        return is_string( $hidden ) ? $hidden : $out;
}

function ccpatio_hub_v1818_stale_copy_content_filter( $content ) {
        if ( ! is_string( $content ) || '' === $content || ! function_exists( 'is_product' ) || ! is_product() ) {
                return $content;
        }
        if ( ccpatio_hub_v1818_is_third_party_sku( ccpatio_hub_v1818_product_sku( ccpatio_hub_v1818_current_product_id() ) ) ) {
                return $content;
        }
        return ccpatio_hub_v1818_filter_stale_html( $content );
}
add_filter( 'elementor/frontend/the_content', function( $a=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_v1818_stale_copy_content_filter', $a ); }, 20 );
add_filter( 'the_content', function( $a=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_v1818_stale_copy_content_filter', $a ); }, 20 );

/**
 * v1.8.18: Hub copy already carries <p> markup — wpautop + wp_kses_post exactly once
 * (esc_html first rendered literal <p> tags), then the stale-copy filter for CC Patio products.
 */
function ccpatio_hub_v1818_rich_text( $raw, $product_id = 0 ) {
        $raw = trim( (string) $raw );
        if ( '' === $raw ) {
                return '';
        }
        $html = wp_kses_post( wpautop( $raw ) );
        if ( ! ccpatio_hub_v1818_is_third_party_sku( ccpatio_hub_v1818_product_sku( $product_id ) ) ) {
                $html = ccpatio_hub_v1818_filter_stale_html( $html );
        }
        return $html;
}

/**
 * v1.8.18 content-addressed Hub fabric assets (Supabase product-images, sha8 = first 8 hex of each file's SHA-256).
 * A new object path per byte change: the CDN can never serve a stale texture under a fresh URL.
 */
function ccpatio_hub_v1818_fab_asset_map() {
        static $map = null;
        if ( null === $map ) {
                $decoded = json_decode( '${V1818_FAB_ASSETS_JSON}', true );
                $map = is_array( $decoded ) ? $decoded : array();
        }
        return $map;
}

function ccpatio_hub_v1818_fab_texture_url( $sku ) {
        $map = ccpatio_hub_v1818_fab_asset_map();
        $key = strtoupper( trim( (string) $sku ) );
        return isset( $map[ $key ] ) ? $map[ $key ]['texture'] : '';
}

function ccpatio_hub_v1818_fab_thumb_url( $sku ) {
        $map = ccpatio_hub_v1818_fab_asset_map();
        $key = strtoupper( trim( (string) $sku ) );
        return isset( $map[ $key ] ) ? $map[ $key ]['thumb'] : '';
}

/**
 * v1.7.3 (P0-4): Expose Hub Materials & Care (_ccpatio_materials_care) and
 * Warranty (_ccpatio_warranty) cleanly inside WooCommerce product tabs when present.
 */
add_filter( 'woocommerce_product_tabs', function( $a=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_register_materials_warranty_tab', $a ); }, 25 );
function ccpatio_hub_register_materials_warranty_tab( $tabs ) {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return $tabs;
        }
        $product_id = get_the_ID();
        if ( ! $product_id ) {
                return $tabs;
        }
        $materials = trim( (string) get_post_meta( (int) $product_id, '_ccpatio_materials_care', true ) );
        $warranty  = trim( (string) get_post_meta( (int) $product_id, '_ccpatio_warranty', true ) );
        if ( '' === $warranty ) {
                $warranty = ccpatio_hub_v1818_warranty_fallback( ccpatio_hub_v1818_product_sku( (int) $product_id ) );
        }
        if ( '' === $materials && '' === $warranty ) {
                return $tabs;
        }
        if ( ! isset( $tabs['ccpatio_materials_warranty'] ) ) {
                $tabs['ccpatio_materials_warranty'] = array(
                        'title'    => __( 'Materials, Care & Warranty', 'ccpatio-hub-shipping' ),
                        'priority' => 25,
                        'callback' => 'ccpatio_hub_render_materials_warranty_tab',
                );
        }
        return $tabs;
}

function ccpatio_hub_render_materials_warranty_tab() {
        $product_id = get_the_ID();
        if ( ! $product_id ) {
                return;
        }
        $materials = trim( (string) get_post_meta( (int) $product_id, '_ccpatio_materials_care', true ) );
        $warranty  = trim( (string) get_post_meta( (int) $product_id, '_ccpatio_warranty', true ) );
        if ( '' === $warranty ) {
                $warranty = ccpatio_hub_v1818_warranty_fallback( ccpatio_hub_v1818_product_sku( (int) $product_id ) );
        }
        echo '<div class="ccpatio-materials-warranty-details">';
        if ( '' !== $materials ) {
                echo '<h3>' . esc_html__( 'Materials & Care', 'ccpatio-hub-shipping' ) . '</h3>';
                echo ccpatio_hub_v1818_rich_text( $materials, (int) $product_id ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped
        }
        if ( '' !== $warranty ) {
                echo '<h3>' . esc_html__( 'Warranty', 'ccpatio-hub-shipping' ) . '</h3>';
                echo ccpatio_hub_v1818_rich_text( $warranty, (int) $product_id ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped
        }
        echo '</div>';
}

/**
 * v1.7.4 (NEW P1-1): Guarantee Rank Math SEO meta persistence whenever Hub pushes
 * _ccpatio_seo_title / _ccpatio_seo_description via Woo REST v3 (even if Rank Math
 * blocks unregistered REST meta keys).
 */
add_action( 'woocommerce_rest_insert_product_object', 'ccpatio_hub_sync_rank_math_meta_on_rest_insert', 20, 3 );
function ccpatio_hub_sync_rank_math_meta_on_rest_insert( $product, $request, $creating ) {
        if ( ! is_object( $product ) || ! method_exists( $product, 'get_id' ) ) {
                return;
        }
        $product_id = (int) $product->get_id();
        if ( $product_id <= 0 ) {
                return;
        }
        $seo_title = '';
        $seo_desc  = '';
        if ( is_object( $request ) && method_exists( $request, 'get_param' ) ) {
                $meta_data = $request->get_param( 'meta_data' );
                if ( is_array( $meta_data ) ) {
                        foreach ( $meta_data as $entry ) {
                                if ( ! is_array( $entry ) || ! isset( $entry['key'] ) ) {
                                        continue;
                                }
                                $k = (string) $entry['key'];
                                $v = isset( $entry['value'] ) && is_scalar( $entry['value'] ) ? trim( (string) $entry['value'] ) : '';
                                if ( '' === $v ) {
                                        continue;
                                }
                                if ( '_ccpatio_seo_title' === $k || ( 'rank_math_title' === $k && '' === $seo_title ) ) {
                                        $seo_title = $v;
                                }
                                if ( '_ccpatio_seo_description' === $k || ( 'rank_math_description' === $k && '' === $seo_desc ) ) {
                                        $seo_desc = $v;
                                }
                        }
                }
        }
        if ( '' === $seo_title ) {
                $seo_title = trim( (string) get_post_meta( $product_id, '_ccpatio_seo_title', true ) );
        }
        if ( '' === $seo_desc ) {
                $seo_desc = trim( (string) get_post_meta( $product_id, '_ccpatio_seo_description', true ) );
        }
        if ( '' !== $seo_title ) {
                $clean_title = sanitize_text_field( wp_strip_all_tags( $seo_title ) );
                update_post_meta( $product_id, 'rank_math_title', $clean_title );
                update_post_meta( $product_id, '_ccpatio_seo_title', $clean_title );
        }
        if ( '' !== $seo_desc ) {
                $clean_desc = sanitize_textarea_field( wp_strip_all_tags( $seo_desc ) );
                update_post_meta( $product_id, 'rank_math_description', $clean_desc );
                update_post_meta( $product_id, '_ccpatio_seo_description', $clean_desc );
        }
}

/**
 * v1.7.4 (NEW P1-1): Server-rendered fallback container on woocommerce_after_single_product_summary.
 * Hidden by default and revealed ONLY when neither .woocommerce-tabs nor Elementor <details> accordions exist.
 */
add_action( 'woocommerce_after_single_product_summary', function(){ ccpatio_hub_try_action( 'ccpatio_hub_materials_warranty_after_summary_fallback' ); }, 12 );
function ccpatio_hub_materials_warranty_after_summary_fallback() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        $product_id = get_the_ID();
        if ( ! $product_id ) {
                return;
        }
        $materials = trim( (string) get_post_meta( (int) $product_id, '_ccpatio_materials_care', true ) );
        $warranty  = trim( (string) get_post_meta( (int) $product_id, '_ccpatio_warranty', true ) );
        if ( '' === $warranty ) {
                $warranty = ccpatio_hub_v1818_warranty_fallback( ccpatio_hub_v1818_product_sku( (int) $product_id ) );
        }
        if ( '' === $materials && '' === $warranty ) {
                return;
        }
        echo '<div class="ccpatio-hub-materials-warranty-fallback" data-ccpatio-after-summary-fallback="1" hidden="hidden">';
        if ( '' !== $materials ) {
                echo '<div class="ccpatio-hub-materials-care-section"><h3>' . esc_html__( 'Materials & Care', 'ccpatio-hub-shipping' ) . '</h3>' . ccpatio_hub_v1818_rich_text( $materials, (int) $product_id ) . '</div>'; // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped
        }
        if ( '' !== $warranty ) {
                echo '<div class="ccpatio-hub-warranty-section"><h3>' . esc_html__( 'Warranty', 'ccpatio-hub-shipping' ) . '</h3>' . ccpatio_hub_v1818_rich_text( $warranty, (int) $product_id ) . '</div>'; // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped
        }
        echo '</div>';
}

/**
 * v1.7.4 (NEW P1-1) / v1.8.18: Elementor nested-accordion bridge on single product pages.
 * Never hides Elementor's own content containers (a hidden .e-con made Elementor measure 0px and
 * abandon the open). Care and Product Details are only filled when their native panel is empty.
 * Warranty is a clone of a real item — <details> + <summary> + its .e-con region — with a fresh
 * id / aria-controls / aria-labelledby, so Elementor's toggle always finds an offsetHeight.
 * Falls back to the after-summary container when the template has no <details> at all.
 */
add_action( 'wp_footer', function(){ ccpatio_hub_try_action( 'ccpatio_hub_elementor_details_materials_warranty_bridge' ); }, 35 );
function ccpatio_hub_elementor_details_materials_warranty_bridge() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        $product_id = (int) get_the_ID();
        if ( ! $product_id ) {
                return;
        }
        $materials = trim( (string) get_post_meta( $product_id, '_ccpatio_materials_care', true ) );
        $warranty  = trim( (string) get_post_meta( $product_id, '_ccpatio_warranty', true ) );
        if ( '' === $warranty ) {
                $warranty = ccpatio_hub_v1818_warranty_fallback( ccpatio_hub_v1818_product_sku( $product_id ) );
        }
        $details = ccpatio_hub_v1818_product_details_fallback( $product_id, $materials );
        if ( '' === $materials && '' === $warranty && '' === $details ) {
                return;
        }
        $payload = wp_json_encode(
                array(
                        'materialsHtml' => ccpatio_hub_v1818_rich_text( $materials, $product_id ),
                        'warrantyHtml'  => ccpatio_hub_v1818_rich_text( $warranty, $product_id ),
                        'detailsHtml'   => '' !== $details ? ccpatio_hub_v1818_rich_text( esc_html( $details ), $product_id ) : '',
                        'warrantyTitle' => __( 'Warranty', 'ccpatio-hub-shipping' ),
                )
        );
        if ( ! is_string( $payload ) || '' === $payload ) {
                return;
        }
        echo '<script id="ccpatio-hub-materials-warranty-bridge">(function(){'
                . 'var data=' . $payload . ';'
                . 'function txt(el){return String(el&&el.textContent||"").replace(/\\s+/g," ").trim();}'
                . 'function regionOf(item){var kids=item?item.children:[];for(var i=0;i<kids.length;i++){var k=kids[i];if(k.tagName==="SUMMARY")continue;if(k.getAttribute("role")==="region"||(k.classList&&k.classList.contains("e-con")))return k;}return null;}'
                . 'function innerOf(region){var kids=region.children;for(var i=0;i<kids.length;i++){if(kids[i].classList&&kids[i].classList.contains("e-con-inner"))return kids[i];}return region;}'
                . 'function headerOf(item){var s=item.querySelector("summary");return s?txt(s).toLowerCase():"";}'
                . 'function textWidgetTemplate(items){for(var i=0;i<items.length;i++){var r=regionOf(items[i]);var w=r?r.querySelector(".elementor-widget-text-editor"):null;if(w)return w;}return null;}'
                . 'function textBlock(tpl,html,marker){var block;if(tpl){block=tpl.cloneNode(false);block.removeAttribute("data-id");var holder=tpl.querySelector(".elementor-widget-container");if(holder){var inner=holder.cloneNode(false);inner.innerHTML=html;block.appendChild(inner);}else{block.innerHTML=html;}}else{block=document.createElement("div");block.className="elementor-widget elementor-widget-text-editor";block.innerHTML=html;}block.classList.add(marker);block.setAttribute("data-ccpatio-hub-block","1");return block;}'
                . 'function fillIfEmpty(item,html,marker,tpl){var region=regionOf(item);if(!region||!html||txt(region)!=="")return false;var inner=innerOf(region);if(inner.querySelector("."+marker))return false;inner.appendChild(textBlock(tpl,html,marker));region.setAttribute("data-ccpatio-hub-filled",marker);return true;}'
                . 'function buildWarranty(templateDetails,tpl,index){var acc=templateDetails.cloneNode(true);var id="e-n-accordion-item-ccpw"+String(Date.now()).slice(-6)+String(Math.floor(Math.random()*1000));acc.open=false;acc.removeAttribute("open");acc.removeAttribute("style");acc.removeAttribute("data-ccpatio-hub-care-native");acc.id=id;acc.classList.add("ccpatio-hub-materials-warranty-accordion");acc.classList.add("ccpatio-hub-warranty-accordion");acc.setAttribute("data-ccpatio-hub-accordion","1");var sum=acc.querySelector("summary");if(sum){sum.removeAttribute("id");sum.removeAttribute("style");sum.setAttribute("aria-controls",id);sum.setAttribute("aria-expanded","false");sum.setAttribute("tabindex","-1");sum.setAttribute("data-accordion-index",String(index));var titleNode=sum.querySelector(".e-n-accordion-item-title-text")||sum.querySelector(".e-n-accordion-item-title-header")||sum.querySelector("h1,h2,h3,h4,h5,h6");if(titleNode){titleNode.textContent=data.warrantyTitle;}else{var icon=sum.querySelector(".e-n-accordion-item-title-icon");sum.textContent="";var span=document.createElement("span");span.className="e-n-accordion-item-title-text";span.textContent=data.warrantyTitle;sum.appendChild(span);if(icon)sum.appendChild(icon);}}var region=regionOf(acc);if(!region){region=document.createElement("div");region.className="e-con e-child";acc.appendChild(region);}region.setAttribute("role","region");region.setAttribute("aria-labelledby",id);region.removeAttribute("data-id");region.removeAttribute("style");region.removeAttribute("data-ccpatio-hub-filled");Array.prototype.slice.call(region.querySelectorAll("[data-id]")).forEach(function(n){n.removeAttribute("data-id");});var inner=innerOf(region);while(inner.firstChild)inner.removeChild(inner.firstChild);inner.appendChild(textBlock(tpl,data.warrantyHtml,"ccpatio-hub-warranty-content"));return acc;}'
                . 'function mount(){if(document.querySelector(".ccpatio-hub-warranty-accordion")||document.querySelector(".woocommerce-tabs"))return;var root=document.querySelector(".elementor-location-single, main, .product")||document.body;var items=Array.prototype.slice.call(root.querySelectorAll("details")).filter(function(el){return !el.closest("header, footer, nav")&&!!el.querySelector("summary");});if(!items.length){var fb=document.querySelector("[data-ccpatio-after-summary-fallback=\\"1\\"]");if(fb)fb.removeAttribute("hidden");return;}var detailsEl=null,careEl=null,warrantyEl=null;items.forEach(function(it){var h=headerOf(it);if(!detailsEl&&h.indexOf("product details")!==-1)detailsEl=it;else if(!careEl&&h.indexOf("care")!==-1)careEl=it;else if(!warrantyEl&&h.indexOf("warrant")!==-1)warrantyEl=it;});var tpl=textWidgetTemplate(items);if(detailsEl&&data.detailsHtml)fillIfEmpty(detailsEl,data.detailsHtml,"ccpatio-hub-details-content",tpl);if(careEl){var careFilled=data.materialsHtml?fillIfEmpty(careEl,data.materialsHtml,"ccpatio-hub-care-content",tpl):false;if(!careFilled)careEl.setAttribute("data-ccpatio-hub-care-native","1");}if(warrantyEl||!data.warrantyHtml)return;var templateDetails=careEl||items[items.length-1];var acc=buildWarranty(templateDetails,tpl,items.length+1);templateDetails.parentNode.insertBefore(acc,templateDetails.nextSibling);}'
                . 'if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",mount);}else{mount();}'
                . '})();</script>' . "\\n";
}

/**
 * Arm count from Hub / factory SKU grammar (aligned with storefront-addons.ts):
 *   ARMLESS / NOARM / -ARM- / token A → 0
 *   LS / RS / LAF / RAF → 1
 *   else → 2
 */
function ccpatio_hub_arm_count_for_addon( $sku ) {
        $n = strtoupper( preg_replace( '/[^A-Z0-9]+/', '-', (string) $sku ) );
        $n = trim( $n, '-' );
        if ( '' === $n ) {
                return 0;
        }
        // Ottomans / pillows never carry arms (Ironwood / per_arm must stay $0).
        if ( preg_match( '/-OTT(?:-|$)/', $n ) || preg_match( '/^FIN-(CAB|SQB|LMB)-/', $n ) ) {
                return 0;
        }
        // Taylor armless dining chair sibling (19×23) vs with-arms (24×23).
        if ( 'FIN-TAY-DIN-CHA-19X23' === $n || preg_match( '/-DIN-CHA-19X23$/', $n ) ) {
                return 0;
        }
        if ( false !== strpos( $n, 'ARMLESS' ) || false !== strpos( $n, 'NOARM' ) || false !== strpos( $n, '-ARM-' ) ) {
                return 0;
        }
        $tokens = array_values( array_filter( explode( '-', $n ) ) );
        $role   = array( 'FRAME' => true, 'BASE' => true, 'TOP' => true, 'CUSH' => true, 'CUSHION' => true, 'FABRIC' => true, 'POWDER' => true );
        $meaningful = array();
        foreach ( $tokens as $t ) {
                if ( ! isset( $role[ $t ] ) ) {
                        $meaningful[] = $t;
                }
        }
        if ( in_array( 'A', $meaningful, true ) || in_array( 'NOARM', $meaningful, true ) ) {
                return 0;
        }
        foreach ( $meaningful as $t ) {
                if ( 'LS' === $t || 'RS' === $t || 'LAF' === $t || 'RAF' === $t ) {
                        return 1;
                }
        }
        return 2;
}

function ccpatio_hub_product_addons_exclusive( $product_id ) {
        $raw = get_post_meta( (int) $product_id, '_ccpatio_addons_exclusive', true );
        if ( true === $raw || 1 === $raw || '1' === (string) $raw || 'true' === strtolower( (string) $raw ) || 'yes' === strtolower( (string) $raw ) ) {
                return true;
        }
        // Default exclusive when Hub catalog JSON is present but exclusive meta was never stamped.
        if ( '' === (string) $raw || null === $raw || false === $raw ) {
                $catalog = ccpatio_hub_read_product_addons( $product_id );
                return ! empty( $catalog );
        }
        return false;
}

function ccpatio_hub_suppress_legacy_addons_when_exclusive() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        global $product;
        if ( ! is_object( $product ) || ! method_exists( $product, 'get_id' ) ) {
                return;
        }
        $pid = (int) $product->get_id();
        if ( ! ccpatio_hub_product_addons_exclusive( $pid ) ) {
                return;
        }
        if ( empty( ccpatio_hub_read_product_addons( $pid ) ) ) {
                return;
        }
        // v1.8.4/v1.8.5: never strip Woo ATC hooks when APF/WAPF finish UI is present (simple or variable).
        // remove_all_actions() at priorities 10/15 would unhook WAPF and blank .wapf-wrapper finish swatches.
        // v1.8.5: also never strip ATC hooks on WC_Product_Simple — Elementor/block ATC renderers depend on them.
        $is_simple = method_exists( $product, 'is_type' ) && $product->is_type( 'simple' );
        $has_wapf_finishes = ccpatio_hub_product_has_wapf_fabric_fields( $pid )
                || ccpatio_hub_product_has_wapf_dekton_fields( $pid )
                || ccpatio_hub_product_has_any_wapf_fieldgroup( $pid );
        if ( ! $is_simple && ! $has_wapf_finishes ) {
                // Best-effort removal of Woo Product Add-Ons / legacy add-on UIs so Hub checkboxes are SSOT.
                remove_all_actions( 'woocommerce_before_add_to_cart_button', 10 );
                remove_all_actions( 'woocommerce_before_add_to_cart_button', 15 );
        }
        // Re-register Hub storefront add-ons (priority 25) without disturbing WAPF finish pickers.
        if ( ! has_action( 'woocommerce_before_add_to_cart_button' ) ) {
                add_action( 'woocommerce_before_add_to_cart_button', function(){ ccpatio_hub_try_action( 'ccpatio_hub_render_storefront_addons' ); }, 25 );
        }
        // Hide legacy ACF/theme/WAPF *add-on* checkboxes that sit outside Woo Product Add-Ons
        // (fabric/powder/dekton WAPF finish pickers remain visible — never hide .wapf-wrapper).
        add_action( 'wp_head', function(){ ccpatio_hub_try_action( 'ccpatio_hub_hide_legacy_top_addon_fields_css' ); }, 99 );
}

function ccpatio_hub_hide_legacy_top_addon_fields_css() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        $names = array(
                'ironwood',
                'ironwood_arms',
                'dekton_sidearm',
                'arms',
                'casters',
                'wheels',
                'fly_tables',
                'fly_table',
                'fly_table_13_x_30',
                'fly_table_12_x_36_welded_on_back',
                'fly_table_12_x_48_welded_on_back',
                'fly_table_15_x_30',
                'umbrella_holder',
                'quick_dry',
                'quick_dry_reticulated_foam_cushion_core_upgrade',
                'add_qdr_cor',
        );
        $selectors = array();
        foreach ( $names as $name ) {
                $selectors[] = '.acf-field[data-name="' . $name . '"]';
                $selectors[] = '.acf-field[data-name="' . str_replace( '_', '-', $name ) . '"]';
                $selectors[] = '[data-addon-key="' . $name . '"]';
        }
        // Hide WAPF "Add-on" checkbox field groups that double-render alongside Hub Optional Add-Ons
        // while leaving fabric/powder/dekton WAPF finish pickers and the full .wapf-wrapper intact.
        // v1.8.4: never target .wapf-wrapper, image-swatch finish fields, or the Elementor ATC shell.
        $selectors[] = '.wapf-field-group[data-group-type="addon"]';
        $selectors[] = '.wapf-field[data-field-type="addon"]';
        $selectors[] = '.wapf-product-addon';
        $selectors[] = '.wapf-field-container.wapf-field-checkboxes[data-label*="Add-on" i]';
        $selectors[] = '.wapf-field-container.wapf-field-checkboxes[data-label*="Add on" i]';
        $selectors[] = '.wapf-field-container.wapf-field-checkboxes[data-label*="Optional Add" i]';
        echo '<style id="ccpatio-hub-hide-legacy-top-addons">' . implode( ',', $selectors ) . '{display:none!important;}</style>';
}

function ccpatio_hub_filter_legacy_product_addons( $addons, $product = null ) {
        $pid = 0;
        if ( is_object( $product ) && method_exists( $product, 'get_id' ) ) {
                $pid = (int) $product->get_id();
        } elseif ( function_exists( 'get_the_ID' ) ) {
                $pid = (int) get_the_ID();
        }
        if ( $pid > 0 && ccpatio_hub_product_addons_exclusive( $pid ) && ! empty( ccpatio_hub_read_product_addons( $pid ) ) ) {
                return array();
        }
        return $addons;
}

function ccpatio_hub_maybe_hide_legacy_addons_ui( $show, $product = null ) {
        $pid = 0;
        if ( is_object( $product ) && method_exists( $product, 'get_id' ) ) {
                $pid = (int) $product->get_id();
        } elseif ( function_exists( 'get_the_ID' ) ) {
                $pid = (int) get_the_ID();
        }
        if ( $pid > 0 && ccpatio_hub_product_addons_exclusive( $pid ) && ! empty( ccpatio_hub_read_product_addons( $pid ) ) ) {
                return false;
        }
        return $show;
}

function ccpatio_hub_strip_legacy_cart_addons_when_exclusive( $cart_item_data, $product_id, $variation_id ) {
        unset( $variation_id );
        if ( ! ccpatio_hub_product_addons_exclusive( (int) $product_id ) ) {
                return $cart_item_data;
        }
        if ( empty( ccpatio_hub_read_product_addons( (int) $product_id ) ) ) {
                return $cart_item_data;
        }
        // Keep Hub _ccpatio_addons_selected; drop Woo Product Add-Ons / APF cart blobs that double-charge.
        unset( $cart_item_data['addons'], $cart_item_data['product_addons'], $cart_item_data['addon_options'] );
        return $cart_item_data;
}

/**
 * Structural single-set add-ons (Arms / Casters / Frame Upgrade): checkbox only,
 * qty hard-clamped to 1 — even when legacy _ccpatio_addons_json omits flags.
 */
function ccpatio_hub_addon_is_single_qty( $sku, $row = array() ) {
        $sku = strtoupper( sanitize_text_field( (string) $sku ) );
        if ( isset( $row['allowQuantity'] ) && ( false === $row['allowQuantity'] || 'false' === $row['allowQuantity'] || 0 === (int) $row['allowQuantity'] ) ) {
                return true;
        }
        if ( isset( $row['maxQty'] ) && 1 === (int) $row['maxQty'] ) {
                return true;
        }
        return in_array(
                $sku,
                array( 'FIN-ESY-MIS-ARMS', 'FIN-ESY-CHS', 'ADDON-IRONWOOD-UPGRADE' ),
                true
        );
}

/**
 * PR #30: Throw Pillow fabric config lives as a sentinel row inside _ccpatio_addons_json
 * (no addonSku) so v1.8.10 skips it. v1.8.11 reads it for the conditional fabric card.
 */
function ccpatio_hub_is_throw_pillow_addon_sku( $sku ) {
        $sku = strtoupper( sanitize_text_field( (string) $sku ) );
        if ( '' === $sku ) {
                return false;
        }
        if ( in_array( $sku, array( 'FIN-SQB-MIS-17X17', 'FIN-SQB-MIS-23X23', 'FIN-LMB-MIS-12X22', 'FIN-LMB-MIS-12X24', 'FIN-CAB-MIS-17X17', 'FIN-CAB-MIS-12X22', 'FIN-CAB-MIS-12X24', 'FIN-BOL-MIS' ), true ) ) {
                return true;
        }
        return (bool) preg_match( '/^FIN-(SQB|LMB|CAB|BOL)-/i', $sku );
}

function ccpatio_hub_read_pillow_fabric_config( $product_id ) {
        $raw = get_post_meta( (int) $product_id, '_ccpatio_addons_json', true );
        if ( ! is_string( $raw ) || '' === trim( $raw ) ) {
                return null;
        }
        $decoded = json_decode( $raw, true );
        if ( ! is_array( $decoded ) ) {
                return null;
        }
        foreach ( $decoded as $row ) {
                if ( ! is_array( $row ) || empty( $row['pillow_fabric_config'] ) || ! is_array( $row['pillow_fabric_config'] ) ) {
                        continue;
                }
                $cfg = $row['pillow_fabric_config'];
                $fabrics = array();
                if ( ! empty( $cfg['fabrics'] ) && is_array( $cfg['fabrics'] ) ) {
                        foreach ( $cfg['fabrics'] as $f ) {
                                if ( ! is_array( $f ) ) {
                                        continue;
                                }
                                $fsku = strtoupper( sanitize_text_field( (string) ( isset( $f['sku'] ) ? $f['sku'] : '' ) ) );
                                $label = sanitize_text_field( (string) ( isset( $f['label'] ) ? $f['label'] : '' ) );
                                $tier = sanitize_text_field( (string) ( isset( $f['tier'] ) ? $f['tier'] : 'Sunbrella' ) );
                                $url = esc_url_raw( (string) ( isset( $f['swatch_url'] ) ? $f['swatch_url'] : '' ) );
                                if ( '' === $fsku || '' === $label || '' === $url ) {
                                        continue;
                                }
                                if ( 'Ultraleather' !== $tier ) {
                                        $tier = 'Sunbrella';
                                }
                                $fabrics[] = array(
                                        'sku'        => $fsku,
                                        'label'      => $label,
                                        'tier'       => $tier,
                                        'swatch_url' => $url,
                                );
                        }
                }
                if ( empty( $fabrics ) ) {
                        return null;
                }
                return array(
                        'version'            => isset( $cfg['version'] ) ? (int) $cfg['version'] : 1,
                        'enabled'            => true,
                        'fabrics'            => $fabrics,
                        'sunbrella_count'    => count( array_filter( $fabrics, function( $x ) { return 'Sunbrella' === $x['tier']; } ) ),
                        'ultraleather_count' => count( array_filter( $fabrics, function( $x ) { return 'Ultraleather' === $x['tier']; } ) ),
                );
        }
        return null;
}

function ccpatio_hub_read_product_addons( $product_id ) {
        $raw = get_post_meta( (int) $product_id, '_ccpatio_addons_json', true );
        if ( ! is_string( $raw ) || '' === trim( $raw ) ) {
                return array();
        }
        $decoded = json_decode( $raw, true );
        if ( ! is_array( $decoded ) ) {
                return array();
        }
        $out = array();
        foreach ( $decoded as $row ) {
                if ( ! is_array( $row ) || empty( $row['addonSku'] ) ) {
                        continue;
                }
                $sku = strtoupper( sanitize_text_field( (string) $row['addonSku'] ) );
                $pricing_mode = isset( $row['pricingMode'] ) ? strtolower( sanitize_text_field( (string) $row['pricingMode'] ) ) : 'flat';
                if ( 'per_arm' !== $pricing_mode ) {
                        $pricing_mode = 'flat';
                }
                // Ironwood / Side Arm heuristic when older feeds omit pricingMode.
                if ( 'flat' === $pricing_mode && ( 'FIN-ESY-MIS-ADDIRONWOOD' === $sku || 'ADD-IRN-ACC' === $sku || 'FIN-ESY-MIS-DKT-SIDEARM' === $sku ) ) {
                        $pricing_mode = 'per_arm';
                }
                $unit = isset( $row['unitPrice'] ) && is_numeric( $row['unitPrice'] )
                        ? max( 0, (float) $row['unitPrice'] )
                        : ( isset( $row['priceDelta'] ) ? max( 0, (float) $row['priceDelta'] ) : 0 );
                $requires_dekton = ! empty( $row['requiresDektonFinish'] );
                // Welded Slide Table + Dekton Side Arm (both SKU grammars) + Daybed Fly Table always require Dekton.
                if ( 'ADD-SLD-TBL' === $sku || 'FIN-ESY-MIS-DKT-SIDEARM' === $sku || 'ADDON-DEKTON-SIDEARM' === $sku || 'FIN-ESY-MIS-FLYTBL-15X30' === $sku ) {
                        $requires_dekton = true;
                }
                $single_qty = ccpatio_hub_addon_is_single_qty( $sku, $row );
                // Prefer clean Arms label on legacy meta that still says just "Arms".
                $label = isset( $row['label'] ) ? sanitize_text_field( (string) $row['label'] ) : $sku;
                if ( 'FIN-ESY-MIS-ARMS' === $sku && ( '' === $label || 'Arms' === $label ) ) {
                        $label = 'Arms (2-Arm Set)';
                }
                // Look-Ahead 2: optional required choice list (e.g. Cover Color Gray|Tan). Empty/absent = checkbox-only (fc259f7 parity).
                $options = array();
                if ( ! empty( $row['options'] ) && is_array( $row['options'] ) ) {
                        foreach ( $row['options'] as $opt ) {
                                $opt_s = sanitize_text_field( (string) $opt );
                                if ( '' !== $opt_s ) {
                                        $options[] = $opt_s;
                                }
                        }
                }
                $choice_label = isset( $row['requiredChoiceLabel'] ) ? sanitize_text_field( (string) $row['requiredChoiceLabel'] ) : '';
                if ( '' === $choice_label && isset( $row['required_choice_label'] ) ) {
                        $choice_label = sanitize_text_field( (string) $row['required_choice_label'] );
                }
                $qbo_sku = '';
                if ( ! empty( $row['qboItemSku'] ) ) {
                        $qbo_sku = strtoupper( sanitize_text_field( (string) $row['qboItemSku'] ) );
                } elseif ( ! empty( $row['qbo_item_sku'] ) ) {
                        $qbo_sku = strtoupper( sanitize_text_field( (string) $row['qbo_item_sku'] ) );
                }
                $out[ $sku ] = array(
                        'addonSku'             => $sku,
                        'label'                => $label,
                        'description'          => isset( $row['description'] ) ? sanitize_text_field( (string) $row['description'] ) : '',
                        'priceDelta'           => isset( $row['priceDelta'] ) ? max( 0, (float) $row['priceDelta'] ) : $unit,
                        'unitPrice'            => $unit,
                        'pricingMode'          => $pricing_mode,
                        'allowQuantity'        => ! $single_qty,
                        'maxQty'               => $single_qty ? 1 : 6,
                        'weightLb'             => isset( $row['weightLb'] ) ? max( 0, (float) $row['weightLb'] ) : 0,
                        'katanaVariantId'      => isset( $row['katanaVariantId'] ) && is_numeric( $row['katanaVariantId'] ) ? (int) $row['katanaVariantId'] : null,
                        'requiresDektonFinish' => $requires_dekton,
                        'options'              => $options,
                        'requiredChoiceLabel'  => $choice_label,
                        'qboItemSku'           => $qbo_sku,
                );
        }
        return $out;
}

function ccpatio_hub_render_storefront_addons() {
        global $product;
        if ( ! is_object( $product ) || ! method_exists( $product, 'get_id' ) ) {
                return;
        }
        // Option A2 (v1.8.13): hard-hide Optional Add-Ons on storefront PDPs.
        if ( defined( 'CCPATIO_STOREFRONT_ADDONS_ENABLED' ) && ! CCPATIO_STOREFRONT_ADDONS_ENABLED ) {
                return;
        }
        if ( ! apply_filters( 'ccpatio_render_native_addons', true, $product ) ) {
                return;
        }
        $addons = ccpatio_hub_read_product_addons( $product->get_id() );
        if ( empty( $addons ) ) {
                return;
        }
        $pillow_fabric_cfg = ccpatio_hub_read_pillow_fabric_config( $product->get_id() );
        $base_price = method_exists( $product, 'get_price' ) ? (float) $product->get_price() : 0;
        $product_sku = method_exists( $product, 'get_sku' ) ? (string) $product->get_sku() : '';
        $arm_count = (int) ccpatio_hub_arm_count_for_addon( $product_sku );
        // Armless / ottoman / pillow: suppress per_arm rows (arm_count=0 → $0 anyway) before anything
        // prints (v1.8.18), and render no tray at all when no row survives.
        $visible_addons = array();
        foreach ( $addons as $sku => $a ) {
                $is_per_arm = isset( $a['pricingMode'] ) && 'per_arm' === $a['pricingMode'];
                if ( $is_per_arm && $arm_count <= 0 ) {
                        continue;
                }
                $visible_addons[ $sku ] = $a;
        }
        if ( empty( $visible_addons ) ) {
                return;
        }
        $has_throw_pillow_addon = false;
        foreach ( $visible_addons as $sku => $_a ) {
                if ( ccpatio_hub_is_throw_pillow_addon_sku( $sku ) ) {
                        $has_throw_pillow_addon = true;
                        break;
                }
        }
        echo '<div class="ccpatio-storefront-addons" data-arm-count="' . esc_attr( (string) $arm_count ) . '" style="margin:14px 0;padding:12px;border:1px solid #d4d4d8;border-radius:8px;background:#fafafa;">';
        echo '<p style="margin:0 0 8px;font-weight:700;font-size:13px;">' . esc_html__( 'Optional Add-Ons', 'ccpatio-hub-shipping' ) . '</p>';
        if ( $has_throw_pillow_addon ) {
                echo '<p class="ccpatio-addons-pillow-subtitle" style="margin:0 0 10px;font-size:11px;color:#71717a;line-height:1.35;">' . esc_html__( 'Additional Throw Pillows — optional extra accent pillows beyond any standard pillows included above', 'ccpatio-hub-shipping' ) . '</p>';
        }
        foreach ( $visible_addons as $sku => $a ) {
                $is_per_arm = isset( $a['pricingMode'] ) && 'per_arm' === $a['pricingMode'];
                $single_qty = ccpatio_hub_addon_is_single_qty( $sku, $a );
                $display_unit = $is_per_arm ? (float) $a['unitPrice'] : (float) $a['priceDelta'];
                $price_fmt = number_format( $display_unit, 2 );
                $suffix = $is_per_arm ? ' / arm' : '';
                $needs_dekton = ! empty( $a['requiresDektonFinish'] );
                $is_ironwood = in_array( strtoupper( $sku ), array( 'ADDON-IRONWOOD-UPGRADE', 'FIN-ESY-MIS-ADDIRONWOOD' ), true );
                $iron_depends = $is_ironwood ? ' data-depends-on="FIN-ESY-MIS-ARMS"' : '';
                // v1.8.10: Arms never pre-checked in server HTML → Ironwood starts disabled so
                // NitroPack delayed JS cannot check Ironwood before Arms.
                $iron_disabled_attr = $is_ironwood ? ' disabled="disabled" aria-disabled="true"' : '';
                $iron_row_style = $is_ironwood ? 'opacity:0.45;' : '';
                $iron_hint_display = $is_ironwood ? 'inline' : 'none';
                echo '<div class="ccpatio-addon-row' . ( $is_ironwood ? ' ccpatio-addon-ironwood-row' : '' ) . '" style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;font-size:12px;' . $iron_row_style . '">';
                echo '<label style="display:flex;align-items:center;gap:6px;cursor:pointer;flex:1;" class="ccpatio-addon-label' . ( $is_ironwood ? ' ccpatio-addon-ironwood' : '' ) . '">';
                $is_throw_pillow = ccpatio_hub_is_throw_pillow_addon_sku( $sku );
                $throw_attr = $is_throw_pillow ? ' data-throw-pillow="1"' : '';
                echo '<input type="checkbox" class="ccpatio-addon-cb" name="ccpatio_addons[' . esc_attr( $sku ) . ']" value="1" data-price="' . esc_attr( (string) $display_unit ) . '" data-sku="' . esc_attr( $sku ) . '" data-pricing-mode="' . esc_attr( $is_per_arm ? 'per_arm' : 'flat' ) . '" data-single-qty="' . ( $single_qty ? '1' : '0' ) . '" data-requires-dekton="' . ( $needs_dekton ? '1' : '0' ) . '"' . $throw_attr . $iron_depends . $iron_disabled_attr . ' />';
                echo '<span><strong>' . esc_html( $a['label'] ) . '</strong> (+$' . esc_html( $price_fmt ) . esc_html( $suffix ) . ')' . ( $needs_dekton ? ' <em style="color:#a16207;">' . esc_html__( 'Dekton finish required', 'ccpatio-hub-shipping' ) . '</em>' : '' ) . ( $is_ironwood ? ' <em class="ccpatio-ironwood-hint" style="color:#71717a;display:' . $iron_hint_display . ';">' . esc_html__( 'Select Arms above to add Ironwood accents', 'ccpatio-hub-shipping' ) . '</em>' : '' ) . '</span>';
                echo '</label>';
                if ( $is_per_arm ) {
                        echo '<input type="hidden" class="ccpatio-addon-qty" name="ccpatio_addons_qty[' . esc_attr( $sku ) . ']" value="' . esc_attr( (string) max( 0, $arm_count ) ) . '" data-sku="' . esc_attr( $sku ) . '" />';
                        echo '<span style="color:#71717a;font-size:11px;">' . esc_html__( 'auto × arms', 'ccpatio-hub-shipping' ) . '</span>';
                } elseif ( $single_qty ) {
                        // Checkbox only — NEVER emit type=number .ccpatio-addon-qty (Arms/Casters/Frame).
                        echo '<input type="hidden" name="ccpatio_addons_qty[' . esc_attr( $sku ) . ']" value="1" data-sku="' . esc_attr( $sku ) . '" />';
                } else {
                        echo '<input type="number" class="ccpatio-addon-qty" name="ccpatio_addons_qty[' . esc_attr( $sku ) . ']" value="1" min="1" max="6" data-sku="' . esc_attr( $sku ) . '" style="width:54px;padding:2px 6px;" aria-label="Qty" />';
                }
                echo '</div>';
                // v1.8.9: verbatim Hub add-on description under the label (+$Price) line.
                $addon_desc = isset( $a['description'] ) ? trim( (string) $a['description'] ) : '';
                if ( '' !== $addon_desc ) {
                        echo '<p class="ccpatio-addon-description" style="margin:0 0 8px 24px;font-size:11px;color:#52525b;line-height:1.35;">' . esc_html( $addon_desc ) . '</p>';
                }
                if ( $needs_dekton ) {
                        // Prefer product meta; fall back to Hub 32 roster when seating profiles emit [].
                        $dekton_opts = ccpatio_hub_dekton_options_for_product( (int) $product->get_id() );
                        echo '<div class="ccpatio-addon-dekton" data-addon-sku="' . esc_attr( $sku ) . '" style="margin:0 0 10px 24px;font-size:12px;">';
                        echo '<label>' . esc_html__( 'Dekton finish', 'ccpatio-hub-shipping' ) . ' ';
                        echo '<select class="ccpatio-addon-dekton-sel" name="ccpatio_addons_dekton[' . esc_attr( $sku ) . ']" data-sku="' . esc_attr( $sku ) . '" required disabled>';
                        echo '<option value="">' . esc_html__( 'Select Dekton finish', 'ccpatio-hub-shipping' ) . '</option>';
                        foreach ( $dekton_opts as $dkt_sku => $dkt_name ) {
                                echo '<option value="' . esc_attr( $dkt_sku ) . '">' . esc_html( $dkt_name ) . '</option>';
                        }
                        echo '</select></label></div>';
                }
                // Look-Ahead 2: required [Gray|Tan] (or other) choice when options[] present — inert while add-on unchecked / enabled:false upstream.
                if ( ! empty( $a['options'] ) && is_array( $a['options'] ) ) {
                        $choice_lbl = ! empty( $a['requiredChoiceLabel'] ) ? (string) $a['requiredChoiceLabel'] : __( 'Select option', 'ccpatio-hub-shipping' );
                        echo '<div class="ccpatio-addon-choice" data-addon-sku="' . esc_attr( $sku ) . '" style="margin:0 0 10px 24px;font-size:12px;display:none;">';
                        echo '<label>' . esc_html( $choice_lbl ) . ' ';
                        echo '<select class="ccpatio-addon-choice-sel" name="ccpatio_addon_choice[' . esc_attr( $sku ) . ']" data-sku="' . esc_attr( $sku ) . '" disabled>';
                        echo '<option value="">' . esc_html__( 'Select Color...', 'ccpatio-hub-shipping' ) . '</option>';
                        foreach ( $a['options'] as $opt ) {
                                echo '<option value="' . esc_attr( (string) $opt ) . '">' . esc_html( (string) $opt ) . '</option>';
                        }
                        echo '</select></label></div>';
                }
        }
        // PR #30: conditional Throw Pillow Fabric card (hidden until any throw pillow is checked).
        if ( $has_throw_pillow_addon && is_array( $pillow_fabric_cfg ) && ! empty( $pillow_fabric_cfg['fabrics'] ) ) {
                $sun = array_values( array_filter( $pillow_fabric_cfg['fabrics'], function( $f ) { return 'Sunbrella' === $f['tier']; } ) );
                $ult = array_values( array_filter( $pillow_fabric_cfg['fabrics'], function( $f ) { return 'Ultraleather' === $f['tier']; } ) );
                echo '<div class="ccpatio-pillow-fabric" id="ccpatio-pillow-fabric" hidden style="margin:12px 0 4px;padding:14px;border:1px solid #e4e4e7;border-radius:10px;background:#fff;max-height:0;opacity:0;overflow:hidden;transition:max-height .28s ease,opacity .22s ease,margin .22s ease,padding .22s ease;">';
                echo '<p style="margin:0 0 4px;font-weight:700;font-size:13px;letter-spacing:.01em;">' . esc_html__( 'Additional Pillow Fabric', 'ccpatio-hub-shipping' ) . '</p>';
                echo '<p style="margin:0 0 10px;font-size:11px;color:#71717a;line-height:1.35;">' . esc_html__( 'Optional extra accent pillows beyond any standard pillows included above', 'ccpatio-hub-shipping' ) . '</p>';
                echo '<div class="ccpatio-pillow-fabric-preview" style="display:flex;align-items:center;gap:12px;margin:0 0 12px;">';
                echo '<div class="ccpatio-pillow-fabric-preview-card" style="width:72px;height:72px;border-radius:10px;border:1px solid #e4e4e7;background:#f4f4f5 center/cover no-repeat;box-shadow:inset 0 0 0 1px rgba(0,0,0,.04);" title="' . esc_attr__( 'Selected fabric weave', 'ccpatio-hub-shipping' ) . '"></div>';
                echo '<div class="ccpatio-pillow-fabric-preview-loupe" aria-hidden="true" style="display:none;position:fixed;z-index:9999;width:160px;height:160px;border-radius:12px;border:2px solid #fff;box-shadow:0 12px 32px rgba(0,0,0,.28);background:#f4f4f5 center/cover no-repeat;pointer-events:none;"></div>';
                echo '<p class="ccpatio-pillow-fabric-selected" style="margin:0;font-size:12px;color:#3f3f46;">' . esc_html__( 'Selected: Match Cushion Fabric (Included)', 'ccpatio-hub-shipping' ) . '</p>';
                echo '</div>';
                echo '<div class="ccpatio-pillow-fabric-modes" role="group" aria-label="' . esc_attr__( 'Additional Pillow Fabric mode', 'ccpatio-hub-shipping' ) . '" style="display:flex;flex-wrap:wrap;gap:8px;margin:0 0 12px;">';
                echo '<button type="button" class="ccpatio-pillow-mode-btn is-active" data-mode="match" style="min-height:44px;padding:8px 14px;border-radius:999px;border:1px solid #18181b;background:#18181b;color:#fff;font-size:12px;font-weight:600;cursor:pointer;">' . esc_html__( 'Match Cushion Fabric (Included)', 'ccpatio-hub-shipping' ) . '</button>';
                echo '<button type="button" class="ccpatio-pillow-mode-btn" data-mode="accent" style="min-height:44px;padding:8px 14px;border-radius:999px;border:1px solid #d4d4d8;background:#fafafa;color:#18181b;font-size:12px;font-weight:600;cursor:pointer;">' . esc_html__( 'Choose Accent Fabric', 'ccpatio-hub-shipping' ) . '</button>';
                echo '</div>';
                echo '<input type="hidden" name="ccpatio_pillow_fabric_mode" class="ccpatio-pillow-fabric-mode" value="match" />';
                echo '<input type="hidden" name="ccpatio_pillow_fabric_sku" class="ccpatio-pillow-fabric-sku" value="" />';
                echo '<input type="hidden" name="ccpatio_pillow_fabric_label" class="ccpatio-pillow-fabric-label" value="" />';
                echo '<input type="hidden" name="ccpatio_pillow_fabric_tier" class="ccpatio-pillow-fabric-tier" value="" />';
                echo '<div class="ccpatio-pillow-fabric-grids" hidden>';
                if ( ! empty( $sun ) ) {
                        echo '<p style="margin:0 0 8px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:#71717a;">' . esc_html( sprintf( __( 'Premium Sunbrella (%d)', 'ccpatio-hub-shipping' ), count( $sun ) ) ) . '</p>';
                        echo '<div class="ccpatio-pillow-swatch-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(52px,1fr));gap:8px;margin:0 0 14px;">';
                        foreach ( $sun as $f ) {
                                $chip = ccpatio_hub_v1818_fab_thumb_url( $f['sku'] );
                                $chip = '' !== $chip ? $chip : $f['swatch_url'];
                                echo '<button type="button" class="ccpatio-pillow-swatch" data-sku="' . esc_attr( $f['sku'] ) . '" data-label="' . esc_attr( $f['label'] ) . '" data-tier="Sunbrella" data-swatch-url="' . esc_attr( $chip ) . '" data-texture-url="' . esc_attr( ccpatio_hub_v1818_fab_texture_url( $f['sku'] ) ) . '" aria-label="' . esc_attr( $f['label'] ) . '" title="' . esc_attr( $f['label'] ) . '" style="min-width:44px;min-height:44px;padding:0;border:2px solid transparent;border-radius:8px;overflow:hidden;cursor:pointer;background:#f4f4f5;">';
                                echo '<img src="' . esc_url( $chip ) . '" crossorigin="anonymous" alt="' . esc_attr( $f['label'] ) . '" width="52" height="52" loading="lazy" decoding="async" style="display:block;width:100%;height:52px;object-fit:cover;" />';
                                echo '</button>';
                        }
                        echo '</div>';
                }
                if ( ! empty( $ult ) ) {
                        echo '<p style="margin:0 0 8px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:#71717a;">' . esc_html( sprintf( __( 'Premium Ultraleather (%d)', 'ccpatio-hub-shipping' ), count( $ult ) ) ) . '</p>';
                        echo '<div class="ccpatio-pillow-swatch-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(52px,1fr));gap:8px;margin:0;">';
                        foreach ( $ult as $f ) {
                                $chip = ccpatio_hub_v1818_fab_thumb_url( $f['sku'] );
                                $chip = '' !== $chip ? $chip : $f['swatch_url'];
                                echo '<button type="button" class="ccpatio-pillow-swatch" data-sku="' . esc_attr( $f['sku'] ) . '" data-label="' . esc_attr( $f['label'] ) . '" data-tier="Ultraleather" data-swatch-url="' . esc_attr( $chip ) . '" data-texture-url="' . esc_attr( ccpatio_hub_v1818_fab_texture_url( $f['sku'] ) ) . '" aria-label="' . esc_attr( $f['label'] ) . '" title="' . esc_attr( $f['label'] ) . '" style="min-width:44px;min-height:44px;padding:0;border:2px solid transparent;border-radius:8px;overflow:hidden;cursor:pointer;background:#f4f4f5;">';
                                echo '<img src="' . esc_url( $chip ) . '" crossorigin="anonymous" alt="' . esc_attr( $f['label'] ) . '" width="52" height="52" loading="lazy" decoding="async" style="display:block;width:100%;height:52px;object-fit:cover;" />';
                                echo '</button>';
                        }
                        echo '</div>';
                }
                echo '</div>';
                echo '<p class="ccpatio-pillow-fabric-error" hidden style="margin:8px 0 0;font-size:12px;color:#b91c1c;"></p>';
                echo '</div>';
        }
        echo '<p class="ccpatio-addons-subtotal" data-base="' . esc_attr( (string) $base_price ) . '" style="margin:8px 0 0;font-size:12px;font-weight:600;"></p>';
        echo '</div>';
        // Keep JS braces inside one single-quoted PHP string (brace-balance test strips quotes).
        // v1.8.0 (F10): also syncs WAPF Options total / Grand total = variation/base + WAPF options + Hub add-ons.
        // v1.8.1 (F10-RACE): a MutationObserver on .wapf-product-totals reapplies the Hub delta after WAPF re-renders.
        // v1.8.11 (PR #30): Throw Pillow fabric drawer expand/collapse + accent swatch → 3D pillows dispatch.
        echo '<script>(function(){var wrap=document.currentScript&&document.currentScript.previousElementSibling;if(!wrap)return;var form=(wrap.closest&&wrap.closest("form"))||document;'
                . 'function num(t){var n=parseFloat(String(t||"").replace(/,/g,"").replace(/[^0-9.]/g,""));return isNaN(n)?0:n;}'
                . 'function money(n){return "$"+(Math.round(n*100)/100).toFixed(2);}'
                . 'function labelEl(re){var hit=null;document.querySelectorAll(".wapf-product-totals *,.wapf-totals *,form.cart *").forEach(function(el){if(hit||el.children.length)return;if(re.test((el.textContent||"").trim()))hit=el;});return hit;}'
                . 'function valueEl(sel,re){var el=document.querySelector(sel);if(el)return el;var lab=labelEl(re);var row=lab&&lab.parentElement;if(!row)return null;var c=row.querySelectorAll(".amount,.price,bdi,strong,span");for(var i=c.length-1;i>=0;i--){if(c[i]!==lab&&!c[i].contains(lab)&&/[0-9]/.test(c[i].textContent||""))return c[i];}return null;}'
                . 'function readRaw(el){if(!el)return 0;var t=(el.textContent||"").trim();if(el.getAttribute("data-ccpatio-written")===t)return parseFloat(el.getAttribute("data-ccpatio-raw")||"0")||0;var v=num(t);el.setAttribute("data-ccpatio-raw",String(v));return v;}'
                . 'function writeVal(el,v){if(!el)return;var t=money(v);el.textContent=t;el.setAttribute("data-ccpatio-written",t);}'
                . 'function variationBase(){var vp=form.querySelector(".woocommerce-variation-price ins .amount")||form.querySelector(".woocommerce-variation-price .amount");return vp?num(vp.textContent):0;}'
                . 'function syncIronwoodRequiresArms(){var armsCb=wrap.querySelector(".ccpatio-addon-cb[data-sku=\\"FIN-ESY-MIS-ARMS\\"]");var ironSkus=["ADDON-IRONWOOD-UPGRADE","FIN-ESY-MIS-ADDIRONWOOD"];ironSkus.forEach(function(sku){var cb=wrap.querySelector(".ccpatio-addon-cb[data-sku=\\""+sku+"\\"]");if(!cb)return;var row=cb.closest(".ccpatio-addon-ironwood-row")||cb.closest(".ccpatio-addon-ironwood")||cb.parentElement;var hint=(row&&row.querySelector?row.querySelector(".ccpatio-ironwood-hint"):null)||(cb.parentElement&&cb.parentElement.querySelector?cb.parentElement.querySelector(".ccpatio-ironwood-hint"):null);if(armsCb&&!armsCb.checked){cb.checked=false;cb.disabled=true;cb.setAttribute("aria-disabled","true");if(row){row.style.opacity="0.45";}if(hint){hint.style.display="inline";}}else{cb.disabled=false;cb.removeAttribute("aria-disabled");if(row){row.style.opacity="1";}if(hint){hint.style.display="none";}}});}'
                . 'function pillowAnyChecked(){var n=0;wrap.querySelectorAll(".ccpatio-addon-cb[data-throw-pillow=\\"1\\"]").forEach(function(cb){if(cb.checked)n++;});return n>0;}'
                . 'function emitAddonChange(detail){try{document.dispatchEvent(new CustomEvent("ccpatio:addon-change",{detail:detail||{}}));}catch(e){}}'
                . 'function dispatchPillow3d(payload){try{var detail=payload||{};document.dispatchEvent(new CustomEvent("ccpatio:pillow-fabric",{detail:detail}));emitAddonChange({source:"pillow-fabric",pillow:detail});if(window.jQuery){window.jQuery(document.body).trigger("ccpatio_pillow_fabric",detail);}var target=document.querySelector("[data-w3d-target=\\"pillows\\"],.w3d-target-pillows,canvas");var url3d=detail.textureUrl||detail.swatchUrl||"";if(target&&url3d){target.dispatchEvent(new CustomEvent("w3d-material-update",{bubbles:true,detail:{target:"pillows",url:url3d,sku:detail.sku||"",label:detail.label||"",mode:detail.mode||"match"}}));}}catch(e){}}'
                . 'function syncPillowFabric(){var card=wrap.querySelector(".ccpatio-pillow-fabric");if(!card)return;var open=pillowAnyChecked();var modeInp=wrap.querySelector(".ccpatio-pillow-fabric-mode");var skuInp=wrap.querySelector(".ccpatio-pillow-fabric-sku");var labInp=wrap.querySelector(".ccpatio-pillow-fabric-label");var tierInp=wrap.querySelector(".ccpatio-pillow-fabric-tier");var grids=wrap.querySelector(".ccpatio-pillow-fabric-grids");var selLbl=wrap.querySelector(".ccpatio-pillow-fabric-selected");var err=wrap.querySelector(".ccpatio-pillow-fabric-error");if(!open){card.hidden=true;card.style.maxHeight="0";card.style.opacity="0";card.style.margin="0";card.style.padding="0 14px";if(modeInp)modeInp.value="match";if(skuInp)skuInp.value="";if(labInp)labInp.value="";if(tierInp)tierInp.value="";if(err){err.hidden=true;err.textContent="";}wrap.querySelectorAll(".ccpatio-pillow-swatch").forEach(function(b){b.style.borderColor="transparent";});dispatchPillow3d({mode:"match",cleared:true});return;}card.hidden=false;card.style.margin="12px 0 4px";card.style.padding="14px";card.style.maxHeight="1200px";card.style.opacity="1";var mode=(modeInp&&modeInp.value)||"match";if(grids)grids.hidden=mode!=="accent";wrap.querySelectorAll(".ccpatio-pillow-mode-btn").forEach(function(btn){var on=btn.getAttribute("data-mode")===mode;btn.classList.toggle("is-active",on);btn.style.background=on?"#18181b":"#fafafa";btn.style.color=on?"#fff":"#18181b";btn.style.borderColor=on?"#18181b":"#d4d4d8";});if(mode==="match"){if(skuInp)skuInp.value="";if(labInp)labInp.value="";if(tierInp)tierInp.value="";if(selLbl)selLbl.textContent="Selected: Match Cushion Fabric (Included)";if(err){err.hidden=true;err.textContent="";}wrap.querySelectorAll(".ccpatio-pillow-swatch").forEach(function(b){b.style.borderColor="transparent";});dispatchPillow3d({mode:"match"}); } else { var sku=skuInp&&skuInp.value; var lab=labInp&&labInp.value; var tier=tierInp&&tierInp.value; if(selLbl){selLbl.textContent=sku?("Selected: "+(tier||"")+" — "+(lab||sku)):("Selected: Choose an accent fabric");} if(!sku&&err){err.hidden=false;err.textContent="Please select a throw pillow fabric.";} else if(err){err.hidden=true;err.textContent="";} var active=wrap.querySelector(".ccpatio-pillow-swatch[data-sku=\\""+(sku||"")+"\\"]"); wrap.querySelectorAll(".ccpatio-pillow-swatch").forEach(function(b){b.style.borderColor=(active&&b===active)?"#18181b":"transparent";}); if(active){dispatchPillow3d({mode:"accent",sku:sku,label:lab,tier:tier,swatchUrl:(active.querySelector("img")||{}).src||"",textureUrl:active.getAttribute("data-texture-url")||""});} } }'
                . 'function hubAdd(){syncIronwoodRequiresArms();syncPillowFabric();var add=0;var arms=Math.max(0,parseInt(wrap.getAttribute("data-arm-count")||"0",10)||0);wrap.querySelectorAll(".ccpatio-addon-cb").forEach(function(cb){var sku=cb.getAttribute("data-sku");var needs=cb.getAttribute("data-requires-dekton")==="1";if(needs){var sel=wrap.querySelector(".ccpatio-addon-dekton-sel[data-sku=\\""+sku+"\\"]");if(sel){sel.disabled=!cb.checked;sel.required=!!cb.checked;if(!cb.checked)sel.value="";}}var chWrap=wrap.querySelector(".ccpatio-addon-choice[data-addon-sku=\\""+sku+"\\"]");var chSel=wrap.querySelector(".ccpatio-addon-choice-sel[data-sku=\\""+sku+"\\"]");if(chWrap&&chSel){chWrap.style.display=cb.checked?"block":"none";chSel.disabled=!cb.checked;chSel.required=!!cb.checked;if(!cb.checked)chSel.value="";}if(!cb.checked)return;var mode=cb.getAttribute("data-pricing-mode")||"flat";var single=cb.getAttribute("data-single-qty")==="1"||sku==="FIN-ESY-MIS-ARMS"||sku==="FIN-ESY-CHS"||sku==="ADDON-IRONWOOD-UPGRADE";var qEl=wrap.querySelector(".ccpatio-addon-qty[data-sku=\\""+sku+"\\"]");var q=mode==="per_arm"?arms:(single?1:Math.max(1,Math.min(6,parseInt(qEl&&qEl.value||"1",10)||1)));add+=(parseFloat(cb.getAttribute("data-price")||"0")||0)*q;});return add;}'
                . 'function upd(){var sub=wrap.querySelector(".ccpatio-addons-subtotal");var base=sub?(parseFloat(sub.getAttribute("data-base")||"0")||0):0;var add=hubAdd();if(sub){sub.textContent=add>0?("Selected Add-Ons: +$"+add.toFixed(2)+(base>0?(" · Est. Subtotal: $"+(base+add).toFixed(2)):"")):"";}'
                . 'var selected=[];wrap.querySelectorAll(".ccpatio-addon-cb").forEach(function(cb){if(cb.checked)selected.push({sku:cb.getAttribute("data-sku")||"",throwPillow:cb.getAttribute("data-throw-pillow")==="1"});});emitAddonChange({source:"addons",selected:selected,subtotal:add});'
                . 'var optEl=valueEl(".wapf-options-total",/^options total/i);var grandEl=valueEl(".wapf-grand-total",/^grand total/i);if(!optEl&&!grandEl)return;var prodEl=valueEl(".wapf-product-total",/^product total/i);var vb=variationBase();var b=prodEl?num(prodEl.textContent):(vb>0?vb:base);var wopt=readRaw(optEl);if(optEl)writeVal(optEl,wopt+add);if(grandEl)writeVal(grandEl,b+wopt+add);}'
                . 'function later(){setTimeout(upd,120);setTimeout(upd,400);}wrap.addEventListener("change",upd);wrap.addEventListener("click",function(ev){var t=ev.target;if(!t)return;var modeBtn=t.closest&&t.closest(".ccpatio-pillow-mode-btn");if(modeBtn){ev.preventDefault();var modeInp=wrap.querySelector(".ccpatio-pillow-fabric-mode");if(modeInp)modeInp.value=modeBtn.getAttribute("data-mode")||"match";upd();return;}var sw=t.closest&&t.closest(".ccpatio-pillow-swatch");if(sw){ev.preventDefault();var modeInp2=wrap.querySelector(".ccpatio-pillow-fabric-mode");var skuInp=wrap.querySelector(".ccpatio-pillow-fabric-sku");var labInp=wrap.querySelector(".ccpatio-pillow-fabric-label");var tierInp=wrap.querySelector(".ccpatio-pillow-fabric-tier");if(modeInp2)modeInp2.value="accent";if(skuInp)skuInp.value=sw.getAttribute("data-sku")||"";if(labInp)labInp.value=sw.getAttribute("data-label")||"";if(tierInp)tierInp.value=sw.getAttribute("data-tier")||"";upd();}});'
                . 'if(form!==wrap){form.addEventListener("change",later);form.addEventListener("input",later);form.addEventListener("submit",function(ev){var card=wrap.querySelector(".ccpatio-pillow-fabric");if(!card||card.hidden)return;if(!pillowAnyChecked())return;var modeInp=wrap.querySelector(".ccpatio-pillow-fabric-mode");var skuInp=wrap.querySelector(".ccpatio-pillow-fabric-sku");var mode=(modeInp&&modeInp.value)||"match";if(mode==="accent"&&!(skuInp&&skuInp.value)){ev.preventDefault();var err=wrap.querySelector(".ccpatio-pillow-fabric-error");if(err){err.hidden=false;err.textContent="Please select a throw pillow fabric.";}card.scrollIntoView({behavior:"smooth",block:"center"});}});}if(window.jQuery){window.jQuery(document.body).on("found_variation reset_data","form.variations_form",later);}upd();later();'
                . 'var mo=null,busy=false,queued=false;function observe(){if(!mo)return;document.querySelectorAll(".wapf-product-totals").forEach(function(t){mo.observe(t,{childList:true,subtree:true,characterData:true});});}'
                . 'function reapply(){queued=false;if(busy)return;busy=true;if(mo)mo.disconnect();try{upd();}finally{busy=false;observe();}}'
                . 'if(window.MutationObserver){mo=new MutationObserver(function(){if(busy||queued)return;queued=true;setTimeout(reapply,0);});observe();setTimeout(function(){if(!busy){mo.disconnect();observe();}},800);}})();</script>';
        // PR #48: 72×72 selected-fabric weave preview + desktop hover loupe (Additional Pillow Fabric tray).
        echo '<script id="ccpatio-pillow-fabric-preview-js">(function(){var wrap=document.getElementById("ccpatio-pillow-fabric");if(!wrap)return;var card=wrap.querySelector(".ccpatio-pillow-fabric-preview-card");var loupe=wrap.querySelector(".ccpatio-pillow-fabric-preview-loupe");function setPreview(url){if(!card)return;card.style.backgroundImage=url?("url(\\""+url+"\\")"):"";if(loupe)loupe.style.backgroundImage=card.style.backgroundImage;}document.addEventListener("ccpatio:pillow-fabric",function(ev){var d=ev&&ev.detail||{};setPreview(d.swatchUrl||"");});wrap.addEventListener("mouseover",function(ev){var sw=ev.target&&ev.target.closest&&ev.target.closest(".ccpatio-pillow-swatch");if(!sw||!loupe)return;var url=sw.getAttribute("data-swatch-url")||((sw.querySelector("img")||{}).src||"");if(!url)return;loupe.style.backgroundImage="url(\\""+url+"\\")";loupe.style.display="block";});wrap.addEventListener("mousemove",function(ev){if(!loupe||loupe.style.display==="none")return;loupe.style.left=(ev.clientX+18)+"px";loupe.style.top=(ev.clientY-80)+"px";});wrap.addEventListener("mouseleave",function(){if(loupe)loupe.style.display="none";});})();</script>';
        // v1.8.18: hide ONLY legacy WAPF / ACF add-on fields whose label or SKU alias duplicates an active
        // Hub row on this page (and disable their inputs so they never post a second charge).
        // Non-overlapping WAPF add-ons (Umbrella Holder, chaise Fly Tables) stay visible and buyable.
        $dup_rows = array();
        foreach ( $visible_addons as $sku => $a ) {
                $dup_rows[] = array(
                        'sku'   => (string) $sku,
                        'label' => isset( $a['label'] ) ? (string) $a['label'] : (string) $sku,
                );
        }
        echo '<script id="ccpatio-hub-dup-addon-guard">(function(){var HUB=' . wp_json_encode( $dup_rows ) . ';'
                . 'var ALIAS={"FIN-ESY-MIS-ARMS":["arm"],"ADDON-IRONWOOD-UPGRADE":["ironwood"],"FIN-ESY-MIS-ADDIRONWOOD":["ironwood","ironwood accent"],"FIN-ESY-CHS":["caster","wheel","caster wheel"],"FIN-OCN-TAB-34X12":["fly table"],"FIN-ESY-MIS-FLYTBL-15X30":["fly table"],"ADD-UMB-BAS":["umbrella base"],"ADDON-DEKTON-SIDEARM":["dekton sidearm","sidearm"],"FIN-ESY-MIS-DKT-SIDEARM":["dekton sidearm","sidearm"]};'
                . 'function norm(s){return String(s||"").toLowerCase().replace(/\\(\\s*[x\\u00d7]\\s*\\$[0-9,.]+\\s*\\)/g," ").replace(/\\(\\s*[+-]?\\$[0-9,.]+\\s*\\)/g," ").replace(/\\(contact[^)]*\\)/g," ").replace(/\\bquantity\\b/g," ").replace(/[^a-z0-9]+/g," ").replace(/\\b([a-z]{3,})s\\b/g,"$1").replace(/\\s+/g," ").trim();}'
                . 'var KEYS={};HUB.forEach(function(r){var k=norm(r.label);if(k)KEYS[k]=1;(ALIAS[String(r.sku||"").toUpperCase()]||[]).forEach(function(a){KEYS[norm(a)]=1;});});'
                . 'var FINISH=/^(?:powder|frame|fabric|cushion|pillow|headrest|premium|dekton|available|sunbrella|ultraleather|select)\\b/;'
                . 'function isDup(label){var k=norm(label);return !!(k&&KEYS[k]);}'
                . 'function hide(el){if(!el||el.getAttribute("data-ccpatio-dup-addon")==="1")return;el.setAttribute("data-ccpatio-dup-addon","1");el.style.setProperty("display","none","important");el.querySelectorAll("input,select,textarea").forEach(function(i){if(i.type==="checkbox"||i.type==="radio")i.checked=false;i.disabled=true;});}'
                . 'function scan(){var form=document.querySelector("form.cart");if(!form)return;form.querySelectorAll(".wapf-field-container").forEach(function(c){if(c.closest(".ccpatio-storefront-addons")||c.querySelector(".wapf-swatch"))return;var labEl=c.querySelector(".wapf-field-label");var lab=labEl?labEl.textContent:"";var nl=norm(lab);if(FINISH.test(nl))return;var opts=c.querySelectorAll("input[type=checkbox],input[type=radio]");if(opts.length&&/^add ?on/.test(nl)){var hidden=0;opts.forEach(function(o){var t=o.getAttribute("data-wapf-label")||(o.closest("label")&&o.closest("label").textContent)||o.value;if(isDup(t)){hide(o.closest(".wapf-checkbox,.wapf-radio,label")||o);hidden++;}});if(hidden&&hidden===opts.length)hide(c);return;}if(isDup(lab))hide(c);});form.querySelectorAll(".acf-field[data-name]").forEach(function(f){if(isDup(String(f.getAttribute("data-name")).replace(/[_-]+/g," ")))hide(f);});}'
                . 'if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",scan);}else{scan();}setTimeout(scan,600);})();</script>';
}

/**
 * v1.8.0: two-mode storefront. _ccpatio_commerce_mode = 'showroom_inquiry' keeps the PDP published
 * and in stock but non-purchasable: "Custom Built to Order" price HTML + Request a Quote CTA.
 */
// v1.8.6: commerce gates fail closed on Throwable; display filters stay fail-open.
add_filter( 'woocommerce_is_purchasable', function( $a=null, $b=null ){ return ccpatio_hub_try_filter_commerce_guard( 'ccpatio_hub_showroom_is_purchasable', $a, $b ); }, 100, 2 );
add_filter( 'woocommerce_variation_is_purchasable', function( $a=null, $b=null ){ return ccpatio_hub_try_filter_commerce_guard( 'ccpatio_hub_showroom_is_purchasable', $a, $b ); }, 100, 2 );
add_filter( 'woocommerce_get_price_html', function( $a=null, $b=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_showroom_price_html', $a, $b ); }, 100, 2 );
add_filter( 'woocommerce_add_to_cart_validation', function( $a=null, $b=null ){ return ccpatio_hub_try_filter_commerce_guard( 'ccpatio_hub_showroom_block_add_to_cart', $a, $b ); }, 5, 2 );
// v1.8.1 (SHOW-OOS): showroom_inquiry PDPs never render "out of stock" — they are custom built to order.
add_filter( 'woocommerce_product_is_in_stock', function( $a=null, $b=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_showroom_force_in_stock', $a, $b ); }, 100, 2 );
add_filter( 'woocommerce_get_availability', function( $a=null, $b=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_showroom_availability', $a, $b ); }, 100, 2 );
add_filter( 'woocommerce_product_get_stock_status', function( $a=null, $b=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_showroom_stock_status', $a, $b ); }, 100, 2 );
add_filter( 'woocommerce_product_variation_get_stock_status', function( $a=null, $b=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_showroom_stock_status', $a, $b ); }, 100, 2 );
add_action( 'woocommerce_single_product_summary', function(){ ccpatio_hub_try_action( 'ccpatio_hub_render_showroom_cta' ); }, 31 );
add_action( 'wp_head', function(){ ccpatio_hub_try_action( 'ccpatio_hub_showroom_hide_atc_css' ); }, 97 );
add_action( 'wp_footer', function(){ ccpatio_hub_try_action( 'ccpatio_hub_showroom_footer_script' ); }, 36 );
add_action( 'wp_footer', function(){ ccpatio_hub_try_action( 'ccpatio_hub_required_swatch_validator_script' ); }, 37 );
add_action( 'wp_footer', function(){ ccpatio_hub_try_action( 'ccpatio_hub_fin_accordion_sanitizer_script' ); }, 38 );
// PR #31: mobile 3D gallery activator when PrimeView .w3d-gallery-thumb is 0×0 on ≤991px.
add_action( 'wp_footer', function(){ ccpatio_hub_try_action( 'ccpatio_hub_mobile_3d_gallery_bridge' ); }, 39 );

/**
 * PR #31 + PR #54: floating View in 3D / Back to Photos pill on mobile PDPs (≤991px).
 * Legacy: PrimeView .w3d-* when thumb is 0×0. v2/hub_glb_v2: toggles #ccpatio-3d-stage
 * vs lifestyle FlexSlider photos without trapping vertical page scroll.
 */
function ccpatio_hub_mobile_3d_gallery_bridge() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        $product = function_exists( 'ccpatio_hub_current_pdp_product' ) ? ccpatio_hub_current_pdp_product() : null;
        if ( ! $product || ! method_exists( $product, 'get_id' ) ) {
                return;
        }
        $legacy_bridge = defined( 'CCPATIO_LEGACY_MOBILE_3D_BRIDGE_ENABLED' ) && CCPATIO_LEGACY_MOBILE_3D_BRIDGE_ENABLED;
        $v2_enabled    = function_exists( 'ccpatio_hub_product_uses_v2_3d' ) ? ccpatio_hub_product_uses_v2_3d( (int) $product->get_id() ) : false;
        if ( ! $legacy_bridge && ! $v2_enabled ) {
                return;
        }
        echo '<style id="ccpatio-mobile-3d-bridge-css">'
                . '@media (max-width:991px){'
                . '.woocommerce-product-gallery{position:relative;}'
                . '.ccpatio-mobile-3d-toggle{position:absolute;top:12px;right:12px;z-index:40;display:inline-flex;align-items:center;gap:8px;min-height:40px;padding:8px 14px;border:0;border-radius:999px;background:rgba(24,24,27,.92);color:#fff;font:600 13px/1.2 system-ui,-apple-system,Segoe UI,sans-serif;letter-spacing:.01em;box-shadow:0 8px 24px rgba(0,0,0,.28);cursor:pointer;-webkit-tap-highlight-color:transparent;}'
                . '.ccpatio-mobile-3d-toggle[hidden]{display:none!important;}'
                . '.ccpatio-mobile-3d-toggle svg{width:16px;height:16px;flex:0 0 auto;}'
                . '#ccpatio-3d-stage.ccpatio-3d-stage-photos-mode{display:none!important;}'
                . '#ccpatio-3d-stage .ccpatio-3d-canvas-host{touch-action:none;}'
                . '.woocommerce-product-gallery.ccpatio-v2-3d-active{touch-action:auto;}'
                . ( $legacy_bridge ? '.woocommerce-product-gallery.w3d\\\\2d viewer\\\\2d active .flex-viewport{touch-action:none;min-height:280px!important;height:auto!important;}'
                . '.woocommerce-product-gallery.w3d\\\\2d viewer\\\\2d active .w3d-gallery-viewer-layer,'
                . '.woocommerce-product-gallery.w3d\\\\2d viewer\\\\2d active [data-w3d-gallery-viewer-layer]{display:block!important;visibility:visible!important;opacity:1!important;min-width:320px!important;min-height:280px!important;}'
                . '.woocommerce-product-gallery.w3d\\\\2d viewer\\\\2d active .w3d\\\\2d viewer\\\\2d container,'
                . '.woocommerce-product-gallery.w3d\\\\2d viewer\\\\2d active .w3d\\\\2d viewer--product-gallery,'
                . '.woocommerce-product-gallery.w3d\\\\2d viewer\\\\2d active #w3d-canvas,'
                . '.woocommerce-product-gallery.w3d\\\\2d viewer\\\\2d active canvas{min-width:320px!important;min-height:280px!important;width:100%!important;height:100%!important;display:block!important;}' : '' )
                . '}'
                . '@media (min-width:992px){.ccpatio-mobile-3d-toggle{display:none!important;}}'
                . '</style>' . "\n";
        echo '<script id="ccpatio-mobile-3d-bridge-js">(function(){'
                . 'var WV="w3d"+"-vi"+"ewer";if(window.matchMedia&&!window.matchMedia("(max-width:991px)").matches)return;'
                . 'function ready(fn){if(document.readyState!=="loading")fn();else document.addEventListener("DOMContentLoaded",fn);}'
                . 'function isV2Engine(){try{var q=new URLSearchParams(location.search).get("cc3d_preview");if(q==="legacy")return false;/*v1.8.13 air-gap: ignore v2*/}catch(e){}var m=document.querySelector("meta[name=\\"x-ccpatio-3d-engine\\"]");if(m&&m.getAttribute("content")==="hub_glb_v2")return true;if(document.body&&document.body.getAttribute("data-ccpatio-3d-engine")==="hub_glb_v2")return true;if(document.getElementById("ccpatio-3d-stage"))return true;return false;}'
                . 'ready(function(){'
                . 'function rectZero(el){if(!el)return true;var r=el.getBoundingClientRect();return !(r.width>0&&r.height>0);}'
                . 'function parentHidden(el){var p=el;while(p&&p!==document.body){var cs=window.getComputedStyle(p);if(cs.display==="none"||cs.visibility==="hidden"||parseFloat(cs.opacity||"1")===0)return true;p=p.parentElement;}return false;}'
                . 'function pickVisibleGallery(){var list=document.querySelectorAll(".woocommerce-product-gallery");var best=null;for(var i=0;i<list.length;i++){var g=list[i];if(parentHidden(g)||rectZero(g))continue;if(g.querySelector(".ccpatio-mobile-3d-toggle"))return g;if(!best)best=g;}return best;}'
                . 'function mountWhenReady(attempt){var gallery=pickVisibleGallery();if(!gallery){if((attempt||0)<40)return setTimeout(function(){mountWhenReady((attempt||0)+1);},250);return;}if(gallery.querySelector(".ccpatio-mobile-3d-toggle"))return;'
                . 'var v2=isV2Engine();' . ( $legacy_bridge ? '' : 'if(!v2)return;' )
                . 'var thumb=document.querySelector(".w3d-gallery-thumb");'
                . 'var legacyStage=document.querySelector(".w3d-gallery-viewer-layer,[data-w3d-gallery-viewer-layer],."+WV+"-container,."+WV+"--product-gallery");'
                . 'if(!v2){var needBridge=(!!thumb&&(rectZero(thumb)||parentHidden(thumb)))||!!legacyStage;if(!needBridge)return;}'
                . 'var btn=document.createElement("button");'
                . 'btn.type="button";btn.className="ccpatio-mobile-3d-toggle";btn.setAttribute("aria-pressed","false");btn.setAttribute("data-ccpatio-mode",v2?"v2":"legacy");'
                . 'var cube=\\'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/></svg>\\';'
                . 'var photo=\\'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="10" r="1.5"/><path d="M21 16l-5.5-5.5L7 19"/></svg>\\';'
                . 'function setLabel(on){btn.setAttribute("aria-pressed",on?"true":"false");btn.innerHTML=(on?photo:cube)+\\'<span>\\'+(on?"Back to Photos":"View in 3D")+\\'</span>\\';}'
                . 'gallery.appendChild(btn);'
                . 'var active=false;'
                . 'if(v2){'
                . 'function v2Stage(){return document.getElementById("ccpatio-3d-stage");}'
                . 'function showPhotos(){active=false;gallery.classList.remove("ccpatio-v2-3d-active");var st=v2Stage();if(st){st.classList.add("ccpatio-3d-stage-photos-mode");st.setAttribute("aria-hidden","true");}setLabel(false);}'
                . 'function show3d(){active=true;gallery.classList.add("ccpatio-v2-3d-active");var st=v2Stage();if(st){st.classList.remove("ccpatio-3d-stage-photos-mode");st.removeAttribute("aria-hidden");try{window.dispatchEvent(new Event("resize"));}catch(e){}}setLabel(true);}'
                . 'function ensureStageThen(fn){if(v2Stage()){fn();return;}var n=0;var t=setInterval(function(){n++;if(v2Stage()||n>48){clearInterval(t);fn();}},250);}'
                . 'ensureStageThen(function(){show3d();});'
                . 'btn.addEventListener("click",function(ev){ev.preventDefault();ev.stopPropagation();if(active)showPhotos();else show3d();});'
                . 'gallery.addEventListener("click",function(ev){var t=ev.target;if(!(t instanceof Element))return;if(t.closest(".ccpatio-mobile-3d-toggle"))return;if(t.closest(".flex-control-thumbs li")){showPhotos();}},true);'
                . 'return;}'
                . 'setLabel(false);'
                . 'function findLayer(){return document.querySelector(".w3d-gallery-viewer-layer,[data-w3d-gallery-viewer-layer]");}'
                . 'function disarmHiddenGalleries(){document.querySelectorAll(".woocommerce-product-gallery").forEach(function(g){if(g===gallery)return;g.querySelectorAll(".flex-viewport").forEach(function(vp){vp.classList.add("ccpatio-flex-viewport-disarmed");vp.classList.remove("flex-viewport");});});}'
                . 'function relocateLayer(){disarmHiddenGalleries();var layer=findLayer();var viewport=gallery.querySelector(".flex-viewport")||gallery;if(!layer||!viewport)return layer;if(layer.parentElement!==viewport){viewport.appendChild(layer);}return layer;}'
                . 'function sizeToViewport(){var viewport=gallery.querySelector(".flex-viewport")||gallery;var gr=gallery.getBoundingClientRect();var vr=viewport.getBoundingClientRect();var w=Math.max(320,Math.floor(vr.width||gr.width||330));var h=Math.max(280,Math.floor((vr.height>40?vr.height:0)||(gr.height>40?gr.height:0)||Math.round(w*1.03)));try{viewport.style.setProperty("min-height",h+"px","important");viewport.style.setProperty("height",h+"px","important");}catch(e0){}var layer=findLayer();if(layer){layer.style.boxSizing="border-box";layer.style.setProperty("width",w+"px","important");layer.style.setProperty("height",h+"px","important");layer.style.setProperty("min-width",w+"px","important");layer.style.setProperty("min-height",h+"px","important");}var wraps=document.querySelectorAll("."+WV+"-container,."+WV+"--product-gallery");for(var wi=0;wi<wraps.length;wi++){var wrap=wraps[wi];wrap.style.boxSizing="border-box";wrap.style.setProperty("width",w+"px","important");wrap.style.setProperty("height",h+"px","important");wrap.style.setProperty("min-width",w+"px","important");wrap.style.setProperty("min-height",h+"px","important");wrap.style.display="block";wrap.style.visibility="visible";}var canvases=document.querySelectorAll("."+WV+"--product-gallery canvas,#w3d-canvas,canvas");for(var i=0;i<canvases.length;i++){var c=canvases[i];c.style.boxSizing="border-box";c.style.setProperty("width",w+"px","important");c.style.setProperty("height",h+"px","important");c.style.setProperty("min-width","320px","important");c.style.setProperty("min-height","280px","important");c.style.display="block";c.style.visibility="visible";try{c.width=w;c.height=h;}catch(e){}}return {w:w,h:h};}'
                . 'var sizeTimer=null;function keepSized(ms){relocateLayer();sizeToViewport();if(sizeTimer)clearInterval(sizeTimer);var started=Date.now();sizeTimer=setInterval(function(){relocateLayer();sizeToViewport();if(Date.now()-started>(ms||2000)){clearInterval(sizeTimer);sizeTimer=null;}},80);}'
                . 'function revealLayer(){var layer=relocateLayer();if(layer){layer.hidden=false;layer.removeAttribute("hidden");layer.style.display="block";layer.style.visibility="visible";layer.style.opacity="1";layer.style.position="absolute";layer.style.left="0";layer.style.top="0";layer.style.right="0";layer.style.bottom="0";layer.style.zIndex="5";}var wrap=document.querySelector("."+WV+"-container,."+WV+"--product-gallery");if(wrap){wrap.style.display="block";wrap.style.visibility="visible";}keepSized(2600);}'
                . 'function fireResize(){try{window.dispatchEvent(new Event("resize"));}catch(e){}keepSized(2600);setTimeout(function(){try{window.dispatchEvent(new Event("resize"));}catch(e2){}},120);}'
                . 'function activate(){active=true;gallery.classList.add(WV+"-active");revealLayer();fireResize();var t=document.querySelector(".w3d-gallery-thumb");if(t){try{t.classList.add("is-active");var img=t.querySelector("img");if(img)img.classList.add("flex-active");}catch(e){}}setLabel(true);try{gallery.scrollIntoView({behavior:"smooth",block:"nearest"});}catch(e3){}}'
                . 'function deactivate(){active=false;if(sizeTimer){clearInterval(sizeTimer);sizeTimer=null;}gallery.classList.remove(WV+"-active");var layer=findLayer();if(layer){layer.hidden=true;}var photoThumb=gallery.querySelector(".flex-control-thumbs li:not(.w3d-gallery-thumb)");if(photoThumb){var img=photoThumb.querySelector("img")||photoThumb;try{img.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true,view:window}));}catch(e){try{img.click();}catch(e2){}}}setLabel(false);}'
                . 'btn.addEventListener("click",function(ev){ev.preventDefault();ev.stopPropagation();if(active)deactivate();else activate();});'
                . 'gallery.addEventListener("click",function(ev){var t=ev.target;if(!(t instanceof Element))return;if(t.closest(".ccpatio-mobile-3d-toggle"))return;if(t.closest(".flex-control-thumbs li:not(.w3d-gallery-thumb)")){if(active){active=false;gallery.classList.remove(WV+"-active");setLabel(false);}}},true);'
                . '}'
                . 'mountWhenReady(0);'
                . '});'
                . '})();</script>' . "\n";
}

function ccpatio_hub_product_commerce_mode( $product ) {
        if ( is_numeric( $product ) ) {
                $product = wc_get_product( (int) $product );
        }
        if ( ! is_object( $product ) || ! method_exists( $product, 'get_id' ) ) {
                return 'ecommerce';
        }
        $pid = (int) $product->get_id();
        if ( method_exists( $product, 'is_type' ) && $product->is_type( 'variation' ) ) {
                $pid = (int) $product->get_parent_id();
        }
        $raw = $pid > 0 ? (string) get_post_meta( $pid, '_ccpatio_commerce_mode', true ) : '';
        return 'showroom_inquiry' === $raw ? 'showroom_inquiry' : 'ecommerce';
}

function ccpatio_hub_current_pdp_product() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return null;
        }
        $pid = (int) get_the_ID();
        $product = $pid ? wc_get_product( $pid ) : null;
        return $product ? $product : null;
}

function ccpatio_hub_showroom_is_purchasable( $purchasable, $product ) {
        if ( 'showroom_inquiry' === ccpatio_hub_product_commerce_mode( $product ) ) {
                return false;
        }
        // v1.8.7 (PR #13.1 P0): a purchasable item priced blank or under $25 is a mis-keyed listing.
        if ( $purchasable && ccpatio_hub_is_below_price_floor( $product ) ) {
                return false;
        }
        return $purchasable;
}

/**
 * v1.8.7 price_floor_edit_guard: Hub saga parity (price-floor-hold.ts). ADD-* accessories and the
 * canary SKUs are exempt; everything else must be priced at least $25.
 */
function ccpatio_hub_price_floor_exempt_sku( $sku ) {
        $sku = strtoupper( trim( (string) $sku ) );
        if ( '' === $sku ) {
                return false;
        }
        if ( 0 === strpos( $sku, 'ADD-' ) ) {
                return true;
        }
        return in_array( $sku, array( 'CANARY-TEST-DO-NOT-BUILD', 'FIN-TST-CANARY-01' ), true );
}

/**
 * Reads the 'edit'-context price (the stored price, before WAPF / Hub add-on / currency display
 * filters) so no filter can mask a $0 or $2.50 listing. Variable and grouped parents are skipped:
 * each variation is gated on its own through woocommerce_variation_is_purchasable.
 */
function ccpatio_hub_is_below_price_floor( $product ) {
        if ( is_numeric( $product ) ) {
                $product = wc_get_product( (int) $product );
        }
        if ( ! is_object( $product ) || ! method_exists( $product, 'get_price' ) ) {
                return false;
        }
        if ( method_exists( $product, 'is_type' ) && ( $product->is_type( 'variable' ) || $product->is_type( 'grouped' ) ) ) {
                return false;
        }
        $sku = method_exists( $product, 'get_sku' ) ? (string) $product->get_sku( 'edit' ) : '';
        if ( ccpatio_hub_price_floor_exempt_sku( $sku ) ) {
                return false;
        }
        $parent_id = method_exists( $product, 'get_parent_id' ) ? (int) $product->get_parent_id() : 0;
        if ( $parent_id > 0 && ccpatio_hub_price_floor_exempt_sku( get_post_meta( $parent_id, '_sku', true ) ) ) {
                return false;
        }
        $raw = $product->get_price( 'edit' );
        if ( null === $raw || '' === $raw || ! is_numeric( $raw ) ) {
                return true;
        }
        return (float) $raw < 25.0;
}

function ccpatio_hub_showroom_price_html( $price_html, $product ) {
        if ( 'showroom_inquiry' === ccpatio_hub_product_commerce_mode( $product ) ) {
                return '<span class="ccpatio-showroom-price">' . esc_html__( 'Custom Built to Order', 'ccpatio-hub-shipping' ) . '</span>';
        }
        return $price_html;
}

function ccpatio_hub_showroom_block_add_to_cart( $passed, $product_id ) {
        // Woo may pass product_id as int; never cast an object to int (PHP 8 warning → Elementor noise).
        $mode_target = is_object( $product_id ) ? $product_id : (int) $product_id;
        if ( $passed && 'showroom_inquiry' === ccpatio_hub_product_commerce_mode( $mode_target ) ) {
                if ( function_exists( 'wc_add_notice' ) ) {
                        wc_add_notice( __( 'This piece is custom built to order — please Request a Quote / Design Consultation.', 'ccpatio-hub-shipping' ), 'error' );
                }
                return false;
        }
        return $passed;
}

function ccpatio_hub_showroom_stock_filters_apply( $product ) {
        if ( is_admin() && ! wp_doing_ajax() ) {
                return false;
        }
        return 'showroom_inquiry' === ccpatio_hub_product_commerce_mode( $product );
}

function ccpatio_hub_showroom_force_in_stock( $in_stock, $product ) {
        return ccpatio_hub_showroom_stock_filters_apply( $product ) ? true : $in_stock;
}

function ccpatio_hub_showroom_availability( $availability, $product ) {
        if ( ccpatio_hub_showroom_stock_filters_apply( $product ) ) {
                return array(
                        'availability' => '',
                        'class'        => 'in-stock',
                );
        }
        return $availability;
}

function ccpatio_hub_showroom_stock_status( $status, $product ) {
        return ccpatio_hub_showroom_stock_filters_apply( $product ) ? 'instock' : $status;
}

function ccpatio_hub_showroom_cta_url( $product ) {
        $title = method_exists( $product, 'get_name' ) ? (string) $product->get_name() : '';
        $sku   = method_exists( $product, 'get_sku' ) ? (string) $product->get_sku() : '';
        return add_query_arg(
                array(
                        'product' => rawurlencode( $title ),
                        'sku'     => rawurlencode( $sku ),
                ),
                home_url( '/contact-us/' )
        );
}

function ccpatio_hub_showroom_cta_html( $product ) {
        return '<div class="ccpatio-showroom-cta" style="margin:16px 0;">'
                . '<a class="button alt ccpatio-showroom-cta-btn" href="' . esc_url( ccpatio_hub_showroom_cta_url( $product ) ) . '">'
                . esc_html__( 'Request a Quote / Design Consultation', 'ccpatio-hub-shipping' )
                . '</a></div>';
}

function ccpatio_hub_render_showroom_cta() {
        $product = ccpatio_hub_current_pdp_product();
        if ( ! $product || 'showroom_inquiry' !== ccpatio_hub_product_commerce_mode( $product ) ) {
                return;
        }
        echo ccpatio_hub_showroom_cta_html( $product ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped
}

function ccpatio_hub_showroom_hide_atc_css() {
        $product = ccpatio_hub_current_pdp_product();
        if ( ! $product || 'showroom_inquiry' !== ccpatio_hub_product_commerce_mode( $product ) ) {
                return;
        }
        echo '<style id="ccpatio-hub-showroom-hide-atc">.single-product form.cart .single_add_to_cart_button,.single-product form.cart .quantity,.single-product .woocommerce-variation-add-to-cart .single_add_to_cart_button,.single-product .elementor-add-to-cart .single_add_to_cart_button,.single-product .stock.out-of-stock,.single-product p.out-of-stock,.single-product .woocommerce-variation-availability .out-of-stock{display:none!important;}/* v1.8.5: never hide .wapf-wrapper / ATC widget shells */</style>';
}

/**
 * Elementor PDPs may skip woocommerce_single_product_summary — mount the CTA near the ATC area
 * and swap PrimeView "Starting at N/A" price lines for "Custom Built to Order".
 */
function ccpatio_hub_showroom_footer_script() {
        $product = ccpatio_hub_current_pdp_product();
        if ( ! $product || 'showroom_inquiry' !== ccpatio_hub_product_commerce_mode( $product ) ) {
                return;
        }
        echo '<div class="ccpatio-showroom-footer-cta" hidden data-custom-label="' . esc_attr__( 'Custom Built to Order', 'ccpatio-hub-shipping' ) . '">' . ccpatio_hub_showroom_cta_html( $product ) . '</div>'; // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped
        echo '<script>(function(){var holder=document.currentScript&&document.currentScript.previousElementSibling;if(!holder)return;var label=holder.getAttribute("data-custom-label")||"Custom Built to Order";'
                . 'var OOS_RE=/currently out of stock and unavailable/i;function scrubOos(){document.querySelectorAll(".stock.out-of-stock,p.out-of-stock,.woocommerce-variation-availability .out-of-stock,p.stock").forEach(function(el){if(OOS_RE.test(el.textContent||"")||el.classList.contains("out-of-stock"))el.remove();});var w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT,null);var oos=[];while(w.nextNode()){if(OOS_RE.test(w.currentNode.nodeValue||""))oos.push(w.currentNode);}oos.forEach(function(n){n.nodeValue="";});}'
                . 'function swapPrices(){scrubOos();document.querySelectorAll(".product-item__price,.summary .price,.elementor-widget-woocommerce-product-price .price").forEach(function(el){if(el.closest(".ccpatio-showroom-cta"))return;if(el.textContent.trim()!==label)el.textContent=label;});var walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT,null);var hits=[];while(walker.nextNode()){if(/starting at\\s*n\\/a/i.test(walker.currentNode.nodeValue||""))hits.push(walker.currentNode);}hits.forEach(function(n){n.nodeValue=label;});}'
                . 'function mount(){swapPrices();document.querySelectorAll("form.cart .single_add_to_cart_button").forEach(function(b){b.disabled=true;b.setAttribute("aria-disabled","true");});var cta=holder.querySelector(".ccpatio-showroom-cta");if(!cta)return;if(document.querySelectorAll(".ccpatio-showroom-cta").length>1){holder.remove();return;}var anchor=document.querySelector("form.cart")||document.querySelector(".elementor-add-to-cart")||document.querySelector(".product-item__price")||document.querySelector(".product_title");if(anchor&&anchor.parentNode){anchor.parentNode.insertBefore(cta,anchor.nextSibling);holder.remove();}else{holder.hidden=false;}}'
                . 'if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",mount);}else{mount();}setTimeout(swapPrices,600);if(window.jQuery){window.jQuery(document.body).on("found_variation show_variation reset_data","form.variations_form",function(){setTimeout(scrubOos,30);});}})();</script>';
}

/**
 * v1.8.0 (F34): block Add to Cart on ecommerce PDPs while required WAPF Frame / Fabric / Pillow
 * groups are empty, with a human message naming the missing groups (never an empty alert()).
 * Skipped entirely for showroom_inquiry products.
 * v1.8.1 (F34-HIDDEN): WAPF hidden inputs / hidden fields never count as a selection.
 */
function ccpatio_hub_required_swatch_validator_script() {
        $product = ccpatio_hub_current_pdp_product();
        if ( ! $product || 'showroom_inquiry' === ccpatio_hub_product_commerce_mode( $product ) ) {
                return;
        }
        echo '<script>(function(){var GROUP_RE=/frame|fabric|pillow|cushion/i;'
                . 'function labelOf(c){var l=c.querySelector(".wapf-field-label,label,legend");var t=((l&&l.textContent)||c.getAttribute("data-label")||"").replace(/\\*/g,"").replace(/\\s+/g," ").trim();return t;}'
                . 'function isRequired(c){if(c.querySelector("abbr.required,.wapf-required,[required],[aria-required=\\"true\\"],[data-is-required=\\"1\\"]"))return true;if(c.classList.contains("wapf-required")||c.getAttribute("data-is-required")==="1")return true;var l=c.querySelector(".wapf-field-label");return !!(l&&/\\*\\s*$/.test(l.textContent||""));}'
                . 'function shown(el){return !!(el.offsetWidth||el.offsetHeight||el.getClientRects().length);}'
                . 'function isFilled(c){if(c.querySelector("input[type=radio]:checked,input[type=checkbox]:checked,input:checked,.wapf-checked"))return true;var ok=false;c.querySelectorAll("select,input").forEach(function(el){if(ok)return;var tag=el.tagName.toLowerCase();var t=String(el.getAttribute("type")||"text").toLowerCase();if(t==="hidden")return;if(String(el.value||"").trim()==="")return;if(tag==="select"){if(shown(el)||el.classList.contains("select2-hidden-accessible"))ok=true;return;}if((t==="text"||t==="number")&&shown(el))ok=true;});return ok;}'
                . 'function missingGroups(form){var out=[];form.querySelectorAll(".wapf-field-container").forEach(function(c){if(c.offsetParent===null)return;var name=labelOf(c);if(!GROUP_RE.test(name))return;if(!isRequired(c)||isFilled(c))return;if(out.indexOf(name)<0)out.push(name||"Required option");});return out;}'
                . 'function showMsg(form,missing){var box=form.querySelector(".ccpatio-required-swatch-msg");if(!box){box=document.createElement("div");box.className="ccpatio-required-swatch-msg woocommerce-error";box.setAttribute("role","alert");box.style.margin="10px 0";var btn=form.querySelector(".single_add_to_cart_button");if(btn&&btn.parentNode){btn.parentNode.insertBefore(box,btn);}else{form.appendChild(box);}}box.textContent="Please choose your "+missing.join(", ")+" before adding to cart.";box.scrollIntoView({behavior:"smooth",block:"center"});}'
                . 'function guard(e,form){if(!form)return;var missing=missingGroups(form);if(!missing.length){var old=form.querySelector(".ccpatio-required-swatch-msg");if(old)old.remove();return;}e.preventDefault();e.stopImmediatePropagation();showMsg(form,missing);}'
                . 'document.addEventListener("click",function(e){var btn=e.target&&e.target.closest&&e.target.closest(".single_add_to_cart_button");if(!btn)return;guard(e,btn.form||btn.closest("form")||document.querySelector("form.cart"));},true);'
                . 'document.addEventListener("submit",function(e){var f=e.target;if(f&&f.matches&&f.matches("form.cart"))guard(e,f);},true);})();</script>';
}

/**
 * v1.8.18 client-side stale-copy engine (window.__ccpatioStaleCopy). Mirrors
 * ccpatio_hub_v1818_rewrite_stale_text() for markup that never passes through the_content
 * (late WAPF descriptions, cached Elementor fragments). Defined once per page; no regex lookbehind
 * so pre-16.4 iOS Safari parses it.
 */
function ccpatio_hub_v1818_stale_copy_engine_js() {
        return '(function(w){if(w.__ccpatioStaleCopy)return;'
                . 'var ANY=/steel|(?:10|ten)[\\s-]*(?:year|yr)|(?:15|fifteen)\\s+miles?/i;'
                . 'var MILES=/\\b(?:15|fifteen)\\s+miles?\\s+(?:of|from)\\s+the\\s+(?:coast|ocean|shore|shoreline|beach)\\b/i;'
                . 'var TEN=/\\b(?:10|ten)[\\s-]*(?:year|yr)s?\\b/i;var TEN_G=/\\b(?:10|ten)[\\s-]*(?:year|yr)s?\\b/gi;'
                . 'var PIPE=/\\bsteel\\s*\\|\\s*aluminum\\b/gi;'
                . 'var STEEL=/\\b(?:american\\s+)?(?:steel\\s*(?:or|\\/)\\s*aluminum|aluminum\\s*(?:or|\\/)\\s*steel)\\b/gi;'
                . 'var SKIP="script,style,noscript,textarea,code,pre,header,footer,nav,.elementor-location-header,.elementor-location-footer";'
                . 'var OWNED=".elementor-widget-woocommerce-product-content,.woocommerce-product-details__short-description,.woocommerce-Tabs-panel--description,[data-ccpatio-product-owned]";'
                . 'function rewrite(v){var t=String(v==null?"":v);if(!ANY.test(t))return t;t=t.replace(PIPE,"Marine-Grade Powder-Coated Aluminum").replace(STEEL,function(m,off,s){var before=s.slice(0,off).replace(/\\s+$/,"");return (!before||/[.!?:]$/.test(before))?"Marine-grade powder-coated aluminum":"marine-grade powder-coated aluminum";});if(!/(?:15|fifteen)\\s+miles?|(?:10|ten)[\\s-]*(?:year|yr)/i.test(t))return t;var p=t.split(/([.!?]+)/),out="";for(var i=0;i<p.length;i+=2){var s=p[i]+(p[i+1]||"");if(MILES.test(s))continue;if(TEN.test(s)&&/warrant/i.test(s)&&!/dekton/i.test(s))s=s.replace(TEN_G,"5-Year");out+=s;}return out;}'
                . 'function hideEmptied(node){var blk=node.parentElement&&node.parentElement.closest("p,li,h1,h2,h3,h4,h5,h6,.wapf-field-description,div");if(!blk||String(blk.textContent||"").trim()!=="")return;blk.setAttribute("data-ccpatio-stale-stripped","1");blk.style.setProperty("display","none","important");var wd=blk.closest(".elementor-widget");if(wd&&String(wd.textContent||"").trim()==="")wd.style.setProperty("display","none","important");}'
                . 'function sweep(root,opts){opts=opts||{};root=root||document.querySelector(".elementor-location-single")||document.querySelector("main")||document.body;if(!root)return 0;if(opts.thirdParty){root.querySelectorAll("details").forEach(function(d){var s=d.querySelector("summary");if(s&&/^\\s*product details/i.test(s.textContent||""))d.setAttribute("data-ccpatio-product-owned","1");});}var walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,null);var hits=[];while(walker.nextNode()){var n=walker.currentNode;if(!ANY.test(n.nodeValue||""))continue;var p=n.parentElement;if(!p||p.closest(SKIP))continue;if(opts.thirdParty&&p.closest(OWNED))continue;hits.push(n);}var changed=0;hits.forEach(function(n){var v=n.nodeValue||"";var nv=rewrite(v);if(nv===v)return;n.nodeValue=nv;changed++;if(v.trim()!==""&&nv.trim()==="")hideEmptied(n);});return changed;}'
                . 'w.__ccpatioStaleCopy={rewrite:rewrite,sweep:sweep};})(window);';
}

/**
 * v1.8.0 (F08/F09) / v1.8.18: PDP stale-copy sanitizer — ungated (every PDP, including variable
 * parents with an empty _sku): marine-grade powder-coated aluminum (never "steel or aluminum"),
 * 5-Year frame warranty (never 10-year; 25-Year Dekton preserved), coastal 15-mile sentences dropped.
 * Third-party rows (3P-* / FIN-TJM-*) keep product-owned copy; shared template panels are still cleaned.
 */
function ccpatio_hub_fin_accordion_sanitizer_script() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        $tp = ccpatio_hub_v1818_is_third_party_sku( ccpatio_hub_v1818_product_sku( ccpatio_hub_v1818_current_product_id() ) ) ? 'true' : 'false';
        echo '<script id="ccpatio-fin-accordion-sanitizer">' . ccpatio_hub_v1818_stale_copy_engine_js()
                . '(function(){var TP=' . $tp . ';function run(){try{if(window.__ccpatioStaleCopy)window.__ccpatioStaleCopy.sweep(null,{thirdParty:TP});}catch(e){}}'
                . 'if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",run);}else{run();}window.addEventListener("load",run);setTimeout(run,800);setTimeout(run,2500);'
                . 'document.addEventListener("toggle",function(ev){var d=ev.target;if(d&&d.tagName==="DETAILS"&&d.open)run();},true);})();</script>';
}

function ccpatio_hub_validate_ironwood_requires_arms( $passed, $product_id, $quantity = 1 ) {
        unset( $product_id, $quantity );
        if ( ! $passed ) {
                return $passed;
        }
        if ( empty( $_POST['ccpatio_addons'] ) || ! is_array( $_POST['ccpatio_addons'] ) ) {
                return $passed;
        }
        $posted = array();
        foreach ( $_POST['ccpatio_addons'] as $raw_sku => $checked ) {
                if ( empty( $checked ) ) {
                        continue;
                }
                $posted[ strtoupper( sanitize_text_field( wp_unslash( (string) $raw_sku ) ) ) ] = true;
        }
        $arms_on = ! empty( $posted['FIN-ESY-MIS-ARMS'] );
        $iron_on = ! empty( $posted['ADDON-IRONWOOD-UPGRADE'] ) || ! empty( $posted['FIN-ESY-MIS-ADDIRONWOOD'] );
        if ( $iron_on && ! $arms_on ) {
                if ( function_exists( 'wc_add_notice' ) ) {
                        wc_add_notice(
                                __( 'Ironwood accents require metal Arms to be selected.', 'ccpatio-hub-shipping' ),
                                'error'
                        );
                }
                return false;
        }
        return $passed;
}
add_filter( 'woocommerce_add_to_cart_validation', 'ccpatio_hub_validate_ironwood_requires_arms', 12, 3 );

/**
 * v1.8.10 defense-in-depth: strip Ironwood from submitted ccpatio_addons / cart item
 * data when FIN-ESY-MIS-ARMS is absent (pairs with server-HTML disabled + validation).
 */
function ccpatio_hub_strip_ironwood_without_arms_cart_data( $cart_item_data, $product_id = 0, $variation_id = 0 ) {
        unset( $product_id, $variation_id );
        if ( ! is_array( $cart_item_data ) ) {
                $cart_item_data = array();
        }
        $iron_skus = array( 'ADDON-IRONWOOD-UPGRADE', 'FIN-ESY-MIS-ADDIRONWOOD' );
        if ( ! empty( $_POST['ccpatio_addons'] ) && is_array( $_POST['ccpatio_addons'] ) ) {
                $posted = array();
                foreach ( $_POST['ccpatio_addons'] as $raw_sku => $checked ) {
                        if ( empty( $checked ) ) {
                                continue;
                        }
                        $posted[ strtoupper( sanitize_text_field( wp_unslash( (string) $raw_sku ) ) ) ] = (string) $raw_sku;
                }
                $arms_on = isset( $posted['FIN-ESY-MIS-ARMS'] );
                if ( ! $arms_on ) {
                        foreach ( $iron_skus as $iron_sku ) {
                                if ( isset( $posted[ $iron_sku ] ) ) {
                                        unset( $_POST['ccpatio_addons'][ $posted[ $iron_sku ] ] );
                                }
                        }
                }
        }
        if ( ! empty( $cart_item_data['_ccpatio_addons_selected'] ) && is_array( $cart_item_data['_ccpatio_addons_selected'] ) ) {
                $has_arms = false;
                foreach ( $cart_item_data['_ccpatio_addons_selected'] as $a ) {
                        if ( ! is_array( $a ) ) {
                                continue;
                        }
                        $sku = strtoupper( (string) ( isset( $a['sku'] ) ? $a['sku'] : ( isset( $a['addonSku'] ) ? $a['addonSku'] : '' ) ) );
                        if ( 'FIN-ESY-MIS-ARMS' === $sku ) {
                                $has_arms = true;
                                break;
                        }
                }
                if ( ! $has_arms ) {
                        $kept = array();
                        foreach ( $cart_item_data['_ccpatio_addons_selected'] as $a ) {
                                if ( ! is_array( $a ) ) {
                                        continue;
                                }
                                $sku = strtoupper( (string) ( isset( $a['sku'] ) ? $a['sku'] : ( isset( $a['addonSku'] ) ? $a['addonSku'] : '' ) ) );
                                if ( in_array( $sku, $iron_skus, true ) ) {
                                        continue;
                                }
                                $kept[] = $a;
                        }
                        $cart_item_data['_ccpatio_addons_selected'] = $kept;
                }
        }
        return $cart_item_data;
}
add_filter( 'woocommerce_add_cart_item_data', 'ccpatio_hub_strip_ironwood_without_arms_cart_data', 15, 3 );
add_filter( 'woocommerce_add_cart_item_data', 'ccpatio_hub_strip_ironwood_without_arms_cart_data', 25, 3 );

function ccpatio_hub_validate_addon_choice( $passed, $product_id, $quantity = 1 ) {
        unset( $quantity );
        if ( ! $passed ) {
                return $passed;
        }
        if ( empty( $_POST['ccpatio_addons'] ) || ! is_array( $_POST['ccpatio_addons'] ) ) {
                return $passed;
        }
        $catalog = ccpatio_hub_read_product_addons( (int) $product_id );
        if ( empty( $catalog ) ) {
                return $passed;
        }
        $posted_choice = isset( $_POST['ccpatio_addon_choice'] ) && is_array( $_POST['ccpatio_addon_choice'] )
                ? $_POST['ccpatio_addon_choice']
                : array();
        foreach ( $_POST['ccpatio_addons'] as $raw_sku => $checked ) {
                if ( empty( $checked ) ) {
                        continue;
                }
                $sku = strtoupper( sanitize_text_field( wp_unslash( (string) $raw_sku ) ) );
                if ( ! isset( $catalog[ $sku ] ) || empty( $catalog[ $sku ]['options'] ) || ! is_array( $catalog[ $sku ]['options'] ) ) {
                        continue;
                }
                $raw_choice = isset( $posted_choice[ $raw_sku ] ) ? $posted_choice[ $raw_sku ] : ( isset( $posted_choice[ $sku ] ) ? $posted_choice[ $sku ] : '' );
                $choice = sanitize_text_field( wp_unslash( (string) $raw_choice ) );
                if ( ! in_array( $choice, $catalog[ $sku ]['options'], true ) ) {
                        if ( function_exists( 'wc_add_notice' ) ) {
                                $opts_list = implode( ' or ', $catalog[ $sku ]['options'] );
                                wc_add_notice(
                                        sprintf(
                                                /* translators: 1: add-on label 2: allowed options */
                                                __( 'Please select a color (%2$s) for your %1$s.', 'ccpatio-hub-shipping' ),
                                                $catalog[ $sku ]['label'],
                                                $opts_list
                                        ),
                                        'error'
                                );
                        }
                        return false;
                }
        }
        return $passed;
}

/**
 * PR #30: when any Throw Pillow checkbox is checked and mode=accent, require pillow_fabric_sku.
 */
function ccpatio_hub_validate_pillow_fabric( $passed, $product_id, $quantity = 1 ) {
        unset( $quantity );
        if ( ! $passed ) {
                return $passed;
        }
        if ( empty( $_POST['ccpatio_addons'] ) || ! is_array( $_POST['ccpatio_addons'] ) ) {
                return $passed;
        }
        $cfg = ccpatio_hub_read_pillow_fabric_config( (int) $product_id );
        if ( ! is_array( $cfg ) || empty( $cfg['fabrics'] ) ) {
                return $passed;
        }
        $any_pillow = false;
        foreach ( $_POST['ccpatio_addons'] as $raw_sku => $checked ) {
                if ( empty( $checked ) ) {
                        continue;
                }
                $sku = strtoupper( sanitize_text_field( wp_unslash( (string) $raw_sku ) ) );
                if ( ccpatio_hub_is_throw_pillow_addon_sku( $sku ) ) {
                        $any_pillow = true;
                        break;
                }
        }
        if ( ! $any_pillow ) {
                return $passed;
        }
        $mode = isset( $_POST['ccpatio_pillow_fabric_mode'] )
                ? sanitize_text_field( wp_unslash( (string) $_POST['ccpatio_pillow_fabric_mode'] ) )
                : 'match';
        if ( 'accent' !== $mode ) {
                return $passed;
        }
        $sku = isset( $_POST['ccpatio_pillow_fabric_sku'] )
                ? strtoupper( sanitize_text_field( wp_unslash( (string) $_POST['ccpatio_pillow_fabric_sku'] ) ) )
                : '';
        $allowed = array();
        foreach ( $cfg['fabrics'] as $f ) {
                if ( ! empty( $f['sku'] ) ) {
                        $allowed[ $f['sku'] ] = true;
                }
        }
        if ( '' === $sku || empty( $allowed[ $sku ] ) ) {
                if ( function_exists( 'wc_add_notice' ) ) {
                        wc_add_notice( __( 'Please select a throw pillow fabric.', 'ccpatio-hub-shipping' ), 'error' );
                }
                return false;
        }
        return $passed;
}

function ccpatio_hub_resolve_posted_pillow_fabric( $product_id ) {
        $cfg = ccpatio_hub_read_pillow_fabric_config( (int) $product_id );
        if ( ! is_array( $cfg ) || empty( $cfg['fabrics'] ) ) {
                return null;
        }
        if ( empty( $_POST['ccpatio_addons'] ) || ! is_array( $_POST['ccpatio_addons'] ) ) {
                return null;
        }
        $any_pillow = false;
        foreach ( $_POST['ccpatio_addons'] as $raw_sku => $checked ) {
                if ( empty( $checked ) ) {
                        continue;
                }
                if ( ccpatio_hub_is_throw_pillow_addon_sku( sanitize_text_field( wp_unslash( (string) $raw_sku ) ) ) ) {
                        $any_pillow = true;
                        break;
                }
        }
        if ( ! $any_pillow ) {
                return null;
        }
        $mode = isset( $_POST['ccpatio_pillow_fabric_mode'] )
                ? sanitize_text_field( wp_unslash( (string) $_POST['ccpatio_pillow_fabric_mode'] ) )
                : 'match';
        if ( 'accent' !== $mode ) {
                $mode = 'match';
        }
        $cushion = '';
        foreach ( array( 'ccpatio_cushion_fabric_label', 'wapf_cushion_label', 'ccpatio_fabric_label' ) as $k ) {
                if ( ! empty( $_POST[ $k ] ) ) {
                        $cushion = sanitize_text_field( wp_unslash( (string) $_POST[ $k ] ) );
                        if ( '' !== $cushion ) {
                                break;
                        }
                }
        }
        // Best-effort: first checked WAPF fabric-looking field label from POST.
        if ( '' === $cushion && ! empty( $_POST['wapf'] ) && is_array( $_POST['wapf'] ) ) {
                foreach ( $_POST['wapf'] as $val ) {
                        $s = sanitize_text_field( wp_unslash( is_array( $val ) ? (string) reset( $val ) : (string) $val ) );
                        if ( '' !== $s && ! preg_match( '/^(black|bone|gray|grey|beige|bronze|white)$/i', $s ) ) {
                                $cushion = $s;
                                break;
                        }
                }
        }
        if ( 'match' === $mode ) {
                $label = '' !== $cushion
                        ? sprintf( 'Match Cushion Fabric (%s)', $cushion )
                        : 'Match Cushion Fabric';
                return array(
                        'mode'  => 'match',
                        'sku'   => '',
                        'label' => $label,
                        'tier'  => '',
                );
        }
        $sku = isset( $_POST['ccpatio_pillow_fabric_sku'] )
                ? strtoupper( sanitize_text_field( wp_unslash( (string) $_POST['ccpatio_pillow_fabric_sku'] ) ) )
                : '';
        $label = isset( $_POST['ccpatio_pillow_fabric_label'] )
                ? sanitize_text_field( wp_unslash( (string) $_POST['ccpatio_pillow_fabric_label'] ) )
                : '';
        $tier = isset( $_POST['ccpatio_pillow_fabric_tier'] )
                ? sanitize_text_field( wp_unslash( (string) $_POST['ccpatio_pillow_fabric_tier'] ) )
                : '';
        foreach ( $cfg['fabrics'] as $f ) {
                if ( isset( $f['sku'] ) && $f['sku'] === $sku ) {
                        $label = $f['label'];
                        $tier = $f['tier'];
                        break;
                }
        }
        $display = ( '' !== $tier && '' !== $label ) ? ( $tier . ' — ' . $label ) : $label;
        return array(
                'mode'  => 'accent',
                'sku'   => $sku,
                'label' => $display,
                'tier'  => $tier,
        );
}

function ccpatio_hub_add_cart_item_addons( $cart_item_data, $product_id, $variation_id ) {
        if ( empty( $_POST['ccpatio_addons'] ) || ! is_array( $_POST['ccpatio_addons'] ) ) {
                return $cart_item_data;
        }
        $catalog = ccpatio_hub_read_product_addons( $product_id );
        if ( empty( $catalog ) ) {
                return $cart_item_data;
        }
        $posted_qty = isset( $_POST['ccpatio_addons_qty'] ) && is_array( $_POST['ccpatio_addons_qty'] )
                ? $_POST['ccpatio_addons_qty']
                : array();
        $posted_dekton = isset( $_POST['ccpatio_addons_dekton'] ) && is_array( $_POST['ccpatio_addons_dekton'] )
                ? $_POST['ccpatio_addons_dekton']
                : array();
        $posted_choice = isset( $_POST['ccpatio_addon_choice'] ) && is_array( $_POST['ccpatio_addon_choice'] )
                ? $_POST['ccpatio_addon_choice']
                : array();
        // Resolve variation SKU for per_arm (variable products).
        $arm_sku = '';
        $vid = absint( $variation_id );
        if ( $vid > 0 && function_exists( 'wc_get_product' ) ) {
                $var = wc_get_product( $vid );
                if ( $var && method_exists( $var, 'get_sku' ) ) {
                        $arm_sku = (string) $var->get_sku();
                }
        }
        if ( '' === $arm_sku && function_exists( 'wc_get_product' ) ) {
                $parent = wc_get_product( (int) $product_id );
                if ( $parent && method_exists( $parent, 'get_sku' ) ) {
                        $arm_sku = (string) $parent->get_sku();
                }
        }
        $selected = array();
        foreach ( $_POST['ccpatio_addons'] as $raw_sku => $checked ) {
                if ( empty( $checked ) ) {
                        continue;
                }
                $sku = strtoupper( sanitize_text_field( wp_unslash( (string) $raw_sku ) ) );
                if ( ! isset( $catalog[ $sku ] ) ) {
                        continue;
                }
                $row = $catalog[ $sku ];
                $is_per_arm = isset( $row['pricingMode'] ) && 'per_arm' === $row['pricingMode'];
                $unit = isset( $row['unitPrice'] ) ? (float) $row['unitPrice'] : (float) $row['priceDelta'];
                if ( $is_per_arm ) {
                        $qty = max( 0, (int) ccpatio_hub_arm_count_for_addon( $arm_sku ) );
                        // Armless: keep the selection recorded at $0 so ops can see the opt-in.
                        if ( $qty <= 0 ) {
                                $qty = 0;
                        }
                } elseif ( ccpatio_hub_addon_is_single_qty( $sku, $row ) ) {
                        // Arms / Casters / Frame Upgrade: hard-clamp to 1 even if POSTed qty=4.
                        $qty = 1;
                } else {
                        $qty = isset( $posted_qty[ $raw_sku ] ) ? (int) $posted_qty[ $raw_sku ] : 1;
                        $qty = max( 1, min( 6, $qty ) );
                }
                $dekton_sku = '';
                if ( ! empty( $row['requiresDektonFinish'] ) ) {
                        $raw_dkt = isset( $posted_dekton[ $raw_sku ] ) ? $posted_dekton[ $raw_sku ] : ( isset( $posted_dekton[ $sku ] ) ? $posted_dekton[ $sku ] : '' );
                        $dekton_sku = strtoupper( sanitize_text_field( wp_unslash( (string) $raw_dkt ) ) );
                        if ( '' === $dekton_sku ) {
                                // Block add-to-cart without the mandatory Dekton finish.
                                if ( function_exists( 'wc_add_notice' ) ) {
                                        wc_add_notice(
                                                sprintf(
                                                        /* translators: %s: add-on label */
                                                        __( 'Select a Dekton finish for %s before adding to cart.', 'ccpatio-hub-shipping' ),
                                                        $row['label']
                                                ),
                                                'error'
                                        );
                                }
                                continue;
                        }
                }
                $choice = '';
                if ( ! empty( $row['options'] ) && is_array( $row['options'] ) ) {
                        $raw_ch = isset( $posted_choice[ $raw_sku ] ) ? $posted_choice[ $raw_sku ] : ( isset( $posted_choice[ $sku ] ) ? $posted_choice[ $sku ] : '' );
                        $choice = sanitize_text_field( wp_unslash( (string) $raw_ch ) );
                        if ( ! in_array( $choice, $row['options'], true ) ) {
                                continue;
                        }
                }
                $entry = array(
                        'addonSku'        => $row['addonSku'],
                        'label'           => $row['label'],
                        'qty'             => $qty,
                        'unitPriceDelta'  => $unit,
                        'pricingMode'     => $is_per_arm ? 'per_arm' : 'flat',
                        'weightLb'        => (float) $row['weightLb'],
                        'katanaVariantId' => $row['katanaVariantId'],
                        'dektonSku'       => $dekton_sku ? $dekton_sku : null,
                );
                if ( '' !== $choice ) {
                        $entry['choice'] = $choice;
                }
                if ( ! empty( $row['qboItemSku'] ) ) {
                        $entry['qboItemSku'] = (string) $row['qboItemSku'];
                }
                $selected[] = $entry;
        }
        if ( ! empty( $selected ) ) {
                $cart_item_data['_ccpatio_addons_selected'] = $selected;
                // Include choice in hash so Gray vs Tan stay separate cart lines.
                $cart_item_data['_ccpatio_addons_key']      = md5( wp_json_encode( $selected ) );
        }
        $pillow = ccpatio_hub_resolve_posted_pillow_fabric( (int) $product_id );
        if ( is_array( $pillow ) ) {
                $cart_item_data['_ccpatio_pillow_fabric_mode']  = $pillow['mode'];
                $cart_item_data['_ccpatio_pillow_fabric_sku']   = $pillow['sku'];
                $cart_item_data['_ccpatio_pillow_fabric_label'] = $pillow['label'];
                $cart_item_data['_ccpatio_pillow_fabric_key']   = md5( wp_json_encode( $pillow ) );
        }
        return $cart_item_data;
}

/** v1.8.6 store_api_compat marker + no-op for Store API cart error hook registration. */
function ccpatio_hub_store_api_compat_noop() {
        // Intentionally empty — registration proves Store API (/wc/store/v1/cart) compatibility surface.
}

function ccpatio_hub_store_api_compat_passthrough( $value ) {
        return $value;
}

/**
 * v1.8.6 (P0-3): strip any previously applied Hub addon delta from the shared WC_Product
 * price before WAPF (prio ~20) runs — keeps Pass 1/2/3 of calculate_totals idempotent.
 */
function ccpatio_hub_unwind_hub_addon_delta( $cart ) {
        if ( is_admin() && ! defined( 'DOING_AJAX' ) && ! ( defined( 'REST_REQUEST' ) && REST_REQUEST ) ) {
                return;
        }
        if ( ! is_object( $cart ) || ! method_exists( $cart, 'get_cart' ) ) {
                return;
        }
        foreach ( $cart->get_cart() as $cart_item ) {
                if ( empty( $cart_item['data'] ) || ! is_object( $cart_item['data'] ) || ! method_exists( $cart_item['data'], 'set_price' ) ) {
                        continue;
                }
                $product = $cart_item['data'];
                $delta = 0.0;
                if ( method_exists( $product, 'get_meta' ) ) {
                        $delta = (float) $product->get_meta( '_ccpatio_hub_addon_delta', true );
                }
                if ( $delta <= 0 ) {
                        continue;
                }
                $edit = method_exists( $product, 'get_price' ) ? (float) $product->get_price( 'edit' ) : (float) $product->get_price();
                $product->set_price( max( 0, $edit - $delta ) );
                if ( method_exists( $product, 'update_meta_data' ) ) {
                        $product->update_meta_data( '_ccpatio_hub_addon_delta', 0 );
                }
        }
}

function ccpatio_hub_apply_addons_cart_pricing( $cart ) {
        if ( is_admin() && ! defined( 'DOING_AJAX' ) && ! ( defined( 'REST_REQUEST' ) && REST_REQUEST ) ) {
                return;
        }
        if ( ! is_object( $cart ) || ! method_exists( $cart, 'get_cart' ) ) {
                return;
        }
        foreach ( $cart->get_cart() as $cart_item_key => $cart_item ) {
                if ( empty( $cart_item['_ccpatio_addons_selected'] ) || ! is_array( $cart_item['_ccpatio_addons_selected'] ) ) {
                        continue;
                }
                if ( empty( $cart_item['data'] ) || ! is_object( $cart_item['data'] ) || ! method_exists( $cart_item['data'], 'set_price' ) ) {
                        continue;
                }
                $product = $cart_item['data'];
                $addons_delta = 0.0;
                foreach ( $cart_item['_ccpatio_addons_selected'] as $a ) {
                        if ( ! is_array( $a ) ) {
                                continue;
                        }
                        // per_arm may be 0 arms (armless) → $0; single-qty structural → 1; flat pillows 1–6.
                        $mode = isset( $a['pricingMode'] ) ? (string) $a['pricingMode'] : 'flat';
                        $aq = isset( $a['qty'] ) ? (int) $a['qty'] : 1;
                        $addon_sku = isset( $a['addonSku'] ) ? (string) $a['addonSku'] : '';
                        if ( 'per_arm' === $mode ) {
                                $aq = max( 0, $aq );
                        } elseif ( ccpatio_hub_addon_is_single_qty( $addon_sku, $a ) ) {
                                $aq = 1;
                        } else {
                                $aq = max( 1, min( 6, $aq ) );
                        }
                        $up = isset( $a['unitPriceDelta'] ) ? max( 0, (float) $a['unitPriceDelta'] ) : 0;
                        $addons_delta += $up * $aq;
                }
                // After priority-1 unwind, get_price('edit') is the WAPF-adjusted (or raw) pre-Hub price.
                $pre = method_exists( $product, 'get_price' ) ? (float) $product->get_price( 'edit' ) : (float) $product->get_price();
                if ( method_exists( $product, 'update_meta_data' ) ) {
                        $product->update_meta_data( '_ccpatio_hub_pre_price', $pre );
                        $product->update_meta_data( '_ccpatio_hub_addon_delta', $addons_delta );
                }
                $cart->cart_contents[ $cart_item_key ]['_ccpatio_base_price'] = $pre;
                $cart->cart_contents[ $cart_item_key ]['_ccpatio_addons_priced'] = md5( wp_json_encode( array( $pre, $addons_delta, $cart_item['_ccpatio_addons_selected'] ) ) );
                $product->set_price( $pre + $addons_delta );
        }
}

function ccpatio_hub_display_cart_item_addons( $item_data, $cart_item ) {
        if ( ! empty( $cart_item['_ccpatio_addons_selected'] ) && is_array( $cart_item['_ccpatio_addons_selected'] ) ) {
                foreach ( $cart_item['_ccpatio_addons_selected'] as $a ) {
                        if ( ! is_array( $a ) || empty( $a['label'] ) ) {
                                continue;
                        }
                        $mode = isset( $a['pricingMode'] ) ? (string) $a['pricingMode'] : 'flat';
                        $aq  = isset( $a['qty'] ) ? (int) $a['qty'] : 1;
                        $addon_sku = isset( $a['addonSku'] ) ? (string) $a['addonSku'] : '';
                        if ( 'per_arm' === $mode ) {
                                $aq = max( 0, $aq );
                        } elseif ( ccpatio_hub_addon_is_single_qty( $addon_sku, $a ) ) {
                                $aq = 1;
                        } else {
                                $aq = max( 1, min( 6, $aq ) );
                        }
                        $up  = isset( $a['unitPriceDelta'] ) ? (float) $a['unitPriceDelta'] : 0;
                        $tot = number_format( $up * $aq, 2 );
                        $choice = isset( $a['choice'] ) ? trim( (string) $a['choice'] ) : '';
                        $name = '' !== $choice ? ( (string) $a['label'] . ' — ' . $choice ) : (string) $a['label'];
                        $suffix = 'per_arm' === $mode ? sprintf( ' × %d arm(s) (+$%s)', $aq, $tot ) : sprintf( ' × %d (+$%s)', $aq, $tot );
                        $item_data[] = array(
                                'key'     => (string) $a['label'],
                                'display' => $name . $suffix,
                        );
                }
        }
        if ( ! empty( $cart_item['_ccpatio_pillow_fabric_label'] ) ) {
                $item_data[] = array(
                        'key'     => __( 'Throw Pillow Fabric', 'ccpatio-hub-shipping' ),
                        'display' => (string) $cart_item['_ccpatio_pillow_fabric_label'],
                );
        }
        return $item_data;
}

function ccpatio_hub_filter_swatches_by_profile( $surface_profile, $fabric_json, $powder_json, $dekton_json ) {
        $profile = trim( (string) $surface_profile );
        if ( 'Dekton Tabletop + Frame' === $profile ) {
                return array(
                        'fabric' => '[]',
                        'powder' => $powder_json,
                        'dekton' => $dekton_json,
                );
        }
        if ( 'Cushion Fabric Only' === $profile ) {
                return array(
                        'fabric' => $fabric_json,
                        'powder' => '[]',
                        'dekton' => '[]',
                );
        }
        if ( 'Frame Only' === $profile ) {
                return array(
                        'fabric' => '[]',
                        'powder' => $powder_json,
                        'dekton' => '[]',
                );
        }
        if ( 'Finish / Hardware Only [Heaters, Lamps, Pool]' === $profile ) {
                return array(
                        'fabric' => '[]',
                        'powder' => '[]',
                        'dekton' => '[]',
                );
        }
        return array(
                'fabric' => $fabric_json,
                'powder' => $powder_json,
                'dekton' => '[]',
        );
}

/** Phase A3: base-product Dekton required only for Dekton Tabletop + Frame. */
function ccpatio_hub_surface_profile_requires_dekton( $surface_profile ) {
        return 'Dekton Tabletop + Frame' === trim( (string) $surface_profile );
}

function ccpatio_hub_product_dekton_required( $product_id ) {
        $flag = get_post_meta( (int) $product_id, '_ccpatio_dekton_required', true );
        if ( '1' === (string) $flag || 1 === $flag || true === $flag ) {
                return true;
        }
        if ( '0' === (string) $flag || 0 === $flag || false === $flag ) {
                return false;
        }
        $profile = get_post_meta( (int) $product_id, '_ccpatio_surface_profile', true );
        return ccpatio_hub_surface_profile_requires_dekton( is_string( $profile ) ? $profile : '' );
}

/** Certified Hub 32 Dekton roster (Entzo display; SKU key DKT-EDORA). */
function ccpatio_hub32_dekton_roster() {
        return array(
                'DKT-ALDEM'  => 'Aldem',
                'DKT-EDORA'  => 'Entzo',
                'DKT-AURA'   => 'Aura',
                'DKT-LUMINA' => 'Lumina',
                'DKT-NILIUM' => 'Nilium',
                'DKT-STRATO' => 'Strato',
        );
}

function ccpatio_hub_hub32_dekton_json() {
        $rows = array();
        foreach ( ccpatio_hub32_dekton_roster() as $sku => $name ) {
                $rows[] = array(
                        'label'        => $name,
                        'display_name' => $name,
                        'name'         => $name,
                        'dekton_sku'   => $sku,
                        'sku'          => $sku,
                );
        }
        return wp_json_encode( $rows );
}

function ccpatio_hub_resolve_hub32_dekton_sku( $raw_sku, $raw_name = '' ) {
        $sku = strtoupper( trim( (string) $raw_sku ) );
        $aliases = array(
                'DKT-ALDEM' => 'DKT-ALDEM', 'DKT-EDORA' => 'DKT-EDORA', 'DKT-ENTZO' => 'DKT-EDORA',
                'DKT-AURA' => 'DKT-AURA', 'DKT-LUMINA' => 'DKT-LUMINA', 'DKT-NILIUM' => 'DKT-NILIUM', 'DKT-STRATO' => 'DKT-STRATO',
                'DEC-ALDEM' => 'DKT-ALDEM', 'DEC-EDORA' => 'DKT-EDORA', 'DEC-ENTZO' => 'DKT-EDORA',
                'DEC-AURA' => 'DKT-AURA', 'DEC-LUMINA' => 'DKT-LUMINA', 'DEC-NILIUM' => 'DKT-NILIUM', 'DEC-STRATO' => 'DKT-STRATO',
        );
        if ( '' !== $sku && isset( $aliases[ $sku ] ) ) {
                return $aliases[ $sku ];
        }
        if ( 0 === strpos( $sku, 'STN-DKT-' ) ) {
                $token = substr( $sku, 8 );
                if ( 0 === strpos( $token, 'ALD' ) ) { return 'DKT-ALDEM'; }
                if ( 0 === strpos( $token, 'EDO' ) || 0 === strpos( $token, 'ENT' ) ) { return 'DKT-EDORA'; }
                if ( 0 === strpos( $token, 'AUR' ) ) { return 'DKT-AURA'; }
                if ( 0 === strpos( $token, 'LUM' ) ) { return 'DKT-LUMINA'; }
                if ( 0 === strpos( $token, 'NIL' ) ) { return 'DKT-NILIUM'; }
                if ( 0 === strpos( $token, 'STR' ) ) { return 'DKT-STRATO'; }
        }
        $name = strtolower( trim( (string) $raw_name ) );
        if ( '' === $name ) {
                $name = strtolower( trim( (string) $raw_sku ) );
        }
        $name = trim( (string) preg_replace( '/\\s*\\([+-]?\\$[0-9,.]+\\)\\s*$/', '', $name ) );
        $name = trim( (string) preg_replace( '/^dekton\\s+/i', '', $name ) );
        $by_name = array(
                'aldem' => 'DKT-ALDEM', 'entzo' => 'DKT-EDORA', 'edora' => 'DKT-EDORA',
                'aura' => 'DKT-AURA', 'lumina' => 'DKT-LUMINA', 'nilium' => 'DKT-NILIUM', 'strato' => 'DKT-STRATO',
        );
        return isset( $by_name[ $name ] ) ? $by_name[ $name ] : '';
}

/**
 * Strip drifted Adami/Cirrus/Edora/Bromo/Sirocco/Olimpo display sets; rewrite to Hub 32.
 * When $force_full_roster, always emit all 6 certified stones (tabletop products).
 */
function ccpatio_hub_sanitize_dekton_swatches_json( $json, $force_full_roster = false ) {
        if ( $force_full_roster ) {
                return ccpatio_hub_hub32_dekton_json();
        }
        $raw = trim( (string) $json );
        if ( '' === $raw || '[]' === $raw ) {
                return '[]';
        }
        $decoded = json_decode( $raw, true );
        if ( ! is_array( $decoded ) ) {
                return '[]';
        }
        $roster = ccpatio_hub32_dekton_roster();
        $seen   = array();
        $out    = array();
        foreach ( $decoded as $row ) {
                if ( ! is_array( $row ) ) {
                        continue;
                }
                $raw_sku  = ! empty( $row['dekton_sku'] ) ? (string) $row['dekton_sku'] : ( ! empty( $row['sku'] ) ? (string) $row['sku'] : '' );
                $raw_name = ! empty( $row['display_name'] ) ? (string) $row['display_name'] : ( ! empty( $row['label'] ) ? (string) $row['label'] : ( ! empty( $row['name'] ) ? (string) $row['name'] : '' ) );
                $canon    = ccpatio_hub_resolve_hub32_dekton_sku( $raw_sku, $raw_name );
                if ( '' === $canon || isset( $seen[ $canon ] ) || ! isset( $roster[ $canon ] ) ) {
                        continue;
                }
                $seen[ $canon ] = true;
                $out[] = array(
                        'label'        => $roster[ $canon ],
                        'display_name' => $roster[ $canon ],
                        'name'         => $roster[ $canon ],
                        'dekton_sku'   => $canon,
                        'sku'          => $canon,
                );
        }
        return wp_json_encode( $out );
}

function ccpatio_hub_dekton_options_for_product( $product_id ) {
        $json = get_post_meta( (int) $product_id, 'acf_dekton_swatches_json', true );
        $sanitized = ccpatio_hub_sanitize_dekton_swatches_json( is_string( $json ) ? $json : '[]', false );
        $decoded = json_decode( $sanitized, true );
        $opts = array();
        if ( is_array( $decoded ) && ! empty( $decoded ) ) {
                foreach ( $decoded as $row ) {
                        if ( ! is_array( $row ) ) {
                                continue;
                        }
                        $sku = ! empty( $row['dekton_sku'] ) ? (string) $row['dekton_sku'] : ( ! empty( $row['sku'] ) ? (string) $row['sku'] : '' );
                        $name = ! empty( $row['display_name'] ) ? (string) $row['display_name'] : ( ! empty( $row['label'] ) ? (string) $row['label'] : $sku );
                        if ( '' !== $sku ) {
                                $opts[ $sku ] = $name;
                        }
                }
        }
        if ( empty( $opts ) ) {
                $opts = ccpatio_hub32_dekton_roster();
        }
        return $opts;
}

/**
 * v1.8.19-rc2 (T1-6): base Dekton can only be required when the product actually offers a base Dekton /
 * tabletop choice. #28335 Ripple Table (FIN-TJM-TAB, molded Tenjam) carries _ccpatio_dekton_required=1
 * while its only field is the Tenjam finish grid, so "Select a Dekton finish" could never be satisfied.
 * A choice exists when the product (or its parent) has a WAPF Dekton / tabletop field, when the submitted
 * form carries a base Dekton / tabletop key, or when a product attribute is named Dekton / Tabletop.
 * An unknown product id keeps the requirement (fail closed).
 */
function ccpatio_hub_product_has_base_dekton_choice( $product_id ) {
        $pid = (int) $product_id;
        if ( $pid <= 0 ) {
                return true;
        }
        if ( ccpatio_hub_product_has_wapf_dekton_fields( $pid ) ) {
                return true;
        }
        foreach ( array_keys( $_POST ) as $key ) {
                $lk = strtolower( (string) $key );
                if ( 0 === strpos( $lk, 'ccpatio_addons' ) ) {
                        continue;
                }
                if ( false !== strpos( $lk, 'dekton' ) || false !== strpos( $lk, 'tabletop' ) ) {
                        return true;
                }
        }
        $product = function_exists( 'wc_get_product' ) ? wc_get_product( $pid ) : null;
        if ( is_object( $product ) && method_exists( $product, 'get_attributes' ) ) {
                $attributes = $product->get_attributes();
                if ( is_array( $attributes ) ) {
                        foreach ( array_keys( $attributes ) as $name ) {
                                if ( preg_match( '/dekton|table[\\s_-]*top/i', (string) $name ) ) {
                                        return true;
                                }
                        }
                }
        }
        return false;
}

/**
 * Phase A3 storefront: when base Dekton is not required, strip required attrs from
 * theme/ACF Dekton fields and hide until a requiresDektonFinish add-on is checked.
 *
 * v1.8.4: NEVER climb to / hide .wapf-wrapper, form.cart, or the Elementor
 * woocommerce-product-add-to-cart widget. Live simple products such as
 * bravada-swivel-chair embed "Dekton Sidearm" inside WAPF; the v1.8.3 root walker
 * matched that label, selected the entire ATC Elementor widget, and set
 * style.display=none — collapsing Powder/Fabric/Pillow finish swatches to 0×0.
 */
function ccpatio_hub_conditional_dekton_storefront_ui() {
        global $product;
        if ( ! is_object( $product ) || ! method_exists( $product, 'get_id' ) ) {
                return;
        }
        $product_id = (int) $product->get_id();
        // v1.8.19-rc2 (T1-6): "1" only when a base Dekton choice exists on this product. When the Hub flag is
        // set without one (#28335 Ripple Table), data-base-meta="1" lets the script below still require a
        // theme-rendered Dekton field if it finds one inside the cart form.
        $meta_required = ccpatio_hub_product_dekton_required( $product_id );
        $has_choice    = $meta_required && ccpatio_hub_product_has_base_dekton_choice( $product_id );
        $base_required = ( $meta_required && $has_choice ) ? '1' : '0';
        echo '<div class="ccpatio-conditional-dekton" data-base-required="' . esc_attr( $base_required ) . '"' . ( ( $meta_required && ! $has_choice ) ? ' data-base-meta="1"' : '' ) . ' style="display:none;" aria-hidden="true"></div>';
        // v1.8.18: dektonRoots() searches ONLY inside form.cart / .wapf-wrapper and never climbs into the
        // product-info accordion (.product-item__accordion / .e-n-accordion-item), so the Dekton® panel
        // can never be hidden. WAPF finish fields stay untouchable.
        echo '<script>(function(){var marker=document.currentScript&&document.currentScript.previousElementSibling;if(!marker)return;var base=marker.getAttribute("data-base-required")==="1";'
                . 'var ACCORDION=".product-item__accordion,.e-n-accordion,.e-n-accordion-item,.elementor-widget-n-accordion,.elementor-widget-nested-accordion,.elementor-accordion,.elementor-toggle";'
                . 'function isHubAddonUi(el){return !!(el&&el.closest&&(el.closest(".ccpatio-storefront-addons")||el.closest(".ccpatio-addon-dekton")||el.closest(".ccpatio-conditional-dekton")));}'
                . 'function isWapfFinishUi(el){return !!(el&&el.closest&&(el.closest(".wapf-field-container")||el.closest(".wapf-swatch")));}'
                . 'function inAccordion(el){return !!(el&&el.closest&&el.closest(ACCORDION));}'
                . 'function isAtcShell(el){if(!el||!el.classList)return false;if(el.classList.contains("elementor-widget-woocommerce-product-add-to-cart"))return true;return /product__item-add-to-cart/.test((el.className||"").toString());}'
                . 'function isProtectedApf(el){return !!(el&&(isWapfFinishUi(el)||isAtcShell(el)||(el.matches&&el.matches("form.cart,.wapf-wrapper,.wapf,.elementor-add-to-cart"))));}'
                . 'function scopes(){var out=[];document.querySelectorAll("form.cart,.wapf-wrapper").forEach(function(s){if(!inAccordion(s)&&out.indexOf(s)<0)out.push(s);});return out;}'
                . 'function dektonRoots(){var roots=[];scopes().forEach(function(scope){scope.querySelectorAll("label,legend,h2,h3,h4,p,span,strong,div").forEach(function(el){if(isHubAddonUi(el)||isWapfFinishUi(el)||inAccordion(el))return;var t=(el.childNodes&&el.childNodes.length===1?(el.textContent||""):(el.childNodes[0]&&el.childNodes[0].textContent)||(el.textContent||"")).trim();if(!/^dekton\\b/i.test(t)&&!/\\bdekton\\s*\\*/i.test(t))return;var root=el.closest(".acf-field,.swatch-wrapper,.variable-items-wrapper,.form-row,fieldset");if(!root||root===scope||!scope.contains(root)||isHubAddonUi(root)||isProtectedApf(root)||inAccordion(root))return;if(roots.indexOf(root)<0)roots.push(root);});});return roots;}'
                . 'function setThemeDektonRequired(on,roots){roots.forEach(function(root){root.querySelectorAll("input,select,textarea").forEach(function(el){if(isHubAddonUi(el)||isProtectedApf(el))return;if(on){el.setAttribute("required","required");el.setAttribute("aria-required","true");}else{el.removeAttribute("required");el.removeAttribute("aria-required");el.required=false;}});});}'
                . 'function sync(){var roots=dektonRoots();if(!base&&roots.length&&marker.getAttribute("data-base-meta")==="1"){base=true;marker.setAttribute("data-base-required","1");}roots.forEach(function(el){el.style.display=base?"":"none";});setThemeDektonRequired(base,roots);}'
                . 'sync();if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",sync);}})();</script>';
}

/**
 * Phase A3 ATC: block only when base tabletop Dekton is required without a pick,
 * or when a requiresDektonFinish add-on is checked without its Dekton finish.
 * Bravada Daybed (base not required) may ATC with Fly Table unchecked.
 */
function ccpatio_hub_validate_conditional_dekton( $passed, $product_id, $quantity ) {
        unset( $quantity );
        if ( ! $passed ) {
                return $passed;
        }
        $product_id = (int) $product_id;
        // v1.8.19-rc2 (T1-6): enforced only when the product offers a base Dekton choice at all.
        if ( ccpatio_hub_product_dekton_required( $product_id ) && ccpatio_hub_product_has_base_dekton_choice( $product_id ) ) {
                $found = ccpatio_hub_posted_base_dekton_sku( $product_id );
                // v1.8.3 resilience: when product has WAPF Dekton fields and the shopper picked a
                // non-empty, non-"0" choice, never block ATC even if a newly added APF stone label
                // is not yet in the static Hub32 list.
                if ( '' === $found && ccpatio_hub_product_has_wapf_dekton_fields( $product_id ) ) {
                        $wapf_choice = ccpatio_hub_resolve_posted_wapf_dekton_choice( $product_id );
                        if ( '' !== $wapf_choice ) {
                                $found = $wapf_choice;
                        }
                }
                if ( '' === $found ) {
                        if ( function_exists( 'wc_add_notice' ) ) {
                                wc_add_notice(
                                        __( 'Select a Dekton finish before adding this table to cart.', 'ccpatio-hub-shipping' ),
                                        'error'
                                );
                        }
                        return false;
                }
        }
        // Add-on Dekton is enforced in ccpatio_hub_add_cart_item_addons (notice + skip).
        // Also hard-block ATC when a Dekton-required add-on is checked without finish.
        if ( empty( $_POST['ccpatio_addons'] ) || ! is_array( $_POST['ccpatio_addons'] ) ) {
                return $passed;
        }
        $catalog = ccpatio_hub_read_product_addons( $product_id );
        $posted_dekton = isset( $_POST['ccpatio_addons_dekton'] ) && is_array( $_POST['ccpatio_addons_dekton'] )
                ? $_POST['ccpatio_addons_dekton']
                : array();
        foreach ( $_POST['ccpatio_addons'] as $raw_sku => $checked ) {
                if ( empty( $checked ) ) {
                        continue;
                }
                $sku = strtoupper( sanitize_text_field( wp_unslash( (string) $raw_sku ) ) );
                if ( ! isset( $catalog[ $sku ] ) || empty( $catalog[ $sku ]['requiresDektonFinish'] ) ) {
                        continue;
                }
                $raw_dkt = isset( $posted_dekton[ $raw_sku ] ) ? $posted_dekton[ $raw_sku ] : ( isset( $posted_dekton[ $sku ] ) ? $posted_dekton[ $sku ] : '' );
                $dekton_sku = strtoupper( sanitize_text_field( wp_unslash( (string) $raw_dkt ) ) );
                if ( '' === $dekton_sku ) {
                        if ( function_exists( 'wc_add_notice' ) ) {
                                wc_add_notice(
                                        sprintf(
                                                /* translators: %s: add-on label */
                                                __( 'Select a Dekton finish for %s before adding to cart.', 'ccpatio-hub-shipping' ),
                                                $catalog[ $sku ]['label']
                                        ),
                                        'error'
                                );
                        }
                        return false;
                }
        }
        return $passed;
}

/**
 * Phase A4: canonicalize powder swatch JSON labels to Bone / Bronze / etc.
 *
 * @param string $json
 * @return string
 */
function ccpatio_hub_sanitize_powder_swatches_json( $json ) {
        $raw = is_string( $json ) ? trim( $json ) : '[]';
        if ( '' === $raw || '[]' === $raw ) {
                return '[]';
        }
        $parsed = json_decode( $raw, true );
        if ( ! is_array( $parsed ) ) {
                return '[]';
        }
        $name_to_sku = array(
                'black'             => 'PWD-BLACK',
                'white'             => 'PWD-WHITE',
                'bronze'            => 'PWD-OIL-RUB-BRONZE',
                'oil rubbed bronze' => 'PWD-OIL-RUB-BRONZE',
                'oil rub bronze'    => 'PWD-OIL-RUB-BRONZE',
                'beige'             => 'PWD-LITE-BEIGE',
                'lite beige'        => 'PWD-LITE-BEIGE',
                'bone'              => 'PWD-BONE',
                'bone powder'       => 'PWD-BONE',
                'bone powder coat'  => 'PWD-BONE',
                'gray'              => 'PWD-FANUC-GRAY',
                'grey'              => 'PWD-FANUC-GRAY',
                'fanuc gray'        => 'PWD-FANUC-GRAY',
        );
        $sku_to_label = array(
                'PWD-BLACK'          => 'Black',
                'PWD-WHITE'          => 'White',
                'PWD-OIL-RUB-BRONZE' => 'Bronze',
                'PWD-LITE-BEIGE'     => 'Beige',
                'PWD-BONE'           => 'Bone',
                'PWD-FANUC-GRAY'     => 'Gray',
                'PWD-BRONZE'         => 'Bronze',
                'PWD-BEIGE'          => 'Beige',
                'PWD-WILD-RICE'      => 'White',
        );
        $sku_alias = array(
                'PWD-BRONZE'    => 'PWD-OIL-RUB-BRONZE',
                'PWD-BEIGE'     => 'PWD-LITE-BEIGE',
                'PWD-WILD-RICE' => 'PWD-WHITE',
        );
        $seen = array();
        $out  = array();
        foreach ( $parsed as $row ) {
                if ( ! is_array( $row ) ) {
                        continue;
                }
                $raw_sku = isset( $row['powder_sku'] ) ? strtoupper( trim( (string) $row['powder_sku'] ) ) : ( isset( $row['sku'] ) ? strtoupper( trim( (string) $row['sku'] ) ) : '' );
                $raw_name = '';
                foreach ( array( 'label', 'display_name', 'displayName', 'name' ) as $nk ) {
                        if ( ! empty( $row[ $nk ] ) && is_string( $row[ $nk ] ) ) {
                                $raw_name = strtolower( trim( (string) $row[ $nk ] ) );
                                break;
                        }
                }
                $canonical = '';
                if ( '' !== $raw_sku ) {
                        $canonical = isset( $sku_alias[ $raw_sku ] ) ? $sku_alias[ $raw_sku ] : ( isset( $sku_to_label[ $raw_sku ] ) ? $raw_sku : '' );
                }
                if ( '' === $canonical && '' !== $raw_name && isset( $name_to_sku[ $raw_name ] ) ) {
                        $canonical = $name_to_sku[ $raw_name ];
                }
                if ( '' === $canonical || isset( $seen[ $canonical ] ) ) {
                        continue;
                }
                $seen[ $canonical ] = true;
                $label = isset( $sku_to_label[ $canonical ] ) ? $sku_to_label[ $canonical ] : $canonical;
                $next = array(
                        'label'       => $label,
                        'display_name'=> $label,
                        'name'        => $label,
                        'powder_sku'  => $canonical,
                        'sku'         => $canonical,
                        'family'      => 'powder',
                );
                if ( isset( $row['color'] ) && is_string( $row['color'] ) ) {
                        $next['color'] = $row['color'];
                }
                if ( array_key_exists( 'image_url', $row ) ) {
                        $next['image_url'] = $row['image_url'];
                }
                $out[] = $next;
        }
        return wp_json_encode( array_values( $out ) );
}

/**
 * Phase A4: read fabric swatch rows from product meta (family-tagged Hub JSON).
 *
 * @param int $product_id
 * @return array<int,array{sku:string,label:string,family:string,color:string,image_url:string}>
 */
function ccpatio_hub_fabric_options_for_product( $product_id ) {
        $json = get_post_meta( (int) $product_id, 'acf_fabric_swatches_json', true );
        $parsed = json_decode( is_string( $json ) ? $json : '[]', true );
        if ( ! is_array( $parsed ) ) {
                return array();
        }
        $out = array();
        foreach ( $parsed as $row ) {
                if ( ! is_array( $row ) ) {
                        continue;
                }
                $sku = isset( $row['fabric_sku'] ) ? strtoupper( trim( (string) $row['fabric_sku'] ) ) : ( isset( $row['sku'] ) ? strtoupper( trim( (string) $row['sku'] ) ) : '' );
                if ( '' === $sku || 0 !== strpos( $sku, 'FAB-' ) ) {
                        continue;
                }
                $label = '';
                foreach ( array( 'label', 'display_name', 'displayName', 'name' ) as $nk ) {
                        if ( ! empty( $row[ $nk ] ) && is_string( $row[ $nk ] ) ) {
                                $label = trim( (string) $row[ $nk ] );
                                break;
                        }
                }
                if ( '' === $label ) {
                        $label = $sku;
                }
                $family = isset( $row['family'] ) ? strtolower( trim( (string) $row['family'] ) ) : '';
                if ( 'ultraleather' !== $family ) {
                        $family = 'sunbrella';
                }
                $out[] = array(
                        'sku'       => $sku,
                        'label'     => $label,
                        'family'    => $family,
                        'color'     => isset( $row['color'] ) ? (string) $row['color'] : '#CCCCCC',
                        'image_url' => isset( $row['image_url'] ) && is_string( $row['image_url'] ) ? (string) $row['image_url'] : '',
                );
        }
        return $out;
}

/**
 * v1.8.2: Hub curated E-Commerce fabric labels (16 Sunbrella + 4 Ultraleather).
 * Used to prune unpruned WAPF image-swatch extras such as "Shelter White".
 */
function ccpatio_hub_ecommerce_fabric_allowlist() {
        return array(
                'sunbrella'    => array(
                        'canvas white',
                        'canvas black',
                        'canvas henna',
                        'canvas navy',
                        'ritsy nectar',
                        'ritsy rosemary',
                        'metamorphic cloud',
                        'heritage papyrus',
                        'cabana classic',
                        'shelter linen',
                        'posh sapphire',
                        'crush ash',
                        'dumont stucco',
                        'rue coastal',
                        'precise fawn',
                        'kindle silk',
                ),
                'ultraleather' => array(
                        'beacon',
                        'snowcap',
                        'black moor',
                        'savanna',
                ),
        );
}

function ccpatio_hub_normalize_fabric_choice_label( $label ) {
        $s = strtolower( trim( wp_strip_all_tags( html_entity_decode( (string) $label, ENT_QUOTES, 'UTF-8' ) ) ) );
        // v1.8.6: strip (+$12.00) / (-$5) price suffixes before allowlist match (P1-22).
        $s = preg_replace( '/\\s*\\([+-]?\\$[0-9,.]+\\)\\s*$/', '', $s );
        $s = preg_replace( '/\\s*\\([cp]\\)\\s*$/i', '', $s );
        $s = str_replace( array( '®', '  ' ), array( '', ' ' ), $s );
        $s = preg_replace( '/\\s+/', ' ', $s );
        $s = preg_replace( '/\\britzy\\b/', 'ritsy', $s );
        $s = preg_replace( '/\\bsnow\\s*cap\\b/', 'snowcap', $s );
        return trim( (string) $s );
}

/**
 * v1.8.2: FIN-TJM-* / 3P-* molded / third-party SKUs never render Hub Fabric *.
 */
function ccpatio_hub_is_molded_third_party_sku( $sku ) {
        $s = strtoupper( trim( (string) $sku ) );
        if ( '' === $s ) {
                return false;
        }
        return ( 0 === strpos( $s, 'FIN-TJM-' ) || 0 === strpos( $s, '3P-' ) );
}

/**
 * v1.8.2: surface profiles that must never show Hub Sunbrella/Ultraleather Fabric *.
 */
function ccpatio_hub_surface_profile_blocks_fabric_ui( $surface_profile ) {
        $profile = trim( (string) $surface_profile );
        return in_array(
                $profile,
                array(
                        'Finish / Hardware Only [Heaters, Lamps, Pool]',
                        'Frame Only',
                        'Dekton Tabletop + Frame',
                ),
                true
        );
}

/**
 * v1.8.2: prune per-product _wapf_fieldgroup Sunbrella/Ultraleather image-swatch
 * choices down to the Hub curated roster. Leaves Tenjam resin / Frame fields alone.
 */
function ccpatio_hub_prune_wapf_fabrics_to_hub_roster( $product_id ) {
        $pid = (int) $product_id;
        if ( $pid <= 0 ) {
                return false;
        }
        $group = get_post_meta( $pid, '_wapf_fieldgroup', true );
        if ( is_string( $group ) && '' !== trim( $group ) ) {
                $maybe = function_exists( 'maybe_unserialize' ) ? maybe_unserialize( $group ) : @unserialize( $group );
                if ( is_array( $maybe ) ) {
                        $group = $maybe;
                } else {
                        $decoded = json_decode( $group, true );
                        if ( is_array( $decoded ) ) {
                                $group = $decoded;
                        }
                }
        }
        if ( ! is_array( $group ) || empty( $group['fields'] ) || ! is_array( $group['fields'] ) ) {
                return false;
        }
        $allow = ccpatio_hub_ecommerce_fabric_allowlist();
        $changed = false;
        foreach ( $group['fields'] as $fi => $field ) {
                if ( ! is_array( $field ) ) {
                        continue;
                }
                $label = isset( $field['label'] ) ? strtolower( html_entity_decode( (string) $field['label'], ENT_QUOTES, 'UTF-8' ) ) : '';
                $type  = isset( $field['type'] ) ? (string) $field['type'] : '';
                if ( 'radio' === $type ) {
                        continue;
                }
                $family = null;
                if ( false !== strpos( $label, 'sunbrella' ) && false === strpos( $label, 'ultraleather' ) ) {
                        $family = 'sunbrella';
                } elseif ( false !== strpos( $label, 'ultraleather' ) ) {
                        $family = 'ultraleather';
                }
                if ( null === $family ) {
                        continue;
                }
                if ( empty( $field['options']['choices'] ) || ! is_array( $field['options']['choices'] ) ) {
                        continue;
                }
                $allowed = isset( $allow[ $family ] ) ? $allow[ $family ] : array();
                $kept    = array();
                foreach ( $field['options']['choices'] as $choice ) {
                        if ( ! is_array( $choice ) ) {
                                continue;
                        }
                        $clabel = isset( $choice['label'] ) ? (string) $choice['label'] : '';
                        $norm   = ccpatio_hub_normalize_fabric_choice_label( $clabel );
                        if ( in_array( $norm, $allowed, true ) ) {
                                $kept[] = $choice;
                        } else {
                                $changed = true;
                        }
                }
                // v1.8.6 (P1-22): never prune a required WAPF field down to 0 choices.
                $is_required = ! empty( $field['required'] ) || ! empty( $field['options']['required'] );
                if ( empty( $kept ) && ! empty( $field['options']['choices'] ) && $is_required ) {
                        continue;
                }
                if ( empty( $kept ) && ! empty( $field['options']['choices'] ) ) {
                        // Non-required: still refuse zero-choice wipe (ATC / empty swatch risk).
                        continue;
                }
                if ( count( $kept ) !== count( $field['options']['choices'] ) ) {
                        $group['fields'][ $fi ]['options']['choices'] = array_values( $kept );
                        $changed = true;
                }
        }
        if ( ! $changed ) {
                return false;
        }
        update_post_meta( $pid, '_wapf_fieldgroup', $group );
        return true;
}

/**
 * v1.8.4: Normalize a raw WAPF fieldgroup payload (serialized, JSON, or array).
 */
function ccpatio_hub_normalize_wapf_group_payload( $group ) {
        if ( is_string( $group ) && '' !== trim( $group ) ) {
                $maybe = function_exists( 'maybe_unserialize' ) ? maybe_unserialize( $group ) : @unserialize( $group );
                if ( is_array( $maybe ) ) {
                        $group = $maybe;
                } else {
                        $decoded = json_decode( $group, true );
                        if ( is_array( $decoded ) ) {
                                $group = $decoded;
                        }
                }
        }
        return is_array( $group ) ? $group : null;
}

/**
 * v1.8.4: True when fields[] contains a fabric / Sunbrella / Ultraleather / cushion label.
 */
function ccpatio_hub_wapf_group_has_fabric_fields( $group ) {
        if ( ! is_array( $group ) || empty( $group['fields'] ) || ! is_array( $group['fields'] ) ) {
                return false;
        }
        foreach ( $group['fields'] as $field ) {
                if ( ! is_array( $field ) ) {
                        continue;
                }
                $label = isset( $field['label'] ) ? (string) $field['label'] : '';
                if ( preg_match( '/\\b(fabric|fabrics|sunbrella|ultraleather|cushion|upholstery)\\b/i', $label ) ) {
                        return true;
                }
                if ( ! empty( $field['options']['choices'] ) && is_array( $field['options']['choices'] ) ) {
                        foreach ( $field['options']['choices'] as $choice ) {
                                $clabel = is_array( $choice ) && isset( $choice['label'] ) ? (string) $choice['label'] : '';
                                if ( preg_match( '/\\b(sunbrella|ultraleather|fabric)\\b/i', $clabel ) ) {
                                        return true;
                                }
                        }
                }
        }
        return false;
}

/**
 * v1.8.4: True when the product (or its parent) carries any local _wapf_fieldgroup payload.
 */
function ccpatio_hub_product_has_any_wapf_fieldgroup( $product_id ) {
        $group = ccpatio_hub_get_wapf_fieldgroup( $product_id );
        return is_array( $group ) && ! empty( $group['fields'] ) && is_array( $group['fields'] );
}

/**
 * v1.8.4: True when a published global APF field group (wapf_product CPT) carries fabric
 * labels AND appears to apply to $product_id (rule payload mentions the id, or type=all).
 * Global rule-assigned groups do not live in product _wapf_fieldgroup postmeta.
 */
function ccpatio_hub_product_matches_global_wapf_fabric_group( $product_id ) {
        $pid = (int) $product_id;
        if ( $pid <= 0 || ! function_exists( 'get_posts' ) ) {
                return false;
        }
        $ids = get_posts(
                array(
                        'post_type'      => 'wapf_product',
                        'post_status'    => 'publish',
                        'posts_per_page' => 40,
                        'fields'         => 'ids',
                        'no_found_rows'  => true,
                )
        );
        if ( empty( $ids ) || ! is_array( $ids ) ) {
                return false;
        }
        foreach ( $ids as $gid ) {
                foreach ( array( '_wapf_fieldgroup', 'wapf_fieldgroup', 'fieldgroup' ) as $key ) {
                        $raw   = get_post_meta( (int) $gid, $key, true );
                        $group = ccpatio_hub_normalize_wapf_group_payload( $raw );
                        if ( ! ccpatio_hub_wapf_group_has_fabric_fields( $group ) ) {
                                continue;
                        }
                        $blob = is_string( $raw ) ? $raw : ( function_exists( 'wp_json_encode' ) ? wp_json_encode( $group ) : '' );
                        if ( ! is_string( $blob ) || '' === $blob ) {
                                continue;
                        }
                        // Best-effort rule match: explicit product id, or an "all products" style rule.
                        if ( false !== strpos( $blob, '"' . $pid . '"' ) || false !== strpos( $blob, ':' . $pid . ',' ) || false !== strpos( $blob, ':' . $pid . '}' ) ) {
                                return true;
                        }
                        if ( preg_match( '/"type"\\s*:\\s*"all"/i', $blob ) || preg_match( '/s:3:"all"/', $blob ) ) {
                                return true;
                        }
                }
        }
        return false;
}

/**
 * v1.7.2: Detect whether the product already defines WAPF fabric/upholstery fields
 * in _wapf_fieldgroup so the Hub interactive fabric picker and ATC validator
 * auto-yield instead of rendering a duplicate 3rd required "Fabric *" field.
 * v1.8.4: parent fallback for variations; global wapf_product groups handled in should_yield.
 */
function ccpatio_hub_product_has_wapf_fabric_fields( $product_id ) {
        $group = ccpatio_hub_normalize_wapf_group_payload( get_post_meta( (int) $product_id, '_wapf_fieldgroup', true ) );
        if ( ccpatio_hub_wapf_group_has_fabric_fields( $group ) ) {
                return true;
        }
        // Parent fallback for variations.
        if ( function_exists( 'wp_get_post_parent_id' ) ) {
                $parent_id = (int) wp_get_post_parent_id( (int) $product_id );
                if ( $parent_id > 0 ) {
                        $parent_group = ccpatio_hub_normalize_wapf_group_payload( get_post_meta( $parent_id, '_wapf_fieldgroup', true ) );
                        if ( ccpatio_hub_wapf_group_has_fabric_fields( $parent_group ) ) {
                                return true;
                        }
                }
        }
        return false;
}

/**
 * v1.8.3: Load and normalize a product's _wapf_fieldgroup meta array (unserialize or JSON).
 * Falls back to parent product when given a variation ID.
 */
function ccpatio_hub_get_wapf_fieldgroup( $product_id ) {
        $pid = (int) $product_id;
        if ( $pid <= 0 ) {
                return null;
        }
        $group = get_post_meta( $pid, '_wapf_fieldgroup', true );
        if ( empty( $group ) && function_exists( 'wp_get_post_parent_id' ) ) {
                $parent_id = (int) wp_get_post_parent_id( $pid );
                if ( $parent_id > 0 ) {
                        $group = get_post_meta( $parent_id, '_wapf_fieldgroup', true );
                }
        }
        if ( is_string( $group ) && '' !== trim( $group ) ) {
                $maybe = function_exists( 'maybe_unserialize' ) ? maybe_unserialize( $group ) : @unserialize( $group );
                if ( is_array( $maybe ) ) {
                        $group = $maybe;
                } else {
                        $decoded = json_decode( $group, true );
                        if ( is_array( $decoded ) ) {
                                $group = $decoded;
                        }
                }
        }
        if ( ! is_array( $group ) ) {
                return null;
        }
        if ( ! empty( $group['fields'] ) && is_array( $group['fields'] ) ) {
                return $group;
        }
        $merged_fields = array();
        foreach ( $group as $entry ) {
                if ( is_array( $entry ) && ! empty( $entry['fields'] ) && is_array( $entry['fields'] ) ) {
                        foreach ( $entry['fields'] as $f ) {
                                $merged_fields[] = $f;
                        }
                }
        }
        if ( ! empty( $merged_fields ) ) {
                return array( 'fields' => $merged_fields );
        }
        return null;
}

/**
 * v1.8.3: True when a WAPF field label represents a Dekton / stone / tabletop selector.
 */
function ccpatio_hub_is_wapf_dekton_field_label( $label ) {
        $clean = html_entity_decode( (string) $label, ENT_QUOTES, 'UTF-8' );
        // v1.8.5: "Dekton Sidearm" is an optional add-on checkbox, not a stone finish field.
        if ( preg_match( '/dekton\\s*side\\s*arm/i', $clean ) ) {
                return false;
        }
        return (bool) preg_match( '/\\b(dekton|stone\\s*top|table\\s*top|tabletop|ceramic\\s*top)\\b/i', $clean );
}

/**
 * v1.8.3: Detect whether the product defines WAPF Dekton / stone / tabletop fields
 * in _wapf_fieldgroup (mirrors ccpatio_hub_product_has_wapf_fabric_fields).
 */
function ccpatio_hub_product_has_wapf_dekton_fields( $product_id ) {
        $group = ccpatio_hub_get_wapf_fieldgroup( $product_id );
        if ( ! is_array( $group ) || empty( $group['fields'] ) || ! is_array( $group['fields'] ) ) {
                return false;
        }
        foreach ( $group['fields'] as $field ) {
                if ( ! is_array( $field ) ) {
                        continue;
                }
                $label = isset( $field['label'] ) ? (string) $field['label'] : '';
                if ( ccpatio_hub_is_wapf_dekton_field_label( $label ) ) {
                        return true;
                }
        }
        return false;
}

/**
 * v1.8.3: Extract non-empty, non-"0" scalar values from a $_POST['wapf'] entry.
 */
function ccpatio_hub_extract_wapf_posted_values( $raw ) {
        $out   = array();
        $items = is_array( $raw ) ? $raw : array( $raw );
        foreach ( $items as $item ) {
                if ( is_array( $item ) ) {
                        foreach ( ccpatio_hub_extract_wapf_posted_values( $item ) as $nested ) {
                                $out[] = $nested;
                        }
                        continue;
                }
                if ( ! is_scalar( $item ) ) {
                        continue;
                }
                $val = trim( sanitize_text_field( wp_unslash( (string) $item ) ) );
                if ( '' === $val || '0' === $val ) {
                        continue;
                }
                $out[] = $val;
        }
        return $out;
}

/**
 * v1.8.3: Resolve a posted $_POST['wapf'] Dekton selection to its human choice label.
 * Looks up field_<id> or <id> in _wapf_fieldgroup on $product_id, finds the selected
 * choice by slug/id, and returns its human label first (critical when APF slugs drift
 * from display labels, e.g. slug "edora" -> label "Aldem", slug "niliu" -> label "Edora").
 */
function ccpatio_hub_resolve_posted_wapf_dekton_choice( $product_id = 0 ) {
        $pid = (int) $product_id;
        if ( $pid <= 0 ) {
                $raw_pid = 0;
                if ( isset( $_POST['product_id'] ) && is_scalar( $_POST['product_id'] ) && '' !== (string) $_POST['product_id'] ) {
                        $raw_pid = wp_unslash( $_POST['product_id'] );
                } elseif ( isset( $_POST['add-to-cart'] ) && is_scalar( $_POST['add-to-cart'] ) && '' !== (string) $_POST['add-to-cart'] ) {
                        $raw_pid = wp_unslash( $_POST['add-to-cart'] );
                }
                $pid = absint( $raw_pid );
        }
        if ( empty( $_POST['wapf'] ) || ! is_array( $_POST['wapf'] ) ) {
                return '';
        }
        $posted_wapf      = $_POST['wapf'];
        $group            = $pid > 0 ? ccpatio_hub_get_wapf_fieldgroup( $pid ) : null;
        $has_dekton_field = false;

        if ( is_array( $group ) && ! empty( $group['fields'] ) && is_array( $group['fields'] ) ) {
                foreach ( $group['fields'] as $field ) {
                        if ( ! is_array( $field ) ) {
                                continue;
                        }
                        $label = isset( $field['label'] ) ? (string) $field['label'] : '';
                        if ( ! ccpatio_hub_is_wapf_dekton_field_label( $label ) ) {
                                continue;
                        }
                        $has_dekton_field = true;
                        $fid = isset( $field['id'] ) ? trim( (string) $field['id'] ) : '';
                        if ( '' === $fid ) {
                                continue;
                        }
                        $bare_id     = ( 0 === strpos( $fid, 'field_' ) ) ? substr( $fid, 6 ) : $fid;
                        $prefixed_id = ( 0 === strpos( $fid, 'field_' ) ) ? $fid : 'field_' . $fid;

                        $raw_posted = null;
                        if ( array_key_exists( $prefixed_id, $posted_wapf ) ) {
                                $raw_posted = $posted_wapf[ $prefixed_id ];
                        } elseif ( array_key_exists( $bare_id, $posted_wapf ) ) {
                                $raw_posted = $posted_wapf[ $bare_id ];
                        } else {
                                $pref_lower = strtolower( $prefixed_id );
                                $bare_lower = strtolower( $bare_id );
                                foreach ( $posted_wapf as $pk => $pv ) {
                                        $pk_lower = strtolower( (string) $pk );
                                        if ( $pk_lower === $pref_lower || $pk_lower === $bare_lower ) {
                                                $raw_posted = $pv;
                                                break;
                                        }
                                }
                        }
                        if ( null === $raw_posted ) {
                                continue;
                        }
                        $values = ccpatio_hub_extract_wapf_posted_values( $raw_posted );
                        if ( empty( $values ) ) {
                                continue;
                        }
                        $selected_val = $values[0];
                        $choices = ( ! empty( $field['options'] ) && is_array( $field['options'] ) && ! empty( $field['options']['choices'] ) && is_array( $field['options']['choices'] ) )
                                ? $field['options']['choices']
                                : array();

                        // Pass 1: exact slug/id match -> human label (prevents slug/label drift bugs).
                        foreach ( $choices as $choice ) {
                                if ( ! is_array( $choice ) ) {
                                        continue;
                                }
                                $c_slug  = isset( $choice['slug'] ) ? trim( (string) $choice['slug'] ) : '';
                                $c_id    = isset( $choice['id'] ) ? trim( (string) $choice['id'] ) : '';
                                $c_label = isset( $choice['label'] ) ? trim( html_entity_decode( (string) $choice['label'], ENT_QUOTES, 'UTF-8' ) ) : '';
                                if ( ( '' !== $c_slug && $c_slug === $selected_val ) || ( '' !== $c_id && $c_id === $selected_val ) ) {
                                        if ( '' !== $c_label ) {
                                                return $c_label;
                                        }
                                }
                        }
                        // Pass 2: case-insensitive slug/id match -> human label.
                        $sel_lower = strtolower( $selected_val );
                        foreach ( $choices as $choice ) {
                                if ( ! is_array( $choice ) ) {
                                        continue;
                                }
                                $c_slug  = isset( $choice['slug'] ) ? trim( (string) $choice['slug'] ) : '';
                                $c_id    = isset( $choice['id'] ) ? trim( (string) $choice['id'] ) : '';
                                $c_label = isset( $choice['label'] ) ? trim( html_entity_decode( (string) $choice['label'], ENT_QUOTES, 'UTF-8' ) ) : '';
                                if ( ( '' !== $c_slug && strtolower( $c_slug ) === $sel_lower ) || ( '' !== $c_id && strtolower( $c_id ) === $sel_lower ) ) {
                                        if ( '' !== $c_label ) {
                                                return $c_label;
                                        }
                                }
                        }
                        // Pass 3: direct label match if raw posted value already holds the label.
                        foreach ( $choices as $choice ) {
                                if ( ! is_array( $choice ) ) {
                                        continue;
                                }
                                $c_label = isset( $choice['label'] ) ? trim( html_entity_decode( (string) $choice['label'], ENT_QUOTES, 'UTF-8' ) ) : '';
                                if ( '' !== $c_label && strtolower( $c_label ) === $sel_lower ) {
                                        return $c_label;
                                }
                        }
                        // Fallback: choice lookup missed — return raw non-empty value.
                        return $selected_val;
                }
        }

        // If _wapf_fieldgroup on this product defines Dekton field(s) and none had a
        // non-empty posted selection, return '' so missing Dekton still blocks ATC.
        if ( $has_dekton_field ) {
                return '';
        }

        // Fallback when product uses a global WAPF field group (no local _wapf_fieldgroup Dekton field):
        // only accept a posted WAPF value that resolves to a known Hub32 Dekton SKU.
        foreach ( $posted_wapf as $raw_val ) {
                foreach ( ccpatio_hub_extract_wapf_posted_values( $raw_val ) as $val ) {
                        if ( '' !== ccpatio_hub_resolve_hub32_dekton_sku( $val ) ) {
                                return $val;
                        }
                }
        }
        return '';
}

function ccpatio_hub_should_yield_hub_fabric_ui( $product_id ) {
        $pid = (int) $product_id;
        if ( function_exists( 'apply_filters' ) && apply_filters( 'ccpatio_force_hub_fabric_ui', false, $pid ) ) {
                return false;
        }
        // Local _wapf_fieldgroup fabric labels (simple or variable).
        if ( ccpatio_hub_product_has_wapf_fabric_fields( $pid ) ) {
                return true;
        }
        // v1.8.4: any local APF fieldgroup means finishes live in .wapf-wrapper — yield Hub Fabric *.
        if ( ccpatio_hub_product_has_any_wapf_fieldgroup( $pid ) ) {
                return true;
        }
        // v1.8.4: global rule-assigned wapf_product fabric groups (no local postmeta).
        if ( ccpatio_hub_product_matches_global_wapf_fabric_group( $pid ) ) {
                return true;
        }
        return false;
}

/**
 * v1.8.2: true when Hub Fabric * must stay hidden (molded TJM/3P, non-upholstered profile).
 */
function ccpatio_hub_should_suppress_hub_fabric_ui( $product_id ) {
        $pid = (int) $product_id;
        $sku = '';
        if ( function_exists( 'wc_get_product' ) ) {
                $p = wc_get_product( $pid );
                if ( $p && method_exists( $p, 'get_sku' ) ) {
                        $sku = (string) $p->get_sku();
                }
        }
        if ( '' === $sku ) {
                $sku = (string) get_post_meta( $pid, '_sku', true );
        }
        if ( ccpatio_hub_is_molded_third_party_sku( $sku ) ) {
                return true;
        }
        // Parent shells may use -PARENT SKU; also check Hub katana meta.
        $katana = (string) get_post_meta( $pid, '_ccpatio_katana_sku', true );
        if ( ccpatio_hub_is_molded_third_party_sku( $katana ) ) {
                return true;
        }
        $profile = get_post_meta( $pid, '_ccpatio_surface_profile', true );
        if ( ccpatio_hub_surface_profile_blocks_fabric_ui( is_string( $profile ) ? $profile : '' ) ) {
                return true;
        }
        return false;
}

/**
 * Phase A4 storefront: interactive Sunbrella / Ultraleather color swatches.
 * Tier radios (Premium Sunbrella® / Ultraleather®) filter the visible family;
 * buyers must pick a color SKU (posted as ccpatio_fabric_sku).
 * v1.7.2: Auto-yields whenever _wapf_fieldgroup already carries fabric fields
 * (filterable via ccpatio_force_hub_fabric_ui).
 * v1.8.2: Never renders on FIN-TJM-* / 3P-* or non-upholstered surface profiles.
 */
function ccpatio_hub_interactive_fabric_storefront_ui() {
        global $product;
        if ( ! is_object( $product ) || ! method_exists( $product, 'get_id' ) ) {
                return;
        }
        $product_id = (int) $product->get_id();
        if ( ccpatio_hub_should_suppress_hub_fabric_ui( $product_id ) ) {
                return;
        }
        if ( ccpatio_hub_should_yield_hub_fabric_ui( $product_id ) ) {
                return;
        }
        $options = ccpatio_hub_fabric_options_for_product( $product_id );
        if ( empty( $options ) ) {
                return;
        }
        $upholstery = get_post_meta( $product_id, '_ccpatio_upholstery_label', true );
        $section = is_string( $upholstery ) && '' !== trim( $upholstery ) ? trim( $upholstery ) : 'Fabric';
        echo '<div class="ccpatio-interactive-fabric" data-ccpatio-fabric="1" style="margin:1rem 0;">';
        echo '<p class="ccpatio-fabric-section-label" style="font-weight:600;margin:0 0 .5rem;">' . esc_html( $section ) . ' <span aria-hidden="true">*</span></p>';
        echo '<div class="ccpatio-fabric-tier" style="display:flex;gap:1rem;margin-bottom:.75rem;">';
        echo '<label><input type="radio" name="ccpatio_fabric_tier" value="sunbrella" checked="checked" /> ' . esc_html__( 'Premium Sunbrella®', 'ccpatio-hub-shipping' ) . '</label>';
        echo '<label><input type="radio" name="ccpatio_fabric_tier" value="ultraleather" /> ' . esc_html__( 'Premium Ultraleather®', 'ccpatio-hub-shipping' ) . '</label>';
        echo '</div>';
        echo '<input type="hidden" name="ccpatio_fabric_sku" id="ccpatio_fabric_sku" value="" />';
        echo '<div class="ccpatio-fabric-swatches" style="display:flex;flex-wrap:wrap;gap:.5rem;">';
        foreach ( $options as $opt ) {
                $img = $opt['image_url'];
                $bg = $opt['color'];
                echo '<button type="button" class="ccpatio-fabric-swatch" data-family="' . esc_attr( $opt['family'] ) . '" data-sku="' . esc_attr( $opt['sku'] ) . '" data-label="' . esc_attr( $opt['label'] ) . '" title="' . esc_attr( $opt['label'] ) . '" style="width:44px;height:44px;border:2px solid #ccc;border-radius:4px;padding:0;cursor:pointer;background:' . esc_attr( $bg ) . ( $img ? ';background-image:url(' . esc_url( $img ) . ');background-size:cover' : '' ) . ';" aria-label="' . esc_attr( $opt['label'] ) . '"></button>';
        }
        echo '</div>';
        echo '<p class="ccpatio-fabric-selected" style="margin:.5rem 0 0;font-size:.9rem;color:#444;"></p>';
        echo '</div>';
        echo '<script>(function(){var root=document.currentScript&&document.currentScript.previousElementSibling;if(!root||!root.classList.contains("ccpatio-interactive-fabric"))return;var hidden=root.querySelector("#ccpatio_fabric_sku");var labelEl=root.querySelector(".ccpatio-fabric-selected");var swatches=[].slice.call(root.querySelectorAll(".ccpatio-fabric-swatch"));function tier(){var t=root.querySelector("input[name=ccpatio_fabric_tier]:checked");return t?t.value:"sunbrella";}function syncTier(){var t=tier();swatches.forEach(function(btn){btn.style.display=btn.getAttribute("data-family")===t?"":"none";});}function clearSel(){if(hidden)hidden.value="";if(labelEl)labelEl.textContent="";swatches.forEach(function(btn){btn.style.outline="";btn.setAttribute("aria-pressed","false");});}root.querySelectorAll("input[name=ccpatio_fabric_tier]").forEach(function(r){r.addEventListener("change",function(){clearSel();syncTier();});});swatches.forEach(function(btn){btn.addEventListener("click",function(e){e.preventDefault();if(btn.style.display==="none")return;swatches.forEach(function(b){b.style.outline="";b.setAttribute("aria-pressed","false");});btn.style.outline="2px solid #111";btn.setAttribute("aria-pressed","true");if(hidden)hidden.value=btn.getAttribute("data-sku")||"";if(labelEl)labelEl.textContent=btn.getAttribute("data-label")||"";});});syncTier();document.querySelectorAll("input[type=radio],input[type=checkbox]").forEach(function(el){var n=((el.getAttribute("name")||"")+" "+(el.getAttribute("id")||"")+" "+(el.closest("label")&&el.closest("label").textContent||"")).toLowerCase();if(n.indexOf("sunbrella")<0&&n.indexOf("ultraleather")<0)return;if(el.closest&&el.closest(".ccpatio-interactive-fabric"))return;el.addEventListener("change",function(){var txt=((el.getAttribute("value")||"")+" "+(el.closest("label")&&el.closest("label").textContent||"")).toLowerCase();var hub=root.querySelector("input[name=ccpatio_fabric_tier][value="+(txt.indexOf("ultra")>=0?"ultraleather":"sunbrella")+"]");if(hub){hub.checked=true;clearSel();syncTier();}});});})();</script>';
}

/**
 * Phase A4: echo coastal aluminum note when Hub stamped the flag.
 */
function ccpatio_hub_coastal_frame_note_ui() {
        // v1.8.9 / PR #20: coastal aluminum copy removed — render nothing under Powder-Coated Frames.
        return;
}

/**
 * v1.8.9 / v1.8.18: hide the hardcoded Elementor coastal heading (.elementor-element-31e9e4aa) and
 * strip every sentence, heading or WAPF field description naming "15 miles of the Coast" /
 * "fifteen miles of the ocean" on every single-product page. The coastal aluminum note is retired
 * copy, so _ccpatio_coastal_frame_note no longer gates this (v1.8.18).
 */
function ccpatio_hub_coastal_elementor_suppression_assets() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        $tp = ccpatio_hub_v1818_is_third_party_sku( ccpatio_hub_v1818_product_sku( ccpatio_hub_v1818_current_product_id() ) ) ? 'true' : 'false';
        echo '<style id="ccpatio-coastal-suppress">.elementor-element-31e9e4aa{display:none!important;} .wapf-field-description.ccpatio-coastal-hidden,[data-ccpatio-stale-stripped]{display:none!important;}.elementor-widget:has(> [data-ccpatio-stale-stripped]),.elementor-widget-container:has(> [data-ccpatio-stale-stripped]){display:none!important;}</style>' . "\n";
        echo '<script id="ccpatio-coastal-suppress-js">' . ccpatio_hub_v1818_stale_copy_engine_js()
                . '(function(){var TP=' . $tp . ';var RE=/\\b(?:15\\s*miles?|fifteen\\s+miles?)\\s+(?:of|from)\\s+the\\s+(?:coast|ocean|shore|shoreline|beach)\\b/i;'
                . 'function hide(){try{if(window.__ccpatioStaleCopy)window.__ccpatioStaleCopy.sweep(null,{thirdParty:TP});document.querySelectorAll(".wapf-field-description").forEach(function(el){var t=String(el.textContent||"");if(t.trim()===""||RE.test(t)||/aluminum\\s+frame\\s+recommended/i.test(t)){el.classList.add("ccpatio-coastal-hidden");el.style.display="none";}});var w=document.querySelector(".elementor-element-31e9e4aa");if(w){w.style.display="none";}}catch(e){}}'
                . 'if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",hide);}else{hide();}setTimeout(hide,600);window.addEventListener("load",hide);})();</script>' . "\n";
}
add_action( 'wp_head', function(){ ccpatio_hub_try_action( 'ccpatio_hub_coastal_elementor_suppression_assets' ); }, 96 );

/**
 * v1.8.9: Hub-managed disclaimer / install PDF / FAQs under Product Details.
 * Anti-bulldozer: only render when meta is non-empty (Hub populated & approved).
 */
function ccpatio_hub_render_storefront_copy_blocks() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        global $product;
        if ( ! is_object( $product ) || ! method_exists( $product, 'get_id' ) ) {
                return;
        }
        $pid = (int) $product->get_id();
        $disclaimer = trim( (string) get_post_meta( $pid, '_ccpatio_disclaimer_html', true ) );
        $pdf = trim( (string) get_post_meta( $pid, '_ccpatio_install_pdf_url', true ) );
        $faqs_raw = get_post_meta( $pid, '_ccpatio_faqs_json', true );
        $faqs = array();
        if ( is_string( $faqs_raw ) && '' !== trim( $faqs_raw ) ) {
                $decoded = json_decode( $faqs_raw, true );
                if ( is_array( $decoded ) ) {
                        $faqs = $decoded;
                }
        } elseif ( is_array( $faqs_raw ) ) {
                $faqs = $faqs_raw;
        }
        if ( '' === $disclaimer && '' === $pdf && empty( $faqs ) ) {
                return;
        }
        echo '<div class="ccpatio-hub-storefront-copy" style="margin:18px 0;padding:14px;border:1px solid #e4e4e7;border-radius:8px;background:#fff;">';
        if ( '' !== $disclaimer ) {
                echo '<div class="ccpatio-hub-disclaimer" style="margin-bottom:12px;font-size:13px;line-height:1.45;color:#3f3f46;">' . wp_kses_post( $disclaimer ) . '</div>';
        }
        if ( '' !== $pdf ) {
                echo '<p class="ccpatio-hub-install-pdf" style="margin:0 0 12px;font-size:13px;"><a href="' . esc_url( $pdf ) . '" target="_blank" rel="noopener noreferrer">' . esc_html__( 'Installation / Spec PDF', 'ccpatio-hub-shipping' ) . '</a></p>';
        }
        if ( ! empty( $faqs ) ) {
                echo '<div class="ccpatio-hub-faqs"><h4 style="margin:0 0 8px;font-size:14px;">' . esc_html__( 'Product FAQs', 'ccpatio-hub-shipping' ) . '</h4>';
                foreach ( $faqs as $faq ) {
                        if ( ! is_array( $faq ) ) {
                                continue;
                        }
                        $q = isset( $faq['question'] ) ? trim( (string) $faq['question'] ) : '';
                        $a = isset( $faq['answer'] ) ? trim( (string) $faq['answer'] ) : '';
                        if ( '' === $q && '' === $a ) {
                                continue;
                        }
                        echo '<details style="margin:0 0 6px;font-size:12px;"><summary style="font-weight:600;cursor:pointer;">' . esc_html( $q ) . '</summary>';
                        echo '<div style="padding:6px 0 0;color:#52525b;">' . esc_html( $a ) . '</div></details>';
                }
                echo '</div>';
        }
        echo '</div>';
}
add_action( 'woocommerce_after_single_product_summary', function(){ ccpatio_hub_try_action( 'ccpatio_hub_render_storefront_copy_blocks' ); }, 14 );

/**
 * Phase A4 ATC: require a fabric COLOR swatch when Hub fabric JSON is present.
 * Tier-only (Premium Sunbrella® / Ultraleather®) is not enough.
 */
function ccpatio_hub_validate_interactive_fabric( $passed, $product_id, $quantity ) {
        unset( $quantity );
        if ( ! $passed ) {
                return $passed;
        }
        if ( ccpatio_hub_should_suppress_hub_fabric_ui( (int) $product_id ) ) {
                return $passed;
        }
        if ( ccpatio_hub_should_yield_hub_fabric_ui( (int) $product_id ) ) {
                return $passed;
        }
        $options = ccpatio_hub_fabric_options_for_product( (int) $product_id );
        if ( empty( $options ) ) {
                return $passed;
        }
        $sku = ccpatio_hub_posted_fabric_sku();
        if ( '' === $sku ) {
                if ( function_exists( 'wc_add_notice' ) ) {
                        wc_add_notice(
                                __( 'Select a fabric or leather color swatch before adding to cart.', 'ccpatio-hub-shipping' ),
                                'error'
                        );
                }
                return false;
        }
        $allowed = array();
        foreach ( $options as $opt ) {
                $allowed[ $opt['sku'] ] = true;
        }
        if ( empty( $allowed[ $sku ] ) ) {
                if ( function_exists( 'wc_add_notice' ) ) {
                        wc_add_notice(
                                __( 'Select a valid fabric or leather color swatch before adding to cart.', 'ccpatio-hub-shipping' ),
                                'error'
                        );
                }
                return false;
        }
        return $passed;
}

function ccpatio_hub_posted_fabric_sku() {
        $candidates = array(
                'ccpatio_fabric_sku', 'fabric_sku', 'fabric', 'attribute_fabric',
                'attribute_pa_fabric', 'cushion', 'cushion_fabric',
        );
        foreach ( $candidates as $key ) {
                if ( empty( $_POST[ $key ] ) ) {
                        continue;
                }
                $val = $_POST[ $key ];
                if ( is_array( $val ) ) {
                        $val = reset( $val );
                }
                $raw = strtoupper( sanitize_text_field( wp_unslash( (string) $val ) ) );
                if ( '' !== $raw && 0 === strpos( $raw, 'FAB-' ) ) {
                        return $raw;
                }
        }
        // Reject bare tier labels — they are not color SKUs.
        return '';
}

function ccpatio_hub_add_cart_item_fabric( $cart_item_data, $product_id, $variation_id ) {
        unset( $variation_id );
        $options = ccpatio_hub_fabric_options_for_product( (int) $product_id );
        if ( empty( $options ) ) {
                return $cart_item_data;
        }
        $sku = ccpatio_hub_posted_fabric_sku();
        if ( '' === $sku ) {
                return $cart_item_data;
        }
        $label = $sku;
        foreach ( $options as $opt ) {
                if ( $opt['sku'] === $sku ) {
                        $label = $opt['label'];
                        break;
                }
        }
        $cart_item_data['_ccpatio_fabric_sku'] = $sku;
        $cart_item_data['_ccpatio_fabric_label'] = $label;
        return $cart_item_data;
}

function ccpatio_hub_display_cart_item_fabric( $item_data, $cart_item ) {
        if ( empty( $cart_item['_ccpatio_fabric_sku'] ) ) {
                return $item_data;
        }
        $label = ! empty( $cart_item['_ccpatio_fabric_label'] )
                ? (string) $cart_item['_ccpatio_fabric_label']
                : (string) $cart_item['_ccpatio_fabric_sku'];
        $item_data[] = array(
                'key'   => __( 'Fabric Color', 'ccpatio-hub-shipping' ),
                'value' => esc_html( $label ),
        );
        return $item_data;
}

function ccpatio_hub_posted_base_dekton_sku( $product_id = 0 ) {
        $candidates = array(
                'ccpatio_dekton', 'dekton', 'attribute_dekton', 'attribute_pa_dekton',
                'acf_dekton', 'tabletop', 'attribute_tabletop',
        );
        foreach ( $candidates as $key ) {
                if ( empty( $_POST[ $key ] ) ) {
                        continue;
                }
                $val = $_POST[ $key ];
                if ( is_array( $val ) ) {
                        $val = reset( $val );
                }
                $sku = ccpatio_hub_resolve_hub32_dekton_sku( wp_unslash( (string) $val ), wp_unslash( (string) $val ) );
                if ( '' !== $sku ) {
                        return $sku;
                }
                $raw = strtoupper( sanitize_text_field( wp_unslash( (string) $val ) ) );
                if ( '' !== $raw ) {
                        return $raw;
                }
        }
        foreach ( $_POST as $key => $val ) {
                $lk = strtolower( (string) $key );
                if ( false === strpos( $lk, 'dekton' ) && false === strpos( $lk, 'tabletop' ) ) {
                        continue;
                }
                if ( 0 === strpos( $lk, 'ccpatio_addons' ) ) {
                        continue;
                }
                if ( is_array( $val ) ) {
                        $val = reset( $val );
                }
                $sku = ccpatio_hub_resolve_hub32_dekton_sku( wp_unslash( (string) $val ), wp_unslash( (string) $val ) );
                if ( '' !== $sku ) {
                        return $sku;
                }
        }
        // v1.8.3: APF / WAPF $_POST['wapf'] Dekton choice-label resolution.
        $choice_label = ccpatio_hub_resolve_posted_wapf_dekton_choice( $product_id );
        if ( '' !== $choice_label ) {
                $sku = ccpatio_hub_resolve_hub32_dekton_sku( $choice_label );
                if ( '' !== $sku ) {
                        return $sku;
                }
        }
        return '';
}

function ccpatio_hub_guess_finish_slot( $label, $sku = '' ) {
        $lbl = strtolower( trim( (string) $label ) );
        if ( '' !== $lbl ) {
                if ( preg_match( '/cushion|pillow|fabric|sunbrella|ultraleather|canopy|sling/', $lbl ) ) {
                        return 'cushion';
                }
                if ( preg_match( '/dekton|tabletop|table.?top|stone/', $lbl ) ) {
                        return 'tabletop';
                }
                if ( preg_match( '/powder|frame|finish|coat|metal|aluminum/', $lbl ) ) {
                        return 'frame';
                }
        }
        $u = strtoupper( (string) $sku );
        if ( 0 === strpos( $u, 'FAB-' ) ) {
                return 'cushion';
        }
        if ( 0 === strpos( $u, 'STN-DKT-' ) || 0 === strpos( $u, 'DKT-' ) || 0 === strpos( $u, 'DEC-' ) ) {
                return 'tabletop';
        }
        if ( 0 === strpos( $u, 'PWD-' ) || 0 === strpos( $u, 'MET-' ) ) {
                return 'frame';
        }
        return '';
}

function ccpatio_hub_row_matches_slot( $sku, $apf_group, $slot_hint ) {
        if ( '' === $slot_hint ) {
                return true;
        }
        $u   = strtoupper( (string) $sku );
        $grp = strtolower( (string) $apf_group );
        if ( 'frame' === $slot_hint ) {
                return 0 === strpos( $u, 'PWD-' ) || 0 === strpos( $u, 'MET-' ) || false !== strpos( $grp, 'powder' );
        }
        if ( 'cushion' === $slot_hint ) {
                return 0 === strpos( $u, 'FAB-' ) || false !== strpos( $grp, 'sunbrella' ) || false !== strpos( $grp, 'ultraleather' ) || false !== strpos( $grp, 'fabric' );
        }
        if ( 'tabletop' === $slot_hint ) {
                return 0 === strpos( $u, 'STN-DKT-' ) || 0 === strpos( $u, 'DKT-' ) || 0 === strpos( $u, 'DEC-' ) || false !== strpos( $grp, 'dekton' );
        }
        return true;
}

function ccpatio_hub_resolve_finish_sku( $raw, $map, $slot_hint = '' ) {
        $raw = trim( (string) $raw );
        if ( '' === $raw ) {
                return '';
        }
        $clean = trim( (string) preg_replace( '/\\s*\\([+-]?\\$[0-9,.]+\\)\\s*$/', '', $raw ) );
        if ( '' === $clean ) {
                return '';
        }
        if ( preg_match( '/(?<![A-Z0-9-])((?:STN-DKT|FAB|PWD|MET|DKT|DEC)-[A-Z0-9]+(?:[.-][A-Z0-9]+)*)(?![A-Z0-9.-])/i', $clean, $m ) ) {
                return strtoupper( $m[1] );
        }
        $lower = strtolower( $clean );
        // Phase A4: Hub canonical powder SKUs (Bone / Bronze — never PWD-BRONZE drift).
        $powder_exact = array(
                'white'              => 'PWD-WHITE',
                'white powder'       => 'PWD-WHITE',
                'white powder coat'  => 'PWD-WHITE',
                'black'              => 'PWD-BLACK',
                'black powder'       => 'PWD-BLACK',
                'black powder coat'  => 'PWD-BLACK',
                'bronze'             => 'PWD-OIL-RUB-BRONZE',
                'oil rubbed bronze'  => 'PWD-OIL-RUB-BRONZE',
                'oil rub bronze'     => 'PWD-OIL-RUB-BRONZE',
                'bone'               => 'PWD-BONE',
                'bone powder'        => 'PWD-BONE',
                'bone powder coat'   => 'PWD-BONE',
                'beige'              => 'PWD-LITE-BEIGE',
                'lite beige'         => 'PWD-LITE-BEIGE',
                'gray'               => 'PWD-FANUC-GRAY',
                'grey'               => 'PWD-FANUC-GRAY',
                'fanuc gray'         => 'PWD-FANUC-GRAY',
        );
        if ( ( '' === $slot_hint || 'frame' === $slot_hint ) && isset( $powder_exact[ $lower ] ) ) {
                return $powder_exact[ $lower ];
        }
        $fabric_exact = array(
                'cast ash'       => 'FAB-CRU-ASH',
                'crush ash'      => 'FAB-CRU-ASH',
                'ritsy nectar'   => 'FAB-RIT-NEC',
                'ritzy nectar'   => 'FAB-RIT-NEC',
                'ritsy rosemary' => 'FAB-RIT-ROS',
                'ritzy rosemary' => 'FAB-RIT-ROS',
                'snow cap'       => 'FAB-SNO-CAP',
                'snowcap'        => 'FAB-SNO-CAP',
        );
        if ( ( '' === $slot_hint || 'cushion' === $slot_hint ) && isset( $fabric_exact[ $lower ] ) ) {
                return $fabric_exact[ $lower ];
        }
        // Pass 1: exact match across slot-compatible rows before any partial fallback.
        foreach ( (array) $map as $row ) {
                if ( ! is_array( $row ) || empty( $row['sku'] ) ) {
                        continue;
                }
                $sku = strtoupper( (string) $row['sku'] );
                $grp = isset( $row['apf_group'] ) ? (string) $row['apf_group'] : '';
                if ( ! ccpatio_hub_row_matches_slot( $sku, $grp, $slot_hint ) ) {
                        continue;
                }
                if ( strtolower( $sku ) === $lower ) {
                        return $sku;
                }
                $dn = isset( $row['display_name'] ) ? strtolower( trim( (string) $row['display_name'] ) ) : '';
                if ( '' !== $dn && $dn === $lower ) {
                        return $sku;
                }
                $dn_short = trim( (string) preg_replace( '/\\s+powder(?:\\s+coat)?$/', '', $dn ) );
                if ( '' !== $dn_short && $dn_short === $lower && 0 === strpos( $sku, 'PWD-' ) ) {
                        return $sku;
                }
                if ( ! empty( $row['vendor_sku'] ) && strtolower( trim( (string) $row['vendor_sku'] ) ) === $lower ) {
                        return $sku;
                }
                if ( ! empty( $row['sku_aliases'] ) && is_array( $row['sku_aliases'] ) ) {
                        foreach ( $row['sku_aliases'] as $alias ) {
                                if ( strtolower( trim( (string) $alias ) ) === $lower ) {
                                        return $sku;
                                }
                        }
                }
        }
        // Never allow bare "white" or "black" to substring-match "Canvas White" / "Canvas Black" fabric!
        if ( 'white' === $lower || 'black' === $lower ) {
                return '';
        }
        // Pass 2: word-boundary token match — only when exactly one unique match (never guess).
        if ( strlen( $lower ) >= 4 ) {
                $matches = array();
                foreach ( (array) $map as $row ) {
                        if ( ! is_array( $row ) || empty( $row['sku'] ) ) {
                                continue;
                        }
                        $sku = strtoupper( (string) $row['sku'] );
                        $grp = isset( $row['apf_group'] ) ? (string) $row['apf_group'] : '';
                        if ( ! ccpatio_hub_row_matches_slot( $sku, $grp, $slot_hint ) ) {
                                continue;
                        }
                        $dn = isset( $row['display_name'] ) ? strtolower( trim( (string) $row['display_name'] ) ) : '';
                        if ( '' === $dn || strlen( $dn ) < 4 ) {
                                continue;
                        }
                        $pat_lower = '/\\b' . preg_quote( $lower, '/' ) . '\\b/';
                        $pat_dn    = '/\\b' . preg_quote( $dn, '/' ) . '\\b/';
                        if ( preg_match( $pat_lower, $dn ) || preg_match( $pat_dn, $lower ) ) {
                                $matches[ $sku ] = true;
                        }
                }
                if ( 1 === count( $matches ) ) {
                        $keys = array_keys( $matches );
                        return (string) $keys[0];
                }
        }
        if ( '' === $slot_hint || 'tabletop' === $slot_hint ) {
                $dekton_sku = ccpatio_hub_resolve_hub32_dekton_sku( $clean );
                if ( '' !== $dekton_sku ) {
                        return $dekton_sku;
                }
        }
        return '';
}

/**
 * Photorealistic 360° PBR + AR viewer shortcode.
 * Usage: [ccpatio_3d_viewer] or [ccpatio_3d_viewer sku="FIN-…"]
 * Embeds hub.ccpatio.com/viewer/3d/{sku}?embed=1 (Hub .GLB + .USDZ).
 */
add_shortcode( 'ccpatio_3d_viewer', 'ccpatio_hub_3d_viewer_shortcode' );
add_action( 'woocommerce_before_single_product_summary', function(){ ccpatio_hub_try_action( 'ccpatio_hub_maybe_auto_3d_viewer' ); }, 25 );

function ccpatio_hub_3d_viewer_hub_base() {
        $opts = wp_parse_args( get_option( 'ccpatio_hub_sync_settings', array() ), ccpatio_hub_sync_defaults() );
        $hub  = isset( $opts['hub_url'] ) ? untrailingslashit( (string) $opts['hub_url'] ) : 'https://hub.ccpatio.com';
        if ( '' === $hub ) {
                $hub = 'https://hub.ccpatio.com';
        }
        return $hub;
}

function ccpatio_hub_3d_viewer_shortcode( $atts ) {
        $atts = shortcode_atts(
                array(
                        'sku'    => '',
                        'height' => '480',
                        'frame'  => '',
                        'fabric' => '',
                        'dekton' => '',
                        'accent' => '',
                ),
                $atts,
                'ccpatio_3d_viewer'
        );
        $sku = strtoupper( trim( (string) $atts['sku'] ) );
        if ( '' === $sku && function_exists( 'is_product' ) && is_product() ) {
                $product = wc_get_product( get_the_ID() );
                if ( $product ) {
                        $sku = strtoupper( trim( (string) $product->get_sku() ) );
                }
        }
        if ( '' === $sku ) {
                return '';
        }
        // Prefer Hub USDZ/GLB meta when present so empty Hub rows stay silent.
        $product_id = get_the_ID();
        $glb        = $product_id ? get_post_meta( (int) $product_id, '_ccpatio_glb_url', true ) : '';
        $usdz       = $product_id ? get_post_meta( (int) $product_id, '_ccpatio_usdz_url', true ) : '';
        if ( ( ! is_string( $glb ) || '' === trim( $glb ) ) && ( ! is_string( $usdz ) || '' === trim( $usdz ) ) ) {
                // Still allow explicit shortcode embeds — Hub 404s gracefully inside iframe.
        }
        $hub  = ccpatio_hub_3d_viewer_hub_base();
        $qs   = array( 'embed' => '1' );
        foreach ( array( 'frame', 'fabric', 'dekton', 'accent' ) as $k ) {
                if ( ! empty( $atts[ $k ] ) ) {
                        $qs[ $k ] = (string) $atts[ $k ];
                }
        }
        $src    = $hub . '/viewer/3d/' . rawurlencode( $sku ) . '?' . http_build_query( $qs );
        $height = max( 280, min( 900, (int) $atts['height'] ) );
        return '<div class="ccpatio-3d-viewer" data-sku="' . esc_attr( $sku ) . '" style="position:relative;width:100%;max-width:100%;">'
                . '<iframe title="CC Patio 3D Viewer" src="' . esc_url( $src ) . '" loading="lazy" allow="xr-spatial-tracking;fullscreen;camera" '
                . 'style="width:100%;height:' . (int) $height . 'px;border:0;border-radius:12px;background:#e8eef2;"></iframe>'
                . '</div>';
}

function ccpatio_hub_maybe_auto_3d_viewer() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        $product_id = get_the_ID();
        if ( ! $product_id ) {
                return;
        }
        $glb = get_post_meta( (int) $product_id, '_ccpatio_glb_url', true );
        if ( ! is_string( $glb ) || '' === trim( $glb ) ) {
                return;
        }
        // Avoid double-render when the product description already contains the shortcode.
        $product = wc_get_product( $product_id );
        if ( $product ) {
                $desc = (string) $product->get_description() . (string) $product->get_short_description();
                if ( false !== strpos( $desc, '[ccpatio_3d_viewer' ) ) {
                        return;
                }
        }
        echo do_shortcode( '[ccpatio_3d_viewer]' );
}

/**
 * v1.7.2 P0: Phoenix Factory Will Call (85043) origin-tax override.
 * When the customer selects ccpatio_willcall_factory_phoenix, tax is governed by the
 * Phoenix factory pickup dock (US / AZ / 85043 / Phoenix) even when billing is out-of-state
 * (e.g. CA 92075).
 */
add_filter( 'woocommerce_customer_taxable_address', function( $a=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_willcall_origin_taxable_address', $a ); }, 20, 1 );
function ccpatio_hub_willcall_origin_taxable_address( $address ) {
        $chosen = array();
        if ( function_exists( 'WC' ) && WC() && isset( WC()->session ) && is_object( WC()->session ) && method_exists( WC()->session, 'get' ) ) {
                $sess_chosen = WC()->session->get( 'chosen_shipping_methods' );
                if ( is_array( $sess_chosen ) ) {
                        $chosen = array_merge( $chosen, $sess_chosen );
                }
        }
        if ( ! empty( $_POST['shipping_method'] ) ) {
                $posted = is_array( $_POST['shipping_method'] ) ? $_POST['shipping_method'] : array( $_POST['shipping_method'] );
                foreach ( $posted as $m ) {
                        $chosen[] = sanitize_text_field( wp_unslash( (string) $m ) );
                }
        }
        foreach ( $chosen as $rate_id ) {
                if ( is_string( $rate_id ) && false !== strpos( $rate_id, 'ccpatio_willcall_factory_phoenix' ) ) {
                        return array( 'US', 'AZ', '85043', 'Phoenix' );
                }
        }
        return $address;
}

/**
 * v1.7.2 P0: Display explicit "$0.00" and factory dock street address
 * ("2628 E Adams St, Phoenix, AZ 85043") on the checkout Will Call shipping label.
 */
add_filter( 'woocommerce_cart_shipping_method_full_label', function( $a=null, $b=null ){ return ccpatio_hub_try_filter( 'ccpatio_hub_willcall_shipping_method_full_label', $a, $b ); }, 20, 2 );
function ccpatio_hub_willcall_shipping_method_full_label( $label, $method ) {
        if ( ! is_object( $method ) || ! method_exists( $method, 'get_id' ) ) {
                return $label;
        }
        $rate_id = (string) $method->get_id();
        if ( false === strpos( $rate_id, 'ccpatio_willcall_factory_phoenix' ) ) {
                return $label;
        }
        $out = (string) $label;
        if ( false === strpos( $out, '0.00' ) ) {
                $zero = function_exists( 'wc_price' ) ? wc_price( 0 ) : '$0.00';
                $out .= ': ' . $zero;
        }
        if ( false === strpos( $out, '2628 E Adams St' ) ) {
                $out .= ' <span class="ccpatio-willcall-address" style="display:block;font-size:0.85em;opacity:0.85;">2628 E Adams St, Phoenix, AZ 85043</span>';
        }
        return $out;
}

/**
 * v1.7.2 P1 (Lock #3): Toggleable Custom-Order Terms checkout checkbox.
 * Defaulted strictly to OFF ('0') in CC Patio Hub Sync settings so it never renders a
 * duplicate checkbox alongside PrimeView's checkout template (Punch List Item 4B).
 */
function ccpatio_hub_custom_order_terms_enabled() {
        $opts    = wp_parse_args( get_option( 'ccpatio_hub_sync_settings', array() ), ccpatio_hub_sync_defaults() );
        $raw     = isset( $opts['enable_custom_order_terms'] ) ? $opts['enable_custom_order_terms'] : '1';
        $enabled = ( '1' === (string) $raw || true === $raw || 1 === $raw );
        if ( function_exists( 'apply_filters' ) ) {
                $enabled = (bool) apply_filters( 'ccpatio_enable_custom_order_terms', $enabled );
        }
        return $enabled;
}

add_action( 'woocommerce_review_order_before_submit', function(){ ccpatio_hub_try_action( 'ccpatio_hub_render_custom_order_terms_checkbox' ); }, 15 );
function ccpatio_hub_render_custom_order_terms_checkbox() {
        if ( ! ccpatio_hub_custom_order_terms_enabled() ) {
                return;
        }
        echo '<p class="form-row validate-required ccpatio-custom-order-terms" style="margin:0.75rem 0;">';
        echo '<label class="woocommerce-form__label woocommerce-form__label-for-checkbox checkbox">';
        echo '<input type="checkbox" class="woocommerce-form__input woocommerce-form__input-checkbox input-checkbox" name="ccpatio_custom_order_terms" id="ccpatio_custom_order_terms" value="1" /> ';
        echo '<span class="woocommerce-terms-and-conditions-checkbox-text">' . esc_html__( 'I understand that CC Patio furniture is custom built to order with a 6–8 week lead time and is non-refundable once production begins.', 'ccpatio-hub-shipping' ) . '</span> <span class="required">*</span>';
        echo '</label>';
        echo '</p>';
}

add_action( 'woocommerce_checkout_process', function(){ ccpatio_hub_try_action( 'ccpatio_hub_validate_custom_order_terms_checkbox' ); }, 15 );
function ccpatio_hub_validate_custom_order_terms_checkbox() {
        if ( ! ccpatio_hub_custom_order_terms_enabled() ) {
                return;
        }
        if ( empty( $_POST['ccpatio_custom_order_terms'] ) ) {
                if ( function_exists( 'wc_add_notice' ) ) {
                        wc_add_notice(
                                __( 'Please acknowledge the custom-order non-refundable and 6–8 week lead-time terms before placing your order.', 'ccpatio-hub-shipping' ),
                                'error'
                        );
                }
        }
}

/**
 * v1.7.2 UX: Scoped WAPF swatch image object-fit cover fallback (ON by default).
 */
add_action( 'wp_head', function(){ ccpatio_hub_try_action( 'ccpatio_hub_wapf_swatch_cover_css' ); }, 98 );
function ccpatio_hub_wapf_swatch_cover_css() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        echo '<style id="ccpatio-hub-wapf-swatch-cover">.wapf-swatch img { object-fit: cover; width: 100%; height: 100%; } .wttw,.wttw.tt-img,.tt-img,.wapf-ttp,.wapf-image-swatch-tooltip,.tippy-box,.zoomContainer,.zoomWindow,.zoomLens{display:none!important;visibility:hidden!important;opacity:0!important;pointer-events:none!important;} .elementor-sticky__spacer .w3d-material-selector,.elementor-sticky__spacer .cc-v1816-view-3d-btn{visibility:hidden!important;pointer-events:none!important;}</style>';
}

/**
 * PR #48 / v1.8.13 — fail-closed 3D engine routing + hard storefront air-gap.
 * v1.8.13: CCPATIO_3D_V2_STOREFRONT_ENABLED=false → ignore ?cc3d_preview=v2 and never enqueue v2.
 * Default: legacy .obj (PrimeView). Phase C may re-enable after Rob sign-off.
 */
function ccpatio_hub_3d_preview_query() {
        $raw = isset( $_GET['cc3d_preview'] ) ? strtolower( trim( (string) $_GET['cc3d_preview'] ) ) : '';
        // v1.8.13 air-gap: ignore v2 query entirely on storefront.
        if ( 'legacy' === $raw ) {
                return 'legacy';
        }
        return '';
}

function ccpatio_hub_3d_v2_storefront_enabled() {
        return defined( 'CCPATIO_3D_V2_STOREFRONT_ENABLED' ) && CCPATIO_3D_V2_STOREFRONT_ENABLED;
}

function ccpatio_hub_3d_engine_for_product( $product_id ) {
        $product_id = (int) $product_id;
        if ( $product_id <= 0 ) {
                return 'legacy_obj';
        }
        if ( ! ccpatio_hub_3d_v2_storefront_enabled() ) {
                return 'legacy_obj';
        }
        $preview = ccpatio_hub_3d_preview_query();
        if ( 'legacy' === $preview ) {
                return 'legacy_obj';
        }
        $engine = (string) get_post_meta( $product_id, '_ccpatio_3d_engine', true );
        if ( 'hub_glb_v2' === $engine ) {
                return 'hub_glb_v2';
        }
        return 'legacy_obj';
}

function ccpatio_hub_3d_should_boot_v2( $product_id = 0 ) {
        if ( ! ccpatio_hub_3d_v2_storefront_enabled() ) {
                return false;
        }
        if ( $product_id <= 0 && function_exists( 'get_the_ID' ) ) {
                $product_id = (int) get_the_ID();
        }
        return 'hub_glb_v2' === ccpatio_hub_3d_engine_for_product( $product_id );
}

/**
 * Disarm pv-wc-3d-variation-viewer at runtime WITHOUT deleting _w3d_model_url.
 */
function ccpatio_hub_filter_w3d_enabled_meta( $value, $object_id, $meta_key, $single ) {
        if ( '_w3d_enabled' !== $meta_key ) {
                return $value;
        }
        if ( ! ccpatio_hub_3d_should_boot_v2( (int) $object_id ) ) {
                return $value;
        }
        return $single ? 'no' : array( 'no' );
}
add_filter( 'get_post_metadata', 'ccpatio_hub_filter_w3d_enabled_meta', 5, 4 );

function ccpatio_hub_3d_engine_meta_tags() {
        $pid = function_exists( 'get_queried_object_id' ) ? (int) get_queried_object_id() : 0;
        if ( $pid <= 0 && function_exists( 'get_the_ID' ) ) {
                $pid = (int) get_the_ID();
        }
        $engine = ccpatio_hub_3d_engine_for_product( $pid );
        echo '<meta name="x-ccpatio-3d-engine" content="' . esc_attr( $engine ) . '" />' . "\\n";
        if ( function_exists( 'is_product' ) && is_product() ) {
                ccpatio_hub_echo_build_meta_once();
        }
}

function ccpatio_hub_3d_plugin_asset_url( $rel ) {
        $rel = ltrim( (string) $rel, '/' );
        if ( defined( 'CCPATIO_HUB_SHIPPING_FILE' ) ) {
                return plugins_url( $rel, CCPATIO_HUB_SHIPPING_FILE );
        }
        return '';
}

function ccpatio_hub_enqueue_owned_3d_bridge() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        $pid = (int) get_the_ID();
        if ( ! ccpatio_hub_3d_should_boot_v2( $pid ) ) {
                return;
        }
        // Hard air-gap double-check (should_boot_v2 already false when flag off).
        if ( ! ccpatio_hub_3d_v2_storefront_enabled() ) {
                return;
        }
        $asset_ver = defined( 'CCPATIO_HUB_SHIPPING_ASSET_VER' ) ? CCPATIO_HUB_SHIPPING_ASSET_VER : '1.8.18-ux';
        $bridge = ccpatio_hub_3d_plugin_asset_url( 'assets/js/ccpatio-3d-bridge.v1.8.12.js' );
        $viewer = ccpatio_hub_3d_plugin_asset_url( 'assets/js/ccpatio-viewer-3d.v1.8.12.js' );
        if ( '' === $bridge || '' === $viewer ) {
                return;
        }
        // Cache-bust enqueue + dynamic-import / WASM URLs (WP Engine, Cloudflare, Nitro, Safari).
        $viewer_bust = add_query_arg( 'ver', $asset_ver, $viewer );
        $decoder_dir = trailingslashit( ccpatio_hub_3d_plugin_asset_url( 'assets/basis' ) );
        $decoder_wasm = add_query_arg( 'ver', $asset_ver, ccpatio_hub_3d_plugin_asset_url( 'assets/basis/basis_transcoder.wasm' ) );
        wp_enqueue_script(
                'ccpatio-3d-bridge',
                $bridge,
                array(),
                $asset_ver,
                true
        );
        // Absolute WASM / KTX2 decoder URLs (Nitro-safe; never relative Blob workers).
        $hub = function_exists( 'ccpatio_hub_3d_viewer_hub_base' ) ? ccpatio_hub_3d_viewer_hub_base() : 'https://hub.ccpatio.com';
        $manifest_json = get_post_meta( $pid, '_ccpatio_3d_candidate_manifest_json', true );
        if ( ! is_string( $manifest_json ) || '' === trim( $manifest_json ) ) {
                $manifest_json = get_post_meta( $pid, '_ccpatio_3d_manifest_json', true );
        }
        $poster = get_post_meta( $pid, '_ccpatio_3d_hero_poster_url', true );
        if ( ! is_string( $poster ) || '' === trim( $poster ) ) {
                $poster = get_post_meta( $pid, '_ccpatio_poster_url', true );
        }
        $glb = get_post_meta( $pid, '_ccpatio_glb_url', true );
        $usdz = get_post_meta( $pid, '_ccpatio_usdz_url', true );
        $cfg = array(
                'engine'          => 'hub_glb_v2',
                'productId'       => $pid,
                'posterUrl'       => is_string( $poster ) ? $poster : '',
                'glbUrl'          => is_string( $glb ) ? $glb : '',
                'usdzUrl'         => is_string( $usdz ) ? $usdz : '',
                'viewerModuleUrl' => $viewer_bust,
                // Hub serves HDR from public/3d/hdri/ (NOT /studio/hdri/).
                'studioHdrUrl'    => untrailingslashit( $hub ) . '/3d/hdri/studio_showroom.hdr',
                // Same-origin plugin assets (preferred). Hub also mirrors /viewer-3d/basis/* for Hub pages.
                'decoderPath'     => $decoder_dir,
                'decoderWasmUrl'  => $decoder_wasm,
                'assetVer'        => $asset_ver,
                'meshoptWasmUrl'  => '',
                'manifestJson'    => is_string( $manifest_json ) ? $manifest_json : '',
                'publicManifest'  => untrailingslashit( $hub ) . '/api/public/3d-manifest/' . $pid,
                'productName'     => get_the_title( $pid ),
        );
        // Nitro/Cloudflare may evaluate footer scripts after DOMContentLoaded — readyState-safe boot.
        wp_add_inline_script(
                'ccpatio-3d-bridge',
                'window.__CCPATIO_3D_CFG=' . wp_json_encode( $cfg ) . ';'
                . '(function(){function boot(){try{if(window.CCPatioHub3dBridge){window.CCPatioHub3dBridge.mount(window.__CCPATIO_3D_CFG||{});}}catch(e){console.warn(e);}}'
                . 'if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",boot);}else{boot();}'
                . 'setTimeout(boot,1200);})();',
                'after'
        );
}
add_action( 'wp_enqueue_scripts', 'ccpatio_hub_enqueue_owned_3d_bridge', 40 );

/**
 * Stamp nitro-exclude on enqueued 3D scripts + trigger Nitro permalink purge when Hub flips engine meta.
 */
function ccpatio_hub_3d_script_loader_tag( $tag, $handle, $src ) {
        if ( 'ccpatio-3d-bridge' !== $handle && 'ccpatio-viewer-3d' !== $handle ) {
                return $tag;
        }
        if ( false === strpos( $tag, 'data-nitro-exclude' ) ) {
                $tag = str_replace( '<script ', '<script data-nitro-exclude="true" class="nitro-exclude" ', $tag );
        }
        return $tag;
}
add_filter( 'script_loader_tag', 'ccpatio_hub_3d_script_loader_tag', 10, 3 );

function ccpatio_hub_purge_nitro_on_3d_engine_meta( $meta_id, $object_id, $meta_key, $_meta_value ) {
        if ( '_ccpatio_3d_engine' !== $meta_key && '_ccpatio_3d_candidate_manifest_json' !== $meta_key && '_ccpatio_3d_manifest_json' !== $meta_key ) {
                return;
        }
        $url = get_permalink( (int) $object_id );
        if ( ! $url ) {
                return;
        }
        if ( function_exists( 'nitropack_sdk_purge' ) ) {
                try {
                        // v1.8.22: URL first — a null first argument makes NitroPack purge the whole site.
                        nitropack_sdk_purge( $url, null, 'ccpatio-w3d-meta' );
                } catch ( \\Throwable $e ) {
                        if ( function_exists( 'error_log' ) ) {
                                error_log( '[ccpatio-hub-shipping] nitro purge ' . $e->getMessage() );
                        }
                }
        }
}
add_action( 'updated_post_meta', 'ccpatio_hub_purge_nitro_on_3d_engine_meta', 20, 4 );
add_action( 'added_post_meta', 'ccpatio_hub_purge_nitro_on_3d_engine_meta', 20, 4 );

/**
 * v1.8.18 one-time PrimeView _w3d_* restore (operator-approved):
 *   #30777 Dining Bench   — model + materials from draft twin #28136 (apex host rewritten to www)
 *   #27660 Bravada Armless — _w3d_ keys from reports/track1-v1815-2026-12-13T21-13-02/pre-track1-backup.json
 *   #30852 Bravada Coffee  — SketchUp materials mapped like trashed twin #27865:
 *                            _Carrera_Marble_14 → Dekton (cushion target), _Color_M06_4 → Frame
 * Runs once on init behind option ccpatio_v1818_w3d_restore_v1 (add_option lock = single writer).
 * Prior _w3d_* values go to ccpatio_v1818_w3d_restore_backup_v1 BEFORE any write. Writes ONLY _w3d_*
 * keys (never stock, prices or variations) and skips any post whose _sku no longer matches the plan.
 */
function ccpatio_hub_v1818_w3d_restore_plan() {
        $uploads = 'https://www.ccpatio.com/wp-content/uploads/2026/05/';
        $seat_materials = '{"_Color_M06_4":{"color":"#545557"},"_Color_M06_5":{"color":"#000"},"Frame":{"color":"#545557"},"Cushion":{"color":"#8F8E85"},"Pillow":{"color":"#545557"},"Clip":{"color":"#545557"}}';
        return array(
                30777 => array(
                        'sku'  => 'FIN-WFT-DIN-BCH-72X22-PARENT',
                        'meta' => array(
                                '_w3d_enabled'              => 'yes',
                                '_w3d_model_url'            => $uploads . '43-Dining-bench-w-no-arms-72-x-22-1.obj',
                                '_w3d_model_type'           => 'auto',
                                '_w3d_viewer_height'        => '520',
                                '_w3d_background'           => '#f7f7f7',
                                '_w3d_camera_position'      => '2.1727,0.4661,0.6546',
                                '_w3d_swatch_material'      => 'Cushion',
                                '_w3d_frame_material'       => 'Frame',
                                '_w3d_pillow_material'      => '',
                                '_w3d_top_material'         => '',
                                '_w3d_swatch_texture_scale' => '12',
                                '_w3d_base_materials'       => $seat_materials,
                                '_w3d_thumbnail_id'         => '29345',
                        ),
                ),
                27660 => array(
                        'sku'  => 'FIN-BRV-ARM-SOF-34X34-PARENT',
                        'meta' => array(
                                '_w3d_enabled'              => 'yes',
                                '_w3d_model_url'            => $uploads . '5-BRAVADA-armless-sofa-72-1.obj',
                                '_w3d_model_type'           => 'auto',
                                '_w3d_viewer_height'        => '520',
                                '_w3d_background'           => '#f7f7f7',
                                '_w3d_camera_position'      => '0.4552,0.5084,1.759',
                                '_w3d_swatch_material'      => 'Cushion',
                                '_w3d_frame_material'       => 'Frame',
                                '_w3d_pillow_material'      => 'Pillow',
                                '_w3d_swatch_texture_scale' => '12',
                                '_w3d_base_materials'       => $seat_materials,
                                '_w3d_thumbnail_id'         => '28904',
                        ),
                ),
                30852 => array(
                        'sku'  => 'FIN-BRV-COF-TAB-28X42-PARENT',
                        'meta' => array(
                                '_w3d_enabled'              => 'yes',
                                '_w3d_model_url'            => $uploads . '28-Bravada-coffee-table-42-x-28.obj',
                                '_w3d_model_type'           => 'auto',
                                '_w3d_viewer_height'        => '520',
                                '_w3d_background'           => '#f7f7f7',
                                '_w3d_camera_position'      => '1.7534,0.6127,1.58',
                                '_w3d_swatch_material'      => '_Carrera_Marble_14',
                                '_w3d_frame_material'       => '_Color_M06_4',
                                '_w3d_pillow_material'      => '',
                                '_w3d_top_material'         => '',
                                '_w3d_swatch_texture_scale' => '3.5',
                                '_w3d_base_materials'       => '{"_Carrera_Marble_14":{"color":"#8F8E85"},"_Color_M06_4":{"color":"#545557"}}',
                                '_w3d_thumbnail_id'         => '29283',
                        ),
                ),
        );
}

function ccpatio_hub_v1818_w3d_values_equal( $key, $current, $target ) {
        if ( (string) $current === (string) $target ) {
                return true;
        }
        if ( '_w3d_base_materials' === $key ) {
                $a = json_decode( (string) $current, true );
                $b = json_decode( (string) $target, true );
                return is_array( $a ) && is_array( $b ) && $a == $b;
        }
        return false;
}

function ccpatio_hub_v1818_w3d_self_heal() {
        if ( ! function_exists( 'get_option' ) || false !== get_option( 'ccpatio_v1818_w3d_restore_v1', false ) ) {
                return;
        }
        if ( ! function_exists( 'add_option' ) || ! add_option( 'ccpatio_v1818_w3d_restore_lock_v1', gmdate( 'c' ), '', 'no' ) ) {
                return;
        }
        $applied = array();
        $skipped = array();
        try {
                $backup  = array();
                $targets = array();
                foreach ( ccpatio_hub_v1818_w3d_restore_plan() as $pid => $row ) {
                        $post = get_post( (int) $pid );
                        if ( ! $post || 'product' !== $post->post_type ) {
                                $skipped[ $pid ] = 'not_a_product';
                                continue;
                        }
                        $sku = strtoupper( trim( (string) get_post_meta( (int) $pid, '_sku', true ) ) );
                        if ( $sku !== $row['sku'] ) {
                                $skipped[ $pid ] = 'sku_mismatch:' . $sku;
                                continue;
                        }
                        $prior = array();
                        foreach ( (array) get_post_meta( (int) $pid ) as $key => $values ) {
                                if ( 0 === strpos( (string) $key, '_w3d_' ) ) {
                                        $prior[ $key ] = $values;
                                }
                        }
                        $backup[ $pid ]  = array( 'sku' => $sku, 'status' => (string) $post->post_status, 'w3d' => $prior );
                        $targets[ $pid ] = $row['meta'];
                }
                update_option( 'ccpatio_v1818_w3d_restore_backup_v1', wp_json_encode( array( 'at' => gmdate( 'c' ), 'products' => $backup ) ), false );
                foreach ( $targets as $pid => $meta ) {
                        $written = array();
                        foreach ( $meta as $key => $value ) {
                                if ( 0 !== strpos( (string) $key, '_w3d_' ) ) {
                                        continue;
                                }
                                if ( metadata_exists( 'post', (int) $pid, $key ) && ccpatio_hub_v1818_w3d_values_equal( $key, get_post_meta( (int) $pid, $key, true ), $value ) ) {
                                        continue;
                                }
                                update_post_meta( (int) $pid, $key, $value );
                                $written[] = $key;
                        }
                        $applied[ $pid ] = $written;
                        if ( function_exists( 'clean_post_cache' ) ) {
                                clean_post_cache( (int) $pid );
                        }
                        if ( function_exists( 'wc_delete_product_transients' ) ) {
                                wc_delete_product_transients( (int) $pid );
                        }
                        do_action( 'litespeed_purge_post', (int) $pid );
                        if ( function_exists( 'nitropack_sdk_purge' ) && function_exists( 'get_permalink' ) ) {
                                try {
                                        $permalink = get_permalink( (int) $pid );
                                        if ( is_string( $permalink ) && '' !== $permalink ) {
                                                nitropack_sdk_purge( $permalink, null, 'ccpatio-w3d-self-heal' );
                                        }
                                } catch ( \\Throwable $ignored ) {
                                        unset( $ignored );
                                }
                        }
                }
                update_option( 'ccpatio_v1818_w3d_restore_v1', array( 'version' => CCPATIO_HUB_SHIPPING_VERSION, 'at' => gmdate( 'c' ), 'applied' => $applied, 'skipped' => $skipped ), true );
        } catch ( \\Throwable $e ) {
                update_option( 'ccpatio_v1818_w3d_restore_v1', array( 'version' => CCPATIO_HUB_SHIPPING_VERSION, 'at' => gmdate( 'c' ), 'applied' => $applied, 'skipped' => $skipped, 'error' => $e->getMessage() ), true );
        }
}
add_action( 'init', function(){ ccpatio_hub_try_action( 'ccpatio_hub_v1818_w3d_self_heal' ); }, 30 );

/**
 * v1.8.21 — W3D native handshake (adapter / sync / mode / molded-white strip).
 * v1.8.21-B — Hub-driven dynamic overlay (seed + wp_options), HMAC push, tombstones, last_good_hash.
 * Baked rows are N1 bootstrap defaults only; effective registry merges ccpatio_hub_w3d_dynamic_swatches.
 */
function ccpatio_hub_w3d_registry_rows() {
        static $rows = null;
        if ( null !== $rows ) {
                return $rows;
        }
        $rows = json_decode( '' . '${W3D_REGISTRY_JSON}' . '', true );
        if ( ! is_array( $rows ) ) {
                $rows = array();
        }
        return $rows;
}

function ccpatio_hub_w3d_allowed_texture_hosts() {
        static $hosts = null;
        if ( null !== $hosts ) {
                return $hosts;
        }
        $hosts = json_decode( '' . '${W3D_ALLOWED_TEXTURE_HOSTS_JSON}' . '', true );
        if ( ! is_array( $hosts ) ) {
                $hosts = array( 'www.ccpatio.com', 'ccpatio.com' );
        }
        return $hosts;
}

function ccpatio_hub_get_dynamic_swatches() {
        $dyn = get_option( 'ccpatio_hub_w3d_dynamic_swatches', array() );
        return is_array( $dyn ) ? $dyn : array();
}

/**
 * Seed (32 baked) + label-keyed overlay. Overlay may update url/scale, add labels, or tombstone.
 *
 * @return array<int,array<string,mixed>>
 */
function ccpatio_hub_get_effective_w3d_registry() {
        $map = array();
        foreach ( ccpatio_hub_w3d_registry_rows() as $row ) {
                if ( ! is_array( $row ) ) {
                        continue;
                }
                $label = (string) ( $row['label'] ?? '' );
                if ( '' === $label ) {
                        continue;
                }
                $map[ $label ] = array(
                        'label' => $label,
                        'group' => (string) ( $row['group'] ?? '' ),
                        'sku'   => (string) ( $row['sku'] ?? '' ),
                        'url'   => (string) ( $row['url'] ?? '' ),
                        'scale' => array_key_exists( 'scale', $row ) ? $row['scale'] : null,
                );
        }
        foreach ( ccpatio_hub_get_dynamic_swatches() as $key => $row ) {
                if ( ! is_array( $row ) ) {
                        continue;
                }
                $lab = (string) ( $row['label'] ?? $key );
                if ( '' === $lab ) {
                        continue;
                }
                $prev = isset( $map[ $lab ] )
                        ? $map[ $lab ]
                        : array(
                                'label' => $lab,
                                'group' => '',
                                'sku'   => '',
                                'url'   => '',
                                'scale' => null,
                        );
                if ( array_key_exists( 'group', $row ) && null !== $row['group'] && '' !== (string) $row['group'] ) {
                        $prev['group'] = (string) $row['group'];
                }
                if ( array_key_exists( 'sku', $row ) && null !== $row['sku'] && '' !== (string) $row['sku'] ) {
                        $prev['sku'] = (string) $row['sku'];
                }
                if ( array_key_exists( 'url', $row ) && is_string( $row['url'] ) && '' !== $row['url'] ) {
                        $prev['url'] = (string) $row['url'];
                }
                if ( array_key_exists( 'scale', $row ) ) {
                        $prev['scale'] = $row['scale'];
                }
                if ( ! empty( $row['removed'] ) ) {
                        $prev['removed'] = true;
                } else {
                        unset( $prev['removed'] );
                }
                $prev['label'] = $lab;
                $map[ $lab ]   = $prev;
        }
        return array_values( $map );
}

/** Active rows for W3D_Swatches::upsert_swatch — excludes removed===true tombstones. */
function ccpatio_hub_w3d_active_registry_rows() {
        $out = array();
        foreach ( ccpatio_hub_get_effective_w3d_registry() as $row ) {
                if ( ! empty( $row['removed'] ) ) {
                        continue;
                }
                $out[] = $row;
        }
        return $out;
}

function ccpatio_hub_w3d_registry_hash() {
        $rows = ccpatio_hub_w3d_registry_rows();
        usort(
                $rows,
                function( $a, $b ) {
                        return strcmp( (string) ( $a['label'] ?? '' ), (string) ( $b['label'] ?? '' ) );
                }
        );
        return hash( 'sha256', wp_json_encode( $rows ) );
}

/** Canonical sorted effective registry hash (includes tombstones). */
function ccpatio_hub_w3d_effective_hash() {
        $rows = ccpatio_hub_get_effective_w3d_registry();
        usort(
                $rows,
                function( $a, $b ) {
                        return strcmp( (string) ( $a['label'] ?? '' ), (string) ( $b['label'] ?? '' ) );
                }
        );
        return hash( 'sha256', wp_json_encode( $rows ) );
}

function ccpatio_hub_w3d_phase1_pdp_ids() {
        static $ids = null;
        if ( null !== $ids ) {
                return $ids;
        }
        $ids = json_decode( '' . '${PHASE1_52_PDP_IDS_JSON}' . '', true );
        if ( ! is_array( $ids ) ) {
                $ids = array();
        }
        return array_map( 'intval', $ids );
}

function ccpatio_hub_w3d_molded_white_ids() {
        static $ids = null;
        if ( null !== $ids ) {
                return $ids;
        }
        $ids = json_decode( '' . '${MOLDED_WHITE_STRIP_IDS_JSON}' . '', true );
        if ( ! is_array( $ids ) ) {
                $ids = array();
        }
        return array_map( 'intval', $ids );
}

function ccpatio_hub_w3d_type_allows( $t, $builtin, $want_null = false ) {
        if ( null === $t ) {
                return true;
        }
        if ( $t instanceof \\ReflectionNamedType ) {
                if ( $want_null && $t->allowsNull() ) {
                        return true;
                }
                if ( $t->isBuiltin() && $t->getName() === $builtin ) {
                        return true;
                }
                if ( ! $t->isBuiltin() && 'object' === $builtin ) {
                        return true;
                }
                return false;
        }
        if ( $t instanceof \\ReflectionUnionType ) {
                foreach ( $t->getTypes() as $inner ) {
                        if ( ccpatio_hub_w3d_type_allows( $inner, $builtin, $want_null ) ) {
                                return true;
                        }
                }
                return false;
        }
        return false;
}

/**
 * @return array{shape:string,callable:callable|null,reason:string}
 */
function ccpatio_hub_w3d_swatch_adapter() {
        if ( ! class_exists( 'W3D_Swatches' ) || ! method_exists( 'W3D_Swatches', 'upsert_swatch' ) ) {
                return array(
                        'shape'    => 'absent',
                        'callable' => null,
                        'reason'   => 'W3D_Swatches::upsert_swatch missing',
                );
        }
        try {
                $m = new \\ReflectionMethod( 'W3D_Swatches', 'upsert_swatch' );
        } catch ( \\Throwable $e ) {
                return array(
                        'shape'    => 'unsupported:reflect',
                        'callable' => null,
                        'reason'   => $e->getMessage(),
                );
        }
        if ( ! $m->isPublic() ) {
                return array(
                        'shape'    => 'unsupported:not-public',
                        'callable' => null,
                        'reason'   => 'upsert_swatch is not public',
                );
        }
        $callable = null;
        if ( $m->isStatic() ) {
                $callable = array( 'W3D_Swatches', 'upsert_swatch' );
        } elseif ( method_exists( 'W3D_Swatches', 'instance' ) ) {
                try {
                        $inst = \\W3D_Swatches::instance();
                        if ( is_object( $inst ) ) {
                                $callable = array( $inst, 'upsert_swatch' );
                        }
                } catch ( \\Throwable $e ) {
                        return array(
                                'shape'    => 'unsupported:not-static',
                                'callable' => null,
                                'reason'   => 'instance() failed: ' . $e->getMessage(),
                        );
                }
        }
        if ( ! is_callable( $callable ) ) {
                return array(
                        'shape'    => 'unsupported:not-static',
                        'callable' => null,
                        'reason'   => 'upsert_swatch is instance method without W3D_Swatches::instance()',
                );
        }
        $params = $m->getParameters();
        $count  = count( $params );
        $p1     = $params[1] ?? null;
        $p2     = $params[2] ?? null;
        $p3     = $params[3] ?? null;
        $shape  = 'unsupported:' . (string) $count;
        $reason = 'unrecognised upsert_swatch signature (' . $count . ' params)';

        if ( $count >= 4 && $p2 && $p3
                && ccpatio_hub_w3d_type_allows( $p2->getType(), 'string' )
                && ccpatio_hub_w3d_type_allows( $p3->getType(), 'float', true )
        ) {
                $shape  = 'yardi4';
                $reason = 'label, attachment_id, texture_url, scale';
        } elseif ( $count >= 3 && $p1 && $p2
                && ccpatio_hub_w3d_type_allows( $p1->getType(), 'int' )
                && ccpatio_hub_w3d_type_allows( $p1->getType(), 'string' )
                && ccpatio_hub_w3d_type_allows( $p2->getType(), 'float' )
        ) {
                $shape  = 'union3';
                $reason = 'label, url|attachment_id union, scale';
        } elseif ( $count >= 2 && $p1
                && ccpatio_hub_w3d_type_allows( $p1->getType(), 'int' )
                && ! ccpatio_hub_w3d_type_allows( $p1->getType(), 'string' )
        ) {
                $shape  = 'legacy2';
                $reason = 'PrimeView W3D_Swatches::upsert_swatch is the int-only build — update PrimeView; Hub stays in Legacy mode.';
                return array(
                        'shape'    => $shape,
                        'callable' => null,
                        'reason'   => $reason,
                );
        } else {
                return array(
                        'shape'    => $shape,
                        'callable' => null,
                        'reason'   => $reason,
                );
        }

        return array(
                'shape'    => $shape,
                'callable' => $callable,
                'reason'   => $reason,
        );
}

function ccpatio_hub_w3d_build_upsert_args( $shape, $params, $label, $url, $scale ) {
        $by_name = array();
        foreach ( $params as $p ) {
                $by_name[ $p->getName() ] = $p;
        }
        $named = array();
        if ( isset( $by_name['label'] ) ) {
                $named['label'] = $label;
        }
        if ( isset( $by_name['attachment_id'] ) ) {
                $named['attachment_id'] = 0;
        }
        if ( isset( $by_name['texture_url'] ) ) {
                $named['texture_url'] = $url;
        } elseif ( isset( $by_name['url'] ) ) {
                $named['url'] = $url;
        } elseif ( isset( $by_name['source'] ) ) {
                $named['source'] = $url;
        }
        if ( isset( $by_name['scale'] ) ) {
                $named['scale'] = $scale;
        }
        if ( count( $named ) >= 2 ) {
                $args = array();
                foreach ( $params as $p ) {
                        $n = $p->getName();
                        if ( array_key_exists( $n, $named ) ) {
                                $args[] = $named[ $n ];
                        } elseif ( $p->isDefaultValueAvailable() ) {
                                $args[] = $p->getDefaultValue();
                        } else {
                                $args[] = null;
                        }
                }
                return $args;
        }
        if ( 'yardi4' === $shape ) {
                return array( $label, 0, $url, $scale );
        }
        if ( 'union3' === $shape ) {
                return array( $label, $url, $scale );
        }
        return array( $label, $url, $scale );
}

/**
 * v1.8.22: let the Cloudflare WP plugin purge APO (desktop + mobile) for our W3D sync.
 * Cloudflare calls purgeCacheByRelevantURLs( $post_ids ) for every action in this list.
 */
function ccpatio_hub_w3d_cf_purge_actions( $actions ) {
        if ( ! is_array( $actions ) ) {
                $actions = array();
        }
        if ( ! in_array( 'ccpatio_hub_w3d_cf_purge', $actions, true ) ) {
                $actions[] = 'ccpatio_hub_w3d_cf_purge';
        }
        return $actions;
}
add_filter( 'cloudflare_purge_url_actions', 'ccpatio_hub_w3d_cf_purge_actions' );

function ccpatio_hub_purge_phase1_pdp_caches( $ids = null ) {
        if ( ! is_array( $ids ) || 0 === count( $ids ) ) {
                $ids = ccpatio_hub_w3d_phase1_pdp_ids();
        }
        $purged = array();
        foreach ( $ids as $id ) {
                $id = (int) $id;
                if ( $id <= 0 ) {
                        continue;
                }
                $purged[] = $id;
                try {
                        if ( function_exists( 'clean_post_cache' ) ) {
                                clean_post_cache( $id );
                        }
                } catch ( \\Throwable $e ) { /* continue */ }
                try {
                        do_action( 'litespeed_purge_post', $id );
                } catch ( \\Throwable $e ) { /* continue */ }
                try {
                        if ( function_exists( 'nitropack_sdk_purge' ) && function_exists( 'get_permalink' ) ) {
                                $permalink = get_permalink( $id );
                                if ( is_string( $permalink ) && '' !== $permalink ) {
                                        nitropack_sdk_purge( $permalink, null, 'ccpatio-w3d-sync' );
                                }
                        }
                } catch ( \\Throwable $e ) { /* continue */ }
        }
        // v1.8.22: one Cloudflare APO purge for the whole batch (never per ID).
        if ( ! empty( $purged ) ) {
                try {
                        do_action( 'ccpatio_hub_w3d_cf_purge', $purged );
                } catch ( \\Throwable $e ) { /* continue */ }
        }
}

/**
 * @param bool       $dry_run
 * @param array|null $purge_ids optional positive ints; falls back to PHASE1_52_PDP_IDS
 * @return array{hash:string,shape:string,at:string,ok:bool,failed:array,dry_run:bool,plugin_ver:string,last_good_hash:string}
 */
function ccpatio_hub_w3d_swatch_sync( $dry_run = false, $purge_ids = null ) {
        $lock_key = 'ccpatio_hub_w3d_sync_lock';
        $now      = time();
        $prev_state = get_option( 'ccpatio_hub_w3d_swatch_sync_state', array() );
        if ( ! is_array( $prev_state ) ) {
                $prev_state = array();
        }
        $prev_last_good = isset( $prev_state['last_good_hash'] ) ? (string) $prev_state['last_good_hash'] : '';
        $got      = add_option( $lock_key, $now, '', 'no' );
        if ( ! $got ) {
                $prev = (int) get_option( $lock_key, 0 );
                if ( $prev > 0 && ( $now - $prev ) < 120 ) {
                        return array(
                                'hash'           => ccpatio_hub_w3d_effective_hash(),
                                'shape'          => 'locked',
                                'at'             => gmdate( 'c' ),
                                'ok'             => false,
                                'failed'         => array( array( 'label' => '*', 'error' => 'sync lock held' ) ),
                                'dry_run'        => (bool) $dry_run,
                                'plugin_ver'     => defined( 'CCPATIO_HUB_SHIPPING_VERSION' ) ? CCPATIO_HUB_SHIPPING_VERSION : '',
                                'last_good_hash' => $prev_last_good,
                        );
                }
                update_option( $lock_key, $now, false );
        }
        $adapter = ccpatio_hub_w3d_swatch_adapter();
        $shape   = (string) $adapter['shape'];
        $failed  = array();
        $ok_n    = 0;
        $hash    = ccpatio_hub_w3d_effective_hash();
        if ( in_array( $shape, array( 'yardi4', 'union3' ), true ) && is_callable( $adapter['callable'] ) ) {
                try {
                        $m      = new \\ReflectionMethod( 'W3D_Swatches', 'upsert_swatch' );
                        $params = $m->getParameters();
                } catch ( \\Throwable $e ) {
                        $params = array();
                        $failed[] = array( 'label' => '*', 'error' => $e->getMessage() );
                }
                foreach ( ccpatio_hub_w3d_active_registry_rows() as $row ) {
                        $label = (string) ( $row['label'] ?? '' );
                        $url   = (string) ( $row['url'] ?? '' );
                        $scale = array_key_exists( 'scale', $row ) ? $row['scale'] : null;
                        if ( '' === $label || '' === $url ) {
                                $failed[] = array( 'label' => $label, 'error' => 'missing label/url' );
                                continue;
                        }
                        if ( $dry_run ) {
                                $ok_n++;
                                continue;
                        }
                        try {
                                $args = ccpatio_hub_w3d_build_upsert_args( $shape, $params, $label, $url, $scale );
                                $ret  = call_user_func_array( $adapter['callable'], $args );
                                if ( true !== $ret ) {
                                        $failed[] = array( 'label' => $label, 'error' => 'non-true return' );
                                        continue;
                                }
                                $ok_n++;
                        } catch ( \\Throwable $e ) {
                                $failed[] = array( 'label' => $label, 'error' => $e->getMessage() );
                                continue;
                        }
                }
        } else {
                $failed[] = array( 'label' => '*', 'error' => $adapter['reason'] );
        }
        $ok = ( 0 === count( $failed ) && $ok_n > 0 );
        // Persist last_good_hash ONLY on full non-dry-run success — never drop Native on a partial push.
        $last_good = $prev_last_good;
        if ( ! $dry_run && $ok && empty( $failed ) ) {
                $last_good = $hash;
        }
        $state = array(
                'hash'           => $hash,
                'shape'          => $shape,
                'at'             => gmdate( 'c' ),
                'ok'             => $ok,
                'failed'         => $failed,
                'dry_run'        => (bool) $dry_run,
                'plugin_ver'     => defined( 'CCPATIO_HUB_SHIPPING_VERSION' ) ? CCPATIO_HUB_SHIPPING_VERSION : '',
                'last_good_hash' => $last_good,
        );
        update_option( 'ccpatio_hub_w3d_swatch_sync_state', $state, false );
        if ( ! $dry_run && ! empty( $state['ok'] ) ) {
                ccpatio_hub_purge_phase1_pdp_caches( $purge_ids );
        }
        delete_option( $lock_key );
        return $state;
}

function ccpatio_hub_w3d_native_mode() {
        $mode = (string) get_option( 'ccpatio_hub_w3d_native_mode', 'live' );
        if ( ! in_array( $mode, array( 'live', 'log', 'off' ), true ) ) {
                return 'live';
        }
        return $mode;
}

/**
 * Native when mode=live AND shape in {yardi4,union3} AND last_good_hash is non-empty.
 * Partial push failures report failed[] without flipping storefronts back to Legacy.
 *
 * @return array{native:bool,tag:string,reason:string}
 */
function ccpatio_hub_w3d_is_native() {
        $mode = ccpatio_hub_w3d_native_mode();
        if ( 'off' === $mode ) {
                return array( 'native' => false, 'tag' => 'legacy:off', 'reason' => 'mode=off' );
        }
        $adapter = ccpatio_hub_w3d_swatch_adapter();
        $shape   = (string) $adapter['shape'];
        if ( ! in_array( $shape, array( 'yardi4', 'union3' ), true ) ) {
                return array( 'native' => false, 'tag' => 'legacy:' . $shape, 'reason' => (string) $adapter['reason'] );
        }
        if ( 'live' !== $mode ) {
                return array( 'native' => false, 'tag' => 'legacy:log', 'reason' => 'mode=log (dry testing; Legacy JS remains)' );
        }
        $state = get_option( 'ccpatio_hub_w3d_swatch_sync_state', array() );
        if ( ! is_array( $state ) ) {
                $state = array();
        }
        if ( empty( $state['last_good_hash'] ) ) {
                return array( 'native' => false, 'tag' => 'legacy:sync', 'reason' => 'last_good_hash empty (awaiting first successful sync)' );
        }
        return array( 'native' => true, 'tag' => 'native', 'reason' => 'live+last_good_hash' );
}

function ccpatio_hub_w3d_hub_secret() {
        $defaults = function_exists( 'ccpatio_hub_sync_defaults' ) ? ccpatio_hub_sync_defaults() : array();
        $opts     = wp_parse_args( get_option( 'ccpatio_hub_sync_settings', array() ), $defaults );
        $secret   = isset( $opts['shared_secret'] ) ? (string) $opts['shared_secret'] : '';
        if ( '' === $secret && defined( 'CCPATIO_HUB_BAKED_SHARED_SECRET' ) && CCPATIO_HUB_BAKED_SHARED_SECRET && false === strpos( CCPATIO_HUB_BAKED_SHARED_SECRET, '%%CCPATIO_' ) ) {
                $secret = (string) CCPATIO_HUB_BAKED_SHARED_SECRET;
        }
        return $secret;
}

/**
 * Hub HMAC-SHA256 auth for server-to-server w3d-swatches/sync.
 * Headers: X-CCPatio-Timestamp, X-CCPatio-Nonce, X-CCPatio-Signature.
 *
 * @param WP_REST_Request $req
 * @return true|WP_Error
 */
function ccpatio_hub_w3d_verify_hub_hmac( $req ) {
        $secret = ccpatio_hub_w3d_hub_secret();
        if ( '' === $secret ) {
                return new \\WP_Error( 'ccpatio_w3d_hmac', 'Hub sync secret not configured', array( 'status' => 401 ) );
        }
        $ts    = $req->get_header( 'x-ccpatio-timestamp' );
        $nonce = $req->get_header( 'x-ccpatio-nonce' );
        $sig   = $req->get_header( 'x-ccpatio-signature' );
        if ( ! is_string( $ts ) || ! preg_match( '/^-?\\d+$/', $ts ) ) {
                return new \\WP_Error( 'ccpatio_w3d_hmac_ts', 'invalid timestamp', array( 'status' => 401 ) );
        }
        $ts_i = (int) $ts;
        if ( abs( time() - $ts_i ) > 300 ) {
                return new \\WP_Error( 'ccpatio_w3d_hmac_ts', 'timestamp out of range', array( 'status' => 401 ) );
        }
        if ( ! is_string( $nonce ) || strlen( $nonce ) < 16 || strlen( $nonce ) > 128 || ! preg_match( '/^[\\x20-\\x7E]+$/', $nonce ) ) {
                return new \\WP_Error( 'ccpatio_w3d_hmac_nonce', 'invalid nonce', array( 'status' => 401 ) );
        }
        $nonce_key = 'ccpatio_w3d_n_' . hash( 'sha256', $nonce );
        if ( false !== get_transient( $nonce_key ) ) {
                return new \\WP_Error( 'ccpatio_w3d_hmac_replay', 'nonce replay', array( 'status' => 401 ) );
        }
        $raw = $req->get_body();
        if ( ! is_string( $raw ) ) {
                $raw = '';
        }
        $expect = hash_hmac( 'sha256', $ts . '.' . $nonce . '.' . $raw, $secret );
        $got    = is_string( $sig ) ? strtolower( $sig ) : '';
        if ( ! hash_equals( strtolower( $expect ), $got ) ) {
                return new \\WP_Error( 'ccpatio_w3d_hmac_sig', 'bad signature', array( 'status' => 401 ) );
        }
        set_transient( $nonce_key, '1', 600 );
        return true;
}

/**
 * Validate Hub push swatch patches (HTTP 400 on violation, before mutating options).
 *
 * @param mixed $swatches
 * @return array|WP_Error map keyed by label
 */
function ccpatio_hub_w3d_validate_swatch_push( $swatches ) {
        if ( ! is_array( $swatches ) ) {
                return new \\WP_Error( 'ccpatio_w3d_swatches', 'swatches must be an array', array( 'status' => 400 ) );
        }
        if ( count( $swatches ) > 200 ) {
                return new \\WP_Error( 'ccpatio_w3d_swatches', 'swatches max 200', array( 'status' => 400 ) );
        }
        $hosts = ccpatio_hub_w3d_allowed_texture_hosts();
        $out   = array();
        foreach ( $swatches as $row ) {
                if ( ! is_array( $row ) ) {
                        return new \\WP_Error( 'ccpatio_w3d_swatches', 'each swatch must be an object', array( 'status' => 400 ) );
                }
                $label = isset( $row['label'] ) ? trim( (string) $row['label'] ) : '';
                if ( '' === $label || strlen( $label ) > 120 || preg_match( '/[<>\\x00-\\x1F\\x7F]/', $label ) ) {
                        return new \\WP_Error( 'ccpatio_w3d_swatches', 'invalid label', array( 'status' => 400 ) );
                }
                $removed = ! empty( $row['removed'] );
                // Tombstones store ONLY label + removed — never scale/url (avoids 0.0 poison).
                if ( $removed ) {
                        $out[ $label ] = array(
                                'label'   => $label,
                                'removed' => true,
                        );
                        continue;
                }
                $patch = array( 'label' => $label );
                if ( array_key_exists( 'group', $row ) && null !== $row['group'] ) {
                        $patch['group'] = sanitize_text_field( (string) $row['group'] );
                }
                if ( array_key_exists( 'sku', $row ) && null !== $row['sku'] ) {
                        $patch['sku'] = sanitize_text_field( (string) $row['sku'] );
                }
                if ( ! isset( $row['url'] ) || ! is_string( $row['url'] ) ) {
                        return new \\WP_Error( 'ccpatio_w3d_swatches', 'url required unless removed', array( 'status' => 400 ) );
                }
                $parts = wp_parse_url( $row['url'] );
                $host  = is_array( $parts ) && isset( $parts['host'] ) ? (string) $parts['host'] : '';
                $scheme = is_array( $parts ) && isset( $parts['scheme'] ) ? strtolower( (string) $parts['scheme'] ) : '';
                if ( 'https' !== $scheme || ! in_array( $host, $hosts, true ) ) {
                        return new \\WP_Error( 'ccpatio_w3d_swatches', 'url host not allowlisted', array( 'status' => 400 ) );
                }
                $patch['url'] = (string) $row['url'];
                if ( array_key_exists( 'scale', $row ) ) {
                        if ( null === $row['scale'] ) {
                                $patch['scale'] = null;
                        } elseif ( is_numeric( $row['scale'] ) ) {
                                $scale = (float) $row['scale'];
                                if ( ! is_finite( $scale ) || $scale < 0.25 || $scale > 200.0 ) {
                                        return new \\WP_Error( 'ccpatio_w3d_swatches', 'scale out of range', array( 'status' => 400 ) );
                                }
                                $patch['scale'] = $scale;
                        } else {
                                return new \\WP_Error( 'ccpatio_w3d_swatches', 'invalid scale', array( 'status' => 400 ) );
                        }
                }
                $out[ $label ] = $patch;
        }
        return $out;
}

/**
 * @param mixed $ids
 * @return array|WP_Error
 */
function ccpatio_hub_w3d_validate_purge_ids( $ids ) {
        if ( null === $ids || ( is_array( $ids ) && 0 === count( $ids ) ) ) {
                return array();
        }
        if ( ! is_array( $ids ) ) {
                return new \\WP_Error( 'ccpatio_w3d_purge', 'purge_product_ids must be an array', array( 'status' => 400 ) );
        }
        if ( count( $ids ) > 500 ) {
                return new \\WP_Error( 'ccpatio_w3d_purge', 'purge_product_ids max 500', array( 'status' => 400 ) );
        }
        $out = array();
        foreach ( $ids as $id ) {
                if ( is_bool( $id ) || ! is_numeric( $id ) ) {
                        return new \\WP_Error( 'ccpatio_w3d_purge', 'purge_product_ids must be positive ints', array( 'status' => 400 ) );
                }
                $n = (int) $id;
                if ( $n <= 0 || (float) $id !== (float) $n ) {
                        return new \\WP_Error( 'ccpatio_w3d_purge', 'purge_product_ids must be positive ints', array( 'status' => 400 ) );
                }
                $out[] = $n;
        }
        return $out;
}

add_action(
        'wp_head',
        function() {
                if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                        return;
                }
                $info = ccpatio_hub_w3d_is_native();
                echo '<meta name="x-ccpatio-w3d-mode" content="' . esc_attr( $info['tag'] ) . '" />' . "\\n";
        },
        1
);

add_action(
        'admin_notices',
        function() {
                if ( ! current_user_can( 'manage_woocommerce' ) ) {
                        return;
                }
                $adapter = ccpatio_hub_w3d_swatch_adapter();
                if ( 'legacy2' === $adapter['shape'] ) {
                        echo '<div class="notice notice-warning"><p>' . esc_html( $adapter['reason'] ) . '</p></div>';
                }
        }
);

add_action(
        'admin_init',
        function() {
                if ( ! current_user_can( 'manage_woocommerce' ) ) {
                        return;
                }
                $adapter = ccpatio_hub_w3d_swatch_adapter();
                if ( ! in_array( $adapter['shape'], array( 'yardi4', 'union3' ), true ) ) {
                        return;
                }
                $autosync = (string) get_option( 'ccpatio_hub_w3d_autosync', '0' );
                $hash     = ccpatio_hub_w3d_effective_hash();
                $state    = get_option( 'ccpatio_hub_w3d_swatch_sync_state', array() );
                $prev     = is_array( $state ) && isset( $state['hash'] ) ? (string) $state['hash'] : '';
                $attempted = (string) get_option( 'ccpatio_hub_w3d_autosync_attempted_hash', '' );
                if ( '0' === $autosync ) {
                        if ( $hash !== $prev ) {
                                add_action(
                                        'admin_notices',
                                        function() {
                                                echo '<div class="notice notice-info"><p>' . esc_html__( 'PrimeView URL+scale support detected — click Sync 3D Swatches Only', 'ccpatio-hub-shipping' ) . '</p></div>';
                                        }
                                );
                        }
                        return;
                }
                if ( '1' === $autosync && $hash !== $attempted ) {
                        update_option( 'ccpatio_hub_w3d_autosync_attempted_hash', $hash, false );
                        ccpatio_hub_w3d_swatch_sync( false );
                }
        }
);

add_action(
        'wp_ajax_ccpatio_hub_w3d_swatch_sync',
        function() {
                if ( ! current_user_can( 'manage_woocommerce' ) ) {
                        wp_send_json_error( array( 'message' => 'forbidden' ), 403 );
                }
                check_ajax_referer( 'ccpatio_hub_w3d_swatch_sync' );
                $dry = ! empty( $_POST['dry_run'] ) && '0' !== (string) $_POST['dry_run'] && 'false' !== (string) $_POST['dry_run'];
                $state = ccpatio_hub_w3d_swatch_sync( $dry );
                wp_send_json_success( $state );
        }
);

add_action(
        'rest_api_init',
        function() {
                register_rest_route(
                        'ccpatio-hub/v1',
                        '/w3d-swatches',
                        array(
                                'methods'             => 'GET',
                                'permission_callback' => function() {
                                        return current_user_can( 'manage_woocommerce' );
                                },
                                'callback'            => function() {
                                        $adapter = ccpatio_hub_w3d_swatch_adapter();
                                        $native  = ccpatio_hub_w3d_is_native();
                                        return array(
                                                'adapter'        => array(
                                                        'shape'  => $adapter['shape'],
                                                        'reason' => $adapter['reason'],
                                                ),
                                                'mode'           => ccpatio_hub_w3d_native_mode(),
                                                'native'         => $native,
                                                'hash'           => ccpatio_hub_w3d_effective_hash(),
                                                'baked_hash'     => ccpatio_hub_w3d_registry_hash(),
                                                'state'          => get_option( 'ccpatio_hub_w3d_swatch_sync_state', array() ),
                                                'rows'           => ccpatio_hub_get_effective_w3d_registry(),
                                                'baked_rows'     => ccpatio_hub_w3d_registry_rows(),
                                                'dynamic'        => ccpatio_hub_get_dynamic_swatches(),
                                                'autosync'       => (string) get_option( 'ccpatio_hub_w3d_autosync', '0' ),
                                        );
                                },
                        )
                );
                register_rest_route(
                        'ccpatio-hub/v1',
                        '/w3d-swatches/sync',
                        array(
                                'methods'             => 'POST',
                                'permission_callback' => function( $req ) {
                                        if ( current_user_can( 'manage_woocommerce' ) ) {
                                                return true;
                                        }
                                        return ccpatio_hub_w3d_verify_hub_hmac( $req );
                                },
                                'callback'            => function( $req ) {
                                        $json = $req->get_json_params();
                                        if ( ! is_array( $json ) ) {
                                                $json = array();
                                        }
                                        // Hub HMAC: dry_run ONLY from signed JSON body (ignore unsigned ?dry_run=).
                                        // WP admin session / app password may still use query param.
                                        $via_admin = current_user_can( 'manage_woocommerce' );
                                        if ( $via_admin ) {
                                                $dry = ! empty( $json['dry_run'] ) || (bool) $req->get_param( 'dry_run' );
                                        } else {
                                                $dry = ! empty( $json['dry_run'] );
                                        }
                                        $persisted = false;
                                        if ( array_key_exists( 'swatches', $json ) ) {
                                                $validated = ccpatio_hub_w3d_validate_swatch_push( $json['swatches'] );
                                                if ( is_wp_error( $validated ) ) {
                                                        return $validated;
                                                }
                                                if ( ! $dry ) {
                                                        $dyn = ccpatio_hub_get_dynamic_swatches();
                                                        foreach ( $validated as $label => $patch ) {
                                                                if ( ! empty( $patch['removed'] ) ) {
                                                                        $dyn[ $label ] = array(
                                                                                'label'   => $label,
                                                                                'removed' => true,
                                                                        );
                                                                        continue;
                                                                }
                                                                $prev = isset( $dyn[ $label ] ) && is_array( $dyn[ $label ] ) ? $dyn[ $label ] : array( 'label' => $label );
                                                                // Restoring over a tombstone: never array_merge stale removed fields; require url + scale.
                                                                if ( ! empty( $prev['removed'] ) ) {
                                                                        if ( ! isset( $patch['url'] ) || ! array_key_exists( 'scale', $patch ) ) {
                                                                                return new \\WP_Error(
                                                                                        'ccpatio_w3d_swatches',
                                                                                        'url and scale required when restoring a tombstoned label',
                                                                                        array( 'status' => 400 )
                                                                                );
                                                                        }
                                                                        $fresh = array(
                                                                                'label' => $label,
                                                                                'url'   => (string) $patch['url'],
                                                                                'scale' => $patch['scale'],
                                                                        );
                                                                        if ( isset( $patch['group'] ) ) {
                                                                                $fresh['group'] = (string) $patch['group'];
                                                                        }
                                                                        if ( isset( $patch['sku'] ) ) {
                                                                                $fresh['sku'] = (string) $patch['sku'];
                                                                        }
                                                                        $dyn[ $label ] = $fresh;
                                                                        continue;
                                                                }
                                                                $dyn[ $label ] = array_merge( $prev, $patch );
                                                                $dyn[ $label ]['label'] = $label;
                                                                unset( $dyn[ $label ]['removed'] );
                                                        }
                                                        update_option( 'ccpatio_hub_w3d_dynamic_swatches', $dyn, false );
                                                        $persisted = true;
                                                }
                                        }
                                        $purge_in = array_key_exists( 'purge_product_ids', $json ) ? $json['purge_product_ids'] : null;
                                        $purge_ids = ccpatio_hub_w3d_validate_purge_ids( $purge_in );
                                        if ( is_wp_error( $purge_ids ) ) {
                                                return $purge_ids;
                                        }
                                        $adapter = ccpatio_hub_w3d_swatch_adapter();
                                        $shape   = (string) $adapter['shape'];
                                        // Persist overlay even when PrimeView is still 1.0.3 / absent — do not require upsert.
                                        if ( $persisted && ! in_array( $shape, array( 'yardi4', 'union3' ), true ) ) {
                                                $hash  = ccpatio_hub_w3d_effective_hash();
                                                $st    = get_option( 'ccpatio_hub_w3d_swatch_sync_state', array() );
                                                $lgh   = ( is_array( $st ) && isset( $st['last_good_hash'] ) ) ? (string) $st['last_good_hash'] : '';
                                                if ( ! empty( $purge_ids ) ) {
                                                        ccpatio_hub_purge_phase1_pdp_caches( $purge_ids );
                                                } else {
                                                        ccpatio_hub_purge_phase1_pdp_caches();
                                                }
                                                return array(
                                                        'persisted'      => true,
                                                        'synced'         => false,
                                                        'shape'          => ( 'absent' === $shape || 0 === strpos( $shape, 'unsupported' ) || '' === $shape ) ? 'absent' : $shape,
                                                        'hash'           => $hash,
                                                        'ok'             => false,
                                                        'failed'         => array(),
                                                        'dry_run'        => false,
                                                        'plugin_ver'     => defined( 'CCPATIO_HUB_SHIPPING_VERSION' ) ? CCPATIO_HUB_SHIPPING_VERSION : '',
                                                        'last_good_hash' => $lgh,
                                                );
                                        }
                                        $state = ccpatio_hub_w3d_swatch_sync( $dry, ! empty( $purge_ids ) ? $purge_ids : null );
                                        $state['persisted'] = $persisted;
                                        $state['synced']    = ! empty( $state['ok'] ) && ! $dry;
                                        return $state;
                                },
                        )
                );
        }
);

add_filter(
        'wapf/html/option_attributes',
        function() {
                $args = func_get_args();
                $attrs = isset( $args[0] ) && is_array( $args[0] ) ? $args[0] : array();
                if ( ! is_array( $attrs ) ) {
                        return $attrs;
                }
                $label = '';
                foreach ( $args as $arg ) {
                        if ( is_array( $arg ) && isset( $arg['label'] ) ) {
                                $label = (string) $arg['label'];
                                break;
                        }
                }
                if ( '' === $label && isset( $attrs['data-wapf-label'] ) ) {
                        $label = (string) $attrs['data-wapf-label'];
                }
                // Tombstones: strip w3d attrs for any removed overlay label across all PDPs.
                if ( '' !== $label ) {
                        $dyn = ccpatio_hub_get_dynamic_swatches();
                        if ( isset( $dyn[ $label ] ) && is_array( $dyn[ $label ] ) && ! empty( $dyn[ $label ]['removed'] ) ) {
                                unset( $attrs['data-w3d-hires'], $attrs['data-w3d-scale'], $attrs['data-w3d-texture-scale'] );
                                return $attrs;
                        }
                }
                $pid = 0;
                if ( function_exists( 'get_queried_object_id' ) ) {
                        $pid = (int) get_queried_object_id();
                }
                if ( $pid <= 0 && function_exists( 'get_the_ID' ) ) {
                        $pid = (int) get_the_ID();
                }
                if ( ! in_array( $pid, ccpatio_hub_w3d_molded_white_ids(), true ) ) {
                        return $attrs;
                }
                if ( 'White' !== $label ) {
                        return $attrs;
                }
                unset( $attrs['data-w3d-hires'], $attrs['data-w3d-scale'], $attrs['data-w3d-texture-scale'] );
                return $attrs;
        },
        999,
        10
);

function ccpatio_hub_w3d_render_admin_card() {
        if ( ! current_user_can( 'manage_woocommerce' ) ) {
                return;
        }
        $adapter = ccpatio_hub_w3d_swatch_adapter();
        $mode    = ccpatio_hub_w3d_native_mode();
        $native  = ccpatio_hub_w3d_is_native();
        $state   = get_option( 'ccpatio_hub_w3d_swatch_sync_state', array() );
        if ( ! is_array( $state ) ) {
                $state = array();
        }
        $nonce = wp_create_nonce( 'ccpatio_hub_w3d_swatch_sync' );
        echo '<div class="card" id="ccpatio-hub-w3d-swatch-card" style="max-width:960px;padding:16px;margin-top:24px;">';
        echo '<h2>' . esc_html__( '3D Swatches (PrimeView native handshake)', 'ccpatio-hub-shipping' ) . '</h2>';
        echo '<p><strong>' . esc_html__( 'Adapter', 'ccpatio-hub-shipping' ) . ':</strong> ' . esc_html( $adapter['shape'] ) . ' — ' . esc_html( $adapter['reason'] ) . '</p>';
        echo '<p><strong>' . esc_html__( 'Mode', 'ccpatio-hub-shipping' ) . ':</strong> ' . esc_html( $mode ) . ' → ' . esc_html( $native['tag'] ) . '</p>';
        echo '<p><strong>' . esc_html__( 'Last sync', 'ccpatio-hub-shipping' ) . ':</strong> ';
        echo esc_html( isset( $state['at'] ) ? (string) $state['at'] : '(never)' );
        echo ' · ok=' . ( ! empty( $state['ok'] ) ? '1' : '0' );
        echo ' · hash=' . esc_html( isset( $state['hash'] ) ? substr( (string) $state['hash'], 0, 12 ) : '' );
        echo '</p>';
        echo '<table class="widefat striped"><thead><tr><th>Label</th><th>Group</th><th>Scale</th><th>URL</th></tr></thead><tbody>';
        foreach ( ccpatio_hub_get_effective_w3d_registry() as $row ) {
                $scale = array_key_exists( 'scale', $row ) && null !== $row['scale'] ? (string) $row['scale'] : 'product';
                $lab   = (string) ( $row['label'] ?? '' );
                if ( ! empty( $row['removed'] ) ) {
                        $lab .= ' [removed]';
                }
                echo '<tr><td>' . esc_html( $lab ) . '</td>';
                echo '<td>' . esc_html( (string) ( $row['group'] ?? '' ) ) . '</td>';
                echo '<td>' . esc_html( $scale ) . '</td>';
                echo '<td style="word-break:break-all;">' . esc_html( (string) ( $row['url'] ?? '' ) ) . '</td></tr>';
        }
        echo '</tbody></table>';
        echo '<p style="margin-top:12px;">';
        echo '<button type="button" class="button" id="ccpatio-hub-w3d-dry" data-nonce="' . esc_attr( $nonce ) . '">' . esc_html__( 'Dry run', 'ccpatio-hub-shipping' ) . '</button> ';
        echo '<button type="button" class="button button-primary" id="ccpatio-hub-w3d-sync" data-nonce="' . esc_attr( $nonce ) . '">' . esc_html__( 'Sync 3D Swatches Only', 'ccpatio-hub-shipping' ) . '</button>';
        echo '</p><pre id="ccpatio-hub-w3d-sync-log" style="max-height:180px;overflow:auto;background:#111;color:#eee;padding:8px;"></pre>';
        // Split tag open via concat so the v1819 opening-tag lock stays byte-stable.
        echo '<' . 'script>(function(){function go(dry){var btn=dry?document.getElementById("ccpatio-hub-w3d-dry"):document.getElementById("ccpatio-hub-w3d-sync");var log=document.getElementById("ccpatio-hub-w3d-sync-log");if(!btn||!log)return;var body=new FormData();body.append("action","ccpatio_hub_w3d_swatch_sync");body.append("_ajax_nonce",btn.getAttribute("data-nonce")||"");body.append("dry_run",dry?"1":"0");log.textContent="Running…";fetch(ajaxurl,{method:"POST",credentials:"same-origin",body:body}).then(function(r){return r.json();}).then(function(j){log.textContent=JSON.stringify(j,null,2);}).catch(function(e){log.textContent=String(e);});}var d=document.getElementById("ccpatio-hub-w3d-dry");var s=document.getElementById("ccpatio-hub-w3d-sync");if(d)d.addEventListener("click",function(){go(true);});if(s)s.addEventListener("click",function(){go(false);});})();</' . 'script>';
        echo '</div>';
}


/**
 * v1.8.14 Hub-32 Swatch Guard (+ v1.8.13 poison stripper fallback)
 * Binds every .wapf-swatch--image to Hub 2048px textures before PrimeView handlers.
 * v1.8.18: FAB-* resolve to content-addressed Supabase finishes/{SKU}/texture-2048-{sha8}.jpg and every FAB-* chip <img>
 * is swapped to finishes/{SKU}/swatch-512-{sha8}.jpg with srcset dropped, so WP's old saturated chips never win
 * (DKT-* / PWD-* stay on WP uploads until v1.8.22 consolidate); per-SKU FAB_TILE_INCHES map.repeat (Cabana Classic 6.81");
 * cross-origin loads need crossOrigin=anonymous or WebGL taints the canvas, hence installHubCors();
 * SketchUp material names (#30852 _Carrera_Marble_14 / _Color_M06_4) alias onto the Dekton / Frame targets.
 * Capture-phase pointerdown/mousedown/click/change + MutationObserver + immediate DOM pass.
 */
add_action( 'wp_head', function(){ ccpatio_hub_try_action( 'ccpatio_hub_v1816_ux_polish_css_emit' ); }, 99 );
/*
 * W3D frame highlight invariant (applies to every W3D footer hook below, both modes):
 * - W3DViewer.selectMaterialTarget sets a 0xd89b2b emissive highlight on the shared frame material.
 * - It runs twice per swatch pick, once from the click handler and once from the change handler.
 * - The viewer relies on applySwatchTexture / clearMaterialHighlight to clear that highlight;
 *   applySwatchTexture clears it on every call, including its repeated-texture early return.
 * - Any future wrapper, guard, dedupe or new W3D mode must preserve that clear path. A swallowed
 *   applySwatchTexture call leaves the frame tinted gold until the next pick.
 */
add_action( 'wp_footer', function(){
        $native = function_exists( 'ccpatio_hub_w3d_is_native' ) ? ccpatio_hub_w3d_is_native() : array( 'native' => false );
        // Native: polish once, never the legacy guard.
        if ( ! empty( $native['native'] ) ) {
                try {
                        ccpatio_hub_try_action( 'ccpatio_hub_v1816_ux_polish' );
                } catch ( \Throwable $e ) {
                        if ( function_exists( 'error_log' ) ) {
                                error_log( '[ccpatio-hub-shipping] ux-polish: ' . $e->getMessage() );
                        }
                }
                return;
        }
        // Legacy: guard emits #ccpatio-legacy-w3d-swatch-guard and is the sole caller of ux-polish (once).
        try {
                ccpatio_hub_try_action( 'ccpatio_hub_legacy_w3d_swatch_guard' );
        } catch ( \Throwable $e ) {
                if ( function_exists( 'error_log' ) ) {
                        error_log( '[ccpatio-hub-shipping] legacy-guard: ' . $e->getMessage() );
                }
        }
}, 33 );
function ccpatio_hub_legacy_w3d_swatch_guard() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        $map_json = '{"byLabel":{"cabana classic":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAB-CLA/texture-2048-9ed4df5d.jpg","canvas black":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAN-BLA/texture-2048-b477daca.jpg","canvas henna":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAN-HEN/texture-2048-80c6e763.jpg","canvas navy":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAN-NAV/texture-2048-730e2c74.jpg","canvas white":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAN-WHI/texture-2048-7bbb57d3.jpg","crush ash":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CRU-ASH/texture-2048-cb719229.jpg","dumont stucco":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-DUM-STU/texture-2048-933bdd50.jpg","heritage papyrus":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-HER-PAP/texture-2048-b6fe647e.jpg","kindle silk":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-KIN-SIL/texture-2048-7c920cac.jpg","metamorphic cloud":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-MET-CLO/texture-2048-f412d041.jpg","posh sapphire":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-POS-SAP/texture-2048-0d441220.jpg","precise fawn":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-PRE-FAW/texture-2048-9743e5c9.jpg","ritsy nectar":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-RIT-NEC/texture-2048-616d5968.jpg","ritsy rosemary":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-RIT-ROS/texture-2048-06640259.jpg","rue coastal":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-RUE-COS/texture-2048-a9db9b71.jpg","shelter linen":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-SHE-LIN/texture-2048-b34dd563.jpg","beacon":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-BEA-ULT/texture-2048-d517d1b1.jpg","black moor":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-BLA-MOO/texture-2048-43d0f439.jpg","savanna":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-SAV-ULT/texture-2048-4cf43f5a.jpg","snowcap":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-SNO-CAP/texture-2048-d306cee6.jpg","aldem":"https://www.ccpatio.com/wp-content/uploads/2026/12/texture-2048-16.jpg","aura":"https://www.ccpatio.com/wp-content/uploads/2026/12/texture-2048-17.jpg","nilium":"https://www.ccpatio.com/wp-content/uploads/2026/12/texture-2048-18.jpg","lumina":"https://www.ccpatio.com/wp-content/uploads/2026/12/texture-2048-19.jpg","edora":"https://www.ccpatio.com/wp-content/uploads/2026/12/texture-2048-20.jpg","strato":"https://www.ccpatio.com/wp-content/uploads/2026/12/texture-2048-21.jpg","black":"https://www.ccpatio.com/wp-content/uploads/2026/12/PWD-BLACK-black-45b5e83b-2048.jpg","bone":"https://www.ccpatio.com/wp-content/uploads/2026/12/PWD-BONE-bone-6d70fc92-2048.jpg","gray":"https://www.ccpatio.com/wp-content/uploads/2026/12/PWD-FANUC-GRAY-gray-7c321dd9-2048.jpg","beige":"https://www.ccpatio.com/wp-content/uploads/2026/12/PWD-LITE-BEIGE-beige-ca0a4071-2048.jpg","bronze":"https://www.ccpatio.com/wp-content/uploads/2026/12/PWD-OIL-RUB-BRONZE-bronze-bef1a018-2048.jpg","white":"https://www.ccpatio.com/wp-content/uploads/2026/12/PWD-WHITE-white-8e4cc459-2048.jpg","snow cap":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-SNO-CAP/texture-2048-d306cee6.jpg","crush ash (c)":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CRU-ASH/texture-2048-cb719229.jpg","dumont stucco (p)":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-DUM-STU/texture-2048-933bdd50.jpg","posh sapphire (p)":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-POS-SAP/texture-2048-0d441220.jpg","entzo":"https://www.ccpatio.com/wp-content/uploads/2026/12/texture-2048-20.jpg","cast ash":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CRU-ASH/texture-2048-cb719229.jpg","cast ash (c)":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CRU-ASH/texture-2048-cb719229.jpg"},"by512Id":{"31056":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-PRE-FAW/texture-2048-9743e5c9.jpg","31059":"https://www.ccpatio.com/wp-content/uploads/2026/12/PWD-BLACK-black-45b5e83b-2048.jpg","31061":"https://www.ccpatio.com/wp-content/uploads/2026/12/PWD-BONE-bone-6d70fc92-2048.jpg","31063":"https://www.ccpatio.com/wp-content/uploads/2026/12/PWD-FANUC-GRAY-gray-7c321dd9-2048.jpg","31065":"https://www.ccpatio.com/wp-content/uploads/2026/12/PWD-LITE-BEIGE-beige-ca0a4071-2048.jpg","31067":"https://www.ccpatio.com/wp-content/uploads/2026/12/PWD-OIL-RUB-BRONZE-bronze-bef1a018-2048.jpg","31069":"https://www.ccpatio.com/wp-content/uploads/2026/12/PWD-WHITE-white-8e4cc459-2048.jpg","31076":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAB-CLA/texture-2048-9ed4df5d.jpg","31080":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAN-BLA/texture-2048-b477daca.jpg","31084":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAN-HEN/texture-2048-80c6e763.jpg","31088":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAN-NAV/texture-2048-730e2c74.jpg","31092":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAN-WHI/texture-2048-7bbb57d3.jpg","31096":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CRU-ASH/texture-2048-cb719229.jpg","31100":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-DUM-STU/texture-2048-933bdd50.jpg","31104":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-HER-PAP/texture-2048-b6fe647e.jpg","31108":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-KIN-SIL/texture-2048-7c920cac.jpg","31112":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-MET-CLO/texture-2048-f412d041.jpg","31116":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-POS-SAP/texture-2048-0d441220.jpg","31122":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-RIT-NEC/texture-2048-616d5968.jpg","31126":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-RIT-ROS/texture-2048-06640259.jpg","31130":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-RUE-COS/texture-2048-a9db9b71.jpg","31134":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-SHE-LIN/texture-2048-b34dd563.jpg","31138":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-BEA-ULT/texture-2048-d517d1b1.jpg","31142":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-BLA-MOO/texture-2048-43d0f439.jpg","31146":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-SAV-ULT/texture-2048-4cf43f5a.jpg","31150":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-SNO-CAP/texture-2048-d306cee6.jpg","31154":"https://www.ccpatio.com/wp-content/uploads/2026/12/texture-2048-16.jpg","31158":"https://www.ccpatio.com/wp-content/uploads/2026/12/texture-2048-17.jpg","31162":"https://www.ccpatio.com/wp-content/uploads/2026/12/texture-2048-18.jpg","31166":"https://www.ccpatio.com/wp-content/uploads/2026/12/texture-2048-19.jpg","31170":"https://www.ccpatio.com/wp-content/uploads/2026/12/texture-2048-20.jpg","31174":"https://www.ccpatio.com/wp-content/uploads/2026/12/texture-2048-21.jpg"},"byHash8":{"91875623":"https://www.ccpatio.com/wp-content/uploads/2026/12/texture-2048-17.jpg","f965b047":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAB-CLA/texture-2048-9ed4df5d.jpg","c6090e23":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAN-BLA/texture-2048-b477daca.jpg","f14a80ff":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAN-HEN/texture-2048-80c6e763.jpg","0d5c3864":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAN-NAV/texture-2048-730e2c74.jpg","d033d513":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAN-WHI/texture-2048-7bbb57d3.jpg","7ce67c4b":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CRU-ASH/texture-2048-cb719229.jpg","48b817c7":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-DUM-STU/texture-2048-933bdd50.jpg","8bb1b4b0":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-HER-PAP/texture-2048-b6fe647e.jpg","eb9e816f":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-KIN-SIL/texture-2048-7c920cac.jpg","26520be6":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-MET-CLO/texture-2048-f412d041.jpg","3a2a75c3":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-POS-SAP/texture-2048-0d441220.jpg","c7d8776b":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-PRE-FAW/texture-2048-9743e5c9.jpg","b0af2fe6":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-RIT-NEC/texture-2048-616d5968.jpg","2fd37f54":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-RIT-ROS/texture-2048-06640259.jpg","1f1889d5":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-RUE-COS/texture-2048-a9db9b71.jpg","f19f7b60":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-SHE-LIN/texture-2048-b34dd563.jpg","3137d917":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-BEA-ULT/texture-2048-d517d1b1.jpg","9c02ba19":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-BLA-MOO/texture-2048-43d0f439.jpg","4889b33c":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-SAV-ULT/texture-2048-4cf43f5a.jpg","34da3e49":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-SNO-CAP/texture-2048-d306cee6.jpg","1aa255f8":"https://www.ccpatio.com/wp-content/uploads/2026/12/texture-2048-16.jpg","1127c762":"https://www.ccpatio.com/wp-content/uploads/2026/12/texture-2048-18.jpg","371252a3":"https://www.ccpatio.com/wp-content/uploads/2026/12/texture-2048-19.jpg","74530ad1":"https://www.ccpatio.com/wp-content/uploads/2026/12/texture-2048-20.jpg","a5de6521":"https://www.ccpatio.com/wp-content/uploads/2026/12/texture-2048-21.jpg","45b5e83b":"https://www.ccpatio.com/wp-content/uploads/2026/12/PWD-BLACK-black-45b5e83b-2048.jpg","6d70fc92":"https://www.ccpatio.com/wp-content/uploads/2026/12/PWD-BONE-bone-6d70fc92-2048.jpg","7c321dd9":"https://www.ccpatio.com/wp-content/uploads/2026/12/PWD-FANUC-GRAY-gray-7c321dd9-2048.jpg","ca0a4071":"https://www.ccpatio.com/wp-content/uploads/2026/12/PWD-LITE-BEIGE-beige-ca0a4071-2048.jpg","bef1a018":"https://www.ccpatio.com/wp-content/uploads/2026/12/PWD-OIL-RUB-BRONZE-bronze-bef1a018-2048.jpg","8e4cc459":"https://www.ccpatio.com/wp-content/uploads/2026/12/PWD-WHITE-white-8e4cc459-2048.jpg","35662bb2":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAN-NAV/texture-2048-730e2c74.jpg","74770c91":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-RUE-COS/texture-2048-a9db9b71.jpg","dd2adac0":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAN-BLA/texture-2048-b477daca.jpg","b6fe647e":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-HER-PAP/texture-2048-b6fe647e.jpg","cb719229":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CRU-ASH/texture-2048-cb719229.jpg","6385d3cd":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-KIN-SIL/texture-2048-7c920cac.jpg","3f9f31df":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-SHE-LIN/texture-2048-b34dd563.jpg","933bdd50":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-DUM-STU/texture-2048-933bdd50.jpg","7bbb57d3":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAN-WHI/texture-2048-7bbb57d3.jpg","8049bea3":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAN-HEN/texture-2048-80c6e763.jpg","395f86d8":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-BEA-ULT/texture-2048-d517d1b1.jpg","2b993bcc":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-BLA-MOO/texture-2048-43d0f439.jpg","b7e5134e":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-SNO-CAP/texture-2048-d306cee6.jpg","33f0189e":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-SAV-ULT/texture-2048-4cf43f5a.jpg","9ed4df5d":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAB-CLA/texture-2048-9ed4df5d.jpg","9743e5c9":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-PRE-FAW/texture-2048-9743e5c9.jpg","bf7e3d44":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-MET-CLO/texture-2048-f412d041.jpg","06640259":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-RIT-ROS/texture-2048-06640259.jpg","28ef2b52":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-RIT-NEC/texture-2048-616d5968.jpg","da9e63de":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-BEA-ULT/texture-2048-d517d1b1.jpg","184fe58d":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-BLA-MOO/texture-2048-43d0f439.jpg","b477daca":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAN-BLA/texture-2048-b477daca.jpg","661f4ecb":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAN-HEN/texture-2048-80c6e763.jpg","730e2c74":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAN-NAV/texture-2048-730e2c74.jpg","b27fc507":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-KIN-SIL/texture-2048-7c920cac.jpg","f412d041":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-MET-CLO/texture-2048-f412d041.jpg","439f232e":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-POS-SAP/texture-2048-0d441220.jpg","616d5968":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-RIT-NEC/texture-2048-616d5968.jpg","147d22cb":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-SAV-ULT/texture-2048-4cf43f5a.jpg","ee107908":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-SHE-LIN/texture-2048-b34dd563.jpg","2225d598":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-SNO-CAP/texture-2048-d306cee6.jpg","d517d1b1":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-BEA-ULT/texture-2048-d517d1b1.jpg","43d0f439":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-BLA-MOO/texture-2048-43d0f439.jpg","80c6e763":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-CAN-HEN/texture-2048-80c6e763.jpg","7c920cac":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-KIN-SIL/texture-2048-7c920cac.jpg","0d441220":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-POS-SAP/texture-2048-0d441220.jpg","a9db9b71":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-RUE-COS/texture-2048-a9db9b71.jpg","4cf43f5a":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-SAV-ULT/texture-2048-4cf43f5a.jpg","b34dd563":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-SHE-LIN/texture-2048-b34dd563.jpg","d306cee6":"https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/product-images/finishes/FAB-SNO-CAP/texture-2048-d306cee6.jpg"}}';
        echo '<script id="ccpatio-legacy-w3d-swatch-guard"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>(function(){'
                . 'var MAP=' . $map_json . ';'
                . 'var FAB=${V1818_FAB_ASSETS_JSON};try{window.__ccHubFab=FAB;}catch(eF){}'
                . 'var POISON=/(?:^|[\\/_-])(?:white|black|bone|lite_beige|beige)_metallic_single_map\\.jpg$|bronze_v2_seamless_2048\\.jpg$/i;'
                . 'var LIGHT=/white|canvas\\s*white|dumont|bone|beige|gray|grey|snowcap|snow\\s*cap/i;'
                . 'var FAB_TILE_DEFAULT=12;var FAB_TILE_INCHES=${FAB_TILE_INCHES_LEGACY_JSON};Object.assign(FAB_TILE_INCHES,${FAB_TILE_INCHES_EXTRA_JSON});'
                . 'window.__ccpatioCamClampV1819=1;window.__ccpatioPillowCtrlV1819=1;var WV="w3d"+"-vi"+"ewer";var ACT_CLS=WV+"-active",_photoMode=false,_explicit3dAt=0,_photoFixAt=0,_dedupeViewer=null,_dedupeKey="",_dedupeAt=0,_dedupeRes=false,_applyT=0,_applySig="";'
                . 'function ensureMainHeader(){try{if(!document.querySelector(".main-header")){var d=document.createElement("div");d.className="main-header";d.hidden=true;d.setAttribute("aria-hidden","true");d.style.display="none";(document.body||document.documentElement).appendChild(d);}}catch(e){}}'
                . 'ensureMainHeader();if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",ensureMainHeader);'
                . 'function fabTileInches(url){var s=String(url||"");if(s.indexOf("/finishes/FAB-")===-1)return 1;for(var k in FAB_TILE_INCHES){if(Object.prototype.hasOwnProperty.call(FAB_TILE_INCHES,k)&&s.indexOf("/finishes/"+k+"/")!==-1)return FAB_TILE_INCHES[k];}return FAB_TILE_DEFAULT;}'
                . 'function fabTileRepeat(url){var s=String(url||"");var inches=FAB_TILE_DEFAULT;for(var k in FAB_TILE_INCHES){if(Object.prototype.hasOwnProperty.call(FAB_TILE_INCHES,k)&&s.indexOf("/finishes/"+k+"/")!==-1){inches=FAB_TILE_INCHES[k];break;}}return 1/inches;}'
                . 'function isSupa(u){return String(u||"").indexOf("supabase.co")!==-1;}'
                . 'function corsLoaderProto(P){try{if(!P||P.__ccHubCors)return;P.crossOrigin="anonymous";if(typeof P.load==="function"){var ol=P.load;P.load=function(u){try{if(isSupa(u)){if(typeof this.setCrossOrigin==="function")this.setCrossOrigin("anonymous");else this.crossOrigin="anonymous";}}catch(e){}return ol.apply(this,arguments);};}P.__ccHubCors=1;}catch(e){}}'
                . 'function installImgCors(){try{if(window.__ccHubImgCors||!window.HTMLImageElement)return;var IP=window.HTMLImageElement.prototype;var d=Object.getOwnPropertyDescriptor(IP,"src");if(!d||typeof d.set!=="function"||!d.configurable)return;Object.defineProperty(IP,"src",{configurable:true,enumerable:d.enumerable,get:d.get,set:function(v){try{if(isSupa(v)&&!this.crossOrigin)this.crossOrigin="anonymous";}catch(e){}d.set.call(this,v);}});window.__ccHubImgCors=1;}catch(e){}}'
                . 'function getViewerInst(viewer){try{var W=window.W3DViewer;if(!W)return null;var fn=W.__ccOrigBoot||W.boot;return typeof fn==="function"?fn.call(W,viewer):null;}catch(e){return null;}}'
                . 'function fabRepeat(viewer){try{var inst=getViewerInst(viewer);if(!inst)return;var root=inst.scene||inst.model;if(!root||typeof root.traverse!=="function")return;var hit=false;root.traverse(function(o){if(!o||!o.material)return;var ms=Array.isArray(o.material)?o.material:[o.material];for(var i=0;i<ms.length;i++){var mp=ms[i]&&ms[i].map;if(!mp||!mp.repeat||!mp.image)continue;var s=String(mp.image.currentSrc||mp.image.src||"");if(s.indexOf("/finishes/FAB-")===-1)continue;var r=fabTileRepeat(s);mp.wrapS=1000;mp.wrapT=1000;mp.repeat.set(r,r);mp.needsUpdate=true;hit=true;}});if(hit&&inst.renderer&&inst.scene&&inst.camera){try{inst.renderer.render(inst.scene,inst.camera);}catch(e2){}}}catch(e){}}'
                . 'function scheduleFabRepeat(viewer){setTimeout(function(){fabRepeat(viewer);},450);setTimeout(function(){fabRepeat(viewer);},1200);setTimeout(function(){fabRepeat(viewer);},2600);}'
                . 'var TARGET_ALIASES={cushion:["Cushion","Top","_Carrera_Marble_14","Body","Curtain","Canopy","Shade"],top:["Top","_Carrera_Marble_14"],frame:["Frame","_Color_M06_4"],pillows:["Pillow","Pillows"]};'
                . 'function ensureTargetAlias(viewer,target){try{var t=String(target||"").trim();if(!t||!viewer||!viewer.getAttribute)return;if(viewer.getAttribute("data-w3d-booted")!=="yes"&&!(viewer.classList&&viewer.classList.contains("is-loaded")))return;var inst=getViewerInst(viewer);if(!inst||!inst.materialTargets||!inst.materialIndex||typeof inst.materialIndex.has!=="function"||!inst.materialIndex.size)return;var cur=String(inst.materialTargets[t]||"").trim();if(cur&&inst.materialIndex.has(cur))return;var list=TARGET_ALIASES[t]||[];for(var i=0;i<list.length;i++){if(inst.materialIndex.has(list[i])){inst.materialTargets[t]=list[i];return;}}}catch(e){}}'
                . 'function wrapApplyCors(){try{var W=window.W3DViewer;if(!W||W.__ccHubCorsWrap)return;if(typeof W.applySwatchTexture==="function"){var orig=W.applySwatchTexture;W.applySwatchTexture=function(viewer,url,target){var dk=String(url||"")+"|"+String(target||""),dn=Date.now();if(viewer===_dedupeViewer&&dk===_dedupeKey&&dn-_dedupeAt<400)return _dedupeRes;if(isSupa(url))installHubCors();ensureTargetAlias(viewer,target);var r=orig.apply(W,arguments);if(r){_dedupeViewer=viewer;_dedupeKey=dk;_dedupeAt=dn;_dedupeRes=r;}if(String(url||"").indexOf("/finishes/FAB-")!==-1)scheduleFabRepeat(viewer);return r;};}if(typeof W.boot==="function"&&!W.__ccHubBootClampWrap){var ob=W.boot;W.__ccOrigBoot=ob;W.boot=function(viewer){var inst=ob.apply(W,arguments);if(inst&&viewer&&viewer.getAttribute&&!viewer.__ccClampQueued&&!viewer.getAttribute("data-cc-min-distance")&&(viewer.getAttribute("data-w3d-booted")==="yes"||(viewer.classList&&viewer.classList.contains("is-loaded")))){viewer.__ccClampQueued=true;setTimeout(function(){viewer.__ccClampQueued=false;clampCameraFor(viewer);},60);}return inst;};W.__ccHubBootClampWrap=true;}if(typeof W.resize==="function"&&!W.__ccHubResizeClampWrap){var orz=W.resize;W.resize=function(viewer){var rr=orz.apply(W,arguments);if(viewer&&!viewer.__ccClampQueued){viewer.__ccClampQueued=true;setTimeout(function(){viewer.__ccClampQueued=false;clampCameraFor(viewer);},60);}return rr;};W.__ccHubResizeClampWrap=true;}W.__ccHubCorsWrap=true;}catch(e){}}'
                . 'function installHubCors(){installImgCors();var T=window.THREE;if(T){corsLoaderProto(T.TextureLoader&&T.TextureLoader.prototype);corsLoaderProto(T.ImageLoader&&T.ImageLoader.prototype);}wrapApplyCors();}'
                . 'function boxOf(model){var box=null;try{if(typeof model.updateMatrixWorld==="function")model.updateMatrixWorld(true);model.traverse(function(o){if(!o||!o.isMesh||!o.geometry)return;var g=o.geometry;if(!g.boundingBox&&typeof g.computeBoundingBox==="function")g.computeBoundingBox();if(!g.boundingBox||typeof g.boundingBox.clone!=="function")return;var b=g.boundingBox.clone();if(o.matrixWorld&&typeof b.applyMatrix4==="function")b.applyMatrix4(o.matrixWorld);box=box?box.union(b):b;});}catch(e){return null;}return box;}'
                . 'function clampCameraFor(viewer){try{if(!viewer||!viewer.getAttribute)return false;if(viewer.getAttribute("data-w3d-booted")!=="yes"&&!(viewer.classList&&viewer.classList.contains("is-loaded")))return false;var inst=getViewerInst(viewer);if(!inst||!inst.model||!inst.controls||!inst.camera||typeof inst.model.traverse!=="function")return false;var box=boxOf(inst.model);if(!box||!box.max||!box.min)return false;var hx=(box.max.x-box.min.x)/2,hy=(box.max.y-box.min.y)/2,hz=(box.max.z-box.min.z)/2;var maxHalf=Math.max(hx,hy,hz);if(!(maxHalf>0)||!isFinite(maxHalf))return false;var cx=(box.min.x+box.max.x)/2,cy=(box.min.y+box.max.y)/2,cz=(box.min.z+box.max.z)/2;var c=inst.controls;var t=c.target||{x:cx,y:cy,z:cz};var ox=Math.abs((t.x||0)-cx),oy=Math.abs((t.y||0)-cy),oz=Math.abs((t.z||0)-cz);var rTarget=Math.sqrt((hx+ox)*(hx+ox)+(hy+oy)*(hy+oy)+(hz+oz)*(hz+oz));if(!(rTarget>0)||!isFinite(rTarget))rTarget=maxHalf*1.7321;var safeNear=Math.max(rTarget*0.0025,0.005);var changed=false;if(typeof inst.camera.near==="number"&&inst.camera.near>safeNear){inst.camera.near=safeNear;if(typeof inst.camera.updateProjectionMatrix==="function")inst.camera.updateProjectionMatrix();changed=true;}var nearNow=(typeof inst.camera.near==="number"&&inst.camera.near>0)?inst.camera.near:safeNear;var floor=Math.max(1.18*rTarget+2*nearNow,1.12*maxHalf);if(!(c.minDistance>=floor)){c.minDistance=floor;changed=true;}if(typeof c.maxDistance==="number"&&isFinite(c.maxDistance)&&c.maxDistance<floor*2){c.maxDistance=floor*4;changed=true;}var p=inst.camera.position;if(p){var dx=p.x-(t.x||0),dy=p.y-(t.y||0),dz=p.z-(t.z||0);var d=Math.sqrt(dx*dx+dy*dy+dz*dz);if(d>0&&d<c.minDistance&&typeof p.set==="function"){var k=c.minDistance/d;p.set((t.x||0)+dx*k,(t.y||0)+dy*k,(t.z||0)+dz*k);changed=true;}}if(typeof c.addEventListener==="function"&&!c.__ccHubClampBind){c.__ccHubClampBind=true;c.addEventListener("start",function(){clampCameraFor(viewer);});}if(changed){if(typeof c.update==="function")c.update();if(inst.renderer&&inst.scene&&inst.camera){try{inst.renderer.render(inst.scene,inst.camera);}catch(eR){}}}viewer.setAttribute("data-cc-min-distance",String(Math.round(c.minDistance*10000)/10000));viewer.setAttribute("data-cc-bound-radius",String(Math.round(rTarget*10000)/10000));viewer.setAttribute("data-cc-max-half-extent",String(Math.round(maxHalf*10000)/10000));viewer.setAttribute("data-cc-cam-near",String(Math.round(nearNow*10000)/10000));return true;}catch(e){return false;}}'
                . 'function clampAllCameras(){try{document.querySelectorAll("."+WV+"--product-gallery,[data-w3d-config]").forEach(function(v){clampCameraFor(v);});}catch(e){}}'
                . 'function hTxt(el){return String(el&&el.textContent||"").replace(/\\s+/g," ").trim();}'
                . 'function headingOf(c){if(!c||!c.querySelector)return "";var l=c.querySelector(".wapf-field-label,.wapf-label,label,.wapf-field-header");return l?hTxt(l):hTxt(c).slice(0,80);}'
                . 'function relabelTargetPills(){try{var containers=Array.prototype.slice.call(document.querySelectorAll(".wapf-field-container"));var joined=containers.map(headingOf).join(" | ");var hasDekton=/\\bdekton\\b|\\btabletop\\b/i.test(joined);var hasUph=/\\bfabric\\b|\\bcushion\\b/i.test(joined);var hasFinishes=/available\\s*finishes/i.test(joined);document.querySelectorAll("[data-w3d-material-target=\\"cushion\\"]").forEach(function(btn){var next="";if(hasFinishes&&!hasUph)next="Molded Finish";else if(hasDekton&&!hasUph)next="Tabletop";if(next&&btn.textContent!==next)btn.textContent=next;});document.querySelectorAll(".w3d-material-selector button,.w3d-material-selector a,.w3d-material-selector span,button.w3d-material-selector__button,.ccpatio-mobile-"+"3d-toggle span").forEach(function(el){var t=hTxt(el);if(/^back to photos$/i.test(t)||/^view photos$/i.test(t)){if(el.textContent!=="\\u2190 Back to Pho"+"tos")el.textContent="\\u2190 Back to Pho"+"tos";}});}catch(e){}}'
                . 'function fieldIsPillowish(c){if(!c)return false;var h=headingOf(c).toLowerCase();if(/^pillow\\b/.test(h))return true;if(!/sunbrella|ultraleather/i.test(h))return false;var prev=c.previousElementSibling,steps=0;while(prev&&steps<6){if(prev.classList&&prev.classList.contains("wapf-field-container")){var ph=headingOf(prev).toLowerCase();if(/sunbrella|ultraleather/i.test(ph)&&prev.querySelector(".wapf-swatch")){prev=prev.previousElementSibling;steps++;continue;}return /^pillow\\b/.test(ph);}prev=prev.previousElementSibling;steps++;}return false;}'
                . 'function tagPillowTargets(){try{document.querySelectorAll(".wapf-field-container").forEach(function(c){if(fieldIsPillowish(c)){c.classList.remove("w3d-target-cushion");if(!c.classList.contains("w3d-target-pillows"))c.classList.add("w3d-target-pillows");c.setAttribute("data-cc-pillowish","1");}else if(c.getAttribute("data-cc-pillowish")==="1"){c.classList.remove("w3d-target-pillows");c.removeAttribute("data-cc-pillowish");}});}catch(e){}}'
                . 'var _pillowGuardUntil=0,_lastCushionUrl="",_lastPillowUrl="",_accentUrl="",_accentPillowOn=false,_pillowFabricKey="",_pendingPillowState=null,_pillowEpoch=0,_pillowJob=0,_pillowJobSig="",_pillowJobAt=0,_cushionRestoreAt=0,_cushionRestoreFor="";'
                . 'function activeViewerFor(){var list=Array.prototype.slice.call(document.querySelectorAll("."+WV+"--product-gallery,[data-w3d-config],."+WV+"-container"));var best=null,bestScore=-1;for(var i=0;i<list.length;i++){var v=list[i];if(!v)continue;var g=v.closest?v.closest(".woocommerce-product-gallery"):null;var sc=0;if(v.getAttribute&&v.getAttribute("data-w3d-booted")==="yes")sc+=10;if(g&&g.classList.contains(WV+"-active"))sc+=8;if(v.classList&&v.classList.contains("is-loaded"))sc+=6;if(v.querySelector&&v.querySelector("canvas")){var cr=v.querySelector("canvas").getBoundingClientRect();if(cr.width>40&&cr.height>40)sc+=6;}if(v.getAttribute&&v.getAttribute("data-w3d-config"))sc+=2;if(sc>bestScore){bestScore=sc;best=v;}}return best||document.querySelector("[data-w3d-config],."+WV+"--product-gallery,."+WV+"-container");}'
                . 'function armPillowIsolationGuard(){try{if(!window.W3DViewer||typeof window.W3DViewer.applySwatchTexture!=="function"||window.W3DViewer.__ccPillowIsoGuard)return;var orig=window.W3DViewer.applySwatchTexture.bind(window.W3DViewer);window.W3DViewer.applySwatchTexture=function(viewer,url,target){var t=String(target||"").trim();var guarded=Date.now()<_pillowGuardUntil;if(guarded&&(t===""||t==="cushion")){t="pillows";}var ok=orig(viewer,url,t);if(ok&&t==="cushion"&&url)_lastCushionUrl=String(url);if(guarded&&t==="pillows"&&_lastCushionUrl&&cushionRestoreDue(url)){setTimeout(function(){try{var prev=_pillowGuardUntil;_pillowGuardUntil=0;orig(viewer,_lastCushionUrl,"cushion");_pillowGuardUntil=prev;}catch(eR2){}},40);}return ok;};window.W3DViewer.__ccPillowIsoGuard=true;}catch(eG){}}'
                . 'function isolatePillowMaterials(viewer){try{if(!viewer)return;if(viewer.getAttribute("data-w3d-booted")!=="yes"&&!(viewer.classList&&viewer.classList.contains("is-loaded")))return;var inst=getViewerInst(viewer);if(!inst||!inst.model)return;var cushionName=String((inst.materialTargets&&inst.materialTargets.cushion)||"Cushion").trim()||"Cushion";var frameName=String((inst.materialTargets&&inst.materialTargets.frame)||"Frame").trim()||"Frame";var pillowRe=/pillow|pillows|bolster|headrest|lumbar|throw/i;var cushionUuids={};if(inst.materialIndex&&typeof inst.materialIndex.get==="function"){var cushEntries=inst.materialIndex.get(cushionName)||[];for(var ci=0;ci<cushEntries.length;ci++){var cm=cushEntries[ci]&&cushEntries[ci].material;if(cm&&cm.uuid)cushionUuids[cm.uuid]=1;}if(typeof inst.materialIndex.forEach==="function"){inst.materialIndex.forEach(function(entries,name){if(!pillowRe.test(String(name||""))&&!(inst.materialTargets&&inst.materialTargets.pillows===name))return;if(name===cushionName||name===frameName)return;for(var pi=0;pi<(entries||[]).length;pi++){var ent=entries[pi];if(!ent||!ent.material||!ent.mesh||!cushionUuids[ent.material.uuid]||typeof ent.material.clone!=="function")continue;var cloned=ent.material.clone();cloned.name=name;var mesh=ent.mesh;if(Array.isArray(mesh.material)){for(var mi=0;mi<mesh.material.length;mi++){if(mesh.material[mi]===ent.material)mesh.material[mi]=cloned;}}else if(mesh.material===ent.material){mesh.material=cloned;}ent.material=cloned;}});}}else{var cushRe=/cushion|seat|back/i;var shared={};inst.model.traverse(function(obj){if(!obj||!obj.isMesh||!obj.material)return;var mats=Array.isArray(obj.material)?obj.material:[obj.material];var n=String(obj.name||"");var isCush=cushRe.test(n)&&!pillowRe.test(n);for(var i=0;i<mats.length;i++){var mat=mats[i];if(!mat)continue;var mn=String(mat.name||"");if(isCush||(cushRe.test(mn)&&!pillowRe.test(mn)))shared[mat.uuid]=1;}});inst.model.traverse(function(obj){if(!obj||!obj.isMesh||!obj.material)return;var mats=Array.isArray(obj.material)?obj.material.slice():[obj.material];var n=String(obj.name||"");var isPillow=pillowRe.test(n)||pillowRe.test(String(mats[0]&&mats[0].name||""));if(!isPillow)return;var changed=false;for(var i=0;i<mats.length;i++){var mat=mats[i];if(!mat||!shared[mat.uuid]||typeof mat.clone!=="function")continue;var c2=mat.clone();c2.name=mat.name||"Pillow";mats[i]=c2;changed=true;}if(changed)obj.material=Array.isArray(obj.material)?mats:mats[0];});}}catch(eIso){}}'
                . 'function pillowMaterialNames(inst){var all=[],seen={};function add(n){var s=String(n||"").trim();if(!s||seen[s])return;seen[s]=1;all.push(s);}if(inst&&inst.materialTargets&&inst.materialTargets.pillows)add(inst.materialTargets.pillows);var cushionName=String((inst&&inst.materialTargets&&inst.materialTargets.cushion)||"").trim();var frameName=String((inst&&inst.materialTargets&&inst.materialTargets.frame)||"").trim();var pillowRe=/pillow|pillows|bolster|headrest|lumbar|throw/i;if(inst&&inst.materialIndex&&typeof inst.materialIndex.forEach==="function"){inst.materialIndex.forEach(function(_e,k){var ks=String(k||"");if(ks===cushionName||ks===frameName)return;if(pillowRe.test(ks))add(ks);});}if(inst&&inst.model&&typeof inst.model.traverse==="function"){inst.model.traverse(function(o){if(!o||!o.isMesh||!o.material)return;var ms=Array.isArray(o.material)?o.material:[o.material];for(var i=0;i<ms.length;i++){var mn=String(ms[i]&&ms[i].name||"");if(mn&&mn!==cushionName&&mn!==frameName&&pillowRe.test(mn))add(mn);}});}var accentOnly=all.filter(function(n){return /accent|throw/i.test(n);});var nonAccent=all.filter(function(n){return !/accent|throw/i.test(n);});return {all:all,accent:accentOnly,main:nonAccent};}'
                . 'function checkedTexIn(pillowOnly){try{var boxes=Array.prototype.slice.call(document.querySelectorAll(".wapf-field-container"));for(var i=0;i<boxes.length;i++){var b=boxes[i];var isP=fieldIsPillowish(b);if(pillowOnly&&!isP)continue;if(!pillowOnly&&isP)continue;if(!pillowOnly&&!/sunbrella|ultraleather|fabric|cushion/i.test(headingOf(b)))continue;var inp=b.querySelector("input:checked");if(!inp)continue;var sw=inp.closest(".wapf-swatch");var u=(inp.getAttribute("data-w3d-hires")||(sw&&(sw.getAttribute("data-w3d-hires")||sw.getAttribute("data-zoom-url")))||"").trim();if(u)return u;}}catch(e){}return "";}'
                . 'function restoreCushionTexture(viewer){try{if(!_lastCushionUrl||!viewer||!window.W3DViewer||typeof window.W3DViewer.applySwatchTexture!=="function")return;var prev=_pillowGuardUntil;_pillowGuardUntil=0;window.W3DViewer.applySwatchTexture(viewer,_lastCushionUrl,"cushion");_pillowGuardUntil=prev;}catch(eR){}}'
                . 'function cushionRestoreDue(forUrl){var now=Date.now(),key=String(forUrl||"");if(key===_cushionRestoreFor&&now-_cushionRestoreAt<2500)return false;_cushionRestoreFor=key;_cushionRestoreAt=now;return true;}'
                . 'function restoreCushionOnce(viewer,forUrl){try{if(!_lastCushionUrl||!cushionRestoreDue(forUrl))return;restoreCushionTexture(viewer);}catch(eR){}}'
                . 'function sameTexUrl(a,b){var x=String(a||"").split("#")[0].split("?")[0],y=String(b||"").split("#")[0].split("?")[0];if(!x||!y)return false;if(x===y)return true;try{return decodeURI(x)===decodeURI(y);}catch(e){return false;}}'
                . 'function pillowMapsShow(inst,names,url){try{if(!url||!inst||!inst.materialIndex||typeof inst.materialIndex.get!=="function"||!names||!names.length)return false;var seen=0;for(var i=0;i<names.length;i++){var ents=inst.materialIndex.get(names[i])||[];for(var j=0;j<ents.length;j++){var m=ents[j]&&ents[j].material;var im=m&&m.map&&m.map.image;if(!im||!sameTexUrl(im.currentSrc||im.src,url))return false;seen++;}}return seen>0;}catch(e){return false;}}'
                . 'function pillowIntentIs(inst,names,url){try{var o=inst&&inst.runtimeMaterialOverrides;if(!url||!o||typeof o!=="object"||!names||!names.length)return false;for(var i=0;i<names.length;i++){var s=o[names[i]];if(!s||!sameTexUrl(s.texture,url))return false;}return true;}catch(e){return false;}}'
                . 'function applyPillowTexture(url,isAccent){try{if(!url)return false;armPillowIsolationGuard();var viewer=activeViewerFor();if(!viewer)return false;if(viewer.getAttribute("data-w3d-booted")!=="yes"&&!(viewer.classList&&viewer.classList.contains("is-loaded")))return false;var W=window.W3DViewer;if(!W)return false;var epoch=_pillowEpoch;_pillowGuardUntil=Date.now()+2200;isolatePillowMaterials(viewer);var inst=getViewerInst(viewer);var groups=pillowMaterialNames(inst);var targets=(isAccent&&groups.accent.length&&groups.main.length)?groups.accent:groups.all;var matOpts={color:"#ffffff",texture:url,textureScale:fabTileInches(url)};var isFab=String(url).indexOf("/finishes/FAB-")!==-1;var byName=typeof W.applyMaterial==="function"&&targets.length>0;if(!byName&&typeof W.applySwatchTexture!=="function"){viewer.dispatchEvent(new CustomEvent("w3d-material-update",{bubbles:true,detail:{target:"pillows",url:url}}));return true;}var paint=function(){if(byName){for(var gi=0;gi<targets.length;gi++){try{W.applyMaterial(viewer,targets[gi],matOpts);}catch(eM){}}}else{W.applySwatchTexture(viewer,url,"pillows");}if(isFab)scheduleFabRepeat(viewer);};paint();setTimeout(function(){if(epoch===_pillowEpoch)restoreCushionOnce(viewer,url);},90);setTimeout(function(){if(epoch!==_pillowEpoch)return;var instNow=getViewerInst(viewer),names=byName?targets:groups.all;if(pillowMapsShow(instNow,names,url)||pillowIntentIs(instNow,names,url))return;paint();},300);return true;}catch(e){return false;}}'
                . 'function schedulePillowApply(url,isAccent){try{if(!url)return;var acc=!!isAccent;_pendingPillowState={url:url,accent:acc};var sig=String(url)+"|"+(acc?"1":"0");var now=Date.now();if(sig===_pillowJobSig&&now-_pillowJobAt<600)return;_pillowJobSig=sig;_pillowJobAt=now;var epoch=++_pillowEpoch;if(_pillowJob)clearTimeout(_pillowJob);_pillowJob=setTimeout(function(){_pillowJob=0;if(epoch!==_pillowEpoch||!applyPillowTexture(url,acc)){if(_pillowJobSig===sig)_pillowJobSig="";}},50);}catch(e){}}'
                . 'function onPillowSwatchPick(ev){try{var t=ev.target;if(!(t instanceof Element))return false;var sw=t.closest(".wapf-swatch");if(!sw)return false;var box=sw.closest(".wapf-field-container");if(!box)return false;tagPillowTargets();if(!fieldIsPillowish(box)){if(box.classList.contains("w3d-target-cushion")||(/sunbrella|ultraleather|fabric|cushion/i.test(headingOf(box))&&!/^pillow\\b|^headrest\\b/.test(headingOf(box).toLowerCase()))){var input0=sw.querySelector("input[type=radio],input[type=checkbox]");var curl=((input0&&input0.getAttribute("data-w3d-hires"))||sw.getAttribute("data-w3d-hires")||sw.getAttribute("data-zoom-url")||"").trim();if(curl&&ev.type!=="pointerdown"&&ev.type!=="mousedown")_lastCushionUrl=curl;_pillowGuardUntil=0;_pillowEpoch++;}return false;}armPillowIsolationGuard();_pillowGuardUntil=Date.now()+1500;if(ev.type==="pointerdown"||ev.type==="mousedown")return true;var input=sw.querySelector("input[type=radio],input[type=checkbox]");if(ev.type==="change"){if(input&&!input.checked)return true;}else if(!(input&&input.type==="radio"&&input.checked&&t!==input)){return true;}var url=((input&&input.getAttribute("data-w3d-hires"))||sw.getAttribute("data-w3d-hires")||sw.getAttribute("data-zoom-url")||"").trim();if(!url){var img=sw.querySelector("img");url=img?String(img.getAttribute("data-src")||img.currentSrc||img.src||"").trim():"";}if(!url)return true;_lastPillowUrl=url;_accentPillowOn=false;schedulePillowApply(url,false);return true;}catch(e){return false;}}'
                . 'function fabTextureFor(sku){try{var F=window.__ccHubFab||{};var k=String(sku||"").toUpperCase();if(F[k]&&F[k].texture)return F[k].texture;}catch(e){}return "";}'
                . 'function onPillowFabric(ev){try{var d=(ev&&ev.detail)||{};var mode=String(d.mode||"match");var key=mode+"|"+String(d.sku||"")+"|"+(d.cleared?"x":"");if(key===_pillowFabricKey)return;_pillowFabricKey=key;if(mode==="accent"){var url=String(d.textureUrl||"")||fabTextureFor(d.sku);if(url){_accentPillowOn=true;_accentUrl=url;schedulePillowApply(url,true);}return;}if(_accentPillowOn||d.cleared){_accentPillowOn=false;_accentUrl="";var back=_lastPillowUrl||checkedTexIn(true)||_lastCushionUrl||checkedTexIn(false);if(back){schedulePillowApply(back,false);_pendingPillowState=null;}}}catch(e){}}'
                . 'installHubCors();relabelTargetPills();tagPillowTargets();clampAllCameras();'
                . 'function norm(s){s=String(s||"").toLowerCase().replace(/\\u00ae/g,"").replace(/®/g,"").replace(/\\s*\\([+-]?\\$[0-9,.]+\\)\\s*$/,"").replace(/\\s*\\([cp]\\)\\s*$/i,"").replace(/\\s+/g," ").trim();s=s.replace(/\\britzy\\b/g,"ritsy");s=s.replace(/\\bsnow\\s*cap\\b/g,"snowcap");s=s.replace(/\\bcast\\s*ash\\b/g,"crush ash");return s;}'
                . 'function resolveUrl(sw,input){try{var bound=sw&&sw.getAttribute?sw.getAttribute("data-ccpatio-hub-tex"):"";if(bound)return bound;var lab=norm((input&&(input.getAttribute("data-wapf-label")||input.value))||"");if(lab&&MAP.byLabel&&MAP.byLabel[lab])return MAP.byLabel[lab];var img=sw&&sw.querySelector?sw.querySelector("img"):null;var src=img?String(img.getAttribute("data-src")||img.currentSrc||img.src||""):"";var m=src.match(/\\/wp-content\\/uploads\\/[^"\\s]+/i);var path=m?m[0]:src;if(MAP.byHash8){for(var h in MAP.byHash8){if(Object.prototype.hasOwnProperty.call(MAP.byHash8,h)&&path.indexOf(h)!==-1)return MAP.byHash8[h];}}var idAttr=(input&&(input.getAttribute("data-attachment-id")||input.getAttribute("data-image-id")))||"";if(idAttr&&MAP.by512Id&&MAP.by512Id[String(idAttr)])return MAP.by512Id[String(idAttr)];var am=path.match(/-(\\d{4,})\\.(?:jpe?g|png|webp)$/i);if(am&&MAP.by512Id&&MAP.by512Id[am[1]])return MAP.by512Id[am[1]];return null;}catch(e){return null;}}'
                . 'function thumbFor(url){var m=String(url||"").match(/\\/finishes\\/(FAB-[A-Z]{3}-[A-Z]{3})\\//);return m&&FAB[m[1]]?FAB[m[1]].thumb:"";}'
                . 'function swapChip(sw,thumb){try{var img=sw.querySelector("img");if(!img||!thumb)return;if(img.getAttribute("data-ccpatio-hub-thumb")===thumb&&img.getAttribute("src")===thumb)return;img.crossOrigin="anonymous";img.removeAttribute("srcset");img.removeAttribute("data-srcset");img.removeAttribute("sizes");img.removeAttribute("data-sizes");img.setAttribute("data-src",thumb);img.setAttribute("data-ccpatio-hub-thumb",thumb);if(img.getAttribute("src")!==thumb)img.setAttribute("src",thumb);}catch(e){}}'
                . 'function bindOne(sw){try{if(!sw||!sw.querySelector)return;var input=sw.querySelector("input[type=radio],input[type=checkbox]");var box=sw.closest?sw.closest(".wapf-field-container"):null;var h=headingOf(box);var isTenjam=!!(box&&/available\\s*finishes/i.test(h));var url=null;if(isTenjam){if(!box.classList.contains("w3d-target-cushion"))box.classList.add("w3d-target-cushion");var cand=(sw.getAttribute("data-zoom-url")||sw.getAttribute("data-ccpatio-hub-tex")||"").trim();if(!cand){var im0=sw.querySelector("img");cand=im0?String(im0.getAttribute("data-src")||im0.currentSrc||im0.src||"").trim():"";}if(cand&&!POISON.test(cand))url=cand;}else{url=resolveUrl(sw,input);}if(!url)return;sw.setAttribute("data-ccpatio-hub-tex",url);sw.setAttribute("data-zoom-url",url);sw.setAttribute("data-w3d-hires",url);if(input){input.setAttribute("data-w3d-hires",url);input.setAttribute("data-ccpatio-hub2048","1");}if(!isTenjam)swapChip(sw,thumbFor(url));}catch(e){}}'
                . 'function bindAll(root){try{(root||document).querySelectorAll(".wapf-swatch--image").forEach(bindOne);}catch(e){}}'
                . 'function scrub(root){try{(root||document).querySelectorAll("[data-w3d-hires]").forEach(function(el){var h=el.getAttribute("data-w3d-hires")||"";if(POISON.test(h)){el.removeAttribute("data-w3d-hires");el.setAttribute("data-ccpatio-hires-stripped","1");}});}catch(e){}}'
                . 'function zoomOrImg(input){var sw=input&&input.closest?input.closest(".wapf-swatch"):null;if(!sw)return"";var z=(sw.getAttribute("data-zoom-url")||"").trim();if(z)return z;var img=sw.querySelector("img");return img?String(img.getAttribute("data-src")||img.currentSrc||img.src||"").trim():"";}'
                . 'function targetOf(input){var el=input;while(el&&el!==document.body){if(el.classList){for(var i=0;i<el.classList.length;i++){var m=/^w3d-target-(cushion|frame|pillows|top)$/.exec(el.classList[i]);if(m)return m[1];}}el=el.parentElement;}return"";}'
                . 'function alreadyApplied(viewer,t,url){try{var inst=getViewerInst(viewer);if(!inst||!t)return false;var mt=inst.materialTargets&&inst.materialTargets[t];var o=inst.runtimeMaterialOverrides;if(!mt||!o||typeof o!=="object")return false;var names=Array.isArray(mt)?mt:[mt];for(var i=0;i<names.length;i++){var s=o[names[i]];if(!s||!sameTexUrl(s.texture,url))return false;}return names.length>0;}catch(e){return false;}}'
                . 'function forceApply(input){try{if(_photoMode)return;installHubCors();if(!window.W3DViewer||typeof window.W3DViewer.applySwatchTexture!=="function")return;var viewer=activeViewerFor()||document.querySelector("[data-w3d-config]");if(!viewer)return;var url=(input.getAttribute("data-w3d-hires")||"").trim()||zoomOrImg(input);if(!url)return;var t=targetOf(input)||"";if(alreadyApplied(viewer,t,url))return;window.W3DViewer.applySwatchTexture(viewer,url,t);}catch(e){}}'
                . 'function scheduleForceApply(input){try{var sig=(input.name||"")+"|"+(input.value||"");if(_applyT){if(sig===_applySig)return;clearTimeout(_applyT);}_applySig=sig;_applyT=setTimeout(function(){_applyT=0;_applySig="";forceApply(input);},260);}catch(e){}}'
                . 'function onPick(ev){var pillowEv=onPillowSwatchPick(ev);try{var t=ev.target;if(!(t instanceof Element))return;var input=t.closest?t.closest(".wapf-swatch--image input[type=radio],.wapf-swatch--image input[type=checkbox]"):null;if(!input){var sw0=t.closest?t.closest(".wapf-swatch--image"):null;if(sw0){bindOne(sw0);input=sw0.querySelector("input[type=radio],input[type=checkbox]");}}if(!input)return;var sw=input.closest(".wapf-swatch--image")||input.closest(".wapf-swatch");if(sw)bindOne(sw);scrub(document);if(pillowEv)return;var label=(input.getAttribute("data-wapf-label")||input.value||"");if(LIGHT.test(label)||input.getAttribute("data-ccpatio-hires-stripped")==="1"||input.getAttribute("data-ccpatio-hub2048")==="1"){scheduleForceApply(input);}}catch(e){}}'
                . 'function onViewerLoaded(ev){var v=ev&&ev.target;ensureMainHeader();installHubCors();relabelTargetPills();tagPillowTargets();armPillowIsolationGuard();setTimeout(function(){if(!clampCameraFor(v))clampAllCameras();if(_pendingPillowState){schedulePillowApply(_pendingPillowState.url,_pendingPillowState.accent);}},0);setTimeout(function(){clampAllCameras();relabelTargetPills();if(_pendingPillowState){schedulePillowApply(_pendingPillowState.url,_pendingPillowState.accent);}},350);}'
                . 'bindAll(document);scrub(document);'
                . 'try{var corsTries=0;var corsIv=setInterval(function(){corsTries++;installHubCors();relabelTargetPills();clampAllCameras();if((window.W3DViewer&&window.W3DViewer.__ccHubCorsWrap&&window.W3DViewer.__ccPillowIsoGuard)||corsTries>40)clearInterval(corsIv);},250);window.addEventListener("load",function(){ensureMainHeader();installHubCors();relabelTargetPills();tagPillowTargets();armPillowIsolationGuard();clampAllCameras();});}catch(e){}'
                . 'document.addEventListener("w3d-model-loaded",onViewerLoaded,true);document.addEventListener(WV+"-ready",onViewerLoaded,true);document.addEventListener("w3d-material-target-change",function(){relabelTargetPills();},true);'
                . 'document.addEventListener("click",function(ev){try{var tt=ev.target;if(tt&&tt.closest&&tt.closest(".ccpatio-pillow-swatch,.ccpatio-pillow-mode-btn"))_pillowFabricKey="";}catch(eK){}},true);'
                . 'document.addEventListener("ccpatio:pillow-fabric",onPillowFabric);'
                . 'document.addEventListener("pointerdown",onPick,true);document.addEventListener("mousedown",onPick,true);document.addEventListener("click",onPick,true);document.addEventListener("change",onPick,true);'
                . 'function markGalleryIntent(ev){try{var t=ev.target;if(!(t instanceof Element))return;if(t.closest(".w3d-gallery-thumb,.cc-v1816-view-3d-btn,.ccpatio-mobile-"+"3d-toggle,.wapf-swatch,.wapf-swatch--image,.ccpatio-pillow-swatch,[data-w3d-material-target]")){_photoMode=false;_explicit3dAt=Date.now();return;}if(t.closest(".flex-control-thumbs li")&&!t.closest(".w3d-gallery-thumb"))_photoMode=true;}catch(e){}}'
                . 'function enforcePhotoMode(g){try{if(!_photoMode||!g||!g.classList||!g.classList.contains(ACT_CLS))return;var now=Date.now();if(now-_explicit3dAt<1500||now-_photoFixAt<300)return;_photoFixAt=now;var img=g.querySelector(".flex-control-thumbs li:not(.w3d-gallery-thumb) img.flex-active")||g.querySelector(".flex-control-thumbs li:not(.w3d-gallery-thumb) img");if(img)img.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true,view:window}));}catch(e){}}'
                . 'document.addEventListener("pointerdown",markGalleryIntent,true);document.addEventListener("click",markGalleryIntent,true);'
                . 'try{var pmo=new MutationObserver(function(ms){for(var i=0;i<ms.length;i++){if(ms[i].attributeName==="class")enforcePhotoMode(ms[i].target);}});document.querySelectorAll(".woocommerce-product-gallery").forEach(function(g){pmo.observe(g,{attributes:true,attributeFilter:["class"]});});}catch(e){}'
                . 'try{var _moT=0;var mo=new MutationObserver(function(muts){var added=false,attr=false;for(var i=0;i<muts.length;i++){if(muts[i].addedNodes&&muts[i].addedNodes.length){added=true;}if(muts[i].type==="attributes"&&(muts[i].attributeName==="data-w3d-booted"||muts[i].attributeName==="class")){attr=true;}}if(added){bindAll(document);scrub(document);tagPillowTargets();relabelTargetPills();}else if(attr){relabelTargetPills();}if((added||attr)&&!_moT){_moT=setTimeout(function(){_moT=0;clampAllCameras();},60);}});var root=document.querySelector(".wapf-wrapper")||document.querySelector("form.cart")||document.documentElement;mo.observe(root,{childList:true,subtree:true});document.querySelectorAll(".woocommerce-product-gallery,[data-w3d-config],."+WV+"--product-gallery").forEach(function(g){mo.observe(g,{attributes:true,attributeFilter:["class","data-w3d-booted"],childList:true,subtree:true});});}catch(e){}'
                . '})();</script>' . "\\n";
        // v1.8.16: emit UX polish on the SAME proven wp_footer/99 PDP path as this swatch guard
        // (v1.8.21-C: wp_footer/33 Legacy calls ONLY this guard — no sibling polish; Gate-2 single emit).
        try {
                ccpatio_hub_v1816_ux_polish();
        } catch ( \Throwable $e ) {
                if ( function_exists( 'error_log' ) ) {
                        error_log( '[ccpatio-hub-shipping] ux-polish: ' . $e->getMessage() );
                }
        }
}

/**
 * v1.8.16/v1.8.17 Storefront UX Polish — AccessiBe mobile pin (bottom 14px, transform none), sticky media, visibility-aware dual galleries, View in 3D pill,
 * scroll-trap, sibling-scoped pill scroll, solid hover zoom suppress, $0 totals guard, #30812
 * scrollable thumbs (no gallery hide), Headrest Fabric independence, apex→www upload normalizer.
 * Emitted from ccpatio_hub_legacy_w3d_swatch_guard (same path that printed on live).
 */
add_action( 'wp_head', function(){ ccpatio_hub_try_action( 'ccpatio_hub_v1815_upload_url_normalizer_boot' ); }, 2 );

function ccpatio_hub_v1815_upload_url_normalizer_boot() {
        if ( ! function_exists( 'add_filter' ) ) {
                return;
        }
        add_filter( 'wp_get_attachment_url', 'ccpatio_hub_v1815_normalize_upload_url', 20 );
        add_filter( 'wp_calculate_image_srcset', 'ccpatio_hub_v1815_normalize_srcset', 20, 5 );
}

function ccpatio_hub_v1815_normalize_upload_url( $url ) {
        if ( ! is_string( $url ) || '' === $url ) {
                return $url;
        }
        $host = '';
        if ( isset( $_SERVER['HTTP_HOST'] ) ) {
                $host = strtolower( (string) wp_unslash( $_SERVER['HTTP_HOST'] ) );
        }
        if ( 'www.ccpatio.com' !== $host ) {
                return $url;
        }
        return preg_replace(
                '#^https?://ccpatio\\.com/wp-content/uploads#i',
                'https://www.ccpatio.com/wp-content/uploads',
                $url
        );
}

function ccpatio_hub_v1815_normalize_srcset( $sources ) {
        if ( ! is_array( $sources ) ) {
                return $sources;
        }
        foreach ( $sources as $w => $row ) {
                if ( isset( $row['url'] ) ) {
                        $sources[ $w ]['url'] = ccpatio_hub_v1815_normalize_upload_url( $row['url'] );
                }
        }
        return $sources;
}

/**
 * v1.8.19-rc2 (T1-4): raw _w3d_enabled postmeta for the ux-polish hard 3D gate (CC_W3D_META_ON).
 * "Raw" = the stored value: when Hub V2 boots, ccpatio_hub_filter_w3d_enabled_meta() rewrites this key to
 * 'no' at read time, so that one filter is lifted for the single read and put straight back.
 */
function ccpatio_hub_w3d_enabled_raw( $product_id ) {
        $pid = (int) $product_id;
        if ( $pid <= 0 || ! function_exists( 'get_post_meta' ) ) {
                return false;
        }
        $bypass = function_exists( 'remove_filter' ) && function_exists( 'ccpatio_hub_3d_should_boot_v2' ) && ccpatio_hub_3d_should_boot_v2( $pid );
        if ( $bypass ) {
                remove_filter( 'get_post_metadata', 'ccpatio_hub_filter_w3d_enabled_meta', 5 );
        }
        $raw = get_post_meta( $pid, '_w3d_enabled', true );
        if ( $bypass ) {
                add_filter( 'get_post_metadata', 'ccpatio_hub_filter_w3d_enabled_meta', 5, 4 );
        }
        return is_scalar( $raw ) && in_array( strtolower( trim( (string) $raw ) ), array( 'yes', '1', 'true', 'on' ), true );
}

function ccpatio_hub_v1816_ux_polish_css_emit() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        echo '<style id="ccpatio-v1816-ux-polish-css"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>'
                . 'body.cc-suppress-swatch-zoom .wttw,'
                . 'body.cc-suppress-swatch-zoom .tt-img,'
                . 'body.cc-suppress-swatch-zoom .wapf-ttp,'
                . 'body.cc-suppress-swatch-zoom .wapf-image-swatch-tooltip,'
                . 'body.cc-suppress-swatch-zoom .tippy-box,'
                . 'body.cc-suppress-swatch-zoom [class*="swatch"][class*="zoom"],'
                . 'body.cc-suppress-swatch-zoom .mfp-content,'
                . 'body.cc-suppress-swatch-zoom .zoomContainer,'
                . 'body.cc-suppress-swatch-zoom .zoomWindow,'
                . 'body.cc-suppress-swatch-zoom .zoomLens{display:none!important;opacity:0!important;pointer-events:none!important;visibility:hidden!important;}'
                . '.woocommerce-product-gallery.w3d\\\\2d viewer\\\\2d active .zoomImg,.woocommerce-product-gallery .flex-viewport .zoomImg,.woocommerce-product-gallery .zoomImg{display:none!important;opacity:0!important;pointer-events:none!important;visibility:hidden!important;}'
                . '.wttw,.wttw.tt-img,.tt-img,.tt-img.tt-v,.wapf-ttp,.wapf-image-swatch-tooltip,.tippy-box,.zoomContainer,.zoomWindow,.zoomLens{display:none!important;opacity:0!important;pointer-events:none!important;visibility:hidden!important;}'
                . '.cc-v1815-totals-callout{display:none;margin:12px 0;padding:14px 16px;border:1px solid #e6d7bc;background:#faf7f1;color:#2b2b2b;border-radius:10px;font:500 14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;}'
                . '.cc-v1815-totals-callout.is-visible{display:block;}'
                . '.cc-v1815-pulse{outline:2px solid #d4b078!important;outline-offset:4px;transition:outline-color 1.4s ease;}'
                . '.cc-v1815-stage-note{display:none;margin:8px 0 0;padding:0 4px;color:#5b5b5b;font:500 12px/1.4 system-ui,-apple-system,Segoe UI,sans-serif;letter-spacing:.01em;}'
                . '.woocommerce-product-gallery.w3d\\\\2d viewer\\\\2d active .cc-v1815-stage-note{display:block;}'
                . '.w3d-material-selector__button.cc-v1815-back-photos{background:transparent!important;border:1px solid #c9c9c9!important;color:#333!important;font-weight:600!important;}'
                . '.cc-mobile-3d-scroll-guard{position:absolute;inset:0 0 58px 0;z-index:11;touch-action:pan-y!important;pointer-events:auto;background:transparent;}'
                . '.cc-mobile-3d-orbit-toggle{position:absolute;top:12px;right:12px;z-index:16;display:none;align-items:center;gap:6px;min-height:36px;padding:8px 12px;border:0;border-radius:999px;background:rgba(24,24,27,.92);color:#fff;font:600 12px/1.2 system-ui,-apple-system,Segoe UI,sans-serif;cursor:pointer;}'
                . '.cc-v1816-view-3d-btn{position:absolute;bottom:14px;right:14px;z-index:25;display:inline-flex;align-items:center;justify-content:center;min-height:40px;padding:10px 16px;border:0;border-radius:999px;background:rgba(24,24,27,.92);color:#fff;font:600 13px/1.2 system-ui,-apple-system,Segoe UI,sans-serif;cursor:pointer;box-shadow:0 8px 22px rgba(0,0,0,.28);}'
                . '.woocommerce-product-gallery.w3d\\\\2d viewer\\\\2d active .cc-v1816-view-3d-btn{display:none!important;}'
                . '.elementor-sticky__spacer .w3d-material-selector,.elementor-sticky__spacer .cc-v1816-view-3d-btn{visibility:hidden!important;pointer-events:none!important;}'
                . 'body.postid-30812 .woocommerce-product-gallery{max-height:720px!important;height:auto!important;min-height:0!important;}'
                . 'body.postid-30812 .elementor-widget-woocommerce-product-images,'
                . 'body.postid-30812 .elementor-element.elementor-widget-woocommerce-product-images{max-height:760px!important;min-height:0!important;}'
                . '@media (min-width:768px){'
                . '.woocommerce-product-gallery .flex-control-nav.flex-control-thumbs{max-height:666px!important;overflow-y:auto!important;overflow-x:hidden!important;scrollbar-width:thin;}'
                . '}'
                . '@media (min-width:1025px){'
                . '.elementor-widget-woocommerce-product-images,'
                . '.woocommerce-product-gallery,'
                . '.elementor-element.elementor-widget-woocommerce-product-images{position:relative!important;top:auto!important;background:#ffffff;z-index:2;}'
                . '.elementor-widget-woocommerce-product-images,'
                . '.elementor-container:has(.woocommerce-product-gallery),'
                . '.e-con:has(.woocommerce-product-gallery),'
                . '.elementor-section:has(.woocommerce-product-gallery),'
                . '.product:has(.woocommerce-product-gallery){overflow:visible!important;}'
                . '.cc-v1815-sticky-left{position:sticky!important;top:88px!important;align-self:flex-start!important;height:auto!important;z-index:2;}'
                . '.woocommerce-product-gallery .w3d-material-selector,'
                . '.cc-v1815-sticky-left .w3d-material-selector{z-index:30!important;pointer-events:auto!important;}'
                . '.woocommerce-product-gallery .w3d-material-selector [data-w3d-material-target],'
                . '.woocommerce-product-gallery .w3d-material-selector button{z-index:31!important;pointer-events:auto!important;}'
                . '.woocommerce-product-gallery .w3d\\\\2d viewer\\\\2d container,'
                . '.woocommerce-product-gallery .w3d\\\\2d viewer--product-gallery,'
                . '.woocommerce-product-gallery .w3d-gallery-viewer-layer,'
                . '.woocommerce-product-gallery canvas{z-index:1!important;}'
                . '.cc-v1815-sticky-left .elementor-widget-text-editor,'
                . '.cc-v1815-sticky-left .elementor-widget-woocommerce-product-content{z-index:1!important;}'
                . '}'
                . '@media (max-width:767px){'
                . '.cc-mobile-3d-orbit-toggle{display:inline-flex;}'
                . '.wapf-wrapper{margin-bottom:72px!important;}'
                . 'form.cart{padding-bottom:72px!important;}'
                . '#acsb-trigger,.acsb-trigger,[data-acsb="trigger"],.acsb-widget,.acsb-trigger-wrapper{top:auto!important;bottom:14px!important;left:8px!important;right:auto!important;transform:none!important;}'
                . '#to_top,.back-to-top,.go-to-top,#ast-scroll-top{top:auto!important;bottom:10px!important;right:8px!important;left:auto!important;transform:scale(.80)!important;}'
                . '}'
                . '</style>' . "\\n";
}

function ccpatio_hub_v1816_ux_polish() {
        // v1.8.18: printed on every swatch-guard pass, no PHP one-shot. On PrimeView 3D PDPs a static flag
        // set during an earlier wp_footer pass (whose output never reaches the page) suppressed the real
        // copy on 45/45 3D PDPs; the script boots once via window.__ccpatioUxPolish instead.
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        $pid = function_exists( 'get_queried_object_id' ) ? (int) get_queried_object_id() : 0;
        if ( $pid <= 0 && function_exists( 'get_the_ID' ) ) {
                $pid = (int) get_the_ID();
        }
        // v1.8.19-rc2 (T1-4): PrimeView 3D PDP flag for the script below; isPvW3dPdp() keeps
        // dedupeDesktopGalleries / mobileScrollTrap off these pages even if the tag is ever not stripped.
        $w3d_meta_js = 'var CC_W3D_META_ON=' . ( ccpatio_hub_w3d_enabled_raw( $pid ) ? '1' : '0' ) . ';';
        // id="ccpatio-v1816-ux-polish-css" — CSS is emitted from wp_head css_emit (v1.8.21 strip survival).
        $native_info = function_exists( 'ccpatio_hub_w3d_is_native' ) ? ccpatio_hub_w3d_is_native() : array( 'native' => false );
        if ( ! empty( $native_info['native'] ) ) {
                ccpatio_hub_v1816_ux_polish_native();
                return;
        }
        $mob_trap_guard = ( defined( 'CCPATIO_LEGACY_MOBILE_3D_BRIDGE_ENABLED' ) && CCPATIO_LEGACY_MOBILE_3D_BRIDGE_ENABLED ) ? '' : 'if(!isV2Engine())return;';
        echo '<script id="ccpatio-v1816-ux-polish"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>(function(){'
                . 'var WV="w3d"+"-vi"+"ewer";if(window.__ccpatioUxPolish)return;window.__ccpatioUxPolish="1.8.24-airgap-a2-ux-polish";'
                . 'var PID=' . (string) $pid . ';'
                . $w3d_meta_js
                . 'function ready(fn){if(document.readyState!=="loading")fn();else document.addEventListener("DOMContentLoaded",fn);}'
                . 'function qsa(s,r){return Array.prototype.slice.call((r||document).querySelectorAll(s));}'
                . 'function isV2Engine(){try{var q=new URLSearchParams(location.search).get("cc3d_preview");if(q==="legacy")return false;}catch(e){}var m=document.querySelector("meta[name=\\"x-ccpatio-3d-engine\\"]");if(m&&m.getAttribute("content")==="hub_glb_v2")return true;if(document.body&&document.body.getAttribute("data-ccpatio-3d-engine")==="hub_glb_v2")return true;if(document.getElementById("ccpatio-3d-stage"))return true;return false;}'
                . 'function isPvW3dPdp(){try{if(typeof CC_W3D_META_ON!=="undefined"&&CC_W3D_META_ON)return true;return !!document.querySelector("[data-w3d-config],."+WV+"--product-gallery,."+WV+"-container");}catch(e){return true;}}'
                . 'function txt(el){return String(el&&el.textContent||"").replace(/\\s+/g," ").trim();}'
                . 'function headingOf(container){var lab=container.querySelector(".wapf-field-label,.wapf-label,label,.wapf-field-header");return lab?txt(lab):txt(container).slice(0,80);}'
                . 'function isVisibleBox(el){if(!el)return false;var cs=window.getComputedStyle(el);if(cs.display==="none"||cs.visibility==="hidden")return false;var r=el.getBoundingClientRect();return r.width>24&&r.height>24;}'
                . 'function ensureMainHeader(){try{if(!document.querySelector(".main-header")){var d=document.createElement("div");d.className="main-header";d.hidden=true;d.setAttribute("aria-hidden","true");d.style.display="none";(document.body||document.documentElement).appendChild(d);}}catch(e){}}'
                . 'function zeroEmissiveScene(root){if(!root||typeof root.traverse!=="function")return;root.traverse(function(obj){if(!obj||!obj.material)return;var mats=Array.isArray(obj.material)?obj.material:[obj.material];for(var i=0;i<mats.length;i++){var mat=mats[i];if(mat&&mat.emissive&&typeof mat.emissive.setHex==="function"){mat.emissive.setHex(0x000000);mat.needsUpdate=true;}}});}'
                . 'function visibleViewer(){var list=qsa("."+WV+"--product-gallery");for(var i=0;i<list.length;i++){if(isVisibleBox(list[i]))return list[i];}return list[0]||null;}'
                . 'function activeViewer(){var list=qsa("."+WV+"--product-gallery,[data-w3d-config],."+WV+"-container");var best=null,bestScore=-1;for(var i=0;i<list.length;i++){var v=list[i];var g=v.closest?v.closest(".woocommerce-product-gallery"):null;var score=0;if(g&&g.classList.contains(WV+"-active"))score+=8;if(isVisibleBox(v)||(g&&isVisibleBox(g)))score+=4;if(v.querySelector&&v.querySelector("canvas")){var c=v.querySelector("canvas");var cr=c.getBoundingClientRect();if(cr.width>40&&cr.height>40)score+=6;else score+=1;}if(v.getAttribute&&v.getAttribute("data-w3d-config"))score+=2;if(score>bestScore){bestScore=score;best=v;}}return best||visibleViewer();}'
                . 'function hitTestedViewer(){try{var g=primaryGallery();if(!g)return activeViewer()||visibleViewer();var stage=g.querySelector("."+WV+"--product-gallery,."+WV+"-container,.flex-viewport")||g;var r=stage.getBoundingClientRect();var hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);if(hit){var canvas=hit.tagName==="CANVAS"?hit:(hit.closest?hit.closest("canvas"):null);if(canvas){var v=canvas.closest("."+WV+"--product-gallery,[data-w3d-config],."+WV+"-container");if(v)return v;}var gal=hit.closest?hit.closest(".woocommerce-product-gallery"):null;if(gal){var v2=gal.querySelector("."+WV+"--product-gallery,[data-w3d-config],."+WV+"-container");if(v2)return v2;}}return activeViewer()||visibleViewer();}catch(e){return activeViewer()||visibleViewer();}}'
                . 'function clearYellow(){try{var viewer=activeViewer();if(!viewer)return;var inst=null;if(window.W3DViewer&&typeof window.W3DViewer.boot==="function"){try{inst=window.W3DViewer.boot(viewer);}catch(eBoot){}}if(!inst)return;zeroEmissiveScene(inst.scene);zeroEmissiveScene(inst.model);zeroEmissiveScene(inst.object);if(inst.renderer&&inst.scene&&inst.camera){try{inst.renderer.render(inst.scene,inst.camera);}catch(e2){}}else if(typeof inst.render==="function"){try{inst.render();}catch(e3){}}}catch(e){}}'
                . 'function scheduleClearYellow(){setTimeout(clearYellow,400);setTimeout(clearYellow,700);}'
                . 'function bindCanvasYellowClear(){function onCanvasInteract(ev){var t=ev.target;if(!(t instanceof Element))return;if(!t.closest("canvas")||!t.closest("."+WV+"--product-gallery,.woocommerce-product-gallery"))return;scheduleClearYellow();}document.addEventListener("pointerup",onCanvasInteract,true);document.addEventListener("click",onCanvasInteract,true);}'
                . 'function pinAccessiBe(){try{if(!window.matchMedia||!window.matchMedia("(max-width:767px)").matches)return;var sels=["#acsb-trigger",".acsb-trigger","[data-acsb=\\"trigger\\"]",".acsb-widget",".acsb-trigger-wrapper"];var nodes=qsa(sels.join(","));nodes.forEach(function(n){n.style.setProperty("top","auto","important");n.style.setProperty("bottom","14px","important");n.style.setProperty("left","8px","important");n.style.setProperty("right","auto","important");n.style.setProperty("transform","none","important");});var host=document.querySelector(".acsb-widget, #acsb-trigger, [data-acsb=\\"trigger\\"]");if(host&&host.shadowRoot){qsa(".acsb-trigger,[data-acsb=\\"trigger\\"],button,a",host.shadowRoot).forEach(function(n){n.style.setProperty("top","auto","important");n.style.setProperty("bottom","14px","important");n.style.setProperty("left","8px","important");n.style.setProperty("right","auto","important");n.style.setProperty("transform","none","important");});}}catch(e){}}'
                . 'function armAccessiBePin(){pinAccessiBe();var tries=0;var iv=setInterval(function(){tries++;pinAccessiBe();if(document.querySelector("#acsb-trigger,.acsb-trigger,[data-acsb=\\"trigger\\"],.acsb-widget")||tries>24){clearInterval(iv);pinAccessiBe();}},400);}'
                . 'function galleryScore(g){if(!g||g.getAttribute("data-cc-v1816-soft-dup")==="1"||(g.closest&&g.closest(".elementor-sticky__spacer")))return -1;var score=0;if(g.classList.contains(WV+"-active"))score+=20;if(isVisibleBox(g))score+=10;var c=g.querySelector("canvas");if(c){var cr=c.getBoundingClientRect();if(cr.width>200&&cr.height>200)score+=30;else if(cr.width>40&&cr.height>40)score+=8;}if(g.querySelector("."+WV+"--product-gallery.is-loaded,[data-w3d-config]"))score+=6;return score;}'
                . 'function primaryGallery(){var list=qsa(".woocommerce-product-gallery");var best=null,bestScore=-1;for(var i=0;i<list.length;i++){var s=galleryScore(list[i]);if(s>bestScore){bestScore=s;best=list[i];}}return best||list[0]||null;}'
                . 'function forceStickyEl(el){if(!el)return;el.style.setProperty("position","sticky","important");el.style.setProperty("top","88px","important");el.style.setProperty("bottom","auto","important");el.style.setProperty("align-self","flex-start","important");el.style.setProperty("height","auto","important");el.style.setProperty("transform","none","important");el.classList.remove("elementor-sticky--active");if(el.classList&&!el.classList.contains("cc-v1815-sticky-left"))el.classList.add("cc-v1815-sticky-left");}'
                . 'function resetInnerSticky(el){if(!el)return;el.style.setProperty("position","relative","important");el.style.setProperty("top","auto","important");el.style.setProperty("bottom","auto","important");el.style.setProperty("background","#ffffff","important");el.style.setProperty("z-index","2","important");el.classList.remove("elementor-sticky--active");el.classList.remove("cc-v1815-sticky-left");}'
                . 'function enableStickyDesktop(){try{if(!window.matchMedia||!window.matchMedia("(min-width:1025px)").matches)return;var gallery=primaryGallery();if(!gallery)return;var node=gallery;var twoCol=null;var leftCol=null;while(node&&node!==document.body){var cs=window.getComputedStyle(node);var ov=String(cs.overflow||"");var ox=String(cs.overflowX||"");var oy=String(cs.overflowY||"");if(ov==="hidden"||ov==="clip"||ox==="hidden"||ox==="clip"||oy==="hidden"||oy==="clip"){node.style.setProperty("overflow","visible","important");node.style.setProperty("overflow-x","visible","important");node.style.setProperty("overflow-y","visible","important");}var scanRoots=[node];var inner=node.classList&&node.classList.contains("e-con")?node.querySelector(":scope > .e-con-inner"):null;if(inner)scanRoots.push(inner);for(var si=0;si<scanRoots.length;si++){var root=scanRoots[si];var kids=Array.prototype.slice.call(root.children||[]);var hasGal=false,hasCart=false,galChild=null;for(var i=0;i<kids.length;i++){var k=kids[i];if(!k||!k.querySelector)continue;if(!isVisibleBox(k)&&!k.contains(gallery))continue;if(k.contains(gallery)||(k.querySelector&&k.querySelector(".woocommerce-product-gallery")&&isVisibleBox(k.querySelector(".woocommerce-product-gallery")))){hasGal=true;galChild=k;}if(k.querySelector("form.cart"))hasCart=true;}if(!twoCol&&hasGal&&hasCart&&galChild){twoCol=root;leftCol=galChild;}}node=node.parentElement;}var widget=gallery.closest(".elementor-widget-woocommerce-product-images,.elementor-element.elementor-widget-woocommerce-product-images")||gallery;if(twoCol){twoCol.style.setProperty("align-items","flex-start","important");twoCol.style.setProperty("align-content","flex-start","important");}resetInnerSticky(gallery);resetInnerSticky(widget);var pin=widget;if(leftCol){var lh=leftCol.getBoundingClientRect().height;var wh=widget.getBoundingClientRect().height;pin=(wh>40&&lh>wh*1.25)?widget:leftCol;qsa(".elementor-widget-woocommerce-product-images,.woocommerce-product-gallery,.elementor-element.elementor-widget-woocommerce-product-images",leftCol).forEach(function(el){if(el!==pin)resetInnerSticky(el);});}forceStickyEl(pin);gallery.setAttribute("data-cc-v1815-sticky-col","1");gallery._ccStickyLeft=pin;gallery._ccStickyRow=twoCol||pin.parentElement||null;}catch(e){}}'
                . 'function enforceStageVisible(){try{if(window.innerWidth<1025)return;enableStickyDesktop();var g=primaryGallery();if(!g)return;var stage=g.querySelector("."+WV+"-container,."+WV+"--product-gallery")||g;var r=stage.getBoundingClientRect();if(r.bottom<60)window.scrollBy(0,r.bottom-120);else if(r.top>window.innerHeight-100)window.scrollBy(0,r.top-(window.innerHeight*0.35));}catch(e){}}'
                . 'function clampedPillScroll(scrollTarget){try{if(!scrollTarget)return;if(!(window.innerWidth>=1025)){scrollTarget.scrollIntoView({behavior:"smooth",block:"center"});return;}enableStickyDesktop();var gallery=primaryGallery();var left=gallery&&gallery._ccStickyLeft;var row=gallery&&gallery._ccStickyRow;var stage=(gallery&&(gallery.querySelector("."+WV+"-container,."+WV+"--product-gallery")||gallery));var tr=scrollTarget.getBoundingClientRect();var targetY=window.scrollY+tr.top+tr.height/2-(window.innerHeight/2);var maxPinY=Number.POSITIVE_INFINITY;if(left&&row){var rowBottom=row.getBoundingClientRect().bottom+window.scrollY;var leftH=left.getBoundingClientRect().height;var visHost=gallery?(gallery.closest(".elementor-widget-woocommerce-product-images")||gallery):null;var visH=visHost&&isVisibleBox(visHost)?visHost.getBoundingClientRect().height:0;if(visH>40&&visH<leftH)leftH=visH+48;var stageH=stage?stage.getBoundingClientRect().height:0;var pinH=Math.min(leftH,Math.max(stageH+120,stageH));maxPinY=rowBottom-pinH-88;if(!(maxPinY>40))maxPinY=targetY;}var stickyCs=left?window.getComputedStyle(left):null;if(!stickyCs||stickyCs.position!=="sticky"){var gr=(stage||gallery).getBoundingClientRect();maxPinY=Math.min(maxPinY,window.scrollY+gr.top-70);}var y=Math.max(0,targetY);if(Number.isFinite(maxPinY)&&maxPinY>80){y=Math.min(y,Math.max(maxPinY,targetY*0.9));}window.scrollTo({top:y,behavior:"auto"});setTimeout(enforceStageVisible,160);}catch(e){try{scrollTarget.scrollIntoView({behavior:"auto",block:"nearest"});}catch(e2){}}}'
                . 'function fieldIsPillowish(container){if(!container)return false;var h=headingOf(container).toLowerCase();if(/^pillow\\b/.test(h))return true;if(!/sunbrella|ultraleather/i.test(h))return false;var prev=container.previousElementSibling,steps=0;while(prev&&steps<6){if(prev.classList&&prev.classList.contains("wapf-field-container")){var ph=headingOf(prev).toLowerCase();if(/sunbrella|ultraleather/i.test(ph)&&prev.querySelector(".wapf-swatch")){prev=prev.previousElementSibling;steps++;continue;}return /^pillow\\b/.test(ph);}prev=prev.previousElementSibling;steps++;}return false;}'
                . 'function tagPillowTargets(){qsa(".wapf-field-container").forEach(function(c){if(fieldIsPillowish(c)){c.classList.remove("w3d-target-cushion");if(!c.classList.contains("w3d-target-pillows"))c.classList.add("w3d-target-pillows");c.setAttribute("data-cc-pillowish","1");}else if(c.getAttribute("data-cc-pillowish")==="1"){c.classList.remove("w3d-target-pillows");c.removeAttribute("data-cc-pillowish");}});}'
                . 'var _pillowGuardUntil=0,_lastCushionUrl="",_pillowApplyUrl="",_lastPillowUrl="",_pillowFabricKey="",_accentPillowOn=false;'
                . 'function armPillowIsolationGuard(){try{if(!window.W3DViewer||typeof window.W3DViewer.applySwatchTexture!=="function"||window.W3DViewer.__ccPillowIsoGuard)return;var orig=window.W3DViewer.applySwatchTexture.bind(window.W3DViewer);window.W3DViewer.applySwatchTexture=function(viewer,url,target){var t=String(target||"").trim();var guarded=Date.now()<_pillowGuardUntil;if(guarded&&(t===""||t==="cushion")){t="pillows";}var ok=orig(viewer,url,t);if(ok&&t==="cushion"&&url)_lastCushionUrl=String(url);if(guarded&&t==="pillows"&&_lastCushionUrl){setTimeout(function(){try{var prev=_pillowGuardUntil;_pillowGuardUntil=0;orig(viewer,_lastCushionUrl,"cushion");_pillowGuardUntil=prev;}catch(eR2){}},40);}return ok;};window.W3DViewer.__ccPillowIsoGuard=true;}catch(eG){}}'
                . 'function isolatePillowMaterials(viewer){try{if(!viewer)return;var inst=null;if(window.W3DViewer&&typeof window.W3DViewer.boot==="function"){try{inst=window.W3DViewer.boot(viewer);}catch(eBoot){}}if(!inst||!inst.model)return;var pillowName=String((inst.materialTargets&&inst.materialTargets.pillows)||"Pillow").trim()||"Pillow";var cushionName=String((inst.materialTargets&&inst.materialTargets.cushion)||"Cushion").trim()||"Cushion";var cushionUuids={};if(inst.materialIndex&&typeof inst.materialIndex.get==="function"){var cushEntries=inst.materialIndex.get(cushionName)||[];for(var ci=0;ci<cushEntries.length;ci++){var cm=cushEntries[ci]&&cushEntries[ci].material;if(cm&&cm.uuid)cushionUuids[cm.uuid]=1;}var pillowEntries=inst.materialIndex.get(pillowName)||[];for(var pi=0;pi<pillowEntries.length;pi++){var ent=pillowEntries[pi];if(!ent||!ent.material||!ent.mesh)continue;if(!cushionUuids[ent.material.uuid])continue;if(typeof ent.material.clone!=="function")continue;var cloned=ent.material.clone();cloned.name=pillowName;var mesh=ent.mesh;if(Array.isArray(mesh.material)){for(var mi=0;mi<mesh.material.length;mi++){if(mesh.material[mi]===ent.material)mesh.material[mi]=cloned;}}else if(mesh.material===ent.material){mesh.material=cloned;}ent.material=cloned;}}else{var pillowRe=/pillow|pillows|headrest|bolster|lumbar/i;var cushRe=/cushion|seat|back/i;var shared={};inst.model.traverse(function(obj){if(!obj||!obj.isMesh||!obj.material)return;var mats=Array.isArray(obj.material)?obj.material:[obj.material];var n=String(obj.name||"");var isCush=cushRe.test(n)&&!pillowRe.test(n);for(var i=0;i<mats.length;i++){var mat=mats[i];if(!mat)continue;var mn=String(mat.name||"");if(isCush||(cushRe.test(mn)&&!pillowRe.test(mn)))shared[mat.uuid]=1;}});inst.model.traverse(function(obj){if(!obj||!obj.isMesh||!obj.material)return;var mats=Array.isArray(obj.material)?obj.material.slice():[obj.material];var n=String(obj.name||"");var isPillow=pillowRe.test(n)||pillowRe.test(String(mats[0]&&mats[0].name||""));if(!isPillow)return;var changed=false;for(var i=0;i<mats.length;i++){var mat=mats[i];if(!mat||!shared[mat.uuid]||typeof mat.clone!=="function")continue;var c2=mat.clone();c2.name=mat.name||pillowName;mats[i]=c2;changed=true;}if(changed)obj.material=Array.isArray(obj.material)?mats:mats[0];});}}catch(eIso){}}'
                . 'function restoreCushionTexture(viewer){try{if(!_lastCushionUrl||!viewer||!window.W3DViewer||typeof window.W3DViewer.applySwatchTexture!=="function")return;var prev=_pillowGuardUntil;_pillowGuardUntil=0;window.W3DViewer.applySwatchTexture(viewer,_lastCushionUrl,"cushion");_pillowGuardUntil=prev;}catch(eR){}}'
                . 'function applyPillowTexture(url){try{if(!url)return;armPillowIsolationGuard();var viewer=hitTestedViewer()||activeViewer()||visibleViewer()||document.querySelector("[data-w3d-config],."+WV+"--product-gallery,."+WV+"-container");if(!viewer)return;_pillowGuardUntil=Date.now()+2200;_pillowApplyUrl=url;isolatePillowMaterials(viewer);if(window.W3DViewer&&typeof window.W3DViewer.selectMaterialTarget==="function"){try{window.W3DViewer.selectMaterialTarget(viewer,"pillows");}catch(eSel){}}if(window.W3DViewer&&typeof window.W3DViewer.applySwatchTexture==="function"){window.W3DViewer.applySwatchTexture(viewer,url,"pillows");setTimeout(function(){restoreCushionTexture(viewer);},90);setTimeout(function(){if(window.W3DViewer)window.W3DViewer.applySwatchTexture(viewer,url,"pillows");restoreCushionTexture(viewer);},280);setTimeout(function(){restoreCushionTexture(viewer);},700);setTimeout(function(){if(window.W3DViewer)window.W3DViewer.applySwatchTexture(viewer,url,"pillows");restoreCushionTexture(viewer);},1100);return;}viewer.dispatchEvent(new CustomEvent("w3d-material-update",{bubbles:true,detail:{target:"pillows",url:url}}));}catch(e){}}'
                . 'function onPillowSwatchPick(ev){if(window.__ccpatioPillowCtrlV1819)return;try{var t=ev.target;if(!(t instanceof Element))return;var sw=t.closest(".wapf-swatch");if(!sw)return;var box=sw.closest(".wapf-field-container");if(!box)return;if(!fieldIsPillowish(box)){if(box.classList.contains("w3d-target-cushion")||(/sunbrella|ultraleather|fabric|cushion/i.test(headingOf(box))&&!/^pillow\\b|^headrest\\b/.test(headingOf(box).toLowerCase()))){var input0=sw.querySelector("input[type=radio],input[type=checkbox]");var curl=((input0&&input0.getAttribute("data-w3d-hires"))||sw.getAttribute("data-w3d-hires")||sw.getAttribute("data-zoom-url")||"").trim();if(curl)_lastCushionUrl=curl;}return;}tagPillowTargets();armPillowIsolationGuard();_pillowGuardUntil=Date.now()+1500;if(ev.type==="pointerdown")return;var input=sw.querySelector("input[type=radio],input[type=checkbox]");if(input&&!input.checked){input.checked=true;}var url=((input&&input.getAttribute("data-w3d-hires"))||sw.getAttribute("data-w3d-hires")||sw.getAttribute("data-zoom-url")||"").trim();if(!url){var img=sw.querySelector("img");url=img?String(img.getAttribute("data-src")||img.currentSrc||img.src||"").trim():"";}if(!url)return;_lastPillowUrl=url;_accentPillowOn=false;if(ev.type==="click"){try{ev.stopPropagation();}catch(eS){}}setTimeout(function(){applyPillowTexture(url);},50);setTimeout(function(){applyPillowTexture(url);},260);}catch(e){}}'
                . 'function fabTextureFor(sku){try{var F=window.__ccHubFab||{};var k=String(sku||"").toUpperCase();if(F[k]&&F[k].texture)return F[k].texture;}catch(e){}return "";}'
                . 'function onPillowFabric(ev){if(window.__ccpatioPillowCtrlV1819)return;try{var d=(ev&&ev.detail)||{};var mode=String(d.mode||"match");var key=mode+"|"+String(d.sku||"")+"|"+(d.cleared?"x":"");if(key===_pillowFabricKey)return;_pillowFabricKey=key;if(mode==="accent"){var url=String(d.textureUrl||"")||fabTextureFor(d.sku);if(url){_accentPillowOn=true;applyPillowTexture(url);}return;}if(_accentPillowOn){_accentPillowOn=false;var back=_lastPillowUrl||_lastCushionUrl;if(back)applyPillowTexture(back);}}catch(e){}}'
                . 'function boxOf(model){var box=null;try{if(typeof model.updateMatrixWorld==="function")model.updateMatrixWorld(true);model.traverse(function(o){if(!o||!o.isMesh||!o.geometry)return;var g=o.geometry;if(!g.boundingBox&&typeof g.computeBoundingBox==="function")g.computeBoundingBox();if(!g.boundingBox||typeof g.boundingBox.clone!=="function")return;var b=g.boundingBox.clone();if(o.matrixWorld&&typeof b.applyMatrix4==="function")b.applyMatrix4(o.matrixWorld);box=box?box.union(b):b;});}catch(e){return null;}return box;}'
                . 'function clampCameraFor(viewer){try{if(!viewer||!viewer.getAttribute||!window.W3DViewer||typeof window.W3DViewer.boot!=="function")return false;if(viewer.getAttribute("data-w3d-booted")!=="yes"&&!viewer.classList.contains("is-loaded"))return false;var W=window.W3DViewer;var inst=(W.__ccOrigBoot||W.boot).call(W,viewer);if(!inst||!inst.model||!inst.controls||!inst.camera||typeof inst.model.traverse!=="function")return false;var box=boxOf(inst.model);if(!box||!box.max||!box.min)return false;var hx=(box.max.x-box.min.x)/2,hy=(box.max.y-box.min.y)/2,hz=(box.max.z-box.min.z)/2;var maxHalf=Math.max(hx,hy,hz);if(!(maxHalf>0)||!isFinite(maxHalf))return false;var cx=(box.min.x+box.max.x)/2,cy=(box.min.y+box.max.y)/2,cz=(box.min.z+box.max.z)/2;var c=inst.controls;var t=c.target||{x:cx,y:cy,z:cz};var ox=Math.abs((t.x||0)-cx),oy=Math.abs((t.y||0)-cy),oz=Math.abs((t.z||0)-cz);var rTarget=Math.sqrt((hx+ox)*(hx+ox)+(hy+oy)*(hy+oy)+(hz+oz)*(hz+oz));if(!(rTarget>0)||!isFinite(rTarget))rTarget=maxHalf*1.7321;var safeNear=Math.max(rTarget*0.0025,0.005);if(typeof inst.camera.near==="number"&&inst.camera.near>safeNear){inst.camera.near=safeNear;if(typeof inst.camera.updateProjectionMatrix==="function")inst.camera.updateProjectionMatrix();}var nearNow=(typeof inst.camera.near==="number"&&inst.camera.near>0)?inst.camera.near:safeNear;var floor=Math.max(1.18*rTarget+2*nearNow,1.12*maxHalf);if(!(c.minDistance>=floor))c.minDistance=floor;if(typeof c.maxDistance==="number"&&c.maxDistance<floor*2)c.maxDistance=floor*4;var p=inst.camera.position;var dx=p.x-(t.x||0),dy=p.y-(t.y||0),dz=p.z-(t.z||0);var d=Math.sqrt(dx*dx+dy*dy+dz*dz);if(d>0&&d<c.minDistance&&typeof p.set==="function"){var k=c.minDistance/d;p.set((t.x||0)+dx*k,(t.y||0)+dy*k,(t.z||0)+dz*k);}if(typeof c.update==="function")c.update();viewer.setAttribute("data-cc-min-distance",String(Math.round(c.minDistance*10000)/10000));viewer.setAttribute("data-cc-bound-radius",String(Math.round(rTarget*10000)/10000));viewer.setAttribute("data-cc-max-half-extent",String(Math.round(maxHalf*10000)/10000));return true;}catch(e){return false;}}'
                . 'function clampAllCameras(){qsa("."+WV+"--product-gallery,[data-w3d-config]").forEach(function(v){clampCameraFor(v);});}'
                . 'function bindCameraClamp(){if(window.__ccpatioCamClampV1819)return;document.addEventListener("w3d-model-loaded",function(ev){var v=ev&&ev.target;setTimeout(function(){if(!clampCameraFor(v))clampAllCameras();},0);setTimeout(clampAllCameras,450);},true);var tries=0;var iv=setInterval(function(){tries++;clampAllCameras();if(tries>24)clearInterval(iv);},500);}'
                . 'var _uxBusy=false,_uxSched=0,_mediaMo=null,_mediaMoDead=false,_formMo=null;'
                . 'function mediaRoot(){var g=primaryGallery();if(g){var host=g.closest(".elementor-widget-woocommerce-product-images");if(host)return host;return g;}var widgets=qsa(".elementor-widget-woocommerce-product-images");for(var i=0;i<widgets.length;i++){if(isVisibleBox(widgets[i]))return widgets[i];}return widgets[0]||document.querySelector(".woocommerce-product-gallery")||null;}'
                . 'function scheduleUxRefresh(){if(_mediaMoDead||_uxSched)return;_uxSched=setTimeout(function(){_uxSched=0;runMediaRefresh();},48);}'
                . 'function runMediaRefresh(){if(_uxBusy||_mediaMoDead)return;_uxBusy=true;try{if(_mediaMo)_mediaMo.disconnect();relabelPills();dedupeDesktopGalleries();dedupe30812();stageNotes();ensureView3dPill();mobileScrollTrap();enableStickyDesktop();pinAccessiBe();}finally{try{if(_mediaMo&&!_mediaMoDead){var root=mediaRoot();if(root)_mediaMo.observe(root,{childList:true,subtree:true});}}catch(eR){}_uxBusy=false;}}'
                . 'function classifySwatches(){qsa(".wapf-field-container").forEach(function(c){var h=headingOf(c).toLowerCase();var kind="";if(/powder-coated\\s*frames|^frame\\b|available\\s*finishes/.test(h))kind="solid";else if(/sunbrella|ultraleather|dekton|fabric|cushion|pillow|headrest/.test(h))kind="textured";if(kind&&c.getAttribute("data-cc-swatch-kind")!==kind)c.setAttribute("data-cc-swatch-kind",kind);});tagPillowTargets();}'
                . 'function liveZoomNodes(){return qsa(".wttw,.tt-img,.tt-img.tt-v,.wapf-ttp,.wapf-image-swatch-tooltip,.tippy-box,.zoomContainer,.zoomWindow,.zoomLens");}'
                . 'function forceHideLiveZoom(){liveZoomNodes().forEach(function(n){n.style.setProperty("display","none","important");n.style.setProperty("visibility","hidden","important");n.style.setProperty("opacity","0","important");n.style.setProperty("pointer-events","none","important");});}'
                . 'function bindSolidHoverSuppress(){document.addEventListener("pointerenter",function(ev){var t=ev.target;if(!(t instanceof Element))return;var sw=t.closest(".wapf-swatch");if(!sw)return;var box=sw.closest(".wapf-field-container");if(!box)return;var kind=box.getAttribute("data-cc-swatch-kind");if(kind==="solid"){document.body.classList.add("cc-suppress-swatch-zoom");forceHideLiveZoom();}else if(kind==="textured"){document.body.classList.remove("cc-suppress-swatch-zoom");}},true);document.addEventListener("pointerleave",function(ev){var t=ev.target;if(!(t instanceof Element))return;var sw=t.closest(".wapf-swatch");if(!sw)return;var box=sw.closest(".wapf-field-container");if(box&&box.getAttribute("data-cc-swatch-kind")==="solid")document.body.classList.remove("cc-suppress-swatch-zoom");},true);}'
                . 'function findFieldByHeading(re){var list=qsa(".wapf-field-container");for(var i=0;i<list.length;i++){var h=headingOf(list[i]);if(re.test(h))return list[i];}return null;}'
                . 'function mapPillToField(target){var t=String(target||"").toLowerCase();if(t==="frame")return findFieldByHeading(/powder-coated\\s*frames|^frame\\b/i);if(t==="cushion"){var fab=findFieldByHeading(/^(fabric|cushion)\\b/i);if(fab)return fab;var mold=findFieldByHeading(/available\\s*finishes/i);if(mold)return mold;return findFieldByHeading(/^dekton\\b|tabletop/i);}if(t==="pillows")return findFieldByHeading(/^pillow\\b/i);if(t==="top"||t==="tabletop"||t==="dekton")return findFieldByHeading(/^dekton\\b|tabletop/i);return null;}'
                . 'function openSiblingSwatches(container){if(!container)return null;var radios=qsa("input[type=radio]",container);var any=radios.some(function(r){return r.checked;});if(!any){var sun=null;for(var i=0;i<radios.length;i++){var r=radios[i];var lab=r.getAttribute("data-wapf-label")||r.value||txt(r.closest("label")||r.parentElement);if(/sunbrella/i.test(lab)){sun=r;break;}}if(sun&&!sun.checked){sun.checked=true;try{sun.dispatchEvent(new Event("change",{bubbles:true}));}catch(e){}try{if(window.jQuery)window.jQuery(sun).trigger("change");}catch(e2){}}}var next=container.nextElementSibling;var guard=0;while(next&&guard<6){if(next.classList&&next.classList.contains("wapf-field-container")){var cs=window.getComputedStyle(next);if(cs.display!=="none"&&cs.visibility!=="hidden")return next;}next=next.nextElementSibling;guard++;}return null;}'
                . 'function pulse(el){if(!el)return;if(!el.classList.contains("cc-v1815-pulse"))el.classList.add("cc-v1815-pulse");setTimeout(function(){el.classList.remove("cc-v1815-pulse");},1400);}'
                . 'function onPillClick(ev){var t=ev.target;if(!(t instanceof Element))return;var btn=t.closest("[data-w3d-material-target]");if(!btn)return;scheduleClearYellow();enableStickyDesktop();var key=btn.getAttribute("data-w3d-material-target")||"";var field=mapPillToField(key);if(!field)return;var scrollTarget=field;if(/^(fabric|cushion|pillow|headrest)/i.test(headingOf(field))){var opened=openSiblingSwatches(field);if(opened)scrollTarget=opened;}setTimeout(function(){try{clampedPillScroll(scrollTarget);pulse(scrollTarget);}catch(e){}},80);}'
                . 'function relabelPills(){var hasDekton=!!findFieldByHeading(/^dekton\\b/i);var joined=qsa(".wapf-field-container").map(headingOf).join(" | ");var hasUph=/\\bfabric\\b|\\bcushion\\b/i.test(joined);var hasFinishes=!!findFieldByHeading(/available\\s*finishes/i);qsa("[data-w3d-material-target=\\"cushion\\"]").forEach(function(btn){var next="";if(hasFinishes&&!hasUph)next="Molded Finish";else if(hasDekton&&!hasUph)next="Tabletop";if(next&&btn.textContent!==next)btn.textContent=next;});qsa(".w3d-material-selector button,.w3d-material-selector a,.w3d-material-selector span,button.w3d-material-selector__button,.ccpatio-mobile-"+"3d-toggle span").forEach(function(el){var t=txt(el);if(/^back to photos$/i.test(t)||/^view photos$/i.test(t)){if(el.textContent!=="\\u2190 Back to Pho"+"tos")el.textContent="\\u2190 Back to Pho"+"tos";if(!el.classList.contains("cc-v1815-back-photos"))el.classList.add("cc-v1815-back-photos");}});var mob=document.querySelector(".ccpatio-mobile-"+"3d-toggle span");if(mob){var mt=String(mob.textContent||"");if(/^back to photos$/i.test(mt.trim())||/^view photos$/i.test(mt.trim()))mob.textContent="\\u2190 Back to Pho"+"tos";}}'
                . 'function hideDupHard(el){if(!el||el.getAttribute("data-cc-v1815-hidden-dup")==="1")return;el.style.setProperty("display","none","important");el.style.setProperty("height","0","important");el.style.setProperty("min-height","0","important");el.style.setProperty("margin","0","important");el.style.setProperty("padding","0","important");el.style.setProperty("overflow","hidden","important");el.setAttribute("data-cc-v1815-hidden-dup","1");}'
                . 'function softParkDupGallery(el){if(!el||el.getAttribute("data-cc-v1816-soft-dup")==="1")return;el.style.setProperty("position","fixed","important");el.style.setProperty("left","-12000px","important");el.style.setProperty("top","0","important");el.style.setProperty("opacity","0","important");el.style.setProperty("pointer-events","none","important");el.style.setProperty("z-index","-1","important");el.setAttribute("aria-hidden","true");el.setAttribute("data-cc-v1816-soft-dup","1");qsa(".w3d-material-selector",el).forEach(function(sel){sel.style.setProperty("display","none","important");sel.setAttribute("aria-hidden","true");sel.setAttribute("data-cc-v1816-sel-dup","1");});}'
                . 'function hideSpacerDup(el){if(!el)return;el.removeAttribute("data-cc-v1816-primary");el.setAttribute("data-cc-v1816-spacer-dup","1");qsa(".w3d-material-selector,.cc-v1816-view-3d-btn",el).forEach(function(n){n.style.setProperty("visibility","hidden","important");n.style.setProperty("pointer-events","none","important");n.setAttribute("aria-hidden","true");if(n.classList.contains("w3d-material-selector"))n.setAttribute("data-cc-v1816-sel-dup","1");});}'
                . 'function clearStaleHeight(el){if(!el)return;if(/1290px/i.test(el.style.height||"")||el.offsetHeight>=1200){el.style.height="";el.style.maxHeight="720px";}if(/1290px/i.test(el.style.minHeight||""))el.style.minHeight="0";}'
                . 'function dedupeDesktopGalleries(){if(isPvW3dPdp())return;try{if(!window.matchMedia||!window.matchMedia("(min-width:1025px)").matches){qsa("[data-cc-v1816-soft-dup]").forEach(function(g){g.style.removeProperty("position");g.style.removeProperty("left");g.style.removeProperty("top");g.style.removeProperty("opacity");g.style.removeProperty("pointer-events");g.style.removeProperty("z-index");g.removeAttribute("aria-hidden");g.removeAttribute("data-cc-v1816-soft-dup");});qsa(".w3d-material-selector[data-cc-v1816-sel-dup]").forEach(function(sel){sel.style.removeProperty("display");sel.removeAttribute("aria-hidden");sel.removeAttribute("data-cc-v1816-sel-dup");});qsa(".woocommerce-product-gallery[data-cc-v1816-primary]").forEach(function(g){g.removeAttribute("data-cc-v1816-primary");});dedupeDesktopGalleries._locked=null;return;}var primary=primaryGallery();if(!primary)return;if(!dedupeDesktopGalleries._locked){dedupeDesktopGalleries._locked=primary;primary.setAttribute("data-cc-v1816-primary","1");}else if(document.contains(dedupeDesktopGalleries._locked)){primary=dedupeDesktopGalleries._locked;primary.setAttribute("data-cc-v1816-primary","1");}var list=qsa(".woocommerce-product-gallery");for(var i=0;i<list.length;i++){var g=list[i];if(g===primary){g.style.removeProperty("position");g.style.removeProperty("left");g.style.removeProperty("top");g.style.removeProperty("opacity");g.style.removeProperty("pointer-events");g.style.removeProperty("z-index");g.removeAttribute("aria-hidden");g.removeAttribute("data-cc-v1816-soft-dup");g.setAttribute("data-cc-v1816-primary","1");var psel=g.querySelector(".w3d-material-selector");if(psel){psel.style.removeProperty("display");psel.removeAttribute("aria-hidden");psel.removeAttribute("data-cc-v1816-sel-dup");}continue;}if(g.closest(".elementor-sticky__spacer")){hideSpacerDup(g);continue;}softParkDupGallery(g);}}catch(eD){}}'
                . 'function dedupe30812(){if(PID!==30812)return;var primary=primaryGallery();if(primary){clearStaleHeight(primary);var vp=primary.querySelector(".flex-viewport");clearStaleHeight(vp);var stage=primary.querySelector("."+WV+"--product-gallery,.w3d-gallery-viewer-layer");clearStaleHeight(stage);var thumbs=primary.querySelector(".flex-control-nav.flex-control-thumbs");if(thumbs){thumbs.style.setProperty("max-height","666px","important");thumbs.style.setProperty("overflow-y","auto","important");thumbs.style.setProperty("overflow-x","hidden","important");thumbs.style.removeProperty("display");thumbs.removeAttribute("data-cc-v1815-hidden-dup");}var host=primary.closest(".elementor-widget-woocommerce-product-images,.elementor-element");if(host){clearStaleHeight(host);host.style.maxHeight="760px";host.style.minHeight="0";}primary.style.maxHeight="720px";primary.style.minHeight="0";}if(!dedupe30812._resized){dedupe30812._resized=true;try{window.dispatchEvent(new Event("resize"));}catch(eR){}}}'
                . 'function stageNotes(){var g=primaryGallery();if(!g)return;var msg="";if(PID===28326)msg="Note: 1 of 2 included loungers shown in 3D preview";else if(PID===28316)msg="Note: 3D preview shown without optional 4\\" risers";var note=g.querySelector(".cc-v1815-stage-note");if(!msg){if(note)note.remove();return;}if(!note){note=document.createElement("div");note.className="cc-v1815-stage-note";note.textContent=msg;g.appendChild(note);return;}if(note.textContent!==msg)note.textContent=msg;}'
                . 'function ensureView3dPill(){qsa(".woocommerce-product-gallery").forEach(function(g){var btn=g.querySelector(".cc-v1816-view-3d-btn");if(!isVisibleBox(g)){if(btn)btn.remove();return;}var hasThumb=!!g.querySelector(".w3d-gallery-thumb");var active=g.classList.contains(WV+"-active");if(!hasThumb||active){if(btn)btn.remove();return;}if(!btn){btn=document.createElement("button");btn.type="button";btn.className="cc-v1816-view-3d-btn";btn.textContent="View in 3D";btn.addEventListener("click",function(ev){ev.preventDefault();ev.stopPropagation();var t=g.querySelector(".w3d-gallery-thumb img, .w3d-gallery-thumb");if(t){try{t.click();}catch(eC){}}},true);if(getComputedStyle(g).position==="static")g.style.position="relative";g.appendChild(btn);}});}'
                . 'function cleanVariationLabel(raw){return String(raw||"").replace(/\\s+/g," ").trim().replace(/^(?:select|choose)\\s+(?:an?\\s+)?/i,"").replace(/[\\s:*]+$/,"").trim();}'
                . 'function unselectedLabels(form){var root=form.querySelector("table.variations,.variations")||form;var sels=qsa("select",root).filter(function(s){return !s.value;});var out=[],seen={};sels.forEach(function(s){var wrap=s.closest("tr, .variations tr, .form-row");var label=wrap?wrap.querySelector("label"):null;var nice=cleanVariationLabel(label?txt(label):String(s.getAttribute("name")||"").replace(/^attribute_/,"").replace(/pa_/,"").replace(/-/g," "));if(!nice)nice="Configuration";var key=nice.toLowerCase();if(seen[key])return;seen[key]=1;out.push(nice);});return out.length?out:["Configuration"];}'
                . 'function formatMoney(n){try{return "$"+Number(n).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2});}catch(e){return "$"+Number(n).toFixed(2);}}'
                . 'function minPositiveFromVariations(form){try{var raw=form.getAttribute("data-product_variations");if(!raw||raw==="false")return null;var arr=JSON.parse(raw);if(!Array.isArray(arr))return null;var vals=[];for(var i=0;i<arr.length;i++){var v=arr[i]||{};var n=Number(v.display_price!=null?v.display_price:v.display_regular_price);if(Number.isFinite(n)&&n>0)vals.push(n);}if(!vals.length)return null;return Math.min.apply(null,vals);}catch(e){return null;}}'
                . 'function minPositiveFromSummaryPrice(){var nodes=qsa(".elementor-widget-woocommerce-product-price .price, .summary p.price, .summary span.price, .entry-summary .price");var vals=[];nodes.forEach(function(el){if(el.closest("header, .elementor-location-header, .wapf-product-totals, .widget_shopping_cart, .elementor-menu-cart"))return;var clone=el.cloneNode(true);qsa("del, .screen-reader-text",clone).forEach(function(n){n.remove();});var prefer=clone.querySelector("ins")||clone;var t=txt(prefer);var re=/\\$([0-9,]+(?:\\.[0-9]{2})?)/g;var m;while((m=re.exec(t))){var n=Number(String(m[1]).replace(/,/g,""));if(Number.isFinite(n)&&n>0)vals.push(n);}});if(!vals.length)return null;return Math.min.apply(null,vals);}'
                . 'function resolveMinPrice(form){var n=minPositiveFromVariations(form);if(!(Number.isFinite(n)&&n>0))n=minPositiveFromSummaryPrice();if(!(Number.isFinite(n)&&n>0))return null;return formatMoney(n);}'
                . 'function ensureTotalsCallout(form){var box=form.querySelector(".cc-v1815-totals-callout");if(!box){box=document.createElement("div");box.className="cc-v1815-totals-callout";box.setAttribute("role","status");var anchor=form.querySelector(".wapf-product-totals")||form.querySelector(".single_variation_wrap")||form;anchor.parentNode.insertBefore(box,anchor);}return box;}'
                . 'function syncTotalsGuard(form){if(!form||form.getAttribute("data-cc-v1815-totals-busy")==="1")return;form.setAttribute("data-cc-v1815-totals-busy","1");try{var vid=Number((form.querySelector("input.variation_id")||{}).value||0);var totals=form.querySelector(".wapf-product-totals");var callout=ensureTotalsCallout(form);var labels=unselectedLabels(form);var joined=labels.join(" & ");var minPrice=resolveMinPrice(form);var need=vid<=0;var zeroText=false;if(totals){var raw=txt(totals);if(/\\$0(?:\\.00)?/.test(raw)&&!/\\$[1-9]/.test(raw))zeroText=true;}if(need||zeroText){if(totals&&totals.style.display!=="none")totals.style.display="none";var next=minPrice?("Starting at "+minPrice+" — select "+joined+" above to calculate your exact total"):("Select "+joined+" above to calculate your exact total");if(callout.textContent!==next)callout.textContent=next;if(!callout.classList.contains("is-visible"))callout.classList.add("is-visible");}else{if(totals&&totals.style.display==="none")totals.style.display="";if(callout.classList.contains("is-visible"))callout.classList.remove("is-visible");}}finally{form.removeAttribute("data-cc-v1815-totals-busy");}}'
                . 'function bindTotalsGuard(){qsa("form.variations_form").forEach(function(form){syncTotalsGuard(form);qsa("select",form).forEach(function(s){s.addEventListener("change",function(){syncTotalsGuard(form);});});try{if(window.jQuery){window.jQuery(form).on("found_variation reset_data woocommerce_variation_has_changed show_variation hide_variation check_variations",function(){syncTotalsGuard(form);});}}catch(e){}});try{var cart=document.querySelector("form.cart");if(cart&&window.MutationObserver){_formMo=new MutationObserver(function(muts){for(var i=0;i<muts.length;i++){var t=muts[i].target;if(t&&t.getAttribute&&(/data-cc-v1815-totals-busy|data-cc-v1815-/.test(t.getAttributeNames?t.getAttributeNames().join(" "):"")))continue;if(t&&t.closest&&t.closest("[data-cc-v1815-totals-busy],[data-cc-v1815-hidden-dup],.cc-v1815-totals-callout,.cc-v1815-stage-note,.cc-mobile-3d-scroll-guard,.cc-mobile-3d-orbit-toggle"))continue;}qsa("form.variations_form").forEach(syncTotalsGuard);classifySwatches();});_formMo.observe(cart,{childList:true,subtree:true});}}catch(e2){}}'
                . 'function mobileScrollTrap(){if(isPvW3dPdp())return;' . $mob_trap_guard . 'if(!window.matchMedia||!(window.matchMedia("(max-width:767px)").matches||window.matchMedia("(pointer:coarse)").matches))return;var gallery=primaryGallery();if(!gallery)return;qsa(".woocommerce-product-gallery[data-cc-v1815-scroll-trap]").forEach(function(g){if(g!==gallery){g.removeAttribute("data-cc-v1815-scroll-trap");var oldG=g.querySelector(".cc-mobile-3d-scroll-guard");if(oldG)oldG.remove();var oldB=g.querySelector(".cc-mobile-3d-orbit-toggle");if(oldB)oldB.remove();}});var hasBtn=!!gallery.querySelector(".cc-mobile-3d-orbit-toggle");if(gallery.getAttribute("data-cc-v1815-scroll-trap")==="1"&&hasBtn)return;gallery.setAttribute("data-cc-v1815-scroll-trap","1");var orbit=false,io=null;function mount(){var active=gallery.classList.contains(WV+"-active")||!!gallery.querySelector("canvas");if(!active){var old=gallery.querySelector(".cc-mobile-3d-scroll-guard");if(old)old.remove();var ot=gallery.querySelector(".cc-mobile-3d-orbit-toggle");if(ot)ot.remove();orbit=false;return;}var stage=gallery.querySelector("."+WV+"--product-gallery,[data-w3d-gallery-viewer-layer],.flex-viewport")||gallery;if(getComputedStyle(stage).position==="static")stage.style.position="relative";var guard=gallery.querySelector(".cc-mobile-3d-scroll-guard");if(!guard){guard=document.createElement("div");guard.className="cc-mobile-3d-scroll-guard";stage.appendChild(guard);}var btn=gallery.querySelector(".cc-mobile-3d-orbit-toggle");if(!btn){btn=document.createElement("button");btn.type="button";btn.className="cc-mobile-3d-orbit-toggle";btn.textContent="\\u21bb Tap to Rotate 3D";btn.style.setProperty("display","inline-flex","important");stage.appendChild(btn);}else{btn.style.setProperty("display","inline-flex","important");}function setOrbit(on){orbit=!!on;guard.style.pointerEvents=orbit?"none":"auto";var label=orbit?"\\u2713 Lock 3D to Scroll":"\\u21bb Tap to Rotate 3D";if(btn.textContent!==label)btn.textContent=label;}if(!btn.getAttribute("data-cc-bound")){btn.setAttribute("data-cc-bound","1");btn.addEventListener("click",function(ev){ev.preventDefault();ev.stopPropagation();setOrbit(!orbit);});}if(!io){try{io=new IntersectionObserver(function(entries){entries.forEach(function(en){if(en.intersectionRatio<0.35&&orbit)setOrbit(false);});},{threshold:[0,0.35,0.7,1]});io.observe(stage);}catch(e){}}if(!orbit)setOrbit(false);}if(!gallery._ccTrapMo){gallery._ccTrapMo=new MutationObserver(function(){mount();});gallery._ccTrapMo.observe(gallery,{attributes:true,attributeFilter:["class"],childList:true,subtree:true});}mount();var tries=0;var iv=setInterval(function(){tries++;mount();if(gallery.querySelector(".cc-mobile-3d-orbit-toggle")||tries>30)clearInterval(iv);},300);}'
                . 'function rectsOverlap(a,b){return !(a.right<b.left||a.left>b.right||a.bottom<b.top||a.top>b.bottom);}'
                . 'function positionTexturedZoom(){forceHideLiveZoom();}'
                . 'function killMediaMo(){_mediaMoDead=true;try{if(_mediaMo)_mediaMo.disconnect();}catch(e){}_mediaMo=null;}'
                . 'function armMediaMo(){if(_mediaMoDead||!window.MutationObserver)return;var root=mediaRoot();if(!root)return;try{_mediaMo=new MutationObserver(function(){if(_uxBusy||_mediaMoDead)return;scheduleUxRefresh();});_mediaMo.observe(root,{childList:true,subtree:true});}catch(e){}function watchMount(){var stage=document.querySelector("."+WV+"--product-gallery.is-loaded, .woocommerce-product-gallery."+WV+"-active canvas, ."+WV+"--product-gallery canvas");if(stage){setTimeout(killMediaMo,2500);return true;}return false;}if(!watchMount()){var tries=0;var iv=setInterval(function(){tries++;if(watchMount()||tries>40)clearInterval(iv);},250);}setTimeout(killMediaMo,8000);}'
                . 'function bootUx(){ensureMainHeader();classifySwatches();if(!window.__ccpatioPillowCtrlV1819){tagPillowTargets();armPillowIsolationGuard();}bindCameraClamp();document.addEventListener("ccpatio:pillow-fabric",onPillowFabric);bindSolidHoverSuppress();bindCanvasYellowClear();enableStickyDesktop();relabelPills();dedupeDesktopGalleries();dedupe30812();stageNotes();ensureView3dPill();bindTotalsGuard();mobileScrollTrap();armAccessiBePin();armMediaMo();try{window.__ccpatioDedupeDesktopGalleries=dedupeDesktopGalleries;}catch(eW){}}'
                . 'ready(function(){bootUx();window.addEventListener("load",function(){relabelPills();dedupeDesktopGalleries();dedupe30812();stageNotes();ensureView3dPill();mobileScrollTrap();enableStickyDesktop();pinAccessiBe();if(!window.__ccpatioPillowCtrlV1819)armPillowIsolationGuard();},true);window.addEventListener("resize",function(){dedupeDesktopGalleries();enableStickyDesktop();ensureView3dPill();mobileScrollTrap();pinAccessiBe();},{passive:true});document.addEventListener("pointerdown",onPillowSwatchPick,true);document.addEventListener("click",function(ev){var t=ev.target;if(!(t instanceof Element))return;if(t.closest("[data-w3d-material-target],.w3d-material-selector,.ccpatio-mobile-"+"3d-toggle,.flex-control-nav,a.woocommerce-product-gallery__trigger,.cc-v1816-view-3d-btn")){scheduleUxRefresh();}onPillClick(ev);onPillowSwatchPick(ev);},true);document.addEventListener("change",onPillowSwatchPick,true);document.addEventListener("w3d-material-target-change",function(){scheduleClearYellow();relabelPills();ensureView3dPill();},true);document.addEventListener("pointermove",positionTexturedZoom,true);});'
                . ccpatio_hub_w3d_highlight_clear_js()
                . '})();</script>' . "\\n";
}

function ccpatio_hub_v1816_ux_polish_native() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        $pid = function_exists( 'get_queried_object_id' ) ? (int) get_queried_object_id() : 0;
        if ( $pid <= 0 && function_exists( 'get_the_ID' ) ) {
                $pid = (int) get_the_ID();
        }
        // Split tag open via concat so the v1819 opening-tag lock stays byte-stable.
        echo '<' . 'script id="ccpatio-v1816-ux-polish"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>(function(){'
                . 'if(window.__ccpatioUxPolish)return;window.__ccpatioUxPolish="1.8.24-airgap-a2-ux-polish";'
                . 'var PID=' . (string) $pid . ';'
                . 'function ready(fn){if(document.readyState!=="loading")fn();else document.addEventListener("DOMContentLoaded",fn);}'
                . 'function qsa(s,r){return Array.prototype.slice.call((r||document).querySelectorAll(s));}'
                . 'function txt(el){return String(el&&el.textContent||"").replace(/\\s+/g," ").trim();}'
                . 'function cleanVariationLabel(raw){return String(raw||"").replace(/\\s+/g," ").trim().replace(/^(?:select|choose)\\s+(?:an?\\s+)?/i,"").replace(/[\\s:*]+$/,"").trim();}'
                . 'function unselectedLabels(form){var root=form.querySelector("table.variations,.variations")||form;var sels=qsa("select",root).filter(function(s){return !s.value;});var out=[],seen={};sels.forEach(function(s){var wrap=s.closest("tr, .variations tr, .form-row");var label=wrap?wrap.querySelector("label"):null;var nice=cleanVariationLabel(label?txt(label):String(s.getAttribute("name")||"").replace(/^attribute_/,"").replace(/pa_/,"").replace(/-/g," "));if(!nice)nice="Configuration";var key=nice.toLowerCase();if(seen[key])return;seen[key]=1;out.push(nice);});return out.length?out:["Configuration"];}'
                . 'function formatMoney(n){try{return "$"+Number(n).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2});}catch(e){return "$"+Number(n).toFixed(2);}}'
                . 'function minPositiveFromVariations(form){try{var raw=form.getAttribute("data-product_variations");if(!raw||raw==="false")return null;var arr=JSON.parse(raw);if(!Array.isArray(arr))return null;var vals=[];for(var i=0;i<arr.length;i++){var v=arr[i]||{};var n=Number(v.display_price!=null?v.display_price:v.display_regular_price);if(Number.isFinite(n)&&n>0)vals.push(n);}if(!vals.length)return null;return Math.min.apply(null,vals);}catch(e){return null;}}'
                . 'function minPositiveFromSummaryPrice(){var nodes=qsa(".elementor-widget-woocommerce-product-price .price, .summary p.price, .summary span.price, .entry-summary .price");var vals=[];nodes.forEach(function(el){if(el.closest("header, .elementor-location-header, .wapf-product-totals, .widget_shopping_cart, .elementor-menu-cart"))return;var clone=el.cloneNode(true);qsa("del, .screen-reader-text",clone).forEach(function(n){n.remove();});var prefer=clone.querySelector("ins")||clone;var t=txt(prefer);var re=/\\$([0-9,]+(?:\\.[0-9]{2})?)/g;var m;while((m=re.exec(t))){var n=Number(String(m[1]).replace(/,/g,""));if(Number.isFinite(n)&&n>0)vals.push(n);}});if(!vals.length)return null;return Math.min.apply(null,vals);}'
                . 'function resolveMinPrice(form){var n=minPositiveFromVariations(form);if(!(Number.isFinite(n)&&n>0))n=minPositiveFromSummaryPrice();if(!(Number.isFinite(n)&&n>0))return null;return formatMoney(n);}'
                . 'function ensureTotalsCallout(form){var box=form.querySelector(".cc-v1815-totals-callout");if(!box){box=document.createElement("div");box.className="cc-v1815-totals-callout";box.setAttribute("role","status");var anchor=form.querySelector(".wapf-product-totals")||form.querySelector(".single_variation_wrap")||form;anchor.parentNode.insertBefore(box,anchor);}return box;}'
                . 'function syncTotalsGuard(form){if(!form||form.getAttribute("data-cc-v1815-totals-busy")==="1")return;form.setAttribute("data-cc-v1815-totals-busy","1");try{var vid=Number((form.querySelector("input.variation_id")||{}).value||0);var totals=form.querySelector(".wapf-product-totals");var callout=ensureTotalsCallout(form);var labels=unselectedLabels(form);var joined=labels.join(" & ");var minPrice=resolveMinPrice(form);var need=vid<=0;var zeroText=false;if(totals){var raw=txt(totals);if(/\\$0(?:\\.00)?/.test(raw)&&!/\\$[1-9]/.test(raw))zeroText=true;}if(need||zeroText){if(totals&&totals.style.display!=="none")totals.style.display="none";var next=minPrice?("Starting at "+minPrice+" — select "+joined+" above to calculate your exact total"):("Select "+joined+" above to calculate your exact total");if(callout.textContent!==next)callout.textContent=next;if(!callout.classList.contains("is-visible"))callout.classList.add("is-visible");}else{if(totals&&totals.style.display==="none")totals.style.display="";if(callout.classList.contains("is-visible"))callout.classList.remove("is-visible");}}finally{form.removeAttribute("data-cc-v1815-totals-busy");}}'
                . 'function bindTotalsGuard(){qsa("form.variations_form").forEach(function(form){syncTotalsGuard(form);qsa("select",form).forEach(function(s){s.addEventListener("change",function(){syncTotalsGuard(form);});});try{if(window.jQuery){window.jQuery(form).on("found_variation reset_data woocommerce_variation_has_changed show_variation hide_variation check_variations",function(){syncTotalsGuard(form);});}}catch(e){}});}'
                . 'function ensureMainHeader(){try{if(!document.querySelector(".main-header")){var d=document.createElement("div");d.className="main-header";d.hidden=true;d.setAttribute("aria-hidden","true");d.style.display="none";(document.body||document.documentElement).appendChild(d);}}catch(e){}}'
                . 'ready(function(){ensureMainHeader();bindTotalsGuard();});'
                . ccpatio_hub_w3d_highlight_clear_js()
                . '})();</' . 'script>' . "\\n";
}

/**
 * Swatch-pick backstop for the W3D frame highlight (see the invariant above the swatch footer hook).
 * The native and the legacy UX polish scripts both emit this one script, so the two modes share a
 * single clear path. After a swatch-originated w3d-material-target-change it calls the viewer
 * instance's clearMaterialHighlight() on the next animation frame. Zeroing the emissive colour alone
 * is not enough: the viewer would keep the frame in highlightedMaterials.
 */
function ccpatio_hub_w3d_highlight_clear_js() {
        return '(function(){if(window.__ccW3dHighlightClear)return;window.__ccW3dHighlightClear=1;'
                . 'var WV="w3d"+"-vi"+"ewer";var SEL="[data-w3d-config],."+WV+"--product-gallery,."+WV+"-container";'
                . 'var raf=window.requestAnimationFrame?window.requestAnimationFrame.bind(window):function(f){return setTimeout(f,16);};'
                . 'var pickAt=0,queued=false,pending=[];'
                . 'function markPick(ev){try{var t=ev&&ev.target;if(!t||!t.closest)return;if(t.closest("[data-w3d-material-target]")){pickAt=0;return;}if(t.closest(".wapf-swatch")||t.closest(".wapf-field-container input"))pickAt=Date.now();}catch(e){}}'
                . 'function viewersFor(ev){var t=ev&&ev.target;var v=(t&&t.closest)?t.closest(SEL):null;if(v)return [v];return Array.prototype.slice.call(document.querySelectorAll(SEL));}'
                . 'function clearOne(v){try{var W=window.W3DViewer;if(!v||!W||typeof W.boot!=="function")return;var inst=W.boot(v);if(!inst||typeof inst.clearMaterialHighlight!=="function")return;inst.clearMaterialHighlight();if(inst.renderer&&inst.scene&&inst.camera&&typeof inst.renderer.render==="function")inst.renderer.render(inst.scene,inst.camera);}catch(e){}}'
                . 'function flush(){queued=false;var list=pending.splice(0);for(var i=0;i<list.length;i++)clearOne(list[i]);}'
                . 'function onTargetChange(ev){if(!pickAt||Date.now()-pickAt>1500)return;var list=viewersFor(ev);for(var i=0;i<list.length;i++){if(pending.indexOf(list[i])<0)pending.push(list[i]);}if(!queued&&pending.length){queued=true;raf(flush);}}'
                . 'document.addEventListener("pointerdown",markPick,true);document.addEventListener("click",markPick,true);document.addEventListener("change",markPick,true);'
                . 'document.addEventListener("w3d-material-target-change",onTargetChange,true);'
                . '})();';
}

/* -------------------------------------------------------------------------- */
/* v1.8.23 — single-apply 3D texture guard, Hub JSON-LD bridge, llms.txt       */
/* proxy, and Build & Ship lead-time badge. Every switch defaults OFF except   */
/* the texture guard (pure client dedupe) and the badge (renders only when    */
/* Pull & Sync stored a lead-time label).                                      */
/* -------------------------------------------------------------------------- */

/** v1.8.23: Hub base URL from saved settings (never a request parameter). */
function ccpatio_hub_v1823_hub_base() {
        $opts = wp_parse_args( get_option( 'ccpatio_hub_sync_settings', array() ), ccpatio_hub_sync_defaults() );
        $hub  = isset( $opts['hub_url'] ) ? esc_url_raw( (string) $opts['hub_url'] ) : '';
        if ( '' === $hub || 0 !== strpos( $hub, 'https://' ) ) {
                $hub = 'https://hub.ccpatio.com';
        }
        return untrailingslashit( $hub );
}

/** v1.8.23: true when an owner switch option is ON ('1'). Defaults OFF. */
function ccpatio_hub_v1823_switch_on( $option ) {
        return '1' === (string) get_option( $option, '0' );
}

/**
 * v1.8.23: W3D apply-texture guard. The theme pendingTextures flush plus Hub swatch guards can call
 * W3DViewer.applySwatchTexture / applyTexture up to 4x per swatch pick (pointerdown, mousedown,
 * click, change). Wrapped exactly once (function marker __ccApplyTexGuard, a per-host marker
 * __ccApplyTexGuardOn_<name> so a later third-party re-wrap is never wrapped again, and window flag
 * __ccApplyTexGuardV1823): an identical (viewer, slot, textureUrl) inside the same animation frame
 * applies once and returns the first result; a different texture on the same slot always applies
 * (latest wins). Emitted on BOTH native and legacy paths; ccpatio_hub_legacy_w3d_swatch_guard()
 * is unchanged and still owns the legacy path at wp_footer/33.
 * applySwatchTexture is deliberately not wrapped: every call must reach the viewer so it clears the
 * frame highlight (see the W3D frame highlight invariant above the swatch footer hook).
 */
add_action( 'wp_footer', function(){ ccpatio_hub_try_action( 'ccpatio_hub_w3d_apply_texture_guard' ); }, 34 );
function ccpatio_hub_w3d_apply_texture_guard() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        echo '<script id="ccpatio-w3d-apply-texture-guard"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>(function(){'
                . 'if(window.__ccApplyTexGuardV1823)return;window.__ccApplyTexGuardV1823="1.8.23";'
                . 'var WV="w3d"+"-vi"+"ewer";'
                . 'var raf=window.requestAnimationFrame?window.requestAnimationFrame.bind(window):function(f){return setTimeout(f,16);};'
                . 'var frameKeys={},frameArmed=false,ids=(typeof WeakMap==="function")?new WeakMap():null,seq=0;'
                . 'function oid(o){if(!o||(typeof o!=="object"&&typeof o!=="function"))return String(o);if(!ids)return "o";var v=ids.get(o);if(!v){seq+=1;v="o"+seq;ids.set(o,v);}return v;}'
                . 'function arm(){if(frameArmed)return;frameArmed=true;raf(function(){frameKeys={};frameArmed=false;});}'
                . 'function wrap(host,name,keyFn){try{var fn=host&&host[name];var mk="__ccApplyTexGuardOn_"+name;if(typeof fn!=="function"||fn.__ccApplyTexGuard||host[mk])return false;'
                . 'var guarded=function(){var k=null;try{k=name+"|"+oid(this)+"|"+keyFn.apply(null,arguments);}catch(eK){k=null;}'
                . 'if(k!==null){arm();if(Object.prototype.hasOwnProperty.call(frameKeys,k))return frameKeys[k];}'
                . 'var r=fn.apply(this,arguments);if(k!==null)frameKeys[k]=r;return r;};'
                . 'guarded.__ccApplyTexGuard=true;guarded.__ccApplyTexGuardOriginal=fn;host[name]=guarded;'
                . 'try{Object.defineProperty(host,mk,{value:true,configurable:true});}catch(eD){host[mk]=true;}return true;}catch(eW){return false;}}'
                . 'function install(){var W=window.W3DViewer;if(!W)return false;'
                . 'wrap(W,"applyTexture",function(target,url,mapProp){return oid(target)+"|"+String(mapProp||"map")+"|"+String(url||"");});'
                . 'if(W.prototype){'
                . 'wrap(W.prototype,"applyTexture",function(material,url,mapProp){return oid(material)+"|"+String(mapProp||"map")+"|"+String(url||"");});}'
                . 'return true;}'
                . 'var tries=0;var iv=setInterval(function(){tries+=1;install();if(tries>=40)clearInterval(iv);},250);install();'
                . 'document.addEventListener(WV+"-ready",install,true);document.addEventListener("w3d-model-loaded",install,true);window.addEventListener("load",install);'
                . '})();</script>' . "\\n";
}

/**
 * v1.8.23: Hub JSON-LD bridge behind ccpatio_hub_jsonld_live (default OFF). Fetches
 * /api/feeds/jsonld/{product_id} from the Hub (2.5s timeout, 1h transient, 5 min negative cache),
 * validates it is a JSON object with @context/@graph, re-encodes with wp_json_encode
 * (JSON_HEX_TAG | JSON_HEX_AMP | JSON_UNESCAPED_SLASHES) and prints one block in wp_head.
 * Fail-silent: any error prints nothing and leaves the store's existing markup alone. When it
 * prints, duplicate Product blocks from WooCommerce, SASWP and Rank Math are suppressed.
 */
function ccpatio_hub_v1823_product_jsonld( $product_id ) {
        $product_id = absint( $product_id );
        if ( $product_id <= 0 ) {
                return '';
        }
        $key    = 'ccpatio_hub_jsonld_' . $product_id;
        $cached = get_transient( $key );
        if ( is_array( $cached ) && isset( $cached['json'] ) && is_string( $cached['json'] ) ) {
                return $cached['json'];
        }
        $res = wp_remote_get(
                ccpatio_hub_v1823_hub_base() . '/api/feeds/jsonld/' . $product_id,
                array(
                        'timeout'     => 2.5,
                        'redirection' => 1,
                        'headers'     => array( 'Accept' => 'application/ld+json' ),
                )
        );
        $json = '';
        if ( ! is_wp_error( $res ) && 200 === (int) wp_remote_retrieve_response_code( $res ) ) {
                $body = (string) wp_remote_retrieve_body( $res );
                if ( '' !== $body && strlen( $body ) <= 262144 ) {
                        $data = json_decode( $body, true );
                        if ( is_array( $data ) && ( isset( $data['@context'] ) || isset( $data['@graph'] ) ) ) {
                                $encoded = wp_json_encode( $data, JSON_HEX_TAG | JSON_HEX_AMP | JSON_UNESCAPED_SLASHES );
                                if ( is_string( $encoded ) && '' !== $encoded ) {
                                        $json = $encoded;
                                }
                        }
                }
        }
        set_transient( $key, array( 'json' => $json ), '' === $json ? 5 * MINUTE_IN_SECONDS : HOUR_IN_SECONDS );
        return $json;
}

/** v1.8.23: drop Product entities from a schema array (SASWP / Rank Math filters). */
function ccpatio_hub_v1823_strip_product_schema( $data ) {
        if ( ! is_array( $data ) ) {
                return $data;
        }
        foreach ( $data as $k => $v ) {
                if ( ! is_array( $v ) ) {
                        continue;
                }
                $type = isset( $v['@type'] ) ? $v['@type'] : '';
                $types = is_array( $type ) ? $type : array( $type );
                if ( in_array( 'Product', $types, true ) || in_array( 'ProductGroup', $types, true ) ) {
                        unset( $data[ $k ] );
                }
        }
        return $data;
}

add_action( 'template_redirect', function(){ ccpatio_hub_try_action( 'ccpatio_hub_v1823_jsonld_prepare' ); }, 5 );
function ccpatio_hub_v1823_jsonld_prepare() {
        if ( ! ccpatio_hub_v1823_switch_on( 'ccpatio_hub_jsonld_live' ) ) {
                return;
        }
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        $pid  = function_exists( 'get_queried_object_id' ) ? (int) get_queried_object_id() : 0;
        $json = ccpatio_hub_v1823_product_jsonld( $pid );
        if ( '' === $json ) {
                return;
        }
        $GLOBALS['ccpatio_hub_v1823_jsonld'] = $json;
        // WooCommerce default Product markup: an array without @type is never output.
        add_filter( 'woocommerce_structured_data_product', '__return_empty_array', 99 );
        if ( defined( 'SASWP_VERSION' ) || function_exists( 'saswp_schema_output' ) ) {
                add_filter( 'saswp_modify_schema_output', 'ccpatio_hub_v1823_strip_product_schema', 99 );
        }
        if ( defined( 'RANK_MATH_VERSION' ) || class_exists( 'RankMath' ) ) {
                add_filter( 'rank_math/json_ld', 'ccpatio_hub_v1823_strip_product_schema', 99 );
        }
}

add_action( 'wp_head', function(){ ccpatio_hub_try_action( 'ccpatio_hub_v1823_jsonld_emit' ); }, 30 );
function ccpatio_hub_v1823_jsonld_emit() {
        if ( empty( $GLOBALS['ccpatio_hub_v1823_jsonld'] ) || ! is_string( $GLOBALS['ccpatio_hub_v1823_jsonld'] ) ) {
                return;
        }
        echo '<script type="application/ld+json" id="ccpatio-hub-jsonld">' . $GLOBALS['ccpatio_hub_v1823_jsonld'] . '</script>' . "\\n";
}

/**
 * v1.8.23: /llms.txt and /llms-full.txt proxy behind ccpatio_hub_llms_proxy (default OFF).
 * Serves the Hub feed as text/markdown; charset=utf-8 with a 1h transient and forwards the Hub
 * X-Robots-Tag (so ALL_EO_MODE=log stays noindex). Fail-silent: on any error WordPress handles
 * the request normally.
 * Also hooked on init priority 0 so the Hub answers before Rank Math's own llms.txt handler
 * (which runs on init); a static run-once guard keeps the parse_request pass from repeating it.
 */
add_action( 'parse_request', function(){ ccpatio_hub_try_action( 'ccpatio_hub_v1823_llms_proxy' ); }, 0 );
add_action( 'init', function(){ ccpatio_hub_try_action( 'ccpatio_hub_v1823_llms_proxy' ); }, 0 );
function ccpatio_hub_v1823_llms_proxy() {
        static $ccpatio_hub_llms_ran = false;
        if ( $ccpatio_hub_llms_ran ) {
                return;
        }
        $ccpatio_hub_llms_ran = true;
        if ( ! ccpatio_hub_v1823_switch_on( 'ccpatio_hub_llms_proxy' ) ) {
                return;
        }
        $uri  = isset( $_SERVER['REQUEST_URI'] ) ? (string) wp_unslash( $_SERVER['REQUEST_URI'] ) : '';
        $path = (string) wp_parse_url( $uri, PHP_URL_PATH );
        $base = (string) wp_parse_url( home_url( '/' ), PHP_URL_PATH );
        if ( '' !== $base && '/' !== $base && 0 === strpos( $path, rtrim( $base, '/' ) ) ) {
                $path = substr( $path, strlen( rtrim( $base, '/' ) ) );
        }
        $feeds = array(
                '/llms.txt'      => 'llms.txt',
                '/llms-full.txt' => 'llms-full.txt',
        );
        if ( ! isset( $feeds[ $path ] ) ) {
                return;
        }
        $feed   = $feeds[ $path ];
        $key    = 'ccpatio_hub_llms_' . md5( $feed );
        $cached = get_transient( $key );
        if ( ! is_array( $cached ) || ! isset( $cached['body'] ) ) {
                $res = wp_remote_get(
                        ccpatio_hub_v1823_hub_base() . '/api/feeds/' . $feed,
                        array(
                                'timeout'     => 2.5,
                                'redirection' => 1,
                                'headers'     => array( 'Accept' => 'text/plain, text/markdown' ),
                        )
                );
                if ( is_wp_error( $res ) || 200 !== (int) wp_remote_retrieve_response_code( $res ) ) {
                        return;
                }
                $body = (string) wp_remote_retrieve_body( $res );
                if ( '' === trim( $body ) || strlen( $body ) > 2097152 ) {
                        return;
                }
                $robots = (string) wp_remote_retrieve_header( $res, 'x-robots-tag' );
                $robots = preg_replace( '/[^A-Za-z0-9 ,:_-]/', '', $robots );
                $cached = array( 'body' => $body, 'robots' => $robots );
                set_transient( $key, $cached, HOUR_IN_SECONDS );
        }
        if ( ! headers_sent() ) {
                status_header( 200 );
                header( 'Content-Type: text/markdown; charset=utf-8' );
                header( 'X-Content-Type-Options: nosniff' );
                if ( ! empty( $cached['robots'] ) ) {
                        header( 'X-Robots-Tag: ' . $cached['robots'] );
                }
                header( 'Cache-Control: public, max-age=3600' );
        }
        echo $cached['body']; // phpcs:ignore WordPress.Security.EscapeOutput -- text/markdown body, nosniff.
        exit;
}

/**
 * v1.8.23: persist the Hub Build & Ship lead time during Pull & Sync. Older Hubs that send no
 * label leave the stored values untouched; out-of-range days are ignored.
 */
function ccpatio_hub_apply_lead_time_meta( $product, $row ) {
        if ( ! is_object( $product ) || ! method_exists( $product, 'update_meta_data' ) || ! is_array( $row ) ) {
                return;
        }
        if ( ! isset( $row['_ccpatio_lead_time_label'] ) || ! is_string( $row['_ccpatio_lead_time_label'] ) ) {
                return;
        }
        $label  = sanitize_text_field( $row['_ccpatio_lead_time_label'] );
        $min    = isset( $row['_ccpatio_min_handling_days'] ) ? absint( $row['_ccpatio_min_handling_days'] ) : 0;
        $max    = isset( $row['_ccpatio_max_handling_days'] ) ? absint( $row['_ccpatio_max_handling_days'] ) : 0;
        $origin = isset( $row['_ccpatio_origin_kind'] ) ? sanitize_key( (string) $row['_ccpatio_origin_kind'] ) : '';
        if ( $min < 1 || $min > 180 || $max < $min || $max > 180 ) {
                return;
        }
        if ( ! in_array( $origin, array( 'in_house', 'third_party' ), true ) ) {
                $origin = '';
        }
        $product->update_meta_data( '_ccpatio_lead_time_label', $label );
        $product->update_meta_data( '_ccpatio_min_handling_days', (string) $min );
        $product->update_meta_data( '_ccpatio_max_handling_days', (string) $max );
        $product->update_meta_data( '_ccpatio_origin_kind', $origin );
}

/**
 * v1.8.23: Build & Ship lead-time badge in the single-product summary (after price at 10, before
 * add to cart at 30). Text is always esc_html; nothing renders without a stored label.
 */
add_action( 'woocommerce_single_product_summary', function(){ ccpatio_hub_try_action( 'ccpatio_hub_render_lead_time_badge' ); }, 25 );
function ccpatio_hub_render_lead_time_badge() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        $product_id = get_the_ID();
        if ( ! $product_id ) {
                return;
        }
        $raw   = get_post_meta( (int) $product_id, '_ccpatio_lead_time_label', true );
        $label = is_string( $raw ) ? trim( $raw ) : '';
        if ( '' === $label ) {
                return;
        }
        $min = absint( get_post_meta( (int) $product_id, '_ccpatio_min_handling_days', true ) );
        $max = absint( get_post_meta( (int) $product_id, '_ccpatio_max_handling_days', true ) );
        echo '<p class="ccpatio-hub-lead-time" data-min-days="' . esc_attr( (string) $min ) . '" data-max-days="' . esc_attr( (string) $max ) . '" style="margin:0.25rem 0 0.75rem;font-size:0.95em;">' . esc_html( $label ) . '</p>';
}

/**
 * v1.8.23: Elementor Pro PDP fallback for the lead-time badge. Elementor single-product templates
 * never fire woocommerce_single_product_summary, so the footer prints the same esc_html badge
 * hidden and #ccpatio-hub-lead-time-mount moves it directly after the first visible product price
 * (.product-item__price, then .elementor-widget-woocommerce-product-price, then .summary .price;
 * before form.cart as a last resort) and unhides it. Prices inside header, .elementor-location-header,
 * .wapf-product-totals, .widget_shopping_cart or .elementor-menu-cart are never anchors. When the
 * summary hook already printed a visible badge the hidden copy is removed; with no anchor the node
 * stays hidden. Idempotent and fail-silent. Skipped for showroom_inquiry products.
 */
add_action( 'wp_footer', function(){ ccpatio_hub_try_action( 'ccpatio_hub_render_lead_time_badge_fallback' ); }, 40 );
function ccpatio_hub_render_lead_time_badge_fallback() {
        if ( ! function_exists( 'is_product' ) || ! is_product() ) {
                return;
        }
        $product_id = function_exists( 'get_queried_object_id' ) ? (int) get_queried_object_id() : 0;
        if ( $product_id <= 0 ) {
                $product_id = (int) get_the_ID();
        }
        if ( $product_id <= 0 ) {
                return;
        }
        if ( 'showroom_inquiry' === ccpatio_hub_product_commerce_mode( $product_id ) ) {
                return;
        }
        $raw   = get_post_meta( $product_id, '_ccpatio_lead_time_label', true );
        $label = is_string( $raw ) ? trim( $raw ) : '';
        if ( '' === $label ) {
                return;
        }
        $min = absint( get_post_meta( $product_id, '_ccpatio_min_handling_days', true ) );
        $max = absint( get_post_meta( $product_id, '_ccpatio_max_handling_days', true ) );
        echo '<p class="ccpatio-hub-lead-time" data-ccpatio-lead-time-fallback="1" hidden data-min-days="' . esc_attr( (string) $min ) . '" data-max-days="' . esc_attr( (string) $max ) . '" style="margin:0.25rem 0 0.75rem;font-size:0.95em;">' . esc_html( $label ) . '</p>' . "\\n";
        echo '<script id="ccpatio-hub-lead-time-mount"${CCPATIO_INLINE_NO_OPTIMIZE_ATTRS}>(function(){'
                . 'var EX="header,.elementor-location-header,.wapf-product-totals,.widget_shopping_cart,.elementor-menu-cart";'
                . 'var SEL=[".product-item__price",".elementor-widget-woocommerce-product-price",".summary .price"];'
                . 'function shown(el){try{return !!(el&&(el.offsetWidth||el.offsetHeight||el.getClientRects().length));}catch(eS){return false;}}'
                . 'function usable(el){return !!(el&&el.parentNode&&!(el.closest&&el.closest(EX)));}'
                . 'function anchor(){var i,j,list;for(i=0;i<SEL.length;i++){list=document.querySelectorAll(SEL[i]);for(j=0;j<list.length;j++){if(usable(list[j])&&shown(list[j]))return {el:list[j],after:true};}}'
                . 'list=document.querySelectorAll("form.cart");for(j=0;j<list.length;j++){if(usable(list[j]))return {el:list[j],after:false};}return null;}'
                . 'function run(){try{var fb=document.querySelector("p.ccpatio-hub-lead-time[data-ccpatio-lead-time-fallback]");if(!fb||fb.getAttribute("data-ccpatio-lead-time-mounted")==="1")return;'
                . 'var all=document.querySelectorAll(".ccpatio-hub-lead-time"),k;for(k=0;k<all.length;k++){if(all[k]!==fb&&!all[k].hasAttribute("data-ccpatio-lead-time-fallback")&&shown(all[k])){if(fb.parentNode)fb.parentNode.removeChild(fb);return;}}'
                . 'var a=anchor();if(!a)return;a.el.parentNode.insertBefore(fb,a.after?a.el.nextSibling:a.el);fb.hidden=false;fb.setAttribute("data-ccpatio-lead-time-mounted","1");}catch(eR){}}'
                . 'run();if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",run);window.addEventListener("load",run);'
                . '})();</script>' . "\\n";
}

`;


export const CCPATIO_HUB_SHIPPING_README = `=== CC Patio Hub Shipping ===
Contributors: ccpatio
Requires at least: 5.8
Tested up to: 6.7
Requires PHP: 7.4
Stable tag: 1.8.24
License: Proprietary

Bridges WooCommerce checkout shipping to Hub Middleware (https://hub.ccpatio.com/api/shipping/quote),
provides WooCommerce → CC Patio Hub Sync (1-Click Pull & Sync), local 1-Click Auto-Configure Store,
native Optional Add-Ons dynamic cart pricing, Track A buyer-option contracts (singleton axis prune,
exclusive upfront add-ons, conditional Dekton, interactive fabric color), and APF → canonical Katana
SKU order-meta guard (_ccpatio_cushion_sku / _ccpatio_frame_sku / _ccpatio_tabletop_sku / _ccpatio_addons_selected_json).

v1.8.24 (airgap-a2-ux-polish): W3D frame highlight clear. The texture guard no longer wraps W3DViewer.applySwatchTexture (applyTexture keeps its per-frame dedupe), so the viewer clears its frame selection highlight on every swatch pick, and the native and legacy UX polish scripts both call clearMaterialHighlight() on the next frame after a swatch-originated w3d-material-target-change. Shipping quote, add-on cart pricing and the 32 finish swatches are unchanged.

v1.8.23 (airgap-a2-ux-polish): Single-apply 3D texture guard — W3DViewer.applySwatchTexture / applyTexture wrapped once (marker __ccApplyTexGuard) so an identical viewer + slot + texture inside one animation frame applies once (latest texture always wins), on native and legacy paths; Hub JSON-LD bridge in wp_head behind ccpatio_hub_jsonld_live (default OFF; 2.5s timeout, 1h cache, fail-silent, JSON_HEX_TAG|JSON_HEX_AMP re-encode, duplicate WooCommerce / SASWP / Rank Math Product markup suppressed when it prints); /llms.txt + /llms-full.txt proxy behind ccpatio_hub_llms_proxy (default OFF; text/markdown, 1h cache, Hub X-Robots-Tag forwarded); Pull & Sync stores the Hub Build & Ship lead time (_ccpatio_lead_time_label / _ccpatio_min_handling_days / _ccpatio_max_handling_days / _ccpatio_origin_kind) and the product summary shows an esc_html ccpatio-hub-lead-time badge. Shipping quote, add-on cart pricing and the 32 finish swatches are unchanged.

v1.8.22 (airgap-a2-ux-polish): Strip-proof w3d-viewer token split — JS builds every viewer class/id/event via var WV="w3d"+"-vi"+"ewer"; CSS uses hyphen hex-escapes (.w3d\\2d viewer) so PrimeView whole-document filters cannot strip Hub inline <script>/<style>; zoomImg suppression on 3D gallery states; keeps v1.8.21 native handshake / HMAC overlay / tombstones / molded White.

v1.8.21 (airgap-a2-ux-polish): W3D native handshake — baked 32-row swatch registry + adapter Reflection for W3D_Swatches::upsert_swatch (yardi4/union3), Sync 3D Swatches Only (dry-run + live) with phase-1 PDP cache purge, REST /ccpatio-hub/v1/w3d-swatches, mode live/log/off with x-ccpatio-w3d-mode meta, prio-33 strip survival (CSS in wp_head/99; guard+ux-polish at wp_footer/33), native UX polish variant (no W3DViewer wraps), molded White strip on 28316/28325/28326/28335.

v1.8.20 (airgap-a2-ux-polish): Strip-proof storefront guard + UX polish (neutralize signature tokens; Nitro/LiteSpeed/CF no-optimize attrs). One texture apply per click with photo-mode lock. SSR Starting-at callout for variable ecommerce PDPs so bare $0.00 never stands alone.

v1.8.19 (airgap-a2-ux-polish): Post-deploy storefront polish inside active #ccpatio-legacy-w3d-swatch-guard + #ccpatio-hub-wapf-swatch-cover paths (resilient even when 3D PDPs strip #ccpatio-v1816-ux-polish). Resolves "Cast Ash" -> FAB-CRU-ASH, Tenjam "Available Finishes" -> 3D Body/Curtain targets, Cauchy-Schwarz target-offset camera zoom clamp + camera.near scaling on lazy 3D boot, multi-pillow material sync + Optional Add-Ons Accent Fabric split/restore, WAPF black-bordered hover popup suppression across main grids (keeping 72x72 drawer preview), [Tabletop] / [Molded Finish] pill labels, FAB-PRE-FAW 23" repeat scale, .main-header guard eliminating scroll classList TypeError, and early-return legacy mobile bridge.

v1.8.18 (airgap-a2-ux-polish): Storefront rescue. Elementor nested-accordion bridge never hides Elementor's own .e-con (Care Instructions opens again; native ACF care text untouched) and fills Care / Product Details only when their panel is empty; Warranty is a cloned <details> + <summary> + .e-con item with fresh id / aria-controls / aria-labelledby (no offsetHeight crash), with a house FIN-* warranty fallback when _ccpatio_warranty is empty (never on 3P-* / FIN-TJM-*); Hub copy rendered once through wpautop + wp_kses_post (no literal <p>). Server-side stale-copy filter on elementor/frontend/the_content + the_content (skips 3P-* / FIN-TJM-*) plus an ungated client sweep: "steel or aluminum" -> marine-grade powder-coated aluminum, non-Dekton 10-year -> 5-Year, 15-mile coastal sentences removed. Hub Optional Add-Ons live (CCPATIO_STOREFRONT_ADDONS_ENABLED true); throw-pillow subtitle only when a pillow row exists; no tray when every row is per_arm on an armless SKU; ADDON-DEKTON-SIDEARM requires a Dekton finish; only legacy WAPF / ACF add-ons that duplicate an active Hub row are hidden. Accent throw-pillow fabric recolors the 3D pillows at 2048px. Universal camera clamp (OrbitControls minDistance >= 1.12 x max half-extent). dektonRoots() scoped to form.cart / .wapf-wrapper. One-time option-guarded _w3d_* self-heal for #30777, #27660, #30852 (backup option first; _w3d_* keys only). FAB-* textures and chips on content-addressed Supabase paths (texture-2048-{sha8}.jpg / swatch-512-{sha8}.jpg); Cabana Classic tile 12".

v1.8.17 (airgap-a2-ux-polish): Hub-32 Swatch Guard fabric (FAB-*) textures now resolve to seamless Supabase product-images/finishes/{SKU}/texture-2048.jpg?v={sha8} URLs (label + wp_512 id + old/new hash8); CORS guard forces crossOrigin=anonymous for supabase.co texture loads (THREE TextureLoader/ImageLoader + img src + W3DViewer.applySwatchTexture wrap); per-SKU FAB_TILE_INCHES map.repeat (default 12; FAB-CAB-CLA 7.5; FAB-RUE-COS 5.75; FAB-PRE-FAW 12); AccessiBe mobile trigger pinned bottom 14px / left 8px with transform:none. DKT-* and PWD-* URLs unchanged.

v1.8.16 (airgap-a2-ux-polish): Fix live footer no-op — emit UX polish on same wp_footer/99 path as Hub32 swatch guard; dedupe x-ccpatio-hub-build meta; visibility-aware dual Elementor galleries (never hide Gallery B); #30812 scrollable thumbs; Headrest Fabric independence; View in 3D floating pill for PrimeView 1.1.9.

v1.8.15 (airgap-a2-ux-polish): Tier-1 desktop+mobile luxury UX — sticky left media, mobile 3D scroll-trap + orbit toggle, sibling-scoped 3D pill→WAPF scroll (Pillow/Fabric), non-destructive solid-swatch hover zoom suppress, textured zoom non-overlap, $0.00 totals guard with dynamic unselected labels, pill relabels (Tabletop/Molded Finish), #30812 duplicate stage collapse, Laylo/Two Shayz captions, apex→www upload URL normalizer. Preserves v1.8.14 Hub-32 Swatch Guard + v1.8.13 air-gap/A2/poison stripper.

v1.8.14 (airgap-a2-hub32-w3d): Deterministic Hub-32 Swatch Guard binds every .wapf-swatch--image to same-origin Hub 2048px textures (label + wp_512 id + hash token) via DOM-ready + MutationObserver + capture-phase pointer/click/change; keeps v1.8.13 poison metallic stripper for non-manifest Tenjam swatches; hard v2 air-gap + Option A2 unchanged.

v1.8.13 (airgap-a2-legacy-w3d): Hard storefront air-gap (CCPATIO_3D_V2_STOREFRONT_ENABLED=false) — ignore ?cc3d_preview=v2 and never enqueue ccpatio-viewer-3d / ccpatio-3d-bridge on www.ccpatio.com; Option A2 hides Optional Add-Ons tray; Legacy-W3D Swatch Guard strips poison metallic data-w3d-hires and re-applies light textures with neutral #ffffff multiply. Shipping quote + HPOS + canonical SKU guards unchanged. Phase C (Hub GLB v2) remains parked.

v1.8.12 (pbr3d-zero-trust): Owned @ccpatio/viewer-3d WordPress ES bundle + zero-CLS #ccpatio-3d-stage (ResizeObserver active gallery mount, hero_poster.webp T=0, Studio|Patio Sun + AR); fail-closed per-SKU engine routing (_ccpatio_3d_engine=hub_glb_v2 + ?cc3d_preview=v2|legacy) without deleting _w3d_model_url; Additional Throw Pillows / Additional Pillow Fabric tray with 72×72 weave preview + left-stage Added Pillows badge; Nitro exclude + absolute WASM URLs. Default pages remain legacy .obj until promoted.

v1.8.11 (zero-trust-sync-cart-pillow-mob3d-pr31): Hub-managed conditional Throw Pillow Fabric card (Match Cushion / Accent swatch grids from pillow_fabric_config sentinel in _ccpatio_addons_json); cart/checkout/order meta + ATC validation; PR #31 mobile View in 3D / Back to Photos gallery bridge (≤991px when .w3d-gallery-thumb is 0×0) + unified ccpatio:addon-change events; backward-compatible with v1.8.10 when enriched JSON is pushed before the ZIP upload.

v1.8.10 (ironwood-server-html-disabled): initial server-HTML disabled="disabled" + aria-disabled on Ironwood when Arms unchecked; woocommerce_add_cart_item_data strips ADDON-IRONWOOD-UPGRADE without FIN-ESY-MIS-ARMS; pairs with Hub WAPF object PUT + Headrest Fabric Cushion fallback (zero +3% surcharge).

v1.8.9 (mia-visual-hub-single-addon-ssot): verbatim Hub add-on .description under checkbox labels; Ironwood-on-Arms contingency (disable/dim + Select Arms hint + PHP cart guard); sitewide Elementor .elementor-element-31e9e4aa + WAPF coastal description suppression when coastal note disabled; Hub disclaimer/PDF/FAQ Product Details rendering; single-owner WAPF add-on prune + Headrest Fabric swatch inject on chaises.

v1.8.8 (zero-trust-sync-cart-pf25): price_floor_edit_guard — woocommerce_is_purchasable / woocommerce_variation_is_purchasable hard-block any simple product or variation whose 'edit'-context (stored, pre-filter) price is blank or under $25, inside the fail-closed commerce_guard. ADD-* accessories and the canary SKUs (CANARY-TEST-DO-NOT-BUILD, FIN-TST-CANARY-01) are exempt; variable/grouped parents are gated per variation. Mirrors the Hub PRICE_FLOOR_ANOMALY_HOLD.

v1.8.6 (zero-trust-sync-cart): fail-closed commerce_guard on Throwable; multi-pass calculate_totals (prio 1 unwind + 9999 apply with _ccpatio_hub_pre_price/_ccpatio_hub_addon_delta); HPOS+Blocks FeaturesUtil; ≤16s quote timeout (10s+5s) with zero-$0 error-rate guard; never silent-downgrade live ecommerce→showroom without allow_commerce_downgrade; WAPF (+$…) prune retention; unique word-boundary finish Pass-2; armless/ottoman/pillow per-arm PDP/Cart parity; Chaise Arms/Casters/Frame Upgrade checkbox-only single-qty clamp ($200 max for FIN-ESY-MIS-ARMS).

v1.8.5 (zero-trust simple ATC): Throwable-guard every storefront action/filter; stamp meta x-ccpatio-hub-build=1.8.5-zero-trust; never hide ecommerce ATC/WAPF shells; harden WC_Product_Simple storefront paths so Elementor never surfaces Unknown error.

v1.8.4 (simple + variable APF swatch unhide): conditional Dekton storefront JS never hides .wapf-wrapper / form.cart / Elementor ATC widgets when WAPF labels contain "Dekton Sidearm"; exclusive-addons path skips remove_all_actions when APF finishes are present; Hub Fabric * yields for local _wapf_fieldgroup and global wapf_product field groups on both simple and variable products.

v1.8.3 (WAPF Dekton validator & choice-label resolver): resolves $_POST['wapf'] Dekton selections via _wapf_fieldgroup choice label first (handles drifted APF slugs such as edora -> Aldem and niliu -> Edora), ignores empty/0 placeholders, passes product_id into ccpatio_hub_posted_base_dekton_sku, and never blocks Add to Cart when a product with WAPF Dekton fields posts a valid non-empty stone choice.

v1.8.2 (TJM fabric guard + E-Commerce fabric lock): FIN-TJM-*/3P-* never render Hub Fabric *; Pull & Sync prunes WAPF Sunbrella/Ultraleather swatches to Hub curated 16+4 (drops Shelter White); molded surface profiles suppress Fabric * ATC validation.

v1.8.1 (flea fly-through remediation): Hub draftPostIds twins are drafted and their SKUs released as DRAFT-DUP-<id>-<sku> BEFORE bind so the canonical post claims its SKU (WOOSAH-TWIN); overwrite_legacy_media only replaces the gallery with a non-empty Hub gallery and otherwise keeps the existing gallery minus the hero; required swatch validation ignores hidden inputs; showroom_inquiry PDPs never show "out of stock"; WAPF Options / Grand total re-sync after WAPF re-renders.

Build: airgap-a2-ux-polish (v1.8.24) — single-apply 3D texture guard + Hub JSON-LD bridge + llms.txt proxy + lead-time badge + strip-proof w3d-viewer token split + zoomImg suppress + storefront rescue (Elementor-safe accordions + stale-copy filter + Hub Optional Add-Ons live + accent pillow 3D + camera clamp + _w3d_* self-heal + content-addressed fabrics) + CORS guard + AccessiBe mobile pin + UX polish suite (footer-path fix + dual-gallery + View in 3D pill) + hard v2 air-gap + Legacy-W3D Hub-32 Swatch Guard + legacy .obj default + $25 'edit'-context purchasable floor + fail-closed commerce guard + multi-pass cart pricing + HPOS/Blocks FeaturesUtil + ≤16s quote timeout + Pull commerce-mode ringfence.

== Setup ==
1. Upload and activate this plugin (v1.8.24 / build airgap-a2-ux-polish) on your WooCommerce store.
2. Confirm Plugins list shows Version 1.8.24 (and CC Patio Build: airgap-a2-ux-polish in the plugin header). Confirm view-source meta name="x-ccpatio-hub-build" content="1.8.24-airgap-a2-ux-polish".
3. Activation auto-sets lbs/in/calc_taxes and attaches CC Patio Hub Freight to the US zone when possible.
4. Authenticated Hub downloads pre-bake Hub URL + shared secret (still editable under WP Admin → WooCommerce → CC Patio Hub Sync AND the shipping method instance settings).
5. Click "1-Click Auto-Configure Store Settings, Webhooks, Shipping Zone & TaxJar Flags".
6. Run WP Admin → WooCommerce → CC Patio Hub Sync → Pull & Sync ("Pull & Sync Certified Finishes + Products from CC Patio Hub").
7. Enable TaxJar Professional in WooCommerce. Ship-from = Phoenix factory (85043). Nexus = AZ Scottsdale + CA Solana Beach.
8. Do NOT connect QuickBooks Online inside TaxJar — Hub passes exact TaxJar totals into QBO.

== Staging config (exact) ==
* Hub URL: https://hub.ccpatio.com
* Staging store: https://ccpatiodev2.primeview.com
* Endpoint: POST {Hub URL}/api/shipping/quote
* Auth header: X-CCPatio-Shipping-Secret = Hub env WOO_SHIPPING_QUOTE_SECRET
* Request JSON: { currency, destination: { country, postcode (ZIP5), address_1?, residential }, items: [{ sku, quantity }] }
* Success response: { ok, quoteId, rates: [{ id, label, cost, taxable, rateSource }], palletSummary }
* 401 / network / empty rates → emergency_fallback ($395 Estimated LTL) + Will Call Factory Phoenix $0

== Notes ==
* Taxable LTL freight uses taxes => '' so TaxJar taxes (Subtotal + Shipping).
* $0 Will Call — Factory Phoenix (85043) uses taxes => false. Showroom Scottsdale / Solana Beach pickups are NOT offered (retired v1.6.0).
* Hub quote origin and TaxJar ship-from are Phoenix factory 85043.
* Responses cache 900s in WC session + transient keyed by ccp_ship_{md5}.
* If Hub is unreachable (or auth fails), emergency fallback ("Estimated LTL Freight — Enter ZIP for Live Rate", default $395.00) keeps checkout alive alongside $0 Phoenix Factory Will Call only.
* Empty shipping-method Hub URL / secret fall back to baked CCPATIO_HUB_BAKED_* constants from the authenticated Hub ZIP download.
* After Hub shipping policy, rate-label, or Track A buyer-option contract changes, regenerate and redeploy this ZIP from the Hub shipping console — Hub-config alone does not update the live storefront plugin.
* Catalog pull respects overwrite_legacy_media; big_image_size_threshold is disabled during Hub sideloads (2048×2048).
* Auto-Configure runs entirely inside WP Admin (firewall-proof when staging blocks inbound REST from Vercel).
* Shortcode [ccpatio_3d_viewer] embeds Hub photorealistic 360° PBR + AR viewer (/viewer/3d/{sku}); auto-injects on product pages with _ccpatio_glb_url.
`;

export function applyBakePlaceholders(php: string, bake?: HubShippingZipBakeOptions): string {
  const hub = (bake?.hubUrl ?? "https://hub.ccpatio.com").trim() || "https://hub.ccpatio.com";
  const secret = (bake?.sharedSecret ?? "").trim();
  const token = (bake?.pullToken ?? "").trim();
  const webhookSecret = (bake?.webhookSecret ?? "").trim();
  return php
    .replaceAll(BAKE_HUB_URL, hub.replace(/\\/g, "\\\\").replace(/'/g, "\\'"))
    .replaceAll(BAKE_SHARED_SECRET, secret.replace(/\\/g, "\\\\").replace(/'/g, "\\'"))
    .replaceAll(BAKE_PULL_TOKEN, token.replace(/\\/g, "\\\\").replace(/'/g, "\\'"))
    .replaceAll(BAKE_WEBHOOK_SECRET, webhookSecret.replace(/\\/g, "\\\\").replace(/'/g, "\\'"));
}

/** Baked PHP source for authenticated downloads (pre-zip). */
export function buildCcpatioHubShippingPhp(bake?: HubShippingZipBakeOptions): string {
  return applyBakePlaceholders(CCPATIO_HUB_SHIPPING_PHP, bake);
}

export function buildCcpatioHubShippingZip(bake?: HubShippingZipBakeOptions): Buffer {
  const php = Buffer.from(buildCcpatioHubShippingPhp(bake), "utf8");
  const readme = Buffer.from(CCPATIO_HUB_SHIPPING_README, "utf8");
  const viewerJs = loadShippingAsset("ccpatio-viewer-3d.v1.8.12.js");
  const bridgeJs = loadShippingAsset("ccpatio-3d-bridge.v1.8.12.js");
  const basisJs = loadShippingAsset("basis/basis_transcoder.js");
  const basisWasm = loadShippingAsset("basis/basis_transcoder.wasm");
  return buildLocalAndCentral([
    { name: PHP_PATH, data: php },
    { name: README_PATH, data: readme },
    { name: VIEWER_JS_PATH, data: viewerJs },
    { name: BRIDGE_JS_PATH, data: bridgeJs },
    { name: BASIS_JS_PATH, data: basisJs },
    { name: BASIS_WASM_PATH, data: basisWasm },
  ]);
}

export function hubShippingZipFilename(): string {
  return "ccpatio-hub-shipping.zip";
}

export function hubShippingZipContainsPhp(zip: Buffer): boolean {
  const hay = zip.toString("binary");
  return (
    zip[0] === 0x50 &&
    zip[1] === 0x4b &&
    zip[2] === 0x03 &&
    zip[3] === 0x04 &&
    hay.includes(PHP_PATH)
  );
}

/** True when the generated PHP includes both shipping method + Hub Sync admin pull. */
export function hubShippingPhpHasCatalogSyncBridge(php = CCPATIO_HUB_SHIPPING_PHP): boolean {
  return (
    php.includes("class WC_CCPatio_Hub_Shipping_Method") &&
    php.includes("ccpatio_hub_sync_render_page") &&
    php.includes("Pull & Sync Certified Finishes + Products from CC Patio Hub") &&
    php.includes("/api/ecommerce/woo-pull-feed")
  );
}

/** Strike M1 v1.5.1 armor: chunked phases, ob_start, trash-SKU resolve, resilient JS parser. */
export function hubShippingPhpHasV151PullSyncArmor(
  php = CCPATIO_HUB_SHIPPING_PHP,
): boolean {
  return hubShippingPhpHasV152VariationFirstArmor(php);
}

/** Hotfix v1.5.2+: variation-first before Simple + duplicate Simple cleanup. */
export function hubShippingPhpHasV152VariationFirstArmor(
  php = CCPATIO_HUB_SHIPPING_PHP,
): boolean {
  return hubShippingPhpHasV153NeverParentVariationsArmor(php);
}

/** Hotfix v1.5.5 armor retained; Will Call Phoenix-only + build stamp required on every regen. */
export function hubShippingPhpHasV153NeverParentVariationsArmor(
  php = CCPATIO_HUB_SHIPPING_PHP,
): boolean {
  return (
    hubShippingPhpHasCatalogSyncBridge(php) &&
    php.includes(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`) &&
    php.includes("CCPATIO_HUB_SHIPPING_VERSION") &&
    php.includes("CCPATIO_HUB_SHIPPING_BUILD") &&
    php.includes(HUB_SHIPPING_PLUGIN_BUILD) &&
    php.includes("resolve_hub_url") &&
    php.includes("resolve_shared_secret") &&
    php.includes("overallWidthIn") &&
    php.includes("overallDepthIn") &&
    php.includes("overallHeightIn") &&
    php.includes("ob_start()") &&
    php.includes("ccpatio_hub_resolve_product_id_by_sku") &&
    php.includes("ccpatio_hub_resolve_product_id_by_sku_candidates") &&
    php.includes("ccpatio_hub_catalog_sku_lookup_candidates") &&
    php.includes("ccpatio_hub_strip_parent_shell_suffix") &&
    php.includes("ccpatio_hub_adopt_variable_parent_for_children") &&
    php.includes("ccpatio_hub_find_variation_owned_by_variable") &&
    php.includes("ccpatio_hub_find_variable_parent_by_title") &&
    php.includes("ccpatio_hub_cleanup_duplicate_simple_products") &&
    php.includes("ccpatio_hub_cleanup_orphan_parent_variations") &&
    php.includes("orphan_parent_variations_cleaned") &&
    php.includes("sku_match_log") &&
    php.includes("preg_match( '/-PARENT$/i'") &&
    php.includes("__dup_simple_") &&
    php.includes("product_variation") &&
    php.includes("WC_Product_Simple") &&
    php.includes("'finishes'") &&
    php.includes("'products'") &&
    php.includes("item_warnings") &&
    php.includes("dup_simple_cleaned") &&
    php.includes("parseAjaxJson") &&
    php.includes("res.text()") &&
    php.includes("Retry Batch") &&
    php.includes("set_gallery_image_ids") &&
    php.includes("wp-admin/includes/file.php")
  );
}

/** Emergency fallback offers Phoenix Factory Will Call only (no showroom pickups). */
export function hubShippingPhpHasWillCallPhoenixOnlyEmergency(
  php = CCPATIO_HUB_SHIPPING_PHP,
): boolean {
  const emergencyIdx = php.indexOf("function add_emergency_checkout_rates");
  if (emergencyIdx < 0) return false;
  const calculateIdx = php.indexOf("function calculate_shipping", emergencyIdx);
  const emergencyBlock =
    calculateIdx > emergencyIdx
      ? php.slice(emergencyIdx, calculateIdx)
      : php.slice(emergencyIdx, emergencyIdx + 3500);
  return (
    hubShippingPhpHasV153NeverParentVariationsArmor(php) &&
    emergencyBlock.includes("ccpatio_willcall_factory_phoenix") &&
    emergencyBlock.includes("Will Call — Factory Phoenix, Arizona (85043)") &&
    !emergencyBlock.includes("ccpatio_pickup_scottsdale") &&
    !emergencyBlock.includes("ccpatio_pickup_solana") &&
    !emergencyBlock.includes("Showroom Pickup — Scottsdale") &&
    !emergencyBlock.includes("Showroom Pickup — Solana Beach")
  );
}

/** True when PHP enforces `_ccpatio_addons_exclusive` vs legacy ACF/APF add-on UI. */
export function hubShippingPhpHasAddonsExclusiveGuard(
  php = CCPATIO_HUB_SHIPPING_PHP,
): boolean {
  return (
    php.includes("function ccpatio_hub_product_addons_exclusive") &&
    php.includes("function ccpatio_hub_suppress_legacy_addons_when_exclusive") &&
    php.includes("function ccpatio_hub_strip_legacy_cart_addons_when_exclusive") &&
    php.includes("function ccpatio_hub_hide_legacy_top_addon_fields_css") &&
    php.includes("_ccpatio_addons_exclusive") &&
    php.includes("woocommerce_product_addons_get_product_addons") &&
    php.includes("woocommerce_product_addons_show_addons") &&
    // Upfront price always visible next to unchecked Hub add-on labels.
    php.includes("(+$") &&
    php.includes("esc_html( $price_fmt )")
  );
}

/** Phase A3: conditional Dekton ATC + Hub 32 palette sanitization in plugin PHP. */
export function hubShippingPhpHasConditionalDektonGuard(
  php = CCPATIO_HUB_SHIPPING_PHP,
): boolean {
  return (
    php.includes("function ccpatio_hub_surface_profile_requires_dekton") &&
    php.includes("function ccpatio_hub_sanitize_dekton_swatches_json") &&
    php.includes("function ccpatio_hub_validate_conditional_dekton") &&
    php.includes("function ccpatio_hub_conditional_dekton_storefront_ui") &&
    php.includes("function ccpatio_hub32_dekton_roster") &&
    php.includes("_ccpatio_dekton_required") &&
    php.includes("FIN-ESY-MIS-FLYTBL-15X30") &&
    php.includes("'DKT-ALDEM'") &&
    php.includes("'Entzo'") &&
    !php.includes("'Adami'") &&
    !php.includes("'Cirrus'") &&
    !php.includes("'Bromo'") &&
    !php.includes("'Sirocco'") &&
    !php.includes("'Olimpo'")
  );
}

/** Phase A4: interactive fabric color UI + Bone/Bronze powder + coastal note. */
export function hubShippingPhpHasInteractiveFabricGuard(
  php = CCPATIO_HUB_SHIPPING_PHP,
): boolean {
  return (
    php.includes("function ccpatio_hub_interactive_fabric_storefront_ui") &&
    php.includes("function ccpatio_hub_validate_interactive_fabric") &&
    php.includes("function ccpatio_hub_sanitize_powder_swatches_json") &&
    php.includes("function ccpatio_hub_coastal_frame_note_ui") &&
    php.includes("function ccpatio_hub_add_cart_item_fabric") &&
    php.includes("ccpatio_fabric_sku") &&
    php.includes("_ccpatio_fabric_sku") &&
    php.includes("_ccpatio_coastal_frame_note") &&
    php.includes("PWD-OIL-RUB-BRONZE") &&
    php.includes("PWD-BONE") &&
    php.includes("'bone powder coat'") &&
    !php.includes("'bronze'        => 'PWD-BRONZE'")
  );
}

/** v1.8.2: suppress Hub Fabric * on FIN-TJM- / 3P- SKUs + prune WAPF to Hub curated 16+4. */
export function hubShippingPhpHasTjmFabricAndEcommerceLockGuard(
  php = CCPATIO_HUB_SHIPPING_PHP,
): boolean {
  return (
    php.includes("function ccpatio_hub_is_molded_third_party_sku") &&
    php.includes("function ccpatio_hub_should_suppress_hub_fabric_ui") &&
    php.includes("function ccpatio_hub_prune_wapf_fabrics_to_hub_roster") &&
    php.includes("function ccpatio_hub_ecommerce_fabric_allowlist") &&
    php.includes("FIN-TJM-") &&
    php.includes("'shelter linen'") &&
    php.includes("'kindle silk'") &&
    !php.includes("'shelter white'") &&
    php.includes(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`)
  );
}

/** True when zip PHP includes Auto-Configure + APF guard + 2048px sideload protection. */
export function hubShippingPhpHasAutoProvisionAndApfGuard(
  php = applyBakePlaceholders(CCPATIO_HUB_SHIPPING_PHP),
): boolean {
  return (
    hubShippingPhpHasCatalogSyncBridge(php) &&
    php.includes("1-Click Auto-Configure Store Settings, Webhooks, Shipping Zone & TaxJar Flags") &&
    php.includes("ccpatio_hub_auto_configure_ajax") &&
    php.includes("ccpatio_hub_stamp_finish_skus") &&
    php.includes("_ccpatio_cushion_sku") &&
    php.includes("_ccpatio_frame_sku") &&
    php.includes("_ccpatio_tabletop_sku") &&
    php.includes("big_image_size_threshold") &&
    php.includes("register_activation_hook") &&
    php.includes("ccpatio_hub_finish_map")
  );
}

/**
 * Phase A5: generated plugin PHP carries every Track A1–A4 storefront contract
 * (under-title guidance, singleton prune, exclusive add-ons, conditional Dekton, interactive fabric).
 */
export function hubShippingPhpHasTrackABuyerOptionsContracts(
  php = CCPATIO_HUB_SHIPPING_PHP,
): boolean {
  return (
    php.includes(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`) &&
    php.includes(HUB_SHIPPING_PLUGIN_BUILD) &&
    // Under-title Mia guidance (hub-woo-smart-guidance-subtitle-sync)
    php.includes("price__changing-text") &&
    php.includes("ccpatio_hub_subheader_price_line_script") &&
    // A1 — singleton axis prune on pull
    php.includes("Actively clear taxonomy term bindings for suppressed singleton axes") &&
    php.includes("Always set variation attributes (even empty) so singleton") &&
    // A2 — exclusive upfront-priced Hub add-ons
    hubShippingPhpHasAddonsExclusiveGuard(php) &&
    // A3 — conditional Dekton + Hub 32 palette
    hubShippingPhpHasConditionalDektonGuard(php) &&
    // A4 — interactive fabric color + Bone/Bronze powder + coastal note
    hubShippingPhpHasInteractiveFabricGuard(php) &&
    // v1.8.2 — molded TJM/3P Fabric * suppress + WAPF Hub fabric lock
    hubShippingPhpHasTjmFabricAndEcommerceLockGuard(php) &&
    // Shipping policy retained
    hubShippingPhpHasWillCallPhoenixOnlyEmergency(php)
  );
}

/**
 * v1.7.2 post-audit checkout, tax & UX safeguards:
 *  - Phoenix Will Call (85043) origin-tax override
 *  - Duplicate Hub Fabric * auto-yield when `_wapf_fieldgroup` already has fabric fields
 *  - Will Call $0.00 + 2628 E Adams St, Phoenix, AZ 85043 checkout label
 *  - Toggleable custom-order terms checkbox (default ON '1' since v1.8.0 / F32)
 *  - Scoped `.wapf-swatch img { object-fit: cover; width: 100%; height: 100%; }` CSS fallback
 */
export function hubShippingPhpHasV172CheckoutAndUxSafeguards(
  php = CCPATIO_HUB_SHIPPING_PHP,
): boolean {
  return (
    php.includes(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`) &&
    php.includes("woocommerce_customer_taxable_address") &&
    php.includes("ccpatio_hub_willcall_origin_taxable_address") &&
    php.includes("array( 'US', 'AZ', '85043', 'Phoenix' )") &&
    php.includes("function ccpatio_hub_product_has_wapf_fabric_fields") &&
    php.includes("ccpatio_force_hub_fabric_ui") &&
    php.includes("woocommerce_cart_shipping_method_full_label") &&
    php.includes("2628 E Adams St, Phoenix, AZ 85043") &&
    php.includes("'enable_custom_order_terms' => '1'") &&
    php.includes("woocommerce_review_order_before_submit") &&
    php.includes("woocommerce_checkout_process") &&
    php.includes(".wapf-swatch img { object-fit: cover; width: 100%; height: 100%; }")
  );
}

/**
 * v1.7.3 (#5) Dynamic Selected-Size Subheader contract:
 *  - Admin setting `enable_dynamic_size_subheader` defaulted ON ('1')
 *  - Idempotent `.ccpatio-selected-size-subheader` host with `aria-live="polite"`
 *  - Standard Woo `woocommerce_single_product_summary` priority 6 + Elementor H1 fallback
 *  - `found_variation` + `reset_data` + `select[name^="attribute_"]` change handler
 */
export function hubShippingPhpHasV173DynamicSizeSubheader(
  php = CCPATIO_HUB_SHIPPING_PHP,
): boolean {
  return (
    php.includes(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`) &&
    php.includes("'enable_dynamic_size_subheader' => '1'") &&
    php.includes("ccpatio-selected-size-subheader") &&
    php.includes("aria-live") &&
    php.includes("data-ccpatio-subheader-host") &&
    php.includes(".elementor-widget-woocommerce-product-title h1") &&
    php.includes("ccpatio_hub_dynamic_size_subheader_script") &&
    php.includes("found_variation") &&
    php.includes("reset_data") &&
    php.includes('select[name^=\\"attribute_\\"]') &&
    hubShippingPhpHasV172CheckoutAndUxSafeguards(php)
  );
}

/**
 * v1.7.4+ (NEW P1-1) Elementor <details><summary> Materials/Warranty bridge + Rank Math REST persistence contract.
 */
export function hubShippingPhpHasV174ElementorAndRankMathBridge(
  php = CCPATIO_HUB_SHIPPING_PHP,
): boolean {
  return (
    php.includes(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`) &&
    php.includes(`define( 'CCPATIO_HUB_SHIPPING_VERSION', '${HUB_SHIPPING_PLUGIN_VERSION}' )`) &&
    php.includes("woocommerce_rest_insert_product_object") &&
    php.includes("ccpatio_hub_sync_rank_math_meta_on_rest_insert") &&
    php.includes("update_post_meta( $product_id, 'rank_math_title'") &&
    php.includes("update_post_meta( $product_id, 'rank_math_description'") &&
    php.includes("ccpatio_hub_elementor_details_materials_warranty_bridge") &&
    php.includes("ccpatio-hub-materials-warranty-accordion") &&
    php.includes("woocommerce_after_single_product_summary") &&
    php.includes("ccpatio_hub_register_materials_warranty_tab") &&
    hubShippingPhpHasV173DynamicSizeSubheader(php)
  );
}

/**
 * v1.7.8 inherits v1.7.5 Pull-Sync WAF fallback meta parity (Care/Warranty/Rank Math/Yoast)
 * + Elementor <details> clean legacy Care replacement & cloned +/- title-icon summary.
 */
export function hubShippingPhpHasV175PullSyncAndElementorPolish(
  php = CCPATIO_HUB_SHIPPING_PHP,
): boolean {
  return (
    php.includes(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`) &&
    php.includes(`define( 'CCPATIO_HUB_SHIPPING_VERSION', '${HUB_SHIPPING_PLUGIN_VERSION}' )`) &&
    php.includes("update_meta_data( '_ccpatio_materials_care'") &&
    php.includes("update_meta_data( '_ccpatio_warranty'") &&
    php.includes("update_meta_data( '_ccpatio_seo_title'") &&
    php.includes("update_meta_data( '_ccpatio_seo_description'") &&
    php.includes("update_meta_data( 'rank_math_title'") &&
    php.includes("update_meta_data( 'rank_math_description'") &&
    php.includes("update_meta_data( '_yoast_wpseo_title'") &&
    php.includes("update_meta_data( '_yoast_wpseo_metadesc'") &&
    // v1.8.18: Care is never hidden (no data-ccpatio-replaced-care); Warranty clones a full <details>.
    !php.includes("data-ccpatio-replaced-care") &&
    php.includes("data-ccpatio-hub-care-native") &&
    php.includes("templateDetails.cloneNode(true)") &&
    php.includes("e-n-accordion-item-title-icon") &&
    hubShippingPhpHasV174ElementorAndRankMathBridge(php)
  );
}

/**
 * v1.7.6+ (current v1.8.1): PHP escape hardening, paginated Pull & Sync (limit=6, timeout=90),
 * Hub 502/503/504 exponential retry, Media Library reuse via _ccpatio_source_url,
 * and zero control-byte emission.
 */
export function hubShippingPhpHasV176EscapeAndPaginatedPull(
  php = CCPATIO_HUB_SHIPPING_PHP,
): boolean {
  const controlByteRe = /[\x00-\x08\x0B\x0C\x0E-\x1F]/;
  return (
    hubShippingPhpHasV175PullSyncAndElementorPolish(php) &&
    php.includes(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`) &&
    php.includes(`define( 'CCPATIO_HUB_SHIPPING_VERSION', '${HUB_SHIPPING_PLUGIN_VERSION}' )`) &&
    php.includes(`echo '<script id="ccpatio-hub-subheader-price-line">' . "\\n";`) &&
    php.includes(`preg_match( '/\\b\\s*at\\s*$/i', $text )`) &&
    php.includes("'timeout' => 90") &&
    php.includes("var limit = 6;") &&
    php.includes(`paginated v${HUB_SHIPPING_PLUGIN_VERSION}`) &&
    php.includes("RETRY_DELAYS_MS = [2000, 4000, 8000]") &&
    php.includes("isRetryablePullFailure") &&
    php.includes("$hub_retry_delays = array( 2, 4, 8 )") &&
    php.includes("ccpatio_hub_find_attachment_by_source_url") &&
    php.includes("ccpatio_hub_sideload_or_reuse_image") &&
    php.includes("_ccpatio_source_url") &&
    php.includes("Synced ") &&
    php.includes(" / ") &&
    php.includes(" families...") &&
    !/wp_set_object_terms\s*\([^;]*product_cat/.test(php) &&
    !controlByteRe.test(php)
  );
}

/**
 * v1.8.0: two-mode commerce (ecommerce vs showroom_inquiry), in-place empty-SKU bind,
 * surgical draft pass, F04 quote resilience, F10 WAPF totals, F08/F09 accordion sanitizer,
 * F16 Dekton script parse fix, F32 custom-order terms ON, F34 required swatch validation.
 */
export function hubShippingPhpHasV180TwoModeCommerce(php = CCPATIO_HUB_SHIPPING_PHP): boolean {
  return (
    hubShippingPhpHasV176EscapeAndPaginatedPull(php) &&
    php.includes("_ccpatio_commerce_mode") &&
    php.includes("showroom_inquiry") &&
    (php.includes("add_filter( 'woocommerce_is_purchasable', 'ccpatio_hub_showroom_is_purchasable'") ||
      php.includes("ccpatio_hub_try_filter( 'ccpatio_hub_showroom_is_purchasable'") ||
      php.includes("ccpatio_hub_try_filter_closed( 'ccpatio_hub_showroom_is_purchasable'") ||
      php.includes("ccpatio_hub_try_filter_commerce_guard( 'ccpatio_hub_showroom_is_purchasable'")) &&
    (php.includes("add_filter( 'woocommerce_variation_is_purchasable', 'ccpatio_hub_showroom_is_purchasable'") ||
      php.includes("ccpatio_hub_try_filter( 'ccpatio_hub_showroom_is_purchasable'") ||
      php.includes("ccpatio_hub_try_filter_closed( 'ccpatio_hub_showroom_is_purchasable'") ||
      php.includes("ccpatio_hub_try_filter_commerce_guard( 'ccpatio_hub_showroom_is_purchasable'")) &&
    (php.includes("add_filter( 'woocommerce_get_price_html', 'ccpatio_hub_showroom_price_html'") ||
      php.includes("ccpatio_hub_try_filter( 'ccpatio_hub_showroom_price_html'")) &&
    php.includes("Custom Built to Order") &&
    php.includes("Request a Quote / Design Consultation") &&
    php.includes("home_url( '/contact-us/' )") &&
    php.includes("ccpatio_hub_resolve_in_place_bind_target") &&
    php.includes("$family['targetWooPostId']") &&
    php.includes("$family['legacySlugMatch']") &&
    php.includes("ccpatio_hub_surgical_draft_pass") &&
    php.includes("$json['draftPostIds']") &&
    php.includes("$json['draftSkus']") &&
    php.includes("ccpatio_allow_canary_publish") &&
    php.includes("FIN-TST-CANARY-01") &&
    // v1.8.6 (P0-6): default quote timeout is 10s (was 25s); 5s retry on 502/503/504.
    (php.includes("'default' => '10'") || php.includes("'default' => '25'")) &&
    (php.includes("get_option( 'timeout_sec', 10 )") || php.includes("get_option( 'timeout_sec', 25 )")) &&
    (php.includes("'timeout' => 5") || php.includes("usleep( (int) ( 1.5 * 1000000 ) )")) &&
    php.includes("Standard LTL Freight (Estimated)") &&
    php.includes("_ccpatio_fallback_reason") &&
    php.includes("'enable_custom_order_terms' => '1'") &&
    php.includes("marine-grade powder-coated aluminum") &&
    php.includes("ccpatio-required-swatch-msg") &&
    php.includes(".wapf-grand-total") &&
    !php.includes("});}}function sync")
  );
}

/** Slice a top-level PHP function from its declaration through its column-0 closing brace. */
function phpTopLevelFunction(php: string, name: string): string {
  const start = php.indexOf(`\nfunction ${name}(`);
  if (start < 0) return "";
  const end = php.indexOf("\n}", start + 1);
  return php.slice(start, end > start ? end + 2 : undefined);
}

/**
 * v1.8.1 flea fly-through remediation: DRAFT-DUP- SKU release before bind (WOOSAH-TWIN),
 * non-empty gallery guard on overwrite (OVERWRITE-GALLERY), F34 ignores hidden inputs (F34-HIDDEN),
 * showroom_inquiry never renders out-of-stock (SHOW-OOS), WAPF totals MutationObserver (F10-RACE).
 */
export function hubShippingPhpHasV181FleaRemediation(php = CCPATIO_HUB_SHIPPING_PHP): boolean {
  const safeSetSku = phpTopLevelFunction(php, "ccpatio_hub_safe_set_sku");
  const twin = phpTopLevelFunction(php, "ccpatio_hub_draft_and_prefix_twin");
  const pull = phpTopLevelFunction(php, "ccpatio_hub_pull_sync_ajax");
  const validator = phpTopLevelFunction(php, "ccpatio_hub_required_swatch_validator_script");
  const isFilledStart = validator.indexOf("function isFilled(");
  const isFilled =
    isFilledStart >= 0 ? validator.slice(isFilledStart, validator.indexOf("function missingGroups(", isFilledStart)) : "";
  const hideCss = phpTopLevelFunction(php, "ccpatio_hub_showroom_hide_atc_css");
  const footer = phpTopLevelFunction(php, "ccpatio_hub_showroom_footer_script");
  const flags = phpTopLevelFunction(php, "ccpatio_hub_apply_commerce_mode_flags");
  const addons = phpTopLevelFunction(php, "ccpatio_hub_render_storefront_addons");
  const preBindIdx = pull.indexOf("ccpatio_hub_draft_release_twins_before_bind( $json, $families, $item_warnings )");
  const familyLoopIdx = pull.indexOf("foreach ( $families as $family )");
  return (
    hubShippingPhpHasV180TwoModeCommerce(php) &&
    // WOOSAH-TWIN
    safeSetSku.includes("ccpatio_hub_release_sku_for_claim(") &&
    php.includes("function ccpatio_hub_release_sku_for_claim( $sku, $keep_id, &$warnings )") &&
    twin.includes("'DRAFT-DUP-' . $pid . '-' . $old_sku") &&
    twin.includes("get_children()") &&
    !twin.includes("update_post_meta(") &&
    preBindIdx > 0 &&
    preBindIdx < familyLoopIdx &&
    // OVERWRITE-GALLERY
    php.includes("ALWAYS overwrite gallery") &&
    /if \( \$overwrite \) \{[\s\S]{0,200}?if \( ! empty\( \$gallery_ids \) \) \{/.test(pull) &&
    pull.includes("(int) $existing_gid !== $strip_hero_id") &&
    // F34-HIDDEN
    isFilled.length > 0 &&
    !isFilled.includes("input[type=hidden]") &&
    isFilled.includes('t==="hidden"') &&
    isFilled.includes(".wapf-checked") &&
    validator.includes('btn.form||btn.closest("form")||document.querySelector("form.cart")') &&
    validator.includes("GROUP_RE=/frame|fabric|pillow|cushion/i") &&
    validator.includes("e.preventDefault()") &&
    !validator.includes("alert(") &&
    // SHOW-OOS
    (php.includes("add_filter( 'woocommerce_product_is_in_stock', 'ccpatio_hub_showroom_force_in_stock'") ||
      php.includes("ccpatio_hub_try_filter( 'ccpatio_hub_showroom_force_in_stock'")) &&
    (php.includes("add_filter( 'woocommerce_get_availability', 'ccpatio_hub_showroom_availability'") ||
      php.includes("ccpatio_hub_try_filter( 'ccpatio_hub_showroom_availability'")) &&
    hideCss.includes(".single_add_to_cart_button") &&
    hideCss.includes(".stock.out-of-stock") &&
    hideCss.includes("p.out-of-stock") &&
    hideCss.includes(".woocommerce-variation-availability .out-of-stock") &&
    footer.includes("/currently out of stock and unavailable/i") &&
    !flags.includes("outofstock") &&
    !flags.includes("set_status(") &&
    // F10-RACE
    addons.includes("new MutationObserver(") &&
    addons.includes(".wapf-product-totals") &&
    addons.includes("mo.disconnect()") &&
    addons.includes("setTimeout(upd,120);setTimeout(upd,400);") &&
    // DAI-COLLIDE dedicated parent
    pull.includes("$force_dedicated = ! empty( $family['forceDedicatedParent'] )") &&
    pull.includes("! $force_dedicated && ! $adopted_id")
  );
}

/**
 * v1.8.3: APF $_POST['wapf'] Dekton field detection, _wapf_fieldgroup choice-label resolver
 * (slug -> human label before Hub32 SKU lookup), and non-blocking resilience for newly added APF stones.
 */
export function hubShippingPhpHasV183WapfDektonResolver(
  php = CCPATIO_HUB_SHIPPING_PHP,
): boolean {
  const validate = phpTopLevelFunction(php, "ccpatio_hub_validate_conditional_dekton");
  const posted = phpTopLevelFunction(php, "ccpatio_hub_posted_base_dekton_sku");
  const resolveChoice = phpTopLevelFunction(
    php,
    "ccpatio_hub_resolve_posted_wapf_dekton_choice",
  );
  return (
    hubShippingPhpHasV181FleaRemediation(php) &&
    php.includes(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`) &&
    php.includes("function ccpatio_hub_product_has_wapf_dekton_fields( $product_id )") &&
    php.includes("function ccpatio_hub_resolve_posted_wapf_dekton_choice( $product_id = 0 )") &&
    php.includes("function ccpatio_hub_posted_base_dekton_sku( $product_id = 0 )") &&
    php.includes("function ccpatio_hub_resolve_hub32_dekton_sku( $raw_sku, $raw_name = '' )") &&
    validate.includes("ccpatio_hub_posted_base_dekton_sku( $product_id )") &&
    validate.includes("ccpatio_hub_product_has_wapf_dekton_fields( $product_id )") &&
    validate.includes("ccpatio_hub_resolve_posted_wapf_dekton_choice( $product_id )") &&
    posted.includes("ccpatio_hub_resolve_posted_wapf_dekton_choice( $product_id )") &&
    posted.includes("ccpatio_hub_resolve_hub32_dekton_sku( $choice_label )") &&
    resolveChoice.includes("$_POST['wapf']") &&
    resolveChoice.includes("$_POST['product_id']") &&
    resolveChoice.includes("$_POST['add-to-cart']") &&
    resolveChoice.includes("'field_' . $fid")
  );
}

/**
 * v1.8.4: never hide .wapf-wrapper / Elementor ATC when conditional Dekton runs;
 * exclusive path skips remove_all_actions when APF finishes exist; Hub Fabric yields
 * for local + global APF on simple and variable products.
 */

/**
 * v1.8.5: zero-trust simple ATC — Throwable guards, build meta stamp, ecommerce ATC shell CSS.
 * v1.8.6 keeps these markers while bumping version/build + fail-closed commerce gates.
 */
export function hubShippingPhpHasV185ZeroTrustSimpleAtc(
  php = CCPATIO_HUB_SHIPPING_PHP,
): boolean {
  const dektonLabel = phpTopLevelFunction(php, "ccpatio_hub_is_wapf_dekton_field_label");
  const ztMeta = phpTopLevelFunction(php, "ccpatio_hub_zero_trust_build_meta");
  return (
    hubShippingPhpHasV184SimpleSwatchApfYield(php) &&
    php.includes(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`) &&
    php.includes(
      `define( 'CCPATIO_HUB_SHIPPING_VERSION', '${HUB_SHIPPING_PLUGIN_VERSION}' )`,
    ) &&
    (php.includes("zero-trust-simple-atc") || php.includes("zero-trust")) &&
    php.includes("function ccpatio_hub_try_action") &&
    php.includes("function ccpatio_hub_try_filter") &&
    /meta name="x-ccpatio-hub-build" content="1\.8\.(?:[5-9]|[1-9][0-9])-(?:(?:pbr3d-)?zero-trust|airgap-a2-legacy-w3d|airgap-a2-hub32-w3d|airgap-a2-ux-polish)"/.test(php) &&
    php.includes("ccpatio-hub-zero-trust-atc") &&
    php.includes("elementor-widget-woocommerce-product-add-to-cart") &&
    php.includes("wp-block-woocommerce-add-to-cart-form") &&
    ztMeta.includes(".wapf-wrapper") &&
    ztMeta.includes(".single_add_to_cart_button") &&
    dektonLabel.includes("dekton\\s*side\\s*arm") &&
    (php.includes("ccpatio_hub_try_filter( 'ccpatio_hub_showroom_is_purchasable'") ||
      php.includes("ccpatio_hub_try_filter_closed( 'ccpatio_hub_showroom_is_purchasable'") ||
      php.includes("ccpatio_hub_try_filter_commerce_guard( 'ccpatio_hub_showroom_is_purchasable'")) &&
    php.includes("ccpatio_hub_try_action( 'ccpatio_hub_conditional_dekton_storefront_ui'") &&
    php.includes("$is_simple") &&
    php.includes("! $is_simple && ! $has_wapf_finishes")
  );
}

/**
 * v1.8.6: fail-closed showroom gates, Store API cart parity, Pull commerce-mode ringfence,
 * WAPF (+$…) retention, exact finish stamp, armless per-arm parity.
 */
export function hubShippingPhpHasV186ZeroTrust(
  php = CCPATIO_HUB_SHIPPING_PHP,
): boolean {
  const arm = phpTopLevelFunction(php, "ccpatio_hub_arm_count_for_addon");
  const flags = phpTopLevelFunction(php, "ccpatio_hub_apply_commerce_mode_flags");
  const prune = phpTopLevelFunction(php, "ccpatio_hub_prune_wapf_fabrics_to_hub_roster");
  const normalize = phpTopLevelFunction(php, "ccpatio_hub_normalize_fabric_choice_label");
  const finish = phpTopLevelFunction(php, "ccpatio_hub_resolve_finish_sku");
  const pricing = phpTopLevelFunction(php, "ccpatio_hub_apply_addons_cart_pricing");
  const unwind = phpTopLevelFunction(php, "ccpatio_hub_unwind_hub_addon_delta");
  return (
    hubShippingPhpHasV185ZeroTrustSimpleAtc(php) &&
    /Version: 1\.8\.(?:[6-9]|[1-9][0-9])\b/.test(php) &&
    (php.includes("zero-trust-sync-cart") || php.includes("pbr3d-zero-trust") || php.includes("airgap-a2-legacy-w3d") || php.includes("airgap-a2-hub32-w3d") || php.includes("airgap-a2-ux-polish")) &&
    php.includes("function ccpatio_hub_try_filter_commerce_guard") &&
    php.includes("ccpatio_hub_try_filter_commerce_guard( 'ccpatio_hub_showroom_is_purchasable'") &&
    php.includes("ccpatio_hub_try_filter_commerce_guard( 'ccpatio_hub_showroom_block_add_to_cart'") &&
    php.includes("FeaturesUtil::declare_compatibility") &&
    php.includes("custom_order_tables") &&
    php.includes("cart_checkout_blocks") &&
    php.includes("store_api_compat") &&
    php.includes("_ccpatio_hub_pre_price") &&
    php.includes("_ccpatio_hub_addon_delta") &&
    php.includes("allow_commerce_downgrade") &&
    php.includes("function ccpatio_hub_write_commerce_mode_meta") &&
    php.includes("get_option( 'timeout_sec', 10 )") &&
    php.includes("'timeout' => 5") &&
    php.includes("allowZeroRate") &&
    flags.includes("$allow_commerce_downgrade") &&
    arm.includes("-OTT") &&
    arm.includes("19X23") &&
    // (+$12.00) strip lives in normalize; prune refuses zero-choice wipe.
    (normalize.includes("\\$[0-9,.]") || php.includes("\\$[0-9,.]")) &&
    prune.includes("never prune a required WAPF field down to 0") &&
    (finish.includes("Pass 2:") || php.includes("Pass 2: word-boundary")) &&
    (finish.includes("1 === count( $matches )") || php.includes("1 === count( $matches )")) &&
    unwind.includes("_ccpatio_hub_addon_delta") &&
    pricing.includes("_ccpatio_hub_pre_price") &&
    /meta name="x-ccpatio-hub-build" content="1\.8\.(?:[6-9]|[1-9][0-9])-(?:(?:pbr3d-)?zero-trust|airgap-a2-legacy-w3d|airgap-a2-hub32-w3d|airgap-a2-ux-polish)"/.test(php) &&
    php.includes("data-arm-count") &&
    php.includes('mode==="per_arm"?arms:') &&
    php.includes("function ccpatio_hub_addon_is_single_qty") &&
    php.includes("FIN-ESY-MIS-ARMS") &&
    php.includes('data-single-qty="') &&
    php.includes("ccpatio_hub_addon_is_single_qty( $sku, $row )") &&
    // Look-Ahead 1.4 + 2 (pre-upload intercept): Concierge hold CTA + optional options[] choice.
    php.includes("function ccpatio_hub_set_ship_hold") &&
    php.includes("function ccpatio_hub_no_shipping_available_html") &&
    php.includes("ccpatio_last_ship_hold_code") &&
    php.includes("woocommerce_no_shipping_available_html") &&
    php.includes("CONCIERGE_") &&
    php.includes("QUOTE_TRANSIENT_ERROR") &&
    php.includes("480-949-4500") &&
    php.includes("function ccpatio_hub_validate_addon_choice") &&
    php.includes("ccpatio_addon_choice") &&
    php.includes("_ccpatio_selected_addons_v2") &&
    php.includes("ccpatio-addon-choice-sel")
  );
}

/**
 * v1.8.7 (PR #13.1): the v1.8.6 zero-trust contract plus the $25 'edit'-context purchasable floor
 * inside the fail-closed showroom purchasable gate (Hub PRICE_FLOOR_ANOMALY_HOLD parity).
 */
export function hubShippingPhpHasV187PriceFloorEditGuard(
  php = CCPATIO_HUB_SHIPPING_PHP,
): boolean {
  const gate = phpTopLevelFunction(php, "ccpatio_hub_showroom_is_purchasable");
  const floor = phpTopLevelFunction(php, "ccpatio_hub_is_below_price_floor");
  const exempt = phpTopLevelFunction(php, "ccpatio_hub_price_floor_exempt_sku");
  return (
    hubShippingPhpHasV186ZeroTrust(php) &&
    php.includes(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`) &&
    php.includes(
      `define( 'CCPATIO_HUB_SHIPPING_VERSION', '${HUB_SHIPPING_PLUGIN_VERSION}' )`,
    ) &&
    php.includes(`CC Patio Build: ${HUB_SHIPPING_PLUGIN_BUILD}`) &&
    (php.includes(
      `meta name="x-ccpatio-hub-build" content="${HUB_SHIPPING_PLUGIN_VERSION}-zero-trust"`,
    ) ||
      php.includes(
        `meta name="x-ccpatio-hub-build" content="${HUB_SHIPPING_PLUGIN_VERSION}-${HUB_SHIPPING_PLUGIN_BUILD}"`,
      )) &&
    php.includes("price_floor_edit_guard") &&
    gate.includes("ccpatio_hub_is_below_price_floor( $product )") &&
    floor.includes("get_price( 'edit' )") &&
    floor.includes("< 25.0") &&
    floor.includes("is_type( 'variable' )") &&
    exempt.includes("'ADD-'") &&
    exempt.includes("CANARY-TEST-DO-NOT-BUILD") &&
    exempt.includes("FIN-TST-CANARY-01")
  );
}

/**
 * v1.8.10 (PR #21): extends v1.8.9 with server-HTML Ironwood disabled + cart strip.
 * v1.8.9 (PR #20): verbatim add-on descriptions, Ironwood-on-Arms contingency UX,
 * Elementor coastal suppression, Hub disclaimer/PDF/FAQ rendering.
 */
export function hubShippingPhpHasV189SingleAddonSsot(
  php = CCPATIO_HUB_SHIPPING_PHP,
): boolean {
  const addons = phpTopLevelFunction(php, "ccpatio_hub_render_storefront_addons");
  const coastal = phpTopLevelFunction(
    php,
    "ccpatio_hub_coastal_elementor_suppression_assets",
  );
  const copy = phpTopLevelFunction(php, "ccpatio_hub_render_storefront_copy_blocks");
  // Widen literal for historical version gates — does not change emitted PHP/JS.
  const pluginVer: string = HUB_SHIPPING_PLUGIN_VERSION;
  return (
    hubShippingPhpHasV187PriceFloorEditGuard(php) &&
    (pluginVer === "1.8.13" || pluginVer === "1.8.14" || pluginVer === "1.8.15" || pluginVer === "1.8.16" || pluginVer === "1.8.17" || pluginVer === "1.8.18" || pluginVer === "1.8.19" || pluginVer === "1.8.20") &&
    php.includes(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`) &&
    php.includes("ccpatio-addon-description") &&

    addons.includes("esc_html( $addon_desc )") &&
    addons.includes("Select Arms above to add Ironwood accents") &&
    addons.includes('data-depends-on="FIN-ESY-MIS-ARMS"') &&
    coastal.includes("elementor-element-31e9e4aa") &&
    coastal.includes("15\\s*miles") &&
    coastal.includes("ccpatio-coastal-hidden") &&
    copy.includes("_ccpatio_disclaimer_html") &&
    copy.includes("_ccpatio_install_pdf_url") &&
    copy.includes("_ccpatio_faqs_json") &&
    php.includes("ccpatio_hub_validate_ironwood_requires_arms")
  );
}

/** v1.8.10: server-HTML Ironwood disabled + cart-data strip without Arms. */
export function hubShippingPhpHasV1810IronwoodServerHtml(
  php = CCPATIO_HUB_SHIPPING_PHP,
): boolean {
  const addons = phpTopLevelFunction(php, "ccpatio_hub_render_storefront_addons");
  const strip = phpTopLevelFunction(
    php,
    "ccpatio_hub_strip_ironwood_without_arms_cart_data",
  );
  // Widen literal for historical version gates — does not change emitted PHP/JS.
  const pluginVer: string = HUB_SHIPPING_PLUGIN_VERSION;
  return (
    hubShippingPhpHasV189SingleAddonSsot(php) &&
    (pluginVer === "1.8.13" || pluginVer === "1.8.14" || pluginVer === "1.8.15" || pluginVer === "1.8.16" || pluginVer === "1.8.17" || pluginVer === "1.8.18" || pluginVer === "1.8.19" || pluginVer === "1.8.20") &&
    addons.includes('disabled="disabled"') &&
    addons.includes('aria-disabled="true"') &&
    addons.includes("removeAttribute(\"aria-disabled\")") &&
    php.includes("ccpatio_hub_strip_ironwood_without_arms_cart_data") &&
    strip.includes("ADDON-IRONWOOD-UPGRADE") &&
    strip.includes("FIN-ESY-MIS-ARMS") &&
    php.includes(
      "add_filter( 'woocommerce_add_cart_item_data', 'ccpatio_hub_strip_ironwood_without_arms_cart_data', 15, 3 )",
    )
  );
}

export function hubShippingPhpHasV184SimpleSwatchApfYield(
  php = CCPATIO_HUB_SHIPPING_PHP,
): boolean {
  const dektonUi = phpTopLevelFunction(php, "ccpatio_hub_conditional_dekton_storefront_ui");
  const exclusive = phpTopLevelFunction(php, "ccpatio_hub_suppress_legacy_addons_when_exclusive");
  const yieldFn = phpTopLevelFunction(php, "ccpatio_hub_should_yield_hub_fabric_ui");
  const hideCss = phpTopLevelFunction(php, "ccpatio_hub_hide_legacy_top_addon_fields_css");
  return (
    hubShippingPhpHasV183WapfDektonResolver(php) &&
    php.includes(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`) &&
    php.includes(
      `define( 'CCPATIO_HUB_SHIPPING_VERSION', '${HUB_SHIPPING_PLUGIN_VERSION}' )`,
    ) &&
    (php.includes("zero-trust-simple-atc") ||
      php.includes("simple-swatches-apf-yield") ||
      php.includes("zero-trust")) &&
    php.includes("function ccpatio_hub_product_has_any_wapf_fieldgroup") &&
    php.includes("function ccpatio_hub_product_matches_global_wapf_fabric_group") &&
    dektonUi.includes("isProtectedApf") &&
    dektonUi.includes("elementor-widget-woocommerce-product-add-to-cart") &&
    dektonUi.includes(".wapf-wrapper") &&
    dektonUi.includes("isAtcShell") &&
    exclusive.includes("ccpatio_hub_product_has_any_wapf_fieldgroup") &&
    exclusive.includes("remove_all_actions") &&
    yieldFn.includes("ccpatio_hub_product_has_any_wapf_fieldgroup") &&
    yieldFn.includes("ccpatio_hub_product_matches_global_wapf_fabric_group") &&
    hideCss.includes(".wapf-field-container.wapf-field-checkboxes") &&
    !hideCss.includes('.wapf-field-container[data-label*="Add-on" i]')
  );
}

/**
 * v1.8.23 (Phase 7): single-apply 3D texture guard on both W3D paths, Hub JSON-LD bridge and
 * llms.txt proxy behind default-OFF owner switches, and the esc_html Build & Ship lead-time badge
 * fed by Pull & Sync meta. The v1.8.22 legacy guard and native polish paths stay intact.
 */
export function hubShippingPhpHasV1823AllEoBridge(php = CCPATIO_HUB_SHIPPING_PHP): boolean {
  return (
    php.includes("add_action( 'wp_footer', function(){ ccpatio_hub_try_action( 'ccpatio_hub_w3d_apply_texture_guard' ); }, 34 );") &&
    php.includes('<script id="ccpatio-w3d-apply-texture-guard"') &&
    php.includes("__ccApplyTexGuardV1823") &&
    php.includes("guarded.__ccApplyTexGuard=true") &&
    php.includes("function ccpatio_hub_legacy_w3d_swatch_guard()") &&
    php.includes("get_option( 'ccpatio_hub_jsonld_live', '0' )") &&
    php.includes("JSON_HEX_TAG | JSON_HEX_AMP | JSON_UNESCAPED_SLASHES") &&
    php.includes("'woocommerce_structured_data_product', '__return_empty_array'") &&
    php.includes("'saswp_modify_schema_output'") &&
    php.includes("'rank_math/json_ld'") &&
    php.includes("get_option( 'ccpatio_hub_llms_proxy', '0' )") &&
    php.includes("header( 'Content-Type: text/markdown; charset=utf-8' );") &&
    php.includes("header( 'X-Robots-Tag: ' . $cached['robots'] );") &&
    php.includes("ccpatio_hub_apply_lead_time_meta( $product, $family );") &&
    php.includes('<p class="ccpatio-hub-lead-time"') &&
    php.includes("add_action( 'init', function(){ ccpatio_hub_try_action( 'ccpatio_hub_v1823_llms_proxy' ); }, 0 );") &&
    php.includes("static $ccpatio_hub_llms_ran = false;") &&
    php.includes("add_action( 'wp_footer', function(){ ccpatio_hub_try_action( 'ccpatio_hub_render_lead_time_badge_fallback' ); }, 40 );") &&
    php.includes('<p class="ccpatio-hub-lead-time" data-ccpatio-lead-time-fallback="1" hidden') &&
    php.includes('<script id="ccpatio-hub-lead-time-mount"') &&
    php.includes("esc_html( $label )")
  );
}
