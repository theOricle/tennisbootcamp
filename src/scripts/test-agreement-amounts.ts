// Run: npx tsx src/scripts/test-agreement-amounts.ts   (also part of `npm test`)
//
// Backlog #2b: one amount, whoever asks. The e-transfer route is run whole
// (as in test-agreement-route.ts) over a table of households, and for each
// one four figures must agree:
//
//   the agreement's total        what the emailed agreement states;
//   the recorded total           what "I've sent it" answers is still due;
//   the rows' own amounts        what inviteAmountDue says afterwards for
//                                each player who owes (the dashboard's and
//                                the coach's figure), added up;
//   the card checkout's rule     creditsForSeats over the players who owe.
//
// The table: one to three players; each with a $20 of their own, typed with
// no record, or neither; none, one or two $20s on the account that name no
// player; the coach's invite rows already there for every player, for the
// last one only, or for none; the first player already paid or not.
// A player already paid is not in the agreement and takes no $20.
//
// Nothing leaves this process; sample people only (example.com).

import "./stub-server-only";
import { rowsOf, setTables } from "./stub-seat-db";
import { NextRequest, mail, runAfter, setSignedIn, type SentMail } from "./stub-route-run";
import { FILL_TIME_FIELD } from "../lib/botCheck";
import { moneyCAD } from "../lib/emailBodies";

process.env.RESEND_API_KEY = "stand-in";
process.env.BUSINESS_MAILING_ADDRESS = "1 Sample Street, Toronto, ON M0M 0M0";
process.env.BUSINESS_PHONE = "416-555-0100";
process.env.ETRANSFER_EMAIL = "pay@example.com";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) return;
  console.log(`  ✗ ${name}${detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
  failed++;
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
/** Households in the seeded run at the end (three players each). */
const RANDOM_HOUSEHOLDS = 170;
/** The wide seeded run (lapses, releases, late payments and withdrawals in any order): households for each seed. */
const WIDE_HOUSEHOLDS = 120;
const WIDE_SEEDS = [20261221, 127, 9041];
const HOLDER = { id: "u1", email: "holder@example.com" };
const soon = () => new Date(Date.now() + 6 * 3600 * 1000).toISOString();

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
  capacity_min: 3,
  capacity_max: 40,
  visibility: "public",
  status: "inviting",
  invite_hold_hours: 48,
  makeup_max_weeks: 2,
  credit_followup: false,
  payment_mode: "etransfer",
  created_at: "2026-11-01T00:00:00.000Z",
};

type Kind = "own" | "none" | "typed";
type Rows = "no rows" | "invited" | "last invited";
type Case = { kinds: Kind[]; accountCredits: number; invites: Rows; paid: boolean };

const NAMES = ["Ana Reyes", "Ben Reyes", "Cy Reyes"];

function cases(): Case[] {
  const out: Case[] = [];
  const kinds: Kind[] = ["own", "none", "typed"];
  const mixes = (n: number): Kind[][] => (n === 0 ? [[]] : mixes(n - 1).flatMap((m) => kinds.map((k) => [...m, k])));
  for (const n of [1, 2, 3]) {
    for (const mix of mixes(n)) {
      for (const accountCredits of [0, 1, 2]) {
        // "last invited" is left out when the first player is typed with no
        // record: which row such a player lands on is the row-matching
        // rule's business, not the amount's.
        for (const invites of (n > 1 && mix[0] !== "typed" ? ["no rows", "invited", "last invited"] : ["no rows", "invited"]) as Rows[]) {
          for (const paid of n > 1 ? [false, true] : [false]) out.push({ kinds: mix, accountCredits, invites, paid });
        }
      }
    }
  }
  return out;
}

const label = (c: Case) =>
  `${c.kinds.join("+")}; ${c.accountCredits} on the account; ${c.invites}${c.paid ? "; first player paid" : ""}`;

function setUp(c: Case) {
  const pid = (i: number) => (c.kinds[i] === "typed" ? null : `p${i + 1}`);
  const booking = (id: string, participant: string | null, created: string) => ({
    id,
    user_id: HOLDER.id,
    participant_id: participant,
    email: HOLDER.email,
    name: "Dana Reyes",
    status: "completed",
    paid: true,
    credit_status: "unused",
    created_at: created,
  });
  const invites: Record<string, unknown>[] = [];
  c.kinds.forEach((_, i) => {
    const isPaid = c.paid && i === 0;
    const invited = c.invites === "invited" || (c.invites === "last invited" && i === c.kinds.length - 1);
    if (!invited && !isPaid) return;
    invites.push({
      id: `i${i + 1}`,
      cohort_id: "et",
      email: HOLDER.email,
      status: isPaid ? "paid" : "invited",
      token: `t${i + 1}`,
      expires_at: soon(),
      invited_at: `2026-11-2${i}T10:00:00.000Z`,
      payment_method: isPaid ? "etransfer" : null,
      payment_note: null,
      paid_at: isPaid ? "2026-11-25T10:00:00.000Z" : null,
      participant_id: pid(i),
      player_name: NAMES[i],
      user_id: HOLDER.id,
    });
  });
  setTables({
    cohorts: [cohortRow],
    cohort_invites: invites,
    enrollments: [],
    participants: c.kinds
      .map((kind, i) => (kind === "typed" ? null : { id: `p${i + 1}`, account_id: HOLDER.id, full_name: NAMES[i], relationship: "self", is_minor: false, age_band: "adult", created_at: `2026-10-0${i + 1}T00:00:00.000Z` }))
      .filter((p): p is NonNullable<typeof p> => p !== null),
    assessment_bookings: [
      ...c.kinds.flatMap((kind, i) => (kind === "own" ? [booking(`own-${i + 1}`, `p${i + 1}`, `2026-11-0${i + 1}T00:00:00.000Z`)] : [])),
      ...Array.from({ length: c.accountCredits }, (_, k) => booking(`acct-${k + 1}`, null, `2026-11-1${k}T00:00:00.000Z`)),
    ],
    cohort_sessions: [],
    seat_holds: [],
    payment_flags: [],
    submission_limits: [],
  });
  mail.sent = [];
  mail.refuse = null;
  mail.onSend = null;
  return {
    meta: {
      contactEmail: HOLDER.email,
      contactPhone: "416-555-0199",
      accountName: "Dana Reyes",
      participantName: NAMES[0],
      participantDob: "1990-05-01",
      consentSignedName: "Dana Reyes",
      consentAgreed: true,
      participants: c.kinds.map((_, i) => ({ name: NAMES[i], dob: "1990-05-01", ...(pid(i) ? { participantId: pid(i) } : {}) })),
    },
    pid,
  };
}

const isAgreement = (m: SentMail) => m.subject.startsWith("Your Tennis Bootcamp agreement");
const totalIn = (text: string) => /Total you pay us: (\$[\d.,]+)\./.exec(text)?.[1] ?? null;

async function main() {
  const { POST } = await import("../app/api/enroll/etransfer/route");
  const { inviteAmountDue } = await import("../lib/cohortActions");
  const { creditsForSeats } = await import("../lib/assessmentCredit");
  const { getCohortById } = await import("../lib/cohortsDb");
  let address = 0;
  const send = async (body: Record<string, unknown>) => {
    const res = await quiet(() =>
      POST(
        new NextRequest("http://localhost/api/enroll/etransfer", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${address}` },
          body: JSON.stringify({ ...body, [FILL_TIME_FIELD]: 60000 }),
        })
      )
    );
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    await quiet(() => runAfter());
    return { status: res.status, json };
  };

  setSignedIn(HOLDER);
  const table = cases();
  console.log(`One amount over ${table.length} households`);
  let ran = 0;
  for (const c of table) {
    address = (address % 250) + 1;
    const { meta, pid } = setUp(c);
    const owing = c.kinds.map((_, i) => i).filter((i) => !(c.paid && i === 0));
    // The card checkout's rule, over the players who owe, before anything is held.
    const cardCredits = await quiet(() => creditsForSeats({ accountId: HOLDER.id, seats: owing.map(pid) }));
    const cardRule = owing.length * PRICE - cardCredits.reduce((sum, credit) => sum + (credit?.creditCents ?? 0), 0);

    const step = await send({ stage: "agreement", cohortId: "et", enrollmentMeta: meta });
    const sent = await send({ cohortId: "et", enrollmentMeta: meta });
    const name = label(c);
    check(`${name}: both calls answer`, step.status === 200 && sent.status === 200, { step, sent });
    if (step.status !== 200 || sent.status !== 200) continue;
    ran++;

    const recorded = sent.json.dueCents as number;
    const agreements = mail.sent.filter(isAgreement);
    const agreed = agreements.length > 0 ? totalIn(agreements[agreements.length - 1].text) : null;
    const cohort = await getCohortById("et");
    let rowsSay = 0;
    const open = rowsOf("cohort_invites").filter((i) => i.cohort_id === "et" && i.status === "invited");
    for (const row of open) {
      rowsSay += (await quiet(() => inviteAmountDue(row as Parameters<typeof inviteAmountDue>[0], cohort as NonNullable<typeof cohort>))).amountDueCents;
    }
    check(`${name}: one open row for each player who owes`, open.length === owing.length, open.length);
    check(`${name}: the recorded total is the card checkout's rule`, recorded === cardRule, { recorded, cardRule });
    check(`${name}: the agreement states that total`, agreed === moneyCAD(cardRule), { agreed, cardRule: moneyCAD(cardRule) });
    check(`${name}: one agreement for the sign-up`, agreements.length === 1, agreements.length);
    check(`${name}: the rows' own amounts add up to it`, rowsSay === cardRule, { rowsSay, cardRule });
    check(`${name}: the agreement step told the page the same amount`, step.json.dueCents === cardRule && step.json.dueCreditCents === sent.json.dueCreditCents, step.json);
    check(`${name}: both steps say the same about who is paid`, JSON.stringify(step.json.paidPlayers) === JSON.stringify(c.kinds.map((_, i) => c.paid && i === 0)) && JSON.stringify(step.json.paidPlayers) === JSON.stringify(sent.json.paidPlayers), [step.json.paidPlayers, sent.json.paidPlayers]);
    const text = agreements.length > 0 ? agreements[agreements.length - 1].text : "";
    check(`${name}: the agreement names the players who owe, and only them`, c.kinds.every((_, i) => text.includes(NAMES[i]) === owing.includes(i)), text.slice(0, 300));
    // Nothing the request left behind holds a $20 for a player who is paid.
    const paidRowIds = rowsOf("cohort_invites").filter((i) => i.status === "paid").map((i) => i.id);
    check(`${name}: a paid player's seat reserves no $20`, rowsOf("seat_holds").every((h) => h.status !== "held" || !paidRowIds.includes(h.invite_id)), rowsOf("seat_holds"));
  }
  console.log(`  ran ${ran} of ${table.length}`);
  check("every household in the table ran", ran === table.length, ran);

  // ── Sign-ups made one after the other ─────────────────────────────────────
  // A household's players sign up in separate requests, the coach marking
  // some paid in between. An earlier sign-up keeps the $20 it reserved, and
  // a later one is weighed against what is left. Every surface must state
  // the same amount for each player: the payment step (the agreement step's
  // answer), the agreement, the record ("I've sent it"'s answer), the
  // instructions email, the dashboard's figure, the coach's amount due, and
  // the receipt the coach's "mark paid" sends.
  const { adminMarkInvitePaid, inviteAmountDueCents } = await import("../lib/cohortActions");
  const isInstructions = (m: SentMail) => /send your e-transfer/i.test(m.subject);
  const PIDS = ["p1", "p2", "p3"];
  type Credit = { id: string; names: string | null };
  /** The plain rule, kept here on its own: a player takes a free $20 that names them, else a free one that names nobody. */
  // A child whose $20 was withdrawn after their agreement took it off keeps
  // that amount with no $20 behind it (`kept`, fix round 132b).
  const book = { free: [] as Credit[], took: new Map<string, Credit | null>(), kept: new Set<string>() };
  const take = (pid: string) => {
    const credit = book.free.find((c) => c.names === pid) ?? book.free.find((c) => c.names === null) ?? null;
    if (credit) book.free = book.free.filter((c) => c !== credit);
    book.took.set(pid, credit);
    return PRICE - (credit ? 2000 : 0);
  };
  const dueOf = (pid: string) => PRICE - (book.took.get(pid) || book.kept.has(pid) ? 2000 : 0);
  let stamp = 0;
  const seen = new Set<string>();
  const household = (players: number, credits: (string | null)[]) => {
    book.free = credits.map((names, k) => ({ id: `c${k + 1}`, names }));
    book.took = new Map();
    book.kept = new Set();
    seen.clear();
    stamp = 0;
    setTables({
      cohorts: [{ ...cohortRow, capacity_min: 30 }],
      cohort_invites: [],
      enrollments: [],
      participants: PIDS.slice(0, players).map((id, i) => ({ id, account_id: HOLDER.id, full_name: NAMES[i], relationship: i === 0 ? "self" : "child", is_minor: false, age_band: "adult", created_at: `2026-10-0${i + 1}T00:00:00.000Z` })),
      assessment_bookings: credits.map((names, k) => ({ id: `c${k + 1}`, user_id: HOLDER.id, participant_id: names, email: HOLDER.email, name: "Dana Reyes", status: "completed", paid: true, credit_status: "unused", created_at: `2026-11-1${k}T00:00:00.000Z` })),
      cohort_sessions: [],
      seat_holds: [],
      payment_flags: [],
      submission_limits: [],
    });
    mail.sent = [];
  };
  /** Each open row, as the dashboard and the coach's page read it, against the plain rule. */
  const rowsAgree = async (name: string) => {
    const cohort = (await getCohortById("et")) as NonNullable<Awaited<ReturnType<typeof getCohortById>>>;
    for (const row of rowsOf("cohort_invites").filter((i) => i.status === "invited")) {
      const pid = String(row.participant_id);
      const dashboard = (await quiet(() => inviteAmountDue(row as Parameters<typeof inviteAmountDue>[0], cohort))).amountDueCents;
      const coach = await quiet(() => inviteAmountDueCents(row as Parameters<typeof inviteAmountDueCents>[0], cohort));
      check(`${name}: the dashboard and the coach's page read ${pid}'s amount`, dashboard === dueOf(pid) && coach === dueOf(pid), { pid, dashboard, coach, rule: dueOf(pid) });
    }
  };
  /** One sign-up for these players, both calls; every figure it states against the plain rule. */
  const signUp = async (name: string, who: number[], byRule = true) => {
    address = (address % 250) + 1;
    mail.sent = [];
    let expected = byRule ? who.map((i) => take(PIDS[i])).reduce((a, b) => a + b, 0) : 0;
    const meta = {
      contactEmail: HOLDER.email,
      contactPhone: "416-555-0199",
      accountName: "Dana Reyes",
      participantName: NAMES[who[0]],
      participantDob: "1990-05-01",
      consentSignedName: "Dana Reyes",
      consentAgreed: true,
      participants: who.map((i) => ({ name: NAMES[i], dob: "1990-05-01", participantId: PIDS[i] })),
    };
    const step = await send({ stage: "agreement", cohortId: "et", enrollmentMeta: meta });
    const sent = await send({ cohortId: "et", enrollmentMeta: meta });
    check(`${name}: both calls answer`, step.status === 200 && sent.status === 200, { step, sent });
    // Without the plain rule (the wide seeded run): the payment step's own
    // figure is the one every other surface is held to.
    if (!byRule) expected = Number(step.json.dueCents);
    // Sign-ups are minutes apart: each new row gets its own time, in order.
    stamp++;
    rowsOf("cohort_invites").filter((i) => !seen.has(String(i.id))).forEach((row, k) => {
      seen.add(String(row.id));
      row.invited_at = new Date(Date.parse("2026-12-01T10:00:00.000Z") + stamp * 60000 + k * 1000).toISOString();
    });
    const agreements = mail.sent.filter(isAgreement);
    const agreed = agreements.length > 0 ? totalIn(agreements[agreements.length - 1].text) : null;
    check(`${name}: the payment step says the amount`, step.json.dueCents === expected, { step: step.json.dueCents, expected });
    check(`${name}: the agreement states it`, agreements.length === 1 && agreed === moneyCAD(expected), { agreed, expected: moneyCAD(expected), n: agreements.length });
    check(`${name}: the record says it`, sent.json.dueCents === expected, { sent: sent.json.dueCents, expected });
    if (who.length === 1) {
      const told = mail.sent.filter(isInstructions);
      const text = told[0]?.text ?? "";
      check(`${name}: the instructions email says it`, told.length === 1 && text.includes(moneyCAD(expected)) && (expected !== PRICE || !text.includes(moneyCAD(PRICE - 2000))), { n: told.length, expected: moneyCAD(expected), text: text.slice(0, 400) });
    }
    if (byRule) await rowsAgree(name);
  };
  /** What the coach's screen shows for one row, whatever its state. */
  const coachSays = async (row: Record<string, unknown>) => {
    const cohort = (await getCohortById("et")) as NonNullable<Awaited<ReturnType<typeof getCohortById>>>;
    return quiet(() => inviteAmountDueCents(row as Parameters<typeof inviteAmountDueCents>[0], cohort));
  };
  const rowOf = (pid: string) => rowsOf("cohort_invites").find((i) => i.participant_id === pid) as Record<string, unknown>;
  /** A hold's time runs out (and, with `both`, its invitation's, which shares that time). */
  const lapseHold = (pid: string, both: boolean) => {
    const row = rowOf(pid);
    const past = new Date(Date.now() - 60_000).toISOString();
    for (const hold of rowsOf("seat_holds").filter((h) => h.invite_id === row.id && h.status === "held")) hold.expires_at = past;
    if (both) row.expires_at = past;
  };
  /**
   * The coach marks a transfer received, late or not: the receipt must state
   * what the coach's screen showed for that row just before. Answers the
   * amount on the receipt.
   */
  const markAsShown = async (name: string, pid: string) => {
    const row = rowOf(pid);
    const shown = await coachSays(row);
    mail.sent = [];
    const result = await quiet(() => adminMarkInvitePaid("et", String(row.id)));
    await quiet(() => runAfter());
    const receipts = mail.sent.filter((m) => !isAgreement(m) && !isInstructions(m));
    const stated = receipts.some((m) => m.text.includes(moneyCAD(PRICE - 2000))) ? PRICE - 2000 : receipts.some((m) => m.text.includes(moneyCAD(PRICE))) ? PRICE : null;
    check(`${name}: ${pid}'s receipt states what the coach's screen showed`, result.ok && result.receipt?.status === "sent" && stated === shown, { result, shown, stated });
    return stated;
  };
  /** The coach marks one player's e-transfer received: the receipt states the amount, and the rest still agree. */
  const markPaid = async (name: string, pid: string) => {
    const row = rowsOf("cohort_invites").find((i) => i.status === "invited" && i.participant_id === pid);
    if (!row) return check(`${name}: ${pid} has an open row to mark paid`, false);
    mail.sent = [];
    const result = await quiet(() => adminMarkInvitePaid("et", String(row.id)));
    await quiet(() => runAfter());
    const receipt = mail.sent.find((m) => m.text.includes(moneyCAD(dueOf(pid))) && !isAgreement(m) && !isInstructions(m));
    check(`${name}: ${pid}'s receipt states the amount`, result.ok && result.receipt?.status === "sent" && Boolean(receipt) && (dueOf(pid) !== PRICE || !mail.sent.some((m) => m.text.includes(moneyCAD(PRICE - 2000)))), { result, expected: moneyCAD(dueOf(pid)), texts: mail.sent.map((m) => m.text.slice(0, 200)) });
    // Which $20 of two alike is spent is the rule's own; whom it names is what counts.
    const paidPids = rowsOf("cohort_invites").filter((i) => i.status === "paid").map((i) => String(i.participant_id));
    const spent = rowsOf("assessment_bookings").filter((b) => b.credit_status !== "unused").map((b) => String(b.participant_id ?? "nobody")).sort().join();
    const ruled = paidPids.map((p) => book.took.get(p)).filter((c): c is Credit => Boolean(c)).map((c) => c.names ?? "nobody").sort().join();
    check(`${name}: the $20s marked used are the ones the paid players took off, and no other`, spent === ruled, { spent, ruled });
    await rowsAgree(name);
  };

  {
    const names = (n: number): (string | null)[][] => (n === 0 ? [[]] : names(n - 1).flatMap((m) => ["first", "second", null].map((k) => [...m, k])));
    const layouts = [0, 1, 2, 3].flatMap(names);
    let households = 0;
    const started = Date.now();
    for (const layout of layouts) {
      for (const order of [[0, 1], [1, 0]]) {
        for (const firstPaid of [false, true]) {
          const credits = layout.map((k) => (k === "first" ? PIDS[order[0]] : k === "second" ? PIDS[order[1]] : null));
          const name = `one after the other: ${NAMES[order[0]]} then ${NAMES[order[1]]}; $20s naming [${layout.map((k) => k ?? "nobody").join(", ")}]${firstPaid ? "; the first marked paid in between" : ""}`;
          household(2, credits);
          await signUp(`${name}; first sign-up`, [order[0]]);
          if (firstPaid) await markPaid(`${name}; in between`, PIDS[order[0]]);
          await signUp(`${name}; second sign-up`, [order[1]]);
          // Then the coach marks whoever still owes, the later sign-up first.
          await markPaid(`${name}; after`, PIDS[order[1]]);
          if (!firstPaid) await markPaid(`${name}; after`, PIDS[order[0]]);
          households++;
        }
      }
    }
    console.log(`Sign-ups one after the other: ${households} households, ${households * 2} sign-ups, ${((Date.now() - started) / 1000).toFixed(1)}s`);
  }

  // ── A $20 that stops counting between two sign-ups ────────────────────────
  // The first child's hold names a $20. Then the coach marks the assessment
  // behind it unpaid, or its card payment is refunded. The hold still names
  // it, but it is nobody's any more: the $20 that is left goes to the
  // earliest child, who was told the lower amount, and the later child is
  // quoted from what remains. Every surface must agree, for both children.
  {
    const { setBookingPaid } = await import("../lib/assessments");
    const { bookingReversalPatch } = await import("../lib/stripeOutcome");
    const heldCredit = (pid: string) => {
      const row = rowsOf("cohort_invites").find((i) => i.participant_id === pid);
      const hold = rowsOf("seat_holds").find((h) => h.status === "held" && h.invite_id === row?.id);
      return { hold, bookingId: hold?.credit_booking_id ? String(hold.credit_booking_id) : null };
    };
    /**
     * The plain rule after a $20 is gone: whoever had it is weighed again,
     * earliest first, for a $20 that is left. With none left, the amount
     * their agreement states still stands (fix round 132b; it went up to
     * the price): nothing is behind it, and nothing is marked used for it.
     */
    const reweigh = (pid: string) => {
      const had = Boolean(book.took.get(pid));
      book.took.set(pid, null);
      take(pid);
      if (had && !book.took.get(pid)) book.kept.add(pid);
    };
    /** The coach's open lines for a seat paid at its agreement's amount with a withdrawn $20. */
    const withdrawnLines = () => rowsOf("payment_flags").filter((f) => f.kind === "credit_withdrawn" && !f.resolved_at);
    const ways = {
      "marked unpaid by the coach": async (bookingId: string) => {
        const result = await quiet(() => setBookingPaid(bookingId, false));
        check("the coach's unpaid mark is written", result.ok, result);
      },
      "its card payment refunded": async (bookingId: string) => {
        // The write a refund makes (reverseBooking): the reversal rule's own patch, on the row.
        const row = rowsOf("assessment_bookings").find((b) => b.id === bookingId) as { status: string; paid: boolean };
        const patch = bookingReversalPatch(row, "refunded");
        check("a refund takes `paid` off a completed booking", patch !== null && patch.paid === false, patch);
        Object.assign(row, patch);
      },
    };
    const names = (n: number): (string | null)[][] => (n === 0 ? [[]] : names(n - 1).flatMap((m) => ["first", "second", null].map((k) => [...m, k])));
    let households = 0;
    let moved = 0;
    let stood = 0; // the first child kept the agreement's amount with no $20 left to take
    const started = Date.now();
    for (const [way, lapse] of Object.entries(ways)) {
      for (const layout of [1, 2, 3].flatMap(names)) {
        for (const order of [[0, 1], [1, 0]]) {
          const credits = layout.map((k) => (k === "first" ? PIDS[order[0]] : k === "second" ? PIDS[order[1]] : null));
          const name = `a $20 ${way}: ${NAMES[order[0]]} then ${NAMES[order[1]]}; $20s naming [${layout.map((k) => k ?? "nobody").join(", ")}]`;
          household(2, credits);
          await signUp(`${name}; first sign-up`, [order[0]]);
          const first = PIDS[order[0]];
          const { bookingId } = heldCredit(first);
          check(`${name}: the first child's hold names the $20 it was quoted with`, Boolean(bookingId) === Boolean(book.took.get(first)), { bookingId, rule: book.took.get(first) });
          if (!bookingId) continue; // no $20 for the first child: nothing to lapse
          await lapse(bookingId);
          reweigh(first);
          check(`${name}: the first child is still at the amount their agreement states`, dueOf(first) === PRICE - 2000);
          if (book.took.get(first)) moved++;
          await rowsAgree(`${name}; after the $20 stopped counting`);
          await signUp(`${name}; second sign-up`, [order[1]]);
          await markPaid(`${name}; after`, PIDS[order[1]]);
          await markPaid(`${name}; after`, first);
          check(`${name}: the $20 that stopped counting is never marked used`, rowsOf("assessment_bookings").find((b) => b.id === bookingId)?.credit_status === "unused");
          check(`${name}: the coach has a line for the first child's withdrawn $20 exactly when no other $20 took its place`, withdrawnLines().length === (book.kept.has(first) ? 1 : 0) && withdrawnLines().every((f) => f.player_name === NAMES[order[0]]), withdrawnLines());
          if (book.kept.has(first)) stood++;
          households++;
        }
      }
    }
    check("the table holds the cases themselves: the first child kept the lower amount on a second $20, many times, and with no $20 left, many times", moved >= 20 && stood >= 20, { moved, stood });
    console.log(`A $20 that stops counting between two sign-ups: ${households} households, ${((Date.now() - started) / 1000).toFixed(1)}s`);

    // Both children sign up first, and then a $20 is withdrawn. Nobody's
    // amount changes: a $20 named by the other child's live hold stays with
    // that hold, and a spare one, if any is left, goes to the child whose
    // $20 went. With no spare one, that child keeps the amount their
    // agreement states, nothing is marked used for it, and the coach gets a
    // line (fix round 132b; the child went up to the price).
    {
      let after = 0;
      let kept = 0;
      let spared = 0;
      let stoodAfter = 0; // the child whose $20 went kept the agreement's amount with none left to take
      const startedAfter = Date.now();
      for (const [way, lapse] of Object.entries(ways)) {
        for (const layout of [1, 2, 3].flatMap(names)) {
          for (const order of [[0, 1], [1, 0]]) {
            for (const whose of [0, 1]) {
              const credits = layout.map((k) => (k === "first" ? PIDS[order[0]] : k === "second" ? PIDS[order[1]] : null));
              const child = PIDS[order[whose]];
              const other = PIDS[order[1 - whose]];
              const name = `both signed up, then the ${whose === 0 ? "first" : "second"} child's $20 ${way}: ${NAMES[order[0]]} then ${NAMES[order[1]]}; $20s naming [${layout.map((k) => k ?? "nobody").join(", ")}]`;
              household(2, credits);
              await signUp(`${name}; first sign-up`, [order[0]]);
              await signUp(`${name}; second sign-up`, [order[1]]);
              const { bookingId } = heldCredit(child);
              if (!bookingId) continue; // that child had no $20 off: nothing to withdraw
              const otherBefore = dueOf(other);
              await lapse(bookingId);
              reweigh(child);
              check(`${name}: by the plain rule the other child's amount is as it was`, dueOf(other) === otherBefore);
              if (otherBefore === PRICE - 2000) kept++;
              check(`${name}: the child whose $20 went is still at the amount their agreement states`, dueOf(child) === PRICE - 2000);
              if (book.took.get(child)) spared++;
              if (book.kept.has(child)) stoodAfter++;
              await rowsAgree(`${name}; after the $20 went`);
              // The coach marks both paid, the other child first: each receipt states that child's amount.
              await markPaid(`${name}; after`, other);
              await markPaid(`${name}; after`, child);
              check(`${name}: the $20 that went is never marked used`, rowsOf("assessment_bookings").find((b) => b.id === bookingId)?.credit_status === "unused");
              check(`${name}: the coach has a line for that child's withdrawn $20 exactly when no other $20 took its place, and none for a $20 off two agreements`, withdrawnLines().length === (book.kept.has(child) ? 1 : 0) && withdrawnLines().every((f) => f.player_name === NAMES[order[whose]]) && !rowsOf("payment_flags").some((f) => f.kind === "credit_quoted_twice"), rowsOf("payment_flags"));
              after++;
            }
          }
        }
      }
      check("the table holds the cases themselves: the other child kept a $20 off through a sibling's withdrawal, a spare $20 went to the child who lost one, and a child with no spare one kept the agreement's amount", kept >= 20 && spared >= 20 && stoodAfter >= 20, { kept, spared, stoodAfter });
      console.log(`Both signed up, then a $20 withdrawn: ${after} households, ${((Date.now() - startedAfter) / 1000).toFixed(1)}s`);
    }

    // A hold's time runs out while the sign-up still shows as pending
    // (backlog #127). Both signed up, each with a $20 off, as their
    // agreements say. The first child's $20 is withdrawn, and the second
    // child's hold has run out while their row is still invited. The second
    // child's agreement names their own $20, which still stands: it stays
    // theirs. Before, the earlier child took it, and the second child's
    // amount went up from their agreement while their row still showed
    // pending. The first child, whose $20 went, is still shown what their
    // agreement states (fix round 132b: it read the price). Once the
    // invitation itself has lapsed the sign-up holds nothing, and the $20
    // that is left is quoted to the child still pending. The lapsed child
    // is still shown what their own agreement states (fix round 132a: it
    // read the price), since their $20 stands.
    {
      household(2, [null, null]);
      await signUp("a hold past its time, still pending; Ana", [0]);
      await signUp("a hold past its time, still pending; Ben", [1]);
      const ana = heldCredit("p1");
      const ben = heldCredit("p2");
      check("a hold past its time, still pending: each hold names its own $20", Boolean(ana.bookingId) && Boolean(ben.bookingId) && ana.bookingId !== ben.bookingId, { ana: ana.bookingId, ben: ben.bookingId });
      if (ana.bookingId) await ways["marked unpaid by the coach"](ana.bookingId);
      if (ben.hold) ben.hold.expires_at = new Date(Date.now() - 60_000).toISOString();
      check(
        `a hold past its time, still pending: Ben keeps ${moneyCAD(PRICE - 2000)}, as his agreement says, and Ana, whose $20 went, is still shown ${moneyCAD(PRICE - 2000)}, as hers says`,
        (await coachSays(rowOf("p1"))) === PRICE - 2000 && (await coachSays(rowOf("p2"))) === PRICE - 2000,
        { ana: await coachSays(rowOf("p1")), ben: await coachSays(rowOf("p2")) }
      );
      // The invitation's own time runs out too: the sign-up holds nothing now.
      rowOf("p2").expires_at = new Date(Date.now() - 60_000).toISOString();
      check(
        "…and once Ben's invitation has lapsed as well, Ana, whose sign-up still shows as pending, is shown the one $20 left, and Ben is still shown his own agreement's amount",
        (await coachSays(rowOf("p1"))) === PRICE - 2000 && (await coachSays(rowOf("p2"))) === PRICE - 2000,
        { ana: await coachSays(rowOf("p1")), ben: await coachSays(rowOf("p2")) }
      );
    }

    // A late transfer is receipted what its own agreement states (fix round
    // 132a; before, it read the price once a pending child had its $20). Two
    // $20s, both children sign up, each agreement with its own $20 off. Ben's
    // invitation lapses, or the coach releases the spot; then Ana's $20 is
    // withdrawn. Ben's own $20 still stands, so Ben is shown his agreement's
    // amount. Ana's own $20 is gone, and she is shown her agreement's amount
    // all the same (fix round 132b). Before, she was shown it only while the
    // one $20 left was unused, so the order of the marks set her amount: it
    // went up to the price when Ben's transfer was marked first. Now both
    // receipts are the agreements' amounts in either order. If Ana's is
    // marked first it uses the one $20 left, and the coach is then told it
    // came off two agreements; if not, hers uses none, and the coach is told
    // her $20 was withdrawn. Each receipt states what the coach's screen
    // showed just before. A hold whose time alone has run out, with the row
    // still pending, has lost nothing (backlog #127): that child keeps
    // their own.
    {
      const { adminReleaseHold } = await import("../lib/cohortActions");
      const losses = {
        "the hold lapses": async (pid: string) => lapseHold(pid, false),
        "the hold and its invitation lapse": async (pid: string) => lapseHold(pid, true),
        "the coach releases the spot": async (pid: string) => {
          const result = await quiet(() => adminReleaseHold("et", String(rowOf(pid).id)));
          check("the coach's release is written", result.ok, result);
        },
      };
      let late = 0;
      for (const [loss, lose] of Object.entries(losses)) {
        for (const [way, withdraw] of Object.entries(ways)) {
          for (const lateFirst of [true, false]) {
            const name = `a late transfer: Ana then Ben; ${loss} for Ben, then Ana's $20 ${way}; ${lateFirst ? "Ben's late transfer" : "Ana"} marked first`;
            household(2, [null, null]);
            await signUp(`${name}; Ana`, [0]);
            await signUp(`${name}; Ben`, [1]);
            const ana = heldCredit("p1");
            const ben = heldCredit("p2");
            await lose("p2");
            if (ana.bookingId) await withdraw(ana.bookingId);
            // Still pending (the hold's time alone ran out), Ben keeps his own $20.
            const benKeeps = loss === "the hold lapses";
            const [anaDue, benDue] = [PRICE - 2000, PRICE - 2000];
            check(`${name}: the screen shows Ana ${moneyCAD(anaDue)} and Ben ${moneyCAD(benDue)}`, (await coachSays(rowOf("p1"))) === anaDue && (await coachSays(rowOf("p2"))) === benDue, { ana: await coachSays(rowOf("p1")), ben: await coachSays(rowOf("p2")) });
            const stated = new Map<string, number | null>();
            for (const pid of lateFirst ? ["p2", "p1"] : ["p1", "p2"]) stated.set(pid, await markAsShown(name, pid));
            // Ana's own $20 is gone. Marked first while Ben's sign-up holds
            // nothing, hers uses the one $20 left, and Ben's then has it off
            // by his agreement: one $20 off both receipts. Otherwise Ben's
            // payment uses his own, and Ana's uses none.
            const anaUsesBens = !benKeeps && !lateFirst;
            check(`${name}: the receipts say Ana ${moneyCAD(anaDue)} and Ben ${moneyCAD(benDue)}, in either order (Ana's read ${moneyCAD(PRICE)} when no $20 was left for her)`, stated.get("p1") === anaDue && stated.get("p2") === benDue, [...stated]);
            const lines = rowsOf("payment_flags").filter((f) => f.kind === "credit_quoted_twice" && !f.resolved_at).length;
            check(`${name}: the coach is told a $20 came off two agreements only when the one $20 came off both receipts`, lines === (anaUsesBens ? 1 : 0), { lines, stated: [...stated] });
            const gone = withdrawnLines();
            check(`${name}: the coach is told Ana's $20 was withdrawn exactly when her receipt used none`, gone.length === (anaUsesBens ? 0 : 1) && gone.every((f) => f.player_name === "Ana Reyes"), gone);
            const used = rowsOf("assessment_bookings").filter((b) => b.credit_status !== "unused").map((b) => String(b.id));
            check(`${name}: one $20 is marked used, the one that was left`, used.length === 1 && used[0] === ben.bookingId && used[0] !== ana.bookingId, { used, ana: ana.bookingId, ben: ben.bookingId });
            late++;
          }
        }
      }
      console.log(`A late transfer on a lapsed or released hold: ${late} households`);
    }

    // The named case, by its figures: two $20s that name nobody.
    for (const [way, lapse] of Object.entries(ways)) {
      household(2, [null, null]);
      await signUp(`Ana then Ben, $20 A ${way}; Ana`, [0]);
      const { bookingId } = heldCredit("p1");
      if (bookingId) await lapse(bookingId);
      reweigh("p1");
      check(`Ana then Ben, $20 A ${way}: Ana stays at ${moneyCAD(PRICE - 2000)} and Ben is quoted ${moneyCAD(PRICE)}`, dueOf("p1") === PRICE - 2000 && take("p2") === PRICE && (book.took.delete("p2"), book.free.length === 0));
      await signUp(`Ana then Ben, $20 A ${way}; Ben`, [1]);
    }

    // A hold that lapsed reserves nothing: its invitation is weighed like any
    // other, so the one $20 stays with the earlier child and is not quoted
    // to the later one as well.
    household(2, [null]);
    await signUp("a lapsed hold; Ana", [0]);
    const { hold } = heldCredit("p1");
    check("a lapsed hold: Ana's hold names the one $20", Boolean(hold?.credit_booking_id), hold);
    if (hold) hold.expires_at = new Date(Date.now() - 60_000).toISOString();
    await rowsAgree("a lapsed hold; after it lapsed");
    await signUp("a lapsed hold; Ben", [1]);
    check("a lapsed hold: one $20, so the earlier child has it off and the later one pays the full price", dueOf("p1") === PRICE - 2000 && dueOf("p2") === PRICE);
  }

  // A seeded run: three players, up to three $20s naming anyone or nobody,
  // sign-ups alone or in pairs in any order, the coach marking any open row
  // paid at any point. Sized to stay near ten seconds; the seed is fixed.
  {
    let seed = 20261213;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T,>(list: readonly T[]) => list[Math.floor(rand() * list.length)];
    const started = Date.now();
    let signUps = 0;
    for (let h = 0; h < RANDOM_HOUSEHOLDS; h++) {
      const credits = Array.from({ length: Math.floor(rand() * 4) }, () => pick([null, null, ...PIDS]));
      household(3, credits);
      const waiting = [0, 1, 2];
      const name = `seeded household ${h + 1} ($20s naming [${credits.map((c) => c ?? "nobody").join(", ")}])`;
      let event = 0;
      while (waiting.length > 0) {
        event++;
        const open = rowsOf("cohort_invites").filter((i) => i.status === "invited");
        if (open.length > 0 && rand() < 0.35) {
          await markPaid(`${name}, event ${event}`, String(pick(open).participant_id));
          continue;
        }
        const who = [waiting.splice(Math.floor(rand() * waiting.length), 1)[0]];
        if (waiting.length > 0 && rand() < 0.3) who.push(waiting.splice(Math.floor(rand() * waiting.length), 1)[0]);
        await signUp(`${name}, event ${event}, ${who.map((i) => NAMES[i]).join(" and ")}`, who);
        signUps++;
      }
      for (const row of rowsOf("cohort_invites").filter((i) => i.status === "invited").reverse()) await markPaid(`${name}, at the end`, String(row.participant_id));
    }
    console.log(`Seeded run: ${RANDOM_HOUSEHOLDS} households, ${signUps} sign-ups, ${((Date.now() - started) / 1000).toFixed(1)}s`);
  }

  // The wide seeded run: the same households, with everything that can
  // happen to a sign-up drawn in any order. A hold's time runs out, the coach
  // releases a spot, a transfer is marked paid (late or not) and the mark
  // taken back, a $20 is marked unpaid, paid again or its card payment
  // refunded. No plain rule is kept beside it. After every event each unpaid
  // row, pending or not, is held to its own child's written agreement
  // (backlog #127), and the rows are held to each other:
  //
  //   never below      no child is shown less than their agreement states,
  //                    whatever $20 turned up since;
  //   kept             a child whose sign-up still shows as pending keeps
  //                    the $20 it reserved, while that $20 stands;
  //   the agreement's  a child is shown, and receipted, what their own
  //   amount           agreement states, whatever became of the $20 it took
  //                    off: it stands, it is used, or it was withdrawn (fix
  //                    rounds 132a and 132b). Nothing leaves a child above
  //                    or below it;
  //   spent once       each $20 is marked used once, however many seats had
  //                    it off and however often a seat is marked paid, and
  //                    a $20 that was withdrawn is never marked used;
  //   told             the coach has one open line for each paid seat
  //                    after the first that had the same $20 off, and one
  //                    for each paid seat whose receipt took off a $20 that
  //                    was withdrawn; a mark taken back closes its line,
  //                    and there is never a line without its case.
  //
  // Several seeds, so the run is not one lucky order.
  {
    const { adminReleaseHold, adminMarkInviteUnpaid } = await import("../lib/cohortActions");
    const { setBookingPaid } = await import("../lib/assessments");
    const { bookingReversalPatch } = await import("../lib/stripeOutcome");
    const cohort = (await getCohortById("et")) as NonNullable<Awaited<ReturnType<typeof getCohortById>>>;
    type Row = Record<string, unknown>;
    const isLive = (row: Row) => row.status === "invited" && Date.parse(String(row.expires_at)) > Date.now();
    const liveHold = (row: Row) =>
      rowsOf("seat_holds").find((h) => h.invite_id === row.id && h.status === "held" && Date.parse(String(h.expires_at)) > Date.now());
    const stands = (b: Row) => b.status === "completed" && b.paid === true && b.credit_status === "unused";
    /** Withdrawn: neither standing nor used. The agreement's amount stands; nothing is marked used for it. */
    const gone = (b: Row | undefined) => !b || (!stands(b) && b.credit_status !== "applied");
    const twiceLines = () => (rowsOf("payment_flags") as Row[]).filter((f) => f.kind === "credit_quoted_twice" && !f.resolved_at);
    const goneLines = () => (rowsOf("payment_flags") as Row[]).filter((f) => f.kind === "credit_withdrawn" && !f.resolved_at);
    let honouredAgain = 0; // receipts at an agreement's $20 off that another paid seat had off already
    let keptWithdrawn = 0; // receipts at an agreement's $20 off whose $20 had been withdrawn
    let closedLines = 0; // marks taken back that closed a line
    /** Whether each of these children can be given a $20 of their own: one that names them, or nobody. */
    const eachHasOne = (pids: string[], credits: Row[]): boolean => {
      if (pids.length === 0) return true;
      const [pid, ...rest] = pids;
      return credits.some((c, at) => (c.participant_id === pid || c.participant_id == null) && eachHasOne(rest, credits.filter((_, k) => k !== at)));
    };
    const started = Date.now();
    const drawn: Record<string, number> = {};
    let events = 0;
    let held = 0; // times a child agreed at the full price stayed there with a free $20 in reach
    let keptLapsed = 0; // times a pending child kept its $20 after its hold's time
    let remarked = 0; // paid marks made a second time on a seat that had used a $20
    for (const firstSeed of WIDE_SEEDS) {
      let seed = firstSeed;
      const rand = () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const pick = <T,>(list: readonly T[]) => list[Math.floor(rand() * list.length)];
      for (let h = 0; h < WIDE_HOUSEHOLDS; h++) {
        const credits = Array.from({ length: Math.floor(rand() * 4) }, () => pick([null, null, ...PIDS]));
        household(3, credits);
        const waiting = [0, 1, 2];
        const base = `wide household ${h + 1}, seed ${firstSeed} ($20s naming [${credits.map((c) => c ?? "nobody").join(", ")}])`;
        const trail: string[] = [];
        /** What each child's agreement states, and the $20 their sign-up reserved. */
        const agreed = new Map<string, number>();
        const reserved = new Map<string, string | null>();
        /** The $20 each seat's own payment used. */
        const spent = new Map<string, string>();
        const unpaidOnce = new Set<string>(); // $20s the coach marked unpaid
        /** The paid seats whose receipt took off a $20 that had been withdrawn. */
        const paidOnWithdrawn = new Set<string>();
        const length = 4 + Math.floor(rand() * 10);
        for (let event = 1; event <= length; event++) {
          const rows = rowsOf("cohort_invites") as Row[];
          const unpaid = rows.filter((r) => r.status !== "paid");
          const paid = rows.filter((r) => r.status === "paid");
          const live = rows.filter(isLive);
          const all = rowsOf("assessment_bookings") as Row[];
          const standing = all.filter(stands);
          const back = all.filter((b) => unpaidOnce.has(String(b.id)) && b.paid === false && b.status === "completed" && b.credit_status === "unused");
          const options: string[] = [];
          if (waiting.length > 0) options.push("sign-up", "sign-up");
          if (unpaid.length > 0) options.push("paid", "paid");
          if (paid.length > 0) options.push("unmark");
          if (live.length > 0) options.push("lapse", "release");
          if (standing.length > 0) options.push("unpaid", "refund");
          if (back.length > 0) options.push("repaid");
          if (options.length === 0) break;
          const kind = pick(options);
          let what = kind;
          if (kind === "sign-up") {
            const who = [waiting.splice(Math.floor(rand() * waiting.length), 1)[0]];
            if (waiting.length > 0 && rand() < 0.3) who.push(waiting.splice(Math.floor(rand() * waiting.length), 1)[0]);
            what = `sign-up of ${who.map((i) => PIDS[i]).join("+")}`;
            const name = `${base}, event ${event}, ${what}, after [${trail.join("; ")}]`;
            await signUp(name, who, false);
            // What the agreement states for each child: the row's own amount
            // now, which the sign-up's surfaces were just held to in total.
            let total = 0;
            for (const i of who) {
              const row = rowOf(PIDS[i]);
              const amount = row ? await coachSays(row) : PRICE;
              agreed.set(PIDS[i], amount);
              reserved.set(PIDS[i], row ? ((liveHold(row)?.credit_booking_id as string | null | undefined) ?? null) : null);
              total += amount;
              check(`${name}: ${PIDS[i]}'s hold names a $20 exactly when the agreement takes one off`, Boolean(reserved.get(PIDS[i])) === (amount === PRICE - 2000), { amount, hold: reserved.get(PIDS[i]) });
            }
            const agreements = mail.sent.filter(isAgreement);
            const stated = agreements.length > 0 ? totalIn(agreements[agreements.length - 1].text) : null;
            check(`${name}: the children's amounts add up to the agreement's total`, stated === moneyCAD(total), { stated, total });
          } else if (kind === "paid") {
            const row = pick(unpaid);
            const pid = String(row.participant_id);
            const again = spent.has(pid);
            what = `${isLive(row) && liveHold(row) ? "" : "late "}transfer of ${pid} marked paid${again ? " again" : ""}`;
            const name = `${base}, event ${event}, ${what}, after [${trail.join("; ")}]`;
            const usedBefore = new Set(all.filter((b) => b.credit_status !== "unused").map((b) => String(b.id)));
            const stated = await markAsShown(name, pid);
            const newlyUsed = (rowsOf("assessment_bookings") as Row[]).filter((b) => b.credit_status !== "unused" && !usedBefore.has(String(b.id))).map((b) => String(b.id));
            // A receipt with $20 off uses one $20, or is one that the seat's
            // own agreement took off and another seat's payment used first.
            const namedNow = String(rowOf(pid).credit_booking_id ?? "");
            const usedFirst = stated === PRICE - 2000 && newlyUsed.length === 0 && namedNow !== "" && usedBefore.has(namedNow);
            if (usedFirst && !again) honouredAgain++;
            // …or one its agreement took off that was withdrawn since: the
            // amount stands, nothing is used, and the row names no $20.
            const ownAtMark = reserved.get(pid) ? all.find((b) => b.id === reserved.get(pid)) : undefined;
            const onWithdrawn = stated === PRICE - 2000 && newlyUsed.length === 0 && namedNow === "" && Boolean(reserved.get(pid)) && gone(ownAtMark);
            if (onWithdrawn) {
              keptWithdrawn++;
              paidOnWithdrawn.add(pid);
            }
            check(`${name}: a receipt with $20 off is one $20 marked used, or one its agreement named that was used already or withdrawn, and a full-price one is none`, again ? newlyUsed.length === 0 : stated === PRICE - 2000 ? newlyUsed.length === 1 || usedFirst || onWithdrawn : newlyUsed.length === 0, { stated, newlyUsed, again });
            check(`${name}: the receipt is ${pid}'s agreement's amount`, stated === (agreed.get(pid) ?? PRICE), { stated, agreed: agreed.get(pid), own: ownAtMark });
            if (again) {
              remarked++;
              check(`${name}: marked paid again, the receipt states the same amount and no second $20 is used`, stated === PRICE - 2000 && newlyUsed.length === 0, { stated, newlyUsed });
            } else if (newlyUsed.length === 1) spent.set(pid, newlyUsed[0]);
          } else if (kind === "unmark") {
            const row = pick(paid);
            what = `${row.participant_id}'s paid mark taken back`;
            const openBefore = twiceLines().length + goneLines().length;
            const result = await quiet(() => adminMarkInviteUnpaid("et", String(row.id)));
            check(`${base}, event ${event}: the paid mark is taken back`, result.ok, result);
            paidOnWithdrawn.delete(String(row.participant_id));
            if (twiceLines().length + goneLines().length < openBefore) closedLines++;
          } else if (kind === "lapse") {
            const row = pick(live);
            const both = rand() < 0.6;
            what = `${row.participant_id}'s hold${both ? " and invitation" : ""} lapsed`;
            lapseHold(String(row.participant_id), both);
          } else if (kind === "release") {
            const row = pick(live);
            what = `${row.participant_id}'s spot released`;
            const result = await quiet(() => adminReleaseHold("et", String(row.id)));
            check(`${base}, event ${event}: the release is written`, result.ok, result);
          } else if (kind === "repaid") {
            const booking = pick(back);
            what = `$20 ${booking.id} marked paid again`;
            const result = await quiet(() => setBookingPaid(String(booking.id), true));
            check(`${base}, event ${event}: the paid mark is written`, result.ok, result);
          } else {
            const booking = pick(standing);
            what = `$20 ${booking.id} ${kind === "unpaid" ? "marked unpaid" : "refunded"}`;
            if (kind === "unpaid") {
              const result = await quiet(() => setBookingPaid(String(booking.id), false));
              check(`${base}, event ${event}: the unpaid mark is written`, result.ok, result);
              unpaidOnce.add(String(booking.id));
            } else {
              Object.assign(booking, bookingReversalPatch(booking as { status: string; paid: boolean }, "refunded"));
            }
          }
          drawn[kind] = (drawn[kind] ?? 0) + 1;
          events++;
          trail.push(what);
          const name = `${base}, after [${trail.join("; ")}]`;
          const bookings = rowsOf("assessment_bookings") as Row[];
          const left = bookings.filter(stands);
          // Every unpaid row, pending or not: a late transfer can still be
          // marked paid at the amount the coach's screen shows.
          const shown = new Map<string, number>();
          for (const row of (rowsOf("cohort_invites") as Row[]).filter((r) => r.status !== "paid")) {
            const pid = String(row.participant_id);
            const coach = await coachSays(row);
            const dashboard = (await quiet(() => inviteAmountDue(row as Parameters<typeof inviteAmountDue>[0], cohort))).amountDueCents;
            check(`${name}: the dashboard and the coach's screen agree on ${pid}`, dashboard === coach, { dashboard, coach });
            shown.set(pid, coach);
            const agreement = agreed.get(pid) ?? PRICE;
            check(`${name}: ${pid} is shown their agreement's amount, whatever became of the $20 it took off`, coach === agreement, { agreement, coach, own: reserved.get(pid) ? bookings.find((b) => b.id === reserved.get(pid)) : undefined });
            const hold = liveHold(row);
            const named = hold?.credit_booking_id ? bookings.find((b) => b.id === hold.credit_booking_id) : undefined;
            if (named && stands(named)) check(`${name}: ${pid}'s live hold keeps the $20 it names`, coach === PRICE - 2000, coach);
            const own = reserved.get(pid) ? bookings.find((b) => b.id === reserved.get(pid)) : undefined;
            if (isLive(row) && agreement === PRICE - 2000 && own && stands(own)) {
              check(`${name}: ${pid}'s sign-up still shows as pending, so it keeps the $20 it reserved`, coach === PRICE - 2000, coach);
              if (!hold) keptLapsed++;
            }
          }
          const off = [...shown].filter(([pid, amount]) => amount === PRICE - 2000 && !spent.has(pid)).map(([pid]) => pid);
          // Every child shown $20 off is shown it by their own agreement
          // (the check above), whoever has that $20 today and whatever
          // became of it, so there are never more amounts with $20 off
          // than agreements that took one off. Before fix round 132b a
          // child whose $20 was withdrawn was weighed again for one that
          // was left, and a rule here held those children to the $20s left.
          for (const [pid, amount] of shown) {
            const agreement = agreed.get(pid) ?? PRICE;
            if (spent.has(pid)) {
              check(`${name}: ${pid}'s seat, whose payment used a $20, is shown that amount`, amount === PRICE - 2000, amount);
              continue;
            }
            if (agreement === PRICE && eachHasOne([...off, pid], left)) held++;
          }
          const used = bookings.filter((b) => b.credit_status !== "unused").map((b) => String(b.id)).sort();
          check(`${name}: each $20 marked used is one seat's payment, and none is used twice`, used.join() === [...spent.values()].sort().join(), { used, spent: [...spent] });
          // The coach's open lines. One for each paid seat after the first
          // that names the same $20; a mark taken back closes its seat's
          // line, so the count follows the seats that are paid now (before
          // fix round 132b a line stayed until the coach cleared it, and
          // the count followed the most seats paid at one time).
          const paidNaming = new Map<string, string[]>();
          for (const row of (rowsOf("cohort_invites") as Row[]).filter((r) => r.status === "paid" && r.credit_booking_id)) {
            paidNaming.set(String(row.credit_booking_id), [...(paidNaming.get(String(row.credit_booking_id)) ?? []), String(row.id)]);
          }
          const expectedLines = [...paidNaming.values()].reduce((sum, seats) => sum + seats.length - 1, 0);
          check(`${name}: the coach has one open line for each paid seat after the first with the same $20 off, and no other`, twiceLines().length === expectedLines && twiceLines().every((f) => { const [booking, seat] = String(f.ref).split("|"); return (paidNaming.get(booking) ?? []).includes(seat); }), { lines: twiceLines().map((f) => f.ref), paid: [...paidNaming] });
          // …and one for each paid seat whose receipt took off a $20 that
          // had been withdrawn.
          const paidNow = new Set((rowsOf("cohort_invites") as Row[]).filter((r) => r.status === "paid").map((r) => String(r.id)));
          check(`${name}: the coach has one open line for each paid seat whose receipt took off a withdrawn $20, and no other`, goneLines().length === paidOnWithdrawn.size && goneLines().every((f) => paidNow.has(String(f.ref).split("|")[1])) && [...paidOnWithdrawn].every((pid) => goneLines().some((f) => String(f.ref).split("|")[1] === String(rowOf(pid).id))), { lines: goneLines().map((f) => f.ref), paidOnWithdrawn: [...paidOnWithdrawn] });
          for (const b of bookings.filter((x) => gone(x))) check(`${name}: a withdrawn $20 is not marked used`, b.credit_status === "unused", b);
        }
      }
    }
    for (const kind of ["sign-up", "paid", "unmark", "lapse", "release", "unpaid", "refund", "repaid"]) check(`the wide run drew "${kind}" many times`, (drawn[kind] ?? 0) >= 20, drawn);
    check("the wide run holds the cases themselves, many times: a full-price agreement with a free $20 in reach, a pending child past its hold's time, a paid mark made again", held >= 20 && keptLapsed >= 20 && remarked >= 20, { held, keptLapsed, remarked });
    check("…and, a few times, a receipt at an agreement's $20 off that another seat's payment had used already", honouredAgain >= 5, { honouredAgain });
    check("…and, many times, a receipt at an agreement's $20 off whose $20 had been withdrawn, and a mark taken back that closed a line", keptWithdrawn >= 20 && closedLines >= 5, { keptWithdrawn, closedLines });
    console.log(`Wide seeded run: ${WIDE_SEEDS.length} seeds, ${WIDE_SEEDS.length * WIDE_HOUSEHOLDS} households, ${events} events (${Object.entries(drawn).map(([k, n]) => `${k} ${n}`).join(", ")}), ${((Date.now() - started) / 1000).toFixed(1)}s`);
  }

  if (failed > 0) {
    console.error(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll agreement amount checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
