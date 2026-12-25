import Stripe from "stripe";
import { CARD_MINIMUM_CENTS } from "@/lib/enrollGate";

/**
 * How card payments run (backlog #84, audit follow-up, owner 2026-11-14):
 *   stripe  a Stripe key is set. Stripe's own keys decide test or live; the
 *           webhook records a test-key payment as a test (src/lib/stripeOutcome.ts).
 *   mock    no key, outside production (local development, a preview): no
 *           money moves and every row it writes is a test row.
 *   refuse  no key in production (VERCEL_ENV === "production"): checkout and
 *           booking payment are refused with a plain line, before any row or
 *           hold exists. Nothing in production is ever paid without Stripe.
 * Read at call time, never at module load, so a deploy's env decides it.
 */
export type PaymentRail = "stripe" | "mock" | "refuse";

export function paymentRail(
  env: { stripeKey?: string; vercelEnv?: string } = {
    stripeKey: process.env.STRIPE_SECRET_KEY,
    vercelEnv: process.env.VERCEL_ENV,
  }
): PaymentRail {
  if ((env.stripeKey ?? "").trim()) return "stripe";
  return env.vercelEnv === "production" ? "refuse" : "mock";
}

/**
 * Whether a card payment taken now is a test payment (backlog #84, review):
 * mock mode, or a Stripe key that is not a live one (sk_test_, rk_test_).
 * Every session a test key makes is livemode false, which the webhook records
 * as a test (src/lib/stripeOutcome.ts): it holds no seat or slot. An
 * assessment's test booking sends no email, and the page after it says it was
 * a test (bookedConfirmation, src/lib/paymentConfirmation.ts). An
 * enrollment's page no longer reads this (backlog #136): see
 * enrollPaymentPageIsTest below. False when production refuses card payment:
 * then no card payment is taken at all.
 */
export function cardPaymentIsTest(
  env: { stripeKey?: string; vercelEnv?: string } = {
    stripeKey: process.env.STRIPE_SECRET_KEY,
    vercelEnv: process.env.VERCEL_ENV,
  }
): boolean {
  const rail = paymentRail(env);
  if (rail === "mock") return true;
  if (rail === "refuse") return false;
  return !/^(sk|rk)_live_/.test((env.stripeKey ?? "").trim());
}

/**
 * Whether the page after an enrollment's card payment is the test page
 * (owner 2026-12-24, backlog #136): only in mock mode, where no Stripe runs,
 * no webhook follows and so nothing is sent. Whenever Stripe runs, test keys
 * included, the page is the one a live payment shows, and the webhook sends
 * the account email it promises: a test card shows the owner the whole flow a
 * family will get. The seat count and the admin still read a test payment as
 * a test (test_paid: no seat, no credit, no invite, no confirmation).
 */
export function enrollPaymentPageIsTest(
  env: { stripeKey?: string; vercelEnv?: string } = {
    stripeKey: process.env.STRIPE_SECRET_KEY,
    vercelEnv: process.env.VERCEL_ENV,
  }
): boolean {
  return paymentRail(env) === "mock";
}

/**
 * Whether a card payment taken now is a real one (backlog #101): Stripe with
 * a live key, and nothing else. The e-transfer step and the e-transfer email
 * offer "pay by card instead" only then, so nobody is sent to a checkout
 * that refuses a real card (a test key), records a test payment that books
 * nothing (mock mode), or is refused outright (production with no key).
 * Server-only by its inputs: the answer is handed to the page, and nothing a
 * browser sends is read.
 */
export function cardPaymentIsLive(
  env: { stripeKey?: string; vercelEnv?: string } = {
    stripeKey: process.env.STRIPE_SECRET_KEY,
    vercelEnv: process.env.VERCEL_ENV,
  }
): boolean {
  return paymentRail(env) === "stripe" && !cardPaymentIsTest(env);
}

/**
 * The assessment's price in cents: ASSESSMENT_PRICE_CENTS when it is set to
 * a price (0 makes the assessment free), else $20. One reading for the
 * booking route and the page after it.
 */
export function assessmentPriceCents(
  raw: string | undefined = process.env.ASSESSMENT_PRICE_CENTS
): number {
  const n = raw == null || raw === "" ? 2000 : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 2000;
}

/** The 503 checkout answers when production has no Stripe key. */
export const CARD_PAYMENT_UNAVAILABLE =
  "Card payment isn't available right now, and nothing was charged. Email info@tennisbootcamp.ca and our coaches will finish your enrollment with you.";

/** The 503 the assessment booking answers when production has no Stripe key. */
export const ASSESSMENT_PAYMENT_UNAVAILABLE =
  "Card payment isn't available right now, and nothing was charged. Email info@tennisbootcamp.ca and we'll book your assessment with you.";

let _stripe: Stripe | null = null;

function getStripe(): Stripe {
  if (!_stripe) {
    const stripeKey = (process.env.STRIPE_SECRET_KEY ?? "").trim();
    if (!stripeKey) throw new Error("STRIPE_SECRET_KEY not set");
    _stripe = new Stripe(stripeKey);
  }
  return _stripe;
}

/** Stripe is the only rail that may create a session; refuse and mock never reach it. */
function assertNotRefused(): "stripe" | "mock" {
  const rail = paymentRail();
  if (rail === "refuse") throw new Error("Card payment refused: no Stripe key in production");
  return rail;
}

export type EnrollmentCheckoutParams = {
  cohortId: string;
  programTitle: string;
  /** Price for ONE seat. `quantity` multiplies it. */
  priceCents: number;
  enrollmentRowNumber: number;
  successUrl: string;
  cancelUrl: string;
  contactEmail?: string;
  supabaseEnrollmentId?: string;
  /**
   * The $20 from an assessment, one entry for each seat that takes one off,
   * in cents (backlog #83). Each such seat is its own line at the lower
   * price, so no coupon is made. A seat it would leave with nothing to pay
   * never gets here: the route refuses first (nothingToPayRefusal).
   */
  seatCreditCents?: readonly number[];
  // The invite row id is carried through so the webhook can mark the invite
  // paid. Never the token itself (backlog #30): Stripe only sees an identifier.
  assessmentBookingId?: string;
  inviteId?: string;
  // Household accounts (backlog #11): one payer, several players. Each player
  // is a seat, a Sheet row, an invite and their own $20 credit.
  quantity?: number;
  enrollmentRowNumbers?: number[];
  assessmentBookingIds?: string[];
  participantIds?: string[];
  /**
   * Every player's Supabase enrollment row (one per seat). The webhook flips
   * them all to paid; before this only the first player's row was carried,
   * so a household card payment left a sibling's row "pending" — which the
   * dashboard now reads as "Payment pending" (audit M25).
   */
  supabaseEnrollmentIds?: string[];
  /**
   * The seat holds taken for this payment (backlog #87): the webhook marks
   * them paid, or releases them on a test payment. Ids only.
   */
  seatHoldIds?: string[];
  /**
   * Which player the invitation (`inviteId`) is for: their 0-based place
   * among the players on this payment (backlog #122). The webhook settles
   * the invitation onto that player only. A place, never a name or a token.
   */
  invitePlayer?: number;
  /**
   * Every player's own participant id, by place; null for a typed player
   * (backlog #122). `participantIds` leaves the typed players out, so it
   * cannot say which place an id belongs to.
   */
  playerParticipantIds?: readonly (string | null)[];
  /**
   * The assessment booking whose $20 each player's seat takes off, by
   * place; null for a seat at the full price (backlog #122). The webhook
   * names it on that seat's own row.
   */
  playerCreditBookingIds?: readonly (string | null)[];
  /**
   * When Stripe closes the checkout, in seconds since 1970: set only when
   * seats are held, a minute past the time the sign-up page states, so
   * nobody can pay after their hold has run out. Left out, Stripe's own
   * default stands, as before.
   */
  expiresAt?: number;
};

/**
 * A session is never built without a price (safety review). The routes refuse
 * a cohort with none first (priceRefusal, src/lib/enrollGate.ts); this is the
 * last line, so Stripe is never asked for a made-up amount.
 */
function assertPriced(priceCents: number): void {
  if (!(Number.isFinite(priceCents) && priceCents > 0)) {
    throw new Error("Enrollment checkout refused: the cohort has no price");
  }
}

/** One line of the Checkout session: so many seats at one price. */
export type EnrollmentCheckoutLine = {
  /** What one seat on this line costs, in cents. Always more than zero. */
  unitCents: number;
  quantity: number;
  /** What an assessment took off each seat on this line, in cents; 0 for none. */
  creditCents: number;
};

/** "$20", "$20.50": the amount in a line's name. */
function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}

/** What a line is called on the payment page and the receipt. */
export function enrollmentLineName(programTitle: string, creditCents: number): string {
  return creditCents > 0 ? `${programTitle}, ${dollars(creditCents)} off for the assessment` : programTitle;
}

/**
 * The seats and the amounts Stripe is asked for (backlog #83). A seat with
 * no $20 is on the full-price line; a seat that takes one off is on a line
 * of its own at the lower price, named for it. So the amount is ours alone,
 * line by line, and Stripe holds no coupon for it: before, every checkout
 * with a $20 made a new single-use coupon in the Stripe account, an extra
 * call that could fail before the session and an object nothing ever
 * removed. A reusable coupon would have to be found again each time and
 * trusted to still say $20, once for each count of seats; a line price needs
 * neither, the receipt reads "…, $20 off for the assessment" on the seat it
 * belongs to, and the webhook settles from the session's metadata exactly
 * as before (it never read the discount).
 *
 * Never a seat or a total of $0: that is refused, here as the last line
 * (the routes refuse first), so Stripe is never asked for nothing, or for a
 * made-up amount in its place.
 */
export function enrollmentCheckoutTotals(params: EnrollmentCheckoutParams): {
  quantity: number;
  /** Everything the $20s take off, in cents. */
  discountCents: number;
  /** What the card is charged, in cents. */
  totalCents: number;
  lines: EnrollmentCheckoutLine[];
} {
  assertPriced(params.priceCents);
  const quantity = Math.max(1, params.quantity ?? 1);
  const credits = (params.seatCreditCents ?? [])
    .filter((cents) => Number.isFinite(cents) && cents > 0)
    .map((cents) => Math.round(cents))
    .slice(0, quantity);
  if (credits.some((cents) => cents >= params.priceCents)) {
    throw new Error("Enrollment checkout refused: a seat has nothing left to pay");
  }
  const lines: EnrollmentCheckoutLine[] = [];
  const full = quantity - credits.length;
  if (full > 0) lines.push({ unitCents: params.priceCents, quantity: full, creditCents: 0 });
  for (const cents of Array.from(new Set(credits))) {
    lines.push({
      unitCents: params.priceCents - cents,
      quantity: credits.filter((c) => c === cents).length,
      creditCents: cents,
    });
  }
  const discountCents = credits.reduce((sum, cents) => sum + cents, 0);
  const totalCents = params.priceCents * quantity - discountCents;
  // The card minimum, as the last line (the route refuses first,
  // nothingToPayRefusal): Stripe is never asked for a total it will refuse.
  if (totalCents < CARD_MINIMUM_CENTS) {
    throw new Error("Enrollment checkout refused: the total is under the card minimum");
  }
  return { quantity, discountCents, totalCents, lines };
}

/**
 * Everything the enrollment Checkout session is created with. Pure, so
 * `npm test` can pin that nothing sent to Stripe carries the invite token,
 * a coupon or an amount of $0.
 */
export function enrollmentSessionParams(
  params: EnrollmentCheckoutParams
): Stripe.Checkout.SessionCreateParams {
  const { discountCents, lines } = enrollmentCheckoutTotals(params);
  return {
    mode: "payment",
    // Card only (backlog #84): the payment is settled when the session
    // completes, so nothing can arrive later and "paid" means paid.
    payment_method_types: ["card"],
    line_items: lines.map((line) => ({
      price_data: {
        currency: "cad",
        product_data: { name: enrollmentLineName(params.programTitle, line.creditCents) },
        // The cohort's own price, less this seat's own $20: never a placeholder.
        unit_amount: line.unitCents,
      },
      quantity: line.quantity,
    })),
    metadata: {
      cohortId: params.cohortId,
      enrollmentRowNumber: String(params.enrollmentRowNumber),
      contactEmail: params.contactEmail ?? "",
      supabaseEnrollmentId: params.supabaseEnrollmentId ?? "",
      assessmentBookingId: params.assessmentBookingId ?? "",
      assessmentCreditCents: discountCents > 0 ? String(discountCents) : "",
      inviteId: params.inviteId ?? "",
      // Household accounts: the full set, comma-joined. The singular fields
      // above stay populated with the first entry so an in-flight session
      // created before this deploy still settles correctly.
      enrollmentRowNumbers: (params.enrollmentRowNumbers ?? []).join(","),
      assessmentBookingIds: (params.assessmentBookingIds ?? []).join(","),
      participantIds: (params.participantIds ?? []).join(","),
      supabaseEnrollmentIds: (params.supabaseEnrollmentIds ?? []).join(","),
      seatHoldIds: (params.seatHoldIds ?? []).join(","),
      // By place, one entry for each player (backlog #122): which player the
      // invitation is for, and each player's own id and $20. Ids only.
      invitePlayer: params.inviteId ? String(Math.max(0, Math.trunc(params.invitePlayer ?? 0))) : "",
      playerParticipantIds: playerSlots(params.playerParticipantIds),
      playerCreditBookingIds: playerSlots(params.playerCreditBookingIds),
    },
    ...(params.expiresAt ? { expires_at: params.expiresAt } : {}),
    success_url: params.successUrl,
    cancel_url: params.cancelUrl,
  };
}

/** No id at this place. */
const EMPTY_SLOT = "-";

/** One entry for each player, in order, comma-joined; a place with no id reads "-". Empty when left out. */
function playerSlots(ids: readonly (string | null)[] | undefined): string {
  return (ids ?? []).map((id) => (id ?? "").trim() || EMPTY_SLOT).join(",");
}

/**
 * The by-place list a session's metadata carries (playerSlots), read back:
 * one entry for each player, null where the place has no id. Null when the
 * session carries none (one made before backlog #122).
 */
export function playerSlotsFromMetadata(value: string | null | undefined): (string | null)[] | null {
  const text = (value ?? "").trim();
  if (!text) return null;
  return text.split(",").map((part) => {
    const id = part.trim();
    return id && id !== EMPTY_SLOT ? id : null;
  });
}

export async function createCheckoutSession(
  params: EnrollmentCheckoutParams
): Promise<{ sessionUrl: string }> {
  // Before the mock branch too: a test run refuses what a live one would,
  // a block with no price and a seat with nothing left to pay alike.
  const session = enrollmentSessionParams(params);
  if (assertNotRefused() === "mock") {
    return { sessionUrl: params.successUrl };
  }

  // One call: the lines carry every amount, so nothing is made first.
  const created = await getStripe().checkout.sessions.create(session);

  if (!created.url) throw new Error("Stripe did not return a checkout URL");
  return { sessionUrl: created.url };
}

// ─── Assessment checkout (Phase 1) ────────────────────────────────────────────
// Separate from enrollment checkout; the webhook distinguishes assessment
// sessions by metadata.kind === "assessment".

export type AssessmentCheckoutParams = {
  bookingId: string;
  priceCents: number;
  successUrl: string;
  cancelUrl: string;
  contactEmail?: string;
};

/**
 * An assessment's card payment is never built without a price (backlog
 * #83). A free assessment ($0, ASSESSMENT_PRICE_CENTS=0) takes no payment:
 * the booking route books it there and then and never gets here. This is
 * the last line. Before it, a price of $0 reaching this point was sent to
 * Stripe as $1.
 */
function assertAssessmentPriced(priceCents: number): void {
  if (!(Number.isFinite(priceCents) && priceCents > 0)) {
    throw new Error("Assessment checkout refused: a free assessment takes no payment");
  }
}

/** The assessment Checkout session, as Stripe is asked for it. Pure, for npm test. */
export function assessmentSessionParams(
  params: AssessmentCheckoutParams
): Stripe.Checkout.SessionCreateParams {
  assertAssessmentPriced(params.priceCents);
  return {
    mode: "payment",
    // Card only (backlog #84), as for enrollments.
    payment_method_types: ["card"],
    line_items: [
      {
        price_data: {
          currency: "cad",
          product_data: { name: "20-Minute Player Assessment" },
          // The assessment's own price, never a placeholder.
          unit_amount: params.priceCents,
        },
        quantity: 1,
      },
    ],
    customer_email: params.contactEmail || undefined,
    metadata: {
      kind: "assessment",
      bookingId: params.bookingId,
      contactEmail: params.contactEmail ?? "",
    },
    success_url: params.successUrl,
    cancel_url: params.cancelUrl,
  };
}

export async function createAssessmentCheckoutSession(
  params: AssessmentCheckoutParams
): Promise<{ sessionUrl: string; stripeSessionId: string | null }> {
  // Before the mock branch too: a test run refuses what a live one would.
  assertAssessmentPriced(params.priceCents);
  if (assertNotRefused() === "mock") {
    return { sessionUrl: params.successUrl, stripeSessionId: null };
  }

  const session = await getStripe().checkout.sessions.create(assessmentSessionParams(params));

  if (!session.url) throw new Error("Stripe did not return a checkout URL");
  return { sessionUrl: session.url, stripeSessionId: session.id };
}

export { getStripe };
