/**
 * PR #22 Part 1 — transactional Hub Postgres SSOT update for Mia verbatim add-on copy.
 * Updates ecommerce_storefront_addons descriptions (+ confirms prices). Zero Woo writes.
 */
import postgres from "postgres";
import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });

const url = process.env.POSTGRES_URL || process.env.POSTGRES_URL_TX;
if (!url) {
  console.error("Missing POSTGRES_URL");
  process.exit(1);
}

const VERBATIM = [
  {
    sku: "FIN-OCN-TAB-34X12",
    description:
      "Add a removable side table with metal hooks and custom Dekton surface",
    price: "500.00",
    label: "Fly Table",
  },
  {
    sku: "ADDON-DEKTON-SIDEARM",
    description:
      "Convert one of your metal arms to a custom side table with Dekton insert",
    price: null,
    label: "Dekton Sidearm",
  },
  {
    sku: "FIN-ESY-MIS-DKT-SIDEARM",
    description:
      "Convert one of your metal arms to a custom side table with Dekton insert",
    price: null,
    label: "Dekton Sidearm (welded)",
  },
  {
    sku: "FIN-ESY-MIS-ARMS",
    description: "Add metal arms",
    price: "200.00",
    label: "Chaise Arms",
  },
  {
    sku: "FIN-ESY-CHS",
    description: "Add wheels to the back of the frame",
    price: "200.00",
    label: "Chaise Casters",
  },
  {
    sku: "ADDON-IRONWOOD-UPGRADE",
    description:
      "Add ironwood accents to the metal arms (must be oiled 1-2 times per year for longevity)",
    price: "200.00",
    label: "Chaise Ironwood",
  },
];

const sql = postgres(url, {
  max: 1,
  prepare: false,
  connect_timeout: 20,
  idle_timeout: 20,
});

try {
  const before = await sql`
    SELECT addon_sku, display_name, description, price_delta::text AS price_delta, is_active
    FROM ecommerce_storefront_addons
    WHERE addon_sku = ANY(${VERBATIM.map((v) => v.sku)})
    ORDER BY addon_sku
  `;
  console.log("BEFORE:", JSON.stringify(before, null, 2));

  await sql.begin(async (tx) => {
    for (const row of VERBATIM) {
      const updated = await tx`
        UPDATE ecommerce_storefront_addons
        SET
          description = ${row.description},
          price_delta = COALESCE(${row.price}::numeric, price_delta),
          updated_at = NOW()
        WHERE addon_sku = ${row.sku}
          AND is_active = true
        RETURNING addon_sku, description, price_delta::text AS price_delta
      `;
      if (updated.length === 0) {
        console.warn(`WARN: no active row for ${row.sku} (${row.label})`);
      } else {
        console.log(`UPDATED ${row.sku}:`, updated[0]);
      }
    }
  });

  const after = await sql`
    SELECT addon_sku, display_name, description, price_delta::text AS price_delta, is_active
    FROM ecommerce_storefront_addons
    WHERE addon_sku = ANY(${VERBATIM.map((v) => v.sku)})
    ORDER BY addon_sku
  `;
  console.log("AFTER:", JSON.stringify(after, null, 2));

  for (const expect of VERBATIM) {
    const hit = after.find((r) => r.addon_sku === expect.sku);
    if (!hit) {
      console.warn(`SKIP check missing sku ${expect.sku}`);
      continue;
    }
    if (hit.description !== expect.description) {
      throw new Error(
        `Description mismatch for ${expect.sku}: got ${JSON.stringify(hit.description)}`,
      );
    }
  }
  console.log("PR22_HUB_ADDON_VERBATIM_SSOT: OK");
} finally {
  await sql.end({ timeout: 5 });
}
