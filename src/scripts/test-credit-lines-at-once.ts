// Run: npx tsx src/scripts/test-credit-lines-at-once.ts   (also part of `npm test`)
//        … --seeds 1000              seeds 1 to 1000 of each of the four scenes
//        … --seeds 1000 --from 5001  1000 seeds of each, from 5001 on
//        … --scene 4w                one scene only: 3, 3w, 4 or 4w
//        … --seed 137 --scene 3w     one seed, with what each step did
//
// Backlog #132, fix rounds 132c and 132d: the coach's lines for one $20 that
// came off more than one paid seat, when marks, marks taken back and "Mark
// checked" all run at once.
//
// Sign-ups of one family lapsed, each with the family's one $20 off: Ana's
// in Winter A, Ana's in Winter B and Ben's in Winter A, and in the scenes
// with four seats Ben's in Winter B too. Each seed then runs a different set
// of presses at the same time: every seat is marked paid, has its mark taken
// back and is marked again, in an order and at moments the seed picks, while
// the coach presses "Mark checked" on whatever line is open. After every
// answer of the stand-in database a press may be held back for a while, so
// the presses fall between each other's steps, as requests at the same
// moment do.
//
// In the scenes named with a "w" the $20 is withdrawn and made to stand
// again in the middle of all that (fix round 132d): its assessment is
// marked unpaid, then paid, at moments the seed picks.
//
// Before, a seat in the middle of its mark (already paid, its time of
// payment not yet written) was taken for the seat paid first. The lines were
// then worked out with the wrong seat first, and when that answer was
// written last it stayed: an open line on the seat that was paid first.
//
// Every seed must end with
//   - one line for each paid seat after the first: open, or closed by a
//     "Mark checked" of that run that no press has opened again since
//     (never one closed for any other reason);
//   - no open line on the seat paid first, and none on a seat that is not
//     paid;
//   - the $20 used once.
//
// A seed that withdraws the $20 is read twice. The lines are worked out at
// a seat's mark or mark taken back, not when the assessment's payment
// changes, so right after the presses only what holds whenever the
// assessment last changed is checked: no line of either kind open on a seat
// that is not paid, every paid seat either naming the $20 or having its own
// line for a withdrawn $20, and the $20 used once at most. Then one more
// mark is taken back, with nothing else running, and the whole is checked:
// the lines above, counted with the seats paid on a withdrawn $20 while the
// assessment stands, and each such seat's own line open while the $20 is
// withdrawn and closed while it stands.
//
// More checks place by hand what a seed only sometimes happens on, so each
// is there on every run: the half-written mark; a set-aside written late,
// onto a line another press has opened again; a seat marked and its mark
// taken back at the same moment on a withdrawn $20.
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
import {
  CREDIT_QUOTED_TWICE_KIND,
  CREDIT_WITHDRAWN_KIND,
  creditLineOf,
  creditLineSetAside,
  creditQuotedTwiceRef,
  creditWithdrawnMark,
  creditWithdrawnRef,
  planCreditTwiceLines,
} from "../lib/paymentFlags";

process.env.RESEND_API_KEY = "stand-in";
process.env.BUSINESS_MAILING_ADDRESS = "1 Sample Street, Toronto, ON M0M 0M0";
process.env.BUSINESS_PHONE = "416-555-0100";
process.env.ETRANSFER_EMAIL = "pay@example.com";

/**
 * The seeds npm test runs in each scene: 1 to this number. Each takes about
 * a tenth of a second, a little more with four seats.
 */
const SEEDS: Record<string, number> = { "3": 100, "3w": 70, "4": 55, "4w": 55 };
/**
 * And these, each time.
 *   3, 819   ended with a line closed for good when a line's write did not
 *            first check that the line was still as it had been read.
 *   4w, 5310 ended with a line open on a seat that was not paid while the
 *            lines were worked out three times at most: its last pass
 *            wrote, and nothing read the records again (fix round 132d).
 */
const ALSO: { scene: string; seed: number }[] = [
  { scene: "3", seed: 819 },
  { scene: "4w", seed: 5310 },
];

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
/** The seats: Ana in Winter A, Ana in Winter B, Ben in Winter A, and for the scenes with four, Ben in Winter B. */
const SEATS = [
  { cohortId: A, pid: "p1", label: "Ana, Winter A" },
  { cohortId: B, pid: "p1", label: "Ana, Winter B" },
  { cohortId: A, pid: "p2", label: "Ben, Winter A" },
  { cohortId: B, pid: "p2", label: "Ben, Winter B" },
] as const;
type Seat = (typeof SEATS)[number];
type Tables = Record<string, Row[]>;
/** One setting for the seeds: its seats, where they start, and whether the $20 is withdrawn along the way. */
type Scene = { name: string; seats: readonly Seat[]; start: Tables; withdraws: boolean };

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
  const { setBookingPaid } = await import("../lib/assessments");

  // ── the lapsed sign-ups, built through the real route: three, then four ──
  setReadFailure(null);
  setWriteFailure(null);
  setFlagsMigrated(true);
  setSignedIn(HOLDER);
  const household = () => setTables({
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
  const snapshot = (): Tables => Object.fromEntries(TABLES.map((name) => [name, rowsOf(name).map((row) => ({ ...row }))]));
  /** The first `count` seats signed up and lapsed. True when each agreement stated $20 off. */
  const lapsedSignUps = async (count: number): Promise<boolean> => {
  household();
  let quoted = true;
  for (const [n, seat] of SEATS.slice(0, count).entries()) {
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
  return quoted && SEATS.slice(0, count).every((s) => rowOf(s.cohortId, s.pid)?.status !== "paid");
  };
  hush();
  const quoted3 = await lapsedSignUps(3);
  const start = snapshot();
  const quoted4 = await lapsedSignUps(4);
  const start4 = snapshot();
  unhush();
  console.log("1. Lapsed sign-ups of one family, one $20, and every press at once");
  check("the three agreements each state $20 off, and all three lapsed", quoted3, start.cohort_invites);
  check("…and so do the four, in the scenes with four seats", quoted4 && start4.cohort_invites.length === 4, start4.cohort_invites);
  const SCENES: Scene[] = [
    { name: "3", seats: SEATS.slice(0, 3), start, withdraws: false },
    { name: "3w", seats: SEATS.slice(0, 3), start, withdraws: true },
    { name: "4", seats: SEATS, start: start4, withdraws: false },
    { name: "4w", seats: SEATS, start: start4, withdraws: true },
  ];
  const sceneOf = (name: string) => SCENES.find((scene) => scene.name === name) as Scene;
  const bookingRow = () => rowsOf("assessment_bookings").find((b) => b.id === "c1") as Row;
  const LINE_KINDS: string[] = [CREDIT_QUOTED_TWICE_KIND, CREDIT_WITHDRAWN_KIND];

  type Outcome = { ok: boolean; why: string; trace: string[] };
  /** One seed: the presses it picks, all at once, then what the records say. */
  const runSeed = async (seed: number, scene: Scene = SCENES[0]): Promise<Outcome> => {
    setTables(scene.start);
    mail.sent = [];
    const pick = seeded(seed);
    const trace: string[] = [];
    const checkedLines = new Set<string>();
    const lineOf = (id: string) => rowsOf("payment_flags").find((f) => f.id === id);
    // After any answer of the database, the press that asked may be held
    // back for up to 5 turns, so another press runs between its steps.
    // Mostly a few turns; now and then a long one, as a slow request is:
    // that is the press whose answer, worked out early, is written last.
    setAfterQuery(async () => {
      // A line a press has opened again is no longer one that "Mark checked"
      // closed (fix round 132d): looked at after every answer, so a line
      // that opens and closes again is not taken for a checked one.
      for (const id of checkedLines) if (!lineOf(id)?.resolved_at) checkedLines.delete(id);
      const roll = pick();
      const turns = roll < 0.07 ? 40 + Math.floor(pick() * 160) : roll < 0.45 ? 1 + Math.floor(pick() * 5) : 0;
      for (let i = 0; i < turns; i++) await new Promise((go) => setImmediate(go));
    });
    const wait = async (turns: number) => {
      for (let i = 0; i < turns; i++) await new Promise((go) => setImmediate(go));
    };
    const idOf = (seat: Seat) => String(rowOf(seat.cohortId, seat.pid).id);
    let pressing = true;
    // Each seat: marked, then 0 to 2 times the mark taken back, each
    // followed (or not, the last time) by the mark made again.
    const seatPresses = scene.seats.map((seat) => {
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
            // Unless a press opened it again while the answer was on its way.
            if (lineOf(line.id)?.resolved_at) checkedLines.add(line.id);
            trace.push(`"Mark checked" on the line of ${line.ref}`);
          }
        }
      }
    };
    // The $20 withdrawn and made to stand again (fix round 132d): the
    // assessment marked unpaid, then paid, 1 to 4 times, from either state.
    // Drawn after everything above, so a scene without it runs as it did.
    const flips = scene.withdraws ? 1 + Math.floor(pick() * 4) : 0;
    const flipWaits = Array.from({ length: flips }, () => Math.floor(pick() * 30));
    if (scene.withdraws && pick() < 0.5) {
      bookingRow().paid = false;
      trace.push("the assessment starts unpaid");
    }
    const office = async () => {
      for (const turns of flipWaits) {
        await wait(turns);
        const to = bookingRow().paid !== true;
        const answer = await setBookingPaid("c1", to);
        trace.push(`the assessment marked ${to ? "paid" : "unpaid"} ${answer.ok ? "" : `(refused: ${answer.error})`}`);
      }
    };
    hush();
    try {
      await Promise.all([Promise.all(seatPresses.map((press) => press())).then(() => (pressing = false)), coach(), office()]);
      await runAfter();
    } finally {
      unhush();
      setAfterQuery(null);
    }

    // ── what the records say ──
    const label = (inviteId: string) => scene.seats.find((s) => idOf(s) === inviteId)?.label ?? inviteId;
    const usedTimes = () => rowsOf("assessment_bookings").filter((b) => b.credit_status !== "unused").length;
    /** The lines of the $20 that came off two agreements, against the paid seats that had it off. */
    const twiceProblems = (had: Row[]): string[] => {
      const seats = honouredSeats({ bookingId: "c1", paid: had.map((i) => ({ id: String(i.id), paidAt: (i.paid_at as string | null) ?? null, creditBookingId: "c1" })) });
      const extra = new Set(seats?.extraInviteIds ?? []);
      const lines = rowsOf("payment_flags").filter((f) => f.kind === CREDIT_QUOTED_TWICE_KIND);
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
      return problems;
    };
    const paidNow = () => rowsOf("cohort_invites").filter((i) => i.status === "paid");
    if (!scene.withdraws) {
      const paid = paidNow();
      const unnamed = paid.filter((i) => i.credit_booking_id !== "c1").map((i) => i.id);
      if (unnamed.length > 0) return { ok: false, why: `a paid seat does not name its $20: ${unnamed.join()}`, trace };
      const problems = twiceProblems(paid);
      const used = usedTimes();
      if (paid.length > 0 && used !== 1) problems.push(`the $20 is used ${used} times`);
      return { ok: problems.length === 0, why: problems.join("; "), trace };
    }

    // A seed that withdrew the $20. First, what holds whenever the
    // assessment's payment last changed.
    const goneLinesOf = (inviteId: string) => rowsOf("payment_flags").filter((f) => f.kind === CREDIT_WITHDRAWN_KIND && f.ref === creditWithdrawnRef("c1", inviteId));
    const always = (): string[] => {
      const problems: string[] = [];
      const paid = paidNow();
      const paidIds = new Set(paid.map((i) => String(i.id)));
      for (const kind of LINE_KINDS) {
        const names = rowsOf("payment_flags").filter((f) => f.kind === kind).map((f) => String(f.ref));
        if (new Set(names).size !== names.length) problems.push("two lines share one name");
      }
      for (const line of rowsOf("payment_flags").filter((f) => LINE_KINDS.includes(String(f.kind)) && !f.resolved_at)) {
        const seat = creditLineOf(String(line.ref))?.inviteId ?? "";
        if (!paidIds.has(seat)) problems.push(`an open line on a seat that is not paid (${label(seat)}, ${line.kind === CREDIT_WITHDRAWN_KIND ? "a withdrawn $20" : "two agreements"})`);
      }
      for (const seat of paid.filter((i) => i.credit_booking_id !== "c1")) {
        const own = goneLinesOf(String(seat.id));
        if (own.length !== 1) problems.push(`a paid seat names no $20 and has ${own.length} lines for a withdrawn $20 (${label(String(seat.id))})`);
        else if (creditWithdrawnMark(own[0].detail as string | null) === "setAside") problems.push(`a paid seat's line for a withdrawn $20 is set aside (${label(String(seat.id))})`);
      }
      const used = usedTimes();
      if (used > 1 || (used !== 1 && paid.some((i) => i.credit_booking_id === "c1"))) problems.push(`the $20 is used ${used} times`);
      return problems;
    };
    const first = always();
    if (first.length > 0) return { ok: false, why: first.join("; "), trace };

    // Then one more mark taken back, alone: the lines are worked out from
    // the records as they now stand. A seat that is not paid is marked
    // first.
    hush();
    try {
      const seat = scene.seats[0];
      if (rowOf(seat.cohortId, seat.pid).status !== "paid") await adminMarkInvitePaid(seat.cohortId, idOf(seat));
      await adminMarkInviteUnpaid(seat.cohortId, idOf(seat));
      await runAfter();
    } finally {
      unhush();
    }
    trace.push(`${scene.seats[0].label}: one more mark taken back, alone`);
    const problems = always();
    const stands = bookingRow().status === "completed" && bookingRow().paid === true;
    const paid = paidNow();
    const onWithdrawn = paid.filter((i) => i.credit_booking_id !== "c1");
    for (const seat of onWithdrawn) {
      const own = goneLinesOf(String(seat.id))[0];
      if (!own) continue;
      const mark = creditWithdrawnMark(own.detail as string | null);
      if (stands && !(own.resolved_at && mark === "stands")) problems.push(`the assessment stands, and the line of a seat paid while it was withdrawn is not closed for that (${label(String(seat.id))})`);
      if (!stands && (own.resolved_at || mark !== null)) problems.push(`the $20 is withdrawn, and the line of a seat paid on it is not open (${label(String(seat.id))})`);
    }
    // While the assessment stands, the seats paid on the withdrawn $20 had
    // it off too.
    problems.push(...twiceProblems(paid.filter((i) => i.credit_booking_id === "c1" || stands)));
    return { ok: problems.length === 0, why: problems.join("; "), trace };
  };

  // ── presses held by hand ──
  type Query = { table: string; op: string; payload: Row | Row[] | null };
  const holds: { step: (query: Query) => Promise<void> }[] = [];
  /**
   * Holds the press whose query `when` picks, right after that query is
   * answered, until release(). `log` is every query since the hold was set.
   */
  const holdAt = (when: (log: Query[]) => boolean) => {
    let release!: () => void;
    let reached!: () => void;
    const released = new Promise<void>((go) => (release = go));
    const at = new Promise<void>((go) => (reached = go));
    const log: Query[] = [];
    let waiting = true;
    holds.push({
      step: async (query) => {
        if (!waiting) return;
        log.push(query);
        if (!when(log)) return;
        waiting = false;
        reached();
        await released;
      },
    });
    return { at, release };
  };
  /** A scene with no seed: the presses fall where the holds put them. */
  const byHand = (tables: Tables) => {
    setTables(tables);
    mail.sent = [];
    holds.length = 0;
    setAfterQuery(async (table, op, payload) => {
      for (const hold of [...holds]) await hold.step({ table, op, payload });
    });
  };
  /** The last queries, oldest first, each as "table:op". */
  const endsWith = (...tail: string[]) => (log: Query[]) =>
    tail.length <= log.length && tail.every((q, i) => `${log[log.length - tail.length + i].table}:${log[log.length - tail.length + i].op}` === q);
  const seatId = (seat: Seat) => String(rowOf(seat.cohortId, seat.pid).id);
  const mark = (seat: Seat) => adminMarkInvitePaid(seat.cohortId, seatId(seat));
  const unmark = (seat: Seat) => adminMarkInviteUnpaid(seat.cohortId, seatId(seat));
  const isPaid = (seat: Seat) => rowOf(seat.cohortId, seat.pid).status === "paid";
  const twiceLine = (seat: Seat) => rowsOf("payment_flags").find((f) => f.kind === CREDIT_QUOTED_TWICE_KIND && f.ref === creditQuotedTwiceRef("c1", seatId(seat)));
  const goneLine = (seat: Seat) => rowsOf("payment_flags").find((f) => f.kind === CREDIT_WITHDRAWN_KIND && f.ref === creditWithdrawnRef("c1", seatId(seat)));
  const aside = (line: Row | undefined) => creditLineSetAside(line?.detail as string | null | undefined);
  /** The open lines, of either kind, whose seat is not paid: there should be none. */
  const openOnUnpaid = () =>
    rowsOf("payment_flags")
      .filter((f) => LINE_KINDS.includes(String(f.kind)) && !f.resolved_at)
      .filter((f) => rowsOf("cohort_invites").find((i) => i.id === creditLineOf(String(f.ref))?.inviteId)?.status !== "paid")
      .map((f) => `${f.kind} ${f.ref}`);
  const [anaA, anaB, benA] = SEATS;

  {
    // A set-aside written late, onto a line that was opened again (fix
    // round 132d). Ana's Winter B seat is the later of two paid seats, and
    // the coach has checked its line. Its mark is taken back: that press
    // reads the line closed, works out that it is to be set aside, and is
    // held there. Meanwhile Ben's mark sets the line aside, and Ana's Winter
    // B seat, marked again, has it opened again. Then the press that was
    // held writes. Before, its write did not ask whether the line was still
    // closed: the mark went onto the open line, and every later count
    // passed over a line with the mark. Its seat's mark taken back once
    // more, the line stayed open on a seat that was not paid, for good.
    byHand(start);
    let checked = false;
    let setAside = false;
    let openAgain = false;
    let afterLateWrite: Row = {};
    hush();
    try {
      await mark(anaA);
      await mark(anaB);
      checked = await closePaymentFlag(anaB.cohortId, String(twiceLine(anaB)?.id));
      const read = holdAt(endsWith("payment_flags:select", "payment_flags:select", "cohort_invites:select"));
      const takenBack = unmark(anaB);
      await read.at;
      await mark(benA);
      setAside = Boolean(twiceLine(anaB)?.resolved_at) && aside(twiceLine(anaB));
      await mark(anaB);
      openAgain = !twiceLine(anaB)?.resolved_at && !aside(twiceLine(anaB));
      const written = holdAt(endsWith("payment_flags:update"));
      read.release();
      await written.at;
      afterLateWrite = { ...twiceLine(anaB) };
      await unmark(anaB);
      written.release();
      await takenBack;
      await runAfter();
    } finally {
      unhush();
      setAfterQuery(null);
    }
    check("a line checked, set aside by another press and opened again, while a mark taken back is held with its set-aside worked out", checked && setAside && openAgain, { checked, setAside, openAgain });
    check("the set-aside held back does not land on the line now that it is open (it did, and left the mark on an open line)", !afterLateWrite.resolved_at && !aside(afterLateWrite), afterLateWrite);
    check("…and with that seat's mark taken back once more, no line is open on a seat that is not paid (its line stayed open for good)", !isPaid(anaB) && openOnUnpaid().length === 0 && Boolean(twiceLine(anaB)?.resolved_at), { open: openOnUnpaid(), line: twiceLine(anaB) });
    check("…while the other later seat keeps its line, the only one open", isPaid(benA) && !twiceLine(benA)?.resolved_at && rowsOf("payment_flags").filter((f) => LINE_KINDS.includes(String(f.kind)) && !f.resolved_at).length === 1, rowsOf("payment_flags").filter((f) => LINE_KINDS.includes(String(f.kind))));

    // The plan's own rule: a line that carries the mark and reads open is
    // closed again; one that is closed is left as it is.
    const marked = { id: "f1", ref: creditQuotedTwiceRef("c1", "s1"), detail: JSON.stringify({ sameCohort: true, setAside: true }) };
    const plan = (resolved_at: string | null) => planCreditTwiceLines({ bookingId: "c1", extraSeats: [], lines: [{ ...marked, resolved_at }] }).setAside;
    check("a line set aside that reads open, on a seat that is no paid seat after the first, is closed again (it was passed over)", plan(null).length === 1 && plan(null)[0].open === true && plan(null)[0].id === "f1", plan(null));
    check("…and one set aside and closed is left alone", plan("2026-12-01T00:00:00.000Z").length === 0, plan("2026-12-01T00:00:00.000Z"));
  }

  {
    // More than three passes (fix round 132d). Ben's mark works the lines
    // out again after each pass that wrote something, and it stopped after
    // three. Here each of its passes is overtaken. The first writes Ben's
    // line. Ana's Winter B seat turns paid, and the second writes hers. Her
    // mark is then taken back: the third pass reads her seat not paid, works
    // out that her line is to be set aside, and is held. Her mark taken back
    // finishes, she is marked again and her line is open again, as the held
    // pass read it. That pass then writes: her line is closed and set aside
    // on a paid seat after the first. Only a fourth pass sees it. Before,
    // there was none, and the line stayed closed until that $20's next mark.
    byHand(start);
    const flipped = (paid: boolean) => (log: Query[]) => {
      const last = log[log.length - 1];
      const status = (last.payload as Row | null)?.status;
      return last.table === "cohort_invites" && last.op === "update" && typeof status === "string" && (status === "paid") === paid;
    };
    let asRead = false;
    hush();
    try {
      await mark(anaA);
      const firstPass = holdAt(endsWith("payment_flags:insert"));
      const bens = mark(benA);
      await firstPass.at;
      const turnedPaid = holdAt(flipped(true));
      const anas = mark(anaB);
      await turnedPaid.at;
      const secondPass = holdAt(endsWith("payment_flags:insert"));
      firstPass.release();
      await secondPass.at;
      turnedPaid.release();
      await anas;
      const turnedUnpaid = holdAt(flipped(false));
      const anasBack = unmark(anaB);
      await turnedUnpaid.at;
      const thirdPass = holdAt(endsWith("payment_flags:select", "payment_flags:select", "cohort_invites:select"));
      secondPass.release();
      await thirdPass.at;
      const before = { ...twiceLine(anaB) };
      turnedUnpaid.release();
      await anasBack;
      await mark(anaB);
      asRead = !before.resolved_at && !twiceLine(anaB)?.resolved_at && twiceLine(anaB)?.detail === before.detail;
      thirdPass.release();
      await bens;
      await runAfter();
    } finally {
      unhush();
      setAfterQuery(null);
    }
    check("a mark whose third pass is held with a set-aside worked out, while that line's seat has its mark taken back and made again: the line reads as the pass read it", asRead && isPaid(anaB) && isPaid(benA), twiceLine(anaB));
    check("…the mark works the lines out a fourth time: each of the two later seats has its line open (after three passes one stayed closed, set aside)", !twiceLine(anaB)?.resolved_at && !aside(twiceLine(anaB)) && !twiceLine(benA)?.resolved_at && !twiceLine(anaA), { anaB: twiceLine(anaB), benA: twiceLine(benA) });
  }

  // A seat marked and its mark taken back at the same moment, from two
  // tabs, on a $20 that was withdrawn (fix round 132d). The mark writes the
  // seat's "unpaid or refunded" line as one of its last steps. Before, it
  // wrote that line whatever the seat's row read by then: the mark taken
  // back had come and gone, and the line stayed open on a seat that was not
  // paid.
  const atOnce = async (prior: boolean, where: "right after the seat turns paid" | "just before the line is written") => {
    byHand(start);
    bookingRow().paid = false;
    hush();
    try {
      if (prior) {
        await mark(anaA);
        await unmark(anaA);
      }
      let when: (log: Query[]) => boolean = (log) => {
        const last = log[log.length - 1];
        return last.table === "cohort_invites" && last.op === "update" && (last.payload as Row | null)?.status === "paid";
      };
      if (where === "just before the line is written") {
        // Counted on a run of the same mark alone: the query before its
        // first write of a line.
        const before = snapshot();
        const asked: Query[] = [];
        holds.push({ step: async (query) => void asked.push(query) });
        await mark(anaA);
        const firstWrite = asked.findIndex((q) => q.table === "payment_flags" && q.op !== "select");
        byHand(before);
        when = (log) => firstWrite > 0 && log.length === firstWrite;
      }
      const held = holdAt(when);
      const marking = mark(anaA);
      await held.at;
      const back = await unmark(anaA);
      held.release();
      const marked = await marking;
      await runAfter();
      return { both: marked.ok && back.ok, paid: isPaid(anaA), open: openOnUnpaid(), line: goneLine(anaA) };
    } finally {
      unhush();
      setAfterQuery(null);
    }
  };
  for (const where of ["right after the seat turns paid", "just before the line is written"] as const) {
    const fresh = await atOnce(false, where);
    check(`a seat on a withdrawn $20, its mark held ${where} while the mark is taken back: no line is open on it (its line was written open)`, fresh.both && !fresh.paid && fresh.open.length === 0 && !(fresh.line && !fresh.line.resolved_at), fresh);
    if (where === "right after the seat turns paid") check("…the seat's row is read again just before the write, so no line is written at all", fresh.line === undefined, fresh.line);
    const again = await atOnce(true, where);
    check(`…and the same with the seat's line there already, set aside by an earlier mark taken back: it is not opened again (it was)`, again.both && !again.paid && again.open.length === 0 && Boolean(again.line?.resolved_at) && creditWithdrawnMark(again.line?.detail as string | null) === "setAside", again);
  }

  {
    // A mark taken back closes the seat's line for a withdrawn $20 whatever
    // it read (fix round 132d). Ana's Winter A seat was paid on a withdrawn
    // $20; the assessment was paid for again and Ben's mark closed her line
    // for that. The assessment is marked unpaid once more. Ben's mark is
    // taken back: that press works out that her line is to open again, and
    // is held. Her own mark is taken back: that press reads her line closed,
    // and is held. The first press opens the line; then hers writes. Before,
    // a line read closed was only given the set-aside mark, so it stayed
    // open on a seat that was not paid.
    byHand(start);
    bookingRow().paid = false;
    let closedForStanding = false;
    let openedAgain = false;
    hush();
    try {
      await mark(anaA);
      await setBookingPaid("c1", true);
      await mark(benA);
      closedForStanding = Boolean(goneLine(anaA)?.resolved_at) && creditWithdrawnMark(goneLine(anaA)?.detail as string | null) === "stands";
      await setBookingPaid("c1", false);
      const counted = holdAt(endsWith("payment_flags:select", "payment_flags:select", "assessment_bookings:select", "cohort_invites:select", "cohort_invites:select"));
      const benBack = unmark(benA);
      await counted.at;
      const read = holdAt(endsWith("payment_flags:select"));
      const anaBack = unmark(anaA);
      await read.at;
      counted.release();
      await benBack;
      openedAgain = Boolean(goneLine(anaA)) && !goneLine(anaA)?.resolved_at;
      read.release();
      await anaBack;
      await runAfter();
    } finally {
      unhush();
      setAfterQuery(null);
    }
    check("a line for a withdrawn $20, closed because the assessment stood, is opened again by one press while its seat's mark taken back is held having read it closed", closedForStanding && openedAgain, { closedForStanding, openedAgain });
    check("…and that mark taken back closes it whatever it read: no line is open on a seat that is not paid (it kept the line open)", !isPaid(anaA) && openOnUnpaid().length === 0 && Boolean(goneLine(anaA)?.resolved_at) && creditWithdrawnMark(goneLine(anaA)?.detail as string | null) === "setAside", { open: openOnUnpaid(), line: goneLine(anaA) });
  }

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
  const sceneAt = process.argv.indexOf("--scene");
  const only = sceneAt === -1 ? null : process.argv[sceneAt + 1];
  if (only !== null && !sceneOf(only)) throw new Error(`No such scene: ${only}. The scenes are ${SCENES.map((scene) => scene.name).join(", ")}.`);
  console.log("2. The seeds");
  if (one !== null) {
    const outcome = await runSeed(one, sceneOf(only ?? "3"));
    console.log(outcome.trace.map((line) => `    ${line}`).join("\n"));
    check(`seed ${one}, scene ${only ?? "3"}`, outcome.ok, outcome.why);
  } else {
    const asked = arg("--seeds");
    const from = arg("--from") ?? 1;
    let runs = 0;
    for (const scene of SCENES.filter((s) => only === null || s.name === only)) {
      const seeds = asked ?? SEEDS[scene.name];
      const bad: { seed: number; why: string }[] = [];
      let presses = 0;
      const all = [
        ...Array.from({ length: seeds }, (_, i) => from + i),
        ...ALSO.filter((also) => also.scene === scene.name && (also.seed < from || also.seed >= from + seeds)).map((also) => also.seed),
      ];
      for (const seed of all) {
        const outcome = await runSeed(seed, scene);
        presses += outcome.trace.length;
        if (!outcome.ok) bad.push({ seed, why: outcome.why });
      }
      runs += all.length;
      const what = `${scene.seats.length} seats${scene.withdraws ? ", the $20 withdrawn and made to stand again along the way" : ""}`;
      check(
        `scene ${scene.name} (${what}): ${all.length} seeds, ${presses} presses: every one ends with one line for each paid seat after the first, none on the seat paid first or on a seat that is not paid, and the $20 used once`,
        bad.length === 0,
        { failed: bad.length, first: bad.slice(0, 8) }
      );
    }
    console.log(`  ${runs} seeds in all`);
    // The same seed, the same run: a seed that fails can be run again.
    for (const scene of SCENES.filter((s) => only === null || s.name === only).filter((s) => s.name === "3" || s.name === "4w")) {
      const again = [await runSeed(7, scene), await runSeed(7, scene)].map((o) => o.trace.join("|"));
      check(`a seed runs the same way every time (scene ${scene.name})`, again[0] === again[1] && again[0].length > 0, again);
    }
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
