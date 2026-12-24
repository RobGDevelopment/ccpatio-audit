/**
 * Phase 5.1: drop the process-local Woo pull-feed substrate cache (45 s TTL in
 * `woo-pull-feed.ts`) after a Master Catalog merchandising save, so the next
 * WordPress pull on this instance reads the new add-on order / gallery at once.
 * Other serverless instances still expire on their own TTL. Best-effort: a
 * failure here never fails the save that already committed.
 */
export async function bustWooPullFeedCache(): Promise<void> {
  try {
    const { clearWooPullFeedSubstrateCache } = await import(
      "@/server/ecommerce/woo-pull-feed"
    );
    clearWooPullFeedSubstrateCache();
  } catch {
    // best-effort
  }
}
