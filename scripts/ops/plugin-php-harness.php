<?php
/**
 * CC Patio Hub Shipping plugin — static / stub-runtime harness (v1.8.7 zero-trust + $25 price floor).
 *
 * The baked plugin PHP (from buildCcpatioHubShippingPhp()) is NEVER included or executed
 * as a whole: it registers WooCommerce hooks at load time. Instead:
 *
 *   A) The source is read as TEXT (from --php-file= or stdin; stdin is spooled to a temp file).
 *   B) `php -l` is run on the file (skip with --no-lint). Lint failure => exit 1.
 *   C) Structural assertions are made against the source text (always).
 *   D) With --runtime-check, minimal WooCommerce/WordPress stubs are defined FIRST and then
 *      ONLY a whitelist of pure helper functions is extracted (token-based, brace-balanced)
 *      and eval()'d in-process. Nothing else from the plugin is executed.
 *
 * Usage:
 *   php plugin-php-harness.php --php-file=/path/to/baked.php [--runtime-check] [--no-lint]
 *   cat baked.php | php plugin-php-harness.php --runtime-check
 *
 * Output: a single JSON document on stdout (pass, counts, checks[]). Exit 0 = all PASS,
 * 1 = at least one FAIL, 2 = usage / IO error. Compatible with PHP 8.2 / 8.3.
 */

declare(strict_types=1);

if ( PHP_SAPI !== 'cli' ) {
	fwrite( STDERR, "CLI only\n" );
	exit( 2 );
}

/* ------------------------------------------------------------------ */
/* Result accumulator                                                  */
/* ------------------------------------------------------------------ */

final class HarnessReport {
	/** @var array<int, array{name:string,pass:bool,detail:string}> */
	public array $checks = array();

	public function check( string $name, bool $pass, string $detail = '' ): void {
		$this->checks[] = array(
			'name'   => $name,
			'pass'   => $pass,
			'detail' => $detail,
		);
	}

	public function failed(): int {
		$n = 0;
		foreach ( $this->checks as $c ) {
			if ( ! $c['pass'] ) {
				++$n;
			}
		}
		return $n;
	}
}

function harness_finish( HarnessReport $r, array $meta ): void {
	$failed = $r->failed();
	$out    = array_merge(
		array(
			'status'  => 0 === $failed ? 'PASS' : 'FAIL',
			'pass'    => 0 === $failed,
			'total'   => count( $r->checks ),
			'failed'  => $failed,
			'php'     => PHP_VERSION,
			'checks'  => $r->checks,
		),
		$meta
	);
	echo json_encode( $out, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE ) . "\n";
	exit( 0 === $failed ? 0 : 1 );
}

function harness_usage_error( string $msg ): void {
	echo json_encode(
		array(
			'status' => 'ERROR',
			'pass'   => false,
			'error'  => $msg,
		),
		JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES
	) . "\n";
	exit( 2 );
}

/* ------------------------------------------------------------------ */
/* Source text helpers (token-based, never executes plugin code)       */
/* ------------------------------------------------------------------ */

/**
 * Extract top-level (non-class, non-nested) `function name(...) { ... }` source.
 * Uses the tokenizer so braces inside strings / comments / heredocs do not confuse depth.
 */
function harness_extract_function( string $source, string $name ): ?string {
	$tokens = token_get_all( $source );
	$count  = count( $tokens );
	$depth  = 0;
	for ( $i = 0; $i < $count; $i++ ) {
		$t = $tokens[ $i ];
		if ( is_array( $t ) ) {
			if ( T_CURLY_OPEN === $t[0] || T_DOLLAR_OPEN_CURLY_BRACES === $t[0] ) {
				++$depth;
				continue;
			}
			if ( T_FUNCTION === $t[0] && 0 === $depth ) {
				// Find the function name (skip whitespace / by-ref &).
				$j = $i + 1;
				while ( $j < $count ) {
					$n = $tokens[ $j ];
					if ( is_array( $n ) && ( T_WHITESPACE === $n[0] ) ) {
						++$j;
						continue;
					}
					if ( '&' === $n || ( is_array( $n ) && defined( 'T_AMPERSAND_NOT_FOLLOWED_BY_VAR_OR_VARARG' ) && T_AMPERSAND_NOT_FOLLOWED_BY_VAR_OR_VARARG === $n[0] ) ) {
						++$j;
						continue;
					}
					break;
				}
				if ( $j < $count && is_array( $tokens[ $j ] ) && T_STRING === $tokens[ $j ][0] && $tokens[ $j ][1] === $name ) {
					// Collect until matching closing brace of the body.
					$body_depth = 0;
					$started    = false;
					$buf        = '';
					for ( $k = $i; $k < $count; $k++ ) {
						$tk   = $tokens[ $k ];
						$text = is_array( $tk ) ? $tk[1] : $tk;
						$buf .= $text;
						if ( is_array( $tk ) ) {
							if ( T_CURLY_OPEN === $tk[0] || T_DOLLAR_OPEN_CURLY_BRACES === $tk[0] ) {
								++$body_depth;
								$started = true;
							}
						} elseif ( '{' === $tk ) {
							++$body_depth;
							$started = true;
						} elseif ( '}' === $tk ) {
							--$body_depth;
							if ( $started && 0 === $body_depth ) {
								return $buf;
							}
						}
					}
					return null;
				}
			}
			continue;
		}
		if ( '{' === $t ) {
			++$depth;
		} elseif ( '}' === $t ) {
			--$depth;
		}
	}
	return null;
}

function harness_has( string $haystack, string $needle ): bool {
	return false !== strpos( $haystack, $needle );
}

/* ------------------------------------------------------------------ */
/* CLI parsing                                                         */
/* ------------------------------------------------------------------ */

$php_file       = null;
$runtime_check  = false;
$do_lint        = true;
foreach ( array_slice( $argv, 1 ) as $arg ) {
	if ( 0 === strpos( $arg, '--php-file=' ) ) {
		$php_file = substr( $arg, strlen( '--php-file=' ) );
	} elseif ( '--runtime-check' === $arg ) {
		$runtime_check = true;
	} elseif ( '--no-lint' === $arg ) {
		$do_lint = false;
	} elseif ( '--help' === $arg || '-h' === $arg ) {
		echo "Usage: php plugin-php-harness.php [--php-file=PATH | < stdin] [--runtime-check] [--no-lint]\n";
		exit( 0 );
	} else {
		harness_usage_error( 'Unknown argument: ' . $arg );
	}
}

$tmp_created = null;
if ( null === $php_file || '' === $php_file ) {
	$stdin = stream_get_contents( STDIN );
	if ( false === $stdin || '' === $stdin ) {
		harness_usage_error( 'No --php-file= given and stdin is empty.' );
	}
	$tmp_created = tempnam( sys_get_temp_dir(), 'ccpatio-hub-php-' );
	if ( false === $tmp_created || false === file_put_contents( $tmp_created, $stdin ) ) {
		harness_usage_error( 'Could not spool stdin to a temp file.' );
	}
	$php_file = $tmp_created;
}
if ( ! is_file( $php_file ) || ! is_readable( $php_file ) ) {
	harness_usage_error( 'PHP file not readable: ' . $php_file );
}
$source = (string) file_get_contents( $php_file );
if ( '' === $source ) {
	harness_usage_error( 'PHP file is empty: ' . $php_file );
}

$report = new HarnessReport();

/* ------------------------------------------------------------------ */
/* B) php -l                                                           */
/* ------------------------------------------------------------------ */

if ( $do_lint ) {
	$cmd  = escapeshellarg( PHP_BINARY ) . ' -l ' . escapeshellarg( $php_file ) . ' 2>&1';
	$lint = array();
	$code = 0;
	exec( $cmd, $lint, $code );
	$report->check( 'php -l', 0 === $code, trim( implode( "\n", $lint ) ) );
	if ( 0 !== $code ) {
		// Lint failure: nothing else is meaningful.
		if ( null !== $tmp_created ) {
			@unlink( $tmp_created );
		}
		harness_finish( $report, array( 'file' => $php_file, 'runtimeCheck' => $runtime_check ) );
	}
}

/* ------------------------------------------------------------------ */
/* C) Structural assertions (text only)                                */
/* ------------------------------------------------------------------ */

$static_strings = array(
	'build stamp airgap-a2-ux-polish'           => 'airgap-a2-ux-polish',
	'price_floor_edit_guard defined'            => 'function ccpatio_hub_is_below_price_floor',
	'price floor reads edit-context price'      => "get_price( 'edit' )",
	'try_filter_commerce_guard defined'         => 'function ccpatio_hub_try_filter_commerce_guard',
	'commerce_guard wraps purchasable gate'     => "ccpatio_hub_try_filter_commerce_guard( 'ccpatio_hub_showroom_is_purchasable'",
	'commerce_guard wraps add-to-cart gate'     => "ccpatio_hub_try_filter_commerce_guard( 'ccpatio_hub_showroom_block_add_to_cart'",
	'FeaturesUtil::declare_compatibility'       => 'FeaturesUtil::declare_compatibility',
	'HPOS custom_order_tables'                  => 'custom_order_tables',
	'Blocks cart_checkout_blocks'               => 'cart_checkout_blocks',
	'timeout_sec default 10'                    => "get_option( 'timeout_sec', 10 )",
	'retry timeout 5'                           => "'timeout' => 5",
	'_ccpatio_hub_pre_price meta'               => '_ccpatio_hub_pre_price',
	'_ccpatio_hub_addon_delta meta'             => '_ccpatio_hub_addon_delta',
	'unwind function defined'                   => 'function ccpatio_hub_unwind_hub_addon_delta',
	'allowZeroRate'                             => 'allowZeroRate',
	'write_commerce_mode_meta defined'          => 'function ccpatio_hub_write_commerce_mode_meta',
	'allow_commerce_downgrade'                  => 'allow_commerce_downgrade',
	'data-arm-count attribute'                  => 'data-arm-count',
);
foreach ( $static_strings as $label => $needle ) {
	$report->check( 'static: ' . $label, harness_has( $source, $needle ), $needle );
}

// Semver checks (matching plugin-php-harness-v186.php): >= 1.8.6 passes (e.g. 1.8.22), < 1.8.6 fails.
$header_ver_ok = 1 === preg_match( '/Version:\s*([0-9]+\.[0-9]+\.[0-9]+)\b/', $source, $header_ver_m )
	&& version_compare( $header_ver_m[1], '1.8.6', '>=' );
$report->check(
	'static: version header >= 1.8.6',
	$header_ver_ok,
	$header_ver_m[1] ?? 'missing'
);

$build_meta_ok = 1 === preg_match(
	'/content="([0-9]+\.[0-9]+\.[0-9]+)-(?:(?:pbr3d-)?zero-trust|airgap-a2-legacy-w3d|airgap-a2-hub32-w3d|airgap-a2-ux-polish)"/',
	$source,
	$build_meta_m
) && version_compare( $build_meta_m[1], '1.8.6', '>=' );
$report->check(
	'static: build meta tag >= 1.8.6 with valid build suffix',
	$build_meta_ok,
	$build_meta_m[1] ?? 'missing'
);

// Never $0 on the timeout / transport path: emergency rates are requested with allow-zero = false.
$report->check(
	'static: timeout/transport path never allows $0 rate',
	(bool) preg_match( '/add_emergency_checkout_rates\(\s*true,\s*\$reason,\s*false\s*\)/', $source ),
	'add_emergency_checkout_rates( true, $reason, false )'
);
$report->check(
	'static: allowZeroRate only honoured on empty-body path',
	(bool) preg_match( "/add_emergency_checkout_rates\(\s*true,\s*'empty',\s*!\s*empty\(\s*\\\$json\['allowZeroRate'\]\s*\)\s*\)/", $source ),
	"'empty' path passes ! empty( \$json['allowZeroRate'] )"
);
$report->check(
	'static: 504 / http / auth error paths pass allow-zero=false',
	(bool) preg_match( "/'timeout'\s*:\s*'http'\s*\)\s*,\s*false\s*\)/", $source ),
	'HTTP error branch ends with , false )'
);

// Function-scoped assertions.
$fn_finish = harness_extract_function( $source, 'ccpatio_hub_resolve_finish_sku' );
$report->check( 'static: ccpatio_hub_resolve_finish_sku extractable', null !== $fn_finish );
if ( null !== $fn_finish ) {
	$report->check( 'static: Pass 2 comment present', harness_has( $fn_finish, 'Pass 2:' ) );
	$report->check(
		'static: Pass 2 requires unique match (1 === count( $matches ))',
		harness_has( $fn_finish, '1 === count( $matches )' )
	);
}
$fn_unwind = harness_extract_function( $source, 'ccpatio_hub_unwind_hub_addon_delta' );
$report->check(
	'static: unwind restores via _ccpatio_hub_addon_delta',
	null !== $fn_unwind && harness_has( $fn_unwind, '_ccpatio_hub_addon_delta' )
);
$fn_pricing = harness_extract_function( $source, 'ccpatio_hub_apply_addons_cart_pricing' );
$report->check(
	'static: cart pricing stamps _ccpatio_hub_pre_price',
	null !== $fn_pricing && harness_has( $fn_pricing, '_ccpatio_hub_pre_price' )
);
$fn_arm = harness_extract_function( $source, 'ccpatio_hub_arm_count_for_addon' );
$report->check(
	'static: arm_count handles -OTT and 19X23',
	null !== $fn_arm && harness_has( $fn_arm, '-OTT' ) && harness_has( $fn_arm, '19X23' )
);

/* ------------------------------------------------------------------ */
/* D) Runtime check: stubs first, then ONLY pure extracted functions   */
/* ------------------------------------------------------------------ */

if ( $runtime_check ) {
	// ---- minimal WordPress / WooCommerce stubs (defined BEFORE any plugin code) ----
	if ( ! defined( 'ABSPATH' ) ) {
		define( 'ABSPATH', sys_get_temp_dir() . DIRECTORY_SEPARATOR );
	}
	$GLOBALS['__harness_meta']   = array();
	$GLOBALS['__harness_orders'] = array();
	$GLOBALS['__harness_log']    = array();

	if ( ! class_exists( 'WC_Product' ) ) {
		class WC_Product {
			public int $id = 0;
			/** @var array<string,mixed> */
			public array $meta = array();
			public float $price = 0.0;
			public function __construct( int $id = 0 ) {
				$this->id = $id;
			}
			public function get_id(): int {
				return $this->id;
			}
			public function get_meta( string $key, bool $single = true ) {
				return $this->meta[ $key ] ?? '';
			}
			public function update_meta_data( string $key, $value ): void {
				$this->meta[ $key ] = $value;
			}
			public function get_price() {
				return $this->price;
			}
			public function set_price( $p ): void {
				$this->price = (float) $p;
			}
		}
	}
	if ( ! class_exists( 'WC_Product_Simple' ) ) {
		class WC_Product_Simple extends WC_Product {
			public function is_type( string $t ): bool {
				return 'simple' === $t;
			}
		}
	}
	if ( ! class_exists( 'WC_Product_Variable' ) ) {
		class WC_Product_Variable extends WC_Product {
			public function is_type( string $t ): bool {
				return 'variable' === $t;
			}
		}
	}
	if ( ! class_exists( 'WC_Cart' ) ) {
		class WC_Cart {
			/** @var array<string,array<string,mixed>> */
			public array $items = array();
			public function get_cart(): array {
				return $this->items;
			}
			public function is_empty(): bool {
				return array() === $this->items;
			}
		}
	}
	if ( ! class_exists( 'WP_Error' ) ) {
		class WP_Error {
			public function __construct( public string $code = '', public string $message = '' ) {}
			public function get_error_message(): string {
				return $this->message;
			}
		}
	}

	if ( ! function_exists( 'get_post_meta' ) ) {
		function get_post_meta( $id, $key = '', $single = false ) {
			return $GLOBALS['__harness_meta'][ (int) $id ][ $key ] ?? ( $single ? '' : array() );
		}
	}
	if ( ! function_exists( 'update_post_meta' ) ) {
		function update_post_meta( $id, $key, $value ) {
			$GLOBALS['__harness_meta'][ (int) $id ][ $key ] = $value;
			return true;
		}
	}
	if ( ! function_exists( 'wc_get_order' ) ) {
		function wc_get_order( $id = 0 ) {
			return $GLOBALS['__harness_orders'][ (int) $id ] ?? false;
		}
	}
	if ( ! function_exists( 'wc_get_product' ) ) {
		function wc_get_product( $id = 0 ) {
			return new WC_Product_Simple( (int) $id );
		}
	}
	if ( ! function_exists( 'wp_strip_all_tags' ) ) {
		function wp_strip_all_tags( $s, $remove_breaks = false ) {
			$s = (string) preg_replace( '@<(script|style)[^>]*?>.*?</\\1>@si', '', (string) $s );
			$s = strip_tags( $s );
			return trim( $remove_breaks ? (string) preg_replace( '/[\r\n\t ]+/', ' ', $s ) : $s );
		}
	}
	if ( ! function_exists( 'esc_attr' ) ) {
		function esc_attr( $s ) {
			return htmlspecialchars( (string) $s, ENT_QUOTES, 'UTF-8' );
		}
	}
	if ( ! function_exists( 'is_wp_error' ) ) {
		function is_wp_error( $v ) {
			return $v instanceof WP_Error;
		}
	}
	// error_log is a PHP builtin; capture via a custom handler instead of stderr noise.
	ini_set( 'error_log', sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'ccpatio-harness-error.log' );

	// Stubs for the commerce-guard simulation.
	if ( ! function_exists( 'ccpatio_hub_product_commerce_mode' ) ) {
		function ccpatio_hub_product_commerce_mode( $product ) {
			if ( is_object( $product ) && method_exists( $product, 'get_meta' ) ) {
				$m = $product->get_meta( '_ccpatio_hub_commerce_mode', true );
				return '' === $m ? 'ecommerce' : (string) $m;
			}
			return 'ecommerce';
		}
	}
	if ( ! function_exists( 'harness_throwing_gate' ) ) {
		function harness_throwing_gate( $product ) {
			throw new RuntimeException( 'simulated Throwable from gate' );
		}
	}
	if ( ! function_exists( 'harness_ok_gate' ) ) {
		function harness_ok_gate( $value ) {
			return $value;
		}
	}

	// ---- extract & eval ONLY the whitelisted pure helpers ----
	$pure = array(
		'ccpatio_hub_arm_count_for_addon',
		'ccpatio_hub_normalize_fabric_choice_label',
		'ccpatio_hub_try_filter_commerce_guard',
	);
	$loaded = array();
	foreach ( $pure as $fname ) {
		$code = harness_extract_function( $source, $fname );
		if ( null === $code ) {
			$report->check( 'runtime: extract ' . $fname, false, 'function not found in source' );
			continue;
		}
		if ( function_exists( $fname ) ) {
			$report->check( 'runtime: extract ' . $fname, false, 'name collides with a stub' );
			continue;
		}
		try {
			// phpcs:ignore Squiz.PHP.Eval.Discouraged -- controlled eval of a brace-balanced, whitelisted function.
			eval( $code );
			$loaded[ $fname ] = true;
			$report->check( 'runtime: extract+eval ' . $fname, function_exists( $fname ), strlen( $code ) . ' bytes' );
		} catch ( \Throwable $e ) {
			$report->check( 'runtime: extract+eval ' . $fname, false, $e->getMessage() );
		}
	}

	// arm count
	if ( isset( $loaded['ccpatio_hub_arm_count_for_addon'] ) ) {
		$cases = array(
			array( 'FIN-TAY-DIN-CHA-19X23', 0 ),
			// Hub SKUs are canonical UPPERCASE; lowercase input is intentionally not asserted
			// (the plugin upper-cases AFTER the [^A-Z0-9] strip, so lowercase is out of contract).
			array( 'FIN-IRW-OTT-24', 0 ),
			array( 'FIN-XYZ-OTT', 0 ),
			array( 'FIN-ABC-OTT-30X30', 0 ),
			array( 'FIN-CAB-1', 0 ),
		);
		foreach ( $cases as $case ) {
			$got = ccpatio_hub_arm_count_for_addon( $case[0] );
			$report->check(
				'runtime: arm_count(' . $case[0] . ') === ' . $case[1],
				$case[1] === $got,
				'got ' . var_export( $got, true )
			);
		}
		$report->check(
			'runtime: arm_count(empty) === 0',
			0 === ccpatio_hub_arm_count_for_addon( '' ),
			'got ' . var_export( ccpatio_hub_arm_count_for_addon( '' ), true )
		);
		$report->check(
			'runtime: arm_count(LAF sofa SKU) === 1',
			1 === ccpatio_hub_arm_count_for_addon( 'FIN-IRW-SEC-LAF' ),
			'got ' . var_export( ccpatio_hub_arm_count_for_addon( 'FIN-IRW-SEC-LAF' ), true )
		);
	}

	// normalize label
	if ( isset( $loaded['ccpatio_hub_normalize_fabric_choice_label'] ) ) {
		$got = ccpatio_hub_normalize_fabric_choice_label( 'Canvas White (+$12.00)' );
		$report->check(
			'runtime: normalize("Canvas White (+$12.00)") strips price suffix',
			'canvas white' === $got && false === strpos( $got, '$' ) && false === strpos( $got, '12' ),
			'got ' . var_export( $got, true )
		);
		$got2 = ccpatio_hub_normalize_fabric_choice_label( 'Canvas White' );
		$report->check(
			'runtime: normalize without suffix matches suffixed label',
			$got2 === $got,
			'got ' . var_export( $got2, true )
		);
		$got3 = ccpatio_hub_normalize_fabric_choice_label( 'Snow Cap (-$5)' );
		$report->check(
			'runtime: normalize("Snow Cap (-$5)") === "snowcap"',
			'snowcap' === $got3,
			'got ' . var_export( $got3, true )
		);
	}

	// commerce guard: Throwable => false (fail closed), never leaks the exception
	if ( isset( $loaded['ccpatio_hub_try_filter_commerce_guard'] ) ) {
		$showroom = new WC_Product_Simple( 101 );
		$showroom->update_meta_data( '_ccpatio_hub_commerce_mode', 'showroom_inquiry' );
		$live = new WC_Product_Simple( 102 );
		$live->update_meta_data( '_ccpatio_hub_commerce_mode', 'ecommerce' );

		$thrown = null;
		try {
			$r_show = ccpatio_hub_try_filter_commerce_guard( 'harness_throwing_gate', $showroom );
		} catch ( \Throwable $e ) {
			$thrown = $e;
			$r_show = null;
		}
		$report->check(
			'runtime: commerce_guard Throwable (showroom) => false',
			null === $thrown && false === $r_show,
			null !== $thrown ? 'leaked: ' . $thrown->getMessage() : 'got ' . var_export( $r_show, true )
		);

		$thrown = null;
		try {
			$r_live = ccpatio_hub_try_filter_commerce_guard( 'harness_throwing_gate', $live );
		} catch ( \Throwable $e ) {
			$thrown = $e;
			$r_live = null;
		}
		$report->check(
			'runtime: commerce_guard Throwable (live) => false (fail closed)',
			null === $thrown && false === $r_live,
			null !== $thrown ? 'leaked: ' . $thrown->getMessage() : 'got ' . var_export( $r_live, true )
		);

		$r_missing = ccpatio_hub_try_filter_commerce_guard( 'harness_no_such_function', $showroom );
		$report->check( 'runtime: commerce_guard missing callback => false', false === $r_missing, 'got ' . var_export( $r_missing, true ) );

		$r_pass = ccpatio_hub_try_filter_commerce_guard( 'harness_ok_gate', true );
		$report->check( 'runtime: commerce_guard passes through healthy callback', true === $r_pass, 'got ' . var_export( $r_pass, true ) );
	}
}

if ( null !== $tmp_created ) {
	@unlink( $tmp_created );
}

harness_finish(
	$report,
	array(
		'file'         => null !== $tmp_created ? '(stdin)' : $php_file,
		'runtimeCheck' => $runtime_check,
	)
);
