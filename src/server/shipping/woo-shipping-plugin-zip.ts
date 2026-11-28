/**
 * Self-contained WordPress shipping bridge plugin ZIP generator.
 * Pure Node zlib + CRC32 PKZIP — no external archive packages.
 */
import { deflateRawSync } from "node:zlib";

const PLUGIN_SLUG = "ccpatio-hub-shipping";
const PHP_PATH = `${PLUGIN_SLUG}/${PLUGIN_SLUG}.php`;
const README_PATH = `${PLUGIN_SLUG}/README.txt`;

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

export const CCPATIO_HUB_SHIPPING_PHP = `<?php
/**
 * Plugin Name: CC Patio Hub Shipping
 * Description: Hub freight quotes (POST /api/shipping/quote) + WooCommerce → CC Patio Hub Sync (1-Click Pull from /api/ecommerce/woo-pull-feed).
 * Version: 1.1.0
 * Author: CC Patio
 * Requires at least: 5.8
 * Requires PHP: 7.4
 * WC requires at least: 6.0
 * Text Domain: ccpatio-hub-shipping
 */

if ( ! defined( 'ABSPATH' ) ) {
        exit;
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
                        $this->method_description = __( 'Live Hub LTL quotes (FedEx + showroom pickup) for TaxJar-accurate checkout.', 'ccpatio-hub-shipping' );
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

                public function init_form_fields() {
                        $this->instance_form_fields = array(
                                'title'                   => array(
                                        'title'   => __( 'Method title', 'ccpatio-hub-shipping' ),
                                        'type'    => 'text',
                                        'default' => __( 'CC Patio Freight', 'ccpatio-hub-shipping' ),
                                ),
                                'hub_url'                 => array(
                                        'title'       => __( 'Hub URL', 'ccpatio-hub-shipping' ),
                                        'type'        => 'text',
                                        'description' => __( 'Base URL for Hub Middleware.', 'ccpatio-hub-shipping' ),
                                        'default'     => 'https://hub.ccpatio.com',
                                        'desc_tip'    => true,
                                ),
                                'shared_secret'           => array(
                                        'title'       => __( 'Shared secret', 'ccpatio-hub-shipping' ),
                                        'type'        => 'password',
                                        'description' => __( 'Sent as X-CCPatio-Shipping-Secret.', 'ccpatio-hub-shipping' ),
                                        'default'     => '',
                                        'desc_tip'    => true,
                                ),
                                'timeout_sec'             => array(
                                        'title'   => __( 'Timeout (seconds)', 'ccpatio-hub-shipping' ),
                                        'type'    => 'number',
                                        'default' => '6',
                                ),
                                'emergency_fallback_cost' => array(
                                        'title'   => __( 'Emergency fallback cost', 'ccpatio-hub-shipping' ),
                                        'type'    => 'price',
                                        'default' => '395.00',
                                ),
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
                                }
                        }

                        if ( empty( $items ) ) {
                                return;
                        }

                        $dest = isset( $package['destination'] ) && is_array( $package['destination'] )
                                ? $package['destination']
                                : array();

                        $req = array(
                                'currency'    => function_exists( 'get_woocommerce_currency' ) ? get_woocommerce_currency() : 'USD',
                                'destination' => array(
                                        'country'     => isset( $dest['country'] ) ? $dest['country'] : 'US',
                                        'state'       => isset( $dest['state'] ) ? $dest['state'] : '',
                                        'postcode'    => isset( $dest['postcode'] ) ? $dest['postcode'] : '',
                                        'city'        => isset( $dest['city'] ) ? $dest['city'] : '',
                                        'address_1'   => isset( $dest['address'] ) ? $dest['address'] : ( isset( $dest['address_1'] ) ? $dest['address_1'] : '' ),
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
                                $hub_url = untrailingslashit( $this->get_option( 'hub_url', 'https://hub.ccpatio.com' ) );
                                $secret  = (string) $this->get_option( 'shared_secret', '' );
                                $timeout = max( 2, (int) $this->get_option( 'timeout_sec', 6 ) );
                                $url     = $hub_url . '/api/shipping/quote';

                                $response = wp_remote_post(
                                        $url,
                                        array(
                                                'timeout' => $timeout,
                                                'headers' => array(
                                                        'Content-Type'              => 'application/json',
                                                        'Accept'                    => 'application/json',
                                                        'X-CCPatio-Shipping-Secret'  => $secret,
                                                ),
                                                'body'    => wp_json_encode( $req ),
                                        )
                                );

                                if ( is_wp_error( $response ) ) {
                                        $fallback = (float) $this->get_option( 'emergency_fallback_cost', '395.00' );
                                        $this->add_rate(
                                                array(
                                                        'id'        => $this->get_rate_id( 'emergency_fallback' ),
                                                        'label'     => __( 'Freight (estimated — Hub unreachable)', 'ccpatio-hub-shipping' ),
                                                        'cost'      => $fallback,
                                                        'taxes'     => '',
                                                        'calc_tax'  => 'per_order',
                                                        'meta_data' => array(
                                                                '_ccpatio_quote_id'         => 'emergency',
                                                                '_ccpatio_pallet_count'     => 1,
                                                                '_ccpatio_total_weight_lbs' => 0,
                                                                '_ccpatio_rate_source'      => 'emergency_fallback',
                                                        ),
                                                )
                                        );
                                        return;
                                }

                                $code = (int) wp_remote_retrieve_response_code( $response );
                                $raw  = wp_remote_retrieve_body( $response );
                                $json = json_decode( $raw, true );
                                if ( $code < 200 || $code >= 300 || ! is_array( $json ) || empty( $json['rates'] ) ) {
                                        $fallback = (float) $this->get_option( 'emergency_fallback_cost', '395.00' );
                                        $this->add_rate(
                                                array(
                                                        'id'        => $this->get_rate_id( 'emergency_fallback' ),
                                                        'label'     => __( 'Freight (estimated — Hub unreachable)', 'ccpatio-hub-shipping' ),
                                                        'cost'      => $fallback,
                                                        'taxes'     => '',
                                                        'calc_tax'  => 'per_order',
                                                        'meta_data' => array(
                                                                '_ccpatio_quote_id'         => 'emergency',
                                                                '_ccpatio_pallet_count'     => 1,
                                                                '_ccpatio_total_weight_lbs' => 0,
                                                                '_ccpatio_rate_source'      => 'emergency_fallback',
                                                        ),
                                                )
                                        );
                                        return;
                                }

                                $body = $json;
                                if ( function_exists( 'WC' ) && WC()->session ) {
                                        WC()->session->set( $cache_key, $body );
                                }
                                set_transient( $cache_key, $body, 900 );
                        }

                        $quote_id     = isset( $body['quoteId'] ) ? (string) $body['quoteId'] : '';
                        $pallet_count = isset( $body['palletSummary']['palletCount'] ) ? (int) $body['palletSummary']['palletCount'] : 0;
                        $total_lbs    = isset( $body['palletSummary']['totalWeightLbs'] ) ? (float) $body['palletSummary']['totalWeightLbs'] : 0;

                        foreach ( $body['rates'] as $rate ) {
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
                        }
                }
        }
}

add_filter( 'woocommerce_shipping_methods', 'ccpatio_hub_shipping_add_method' );

function ccpatio_hub_shipping_add_method( $methods ) {
        if ( class_exists( 'WC_CCPatio_Hub_Shipping_Method' ) ) {
                $methods['ccpatio_hub_shipping'] = 'WC_CCPatio_Hub_Shipping_Method';
        }
        return $methods;
}

/**
 * WooCommerce → CC Patio Hub Sync — 1-Click Pull & Sync importer.
 * Chunked WP AJAX batches; PHP 7.4–8.3 safe.
 */
add_action( 'admin_menu', 'ccpatio_hub_sync_admin_menu' );
add_action( 'wp_ajax_ccpatio_hub_pull_sync', 'ccpatio_hub_pull_sync_ajax' );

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
        return array(
                'hub_url'       => 'https://hub.ccpatio.com',
                'shared_secret' => '',
        );
}

function ccpatio_hub_sync_render_page() {
        if ( ! current_user_can( 'manage_woocommerce' ) ) {
                return;
        }
        $opts = wp_parse_args( get_option( 'ccpatio_hub_sync_settings', array() ), ccpatio_hub_sync_defaults() );
        if ( isset( $_POST['ccpatio_hub_sync_save'] ) && check_admin_referer( 'ccpatio_hub_sync_save' ) ) {
                $opts['hub_url']       = isset( $_POST['hub_url'] ) ? esc_url_raw( wp_unslash( $_POST['hub_url'] ) ) : $opts['hub_url'];
                $opts['shared_secret'] = isset( $_POST['shared_secret'] ) ? sanitize_text_field( wp_unslash( $_POST['shared_secret'] ) ) : '';
                update_option( 'ccpatio_hub_sync_settings', $opts );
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
                        </table>
                        <p><button type="submit" name="ccpatio_hub_sync_save" class="button button-secondary"><?php echo esc_html__( 'Save settings', 'ccpatio-hub-shipping' ); ?></button></p>
                </form>
                <p>
                        <button type="button" class="button button-primary" id="ccpatio-hub-pull-sync-btn"
                                data-nonce="<?php echo esc_attr( wp_create_nonce( 'ccpatio_hub_pull_sync' ) ); ?>">
                                <?php echo esc_html__( 'Pull & Sync Certified Finishes + Products from CC Patio Hub', 'ccpatio-hub-shipping' ); ?>
                        </button>
                </p>
                <pre id="ccpatio-hub-sync-log" style="max-height:320px;overflow:auto;background:#111;color:#eee;padding:12px;"></pre>
        </div>
        <script>
        (function () {
                var btn = document.getElementById('ccpatio-hub-pull-sync-btn');
                var log = document.getElementById('ccpatio-hub-sync-log');
                if (!btn || !log) return;
                btn.addEventListener('click', function () {
                        btn.disabled = true;
                        log.textContent = 'Pulling feed from Hub…\\n';
                        var body = new FormData();
                        body.append('action', 'ccpatio_hub_pull_sync');
                        body.append('nonce', btn.getAttribute('data-nonce'));
                        body.append('offset', '0');
                        fetch(ajaxurl, { method: 'POST', credentials: 'same-origin', body: body })
                                .then(function (r) { return r.json(); })
                                .then(function (json) {
                                        log.textContent += (json && json.data && json.data.message) ? json.data.message : JSON.stringify(json);
                                        btn.disabled = false;
                                })
                                .catch(function (err) {
                                        log.textContent += String(err);
                                        btn.disabled = false;
                                });
                });
        })();
        </script>
        <?php
}

function ccpatio_hub_pull_sync_ajax() {
        if ( ! current_user_can( 'manage_woocommerce' ) ) {
                wp_send_json_error( array( 'message' => 'forbidden' ), 403 );
        }
        check_ajax_referer( 'ccpatio_hub_pull_sync', 'nonce' );
        $opts   = wp_parse_args( get_option( 'ccpatio_hub_sync_settings', array() ), ccpatio_hub_sync_defaults() );
        $hub    = untrailingslashit( $opts['hub_url'] ? $opts['hub_url'] : 'https://hub.ccpatio.com' );
        $secret = (string) $opts['shared_secret'];
        $url    = $hub . '/api/ecommerce/woo-pull-feed';
        $response = wp_remote_get(
                $url,
                array(
                        'timeout' => 45,
                        'headers' => array(
                                'Accept'                   => 'application/json',
                                'X-CCPatio-Shipping-Secret' => $secret,
                        ),
                )
        );
        if ( is_wp_error( $response ) ) {
                wp_send_json_error( array( 'message' => $response->get_error_message() ) );
        }
        $code = (int) wp_remote_retrieve_response_code( $response );
        $json = json_decode( wp_remote_retrieve_body( $response ), true );
        if ( $code < 200 || $code >= 300 || ! is_array( $json ) || empty( $json['ok'] ) ) {
                wp_send_json_error( array( 'message' => 'Hub pull failed HTTP ' . $code ) );
        }
        $created = 0;
        $updated = 0;
        $skus    = isset( $json['flatSkus'] ) && is_array( $json['flatSkus'] ) ? $json['flatSkus'] : array();
        $overwrite = ! empty( $json['overwrite_legacy_media'] );
        foreach ( $skus as $row ) {
                if ( ! is_array( $row ) || empty( $row['globalSku'] ) ) {
                        continue;
                }
                $sku = (string) $row['globalSku'];
                $title = isset( $row['storefrontDisplayTitle'] ) ? (string) $row['storefrontDisplayTitle'] : $sku;
                $existing_id = wc_get_product_id_by_sku( $sku );
                $product = $existing_id ? wc_get_product( $existing_id ) : new WC_Product_Simple();
                if ( ! $product ) {
                        continue;
                }
                $product->set_name( $title );
                $product->set_sku( $sku );
                if ( isset( $row['aluminumMsrp'] ) && is_numeric( $row['aluminumMsrp'] ) ) {
                        $product->set_regular_price( (string) $row['aluminumMsrp'] );
                }
                if ( ! empty( $row['freight'] ) && is_array( $row['freight'] ) ) {
                        if ( isset( $row['freight']['weightLb'] ) ) {
                                $product->set_weight( (string) $row['freight']['weightLb'] );
                        }
                        if ( isset( $row['freight']['lengthIn'] ) ) {
                                $product->set_length( (string) $row['freight']['lengthIn'] );
                        }
                        if ( isset( $row['freight']['widthIn'] ) ) {
                                $product->set_width( (string) $row['freight']['widthIn'] );
                        }
                        if ( isset( $row['freight']['heightIn'] ) ) {
                                $product->set_height( (string) $row['freight']['heightIn'] );
                        }
                }
                if ( ! empty( $row['_ccpatio_katana_variant_id'] ) ) {
                        $product->update_meta_data( '_ccpatio_katana_variant_id', (string) $row['_ccpatio_katana_variant_id'] );
                }
                if ( ! empty( $row['_ccpatio_product_video_url'] ) ) {
                        $product->update_meta_data( '_ccpatio_product_video_url', esc_url_raw( (string) $row['_ccpatio_product_video_url'] ) );
                }
                if ( ! empty( $row['_ccpatio_glb_url'] ) ) {
                        $product->update_meta_data( '_ccpatio_glb_url', esc_url_raw( (string) $row['_ccpatio_glb_url'] ) );
                }
                if ( ! empty( $row['additionalInformation'] ) && is_array( $row['additionalInformation'] ) ) {
                        foreach ( $row['additionalInformation'] as $attr_name => $attr_val ) {
                                if ( null === $attr_val || '' === $attr_val ) {
                                        continue;
                                }
                                $attribute = new WC_Product_Attribute();
                                $attribute->set_name( (string) $attr_name );
                                $attribute->set_options( array( (string) $attr_val ) );
                                $attribute->set_visible( true );
                                $attribute->set_variation( false );
                                $attrs = $product->get_attributes();
                                $attrs[ sanitize_title( (string) $attr_name ) ] = $attribute;
                                $product->set_attributes( $attrs );
                        }
                }
                if ( $overwrite && ! empty( $row['highResImageUrls'] ) && is_array( $row['highResImageUrls'] ) ) {
                        $product->update_meta_data( '_ccpatio_overwrite_legacy_media', '1' );
                }
                $product->save();
                if ( $existing_id ) {
                        $updated++;
                } else {
                        $created++;
                }
        }
        $finishes = isset( $json['finishes32'] ) && is_array( $json['finishes32'] ) ? count( $json['finishes32'] ) : 0;
        wp_send_json_success(
                array(
                        'message' => sprintf(
                                'Synced %d finishes roster + %d created / %d updated products (overwrite_legacy_media=%s).',
                                $finishes,
                                $created,
                                $updated,
                                $overwrite ? 'true' : 'false'
                        ),
                )
        );
}
`;

export const CCPATIO_HUB_SHIPPING_README = `=== CC Patio Hub Shipping ===
Contributors: ccpatio
Requires at least: 5.8
Tested up to: 6.7
Requires PHP: 7.4
Stable tag: 1.1.0
License: Proprietary

Bridges WooCommerce checkout shipping to Hub Middleware (https://hub.ccpatio.com/api/shipping/quote)
AND provides WooCommerce → CC Patio Hub Sync (1-Click Pull & Sync from /api/ecommerce/woo-pull-feed).

== Setup ==
1. Upload and activate this plugin on ccpatiodev2.primeview.com (and production Woo).
2. WooCommerce → Settings → Shipping → add "CC Patio Hub Freight" to your zones.
3. Set Hub URL = https://hub.ccpatio.com
4. Set Shared secret = same value as Hub WOO_SHIPPING_QUOTE_SECRET (or WOOCOMMERCE_WEBHOOK_SECRET).
5. WooCommerce → CC Patio Hub Sync → Pull & Sync Certified Finishes + Products from CC Patio Hub.
6. Enable TaxJar Professional in WooCommerce. Ship-from = Phoenix factory (85043). Nexus = AZ Scottsdale + CA Solana Beach.
7. Do NOT connect QuickBooks Online inside TaxJar — Hub passes exact TaxJar totals into QBO.

== Notes ==
* Taxable LTL freight uses taxes => '' so TaxJar taxes (Subtotal + Shipping).
* $0 showroom pickup uses taxes => false.
* Responses cache 900s in WC session + transient keyed by ccp_ship_{md5}.
* If Hub is unreachable, an emergency fallback rate (default $395) keeps checkout alive.
* Catalog pull respects overwrite_legacy_media when Hub holds certified high-res media.
`;

export function buildCcpatioHubShippingZip(): Buffer {
  const php = Buffer.from(CCPATIO_HUB_SHIPPING_PHP, "utf8");
  const readme = Buffer.from(CCPATIO_HUB_SHIPPING_README, "utf8");
  return buildLocalAndCentral([
    { name: PHP_PATH, data: php },
    { name: README_PATH, data: readme },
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
