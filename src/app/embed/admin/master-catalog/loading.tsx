import CatalogFirstPaintSkeleton from "./CatalogFirstPaintSkeleton";

export default function MasterCatalogLoading() {
  // Metal-White flash classes stay on this file for launch-p0 contrast guards.
  return (
    <div className="bg-slate-100 text-slate-700 min-h-[100dvh]">
      <CatalogFirstPaintSkeleton
        variant="route"
        testId="master-catalog-loading"
        statusText="Loading E-Commerce Portal…"
      />
    </div>
  );
}
