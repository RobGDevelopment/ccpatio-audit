/**
 * Phase 2.6 `/m` 403 boundary rendered by Next.js when a page calls `forbidden()`.
 * Requires `experimental.authInterrupts: true` in `next.config.ts`.
 */
import Link from "next/link";
import { M_COPY } from "@/lib/m/m-copy";

export default function MobileForbidden() {
  return (
    <div className="m-page" data-m-forbidden="true">
      <span data-m-deny-tab="products" hidden />
      <span data-m-deny-tab="capture" hidden />
      <span data-m-deny-tab="orders" hidden />
      <h1 className="m-title">{M_COPY.featureNotGrantedTitle}</h1>
      <p className="m-muted">{M_COPY.featureNotGrantedBody}</p>
      <Link className="m-btn" data-variant="primary" data-block="true" href="/m">
        {M_COPY.backToHome}
      </Link>
    </div>
  );
}
