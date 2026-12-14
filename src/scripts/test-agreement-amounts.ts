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
