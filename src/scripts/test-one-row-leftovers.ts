// Run: npx tsx src/scripts/test-one-row-leftovers.ts   (also part of `npm test`)
//
// Backlog #129: each child keeps their own seat, row and $20, however the
// family presses. The e-transfer route answers real requests here, against
// the in-memory stand-in for the database (stub-seat-db.ts) and a mail
// service that keeps what it is handed (stub-route-run.ts). One section per
// point, each with the checks that fail without its fix:
//
//   1  a seat held for one child is not her brother's, under the same email
//      (the claim function of migration 0019; before it, the route answers
//      as it did)
//   2  a relative sends a brother and then the invited child, for the last
//      two seats: both go through
//   3  signed out, the invited child's name edited: still her row, her price
//      and her $20
//   4  two presses of "I've sent it" at the same instant: one row, and the
//      emails once
//   5  a second press saves no second pending record
//   6  an account email that failed is sent again by a later press, and one
//      that went is never sent twice
//
// And the fix round's points (129a), each with the checks that fail without
// its fix:
//
//   0  the stand-in database has the live claim function (0016) unless a
//      test asks for 0019's, and sections 3 to 6 run against both
//   4  (more) a press whose read of the holds was out of date sends nothing
//      a second time
//   6  (as it was) the retry is one piece of work after the response: the
//      stand-in starts every `after` callback at once, as Next does
//   7  the seat's turn and the failed-email record use no delete
//   8  the coach's paid mark finds the sign-up typed with the name edited
//   9  a pending record that is reused keeps the new consent
//   10 the pages count held seats by the rule the claim has
//
// And the second fix round (129b):
//
//   4  (more) two presses by the link, the second reading just after the
//      first's claim: the second takes its turn, and each email goes once
//
// And the third fix round (129c):
//
//   4  (more) a second press that fails after its claim puts the hold back
//      with the time it had, and is not left held for longer
//   4  (more) signed in, a press by the link and one from the dashboard, the
//      second reading just after the first's claim: the second takes its
//      turn, and each email goes once
//
// And the fourth fix round (129d):
//
//   4  (more) a hold tied to an invitation never outlives it: a second
//      press that fails puts the hold back no later than its invitation's
//      own end, when its read of the holds came before the first press's
//      claim, came between that claim and its link, or failed
//
// And the fifth (129e):
//
//   4  (more) an invitation's end that has passed bounds nothing: a hold is
//      never put back to a time already gone. And a second press whose read
//      of the holds under its turn fails keeps what it read before its
//      claim, bounded by the invitation's end, and leaves the hold's $20
//
// The claim function itself is run on a real Postgres in
// test-seat-claim-by-child-sql.ts; the $20 after a paid mark and between two
// lapsed sign-ups in test-agreement-leftovers.ts (sections 12 and 13).
//
// Nothing leaves this process; sample people only (example.com).

import "./stub-server-only";
import {
  createServiceClient,
  rowsOf,
  setAfterQuery,
  setAuthUsers,
  setFlagsMigrated,
  setMigrated,
  setReadFailure,
  setRpcGate,
  setSeatClaimRule,
  setTables,
  setWriteFailure,
} from "./stub-seat-db";
import { NextRequest, mail, runAfter, setSignedIn, type SentMail } from "./stub-route-run";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FILL_TIME_FIELD } from "../lib/botCheck";
import { WAIVER_VERSION } from "../lib/enrollServerFacts";
import { moneyCAD } from "../lib/emailBodies";
import { enrollmentRowsToFlip, inviteServesPlayer, sameChildName } from "../lib/enrollGate";
import { inviteRowPlan, paidInviteOf, paidSeatCount } from "../lib/paidSeats";
import { holdSeatsForPayment, seatsTaken } from "../lib/seatHolds";
import { npmTestRuns } from "./run-tests.mjs";

process.env.RESEND_API_KEY = "stand-in";
process.env.BUSINESS_MAILING_ADDRESS = "1 Sample Street, Toronto, ON M0M 0M0";
process.env.BUSINESS_PHONE = "416-555-0100";
process.env.ETRANSFER_EMAIL = "pay@example.com";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) failed++;
}

const loud = { log: console.log, warn: console.warn, error: console.error };
let hushed = 0;
async function quiet<T>(run: () => Promise<T>): Promise<T> {
  if (hushed++ === 0) console.log = console.warn = console.error = () => undefined;
  try {
    return await run();
  } finally {
    if (--hushed === 0) Object.assign(console, loud);
  }
}

const PRICE = 21000;
const CREDIT = 2000;
const money = moneyCAD;
const soon = () => new Date(Date.now() + 6 * 3600 * 1000).toISOString();

function cohortRow(over: Record<string, unknown> = {}) {
  return {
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
    capacity_min: 1,
    capacity_max: 40,
    visibility: "public",
    status: "inviting",
    invite_hold_hours: 48,
    makeup_max_weeks: 2,
    credit_followup: false,
    payment_mode: "etransfer",
    created_at: "2026-11-01T00:00:00.000Z",
    ...over,
  };
}

const HOLDER = { id: "u1", email: "holder@example.com" };
const GRAN = "gran@example.com";
const AVA = "p-ava";
const ava = { id: AVA, account_id: HOLDER.id, full_name: "Ava Reyes", relationship: "child", is_minor: false, age_band: "adult", created_at: "2026-10-01T00:00:00.000Z" };
/** Ava's own $20: it names her. */
const avaCredit = { id: "00000000-0000-4000-9000-00000000000a", user_id: HOLDER.id, participant_id: AVA, email: HOLDER.email, name: "Ava Reyes", status: "completed", paid: true, credit_status: "unused", created_at: "2026-11-10T00:00:00.000Z" };
/** The coach's invitation: for Ava, by name. */
const avaInvite = (over: Record<string, unknown> = {}) => ({ id: "i-ava", cohort_id: "et", email: HOLDER.email, status: "invited", token: "t-ava", expires_at: soon(), invited_at: "2026-11-20T10:00:00.000Z", payment_method: null, payment_note: null, paid_at: null, participant_id: AVA, player_name: null, user_id: HOLDER.id, ...over });
const activated = () => setAuthUsers([{ id: HOLDER.id, email: HOLDER.email, email_confirmed_at: "2026-10-01T00:00:00.000Z", last_sign_in_at: "2026-11-20T00:00:00.000Z", user_metadata: {} }]);

/**
 * The claim function the stand-in database has for the cases that follow:
 * 0016's, as the live database has until migration 0019 runs, or 0019's.
 */
let claimRule: "0016" | "0019" = "0016";
/** Set by main: forgets what the pages' reader last read of the claim's rule. */
let forgetRule: () => void = () => undefined;

function tables(over: Record<string, unknown[]> = {}, opts: { rule?: boolean } = {}) {
  setMigrated(true);
  setFlagsMigrated(true);
  // `rule: false` leaves the stand-in's own default in place (section 0).
  if (opts.rule !== false) setSeatClaimRule(claimRule);
  forgetRule();
  setRpcGate(null);
  setTables({
    cohorts: [cohortRow()],
    cohort_invites: [],
    enrollments: [],
    participants: [],
    assessment_bookings: [],
    cohort_sessions: [],
    seat_holds: [],
    payment_flags: [],
    submission_limits: [],
    ...(over as Record<string, Record<string, unknown>[]>),
  });
  mail.sent = [];
  mail.refuse = null;
  mail.onSend = null;
  setAfterQuery(null);
  setWriteFailure(null);
  setAuthUsers([]);
}

type Meta = Record<string, unknown>;
type Player = { name: string; participantId?: string };
const signup = (email: string, players: Player[], holder = "Dana Reyes"): Meta => ({
  contactEmail: email,
  contactPhone: "416-555-0199",
  accountName: holder,
  participantName: players[0].name,
  participantDob: "1990-05-01",
  consentSignedName: holder,
  consentAgreed: true,
  participants: players.map((p) => ({ ...p, dob: "1990-05-01" })),
});
const BEN: Player = { name: "Ben Reyes" };
const AVA_PICKED: Player = { name: "Ava Reyes", participantId: AVA };
const AVA_TYPED: Player = { name: "Ava Reyes" };

const isInstructions = (m: SentMail) => /send your e-transfer/i.test(m.subject);
const isCoachNotice = (m: SentMail) => m.subject.startsWith("E-transfer pending");
const isAccountNotice = (m: SentMail) => /spot is on your account/i.test(m.text);
const count = (pick: (m: SentMail) => boolean) => mail.sent.filter(pick).length;
const invites = () => rowsOf("cohort_invites");
const invite = (id: string) => invites().find((i) => i.id === id) as Record<string, unknown>;
const rowNaming = (name: string) => invites().find((i) => i.player_name === name) as Record<string, unknown> | undefined;
const liveHolds = (email: string) => rowsOf("seat_holds").filter((h) => h.email === email && h.status === "held");
/** The open rows: a turn a press has now, an account email still owed. A row given back or taken is closed, and stays. */
const flags = (kind?: string) =>
  rowsOf("payment_flags")
    .filter((f) => (!kind || f.kind === kind) && (f.resolved_at ?? null) === null)
    .map((f) => [f.kind, f.ref]);

async function main() {
  const { POST } = await import("../app/api/enroll/etransfer/route");
  const press = await import("../lib/etransferPress");
  const holdsDb = await import("../lib/seatHoldsDb");
  const actions = await import("../lib/cohortActions");
  forgetRule = holdsDb.forgetSeatClaimRule;
  let caller = 0;
  /** One request, answered; the work the route leaves for after the response is not yet run. */
  const ask = async (body: Record<string, unknown>) => {
    const res = await quiet(() =>
      POST(
        new NextRequest("http://localhost/api/enroll/etransfer", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": `203.0.113.${(caller++ % 200) + 1}` },
          body: JSON.stringify({ ...body, [FILL_TIME_FIELD]: 60000 }),
        })
      )
    );
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  };
  const post = async (body: Record<string, unknown>) => {
    const answer = await ask(body);
    await quiet(() => runAfter());
    return answer;
  };
  const agreementStep = (meta: Meta, inviteToken?: string) => post({ stage: "agreement", cohortId: "et", enrollmentMeta: meta, inviteToken });
  const sentIt = (meta: Meta, inviteToken?: string) => post({ cohortId: "et", enrollmentMeta: meta, inviteToken });

  // ─── 0 ─────────────────────────────────────────────────────────────────────
  console.log("\n0. The stand-in database has the live claim function unless a test asks for 0019's");
  {
    // Before any test has named a rule. One seat left, held for Ava: the
    // live function (0016) lets her brother through under the same email,
    // 0019's refuses him. With 0019 as the stand-in's default, every route
    // test that named no rule ran against a function the live site does
    // not have yet.
    setSignedIn(HOLDER);
    tables({ cohorts: [cohortRow({ capacity_max: 1 })], participants: [ava], cohort_invites: [avaInvite()] }, { rule: false });
    const ben = await sentIt(signup(HOLDER.email, [BEN]));
    check("left to itself it answers as the live site does: Ben is let through (0016)", ben.status === 200 && Boolean(rowNaming("Ben Reyes")), ben);
    check("…and it has no same_child_name(), which only 0019 brings: the pages count as they did", (await holdsDb.seatClaimKeepsChildSpots()) === false);
  }

  // ─── 1 ─────────────────────────────────────────────────────────────────────
  console.log("\n1. One seat left, held for Ava: it is not her brother's");
  {
    claimRule = "0019";
    const lastSeat = () => tables({ cohorts: [cohortRow({ capacity_max: 1 })], participants: [ava], cohort_invites: [avaInvite()] });
    setSignedIn(HOLDER);
    lastSeat();
    const ben = await sentIt(signup(HOLDER.email, [BEN]));
    check("Ben, under the same email, is told the seat is held (he took it)", ben.status === 409 && invites().length === 1 && liveHolds(HOLDER.email).length === 0 && count(isInstructions) === 0, ben);
    check("…in the words a family is told when a seat is held for an invitation", typeof ben.json.error === "string" && /invit/i.test(String(ben.json.error)), ben.json.error);
    const hers = await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    check("…and Ava then takes her seat, on her own invitation", hers.status === 200 && invite("i-ava").payment_method === "etransfer" && liveHolds(HOLDER.email)[0]?.invite_id === "i-ava", hers);
    lastSeat();
    const both = await sentIt(signup(HOLDER.email, [BEN, AVA_PICKED]));
    check("the two together, for one seat: refused, and nothing recorded for either", both.status === 409 && invites().length === 1 && invite("i-ava").payment_method === null && liveHolds(HOLDER.email).length === 0, both);
    tables({ cohorts: [cohortRow({ capacity_max: 2 })], participants: [ava], cohort_invites: [avaInvite()] });
    const two = await sentIt(signup(HOLDER.email, [BEN, AVA_PICKED]));
    check("with two seats left the two go through: Ben on a row of his own, Ava on hers", two.status === 200 && invites().length === 2 && invite("i-ava").payment_method === "etransfer" && Boolean(rowNaming("Ben Reyes")) && liveHolds(HOLDER.email).length === 2, two);

    // Until migration 0019 runs, the claim function is 0016's: the route
    // answers as it did, with no error and no new refusal.
    lastSeat();
    setSeatClaimRule("0016");
    const before = await sentIt(signup(HOLDER.email, [BEN]));
    check("before 0019 runs the route answers as it did: Ben is let through", before.status === 200 && Boolean(rowNaming("Ben Reyes")), before);
    lastSeat();
    setSeatClaimRule("0016");
    const herOwn = await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    check("…and Ava on her own invitation, as before", herOwn.status === 200 && invite("i-ava").payment_method === "etransfer", herOwn);
  }

  // ─── 2 ─────────────────────────────────────────────────────────────────────
  console.log("\n2. A relative sends Ben, then Ava, for the last two seats");
  for (const rule of ["0019", "0016"] as const) {
    claimRule = rule;
    setSignedIn(null);
    const lastTwo = () => {
      tables({ cohorts: [cohortRow({ capacity_max: 2 })], participants: [ava], assessment_bookings: [avaCredit], cohort_invites: [avaInvite()] });
    };
    lastTwo();
    const sent = await sentIt(signup(GRAN, [BEN, AVA_TYPED], "Gran Reyes"), "t-ava");
    check(`both go through (it answered that the group was full) [claim function ${rule}]`, sent.status === 200 && sent.json.alreadyPaid === false, sent);
    const holds = liveHolds(GRAN);
    const benRow = rowNaming("Ben Reyes");
    check("…Ava on her own invitation and Ben on a row of his own: two rows, two seats", invites().length === 2 && invite("i-ava")?.payment_method === "etransfer" && Boolean(benRow) && benRow?.id !== "i-ava" && holds.length === 2 && holds.find((h) => h.seat_key === "n:ava reyes")?.invite_id === "i-ava" && holds.find((h) => h.seat_key === "n:ben reyes")?.invite_id === benRow?.id, { rows: invites().map((i) => [i.id, i.player_name, i.payment_method]), holds: holds.map((h) => [h.seat_key, h.invite_id]) });
    check(`…each at their own amount: Ava ${money(PRICE - CREDIT)} with her $20, Ben ${money(PRICE)}`, sent.json.amountCents === 2 * PRICE - CREDIT && sent.json.creditCents === CREDIT && holds.find((h) => h.invite_id === "i-ava")?.credit_booking_id === avaCredit.id && holds.find((h) => h.invite_id === benRow?.id)?.credit_booking_id === null, sent.json);
    check("…with the instructions and the coach's notice once for each child", count(isInstructions) === 2 && count(isCoachNotice) === 2, mail.sent.map((m) => m.subject));
    lastTwo();
    const flipped = await sentIt(signup(GRAN, [AVA_TYPED, BEN], "Gran Reyes"), "t-ava");
    check("…and the same with Ava listed first, as it was", flipped.status === 200 && invites().length === 2 && invite("i-ava")?.payment_method === "etransfer", flipped);
    lastTwo();
    const three = await sentIt(signup(GRAN, [BEN, AVA_TYPED, { name: "Cy Reyes" }], "Gran Reyes"), "t-ava");
    check("three children for two seats are still refused, and nothing is recorded", three.status === 409 && invites().length === 1 && invite("i-ava").payment_method === null && liveHolds(GRAN).length === 0 && count(isInstructions) === 0, three);
    tables({ cohorts: [cohortRow({ capacity_max: 2 })], participants: [ava], cohort_invites: [avaInvite()] });
    const strangers = await sentIt(signup(GRAN, [BEN, { name: "Cy Reyes" }], "Gran Reyes"), "t-ava");
    check("two other children with Ava's link do not take the seat held for her", strangers.status === 409 && invites().length === 1 && invite("i-ava").status === "invited" && liveHolds(GRAN).length === 0, strangers);
  }

  // Sections 3 to 6 run twice: against the claim function the live database
  // has (0016), and against the one migration 0019 leaves.
  for (const rule of ["0016", "0019"] as const) {
  claimRule = rule;
  console.log(`\n──── Sections 3 to 6, claim function ${rule} ────`);

  // ─── 3 ─────────────────────────────────────────────────────────────────────
  console.log(`\n3. Signed out, the invited child's name edited [${rule}]`);
  {
    check("the rule: a middle name, an initial, a hyphen, an accent or one letter of the surname is the same child", sameChildName("Ava Reyes", "Ava M. Reyes") && sameChildName("Ava Marie Reyes", "Ava Reyes") && sameChildName("Ava Reyes", "ava reyes-smith") && sameChildName("Zoë Reyes", "Zoe Reyes") && sameChildName("Ava Reyes", "Ava Reyess") && sameChildName("Ava Reyes", "Ava R"));
    check("…a different first name is another child, however alike the rest", !sameChildName("Ava Reyes", "Ben Reyes") && !sameChildName("Ava Reyes", "Eva Reyes") && !sameChildName("Ava Reyes", "Avah Reyes") && !sameChildName("Ava Reyes", "A Reyes"));
    check("…and so is another surname, a first name alone, or no name", !sameChildName("Ava Reyes", "Ava Smith") && !sameChildName("Ava Reyes", "Ava") && !sameChildName("Ava Reyes", "") && !sameChildName("", "Ava Reyes") && !sameChildName("Ava Lee", "Ava Leo"));
    const named = { participant_id: AVA, player_name: null };
    check("an invitation that names an account's player serves that player's name edited, and no sibling", inviteServesPlayer({ invite: named, nameOnFile: "Ava Reyes", player: { name: "Ava M. Reyes" }, playerIndex: 0 }) && !inviteServesPlayer({ invite: named, nameOnFile: "Ava Reyes", player: { name: "Ben Reyes" }, playerIndex: 0 }) && !inviteServesPlayer({ invite: named, nameOnFile: null, player: { name: "Ava M. Reyes" }, playerIndex: 0 }));
    check("…and a seat that names a typed player is still that exact name's", !inviteServesPlayer({ invite: { participant_id: null, player_name: "Quinn Lee" }, player: { name: "Quinn M. Lee" }, playerIndex: 0 }));

    setSignedIn(null);
    const invited = () => tables({ participants: [ava], assessment_bookings: [avaCredit], cohort_invites: [avaInvite()] });
    invited();
    const edited = signup(HOLDER.email, [{ name: "Ava M. Reyes" }]);
    const step = await agreementStep(edited, "t-ava");
    check(`the payment step states her price with her $20, ${money(PRICE - CREDIT)} (it stated ${money(PRICE)})`, step.status === 200 && step.json.dueCents === PRICE - CREDIT && step.json.dueCreditCents === CREDIT, step);
    const sent = await sentIt(edited, "t-ava");
    check("\"I've sent it\" lands on her own invitation: one row, and no second beside it", sent.status === 200 && sent.json.amountCents === PRICE - CREDIT && sent.json.creditCents === CREDIT && invites().length === 1 && invite("i-ava").payment_method === "etransfer" && invite("i-ava").participant_id === AVA, { sent, rows: invites().map((i) => [i.id, i.player_name, i.payment_method]) });
    const holds = liveHolds(HOLDER.email);
    check("…one seat held, at her invitation, with her $20", holds.length === 1 && holds[0].invite_id === "i-ava" && holds[0].credit_booking_id === avaCredit.id, holds);
    check(`…and the instructions state ${money(PRICE - CREDIT)}`, count(isInstructions) === 1 && Boolean(mail.sent.find(isInstructions)?.text.includes(money(PRICE - CREDIT))));
    const again = await sentIt(edited, "t-ava");
    check("a second press is the same sign-up: still one row, and nothing sent again", again.status === 200 && invites().length === 1 && count(isInstructions) === 1 && liveHolds(HOLDER.email).length === 1, again);

    // The last seat, held for her: the edited name still takes it, by her link.
    tables({ cohorts: [cohortRow({ capacity_max: 1 })], participants: [ava], cohort_invites: [avaInvite()] });
    const last = await sentIt(signup(GRAN, [{ name: "Ava Reyes-Smith" }], "Gran Reyes"), "t-ava");
    check("with one seat left, held for her, a relative with her link and her name edited takes it", last.status === 200 && invites().length === 1 && liveHolds(GRAN)[0]?.invite_id === "i-ava", last);

    // The same with no link, under the invited email (129a point 7). The
    // live function (0016) takes any spot under the email for the family's
    // own, so it lets her through. 0019 keeps a spot for its child, and by
    // the exact name alone it refused the invited child the seat held for
    // her, once her name was edited. It now reads an edited name as the
    // site does (sameChildName).
    tables({ cohorts: [cohortRow({ capacity_max: 1 })], participants: [ava], cohort_invites: [avaInvite()] });
    const noLink = await sentIt(signup(HOLDER.email, [{ name: "Ava M. Reyes" }]));
    check("…with no link, her name edited, her family is let through as the live function lets them (0019 by the exact name refused them)", noLink.status === 200 && liveHolds(HOLDER.email).length === 1, { noLink, rows: invites().map((i) => [i.id, i.player_name, i.payment_method]) });
    tables({ cohorts: [cohortRow({ capacity_max: 1 })], participants: [ava], cohort_invites: [avaInvite()] });
    const eva = await sentIt(signup(HOLDER.email, [{ name: "Eva Reyes" }]));
    check(rule === "0019" ? "…while another first name is another child, and is told the seat is held" : "…(before 0019 another first name under the email takes it, as it did)", rule === "0019" ? eva.status === 409 && invites().length === 1 : eva.status === 200, eva);

    // A sibling is still a sibling (backlog #121).
    invited();
    const brother = await sentIt(signup(HOLDER.email, [BEN]), "t-ava");
    check("her brother, with her link, still gets a row of his own at the full price", brother.status === 200 && brother.json.amountCents === PRICE && invites().length === 2 && invite("i-ava").payment_method === null && invite("i-ava").status === "invited", brother);
  }

  // ─── 4 ─────────────────────────────────────────────────────────────────────
  console.log(`\n4. Two presses at the same instant [${rule}]`);
  {
    /**
     * Two presses that each read "nothing recorded yet" before either takes
     * the seat: the first is held as it enters the claim until the second
     * has got there too.
     */
    const together = async (meta: Meta, inviteToken?: string) => {
      // The page sends the agreement before it shows the button.
      await agreementStep(meta, inviteToken);
      let waiting: (() => void) | null = null;
      let arrived = 0;
      setRpcGate(() => {
        arrived++;
        if (arrived === 1) return new Promise<void>((resolve) => (waiting = resolve));
        if (arrived === 2) waiting?.();
      });
      // If the second never reaches the claim, the first is let go.
      const unstick = setTimeout(() => waiting?.(), 4000);
      const answers = await Promise.all([
        ask({ cohortId: "et", enrollmentMeta: meta, inviteToken }),
        ask({ cohortId: "et", enrollmentMeta: meta, inviteToken }),
      ]);
      clearTimeout(unstick);
      setRpcGate(null);
      await quiet(() => runAfter());
      return { answers, bothAtTheClaim: arrived >= 2 };
    };
    const details = (a: Record<string, unknown>) => JSON.stringify([a.ok, a.alreadyPaid, a.amountCents, a.creditCents, a.dueCents, a.recipientEmail, a.memo]);

    setSignedIn(null);
    tables();
    const pat = signup("pat@example.com", [{ name: "Pat Lee" }], "Pat Lee");
    const typed = await together(pat);
    check("both presses reached the seat claim before either had recorded anything", typed.bothAtTheClaim);
    check("both are answered, with the same details", typed.answers.every((a) => a.status === 200) && details(typed.answers[0].json) === details(typed.answers[1].json), typed.answers);
    check("one row for the child (there were two)", invites().length === 1 && invites()[0].payment_method === "etransfer" && invites()[0].player_name === "Pat Lee", invites().map((i) => [i.id, i.player_name, i.status]));
    check("one seat held, at that row", liveHolds("pat@example.com").length === 1 && liveHolds("pat@example.com")[0].invite_id === invites()[0].id, liveHolds("pat@example.com"));
    check("the instructions and the coach's notice once (they went twice)", count(isInstructions) === 1 && count(isCoachNotice) === 1, mail.sent.map((m) => m.subject));
    check("one pending record", rowsOf("enrollments").length === 1, rowsOf("enrollments").length);
    check("…and the seat's turn is given back", flags("etransfer_press").length === 0, flags());

    // An activated family, the child picked from the account, with her $20.
    setSignedIn(HOLDER);
    tables({ participants: [ava], assessment_bookings: [avaCredit] });
    activated();
    const picked = await together(signup(HOLDER.email, [AVA_PICKED]));
    check("signed in, a child from the account: one row, one seat, her $20 once", picked.bothAtTheClaim && picked.answers.every((a) => a.status === 200 && a.json.amountCents === PRICE - CREDIT) && invites().length === 1 && liveHolds(HOLDER.email).length === 1 && liveHolds(HOLDER.email)[0].credit_booking_id === avaCredit.id, { answers: picked.answers, rows: invites().length });
    check("…and every email once: the instructions, the coach's notice and the account email", count(isInstructions) === 1 && count(isCoachNotice) === 1 && count(isAccountNotice) === 1, mail.sent.map((m) => m.subject));

    // Two children on each press.
    setSignedIn(null);
    tables();
    const two = signup("pat@example.com", [{ name: "Pat Lee" }, { name: "Quinn Lee" }], "Pat Lee");
    const pair = await together(two);
    check("two children on each press: a row and a seat for each, and each email once for each", pair.answers.every((a) => a.status === 200) && invites().length === 2 && liveHolds("pat@example.com").length === 2 && count(isInstructions) === 2 && count(isCoachNotice) === 2 && rowsOf("enrollments").length === 2, { rows: invites().length, mails: mail.sent.map((m) => m.subject), records: rowsOf("enrollments").length });

    // The press that goes first fails: the second is not left with nothing.
    tables();
    let failedOnce = false;
    setWriteFailure((table, op) => {
      if (failedOnce || table !== "cohort_invites" || op !== "insert") return null;
      failedOnce = true;
      return { code: "57014", message: "canceling statement due to statement timeout" };
    });
    const oneFails = await together(pat);
    setWriteFailure(null);
    const good = oneFails.answers.filter((a) => a.status === 200);
    check("when the first press fails, the other records the sign-up: one row, one seat, the emails once", good.length === 1 && invites().filter((i) => i.status === "invited").length === 1 && liveHolds("pat@example.com").length === 1 && count(isInstructions) === 1 && count(isCoachNotice) === 1 && flags("etransfer_press").length === 0, { answers: oneFails.answers, rows: invites().map((i) => [i.id, i.status]), mails: mail.sent.map((m) => m.subject) });

    // A turn left by a press that never ended does not stop the next one.
    tables();
    // A press that stopped dead after taking the seat and its turn: the
    // hold is live and tied to nothing, and the turn was never given back.
    const abandoned = async (minutesAgo: number) => {
      tables();
      await sentIt(pat);
      mail.sent = [];
      const hold = rowsOf("seat_holds")[0];
      hold.invite_id = null;
      // The press took the turn and never gave it back: its row is still open.
      for (const row of rowsOf("payment_flags").filter((f) => f.kind === "etransfer_press" && f.ref === String(hold.id))) {
        row.created_at = new Date(Date.now() - minutesAgo * 60 * 1000).toISOString();
        row.resolved_at = null;
        row.detail = null;
      }
      return sentIt(pat);
    };
    const later = await abandoned(10);
    check("a turn left behind long ago is taken over: the press records the sign-up, and leaves no turn", later.status === 200 && flags("etransfer_press").length === 0 && invites().length === 1 && liveHolds("pat@example.com")[0]?.invite_id === invites()[0].id && count(isInstructions) === 1, { later, flags: flags() });
    const began = Date.now();
    const stuck = await abandoned(0);
    check("one left a moment ago is waited for, and then the press goes on as it did: never refused", stuck.status === 200 && Date.now() - began >= 3000 && invites().length === 1 && liveHolds("pat@example.com")[0]?.invite_id === invites()[0].id && count(isInstructions) === 1, { stuck, waitedMs: Date.now() - began });

    // A press whose read of the holds is out of date (129a point 3). The
    // second press reads the family's holds (none yet), and before it
    // reaches the claim the first press runs whole: it takes the seat and
    // its turn, records, sends, and gives the turn back. The second then
    // claims (it renews that hold) and is handed the turn at once. On its
    // own read nothing was recorded, so it sent the instructions and the
    // coach's notice a second time.
    const staleRead = async (meta: Meta, inviteToken?: string) => {
      await agreementStep(meta, inviteToken);
      let first: Promise<{ status: number; json: Record<string, unknown> }> | null = null;
      setRpcGate(async () => {
        if (first) return;
        // The second press is at the claim, its read behind it: the first runs now, whole.
        first = ask({ cohortId: "et", enrollmentMeta: meta, inviteToken });
        await first;
      });
      const second = await ask({ cohortId: "et", enrollmentMeta: meta, inviteToken });
      setRpcGate(null);
      await quiet(() => runAfter());
      return { first: await (first as unknown as Promise<{ status: number; json: Record<string, unknown> }>), second };
    };
    setSignedIn(null);
    tables();
    const late = await staleRead(pat);
    check("a press whose read was out of date: both are answered, with the same details", late.first.status === 200 && late.second.status === 200 && details(late.first.json) === details(late.second.json), late);
    check("…one row, one seat at that row, one pending record", invites().length === 1 && liveHolds("pat@example.com").length === 1 && liveHolds("pat@example.com")[0].invite_id === invites()[0].id && rowsOf("enrollments").length === 1, { rows: invites().length, holds: liveHolds("pat@example.com"), records: rowsOf("enrollments").length });
    check("…and the instructions and the coach's notice once (the second press sent them again)", count(isInstructions) === 1 && count(isCoachNotice) === 1, mail.sent.map((m) => m.subject));
    check("…with the turn given back", flags("etransfer_press").length === 0, flags());
    // The invited child, by her link: the claim itself ties her hold to her
    // invitation, so a hold tied to it says nothing about who recorded.
    tables({ participants: [ava], assessment_bookings: [avaCredit], cohort_invites: [avaInvite()] });
    const lateInvited = await staleRead(signup(GRAN, [AVA_TYPED], "Gran Reyes"), "t-ava");
    check("the same for the invited child by her link: one row, her $20 once, each email once", lateInvited.first.status === 200 && lateInvited.second.status === 200 && invites().length === 1 && liveHolds(GRAN).length === 1 && liveHolds(GRAN)[0].credit_booking_id === avaCredit.id && count(isInstructions) === 1 && count(isCoachNotice) === 1, { answers: lateInvited, mails: mail.sent.map((m) => m.subject) });
    // Two presses by the link, the second reading just after the first's
    // claim (fix round 129b). The first press has claimed, so Ava's hold is
    // tied to her invitation, and has recorded nothing yet: it is held as it
    // takes the seat's turn while the second press runs up to its own turn.
    // On that tie alone the second press took the seat for recorded, asked
    // for no turn and went on beside the first: one row, and each email
    // twice.
    const justAfterTheClaim = async (meta: Meta, inviteToken: string, secondPressBy: { inviteToken?: string } = { inviteToken }) => {
      await agreementStep(meta, inviteToken);
      mail.sent = [];
      let second: Promise<{ status: number; json: Record<string, unknown> }> | null = null;
      let firstHeld = false;
      let letGo: (() => void) | null = null;
      let secondPress = "";
      let holdAtSecondRead: unknown = null;
      setAfterQuery(async (table, op, payload) => {
        const row = (Array.isArray(payload) ? payload[0] : payload) as Record<string, unknown> | null;
        if (firstHeld) {
          // Only the second press runs while the first is held.
          if (secondPress) return;
          if (table === "payment_flags" && op === "insert" && row?.kind === "etransfer_press") secondPress = "asked for the turn";
          else if (table === "cohort_invites" && op === "update") secondPress = "recorded without a turn";
          if (secondPress) letGo?.();
          return;
        }
        // The first press has claimed and is taking the seat's turn.
        if (second || table !== "payment_flags" || op !== "insert" || row?.kind !== "etransfer_press") return;
        holdAtSecondRead = rowsOf("seat_holds").map((h) => [h.kind, h.invite_id, h.status]);
        firstHeld = true;
        const held = new Promise<void>((resolve) => (letGo = resolve));
        // If the second press reaches neither, the first is let go.
        const unstick = setTimeout(() => letGo?.(), 4000);
        second = ask({ cohortId: "et", enrollmentMeta: meta, inviteToken: secondPressBy.inviteToken });
        await held;
        clearTimeout(unstick);
        firstHeld = false;
      });
      const first = await ask({ cohortId: "et", enrollmentMeta: meta, inviteToken });
      const other = second ? await (second as Promise<{ status: number; json: Record<string, unknown> }>) : null;
      setAfterQuery(null);
      await quiet(() => runAfter());
      return { first, second: other, secondPress, holdAtSecondRead };
    };
    tables({ participants: [ava], assessment_bookings: [avaCredit], cohort_invites: [avaInvite()] });
    const linkTwice = await justAfterTheClaim(signup(GRAN, [AVA_TYPED], "Gran Reyes"), "t-ava");
    check(
      "two presses by the link, the second reading just after the first's claim: her hold was tied to her invitation by that claim, with nothing recorded",
      JSON.stringify(linkTwice.holdAtSecondRead) === JSON.stringify([["etransfer", "i-ava", "held"]]),
      linkTwice.holdAtSecondRead
    );
    check("…the second press asks for the seat's turn (it went on without one)", linkTwice.secondPress === "asked for the turn", linkTwice.secondPress);
    check("…both are answered, with the same details", linkTwice.first.status === 200 && linkTwice.second?.status === 200 && details(linkTwice.first.json) === details(linkTwice.second.json), linkTwice);
    check("…one row, one seat at that row, her $20 once, one pending record", invites().length === 1 && invite("i-ava").payment_method === "etransfer" && liveHolds(GRAN).length === 1 && liveHolds(GRAN)[0].invite_id === "i-ava" && liveHolds(GRAN)[0].credit_booking_id === avaCredit.id && rowsOf("enrollments").length === 1, { rows: invites().length, holds: liveHolds(GRAN), records: rowsOf("enrollments").length });
    check("…and the instructions and the coach's notice once each (each went twice)", count(isInstructions) === 1 && count(isCoachNotice) === 1, mail.sent.map((m) => m.subject));
    check("…with the turn given back", flags("etransfer_press").length === 0, flags());
    // An ordinary second press by the link, long after the first: nothing new.
    mail.sent = [];
    const linkLater = await sentIt(signup(GRAN, [AVA_TYPED], "Gran Reyes"), "t-ava");
    check("…and a later press by the link sends nothing, makes no row and leaves no turn", linkLater.status === 200 && mail.sent.length === 0 && invites().length === 1 && liveHolds(GRAN).length === 1 && rowsOf("enrollments").length === 1 && flags("etransfer_press").length === 0, { linkLater, mails: mail.sent.map((m) => m.subject), flags: flags() });

    // The same race through a second door (fix round 129c): a signed-in
    // family presses by the link in one tab and from the dashboard, with no
    // link, in another. The first press's claim has tied Ava's hold to her
    // invitation and recorded nothing yet. The press with no link read that
    // tie as a transfer on record (the invitation is not one its own claim
    // names), asked for no turn and went on beside the first: one row, and
    // each email twice.
    setSignedIn(HOLDER);
    tables({ participants: [ava], assessment_bookings: [avaCredit], cohort_invites: [avaInvite()] });
    activated();
    const twoDoors = await justAfterTheClaim(signup(HOLDER.email, [AVA_PICKED]), "t-ava", {});
    check(
      "signed in, a press by the link and one from the dashboard just after its claim: her hold was tied to her invitation, with nothing recorded",
      JSON.stringify(twoDoors.holdAtSecondRead) === JSON.stringify([["etransfer", "i-ava", "held"]]),
      twoDoors.holdAtSecondRead
    );
    check("…the press from the dashboard asks for the seat's turn (it went on without one)", twoDoors.secondPress === "asked for the turn", twoDoors.secondPress);
    check("…both are answered, with the same details", twoDoors.first.status === 200 && twoDoors.second?.status === 200 && details(twoDoors.first.json) === details(twoDoors.second.json), twoDoors);
    check("…one row, one seat at that row, her $20 once, one pending record", invites().length === 1 && invite("i-ava").payment_method === "etransfer" && liveHolds(HOLDER.email).length === 1 && liveHolds(HOLDER.email)[0].invite_id === "i-ava" && liveHolds(HOLDER.email)[0].credit_booking_id === avaCredit.id && rowsOf("enrollments").length === 1, { rows: invites().length, holds: liveHolds(HOLDER.email), records: rowsOf("enrollments").length });
    check("…and the instructions, the coach's notice and the account email once each (the first two went twice)", count(isInstructions) === 1 && count(isCoachNotice) === 1 && count(isAccountNotice) === 1, mail.sent.map((m) => m.subject));
    check("…with the turn given back", flags("etransfer_press").length === 0, flags());
    mail.sent = [];
    const dashboardLater = await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    const linkAfterThat = await sentIt(signup(HOLDER.email, [AVA_PICKED]), "t-ava");
    check("…and a later press from either door sends nothing, makes no row and leaves no turn", dashboardLater.status === 200 && linkAfterThat.status === 200 && mail.sent.length === 0 && invites().length === 1 && liveHolds(HOLDER.email).length === 1 && rowsOf("enrollments").length === 1 && flags("etransfer_press").length === 0, { dashboardLater, linkAfterThat, mails: mail.sent.map((m) => m.subject), flags: flags() });

    // A second press that fails after its claim (fix round 129c). The first
    // press recorded the seat a while ago, and 6 hours of its hold are left.
    // The second press's claim renews the hold to the full 48, and the press
    // then fails before it records anything: the hold goes back as it stood,
    // with its 6 hours. It was left with the renewed 48: the press took the
    // hold as it read it after its own claim for the one the family had
    // before, so the seat stayed held long after its invitation ran out.
    const hoursLeft = (hold: Record<string, unknown> | undefined) => (new Date(String(hold?.expires_at)).getTime() - Date.now()) / 3600000;
    const secondPressFails = async (meta: Meta, inviteToken: string | undefined, failAtTheClaim: () => void) => {
      await agreementStep(meta, inviteToken);
      const first = await sentIt(meta, inviteToken);
      const hold = rowsOf("seat_holds")[0];
      // Six hours left, and never past its invitation's own end (129d): by
      // the link the invitation itself has six hours left, and the hold ends
      // with it to the millisecond, as the link left it.
      const inviteEnds = String(invites().find((i) => i.id === hold.invite_id)?.expires_at ?? "");
      const sixHours = soon();
      hold.expires_at = inviteEnds && inviteEnds < sixHours ? inviteEnds : sixHours;
      const before = { ...hold };
      mail.sent = [];
      // The claim itself still runs whole, and renews the hold.
      setRpcGate(() => {
        setRpcGate(null);
        failAtTheClaim();
      });
      const second = await sentIt(meta, inviteToken);
      setRpcGate(null);
      setReadFailure(null);
      return { first, second, before, after: { ...rowsOf("seat_holds")[0] } };
    };
    const asItStood = (r: Awaited<ReturnType<typeof secondPressFails>>) =>
      r.first.status === 200 &&
      r.second.status !== 200 &&
      r.after.id === r.before.id &&
      r.after.status === "held" &&
      r.after.expires_at === r.before.expires_at &&
      r.after.invite_id === r.before.invite_id &&
      r.after.credit_booking_id === r.before.credit_booking_id &&
      r.after.kind === r.before.kind;
    const shown = (r: Awaited<ReturnType<typeof secondPressFails>>) => ({ first: r.first.status, second: r.second, hoursBefore: hoursLeft(r.before).toFixed(2), hoursAfter: hoursLeft(r.after).toFixed(2), before: r.before, after: r.after });
    const toDraft = () => {
      rowsOf("cohorts")[0].status = "draft";
    };
    setSignedIn(null);
    tables({ participants: [ava], assessment_bookings: [avaCredit], cohort_invites: [avaInvite()] });
    const draftByLink = await secondPressFails(signup(GRAN, [AVA_TYPED], "Gran Reyes"), "t-ava", toDraft);
    check("a second press by the link that fails after its claim (the block went back to draft): her hold is put back with the 6 hours it had (it was left with the renewed 48)", asItStood(draftByLink) && hoursLeft(draftByLink.after) < 7, shown(draftByLink));
    check("…with nothing sent, no second row and the turn given back", mail.sent.length === 0 && invites().length === 1 && rowsOf("enrollments").length === 1 && flags("etransfer_press").length === 0, { mails: mail.sent.map((m) => m.subject), flags: flags() });
    tables();
    const draftTyped = await secondPressFails(pat, undefined, toDraft);
    check("the same with no link, a typed child: the hold keeps its 6 hours", asItStood(draftTyped) && hoursLeft(draftTyped.after) < 7 && mail.sent.length === 0 && flags("etransfer_press").length === 0, shown(draftTyped));
    // A failure further on, once the seats are held: the amount cannot be read.
    setSignedIn(HOLDER);
    tables({ participants: [ava], assessment_bookings: [avaCredit], cohort_invites: [avaInvite()] });
    activated();
    const unreadable = await secondPressFails(signup(HOLDER.email, [AVA_PICKED]), "t-ava", () =>
      setReadFailure((table) => (table === "assessment_bookings" ? { code: "57014", message: "canceling statement due to statement timeout" } : null))
    );
    check("…and when the amount cannot be read after the claim: the hold keeps its 6 hours and her $20", asItStood(unreadable) && hoursLeft(unreadable.after) < 7 && unreadable.after.credit_booking_id === avaCredit.id && mail.sent.length === 0 && flags("etransfer_press").length === 0, shown(unreadable));
    // A second press that goes through is as it was: the hold ends when the
    // invitation does, and nothing is sent.
    setSignedIn(null);
    tables({ participants: [ava], assessment_bookings: [avaCredit], cohort_invites: [avaInvite()] });
    const goesThrough = await secondPressFails(signup(GRAN, [AVA_TYPED], "Gran Reyes"), "t-ava", () => undefined);
    check("a second press that goes through is as it was: the hold ends with her invitation, and nothing is sent", goesThrough.second.status === 200 && goesThrough.after.id === goesThrough.before.id && goesThrough.after.expires_at === invite("i-ava").expires_at && goesThrough.after.invite_id === "i-ava" && mail.sent.length === 0 && flags("etransfer_press").length === 0, shown(goesThrough));

    // A hold tied to an invitation never outlives it (fix round 129d). Ava's
    // invitation has 6 hours left. The first press records her seat, and her
    // hold ends when her invitation does. A second press's claim renews the
    // hold to the full 48 hours and the press then fails (the block went
    // back to draft): the hold is put back no later than her invitation's
    // end. In each of the three cases below it was left with 48 hours,
    // because the time it had was taken from this press's own read of the
    // holds before its claim, and that read was missing or out of date.
    const gran = signup(GRAN, [AVA_TYPED], "Gran Reyes");
    const endsWithHerInvitation = (r: Awaited<ReturnType<typeof secondPressFails>>) =>
      asItStood(r) && r.before.invite_id === "i-ava" && r.before.expires_at === invite("i-ava").expires_at && hoursLeft(r.after) < 7;
    const nothingMore = () => mail.sent.length === 0 && invites().length === 1 && rowsOf("enrollments").length === 1 && flags("etransfer_press").length === 0;

    // 1. The second press read the holds before the first press's claim:
    // it read none. The first press then runs whole, and the second claims.
    tables({ participants: [ava], assessment_bookings: [avaCredit], cohort_invites: [avaInvite()] });
    const readBeforeTheClaim = await (async () => {
      await agreementStep(gran, "t-ava");
      let first: Promise<{ status: number; json: Record<string, unknown> }> | null = null;
      let before: Record<string, unknown> = {};
      let readAtTheClaim = -1;
      setRpcGate(async () => {
        if (first) return;
        // The second press is at the claim, its read behind it.
        readAtTheClaim = rowsOf("seat_holds").length;
        first = ask({ cohortId: "et", enrollmentMeta: gran, inviteToken: "t-ava" });
        await first;
        await quiet(() => runAfter());
        mail.sent = [];
        before = { ...rowsOf("seat_holds")[0] };
        toDraft();
      });
      const second = await ask({ cohortId: "et", enrollmentMeta: gran, inviteToken: "t-ava" });
      setRpcGate(null);
      await quiet(() => runAfter());
      return { first: await (first as unknown as Promise<{ status: number; json: Record<string, unknown> }>), second, before, after: { ...rowsOf("seat_holds")[0] }, readAtTheClaim };
    })();
    check("129d, a second press that read the holds before the first press's claim (it read none) and then fails: her hold ends with her invitation, 6 hours on (it was left with the renewed 48)", readBeforeTheClaim.readAtTheClaim === 0 && endsWithHerInvitation(readBeforeTheClaim), { readAtTheClaim: readBeforeTheClaim.readAtTheClaim, ...shown(readBeforeTheClaim) });
    check("…with her invitation, her $20 and the first press's record as they stood, nothing sent and the turn given back", readBeforeTheClaim.after.credit_booking_id === avaCredit.id && nothingMore(), { mails: mail.sent.map((m) => m.subject), flags: flags() });

    // 2. The second press read the holds between the first press's claim
    // and its link: the hold was tied to her invitation by that claim and
    // still had the claim's full 48 hours. The first press then records (its
    // link ends the hold with her invitation), and the second claims.
    tables({ participants: [ava], assessment_bookings: [avaCredit], cohort_invites: [avaInvite()] });
    const betweenTheClaimAndTheLink = async (asTheSecondClaims: () => void = () => undefined) => {
      await agreementStep(gran, "t-ava");
      mail.sent = [];
      let started = false;
      let second: Promise<{ status: number; json: Record<string, unknown> }> | null = null;
      let secondAtTheClaim = false;
      let letSecondClaim: () => void = () => undefined;
      let holdAtSecondRead: Record<string, unknown> = {};
      setAfterQuery(async (table, op, payload) => {
        const row = (Array.isArray(payload) ? payload[0] : payload) as Record<string, unknown> | null;
        // The first press has claimed and is taking the seat's turn.
        if (started || table !== "payment_flags" || op !== "insert" || row?.kind !== "etransfer_press") return;
        started = true;
        holdAtSecondRead = { ...rowsOf("seat_holds")[0] };
        let reached: () => void = () => undefined;
        const atTheClaim = new Promise<void>((resolve) => (reached = resolve));
        const go = new Promise<void>((resolve) => (letSecondClaim = resolve));
        // The second press reads the holds and is held at its claim.
        setRpcGate(async () => {
          setRpcGate(null);
          secondAtTheClaim = true;
          reached();
          await go;
          asTheSecondClaims();
        });
        // If the second press never reaches its claim, the first is let go.
        const unstick = setTimeout(() => reached(), 4000);
        second = ask({ cohortId: "et", enrollmentMeta: gran, inviteToken: "t-ava" });
        await atTheClaim;
        clearTimeout(unstick);
      });
      const first = await ask({ cohortId: "et", enrollmentMeta: gran, inviteToken: "t-ava" });
      setAfterQuery(null);
      await quiet(() => runAfter());
      mail.sent = [];
      const before = { ...rowsOf("seat_holds")[0] };
      toDraft();
      letSecondClaim();
      const other = second ? await (second as Promise<{ status: number; json: Record<string, unknown> }>) : { status: 0, json: {} };
      setRpcGate(null);
      await quiet(() => runAfter());
      setReadFailure(null);
      return { first, second: other, before, after: { ...rowsOf("seat_holds")[0] }, secondAtTheClaim, holdAtSecondRead };
    };
    const readBeforeTheLink = await betweenTheClaimAndTheLink();
    check(
      "129d, a second press that read the holds between the first press's claim and its link: what it read was her hold tied to her invitation with the claim's full 48 hours",
      readBeforeTheLink.secondAtTheClaim && readBeforeTheLink.holdAtSecondRead.invite_id === "i-ava" && readBeforeTheLink.holdAtSecondRead.status === "held" && hoursLeft(readBeforeTheLink.holdAtSecondRead) > 47,
      { secondAtTheClaim: readBeforeTheLink.secondAtTheClaim, read: readBeforeTheLink.holdAtSecondRead }
    );
    check("…and when it then fails, her hold ends with her invitation, 6 hours on (it was put back with the 48 it read)", endsWithHerInvitation(readBeforeTheLink), shown(readBeforeTheLink));
    check("…with her $20 and the first press's record as they stood, nothing sent and the turn given back", readBeforeTheLink.after.credit_booking_id === avaCredit.id && nothingMore(), { mails: mail.sent.map((m) => m.subject), flags: flags() });

    // 3. The second press could not read the holds before its claim (the
    // read failed, and answers none), long after the first press recorded.
    tables({ participants: [ava], assessment_bookings: [avaCredit], cohort_invites: [avaInvite()] });
    const readFailed = await (async () => {
      await agreementStep(gran, "t-ava");
      const first = await sentIt(gran, "t-ava");
      mail.sent = [];
      // The press's read of its own holds is its last read of the holds
      // before the claim (the claim itself reads through its function). An
      // ordinary second press, which goes through, counts how many it makes.
      let reads = 0;
      let ownRead = 0;
      setReadFailure((table) => (table === "seat_holds" && ++reads < 0 ? { code: "57014", message: "" } : null));
      setRpcGate(() => {
        setRpcGate(null);
        ownRead = reads;
      });
      const counted = await sentIt(gran, "t-ava");
      mail.sent = [];
      const before = { ...rowsOf("seat_holds")[0] };
      // The same press again, and that one read fails.
      reads = 0;
      let refusedReads = 0;
      setReadFailure((table) => (table === "seat_holds" && ++reads === ownRead && ++refusedReads > 0 ? { code: "57014", message: "canceling statement due to statement timeout" } : null));
      let claimed = false;
      setRpcGate(() => {
        setRpcGate(null);
        setReadFailure(null);
        claimed = true;
        toDraft();
      });
      const second = await sentIt(gran, "t-ava");
      setRpcGate(null);
      setReadFailure(null);
      return { first, counted, second, before, after: { ...rowsOf("seat_holds")[0] }, ownRead, refusedReads, claimed };
    })();
    check("129d, a second press whose read of its own holds failed before its claim, and which then fails: her hold ends with her invitation, 6 hours on (it was left with the renewed 48)", readFailed.counted.status === 200 && readFailed.ownRead > 0 && readFailed.claimed && readFailed.refusedReads === 1 && endsWithHerInvitation(readFailed), { counted: readFailed.counted.status, ownRead: readFailed.ownRead, refusedReads: readFailed.refusedReads, claimed: readFailed.claimed, ...shown(readFailed) });
    check("…with her $20 and the first press's record as they stood, nothing sent and the turn given back", readFailed.after.credit_booking_id === avaCredit.id && nothingMore(), { mails: mail.sent.map((m) => m.subject), flags: flags() });

    // An invitation's end that has passed bounds nothing (fix round 129e).
    // Ava's own row still reads "invited", and its time ran out an hour ago.
    // A press from the dashboard records her seat at that row and holds it
    // for the block's 48 hours: the link leaves the hold's time alone when
    // the row's own has passed. A second press then fails after its claim.
    // Her hold was put back to the row's end, an hour gone: the family had
    // just been told the seat was held, and no seat was held.
    setSignedIn(HOLDER);
    tables({ participants: [ava], assessment_bookings: [avaCredit], cohort_invites: [avaInvite({ expires_at: new Date(Date.now() - 3600 * 1000).toISOString() })] });
    activated();
    const lapsedRow = await (async () => {
      const dashboard = signup(HOLDER.email, [AVA_PICKED]);
      await agreementStep(dashboard);
      const first = await sentIt(dashboard);
      mail.sent = [];
      const before = { ...rowsOf("seat_holds")[0] };
      setRpcGate(() => {
        setRpcGate(null);
        toDraft();
      });
      const second = await sentIt(dashboard);
      setRpcGate(null);
      return { first, second, before, after: { ...rowsOf("seat_holds")[0] } };
    })();
    check(
      "129e, her row reads invited and its time ran out an hour ago: a press from the dashboard records her seat at that row and holds it 48 hours",
      lapsedRow.first.status === 200 && invites().length === 1 && invite("i-ava").payment_method === "etransfer" && hoursLeft(invite("i-ava")) < 0 && lapsedRow.before.invite_id === "i-ava" && lapsedRow.before.status === "held" && hoursLeft(lapsedRow.before) > 47,
      { first: lapsedRow.first, rows: invites().map((i) => [i.id, i.status, i.payment_method, i.expires_at]), before: lapsedRow.before }
    );
    check("…and a second press that fails after its claim puts her hold back with the time it had (it was put back to the row's end, an hour gone)", asItStood(lapsedRow) && hoursLeft(lapsedRow.after) > 47, shown(lapsedRow));
    check("…with her $20 as it stood, nothing sent, no second row and the turn given back", lapsedRow.after.credit_booking_id === lapsedRow.before.credit_booking_id && mail.sent.length === 0 && invites().length === 1 && rowsOf("enrollments").length === 1 && flags("etransfer_press").length === 0, { mails: mail.sent.map((m) => m.subject), flags: flags() });

    // The read under the turn fails (fix round 129e). As in case 2 above,
    // the second press read the holds between the first press's claim and
    // its link: her hold tied to her invitation, with the claim's 48 hours
    // and no $20 on it yet. The first press records, the second claims and
    // takes the turn, and its second read of the holds fails. The press then
    // fails (the block went back to draft). Her hold was put back as that
    // first read had it: 48 hours, and its $20 reservation dropped.
    setSignedIn(null);
    tables({ participants: [ava], assessment_bookings: [avaCredit], cohort_invites: [avaInvite()] });
    let holdReads = 0;
    const rereadFailed = await betweenTheClaimAndTheLink(() =>
      // The first read of the holds after the claim is the one under the turn.
      setReadFailure((table) => (table === "seat_holds" && ++holdReads === 1 ? { code: "57014", message: "canceling statement due to statement timeout" } : null))
    );
    check(
      "129e, a second press that read the holds between the first press's claim and its link (48 hours, no $20 yet), and whose read under its turn then fails",
      rereadFailed.secondAtTheClaim && holdReads >= 1 && rereadFailed.holdAtSecondRead.invite_id === "i-ava" && (rereadFailed.holdAtSecondRead.credit_booking_id ?? null) === null && hoursLeft(rereadFailed.holdAtSecondRead) > 47 && rereadFailed.before.credit_booking_id === avaCredit.id,
      { secondAtTheClaim: rereadFailed.secondAtTheClaim, holdReads, read: rereadFailed.holdAtSecondRead, before: rereadFailed.before }
    );
    check("…when it then fails, her hold ends with her invitation, 6 hours on (it went back with the 48 it first read)", endsWithHerInvitation(rereadFailed), shown(rereadFailed));
    check("…and keeps her $20 (the reservation was dropped), with the first press's record as it stood, nothing sent and the turn given back", rereadFailed.after.credit_booking_id === avaCredit.id && nothingMore(), { credit: rereadFailed.after.credit_booking_id, mails: mail.sent.map((m) => m.subject), flags: flags() });

    // The read that tells a failure from "no hold", and the put-back that leaves a $20 it could not read.
    tables({ seat_holds: [{ id: "h-ava", cohort_id: "et", email: HOLDER.email, seat_key: "k-ava", kind: "etransfer", status: "held", expires_at: soon(), invite_id: "i-ava", credit_booking_id: avaCredit.id }] });
    const readWhole = await holdsDb.readOwnLiveHoldsOrNull({ cohortId: "et", email: HOLDER.email, seatKeys: ["k-ava"] });
    const readNone = await holdsDb.readOwnLiveHoldsOrNull({ cohortId: "et", email: HOLDER.email, seatKeys: ["k-other"] });
    setReadFailure((table) => (table === "seat_holds" ? { code: "57014", message: "canceling statement due to statement timeout" } : null));
    const readRefused = await quiet(() => holdsDb.readOwnLiveHoldsOrNull({ cohortId: "et", email: HOLDER.email, seatKeys: ["k-ava"] }));
    const readRefusedAsBefore = await quiet(() => holdsDb.readOwnLiveHolds({ cohortId: "et", email: HOLDER.email, seatKeys: ["k-ava"] }));
    setReadFailure(null);
    check("a read of the family's holds that fails answers null, and one that finds no hold answers none; the read every other caller uses answers none for both, as it did", readWhole?.length === 1 && readWhole[0].credit_booking_id === avaCredit.id && readNone?.length === 0 && readRefused === null && readRefusedAsBefore.length === 0, { readWhole, readNone, readRefused, readRefusedAsBefore });
    const sixHours = String(rowsOf("seat_holds")[0].expires_at);
    rowsOf("seat_holds")[0].expires_at = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
    const wasTied = { id: "h-ava", kind: "etransfer", expires_at: sixHours, credit_booking_id: null, invite_id: "i-ava" };
    await quiet(() => holdsDb.giveBackSeatHolds(["h-ava"], [{ ...wasTied, creditAsItStands: true }]));
    const keptCredit = { ...rowsOf("seat_holds")[0] };
    await quiet(() => holdsDb.giveBackSeatHolds(["h-ava"], [wasTied]));
    check("a hold put back with a $20 that could not be read gets its time and keeps the $20 it has; one whose $20 was read gets that back too, as it did", keptCredit.expires_at === sixHours && keptCredit.credit_booking_id === avaCredit.id && keptCredit.status === "held" && (rowsOf("seat_holds")[0].credit_booking_id ?? null) === null, { keptCredit, after: rowsOf("seat_holds")[0] });

    // The time a hold is put back with: the earlier of the two, whichever is known.
    const at = (hours: number) => new Date(Date.UTC(2027, 0, 1, hours)).toISOString();
    check(
      "the time a hold tied to an invitation goes back with is the earlier of the time it had and its invitation's end, and whichever of the two is known",
      holdsDb.restoredHoldEnd(at(48), at(6)) === at(6) && holdsDb.restoredHoldEnd(at(6), at(48)) === at(6) && holdsDb.restoredHoldEnd(undefined, at(6)) === at(6) && holdsDb.restoredHoldEnd(at(6), null) === at(6) && holdsDb.restoredHoldEnd(undefined, null) === null && holdsDb.restoredHoldEnd("not a time", at(6)) === at(6)
    );
    tables({ cohort_invites: [avaInvite(), avaInvite({ id: "i-none", token: "t-none", expires_at: null })] });
    const ends = await holdsDb.readInviteEnds(["i-ava", "i-none", "i-gone", null, "i-ava"]);
    setReadFailure((table) => (table === "cohort_invites" ? { code: "57014", message: "canceling statement due to statement timeout" } : null));
    const unread = await quiet(() => holdsDb.readInviteEnds(["i-ava"]));
    setReadFailure(null);
    check("an invitation's end is read from its own row; one with no time, one that is gone and a failed read answer nothing", ends.size === 1 && ends.get("i-ava") === invite("i-ava").expires_at && unread.size === 0, { ends: [...ends], unread: [...unread] });

    // A press that fails after the other recorded leaves that record standing.
    setSignedIn(null);
    tables();
    const lateTwo = await staleRead(signup("pat@example.com", [{ name: "Pat Lee" }, { name: "Quinn Lee" }], "Pat Lee"));
    check("two children on each press: a row and a seat for each, and each email once for each", lateTwo.first.status === 200 && lateTwo.second.status === 200 && invites().length === 2 && liveHolds("pat@example.com").length === 2 && count(isInstructions) === 2 && count(isCoachNotice) === 2, { rows: invites().length, mails: mail.sent.map((m) => m.subject) });

    // Without the flags table (migration 0015 not run) the route goes on as before.
    tables();
    setFlagsMigrated(false);
    const off = await sentIt(pat);
    const offAgain = await sentIt(pat);
    setFlagsMigrated(true);
    check("with no flags table the route goes on as it did: recorded once, and a second press sends nothing", off.status === 200 && offAgain.status === 200 && invites().length === 1 && count(isInstructions) === 1, { off, offAgain });
  }

  // ─── 5 ─────────────────────────────────────────────────────────────────────
  console.log(`\n5. A second press saves no second pending record [${rule}]`);
  {
    setSignedIn(HOLDER);
    tables({ participants: [ava] });
    activated();
    await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    check("the first press saves one record for the child", rowsOf("enrollments").length === 1 && rowsOf("enrollments")[0].status === "pending" && rowsOf("enrollments")[0].participant_name === "Ava Reyes", rowsOf("enrollments"));
    await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    await sentIt(signup(HOLDER.email.toUpperCase(), [AVA_PICKED]));
    check("a second and a third press save no other (there were three)", rowsOf("enrollments").length === 1, rowsOf("enrollments").map((e) => [e.participant_name, e.status]));
    await sentIt(signup(HOLDER.email, [AVA_PICKED, BEN]));
    check("a press that adds her brother saves his, and still one for her", rowsOf("enrollments").length === 2 && rowsOf("enrollments").filter((e) => e.participant_name === "Ava Reyes").length === 1 && rowsOf("enrollments").filter((e) => e.participant_name === "Ben Reyes").length === 1, rowsOf("enrollments").map((e) => e.participant_name));
    for (const hold of rowsOf("seat_holds")) hold.expires_at = new Date(Date.now() - 60 * 1000).toISOString();
    await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    check("after the hold has run out, a new press is still the same record", rowsOf("enrollments").filter((e) => e.participant_name === "Ava Reyes").length === 1, rowsOf("enrollments").map((e) => e.participant_name));

    setSignedIn(null);
    tables();
    const twins = signup("pat@example.com", [{ name: "Sam Lee" }, { name: "Sam Lee" }], "Pat Lee");
    await sentIt(twins);
    check("two children of one name on one press keep a record each", rowsOf("enrollments").length === 2, rowsOf("enrollments").length);
    await sentIt(twins);
    check("…and a second press adds none", rowsOf("enrollments").length === 2, rowsOf("enrollments").length);
    await sentIt(signup("robin@example.com", [{ name: "Sam Lee" }], "Robin Lee"));
    check("another family's child of the same name has a record of their own", rowsOf("enrollments").length === 3 && rowsOf("enrollments").filter((e) => e.contact_email === "robin@example.com").length === 1, rowsOf("enrollments").map((e) => e.contact_email));
    rowsOf("enrollments").find((e) => e.contact_email === "robin@example.com")!.status = "paid";
    for (const hold of rowsOf("seat_holds")) hold.expires_at = new Date(Date.now() - 60 * 1000).toISOString();
    setAfterQuery(null);
    check("a record that is paid is not a pending one: it is never reused", rowsOf("enrollments").filter((e) => e.status === "paid").length === 1);
  }

  // ─── 6 ─────────────────────────────────────────────────────────────────────
  console.log(`\n6. An account email that failed is sent again, and never twice [${rule}]`);
  {
    setSignedIn(HOLDER);
    tables({ participants: [ava] });
    activated();
    const subjects = () => mail.sent.map((m) => m.subject);
    // The mail service refuses the account email, and the test counts how
    // often it was asked. A refused message is not in mail.sent.
    let refusedTimes = 0;
    const refuseAccountEmail = () => {
      refusedTimes = 0;
      mail.refuse = (m) => isAccountNotice(m) && ++refusedTimes > 0;
    };
    refuseAccountEmail();
    const first = await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    check("the first press: the instructions and the coach's notice go, and the account email is refused", first.status === 200 && count(isInstructions) === 1 && count(isCoachNotice) === 1 && refusedTimes === 1 && count(isAccountNotice) === 0, subjects());
    check("…and the refusal is kept against the seat, with nothing about a person", flags("account_email_failed").length === 1 && rowsOf("payment_flags").filter((f) => f.kind === "account_email_failed").every((f) => f.email === null && f.player_name === null && f.cohort_id === null && f.detail === null), flags());
    check("…where the coach's page never lists it: that list is read by group, and the row names none", (await (await import("../lib/paymentFlagsDb")).listOpenPaymentFlags("et")).length === 0);
    mail.refuse = null;
    const second = await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    check("a later press sends the account email again (it sent nothing for as long as the hold lasted)", second.status === 200 && count(isAccountNotice) === 1, subjects());
    check("…naming the child, and with no second instructions email or coach notice", Boolean(mail.sent.filter(isAccountNotice).pop()?.subject.startsWith("Ava's spot")) && count(isInstructions) === 1 && count(isCoachNotice) === 1, subjects());
    const third = await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    const fourth = await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    check("once it has gone, no press sends it again", third.status === 200 && fourth.status === 200 && count(isAccountNotice) === 1 && flags("account_email_failed").length === 0, subjects());

    // Refused twice, then accepted: sent on the third press, once.
    tables({ participants: [ava] });
    activated();
    refuseAccountEmail();
    await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    check("refused again on the second press: it is still owed", refusedTimes === 2 && count(isAccountNotice) === 0 && flags("account_email_failed").length === 1, { refusedTimes, sent: subjects(), flags: flags() });
    mail.refuse = null;
    await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    check("…and goes on the third, once", count(isAccountNotice) === 1 && flags("account_email_failed").length === 0, subjects());

    // Two later presses at once: only one sends it.
    tables({ participants: [ava] });
    activated();
    refuseAccountEmail();
    await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    mail.refuse = null;
    const before = count(isAccountNotice);
    await Promise.all([ask({ cohortId: "et", enrollmentMeta: signup(HOLDER.email, [AVA_PICKED]) }), ask({ cohortId: "et", enrollmentMeta: signup(HOLDER.email, [AVA_PICKED]) })]);
    await quiet(() => runAfter());
    check("two later presses at once: the email goes once", count(isAccountNotice) === before + 1, subjects());

    // A sibling added later: the email that failed for Ava goes with his.
    tables({ participants: [ava] });
    activated();
    refuseAccountEmail();
    await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    mail.refuse = null;
    const withBen = count(isAccountNotice);
    await sentIt(signup(HOLDER.email, [AVA_PICKED, BEN]));
    check("a press that adds her brother sends one account email, and the refusal is settled", withBen === 0 && count(isAccountNotice) === 1 && flags("account_email_failed").length === 0, subjects());
    await sentIt(signup(HOLDER.email, [AVA_PICKED, BEN]));
    check("…and the next press sends none", count(isAccountNotice) === withBen + 1, subjects());

    // An account email that went is never sent again (backlog #121), with
    // or without the flags table.
    for (const on of [true, false]) {
      tables({ participants: [ava] });
      activated();
      setFlagsMigrated(on);
      await sentIt(signup(HOLDER.email, [AVA_PICKED]));
      await sentIt(signup(HOLDER.email, [AVA_PICKED]));
      check(`an account email that went is sent once${on ? "" : ", with no flags table too"}`, count(isAccountNotice) === 1 && count(isInstructions) === 1, subjects());
    }
    tables({ participants: [ava] });
    activated();
    setFlagsMigrated(false);
    refuseAccountEmail();
    await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    mail.refuse = null;
    const offAgain = await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    setFlagsMigrated(true);
    check("with no flags table a failed one is not retried, as before, and the press still goes through", offAgain.status === 200 && refusedTimes === 1 && count(isAccountNotice) === 0 && count(isInstructions) === 1, subjects());
    setAuthUsers([]);
  }
  }

  // ─── 7 ─────────────────────────────────────────────────────────────────────
  console.log("\n7. The seat's turn and the failed-email record use no delete");
  {
    claimRule = "0016";
    tables();
    const source = readFileSync(join(process.cwd(), "src/lib/etransferPress.ts"), "utf8");
    check("the module deletes nothing: migration 0015 grants the server select, insert and update on the table", !/\.delete\s*\(/.test(source));
    const denied = await createServiceClient().from("payment_flags").delete().eq("kind", "etransfer_press");
    check("…and the stand-in refuses a delete on that table, as the database would", denied.error?.code === "42501", denied.error);

    const turnRows = (ref: string) => rowsOf("payment_flags").filter((f) => f.kind === "etransfer_press" && f.ref === ref);
    const a = await press.takeEtransferPress(["h1"]);
    const b = await press.takeEtransferPress(["h1"]);
    check("a turn is taken by one press, and the next finds it taken", a.status === "mine" && b.status === "theirs", { a, b });
    await press.giveBackEtransferPress(["h1"]);
    const began = Date.now();
    const c = await press.takeEtransferPress(["h1"]);
    check("given back, it is taken again at once (with the delete refused it stayed taken)", c.status === "mine" && c.recorded.length === 0 && Date.now() - began < 1000 && (await press.etransferPressEnded(["h1"], { waitMs: 0 })) === false, c);
    await press.giveBackEtransferPress(["h1"], ["h1"]);
    check("…and given back again it is free", flags("etransfer_press").length === 0 && (await press.etransferPressEnded(["h1"], { waitMs: 0 })) === true, flags());
    const d = await press.takeEtransferPress(["h1"]);
    check("a press that recorded the seat says so as it gives the turn back, and the next press to take it is told", d.status === "mine" && d.recorded.includes("h1"), d);
    await press.giveBackEtransferPress(["h1"]);
    const e = await press.takeEtransferPress(["h1"]);
    check("…and stays told after a press that recorded nothing", e.status === "mine" && e.recorded.includes("h1"), e);
    await press.giveBackEtransferPress(["h1"]);
    check("one row a seat, however often its turn is taken", turnRows("h1").length === 1, turnRows("h1").length);

    const both = await Promise.all([press.takeEtransferPress(["h1"]), press.takeEtransferPress(["h1"])]);
    check("of two presses asking at once for a turn that was given back, one gets it", both.filter((t) => t.status === "mine").length === 1 && both.filter((t) => t.status === "theirs").length === 1, both);
    await press.giveBackEtransferPress(["h1"]);

    // A press that stopped dead leaves its turn open.
    await press.takeEtransferPress(["h2"]);
    const soonAfter = await press.takeEtransferPress(["h2"]);
    check("a turn a press never gave back is still taken a moment later (the press may be alive)", soonAfter.status === "theirs" && (await press.etransferPressEnded(["h2"], { waitMs: 200, stepMs: 50 })) === false, soonAfter);
    const muchLater = await press.takeEtransferPress(["h2"], new Date(Date.now() + press.PRESS_STALE_MS + 1000));
    check("…and once it is stale the next press takes it over, with no wait", muchLater.status === "mine", muchLater);
    await press.giveBackEtransferPress(["h2"]);

    // All or none.
    await press.takeEtransferPress(["h3"]);
    const some = await press.takeEtransferPress(["h4", "h3"]);
    check("two seats, one taken by another press: neither turn is kept", some.status === "theirs" && !flags("etransfer_press").some(([, ref]) => ref === "h4"), { some, open: flags("etransfer_press") });

    // The account email that failed.
    await press.noteAccountEmailFailed(["s1"]);
    await press.noteAccountEmailFailed(["s1"]);
    check("a refusal is kept once for a seat", flags("account_email_failed").length === 1, flags("account_email_failed"));
    const taken = await Promise.all([press.takeFailedAccountEmails(["s1"]), press.takeFailedAccountEmails(["s1"])]);
    check("of two presses, one takes it (with the delete refused, neither did, and the email was never sent again)", taken.flat().length === 1 && taken.flat()[0] === "s1", taken);
    check("…and it is then owed no more", (await press.takeFailedAccountEmails(["s1"])).length === 0 && flags("account_email_failed").length === 0);
    await press.noteAccountEmailFailed(["s1"]);
    check("refused again, it is owed again, on the same row", flags("account_email_failed").length === 1 && rowsOf("payment_flags").filter((f) => f.kind === "account_email_failed" && f.ref === "s1").length === 1 && (await press.takeFailedAccountEmails(["s1"])).length === 1);
  }

  // ─── 8 ─────────────────────────────────────────────────────────────────────
  console.log("\n8. The coach's paid mark finds the sign-up typed with the name edited");
  {
    claimRule = "0016";
    const paidOnRecord = () =>
      paidSeatCount(
        invites().map((i) => paidInviteOf(i as { email: string | null; status: string; payment_method?: string | null }, i.participant_id === AVA ? "Ava Reyes" : ((i.player_name as string | null) ?? null))),
        rowsOf("enrollments").map((e) => ({ contact_email: (e.contact_email as string | null) ?? null, participant_name: (e.participant_name as string | null) ?? null, status: String(e.status) }))
      );
    const record = (name: string) => rowsOf("enrollments").find((e) => e.participant_name === name);
    const edited = signup(HOLDER.email, [{ name: "Ava M. Reyes" }, BEN]);

    setSignedIn(null);
    tables({ cohorts: [cohortRow({ capacity_max: 3 })], participants: [ava], assessment_bookings: [avaCredit], cohort_invites: [avaInvite()] });
    const sent = await sentIt(edited, "t-ava");
    check("the sign-up: Ava's name edited on her own invitation, and her brother on a row of his own", sent.status === 200 && invite("i-ava").payment_method === "etransfer" && Boolean(record("Ava M. Reyes")) && Boolean(record("Ben Reyes")), { sent, records: rowsOf("enrollments").map((e) => [e.participant_name, e.status]) });
    const marked = await quiet(() => actions.adminMarkInvitePaid("et", "i-ava"));
    check("the coach marks Ava's seat paid", marked.ok === true && invite("i-ava").status === "paid", marked);
    check("…and her sign-up record reads paid (it stayed pending: it was looked for by the exact name)", rowsOf("enrollments").filter((e) => e.status === "paid").length === 1 && record("Ava Reyes")?.status === "paid", rowsOf("enrollments").map((e) => [e.participant_name, e.status]));
    check("…in the name on file, so the record and the seat are one seat: counted once", !record("Ava M. Reyes") && paidOnRecord() === 1, { names: rowsOf("enrollments").map((e) => e.participant_name), paid: paidOnRecord() });
    check("…and her brother's record is not moved", record("Ben Reyes")?.status === "pending", record("Ben Reyes"));
    // A seat marked paid a moment ago is counted by its hold too, for a
    // minute (the claim's own rule): the minute is over here.
    for (const hold of rowsOf("seat_holds").filter((h) => h.status === "paid")) hold.paid_at = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const other = await holdSeatsForPayment(holdsDb.seatHoldStore, { cohortId: "et", email: "other@example.com", kind: "etransfer", seatKeys: ["n:zed"], capacityMax: 3, paidSeats: 0, expiresAt: new Date(Date.now() + 3600 * 1000) });
    check("…the claim counts one paid seat too: of three seats, with Ben's held, another family gets the third", other.status === "held", other);
    const undone = await quiet(() => actions.adminMarkInviteUnpaid("et", "i-ava"));
    check("the mark taken back: her record is pending again, and her brother's as it was", undone.ok === true && record("Ava Reyes")?.status === "pending" && record("Ben Reyes")?.status === "pending" && paidOnRecord() === 0, rowsOf("enrollments").map((e) => [e.participant_name, e.status]));
    const again = await quiet(() => actions.adminMarkInvitePaid("et", "i-ava"));
    check("…and marked again: paid again, still one seat", again.ok === true && record("Ava Reyes")?.status === "paid" && paidOnRecord() === 1, rowsOf("enrollments").map((e) => [e.participant_name, e.status]));

    // The rule on its own.
    const rows = [
      { id: "r1", participant_name: "Ava M. Reyes", created_at: "2026-12-01T10:00:00Z" },
      { id: "r2", participant_name: "Ben Reyes", created_at: "2026-12-01T10:01:00Z" },
    ];
    const byFile = inviteRowPlan({ namesStored: true, seatName: "Ava Reyes", rows, nameOnFile: true });
    check("the rule: an account's player's rows are found with the name edited, and take the name on file", JSON.stringify(byFile.ids) === '["r1"]' && byFile.takeName === "Ava Reyes" && byFile.sheet !== "all" && byFile.sheet !== "none" && byFile.sheet.name === "Ava Reyes" && Boolean(byFile.sheet.sameChild), byFile);
    const typedSeat = inviteRowPlan({ namesStored: true, seatName: "Ava Reyes", rows });
    check("…a seat that names a typed player is still that exact name's: no row moves", typedSeat.ids.length === 0 && typedSeat.sheet === "none", typedSeat);
    const exactFirst = inviteRowPlan({ namesStored: true, seatName: "Ava Reyes", rows: [...rows, { id: "r3", participant_name: "ava  reyes", created_at: "2026-12-01T10:02:00Z" }], nameOnFile: true });
    check("…a row in the exact name is the one that moves, as it was, and keeps its name", JSON.stringify(exactFirst.ids) === '["r3"]' && exactFirst.takeName === undefined, exactFirst);
    const twoAvas = inviteRowPlan({ namesStored: true, seatName: "Ava Reyes", rows, nameOnFile: true, otherSeatNames: ["ava m. reyes"] });
    check("…and a row in the exact name of another invite's player is that player's: it never moves", twoAvas.ids.length === 0, twoAvas);
    check("…a sibling, or the first name alone, is never the same child", inviteRowPlan({ namesStored: true, seatName: "Ava Reyes", rows: [{ id: "r4", participant_name: "Eva Reyes" }, { id: "r5", participant_name: "Ava" }], nameOnFile: true }).ids.length === 0);

    // The Sheet's rows are found the same way.
    const snapshot = {
      header: ["cohort_id", "contact_email", "status", "participant_name"],
      rows: [
        ["et", HOLDER.email, "pending_etransfer", "Ava M. Reyes"],
        ["et", HOLDER.email, "pending_etransfer", "Ben Reyes"],
      ],
    };
    const flip = { cohortId: "et", email: HOLDER.email, from: ["pending", "pending_etransfer"], playerName: "Ava Reyes" };
    check("the Sheet: the edited name's row is found for the name on file (it was not), and the brother's is not", JSON.stringify(enrollmentRowsToFlip(snapshot, { ...flip, sameChild: { except: [] } })) === "[2]" && enrollmentRowsToFlip(snapshot, flip).length === 0);
    check("…never a row in another invite's player's exact name", enrollmentRowsToFlip(snapshot, { ...flip, sameChild: { except: ["Ava M. Reyes"] } }).length === 0);
    const withExact = { ...snapshot, rows: [...snapshot.rows, ["et", HOLDER.email, "pending_etransfer", "Ava Reyes"]] };
    check("…and a row in the exact name is the one that moves, as it was", JSON.stringify(enrollmentRowsToFlip(withExact, { ...flip, sameChild: { except: [] } })) === "[4]");
    const paidSheet = { ...snapshot, rows: [["et", HOLDER.email, "paid", "Ava M. Reyes"], ["et", HOLDER.email, "paid", "Ben Reyes"]] };
    check("…the mark taken back finds the same row again", JSON.stringify(enrollmentRowsToFlip(paidSheet, { ...flip, from: ["paid"], sameChild: { except: [] } })) === "[2]");
  }

  // ─── 9 ─────────────────────────────────────────────────────────────────────
  console.log("\n9. A pending record that is reused keeps the new consent");
  {
    claimRule = "0016";
    setSignedIn(HOLDER);
    tables({ participants: [ava] });
    activated();
    await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    const lapsed = rowsOf("enrollments")[0];
    // An earlier sign-up that lapsed: its consent is from then, on the waiver of then.
    lapsed.consent_agreed_at = "2026-01-05T10:00:00.000Z";
    lapsed.waiver_version = "an-earlier-waiver";
    for (const hold of rowsOf("seat_holds")) hold.expires_at = new Date(Date.now() - 60 * 1000).toISOString();
    const pressedAt = Date.now();
    const anew = await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    const kept = rowsOf("enrollments");
    check("the new sign-up reuses the child's pending record", anew.status === 200 && kept.length === 1 && kept[0].id === lapsed.id, kept.map((e) => [e.id, e.status]));
    check("…and the record says when the family agreed this time (it kept the earlier time)", new Date(String(kept[0].consent_agreed_at)).getTime() >= pressedAt - 1000, kept[0].consent_agreed_at);
    check("…and the waiver they agreed to this time (it kept the earlier version)", kept[0].waiver_version === WAIVER_VERSION, kept[0].waiver_version);
    kept[0].status = "paid";
    kept[0].consent_agreed_at = "2026-01-05T10:00:00.000Z";
    for (const hold of rowsOf("seat_holds")) hold.expires_at = new Date(Date.now() - 60 * 1000).toISOString();
    await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    check("a record that is paid is left as it is: its consent is not written over", rowsOf("enrollments").find((e) => e.id === lapsed.id)?.consent_agreed_at === "2026-01-05T10:00:00.000Z");
    setAuthUsers([]);
  }

  // ─── 10 ────────────────────────────────────────────────────────────────────
  console.log("\n10. The pages count held seats by the rule the claim has");
  for (const rule of ["0016", "0019"] as const) {
    claimRule = rule;
    const untiedHold = (seatKey: string) => ({ id: "00000000-0000-4000-9000-0000000000b1", cohort_id: "et", email: HOLDER.email, seat_key: seatKey, kind: "etransfer", status: "held", expires_at: soon(), paid_at: null, credit_booking_id: null, invite_id: null });
    /** What a page shows free, and whether another family's claim for one seat is then let through. */
    const pageAndClaim = async (seatKey: string) => {
      tables({ cohorts: [cohortRow({ capacity_max: 2 })], participants: [ava], cohort_invites: [avaInvite()], seat_holds: [untiedHold(seatKey)] });
      const held = (await holdsDb.readHeldDetail(["et"]))?.et ?? null;
      const taken = seatsTaken({ capacityMax: 2, paidRows: 0, held });
      const free = Math.max(0, 2 - taken.paid - taken.paying - taken.invited);
      const claim = await holdSeatsForPayment(holdsDb.seatHoldStore, { cohortId: "et", email: "other@example.com", kind: "etransfer", seatKeys: ["n:zed"], capacityMax: 2, paidSeats: 0, expiresAt: new Date(Date.now() + 3600 * 1000) });
      return { free, claimed: claim.status === "held" };
    };
    check(`the pages read which claim function the database has [${rule}]`, (tables(), await holdsDb.seatClaimKeepsChildSpots()) === (rule === "0019"));
    // Two seats, one held for Ava by her invitation, and a hold for her
    // brother that is tied to no row: his e-transfer press stopped dead
    // between taking the seat and writing his row.
    const brother = await pageAndClaim("n:ben reyes");
    check(
      rule === "0019"
        ? "a brother's hold tied to no row, after 0019: the page shows the group full, as the claim finds it (it showed a seat the claim refused)"
        : "a brother's hold tied to no row, before 0019: the page shows one seat, and the claim gives it, as they did",
      rule === "0019" ? brother.free === 0 && !brother.claimed : brother.free === 1 && brother.claimed,
      brother
    );
    // Ava's own hold, her name edited, tied to nothing yet: it is her invited seat, counted once.
    const herOwn = await pageAndClaim("n:ava m. reyes");
    check(`Ava's own hold, her name edited: her invited seat, counted once by the page and by the claim [${rule}]`, herOwn.free === 1 && herOwn.claimed, herOwn);
  }

  // ─── wiring ────────────────────────────────────────────────────────────────
  {
    console.log("\nWiring");
    check("npm test runs this file", npmTestRuns("src/scripts/test-one-row-leftovers.ts"));
  }

  if (failed > 0) {
    console.error(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll one-row leftover checks passed.");
}

main().catch((err) => {
  Object.assign(console, loud);
  console.error(err);
  process.exit(1);
});
