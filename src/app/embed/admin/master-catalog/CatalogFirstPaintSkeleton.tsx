/**
 * Layout-stable first-paint placeholders for Master Catalog.
 * Presentational only (no client hooks) so route `loading.tsx` and portal
 * client trees can share the same Metal-White chrome.
 */

type Variant = "route" | "rows" | "families";

type Props = {
  variant?: Variant;
  /** Optional status line under controls (route / rows). */
  statusText?: string;
  testId?: string;
};

function Pulse({ className }: { className: string }) {
  return <div className={`animate-pulse rounded bg-slate-200 ${className}`} />;
}

function ProductsToolbarSkeleton() {
  return (
    <div className="flex h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3">
      <Pulse className="h-8 w-64 rounded-lg" />
      <Pulse className="h-8 w-36 rounded-lg" />
      <Pulse className="h-8 w-40 rounded-lg" />
      <Pulse className="h-8 w-44 rounded-lg" />
      <div className="flex-1" />
      <Pulse className="h-8 w-28 rounded-lg" />
    </div>
  );
}

function ProductRowsSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
      <div className="grid grid-cols-8 gap-3 border-b border-slate-200 bg-slate-50 px-3 py-2.5">
        {Array.from({ length: 8 }).map((_, i) => (
          <Pulse key={i} className="h-2.5 w-full bg-slate-100" />
        ))}
      </div>
      <div className="divide-y divide-slate-100">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="grid grid-cols-8 items-center gap-3 px-3 py-3">
            <div className="col-span-2 flex items-center gap-3">
              <Pulse className="h-10 w-10 shrink-0 rounded-lg" />
              <div className="min-w-0 flex-1 space-y-2">
                <Pulse className="h-3.5 w-4/5" />
                <Pulse className="h-2.5 w-2/5 bg-slate-100" />
              </div>
            </div>
            <Pulse className="h-3 w-3/4" />
            <Pulse className="h-3 w-2/3 bg-slate-100" />
            <Pulse className="h-3 w-1/2" />
            <Pulse className="h-5 w-16 rounded-full bg-slate-100" />
            <Pulse className="h-8 w-16 rounded-lg bg-slate-100" />
            <Pulse className="h-5 w-12 rounded-full" />
            <Pulse className="h-7 w-14 rounded-lg justify-self-end" />
          </div>
        ))}
      </div>
    </div>
  );
}

function FamilyCardsSkeleton({ cards = 4 }: { cards?: number }) {
  return (
    <div className="space-y-3">
      {Array.from({ length: cards }).map((_, i) => (
        <section
          key={i}
          className="overflow-hidden rounded-2xl border border-slate-200 bg-white"
        >
          <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-3">
            <div className="min-w-0 flex-1 space-y-2">
              <Pulse className="h-4 w-56" />
              <Pulse className="h-2.5 w-40 bg-slate-100" />
              <div className="flex gap-2 pt-1">
                <Pulse className="h-8 w-28 rounded border border-slate-200 bg-white" />
                <Pulse className="h-8 w-36 rounded border border-slate-200 bg-white" />
              </div>
            </div>
            <div className="flex gap-2">
              <Pulse className="h-8 w-24 rounded-lg" />
              <Pulse className="h-8 w-20 rounded-lg" />
            </div>
          </header>
          <div className="space-y-2 px-4 py-3">
            <Pulse className="h-9 w-full rounded-lg bg-slate-100" />
            <Pulse className="h-9 w-5/6 rounded-lg bg-slate-100" />
          </div>
        </section>
      ))}
    </div>
  );
}

export function CatalogProductRowsSkeleton({
  statusText = "Loading certified catalog…",
  testId = "portal-products-loading",
}: {
  statusText?: string;
  testId?: string;
}) {
  return (
    <div
      data-testid={testId}
      className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4"
      aria-busy="true"
      aria-live="polite"
    >
      <div className="flex items-center gap-2 text-sm font-medium text-slate-700">
        <div className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-slate-700" />
        {statusText}
      </div>
      <ProductRowsSkeleton />
    </div>
  );
}

export function CatalogFamilyCardsSkeleton({
  statusText = "Loading certified catalog…",
  testId = "website-family-loading",
}: {
  statusText?: string;
  testId?: string;
}) {
  return (
    <div
      data-testid={testId}
      className="space-y-3"
      aria-busy="true"
      aria-live="polite"
    >
      <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-medium text-slate-700">
        <span className="inline-flex items-center gap-2">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-slate-700" />
          {statusText}
        </span>
      </div>
      <FamilyCardsSkeleton />
    </div>
  );
}

export default function CatalogFirstPaintSkeleton({
  variant = "route",
  statusText = "Loading E-Commerce Portal…",
  testId = "master-catalog-loading",
}: Props) {
  if (variant === "rows") {
    return (
      <CatalogProductRowsSkeleton statusText={statusText} testId={testId} />
    );
  }
  if (variant === "families") {
    return (
      <CatalogFamilyCardsSkeleton statusText={statusText} testId={testId} />
    );
  }

  return (
    <div
      className="h-full min-h-[100dvh] flex-1 overflow-auto bg-slate-100 text-slate-700"
      data-testid={testId}
      aria-busy="true"
      aria-live="polite"
    >
      <div className="w-full max-w-none px-5 py-6 xl:px-8">
        {/* Sticky header chrome */}
        <div className="sticky top-0 z-30 flex h-12 items-center justify-between gap-3 border-b border-slate-200 bg-white px-5">
          <div className="flex min-w-0 items-center gap-3">
            <Pulse className="h-4 w-48" />
            <Pulse className="hidden h-3 w-56 sm:block bg-slate-100" />
          </div>
          <div className="flex items-center gap-2">
            <Pulse className="h-8 w-28 rounded-lg border border-slate-200 bg-white" />
            <Pulse className="h-8 w-36 rounded-lg border border-slate-200 bg-white" />
          </div>
        </div>

        {/* Workspace tabs */}
        <div className="sticky top-12 z-20 flex items-center gap-1 border-b border-slate-200 bg-white px-5 py-2">
          {Array.from({ length: 5 }).map((_, i) => (
            <Pulse
              key={i}
              className="h-8 w-24 rounded-md border border-slate-200 bg-white"
            />
          ))}
        </div>

        {/* Sub-tabs */}
        <div className="sticky top-[5.5rem] z-20 flex items-center gap-1 border-b border-slate-200 bg-slate-50 px-5 py-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <Pulse
              key={i}
              className="h-7 w-28 rounded-md border border-slate-200 bg-white"
            />
          ))}
        </div>

        <div className="mt-6 space-y-4 px-5">
          <ProductsToolbarSkeleton />
          <p className="text-sm font-medium text-slate-700">{statusText}</p>
          <ProductRowsSkeleton />
          <FamilyCardsSkeleton cards={2} />
        </div>
      </div>
    </div>
  );
}
