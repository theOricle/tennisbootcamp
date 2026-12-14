"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/browser";
import { trackEvent } from "@/lib/analytics";
import { PasswordToggleIcon } from "@/components/ui/PasswordToggleIcon";
import { FieldError, INPUT_CLASS, LABEL_CLASS, LiveStatus, fieldA11y } from "@/components/ui/Input";
import { FOCUS_RING } from "@/components/ui/focus";
import { SIDE_LINE_LINK } from "@/components/ui/MainAction";
import { TEXT_LINK_CLASS } from "@/components/ui/TextLink";
import { useQuizStatus } from "@/lib/useQuizStatus";
import { FIELD_MESSAGES, emailError } from "@/lib/formValidation";
import {
  AFTER_LOGIN_DEFAULT,
  callbackNotice,
  loginErrorMessage,
  safeNextPath,
} from "@/lib/authFlow";
import { afterSignInPath } from "@/lib/signInCode";

// Standalone links are 44px targets (audit L4): "Forgot password?" beside its
// label, "Send a new link →" under the notice. The two links that end a
// sentence under the button wear SIDE_LINE_LINK instead: the same 44px, by
// padding that leaves the line where it was.
const linkClass = `${TEXT_LINK_CLASS} text-[#B4E655] hover:underline`;

// The page reads `?error=` (an auth-callback refusal) and `?next=` (where to
// land after signing in — audit M20, L21). useSearchParams needs a Suspense
// boundary at prerender time; the fallback is the same form with neither, so
// the first paint is never blank.
export default function LoginPage() {
  return (
    <Suspense fallback={<LoginForm notice={null} nextPath={AFTER_LOGIN_DEFAULT} />}>
      <LoginFormWithParams />
    </Suspense>
  );
}

function LoginFormWithParams() {
  const params = useSearchParams();
  return (
    <LoginForm
      notice={callbackNotice(params.get("error"))}
      nextPath={safeNextPath(params.get("next"))}
    />
  );
}

function LoginForm({ notice, nextPath }: { notice: string | null; nextPath: string }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // Checked when Sign in is pressed (and the email when it loses focus); the
  // button stays enabled (audit M19).
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  // The lines under Sign in. A quiz-taker already has an account for their
  // email (the quiz creates one), so they are told how to get in, not sent
  // round again (owner, 2026-10-12). Signed out, a browser cannot tell who is
  // at it (owner, 2026-11-18), so every visitor reads both: the quiz for
  // someone new, then the hint for someone who took it. Signed in, the
  // account decides, as before: the hint with quiz answers on file, the quiz
  // line otherwise and while the account is read.
  const quiz = useQuizStatus();
  const showQuizLine = quiz.state !== "taken";
  const showAccountHint = !quiz.signedIn || quiz.state === "taken";

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loading) return;
    const nextErrors = {
      email: emailError(email) ?? undefined,
      password: password ? undefined : FIELD_MESSAGES.passwordMissing,
    };
    setFieldErrors(nextErrors);
    if (nextErrors.email || nextErrors.password) {
      document.getElementById(nextErrors.email ? "login-email" : "login-password")?.focus();
      return;
    }
    setLoading(true);
    setError(null);

    const supabase = createClient();
    const { error: authError } = await supabase.auth.signInWithPassword({ email, password });

    if (authError) {
      // Plain words and the one way out — never Supabase's own message.
      setError(loginErrorMessage(authError.message));
      setLoading(false);
      return;
    }

    // Backlog #92: an account with an authenticator app (the coach's) owes
    // its 6-digit code before it goes on; the code page keeps `next`. An
    // account with no factor goes straight through, as before. This only
    // picks the next page: the server decides what any session may open.
    let destination = nextPath;
    try {
      const { data: levels } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      destination = afterSignInPath(levels, nextPath);
    } catch {
      // The levels could not be read: go on, and the server gate decides.
    }

    trackEvent("login_success");
    router.push(destination);
    router.refresh();
  }

  return (
    // Top-aligned on phones (audit L9): the sticky header already takes the
    // top of the screen, so a full-height centred card left a blank band.
    <main className="flex min-h-[calc(100svh-80px)] items-start justify-center bg-[#061427] px-6 pb-16 pt-10 text-white md:items-center md:pt-0">
      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <h1 className="text-2xl font-semibold">Sign in to your account</h1>
          <p className="mt-2 text-sm text-white/70">
            Access your enrollments and training dashboard.
          </p>
        </div>

        {notice && (
          <div
            role="status"
            className="mb-5 rounded-2xl border border-yellow-200/30 bg-yellow-200/5 px-5 py-4 text-sm text-white/80"
          >
            <p>{notice}</p>
            <Link href="/auth/forgot-password" className={`mt-1 font-semibold ${linkClass}`}>
              Send a new link →
            </Link>
          </div>
        )}

        <form
          noValidate
          onSubmit={handleSubmit}
          className="space-y-5 rounded-3xl border border-white/10 bg-white/5 p-8"
        >
          <div className="grid gap-1.5">
            <label htmlFor="login-email" className={LABEL_CLASS}>Email</label>
            <input
              id="login-email"
              type="email"
              inputMode="email"
              autoComplete="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (fieldErrors.email && !emailError(e.target.value)) {
                  setFieldErrors((f) => ({ ...f, email: undefined }));
                }
              }}
              onBlur={(e) => {
                if (e.target.value.trim()) {
                  setFieldErrors((f) => ({ ...f, email: emailError(e.target.value) ?? undefined }));
                }
              }}
              placeholder="you@example.com"
              required
              className={INPUT_CLASS}
              {...fieldA11y("login-email", { error: fieldErrors.email })}
            />
            <FieldError fieldId="login-email" message={fieldErrors.email} />
          </div>

          <div className="grid gap-1.5">
            <div className="flex items-center justify-between">
              <label htmlFor="login-password" className={LABEL_CLASS}>Password</label>
              <Link href="/auth/forgot-password" className={`-my-2 text-sm ${linkClass}`}>
                Forgot password?
              </Link>
            </div>
            <div className="relative">
              <input
                id="login-password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (fieldErrors.password && e.target.value) {
                    setFieldErrors((f) => ({ ...f, password: undefined }));
                  }
                }}
                required
                className={`${INPUT_CLASS} pr-12`}
                {...fieldA11y("login-password", { error: fieldErrors.password })}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                className={`absolute inset-y-0 right-0 flex items-center rounded-r-2xl px-3 text-white/70 hover:text-white ${FOCUS_RING}`}
              >
                <PasswordToggleIcon visible={showPassword} />
              </button>
            </div>
            <FieldError fieldId="login-password" message={fieldErrors.password} />
          </div>

          {error && (
            <p role="alert" className="text-sm text-red-400">
              {error}
            </p>
          )}

          <LiveStatus message={loading ? "Signing you in…" : ""} />
          <button
            type="submit"
            aria-disabled={loading || undefined}
            className={`inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-full bg-[#B4E655] px-6 py-3 text-sm font-semibold text-[#061427] hover:brightness-110 ${loading ? "cursor-wait opacity-80" : ""} ${FOCUS_RING}`}
          >
            {loading && (
              <svg className="h-4 w-4 motion-safe:animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
            )}
            {loading ? "Signing in…" : "Sign in"}
          </button>

          {showQuizLine && (
            <p className="text-center text-sm text-white/70">
              New here?{" "}
              <Link href="/intake" className={SIDE_LINE_LINK}>
                Take the 2-minute quiz →
              </Link>
            </p>
          )}
          {showAccountHint && (
            <p className="text-center text-sm text-white/70">
              Took the quiz already? An account was created for your email. Never set a
              password?{" "}
              <Link href="/auth/forgot-password" className={SIDE_LINE_LINK}>
                Send yourself a link →
              </Link>
            </p>
          )}
        </form>
      </div>
    </main>
  );
}
