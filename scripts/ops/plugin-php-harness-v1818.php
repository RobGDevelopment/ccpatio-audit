<?php
/**
 * ccpatio-hub-shipping v1.8.18 storefront render harness (read-only: no network, no database).
 *
 * Includes a baked plugin file under minimal WordPress / WooCommerce stubs and, for each product in a
 * meta snapshot, captures what the plugin itself prints on a single-product page:
 *
 *   --mode=render    wp_head / woocommerce_before_add_to_cart_button / wp_footer output per callback
 *   --mode=filter    elementor/frontend/the_content applied to the Elementor single-product region of
 *                    {html-dir}/{id}.html, written to {html-dir}/{id}.filtered.html
 *   --mode=selfheal  runs ccpatio_hub_v1818_w3d_self_heal() twice against the snapshot meta and reports
 *                    every update_post_meta / option write
 *   --mode=atc       (v1.8.19-rc2) runs the plugin's woocommerce_add_to_cart_validation callbacks for each
 *                    case in --cases=PATH ({"cases":[{"id":1,"name":"x","post":{...}}]}) with $_POST set to
 *                    the case's "post" map; reports pass/fail plus every wc_add_notice() per case. Nothing
 *                    is added to any cart: the harness has no cart, no session and no database.
 *
 *   --isolate=1      (v1.8.19-rc2, render mode only) one PHP process per product id, the way WordPress
 *                    serves one request per page load. Per-request state such as the
 *                    ccpatio_hub_echo_build_meta_once() static therefore resets for every product, so the
 *                    x-ccpatio-hub-build meta renders for every product instead of only the first one.
 *
 *   php plugin-php-harness-v1818.php --plugin=PATH --products=PATH --out=PATH [--mode=render] [--ids=1,2]
 *                                    [--html-dir=DIR] [--isolate=1] [--cases=PATH]
 *
 * products JSON: {"products":[{"id":1,"slug":"x","name":"X","sku":"FIN-..","type":"simple","price":"10",
 *                 "short_description":"","description":"","variations":[],"meta":{"key":"value"}}]}
 * Output: one JSON document. Exit 0 = ran (inspect "errors"), 2 = usage / IO error.
 */

declare(strict_types=1);

if ( PHP_SAPI !== 'cli' ) {
	fwrite( STDERR, "CLI only\n" );
	exit( 2 );
}

$opts = array( 'mode' => 'render', 'plugin' => '', 'products' => '', 'out' => '', 'ids' => '', 'html-dir' => '', 'isolate' => '', 'cases' => '' );
foreach ( array_slice( $argv, 1 ) as $arg ) {
	if ( preg_match( '/^--([a-z-]+)=(.*)$/', $arg, $m ) && array_key_exists( $m[1], $opts ) ) {
		$opts[ $m[1] ] = $m[2];
	} else {
		fwrite( STDERR, "Unknown argument: $arg\n" );
		exit( 2 );
	}
}
foreach ( array( 'plugin', 'products', 'out' ) as $required ) {
	if ( '' === $opts[ $required ] ) {
		fwrite( STDERR, "--$required is required\n" );
		exit( 2 );
	}
}
if ( ! is_readable( $opts['plugin'] ) || ! is_readable( $opts['products'] ) ) {
	fwrite( STDERR, "plugin or products file not readable\n" );
	exit( 2 );
}

$harness_log = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'ccpatio-v1818-harness-' . getmypid() . '.log';
@unlink( $harness_log );
ini_set( 'log_errors', '1' );
ini_set( 'display_errors', '0' );
ini_set( 'error_log', $harness_log );
error_reporting( E_ALL );

$snapshot = json_decode( (string) file_get_contents( $opts['products'] ), true );
if ( ! is_array( $snapshot ) || ! isset( $snapshot['products'] ) || ! is_array( $snapshot['products'] ) ) {
	fwrite( STDERR, "products JSON missing products[]\n" );
	exit( 2 );
}
$GLOBALS['__harness_products'] = array();
$GLOBALS['__harness_meta']     = array();
foreach ( $snapshot['products'] as $row ) {
	$id = (int) $row['id'];
	$GLOBALS['__harness_products'][ $id ] = $row;
	$meta = isset( $row['meta'] ) && is_array( $row['meta'] ) ? $row['meta'] : array();
	$meta['_sku']   = isset( $row['sku'] ) ? (string) $row['sku'] : '';
	$meta['_price'] = isset( $row['price'] ) ? (string) $row['price'] : '';
	$GLOBALS['__harness_meta'][ $id ] = $meta;
}
$GLOBALS['__harness_hooks']   = array();
$GLOBALS['__harness_options'] = array();
$GLOBALS['__harness_writes']  = array();
$GLOBALS['__harness_notices'] = array();
$GLOBALS['__harness_pid']     = 0;

/* ------------------------------------------------------------------ */
/* --isolate=1: one PHP process per product (render mode only)         */
/* ------------------------------------------------------------------ */

if ( '' !== $opts['isolate'] && '0' !== $opts['isolate'] ) {
	if ( 'render' !== $opts['mode'] ) {
		fwrite( STDERR, "--isolate=1 supports --mode=render only\n" );
		exit( 2 );
	}
	$iso_ids = array_keys( $GLOBALS['__harness_products'] );
	if ( '' !== $opts['ids'] ) {
		$iso_ids = array_values( array_filter( array_map( 'intval', explode( ',', $opts['ids'] ) ) ) );
	}
	$merged = array(
		'mode'      => 'render',
		'php'       => PHP_VERSION,
		'plugin'    => basename( $opts['plugin'] ),
		'isolated'  => true,
		'processes' => 0,
		'products'  => array(),
		'errors'    => array(),
	);
	foreach ( $iso_ids as $iso_id ) {
		$child_out = (string) tempnam( sys_get_temp_dir(), 'cch' );
		$child_cmd = array(
			PHP_BINARY,
			__FILE__,
			'--plugin=' . $opts['plugin'],
			'--products=' . $opts['products'],
			'--out=' . $child_out,
			'--mode=render',
			'--ids=' . (int) $iso_id,
		);
		$child_pipes = array();
		$child       = proc_open( $child_cmd, array( 0 => array( 'pipe', 'r' ), 1 => array( 'pipe', 'w' ), 2 => array( 'pipe', 'w' ) ), $child_pipes );
		if ( ! is_resource( $child ) ) {
			$merged['errors'][] = '[isolate] could not start a PHP process for product ' . (int) $iso_id;
			@unlink( $child_out );
			continue;
		}
		fclose( $child_pipes[0] );
		stream_get_contents( $child_pipes[1] );
		fclose( $child_pipes[1] );
		$child_err = trim( (string) stream_get_contents( $child_pipes[2] ) );
		fclose( $child_pipes[2] );
		$child_code = proc_close( $child );
		$merged['processes']++;
		$child_doc = is_readable( $child_out ) ? json_decode( (string) file_get_contents( $child_out ), true ) : null;
		@unlink( $child_out );
		if ( 0 !== $child_code || ! is_array( $child_doc ) || empty( $child_doc['products'] ) || ! is_array( $child_doc['products'] ) ) {
			$merged['errors'][] = '[isolate] product ' . (int) $iso_id . ' exit=' . $child_code . ( '' !== $child_err ? ' ' . $child_err : '' );
			continue;
		}
		foreach ( $child_doc['products'] as $child_row ) {
			$merged['products'][] = $child_row;
		}
		if ( ! empty( $child_doc['errors'] ) && is_array( $child_doc['errors'] ) ) {
			foreach ( $child_doc['errors'] as $child_error ) {
				$merged['errors'][] = '[#' . (int) $iso_id . '] ' . $child_error;
			}
		}
	}
	if ( is_readable( $harness_log ) ) {
		foreach ( array_filter( explode( "\n", (string) file_get_contents( $harness_log ) ) ) as $parent_error ) {
			$merged['errors'][] = '[isolate-parent] ' . $parent_error;
		}
		@unlink( $harness_log );
	}
	file_put_contents( $opts['out'], json_encode( $merged, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE ) );
	echo 'HARNESS_OK mode=render isolated=1 processes=' . $merged['processes'] . ' products=' . count( $merged['products'] ) . ' errors=' . count( $merged['errors'] ) . "\n";
	exit( 0 );
}

/* ------------------------------------------------------------------ */
/* WordPress / WooCommerce stubs                                       */
/* ------------------------------------------------------------------ */

define( 'ABSPATH', sys_get_temp_dir() . DIRECTORY_SEPARATOR );

class WP_Error {
	public function __construct( public string $code = '', public string $message = '' ) {}
	public function get_error_message(): string {
		return $this->message;
	}
}

class WC_Product {
	/** @var array<string,mixed> */
	public array $row;
	public function __construct( array $row ) {
		$this->row = $row;
	}
	public function get_id() {
		return (int) $this->row['id'];
	}
	public function get_sku( $context = 'view' ) {
		return (string) ( $this->row['sku'] ?? '' );
	}
	public function get_price( $context = 'view' ) {
		return (string) ( $this->row['price'] ?? '' );
	}
	public function get_regular_price( $context = 'view' ) {
		return (string) ( $this->row['regular_price'] ?? '' );
	}
	public function get_type() {
		return (string) ( $this->row['type'] ?? 'simple' );
	}
	public function is_type( $type ) {
		return is_array( $type ) ? in_array( $this->get_type(), $type, true ) : $this->get_type() === $type;
	}
	public function get_name( $context = 'view' ) {
		return (string) ( $this->row['name'] ?? '' );
	}
	public function get_title() {
		return $this->get_name();
	}
	public function get_parent_id() {
		return 0;
	}
	public function get_meta( $key, $single = true ) {
		return get_post_meta( $this->get_id(), $key, $single );
	}
	public function get_children() {
		return isset( $this->row['variations'] ) && is_array( $this->row['variations'] ) ? $this->row['variations'] : array();
	}
	public function get_short_description( $context = 'view' ) {
		return (string) ( $this->row['short_description'] ?? '' );
	}
	public function get_description( $context = 'view' ) {
		return (string) ( $this->row['description'] ?? '' );
	}
	public function get_permalink() {
		return (string) ( $this->row['permalink'] ?? '' );
	}
	public function is_purchasable() {
		return true;
	}
	public function is_in_stock() {
		return true;
	}
	public function get_stock_status( $context = 'view' ) {
		return 'instock';
	}
	/** Optional snapshot row key "attributes": {"pa_dekton": [...]} or [{"name":"Dekton"}]; empty when absent. */
	public function get_attributes() {
		$out  = array();
		$attr = isset( $this->row['attributes'] ) && is_array( $this->row['attributes'] ) ? $this->row['attributes'] : array();
		foreach ( $attr as $key => $value ) {
			if ( is_array( $value ) && isset( $value['name'] ) && is_string( $value['name'] ) && ! is_string( $key ) ) {
				$out[ $value['name'] ] = $value;
			} elseif ( is_string( $key ) ) {
				$out[ $key ] = $value;
			}
		}
		return $out;
	}
	public function __call( $name, $args ) {
		return null;
	}
}

function harness_hook_add( $hook, $cb, $prio, $args ) {
	$GLOBALS['__harness_hooks'][ (string) $hook ][ (int) $prio ][] = array( $cb, (int) $args );
	return true;
}
function add_action( $hook, $cb, $prio = 10, $args = 1 ) {
	return harness_hook_add( $hook, $cb, $prio, $args );
}
function add_filter( $hook, $cb, $prio = 10, $args = 1 ) {
	return harness_hook_add( $hook, $cb, $prio, $args );
}
function has_action( $hook, $cb = false ) {
	return ! empty( $GLOBALS['__harness_hooks'][ (string) $hook ] );
}
function has_filter( $hook, $cb = false ) {
	return has_action( $hook, $cb );
}
function remove_action( $hook, $cb = null, $prio = 10 ) {
	return true;
}
function remove_filter( $hook, $cb = null, $prio = 10 ) {
	return true;
}
function remove_all_actions( $hook, $prio = false ) {
	if ( false === $prio ) {
		unset( $GLOBALS['__harness_hooks'][ (string) $hook ] );
	} else {
		unset( $GLOBALS['__harness_hooks'][ (string) $hook ][ (int) $prio ] );
	}
	return true;
}
function remove_all_filters( $hook, $prio = false ) {
	return remove_all_actions( $hook, $prio );
}
function did_action( $hook ) {
	return 0;
}
function doing_action( $hook = null ) {
	return false;
}
function do_action( $hook, ...$args ) {
	$byPrio = $GLOBALS['__harness_hooks'][ (string) $hook ] ?? array();
	ksort( $byPrio );
	foreach ( $byPrio as $cbs ) {
		foreach ( $cbs as $entry ) {
			call_user_func_array( $entry[0], array_slice( $args, 0, max( 0, $entry[1] ) ) );
		}
	}
}
function apply_filters( $hook, $value, ...$args ) {
	$byPrio = $GLOBALS['__harness_hooks'][ (string) $hook ] ?? array();
	ksort( $byPrio );
	foreach ( $byPrio as $cbs ) {
		foreach ( $cbs as $entry ) {
			$value = call_user_func_array( $entry[0], array_slice( array_merge( array( $value ), $args ), 0, max( 1, $entry[1] ) ) );
		}
	}
	return $value;
}
function register_activation_hook( $file, $cb ) {
	return true;
}
function add_shortcode( $tag, $cb ) {
	return true;
}
function shortcode_atts( $defaults, $atts, $tag = '' ) {
	return array_merge( (array) $defaults, (array) $atts );
}
function do_shortcode( $content ) {
	return (string) $content;
}
function register_deactivation_hook( $file, $cb ) {
	return true;
}

function harness_pid() {
	return (int) $GLOBALS['__harness_pid'];
}
function is_product() {
	return harness_pid() > 0;
}
function is_singular( $type = '' ) {
	return harness_pid() > 0;
}
function is_admin() {
	return false;
}
function is_shop() {
	return false;
}
function is_cart() {
	return false;
}
function is_checkout() {
	return false;
}
function is_page( $p = '' ) {
	return false;
}
function is_front_page() {
	return false;
}
function is_feed() {
	return false;
}
function is_preview() {
	return false;
}
function wp_doing_ajax() {
	return false;
}
function wp_doing_cron() {
	return false;
}
function is_user_logged_in() {
	return false;
}
function current_user_can( $cap, ...$args ) {
	return false;
}
function get_the_ID() {
	return harness_pid();
}
function get_queried_object_id() {
	return harness_pid();
}
function get_queried_object() {
	return get_post( harness_pid() );
}
function get_post( $id = null ) {
	$id = null === $id ? harness_pid() : ( is_object( $id ) ? (int) $id->ID : (int) $id );
	if ( ! isset( $GLOBALS['__harness_products'][ $id ] ) ) {
		return null;
	}
	$row = $GLOBALS['__harness_products'][ $id ];
	return (object) array(
		'ID'           => $id,
		'post_type'    => 'product',
		'post_status'  => (string) ( $row['status'] ?? 'publish' ),
		'post_title'   => (string) ( $row['name'] ?? '' ),
		'post_excerpt' => (string) ( $row['short_description'] ?? '' ),
		'post_content' => (string) ( $row['description'] ?? '' ),
		'post_name'    => (string) ( $row['slug'] ?? '' ),
	);
}
function get_post_type( $id = null ) {
	return get_post( $id ) ? 'product' : false;
}
function get_post_status( $id = null ) {
	$p = get_post( $id );
	return $p ? $p->post_status : false;
}
function get_post_meta( $id, $key = '', $single = false ) {
	$meta = $GLOBALS['__harness_meta'][ (int) $id ] ?? array();
	if ( '' === $key ) {
		$all = array();
		foreach ( $meta as $k => $v ) {
			$all[ $k ] = array( is_scalar( $v ) || null === $v ? (string) $v : $v );
		}
		return $all;
	}
	if ( ! array_key_exists( $key, $meta ) ) {
		return $single ? '' : array();
	}
	$v = $meta[ $key ];
	if ( is_bool( $v ) ) {
		$v = $v ? '1' : '';
	} elseif ( is_int( $v ) || is_float( $v ) ) {
		$v = (string) $v;
	}
	return $single ? $v : array( $v );
}
function metadata_exists( $type, $id, $key ) {
	return array_key_exists( $key, $GLOBALS['__harness_meta'][ (int) $id ] ?? array() );
}
function update_post_meta( $id, $key, $value, $prev = '' ) {
	$GLOBALS['__harness_writes'][] = array( 'id' => (int) $id, 'key' => (string) $key, 'value' => $value );
	$GLOBALS['__harness_meta'][ (int) $id ][ $key ] = $value;
	return true;
}
function add_post_meta( $id, $key, $value, $unique = false ) {
	return update_post_meta( $id, $key, $value );
}
function delete_post_meta( $id, $key, $value = '' ) {
	$GLOBALS['__harness_writes'][] = array( 'id' => (int) $id, 'key' => (string) $key, 'value' => '__deleted__' );
	unset( $GLOBALS['__harness_meta'][ (int) $id ][ $key ] );
	return true;
}
function get_option( $name, $default = false ) {
	return array_key_exists( $name, $GLOBALS['__harness_options'] ) ? $GLOBALS['__harness_options'][ $name ] : $default;
}
function add_option( $name, $value = '', $deprecated = '', $autoload = 'yes' ) {
	if ( array_key_exists( $name, $GLOBALS['__harness_options'] ) ) {
		return false;
	}
	$GLOBALS['__harness_options'][ $name ] = $value;
	return true;
}
function update_option( $name, $value, $autoload = null ) {
	$GLOBALS['__harness_options'][ $name ] = $value;
	return true;
}
function delete_option( $name ) {
	unset( $GLOBALS['__harness_options'][ $name ] );
	return true;
}
function wp_parse_args( $args, $defaults = array() ) {
	return array_merge( (array) $defaults, (array) $args );
}
function wc_get_product( $id = 0 ) {
	$id = is_object( $id ) && method_exists( $id, 'get_id' ) ? (int) $id->get_id() : (int) $id;
	return isset( $GLOBALS['__harness_products'][ $id ] ) ? new WC_Product( $GLOBALS['__harness_products'][ $id ] ) : false;
}
function clean_post_cache( $id ) {
	return true;
}
/** Records notices so --mode=atc can report exactly what a shopper would be told. */
function wc_add_notice( $message, $notice_type = 'success', $data = array() ) {
	$GLOBALS['__harness_notices'][] = array( 'type' => (string) $notice_type, 'text' => trim( wp_strip_all_tags( (string) $message ) ) );
}
function wc_delete_product_transients( $id = 0 ) {
	return true;
}

function __( $s, $d = 'default' ) {
	return (string) $s;
}
function _e( $s, $d = 'default' ) {
	echo (string) $s;
}
function _x( $s, $c, $d = 'default' ) {
	return (string) $s;
}
function _n( $single, $plural, $n, $d = 'default' ) {
	return 1 === (int) $n ? (string) $single : (string) $plural;
}
function esc_html( $s ) {
	return htmlspecialchars( (string) $s, ENT_QUOTES, 'UTF-8', false );
}
function esc_attr( $s ) {
	return htmlspecialchars( (string) $s, ENT_QUOTES, 'UTF-8', false );
}
function esc_textarea( $s ) {
	return htmlspecialchars( (string) $s, ENT_QUOTES, 'UTF-8' );
}
function esc_js( $s ) {
	return addslashes( (string) $s );
}
function esc_html__( $s, $d = 'default' ) {
	return esc_html( $s );
}
function esc_attr__( $s, $d = 'default' ) {
	return esc_attr( $s );
}
function esc_html_e( $s, $d = 'default' ) {
	echo esc_html( $s );
}
function esc_attr_e( $s, $d = 'default' ) {
	echo esc_attr( $s );
}
function esc_url( $url ) {
	$url = trim( (string) $url );
	return '' === $url ? '' : str_replace( array( '"', "'", '<', '>' ), array( '%22', '%27', '%3C', '%3E' ), $url );
}
function esc_url_raw( $url ) {
	return esc_url( $url );
}
function sanitize_text_field( $s ) {
	return trim( (string) preg_replace( '/[\r\n\t ]+/', ' ', strip_tags( (string) $s ) ) );
}
function sanitize_textarea_field( $s ) {
	return trim( strip_tags( (string) $s ) );
}
function sanitize_key( $s ) {
	return preg_replace( '/[^a-z0-9_\-]/', '', strtolower( (string) $s ) );
}
function sanitize_title( $s ) {
	return trim( (string) preg_replace( '/[^a-z0-9]+/', '-', strtolower( (string) $s ) ), '-' );
}
function absint( $n ) {
	return abs( (int) $n );
}
function wp_unslash( $v ) {
	return is_string( $v ) ? stripslashes( $v ) : $v;
}
function wp_strip_all_tags( $s, $remove_breaks = false ) {
	$s = (string) preg_replace( '@<(script|style)[^>]*?>.*?</\\1>@si', '', (string) $s );
	$s = strip_tags( $s );
	return trim( $remove_breaks ? (string) preg_replace( '/[\r\n\t ]+/', ' ', $s ) : $s );
}
/** Allows markup, drops script/style + inline handlers; normalizes bare ampersands like kses. */
function wp_kses_post( $s ) {
	$s = (string) preg_replace( '#<(script|style)\b[^>]*>.*?</\1>#is', '', (string) $s );
	$s = (string) preg_replace( '/\son[a-z]+\s*=\s*("[^"]*"|\'[^\']*\'|[^\s>]+)/i', '', $s );
	return (string) preg_replace( '/&(?![a-zA-Z][a-zA-Z0-9]*;|#[0-9]+;|#x[0-9a-fA-F]+;)/', '&amp;', $s );
}
function wp_kses( $s, $allowed = array() ) {
	return wp_kses_post( $s );
}
/** Same contract as core for the inputs the plugin feeds it: block markup passes through, plain text gets <p>. */
function wpautop( $text, $br = true ) {
	$text = str_replace( array( "\r\n", "\r" ), "\n", (string) $text );
	if ( '' === trim( $text ) ) {
		return '';
	}
	if ( preg_match( '/<(?:p|div|ul|ol|li|h[1-6]|table|blockquote|pre|section)\b/i', $text ) ) {
		return trim( $text ) . "\n";
	}
	$out = '';
	foreach ( preg_split( '/\n\s*\n/', trim( $text ) ) as $para ) {
		$para = trim( $para );
		if ( '' === $para ) {
			continue;
		}
		if ( $br ) {
			$para = str_replace( "\n", "<br />\n", $para );
		}
		$out .= '<p>' . $para . "</p>\n";
	}
	return $out;
}
function wp_json_encode( $data, $options = 0, $depth = 512 ) {
	return json_encode( $data, $options, $depth );
}
function home_url( $path = '' ) {
	return 'https://www.ccpatio.com' . ( '' === $path ? '' : '/' . ltrim( (string) $path, '/' ) );
}
function site_url( $path = '' ) {
	return home_url( $path );
}
function admin_url( $path = '' ) {
	return 'https://www.ccpatio.com/wp-admin/' . ltrim( (string) $path, '/' );
}
function plugins_url( $path = '', $file = '' ) {
	return 'https://www.ccpatio.com/wp-content/plugins/ccpatio-hub-shipping/' . ltrim( (string) $path, '/' );
}
function plugin_dir_url( $file ) {
	return plugins_url( '' );
}
function plugin_dir_path( $file ) {
	return dirname( (string) $file ) . '/';
}
function get_permalink( $id = 0 ) {
	$id = (int) ( $id ? ( is_object( $id ) ? $id->ID : $id ) : harness_pid() );
	return (string) ( $GLOBALS['__harness_products'][ $id ]['permalink'] ?? home_url( '/?p=' . $id ) );
}
function get_the_title( $id = 0 ) {
	$id = (int) ( $id ? ( is_object( $id ) ? $id->ID : $id ) : harness_pid() );
	return (string) ( $GLOBALS['__harness_products'][ $id ]['name'] ?? '' );
}
function add_query_arg( ...$args ) {
	if ( is_array( $args[0] ) ) {
		$url = $args[1] ?? '';
		return $url . ( false === strpos( (string) $url, '?' ) ? '?' : '&' ) . http_build_query( $args[0] );
	}
	$url = $args[2] ?? '';
	return $url . ( false === strpos( (string) $url, '?' ) ? '?' : '&' ) . rawurlencode( (string) $args[0] ) . '=' . rawurlencode( (string) $args[1] );
}
function remove_query_arg( $key, $url = '' ) {
	return (string) $url;
}
function trailingslashit( $s ) {
	return rtrim( (string) $s, '/\\' ) . '/';
}
function untrailingslashit( $s ) {
	return rtrim( (string) $s, '/\\' );
}
function wp_create_nonce( $action = -1 ) {
	return 'harness-nonce';
}
function wp_enqueue_script( ...$a ) {
	return true;
}
function wp_enqueue_style( ...$a ) {
	return true;
}
function wp_register_script( ...$a ) {
	return true;
}
function wp_add_inline_script( ...$a ) {
	return true;
}
function wp_localize_script( ...$a ) {
	return true;
}
function wc_price( $amount, $args = array() ) {
	return '<span class="woocommerce-Price-amount amount">$' . number_format( (float) $amount, 2 ) . '</span>';
}
function get_woocommerce_currency_symbol( $c = '' ) {
	return '$';
}
function wp_get_attachment_url( $id ) {
	return '';
}
function wp_get_attachment_image_url( $id, $size = 'thumbnail' ) {
	return '';
}
function get_bloginfo( $show = '' ) {
	return '';
}
function get_locale() {
	return 'en_US';
}
function get_the_terms( $id, $tax ) {
	return false;
}

/* ------------------------------------------------------------------ */
/* Load the plugin                                                     */
/* ------------------------------------------------------------------ */

$plugin_source_lines = file( $opts['plugin'], FILE_IGNORE_NEW_LINES );
require $opts['plugin'];

function harness_callback_label( $cb ): string {
	global $plugin_source_lines;
	if ( is_string( $cb ) ) {
		return $cb;
	}
	if ( $cb instanceof Closure ) {
		$ref  = new ReflectionFunction( $cb );
		$line = (string) ( $plugin_source_lines[ $ref->getStartLine() - 1 ] ?? '' );
		if ( preg_match( "/ccpatio_hub_try_(?:action|filter)(?:_commerce_guard)?\\(\\s*'([a-z0-9_]+)'/", $line, $m ) ) {
			return $m[1];
		}
		return 'closure@' . $ref->getStartLine();
	}
	return is_array( $cb ) ? implode( '::', array_map( 'strval', $cb ) ) : 'callable';
}

function harness_render_hook( string $hook ): array {
	$out    = array();
	$byPrio = $GLOBALS['__harness_hooks'][ $hook ] ?? array();
	ksort( $byPrio );
	foreach ( $byPrio as $prio => $cbs ) {
		foreach ( $cbs as $entry ) {
			ob_start();
			try {
				call_user_func_array( $entry[0], array() );
			} catch ( \Throwable $e ) {
				error_log( '[harness] ' . $hook . ' ' . harness_callback_label( $entry[0] ) . ': ' . $e->getMessage() );
			}
			$html = (string) ob_get_clean();
			$out[] = array( 'priority' => (int) $prio, 'fn' => harness_callback_label( $entry[0] ), 'html' => $html );
		}
	}
	return $out;
}

function harness_set_product( int $id ): void {
	$GLOBALS['__harness_pid'] = $id;
	$GLOBALS['product']       = wc_get_product( $id );
	$GLOBALS['post']          = get_post( $id );
}

$ids = array_keys( $GLOBALS['__harness_products'] );
if ( '' !== $opts['ids'] ) {
	$ids = array_values( array_filter( array_map( 'intval', explode( ',', $opts['ids'] ) ) ) );
}

$result = array( 'mode' => $opts['mode'], 'php' => PHP_VERSION, 'plugin' => basename( $opts['plugin'] ), 'products' => array() );

if ( 'render' === $opts['mode'] ) {
	foreach ( $ids as $id ) {
		harness_set_product( (int) $id );
		$result['products'][] = array(
			'id'         => (int) $id,
			'slug'       => (string) ( $GLOBALS['__harness_products'][ $id ]['slug'] ?? '' ),
			'wp_head'    => harness_render_hook( 'wp_head' ),
			'before_atc' => harness_render_hook( 'woocommerce_before_add_to_cart_button' ),
			'wp_footer'  => harness_render_hook( 'wp_footer' ),
		);
	}
} elseif ( 'filter' === $opts['mode'] ) {
	$dir = rtrim( (string) $opts['html-dir'], '/\\' );
	foreach ( $ids as $id ) {
		$in = $dir . DIRECTORY_SEPARATOR . $id . '.html';
		if ( ! is_readable( $in ) ) {
			$result['products'][] = array( 'id' => (int) $id, 'error' => 'missing html' );
			continue;
		}
		harness_set_product( (int) $id );
		$html  = (string) file_get_contents( $in );
		$mark  = strpos( $html, 'elementor-location-single' );
		$start = false === $mark ? false : strrpos( substr( $html, 0, $mark ), '<div' );
		$foot  = false === $mark ? false : strpos( $html, 'elementor-location-footer', $mark );
		$end   = false === $foot ? strpos( $html, '</body' ) : strrpos( substr( $html, 0, $foot ), '<' );
		if ( false === $start || false === $end || $end <= $start ) {
			$result['products'][] = array( 'id' => (int) $id, 'error' => 'elementor single region not found' );
			continue;
		}
		$region   = substr( $html, $start, $end - $start );
		$filtered = apply_filters( 'elementor/frontend/the_content', $region );
		file_put_contents( $dir . DIRECTORY_SEPARATOR . $id . '.filtered.html', substr( $html, 0, $start ) . $filtered . substr( $html, $end ) );
		$result['products'][] = array(
			'id'          => (int) $id,
			'regionBytes' => strlen( $region ),
			'changed'     => $filtered !== $region,
			'stripped'    => substr_count( (string) $filtered, 'data-ccpatio-stale-stripped' ),
		);
	}
} elseif ( 'selfheal' === $opts['mode'] ) {
	$GLOBALS['__harness_pid'] = 0;
	ccpatio_hub_v1818_w3d_self_heal();
	$first = array( 'writes' => $GLOBALS['__harness_writes'], 'options' => $GLOBALS['__harness_options'] );
	$GLOBALS['__harness_writes'] = array();
	ccpatio_hub_v1818_w3d_self_heal();
	$result['first']  = $first;
	$result['second'] = array( 'writes' => $GLOBALS['__harness_writes'] );
	$result['meta']   = array();
	foreach ( array( 30777, 27660, 30852 ) as $pid ) {
		$w3d = array();
		foreach ( $GLOBALS['__harness_meta'][ $pid ] ?? array() as $k => $v ) {
			if ( 0 === strpos( (string) $k, '_w3d_' ) ) {
				$w3d[ $k ] = $v;
			}
		}
		$result['meta'][ $pid ] = $w3d;
	}
} elseif ( 'atc' === $opts['mode'] ) {
	if ( '' === $opts['cases'] || ! is_readable( $opts['cases'] ) ) {
		fwrite( STDERR, "--mode=atc needs a readable --cases=PATH\n" );
		exit( 2 );
	}
	$case_doc = json_decode( (string) file_get_contents( $opts['cases'] ), true );
	$cases    = is_array( $case_doc ) && isset( $case_doc['cases'] ) && is_array( $case_doc['cases'] ) ? $case_doc['cases'] : array();
	foreach ( $cases as $case ) {
		$case_id = (int) ( $case['id'] ?? 0 );
		if ( ! isset( $GLOBALS['__harness_products'][ $case_id ] ) ) {
			$result['products'][] = array( 'id' => $case_id, 'case' => (string) ( $case['name'] ?? '' ), 'error' => 'unknown product id' );
			continue;
		}
		harness_set_product( $case_id );
		$_POST    = isset( $case['post'] ) && is_array( $case['post'] ) ? $case['post'] : array();
		$_REQUEST = $_POST;
		// 1) The conditional-Dekton validator on its own.
		$GLOBALS['__harness_notices'] = array();
		$dekton_passed  = function_exists( 'ccpatio_hub_validate_conditional_dekton' ) ? (bool) ccpatio_hub_validate_conditional_dekton( true, $case_id, 1 ) : null;
		$dekton_notices = $GLOBALS['__harness_notices'];
		// 2) Every woocommerce_add_to_cart_validation callback the plugin registers, in priority order.
		$GLOBALS['__harness_notices'] = array();
		$chain_passed  = (bool) apply_filters( 'woocommerce_add_to_cart_validation', true, $case_id, 1 );
		$chain_notices = $GLOBALS['__harness_notices'];
		$result['products'][] = array(
			'id'                    => $case_id,
			'slug'                  => (string) ( $GLOBALS['__harness_products'][ $case_id ]['slug'] ?? '' ),
			'case'                  => (string) ( $case['name'] ?? '' ),
			'dektonRequiredMeta'    => function_exists( 'ccpatio_hub_product_dekton_required' ) ? (bool) ccpatio_hub_product_dekton_required( $case_id ) : null,
			'hasBaseDektonChoice'   => function_exists( 'ccpatio_hub_product_has_base_dekton_choice' ) ? (bool) ccpatio_hub_product_has_base_dekton_choice( $case_id ) : null,
			'dektonValidatorPassed' => $dekton_passed,
			'dektonNotices'         => $dekton_notices,
			'chainPassed'           => $chain_passed,
			'chainNotices'          => $chain_notices,
		);
	}
	$_POST                        = array();
	$_REQUEST                     = array();
	$GLOBALS['__harness_notices'] = array();
} else {
	fwrite( STDERR, "Unknown --mode\n" );
	exit( 2 );
}

$result['errors'] = is_readable( $harness_log ) ? array_values( array_filter( explode( "\n", (string) file_get_contents( $harness_log ) ) ) ) : array();
@unlink( $harness_log );
file_put_contents( $opts['out'], json_encode( $result, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE ) );
echo 'HARNESS_OK mode=' . $opts['mode'] . ' products=' . count( $result['products'] ) . ' errors=' . count( $result['errors'] ) . "\n";
exit( 0 );
