"use client";

/**
 * Phase 2 `/m/login`: 2-step email OTP inside the standalone `/m` scope
 * (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §2.3, ADR-2.4).
 *
 * - POST /api/auth/otp/request { email } → 200 generic, 404 when standalone OTP is off
 *   (ENABLE_STANDALONE_EMAIL_OTP unset: "codes paused"), 503 not configured, 429 too many.
 * - POST /api/auth/otp/verify { email, code } → sets the `ccpatio_m_session` cookie. The returned
 *   staff token is never written to browser storage.
 * - `next` is re-validated with `safeMobileNextTarget` (open-redirect safe, never /m/login).
 */
import { use, useEffect, useMemo, useRef, useState } from "react";
import { ANVIL_APP_NAME, ANVIL_ATTRIBUTION } from "@/lib/brand/anvil-config";
import { M_COPY, safeMobileNextTarget } from "@/lib/m/m-copy";

const RESEND_SECONDS = 30;

type Step = "email" | "code";
type Notice = { tone: "info" | "warn" | "err"; text: string } | null;

function noticeForStatus(status: number, fallback: string): Notice {
  if (status === 404) return { tone: "warn", text: M_COPY.otpPausedNotice };
  if (status === 429) return { tone: "warn", text: M_COPY.otpTooManyNotice };
  if (status === 503) return { tone: "err", text: M_COPY.otpUnavailableNotice };
  return { tone: "err", text: fallback };
}

async function postOtp(action: "request" | "verify", body: Record<string, string>) {
  const res = await fetch(`/api/auth/otp/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    cache: "no-store",
    body: JSON.stringify(body),
  });
  let message = "";
  try {
    const json = (await res.json()) as { message?: unknown; error?: unknown };
    message = typeof json.message === "string" ? json.message : "";
  } catch {
    // non-JSON body
  }
  return { status: res.status, ok: res.ok, message };
}

export default function MobileLoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = use(searchParams);
  const rawNext = Array.isArray(params.next) ? params.next[0] : params.next;
  const nextTarget = useMemo(() => safeMobileNextTarget(rawNext ?? null), [rawNext]);

  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [resendIn, setResendIn] = useState(0);
  const codeRef = useRef<HTMLInputElement>(null);
  const submittedCode = useRef<string | null>(null);

  useEffect(() => {
    if (resendIn <= 0) return;
    const t = window.setTimeout(() => setResendIn((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [resendIn]);

  useEffect(() => {
    if (step === "code") codeRef.current?.focus();
  }, [step]);

  async function requestCode() {
    const clean = email.trim();
    if (!clean || !clean.includes("@")) {
      setNotice({ tone: "err", text: "Please enter your work email." });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await postOtp("request", { email: clean });
      if (!res.ok) {
        setNotice(noticeForStatus(res.status, M_COPY.otpUnavailableNotice));
        return;
      }
      setStep("code");
      setCode("");
      submittedCode.current = null;
      setResendIn(RESEND_SECONDS);
      setNotice({ tone: "info", text: res.message || "If that email is on the staff list, a code is on the way." });
    } catch {
      setNotice({ tone: "err", text: M_COPY.otpUnavailableNotice });
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode(value: string) {
    if (!/^\d{6}$/.test(value) || submittedCode.current === value) return;
    submittedCode.current = value;
    setBusy(true);
    setNotice(null);
    try {
      const res = await postOtp("verify", { email: email.trim(), code: value });
      if (!res.ok) {
        setNotice(
          res.status === 401 || res.status === 400
            ? { tone: "err", text: M_COPY.otpBadCodeNotice }
            : noticeForStatus(res.status, M_COPY.otpBadCodeNotice),
        );
        submittedCode.current = null;
        return;
      }
      // Full navigation so the new first-party cookie is sent on the very next request.
      window.location.assign(nextTarget);
    } catch {
      submittedCode.current = null;
      setNotice({ tone: "err", text: M_COPY.otpUnavailableNotice });
    } finally {
      setBusy(false);
    }
  }

  function onCodeChange(raw: string) {
    // Accepts typing, iOS one-time-code autofill and pasted "123 456" / "123-456".
    const digits = raw.replace(/\D/g, "").slice(0, 6);
    setCode(digits);
    if (digits.length === 6) void verifyCode(digits);
  }

  return (
    <div className="m-page">
      <span data-m-hide-tabs="true" hidden />
      <header>
        <h1 className="m-title">{ANVIL_APP_NAME}</h1>
        <p className="m-muted">Sign in with the code we email you.</p>
      </header>

      {notice ? (
        <div className="m-notice" data-tone={notice.tone} role={notice.tone === "info" ? "status" : "alert"}>
          {notice.text}
        </div>
      ) : null}

      {step === "email" ? (
        <form
          className="m-card"
          onSubmit={(e) => {
            e.preventDefault();
            void requestCode();
          }}
        >
          <label className="m-label" htmlFor="m-login-email">
            {M_COPY.otpEmailLabel}
          </label>
          <input
            id="m-login-email"
            className="m-input"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <div style={{ height: 16 }} />
          <button className="m-btn" data-variant="primary" data-block="true" type="submit" disabled={busy}>
            {busy ? "Sending…" : M_COPY.otpSendCode}
          </button>
        </form>
      ) : (
        <form
          className="m-card"
          onSubmit={(e) => {
            e.preventDefault();
            void verifyCode(code);
          }}
        >
          <label className="m-label" htmlFor="m-login-code">
            {M_COPY.otpCodeLabel}
          </label>
          <div className="m-otp" onClick={() => codeRef.current?.focus()}>
            <input
              id="m-login-code"
              ref={codeRef}
              className="m-otp-input"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              aria-describedby="m-login-code-help"
              onChange={(e) => onCodeChange(e.target.value)}
              onPaste={(e) => {
                e.preventDefault();
                onCodeChange(e.clipboardData.getData("text"));
              }}
            />
            <div className="m-otp-cells" aria-hidden="true">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="m-otp-cell" data-active={i === Math.min(code.length, 5) ? "true" : "false"}>
                  {code[i] ?? ""}
                </div>
              ))}
            </div>
          </div>
          <p id="m-login-code-help" className="m-muted" style={{ marginTop: 8 }}>
            Code sent to {email.trim()}
          </p>
          <div style={{ height: 16 }} />
          <button
            className="m-btn"
            data-variant="primary"
            data-block="true"
            type="submit"
            disabled={busy || code.length !== 6}
          >
            {busy ? "Checking…" : M_COPY.otpVerify}
          </button>
          <div style={{ height: 12 }} />
          <div className="m-row">
            <button className="m-btn" type="button" disabled={busy || resendIn > 0} onClick={() => void requestCode()}>
              {resendIn > 0 ? `${M_COPY.otpResend} (${resendIn}s)` : M_COPY.otpResend}
            </button>
            <button
              className="m-btn"
              type="button"
              disabled={busy}
              onClick={() => {
                setStep("email");
                setCode("");
                setNotice(null);
              }}
            >
              {M_COPY.otpUseDifferentEmail}
            </button>
          </div>
        </form>
      )}
      <footer
        className="m-muted"
        data-m-attribution="true"
        style={{ fontSize: 12, textAlign: "center", paddingTop: 8 }}
      >
        {ANVIL_ATTRIBUTION}
      </footer>
    </div>
  );
}
