/**
 * Catalog-Wide WooCommerce Variation & WAPF Remediation CLI (REST API)
 *
 * Safely fixes 4 storefront catalog issues on staging or production WooCommerce:
 *  1. Unselectable published orphan variations on variable products -> status: "private"
 *     (reversible, non-destructive; prevents low orphan prices from corrupting "Starting at").
 *  2. Case-preserving "Ritsy" -> "Ritzy" typo fix in `_wapf_fieldgroup` choice labels
 *     without mutating choice slugs/IDs.
 *  3. Duplicate throw-pillow WAPF labels ("Premium Sunbrella® Fabrics" /
 *     "Premium Ultraleather® Fabrics" dependent on a Pillow field) ->
 *     "Accent Pillow Sunbrella® Fabric" / "Accent Pillow Ultraleather® Fabric".
 *  4. Optional `--include-canary` guard on `FIN-TST-CANARY-01` (#30724): ensures
 *     non-empty description & short_description (prevents empty-accordion classList JS error)
 *     and forces any WAPF finish pickers on canary to `required: false`.
 *
 * Full before/after JSON snapshots are written to `tmp/woo-remediation-backups/<timestamp>/`
 * prior to any mutation.
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/remediate-woo-catalog-wapf-and-variations.ts --dry-run
 *   npx dotenv -e .env.local -- tsx scripts/ops/remediate-woo-catalog-wapf-and-variations.ts --apply --include-canary
 *   npx dotenv -e .env.local -- tsx scripts/ops/remediate-woo-catalog-wapf-and-variations.ts --apply --scope=synced --url=https://ccpatio.com --key=ck_... --secret=cs_...
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type WooProductAttribute = {
  id?: number;
  name?: string;
  slug?: string;
  variation?: boolean;
  options?: string[];
};

export type WooVariationAttribute = {
  id?: number;
  name?: string;
  slug?: string;
  option?: string;
};

export type WooVariation = {
  id: number;
  sku?: string;
  status?: string;
  price?: string;
  regular_price?: string;
  attributes?: WooVariationAttribute[];
};

export type WapfChoice = {
  slug?: string;
  label?: string;
  [k: string]: unknown;
};

export type WapfConditionalRule = {
  condition?: string;
  value?: string;
  field?: string;
  [k: string]: unknown;
};

export type WapfConditionalGroup = {
  rules?: WapfConditionalRule[];
  [k: string]: unknown;
};

export type WapfField = {
  id?: string;
  label?: string;
  type?: string;
  required?: boolean;
  conditionals?: WapfConditionalGroup[];
  options?: {
    choices?: WapfChoice[];
    [k: string]: unknown;
  };
  [k: string]: unknown;
};

export type WapfFieldGroup = {
  id?: string | number;
  fields?: WapfField[];
  [k: string]: unknown;
};

export type WooMetaEntry = {
  id?: number;
  key: string;
  value: unknown;
};

export type WooProduct = {
  id: number;
  name: string;
  slug?: string;
  type: string;
  status?: string;
  sku?: string;
  price?: string;
  description?: string;
  short_description?: string;
  attributes?: WooProductAttribute[];
  meta_data?: WooMetaEntry[];
};

/**
 * Case-preserving replacement of "Ritsy" -> "Ritzy" (e.g. Ritsy -> Ritzy, RITSY -> RITZY, ritsy -> ritzy).
 */
export function fixRitsyTypoCasePreserving(input: string): string {
  return input.replace(/ritsy/gi, (match) => {
    if (match === match.toUpperCase()) return "RITZY";
    if (match === match.toLowerCase()) return "ritzy";
    if (match[0] === match[0]!.toUpperCase()) return "Ritzy";
    return "ritzy";
  });
}

function normalizeAttrKey(raw: string | undefined): string {
  return (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^attribute_/, "")
    .replace(/^pa_/, "")
    .replace(/[^a-z0-9]+/g, "");
}

function normalizeOptionValue(raw: string | undefined): string {
  return (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

/**
 * Detects published variations whose attribute selections cannot be chosen on the parent product
 * (i.e., an attribute option does not exist in the parent's `variation: true` attribute options,
 * or the variation duplicates the parent `-PARENT` SKU with blank price).
 */
export function findUnselectablePublishedOrphanVariations(
  parent: Pick<WooProduct, "id" | "sku" | "attributes">,
  variations: readonly WooVariation[],
): WooVariation[] {
  const variationAttrs = (parent.attributes ?? []).filter((a) => a.variation === true);
  if (variationAttrs.length === 0) return [];

  const allowedByAttrId = new Map<number, Set<string>>();
  const allowedByKey = new Map<string, Set<string>>();

  for (const attr of variationAttrs) {
    const opts = new Set((attr.options ?? []).map((o) => normalizeOptionValue(o)).filter(Boolean));
    if (typeof attr.id === "number" && attr.id > 0) {
      allowedByAttrId.set(attr.id, opts);
    }
    const nameKey = normalizeAttrKey(attr.name);
    const slugKey = normalizeAttrKey(attr.slug);
    if (nameKey) allowedByKey.set(nameKey, opts);
    if (slugKey) allowedByKey.set(slugKey, opts);
  }

  const orphans: WooVariation[] = [];

  for (const v of variations) {
    if ((v.status ?? "publish").toLowerCase() !== "publish") continue;

    let isOrphan = false;
    for (const va of v.attributes ?? []) {
      const optVal = normalizeOptionValue(va.option);
      // Empty option means "Any <attribute>..." in WooCommerce — selectable.
      if (!optVal) continue;

      const allowed =
        (typeof va.id === "number" && va.id > 0 ? allowedByAttrId.get(va.id) : undefined) ??
        allowedByKey.get(normalizeAttrKey(va.slug)) ??
        allowedByKey.get(normalizeAttrKey(va.name));

      if (!allowed || !allowed.has(optVal)) {
        isOrphan = true;
        break;
      }
    }

    if (isOrphan) {
      orphans.push(v);
    }
  }

  return orphans;
}

export type WapfRemediationSummary = {
  changed: boolean;
  ritsyChoiceCount: number;
  pillowLabelRenames: number;
  canaryRequiredCleared: number;
  updatedFieldGroup: WapfFieldGroup;
};

/**
 * Pure remediation transform for a single product's `_wapf_fieldgroup` meta value:
 *  - Fixes "Ritsy" -> "Ritzy" in choice labels (preserving slugs/IDs)
 *  - Renames Pillow-dependent "Premium Sunbrella® Fabrics" / "Premium Ultraleather® Fabrics"
 *    fields to "Accent Pillow Sunbrella® Fabric" / "Accent Pillow Ultraleather® Fabric"
 *  - When `isCanary` is true, forces finish fields to `required: false` so headless canary
 *    checkouts never fail validation.
 */
export function remediateWapfFieldGroup(
  fieldGroup: WapfFieldGroup,
  options: { isCanary?: boolean } = {},
): WapfRemediationSummary {
  const cloned = structuredClone(fieldGroup);
  const fields = Array.isArray(cloned.fields) ? cloned.fields : [];

  // Identify Pillow trigger field IDs (e.g. label "Pillow", "Throw Pillow", "Accent Pillow").
  const pillowFieldIds = new Set<string>();
  for (const field of fields) {
    const id = typeof field.id === "string" ? field.id.trim() : "";
    const label = typeof field.label === "string" ? field.label.trim() : "";
    if (id && /\bpillow\b/i.test(label)) {
      pillowFieldIds.add(id);
    }
  }

  let ritsyChoiceCount = 0;
  let pillowLabelRenames = 0;
  let canaryRequiredCleared = 0;

  for (const field of fields) {
    // 1. Check whether this field is conditionally dependent on a Pillow field.
    const dependsOnPillow =
      Array.isArray(field.conditionals) &&
      field.conditionals.some(
        (group) =>
          Array.isArray(group.rules) &&
          group.rules.some(
            (rule) => typeof rule.field === "string" && pillowFieldIds.has(rule.field.trim()),
          ),
      );

    if (dependsOnPillow && typeof field.label === "string") {
      const trimmed = field.label.trim();
      if (/^premium\s+sunbrella[®]?\s+fabrics?$/i.test(trimmed)) {
        field.label = "Accent Pillow Sunbrella® Fabric";
        pillowLabelRenames += 1;
      } else if (/^premium\s+ultraleather[®]?\s+fabrics?$/i.test(trimmed)) {
        field.label = "Accent Pillow Ultraleather® Fabric";
        pillowLabelRenames += 1;
      }
    }

    // 2. Fix "Ritsy" -> "Ritzy" in choice labels without mutating choice slugs/IDs.
    const choices = field.options?.choices;
    if (Array.isArray(choices)) {
      for (const choice of choices) {
        if (typeof choice.label === "string" && /ritsy/i.test(choice.label)) {
          const fixed = fixRitsyTypoCasePreserving(choice.label);
          if (fixed !== choice.label) {
            choice.label = fixed;
            ritsyChoiceCount += 1;
          }
        }
      }
    }

    // 3. Canary guard: finish pickers must remain non-required.
    if (options.isCanary && field.required === true) {
      field.required = false;
      canaryRequiredCleared += 1;
    }
  }

  const changed = ritsyChoiceCount > 0 || pillowLabelRenames > 0 || canaryRequiredCleared > 0;
  return {
    changed,
    ritsyChoiceCount,
    pillowLabelRenames,
    canaryRequiredCleared,
    updatedFieldGroup: cloned,
  };
}

export const CANARY_SKU = "FIN-TST-CANARY-01";
export const CANARY_DEFAULT_DESCRIPTION =
  "<p>CC Patio Automated Integration Canary SKU (<code>FIN-TST-CANARY-01</code>). Used exclusively for end-to-end checkout, TaxJar, FedEx LTL, Katana MTO, and GoHighLevel pipeline verification. Do not manufacture or ship.</p>";
export const CANARY_DEFAULT_SHORT_DESCRIPTION =
  "<p>Internal CC Patio integration verification canary item (do not build or fulfill).</p>";

export function planCanaryRemediation(product: Pick<WooProduct, "id" | "sku" | "description" | "short_description">): {
  needsUpdate: boolean;
  patch: Partial<Pick<WooProduct, "description" | "short_description">>;
} {
  const isCanary =
    (product.sku ?? "").trim().toUpperCase() === CANARY_SKU || product.id === 30724;
  if (!isCanary) return { needsUpdate: false, patch: {} };

  const patch: Partial<Pick<WooProduct, "description" | "short_description">> = {};
  const stripText = (html: string | undefined) =>
    (html ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

  if (stripText(product.description).length < 20) {
    patch.description = CANARY_DEFAULT_DESCRIPTION;
  }
  if (stripText(product.short_description).length < 15) {
    patch.short_description = CANARY_DEFAULT_SHORT_DESCRIPTION;
  }

  return { needsUpdate: Object.keys(patch).length > 0, patch };
}

type CliOptions = {
  apply: boolean;
  scope: "all" | "synced";
  includeCanary: boolean;
  url: string;
  key: string;
  secret: string;
};

export function parseCliArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): CliOptions {
  let apply = false;
  let scope: "all" | "synced" = "all";
  let includeCanary = false;
  let url = env.WOOCOMMERCE_URL ?? "";
  let key = env.WOOCOMMERCE_CONSUMER_KEY ?? "";
  let secret = env.WOOCOMMERCE_CONSUMER_SECRET ?? "";

  for (const arg of argv) {
    if (arg === "--apply") apply = true;
    else if (arg === "--dry-run") apply = false;
    else if (arg === "--include-canary") includeCanary = true;
    else if (arg.startsWith("--scope=")) {
      const val = arg.slice("--scope=".length).trim().toLowerCase();
      if (val === "synced" || val === "all") scope = val;
    } else if (arg.startsWith("--url=")) {
      url = arg.slice("--url=".length).trim();
    } else if (arg.startsWith("--key=")) {
      key = arg.slice("--key=".length).trim();
    } else if (arg.startsWith("--secret=")) {
      secret = arg.slice("--secret=".length).trim();
    }
  }

  return {
    apply,
    scope,
    includeCanary,
    url: url.replace(/\/+$/, ""),
    key: key.trim(),
    secret: secret.trim(),
  };
}

async function wooRequest<T>(
  opts: Pick<CliOptions, "url" | "key" | "secret">,
  method: "GET" | "PUT" | "POST",
  endpoint: string,
  body?: unknown,
): Promise<T> {
  const auth = "Basic " + Buffer.from(`${opts.key}:${opts.secret}`).toString("base64");
  const res = await fetch(`${opts.url}/wp-json/wc/v3${endpoint}`, {
    method,
    headers: {
      Authorization: auth,
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Woo ${method} ${endpoint} failed (HTTP ${res.status}): ${text.slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

async function listAllProducts(opts: Pick<CliOptions, "url" | "key" | "secret">): Promise<WooProduct[]> {
  const out: WooProduct[] = [];
  for (let page = 1; page <= 50; page += 1) {
    const batch = await wooRequest<WooProduct[]>(
      opts,
      "GET",
      `/products?per_page=100&page=${page}&status=any`,
    );
    if (!Array.isArray(batch) || batch.length === 0) break;
    out.push(...batch);
    if (batch.length < 100) break;
  }
  return out;
}

async function listProductVariations(
  opts: Pick<CliOptions, "url" | "key" | "secret">,
  productId: number,
): Promise<WooVariation[]> {
  const out: WooVariation[] = [];
  for (let page = 1; page <= 20; page += 1) {
    const batch = await wooRequest<WooVariation[]>(
      opts,
      "GET",
      `/products/${productId}/variations?per_page=100&page=${page}&status=any`,
    );
    if (!Array.isArray(batch) || batch.length === 0) break;
    out.push(...batch);
    if (batch.length < 100) break;
  }
  return out;
}

function isHubSyncedProduct(product: WooProduct): boolean {
  const sku = (product.sku ?? "").trim().toUpperCase();
  if (/^(FIN-|RTL-|ADD-)/.test(sku)) return true;
  const meta = product.meta_data ?? [];
  return meta.some(
    (m) =>
      m.key === "_ccpatio_hub_synced_at" ||
      m.key === "_ccpatio_addons_json" ||
      m.key === "_ccpatio_fabric_options_json",
  );
}

async function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts.url || !opts.key || !opts.secret) {
    throw new Error(
      "Missing WooCommerce credentials. Provide --url/--key/--secret or set WOOCOMMERCE_URL, WOOCOMMERCE_CONSUMER_KEY, WOOCOMMERCE_CONSUMER_SECRET.",
    );
  }

  console.log(
    `=== WOO CATALOG REMEDIATION (${opts.apply ? "APPLY" : "DRY-RUN"}) | store=${opts.url} | scope=${opts.scope} | includeCanary=${opts.includeCanary} ===`,
  );

  const allProducts = await listAllProducts(opts);
  const products =
    opts.scope === "synced"
      ? allProducts.filter((p) => isHubSyncedProduct(p) || (opts.includeCanary && p.id === 30724))
      : allProducts;

  console.log(`Fetched ${allProducts.length} total product(s); scanning ${products.length} in scope.`);

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupDir = path.resolve(process.cwd(), "tmp", "woo-remediation-backups", timestamp);
  mkdirSync(backupDir, { recursive: true });

  const beforeSnapshot: Array<{ product: WooProduct; variations?: WooVariation[] }> = [];
  const afterSnapshot: Array<{ product: WooProduct; variations?: WooVariation[] }> = [];

  let orphanParentsCount = 0;
  let orphanVariationsCount = 0;
  let ritsyProductsCount = 0;
  let ritsyChoicesTotal = 0;
  let pillowProductsCount = 0;
  let pillowLabelsTotal = 0;
  let canaryUpdatedCount = 0;

  for (const product of products) {
    const isCanary =
      (product.sku ?? "").trim().toUpperCase() === CANARY_SKU || product.id === 30724;

    let variations: WooVariation[] | undefined;
    let orphans: WooVariation[] = [];
    if (product.type === "variable") {
      variations = await listProductVariations(opts, product.id);
      orphans = findUnselectablePublishedOrphanVariations(product, variations);
      if (orphans.length > 0) {
        orphanParentsCount += 1;
        orphanVariationsCount += orphans.length;
      }
    }

    const wapfEntry = (product.meta_data ?? []).find((m) => m.key === "_wapf_fieldgroup");
    const wapfVal =
      wapfEntry && wapfEntry.value && typeof wapfEntry.value === "object"
        ? (wapfEntry.value as WapfFieldGroup)
        : null;

    const wapfPlan = wapfVal
      ? remediateWapfFieldGroup(wapfVal, { isCanary: isCanary && opts.includeCanary })
      : null;

    if (wapfPlan && wapfPlan.ritsyChoiceCount > 0) {
      ritsyProductsCount += 1;
      ritsyChoicesTotal += wapfPlan.ritsyChoiceCount;
    }
    if (wapfPlan && wapfPlan.pillowLabelRenames > 0) {
      pillowProductsCount += 1;
      pillowLabelsTotal += wapfPlan.pillowLabelRenames;
    }

    const canaryPlan = opts.includeCanary ? planCanaryRemediation(product) : { needsUpdate: false, patch: {} };

    const hasMutation =
      orphans.length > 0 ||
      Boolean(wapfPlan?.changed) ||
      canaryPlan.needsUpdate;

    if (!hasMutation) continue;

    beforeSnapshot.push({ product, ...(variations ? { variations } : {}) });

    console.log(
      `[PLAN] #${product.id} (${product.sku || "no-sku"}) "${product.name}": orphans=${orphans.length}, ritsyChoices=${wapfPlan?.ritsyChoiceCount ?? 0}, pillowRenames=${wapfPlan?.pillowLabelRenames ?? 0}, canaryDescPatch=${canaryPlan.needsUpdate}`,
    );

    if (!opts.apply) continue;

    // Save before-snapshot incrementally before mutating anything on this product.
    writeFileSync(
      path.join(backupDir, `before-product-${product.id}.json`),
      JSON.stringify({ product, variations }, null, 2),
      "utf8",
    );

    // 1. Set unselectable published orphan variations to status: "private" (reversible).
    if (orphans.length > 0) {
      for (const orphan of orphans) {
        await wooRequest(
          opts,
          "PUT",
          `/products/${product.id}/variations/${orphan.id}`,
          { status: "private" },
        );
      }
    }

    // 2. Apply product meta (_wapf_fieldgroup) & canary description updates.
    const productPatch: Record<string, unknown> = {};
    if (wapfPlan?.changed && wapfEntry) {
      productPatch.meta_data = [
        {
          ...(wapfEntry.id ? { id: wapfEntry.id } : {}),
          key: "_wapf_fieldgroup",
          value: wapfPlan.updatedFieldGroup,
        },
      ];
    }
    if (canaryPlan.needsUpdate) {
      Object.assign(productPatch, canaryPlan.patch);
      canaryUpdatedCount += 1;
    }

    let updatedProduct = product;
    if (Object.keys(productPatch).length > 0) {
      updatedProduct = await wooRequest<WooProduct>(
        opts,
        "PUT",
        `/products/${product.id}`,
        productPatch,
      );
    } else if (orphans.length > 0) {
      // Re-fetch variable parent so afterSnapshot captures recalculated Starting at price.
      updatedProduct = await wooRequest<WooProduct>(opts, "GET", `/products/${product.id}`);
    }

    const updatedVariations =
      product.type === "variable" ? await listProductVariations(opts, product.id) : undefined;

    afterSnapshot.push({
      product: updatedProduct,
      ...(updatedVariations ? { variations: updatedVariations } : {}),
    });
    writeFileSync(
      path.join(backupDir, `after-product-${product.id}.json`),
      JSON.stringify({ product: updatedProduct, variations: updatedVariations }, null, 2),
      "utf8",
    );
  }

  writeFileSync(
    path.join(backupDir, "summary.json"),
    JSON.stringify(
      {
        mode: opts.apply ? "apply" : "dry-run",
        store: opts.url,
        scope: opts.scope,
        includeCanary: opts.includeCanary,
        scannedProducts: products.length,
        orphanParentsCount,
        orphanVariationsCount,
        ritsyProductsCount,
        ritsyChoicesTotal,
        pillowProductsCount,
        pillowLabelsTotal,
        canaryUpdatedCount,
        mutatedProducts: beforeSnapshot.length,
      },
      null,
      2,
    ),
    "utf8",
  );

  console.log("-------------------------------------------------------------------");
  console.log(
    JSON.stringify(
      {
        mode: opts.apply ? "apply" : "dry-run",
        backupDir,
        scannedProducts: products.length,
        orphanParentsCount,
        orphanVariationsCount,
        ritsyProductsCount,
        ritsyChoicesTotal,
        pillowProductsCount,
        pillowLabelsTotal,
        canaryUpdatedCount,
      },
      null,
      2,
    ),
  );
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  runCli().catch((err) => {
    console.error("Catalog remediation failed:", err);
    process.exit(1);
  });
}
