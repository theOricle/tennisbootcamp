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
  const book = { free: [] as Credit[], took: new Map<string, Credit | null>() };
  const take = (pid: string) => {
    const credit = book.free.find((c) => c.names === pid) ?? book.free.find((c) => c.names === null) ?? null;
    if (credit) book.free = book.free.filter((c) => c !== credit);
    book.took.set(pid, credit);
    return PRICE - (credit ? 2000 : 0);
  };
  const dueOf = (pid: string) => PRICE - (book.took.get(pid) ? 2000 : 0);
  let stamp = 0;
  const seen = new Set<string>();
  const household = (players: number, credits: (string | null)[]) => {
    book.free = credits.map((names, k) => ({ id: `c${k + 1}`, names }));
    book.took = new Map();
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
  const signUp = async (name: string, who: number[]) => {
    address = (address % 250) + 1;
    mail.sent = [];
    const expected = who.map((i) => take(PIDS[i])).reduce((a, b) => a + b, 0);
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
    await rowsAgree(name);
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
    /** The plain rule after a $20 is gone: whoever had it is weighed again, earliest first. */
    const reweigh = (pid: string) => {
      book.took.set(pid, null);
      take(pid);
    };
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
          if (dueOf(first) === PRICE - 2000) moved++;
          await rowsAgree(`${name}; after the $20 stopped counting`);
          await signUp(`${name}; second sign-up`, [order[1]]);
          await markPaid(`${name}; after`, PIDS[order[1]]);
          await markPaid(`${name}; after`, first);
          check(`${name}: the $20 that stopped counting is never marked used`, rowsOf("assessment_bookings").find((b) => b.id === bookingId)?.credit_status === "unused");
          households++;
        }
      }
    }
    check("the table holds the case itself: the first child kept the lower amount on a second $20, many times", moved >= 20, moved);
    console.log(`A $20 that stops counting between two sign-ups: ${households} households, ${((Date.now() - started) / 1000).toFixed(1)}s`);

    // Both children sign up first, and then a $20 is withdrawn. Only the
    // child it was for changes amount: a $20 named by the other child's live
    // hold stays with that hold, and a spare one, if any is left, goes to
    // the child whose $20 went.
    {
      let after = 0;
      let kept = 0;
      let spared = 0;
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
              if (dueOf(child) === PRICE - 2000) spared++;
              await rowsAgree(`${name}; after the $20 went`);
              // The coach marks both paid, the other child first: each receipt states that child's amount.
              await markPaid(`${name}; after`, other);
              await markPaid(`${name}; after`, child);
              check(`${name}: the $20 that went is never marked used`, rowsOf("assessment_bookings").find((b) => b.id === bookingId)?.credit_status === "unused");
              after++;
            }
          }
        }
      }
      check("the table holds the case itself: the other child kept a $20 off through a sibling's withdrawal, and a spare $20 went to the child who lost one", kept >= 20 && spared >= 20, { kept, spared });
      console.log(`Both signed up, then a $20 withdrawn: ${after} households, ${((Date.now() - startedAfter) / 1000).toFixed(1)}s`);
    }

    // Only a live hold keeps its $20. Both signed up, the first child's $20
    // is withdrawn and the second child's hold has lapsed: that hold names
    // nothing, so the one $20 left goes to the earliest child, once.
    {
      household(2, [null, null]);
      await signUp("a lapsed hold of one's own; Ana", [0]);
      await signUp("a lapsed hold of one's own; Ben", [1]);
      const ana = heldCredit("p1");
      const ben = heldCredit("p2");
      check("a lapsed hold of one's own: each hold names its own $20", Boolean(ana.bookingId) && Boolean(ben.bookingId) && ana.bookingId !== ben.bookingId, { ana: ana.bookingId, ben: ben.bookingId });
      if (ana.bookingId) await ways["marked unpaid by the coach"](ana.bookingId);
      if (ben.hold) ben.hold.expires_at = new Date(Date.now() - 60_000).toISOString();
      // The plain rule: the $20 Ben's lapsed hold named is free again, and the earliest child is weighed first.
      const freed = book.took.get("p2");
      if (freed) book.free.push(freed);
      book.took.set("p2", null);
      reweigh("p1");
      take("p2");
      check("a lapsed hold of one's own: by the plain rule the one $20 left is the earlier child's", dueOf("p1") === PRICE - 2000 && dueOf("p2") === PRICE);
      await rowsAgree("a lapsed hold of one's own; after");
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
