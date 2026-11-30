"use client";

import { useState } from "react";
import { PAYMENT_FLAGS_HEADING, paymentFlagLine, type PaymentFlag } from "@/lib/paymentFlags";

// Payments that need the coach's look, at the top of the group's admin page
// (backlog #108): a seat paid twice, or a $20 credit that was not recorded.
// Each line says who, what happened and the step that is the coach's. The
// site refunds nothing; "Mark checked" only clears the line.

function fmtWhen(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function PaymentFlags({
  cohortId,
  flags,
  onChanged,
}: {
  cohortId: string;
  flags: readonly PaymentFlag[];
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (flags.length === 0) return null;

  async function close(flagId: string) {
    setBusy(flagId);
    setError(null);
    try {
      const res = await fetch(`/api/admin/cohorts/${cohortId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "close_flag", flagId }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) setError(data?.error ?? "Couldn't clear that line.");
      onChanged();
    } catch {
      setError("Network error.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="space-y-3" aria-labelledby="payment-flags-heading">
      <h2 id="payment-flags-heading" className="text-sm font-semibold uppercase tracking-wide text-yellow-200">
        {PAYMENT_FLAGS_HEADING}
      </h2>
      <ul className="space-y-2">
        {flags.map((flag) => {
          const line = paymentFlagLine(flag);
          const when = fmtWhen(flag.created_at);
          return (
            <li
              key={flag.id}
              className="flex items-start justify-between gap-3 rounded-xl border border-yellow-400/30 bg-yellow-400/10 px-4 py-3 max-sm:flex-col max-sm:gap-2"
            >
              <div className="min-w-0">
                <p className="text-sm font-semibold text-white [overflow-wrap:anywhere]">{line.title}</p>
                <p className="mt-1 text-sm leading-relaxed text-white/80">{line.body}</p>
                <p className="mt-1 text-xs text-white/60 [overflow-wrap:anywhere]">
                  {[flag.email, when, flag.stripe_session_id ? `Stripe ${flag.stripe_session_id}` : ""]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <button
                type="button"
                disabled={busy === flag.id}
                onClick={() => void close(flag.id)}
                className="min-h-[44px] shrink-0 rounded-full border border-white/35 px-4 text-sm font-semibold text-white transition hover:border-white/60 disabled:opacity-40"
              >
                {busy === flag.id ? "Saving…" : "Mark checked"}
              </button>
            </li>
          );
        })}
      </ul>
      {error && <p className="text-sm text-red-300">{error}</p>}
    </section>
  );
}
