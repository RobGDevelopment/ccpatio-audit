"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Lock, Loader2, ShieldCheck } from "lucide-react";
import { verifyPartnerIdentityCheckInAction } from "@/app/embed/admin/master-catalog/actions";

type Props = {
  token: string;
  allowedDomains: string[];
};

export default function PartnerCheckInGate({ token, allowedDomains }: Props) {
  const router = useRouter();
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const res = await verifyPartnerIdentityCheckInAction({
        token,
        fullName,
        email,
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      router.refresh();
      if (typeof window !== "undefined") {
        window.location.reload();
      }
    });
  }

  return (
    <main
      className="flex min-h-[100dvh] items-center justify-center bg-slate-100 px-4 py-10 text-slate-900"
      data-testid="partner-checkin-gate"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-7 shadow-sm">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-slate-600">
          <ShieldCheck className="h-4 w-4 text-emerald-700" />
          Certified Partner Check-In
        </div>
        <h1 className="mt-2 text-xl font-semibold tracking-tight text-slate-900">
          CC Patio × PrimeView · Storefront &amp; WooCommerce Portal
        </h1>
        <p className="mt-2 text-xs leading-relaxed text-slate-600">
          Confirm your name and work email to open the certified storefront portal and attribute
          Activity Log updates. Approved domains:{" "}
          <span className="font-mono font-semibold text-slate-800">
            {allowedDomains.map((d) => `@${d}`).join(", ") || "@primeview.com, @ccpatio.com"}
          </span>
          .
        </p>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <label className="block text-xs font-semibold text-slate-700">
            Your Name
            <input
              type="text"
              required
              autoComplete="name"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="e.g. Yardi / John"
              data-testid="partner-checkin-name"
              className="mt-1 block w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </label>
          <label className="block text-xs font-semibold text-slate-700">
            Work Email
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@primeview.com"
              data-testid="partner-checkin-email"
              className="mt-1 block w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </label>

          {error ? (
            <p
              className="rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900"
              data-testid="partner-checkin-error"
            >
              {error}
            </p>
          ) : null}

          <button
            type="submit"
            disabled={pending}
            data-testid="partner-checkin-submit"
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {pending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Lock className="h-4 w-4" />
            )}
            Continue to Portal
          </button>
        </form>
      </div>
    </main>
  );
}
