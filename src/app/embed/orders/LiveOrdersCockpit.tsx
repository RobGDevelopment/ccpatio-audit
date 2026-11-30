"use client";

import { AlertTriangle, Check, Circle, Truck } from "lucide-react";
import { card, eyebrow } from "@/app/showroom/showroom-ui";
import {
  buildCockpitViewModel,
  type CockpitViewModel,
} from "@/server/ecommerce/live-orders-cockpit";
import type { LiveOrderDetail } from "@/server/ecommerce/live-orders-lookup";

function fulfillmentBadgeClass(kind: CockpitViewModel["fulfillment"]["kind"]): string {
  switch (kind) {
    case "fedex_ltl":
      return "bg-slate-900 text-white";
    case "factory_delivery":
      return "bg-indigo-700 text-white";
    case "scottsdale_pickup":
      return "bg-emerald-700 text-white";
    case "solana_beach_pickup":
      return "bg-teal-700 text-white";
  }
}

function stepIcon(status: "pending" | "active" | "done") {
  if (status === "done") {
    return (
      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-emerald-600 text-white">
        <Check className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    );
  }
  if (status === "active") {
    return (
      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-900 text-white ring-4 ring-slate-200">
        <Circle className="h-3 w-3 fill-current" aria-hidden="true" />
      </span>
    );
  }
  return (
    <span className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-100 text-slate-400 ring-1 ring-slate-200">
      <Circle className="h-3 w-3" aria-hidden="true" />
    </span>
  );
}

export function LiveOrdersCockpit({ detail }: { detail: LiveOrderDetail }) {
  const cockpit = buildCockpitViewModel(detail);

  return (
    <div data-testid="live-orders-cockpit" className="space-y-4">
      <section className={`${card} px-5 py-5 sm:px-6`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className={eyebrow}>Order cockpit</p>
            <h2
              data-testid="cockpit-title"
              className="mt-1 text-lg font-semibold tracking-tight text-slate-900"
            >
              {cockpit.title}
            </h2>
            {cockpit.assignedToName ? (
              <p className="mt-1 text-xs text-slate-500">Rep: {cockpit.assignedToName}</p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="fulfillment-mode-badge"
              data-fulfillment-kind={cockpit.fulfillment.kind}
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${fulfillmentBadgeClass(
                cockpit.fulfillment.kind,
              )}`}
            >
              <Truck className="h-3.5 w-3.5" aria-hidden="true" />
              {cockpit.fulfillment.label}
            </span>
            {cockpit.needsAttentionLabel ? (
              <span
                data-testid="needs-attention-badge"
                className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-900"
              >
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                {cockpit.needsAttentionLabel}
              </span>
            ) : null}
          </div>
        </div>
        <p className="mt-2 text-xs text-slate-500">{cockpit.fulfillment.dispatchHint}</p>
        {cockpit.trackingOrBol ? (
          <p
            data-testid="cockpit-tracking"
            className="mt-2 text-sm text-slate-700"
          >
            Tracking / window: {cockpit.trackingOrBol}
          </p>
        ) : null}
        {cockpit.crmBadges.length > 0 ? (
          <div
            data-testid="cockpit-crm-badges"
            className="mt-3 flex flex-wrap gap-1.5"
          >
            {cockpit.crmBadges.map((badge) => (
              <span
                key={badge.key}
                data-crm-badge={badge.key}
                className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-medium text-slate-700"
              >
                {badge.label}
              </span>
            ))}
          </div>
        ) : null}
      </section>

      <section
        data-testid="mo-progress-stepper"
        className={`${card} px-5 py-5 sm:px-6`}
        aria-label="Phoenix Factory manufacturing progress"
      >
        <div className="flex items-baseline justify-between gap-3">
          <div>
            <p className={eyebrow}>Phoenix Factory</p>
            <h3 className="mt-1 text-base font-semibold text-slate-900">
              Manufacturing progress
            </h3>
          </div>
          <p
            data-testid="mo-progress-percent"
            className="text-sm font-semibold text-slate-700"
          >
            {cockpit.stepper.percent}%
          </p>
        </div>
        <ol className="mt-5 space-y-0">
          {cockpit.stepper.steps.map((step, index) => (
            <li
              key={step.key}
              data-testid={`mo-step-${step.key}`}
              data-step-status={step.status}
              className="relative flex gap-3 pb-5 last:pb-0"
            >
              {index < cockpit.stepper.steps.length - 1 ? (
                <span
                  aria-hidden="true"
                  className={`absolute top-7 left-3.5 h-[calc(100%-1.75rem)] w-px ${
                    step.status === "done" ? "bg-emerald-400" : "bg-slate-200"
                  }`}
                />
              ) : null}
              <div className="relative z-10 shrink-0">{stepIcon(step.status)}</div>
              <div className="min-w-0 pt-0.5">
                <p className="text-[11px] font-medium tracking-wide text-slate-400 uppercase">
                  Step {step.index}
                </p>
                <p
                  className={`text-sm font-medium ${
                    step.status === "pending" ? "text-slate-400" : "text-slate-900"
                  }`}
                >
                  {step.label}
                </p>
              </div>
            </li>
          ))}
        </ol>
        {(cockpit.katanaSoId != null || cockpit.katanaMoIds.length > 0) && (
          <p
            data-testid="cockpit-katana-refs"
            className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-500"
          >
            {cockpit.katanaSoId != null ? `SO ${cockpit.katanaSoId}` : null}
            {cockpit.katanaSoId != null && cockpit.katanaMoIds.length > 0 ? " · " : null}
            {cockpit.katanaMoIds.length > 0
              ? `MO ${cockpit.katanaMoIds.join(", ")}`
              : null}
            <span className="sr-only">Katana staff UI links are not available.</span>
          </p>
        )}
      </section>

      <section data-testid="cockpit-line-cards" className="space-y-3">
        <p className={eyebrow}>Line items</p>
        {cockpit.lines.length === 0 ? (
          <div className={`${card} px-5 py-6 text-sm text-slate-500`}>
            No line snapshot on this mirror yet.
          </div>
        ) : (
          cockpit.lines.map((line, index) => (
            <article
              key={`${line.sku ?? line.name}-${index}`}
              data-testid={`cockpit-line-${index}`}
              className={`${card} px-5 py-4`}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h4 className="text-sm font-semibold text-slate-900">{line.name}</h4>
                {line.qty != null ? (
                  <span className="text-xs font-medium text-slate-500">Qty {line.qty}</span>
                ) : null}
              </div>
              {line.sku ? (
                <p className="mt-0.5 text-xs text-slate-400">{line.sku}</p>
              ) : null}
              {line.finishes.length > 0 ? (
                <ul className="mt-3 space-y-1.5">
                  {line.finishes.map((finish) => (
                    <li
                      key={`${finish.slot}-${finish.displayName}`}
                      data-testid="cockpit-finish-spec"
                      className="flex flex-wrap items-baseline gap-x-2 text-sm"
                    >
                      <span className="text-slate-500">{finish.slotLabel}</span>
                      <span className="font-medium text-slate-900">
                        {finish.displayName}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-xs text-slate-400">No finish specs on this line.</p>
              )}
            </article>
          ))
        )}
      </section>
    </div>
  );
}
