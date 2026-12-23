// Run: npx tsx src/scripts/test-agreement-leftovers.ts   (also part of `npm test`)
//
// Backlog #127: each child's $20 and amount stay as their written agreement
// says, whatever order siblings sign up, pay, lapse or are released in, and
// the limits around the agreement answer with the right step. One section
// per point, each with the checks that fail without its fix:
//
//   1  a $20 that turns up after a sign-up moves no child below their agreement
//   2  a released hold's time ends at the release
//   3  a seat marked paid, unpaid and paid again uses one $20
//   4  a hold past its time, with the sign-up still pending, keeps its $20
//   5  a read that fails never lowers an amount
//   6  a new sibling listed before a pending player gets the right amounts
//   7  a family past the day's agreements still sees the one they accepted
//   8  the step's title once nothing is left to pay
//   9  the account email names the players who were just added
//
// The e-transfer route and the coach's actions are run whole against the
// stand-in database (as in test-agreement-amounts.ts, whose wide seeded run
// holds the same rules over thousands of orders). Nothing leaves this
// process; sample people only (example.com).

import "./stub-server-only";
import { createServiceClient, rowsOf, setAfterQuery, setAuthUsers, setReadFailure, setTables, setWriteFailure } from "./stub-seat-db";
import { NextRequest, mail, runAfter, setSignedIn, type SentMail } from "./stub-route-run";
import { readFileSync } from "node:fs";
import { npmTestRuns } from "./run-tests.mjs";
import { FILL_TIME_FIELD } from "../lib/botCheck";
import { moneyCAD } from "../lib/emailBodies";
import { LIMITS, SUBMISSION_LIMIT_ERROR, limitKeyHash } from "../lib/submissionLimits";
import { CreditRecordsUnavailable, creditForInvite, type CreditHold, type CreditRow } from "../lib/agreementCredit";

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
const SECRET = String(process.env.SUPABASE_SERVICE_ROLE_KEY);
const NAMES = ["Ana Reyes", "Ben Reyes", "Cy Reyes"];
const PIDS = ["p1", "p2", "p3"];
const past = () => new Date(Date.now() - 60_000).toISOString();
const soon = () => new Date(Date.now() + 6 * 3600 * 1000).toISOString();
type Row = Record<string, unknown>;

const cohortRow = {
  id: "et",
  program_id: "bootcamps",
  label: "Winter A",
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
};

const isAgreement = (m: SentMail) => m.subject.startsWith("Your Tennis Bootcamp agreement");
const isInstructions = (m: SentMail) => /send your e-transfer/i.test(m.subject);

async function main() {
  const { POST } = await import("../app/api/enroll/etransfer/route");
  const actions = await import("../lib/cohortActions");
  const { adminMarkInvitePaid, adminMarkInviteUnpaid, adminReleaseHold, inviteAmountDueCents, MARK_PAID_RECORDS_ERROR } = actions;
  const { getCohortById } = await import("../lib/cohortsDb");
  const { countLiveSeatHolds, releaseSeatHolds, giveBackSeatHolds } = await import("../lib/seatHoldsDb");
  const { RECORDS_UNAVAILABLE_ERROR } = await import("../lib/enrollGate");

  let address = 0;
  let stamp = 0;
  const seen = new Set<string>();
  const send = async (body: Row, from?: string) => {
    const res = await quiet(() =>
      POST(
        new NextRequest("http://localhost/api/enroll/etransfer", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": from ?? `198.51.100.${address}` },
          body: JSON.stringify({ ...body, [FILL_TIME_FIELD]: 60000 }),
        })
      )
    );
    const json = (await res.json().catch(() => ({}))) as Row;
    await quiet(() => runAfter());
    return { status: res.status, json };
  };
  /** One family, signed in, with these $20s (each names a player or nobody). */
  const household = (credits: (string | null)[]) => {
    seen.clear();
    stamp = 0;
    setReadFailure(null);
    setWriteFailure(null);
    setSignedIn(HOLDER);
    setTables({
      cohorts: [{ ...cohortRow }],
      cohort_invites: [],
      enrollments: [],
      participants: PIDS.map((id, i) => ({ id, account_id: HOLDER.id, full_name: NAMES[i], relationship: i === 0 ? "self" : "child", is_minor: false, age_band: "adult", created_at: `2026-10-0${i + 1}T00:00:00.000Z` })),
      assessment_bookings: credits.map((names, k) => ({ id: `c${k + 1}`, user_id: HOLDER.id, participant_id: names, email: HOLDER.email, name: "Dana Reyes", status: "completed", paid: true, credit_status: "unused", created_at: `2026-11-1${k}T00:00:00.000Z` })),
      cohort_sessions: [],
      seat_holds: [],
      payment_flags: [],
      submission_limits: [],
    });
    mail.sent = [];
  };
  const metaFor = (who: number[], email = HOLDER.email) => ({
    contactEmail: email,
    contactPhone: "416-555-0199",
    accountName: "Dana Reyes",
    participantName: NAMES[who[0]],
    participantDob: "1990-05-01",
    consentSignedName: "Dana Reyes",
    consentAgreed: true,
    participants: who.map((i) => ({ name: NAMES[i], dob: "1990-05-01", participantId: PIDS[i] })),
  });
  /** The agreement step, then "I've sent it", for these players in this order. */
  const signUp = async (who: number[]) => {
    address = (address % 250) + 1;
    const meta = metaFor(who);
    const step = await send({ stage: "agreement", cohortId: "et", enrollmentMeta: meta });
    const sent = await send({ cohortId: "et", enrollmentMeta: meta });
    stamp++;
    rowsOf("cohort_invites").filter((i) => !seen.has(String(i.id))).forEach((row, k) => {
      seen.add(String(row.id));
      row.invited_at = new Date(Date.parse("2026-12-01T10:00:00.000Z") + stamp * 60000 + k * 1000).toISOString();
    });
    return { step, sent };
  };
  const rowOf = (pid: string) => rowsOf("cohort_invites").find((i) => i.participant_id === pid) as Row;
  const holdsOf = (pid: string) => rowsOf("seat_holds").filter((h) => h.invite_id === rowOf(pid).id);
  const cohort = async () => (await getCohortById("et")) as NonNullable<Awaited<ReturnType<typeof getCohortById>>>;
  /** What the coach's screen (and the dashboard) shows for a child's row. */
  const shown = async (pid: string) => (rowOf(pid) ? quiet(async () => inviteAmountDueCents(rowOf(pid) as Parameters<typeof inviteAmountDueCents>[0], await cohort())) : null);
  /** Mark a child's transfer received; answers the amount on the receipt. */
  const markPaid = async (pid: string) => {
    mail.sent = [];
    const result = await quiet(() => adminMarkInvitePaid("et", String(rowOf(pid).id)));
    await quiet(() => runAfter());
    const receipts = mail.sent.filter((m) => !isAgreement(m) && !isInstructions(m));
    const stated = receipts.some((m) => m.text.includes(moneyCAD(OFF))) ? OFF : receipts.some((m) => m.text.includes(moneyCAD(PRICE))) ? PRICE : null;
    return { result, stated };
  };
  const used = () => rowsOf("assessment_bookings").filter((b) => b.credit_status !== "unused").map((b) => String(b.id));
  const lapse = (pid: string, both: boolean) => {
    for (const hold of holdsOf(pid).filter((h) => h.status === "held")) hold.expires_at = past();
    if (both) rowOf(pid).expires_at = past();
  };

  // ─── 1 ─────────────────────────────────────────────────────────────────────
  console.log("1. A $20 that turns up after a sign-up moves no child below their agreement");
  {
    // Ana signs up with the family's one $20, Ben at the full price. The
    // coach releases Ana's spot: her $20 is free again.
    household([null]);
    const ana = await signUp([0]);
    const ben = await signUp([1]);
    check(`Ana's agreement takes the $20 off and Ben's states ${moneyCAD(PRICE)}`, ana.step.json.dueCents === OFF && ben.step.json.dueCents === PRICE, { ana: ana.step.json.dueCents, ben: ben.step.json.dueCents });
    await quiet(() => adminReleaseHold("et", String(rowOf("p1").id)));
    check(`Ana's spot released, Ben is still shown ${moneyCAD(PRICE)}, the amount his agreement states (he was shown ${moneyCAD(OFF)})`, (await shown("p2")) === PRICE, await shown("p2"));
    const paid = await markPaid("p2");
    check(`…and his receipt states ${moneyCAD(PRICE)}, with no $20 marked used`, paid.result.ok && paid.stated === PRICE && used().length === 0, { paid, used: used() });

    // The same when Ana's sign-up lapses on its own.
    household([null]);
    await signUp([0]);
    await signUp([1]);
    lapse("p1", true);
    check(`Ana's sign-up lapsed, Ben is still shown ${moneyCAD(PRICE)}`, (await shown("p2")) === PRICE, await shown("p2"));

    // A $20 that was not there at the sign-up (its payment marked later).
    household([null]);
    rowsOf("assessment_bookings")[0].paid = false;
    const full = await signUp([0]);
    rowsOf("assessment_bookings")[0].paid = true;
    check(`a $20 paid for after the sign-up leaves the agreed ${moneyCAD(PRICE)} as it is`, full.step.json.dueCents === PRICE && (await shown("p1")) === PRICE, { agreed: full.step.json.dueCents, shown: await shown("p1") });

    // A lapsed child's late transfer and the $20 a live sibling is shown.
    // Ana's sign-up lapses; Ben then signs up and his agreement takes the
    // one $20 off. Ana's transfer arrives late and is marked first.
    household([null]);
    await signUp([0]);
    lapse("p1", true);
    const late = await signUp([1]);
    check(`after Ana's sign-up lapsed, Ben's agreement takes the $20 off`, late.step.json.dueCents === OFF, late.step.json.dueCents);
    // Fix round 132a: every sign-up is shown, and receipted, the amount its
    // own agreement states. Ana's read the price here, against an agreement
    // that said $20 off.
    check(`Ana's late transfer is shown at ${moneyCAD(OFF)}, as her agreement states (it read ${moneyCAD(PRICE)}), and Ben's at ${moneyCAD(OFF)}, as his does`, (await shown("p1")) === OFF && (await shown("p2")) === OFF, { ana: await shown("p1"), ben: await shown("p2") });
    const anaPaid = await markPaid("p1");
    check(`marked paid first, Ana's receipt states ${moneyCAD(OFF)} (it stated ${moneyCAD(PRICE)}), and the $20 is used`, anaPaid.stated === OFF && used().join() === "c1", { anaPaid, used: used() });
    check(`…and Ben is still shown ${moneyCAD(OFF)}, as his agreement says`, (await shown("p2")) === OFF, await shown("p2"));
    const benPaid = await markPaid("p2");
    check(`…and his receipt states it, with the one $20 marked used`, benPaid.stated === OFF && used().join() === "c1", { benPaid, used: used() });
    check("…and the coach is told, once, that the $20 came off two agreements", rowsOf("payment_flags").filter((f) => f.kind === "credit_quoted_twice").length === 1, rowsOf("payment_flags"));
  }

  // The rule on its own (src/lib/agreementCredit.ts), without a database.
  console.log("1b. The rule itself");
  {
    const now = new Date();
    const row = (id: string, pid: string, minute: number, more: Partial<CreditRow> = {}): CreditRow => ({ id, participantId: pid, status: "invited", invitedAt: new Date(Date.parse("2026-12-01T10:00:00.000Z") + minute * 60000).toISOString(), expiresAt: soon(), recorded: true, ...more });
    const hold = (id: string, inviteId: string, credit: string | null, more: Partial<CreditHold> = {}): CreditHold => ({ id, invite_id: inviteId, status: "held", expires_at: soon(), paid_at: null, credit_booking_id: credit, ...more } as CreditHold);
    const booking = (id: string, pid: string | null) => ({ id, user_id: "u1", participant_id: pid, email: HOLDER.email, name: "Dana Reyes", status: "completed", paid: true, credit_status: "unused", created_at: `2026-11-1${id.slice(1)}T00:00:00.000Z` });
    const ask = (target: CreditRow, others: CreditRow[], holds: CreditHold[], bookings: ReturnType<typeof booking>[]) =>
      creditForInvite({ target, others, holds, liveCreditHolds: holds.filter((h) => h.status === "held" && Date.parse(h.expires_at) > now.getTime() && h.credit_booking_id), bookings, accountId: "u1", claimed: [], now })?.bookingId ?? null;
    const ana = row("a", "p1", 1);
    const ben = row("b", "p2", 2);
    check("a recorded sign-up whose hold names no $20 was agreed at the full price, and takes none later", ask(ben, [ana], [hold("h1", "a", null), hold("h2", "b", null)], [booking("c1", null)]) === null);
    check("a recorded sign-up keeps the $20 its hold names", ask(ben, [ana], [hold("h1", "a", null), hold("h2", "b", "c1")], [booking("c1", null)]) === "c1");
    check("…also once the hold's time is over, while the sign-up still shows as pending", ask(ben, [ana], [hold("h1", "a", null, { status: "released" }), hold("h2", "b", "c1", { expires_at: past() })], [booking("c1", null)]) === "c1");
    check("…and nobody ahead of it takes that $20 meanwhile", ask(row("a", "p1", 1, { recorded: false }), [ben], [hold("h2", "b", "c1", { expires_at: past() })], [booking("c1", null)]) === null);
    const lapsed = row("b", "p2", 2, { status: "expired", expiresAt: past() });
    check("a lapsed sign-up gets its $20 back only while no pending child has it", ask(lapsed, [], [hold("h2", "b", "c1", { expires_at: past() })], [booking("c1", null)]) === "c1" && ask(lapsed, [row("c", "p3", 3)], [hold("h2", "b", "c1", { expires_at: past() }), hold("h3", "c", "c1")], [booking("c1", null)]) === null);
    check("a coach's invitation nobody recorded yet is weighed as it stands: the free $20 is its own", ask(row("a", "p1", 1, { recorded: false }), [], [], [booking("c1", null)]) === "c1");
    check("a $20 that no longer stands is nobody's", ask(ben, [], [hold("h2", "b", "c1")], []) === null);
    check("a hold this request has just taken says nothing yet about the agreement", creditForInvite({ target: ben, others: [], holds: [hold("h2", "b", null)], liveCreditHolds: [], bookings: [booking("c1", null)], accountId: "u1", claimed: [], now, pendingHoldId: "h2" })?.bookingId === "c1");
  }

  // ─── 2 ─────────────────────────────────────────────────────────────────────
  console.log("2. A released hold's time ends at the release");
  {
    const coachInvite = (id: string, pid: string) => ({ id, cohort_id: "et", email: HOLDER.email, name: NAMES[PIDS.indexOf(pid)], participant_id: pid, status: "invited", token: `t-${id}`, expires_at: soon(), invited_at: "2026-12-01T09:00:00.000Z", paid_at: null, payment_method: null });
    const heldFor = (invite: string, credit: string | null) => ({ id: "h-ana", cohort_id: "et", email: HOLDER.email, seat_key: "p:p1", kind: "etransfer", status: "held", expires_at: soon(), paid_at: null, credit_booking_id: credit, invite_id: invite, created_at: "2026-12-01T09:30:00.000Z" });
    const setUp = () => {
      household([null]);
      rowsOf("cohort_invites").push(coachInvite("i-ana", "p1"));
      seen.add("i-ana");
      rowsOf("seat_holds").push(heldFor("i-ana", "c1"));
    };

    setUp();
    await quiet(() => releaseSeatHolds(["h-ana"]));
    const released = rowsOf("seat_holds")[0];
    check("a payment that failed releases the hold, and its time ends then (it kept its old time)", released.status === "released" && Date.parse(String(released.expires_at)) <= Date.now(), released);

    setUp();
    await quiet(() => giveBackSeatHolds(["h-ana"], []));
    check("…and so does a request that failed and gave its new hold back", rowsOf("seat_holds")[0].status === "released" && Date.parse(String(rowsOf("seat_holds")[0].expires_at)) <= Date.now(), rowsOf("seat_holds")[0]);

    // The hold on Ana's coach invitation reserved the one $20 and was
    // released by a failed payment. Ben signs up and his agreement takes
    // that $20 off. The coach then marks Ana's invitation paid, inside the
    // hold's old window.
    setUp();
    await quiet(() => releaseSeatHolds(["h-ana"]));
    const ben = await signUp([1]);
    check("the released hold's $20 is free: Ben's agreement takes it off", ben.step.json.dueCents === OFF, ben.step.json.dueCents);
    const ana = await markPaid("p1");
    check(`Ana's invitation marked paid inside the hold's old window: ${moneyCAD(PRICE)}, and the $20 is not taken back`, ana.result.ok && ana.stated === PRICE && used().length === 0, { ana, used: used() });
    check(`…Ben is still shown ${moneyCAD(OFF)}`, (await shown("p2")) === OFF, await shown("p2"));
    // The seat count through it. Paid, the invitation's row carries the
    // seat and the hold is no live hold. The mark taken back, the hold may
    // not read "held" with a $20 another live hold has (one live hold per
    // $20), so it stays as it is: it is no seat beside the invitation's own
    // (a paid hold counts for a minute after its mark, and no longer), and
    // it reserves nothing.
    const { holdCounts } = await import("../lib/seatHolds");
    const later = new Date(Date.now() + 2 * 60_000);
    const anaHold = () => rowsOf("seat_holds").find((h) => h.id === "h-ana") as Row;
    check("marked paid, the hold reads paid and is not a live hold", anaHold().status === "paid" && (await quiet(() => countLiveSeatHolds("et"))) === 1, rowsOf("seat_holds"));
    const undone = await quiet(() => adminMarkInviteUnpaid("et", "i-ana"));
    check("the mark taken back, there is one live hold in the group (Ben's), as before the mark, and Ana's hold is no seat", undone.ok && (await quiet(() => countLiveSeatHolds("et"))) === 1 && !holdCounts(anaHold() as Parameters<typeof holdCounts>[0], later), { undone, hold: anaHold() });
    check(`…Ana's invitation is open again at ${moneyCAD(PRICE)}, and Ben keeps ${moneyCAD(OFF)}`, rowOf("p1").status === "invited" && (await shown("p1")) === PRICE && (await shown("p2")) === OFF, { ana: await shown("p1"), ben: await shown("p2") });

    // With no sibling in it: released, marked paid, the mark taken back.
    // The hold reads "held" again with its time over, so the invitation is
    // the seat and the hold is not a second one. Before, it came back with
    // hours left: one player, two held seats.
    setUp();
    await quiet(() => releaseSeatHolds(["h-ana"]));
    check("released: no live hold", (await quiet(() => countLiveSeatHolds("et"))) === 0);
    const alone = await markPaid("p1");
    check("marked paid: the row is paid, and no hold is live", alone.result.ok && rowOf("p1").status === "paid" && anaHold().status === "paid" && (await quiet(() => countLiveSeatHolds("et"))) === 0, { alone, hold: anaHold() });
    await quiet(() => adminMarkInviteUnpaid("et", "i-ana"));
    check("the mark taken back: the hold is held again with its time over, so it is no seat beside the invitation's", anaHold().status === "held" && Date.parse(String(anaHold().expires_at)) <= Date.now() && (await quiet(() => countLiveSeatHolds("et"))) === 0 && !holdCounts(anaHold() as Parameters<typeof holdCounts>[0], later) && rowOf("p1").status === "invited", anaHold());
    const src = readFileSync("src/lib/seatHoldsDb.ts", "utf8");
    check("the note on taking a paid mark back says a released hold comes back with its time over", /had its time\s+\* ended at the release, so it comes back already run out/.test(src.slice(src.indexOf("The coach took a paid mark back"), src.indexOf("export function reholdInvite"))));
  }

  // ─── 3 ─────────────────────────────────────────────────────────────────────
  console.log("3. A seat marked paid, unpaid and paid again uses one $20");
  {
    household([null, null]);
    await signUp([0]);
    const first = await markPaid("p1");
    check(`the first mark: ${moneyCAD(OFF)}, one $20 used`, first.stated === OFF && used().length === 1, { first, used: used() });
    const spent = used()[0];
    check("the seat's row keeps which $20 its payment used", rowOf("p1").credit_booking_id === spent, rowOf("p1"));
    await quiet(() => adminMarkInviteUnpaid("et", String(rowOf("p1").id)));
    check(`the mark taken back, the seat is shown ${moneyCAD(OFF)} still: its $20 is spent on it`, (await shown("p1")) === OFF && used().length === 1, { shown: await shown("p1"), used: used() });
    const second = await markPaid("p1");
    check(`marked paid again: ${moneyCAD(OFF)} on the receipt, and still one $20 used (it used a second)`, second.result.ok && second.stated === OFF && used().join() === spent, { second, used: used() });
    // The second $20 is still the family's: a sibling's agreement takes it off.
    const ben = await signUp([1]);
    check("…so the family's other $20 is there for a sibling", ben.step.json.dueCents === OFF, ben.step.json.dueCents);
    await quiet(() => adminMarkInviteUnpaid("et", String(rowOf("p1").id)));
    await markPaid("p1");
    await markPaid("p2");
    check("…and after another round, two seats have used two $20s", used().length === 2, used());

    // Before the column is there (migration 0018 not run): the write that
    // keeps the $20 on the row is refused, and marking paid goes on as it did.
    household([null, null]);
    await signUp([0]);
    setWriteFailure((table, op, payload) =>
      table === "cohort_invites" && op === "update" && payload && !Array.isArray(payload) && "credit_booking_id" in payload
        ? { code: "PGRST204", message: "Could not find the 'credit_booking_id' column of 'cohort_invites' in the schema cache" }
        : null
    );
    const before = await markPaid("p1");
    check("without the column, the mark is written and the receipt goes, at the agreed amount", before.result.ok && before.stated === OFF && rowOf("p1").status === "paid" && used().length === 1, { before, used: used() });
    await quiet(() => adminMarkInviteUnpaid("et", String(rowOf("p1").id)));
    const again = await markPaid("p1");
    check("…and a second mark still goes through, never below the agreement", again.result.ok && again.stated !== null && again.stated >= OFF, again);
    setWriteFailure(null);
  }

  // ─── 4 ─────────────────────────────────────────────────────────────────────
  console.log("4. A hold past its time, with the sign-up still pending, keeps its $20");
  {
    // The agreement names each child's own $20. Ana's is withdrawn. Nobody's
    // amount changes: Ben keeps his own $20, and Ana keeps the amount her
    // agreement states, with nothing marked used and a line for the coach
    // (fix round 132b: she read the price, and this check pinned it).
    household([null, null]);
    await signUp([0]);
    await signUp([1]);
    const anaCredit = String(holdsOf("p1")[0].credit_booking_id);
    const benCredit = String(holdsOf("p2")[0].credit_booking_id);
    Object.assign(rowsOf("assessment_bookings").find((b) => b.id === anaCredit) as Row, { paid: false });
    lapse("p2", false);
    check(`Ben's hold has run out and his row still shows as pending: he keeps ${moneyCAD(OFF)}, and Ana, whose $20 was withdrawn, is still shown ${moneyCAD(OFF)}, as her agreement states (Ana took Ben's)`, (await shown("p1")) === OFF && (await shown("p2")) === OFF, { ana: await shown("p1"), ben: await shown("p2") });
    const ben = await markPaid("p2");
    check("…his receipt states it, and the $20 marked used is the one his agreement named", ben.stated === OFF && used().join() === benCredit, { ben, used: used(), benCredit });
    const ana = await markPaid("p1");
    check(`…and Ana's states ${moneyCAD(OFF)} too, with no $20 marked used for it: Ben's is still the only one`, ana.stated === OFF && used().join() === benCredit && !rowOf("p1").credit_booking_id, { ana, used: used() });
    const told = rowsOf("payment_flags").filter((f) => !f.resolved_at && ["credit_withdrawn", "credit_quoted_twice"].includes(String(f.kind)));
    check("…and the coach has one line, for Ana's withdrawn $20, and none that says a $20 came off two agreements", told.length === 1 && told[0].kind === "credit_withdrawn" && told[0].player_name === "Ana Reyes" && told[0].ref === `${anaCredit}|${rowOf("p1").id}`, told);

    // Once the invitation itself has lapsed, the sign-up holds nothing.
    household([null, null]);
    await signUp([0]);
    await signUp([1]);
    Object.assign(rowsOf("assessment_bookings").find((b) => b.id === holdsOf("p1")[0].credit_booking_id) as Row, { paid: false });
    lapse("p2", true);
    // Fix round 132a: Ben's own agreement took his own $20 off, and it
    // still stands, so he is shown that amount (he read the price).
    check("with Ben's invitation lapsed too, Ana, who is still pending, is shown the $20 that is left, and Ben is still shown his agreement's amount", (await shown("p1")) === OFF && (await shown("p2")) === OFF, { ana: await shown("p1"), ben: await shown("p2") });
  }

  // ─── 5 ─────────────────────────────────────────────────────────────────────
  console.log("5. A read that fails never lowers an amount");
  {
    const down = (table: string) => setReadFailure((t) => (t === table ? { code: "57014", message: "canceling statement due to statement timeout" } : null));
    /** The coach's figure with a table unreadable: an amount, or no amount at all. */
    const shownOrNone = async (pid: string) => {
      try {
        return await shown(pid);
      } catch (err) {
        return err instanceof CreditRecordsUnavailable ? "none" : "threw";
      }
    };
    // Ben agreed at the full price; the family's one $20 is on Ana's hold.
    for (const table of ["seat_holds", "assessment_bookings", "cohort_invites"]) {
      household([null]);
      await signUp([0]);
      await signUp([1]);
      await quiet(() => adminReleaseHold("et", String(rowOf("p1").id)));
      down(table);
      const ben = await shownOrNone("p2");
      check(`${table} unreadable: the coach's screen shows Ben ${moneyCAD(PRICE)} or no amount, never ${moneyCAD(OFF)}`, ben === PRICE || ben === "none", ben);
      const before = JSON.stringify([rowsOf("cohort_invites"), rowsOf("assessment_bookings"), rowsOf("seat_holds")]);
      mail.sent = [];
      const marked = await quiet(() => adminMarkInvitePaid("et", String(rowOf("p2").id)));
      await quiet(() => runAfter());
      const wrote = JSON.stringify([rowsOf("cohort_invites"), rowsOf("assessment_bookings"), rowsOf("seat_holds")]) !== before;
      check(
        `…and marking him paid then either states ${moneyCAD(PRICE)} or is refused with nothing written and no receipt`,
        marked.ok ? !mail.sent.some((m) => m.text.includes(moneyCAD(OFF))) && used().length === 0 : !wrote && mail.sent.length === 0,
        { marked, wrote, mails: mail.sent.length }
      );
      if (table !== "cohort_invites") check("…the refusal says the records could not be read, and to try again", !marked.ok && marked.error === MARK_PAID_RECORDS_ERROR, marked);
      setReadFailure(null);
    }
    check("the coach's line names the step and the address to write to", /Try again, or email info@tennisbootcamp\.ca\.$/.test(MARK_PAID_RECORDS_ERROR) && !/!/.test(MARK_PAID_RECORDS_ERROR));

    // The family's own request: the agreement step answers with an error,
    // sends no agreement and states no amount.
    for (const table of ["seat_holds", "assessment_bookings"]) {
      household([null]);
      await signUp([0]);
      await quiet(() => adminReleaseHold("et", String(rowOf("p1").id)));
      down(table);
      mail.sent = [];
      address++;
      const step = await send({ stage: "agreement", cohortId: "et", enrollmentMeta: metaFor([1]) });
      setReadFailure(null);
      check(`${table} unreadable: the agreement step answers 503 with the "try again" line, and no agreement goes`, step.status === 503 && step.json.error === RECORDS_UNAVAILABLE_ERROR && step.json.dueCents === undefined && mail.sent.filter(isAgreement).length === 0, { step, mails: mail.sent.map((m) => m.subject) });
      const retry = await send({ stage: "agreement", cohortId: "et", enrollmentMeta: metaFor([1]) });
      check("…and the same request answers once the records can be read", retry.status === 200 && typeof retry.json.dueCents === "number", retry);
    }
    const lib = readFileSync("src/lib/seatHoldsDb.ts", "utf8") + readFileSync("src/lib/assessmentCredit.ts", "utf8") + readFileSync("src/lib/cohortActions.ts", "utf8");
    check("the two reads that fell back to the earlier result are gone", !/readInviteHoldCredit|creditsStillStanding/.test(lib));
  }

  // ─── 6 ─────────────────────────────────────────────────────────────────────
  console.log("6. A new sibling listed before a pending player gets the right amounts");
  {
    household([null]);
    const ana = await signUp([0]);
    check(`Ana signed up first, with the family's one $20 off`, ana.sent.status === 200 && ana.sent.json.dueCents === OFF, ana.sent);
    // The same family again, Cy first and Ana second, straight to the route.
    address++;
    mail.sent = [];
    const meta = metaFor([2, 0]);
    const step = await send({ stage: "agreement", cohortId: "et", enrollmentMeta: meta });
    check(`the agreement step answers with ${moneyCAD(PRICE + OFF)}: Cy at ${moneyCAD(PRICE)} and Ana at her ${moneyCAD(OFF)} (it answered 409, "amount changed", every time)`, step.status === 200 && step.json.dueCents === PRICE + OFF, step);
    const sent = await send({ cohortId: "et", enrollmentMeta: meta });
    check("…and \"I've sent it\" records it at the same total", sent.status === 200 && sent.json.dueCents === PRICE + OFF, sent);
    check(`…each row at its own amount: Cy ${moneyCAD(PRICE)}, Ana ${moneyCAD(OFF)}`, (await shown("p3")) === PRICE && (await shown("p1")) === OFF, { cy: await shown("p3"), ana: await shown("p1") });
    check("…and the one $20 is reserved once, on Ana's hold", rowsOf("seat_holds").filter((h) => h.status === "held" && h.credit_booking_id).map((h) => h.invite_id).join() === String(rowOf("p1").id), rowsOf("seat_holds"));
    // In the other order nothing changes.
    household([null]);
    await signUp([0]);
    const other = await signUp([0, 2]);
    check("listed after the pending player, the amounts are the same", other.step.status === 200 && other.step.json.dueCents === PRICE + OFF && other.sent.json.dueCents === PRICE + OFF, other);
  }

  {
    // A hold the family already has for Ana's seat (a payment they left
    // unfinished) reserved the one $20. It hides that $20 from nobody on
    // Ana's own line, and it is not Cy's to take because he is listed first.
    household([null]);
    rowsOf("seat_holds").push({ id: "h-open", cohort_id: "et", email: HOLDER.email, seat_key: "p:p1", kind: "card", status: "held", expires_at: soon(), paid_at: null, credit_booking_id: "c1", invite_id: null, created_at: "2026-12-01T09:30:00.000Z" });
    address++;
    const meta = metaFor([2, 0]);
    const step = await send({ stage: "agreement", cohortId: "et", enrollmentMeta: meta });
    const sent = await send({ cohortId: "et", enrollmentMeta: meta });
    check("with the $20 on a hold for Ana's own seat, Cy listed first: both calls answer at the same total", step.status === 200 && sent.status === 200 && step.json.dueCents === PRICE + OFF && sent.json.dueCents === PRICE + OFF, { step, sent });
    check(`…and the $20 off is Ana's: Cy ${moneyCAD(PRICE)}, Ana ${moneyCAD(OFF)}`, (await shown("p3")) === PRICE && (await shown("p1")) === OFF, { cy: await shown("p3"), ana: await shown("p1") });
  }

  // ─── 7 ─────────────────────────────────────────────────────────────────────
  console.log("7. Past the day's agreements, a family still sees the one they accepted");
  {
    const spend = (kind: "agreement-email" | "agreement-address", value: string, n: number) => {
      const key = limitKeyHash(SECRET, kind, value);
      for (let i = 0; i < n; i++) rowsOf("submission_limits").push({ id: `spent-${kind}-${i}`, key_hash: key, scope: "etransfer", created_at: new Date().toISOString() });
    };
    for (const [kind, n] of [["agreement-email", LIMITS.agreement.emailDay], ["agreement-address", LIMITS.agreement.addressDay]] as const) {
      household([null]);
      const meta = metaFor([0]);
      const first = await send({ stage: "agreement", cohortId: "et", enrollmentMeta: meta }, "203.0.113.7");
      check(`the agreement is accepted and the step shows the details (${kind})`, first.status === 200 && first.json.dueCents === OFF && mail.sent.filter(isAgreement).length === 1, first);
      spend(kind, kind === "agreement-email" ? HOLDER.email : "203.0.113.7", n);
      mail.sent = [];
      const rows = rowsOf("submission_limits").length;
      const reload = await send({ stage: "agreement", cohortId: "et", enrollmentMeta: meta }, "203.0.113.7");
      check(`with the day's ${n} spent, reloading it answers with the same details (it answered 429)`, reload.status === 200 && reload.json.agreement === "already" && JSON.stringify({ ...reload.json, agreement: "" }) === JSON.stringify({ ...first.json, agreement: "" }), { reload, first });
      check("…sends nothing and counts nothing", mail.sent.length === 0 && rowsOf("submission_limits").length === rows, { mails: mail.sent.length, rows: rowsOf("submission_limits").length - rows });
      // A sign-up that would need a new agreement is still refused.
      const holds = JSON.stringify(rowsOf("seat_holds"));
      const invites = rowsOf("cohort_invites").length;
      const other = await send({ stage: "agreement", cohortId: "et", enrollmentMeta: metaFor([0, 1]) }, "203.0.113.7");
      check("a sign-up that needs a new agreement is still refused with the limit's own line, and no agreement goes", other.status === 429 && other.json.error === SUBMISSION_LIMIT_ERROR && mail.sent.length === 0, { other, mails: mail.sent.map((m) => m.subject) });
      check("…it leaves no new row, and the holds as they stood", rowsOf("cohort_invites").length === invites && JSON.stringify(rowsOf("seat_holds").filter((h) => h.status === "held")) === JSON.stringify((JSON.parse(holds) as Row[]).filter((h) => h.status === "held")), { invites: rowsOf("cohort_invites").length - invites, holds: rowsOf("seat_holds") });
      const pay = await send({ cohortId: "et", enrollmentMeta: meta }, "203.0.113.7");
      check("…and the family can still press \"I've sent it\" for the agreement they accepted", pay.status === 200 && pay.json.dueCents === OFF, pay);
    }
    check("the numbers: 8 a day by email, 19 by address", LIMITS.agreement.emailDay === 8 && LIMITS.agreement.addressDay === 19, LIMITS.agreement);
  }

  // ─── 8 ─────────────────────────────────────────────────────────────────────
  console.log("8. The step's title once nothing is left to pay");
  {
    const { ETRANSFER_ALL_PAID_STEP_TITLE, ETRANSFER_ALL_PAID_LINE } = await import("../lib/paymentConfirmation");
    const W = readFileSync("src/app/enroll/[cohortId]/EnrollWizard.tsx", "utf8");
    check("the title is \"Your enrollment is paid\"", ETRANSFER_ALL_PAID_STEP_TITLE === "Your enrollment is paid");
    check("the step shows it in place of \"Send your e-transfer\" while nothing is due", W.includes("{nothingDue ? ETRANSFER_ALL_PAID_STEP_TITLE : STEP_TITLES[step]}") && !/\n\s*\{STEP_TITLES\[step\]\}/.test(W));
    check("…above the line it always had", W.includes("{ETRANSFER_ALL_PAID_LINE}") && ETRANSFER_ALL_PAID_LINE.endsWith("so there is nothing to send."));
    check("no exclamation mark, no full stop, sentence case", !/[!.]/.test(ETRANSFER_ALL_PAID_STEP_TITLE) && /^[A-Z][a-z ]+$/.test(ETRANSFER_ALL_PAID_STEP_TITLE));
  }

  // ─── 9 ─────────────────────────────────────────────────────────────────────
  console.log("9. The account email names the players who were just added");
  {
    const accountMail = () => mail.sent.filter((m) => !isAgreement(m) && !isInstructions(m) && m.to.includes(HOLDER.email) && /on your account|set up|account/i.test(m.subject));
    household([null]);
    setAuthUsers([{ id: HOLDER.id, email: HOLDER.email, email_confirmed_at: "2026-10-01T00:00:00.000Z", last_sign_in_at: "2026-11-01T00:00:00.000Z" }] as Parameters<typeof setAuthUsers>[0]);
    rowsOf("participants"); // the family's players are on the account already
    mail.sent = [];
    await signUp([0]);
    const first = accountMail();
    check("the first press tells the family about Ana's spot", first.length === 1 && first[0].subject.includes("Ana") && !first[0].text.includes("Ben"), first.map((m) => m.subject));
    mail.sent = [];
    await signUp([0, 1]);
    const second = accountMail();
    check("a later press that adds Ben sends one account email, about Ben (it named Ana again)", second.length === 1 && /Ben/.test(second[0].subject) && !/Ana/.test(second[0].subject) && !/\bAna\b/.test(second[0].text), second.map((m) => [m.subject, m.text.slice(0, 200)]));
    mail.sent = [];
    await signUp([0, 1]);
    check("the same press again, with nobody new, sends no account email", accountMail().length === 0, accountMail().map((m) => m.subject));
    mail.sent = [];
    await signUp([2, 0, 1]);
    const third = accountMail();
    check("Cy added, listed first or not: the email is about Cy", third.length === 1 && /Cy/.test(third[0].subject) && !/Ana|Ben/.test(third[0].subject), third.map((m) => m.subject));
    setAuthUsers([]);
  }

  // ─── 10 ────────────────────────────────────────────────────────────────────
  console.log("10. A sign-up with no row yet reads no hold by a made-up id");
  {
    // A row that does not exist yet is weighed under a placeholder id. That
    // id went into a read of a uuid column; the database refuses such a
    // read whole, and with reads that fail closed every new sign-up on an
    // e-transfer block was answered 503.
    household([null]);
    const refused = await createServiceClient().from("seat_holds").select("id").in("invite_id", ["~new"]);
    check("the stand-in database refuses a value that is no id on a uuid column, as Postgres does (22P02)", refused.error?.code === "22P02" && refused.data === null, refused);
    const plain = await createServiceClient().from("seat_holds").select("id").in("invite_id", ["i-ana", "0b0e7c1e-5a52-4c8e-9a43-0d6c6a2f7b11"]);
    check("…and takes an id", plain.error === null, plain);
    address++;
    const walkIn = await send({ stage: "agreement", cohortId: "et", enrollmentMeta: metaFor([0]) });
    check(`a family with no invitation gets the agreement step, at ${moneyCAD(OFF)} with their $20 off (it answered 503)`, walkIn.status === 200 && walkIn.json.dueCents === OFF, walkIn);
    household([]);
    setSignedIn(null);
    address++;
    const guest = await send({ stage: "agreement", cohortId: "et", enrollmentMeta: { ...metaFor([0], "walkin@example.com"), participants: [{ name: "Ana Reyes", dob: "1990-05-01" }] } });
    check(`…and so does a visitor who is not signed in, at ${moneyCAD(PRICE)}`, guest.status === 200 && guest.json.dueCents === PRICE, guest);
    const { readAgreementHolds } = await import("../lib/seatHoldsDb");
    const read = await quiet(() => readAgreementHolds(["~new", "i-ana"]).then(() => "read", () => "threw"));
    check("the read itself leaves out an id that is no row's", read === "read", read);
  }

  // ─── 11 ────────────────────────────────────────────────────────────────────
  console.log("11. A read that fails does not stop the coach's invitations");
  {
    const { createInvites } = await import("../lib/cohortActions");
    const isInvite = (m: SentMail) => !isAgreement(m) && !isInstructions(m);
    const account = [{ id: HOLDER.id, email: HOLDER.email, email_confirmed_at: "2026-10-01T00:00:00.000Z", last_sign_in_at: "2026-11-01T00:00:00.000Z" }] as Parameters<typeof setAuthUsers>[0];
    setAuthUsers(account);
    household([null]);
    mail.sent = [];
    const fine = await quiet(() => createInvites("et", [HOLDER.email, HOLDER.email], ["p1", "p2"]));
    const lines = mail.sent.filter(isInvite).map((m) => m.text.includes("assessment credit"));
    check("with the records readable: two invitations, and the family's one $20 is on one of them", fine.sent === 2 && lines.length === 2 && lines.filter(Boolean).length === 1, { fine, lines });
    for (const table of ["assessment_bookings", "seat_holds"]) {
      household([null]);
      mail.sent = [];
      // The invitation's own writes and the seat count read go through; the reads behind the $20 fail.
      let reads = 0;
      setReadFailure((t) => (t === table && (table !== "seat_holds" || ++reads > 1) ? { code: "57014", message: "canceling statement due to statement timeout" } : null));
      let outcome: { sent: number; emailed: number; errors: string[] } | "threw";
      try {
        outcome = await quiet(() => createInvites("et", [HOLDER.email, HOLDER.email], ["p1", "p2"]));
      } catch {
        outcome = "threw";
      }
      setReadFailure(null);
      const invites = mail.sent.filter(isInvite);
      check(`${table} unreadable: both players are invited and both emails go (it stopped at the first, with no email)`, outcome !== "threw" && outcome.sent === 2 && outcome.emailed === 2 && invites.length === 2 && rowsOf("cohort_invites").length === 2, { outcome, mails: invites.length, rows: rowsOf("cohort_invites").length });
      check(`…and neither states a $20 that could not be checked: the price, with no credit line`, invites.length === 2 && invites.every((m) => !m.text.includes("assessment credit") && !m.text.includes(moneyCAD(OFF)) && m.text.includes(moneyCAD(PRICE))), invites.map((m) => m.text.slice(0, 300)));
    }
  }

  setAuthUsers([]);

  // ─── 12 ────────────────────────────────────────────────────────────────────
  console.log("12. Two lapsed sign-ups and one $20: each is its own agreement's amount");
  {
    // Ana's sign-up takes the family's one $20 off and is abandoned: it
    // lapses. Ben then signs up, and his agreement takes that $20 off. His
    // sign-up lapses too, and his transfer arrives late.
    household([null]);
    await signUp([0]);
    lapse("p1", true);
    const ben = await signUp([1]);
    check(`Ben's agreement states ${moneyCAD(OFF)}`, ben.step.json.dueCents === OFF, ben.step.json.dueCents);
    lapse("p2", true);
    // Backlog #129: each is shown what its own agreement states. Before, the
    // $20 was ranked to the newer sign-up and Ana's read the full price
    // against an agreement that said $20 off.
    check(`both lapsed: Ben is shown ${moneyCAD(OFF)}, as his agreement states, and Ana ${moneyCAD(OFF)}, as hers does (it read ${moneyCAD(PRICE)})`, (await shown("p2")) === OFF && (await shown("p1")) === OFF, { ana: await shown("p1"), ben: await shown("p2") });
    const paid = await markPaid("p2");
    check(`Ben's late transfer marked paid: the receipt states ${moneyCAD(OFF)}, as his agreement did, and the $20 is used`, paid.result.ok && paid.stated === OFF && used().join() === "c1", { paid, used: used() });
    const ana = await markPaid("p1");
    // Fix round 132a: Ana's receipt is her own agreement's amount too (it
    // stated the price). The $20 is used once, and the coach is told.
    check(`…and Ana's, if it comes after, is ${moneyCAD(OFF)} too, as her agreement states: the one $20 is used once, and the coach is told it came off two agreements`, ana.stated === OFF && used().length === 1 && rowsOf("payment_flags").filter((f) => f.kind === "credit_quoted_twice").length === 1, { ana, used: used(), flags: rowsOf("payment_flags") });
    // The other way round: Ana's transfer is the one that arrives.
    household([null]);
    await signUp([0]);
    lapse("p1", true);
    await signUp([1]);
    lapse("p2", true);
    const anaFirst = await markPaid("p1");
    check(`the other way round, Ana's late transfer marked paid: the receipt states ${moneyCAD(OFF)}, as her agreement did (it stated ${moneyCAD(PRICE)}), and the $20 is used`, anaFirst.result.ok && anaFirst.stated === OFF && used().join() === "c1", { anaFirst, used: used() });
    check(`…and Ben is still shown ${moneyCAD(OFF)}, as his own agreement states (he read ${moneyCAD(PRICE)})`, (await shown("p2")) === OFF, await shown("p2"));
    // A child still pending keeps the $20 from both.
    household([null]);
    await signUp([0]);
    lapse("p1", true);
    await signUp([1]);
    check(`while Ben is still pending he is shown ${moneyCAD(OFF)}, and Ana's lapsed sign-up ${moneyCAD(OFF)} too, as her agreement states (it read ${moneyCAD(PRICE)})`, (await shown("p2")) === OFF && (await shown("p1")) === OFF, { ana: await shown("p1"), ben: await shown("p2") });
    // The rule on its own.
    const now = new Date();
    const dead = (id: string, pid: string, minute: number): CreditRow => ({ id, participantId: pid, status: "expired", invitedAt: new Date(Date.parse("2026-12-01T10:00:00.000Z") + minute * 60000).toISOString(), expiresAt: past(), recorded: true });
    const gone = (id: string, inviteId: string): CreditHold => ({ id, invite_id: inviteId, status: "released", expires_at: past(), paid_at: null, credit_booking_id: "c1" } as CreditHold);
    const booking = { id: "c1", user_id: "u1", participant_id: null, email: HOLDER.email, name: "Dana Reyes", status: "completed", paid: true, credit_status: "unused", created_at: "2026-11-10T00:00:00.000Z" };
    const ask = (target: CreditRow, other: CreditRow) => creditForInvite({ target, others: [other], holds: [gone("h1", "a"), gone("h2", "b")], liveCreditHolds: [], bookings: [booking], accountId: "u1", claimed: [], now })?.bookingId ?? null;
    check("the rule: of two lapsed sign-ups whose agreements name one $20, each has it by its own agreement", ask(dead("b", "p2", 2), dead("a", "p1", 1)) === "c1" && ask(dead("a", "p1", 1), dead("b", "p2", 2)) === "c1");
    const fresh: CreditRow = { id: "n", participantId: "p3", status: "expired", invitedAt: "2026-12-01T10:09:00.000Z", expiresAt: past(), recorded: false };
    const askOf = (target: CreditRow, others: CreditRow[]) => creditForInvite({ target, others, holds: [gone("h1", "a"), gone("h2", "b")], liveCreditHolds: [], bookings: [booking], accountId: "u1", claimed: [], now })?.bookingId ?? null;
    check("…and a row with no agreement gets none of it", askOf(fresh, [dead("a", "p1", 1), dead("b", "p2", 2)]) === null);
    const unnamed = (id: string, pid: string, minute: number): CreditRow => ({ ...dead(id, pid, minute), recorded: false });
    const none = (target: CreditRow, other: CreditRow) => creditForInvite({ target, others: [other], holds: [], liveCreditHolds: [], bookings: [booking], accountId: "u1", claimed: [], now })?.bookingId ?? null;
    check("…and a $20 no agreement names still goes to one row only", [none(unnamed("b", "p2", 2), unnamed("a", "p1", 1)), none(unnamed("a", "p1", 1), unnamed("b", "p2", 2))].filter(Boolean).length === 1);
  }

  // ─── 13 ────────────────────────────────────────────────────────────────────
  console.log("13. A seat just marked paid and its $20: no sibling is quoted it in between");
  {
    // What a sibling's sign-up is quoted at the moment the paid seat's hold
    // has turned paid and its $20 has not yet been marked used.
    const quotedInBetween = async (pid: string) => {
      let between: unknown = "never asked";
      let asked = false;
      setAfterQuery(async (table, op, payload) => {
        if (asked || table !== "seat_holds" || op !== "update" || (payload as Row | null)?.status !== "paid") return;
        asked = true;
        const unusedThen = used().length === 0;
        address = (address % 250) + 1;
        const step = await send({ stage: "agreement", cohortId: "et", enrollmentMeta: metaFor([1]) });
        between = unusedThen ? step.json.dueCents : "the $20 already read used";
      });
      const paid = await markPaid(pid);
      setAfterQuery(null);
      return { paid, between };
    };
    // Ana's sign-up is pending, with the family's one $20 off.
    household([null]);
    await signUp([0]);
    const pending = await quotedInBetween("p1");
    check(`Ana is marked paid at ${moneyCAD(OFF)}; Ben, asking in between, is quoted ${moneyCAD(PRICE)} (he was quoted her $20 too)`, pending.paid.result.ok && pending.paid.stated === OFF && pending.between === PRICE, pending);
    check("…and the $20 is used once", used().join() === "c1", used());
    // Ana's sign-up has lapsed, and her transfer arrives late.
    household([null]);
    await signUp([0]);
    lapse("p1", true);
    const late = await quotedInBetween("p1");
    check(`the same for a late transfer: Ana ${moneyCAD(OFF)}, Ben in between ${moneyCAD(PRICE)}`, late.paid.result.ok && late.paid.stated === OFF && late.between === PRICE, late);
    check(`…and her row names the $20 it used`, rowOf("p1").credit_booking_id === "c1" && used().join() === "c1", { row: rowOf("p1").credit_booking_id, used: used() });
    // A $20 whose "used" write fails stays named on the paid seat: a sibling
    // is not quoted it while it still reads unused.
    household([null]);
    await signUp([0]);
    setWriteFailure((table, op) => (table === "assessment_bookings" && op === "update" ? { code: "57014", message: "canceling statement due to statement timeout" } : null));
    const unrecorded = await markPaid("p1");
    setWriteFailure(null);
    address = (address % 250) + 1;
    const after = await send({ stage: "agreement", cohortId: "et", enrollmentMeta: metaFor([1]) });
    check(`a $20 whose "used" write failed is still Ana's: Ben is quoted ${moneyCAD(PRICE)}`, unrecorded.result.ok && used().length === 0 && after.json.dueCents === PRICE, { unrecorded, used: used(), ben: after.json.dueCents });
    // A mark that is refused leaves the row as it was.
    household([null]);
    await signUp([0]);
    rowsOf("cohorts")[0].status = "draft";
    const refusedMark = await markPaid("p1");
    rowsOf("cohorts")[0].status = "inviting";
    check("a mark that is refused names no $20 on the row", refusedMark.result.ok === false && !rowOf("p1").credit_booking_id && used().length === 0, { refusedMark, row: rowOf("p1").credit_booking_id });
    setWriteFailure((table, op, payload) => (table === "cohort_invites" && op === "update" && (payload as Row | null)?.status === "paid" ? { code: "57014", message: "canceling statement due to statement timeout" } : null));
    const failedMark = await markPaid("p1");
    setWriteFailure(null);
    check("…and one whose paid write fails takes the name back off", failedMark.result.ok === false && !rowOf("p1").credit_booking_id && rowOf("p1").status === "invited" && used().length === 0, { failedMark, row: rowOf("p1") });
    check(`…so Ana is still shown ${moneyCAD(OFF)}`, (await shown("p1")) === OFF, await shown("p1"));
  }

  // ─── wiring ────────────────────────────────────────────────────────────────
  {
    check("npm test runs this file", npmTestRuns("src/scripts/test-agreement-leftovers.ts"));
    const sql = readFileSync("supabase/migrations/0018_invite_credit_booking.sql", "utf8");
    check("migration 0018 only adds the column, and can be run twice", /add column if not exists credit_booking_id uuid/i.test(sql) && !/drop |delete |truncate |update /i.test(sql.replace(/--.*$/gm, "")) && /-- verify:/.test(sql));
  }

  if (failed > 0) {
    console.error(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll agreement leftover checks passed.");
}

main().catch((err) => {
  Object.assign(console, loud);
  console.error(err);
  process.exit(1);
});
