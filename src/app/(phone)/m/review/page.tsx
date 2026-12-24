/**
 * Phase 4 `/m/review` catalog review deck (ADR-4.3 / ADR-4.4). Bucket overview, one bucket's cards
 * (25 per page), explicit buttons only, and the Practice Mode website preview. Read-only when
 * `REVIEW_DECK_WRITES` is not `on` or the signed-in person is not a named catalog approver.
 */
import Link from "next/link";
import { forbidden, redirect } from "next/navigation";
import { ReviewDeck, type ReviewCardView, type ReviewDecisionOption } from "@/components/m/ReviewDiffCard";
import { M_COPY } from "@/lib/m/m-copy";
import { assertCatalogWriteAllowed } from "@/server/catalog/publish-guard";
import {
  BATCH_ELIGIBLE,
  decisionsForBucket,
  INFORMATIONAL_BUCKETS,
  isReviewBucket,
  loadReviewQueue,
  pageReviewCards,
  proposalLengthOk,
  PUSH_TIME_BUCKETS,
  RECORD_ONLY_BUCKETS,
  reviewDeckWritesMode,
  summarizeBuckets,
  type ReviewBucket,
  type ReviewCard,
  type ReviewDecision,
} from "@/server/ecommerce/catalog-review-queue";
import { requireMobileStaff } from "@/server/staff/m-route-auth";
import { deniedMobileTabs } from "@/server/staff/staff-access";

export const dynamic = "force-dynamic";

const BUCKET_LABELS: Record<ReviewBucket, string> = {
  seo_hub_truncated: M_COPY.reviewBucketSeoHubTruncated,
  seo_woo_blank: M_COPY.reviewBucketSeoWooBlank,
  seo_woo_ellipsis: M_COPY.reviewBucketSeoWooEllipsis,
  body_copy_duplicate: M_COPY.reviewBucketBodyCopyDuplicate,
  msrp_blank_aluminum: M_COPY.reviewBucketMsrpBlankAluminum,
  price_rounding: M_COPY.reviewBucketPriceRounding,
  price_major: M_COPY.reviewBucketPriceMajor,
  dims_site_crate: M_COPY.reviewBucketDimsSiteCrate,
  dims_crate_plus4: M_COPY.reviewBucketDimsCratePlus4,
  dims_height_plus4: M_COPY.reviewBucketDimsHeightPlus4,
  dims_typo: M_COPY.reviewBucketDimsTypo,
};

const DECISION_LABELS: Record<ReviewDecision, string> = {
  approve: M_COPY.reviewApprove,
  reject: M_COPY.reviewReject,
  hold: M_COPY.reviewHold,
  website_right: M_COPY.reviewWebsiteRight,
  hub_right: M_COPY.reviewHubRight,
  needs_rob: M_COPY.reviewNeedsRob,
};

function money(v: unknown): string | null {
  const n = typeof v === "number" ? v : Number(v);
  if (v == null || !Number.isFinite(n)) return null;
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function textOf(v: unknown): string | null {
  if (v == null) return null;
  return typeof v === "string" ? v : String(v);
}

function toView(card: ReviewCard): ReviewCardView {
  const kind: ReviewCardView["kind"] = card.field === "seo_description"
    ? "seo"
    : card.field === "price_check"
      ? "price"
      : card.field === "dimensions"
        ? "dims"
        : "body";
  const previewWhen: ReviewCardView["previewWhen"] =
    card.bucket === "seo_hub_truncated"
      ? "hub_now"
      : PUSH_TIME_BUCKETS.has(card.bucket)
        ? "next_website_push"
        : "decision_only";
  return {
    cardId: card.cardId,
    casToken: card.casToken,
    globalSku: card.globalSku,
    title: card.title,
    kind,
    before: kind === "price" ? money(card.before) : textOf(card.before),
    proposed: textOf(card.proposed),
    website: kind === "price" ? money(card.liveValue) : textOf(card.liveValue),
    operatorLocked: card.operatorLocked,
    proposedChars: kind === "seo" && typeof card.proposed === "string" ? card.proposed.length : null,
    lengthOk: kind === "seo" ? proposalLengthOk(card.proposed) : null,
    priceGap: card.meta.priceGap != null ? money(card.meta.priceGap) : null,
    priceGapKind:
      card.meta.priceGapKind === "rounding" || card.meta.priceGapKind === "major" ? card.meta.priceGapKind : null,
    netDims: card.meta.netDims ?? null,
    crateDims: card.meta.crateDims ?? null,
    groupSkus: card.meta.groupSkus ?? [],
    previewWhen,
  };
}

function first(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
}

export default async function MobileReviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const auth = await requireMobileStaff("/m/review", { requiredFeature: "review" });
  if (!auth.ok) {
    if (auth.status === 401) redirect("/m/login?next=%2Fm%2Freview");
    // Exact Phase 2.6 failure order: partner_isolated -> access_unavailable -> forbidden().
    if (auth.reason === "partner_isolated") {
      return (
        <div className="m-page" data-m-partner-restricted="true">
          <span data-m-hide-tabs="true" hidden />
          <h1 className="m-title">{M_COPY.partnerBlockedTitle}</h1>
          <p className="m-muted">{M_COPY.partnerBlockedBody}</p>
          <a className="m-btn" data-block="true" href="/m/login">
            {M_COPY.partnerBlockedSwitchAccount}
          </a>
        </div>
      );
    }
    if (auth.reason === "access_unavailable") {
      return (
        <div className="m-page" data-m-access-unavailable="true">
          <span data-m-deny-tab="products" hidden />
          <span data-m-deny-tab="capture" hidden />
          <span data-m-deny-tab="orders" hidden />
          <h1 className="m-title">{M_COPY.accessUnavailableTitle}</h1>
          <p className="m-muted">{M_COPY.accessUnavailableBody}</p>
          <Link className="m-btn" data-variant="primary" data-block="true" href="/m">
            {M_COPY.backToHome}
          </Link>
        </div>
      );
    }
    forbidden();
  }

  const deniedTabs = deniedMobileTabs(auth.staff.features);
  const params = await searchParams;
  const rawBucket = first(params.bucket);
  const bucket: ReviewBucket | null = isReviewBucket(rawBucket) ? rawBucket : null;
  const cursor = first(params.cursor) || null;
  const previewOpen = first(params.preview) === "1";

  const writesOn = reviewDeckWritesMode() === "on";
  const canDecide = writesOn && auth.staff.canApproveCatalog;
  const practiceMode = assertCatalogWriteAllowed().mode === "practice";
  const loaded = await loadReviewQueue();

  return (
    <div className="m-page" data-m-review-bucket={bucket ?? "overview"}>
      <span data-m-active="apps" hidden />
      {deniedTabs.map((tab) => (
        <span key={tab} data-m-deny-tab={tab} hidden />
      ))}

      <header>
        <h1 className="m-title">{M_COPY.reviewTitle}</h1>
        <p className="m-muted">{M_COPY.reviewSubtitle}</p>
      </header>

      <p className="m-pill" data-practice-mode={practiceMode ? "true" : "false"}>
        {practiceMode ? M_COPY.publishPracticeMode : M_COPY.publishLiveMode}
      </p>

      {!writesOn ? (
        <p className="m-notice" data-tone="warn" data-m-review-readonly="true">
          {M_COPY.reviewReadonlyNotice}
        </p>
      ) : !auth.staff.canApproveCatalog ? (
        <p className="m-notice" data-m-review-view-only="true">
          {M_COPY.reviewViewOnlyNotice}
        </p>
      ) : null}

      {loaded.status !== "ok" ? (
        <p className="m-notice" data-tone="err">
          {M_COPY.reviewUnavailable}
        </p>
      ) : (
        <>
          <section className="m-card" aria-labelledby="m-review-buckets">
            <h2 id="m-review-buckets" className="m-subtitle">
              {M_COPY.reviewBucketsTitle}
            </h2>
            <ul className="m-list" style={{ gap: 8 }}>
              {summarizeBuckets(loaded.queue).map((s) => (
                <li key={s.bucket}>
                  <Link
                    className="m-btn"
                    data-block="true"
                    data-variant={s.bucket === bucket ? "primary" : undefined}
                    data-review-bucket-link={s.bucket}
                    href={`/m/review?bucket=${s.bucket}`}
                    style={{ justifyContent: "space-between" }}
                  >
                    <span style={{ overflowWrap: "anywhere", textAlign: "left" }}>{BUCKET_LABELS[s.bucket]}</span>
                    <span data-review-count={s.count}>{s.available ? s.count : "—"}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>

          {bucket ? (
            <section className="m-card" aria-labelledby="m-review-cards">
              <h2 id="m-review-cards" className="m-subtitle">
                {BUCKET_LABELS[bucket]}
              </h2>
              {!loaded.queue.available[bucket] ? (
                <p className="m-muted" data-review-pending-check="true">
                  {M_COPY.reviewWebsiteCheckPending}
                </p>
              ) : (
                (() => {
                  const page = pageReviewCards(loaded.queue, bucket, cursor);
                  const decisions: ReviewDecisionOption[] = decisionsForBucket(bucket).map((decision) => ({
                    decision,
                    label: DECISION_LABELS[decision],
                  }));
                  return (
                    <>
                      {INFORMATIONAL_BUCKETS.has(bucket) ? (
                        <p className="m-muted">{M_COPY.reviewInformational}</p>
                      ) : null}
                      {RECORD_ONLY_BUCKETS.has(bucket) ? (
                        <p className="m-muted">{M_COPY.reviewPriceRecordOnly}</p>
                      ) : null}
                      <ReviewDeck
                        bucket={bucket}
                        cards={page.cards.map(toView)}
                        decisions={decisions}
                        batchEligible={BATCH_ELIGIBLE.has(bucket)}
                        canDecide={canDecide && decisions.length > 0}
                        practiceMode={practiceMode}
                        initialPreviewOpen={previewOpen}
                      />
                      <div className="m-row" style={{ marginTop: 12 }}>
                        {cursor ? (
                          <Link className="m-btn" href={`/m/review?bucket=${bucket}`}>
                            {M_COPY.reviewFirstCards}
                          </Link>
                        ) : null}
                        {page.nextCursor ? (
                          <Link className="m-btn" href={`/m/review?bucket=${bucket}&cursor=${page.nextCursor}`}>
                            {M_COPY.reviewNextCards}
                          </Link>
                        ) : null}
                      </div>
                    </>
                  );
                })()
              )}
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
