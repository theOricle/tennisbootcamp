// What the two pages after a payment say: the enrollment confirmation
// (/enroll/[cohortId]/confirmed) and the booked assessment
// (/assessment/booked). Backlog #84, review: a test page says a payment was a
// test, that nothing was booked and no email was sent, and promises none of
// what follows a live payment.
//
// Which payment gets the test page differs by page:
//   the booked assessment   any test payment (mock mode, or a Stripe key
//                           that is not live; src/lib/payments.ts
//                           cardPaymentIsTest): it books nothing and sends
//                           no email.
//   the enrollment          mock mode only (enrollPaymentPageIsTest; owner
//                           2026-12-24, backlog #136). On Stripe's test keys
//                           the page is the live one and the webhook sends
//                           the account email, so a test card shows the flow
//                           a family will get. That payment still holds no
//                           seat: the seat count and the admin say so.
// A live payment's words, and the e-transfer page's, are unchanged.
//
// Pure, so src/scripts/test-paid-only.ts reads every state.

export const TEST_PAYMENT_BADGE = "Test payment";
export const TEST_PAYMENT_HEADING = "This was a test payment.";
export const TEST_PAYMENT_ENROLL_LINE =
  "Card payments are in test mode, so no money was taken. Nothing was booked: no spot is held in this cohort and no email was sent.";
export const TEST_PAYMENT_BOOKING_LINE =
  "Card payments are in test mode, so no money was taken. Nothing was booked and no email was sent.";

/**
 * Signed out, the two ways back in under "What happens next" (backlog #101).
 * A guest has no password yet, and the steps above already say what the
 * account email holds for a new address and for one that had an account, so
 * these add no sentence: text links only, never a main button, and nothing
 * here asks a route for anything.
 */
export const WAY_BACK_SIGN_IN = { label: "Sign in", href: "/login" } as const;

/** For someone with no email: the words and the page /login already uses. */
export const WAY_BACK_NEW_LINK = { label: "Send a new link", href: "/auth/forgot-password" } as const;

export type ConfirmationLink = { label: string; href: string };

/** After an e-transfer: where the amount, the address and the message are when the page does not show them. */
export const ETRANSFER_INBOX_LINE =
  "The amount, the address, and the message to put on the transfer are in your inbox.";

/** After an e-transfer, the first step while the page shows them. */
export const ETRANSFER_STEP_ON_PAGE =
  "Send the e-transfer if you haven't yet, with the amount, address and message above.";

/**
 * Every player on the sign-up was already paid (backlog #102): nothing is
 * due, and the route sent no email. On the page after, and on the step
 * while it is still on screen.
 */
export const ETRANSFER_ALL_PAID_BADGE = "Already Paid";
export const ETRANSFER_ALL_PAID_HEADING = "This enrollment is already paid.";
/**
 * The e-transfer step's title while nothing is left to pay (backlog #127).
 * It read "Send your e-transfer" above a line saying there is nothing to send.
 */
export const ETRANSFER_ALL_PAID_STEP_TITLE = "Your enrollment is paid";
export const ETRANSFER_ALL_PAID_LINE =
  "We already have the payment for every player you enrolled here, so there is nothing to send.";
export const ETRANSFER_ALL_PAID_NO_EMAIL = "We haven't sent a new email.";
/**
 * Signed out, under that lead: the page cannot tell which child the payment
 * on file was for, so a parent enrolling another child is given the way to
 * reach us.
 */
export const ETRANSFER_ALL_PAID_OTHER_CHILD =
  "Enrolling a different child? Email info@tennisbootcamp.ca and our coaches will add them.";
/** The same line on an adult group (backlog #88), where the player may be the holder, a partner or a friend. */
export const ETRANSFER_ALL_PAID_OTHER_PERSON =
  "Enrolling someone else? Email info@tennisbootcamp.ca and our coaches will add them.";

/**
 * The line for a family enrolling another player, signed out, wherever the
 * page says a player is already paid (backlog #88): under the all-paid lead,
 * and beside "Already paid for …" when only some are. A youth group asks
 * about a different child; an adult group about someone else.
 */
export function otherPlayerLine(youth: boolean): string {
  return youth ? ETRANSFER_ALL_PAID_OTHER_CHILD : ETRANSFER_ALL_PAID_OTHER_PERSON;
}
export const ETRANSFER_ALL_PAID_NEXT =
  "Once the group reaches its minimum, you'll get the full session schedule by email.";

/** The status icon: a check for what stands, an "i" for a test payment. */
export type ConfirmationIcon = "check" | "info";

export type EnrollConfirmation = {
  /** The browser tab's title and the page's description. */
  title: string;
  description: string;
  badge: string;
  icon: ConfirmationIcon;
  heading: string;
  lead: string;
  /** "What happens next"; none on the test page (mock mode), which leads nowhere. */
  nextSteps: string[];
  /**
   * Signed out, the text links under "What happens next". None signed in
   * (the dashboard button stands) and none on the test page (mock mode):
   * nothing was sent, and a guest has no password to sign in with.
   */
  links: readonly ConfirmationLink[];
  /**
   * Signed out after an e-transfer: the inbox sentence, apart from the lead,
   * for the page to show only while it does not show the details themselves.
   * Null otherwise (signed in it stays the lead's last sentence).
   */
  inboxLine: string | null;
  /** Signed out after an e-transfer: the first step while the page shows the details. */
  firstStepOnPage: string | null;
  /**
   * Signed out with every player already paid: the line for a family
   * enrolling another player (otherPlayerLine). Set in that state alone;
   * absent everywhere else. With only some paid, the page draws it beside the
   * e-transfer details instead, where "Already paid for …" is.
   */
  otherChildLine?: string;
};

/**
 * The enrollment confirmation's words. `testPayment` asks for the test page:
 * the page passes mock mode only (enrollPaymentPageIsTest, backlog #136), so
 * a card payment on Stripe's test keys reads as a live one. It counts only
 * for a card payment: an e-transfer page is never a test page, since no card
 * was used.
 */
export function enrollConfirmation(input: {
  viaEtransfer: boolean;
  testPayment: boolean;
  signedIn: boolean;
  firstName: string | null;
  /**
   * After an e-transfer step whose every player was already paid (backlog
   * #102). Nothing is due and no email went, so the page says so and names
   * no inbox. Read only with `viaEtransfer`.
   */
  allPaid?: boolean;
  /**
   * The block's group is a youth group (isYouthGroup): the line for another
   * player asks about a different child. Otherwise it asks about someone else.
   */
  youth?: boolean;
}): EnrollConfirmation {
  const { viaEtransfer, signedIn, firstName } = input;
  if (input.testPayment && !viaEtransfer) {
    return {
      title: TEST_PAYMENT_BADGE,
      description: TEST_PAYMENT_HEADING,
      badge: TEST_PAYMENT_BADGE,
      icon: "info",
      heading: TEST_PAYMENT_HEADING,
      lead: TEST_PAYMENT_ENROLL_LINE,
      nextSteps: [],
      links: [],
      inboxLine: null,
      firstStepOnPage: null,
    };
  }
  if (viaEtransfer && input.allPaid) {
    return {
      title: "Enrollment Confirmed",
      description: "Your Tennis Bootcamp enrollment has been confirmed.",
      badge: ETRANSFER_ALL_PAID_BADGE,
      icon: "check",
      heading: ETRANSFER_ALL_PAID_HEADING,
      lead: `${ETRANSFER_ALL_PAID_LINE} ${ETRANSFER_ALL_PAID_NO_EMAIL}`,
      // No account email goes either, so no step sends anyone to one.
      nextSteps: [
        ...(signedIn
          ? ["This enrollment is on your dashboard, with the weekly schedule and, once the group is set, every session date."]
          : []),
        ETRANSFER_ALL_PAID_NEXT,
      ],
      links: signedIn ? [] : [WAY_BACK_SIGN_IN, WAY_BACK_NEW_LINK],
      inboxLine: null,
      firstStepOnPage: null,
      ...(signedIn ? {} : { otherChildLine: otherPlayerLine(input.youth === true) }),
    };
  }
  // Audit H5: an email that already had an account gets no activation link
  // any more — the enrollment is linked to that account and the email says
  // so — so the steps only promise what each visitor will actually get. A
  // guest (owner, 2026-10-12) is told to check their email for the link
  // that sets up the account, and what the dashboard will show them.
  const nextSteps = [
    ...(viaEtransfer
      ? ["Send the e-transfer if you haven't yet — the amount, address, and message are in your email."]
      : []),
    ...(signedIn
      ? ["This enrollment is on your dashboard, with the weekly schedule and, once the group is set, every session date."]
      : [
          "Check your email for the link to set up your account: it names the players you enrolled and sets your password. Already signed in to an account with this email before? You'll get a note that this enrollment is on it instead.",
          "Your dashboard then shows this enrollment, each player's level once our coaches set it, the weekly slot and, once the group is set, every session date.",
        ]),
    viaEtransfer
      ? "Once the coach confirms your transfer arrived and the group reaches its minimum, you'll get the full session schedule by email."
      : "We'll send reminders before your first session with court details and what to bring.",
  ];
  const etransferLead = "Once the coach confirms your e-transfer arrived, you're in and the confirmation email follows.";
  return {
    title: "Enrollment Confirmed",
    description: "Your Tennis Bootcamp enrollment has been confirmed.",
    // E-transfer cohorts land here after "I've sent it": the spot is held,
    // not paid, until the coach confirms receipt in the admin.
    badge: viaEtransfer ? "Spot Held" : "Payment Received",
    icon: "check",
    heading: viaEtransfer
      ? firstName
        ? `${firstName}, your spot is held.`
        : "Your spot is held."
      : firstName
        ? `${firstName}, you're enrolled.`
        : "You're enrolled.",
    lead: viaEtransfer
      ? signedIn
        ? `${etransferLead} ${ETRANSFER_INBOX_LINE}`
        : etransferLead
      : "Your payment is confirmed and your spot is reserved. Everything below is what you signed up for — save this page or check your email for a receipt.",
    nextSteps,
    links: signedIn ? [] : [WAY_BACK_SIGN_IN, WAY_BACK_NEW_LINK],
    inboxLine: viaEtransfer && !signedIn ? ETRANSFER_INBOX_LINE : null,
    firstStepOnPage: viaEtransfer && !signedIn ? ETRANSFER_STEP_ON_PAGE : null,
  };
}

export type BookedConfirmation = {
  /** The browser tab's title and the page's description. */
  title: string;
  description: string;
  icon: ConfirmationIcon;
  heading: string;
  /** Show the booked slot's date and time; nothing was booked after a test payment. */
  showSlot: boolean;
  lead: string;
  note: string | null;
};

/**
 * The booked assessment's words. A free ($0) assessment books and sends as a
 * live one does; only a paid assessment on a test rail is a test payment.
 */
export function bookedConfirmation(input: { testPayment: boolean }): BookedConfirmation {
  if (input.testPayment) {
    return {
      title: TEST_PAYMENT_BADGE,
      description: TEST_PAYMENT_HEADING,
      icon: "info",
      heading: TEST_PAYMENT_HEADING,
      showSlot: false,
      lead: TEST_PAYMENT_BOOKING_LINE,
      note: null,
    };
  }
  return {
    // As the layout's (src/app/assessment/booked/layout.tsx).
    title: "You're booked",
    description: "Your assessment is confirmed.",
    icon: "check",
    heading: "You're booked.",
    showSlot: true,
    lead: "Your 20-minute assessment is confirmed. We've sent the details to your email — slot time, what to bring, and how to reach us if you need to move it.",
    note: "See you on the court. Bring a racquet if you have one, water, and court shoes.",
  };
}
