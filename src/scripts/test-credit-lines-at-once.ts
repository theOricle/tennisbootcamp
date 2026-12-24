// Run: npx tsx src/scripts/test-credit-lines-at-once.ts   (also part of `npm test`)
//        … --seeds 1000      more seeds than npm test runs
//        … --seed 137        one seed, with what each step did
//
// Backlog #132, fix round 132c: the coach's lines for one $20 that came off
// more than one paid seat, when marks, marks taken back and "Mark checked"
// all run at once.
//
// Three sign-ups of one family lapsed, each with the family's one $20 off:
// Ana's in Winter A, Ana's in Winter B and Ben's in Winter A. Each seed then
// runs a different set of presses at the same time: every seat is marked
// paid, has its mark taken back and is marked again, in an order and at
// moments the seed picks, while the coach presses "Mark checked" on whatever
// line is open. After every answer of the stand-in database a press may be
// held back for a while, so the presses fall between each other's steps, as
// requests at the same moment do.
//
// Before, a seat in the middle of its mark (already paid, its time of
// payment not yet written) was taken for the seat paid first. The lines were
// then worked out with the wrong seat first, and when that answer was
// written last it stayed: an open line on the seat that was paid first.
//
// Every seed must end with
//   - one line for each paid seat after the first: open, or closed by a
//     "Mark checked" of that run (never one closed for any other reason);
//   - no open line on the seat paid first, and none on a seat that is not
//     paid;
//   - the $20 used once.
//
// One more check places the half-written mark by hand, so it is there on
// every run and not only when a seed happens on it.
//
// The clock is a stand-in too: every reading is a millisecond after the
// last, so no two seats are paid in the same millisecond and a seed runs the
// same way every time. Nothing leaves this process; sample people only.

import "./stub-server-only";
import { rowsOf, setAfterQuery, setFlagsMigrated, setReadFailure, setTables, setWriteFailure } from "./stub-seat-db";
import { NextRequest, mail, runAfter, setSignedIn } from "./stub-route-run";
import { npmTestRuns } from "./run-tests.mjs";
import { FILL_TIME_FIELD } from "../lib/botCheck";
import { honouredSeats } from "../lib/agreementCredit";
import { CREDIT_QUOTED_TWICE_KIND, creditLineOf, creditLineSetAside, creditQuotedTwiceRef } from "../lib/paymentFlags";

process.env.RESEND_API_KEY = "stand-in";
process.env.BUSINESS_MAILING_ADDRESS = "1 Sample Street, Toronto, ON M0M 0M0";
process.env.BUSINESS_PHONE = "416-555-0100";
process.env.ETRANSFER_EMAIL = "pay@example.com";

/** The seeds npm test runs: 1 to this number. Each takes a few hundredths of a second. */
const SEEDS = 300;
/**
 * And these, each time: 819 is the seed that ended with a line closed for
 * good when a line's write did not first check that the line was still as
 * it had been read.
 */
const ALSO = [819];

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${ok ? "" : ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
  if (!ok) failed++;
}

const loud = { log: console.log, warn: console.warn, error: console.error };
const hush = () => {
  console.log = console.warn = console.error = () => {};
};
const unhush = () => {
  Object.assign(console, loud);
};

// ── a clock that never reads the same millisecond twice ──
const RealDate = Date;
let tick = RealDate.now();
class SteppedDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(++tick);
    else super(...(args as [number]));
  }
  static now(): number {
    return ++tick;
  }
}
(globalThis as { Date: DateConstructor }).Date = SteppedDate as unknown as DateConstructor;

/** A small seeded generator (mulberry32): the same seed, the same run. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PRICE = 21000;
const HOLDER = { id: "u1", email: "holder@example.com" };
const NAMES = ["Ana Reyes", "Ben Reyes"];
const PIDS = ["p1", "p2"];
const A = "et";
const B = "et2";
type Row = Record<string, unknown>;
/** The three seats: Ana in Winter A, Ana in Winter B, Ben in Winter A. */
const SEATS = [
  { cohortId: A, pid: "p1", label: "Ana, Winter A" },
  { cohortId: B, pid: "p1", label: "Ana, Winter B" },
  { cohortId: A, pid: "p2", label: "Ben, Winter A" },
] as const;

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

const TABLES = ["cohorts", "cohort_invites", "enrollments", "participants", "assessment_bookings", "cohort_sessions", "seat_holds", "payment_flags", "submission_limits"];

async function main() {
  const { POST } = await import("../app/api/enroll/etransfer/route");
  const { adminMarkInvitePaid, adminMarkInviteUnpaid } = await import("../lib/cohortActions");
  const { closePaymentFlag, listOpenPaymentFlags } = await import("../lib/paymentFlagsDb");

  // ── the three lapsed sign-ups, built once through the real route ──
  setReadFailure(null);
  setWriteFailure(null);
  setFlagsMigrated(true);
  setSignedIn(HOLDER);
  setTables({
    cohorts: [cohortRow(A, "Winter A"), cohortRow(B, "Winter B")],
    cohort_invites: [],
    enrollments: [],
    participants: PIDS.map((id, i) => ({ id, account_id: HOLDER.id, full_name: NAMES[i], relationship: i === 0 ? "self" : "child", is_minor: false, age_band: "adult", created_at: `2026-10-0${i + 1}T00:00:00.000Z` })),
    assessment_bookings: [{ id: "c1", user_id: HOLDER.id, participant_id: null, email: HOLDER.email, name: "Dana Reyes", status: "completed", paid: true, credit_status: "unused", created_at: "2026-11-10T00:00:00.000Z" }],
    cohort_sessions: [],
    seat_holds: [],
    payment_flags: [],
    submission_limits: [],
  });
  let address = 0;
  const send = async (body: Row) => {
    address += 1;
    const res = await POST(
      new NextRequest("http://localhost/api/enroll/etransfer", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${address}` },
        body: JSON.stringify({ ...body, [FILL_TIME_FIELD]: 60000 }),
      })
    );
    const json = (await res.json().catch(() => ({}))) as Row;
    await runAfter();
    return { status: res.status, json };
  };
  const rowOf = (cohortId: string, pid: string) => rowsOf("cohort_invites").find((i) => i.cohort_id === cohortId && i.participant_id === pid) as Row;
  const past = () => new Date(Date.now() - 60_000).toISOString();
  hush();
  let quoted = true;
  for (const [n, seat] of SEATS.entries()) {
    const who = PIDS.indexOf(seat.pid);
    const meta = {
      contactEmail: HOLDER.email,
      contactPhone: "416-555-0199",
      accountName: "Dana Reyes",
      participantName: NAMES[who],
      participantDob: "1990-05-01",
      consentSignedName: "Dana Reyes",
      consentAgreed: true,
      participants: [{ name: NAMES[who], dob: "1990-05-01", participantId: seat.pid }],
    };
    const step = await send({ stage: "agreement", cohortId: seat.cohortId, enrollmentMeta: meta });
    const sent = await send({ cohortId: seat.cohortId, enrollmentMeta: meta });
    quoted &&= step.json.dueCents === PRICE - 2000 && sent.status === 200;
    // It lapses: its hold's time and its invitation's have both run out.
    const row = rowOf(seat.cohortId, seat.pid);
    row.invited_at = new Date(Date.parse("2026-12-01T10:00:00.000Z") + n * 60000).toISOString();
    for (const hold of rowsOf("seat_holds").filter((h) => h.invite_id === row.id && h.status === "held")) hold.expires_at = past();
    row.expires_at = past();
  }
  unhush();
  console.log("1. Three lapsed sign-ups, one $20, and every press at once");
  check("the three agreements each state $20 off, and all three lapsed", quoted && SEATS.every((s) => rowOf(s.cohortId, s.pid)?.status !== "paid"), rowsOf("cohort_invites"));
  const start = Object.fromEntries(TABLES.map((name) => [name, rowsOf(name).map((row) => ({ ...row }))]));

  type Outcome = { ok: boolean; why: string; trace: string[] };
  /** One seed: the presses it picks, all at once, then what the records say. */
  const runSeed = async (seed: number): Promise<Outcome> => {
    setTables(start);
    mail.sent = [];
    const pick = seeded(seed);
    const trace: string[] = [];
    // After any answer of the database, the press that asked may be held
    // back for up to 5 turns, so another press runs between its steps.
    // Mostly a few turns; now and then a long one, as a slow request is:
    // that is the press whose answer, worked out early, is written last.
    setAfterQuery(async () => {
      const roll = pick();
      const turns = roll < 0.07 ? 40 + Math.floor(pick() * 160) : roll < 0.45 ? 1 + Math.floor(pick() * 5) : 0;
      for (let i = 0; i < turns; i++) await new Promise((go) => setImmediate(go));
    });
    const wait = async (turns: number) => {
      for (let i = 0; i < turns; i++) await new Promise((go) => setImmediate(go));
    };
    const idOf = (seat: (typeof SEATS)[number]) => String(rowOf(seat.cohortId, seat.pid).id);
    const checkedLines = new Set<string>();
    let pressing = true;
    // Each seat: marked, then 0 to 2 times the mark taken back, each
    // followed (or not, the last time) by the mark made again.
    const seatPresses = SEATS.map((seat) => {
      const rounds = Math.floor(pick() * 3);
      const endsPaid = pick() < 0.8;
      const waits = Array.from({ length: 2 + rounds * 2 }, () => Math.floor(pick() * 12));
      return async () => {
        let w = 0;
        const mark = async () => {
          await wait(waits[w++] ?? 0);
          const answer = await adminMarkInvitePaid(seat.cohortId, idOf(seat));
          trace.push(`${seat.label}: marked paid ${answer.ok ? "" : `(refused: ${answer.error})`}`);
        };
        const unmark = async () => {
          await wait(waits[w++] ?? 0);
          const answer = await adminMarkInviteUnpaid(seat.cohortId, idOf(seat));
          trace.push(`${seat.label}: mark taken back ${answer.ok ? "" : `(refused: ${answer.error})`}`);
        };
        await mark();
        for (let round = 0; round < rounds; round++) {
          await unmark();
          if (round < rounds - 1 || endsPaid) await mark();
        }
      };
    });
    // The coach, on both cohorts' pages: "Mark checked" on an open line.
    const checks = 1 + Math.floor(pick() * 4);
    const checkWaits = Array.from({ length: checks }, () => 1 + Math.floor(pick() * 25));
    const coach = async () => {
      for (const turns of checkWaits) {
        await wait(turns);
        if (!pressing) return;
        for (const cohortId of [A, B]) {
          const open = (await listOpenPaymentFlags(cohortId)).filter((f) => f.kind === CREDIT_QUOTED_TWICE_KIND);
          if (open.length === 0) continue;
          const line = open[Math.floor(pick() * open.length)];
          if (await closePaymentFlag(cohortId, line.id)) {
            checkedLines.add(line.id);
            trace.push(`"Mark checked" on the line of ${line.ref}`);
          }
        }
      }
    };
    hush();
    try {
      await Promise.all([Promise.all(seatPresses.map((press) => press())).then(() => (pressing = false)), coach()]);
      await runAfter();
    } finally {
      unhush();
      setAfterQuery(null);
    }

    // ── what the records say ──
    const invites = rowsOf("cohort_invites");
    const paid = invites.filter((i) => i.status === "paid");
    const unnamed = paid.filter((i) => i.credit_booking_id !== "c1").map((i) => i.id);
    if (unnamed.length > 0) return { ok: false, why: `a paid seat does not name its $20: ${unnamed.join()}`, trace };
    const seats = honouredSeats({ bookingId: "c1", paid: paid.map((i) => ({ id: String(i.id), paidAt: (i.paid_at as string | null) ?? null, creditBookingId: "c1" })) });
    const extra = new Set(seats?.extraInviteIds ?? []);
    const lines = rowsOf("payment_flags").filter((f) => f.kind === CREDIT_QUOTED_TWICE_KIND);
    const label = (inviteId: string) => SEATS.find((s) => idOf(s) === inviteId)?.label ?? inviteId;
    const problems: string[] = [];
    const names = lines.map((f) => String(f.ref));
    if (new Set(names).size !== names.length) problems.push("two lines share one name");
    for (const line of lines) {
      const seat = creditLineOf(String(line.ref))?.inviteId ?? "";
      if (line.resolved_at) continue;
      if (seats && seat === seats.firstInviteId) problems.push(`an open line on the seat paid first (${label(seat)})`);
      else if (!extra.has(seat)) problems.push(`an open line on a seat that is not paid (${label(seat)})`);
    }
    for (const seat of extra) {
      const own = lines.filter((f) => f.ref === creditQuotedTwiceRef("c1", seat));
      if (own.length !== 1) problems.push(`${own.length} lines for a paid seat after the first (${label(seat)})`);
      else if (own[0].resolved_at && (creditLineSetAside(own[0].detail as string | null) || !checkedLines.has(String(own[0].id)))) {
        problems.push(`the line of a paid seat after the first is closed, and no "Mark checked" closed it (${label(seat)}${creditLineSetAside(own[0].detail as string | null) ? ", set aside" : ""})`);
      }
    }
    const used = rowsOf("assessment_bookings").filter((b) => b.credit_status !== "unused").length;
    if (paid.length > 0 && used !== 1) problems.push(`the $20 is used ${used} times`);
    return { ok: problems.length === 0, why: problems.join("; "), trace };
  };

  // ── a mark half written, placed by hand ──
  {
    // Ana's Winter A seat is paid. Ben's row then reads as a mark half
    // written does: paid, naming the $20, its time of payment not on the
    // row. In that moment Ana's Winter B seat is marked.
    setTables(start);
    mail.sent = [];
    hush();
    try {
      await adminMarkInvitePaid(A, String(rowOf(A, "p1").id));
      Object.assign(rowOf(A, "p2"), { status: "paid", payment_method: "etransfer", paid_at: null, credit_booking_id: "c1" });
      await adminMarkInvitePaid(B, String(rowOf(B, "p1").id));
      await runAfter();
    } finally {
      unhush();
    }
    const open = rowsOf("payment_flags").filter((f) => f.kind === CREDIT_QUOTED_TWICE_KIND && !f.resolved_at).map((f) => String(f.ref));
    const nameOf = (cohortId: string, pid: string) => creditQuotedTwiceRef("c1", String(rowOf(cohortId, pid).id));
    check("a seat in the middle of its mark is never taken for the seat paid first: no line on the seat that was (it got one)", !open.includes(nameOf(A, "p1")), open);
    check("…and the two later seats have a line each", open.length === 2 && open.includes(nameOf(A, "p2")) && open.includes(nameOf(B, "p1")), open);
  }

  {
    // The mark itself no longer leaves that moment: the seat turns paid and
    // gets its time of payment in one write. Read after every answer of the
    // database while a seat is marked, no row is ever paid with no time.
    setTables(start);
    mail.sent = [];
    let halfWritten = 0;
    let looks = 0;
    setAfterQuery(() => {
      looks += 1;
      if (rowsOf("cohort_invites").some((i) => i.status === "paid" && !i.paid_at)) halfWritten += 1;
    });
    hush();
    try {
      await adminMarkInvitePaid(A, String(rowOf(A, "p1").id));
      await runAfter();
    } finally {
      unhush();
      setAfterQuery(null);
    }
    check("a mark writes the seat paid and its time of payment in one write: no read finds it paid with no time (the time was a second write)", rowOf(A, "p1").status === "paid" && Boolean(rowOf(A, "p1").paid_at) && looks > 5 && halfWritten === 0, { looks, halfWritten });
  }

  const arg = (name: string) => {
    const at = process.argv.indexOf(name);
    return at === -1 ? null : Number(process.argv[at + 1]);
  };
  const one = arg("--seed");
  if (one !== null) {
    const outcome = await runSeed(one);
    console.log(outcome.trace.map((line) => `    ${line}`).join("\n"));
    check(`seed ${one}`, outcome.ok, outcome.why);
  } else {
    const seeds = arg("--seeds") ?? SEEDS;
    const bad: { seed: number; why: string }[] = [];
    let presses = 0;
    const all = [...Array.from({ length: seeds }, (_, i) => i + 1), ...ALSO.filter((seed) => seed > seeds)];
    for (const seed of all) {
      const outcome = await runSeed(seed);
      presses += outcome.trace.length;
      if (!outcome.ok) bad.push({ seed, why: outcome.why });
    }
    check(
      `${all.length} seeds, ${presses} presses: every one ends with one line for each paid seat after the first, none on the seat paid first, and the $20 used once`,
      bad.length === 0,
      { failed: bad.length, first: bad.slice(0, 8) }
    );
    // The same seed, the same run: a seed that fails can be run again.
    const again = [await runSeed(7), await runSeed(7)].map((o) => o.trace.join("|"));
    check("a seed runs the same way every time", again[0] === again[1] && again[0].length > 0, again);
  }

  // ─── wiring ────────────────────────────────────────────────────────────────
  check("npm test runs this file", npmTestRuns("src/scripts/test-credit-lines-at-once.ts"));

  if (failed > 0) {
    console.error(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll checks of the lines under presses at once passed.");
}

main().catch((err) => {
  unhush();
  console.error(err);
  process.exit(1);
});
