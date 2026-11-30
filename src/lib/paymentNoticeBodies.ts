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
  emailLayout,
  limeButton,
  oneLine,
  type EmailBody,
} from "@/lib/emailBodies";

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
