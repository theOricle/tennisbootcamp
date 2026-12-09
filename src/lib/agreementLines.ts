// The sign-up page's lines about the written agreement (backlog #2b).
//
// A family receives the written agreement by email before the site asks it
// to pay: the e-transfer details show, and the card checkout opens, only once
// the mail service has accepted that email. These are the lines the page and
// the routes say about it. Pure and client-safe: the sign-up page reads them,
// and so do the three routes.

import { COOLING_OFF_DAYS } from "@/content/policies";
import { CONTACT_EMAIL } from "@/content/business";

/**
 * Where the payment step waits: the agreement email did not go, so nothing
 * to pay with is shown. The routes answer it (503, `agreementHeld: true`)
 * and the page shows it with "Try again". It carries the human fallback
 * itself, so the page adds none.
 */
export const AGREEMENT_HELD_LINE = `Your agreement email didn't go through, and it has to reach you before you pay. Try again in a minute, or email ${CONTACT_EMAIL}.`;

/** The button under that line. */
export const AGREEMENT_RETRY_LABEL = "Try again";

/**
 * On the e-transfer step and the page after it, once the email was accepted:
 * the agreement is in the inbox, and what the cancellation window counts
 * from (the Program Policies' own rule).
 */
export const AGREEMENT_EMAILED_LINE = `We emailed your written agreement. Your ${COOLING_OFF_DAYS} days to cancel run from the day you got it, or from your first class if that comes later.`;

/** On a card group's last step, before "Continue to Payment": what the button does first. */
export const AGREEMENT_BEFORE_PAYMENT_LINE = "We email your written agreement before payment opens.";

/** What the page tells a screen reader while the agreement is on its way. */
export const AGREEMENT_SENDING_STATUS = "Emailing your agreement…";
