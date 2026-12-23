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
//   1  both receipts state their own agreement's amount, the $20 is used
//      once and reserved for nobody, and the coach gets one "Needs a look"
//      line saying it was quoted on two agreements
//   2  no amount changes anywhere else: siblings, a first payment made in
//      time, a sign-up in progress, and the family's own pages
//   3  the rule on its own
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
import { agreementQuotedAgain, type CreditHold, type CreditRow, type PaidCreditRow } from "../lib/agreementCredit";
import { CREDIT_QUOTED_TWICE_KIND, PAYMENT_FLAGS_HEADING, paymentFlagLine, type PaymentFlag } from "../lib/paymentFlags";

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
  const { adminMarkInvitePaid, adminMarkInviteUnpaid, inviteAmountDueCents, inviteAmountDue } = actions;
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
        `${tag}: the line says the $20 was quoted on two agreements, names ${label(early)} and leaves the decision to the coach`,
        line !== null &&
          line.title === "Ana Reyes: the $20 was quoted on two agreements" &&
          line.body.includes(`this spot and the one in ${label(early)}`) &&
          line.body.includes("Decide whether to settle the extra $20 with the family.") &&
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
  console.log("2. No amount changes anywhere else");
  {
    // Two children, one cohort, one $20 (test-agreement-leftovers.ts, 12):
    // the later of two late payments stays at the price, with no line.
    household();
    await signUp(A, 0);
    lapse(A, "p1");
    await signUp(A, 1);
    lapse(A, "p2");
    const ben = await markPaid(A, "p2");
    const ana = await markPaid(A, "p1");
    check(`a brother or sister is another child: Ben ${moneyCAD(OFF)}, then Ana ${moneyCAD(PRICE)}, and no line`, ben.stated === OFF && ana.stated === PRICE && flags().length === 0 && used().join() === "c1", { ben, ana, flags: flags() });
    // The same, across two cohorts.
    household();
    await signUp(A, 0);
    lapse(A, "p1");
    await signUp(B, 1);
    lapse(B, "p2");
    const benB = await markPaid(B, "p2");
    check(`…across two cohorts too: Ana is shown ${moneyCAD(PRICE)} on the coach's screen`, benB.stated === OFF && (await coachSees(A, "p1")) === PRICE, { benB, ana: await coachSees(A, "p1") });
    const anaA = await markPaid(A, "p1");
    check(`…and her receipt states ${moneyCAD(PRICE)}, with no line`, anaA.stated === PRICE && flags().length === 0, { anaA, flags: flags() });
  }
  {
    // The second sign-up is paid in time: it took the $20 while pending, and
    // the lapsed one's late transfer is the full price, as before.
    household();
    await signUp(A, 0);
    lapse(A, "p1");
    await signUp(B, 0);
    check(`while the second sign-up is still pending, the lapsed one is shown ${moneyCAD(PRICE)}`, (await coachSees(B, "p1")) === OFF && (await coachSees(A, "p1")) === PRICE, { a: await coachSees(A, "p1"), b: await coachSees(B, "p1") });
    const inTime = await markPaid(B, "p1");
    const late = await markPaid(A, "p1");
    check(`a second sign-up paid in time keeps the $20, and the lapsed one's late receipt states ${moneyCAD(PRICE)}, with no line`, inTime.stated === OFF && late.stated === PRICE && flags().length === 0 && used().join() === "c1", { inTime, late, flags: flags() });
  }
  {
    // Before either is paid, both read their agreement's amount (backlog
    // #129), on the coach's screen and the family's pages alike.
    await twoLapsed();
    check(`before either is paid, both are shown ${moneyCAD(OFF)}, to the coach and to the family`, (await coachSees(A, "p1")) === OFF && (await coachSees(B, "p1")) === OFF && (await familySees(A, "p1")) === OFF && (await familySees(B, "p1")) === OFF);
    await markPaid(A, "p1");
    // The family's pages and a sign-up in progress are as they were: the
    // one $20 is used, so nothing new is quoted from it and none is reserved.
    check(`after the first is paid, the family's pages read as before (${moneyCAD(PRICE)}) for the other`, (await familySees(B, "p1")) === PRICE, await familySees(B, "p1"));
    const holdsBefore = rowsOf("seat_holds").length;
    const anew = await send({ stage: "agreement", cohortId: B, enrollmentMeta: metaFor(0) });
    check(`a new agreement for it states ${moneyCAD(PRICE)}: the used $20 is never quoted anew`, anew.json.dueCents === PRICE, anew);
    check("…and no hold reserves the $20", reserving().length === 0, { reserving: reserving(), holdsBefore, holdsAfter: rowsOf("seat_holds").length });
    check("…and no line was written by looking", flags().length === 0, flags());
  }

  // ─── 3 ─────────────────────────────────────────────────────────────────────
  console.log("3. The rule on its own");
  {
    const now = new Date();
    const hourAgo = new Date(now.getTime() - 3600_000).toISOString();
    const target: CreditRow = { id: "b", participantId: "p1", status: "expired", invitedAt: "2026-12-01T10:02:00.000Z", expiresAt: hourAgo, recorded: true };
    const paid: PaidCreditRow = { id: "a", participantId: "p1", paidAt: now.toISOString(), expiresAt: hourAgo, creditBookingId: "c1" };
    const hold = (id: string, inviteId: string, over: Partial<CreditHold> = {}): CreditHold => ({ id, invite_id: inviteId, status: "held", expires_at: hourAgo, paid_at: null, credit_booking_id: "c1", ...over });
    const holds = [hold("h1", "a", { status: "paid", paid_at: now.toISOString() }), hold("h2", "b")];
    const ask = (over: { target?: Partial<CreditRow>; paid?: Partial<PaidCreditRow>[]; holds?: CreditHold[] } = {}) =>
      agreementQuotedAgain({ target: { ...target, ...over.target }, paid: (over.paid ?? [{}]).map((p) => ({ ...paid, ...p })), holds: over.holds ?? holds, now });
    check("two lapsed sign-ups of one child, the first paid late with the $20 both agreements name: the second has its agreement's $20", JSON.stringify(ask()) === JSON.stringify({ bookingId: "c1", firstInviteId: "a" }), ask());
    check("…read from the paid hold too, on a row that names no $20 (before migration 0018)", ask({ paid: [{ creditBookingId: null }] })?.bookingId === "c1");
    check("another child's payment is never it", ask({ paid: [{ participantId: "p2" }] }) === null);
    check("a row with no player on file is never it", ask({ target: { participantId: null }, paid: [{ participantId: null }] }) === null);
    check("a first payment made in time is never it", ask({ paid: [{ paidAt: new Date(now.getTime() - 2 * 3600_000).toISOString() }] }) === null);
    check("a first payment with no paid time on record is never it", ask({ paid: [{ paidAt: null }] }) === null);
    check("a sign-up still pending is never it", ask({ target: { status: "invited", expiresAt: new Date(now.getTime() + 3600_000).toISOString() } }) === null);
    check("an invitation with no sign-up recorded is never it", ask({ target: { recorded: false } }) === null);
    check("an agreement at the full price is never it", ask({ holds: [holds[0], hold("h2", "b", { credit_booking_id: null })] }) === null);
    check("a first payment that used another $20 is never it", ask({ paid: [{ creditBookingId: "c2" }] }) === null);
    check("a first payment whose own agreement did not name that $20 is never it", ask({ holds: [hold("h1", "a", { status: "paid", paid_at: now.toISOString(), credit_booking_id: null }), holds[1]] }) === null);
    check("with no paid seat there is nothing to read", ask({ paid: [] }) === null);
    // The words.
    const flag = (detail: string | null): Pick<PaymentFlag, "kind" | "player_name" | "email" | "detail"> => ({ kind: CREDIT_QUOTED_TWICE_KIND, player_name: null, email: "p@example.com", detail });
    const bare = paymentFlagLine(flag(null));
    check("the line with no other cohort on record still says what happened and whose step it is", bare.title === "p@example.com: the $20 was quoted on two agreements" && bare.body.includes("this spot and another of this player's") && !/undefined|null|cohort:/.test(bare.body), bare);
    check("the line carries no exclamation mark and no dash", ![bare, paymentFlagLine(flag("cohort:Winter A"))].some((l) => /[!—–]/.test(`${l.title} ${l.body}`)));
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
