// The emails backlog #108 adds: what the coach reads when a payment needs a
// look, and what a family reads when their assessment time was taken while
// they paid. Kept apart from emailBodies.ts; same layout, same sign-off, the
// same one escape helper. Every typed value is escaped in the HTML, and
// src/scripts/test-payment-records.ts renders each with markup in every
// typed field.
//
// Pure: no send. src/lib/email.ts sends them.

import { escapeHtml } from "@/lib/escapeHtml";
import {
  BASE_URL,
  INK_BODY,
  SIGN_OFF_NAME,
  emailLayout,
  firstNameOf,
  limeButton,
  oneLine,
  signOff,
  type EmailBody,
} from "@/lib/emailBodies";

const SIGN_OFF_TEXT = `See you on the court,\n${SIGN_OFF_NAME}`;

// Backlog #108: a card payment landed for a seat that was already paid (a
// checkout tab left open after the coach marked the e-transfer, or two card
// payments). Both are kept and the site refunds nothing: the coach decides.

export function buildDoublePaymentAdminEmail(params: {
  sessionId: string;
  cohortLabel: string;
  cohortId: string;
  payerEmail: string;
  /** One entry per player paid twice: their name, and how the first payment came. */
  players: readonly { playerName: string | null; first: "etransfer" | "card" }[];
}): EmailBody & { adminUrl: string } {
  const { sessionId, cohortLabel, cohortId, payerEmail, players } = params;
  const names = players.map((p) => (p.playerName ?? "").trim()).filter(Boolean);
  const who = names.length > 0 ? names.join(" and ") : payerEmail || "A player";
  const subject = oneLine(`Possible second payment: ${who}, ${cohortLabel}`);
  const adminUrl = `${BASE_URL}/admin/cohorts/${cohortId}`;
  const how = players.some((p) => p.first === "etransfer")
    ? "The e-transfer was already marked paid, and then a card payment came in for the same spot."
    : "A card payment had already paid for the same spot.";
  const lead = `${who} may be paid twice for ${cohortLabel}.`;
  const next =
    "Both payments are recorded and nothing has been refunded. Check them, and refund one in Stripe if it was a mistake. The group's admin page shows this line until you clear it or the refund arrives.";
  const payer = payerEmail || "not given";

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:16px;font-weight:600;color:#fff;">${escapeHtml(lead)}</p>
    <p style="margin:0 0 12px;font-size:14px;color:${INK_BODY};">${how}</p>
    <p style="margin:0 0 16px;font-size:14px;color:${INK_BODY};">${next}</p>
    <p style="margin:0;font-size:14px;color:${INK_BODY};">Paid from: ${escapeHtml(payer)}</p>
    <p style="margin:0;font-size:14px;color:${INK_BODY};">Stripe session: ${escapeHtml(sessionId)}</p>
    ${limeButton(adminUrl, "Open the cohort →")}
  `;

  const text = `${lead}

${how}

${next}

Paid from: ${payer}
Stripe session: ${sessionId}
Cohort: ${cohortLabel}

${adminUrl}`;

  return { subject, html: emailLayout(bodyHtml), text, adminUrl };
}

// Backlog #110: a card payment landed on a cohort that was not open. Its
// hold had run out and the coach took the cohort back to draft, or cancelled
// it, before the payment arrived. A draft is opened again by the site (a
// cohort with a paid spot is never a draft); a cancelled cohort stays
// cancelled. The payment and the paid spot are recorded either way, and the
// site refunds nothing: the coach decides.

export function buildPaidOntoClosedCohortAdminEmail(params: {
  sessionId: string;
  cohortLabel: string;
  cohortId: string;
  payerEmail: string;
  /** The players on the payment, as the family typed them. */
  playerNames: readonly (string | null | undefined)[];
  /** true: it was a draft and is open again. false: it is cancelled and stays so. */
  reopened: boolean;
}): EmailBody & { adminUrl: string } {
  const { sessionId, cohortLabel, cohortId, payerEmail, playerNames, reopened } = params;
  const names = playerNames.map((n) => (n ?? "").trim()).filter(Boolean);
  const who = names.length > 0 ? names.join(" and ") : payerEmail || "A player";
  const adminUrl = `${BASE_URL}/admin/cohorts/${cohortId}`;
  const subject = oneLine(
    reopened ? `Paid onto a draft, opened again: ${who}, ${cohortLabel}` : `Paid onto a cancelled cohort: ${who}, ${cohortLabel}`
  );
  const lead = reopened
    ? `${who} paid by card for ${cohortLabel} while it was a draft.`
    : `${who} paid by card for ${cohortLabel}, which is cancelled.`;
  const what = reopened
    ? "The site opened it again, because a cohort with a paid spot is never a draft. The payment was started while the cohort was open and landed after it went back to draft. The spot is paid and counted, and the cohort confirms as usual once its paid spots reach the minimum."
    : "The payment was started before the cohort was cancelled and landed after. The payment and the paid spot are recorded, the cohort stays cancelled, and nothing has been refunded.";
  const next = reopened
    ? "To close it after all, refund the payment in Stripe first, then take the cohort back to draft."
    : "Refund the payment in Stripe, or reopen the cohort if it will run. The family was sent the usual enrolled email and has not been told the cohort is cancelled.";
  const payer = payerEmail || "not given";

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:16px;font-weight:600;color:#fff;">${escapeHtml(lead)}</p>
    <p style="margin:0 0 12px;font-size:14px;color:${INK_BODY};">${what}</p>
    <p style="margin:0 0 16px;font-size:14px;color:${INK_BODY};">${next}</p>
    <p style="margin:0;font-size:14px;color:${INK_BODY};">Paid from: ${escapeHtml(payer)}</p>
    <p style="margin:0;font-size:14px;color:${INK_BODY};">Stripe session: ${escapeHtml(sessionId)}</p>
    ${limeButton(adminUrl, "Open the cohort →")}
  `;

  const text = `${lead}

${what}

${next}

Paid from: ${payer}
Stripe session: ${sessionId}
Cohort: ${cohortLabel}

${adminUrl}`;

  return { subject, html: emailLayout(bodyHtml), text, adminUrl };
}

// Backlog #108: an assessment was paid for after its 15-minute hold had run
// out, and another player had taken the time. The money is kept, nobody is
// booked, and nothing is refunded by the site. Before, nobody was told. Now
// the family is, in the words below, and so is the coach.

export function buildAssessmentSlotTakenEmail(params: {
  /** The account holder: the email is theirs. */
  name: string;
  /** Who the assessment is for, when that isn't the holder. */
  participantName?: string | null;
  dateLabel: string;
  timeLabel: string;
  /** How long a time is held while it is paid for. */
  holdMinutes: number;
  /** What the assessment cost, in words ("$20"). */
  price: string;
}): EmailBody {
  const { name, participantName, dateLabel, timeLabel, holdMinutes, price } = params;
  const holderFirst = firstNameOf(name) || "Athlete";
  const playerFirst = firstNameOf(participantName) || holderFirst;
  const isSelf = !participantName?.trim() || playerFirst.toLowerCase() === holderFirst.toLowerCase();
  const whose = isSelf ? "your" : `${playerFirst}'s`;
  const subject = oneLine(
    isSelf
      ? `Your assessment time on ${dateLabel} was taken`
      : `${playerFirst}'s assessment time on ${dateLabel} was taken`
  );
  const greeting = `Hi ${holderFirst},`;
  const what = `Your ${price} payment for ${whose} assessment went through, but ${isSelf ? "you are" : `${playerFirst} is`} not booked for ${dateLabel} at ${timeLabel}. A time is held for ${holdMinutes} minutes while it is paid for. This payment arrived after that, and by then another player had booked the time.`;
  const next = `Our coaches will move ${whose} booking to another time or refund your ${price}. We'll email you to arrange it.`;
  const reach = "To pick a time yourself or ask for the refund now, reply to this email or write to info@tennisbootcamp.ca.";

  const p = (text: string, strong = false) =>
    `<p style="margin:0 0 16px;font-size:${strong ? 16 : 14}px;${strong ? "font-weight:600;color:#fff;" : `color:${INK_BODY};`}">${escapeHtml(text)}</p>`;
  const bodyHtml = `
    ${p(greeting, true)}
    ${p(what)}
    ${p(next)}
    ${p(reach)}
    ${signOff()}
  `;
  const text = `${greeting}

${what}

${next}

${reach}

${SIGN_OFF_TEXT}`;
  return { subject, html: emailLayout(bodyHtml), text };
}

export function buildAssessmentSlotTakenAdminEmail(params: {
  payerEmail: string;
  playerName: string | null;
  dateLabel: string;
  timeLabel: string;
  holdMinutes: number;
  price: string;
  bookingId: string;
  sessionId: string;
}): EmailBody & { adminUrl: string } {
  const { payerEmail, playerName, dateLabel, timeLabel, holdMinutes, price, bookingId, sessionId } = params;
  const who = (playerName ?? "").trim() || payerEmail || "A player";
  const subject = oneLine(`Paid assessment, time taken: ${who}, ${dateLabel} at ${timeLabel}`);
  const adminUrl = `${BASE_URL}/admin/assessments`;
  const lead = `${who} paid ${price} for an assessment, and the time was taken before the payment landed.`;
  const what = `The time, ${dateLabel} at ${timeLabel}, was held for ${holdMinutes} minutes. The payment arrived after that, and another player had booked it. The booking is cancelled with the payment kept, and nothing has been refunded.`;
  const next = `Move the booking to another time or refund the ${price} in Stripe. The family has been emailed that you will do one or the other.`;
  const payer = payerEmail || "not given";

  const line = (text: string) => `<p style="margin:0 0 12px;font-size:14px;color:${INK_BODY};">${escapeHtml(text)}</p>`;
  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:16px;font-weight:600;color:#fff;">${escapeHtml(lead)}</p>
    ${line(what)}
    ${line(next)}
    <p style="margin:0;font-size:14px;color:${INK_BODY};">Paid from: ${escapeHtml(payer)}</p>
    <p style="margin:0;font-size:14px;color:${INK_BODY};">Booking: ${escapeHtml(bookingId)}</p>
    <p style="margin:0;font-size:14px;color:${INK_BODY};">Stripe session: ${escapeHtml(sessionId)}</p>
    ${limeButton(adminUrl, "Open assessments →")}
  `;
  const text = `${lead}

${what}

${next}

Paid from: ${payer}
Booking: ${bookingId}
Stripe session: ${sessionId}

${adminUrl}`;
  return { subject, html: emailLayout(bodyHtml), text, adminUrl };
}
