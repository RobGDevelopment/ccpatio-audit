export default function ShowroomLoading() {
  return (
    <div
      className="h-full min-h-[100dvh] flex-1 overflow-auto bg-slate-100 text-slate-700"
      data-testid="showroom-loading-skeleton"
    >
      <div className="mx-auto max-w-6xl px-4 py-6">
        <section className="rounded-3xl bg-[#F8F9FA] p-6 sm:p-8">
          <div className="space-y-4 border-b border-slate-200 pb-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="h-4 w-48 animate-pulse rounded bg-slate-200" />
              <div className="h-6 w-36 animate-pulse rounded-full bg-slate-200" />
            </div>
            <div className="h-10 w-full animate-pulse rounded-xl bg-white border border-slate-200" />
            <div className="flex flex-wrap gap-3">
              <div className="h-8 w-28 animate-pulse rounded-full bg-white border border-slate-200" />
              <div className="h-8 w-44 animate-pulse rounded-full bg-white border border-slate-200" />
              <div className="h-8 w-24 animate-pulse rounded-full bg-white border border-slate-200" />
            </div>
            <div className="flex flex-wrap gap-2">
              {Array.from({ length: 5 }).map((_, i) => (
                <div
                  key={i}
                  className="h-7 w-28 animate-pulse rounded-lg bg-white border border-slate-200"
                />
              ))}
            </div>
          </div>
          <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
              >
                <div className="h-32 w-full animate-pulse bg-slate-200" />
                <div className="space-y-2 p-3">
                  <div className="h-4 w-3/4 animate-pulse rounded bg-slate-200" />
                  <div className="h-3 w-1/2 animate-pulse rounded bg-slate-100" />
                  <div className="mt-3 grid grid-cols-3 gap-2">
                    <div className="h-8 animate-pulse rounded bg-slate-100" />
                    <div className="h-8 animate-pulse rounded bg-slate-100" />
                    <div className="h-8 animate-pulse rounded bg-slate-100" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
