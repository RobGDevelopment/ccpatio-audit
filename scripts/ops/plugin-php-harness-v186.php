<?php
/**
 * CC Patio Hub Shipping plugin -- standalone PHP zero-trust runtime harness (v1.8.6).
 *
 * Runs on PHP 8.2 and 8.3 with no WordPress / WooCommerce installed:
 *   docker run --rm -v <dir>:/work php:8.2-cli php /work/plugin-php-harness-v186.php
 *   docker run --rm -v <dir>:/work php:8.3-cli php /work/plugin-php-harness-v186.php
 *
 * Baked plugin source resolution (first hit wins):
 *   1. env CCPATIO_BAKED_PHP (absolute path)
 *   2. /work/ccpatio-hub-shipping.php
 *   3. <harness dir>/ccpatio-hub-shipping.php
 *   4. none -> inline minimal copies of the critical pure functions (isolation fallback)
 *
 * Load strategy (env CCPATIO_HARNESS_MODE = auto | include | extract | inline; default auto):
 *   include : stub WP/Woo, then `include` the baked plugin (every hook registration is a no-op stub).
 *   extract : tokenise the baked plugin and eval ONLY the critical top-level functions.
 *   auto    : try include, fall back to extract on any Throwable / missing function.
 *
 * Exit 0 + "SUITE_C_PHP_OK" + "V186_HARNESS_OK" on success; exit 1 + "V186_HARNESS_FAIL" otherwise.
 */

error_reporting( E_ALL );
ini_set( 'display_errors', '1' );

if ( ! defined( 'ABSPATH' ) ) {
	define( 'ABSPATH', '/tmp/ccpatio-harness-wp/' );
}

/* ------------------------------------------------------------------ */
/* In-memory WordPress / WooCommerce stubs                             */
/* ------------------------------------------------------------------ */

$GLOBALS['__h_meta']     = array();
$GLOBALS['__h_hooks']    = array();
$GLOBALS['__h_products'] = array();
$GLOBALS['wpdb']         = null;

function __h_stub( $name, $fn ) {
	if ( ! function_exists( $name ) ) {
		eval( 'function ' . $name . $fn );
	}
}

// Hook registration stubs: record, never execute.
foreach ( array( 'add_action', 'add_filter' ) as $hook_fn ) {
	if ( ! function_exists( $hook_fn ) ) {
		eval( 'function ' . $hook_fn . '( $tag, $cb = null, $prio = 10, $args = 1 ) { $GLOBALS["__h_hooks"][] = array( __FUNCTION__, $tag ); return true; }' );
	}
}
foreach ( array( 'add_shortcode', 'register_activation_hook', 'register_deactivation_hook', 'remove_action', 'remove_filter', 'remove_all_actions', 'remove_all_filters', 'add_menu_page', 'add_submenu_page', 'register_rest_route', 'wp_enqueue_script', 'wp_enqueue_style', 'wp_register_script', 'add_meta_box', 'load_plugin_textdomain', 'wp_clear_scheduled_hook', 'wp_schedule_event' ) as $noop ) {
	if ( ! function_exists( $noop ) ) {
		eval( 'function ' . $noop . '() { return true; }' );
	}
}

__h_stub( 'do_action', '() { return null; }' );
__h_stub( 'apply_filters', '( $tag, $value = null ) { return $value; }' );
__h_stub( 'has_action', '() { return false; }' );
__h_stub( 'has_filter', '() { return false; }' );
__h_stub( 'is_admin', '() { return false; }' );
__h_stub( 'is_product', '() { return false; }' );
__h_stub( 'is_cart', '() { return false; }' );
__h_stub( 'is_checkout', '() { return false; }' );
__h_stub( 'is_wp_error', '( $t ) { return false; }' );
__h_stub( 'current_user_can', '() { return false; }' );
__h_stub( 'plugin_dir_path', '( $f ) { return rtrim( dirname( $f ), "/" ) . "/"; }' );
__h_stub( 'plugin_basename', '( $f ) { return basename( $f ); }' );
__h_stub( 'plugin_dir_url', '( $f ) { return "http://localhost/"; }' );
__h_stub( 'home_url', '( $p = "" ) { return "http://localhost" . $p; }' );
__h_stub( 'site_url', '( $p = "" ) { return "http://localhost" . $p; }' );
__h_stub( 'admin_url', '( $p = "" ) { return "http://localhost/wp-admin/" . $p; }' );
__h_stub( 'get_option', '( $k, $d = false ) { return $d; }' );
__h_stub( 'update_option', '() { return true; }' );
__h_stub( 'add_option', '() { return true; }' );
__h_stub( 'delete_option', '() { return true; }' );
__h_stub( 'get_transient', '() { return false; }' );
__h_stub( 'set_transient', '() { return true; }' );
__h_stub( 'delete_transient', '() { return true; }' );
__h_stub( '__', '( $s ) { return $s; }' );
__h_stub( '_e', '( $s ) { echo $s; }' );
__h_stub( 'esc_html', '( $s ) { return htmlspecialchars( (string) $s, ENT_QUOTES, "UTF-8" ); }' );
__h_stub( 'esc_attr', '( $s ) { return htmlspecialchars( (string) $s, ENT_QUOTES, "UTF-8" ); }' );
__h_stub( 'esc_url', '( $s ) { return (string) $s; }' );
__h_stub( 'esc_js', '( $s ) { return addslashes( (string) $s ); }' );
__h_stub( 'esc_html__', '( $s ) { return $s; }' );
__h_stub( 'wp_kses_post', '( $s ) { return (string) $s; }' );
__h_stub( 'sanitize_text_field', '( $s ) { return trim( strip_tags( (string) $s ) ); }' );
__h_stub( 'sanitize_title', '( $s ) { return trim( preg_replace( "/[^a-z0-9]+/", "-", strtolower( (string) $s ) ), "-" ); }' );
__h_stub( 'wp_unslash', '( $v ) { return $v; }' );
__h_stub( 'wp_json_encode', '( $v, $f = 0 ) { return json_encode( $v, $f ); }' );
__h_stub( 'wp_strip_all_tags', '( $s ) { return trim( strip_tags( (string) $s ) ); }' );
__h_stub( 'wp_parse_args', '( $a, $d = array() ) { return array_merge( (array) $d, (array) $a ); }' );
__h_stub( 'maybe_unserialize', '( $v ) { if ( is_string( $v ) ) { $u = @unserialize( $v ); return false === $u && "b:0;" !== $v ? $v : $u; } return $v; }' );
__h_stub( 'wc_format_decimal', '( $v ) { return (string) $v; }' );
__h_stub( 'wc_price', '( $v ) { return "$" . number_format( (float) $v, 2 ); }' );
__h_stub( 'wc_get_logger', '() { return null; }' );
__h_stub( 'get_the_ID', '() { return 0; }' );
__h_stub( 'get_post', '() { return null; }' );
__h_stub( 'get_posts', '() { return array(); }' );
__h_stub( 'get_page_by_path', '() { return null; }' );
__h_stub( 'wp_get_current_user', '() { return null; }' );
__h_stub( 'wp_remote_post', '() { return array(); }' );
__h_stub( 'wp_remote_get', '() { return array(); }' );
__h_stub( 'wp_remote_retrieve_body', '() { return ""; }' );
__h_stub( 'wp_remote_retrieve_response_code', '() { return 200; }' );
__h_stub( 'get_bloginfo', '() { return ""; }' );

// Minimal WC()->session stub for Look-Ahead 1.4 hold helpers.
if ( ! class_exists( 'CCPatio_H_Session' ) ) {
	class CCPatio_H_Session {
		private $data = array();
		public function get( $k, $d = null ) { return array_key_exists( $k, $this->data ) ? $this->data[ $k ] : $d; }
		public function set( $k, $v ) { if ( null === $v ) { unset( $this->data[ $k ] ); } else { $this->data[ $k ] = $v; } }
	}
}
if ( ! class_exists( 'CCPatio_H_WC' ) ) {
	class CCPatio_H_WC {
		public $session;
		public function __construct() { $this->session = new CCPatio_H_Session(); }
	}
}
if ( ! function_exists( 'WC' ) ) {
	function WC() {
		if ( empty( $GLOBALS['__h_wc'] ) ) { $GLOBALS['__h_wc'] = new CCPatio_H_WC(); }
		return $GLOBALS['__h_wc'];
	}
}


// In-memory post meta (shared by get_post_meta / update_post_meta).
__h_stub(
	'get_post_meta',
	'( $post_id, $key = "", $single = false ) {
		$id = (int) $post_id;
		if ( "" === $key ) { return isset( $GLOBALS["__h_meta"][ $id ] ) ? $GLOBALS["__h_meta"][ $id ] : array(); }
		if ( ! isset( $GLOBALS["__h_meta"][ $id ][ $key ] ) ) { return $single ? "" : array(); }
		return $single ? $GLOBALS["__h_meta"][ $id ][ $key ] : array( $GLOBALS["__h_meta"][ $id ][ $key ] );
	}'
);
__h_stub(
	'update_post_meta',
	'( $post_id, $key, $value ) { $GLOBALS["__h_meta"][ (int) $post_id ][ $key ] = $value; return true; }'
);
__h_stub(
	'delete_post_meta',
	'( $post_id, $key ) { unset( $GLOBALS["__h_meta"][ (int) $post_id ][ $key ] ); return true; }'
);

class WC_Product {
	public $id = 0;
	public $parent_id = 0;
	public $props = array();
	public $meta = array();
	public function __construct( $id = 0, $props = array() ) {
		$this->id    = (int) $id;
		$this->props = $props;
		if ( isset( $props['parent_id'] ) ) {
			$this->parent_id = (int) $props['parent_id'];
		}
		$GLOBALS['__h_products'][ $this->id ] = $this;
	}
	public function get_id() { return $this->id; }
	public function get_parent_id() { return $this->parent_id; }
	public function get_type() { return 'simple'; }
	public function is_type( $t ) { return $this->get_type() === $t; }
	public function get_sku() { return isset( $this->props['sku'] ) ? (string) $this->props['sku'] : ''; }
	public function set_sku( $v ) { $this->props['sku'] = (string) $v; }
	public function get_price( $context = 'view' ) { return isset( $this->props['price'] ) ? $this->props['price'] : ''; }
	public function set_price( $v ) { $this->props['price'] = $v; }
	public function set_regular_price( $v ) { $this->props['regular_price'] = $v; }
	public function set_manage_stock( $v ) { $this->props['manage_stock'] = (bool) $v; }
	public function set_stock_status( $v ) { $this->props['stock_status'] = (string) $v; }
	public function get_stock_status() { return isset( $this->props['stock_status'] ) ? $this->props['stock_status'] : 'instock'; }
	public function set_tax_status( $v ) { $this->props['tax_status'] = (string) $v; }
	public function get_tax_status() { return isset( $this->props['tax_status'] ) ? $this->props['tax_status'] : ''; }
	public function set_weight( $v ) { $this->props['weight'] = $v; }
	public function set_length( $v ) { $this->props['length'] = $v; }
	public function set_width( $v ) { $this->props['width'] = $v; }
	public function set_height( $v ) { $this->props['height'] = $v; }
	public function set_status( $v ) { $this->props['status'] = $v; }
	public function get_meta( $key, $single = true ) {
		return isset( $this->meta[ $key ] ) ? $this->meta[ $key ] : '';
	}
	public function update_meta_data( $key, $value ) { $this->meta[ $key ] = $value; }
	public function save() { return $this->id; }
}
class WC_Product_Simple extends WC_Product {
	public function get_type() { return 'simple'; }
}
class WC_Product_Variable extends WC_Product {
	public function get_type() { return 'variable'; }
}
class WC_Product_Variation extends WC_Product {
	public function get_type() { return 'variation'; }
}
class WC_Cart {
	public $cart_contents = array();
	public function get_cart() { return $this->cart_contents; }
}

function wc_get_product( $id = 0 ) {
	$id = (int) $id;
	return isset( $GLOBALS['__h_products'][ $id ] ) ? $GLOBALS['__h_products'][ $id ] : false;
}

/* ------------------------------------------------------------------ */
/* Inline fallback copies (used only when no baked PHP is available)   */
/* ------------------------------------------------------------------ */

function __h_inline_fallback_source() {
	return <<<'PHPSRC'
function ccpatio_hub_try_filter( $fn ) {
	$args = func_get_args();
	array_shift( $args );
	if ( ! is_string( $fn ) || ! function_exists( $fn ) ) {
		return isset( $args[0] ) ? $args[0] : null;
	}
	try {
		return call_user_func_array( $fn, $args );
	} catch ( \Throwable $e ) {
		return isset( $args[0] ) ? $args[0] : null;
	}
}
function ccpatio_hub_try_filter_commerce_guard( $fn ) {
	$args = func_get_args();
	array_shift( $args );
	if ( ! is_string( $fn ) || ! function_exists( $fn ) ) {
		return false;
	}
	try {
		return call_user_func_array( $fn, $args );
	} catch ( \Throwable $e ) {
		return false;
	}
}
function ccpatio_hub_try_filter_closed( $fn ) {
	return call_user_func_array( 'ccpatio_hub_try_filter_commerce_guard', func_get_args() );
}
function ccpatio_hub_arm_count_for_addon( $sku ) {
	$n = strtoupper( preg_replace( '/[^A-Z0-9]+/', '-', (string) $sku ) );
	$n = trim( $n, '-' );
	if ( '' === $n ) { return 0; }
	if ( preg_match( '/-OTT(?:-|$)/', $n ) || preg_match( '/^FIN-(CAB|SQB|LMB)-/', $n ) ) { return 0; }
	if ( 'FIN-TAY-DIN-CHA-19X23' === $n || preg_match( '/-DIN-CHA-19X23$/', $n ) ) { return 0; }
	if ( false !== strpos( $n, 'ARMLESS' ) || false !== strpos( $n, 'NOARM' ) || false !== strpos( $n, '-ARM-' ) ) { return 0; }
	$tokens = array_values( array_filter( explode( '-', $n ) ) );
	foreach ( $tokens as $t ) {
		if ( 'LS' === $t || 'RS' === $t || 'LAF' === $t || 'RAF' === $t ) { return 1; }
	}
	return 2;
}
function ccpatio_hub_normalize_fabric_choice_label( $label ) {
	$s = strtolower( trim( wp_strip_all_tags( html_entity_decode( (string) $label, ENT_QUOTES, 'UTF-8' ) ) ) );
	$s = preg_replace( '/\s*\([+-]?\$[0-9,.]+\)\s*$/', '', $s );
	$s = preg_replace( '/\s*\([cp]\)\s*$/i', '', $s );
	$s = preg_replace( '/\s+/', ' ', $s );
	return trim( (string) $s );
}
function ccpatio_hub_apply_commerce_mode_flags( $wc_product, $mode, $allow_commerce_downgrade = false ) {
	if ( ! $wc_product ) { return; }
	$mode = 'showroom_inquiry' === $mode ? 'showroom_inquiry' : 'ecommerce';
	$existing = (string) $wc_product->get_meta( '_ccpatio_commerce_mode', true );
	if ( '' === $existing && (int) $wc_product->get_id() > 0 ) {
		$existing = (string) get_post_meta( (int) $wc_product->get_id(), '_ccpatio_commerce_mode', true );
	}
	if ( 'ecommerce' === $existing && 'showroom_inquiry' === $mode && ! $allow_commerce_downgrade ) {
		$mode = 'ecommerce';
	}
	$wc_product->set_manage_stock( false );
	$wc_product->set_stock_status( 'instock' );
	if ( 'ecommerce' === $mode ) { $wc_product->set_tax_status( 'taxable' ); }
	$wc_product->update_meta_data( '_ccpatio_commerce_mode', $mode );
}
function ccpatio_hub_apply_addons_cart_pricing( $cart ) {
	if ( ! is_object( $cart ) || ! method_exists( $cart, 'get_cart' ) ) { return; }
	foreach ( $cart->get_cart() as $k => $item ) {
		if ( empty( $item['_ccpatio_addons_selected'] ) || ! is_array( $item['_ccpatio_addons_selected'] ) ) { continue; }
		if ( empty( $item['data'] ) || ! method_exists( $item['data'], 'set_price' ) ) { continue; }
		$delta = 0.0;
		foreach ( $item['_ccpatio_addons_selected'] as $a ) {
			$mode = isset( $a['pricingMode'] ) ? (string) $a['pricingMode'] : 'flat';
			$aq   = isset( $a['qty'] ) ? (int) $a['qty'] : 1;
			$aq   = 'per_arm' === $mode ? max( 0, $aq ) : max( 1, $aq );
			$delta += ( isset( $a['unitPriceDelta'] ) ? max( 0, (float) $a['unitPriceDelta'] ) : 0 ) * $aq;
		}
		if ( isset( $item['_ccpatio_base_price'] ) && is_numeric( $item['_ccpatio_base_price'] ) ) {
			$base = (float) $item['_ccpatio_base_price'];
		} else {
			$base = (float) $item['data']->get_price();
			$cart->cart_contents[ $k ]['_ccpatio_base_price'] = $base;
		}
		$fp = md5( wp_json_encode( array( $base, $delta, $item['_ccpatio_addons_selected'] ) ) );
		if ( isset( $item['_ccpatio_addons_priced'] ) && (string) $item['_ccpatio_addons_priced'] === $fp ) {
			$item['data']->set_price( $base + $delta );
			continue;
		}
		$cart->cart_contents[ $k ]['_ccpatio_addons_priced'] = $fp;
		$item['data']->set_price( $base + $delta );
	}
}
PHPSRC;
}

/* ------------------------------------------------------------------ */
/* Plugin loading                                                      */
/* ------------------------------------------------------------------ */

const H_CRITICAL_FUNCTIONS = array(
	'ccpatio_hub_try_filter',
	'ccpatio_hub_try_filter_closed',
	'ccpatio_hub_try_filter_commerce_guard',
	'ccpatio_hub_arm_count_for_addon',
	'ccpatio_hub_normalize_fabric_choice_label',
	'ccpatio_hub_apply_commerce_mode_flags',
	'ccpatio_hub_apply_addons_cart_pricing',
	'ccpatio_hub_unwind_hub_addon_delta', // optional: v1.8.6 priority-1 unwind (absent in older builds)
	'ccpatio_hub_addon_is_single_qty',
	'ccpatio_hub_read_product_addons',
	'ccpatio_hub_read_pillow_fabric_config',
	'ccpatio_hub_is_throw_pillow_addon_sku',
	'ccpatio_hub_render_storefront_addons',
	'ccpatio_hub_add_cart_item_addons',
	'ccpatio_hub_set_ship_hold',
	'ccpatio_hub_showroom_phone',
	'ccpatio_hub_no_shipping_available_html',
	'ccpatio_hub_validate_addon_choice',
);
// Functions that must exist after loading for the run to be meaningful.
const H_REQUIRED_FUNCTIONS = array(
	'ccpatio_hub_try_filter',
	'ccpatio_hub_arm_count_for_addon',
	'ccpatio_hub_normalize_fabric_choice_label',
	'ccpatio_hub_apply_commerce_mode_flags',
	'ccpatio_hub_apply_addons_cart_pricing',
);

/** Extract top-level function sources by name using the PHP tokenizer (string/brace safe). */
function h_extract_functions( $source, array $names ) {
	$tokens = token_get_all( $source );
	$out    = array();
	$count  = count( $tokens );
	$depth  = 0;
	for ( $i = 0; $i < $count; $i++ ) {
		$t = $tokens[ $i ];
		if ( is_string( $t ) ) {
			if ( '{' === $t ) { $depth++; } elseif ( '}' === $t ) { $depth--; }
			continue;
		}
		if ( in_array( $t[0], array( T_CURLY_OPEN, T_DOLLAR_OPEN_CURLY_BRACES ), true ) ) {
			$depth++;
			continue;
		}
		if ( T_FUNCTION !== $t[0] || 0 !== $depth ) {
			continue;
		}
		$j = $i + 1;
		while ( $j < $count && ( ( is_array( $tokens[ $j ] ) && T_WHITESPACE === $tokens[ $j ][0] ) || '&' === $tokens[ $j ] ) ) { $j++; }
		if ( ! isset( $tokens[ $j ] ) || ! is_array( $tokens[ $j ] ) || T_STRING !== $tokens[ $j ][0] ) {
			continue; // closure
		}
		$name  = $tokens[ $j ][1];
		$buf   = '';
		$d     = 0;
		$begun = false;
		for ( $k = $i; $k < $count; $k++ ) {
			$tk = $tokens[ $k ];
			if ( is_string( $tk ) ) {
				$buf .= $tk;
				if ( '{' === $tk ) { $d++; $begun = true; } elseif ( '}' === $tk ) { $d--; }
			} else {
				$buf .= $tk[1];
				if ( in_array( $tk[0], array( T_CURLY_OPEN, T_DOLLAR_OPEN_CURLY_BRACES ), true ) ) { $d++; }
			}
			if ( $begun && 0 === $d ) { break; }
		}
		if ( in_array( $name, $names, true ) ) {
			$out[ $name ] = $buf;
		}
		$i = $k;
	}
	return $out;
}

function h_resolve_baked_path() {
	$env = getenv( 'CCPATIO_BAKED_PHP' );
	if ( is_string( $env ) && '' !== $env && is_file( $env ) ) { return $env; }
	foreach ( array( '/work/ccpatio-hub-shipping.php', __DIR__ . '/ccpatio-hub-shipping.php' ) as $p ) {
		if ( is_file( $p ) ) { return $p; }
	}
	return null;
}

function h_required_loaded() {
	foreach ( H_REQUIRED_FUNCTIONS as $fn ) {
		if ( ! function_exists( $fn ) ) { return false; }
	}
	return true;
}

$results = array();
$failed  = 0;
function h_assert( $label, $cond, $detail = '' ) {
	global $results, $failed;
	$ok = (bool) $cond;
	if ( ! $ok ) { $failed++; }
	$results[] = ( $ok ? '[PASS] ' : '[FAIL] ' ) . $label . ( ! $ok && '' !== $detail ? ' :: ' . $detail : '' );
}

$mode     = strtolower( (string) ( getenv( 'CCPATIO_HARNESS_MODE' ) ?: 'auto' ) );
$baked    = h_resolve_baked_path();
$source   = null;
$load_via = 'none';

if ( null !== $baked ) {
	$source = (string) file_get_contents( $baked );
}

if ( null !== $source && in_array( $mode, array( 'auto', 'include' ), true ) ) {
	ob_start();
	try {
		include $baked;
		$load_via = 'include';
	} catch ( \Throwable $e ) {
		$load_via = 'include-failed';
		fwrite( STDERR, '[harness] include failed: ' . get_class( $e ) . ': ' . $e->getMessage() . "\n" );
	}
	ob_end_clean();
	if ( 'include' === $load_via && ! h_required_loaded() ) {
		$load_via = 'include-incomplete';
	}
}

if ( 'include' !== $load_via && null !== $source && in_array( $mode, array( 'auto', 'extract', 'include' ), true ) ) {
	$fns = h_extract_functions( $source, H_CRITICAL_FUNCTIONS );
	foreach ( $fns as $name => $code ) {
		if ( ! function_exists( $name ) ) {
			eval( $code );
		}
	}
	$load_via = 'extract';
}

if ( ! h_required_loaded() ) {
	// No baked PHP (or mode=inline): inline minimal copies.
	eval( __h_inline_fallback_source() );
	$load_via = ( null === $source ) ? 'inline-no-source' : 'inline';
}

h_assert( 'loaded plugin functions via [' . $load_via . ']', h_required_loaded() );
h_assert( 'PHP version >= 8.2 (' . PHP_VERSION . ')', version_compare( PHP_VERSION, '8.2.0', '>=' ) );

/* ------------------------------------------------------------------ */
/* Assertions                                                          */
/* ------------------------------------------------------------------ */

// 1. Woo stubs available.
foreach ( array( 'WC_Product_Simple', 'WC_Product_Variable', 'WC_Product_Variation', 'WC_Cart' ) as $cls ) {
	h_assert( 'class_exists ' . $cls, class_exists( $cls ) );
}
$simple    = new WC_Product_Simple( 101, array( 'sku' => 'FIN-TEST-SIMPLE', 'price' => '100' ) );
$variable  = new WC_Product_Variable( 200 );
$variation = new WC_Product_Variation( 201, array( 'parent_id' => 200, 'sku' => 'FIN-TEST-VAR' ) );
h_assert( 'wc_get_product returns registered stubs', wc_get_product( 101 ) === $simple && wc_get_product( 201 ) === $variation );
update_post_meta( 101, '_probe', 'x' );
h_assert( 'in-memory post meta round-trips', 'x' === get_post_meta( 101, '_probe', true ) );

// 2. try_filter (fail-open) vs fail-closed commerce gate (try_filter_closed alias OR commerce_guard).
function ccpatio_h_throwing_cb( $value = null ) {
	throw new RuntimeException( 'harness boom' );
}
function ccpatio_h_ok_cb( $value = null ) {
	return 'ok:' . $value;
}
$closed = function_exists( 'ccpatio_hub_try_filter_closed' ) ? 'ccpatio_hub_try_filter_closed'
	: ( function_exists( 'ccpatio_hub_try_filter_commerce_guard' ) ? 'ccpatio_hub_try_filter_commerce_guard' : '' );
$prev_log = ini_set( 'error_log', '/dev/null' );
h_assert( 'try_filter exists', function_exists( 'ccpatio_hub_try_filter' ) );
h_assert( 'fail-closed commerce gate exists (' . $closed . ')', '' !== $closed );
h_assert(
	'try_filter fail-open returns original value when callback throws',
	'orig' === ccpatio_hub_try_filter( 'ccpatio_h_throwing_cb', 'orig', null )
);
if ( '' !== $closed ) {
	h_assert( 'try_filter_closed returns false when callback throws', false === $closed( 'ccpatio_h_throwing_cb', true, null ) );
	h_assert( 'try_filter_closed returns false when callback is missing', false === $closed( 'ccpatio_h_does_not_exist', true, null ) );
	h_assert( 'try_filter_closed passes through healthy callbacks', 'ok:abc' === $closed( 'ccpatio_h_ok_cb', 'abc' ) );
	$showroom = new WC_Product_Simple( 501 );
	$showroom->update_meta_data( '_ccpatio_commerce_mode', 'showroom_inquiry' );
	h_assert( 'try_filter_closed fails closed with a product arg', false === $closed( 'ccpatio_h_throwing_cb', $showroom, null ) );
}
if ( false !== $prev_log ) { ini_set( 'error_log', $prev_log ); }

// 3. Arm counts.
h_assert( 'arm_count FIN-TAY-DIN-CHA-19X23 === 0 (armless)', 0 === ccpatio_hub_arm_count_for_addon( 'FIN-TAY-DIN-CHA-19X23' ) );
h_assert( 'arm_count FIN-TAY-DIN-CHA-24X23 !== 0 (with arms)', 0 !== ccpatio_hub_arm_count_for_addon( 'FIN-TAY-DIN-CHA-24X23' ) );
h_assert( 'arm_count ottoman -OTT- === 0', 0 === ccpatio_hub_arm_count_for_addon( 'FIN-IRO-LOU-OTT-24X24' ) );
h_assert( 'arm_count pillow FIN-CAB- === 0', 0 === ccpatio_hub_arm_count_for_addon( 'FIN-CAB-ACCENT-20X20' ) );
h_assert( 'arm_count LS sectional === 1', 1 === ccpatio_hub_arm_count_for_addon( 'FIN-BRA-SEC-LS-45X36' ) );
h_assert( 'arm_count empty sku === 0', 0 === ccpatio_hub_arm_count_for_addon( '' ) );

// 4. Fabric label normalisation.
h_assert(
	'normalize strips (+$12.00)',
	'sunbrella canvas' === ccpatio_hub_normalize_fabric_choice_label( 'Sunbrella Canvas (+$12.00)' ),
	var_export( ccpatio_hub_normalize_fabric_choice_label( 'Sunbrella Canvas (+$12.00)' ), true )
);
h_assert(
	'normalize strips (-$5) and (+$1,200.50)',
	'bone' === ccpatio_hub_normalize_fabric_choice_label( 'Bone (-$5)' )
		&& 'bone' === ccpatio_hub_normalize_fabric_choice_label( 'Bone (+$1,200.50)' )
);
h_assert( 'normalize leaves clean labels intact', 'natte bone' === ccpatio_hub_normalize_fabric_choice_label( 'Natte Bone' ) );

// 5. Commerce mode flags: never silently downgrade ecommerce -> showroom.
$p_eco = new WC_Product_Simple( 301 );
$p_eco->update_meta_data( '_ccpatio_commerce_mode', 'ecommerce' );
ccpatio_hub_apply_commerce_mode_flags( $p_eco, 'showroom_inquiry' );
h_assert( 'commerce flags preserve ecommerce when allow_downgrade=false', 'ecommerce' === $p_eco->get_meta( '_ccpatio_commerce_mode' ), (string) $p_eco->get_meta( '_ccpatio_commerce_mode' ) );
h_assert( 'commerce flags keep instock + taxable on preserved ecommerce', 'instock' === $p_eco->get_stock_status() && 'taxable' === $p_eco->get_tax_status() );
ccpatio_hub_apply_commerce_mode_flags( $p_eco, 'showroom_inquiry', true );
h_assert( 'commerce flags downgrade only when allow_downgrade=true', 'showroom_inquiry' === $p_eco->get_meta( '_ccpatio_commerce_mode' ) );
$p_new = new WC_Product_Simple( 302 );
ccpatio_hub_apply_commerce_mode_flags( $p_new, 'showroom_inquiry' );
h_assert( 'fresh product may start as showroom_inquiry', 'showroom_inquiry' === $p_new->get_meta( '_ccpatio_commerce_mode' ) );
$p_meta = new WC_Product_Simple( 303 );
update_post_meta( 303, '_ccpatio_commerce_mode', 'ecommerce' ); // legacy post-meta only
ccpatio_hub_apply_commerce_mode_flags( $p_meta, 'showroom_inquiry' );
h_assert( 'commerce flags honour legacy post-meta ecommerce', 'ecommerce' === $p_meta->get_meta( '_ccpatio_commerce_mode' ) );

// 6. Addons cart pricing: stamps _ccpatio_addons_priced and is idempotent across recalculations.
// Mirror WooCommerce woocommerce_before_calculate_totals: prio-1 unwind (when shipped) then prio-9999 apply.
function h_recalc_cart( $cart ) {
	if ( function_exists( 'ccpatio_hub_unwind_hub_addon_delta' ) ) {
		ccpatio_hub_unwind_hub_addon_delta( $cart );
	}
	ccpatio_hub_apply_addons_cart_pricing( $cart );
}
$cart_product = new WC_Product_Simple( 401, array( 'price' => '1000' ) );
$cart         = new WC_Cart();
$cart->cart_contents['k1'] = array(
	'data'                     => $cart_product,
	'_ccpatio_addons_selected' => array(
		array( 'label' => 'Ironwood', 'pricingMode' => 'per_arm', 'qty' => 2, 'unitPriceDelta' => 25 ),
		array( 'label' => 'Cover', 'pricingMode' => 'flat', 'qty' => 1, 'unitPriceDelta' => 10 ),
	),
);
h_recalc_cart( $cart );
$priced1 = isset( $cart->cart_contents['k1']['_ccpatio_addons_priced'] ) ? $cart->cart_contents['k1']['_ccpatio_addons_priced'] : null;
h_assert( 'cart pricing stamps _ccpatio_addons_priced', is_string( $priced1 ) && '' !== $priced1 );
h_assert( 'cart pricing = base + add-ons (1000 + 2*25 + 10)', 1060.0 === (float) $cart_product->get_price(), (string) $cart_product->get_price() );
h_recalc_cart( $cart );
h_recalc_cart( $cart );
h_assert( 'cart pricing idempotent across repeated recalculation', 1060.0 === (float) $cart_product->get_price(), (string) $cart_product->get_price() );
h_assert( 'cart pricing fingerprint stable on 2nd+3rd call', $priced1 === $cart->cart_contents['k1']['_ccpatio_addons_priced'] );
h_assert( 'cart pricing keeps frozen base price', 1000.0 === (float) $cart->cart_contents['k1']['_ccpatio_base_price'], (string) $cart->cart_contents['k1']['_ccpatio_base_price'] );
// Armless per_arm add-on contributes $0.
$armless = new WC_Product_Simple( 402, array( 'price' => '500' ) );
$cart2   = new WC_Cart();
$cart2->cart_contents['k2'] = array(
	'data'                     => $armless,
	'_ccpatio_addons_selected' => array(
		array( 'label' => 'Ironwood', 'pricingMode' => 'per_arm', 'qty' => ccpatio_hub_arm_count_for_addon( 'FIN-TAY-DIN-CHA-19X23' ), 'unitPriceDelta' => 25 ),
	),
);
h_recalc_cart( $cart2 );
h_recalc_cart( $cart2 );
h_assert( 'armless per_arm add-on prices at $0 delta (idempotent)', 500.0 === (float) $armless->get_price(), (string) $armless->get_price() );

// 6b. Chaise Arms single-qty clamp: POSTed qty=4 still bills 1 × $200.
h_assert(
	'single_qty helper recognizes FIN-ESY-MIS-ARMS',
	function_exists( 'ccpatio_hub_addon_is_single_qty' ) && ccpatio_hub_addon_is_single_qty( 'FIN-ESY-MIS-ARMS' )
);
$arms_prod = new WC_Product_Simple( 30390, array( 'sku' => 'FIN-BRV-DOU-CHS-58X79', 'price' => '2400' ) );
$arms_cart = new WC_Cart();
$arms_cart->cart_contents['arms'] = array(
	'data'                     => $arms_prod,
	'_ccpatio_addons_selected' => array(
		array(
			'addonSku'       => 'FIN-ESY-MIS-ARMS',
			'label'          => 'Arms (2-Arm Set)',
			'pricingMode'    => 'flat',
			'qty'            => 4, // hostile POST
			'unitPriceDelta' => 200,
		),
		array(
			'addonSku'       => 'FIN-SQB-MIS-17X17',
			'label'          => 'Pillow 17x17',
			'pricingMode'    => 'flat',
			'qty'            => 3,
			'unitPriceDelta' => 85,
		),
	),
);
h_recalc_cart( $arms_cart );
h_recalc_cart( $arms_cart );
h_recalc_cart( $arms_cart );
// 2400 + (1×200 Arms clamp) + (3×85 pillows) = 2400 + 200 + 255 = 2855
h_assert(
	'#30390 Arms qty=4 clamps to 1×$200; pillows keep multi-qty (3-pass idempotent)',
	2855.0 === (float) $arms_prod->get_price(),
	(string) $arms_prod->get_price()
);

// Armless #30885 / Taylor 19X23 per_arm ? $0.
$armless_mini = new WC_Product_Simple( 30885, array( 'sku' => 'FIN-BRV-MIN-LOV-48X34-ARMLESS', 'price' => '1800' ) );
$cart_mini = new WC_Cart();
$cart_mini->cart_contents['mini'] = array(
	'data'                     => $armless_mini,
	'_ccpatio_addons_selected' => array(
		array(
			'addonSku'       => 'FIN-ESY-MIS-ADDIRONWOOD',
			'label'          => 'Ironwood Accents',
			'pricingMode'    => 'per_arm',
			'qty'            => ccpatio_hub_arm_count_for_addon( 'FIN-BRV-MIN-LOV-48X34-ARMLESS' ),
			'unitPriceDelta' => 100,
		),
	),
);
h_recalc_cart( $cart_mini );
h_recalc_cart( $cart_mini );
h_recalc_cart( $cart_mini );
h_assert(
	'#30885 armless per_arm Ironwood charges $0 (3-pass)',
	1800.0 === (float) $armless_mini->get_price(),
	(string) $armless_mini->get_price()
);
h_assert( 'arm_count #30885 === 0', 0 === ccpatio_hub_arm_count_for_addon( 'FIN-BRV-MIN-LOV-48X34-ARMLESS' ) );

// Simulated WAPF mid-pass: bump product price between unwind/apply; Hub delta must stay stable.
$wapf = new WC_Product_Simple( 777, array( 'price' => '1000' ) );
$cart_w = new WC_Cart();
$cart_w->cart_contents['w'] = array(
	'data'                     => $wapf,
	'_ccpatio_addons_selected' => array(
		array( 'addonSku' => 'FIN-ESY-MIS-ARMS', 'label' => 'Arms', 'pricingMode' => 'flat', 'qty' => 4, 'unitPriceDelta' => 200 ),
	),
);
h_recalc_cart( $cart_w );
$after1 = (float) $wapf->get_price();
// Simulate WAPF adjusting the shared product price upward mid-cycle.
$wapf->set_price( $after1 + 50 );
h_recalc_cart( $cart_w );
h_recalc_cart( $cart_w );
h_assert(
	'3-pass calculate_totals with simulated WAPF keeps Arms clamp ($200) without compounding',
	abs( ( (float) $wapf->get_price() ) - ( $after1 + 50 ) ) < 0.01,
	'after1=' . $after1 . ' now=' . (string) $wapf->get_price()
);

// PDP render: #30390 Arms ? zero .ccpatio-addon-qty; pillows retain number input.
if ( function_exists( 'ccpatio_hub_render_storefront_addons' ) && function_exists( 'ccpatio_hub_read_product_addons' ) ) {
	$addons_json = wp_json_encode(
		array(
			array(
				'addonSku'    => 'FIN-ESY-MIS-ARMS',
				'label'       => 'Arms',
				'pricingMode' => 'flat',
				'unitPrice'   => 200,
				'priceDelta'  => 200,
			),
			array(
				'addonSku'    => 'FIN-SQB-MIS-17X17',
				'label'       => 'Pillow 17x17',
				'pricingMode' => 'flat',
				'unitPrice'   => 85,
				'priceDelta'  => 85,
			),
			array(
				'addonSku'    => 'FIN-ESY-MIS-ADDIRONWOOD',
				'label'       => 'Ironwood Accents',
				'pricingMode' => 'per_arm',
				'unitPrice'   => 100,
				'priceDelta'  => 100,
			),
		)
	);
	update_post_meta( 30390, '_ccpatio_addons_json', $addons_json );
	$GLOBALS['product'] = $arms_prod;
	ob_start();
	ccpatio_hub_render_storefront_addons();
	$html = (string) ob_get_clean();
	// Option A2 (v1.8.13+): storefront add-ons tray is hard-hidden — skip PDP markup asserts.
	$a2_hidden = defined( 'CCPATIO_STOREFRONT_ADDONS_ENABLED' ) && ! CCPATIO_STOREFRONT_ADDONS_ENABLED;
	if ( $a2_hidden ) {
		h_assert( 'A2 hide: #30390 storefront addons render empty', '' === trim( $html ) );
	} else {
		$arms_block_has_qty = 1 === preg_match(
			'/data-sku="FIN-ESY-MIS-ARMS"[\s\S]{0,400}class="ccpatio-addon-qty"|class="ccpatio-addon-qty"[\s\S]{0,200}data-sku="FIN-ESY-MIS-ARMS"/',
			$html
		);
		h_assert( '#30390 Arms renders zero .ccpatio-addon-qty', ! $arms_block_has_qty && false === strpos( $html, 'type="number" class="ccpatio-addon-qty" name="ccpatio_addons_qty[FIN-ESY-MIS-ARMS]"' ), substr( $html, 0, 400 ) );
		h_assert( '#30390 pillow still has qty number input', false !== strpos( $html, 'class="ccpatio-addon-qty" name="ccpatio_addons_qty[FIN-SQB-MIS-17X17]"' ), substr( $html, 0, 400 ) );
		h_assert( '#30390 Arms checkbox present', false !== strpos( $html, 'data-sku="FIN-ESY-MIS-ARMS"' ) && false !== strpos( $html, 'data-single-qty="1"' ) );
	}

	// Armless product: per_arm Ironwood suppressed on PDP.
	$armless_p = new WC_Product_Simple( 30885, array( 'sku' => 'FIN-BRV-MIN-LOV-48X34-ARMLESS', 'price' => '1800' ) );
	update_post_meta( 30885, '_ccpatio_addons_json', $addons_json );
	$GLOBALS['product'] = $armless_p;
	ob_start();
	ccpatio_hub_render_storefront_addons();
	$html_a = (string) ob_get_clean();
	if ( $a2_hidden ) {
		h_assert( 'A2 hide: armless #30885 storefront addons render empty', '' === trim( $html_a ) );
	} else {
		// PR #18: Ironwood contingency JS may mention the SKU string; assert the checkbox itself is absent.
		h_assert( 'armless #30885 suppresses per_arm Ironwood on PDP', false === strpos( $html_a, 'data-sku="FIN-ESY-MIS-ADDIRONWOOD"' ), substr( $html_a, 0, 300 ) );
	}
}

// Look-Ahead 1.4 hold CTA + Look-Ahead 2 options[] choice (inert until enabled covers).
if ( function_exists( 'ccpatio_hub_set_ship_hold' ) && function_exists( 'ccpatio_hub_no_shipping_available_html' ) ) {
	ccpatio_hub_set_ship_hold( 'CONCIERGE_OVERSIZED_120', 'Oversized 120-inch table requires White-Glove concierge routing.' );
	$html_hold = ccpatio_hub_no_shipping_available_html( 'No shipping options were found.' );
	h_assert( 'Look-Ahead 1.4 CONCIERGE hold renders luxury CTA', false !== strpos( $html_hold, 'Custom White-Glove Freight Quote Required' ) && false !== strpos( $html_hold, '480-949-4500' ), substr( (string) $html_hold, 0, 280 ) );
	h_assert( 'Look-Ahead 1.4 session stores hold code', 'CONCIERGE_OVERSIZED_120' === (string) WC()->session->get( 'ccpatio_last_ship_hold_code' ) );
	ccpatio_hub_set_ship_hold( 'QUOTE_TRANSIENT_ERROR', '' );
	$html_tmp = ccpatio_hub_no_shipping_available_html( 'No shipping options were found.' );
	h_assert( 'Look-Ahead 1.4 transient error renders retry notice', false !== strpos( $html_tmp, 'Live Freight Rating Temporarily Unavailable' ), substr( (string) $html_tmp, 0, 280 ) );
	ccpatio_hub_set_ship_hold( '', '' );
	h_assert( 'Look-Ahead 1.4 clear hold empties session', null === WC()->session->get( 'ccpatio_last_ship_hold_code' ) || '' === (string) WC()->session->get( 'ccpatio_last_ship_hold_code' ) );
}

if ( function_exists( 'ccpatio_hub_read_product_addons' ) && function_exists( 'ccpatio_hub_validate_addon_choice' ) && function_exists( 'ccpatio_hub_render_storefront_addons' ) ) {
	$cover_json = wp_json_encode(
		array(
			array(
				'addonSku'            => 'ADD-PRO-COV',
				'label'               => 'Protective Cover',
				'pricingMode'         => 'flat',
				'unitPrice'           => 334.8,
				'priceDelta'          => 334.8,
				'options'             => array( 'Gray', 'Tan' ),
				'requiredChoiceLabel' => 'Cover Color',
				'qboItemSku'          => 'COV-DAI-DIN-98',
			),
			array(
				'addonSku'    => 'FIN-ESY-MIS-ARMS',
				'label'       => 'Arms',
				'pricingMode' => 'flat',
				'unitPrice'   => 200,
				'priceDelta'  => 200,
			),
		)
	);
	update_post_meta( 90901, '_ccpatio_addons_json', $cover_json );
	$parsed = ccpatio_hub_read_product_addons( 90901 );
	h_assert( 'Look-Ahead 2 reads options[] for ADD-PRO-COV', isset( $parsed['ADD-PRO-COV']['options'] ) && in_array( 'Gray', $parsed['ADD-PRO-COV']['options'], true ) && in_array( 'Tan', $parsed['ADD-PRO-COV']['options'], true ) );
	h_assert( 'Look-Ahead 2 Arms still has empty options (fc259f7 parity)', empty( $parsed['FIN-ESY-MIS-ARMS']['options'] ) );
	$cover_prod = new WC_Product_Simple( 90901, array( 'sku' => 'FIN-DAI-DIN-98', 'price' => '8500' ) );
	$GLOBALS['product'] = $cover_prod;
	ob_start();
	ccpatio_hub_render_storefront_addons();
	$html_cov = (string) ob_get_clean();
	$a2_hidden_cov = defined( 'CCPATIO_STOREFRONT_ADDONS_ENABLED' ) && ! CCPATIO_STOREFRONT_ADDONS_ENABLED;
	if ( $a2_hidden_cov ) {
		h_assert( 'A2 hide: Look-Ahead 2 PDP addons render empty', '' === trim( $html_cov ) );
	} else {
		h_assert( 'Look-Ahead 2 PDP renders ccpatio_addon_choice select', false !== strpos( $html_cov, 'name="ccpatio_addon_choice[ADD-PRO-COV]"' ) && false !== strpos( $html_cov, 'Gray' ) && false !== strpos( $html_cov, 'Tan' ), substr( $html_cov, 0, 400 ) );
		h_assert( 'Look-Ahead 2 Arms still checkbox-only (no choice select)', false === strpos( $html_cov, 'ccpatio_addon_choice[FIN-ESY-MIS-ARMS]' ) );
	}
	$_POST['ccpatio_addons'] = array( 'ADD-PRO-COV' => '1' );
	$_POST['ccpatio_addon_choice'] = array( 'ADD-PRO-COV' => '' );
	$ok = ccpatio_hub_validate_addon_choice( true, 90901, 1 );
	h_assert( 'Look-Ahead 2 ATC blocks missing Gray/Tan choice', false === $ok );
	$_POST['ccpatio_addon_choice'] = array( 'ADD-PRO-COV' => 'Gray' );
	$ok2 = ccpatio_hub_validate_addon_choice( true, 90901, 1 );
	h_assert( 'Look-Ahead 2 ATC accepts Gray choice', true === $ok2 );
	unset( $_POST['ccpatio_addons'], $_POST['ccpatio_addon_choice'] );
}


// 7. Source-text contracts (only when a baked plugin file is available).
if ( null !== $source ) {
	// v1.8.6 zero-trust contract or later (v1.8.7 adds the $25 price_floor_edit_guard).
	$header_ver_ok = 1 === preg_match( '/Version:\s*([0-9]+\.[0-9]+\.[0-9]+)\b/', $source, $header_ver_m )
		&& version_compare( $header_ver_m[1], '1.8.6', '>=' );
	h_assert( 'baked: Version >= 1.8.6 header', $header_ver_ok, $header_ver_m[1] ?? 'missing' );
	$build_meta_ok = 1 === preg_match( '/content="([0-9]+\.[0-9]+\.[0-9]+)-(?:(?:pbr3d-)?zero-trust|airgap-a2-legacy-w3d|airgap-a2-hub32-w3d|airgap-a2-ux-polish)"/', $source, $build_meta_m )
		&& version_compare( $build_meta_m[1], '1.8.6', '>=' );
	h_assert( 'baked: build meta >= 1.8.6-zero-trust', $build_meta_ok, $build_meta_m[1] ?? 'missing' );
	h_assert( 'baked: fail-closed commerce gate defined', 1 === preg_match( '/function\s+ccpatio_hub_try_filter_(?:closed|commerce_guard)\s*\(/', $source ) );
	h_assert( 'baked: store_api_compat marker', false !== strpos( $source, 'store_api_compat' ) );
	h_assert( 'baked: allow_commerce_downgrade marker', false !== strpos( $source, 'allow_commerce_downgrade' ) );
	h_assert( 'baked: _ccpatio_addons_priced marker', false !== strpos( $source, '_ccpatio_addons_priced' ) );
	h_assert( 'baked: single-qty Arms helper', false !== strpos( $source, 'function ccpatio_hub_addon_is_single_qty' ) );
	h_assert( 'baked: HPOS FeaturesUtil', false !== strpos( $source, 'FeaturesUtil::declare_compatibility' ) && false !== strpos( $source, 'custom_order_tables' ) );
	h_assert( 'baked: cart_checkout_blocks FeaturesUtil', false !== strpos( $source, 'cart_checkout_blocks' ) );
	h_assert( 'baked: <=16s quote timeout markers', false !== strpos( $source, "get_option( 'timeout_sec', 10 )" ) && false !== strpos( $source, "'timeout' => 5" ) );
	h_assert( 'baked: zero $0 error-rate guard', false !== strpos( $source, 'allowZeroRate' ) );
	h_assert( 'baked: Look-Ahead 1.4 hold helpers', false !== strpos( $source, 'function ccpatio_hub_set_ship_hold' ) && false !== strpos( $source, 'ccpatio_last_ship_hold_code' ) && false !== strpos( $source, 'woocommerce_no_shipping_available_html' ) );
	h_assert( 'baked: Look-Ahead 1.4 verified showroom phone', false !== strpos( $source, '480-949-4500' ) );
	h_assert( 'baked: Look-Ahead 2 addon choice contract', false !== strpos( $source, 'ccpatio_addon_choice' ) && false !== strpos( $source, '_ccpatio_selected_addons_v2' ) && false !== strpos( $source, 'function ccpatio_hub_validate_addon_choice' ) );
	h_assert( 'baked: priority 1 unwind + 9999 apply', false !== strpos( $source, 'ccpatio_hub_unwind_hub_addon_delta' ) && false !== strpos( $source, ', 9999, 1 )' ) );
	$named = h_extract_functions( $source, array( 'ccpatio_hub_resolve_finish_sku', 'ccpatio_hub_find_variable_parent_by_title' ) );
	h_assert( 'baked: ccpatio_hub_resolve_finish_sku present', isset( $named['ccpatio_hub_resolve_finish_sku'] ) );
	if ( isset( $named['ccpatio_hub_resolve_finish_sku'] ) ) {
		$fin = $named['ccpatio_hub_resolve_finish_sku'];
		// P1-28: no ambiguous substring binding. Pass 2 is either gone or may only bind ONE word-boundary match.
		$has_pass2    = false !== strpos( $fin, 'Pass 2:' );
		$has_substr   = 1 === preg_match( '/\b(?:stripos|strpos|str_contains)\s*\(\s*\$(?:dn|lower|clean|display)/', $fin );
		$unique_guard = false !== strpos( $fin, '1 === count( $matches )' );
		h_assert( 'baked: finish resolve has no substring fuzzy match (P1-28)', ! $has_substr );
		h_assert( 'baked: finish resolve Pass 2 absent OR unique-match-only', ! $has_pass2 || $unique_guard );
	}
	h_assert( 'baked: ccpatio_hub_find_variable_parent_by_title present', isset( $named['ccpatio_hub_find_variable_parent_by_title'] ) );
	if ( isset( $named['ccpatio_hub_find_variable_parent_by_title'] ) ) {
		$tf = $named['ccpatio_hub_find_variable_parent_by_title'];
		h_assert(
			'baked: title adopt refuses foreign variation SKUs (P1-23)',
			false !== strpos( $tf, '$allowed_child_skus' ) && false !== strpos( $tf, '$foreign = true' )
		);
	}
} else {
	h_assert( 'no baked PHP found: ran against inline isolation copies', 'inline-no-source' === $load_via );
}

/* ------------------------------------------------------------------ */
/* Report                                                              */
/* ------------------------------------------------------------------ */

echo implode( "\n", $results ) . "\n";
echo 'harness_load_mode=' . $load_via . ' php=' . PHP_VERSION . ' assertions=' . count( $results ) . ' failed=' . $failed . "\n";
if ( 0 !== $failed ) {
	echo "V186_HARNESS_FAIL\n";
	exit( 1 );
}
echo "SUITE_C_PHP_OK\n";
echo "V186_HARNESS_OK\n";
exit( 0 );
