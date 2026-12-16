/**
 * Hub -> WordPress W3D swatch push client: HMAC contract parity with the v1.8.22
 * PHP verifier, payload validation parity, and the local dry-run network block.
 */
import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  buildW3dRegistrySubsetPush,
  buildW3dSeedSwatchPush,
  buildW3dSwatchSyncBody,
  computeW3dSwatchSignature,
  normalizeW3dSwatchPush,
  pushW3dSwatchesToWordPress,
  signW3dSwatchSyncRequest,
  W3D_SWATCH_SYNC_PATH,
  W3dSwatchPushValidationError,
  w3dTombstones,
} from "../src/server/shipping/w3d-swatch-hub-push";
import { W3D_SUPABASE_TEXTURE_HOST, W3D_SWATCH_REGISTRY } from "../src/server/shipping/w3d-swatch-registry-v1821";
import { buildCcpatioHubShippingPhp } from "../src/server/shipping/woo-shipping-plugin-zip";

const SECRET = "w3d-push-test-secret";
const php = buildCcpatioHubShippingPhp({ hubUrl: "https://hub.ccpatio.com", sharedSecret: SECRET });
const SUPA_URL = `https://${W3D_SUPABASE_TEXTURE_HOST}/storage/v1/object/public/product-images/finishes/FAB-CAN-TEA/texture-deadbeef.webp`;

function rejects(fn: () => unknown, pattern: RegExp): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(W3dSwatchPushValidationError);
    expect((e as W3dSwatchPushValidationError).errors.join("\n")).toMatch(pattern);
    return;
  }
  throw new Error("expected W3dSwatchPushValidationError");
}

describe("PHP contract (woo-shipping-plugin-zip v1.8.22)", () => {
  it("verifier signs ts.nonce.raw_body with hash_hmac sha256 and the three X-CCPatio headers", () => {
    expect(php).toContain("hash_hmac( 'sha256', $ts . '.' . $nonce . '.' . $raw, $secret )");
    expect(php).toContain("$req->get_header( 'x-ccpatio-timestamp' )");
    expect(php).toContain("$req->get_header( 'x-ccpatio-nonce' )");
    expect(php).toContain("$req->get_header( 'x-ccpatio-signature' )");
    expect(php).toContain("'/w3d-swatches/sync'");
    expect(W3D_SWATCH_SYNC_PATH).toBe("/wp-json/ccpatio-hub/v1/w3d-swatches/sync");
  });

  it("PHP validation limits match the Hub client constants", () => {
    expect(php).toContain("count( $swatches ) > 200");
    expect(php).toContain("strlen( $label ) > 120");
    expect(php).toContain("$scale < 0.25 || $scale > 200.0");
    expect(php).toContain("count( $ids ) > 500");
  });
});

describe("signature", () => {
  it("equals hash_hmac('sha256', ts.'.'.nonce.'.'.raw, secret) as lowercase hex", () => {
    const raw = '{"swatches":[{"label":"Aura","url":"https://www.ccpatio.com/a.jpg","scale":null}]}';
    const expected = createHmac("sha256", SECRET).update(`1765900000.abc123.${raw}`).digest("hex");
    expect(computeW3dSwatchSignature(SECRET, "1765900000", "abc123", raw)).toBe(expected);
    expect(expected).toMatch(/^[0-9a-f]{64}$/);
  });

  it("builds unix-second timestamp, 32-hex nonce and matching headers", () => {
    const signed = signW3dSwatchSyncRequest(SECRET, "{}", { nowMs: 1_765_900_000_999 });
    expect(signed.timestamp).toBe("1765900000");
    expect(signed.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(signed.headers["X-CCPatio-Timestamp"]).toBe("1765900000");
    expect(signed.headers["X-CCPatio-Nonce"]).toBe(signed.nonce);
    expect(signed.headers["X-CCPatio-Signature"]).toBe(
      computeW3dSwatchSignature(SECRET, signed.timestamp, signed.nonce, "{}"),
    );
  });

  it("uses a fresh nonce per request (PHP rejects replays)", () => {
    const a = signW3dSwatchSyncRequest(SECRET, "{}");
    const b = signW3dSwatchSyncRequest(SECRET, "{}");
    expect(a.nonce).not.toBe(b.nonce);
  });

  it("refuses an empty secret", () => {
    expect(() => signW3dSwatchSyncRequest("", "{}")).toThrow(/secret is empty/);
  });
});

describe("payload", () => {
  it("full 32-row seed validates and round-trips the registry", () => {
    const seed = buildW3dSeedSwatchPush();
    expect(seed).toHaveLength(32);
    const rows = normalizeW3dSwatchPush(seed);
    expect(rows).toHaveLength(32);
    expect(rows.map((r) => r.label)).toEqual(W3D_SWATCH_REGISTRY.map((r) => r.label));
  });

  it("serializes Dekton scale as JSON null (not omitted, not 0)", () => {
    const { rawBody } = buildW3dSwatchSyncBody({ swatches: buildW3dRegistrySubsetPush(["Aura"]) });
    const parsed = JSON.parse(rawBody) as { swatches: Array<Record<string, unknown>> };
    expect(parsed.swatches[0]).toHaveProperty("scale", null);
    expect(rawBody).toContain('"scale":null');
  });

  it("accepts an incremental 33rd fabric upsert on the Supabase host", () => {
    const { body } = buildW3dSwatchSyncBody({
      swatches: [{ label: "Canvas Teal", group: "sunbrella", sku: "FAB-CAN-TEA", url: SUPA_URL, scale: 12 }],
      purgeProductIds: [27660, 30749],
    });
    expect(W3D_SWATCH_REGISTRY.some((r) => r.label === "Canvas Teal")).toBe(false);
    expect(body.swatches).toEqual([
      { label: "Canvas Teal", url: SUPA_URL, scale: 12, group: "sunbrella", sku: "FAB-CAN-TEA" },
    ]);
    expect(body.purge_product_ids).toEqual([27660, 30749]);
    expect(body.dry_run).toBeUndefined();
  });

  it("serializes tombstones as exactly { label, removed: true } with no scale/url", () => {
    const rows = normalizeW3dSwatchPush([
      { label: "Crush Ash", removed: true, scale: 0, url: "https://evil.example/x.jpg" },
      ...w3dTombstones(["Rue Coastal"]),
    ]);
    const raw = JSON.stringify(rows);
    expect(rows).toEqual([
      { label: "Crush Ash", removed: true },
      { label: "Rue Coastal", removed: true },
    ]);
    expect(raw).not.toMatch(/scale|url|0\.0/);
  });

  it("rejects hosts outside the allowlist and non-https", () => {
    rejects(
      () => normalizeW3dSwatchPush([{ label: "Canvas Teal", url: "https://evil.example.com/t.jpg", scale: 12 }]),
      /not|https on/,
    );
    rejects(
      () => normalizeW3dSwatchPush([{ label: "Canvas Teal", url: "http://www.ccpatio.com/t.jpg", scale: 12 }]),
      /https on/,
    );
    rejects(
      () => normalizeW3dSwatchPush([{ label: "Canvas Teal", url: "https://www.ccpatio.com.evil.io/t.jpg" }]),
      /https on/,
    );
    rejects(() => normalizeW3dSwatchPush([{ label: "Canvas Teal", scale: 12 }]), /https on/);
  });

  it("rejects bad labels, scales, counts and duplicates", () => {
    const ok = { url: "https://www.ccpatio.com/t.jpg", scale: 12 };
    rejects(() => normalizeW3dSwatchPush([{ ...ok, label: " Aura" }]), /whitespace/);
    rejects(() => normalizeW3dSwatchPush([{ ...ok, label: "canvas teal" }]), /Title Case/);
    rejects(() => normalizeW3dSwatchPush([{ ...ok, label: "A<b>" }]), /control/);
    rejects(() => normalizeW3dSwatchPush([{ ...ok, label: "Tab\tName" }]), /control|Title/);
    rejects(() => normalizeW3dSwatchPush([{ ...ok, label: "X".repeat(121) }]), /120 bytes/);
    rejects(() => normalizeW3dSwatchPush([{ ...ok, label: "Aura", scale: 0.2 }]), /outside/);
    rejects(() => normalizeW3dSwatchPush([{ ...ok, label: "Aura", scale: 201 }]), /outside/);
    rejects(() => normalizeW3dSwatchPush([{ ...ok, label: "Aura", scale: Number.NaN }]), /finite/);
    rejects(() => normalizeW3dSwatchPush([{ ...ok, label: "Aura", scale: "12" }]), /finite/);
    rejects(() => normalizeW3dSwatchPush([{ ...ok, label: "Aura" }, { ...ok, label: "Aura" }]), /duplicate/);
    rejects(() => normalizeW3dSwatchPush([]), /1\.\.200/);
    const many = Array.from({ length: 201 }, (_, i) => ({ ...ok, label: `Fabric ${i}` }));
    rejects(() => normalizeW3dSwatchPush(many), /1\.\.200/);
    rejects(() => buildW3dSwatchSyncBody({ purgeProductIds: [0] }), /positive/);
    rejects(() => buildW3dSwatchSyncBody({}), /nothing to push/);
  });

  it("accepts scale bounds 0.25 and 200", () => {
    const rows = normalizeW3dSwatchPush([
      { label: "Low", url: "https://ccpatio.com/a.jpg", scale: 0.25 },
      { label: "High", url: "https://ccpatio.com/b.jpg", scale: 200 },
    ]);
    expect(rows).toHaveLength(2);
  });
});

describe("pushW3dSwatchesToWordPress", () => {
  it("dry run (default) signs locally and never calls fetch", async () => {
    const fetchImpl = vi.fn();
    const r = await pushW3dSwatchesToWordPress({
      baseUrl: "https://www.ccpatio.com/",
      sharedSecret: SECRET,
      swatches: buildW3dSeedSwatchPush(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(r.mode).toBe("local-dry-run");
    expect(r.posted).toBe(false);
    expect(r.rowCount).toBe(32);
    expect(r.endpoint).toBe("https://www.ccpatio.com/wp-json/ccpatio-hub/v1/w3d-swatches/sync");
    expect(r.request.signature).toBe(
      computeW3dSwatchSignature(SECRET, r.request.timestamp, r.request.nonce, r.request.rawBody),
    );
  });

  it("explicit dryRun: true also blocks the network", async () => {
    const fetchImpl = vi.fn();
    await pushW3dSwatchesToWordPress({
      baseUrl: "https://www.ccpatio.com",
      sharedSecret: SECRET,
      purgeProductIds: [30749],
      dryRun: true,
      remoteDryRun: true,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("validation failure throws before any network call", async () => {
    const fetchImpl = vi.fn();
    await expect(
      pushW3dSwatchesToWordPress({
        baseUrl: "https://www.ccpatio.com",
        sharedSecret: SECRET,
        swatches: [{ label: "Bad", url: "https://evil.example/x.jpg" }],
        dryRun: false,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toBeInstanceOf(W3dSwatchPushValidationError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("remote dry run POSTs the signed raw body with dry_run:true and parses the PHP state", async () => {
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      const h = init.headers as Record<string, string>;
      const raw = init.body as string;
      expect(h["X-CCPatio-Signature"]).toBe(
        computeW3dSwatchSignature(SECRET, h["X-CCPatio-Timestamp"]!, h["X-CCPatio-Nonce"]!, raw),
      );
      expect(JSON.parse(raw).dry_run).toBe(true);
      return new Response(
        JSON.stringify({
          shape: "yardi4",
          persisted: false,
          synced: false,
          ok: true,
          failed: [],
          last_good_hash: "",
          dry_run: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const r = await pushW3dSwatchesToWordPress({
      baseUrl: "https://www.ccpatio.com",
      sharedSecret: SECRET,
      swatches: buildW3dSeedSwatchPush(),
      dryRun: false,
      remoteDryRun: true,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(r.mode).toBe("remote-dry-run");
    expect(r.response?.shape).toBe("yardi4");
    expect(r.error).toBeNull();
  });

  it("surfaces WP_Error bodies on 401/400", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ code: "ccpatio_w3d_hmac_sig", message: "bad signature" }), { status: 401 }),
    );
    const r = await pushW3dSwatchesToWordPress({
      baseUrl: "https://www.ccpatio.com",
      sharedSecret: SECRET,
      purgeProductIds: [30749],
      dryRun: false,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(r.mode).toBe("execute");
    expect(r.error).toBe("HTTP 401 ccpatio_w3d_hmac_sig: bad signature");
  });

  it("rejects a non-https base URL", async () => {
    await expect(
      pushW3dSwatchesToWordPress({ baseUrl: "http://www.ccpatio.com", sharedSecret: SECRET, purgeProductIds: [1] }),
    ).rejects.toThrow(/https/);
  });
});
