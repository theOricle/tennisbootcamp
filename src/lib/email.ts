import "server-only";
import { createHash } from "node:crypto";
import { Resend } from "resend";
import type { Recommendation } from "@/lib/recommend";
import { formatResendError, withoutAddresses } from "@/lib/emailResult";
import { CONTACT_EMAIL } from "@/content/business";
import {
  buildAssessmentSlotTakenAdminEmail,
  buildAssessmentSlotTakenEmail,
  buildDoublePaymentAdminEmail,
  buildPaidOntoClosedCohortAdminEmail,
} from "@/lib/paymentNoticeBodies";
import {
  buildLinkEmail,
  buildRecommendationEmail,
  buildBookingConfirmationEmail,
  buildAssessmentRequestReceivedEmail,
  buildAssessmentRequestAdminEmail,
  buildCohortInviteEmail,
  buildCohortConfirmedEmail,
  buildSessionCancelledEmail,
  buildAssessmentCompleteEmail,
  buildEtransferInstructionsEmail,
  buildPaymentReceivedEmail,
  buildEnrolledEmail,
  buildAccountSetupEmail,
  buildEtransferPendingAdminEmail,
  buildEnrollmentAgreementEmail,
  buildPaymentUnmatchedAdminEmail,
  type CohortInviteParams,
  type EmailGroup,
} from "@/lib/emailBodies";

import type { AgreementTerms } from "@/lib/agreementTerms";

export type { EmailGroup, Subject } from "@/lib/emailBodies";

// Bodies live in emailBodies.ts (pure, rendered by test-privacy.ts); this
// file only sends them. Every email a family receives about a group takes
// `group`, the group as its card names it (emailGroup, src/lib/groupForEmail.ts;
// backlog #109), and never the coach's block label.
const FROM = "Tennis Bootcamp <noreply@send.tennisbootcamp.ca>";
const INBOX = "info@tennisbootcamp.ca";

// ─── Delivery ─────────────────────────────────────────────────────────────────

/**
 * Is Resend configured? Without a key every send below logs a stub and
 * returns, which is right for local dev but must never be reported to a coach
 * as a delivered email — callers that tell a human what happened check this.
 */
export function emailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY);
}

/**
 * A send the provider refused. Carries the provider's own words with any
 * email address taken out, and never the recipient, in its message or as a
 * property: an error is logged whole, and no address reaches a log
 * (backlog #83).
 */
export class EmailSendError extends Error {
  constructor(reason: string) {
    super(`Resend refused the message: ${withoutAddresses(reason)}`);
    this.name = "EmailSendError";
  }
}

/**
 * What a log line says about a failed send: the error's name, and the
 * provider's reason when the error is ours (its addresses are already
 * out). Any other error gives its name only.
 */
export function emailFailureForLog(err: unknown): string {
  if (err instanceof EmailSendError) return `${err.name}: ${err.message}`;
  return err instanceof Error ? err.name : typeof err;
}

/**
 * The one place a message leaves the app.
 *
 * `resend.emails.send()` RESOLVES with `{ data, error }` on an API failure —
 * it does not reject. Awaiting it without reading `error` therefore succeeds
 * whatever happened, which is why invite emails could silently never arrive
 * while the admin screen reported them sent. Read the error, raise it.
 */
async function deliver(params: {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Where a reply lands; FROM is a no-reply address. */
  replyTo?: string;
}, options?: { idempotencyKey: string }): Promise<void> {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    // Callers stub out before reaching here; this is the safety net.
    throw new EmailSendError("RESEND_API_KEY is not set");
  }
  const resend = new Resend(key);
  // `options` is the written agreement's alone (its idempotency key); every
  // other email is sent as it always was.
  const { error } = options
    ? await resend.emails.send({ from: FROM, ...params }, options)
    : await resend.emails.send({ from: FROM, ...params });
  if (error) throw new EmailSendError(formatResendError(error));
}

// ─── Player emails ────────────────────────────────────────────────────────────
// Every email to a player except the link email carries the CASL sender and
// unsubscribe lines. Replies reach the inbox (FROM is no-reply), so "reply to
// this email" is a working opt-out.

export async function sendLinkEmail(
  to: string,
  subject: string,
  link: string,
  actionLabel: string
): Promise<void> {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    // The link signs its reader in, so it never reaches a log, nor does the
    // address it was for (backlog #83).
    console.log("[STUB EMAIL — set RESEND_API_KEY] A link email was skipped.");
    return;
  }
  await deliver({ to, ...buildLinkEmail(subject, link, actionLabel) });
}

/**
 * The quiz result. `provisionalTierName` is the self-estimate's tier (owner
 * D4) or null when the player named no level; `participantName` is the first
 * player the quiz was about, when that isn't the holder (audit M17, M35).
 */
export async function sendRecommendationEmail(
  to: string,
  name: string,
  recommendations: Recommendation[],
  provisionalTierName?: string | null,
  participantName?: string | null
): Promise<void> {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    console.log("[STUB EMAIL — set RESEND_API_KEY] A recommendations email was skipped.");
    return;
  }
  await deliver({
    to,
    ...buildRecommendationEmail(name, recommendations, provisionalTierName, participantName),
    replyTo: CONTACT_EMAIL,
  });
}

export async function sendBookingConfirmationEmail(params: {
  /** The account holder — every email goes to them. */
  to: string;
  name: string;
  /** Who the assessment is for, when that isn't the holder. */
  participantName?: string | null;
  dateLabel: string;
  timeLabel: string;
  locationLabel?: string | null;
}): Promise<void> {
  const { to, ...rest } = params;
  const email = buildBookingConfirmationEmail(rest);
  if (!process.env.RESEND_API_KEY) {
    console.log("[STUB EMAIL — set RESEND_API_KEY] A booking confirmation email was skipped.");
    return;
  }
  await deliver({ to, ...email, replyTo: CONTACT_EMAIL });
}

export async function sendAssessmentRequestReceivedEmail(params: {
  /** The account holder — every email goes to them. */
  to: string;
  name: string;
  /** Who the request is for, when that isn't the holder. */
  participantName?: string | null;
}): Promise<void> {
  const { to, ...rest } = params;
  const email = buildAssessmentRequestReceivedEmail(rest);
  if (!process.env.RESEND_API_KEY) {
    console.log("[STUB EMAIL — set RESEND_API_KEY] An assessment request received email was skipped.");
    return;
  }
  await deliver({ to, ...email, replyTo: CONTACT_EMAIL });
}

/** Internal notification to the inbox when a prospect requests a time. */
export async function sendAssessmentRequestAdminEmail(params: {
  name: string;
  /** The player, when the account holder is booking for someone else. */
  participantName?: string | null;
  email: string;
  phone?: string | null;
  selfLevel?: string | null;
  preferredTimes: string[];
  note?: string | null;
}): Promise<void> {
  const email = buildAssessmentRequestAdminEmail(params);
  if (!process.env.RESEND_API_KEY) {
    console.log(`[STUB EMAIL — set RESEND_API_KEY] An admin assessment request email was skipped → ${INBOX}`);
    return;
  }
  await deliver({ to: INBOX, ...email });
}

// ─── Cohort emails (Phase 3) ──────────────────────────────────────────────────

/**
 * Personal cohort invitation with the 48-hour hold and the enroll link.
 * `tierNames` carries the cohort's tier band (derived from level_min/level_max)
 * so the invitee sees which tier band the group is for.
 */
export async function sendCohortInviteEmail(
  params: CohortInviteParams & {
    /** The account holder — every email goes to them. */
    to: string;
  }
): Promise<void> {
  const { to, ...rest } = params;
  if (!process.env.RESEND_API_KEY) {
    // The enroll link carries the invite's token: never logged (backlog #83).
    console.log("[STUB EMAIL — set RESEND_API_KEY] A cohort invitation email was skipped.");
    return;
  }
  await deliver({ to, ...buildCohortInviteEmail(rest), replyTo: CONTACT_EMAIL });
}

/** Cohort reached minimum — everyone paid gets the schedule. */
export async function sendCohortConfirmedEmail(params: {
  /** The account holder — every email goes to them. */
  to: string;
  /** Which player on the account is in, when that isn't the holder. */
  participantName?: string | null;
  /** The group as its card names it, with its class days and dates. */
  group: EmailGroup;
  sessionLines: string[]; // "Tue Sep 8 · 6–7pm"
}): Promise<void> {
  const { to, ...rest } = params;
  const email = buildCohortConfirmedEmail(rest);
  if (!process.env.RESEND_API_KEY) {
    console.log("[STUB EMAIL — set RESEND_API_KEY] A cohort confirmed email was skipped.");
    return;
  }
  await deliver({ to, ...email, replyTo: CONTACT_EMAIL });
}

/**
 * A session was cancelled by us. With `makeup` set the make-up is booked; with
 * `makeup: null` the cancellation passed the cap and converts to credit.
 */
export async function sendSessionCancelledEmail(params: {
  to: string;
  /** The group as its card names it, with its class days and dates. */
  group: EmailGroup;
  dateLabel: string;      // "Wednesday, July 30"
  reasonLine: string;     // one plain sentence
  makeup: { dateLabel: string; newEndDateLabel: string } | null;
  makeupMaxWeeks: number;
}): Promise<void> {
  const { to, ...rest } = params;
  const email = buildSessionCancelledEmail(rest);
  if (!process.env.RESEND_API_KEY) {
    console.log("[STUB EMAIL — set RESEND_API_KEY] A session cancelled email was skipped.");
    return;
  }
  await deliver({ to, ...email, replyTo: CONTACT_EMAIL });
}

// ─── sendAssessmentCompleteEmail ──────────────────────────────────────────────

export async function sendAssessmentCompleteEmail(params: {
  /** The account holder — every email goes to them. */
  to: string;
  name: string;
  /** Whose level this is, when that isn't the holder. */
  participantName?: string | null;
  levelLabel: string;
  coachNote: string;
}): Promise<void> {
  const { to, ...rest } = params;
  const email = buildAssessmentCompleteEmail(rest);
  if (!process.env.RESEND_API_KEY) {
    console.log("[STUB EMAIL — set RESEND_API_KEY] An assessment complete email was skipped.");
    return;
  }
  await deliver({ to, ...email, replyTo: CONTACT_EMAIL });
}

// ─── E-transfer rail (backlog #12) ────────────────────────────────────────────

/**
 * Enrollment received on an e-transfer cohort: the amount, where to send it,
 * and the message to put on the transfer. The spot is held until the coach
 * confirms the transfer arrived; the confirmed email follows from there.
 */
export async function sendEtransferInstructionsEmail(params: {
  to: string;
  firstName: string;
  /** The group as its card names it, with its class days and dates. */
  group: EmailGroup;
  priceCents: number;
  creditCents: number;   // 0 when no unused assessment credit
  amountCents: number;   // price − credit
  recipientEmail: string;
  /** The message for the transfer: the player's name and the block's label, which the coach matches payments by. */
  memo: string;
  cardUrl: string | null; // enroll link (with invite token) for "pay by card instead"; null while card payments are not live
  /** When the hold ends, in words, once seats are held for a stated time; else null. */
  heldUntil?: string | null;
}): Promise<void> {
  const { to, ...rest } = params;
  const email = buildEtransferInstructionsEmail(rest);
  if (!process.env.RESEND_API_KEY) {
    console.log("[STUB EMAIL — set RESEND_API_KEY] An e-transfer instructions email was skipped.");
    return;
  }
  await deliver({ to, ...email, replyTo: CONTACT_EMAIL });
}

/**
 * The coach confirmed the transfer arrived (backlog #15). Only the admin
 * mark-paid path sends this — card payers already get a Stripe receipt — and
 * it is suppressed when the same payment confirms the cohort, so nobody gets
 * a receipt and a confirmation in the same beat.
 *
 * `amountCents` is the after-credit figure the coach was told to expect
 * (inviteAmountDueCents); it is never recomputed here. The email names the
 * group with the class days and dates its card showed (backlog #109), and no
 * group size.
 */
export async function sendPaymentReceivedEmail(params: {
  /** The account holder — every email goes to them. */
  to: string;
  /** Which player on the account the payment is for. */
  participantName?: string | null;
  programTitle: string;
  /** The group as its card names it, with its class days and dates. */
  group: EmailGroup;
  /** What actually arrived, after any assessment credit. */
  amountCents: number;
}): Promise<void> {
  const { to, ...rest } = params;
  const email = buildPaymentReceivedEmail(rest);
  if (!process.env.RESEND_API_KEY) {
    console.log("[STUB EMAIL — set RESEND_API_KEY] A payment received email was skipped.");
    return;
  }
  await deliver({ to, ...email, replyTo: CONTACT_EMAIL });
}

/**
 * An enrollment was saved under an email that already has an account (audit
 * H5): the fact and the dashboard link, in place of the set-password email a
 * brand-new address gets. `paid` is false while an e-transfer is on its way.
 */
export async function sendEnrolledEmail(params: {
  /** The account holder — every email goes to them. */
  to: string;
  name: string;
  /** The player, when that isn't the holder. */
  participantName?: string | null;
  /** The group as its card names it, with its class days and dates. */
  group: EmailGroup;
  paid: boolean;
}): Promise<void> {
  const { to, ...rest } = params;
  const email = buildEnrolledEmail(rest);
  if (!process.env.RESEND_API_KEY) {
    console.log("[STUB EMAIL — set RESEND_API_KEY] An enrolled email was skipped.");
    return;
  }
  await deliver({ to, ...email, replyTo: CONTACT_EMAIL });
}

/**
 * A guest enrollment's one account email (owner, 2026-10-12): the players
 * it enrolled, the fact, and the set-password link that opens the dashboard.
 * Sent to an address with no usable account yet — brand new, or provisioned
 * silently and never signed in. An activation link, so no commercial footer.
 */
export async function sendAccountSetupEmail(params: {
  to: string;
  playerNames: readonly string[];
  /** The group as its card names it, with its class days and dates. */
  group: EmailGroup;
  paid: boolean;
  link: string;
}): Promise<void> {
  const { to, ...rest } = params;
  const email = buildAccountSetupEmail(rest);
  if (!process.env.RESEND_API_KEY) {
    // The link sets up or opens the account: never logged (backlog #83).
    console.log("[STUB EMAIL — set RESEND_API_KEY] An account email was skipped.");
    return;
  }
  await deliver({ to, ...email });
}

/**
 * The written agreement (backlog #2b), one per sign-up, to the account
 * holder, before the site asks for payment. Its answer is the gate: "sent"
 * means the mail service accepted it, and only then are the e-transfer
 * details shown or the card checkout opened (src/lib/agreementSend.ts). A
 * refused send throws. With no email key (local) it logs that the email was
 * skipped and answers "skipped", as the other emails do, and the flow goes on.
 *
 * An accepted send answers with the subject and the plain text of the very
 * message the mail service was handed, so the record of the send can keep
 * what went (src/lib/agreementSend.ts) without building it a second time.
 */
export async function sendEnrollmentAgreementEmail(params: {
  /** The account holder: every email goes to them. */
  to: string;
  terms: AgreementTerms;
}): Promise<AgreementSent | "skipped"> {
  const email = buildEnrollmentAgreementEmail(params.terms);
  if (!process.env.RESEND_API_KEY) {
    // A fixed label: no address, and no subject, in a log line.
    console.log("[STUB EMAIL — set RESEND_API_KEY] An agreement email was skipped.");
    return "skipped";
  }
  // The mail service is told this exact message once (backlog #2b): a send
  // that timed out here and is tried again does not reach the family twice.
  const message = { to: params.to, ...email, replyTo: CONTACT_EMAIL };
  await deliver(message, { idempotencyKey: agreementIdempotencyKey(message) });
  return { status: "sent", subject: message.subject, text: message.text };
}

/** An agreement the mail service accepted: the subject and the plain text it was handed. */
export type AgreementSent = { status: "sent"; subject: string; text: string };

/**
 * The key the mail service is given with an agreement: a hash of the exact
 * message (the address, the subject, the HTML and the text), so the same
 * agreement to the same address is one email however often it is sent, and
 * a corrected one is another. The key itself holds no address and no name.
 */
export function agreementIdempotencyKey(message: { to: string; subject: string; html: string; text: string }): string {
  const hash = createHash("sha256");
  for (const part of [message.to.trim().toLowerCase(), message.subject, message.html, message.text]) {
    hash.update(String(part.length)).update(":").update(part);
  }
  return `agreement-${hash.digest("hex")}`;
}

/** Inbox notification: a player says their e-transfer is on its way. */
export async function sendEtransferPendingAdminEmail(params: {
  playerName: string;
  playerEmail: string;
  cohortLabel: string;
  cohortId: string;
  amountCents: number;
  memo: string;
}): Promise<void> {
  const { adminUrl, ...email } = buildEtransferPendingAdminEmail(params);
  if (!process.env.RESEND_API_KEY) {
    console.log(`[STUB EMAIL — set RESEND_API_KEY] An admin e-transfer pending email was skipped → ${INBOX}\n  ${adminUrl}`);
    return;
  }
  await deliver({ to: INBOX, ...email });
}

/**
 * Inbox notification (backlog #38): a paid session settled onto no invite for
 * one of its players, so the coach marks it paid by hand. Never throws — the
 * webhook has already banked the payment.
 */
export async function sendPaymentUnmatchedAdminEmail(
  params: Parameters<typeof buildPaymentUnmatchedAdminEmail>[0]
): Promise<void> {
  try {
    const { adminUrl, ...email } = buildPaymentUnmatchedAdminEmail(params);
    if (!process.env.RESEND_API_KEY) {
      console.log(`[STUB EMAIL — set RESEND_API_KEY] An admin unmatched payment email was skipped → ${INBOX}\n  ${adminUrl}`);
      return;
    }
    await deliver({ to: INBOX, ...email });
  } catch (err) {
    console.error("Unmatched-payment admin email failed (non-blocking):", emailFailureForLog(err));
  }
}

/**
 * Inbox notification (backlog #108): a card payment landed for a seat that
 * was already paid. Sent once per payment, by the delivery that recorded it.
 * Never throws: the payment is already recorded.
 */
export async function sendDoublePaymentAdminEmail(
  params: Parameters<typeof buildDoublePaymentAdminEmail>[0]
): Promise<void> {
  try {
    const { adminUrl, ...email } = buildDoublePaymentAdminEmail(params);
    if (!process.env.RESEND_API_KEY) {
      console.log(`[STUB EMAIL — set RESEND_API_KEY] An admin second payment email was skipped → ${INBOX}\n  ${adminUrl}`);
      return;
    }
    await deliver({ to: INBOX, ...email });
  } catch (err) {
    console.error("Second-payment admin email failed (non-blocking):", err instanceof Error ? err.name : typeof err);
  }
}

/**
 * Inbox notification (backlog #110): a live card payment landed on a cohort
 * that was a draft (opened again by the site) or cancelled (left as it is).
 * Never throws: the payment is already recorded.
 */
export async function sendPaidOntoClosedCohortAdminEmail(
  params: Parameters<typeof buildPaidOntoClosedCohortAdminEmail>[0]
): Promise<void> {
  try {
    const { adminUrl, ...email } = buildPaidOntoClosedCohortAdminEmail(params);
    if (!process.env.RESEND_API_KEY) {
      console.log(`[STUB EMAIL — set RESEND_API_KEY] An admin paid onto a closed cohort email was skipped → ${INBOX}\n  ${adminUrl}`);
      return;
    }
    await deliver({ to: INBOX, ...email });
  } catch (err) {
    console.error("Paid-onto-closed-cohort admin email failed (non-blocking):", err instanceof Error ? err.name : typeof err);
  }
}

/**
 * To the family (backlog #108): their assessment was paid for after its hold
 * had run out and the time was taken. Says our coaches will move the booking
 * or refund the $20. Throws on a failed send; the caller catches.
 */
export async function sendAssessmentSlotTakenEmail(
  params: { to: string } & Parameters<typeof buildAssessmentSlotTakenEmail>[0]
): Promise<void> {
  const { to, ...rest } = params;
  const email = buildAssessmentSlotTakenEmail(rest);
  if (!process.env.RESEND_API_KEY) {
    console.log("[STUB EMAIL — set RESEND_API_KEY] An assessment time taken email was skipped.");
    return;
  }
  await deliver({ to, ...email, replyTo: CONTACT_EMAIL });
}

/** To the coach's inbox, for the same booking. Never throws. */
export async function sendAssessmentSlotTakenAdminEmail(
  params: Parameters<typeof buildAssessmentSlotTakenAdminEmail>[0]
): Promise<void> {
  try {
    const { adminUrl, ...email } = buildAssessmentSlotTakenAdminEmail(params);
    if (!process.env.RESEND_API_KEY) {
      console.log(`[STUB EMAIL — set RESEND_API_KEY] An admin assessment time taken email was skipped → ${INBOX}\n  ${adminUrl}`);
      return;
    }
    await deliver({ to: INBOX, ...email });
  } catch (err) {
    console.error("Slot-taken admin email failed (non-blocking):", err instanceof Error ? err.name : typeof err);
  }
}
