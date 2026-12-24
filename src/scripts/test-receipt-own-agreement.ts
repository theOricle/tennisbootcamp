// Run: npx tsx src/scripts/test-receipt-own-agreement.ts   (also part of `npm test`)
//
// Backlog #132: each receipt reads what its own agreement quoted.
//
// The case #129 left: one child signs up for a cohort with the family's one
// $20 off and the sign-up lapses; the same child then signs up for another
// cohort, and that agreement takes the same $20 off; it lapses too. Both
// transfers arrive late. The first mark uses the $20. Before, the second
// receipt read the full price against an agreement that said $20 off.
//
// The rule (fix round 132a): a recorded sign-up is shown and receipted the
// amount its own written agreement states, on the receipt, the coach's
// screen and the family's pages alike. Whenever that means one $20 has come
// off more than one paid seat, the coach gets one "Needs a look" line for
// each paid seat after the first (fix round 132b: the line is named by the
// $20 and the seat, worked out from every paid seat on every mark and every
// mark taken back).
//
//   1  one child, two lapsed sign-ups: both receipts state their own
//      agreement's amount, the $20 is used once and reserved for nobody, and
//      the coach gets one line
//   2  every other way one $20 ends up on two agreements: a brother or
//      sister, a sign-up still pending, a first payment made in time, a hold
//      that was renewed, a mark taken back, two marks in the same moment
//   3  what does not change: an agreement at the full price, and a new quote
//   4  the rule and the words on their own
//   5  one line for each paid seat after the first: two marks in the same
//      moment after a first one, a mark taken back and then a brother's or
//      sister's, a line the coach has checked
//   6  a $20 withdrawn after an agreement took it off: the amount stands,
//      nothing is marked used, and the coach gets a line; once the
//      assessment is paid for again, that seat counts among the $20's paid
//      seats (fix round 132c)
//   7  what "Mark paid" writes in the Sheet's credit column, on a stand-in
//      Sheet: "20.00" for $20 off and for a withdrawn $20, nothing at the
//      full price
//   8  a seat just marked whose $20 could not be recorded as used still
//      counts as a paid seat of it, while its row reads paid
//   9  a line is written only while it is still as the press read it
//
// The e-transfer route and the coach's actions are run whole against the
// stand-in database, as in test-agreement-leftovers.ts. Nothing leaves this
// process; sample people only (example.com).

import "./stub-server-only";
import { rowsOf, setAfterQuery, setFlagsMigrated, setReadFailure, setTables, setWriteFailure } from "./stub-seat-db";
import { NextRequest, mail, runAfter, setSignedIn, type SentMail } from "./stub-route-run";
import { cellOf, setSheet, sheet, withSheet } from "./stub-sheets";
import { npmTestRuns } from "./run-tests.mjs";
import { FILL_TIME_FIELD } from "../lib/botCheck";
import { moneyCAD } from "../lib/emailBodies";
import { agreementBooking, honouredSeats, type CreditHold, type PaidCreditRow } from "../lib/agreementCredit";
import {
  CREDIT_QUOTED_TWICE_KIND,
  CREDIT_WITHDRAWN_KIND,
  PAYMENT_FLAGS_HEADING,
  creditLineDetailSetAside,
  creditLineOf,
  creditLineSetAside,
  creditQuotedTwiceDetail,
  creditQuotedTwiceRef,
  creditWithdrawnDetail,
  creditWithdrawnMark,
  creditWithdrawnRef,
  paymentFlagLine,
  planCreditTwiceLines,
  planWithdrawnLines,
  type CreditTwiceLine,
  type PaymentFlag,
} from "../lib/paymentFlags";

process.env.RESEND_API_KEY = "stand-in";
process.env.BUSINESS_MAILING_ADDRESS = "1 Sample Street, Toronto, ON M0M 0M0";
process.env.BUSINESS_PHONE = "416-555-0100";
process.env.ETRANSFER_EMAIL = "pay@example.com";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${ok ? "" : ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
  if (!ok) failed++;
}

const loud = { log: console.log, warn: console.warn, error: console.error };
async function quiet<T>(run: () => Promise<T>): Promise<T> {
  console.log = console.warn = console.error = () => {};
  try {
    return await run();
  } finally {
    Object.assign(console, loud);
  }
}

const PRICE = 21000;
const OFF = PRICE - 2000;
const HOLDER = { id: "u1", email: "holder@example.com" };
const NAMES = ["Ana Reyes", "Ben Reyes"];
const PIDS = ["p1", "p2"];
const A = "et";
const B = "et2";
const past = () => new Date(Date.now() - 60_000).toISOString();
type Row = Record<string, unknown>;

const cohortRow = (id: string, label: string) => ({
  id,
  program_id: "bootcamps",
  label,
  level_min: null,
  level_max: null,
  location_label: null,
  start_date: "2027-01-10",
  weeks: 6,
  sessions: [{ day: "Sun", start: "16:00", end: "17:00" }],
  price_cents: PRICE,
  currency: "CAD",
  capacity_min: 30,
  capacity_max: 40,
  visibility: "public",
  status: "inviting",
  invite_hold_hours: 48,
  makeup_max_weeks: 2,
  credit_followup: false,
  payment_mode: "etransfer",
  created_at: "2026-11-01T00:00:00.000Z",
});

const isAgreement = (m: SentMail) => m.subject.startsWith("Your Tennis Bootcamp agreement");
const isInstructions = (m: SentMail) => /send your e-transfer/i.test(m.subject);

async function main() {
  const { POST } = await import("../app/api/enroll/etransfer/route");
  const actions = await import("../lib/cohortActions");
  const { adminMarkInvitePaid, adminMarkInviteUnpaid, inviteAmountDueCents, inviteAmountDue, listInvitesForAccount } = actions;
  const { etransferTotalCents } = await import("../lib/dashboardState");
  const { getCohortById } = await import("../lib/cohortsDb");
  const { closePaymentFlag, listOpenPaymentFlags, patchPaymentFlag } = await import("../lib/paymentFlagsDb");
  const { setBookingPaid } = await import("../lib/assessments");
  const { bookingReversalPatch } = await import("../lib/stripeOutcome");

  let address = 0;
  let stamp = 0;
  const seen = new Set<string>();
  const send = async (body: Row) => {
    address = (address % 250) + 1;
    const res = await quiet(() =>
      POST(
        new NextRequest("http://localhost/api/enroll/etransfer", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${address}` },
          body: JSON.stringify({ ...body, [FILL_TIME_FIELD]: 60000 }),
        })
      )
    );
    const json = (await res.json().catch(() => ({}))) as Row;
    await quiet(() => runAfter());
    return { status: res.status, json };
  };
  /** One family, signed in, with one $20: the account's, or one player's own. */
  const household = (creditFor: string | null = null) => {
    seen.clear();
    stamp = 0;
    setReadFailure(null);
    setWriteFailure(null);
    setFlagsMigrated(true);
    setSignedIn(HOLDER);
    setTables({
      cohorts: [cohortRow(A, "Winter A"), cohortRow(B, "Winter B")],
      cohort_invites: [],
      enrollments: [],
      participants: PIDS.map((id, i) => ({ id, account_id: HOLDER.id, full_name: NAMES[i], relationship: i === 0 ? "self" : "child", is_minor: false, age_band: "adult", created_at: `2026-10-0${i + 1}T00:00:00.000Z` })),
      assessment_bookings: [{ id: "c1", user_id: HOLDER.id, participant_id: creditFor, email: HOLDER.email, name: "Dana Reyes", status: "completed", paid: true, credit_status: "unused", created_at: "2026-11-10T00:00:00.000Z" }],
      cohort_sessions: [],
      seat_holds: [],
      payment_flags: [],
      submission_limits: [],
    });
    mail.sent = [];
  };
  const metaFor = (who: number) => ({
    contactEmail: HOLDER.email,
    contactPhone: "416-555-0199",
    accountName: "Dana Reyes",
    participantName: NAMES[who],
    participantDob: "1990-05-01",
    consentSignedName: "Dana Reyes",
    consentAgreed: true,
    participants: [{ name: NAMES[who], dob: "1990-05-01", participantId: PIDS[who] }],
  });
  /** The agreement step, then "I've sent it", for one player in one cohort. */
  const signUp = async (cohortId: string, who: number) => {
    const meta = metaFor(who);
    const step = await send({ stage: "agreement", cohortId, enrollmentMeta: meta });
    const sent = await send({ cohortId, enrollmentMeta: meta });
    stamp++;
    rowsOf("cohort_invites").filter((i) => !seen.has(String(i.id))).forEach((row, k) => {
      seen.add(String(row.id));
      row.invited_at = new Date(Date.parse("2026-12-01T10:00:00.000Z") + stamp * 60000 + k * 1000).toISOString();
    });
    return { step, sent };
  };
  const rowOf = (cohortId: string, pid: string) => rowsOf("cohort_invites").find((i) => i.cohort_id === cohortId && i.participant_id === pid) as Row;
  const cohort = async (id: string) => (await getCohortById(id)) as NonNullable<Awaited<ReturnType<typeof getCohortById>>>;
  type Asked = Parameters<typeof inviteAmountDueCents>[0];
  /** What the coach's screen shows as due for a child's row. */
  const coachSees = async (cohortId: string, pid: string) => quiet(async () => inviteAmountDueCents(rowOf(cohortId, pid) as Asked, await cohort(cohortId)));
  /** What the family's own pages show as due for it. */
  const familySees = async (cohortId: string, pid: string) => quiet(async () => (await inviteAmountDue(rowOf(cohortId, pid) as Asked, await cohort(cohortId))).amountDueCents);
  /**
   * The coach's marks are made one after the other, and seats paid in the
   * same millisecond are ordered by their ids. Here two marks can share one
   * (it failed 2 runs in 29), so each waits for the clock to pass the last
   * mark's: the order of the marks is then the order of the seats.
   */
  const afterLastMark = async () => {
    const last = Math.max(0, ...rowsOf("cohort_invites").map((i) => Date.parse(String(i.paid_at ?? "")) || 0));
    while (Date.now() <= last) await new Promise((done) => setTimeout(done, 1));
  };
  /** Mark a child's transfer received; answers the amount on the receipt. */
  const markPaid = async (cohortId: string, pid: string) => {
    await afterLastMark();
    mail.sent = [];
    const result = await quiet(() => adminMarkInvitePaid(cohortId, String(rowOf(cohortId, pid).id)));
    await quiet(() => runAfter());
    const receipts = mail.sent.filter((m) => !isAgreement(m) && !isInstructions(m));
    const stated = receipts.some((m) => m.text.includes(moneyCAD(OFF))) ? OFF : receipts.some((m) => m.text.includes(moneyCAD(PRICE))) ? PRICE : null;
    return { result, stated, receipts: receipts.length };
  };
  const used = () => rowsOf("assessment_bookings").filter((b) => b.credit_status !== "unused").map((b) => String(b.id));
  /** The sign-up lapses: its hold's time and its invitation's have both run out. */
  const lapse = (cohortId: string, pid: string) => {
    const row = rowOf(cohortId, pid);
    for (const hold of rowsOf("seat_holds").filter((h) => h.invite_id === row.id && h.status === "held")) hold.expires_at = past();
    row.expires_at = past();
  };
  /** Every line for a $20 that came off two agreements, open or closed. */
  const lineRows = () => rowsOf("payment_flags").filter((f) => f.kind === CREDIT_QUOTED_TWICE_KIND);
  /** The open ones: what the coach's pages show. */
  const flags = () => lineRows().filter((f) => !f.resolved_at);
  const unmark = (cohortId: string, pid: string) => quiet(() => adminMarkInviteUnpaid(cohortId, String(rowOf(cohortId, pid).id)));
  /** Holds that reserve a $20 today: held, and their time still running. */
  const reserving = () => rowsOf("seat_holds").filter((h) => h.status === "held" && h.credit_booking_id && Date.parse(String(h.expires_at)) > Date.now());
  /** Ana signs up for A, it lapses; she signs up for B, it lapses too. */
  const twoLapsed = async (creditFor: string | null = null) => {
    household(creditFor);
    const first = await signUp(A, 0);
    lapse(A, "p1");
    const second = await signUp(B, 0);
    lapse(B, "p1");
    return { first, second };
  };

  // ─── 1 ─────────────────────────────────────────────────────────────────────
  console.log("1. One child, two lapsed sign-ups, one $20: each receipt is its own agreement's amount");
  for (const [what, creditFor] of [["the account's $20", null], ["the child's own $20", "p1"]] as const) {
    for (const [early, late] of [[A, B], [B, A]] as const) {
      const label = (id: string) => (id === A ? "Winter A" : "Winter B");
      const { first, second } = await twoLapsed(creditFor);
      const tag = `${what}, ${label(early)} paid first`;
      check(`${tag}: both agreements state ${moneyCAD(OFF)}`, first.step.json.dueCents === OFF && second.step.json.dueCents === OFF && first.sent.status === 200 && second.sent.status === 200, { first, second });
      const one = await markPaid(early, "p1");
      check(`${tag}: its receipt states ${moneyCAD(OFF)} and the $20 is used`, one.result.ok && one.stated === OFF && used().join() === "c1" && flags().length === 0, { one, used: used(), flags: flags() });
      check(`${tag}: the coach's screen still shows ${moneyCAD(OFF)} due for ${label(late)}, the amount the mark will state`, (await coachSees(late, "p1")) === OFF, await coachSees(late, "p1"));
      const two = await markPaid(late, "p1");
      check(`${tag}: ${label(late)}'s receipt states ${moneyCAD(OFF)}, as its own agreement did (it stated ${moneyCAD(PRICE)})`, two.result.ok && two.stated === OFF && two.receipts === 1, two);
      check(`${tag}: the $20 is used once, and no hold reserves it`, used().join() === "c1" && reserving().length === 0, { used: used(), reserving: reserving() });
      check(`${tag}: the second seat's row names the $20 its amount took off`, rowOf(late, "p1").credit_booking_id === "c1" && rowOf(late, "p1").status === "paid", rowOf(late, "p1"));
      const noted = flags();
      check(`${tag}: one "${PAYMENT_FLAGS_HEADING}" line, on ${label(late)}, for Ana`, noted.length === 1 && noted[0].cohort_id === late && noted[0].player_name === "Ana Reyes" && noted[0].email === HOLDER.email && !noted[0].resolved_at, noted);
      const open = await quiet(() => listOpenPaymentFlags(late));
      const line = open.length === 1 ? paymentFlagLine(open[0]) : null;
      check(
        `${tag}: the line names Ana, says the $20 came off two agreements, names ${label(early)} and gives the coach both choices`,
        line !== null &&
          line.title === "Ana Reyes: the $20 came off two agreements" &&
          line.body.includes(`One $20 assessment credit came off two of Ana Reyes's agreements: this spot and the one in ${label(early)}.`) &&
          line.body.includes("You can honour both, or ask the family for the second $20.") &&
          line.body.includes("Nothing has been charged or refunded."),
        line
      );
      check(`${tag}: nothing shows on the other cohort's page`, (await quiet(() => listOpenPaymentFlags(early))).length === 0);
      // The mark taken back and made again: the same amount, and no second line.
      await quiet(() => adminMarkInviteUnpaid(late, String(rowOf(late, "p1").id)));
      const again = await markPaid(late, "p1");
      check(`${tag}: marked unpaid and paid again, it is ${moneyCAD(OFF)} again, with still one line, the same one, and one $20 used`, again.result.ok && (again.stated === OFF || again.receipts === 0) && flags().length === 1 && lineRows().length === 1 && used().join() === "c1" && reserving().length === 0, { again, flags: flags().length, rows: lineRows().length });
    }
  }
  {
    // Before migration 0015 there is no table for the line: the mark and its
    // receipt are the same, and nothing fails.
    await twoLapsed();
    setFlagsMigrated(false);
    await markPaid(A, "p1");
    const two = await markPaid(B, "p1");
    setFlagsMigrated(true);
    check(`with no payment_flags table yet, the second receipt still states ${moneyCAD(OFF)} and the mark goes through`, two.result.ok && two.stated === OFF && used().join() === "c1", two);
    // A flag whose write fails never stops the mark.
    await twoLapsed();
    await markPaid(A, "p1");
    setWriteFailure((table, op) => (table === "payment_flags" && op === "insert" ? { code: "57014", message: "canceling statement due to statement timeout" } : null));
    const failedNote = await markPaid(B, "p1");
    setWriteFailure(null);
    check("a line that cannot be written never stops the mark or changes its amount", failedNote.result.ok && failedNote.stated === OFF && rowOf(B, "p1").status === "paid", failedNote);
  }

  // ─── 2 ─────────────────────────────────────────────────────────────────────
  console.log("2. Every other way one $20 ends up on two agreements: each amount is its agreement's, with one line each time");
  /** The open lines of one cohort's page, as the coach reads them. */
  const linesOn = async (cohortId: string) => (await quiet(() => listOpenPaymentFlags(cohortId))).filter((f) => f.kind === CREDIT_QUOTED_TWICE_KIND).map((f) => paymentFlagLine(f));
  /** Every screen that shows an unpaid row's amount: the coach's and the family's. */
  const everyoneSees = async (cohortId: string, pid: string) => [await coachSees(cohortId, pid), await familySees(cohortId, pid)].join();
  const both = (cents: number) => [cents, cents].join();
  /** The family's dashboard: each unpaid invitation's amount, and what one transfer for a cohort's adds up to. */
  const dashboard = async (cohortId: string) => {
    const invites = (await quiet(async () => listInvitesForAccount({ accountId: HOLDER.id, email: HOLDER.email, participantIds: PIDS, cohorts: [await cohort(A), await cohort(B)] }))).filter((i) => i.cohort_id === cohortId && i.status !== "paid");
    return { amounts: invites.map((i) => i.amountDueCents).join(), total: etransferTotalCents(invites, PRICE) };
  };
  {
    // Two children, one cohort, one $20. Ana's agreement took it off and
    // lapsed; Ben's, made after, took it off too and lapsed. This check
    // changed on purpose (fix round 132a): it pinned the price for the later
    // payment, against an agreement that said $20 off.
    household();
    const ana = await signUp(A, 0);
    lapse(A, "p1");
    const ben = await signUp(A, 1);
    lapse(A, "p2");
    check(`a brother and a sister, one cohort: both agreements state ${moneyCAD(OFF)}`, ana.step.json.dueCents === OFF && ben.step.json.dueCents === OFF, { ana, ben });
    const lapsedBoth = await dashboard(A);
    check(`…and the family's dashboard adds their one transfer up to ${moneyCAD(2 * OFF)}, the two agreements' amounts (it added ${moneyCAD(OFF + PRICE)})`, lapsedBoth.amounts === both(OFF) && lapsedBoth.total === 2 * OFF, lapsedBoth);
    const benPaid = await markPaid(A, "p2");
    check(`…Ben's receipt states ${moneyCAD(OFF)}, with no line yet, and Ana is still shown ${moneyCAD(OFF)} by the coach's screen and the family's page`, benPaid.stated === OFF && flags().length === 0 && (await everyoneSees(A, "p1")) === both(OFF), { benPaid, sees: await everyoneSees(A, "p1") });
    const anaPaid = await markPaid(A, "p1");
    check(`…Ana's late receipt states ${moneyCAD(OFF)}, as her agreement did (it stated ${moneyCAD(PRICE)})`, anaPaid.result.ok && anaPaid.stated === OFF && used().join() === "c1", anaPaid);
    const lines = await linesOn(A);
    check("…and the coach gets one line that names both children and the cohort", flags().length === 1 && lines.length === 1 && lines[0].title === "Ana Reyes: the $20 came off two agreements" && lines[0].body.includes("came off two agreements: Ana Reyes's spot here and Ben Reyes's spot in this cohort."), { flags: flags(), lines });

    // The same, across two cohorts.
    household();
    await signUp(A, 0);
    lapse(A, "p1");
    await signUp(B, 1);
    lapse(B, "p2");
    const benB = await markPaid(B, "p2");
    check(`…across two cohorts too: Ana is shown ${moneyCAD(OFF)} by the coach's screen and the family's page`, benB.stated === OFF && (await everyoneSees(A, "p1")) === both(OFF), { benB, sees: await everyoneSees(A, "p1") });
    const anaA = await markPaid(A, "p1");
    const linesA = await linesOn(A);
    check(`…and her receipt states ${moneyCAD(OFF)}, with one line on her cohort's page that names Ben's`, anaA.stated === OFF && flags().length === 1 && linesA.length === 1 && linesA[0].body.includes("Ana Reyes's spot here and Ben Reyes's spot in Winter B.") && (await linesOn(B)).length === 0, { anaA, linesA });
  }
  {
    // The second sign-up is still pending and has the $20 today. The lapsed
    // one's own agreement said $20 off, so that is what every screen shows
    // for it and what its late receipt states.
    household();
    await signUp(A, 0);
    lapse(A, "p1");
    await signUp(B, 0);
    check(`while the second sign-up is still pending, both are shown ${moneyCAD(OFF)}, to the coach and to the family (the lapsed one read ${moneyCAD(PRICE)})`, (await everyoneSees(B, "p1")) === both(OFF) && (await everyoneSees(A, "p1")) === both(OFF), { a: await everyoneSees(A, "p1"), b: await everyoneSees(B, "p1") });
    const inTime = await markPaid(B, "p1");
    check(`a first payment made in time states ${moneyCAD(OFF)} and uses the $20, with no line`, inTime.stated === OFF && used().join() === "c1" && flags().length === 0, { inTime, flags: flags() });
    const late = await markPaid(A, "p1");
    const lines = await linesOn(A);
    check(`…and the lapsed one's late receipt states ${moneyCAD(OFF)}, with one line (it stated ${moneyCAD(PRICE)}, with none)`, late.stated === OFF && flags().length === 1 && lines.length === 1 && used().join() === "c1", { late, flags: flags() });
    check("…a line that does not say when either was paid", lines.length === 1 && !/ran out|late|in time|hold/i.test(`${lines[0].title} ${lines[0].body}`), lines);
  }
  {
    // A paid hold's $20 is no proof that the payment used one (blocking
    // point 1). Ana's two lapsed sign-ups and Ben's pending one all took the
    // account's $20 off. Before: Ana's first late payment was the price;
    // her second was read as a second use from the first one's hold, spent
    // the $20 Ben's sign-up had, and wrote a line that was not true; and
    // Ben, paying in time, was receipted the price against his agreement.
    household();
    const one = await signUp(A, 0);
    lapse(A, "p1");
    const two = await signUp(B, 0);
    lapse(B, "p1");
    const ben = await signUp(A, 1);
    check(`Ana's two lapsed sign-ups and Ben's pending one: all three agreements state ${moneyCAD(OFF)}`, [one, two, ben].every((x) => x.step.json.dueCents === OFF && x.sent.status === 200), { one, two, ben });
    check(`…and all three are shown ${moneyCAD(OFF)}, to the coach and to the family`, (await everyoneSees(A, "p1")) === both(OFF) && (await everyoneSees(B, "p1")) === both(OFF) && (await everyoneSees(A, "p2")) === both(OFF));
    const oneTransfer = await dashboard(A);
    check(`…and the family's dashboard adds Winter A's one transfer up to ${moneyCAD(2 * OFF)}: Ana's lapsed sign-up and Ben's pending one, each at its agreement's amount`, oneTransfer.amounts === both(OFF) && oneTransfer.total === 2 * OFF, oneTransfer);
    const first = await markPaid(A, "p1");
    check(`…Ana's first late receipt states ${moneyCAD(OFF)}, with no line: one paid seat has had the $20 off`, first.stated === OFF && flags().length === 0, { first, flags: flags() });
    const second = await markPaid(B, "p1");
    const lineB = await linesOn(B);
    check(`…her second states ${moneyCAD(OFF)}, and its line is true: both of her paid seats had the $20 off`, second.stated === OFF && flags().length === 1 && lineB.length === 1 && lineB[0].body.includes("two of Ana Reyes's agreements: this spot and the one in Winter A.") && rowOf(A, "p1").credit_booking_id === "c1" && rowOf(B, "p1").credit_booking_id === "c1", { second, lineB });
    check(`…Ben is still shown ${moneyCAD(OFF)}, to the coach and to the family`, (await everyoneSees(A, "p2")) === both(OFF), await everyoneSees(A, "p2"));
    const benPaid = await markPaid(A, "p2");
    check(`…and Ben, paying in time, is receipted ${moneyCAD(OFF)}, as his agreement states (it stated ${moneyCAD(PRICE)})`, benPaid.result.ok && benPaid.stated === OFF, benPaid);
    check("…one more line, for the third time the $20 came off, and the $20 is used once", flags().length === 2 && used().join() === "c1" && reserving().length === 0, { flags: flags(), used: used() });
  }
  {
    // A renewed hold paid in time is not late (blocking point 2). Winter A's
    // "I've sent it" is pressed again after both lapsed: its hold runs
    // again, though its invitation's own time is not moved. It is paid
    // inside the new hold. Before, it was read as paid late, and Winter B's
    // line said both were paid after their holds ran out.
    await twoLapsed();
    const renewed = await signUp(A, 0);
    const rowA = rowOf(A, "p1");
    const liveHold = rowsOf("seat_holds").some((h) => h.invite_id === rowA.id && h.status === "held" && Date.parse(String(h.expires_at)) > Date.now());
    check(`a hold renewed after it lapsed runs again at ${moneyCAD(OFF)}, and its invitation's own time is not moved`, renewed.sent.status === 200 && renewed.step.json.dueCents === OFF && liveHold && Date.parse(String(rowA.expires_at)) < Date.now(), { renewed, liveHold, expires: rowA.expires_at });
    const inTime = await markPaid(A, "p1");
    const late = await markPaid(B, "p1");
    const lines = await linesOn(B);
    check(`…paid inside the new hold it states ${moneyCAD(OFF)}, and the other's late receipt states ${moneyCAD(OFF)}, with one line`, inTime.stated === OFF && late.stated === OFF && flags().length === 1 && lines.length === 1 && used().join() === "c1", { inTime, late, flags: flags() });
    check("…and the line does not say both were paid after their holds ran out", lines.length === 1 && !/ran out|late|after their/i.test(lines[0].body) && lines[0].body.includes("two of Ana Reyes's agreements: this spot and the one in Winter A."), lines);
  }
  {
    // The first payment in time, then a brother and a sister both paid late.
    // Ana's and Ben's Winter A sign-ups lapsed, each with the $20 off; Ana's
    // Winter B sign-up took it off too and is paid in time.
    household();
    await signUp(A, 0);
    lapse(A, "p1");
    await signUp(A, 1);
    lapse(A, "p2");
    const third = await signUp(B, 0);
    const inTime = await markPaid(B, "p1");
    check(`three agreements with the $20 off, the first payment in time: ${moneyCAD(OFF)}, and no line`, third.step.json.dueCents === OFF && inTime.stated === OFF && flags().length === 0 && used().join() === "c1", { third, inTime });
    const ana = await markPaid(A, "p1");
    check(`…Ana's late receipt states ${moneyCAD(OFF)}, with one line`, ana.stated === OFF && flags().length === 1, { ana, flags: flags() });
    check(`…Ben is still shown ${moneyCAD(OFF)}, to the coach and to the family`, (await everyoneSees(A, "p2")) === both(OFF), await everyoneSees(A, "p2"));
    const ben = await markPaid(A, "p2");
    const lines = await linesOn(A);
    check(`…and Ben's, paid last, states ${moneyCAD(OFF)} too (it stated ${moneyCAD(PRICE)}, with no line), with a line of its own`, ben.stated === OFF && flags().length === 2 && lines.length === 2 && used().join() === "c1", { ben, flags: flags() });
    check(
      "…each line names its own child and the seat paid first",
      lines.some((l) => l.title.startsWith("Ana Reyes:") && l.body.includes("two of Ana Reyes's agreements: this spot and the one in Winter B.")) &&
        lines.some((l) => l.title.startsWith("Ben Reyes:") && l.body.includes("Ben Reyes's spot here and Ana Reyes's spot in Winter B.")),
      lines
    );
  }
  {
    // A's mark is taken back, then B is marked. B's receipt is its own
    // agreement's amount. A is not a paid seat now, so the $20 has come off
    // one paid seat and there is no line; marked again, A is the second, and
    // the line is written then.
    await twoLapsed();
    const first = await markPaid(A, "p1");
    await quiet(() => adminMarkInviteUnpaid(A, String(rowOf(A, "p1").id)));
    check(`a mark taken back: the other is still shown ${moneyCAD(OFF)}, to the coach and to the family`, first.stated === OFF && rowOf(A, "p1").status !== "paid" && (await everyoneSees(B, "p1")) === both(OFF), { first, sees: await everyoneSees(B, "p1") });
    const other = await markPaid(B, "p1");
    check(`…and its receipt states ${moneyCAD(OFF)} (it stated ${moneyCAD(PRICE)}), with no line while it is the only paid seat`, other.result.ok && other.stated === OFF && flags().length === 0 && used().join() === "c1", { other, flags: flags() });
    check(`…the seat whose mark was taken back is still shown ${moneyCAD(OFF)}`, (await everyoneSees(A, "p1")) === both(OFF), await everyoneSees(A, "p1"));
    const again = await markPaid(A, "p1");
    const lines = await linesOn(A);
    check(`…marked again it is ${moneyCAD(OFF)} again, and the coach gets the one line, on its page, naming the other`, again.result.ok && (again.stated === OFF || again.receipts === 0) && flags().length === 1 && lines.length === 1 && lines[0].body.includes("this spot and the one in Winter B.") && used().join() === "c1", { again, flags: flags(), lines });
    // The first seat's mark taken back, with both paid: the seat that is
    // left is the only paid one, so its line is closed. Marked again, the
    // first seat is now the later of the two, and the one line is its own.
    await unmark(B, "p1");
    check("…the first seat's mark taken back: one paid seat is left, and no line is open", flags().length === 0 && lineRows().length === 1, lineRows());
    await markPaid(B, "p1");
    const after = await linesOn(B);
    check("…marked again it is the later seat: one open line, on its own page, naming the other", flags().length === 1 && after.length === 1 && after[0].body.includes("this spot and the one in Winter A.") && (await linesOn(A)).length === 0 && used().join() === "c1", { flags: flags(), after });
  }
  {
    // Both marked in the same moment: each reads the records before the
    // other has written. Before: both receipts at $20 off, and no line.
    await twoLapsed();
    await afterLastMark();
    mail.sent = [];
    const [a, b] = await quiet(() => Promise.all([adminMarkInvitePaid(A, String(rowOf(A, "p1").id)), adminMarkInvitePaid(B, String(rowOf(B, "p1").id))]));
    await quiet(() => runAfter());
    const receipts = mail.sent.filter((m) => !isAgreement(m) && !isInstructions(m));
    check(`two marks in the same moment: both go through, and both receipts state ${moneyCAD(OFF)}`, a.ok && b.ok && receipts.length === 2 && receipts.every((m) => m.text.includes(moneyCAD(OFF)) && !m.text.includes(moneyCAD(PRICE))), { a, b, receipts: receipts.map((m) => m.subject) });
    check("…with exactly one line, and the $20 used once", flags().length === 1 && used().join() === "c1" && reserving().length === 0, { flags: flags(), used: used() });
  }

  // ─── 3 ─────────────────────────────────────────────────────────────────────
  console.log("3. What does not change");
  {
    // An agreement at the full price stays at the full price. Ana's pending
    // sign-up has the $20; Ben's agreement, made then, states the price.
    household();
    await signUp(A, 0);
    const ben = await signUp(A, 1);
    const mixed = await dashboard(A);
    check(`one agreement with the $20 off and one at the full price add up to ${moneyCAD(OFF + PRICE)} on the family's dashboard, as before`, mixed.total === OFF + PRICE, mixed);
    check(`an agreement at the full price is shown ${moneyCAD(PRICE)}, to the coach and to the family`, ben.step.json.dueCents === PRICE && (await everyoneSees(A, "p2")) === both(PRICE) && (await everyoneSees(A, "p1")) === both(OFF), { ben, sees: await everyoneSees(A, "p2") });
    const anaPaid = await markPaid(A, "p1");
    lapse(A, "p2");
    const benPaid = await markPaid(A, "p2");
    check(`…and receipted ${moneyCAD(PRICE)}, in time or late, with no line`, anaPaid.stated === OFF && benPaid.stated === PRICE && flags().length === 0 && used().join() === "c1" && !rowOf(A, "p2").credit_booking_id, { anaPaid, benPaid, flags: flags() });
  }
  {
    // Before either is paid, both read their agreement's amount (backlog
    // #129), on the coach's screen and the family's pages alike.
    await twoLapsed();
    check(`before either is paid, both are shown ${moneyCAD(OFF)}, to the coach and to the family`, (await everyoneSees(A, "p1")) === both(OFF) && (await everyoneSees(B, "p1")) === both(OFF));
    await markPaid(A, "p1");
    // The family sees what the coach sees (it read the price, while the
    // coach's screen and the receipt said $20 off).
    check(`after the first is paid, the family's page shows ${moneyCAD(OFF)} for the other, as the coach's screen does (it showed ${moneyCAD(PRICE)})`, (await familySees(B, "p1")) === OFF && (await coachSees(B, "p1")) === OFF, { family: await familySees(B, "p1"), coach: await coachSees(B, "p1") });
    // A new quote is as it was: the used $20 is never quoted anew, none is
    // reserved, and looking writes no line.
    const anew = await send({ stage: "agreement", cohortId: B, enrollmentMeta: metaFor(0) });
    check(`a new agreement for it states ${moneyCAD(PRICE)}: the used $20 is never quoted anew`, anew.json.dueCents === PRICE, anew);
    check("…and no hold reserves the $20", reserving().length === 0, reserving());
    check("…and no line was written by looking", flags().length === 0, flags());
    // A new sign-up by a brother or sister is quoted from what is unused,
    // never from an agreement.
    const ben = await send({ stage: "agreement", cohortId: A, enrollmentMeta: metaFor(1) });
    check(`…nor is it quoted to a brother or sister signing up now: ${moneyCAD(PRICE)}`, ben.json.dueCents === PRICE, ben);
  }

  // ─── 4 ─────────────────────────────────────────────────────────────────────
  console.log("4. The rule and the words on their own");
  {
    const now = new Date();
    const hourAgo = new Date(now.getTime() - 3600_000).toISOString();
    const hourAhead = new Date(now.getTime() + 3600_000).toISOString();
    const hold = (id: string, over: Partial<CreditHold> = {}): CreditHold => ({ id, invite_id: "b", status: "held", expires_at: hourAgo, paid_at: null, credit_booking_id: "c1", ...over });
    const row = { id: "b", recorded: true };
    check("a lapsed sign-up's agreement names the $20 its hold kept", agreementBooking(row, [hold("h1")], now) === "c1");
    check("…and a pending one's, and a released one's", agreementBooking(row, [hold("h1", { expires_at: hourAhead })], now) === "c1" && agreementBooking(row, [hold("h1", { status: "released" })], now) === "c1");
    check("an invitation with no sign-up recorded has no agreement", agreementBooking({ id: "b", recorded: false }, [hold("h1")], now) === null);
    check("an agreement at the full price names none", agreementBooking(row, [hold("h1", { credit_booking_id: null })], now) === null);
    check("a later agreement at the full price replaces an earlier one with the $20 off", agreementBooking(row, [hold("h1"), hold("h2", { credit_booking_id: null })], now) === null);
    check("another invitation's hold says nothing about this one", agreementBooking(row, [hold("h1", { invite_id: "a" })], now) === null && agreementBooking(row, [], now) === null);

    const paid = (id: string, over: Partial<PaidCreditRow> = {}): PaidCreditRow => ({ id, paidAt: hourAgo, creditBookingId: "c1", ...over });
    const seats = (rows: PaidCreditRow[]) => JSON.stringify(honouredSeats({ bookingId: "c1", paid: rows }));
    const answer = (firstInviteId: string, extraInviteIds: string[]) => JSON.stringify({ firstInviteId, extraInviteIds });
    check("two paid seats whose own rows name the $20: the one paid first, and the other after it", seats([paid("b", { paidAt: now.toISOString() }), paid("a")]) === answer("a", ["b"]), seats([paid("b", { paidAt: now.toISOString() }), paid("a")]));
    check("one paid seat is the first, with none after it", seats([paid("a")]) === answer("a", []) && seats([]) === "null");
    check("a paid seat whose row names no $20 is never counted, whatever its hold kept (it was read from the hold)", seats([paid("a", { creditBookingId: null }), paid("b")]) === answer("b", []));
    check("a paid seat that used another $20 is never counted", seats([paid("a", { creditBookingId: "c2" }), paid("b")]) === answer("b", []));
    check("with three, every seat after the first is named, in the order they were paid", seats([paid("z", { paidAt: now.toISOString() }), paid("m", { paidAt: new Date(now.getTime() - 1000).toISOString() }), paid("a")]) === answer("a", ["m", "z"]));
    check("seats paid in the same millisecond are ordered by their ids, the same way on every read", seats([paid("b"), paid("a"), paid("c")]) === answer("a", ["b", "c"]) && seats([paid("c"), paid("b"), paid("a")]) === answer("a", ["b", "c"]));
    // A mark half written: paid, its time of payment not yet on the row.
    check("a paid seat with no time of payment comes last, never first (it was taken for the seat paid first)", seats([paid("a", { paidAt: null }), paid("b")]) === answer("b", ["a"]) && seats([paid("a", { paidAt: "not a time" }), paid("b"), paid("c", { paidAt: now.toISOString() })]) === answer("b", ["c", "a"]), seats([paid("a", { paidAt: null }), paid("b")]));
    check("…and two such seats are ordered by their ids", seats([paid("z", { paidAt: null }), paid("y", { paidAt: null }), paid("b")]) === answer("b", ["y", "z"]));
    check("no $20, nothing to count", honouredSeats({ bookingId: " ", paid: [paid("a", { creditBookingId: " " })] }) === null);

    // The lines of one $20, worked out whole.
    const line = (seat: string, over: Partial<CreditTwiceLine> = {}): CreditTwiceLine => ({ id: `f-${seat}`, ref: creditQuotedTwiceRef("c1", seat), detail: null, resolved_at: null, ...over });
    const plan = (extraSeats: string[], lines: CreditTwiceLine[]) => planCreditTwiceLines({ bookingId: "c1", extraSeats, lines });
    const asideDetail = creditLineDetailSetAside(creditQuotedTwiceDetail({ cohort: "Winter A", player: null }));
    check("the line's once-only name is the $20 and the seat", creditQuotedTwiceRef("c1", "b") === "c1|b" && JSON.stringify(creditLineOf("c1|b")) === JSON.stringify({ bookingId: "c1", inviteId: "b" }) && creditLineOf("c1") === null && creditLineOf("") === null);
    check("each paid seat after the first with no line gets one", JSON.stringify(plan(["b", "c"], []).write) === JSON.stringify(["b", "c"]));
    check("a seat that has its open line gets no second one, whatever another seat's line says", plan(["b", "c"], [line("b")]).write.join() === "c" && plan(["b", "c"], [line("b")]).refresh.map((l) => l.inviteId).join() === "b");
    check("a line the coach checked stays closed while its seat stays a paid seat after the first, and hides no other seat", (() => { const p = plan(["b", "c"], [line("b", { resolved_at: hourAgo })]); return p.write.join() === "c" && p.reopen.length === 0 && p.refresh.length === 0 && p.setAside.length === 0; })());
    check("a line whose seat is no longer one of them is closed and set aside", (() => { const p = plan(["c"], [line("b"), line("c")]); return p.setAside.length === 1 && p.setAside[0].id === "f-b" && p.setAside[0].open && p.write.length === 0; })());
    check("…a checked one too, so it opens again if its seat is marked again", (() => { const p = plan([], [line("b", { resolved_at: hourAgo })]); return p.setAside.length === 1 && !p.setAside[0].open; })());
    check("a line set aside opens again when its seat is a paid seat after the first again", (() => { const p = plan(["b"], [line("b", { resolved_at: hourAgo, detail: asideDetail })]); return p.reopen.length === 1 && p.reopen[0].id === "f-b" && p.write.length === 0 && p.setAside.length === 0; })());
    check("…and is left as it is while its seat is not", (() => { const p = plan([], [line("b", { resolved_at: hourAgo, detail: asideDetail })]); return p.setAside.length + p.reopen.length + p.write.length === 0; })());
    check("another $20's line is never touched", (() => { const p = plan(["b"], [{ ...line("b"), ref: creditQuotedTwiceRef("c2", "b") }]); return p.write.join() === "b" && p.setAside.length === 0; })());
    check("the set-aside mark keeps what the line said, and the line reads the same", creditLineSetAside(asideDetail) && !creditLineSetAside(creditQuotedTwiceDetail({ cohort: "Winter A", player: null })) && !creditLineSetAside(null) && !creditLineSetAside("not this kind's detail") && paymentFlagLine({ kind: CREDIT_QUOTED_TWICE_KIND, player_name: "Ana Reyes", email: null, detail: asideDetail }).body.includes("this spot and the one in Winter A."));

    // The lines of a $20 that was withdrawn, and what they mean for its count.
    const goneLine = (seat: string, over: Partial<CreditTwiceLine> = {}): CreditTwiceLine => ({ id: `g-${seat}`, ref: creditWithdrawnRef("c1", seat), detail: null, resolved_at: null, ...over });
    const gonePlan = (stands: boolean, lines: CreditTwiceLine[], paidSeats: string[]) => JSON.stringify(planWithdrawnLines({ bookingId: "c1", stands, lines, paidSeats }));
    const goneAnswer = (counted: string[], close: string[], reopen: [string, string | null][] = []) => JSON.stringify({ counted, close: close.map((id) => ({ id, detail: null })), reopen: reopen.map(([id, detail]) => ({ id, detail })) });
    const standsMark = creditWithdrawnDetail("stands");
    const asideMark = creditWithdrawnDetail("setAside");
    check("while the $20 is withdrawn, a seat paid on it is not one of its paid seats, and its line stays", gonePlan(false, [goneLine("a")], ["a"]) === goneAnswer([], []));
    check("once the assessment is paid for again, the seat counts, and its open line is closed", gonePlan(true, [goneLine("a")], ["a"]) === goneAnswer(["a"], ["g-a"]));
    check("…a line the coach had checked is left closed, and its seat counts all the same", gonePlan(true, [goneLine("a", { resolved_at: hourAgo })], ["a"]) === goneAnswer(["a"], []));
    check("withdrawn once more: the line closed that way opens again, and the seat is not counted", gonePlan(false, [goneLine("a", { resolved_at: hourAgo, detail: standsMark })], ["a"]) === goneAnswer([], [], [["g-a", standsMark]]));
    check("…and one the coach checked stays closed", gonePlan(false, [goneLine("a", { resolved_at: hourAgo })], ["a"]) === goneAnswer([], []));
    check("a seat whose mark was taken back is never counted, whatever the assessment reads", gonePlan(true, [goneLine("a", { resolved_at: hourAgo, detail: asideMark })], ["a"]) === goneAnswer([], []) && gonePlan(true, [goneLine("a")], []) === goneAnswer([], []) && gonePlan(false, [goneLine("a", { resolved_at: hourAgo, detail: standsMark })], []) === goneAnswer([], []));
    check("another $20's line says nothing about this one", gonePlan(true, [{ ...goneLine("a"), ref: creditWithdrawnRef("c2", "a") }], ["a"]) === goneAnswer([], []));
    check("the two marks a withdrawn line can carry are read back, and anything else is no mark", creditWithdrawnMark(standsMark) === "stands" && creditWithdrawnMark(asideMark) === "setAside" && creditWithdrawnMark(null) === null && creditWithdrawnMark("not a mark") === null && creditWithdrawnMark("{}") === null);

    // The words.
    const flag = (detail: string | null, player: string | null = null): Pick<PaymentFlag, "kind" | "player_name" | "email" | "detail"> => ({ kind: CREDIT_QUOTED_TWICE_KIND, player_name: player, email: "p@example.com", detail });
    const bare = paymentFlagLine(flag(null));
    check("the line with nothing else on record still says what happened and whose step it is", bare.title === "p@example.com: the $20 came off two agreements" && bare.body.includes("two of p@example.com's agreements: this spot and the one in another cohort.") && !/undefined|null|\{|\}/.test(bare.body), bare);
    const sibling = paymentFlagLine(flag(creditQuotedTwiceDetail({ cohort: null, sameCohort: true, player: "Ben Reyes" }), "Ana Reyes"));
    check(
      "the whole line, for a brother or sister in the same cohort",
      sibling.title === "Ana Reyes: the $20 came off two agreements" &&
        sibling.body ===
          "One $20 assessment credit came off two agreements: Ana Reyes's spot here and Ben Reyes's spot in this cohort. The family paid the amount each agreement stated, so the $20 has come off twice. You can honour both, or ask the family for the second $20. Nothing has been charged or refunded.",
      sibling
    );
    const lines = [bare, sibling, paymentFlagLine(flag(creditQuotedTwiceDetail({ cohort: "Winter A", player: null }))), paymentFlagLine(flag("not this kind's detail"))];
    check("every form of the line gives the coach both choices and says nothing has moved", lines.every((l) => l.body.includes("You can honour both, or ask the family for the second $20.") && l.body.endsWith("Nothing has been charged or refunded.")), lines);
    check("no form of it says \"settle the extra $20\", or when either was paid", !lines.some((l) => /settle|extra|ran out|late/i.test(`${l.title} ${l.body}`)), lines);
    check("the line carries no exclamation mark and no dash", !lines.some((l) => /[!—–]/.test(`${l.title} ${l.body}`)));
    // The line for a $20 that was withdrawn.
    const gone = paymentFlagLine({ kind: CREDIT_WITHDRAWN_KIND, player_name: "Ana Reyes", email: "p@example.com", detail: null });
    check(
      "the whole line for a withdrawn $20: the child, what happened to the assessment, both choices, and that nothing has moved",
      gone.title === "Ana Reyes: the $20 came from an assessment now unpaid or refunded" &&
        gone.body ===
          "Ana Reyes's agreement for this spot took $20 off, and the assessment that $20 came from is now marked unpaid or refunded. The family paid the amount the agreement stated. You can keep the agreement's amount, or ask the family for the $20. Nothing has been charged or refunded.",
      gone
    );
    check("…with no exclamation mark and no dash, and its own once-only name", !/[!—–]/.test(`${gone.title} ${gone.body}`) && creditWithdrawnRef("c1", "b") === "c1|b");
  }

  // ─── 5 ─────────────────────────────────────────────────────────────────────
  console.log("5. One line for each paid seat after the first, whatever the order of the marks");
  /** Ana's Winter A and Winter B sign-ups and Ben's Winter A one, all lapsed, each agreement with the one $20 off. */
  const threeLapsed = async () => {
    household();
    const all = [await signUp(A, 0)];
    lapse(A, "p1");
    all.push(await signUp(B, 0));
    lapse(B, "p1");
    all.push(await signUp(A, 1));
    lapse(A, "p2");
    return all.every((x) => x.step.json.dueCents === OFF && x.sent.status === 200);
  };
  const nameOf = (cohortId: string, pid: string) => creditQuotedTwiceRef("c1", String(rowOf(cohortId, pid).id));
  const openNames = () => flags().map((f) => String(f.ref)).sort().join();
  /** The coach chooses "Mark checked" on a cohort's one open line. */
  const markChecked = async (cohortId: string) => {
    const open = (await quiet(() => listOpenPaymentFlags(cohortId))).filter((f) => f.kind === CREDIT_QUOTED_TWICE_KIND);
    return open.length === 1 && (await quiet(() => closePaymentFlag(cohortId, open[0].id)));
  };
  {
    // One seat is paid, then two more in the same moment. Before, both read
    // "two seats had it off" and wrote the same name: one line for two
    // extra $20s.
    const quoted = await threeLapsed();
    const first = await markPaid(A, "p1");
    await afterLastMark();
    mail.sent = [];
    const [b, c] = await quiet(() => Promise.all([adminMarkInvitePaid(B, String(rowOf(B, "p1").id)), adminMarkInvitePaid(A, String(rowOf(A, "p2").id))]));
    await quiet(() => runAfter());
    const receipts = mail.sent.filter((m) => !isAgreement(m) && !isInstructions(m));
    check(`one seat paid, then two more in the same moment: all three receipts state ${moneyCAD(OFF)}`, quoted && first.stated === OFF && b.ok && c.ok && receipts.length === 2 && receipts.every((m) => m.text.includes(moneyCAD(OFF)) && !m.text.includes(moneyCAD(PRICE))), { quoted, first, b, c });
    check("…and the coach has two lines, one for each of the two later seats (it was one)", flags().length === 2 && openNames() === [nameOf(B, "p1"), nameOf(A, "p2")].sort().join(), flags().map((f) => f.ref));
    const onA = await linesOn(A);
    const onB = await linesOn(B);
    check(
      "…each on its own seat's page, naming the seat paid first, with the $20 used once",
      onA.length === 1 && onB.length === 1 &&
        onA[0].title.startsWith("Ben Reyes:") && onA[0].body.includes("Ben Reyes's spot here and Ana Reyes's spot in this cohort.") &&
        onB[0].title.startsWith("Ana Reyes:") && onB[0].body.includes("two of Ana Reyes's agreements: this spot and the one in Winter A.") &&
        used().join() === "c1",
      { onA, onB, used: used() }
    );
  }
  {
    // The second seat's mark is taken back, then a brother's is marked.
    // Before, the brother's mark read the count the old line was named by:
    // he was receipted $20 off with no line, and the old line stayed on the
    // other cohort's page, naming a seat that was not paid.
    await threeLapsed();
    await markPaid(A, "p1");
    await markPaid(B, "p1");
    check("two paid seats: one line, on the later seat's page", flags().length === 1 && (await linesOn(B)).length === 1 && (await linesOn(A)).length === 0, flags());
    await unmark(B, "p1");
    check("the later seat's mark taken back: its line is closed, and nothing is deleted", flags().length === 0 && lineRows().length === 1 && (await linesOn(B)).length === 0, lineRows());
    const ben = await markPaid(A, "p2");
    const onA = await linesOn(A);
    check(`then a brother is marked: his receipt states ${moneyCAD(OFF)}, and he has a line of his own (he had none)`, ben.stated === OFF && flags().length === 1 && openNames() === nameOf(A, "p2") && onA.length === 1 && onA[0].title.startsWith("Ben Reyes:") && onA[0].body.includes("Ben Reyes's spot here and Ana Reyes's spot in this cohort."), { ben, onA, flags: flags() });
    check("…and no line on the other cohort's page names the seat that is not paid (the old one stayed)", (await linesOn(B)).length === 0);
    const again = await markPaid(B, "p1");
    check(`…that seat marked again states ${moneyCAD(OFF)} and its own line opens again: two lines for the two later seats, and one $20 used`, again.result.ok && flags().length === 2 && lineRows().length === 2 && (await linesOn(B)).length === 1 && used().join() === "c1", { again, flags: flags() });
    // The seat paid first has its mark taken back: the next one is first
    // now, so its line closes, and the third seat's line names it.
    await unmark(A, "p1");
    const left = await linesOn(B);
    check("the first seat's mark taken back: the next seat is now the first, the last one keeps its line, and that line names the seat that is first now", flags().length === 1 && (await linesOn(A)).length === 0 && left.length === 1 && !left[0].body.includes("this cohort") && left[0].body.includes("Ana Reyes's spot here and Ben Reyes's spot in Winter A."), { left, flags: flags() });
  }
  {
    // A line the coach has checked does not hide a new extra seat.
    await threeLapsed();
    await markPaid(A, "p1");
    await markPaid(B, "p1");
    check("the coach checks the line: it leaves the page", (await markChecked(B)) === true && flags().length === 0 && lineRows().length === 1);
    const ben = await markPaid(A, "p2");
    const onA = await linesOn(A);
    check(`a third seat marked after the line was checked: ${moneyCAD(OFF)}, with a line of its own`, ben.stated === OFF && flags().length === 1 && onA.length === 1 && onA[0].title.startsWith("Ben Reyes:"), { ben, onA });
    check("…and the checked line stays closed: its seat is where it was", (await linesOn(B)).length === 0 && lineRows().length === 2);

    // Checked, then that seat's mark taken back, then a brother's marked.
    // Before, nothing showed at all.
    await threeLapsed();
    await markPaid(A, "p1");
    await markPaid(B, "p1");
    await markChecked(B);
    await unmark(B, "p1");
    const brother = await markPaid(A, "p2");
    check(`the line checked, its seat's mark taken back, then a brother marked: ${moneyCAD(OFF)}, and the coach has his line (nothing showed)`, brother.stated === OFF && flags().length === 1 && openNames() === nameOf(A, "p2") && (await linesOn(A)).length === 1, { brother, flags: flags() });
    await markPaid(B, "p1");
    check("…and the seat whose line was checked, marked again, has its line open again", flags().length === 2 && lineRows().length === 2 && (await linesOn(B)).length === 1, flags());
  }

  // ─── 6 ─────────────────────────────────────────────────────────────────────
  console.log("6. A $20 withdrawn after the agreement took it off: the agreement's amount stands, with a line");
  const withdrawals = {
    "marked unpaid by the coach": async () => (await quiet(() => setBookingPaid("c1", false))).ok,
    "its card payment refunded": async () => {
      const row = rowsOf("assessment_bookings").find((b) => b.id === "c1") as { status: string; paid: boolean };
      const patch = bookingReversalPatch(row, "refunded");
      Object.assign(row, patch);
      return patch !== null && row.paid === false;
    },
  };
  const goneRows = () => rowsOf("payment_flags").filter((f) => f.kind === CREDIT_WITHDRAWN_KIND);
  const goneLines = () => goneRows().filter((f) => !f.resolved_at);
  const booking = () => rowsOf("assessment_bookings").find((b) => b.id === "c1") as Row;
  for (const [way, withdraw] of Object.entries(withdrawals)) {
    for (const state of ["still pending", "lapsed"] as const) {
      const tag = `the assessment ${way}, the sign-up ${state}`;
      household();
      const ana = await signUp(A, 0);
      if (state === "lapsed") lapse(A, "p1");
      const written = await withdraw();
      check(`${tag}: the agreement stated ${moneyCAD(OFF)}, and the $20 is withdrawn`, ana.step.json.dueCents === OFF && ana.sent.status === 200 && written, { ana, written, booking: booking() });
      check(`${tag}: the coach's screen and the family's page still show ${moneyCAD(OFF)} (they showed ${moneyCAD(PRICE)})`, (await everyoneSees(A, "p1")) === both(OFF), await everyoneSees(A, "p1"));
      const seen = await dashboard(A);
      check(`${tag}: the family's dashboard adds the transfer up to ${moneyCAD(OFF)}`, seen.amounts === String(OFF) && seen.total === OFF, seen);
      check(`${tag}: no line while it is unpaid`, goneRows().length === 0 && lineRows().length === 0);
      const paid = await markPaid(A, "p1");
      check(`${tag}: the receipt states ${moneyCAD(OFF)}, as the agreement did (it stated ${moneyCAD(PRICE)})`, paid.result.ok && paid.stated === OFF && paid.receipts === 1 && !paid.result.creditNotRecorded, paid);
      check(`${tag}: nothing is marked used, and the seat's row names no $20`, used().length === 0 && booking().credit_status === "unused" && !rowOf(A, "p1").credit_booking_id && rowOf(A, "p1").status === "paid", { booking: booking(), row: rowOf(A, "p1") });
      const open = (await quiet(() => listOpenPaymentFlags(A))).filter((f) => f.kind === CREDIT_WITHDRAWN_KIND);
      const said = open.length === 1 ? paymentFlagLine(open[0]) : null;
      check(
        `${tag}: the coach gets one line, on the cohort's page, that names the child and gives both choices`,
        goneLines().length === 1 && open.length === 1 && open[0].player_name === "Ana Reyes" && open[0].email === HOLDER.email && open[0].ref === creditWithdrawnRef("c1", String(rowOf(A, "p1").id)) &&
          said !== null && said.title.startsWith("Ana Reyes:") &&
          said.body.includes("the assessment that $20 came from is now marked unpaid or refunded") &&
          said.body.includes("You can keep the agreement's amount, or ask the family for the $20.") &&
          said.body.endsWith("Nothing has been charged or refunded."),
        { open, said }
      );
      check(`${tag}: and no line says the $20 came off two agreements`, lineRows().length === 0);
      await unmark(A, "p1");
      check(`${tag}: the mark taken back closes the line, and the amount shown is still ${moneyCAD(OFF)}`, goneLines().length === 0 && goneRows().length === 1 && (await everyoneSees(A, "p1")) === both(OFF), goneRows());
      const again = await markPaid(A, "p1");
      check(`${tag}: marked again it is ${moneyCAD(OFF)} again, with the same one line open, and still nothing used`, again.result.ok && (again.stated === OFF || again.receipts === 0) && goneLines().length === 1 && goneRows().length === 1 && used().length === 0, { again, rows: goneRows() });
      const checked = await quiet(() => closePaymentFlag(A, String(goneLines()[0].id)));
      await unmark(A, "p1");
      await markPaid(A, "p1");
      check(`${tag}: checked by the coach, then the mark taken back and made again, the line is open again`, checked && goneLines().length === 1 && goneRows().length === 1, goneRows());
      // A new quote is as it was: the withdrawn $20 is never quoted anew.
      const anew = await send({ stage: "agreement", cohortId: B, enrollmentMeta: metaFor(0) });
      check(`${tag}: a new agreement states ${moneyCAD(PRICE)}: a withdrawn $20 is never quoted anew`, anew.json.dueCents === PRICE, anew);
    }
  }
  {
    // A withdrawn $20 never counts as a first use. Ana's two lapsed
    // sign-ups each took the one $20 off; it is withdrawn; both are paid.
    await twoLapsed();
    await withdrawals["marked unpaid by the coach"]();
    const one = await markPaid(A, "p1");
    const two = await markPaid(B, "p1");
    check(`two agreements with a withdrawn $20 off, both paid: each receipt states ${moneyCAD(OFF)}`, one.stated === OFF && two.stated === OFF, { one, two });
    check("…neither is a first use: no line says the $20 came off two agreements, nothing is marked used, and neither row names it", lineRows().length === 0 && used().length === 0 && !rowOf(A, "p1").credit_booking_id && !rowOf(B, "p1").credit_booking_id, { lines: lineRows(), used: used() });
    check("…and each seat has its own line for the withdrawn $20, on its own page", goneLines().length === 2 && (await quiet(() => listOpenPaymentFlags(A))).length === 1 && (await quiet(() => listOpenPaymentFlags(B))).length === 1, goneLines());

    // The assessment is paid for again before the second seat is marked
    // (fix round 132c). That seat uses the $20. The first seat's amount took
    // the same $20 off, so the $20 has come off two paid agreements: the
    // second seat has its line, and the first seat's line, which says the
    // assessment is unpaid or refunded, is closed. Before, the second seat
    // read as the $20's first use with no line, and the first seat's line
    // went on saying "unpaid or refunded".
    await twoLapsed();
    await withdrawals["marked unpaid by the coach"]();
    await markPaid(A, "p1");
    await quiet(() => setBookingPaid("c1", true));
    const later = await markPaid(B, "p1");
    check(`the assessment paid for again before the second mark: that seat states ${moneyCAD(OFF)} and uses the $20`, later.stated === OFF && used().join() === "c1" && rowOf(B, "p1").credit_booking_id === "c1" && !rowOf(A, "p1").credit_booking_id, { later, used: used() });
    const twice = await linesOn(B);
    check("…the first seat counts among that $20's paid seats: the second has its line, naming the first (it had none)", flags().length === 1 && twice.length === 1 && twice[0].title === "Ana Reyes: the $20 came off two agreements" && twice[0].body.includes("two of Ana Reyes's agreements: this spot and the one in Winter A.") && (await linesOn(A)).length === 0, { flags: flags(), twice });
    check("…and the first seat's line for a withdrawn $20 is closed: the assessment is no longer unpaid or refunded (it stayed open)", goneLines().length === 0 && goneRows().length === 1 && creditWithdrawnMark(goneRows()[0].detail as string | null) === "stands", goneRows());
    // Marked unpaid once more: both go back, at the next mark or mark taken
    // back of that $20.
    await withdrawals["marked unpaid by the coach"]();
    await unmark(B, "p1");
    check("the assessment marked unpaid once more: the first seat's line is open again, and no line says the $20 came off two agreements", goneLines().length === 1 && goneLines()[0].cohort_id === A && goneRows().length === 1 && !goneRows()[0].detail && flags().length === 0, { gone: goneRows(), flags: flags() });
    const back = await markPaid(B, "p1");
    check(`…the second seat marked again states ${moneyCAD(OFF)} and is that $20's only paid seat: still no line for it`, back.result.ok && (back.stated === OFF || back.receipts === 0) && flags().length === 0 && goneLines().length === 1 && used().join() === "c1", { back, flags: flags() });
    // …and paid for again: the same two lines change places again.
    await quiet(() => setBookingPaid("c1", true));
    await unmark(B, "p1");
    await markPaid(B, "p1");
    check("…paid for again, then that seat's mark taken back and made again: its line is open again, the same one, and the first seat's is closed", flags().length === 1 && lineRows().length === 1 && (await linesOn(B)).length === 1 && goneLines().length === 0 && goneRows().length === 1, { flags: flags(), gone: goneRows() });
    // The first seat's own mark taken back: it is no paid seat of the $20.
    await unmark(A, "p1");
    check("…the first seat's mark taken back: one paid seat is left, so no line is open, and its own line is set aside", flags().length === 0 && goneLines().length === 0 && creditWithdrawnMark(goneRows()[0].detail as string | null) === "setAside", { flags: flags(), gone: goneRows() });
    const firstAgain = await markPaid(A, "p1");
    const onA = await linesOn(A);
    check(`…marked again while the assessment stands, it states ${moneyCAD(OFF)}, names the $20 on its own row and is the later seat: one line, on its page`, firstAgain.result.ok && (firstAgain.stated === OFF || firstAgain.receipts === 0) && rowOf(A, "p1").credit_booking_id === "c1" && flags().length === 1 && onA.length === 1 && onA[0].body.includes("this spot and the one in Winter B.") && goneLines().length === 0 && used().join() === "c1", { firstAgain, flags: flags(), onA, gone: goneRows() });

    // Two seats paid on a withdrawn $20, then a third after the assessment
    // is paid for again: the first of the three is first, and each of the
    // other two has a line.
    await threeLapsed();
    await withdrawals["marked unpaid by the coach"]();
    await markPaid(A, "p1");
    await markPaid(B, "p1");
    await quiet(() => setBookingPaid("c1", true));
    const third = await markPaid(A, "p2");
    check(`two seats paid on a withdrawn $20, then a third once it stands again: ${moneyCAD(OFF)}, with one line for each of the two later seats and none for a withdrawn $20`, third.stated === OFF && used().join() === "c1" && flags().length === 2 && openNames() === [nameOf(B, "p1"), nameOf(A, "p2")].sort().join() && goneLines().length === 0 && goneRows().length === 2, { third, flags: flags().map((f) => f.ref), gone: goneRows() });
  }
  {
    // The line cannot be written: the mark and its amount are the same.
    household();
    await signUp(A, 0);
    await withdrawals["marked unpaid by the coach"]();
    setFlagsMigrated(false);
    const bare = await markPaid(A, "p1");
    setFlagsMigrated(true);
    check(`with no payment_flags table yet, a withdrawn $20's receipt still states ${moneyCAD(OFF)} and the mark goes through`, bare.result.ok && bare.stated === OFF && used().length === 0, bare);
  }

  // ─── 7 ─────────────────────────────────────────────────────────────────────
  console.log("7. What \"Mark paid\" writes in the Sheet's credit column");
  {
    // The enrollments tab as the site writes it: the status in column P, the
    // credit in column Q, the player's id in column U.
    const HEADER = ["timestamp", "cohort_id", "program", "location", "participant_name", "participant_dob", "is_minor", "contact_email", "contact_phone", "guardian_name", "guardian_email", "guardian_phone", "consent_signed_name", "consent_agreed_at", "waiver_version", "status", "assessment_credit", "account_email", "account_name", "participant_relationship", "participant_id"];
    const sheetRow = (cohortId: string, who: number) => ["2026-12-01T10:00:00.000Z", cohortId, "bootcamps", "", NAMES[who], "1990-05-01", "false", HOLDER.email, "416-555-0199", "", "", "", "Dana Reyes", "2026-12-01T10:00:00.000Z", "v1", "pending_etransfer", "", HOLDER.email, "Dana Reyes", who === 0 ? "self" : "child", PIDS[who]];
    const creditWrites = () => sheet.writes.filter((w) => /!Q\d+$/.test(w.range));

    // A seat with $20 off.
    household();
    await signUp(A, 0);
    setSheet([HEADER, sheetRow(A, 0)]);
    const off = await withSheet(() => markPaid(A, "p1"));
    check(`a seat with $20 off: the receipt states ${moneyCAD(OFF)}, and its Sheet row reads paid with "20.00" in the credit column`, off.result.ok && off.stated === OFF && cellOf("P", 2) === "paid" && cellOf("Q", 2) === "20.00" && creditWrites().length === 1, { off, row: sheet.rows[1], writes: sheet.writes });

    // A seat on a $20 that was withdrawn: the amount took $20 off all the
    // same, so the Sheet says so too (it wrote nothing: no $20 was used).
    household();
    await signUp(A, 0);
    await withdrawals["marked unpaid by the coach"]();
    setSheet([HEADER, sheetRow(A, 0)]);
    const gone = await withSheet(() => markPaid(A, "p1"));
    check(`a seat on a withdrawn $20: the receipt states ${moneyCAD(OFF)}, nothing is marked used, and its Sheet row reads paid with "20.00" in the credit column`, gone.result.ok && gone.stated === OFF && used().length === 0 && cellOf("P", 2) === "paid" && cellOf("Q", 2) === "20.00" && creditWrites().length === 1, { gone, row: sheet.rows[1], writes: sheet.writes });

    // A seat at the full price, beside a brother's or sister's with $20 off.
    household();
    await signUp(A, 0);
    await signUp(A, 1);
    setSheet([HEADER, sheetRow(A, 0), sheetRow(A, 1)]);
    const full = await withSheet(() => markPaid(A, "p2"));
    check(`a seat at the full price: the receipt states ${moneyCAD(PRICE)}, its Sheet row reads paid, and nothing is written in the credit column`, full.result.ok && full.stated === PRICE && cellOf("P", 3) === "paid" && cellOf("Q", 3) === "" && creditWrites().length === 0, { full, row: sheet.rows[2], writes: sheet.writes });
    check("…and the other child's row is not touched", cellOf("P", 2) === "pending_etransfer" && cellOf("Q", 2) === "", sheet.rows[1]);
    const sister = await withSheet(() => markPaid(A, "p1"));
    check(`…whose own mark then writes "20.00" on her row only`, sister.stated === OFF && cellOf("P", 2) === "paid" && cellOf("Q", 2) === "20.00" && cellOf("Q", 3) === "" && creditWrites().length === 1, { sister, rows: sheet.rows });
    // With the Sheet switched off, as in every other check here, nothing is written.
    household();
    await signUp(A, 0);
    setSheet([HEADER, sheetRow(A, 0)]);
    await markPaid(A, "p1");
    check("with no Sheet set up, the mark goes through and nothing is written", rowOf(A, "p1").status === "paid" && sheet.writes.length === 0 && cellOf("P", 2) === "pending_etransfer", sheet.writes);
  }

  // ─── 8 ─────────────────────────────────────────────────────────────────────
  console.log("8. A seat just marked whose $20 could not be recorded as used");
  {
    // Ana's two lapsed sign-ups each took the one $20 off. The first is
    // paid. As the second is marked, the write that records its $20 as used
    // fails: its row then names no $20 (the coach is told, and "Record the
    // $20" names it). It still took that $20 off, so it is a paid seat of
    // it, and the coach has the line.
    await twoLapsed();
    await markPaid(A, "p1");
    setWriteFailure((table, op) => (table === "assessment_bookings" && op === "update" ? { code: "57014", message: "canceling statement due to statement timeout" } : null));
    const second = await markPaid(B, "p1");
    setWriteFailure(null);
    check(`the $20's "used" write fails on the second seat's mark: the mark goes through at ${moneyCAD(OFF)}, the coach is told, and the row names no $20`, second.result.ok && second.result.creditNotRecorded === true && second.stated === OFF && rowOf(B, "p1").status === "paid" && !rowOf(B, "p1").credit_booking_id, { second, row: rowOf(B, "p1") });
    const lines = await linesOn(B);
    check("…and it still counts as a paid seat of that $20: the coach has its line, naming the seat paid first", flags().length === 1 && lines.length === 1 && lines[0].body.includes("two of Ana Reyes's agreements: this spot and the one in Winter A.") && flags()[0].ref === nameOf(B, "p1"), { flags: flags(), lines });
  }

  {
    // The same, with that seat's mark taken back in the same moment (from
    // another tab), right as the "used" write fails: the seat is not paid,
    // so it is no paid seat of the $20 and gets no line.
    await twoLapsed();
    await markPaid(A, "p1");
    setWriteFailure((table, op) => (table === "assessment_bookings" && op === "update" ? { code: "57014", message: "canceling statement due to statement timeout" } : null));
    let takenBack: { ok: boolean } | null = null;
    setAfterQuery(async (table, op) => {
      if (takenBack || table !== "assessment_bookings" || op !== "update") return;
      takenBack = { ok: false };
      takenBack = await adminMarkInviteUnpaid(B, String(rowOf(B, "p1").id));
    });
    await markPaid(B, "p1");
    setAfterQuery(null);
    setWriteFailure(null);
    check("…its mark taken back in the same moment: the seat is not paid, and no line is open for it (the mark counted it all the same)", (takenBack as { ok: boolean } | null)?.ok === true && rowOf(B, "p1").status !== "paid" && flags().length === 0, { takenBack, row: rowOf(B, "p1"), flags: flags() });
  }

  // ─── 9 ─────────────────────────────────────────────────────────────────────
  console.log("9. A line is written only while it is still as it was read");
  {
    await twoLapsed();
    await markPaid(A, "p1");
    await markPaid(B, "p1");
    const line = () => lineRows()[0];
    const read = { id: String(line().id), detail: (line().detail as string | null) ?? null };
    // Another press sets the line aside in between (its seat's mark was
    // taken back). A write that was worked out from the line as it read
    // before must not land: it would wipe the set-aside mark, and the line
    // would read as one the coach had checked, closed for good.
    await unmark(B, "p1");
    const aside = (line().detail as string | null) ?? null;
    check("a line set aside in between", lineRows().length === 1 && creditLineSetAside(aside) && Boolean(line().resolved_at), line());
    await quiet(() => patchPaymentFlag(read.id, { detail: read.detail }, { open: true, detail: read.detail }));
    check("…is not written over by a press that read it open: it keeps its set-aside mark (it lost it)", line().detail === aside && Boolean(line().resolved_at), line());
    await quiet(() => patchPaymentFlag(read.id, { open: true, detail: read.detail }, { detail: read.detail }));
    check("…nor opened by one that read other words on it", line().detail === aside && Boolean(line().resolved_at), line());
    await quiet(() => patchPaymentFlag(read.id, { open: true, detail: read.detail }, { detail: aside }));
    check("…and a write from the line as it is now lands", line().detail === read.detail && !line().resolved_at, line());
    await quiet(() => patchPaymentFlag(read.id, { detail: aside }, { open: false, detail: read.detail }));
    check("…one that expects it closed leaves an open line alone", line().detail === read.detail && !line().resolved_at, line());
  }

  // ─── wiring ────────────────────────────────────────────────────────────────
  check("npm test runs this file", npmTestRuns("src/scripts/test-receipt-own-agreement.ts"));

  if (failed > 0) {
    console.error(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll receipt and agreement checks passed.");
}

main().catch((err) => {
  Object.assign(console, loud);
  console.error(err);
  process.exit(1);
});
