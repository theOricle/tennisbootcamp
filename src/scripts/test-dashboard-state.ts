// Run from project root: npx tsx src/scripts/test-dashboard-state.ts
//
// Pins audit item I (household, dashboard states and admin operations):
//   M25  the next-step card picks the most urgent state (open invite, then an
//        e-transfer waiting on Sina, then a booked assessment, then the next
//        session), pending and cancelled rows never drive "Next session",
//        status chips read in words, and the $20 credit line;
//   M26  a holder who only registered a child is the account, not a player;
//   M30  a cancelled cohort reads as cancelled on the dashboard;
//   M31  the stored age band decides the program fit; migration 0009 is
//        additive and guarded;
//   M32  one primary, a truthful empty state, "Welcome" on a first visit;
//   M34  a player with history can't be removed;
//   L20/L23 the admin's words for statuses and self-estimates.
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Cohort } from "../types/cohort";
import {
  holderIsPlayer,
  trainingRoster,
  rosterVoice,
  namesList,
  possessive,
  removalBlocker,
  type RosterPlayer,
} from "../lib/householdView";
import {
  ENROLLMENT_CHIP,
  creditLine,
  enrollmentIsActive,
  enrollmentNote,
  enrollmentState,
  etransferTotalCents,
  fmtHoldDeadline,
  nextStepFor,
  welcomeHeading,
  type DashBooking,
  type NextStep,
  type DashEnrollment,
  type DashInvite,
  type DashSession,
  type NextStepInput,
} from "../lib/dashboardState";
import { cardPaidNote, duplicatePaymentNote, duplicateReversedNote, reversalNote } from "../lib/stripeOutcome";
import {
  BOOKING_STATUS_LABELS,
  COHORT_STATUS_LABELS,
  INVITE_STATUS_LABELS,
  programTitleFor,
  selfEstimateLine,
  statusLabel,
} from "../lib/adminLabels";
import { programFitsPlayer, suggestProgramsFor } from "../lib/programCatalog";
import { listedPrograms, programs, COHORT_LENGTH, COHORT_TOTAL, formatDollars } from "../content/programs";
import { aggregateAvailabilityMatrix } from "../lib/availabilityMatrix";

let failures = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    console.log(`  ✓ ${name}`);
  } else {
    failures++;
    console.error(`  ✗ ${name}\n      expected ${e}\n      got      ${a}`);
  }
}
function ok(name: string, cond: boolean) {
  check(name, cond, true);
}

const TODAY = "2026-10-10";
const NOW = "2026-10-10T16:00:00.000Z";
const PRICE = COHORT_TOTAL * 100;

function cohort(over: Partial<Cohort>): Cohort {
  return {
    id: "coh_deuce",
    programId: "youth-programs",
    locationId: "",
    label: "Fall Saturday",
    startDate: "2026-10-17",
    endDate: "2026-11-21",
    weeks: 6,
    sessions: [{ day: "Sat", start: "12:00", end: "13:00" }],
    capacityMin: 3,
    capacityMax: 6,
    priceCents: PRICE,
    currency: "CAD",
    status: "open",
    levelMin: 3,
    levelMax: 3.5,
    visibility: "private",
    dbStatus: "inviting",
    paymentMode: "etransfer",
    ...over,
  };
}

const parent: RosterPlayer = { id: "p_dana", relationship: "self", full_name: "Dana Chen", level: null, availability: null };
const maya: RosterPlayer = { id: "p_maya", relationship: "child", full_name: "Maya Chen", level: 3.0, availability: { days: { sat: ["aft"] }, v: 1 } };
const leo: RosterPlayer = { id: "p_leo", relationship: "child", full_name: "Leo Chen", level: null, availability: { days: { sat: ["mor"] }, v: 1 } };

// ─── M26: who on the account trains ───────────────────────────────────────────

/** A waiting e-transfer's labelled facts, read as the one line they were: amount, recipient, message, then the detail. */
function slip(step: NextStep): string {
  const fact = (label: string) => step.facts?.find((f) => f.label === label)?.value ?? "";
  return `${fact("Amount")} to ${fact("Send to")}, memo “${fact("Message")}”. ${step.detail}`;
}

console.log("holderIsPlayer / trainingRoster (audit M26)");
{
  ok("a solo holder is always the player", holderIsPlayer(parent, [parent]));
  check("a parent who only registered a child is the account, not a player", holderIsPlayer(parent, [parent, maya]), false);
  ok("…unless the coach set their level", holderIsPlayer({ ...parent, level: 2.5 }, [parent, maya]));
  ok("…or a quiz named them (age band, 0009)", holderIsPlayer({ ...parent, age_band: "adult" }, [parent, maya]));
  ok("…or a self-estimate is on file, even Prefer not to say", holderIsPlayer({ ...parent, self_level: "" }, [parent, maya]));
  ok("…or they have availability on file", holderIsPlayer({ ...parent, availability: { days: { sun: ["eve"] }, v: 1 } }, [parent, maya]));
  ok("…or a booking or invite names them", holderIsPlayer(parent, [parent, maya], { participantIds: ["p_dana"] }));
  ok("…or an enrollment is in their name (case and spaces folded)", holderIsPlayer(parent, [parent, maya], { enrollmentNames: ["  dana  CHEN "] }));
  check("a sibling's booking doesn't name the parent", holderIsPlayer(parent, [parent, maya], { participantIds: ["p_maya"], enrollmentNames: ["Maya Chen"] }), false);
  check("roster drops the account-only parent", trainingRoster([parent, maya, leo]).map((p) => p.id), ["p_maya", "p_leo"]);
  check("roster keeps a named parent first", trainingRoster([parent, maya], { enrollmentNames: ["Dana Chen"] }).map((p) => p.id), ["p_dana", "p_maya"]);
  check("voice: holder alone → you", rosterVoice([parent], parent.id), "you");
  check("voice: one child → named", rosterVoice([maya], parent.id), "named");
  check("voice: a household → named", rosterVoice([parent, maya], parent.id), "named");
  check("names list", [namesList(["Maya"]), namesList(["Maya", "Leo"]), namesList(["you", "Maya", "Leo"])], ["Maya", "Maya and Leo", "you, Maya and Leo"]);
  check("possessive", [possessive("Maya"), possessive("James")], ["Maya's", "James'"]);
}

// ─── M34: removing a player ───────────────────────────────────────────────────

console.log("removalBlocker (audit M34)");
{
  const none = { bookings: 0, invites: 0, enrollments: 0 };
  check("a child added by mistake can go", removalBlocker(leo, none), null);
  ok("the holder stays", removalBlocker(parent, none) !== null);
  ok("a levelled player stays", removalBlocker(maya, none) !== null);
  ok("a booking keeps them", removalBlocker(leo, { ...none, bookings: 1 }) !== null);
  ok("an invite keeps them", removalBlocker(leo, { ...none, invites: 1 }) !== null);
  ok("an enrollment keeps them", removalBlocker(leo, { ...none, enrollments: 2 }) !== null);
}

// ─── M25 / M30: enrollment states ─────────────────────────────────────────────

console.log("enrollmentState + chips (audit M25, M30)");
{
  const e = (status: string): DashEnrollment => ({ id: "e", cohort_id: "coh_deuce", program: null, participant_name: "Maya Chen", status, created_at: "" });
  const etr = cohort({});
  const card = cohort({ paymentMode: "card" });
  check("paid → Enrolled", ENROLLMENT_CHIP[enrollmentState(e("paid"), etr)].label, "Enrolled");
  // Re-pinned for backlog #136: a test card payment reads as a real one will.
  check("test_paid → Enrolled, as a paid row", ENROLLMENT_CHIP[enrollmentState(e("test_paid"), etr)].label, "Enrolled");
  check("a cancelled cohort wins over test_paid", enrollmentState(e("test_paid"), cohort({ dbStatus: "cancelled" })), "cancelled");
  check("pending on an e-transfer cohort → E-transfer pending", ENROLLMENT_CHIP[enrollmentState(e("pending"), etr)].label, "E-transfer pending");
  check("pending on a card cohort → Payment pending", ENROLLMENT_CHIP[enrollmentState(e("pending"), card)].label, "Payment pending");
  check("a cancelled cohort wins over paid", enrollmentState(e("paid"), cohort({ dbStatus: "cancelled" })), "cancelled");
  check("cancelled note promises nothing beyond the fact (D22 open)", enrollmentNote("cancelled"), "This cohort was cancelled. Our coaches will contact you directly.");
  check("only enrolled rows (paid, or a test payment) are active", ["enrolled", "etransfer-pending", "payment-pending", "refunded", "disputed", "cancelled", "on-file"].map((s) => enrollmentIsActive(s as never)), [true, false, false, false, false, false, false]);
  check("…and a test payment's row is one of them", enrollmentIsActive(enrollmentState(e("test_paid"), etr)), true);
  ok("no chip label is a raw status", Object.values(ENROLLMENT_CHIP).every((c) => /^[A-Z]/.test(c.label) && !c.label.includes("_")));
}

// ─── M25: the next-step state machine ─────────────────────────────────────────

console.log("nextStepFor — most urgent first (audit M25)");
const progs = programs.map((p) => ({ id: p.id, title: p.title }));
const base = (over: Partial<NextStepInput> = {}): NextStepInput => ({
  selfId: parent.id,
  roster: [maya],
  voice: "named",
  enrollments: [],
  cohorts: [cohort({})],
  sessionsByCohort: {},
  programs: progs,
  invites: [],
  bookings: [],
  recipientEmail: "info@tennisbootcamp.ca",
  today: TODAY,
  now: NOW,
  ...over,
});
const invite = (over: Partial<DashInvite> = {}): DashInvite => ({
  id: "inv1",
  cohort_id: "coh_deuce",
  token: "tok123",
  status: "invited",
  expires_at: "2026-10-12T22:00:00.000Z",
  payment_method: null,
  participant_id: "p_maya",
  amountDueCents: PRICE,
  ...over,
});
const booking: DashBooking = { id: "b1", participantId: "p_maya", playerName: "Maya Chen", date: "2026-10-14", start: "18:00", locationLabel: null };
const session = (over: Partial<DashSession> = {}): DashSession => ({
  id: "s1",
  cohort_id: "coh_deuce",
  session_date: "2026-10-17",
  start_time: "12:00:00",
  end_time: "13:00:00",
  status: "scheduled",
  makeup_for: null,
  ...over,
});
{
  const step = nextStepFor(base({ invites: [invite()], bookings: [booking] }));
  check("an open invite outranks everything", step.kind, "invite");
  check("it names the player and the hold deadline in Toronto time", step.headline, "Maya's spot is held until Mon, Oct 12, 6pm.");
  check(
    "it names the group as its card does, with the card's class days, the start and the price from the cohort",
    step.detail,
    `Intermediate Youth Bootcamp. Saturdays 12–1pm, starting Oct 17. ${formatDollars(COHORT_TOTAL)} for the ${COHORT_LENGTH}.`
  );
  check("Claim links the invite token", step.primary, { href: "/enroll/coh_deuce?invite=tok123", label: "Claim Maya's spot" });

  const credited = nextStepFor(base({ invites: [invite({ amountDueCents: PRICE - 2000 })] }));
  ok("a $20 credit is spelled out with the amount due", credited.detail.includes("Maya's $20 assessment comes off the price, so") && credited.detail.includes(`${formatDollars(COHORT_TOTAL - 20)} is due`));

  const mine = nextStepFor(base({ roster: [parent], voice: "you", invites: [invite({ participant_id: parent.id })] }));
  check("a holder's own invite speaks to them", [mine.headline.startsWith("Your spot is held"), mine.primary?.label], [true, "Claim my spot"]);

  check("an expired hold is not an open invite", nextStepFor(base({ invites: [invite({ expires_at: "2026-10-09T00:00:00.000Z" })] })).kind, "placed");
  check("an invite to a cancelled cohort is not an open invite", nextStepFor(base({ invites: [invite()], cohorts: [cohort({ dbStatus: "cancelled" })] })).kind, "placed");

  const waiting = nextStepFor(base({ invites: [invite({ payment_method: "etransfer" })], bookings: [booking] }));
  check("an e-transfer waiting on Sina comes next", waiting.kind, "etransfer");
  ok("it carries the amount, the recipient and the memo", slip(waiting).includes(formatDollars(COHORT_TOTAL)) && slip(waiting).includes("info@tennisbootcamp.ca") && slip(waiting).includes("“Maya Chen – Fall Saturday”"));
  check("…even after the hold lapsed", nextStepFor(base({ invites: [invite({ payment_method: "etransfer", status: "expired", expires_at: "2026-10-01T00:00:00.000Z" })] })).kind, "etransfer");

  // One e-transfer for a household (fix round 1 on PR #88): the wizard told
  // the family to send both players' amounts with one memo naming both.
  const household = nextStepFor(
    base({
      roster: [maya, leo],
      invites: [
        invite({ id: "inv_maya", payment_method: "etransfer", amountDueCents: PRICE - 2000, creditBookingId: "b_maya" }),
        invite({ id: "inv_leo", participant_id: "p_leo", token: "tok456", payment_method: "etransfer", amountDueCents: PRICE }),
      ],
    })
  );
  check("a household transfer adds up every player in the cohort", slip(household).startsWith(`${formatDollars(COHORT_TOTAL * 2 - 20)} to info@tennisbootcamp.ca`), true);
  ok("…with the wizard's memo, both names joined with +", slip(household).includes("“Maya Chen + Leo Chen – Fall Saturday”"));
  check("…and names everyone", household.headline, "Our coaches are confirming the e-transfer for Maya and Leo.");
  ok("…and both spots", slip(household).includes("The spots for Maya and Leo in Youth Bootcamps are held while our coaches confirm it arrived."));
  const withParent = nextStepFor(
    base({
      roster: [parent, maya],
      invites: [
        invite({ id: "inv_dana", participant_id: parent.id, payment_method: "etransfer" }),
        invite({ id: "inv_maya", payment_method: "etransfer" }),
      ],
    })
  );
  check("the holder and a child on one transfer", [withParent.headline, slip(withParent).includes("“Dana Chen + Maya Chen – Fall Saturday”")], ["Our coaches are confirming the e-transfer for you and Maya.", true]);
  const otherCohort = nextStepFor(
    base({
      roster: [maya, leo],
      cohorts: [cohort({}), cohort({ id: "coh_later", label: "Winter Saturday", startDate: "2026-12-05" })],
      invites: [
        invite({ id: "inv_maya", payment_method: "etransfer" }),
        invite({ id: "inv_leo", participant_id: "p_leo", cohort_id: "coh_later", payment_method: "etransfer" }),
      ],
    })
  );
  check("a transfer for another cohort is not folded in", [otherCohort.headline, slip(otherCohort).startsWith(`${formatDollars(COHORT_TOTAL)} to`)], ["Our coaches are confirming the e-transfer for Maya.", true]);
  const guestRows = nextStepFor(
    base({
      roster: [parent],
      voice: "you",
      invites: [
        invite({ id: "inv_a", participant_id: null, payment_note: "Maya Chen", payment_method: "etransfer" }),
        invite({ id: "inv_b", participant_id: null, payment_note: "Leo Chen", payment_method: "etransfer" }),
      ],
    })
  );
  ok("rows with no participant still name the players from the intent's note", slip(guestRows).includes("“Maya Chen + Leo Chen – Fall Saturday”"));
  // Fix round 2 on PR #88: a row with no participant is "you" only when it
  // names nobody or names the holder, never "for you and you".
  check("…and the headline names them, not 'you and you'", guestRows.headline, "Our coaches are confirming the e-transfer for Maya and Leo.");
  ok("…and so do the spots", slip(guestRows).includes("The spots for Maya and Leo in Youth Bootcamps are held while our coaches confirm it arrived."));
  const holderAndGuest = nextStepFor(
    base({
      roster: [parent],
      voice: "you",
      invites: [
        invite({ id: "inv_dana", participant_id: parent.id, payment_method: "etransfer" }),
        invite({ id: "inv_b", participant_id: null, payment_note: "Leo Chen", payment_method: "etransfer" }),
      ],
    })
  );
  check(
    "the holder's own row beside a guest row reads 'you and Leo'",
    [holderAndGuest.headline, slip(holderAndGuest).includes("“Dana Chen + Leo Chen – Fall Saturday”")],
    ["Our coaches are confirming the e-transfer for you and Leo.", true]
  );
  const nameless = nextStepFor(
    base({ roster: [parent], voice: "you", invites: [invite({ participant_id: null, payment_method: "etransfer" })] })
  );
  check("a row that names nobody is still the solo holder's", nameless.headline, "Our coaches are confirming your e-transfer.");
  const holderNote = nextStepFor(
    base({ roster: [parent], voice: "you", invites: [invite({ participant_id: null, payment_note: "dana", payment_method: "etransfer" })] })
  );
  check("…and so is one whose note is the holder's name", holderNote.headline, "Our coaches are confirming your e-transfer.");
  // Fix round 3 on PR #88: one email invited twice for two kids before the
  // account existed leaves two rows naming nobody. They are two spots and
  // two amounts, never folded into "your" one.
  const namelessPair = nextStepFor(
    base({
      roster: [parent],
      voice: "you",
      invites: [
        invite({ id: "inv_a", participant_id: null, payment_method: "etransfer" }),
        invite({ id: "inv_b", participant_id: null, token: "tok456", payment_method: "etransfer" }),
      ],
    })
  );
  check(
    "two rows that name nobody add up to two spots",
    [namelessPair.headline, slip(namelessPair).startsWith(`${formatDollars(COHORT_TOTAL * 2)} to`), slip(namelessPair).includes("“Fall Saturday”")],
    ["Our coaches are confirming the e-transfer for 2 spots.", true, true]
  );
  ok("…and are counted, not 'you and you'", slip(namelessPair).includes("The 2 spots in Youth Bootcamps are held while our coaches confirm it arrived."));
  const namelessNamed = nextStepFor(
    base({
      invites: [
        invite({ id: "inv_a", participant_id: null, payment_method: "etransfer" }),
        invite({ id: "inv_b", participant_id: null, token: "tok456", payment_method: "etransfer" }),
      ],
    })
  );
  check("…and in a household, not 'your player and your player'", namelessNamed.headline, "Our coaches are confirming the e-transfer for 2 spots.");

  // Fix round 2 on PR #88: one row per player. A lapsed hold beside a newer
  // row for the same player is one spot and one amount, the live one.
  const resent = nextStepFor(
    base({
      invites: [
        invite({ id: "inv_old", status: "expired", expires_at: "2026-10-05T22:00:00.000Z", payment_method: "etransfer", amountDueCents: PRICE }),
        invite({ id: "inv_new", token: "tok789", payment_method: "etransfer", amountDueCents: PRICE - 2000, creditBookingId: "b_maya" }),
      ],
    })
  );
  check(
    "a lapsed hold beside a newer row for the same player counts once",
    [resent.headline, slip(resent).startsWith(`${formatDollars(COHORT_TOTAL - 20)} to`), slip(resent).includes("“Maya Chen – Fall Saturday”")],
    ["Our coaches are confirming the e-transfer for Maya.", true, true]
  );
  ok("…and reads as one spot", slip(resent).includes("Maya's spot in Youth Bootcamps is held while our coaches confirm it arrived."));
  const resentFirst = nextStepFor(
    base({
      invites: [
        invite({ id: "inv_new", token: "tok789", payment_method: "etransfer", amountDueCents: PRICE - 2000 }),
        invite({ id: "inv_old", status: "expired", expires_at: "2026-10-05T22:00:00.000Z", payment_method: "etransfer", amountDueCents: PRICE }),
      ],
    })
  );
  check("…whichever row comes first, the live hold stands", slip(resentFirst).startsWith(`${formatDollars(COHORT_TOTAL - 20)} to`), true);
  const guestResent = nextStepFor(
    base({
      roster: [parent],
      voice: "you",
      invites: [
        invite({ id: "inv_old", participant_id: null, payment_note: "Maya Chen", status: "expired", expires_at: "2026-10-05T22:00:00.000Z", payment_method: "etransfer" }),
        invite({ id: "inv_new", participant_id: null, payment_note: "Maya Chen", token: "tok789", payment_method: "etransfer" }),
      ],
    })
  );
  check(
    "two guest rows named for one player count once",
    [guestResent.headline, slip(guestResent).startsWith(`${formatDollars(COHORT_TOTAL)} to`), slip(guestResent).includes("“Maya Chen – Fall Saturday”")],
    ["Our coaches are confirming the e-transfer for Maya.", true, true]
  );
  const holderTwice = nextStepFor(
    base({
      roster: [parent],
      voice: "you",
      invites: [
        invite({ id: "inv_dana", participant_id: parent.id, status: "expired", expires_at: "2026-10-05T22:00:00.000Z", payment_method: "etransfer" }),
        invite({ id: "inv_guest", participant_id: null, payment_note: "Dana Chen", token: "tok789", payment_method: "etransfer" }),
      ],
    })
  );
  check(
    "the holder's lapsed row and a newer row in their name count once",
    [holderTwice.headline, slip(holderTwice).startsWith(`${formatDollars(COHORT_TOTAL)} to`), slip(holderTwice).includes("“Dana Chen – Fall Saturday”")],
    ["Our coaches are confirming your e-transfer.", true, true]
  );

  // Backlog #84, fix round 2: a card payment and its refund write their own
  // lines in front of the invite's note. They are never a player's name.
  const refundedMark = reversalNote("refunded", cardPaidNote("cs_live_a1", null));
  const markOnly = nextStepFor(
    base({ roster: [parent], voice: "you", invites: [invite({ participant_id: null, payment_note: refundedMark, payment_method: "etransfer" })] })
  );
  check("the note a refunded card payment leaves is only marks", refundedMark, "Card payment refunded in Stripe · Paid by card (Stripe cs_live_a1)");
  check("a refunded invite whose note is only the mark names nobody: it is the holder's", markOnly.headline, "Our coaches are confirming your e-transfer.");
  check("…and no payment mark reaches the card or the memo", /Stripe|Paid by card|refunded|cs_live/.test(`${markOnly.headline} ${slip(markOnly)}`), false);
  check("…it reads exactly as a row with no note does", [markOnly.headline, slip(markOnly)], [nameless.headline, slip(nameless)]);
  const paidMarkOnly = nextStepFor(
    base({ roster: [parent], voice: "you", invites: [invite({ participant_id: null, payment_note: cardPaidNote("cs_live_a1", null), payment_method: "etransfer" })] })
  );
  check("the same for a note that is only the card payment's line", [paidMarkOnly.headline, slip(paidMarkOnly)], [nameless.headline, slip(nameless)]);
  const markAndName = nextStepFor(
    base({
      roster: [parent],
      voice: "you",
      invites: [invite({ participant_id: null, payment_note: reversalNote("refunded", cardPaidNote("cs_live_a1", "Maya Chen")), payment_method: "etransfer" })],
    })
  );
  check(
    "a refunded invite with the mark and a name names that player, in the headline and the memo",
    [markAndName.headline, slip(markAndName).includes("“Maya Chen – Fall Saturday”"), /Stripe|Paid by card|refunded|cs_live/.test(slip(markAndName))],
    ["Our coaches are confirming the e-transfer for Maya.", true, false]
  );
  const secondPayment = nextStepFor(
    base({
      roster: [parent],
      voice: "you",
      invites: [invite({ participant_id: null, payment_note: duplicateReversedNote("refunded", "cs_live_b2", duplicatePaymentNote("cs_live_b2", "Leo Chen")), payment_method: "etransfer" })],
    })
  );
  check("the second-payment lines are not a name either", [secondPayment.headline, slip(secondPayment).includes("“Leo Chen – Fall Saturday”")], ["Our coaches are confirming the e-transfer for Leo.", true]);
  const markedAndPlain = nextStepFor(
    base({
      roster: [parent],
      voice: "you",
      invites: [
        invite({ id: "inv_old", participant_id: null, payment_note: reversalNote("refunded", cardPaidNote("cs_live_a1", "Maya Chen")), status: "expired", expires_at: "2026-10-05T22:00:00.000Z", payment_method: "etransfer" }),
        invite({ id: "inv_new", participant_id: null, payment_note: "Maya Chen", token: "tok789", payment_method: "etransfer" }),
      ],
    })
  );
  check(
    "a marked row and a plain row for one player still count once",
    [markedAndPlain.headline, slip(markedAndPlain).startsWith(`${formatDollars(COHORT_TOTAL)} to`)],
    ["Our coaches are confirming the e-transfer for Maya.", true]
  );
  check("etransferTotalCents: a missing amount counts the cohort price", etransferTotalCents([{ amountDueCents: null }, { amountDueCents: PRICE - 2000 }], PRICE), PRICE * 2 - 2000);
  check(
    "etransferTotalCents: one $20 found by two invites comes off once",
    etransferTotalCents(
      [
        { amountDueCents: PRICE - 2000, creditBookingId: "b1" },
        { amountDueCents: PRICE - 2000, creditBookingId: "b1" },
      ],
      PRICE
    ),
    PRICE * 2 - 2000
  );
  check(
    "etransferTotalCents: two players' own $20s each come off",
    etransferTotalCents(
      [
        { amountDueCents: PRICE - 2000, creditBookingId: "b1" },
        { amountDueCents: PRICE - 2000, creditBookingId: "b2" },
      ],
      PRICE
    ),
    PRICE * 2 - 4000
  );

  const assessment = nextStepFor(base({ bookings: [booking] }));
  // Backlog #105: no label over the heading, so the heading is the whole sentence.
  check("then a booked assessment", [assessment.kind, assessment.headline], ["assessment", "Maya's assessment is Wed Oct 14 at 6pm."]);
  check("…the step names the booking it shows, so Coming up never repeats it", assessment.shown, { bookingId: "b1" });
  ok("…with what to bring", assessment.detail.includes("Bring a racquet if you have one, water, and court shoes."));

  const paid: DashEnrollment = { id: "e1", cohort_id: "coh_deuce", program: null, participant_name: "Maya Chen", status: "paid", created_at: "" };
  const sessions = { coh_deuce: [session()] };
  check("then the next session of a paid enrollment", nextStepFor(base({ enrollments: [paid], sessionsByCohort: sessions })).kind, "session");
  check(
    "a pending enrollment never drives Next session",
    nextStepFor(base({ enrollments: [{ ...paid, status: "pending" }], sessionsByCohort: sessions })).kind,
    "placed"
  );
  check(
    "a cancelled cohort never drives Next session",
    nextStepFor(base({ enrollments: [paid], sessionsByCohort: sessions, cohorts: [cohort({ dbStatus: "cancelled" })] })).kind,
    "placed"
  );
  check(
    "a cancelled session is skipped for the next one",
    nextStepFor(
      base({
        enrollments: [paid],
        sessionsByCohort: { coh_deuce: [session({ status: "cancelled" }), session({ id: "s2", session_date: "2026-10-24" })] },
      })
    ).headline,
    "The next class is Sat Oct 24 at 12pm."
  );
  const classStep = nextStepFor(base({ enrollments: [paid], sessionsByCohort: sessions }));
  check("the class step reads the group's name, the hours and who is in it, never the coach's block label", [classStep.detail.includes("Fall Saturday"), classStep.detail.endsWith(" · 12–1pm · Maya")], [false, true]);
  check("…on a one-player account it is yours", nextStepFor(base({ roster: [parent], voice: "you", enrollments: [{ ...paid, participant_name: "Dana Chen" }], sessionsByCohort: sessions })).headline.startsWith("Your next class is "), true);
  check("…a make-up is named as one", nextStepFor(base({ enrollments: [paid], sessionsByCohort: { coh_deuce: [session({ makeup_for: "s0" })] } })).headline.startsWith("The make-up class is "), true);
  check("no step links to a part of the page that sits right under it", [waiting, classStep, nextStepFor(base({ enrollments: [paid] }))].map((st) => st.secondary), [undefined, undefined, undefined]);
  check("paid with no dated sessions → dates coming", nextStepFor(base({ enrollments: [paid] })).kind, "dates-coming");

  // Something on file (quiz answers) and nothing booked; with nothing on file
  // at all the next step is the quiz instead (backlog #98, test-dashboard-messages.ts).
  const placing = nextStepFor(base({ roster: [{ ...parent, age_band: "adult" }], voice: "you", nothingOnFile: false }));
  check("quiz answers on file, nothing booked → our coaches are placing you", placing.headline, "Our coaches are placing you in a group and time.");
  check("one primary, the optional assessment as the secondary", [placing.primary?.label, placing.secondary?.label], ["Update my availability", "Book Your Assessment"]);
  ok("the $20 mechanic is spelled out (voice rule 2)", placing.detail.includes("It costs $20, and if you enroll in a program afterward that $20 comes off the price."));
  check("a child-only account speaks about the child", nextStepFor(base({ roster: [leo] })).headline, "Our coaches are placing Leo in a group and time.");
  check("a household names everyone", nextStepFor(base({ roster: [maya, leo] })).headline, "Our coaches are placing Maya and Leo in groups and times.");
  check("a levelled solo player reads as placed", nextStepFor(base({ roster: [{ ...parent, level: 3 }], voice: "you" })).kind, "placed");
}

console.log("creditLine + welcomeHeading (audit M25, M32)");
{
  const c = (participantId: string | null, playerName: string) => ({ bookingId: `b_${playerName}`, participantId, playerName, creditCents: 2000 });
  check("no credit → no line", creditLine([], [parent], parent.id), null);
  check("the holder's own", creditLine([c(parent.id, "Dana Chen")], [parent], parent.id), "Your $20 assessment comes off the price when you enroll in a program.");
  check("a child's, by name", creditLine([c("p_maya", "Maya Chen")], [maya], parent.id), "Maya's $20 assessment comes off the price when Maya enrolls in a program.");
  ok("two players each keep their own", (creditLine([c("p_maya", "Maya Chen"), c("p_leo", "Leo Chen")], [maya, leo], parent.id) ?? "").includes("Maya's and Leo's"));
  check("a first visit says Welcome", welcomeHeading("Dana", false), "Welcome, Dana");
  check("a return visit says Welcome back", welcomeHeading("Dana", true), "Welcome back, Dana");
  check("hold deadline formatting: the hour alone on the hour, as Coming up writes it", [fmtHoldDeadline("2026-10-17T22:00:00Z"), fmtHoldDeadline("2026-10-17T22:30:00Z"), fmtHoldDeadline("bad")], ["Sat, Oct 17, 6pm", "Sat, Oct 17, 6:30pm", ""]);
}

// ─── M31: the stored age band decides the fit ─────────────────────────────────

console.log("programFitsPlayer / suggestProgramsFor with age bands (audit M31)");
{
  const youth = programs.find((p) => p.id === "youth-programs");
  const adult = programs.find((p) => p.id === "bootcamps");
  if (!youth || !adult) throw new Error("catalog ids moved");
  check("a teen band never fits Adult Bootcamps (16 and up is decided by the group, never the band)", programFitsPlayer(adult, { is_minor: true, level: null, age_band: "teen" }), false);
  check("before 0009 (no band) a minor still fits Youth by is_minor", programFitsPlayer(youth, { is_minor: true, level: null }), true);
  check("a teen fits Youth Bootcamps", programFitsPlayer(youth, { is_minor: true, level: null, age_band: "teen" }), true);
  check("an adult band never fits Youth", programFitsPlayer(youth, { is_minor: false, level: null, age_band: "adult" }), false);
  const kidsOnly = suggestProgramsFor([{ ...leo, is_minor: true, age_band: "junior" }], listedPrograms, []);
  ok("a child-only roster is never pitched Adult Bootcamps", !kidsOnly.some((s) => s.program.id === "bootcamps"));
}

// ─── L20 / L23: admin words ───────────────────────────────────────────────────

console.log("admin labels (audit L20, L23)");
{
  check("program title, not the slug", programTitleFor("youth-programs"), "Youth Bootcamps");
  check("unknown id stays", programTitleFor("mystery"), "mystery");
  // Backlog #95: an inviting cohort reads "Open" on the admin screens.
  check("cohort statuses in sentence case", ["draft", "inviting", "cancelled"].map((s) => statusLabel(COHORT_STATUS_LABELS, s)), ["Draft", "Open", "Cancelled"]);
  check("invite statuses", ["invited", "paid"].map((s) => statusLabel(INVITE_STATUS_LABELS, s)), ["Invited", "Paid"]);
  check("no_show reads No-show", statusLabel(BOOKING_STATUS_LABELS, "no_show"), "No-show");
  check("an unknown status is tidied, not raw", statusLabel({}, "pending_etransfer"), "Pending etransfer");
  check("quiz self-estimate with its provisional tier", selfEstimateLine("rally"), "Quiz: I can rally (≈ Novice)");
  check("third person for a child", selfEstimateLine("rally", { self: false }), "Quiz: They can rally (≈ Novice)");
  check("Not sure carries no tier", selfEstimateLine("unsure"), "Quiz: Not sure");
  check("nothing on file → nothing", selfEstimateLine(null), "");
}

// ─── M28: matrix ticks carry participant ids ──────────────────────────────────

console.log("availability matrix — who, by participant id (audit M28)");
{
  const m = aggregateAvailabilityMatrix(
    [
      { id: "p_maya", name: "Maya Chen", level: 3, availability: { days: { sat: ["aft"] }, v: 1 } },
      { id: "p_ava", name: "Ava", level: 3.5, availability: { days: { sat: ["aft"] }, v: 1 } },
    ],
    3,
    3.5
  );
  check("each cell lists its players by id, in name order", m.who.sat.aft, [
    { id: "p_ava", name: "Ava" },
    { id: "p_maya", name: "Maya Chen" },
  ]);
  check("names and who agree", m.cells.sat.aft.names, m.who.sat.aft.map((p) => p.name));
}

// ─── Sources: the wiring the rules depend on ──────────────────────────────────

console.log("sources");
{
  const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), "utf8");
  const view = read("src", "app", "dashboard", "DashboardView.tsx");
  // Backlog #105: the lime button is Button's default; every other Button on the page is the outline.
  const primaries = (view.match(/<Button href=/g) ?? []).length;
  check("the dashboard has one primary: the next-step card's", [primaries, view.includes("{step.primary && <Button href={step.primary.href}>{step.primary.label}</Button>}"), (view.match(/<Button /g) ?? []).length - (view.match(/<Button variant="secondary"/g) ?? []).length], [1, true, 1]);
  ok("with nothing enrolled the page draws no group section, so nothing reads as 'placing' there", view.includes("{groups.length > 0 && (") && !view.includes("Nothing is enrolled yet") && !view.includes("land here"));
  ok("no capital label over a heading, and no arrow typed after a link's words", !/uppercase|tracking-wide/.test(view) && !view.includes("→") && !view.includes("eyebrow"));
  // One voice on the dashboard (audit, then owner 2026-10-12): every coach
  // action is "our coaches" — never a coach's name, never "your coach".
  const stateCopy = read("src", "lib", "dashboardState.ts").replace(/^\s*\/\/.*$/gm, "");
  const editor = read("src", "app", "dashboard", "AvailabilityEditor.tsx");
  ok("one voice on the dashboard: our coaches, never a name or 'your coach'", [view, stateCopy, editor].every((src) => !/your coach|\bSina\b/i.test(src)) && view.includes("Set by our coaches") && editor.includes("Anything our coaches should know?"));

  const actions = read("src", "lib", "cohortActions.ts");
  ok("invites pair email and player by position", actions.includes("participantIds?.[i]") && !actions.includes("participantByEmail"));
  ok("invite by player exists", actions.includes("export async function createInvitesForParticipants"));
  const reopen = actions.slice(actions.indexOf("export async function reopenCohort"), actions.indexOf("export type CohortInput"));
  ok("reopen exists and never emails", reopen.length > 0 && !/Email\(/.test(reopen));

  const detail = read("src", "app", "admin", "cohorts", "[id]", "AdminCohortDetailClient.tsx");
  ok("Cancel cohort asks first", detail.includes("Cancel cohort…") && detail.includes('role="alertdialog"'));
  ok("status changes check the response", detail.includes("if (!res.ok)") && detail.includes("setStatusError"));
  ok("Reopen is offered on a cancelled cohort", detail.includes('action: "reopen"'));

  const create = read("src", "app", "admin", "cohorts", "AdminCohortsClient.tsx");
  ok("new cohorts default to e-transfer", create.includes('useState<"card" | "etransfer">("etransfer")'));
  ok("the label placeholder speaks tiers", create.includes('placeholder="Saturday 12pm — Intermediate"'));

  const webhook = read("src", "app", "api", "webhooks", "stripe", "route.ts");
  // Every player's row, moved through the guarded helper (backlog #84).
  ok("a household card payment marks every Supabase row paid", webhook.includes("moveEnrollments: setEnrollmentStatusByIds,") && webhook.includes("enrollmentIds: paidEnrollmentIds,") && read("src", "lib", "paymentSettlement.ts").includes("deps.moveEnrollments(input.enrollmentIds, from, to)"));

  const sql = read("supabase", "migrations", "0009_participants_age_band_self_level.sql");
  ok("0009 is additive and guarded", sql.includes("add column if not exists age_band") && sql.includes("add column if not exists self_level") && !/\bdrop\b/i.test(sql.replace(/--.*$/gm, "")));
  ok("0009 carries a verify block", sql.includes("-- verify:"));

  const players = read("src", "lib", "players.ts");
  ok("reads fall back to the 0007 columns before 0009", players.includes("isUndefinedColumn(first.error)") && players.includes("PARTICIPANT_BASE_COLUMNS"));
  const household = read("src", "lib", "household.ts");
  ok("answers are remembered without blocking a form", household.includes("async function rememberAnswers") && household.includes("catch (err)"));
  // Backlog #84 tightens this: signed out, a form writes nothing at all into
  // the holder an email names (it used to fill their blanks). Answers land
  // only on the players a brand-new account is created with (addPlayer).
  const signedOut = household.slice(household.indexOf("── Signed out"), household.indexOf("export function guestAccountStore"));
  ok(
    "a signed-out form writes nothing into an existing holder, not even a blank",
    signedOut.length > 0 && !signedOut.includes("rememberAnswers(")
  );
  ok(
    "a new account's players keep their own answers",
    household.includes("await rememberAnswers(created.participant.id, {")
  );
  const details = players.slice(players.indexOf("export async function updateParticipantDetails"), players.indexOf("export async function listPlayerEvidence"));
  ok(
    "player edits and removals never send a raw database message",
    !/error: (result\.error|error\.message)/.test(details) && details.includes("PLAYER_SAVE_ERROR")
  );

  const chooser = read("src", "components", "participants", "WhoIsThisFor.tsx");
  ok("a row outside the band is dimmed and has no tick box", chooser.includes("bg-transparent opacity-60") && chooser.includes("(pickable || selected) &&"));
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll dashboard-state checks passed.");
