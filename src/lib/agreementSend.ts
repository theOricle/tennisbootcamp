import "server-only";
import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import type { Cohort } from "@/types/cohort";
import { businessPhone, mailingAddress } from "@/content/business";
import { AGREEMENT_BUSY_LINE, AGREEMENT_HELD_LINE } from "@/lib/agreementLines";
import { agreementSignupKey, agreementTerms, type AgreementPayment, type AgreementTerms } from "@/lib/agreementTerms";
import { emailConfigured, sendEnrollmentAgreementEmail, type AgreementSent } from "@/lib/email";
import { etransferRecipient } from "@/lib/paymentTransitions";
import { cardPaymentIsLive } from "@/lib/payments";
import { SUBMISSION_LIMIT_ERROR } from "@/lib/submissionLimits";
import { createServiceClient } from "@/lib/supabase/service";
import { normalizeEmail } from "@/lib/supabase/adminUsers";

// When the written agreement goes, and what waits on it (backlog #2b).
//
// The rule: the site shows the e-transfer details, or opens the card
// checkout, only once the mail service has accepted the agreement email for
// that sign-up. A refused send, or a supplier address or phone that is not
// set, holds the payment step: the route answers 503 with
// `agreementHeld: true` and the page shows the line with "Try again". With
// no email key at all (local) the send is logged as skipped and the flow
// goes on, as every other email does.
//
// At most one agreement per sign-up. The accepted send is recorded once in
// public.payment_flags (migration 0015; kind "agreement_sent", unique by
// kind and ref, so no migration): the ref names the block, the account
// holder's address, the players and the terms (agreementSignupKey), and a
// sign-up whose record reads "accepted" is never sent again. The row is
// written closed (resolved_at set) and with no cohort, so it never shows
// under "Needs a look" on the coach's page. The claim comes before the send:
// of two requests at the same moment one sends and the other waits ("busy",
// the same held answer), and a send that was refused releases its claim so
// "Try again" can send. A claim left "sending" by a request that died is
// taken over after two minutes. While the flags table is not there (no
// database, or migration 0015 not run) nothing can be recorded, and the
// agreement is sent each time rather than never.
//
// The record keeps what was sent. Its `detail` reads "accepted" on the first
// line, then the email's subject and, after a blank line, its plain text:
// the very message the mail service was handed, never a second build of it,
// so the terms a family was sent can be shown after the group has changed.
// The claim reads the first line only. Nothing reads the text below it: no
// page, no answer to a visitor and no log line. A copy that can't be saved
// leaves the record at "accepted" alone and never holds the payment step.

/** The record's kind in public.payment_flags. */
export const AGREEMENT_SENT_KIND = "agreement_sent";

/** How long a claim may read "sending" before another request may take it over. */
export const AGREEMENT_CLAIM_STALE_MS = 2 * 60 * 1000;

/** The once-only name of a sign-up's agreement: the block, then a digest of who and on what terms. */
export function agreementRef(cohort: Cohort, terms: AgreementTerms): string {
  const digest = createHash("sha256").update(agreementSignupKey(cohort, terms)).digest("hex").slice(0, 40);
  return `${cohort.id.slice(0, 200)}|${digest}`;
}

/**
 * mine      this request holds the claim and sends;
 * accepted  the agreement for this sign-up was already accepted: nothing to send;
 * busy      another request is sending it right now;
 * off       nothing can be recorded (no database, or no flags table).
 */
export type AgreementClaim = "mine" | "accepted" | "busy" | "off";

function configured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

/** What is kept of an accepted agreement: the subject and plain text the mail service was handed. */
export type AgreementCopy = { subject: string; text: string };

/** The record's `detail` for an accepted send: "accepted", then the subject, a blank line and the text. */
export function agreementRecordDetail(copy?: AgreementCopy | null): string {
  if (!copy) return "accepted";
  return `accepted\n${copy.subject.replace(/[\r\n]+/g, " ")}\n\n${copy.text}`;
}

/** True when a record's `detail` says the agreement was accepted: its first line, whatever is kept below. */
export function agreementRecordAccepted(detail: string | null | undefined): boolean {
  return (detail ?? "").split("\n", 1)[0] === "accepted";
}

export async function claimAgreementSend(input: { ref: string; email: string; now?: Date }): Promise<AgreementClaim> {
  if (!configured()) return "off";
  const now = input.now ?? new Date();
  try {
    const supabase = createServiceClient();
    const { error } = await supabase.from("payment_flags").insert({
      kind: AGREEMENT_SENT_KIND,
      ref: input.ref,
      cohort_id: null,
      email: normalizeEmail(input.email) || null,
      player_name: null,
      detail: "sending",
      stripe_session_id: null,
      created_at: now.toISOString(),
      resolved_at: now.toISOString(),
    });
    if (!error) return "mine";
    if (error.code !== "23505") {
      console.error("Agreement record not written; the agreement is sent without one:", error.code ?? "unknown");
      return "off";
    }
    const { data } = await supabase
      .from("payment_flags")
      .select("detail, created_at")
      .eq("kind", AGREEMENT_SENT_KIND)
      .eq("ref", input.ref)
      .maybeSingle();
    if (agreementRecordAccepted((data as { detail?: string | null } | null)?.detail)) return "accepted";
    // A send that was refused released its claim; one whose request died
    // left it "sending". Either is taken over by a guarded write, so of two
    // requests only one gets it.
    const stamp = { detail: "sending", created_at: now.toISOString() };
    const released = await supabase
      .from("payment_flags")
      .update(stamp)
      .eq("kind", AGREEMENT_SENT_KIND)
      .eq("ref", input.ref)
      .eq("detail", "released")
      .select("id");
    if (((released.data as unknown[] | null) ?? []).length > 0) return "mine";
    const stale = await supabase
      .from("payment_flags")
      .update(stamp)
      .eq("kind", AGREEMENT_SENT_KIND)
      .eq("ref", input.ref)
      .eq("detail", "sending")
      .lt("created_at", new Date(now.getTime() - AGREEMENT_CLAIM_STALE_MS).toISOString())
      .select("id");
    if (((stale.data as unknown[] | null) ?? []).length > 0) return "mine";
    return "busy";
  } catch (err) {
    console.error("Agreement record not read; the agreement is sent without one:", err instanceof Error ? err.name : typeof err);
    return "off";
  }
}

/**
 * Close a claim this request holds: the send was accepted, or it was refused
 * and may be tried again. An accepted send is closed with what was sent
 * (`copy`) below the first line, in the one guarded write; if that write is
 * refused the record is closed as "accepted" alone, so a copy that can't be
 * saved neither sends the agreement twice nor holds the payment step. A
 * released claim keeps no text. Never throws.
 */
export async function settleAgreementSend(ref: string, outcome: "accepted" | "released", copy?: AgreementCopy): Promise<void> {
  if (!configured()) return;
  const close = async (detail: string): Promise<string | null> => {
    try {
      const { error } = await createServiceClient()
        .from("payment_flags")
        .update({ detail })
        .eq("kind", AGREEMENT_SENT_KIND)
        .eq("ref", ref)
        .eq("detail", "sending");
      return error ? (error.code ?? "unknown") : null;
    } catch (err) {
      return err instanceof Error ? err.name : typeof err;
    }
  };
  const detail = outcome === "accepted" ? agreementRecordDetail(copy) : outcome;
  let failure = await close(detail);
  if (failure && detail !== outcome) {
    // The code only: what was sent is never put in a log line.
    console.error("Agreement text not kept; the record is closed without it:", failure);
    failure = await close(outcome);
  }
  if (failure) console.error("Agreement record not closed:", failure);
}

/** What the routes read: go on (sent, already sent, or skipped locally), or hold the payment step. */
export type AgreementOutcome =
  | { status: "sent" | "already" | "skipped" }
  | { status: "held"; reason: "settings" | "refused" | "busy" | "no_address" | "limit" };

/**
 * The agreement send gives up after this long and counts as refused: the
 * payment step holds with "Try again", and nothing has been recorded. Only
 * this send: `deliver` (src/lib/email.ts) is as it was for every other email.
 */
export const AGREEMENT_SEND_TIMEOUT_MS = 10_000;

/** The steps ensureEnrollmentAgreement takes outside this process; npm test hands in stand-ins. */
export type AgreementDeps = {
  emailConfigured: () => boolean;
  /** "sent" (or the accepted message itself, which is then kept in the record) or "skipped". */
  send: (params: { to: string; terms: AgreementTerms }) => Promise<"sent" | "skipped" | AgreementSent>;
  claim: (input: { ref: string; email: string }) => Promise<AgreementClaim>;
  settle: (ref: string, outcome: "accepted" | "released", copy?: AgreementCopy) => Promise<void>;
  /** How long the send may take; AGREEMENT_SEND_TIMEOUT_MS unless a test shortens it. */
  timeoutMs?: number;
};

const LIVE: AgreementDeps = {
  emailConfigured,
  send: sendEnrollmentAgreementEmail,
  claim: claimAgreementSend,
  settle: settleAgreementSend,
};

/** The supplier's address or phone is not set while email is: no agreement can go, so payment waits. */
export function agreementSettingsMissing(deps: Pick<AgreementDeps, "emailConfigured"> = LIVE): boolean {
  return deps.emailConfigured() && (!mailingAddress() || !businessPhone());
}

/** The send, or a refusal once `ms` have passed. The send's own late answer is dropped. */
function withinTime<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("AgreementSendTimeout")), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * Send the agreement for this sign-up unless it was already accepted, and
 * say whether payment may go on. Never throws.
 *
 * `countSend` is asked once an email is about to go (the claim is this
 * request's): the route counts that email against the day's email budget
 * there, and false means the budget is used up, so nothing is sent and the
 * claim is released ("limit").
 */
export async function ensureEnrollmentAgreement(
  input: { cohort: Cohort; to: string; terms: AgreementTerms; countSend?: () => Promise<boolean> },
  deps: AgreementDeps = LIVE
): Promise<AgreementOutcome> {
  const to = input.to.trim();
  if (!deps.emailConfigured()) {
    // Local: the send itself logs that the email was skipped.
    await deps.send({ to, terms: input.terms }).catch(() => "skipped" as const);
    return { status: "skipped" };
  }
  if (!to) return { status: "held", reason: "no_address" };
  if (!input.terms.supplier.address || !input.terms.supplier.phone) {
    console.error("Agreement email held: BUSINESS_MAILING_ADDRESS or BUSINESS_PHONE is not set.");
    return { status: "held", reason: "settings" };
  }
  const ref = agreementRef(input.cohort, input.terms);
  const claim = await deps.claim({ ref, email: to }).catch(() => "off" as const);
  if (claim === "accepted") return { status: "already" };
  if (claim === "busy") return { status: "held", reason: "busy" };
  if (input.countSend) {
    const counted = await input.countSend().catch(() => true);
    if (!counted) {
      if (claim === "mine") await deps.settle(ref, "released");
      return { status: "held", reason: "limit" };
    }
  }
  // What the mail service was handed, when the send says so: kept in the record.
  let copy: AgreementCopy | undefined;
  try {
    const sent = await withinTime(deps.send({ to, terms: input.terms }), deps.timeoutMs ?? AGREEMENT_SEND_TIMEOUT_MS);
    if (typeof sent === "object" && sent !== null && sent.status === "sent") copy = { subject: sent.subject, text: sent.text };
    else if (sent !== "sent") throw new Error("not sent");
  } catch (err) {
    console.error("Agreement email refused; the payment step is held:", err instanceof Error ? err.name : typeof err);
    if (claim === "mine") await deps.settle(ref, "released");
    return { status: "held", reason: "refused" };
  }
  if (claim === "mine") await deps.settle(ref, "accepted", copy);
  return { status: "sent" };
}

/**
 * The routes' answer while the payment step waits: the page shows the line
 * with "Try again". While another request is sending the same agreement
 * (`busy`, a second tab) the line says the email is on its way, and
 * `agreementBusy` tells the page so.
 */
export function agreementHeldResponse(reason?: "settings" | "refused" | "busy" | "no_address" | "limit"): NextResponse {
  if (reason === "busy") {
    return NextResponse.json({ error: AGREEMENT_BUSY_LINE, agreementHeld: true, agreementBusy: true }, { status: 503 });
  }
  // The day's agreements are used up: the limits' own line, as every form answers.
  if (reason === "limit") {
    return NextResponse.json({ error: SUBMISSION_LIMIT_ERROR }, { status: 429 });
  }
  return NextResponse.json({ error: AGREEMENT_HELD_LINE, agreementHeld: true }, { status: 503 });
}

/** How the agreement says the family pays: the block's own way, and whether its page offers a card too. */
export function agreementPaymentFor(cohort: Pick<Cohort, "paymentMode">): { method: AgreementPayment; cardAlso: boolean } {
  const etransfer = (cohort.paymentMode ?? "card") === "etransfer";
  return { method: etransfer ? "etransfer" : "card", cardAlso: etransfer && cardPaymentIsLive() };
}

/** The agreement's terms for a sign-up a route has checked: the block's, with the server's own settings. */
export function routeAgreementTerms(input: {
  cohort: Cohort;
  players: readonly (string | null | undefined)[];
  holderName: string | null | undefined;
  holderEmail: string;
  guardianName?: string | null;
  signedName: string | null | undefined;
  creditCents: number;
}): AgreementTerms {
  return agreementTerms({
    ...input,
    ...agreementPaymentFor(input.cohort),
    recipientEmail: etransferRecipient(),
    supplier: { address: mailingAddress(), phone: businessPhone() },
  });
}
