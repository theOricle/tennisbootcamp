"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { LiveStatus } from "@/components/ui/Input";
import { FOCUS_RING } from "@/components/ui/focus";
import { AGREEMENT_EMAILED_LINE } from "@/lib/agreementLines";
import {
  parseEtransferDetails,
  takeEtransferRaw,
  tabStorage,
  type EtransferDetails,
} from "@/lib/etransferHandoff";

// The amount, the address and the message of an e-transfer, as one box: on
// the sign-up page's last step, and again on the page after it (backlog
// #101), so both read the same.

/** Under the box, on the step and on the page after it. */
export const ETRANSFER_MEMO_NOTE =
  "Put the message on the transfer exactly as shown — it's how we match your payment to your spot.";

/** After it on the step only: the page after says nothing of an inbox while it shows the details. */
export const ETRANSFER_EMAILED_NOTE = "We've also emailed you these details.";

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked — the value is visible and selectable anyway.
    }
  }
  return (
    <>
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={`Copy ${label}`}
        className={`min-h-[44px] shrink-0 rounded-full border border-white/35 px-4 text-sm font-semibold text-white/80 transition hover:border-[#B4E655]/50 hover:text-white ${FOCUS_RING}`}
      >
        {copied ? "Copied" : "Copy"}
      </button>
      {/* The change of words is announced, not only shown (audit M19). */}
      <LiveStatus message={copied ? `${label[0].toUpperCase()}${label.slice(1)} copied` : ""} />
    </>
  );
}

/** The three rows: Amount, Send to, Message. */
export function EtransferDetailsBox({ details }: { details: EtransferDetails }) {
  return (
    <div className="divide-y divide-white/10 rounded-xl border border-white/10 bg-white/5 text-sm">
      <div className="px-4 py-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-white/60">Amount</p>
        <p className="mt-1 text-xl font-semibold text-white">{details.amount}</p>
        {details.breakdown && <p className="mt-0.5 text-xs text-white/70">{details.breakdown}</p>}
      </div>
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-white/60">Send to</p>
          <p className="mt-1 break-all font-medium text-[#B4E655]">{details.recipientEmail}</p>
        </div>
        <CopyButton value={details.recipientEmail} label="email address" />
      </div>
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-white/60">Message</p>
          <p className="mt-1 font-medium text-white">{details.memo}</p>
        </div>
        <CopyButton value={details.memo} label="message" />
      </div>
    </div>
  );
}

const noSubscription = () => () => undefined;

/**
 * The details the step left in this tab (src/lib/etransferHandoff.ts), taken
 * out of the store as they are read. Null on the server and on the first
 * paint, so the server's markup and the browser's agree; null for good when
 * nothing was left.
 */
function useEtransferDetails(cohortId: string): EtransferDetails | null {
  const raw = useSyncExternalStore(
    noSubscription,
    () => takeEtransferRaw(tabStorage(), cohortId),
    () => null
  );
  return useMemo(() => parseEtransferDetails(raw), [raw]);
}

/**
 * The page after "I've sent the e-transfer", signed out: the details drawn
 * as the step drew them, or, with none there (another device, a reload, a
 * later visit), the sentence that says they are in the inbox. Never both.
 * `otherLine` is the line for a family enrolling another player, shown only
 * while the details say some players were already paid (backlog #88).
 */
export function EtransferDetailsFromStep({
  cohortId,
  inboxLine,
  otherLine = null,
}: {
  cohortId: string;
  inboxLine: string;
  otherLine?: string | null;
}) {
  const details = useEtransferDetails(cohortId);
  if (!details) return <p className="mt-2 text-sm leading-relaxed text-white/65">{inboxLine}</p>;
  return <EtransferDetailsSection details={details} otherLine={otherLine} className="mt-6" />;
}

/** The first "What happens next" step: it points at the details while the page shows them, else at the inbox. */
export function EtransferFirstStep({ cohortId, inbox, onPage }: { cohortId: string; inbox: string; onPage: string }) {
  return <>{useEtransferDetails(cohortId) ? onPage : inbox}</>;
}

/**
 * The heading, the box and the note, as the page after the step shows them;
 * then, when some players were already paid, the line for a family enrolling
 * another player (signed out only: the page passes it only then).
 */
export function EtransferDetailsSection({
  details,
  otherLine = null,
  className = "",
}: {
  details: EtransferDetails;
  otherLine?: string | null;
  className?: string;
}) {
  return (
    <section aria-labelledby="etransfer-details-heading" className={className}>
      <h2 id="etransfer-details-heading" className="mb-3 text-sm font-semibold text-white">
        Your e-transfer details
      </h2>
      <EtransferDetailsBox details={details} />
      <p className="mt-3 text-xs text-white/70">{ETRANSFER_MEMO_NOTE}</p>
      {/* The agreement went out before these details were shown (backlog #2b). */}
      {details.agreementEmailed && <p className="mt-2 text-xs text-white/70">{AGREEMENT_EMAILED_LINE}</p>}
      {details.somePaid && otherLine && <p className="mt-3 text-sm leading-relaxed text-white/65">{otherLine}</p>}
    </section>
  );
}
