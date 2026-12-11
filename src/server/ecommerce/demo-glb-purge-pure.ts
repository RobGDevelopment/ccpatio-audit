/**
 * PR #26 — Pure helpers to identify WordPress plugin demo / placeholder .glb URLs
 * (famous "shish-kebab" / sample viewer assets) so Hub can NULL them safely.
 */

/** Known WP 3D-viewer plugin demo / sample path fragments. */
export const DEMO_GLB_URL_FRAGMENTS = [
  "shish-kebab",
  "shish_kebab",
  "shishkebab",
  "/kebab.glb",
  "kebab.glb",
  "sample.glb",
  "demo.glb",
  "Astronaut.glb",
  "DamagedHelmet",
  "/plugins/woocommerce-product-3d",
  "/plugins/wp-3d-viewer",
  "/plugins/3d-product-configurator",
  "/plugins/product-3d-viewer",
  "w3d-demo",
  "w3d_sample",
  "model-viewer/assets/ShopifyModels",
] as const;

/**
 * Known SHA-256 hashes of plugin demo / non-furniture placeholder GLBs.
 * Populated as forensics discovers them; safe to extend.
 */
export const KNOWN_DEMO_GLB_SHA256 = new Set<string>([
  // Reserved — add confirmed plugin-demo hashes here after forensic capture.
]);

export type DemoGlbUrlSignal = {
  url: string;
  isDemo: boolean;
  reasons: string[];
};

export function normalizeGlbUrl(raw: string | null | undefined): string | null {
  const t = String(raw ?? "").trim();
  return t.length > 0 ? t : null;
}

export function isDemoGlbUrl(raw: string | null | undefined): boolean {
  return classifyDemoGlbUrl(raw).isDemo;
}

export function classifyDemoGlbUrl(raw: string | null | undefined): DemoGlbUrlSignal {
  const url = normalizeGlbUrl(raw) ?? "";
  const reasons: string[] = [];
  if (!url) return { url, isDemo: false, reasons };
  const lower = url.toLowerCase();
  for (const frag of DEMO_GLB_URL_FRAGMENTS) {
    if (lower.includes(frag.toLowerCase())) {
      reasons.push(`url_fragment:${frag}`);
    }
  }
  return { url, isDemo: reasons.length > 0, reasons };
}

export function isKnownDemoGlbHash(
  sha256: string | null | undefined,
  bytes?: number | null,
): boolean {
  // Extremely tiny "models" (< 2KB) are never real furniture GLBs.
  if (bytes != null && Number.isFinite(bytes) && bytes > 0 && bytes < 2048) {
    return true;
  }
  const h = String(sha256 ?? "")
    .trim()
    .toLowerCase();
  if (!h) return false;
  return KNOWN_DEMO_GLB_SHA256.has(h);
}

/**
 * w3d-meta / Woo `_w3d_enabled` disabled (no/0/empty) with a sample/plugin URL
 * → treat as demo placeholder even if Hub still holds a harvested .glb.
 */
export function isDisabledW3dSample(input: {
  w3dEnabled?: string | null;
  w3dModelUrl?: string | null;
  hubGlbUrl?: string | null;
}): boolean {
  const en = String(input.w3dEnabled ?? "")
    .trim()
    .toLowerCase();
  const disabled = en === "" || en === "no" || en === "0" || en === "false" || en === "off";
  if (!disabled) return false;
  const model = normalizeGlbUrl(input.w3dModelUrl);
  if (model && isDemoGlbUrl(model)) return true;
  const hub = normalizeGlbUrl(input.hubGlbUrl);
  return Boolean(hub && isDemoGlbUrl(hub));
}

export type DemoGlbPurgeDecision = {
  shouldNull: boolean;
  reasons: string[];
};

export function shouldPurgeListingDemoGlb(input: {
  model3dGlbUrl?: string | null;
  sha256?: string | null;
  bytes?: number | null;
  w3dEnabled?: string | null;
  w3dModelUrl?: string | null;
}): DemoGlbPurgeDecision {
  const reasons: string[] = [];
  const urlClass = classifyDemoGlbUrl(input.model3dGlbUrl);
  if (urlClass.isDemo) reasons.push(...urlClass.reasons);
  if (isKnownDemoGlbHash(input.sha256, input.bytes)) {
    reasons.push(
      input.sha256
        ? `sha256:${String(input.sha256).slice(0, 12)}`
        : `tiny_bytes:${input.bytes}`,
    );
  }
  if (
    isDisabledW3dSample({
      w3dEnabled: input.w3dEnabled,
      w3dModelUrl: input.w3dModelUrl,
      hubGlbUrl: input.model3dGlbUrl,
    })
  ) {
    reasons.push("w3d_disabled_sample");
  }
  return { shouldNull: reasons.length > 0, reasons };
}

/** Resolve outbound Woo status under the Phase-1 publish gate (never publish later-only). */
export function resolveParentOutboundWooStatus(input: {
  requestedStatus: "publish" | "draft";
  canPublish: boolean;
  phase1RowCount: number;
  suppressStandalone?: boolean;
}): "publish" | "draft" {
  if (input.suppressStandalone) return "draft";
  if (!input.canPublish) return "draft";
  if (input.phase1RowCount <= 0) return "draft";
  return input.requestedStatus === "publish" ? "publish" : "draft";
}
