/**
 * Wave 3A — stage QuickBooks weatherproof cover prices onto Hub listings as
 * `ADD-PRO-COV` entries in `ecommerce_listings.assigned_addons` (zero DDL).
 *
 * - QBO: read-only `GET /query` (never writes to QuickBooks).
 * - Hub: only the `ADD-PRO-COV` entry is upserted, always `enabled: false`,
 *   with `priceOverride`, `qboItemSku`, `options: ["Gray","Tan"]` and
 *   `requiredChoiceLabel: "Cover Color"`. Other add-ons are untouched.
 * - Always writes the Mia markdown export (`--out`).
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/stage-protective-cover-prices.ts --out <file.md>
 *   npx dotenv -e .env.local -- tsx scripts/ops/stage-protective-cover-prices.ts --out <file.md> --apply
 *
 * Default is dry-run unless --apply is present.
 */
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import { writeFileSync } from "node:fs";
import { eq, isNull } from "drizzle-orm";
import { closeDb, getDb } from "../../src/server/db/client";
import { ecommerce_listings } from "../../src/server/db/schema";
import { getQboEnvironment } from "../../src/server/integrations/qbo/client";
import { fetchQboCoverItemsReadOnly } from "../../src/server/integrations/qbo/cover-items-readonly";
import {
  isStageableWeatherproofCover,
  planProtectiveCoverStaging,
  renderCoverStagingMarkdown,
  stageCoverOnAssignedAddons,
} from "../../src/server/ecommerce/protective-cover-staging";
import type { AssignedAddonEntry } from "../../src/server/ecommerce/storefront-addons";

const APPLY = process.argv.includes("--apply");
const outIdx = process.argv.indexOf("--out");
const OUT_PATH = outIdx >= 0 ? process.argv[outIdx + 1] : undefined;

async function main(): Promise<void> {
  if (!OUT_PATH) throw new Error("--out <file.md> is required.");
  const coverItems = await fetchQboCoverItemsReadOnly();
  const priced = coverItems.filter(isStageableWeatherproofCover);

  const db = getDb();
  const listings = await db
    .select({
      id: ecommerce_listings.id,
      globalSku: ecommerce_listings.global_sku,
      productName: ecommerce_listings.product_name,
      displayTitle: ecommerce_listings.storefront_display_title,
      assignedAddons: ecommerce_listings.assigned_addons,
    })
    .from(ecommerce_listings)
    .where(isNull(ecommerce_listings.archived_at))
    .orderBy(ecommerce_listings.global_sku);

  const plan = planProtectiveCoverStaging(
    listings.map((l) => ({
      id: l.id,
      globalSku: l.globalSku,
      title: l.displayTitle?.trim() || l.productName,
      hasCoverEntry: (Array.isArray(l.assignedAddons) ? l.assignedAddons : []).some(
        (e) => String(e?.addonSku ?? "").trim().toUpperCase() === "ADD-PRO-COV",
      ),
    })),
    coverItems,
  );

  const enabledBefore = listings.filter((l) =>
    (Array.isArray(l.assignedAddons) ? l.assignedAddons : []).some(
      (e) => String(e?.addonSku ?? "").trim().toUpperCase() === "ADD-PRO-COV" && e.enabled === true,
    ),
  );

  if (APPLY) {
    const byId = new Map(listings.map((l) => [l.id, l]));
    await db.transaction(async (tx) => {
      for (const stage of plan.staged) {
        const row = byId.get(stage.listingId)!;
        const next = stageCoverOnAssignedAddons(
          (Array.isArray(row.assignedAddons) ? row.assignedAddons : []) as AssignedAddonEntry[],
          stage,
        );
        await tx
          .update(ecommerce_listings)
          .set({ assigned_addons: next, updated_at: new Date() })
          .where(eq(ecommerce_listings.id, stage.listingId));
      }
    });
  }

  writeFileSync(
    OUT_PATH,
    renderCoverStagingMarkdown({
      plan,
      generatedAt: new Date().toISOString(),
      qboEnvironment: getQboEnvironment(),
      coverLikeItemCount: coverItems.length,
      pricedWeatherproofCount: priced.length,
      otherCoverItems: coverItems.filter((c) => !isStageableWeatherproofCover(c)),
      applied: APPLY,
    }),
  );

  console.log(
    JSON.stringify({
      mode: APPLY ? "apply" : "dry-run",
      coverLikeItems: coverItems.length,
      pricedWeatherproof: priced.length,
      staged: plan.staged.length,
      matchedWithoutEntry: plan.matchedWithoutEntry.length,
      unmatched: plan.unmatched.length,
      unusedCovers: plan.unusedCovers.map((c) => c.name),
      coverEnabledBefore: enabledBefore.map((l) => l.globalSku),
      out: OUT_PATH,
    }),
  );
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });
