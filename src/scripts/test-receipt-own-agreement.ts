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
// each time it is honoured again.
//
//   1  one child, two lapsed sign-ups: both receipts state their own
//      agreement's amount, the $20 is used once and reserved for nobody, and
//      the coach gets one line
//   2  every other way one $20 ends up on two agreements: a brother or
//      sister, a sign-up still pending, a first payment made in time, a hold
//      that was renewed, a mark taken back, two marks in the same moment
//   3  what does not change: an agreement at the full price, and a new quote
//   4  the rule and the words on their own
//
// The e-transfer route and the coach's actions are run whole against the
// stand-in database, as in test-agreement-leftovers.ts. Nothing leaves this
// process; sample people only (example.com).

import "./stub-server-only";
import { rowsOf, setFlagsMigrated, setReadFailure, setTables, setWriteFailure } from "./stub-seat-db";
import { NextRequest, mail, runAfter, setSignedIn, type SentMail } from "./stub-route-run";
import { npmTestRuns } from "./run-tests.mjs";
import { FILL_TIME_FIELD } from "../lib/botCheck";
import { moneyCAD } from "../lib/emailBodies";
import { agreementBooking, honouredBefore, type CreditHold, type PaidCreditRow } from "../lib/agreementCredit";
import {
  CREDIT_QUOTED_TWICE_KIND,
  PAYMENT_FLAGS_HEADING,
  creditQuotedTwiceDetail,
  creditQuotedTwiceRef,
  paymentFlagLine,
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
  const { listOpenPaymentFlags } = await import("../lib/paymentFlagsDb");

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
  /** Mark a child's transfer received; answers the amount on the receipt. */
  const markPaid = async (cohortId: string, pid: string) => {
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
  const flags = () => rowsOf("payment_flags").filter((f) => f.kind === CREDIT_QUOTED_TWICE_KIND);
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
      check(`${tag}: marked unpaid and paid again, it is ${moneyCAD(OFF)} again, with still one line and one $20 used`, again.result.ok && (again.stated === OFF || again.receipts === 0) && flags().length === 1 && used().join() === "c1" && reserving().length === 0, { again, flags: flags().length });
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
    // The first seat's mark taken back and made again, with both paid: the
    // same line, never a second one.
    await quiet(() => adminMarkInviteUnpaid(B, String(rowOf(B, "p1").id)));
    await markPaid(B, "p1");
    check("…and whichever mark is taken back and made again after that, it is still one line", flags().length === 1 && used().join() === "c1", flags());
  }
  {
    // Both marked in the same moment: each reads the records before the
    // other has written. Before: both receipts at $20 off, and no line.
    await twoLapsed();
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
    const ask = (rows: PaidCreditRow[]) => honouredBefore({ inviteId: "b", bookingId: "c1", paid: rows });
    check("another paid seat whose own row names the $20: it came off before", JSON.stringify(ask([paid("a"), paid("b", { paidAt: now.toISOString() })])) === JSON.stringify({ count: 1, firstInviteId: "a" }), ask([paid("a"), paid("b")]));
    check("a paid seat whose row names no $20 is never a first use, whatever its hold kept (it was read from the hold)", ask([paid("a", { creditBookingId: null })]) === null);
    check("a paid seat that used another $20 is never it", ask([paid("a", { creditBookingId: "c2" })]) === null);
    check("the seat's own row is never another seat", ask([paid("b")]) === null && ask([]) === null);
    check("with two others, both are counted and the one paid first is named", JSON.stringify(ask([paid("z", { paidAt: now.toISOString() }), paid("a")])) === JSON.stringify({ count: 2, firstInviteId: "a" }));
    check("no $20, nothing to count", honouredBefore({ inviteId: "b", bookingId: " ", paid: [paid("a", { creditBookingId: " " })] }) === null);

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
    check("the line's once-only name is the $20 and how many paid seats had it off before", creditQuotedTwiceRef("c1", 1) === "c1|1" && creditQuotedTwiceRef("c1", 2) === "c1|2");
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
