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
// The claim function itself is run on a real Postgres in
// test-seat-claim-by-child-sql.ts; the $20 after a paid mark and between two
// lapsed sign-ups in test-agreement-leftovers.ts (sections 12 and 13).
//
// Nothing leaves this process; sample people only (example.com).

import "./stub-server-only";
import {
  rowsOf,
  setAfterQuery,
  setAuthUsers,
  setFlagsMigrated,
  setMigrated,
  setRpcGate,
  setSeatClaimRule,
  setTables,
  setWriteFailure,
} from "./stub-seat-db";
import { NextRequest, mail, runAfter, setSignedIn, type SentMail } from "./stub-route-run";
import { FILL_TIME_FIELD } from "../lib/botCheck";
import { moneyCAD } from "../lib/emailBodies";
import { inviteServesPlayer, sameChildName } from "../lib/enrollGate";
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

function tables(over: Record<string, unknown[]> = {}) {
  setMigrated(true);
  setFlagsMigrated(true);
  setSeatClaimRule("0019");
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
const flags = (kind?: string) => rowsOf("payment_flags").filter((f) => !kind || f.kind === kind).map((f) => [f.kind, f.ref]);

async function main() {
  const { POST } = await import("../app/api/enroll/etransfer/route");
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

  // ─── 1 ─────────────────────────────────────────────────────────────────────
  console.log("\n1. One seat left, held for Ava: it is not her brother's");
  {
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
    setSignedIn(null);
    const lastTwo = () => {
      tables({ cohorts: [cohortRow({ capacity_max: 2 })], participants: [ava], assessment_bookings: [avaCredit], cohort_invites: [avaInvite()] });
      setSeatClaimRule(rule);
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
    setSeatClaimRule(rule);
    const strangers = await sentIt(signup(GRAN, [BEN, { name: "Cy Reyes" }], "Gran Reyes"), "t-ava");
    check("two other children with Ava's link do not take the seat held for her", strangers.status === 409 && invites().length === 1 && invite("i-ava").status === "invited" && liveHolds(GRAN).length === 0, strangers);
  }

  // ─── 3 ─────────────────────────────────────────────────────────────────────
  console.log("\n3. Signed out, the invited child's name edited");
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

    // A sibling is still a sibling (backlog #121).
    invited();
    const brother = await sentIt(signup(HOLDER.email, [BEN]), "t-ava");
    check("her brother, with her link, still gets a row of his own at the full price", brother.status === 200 && brother.json.amountCents === PRICE && invites().length === 2 && invite("i-ava").payment_method === null && invite("i-ava").status === "invited", brother);
  }

  // ─── 4 ─────────────────────────────────────────────────────────────────────
  console.log("\n4. Two presses at the same instant");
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
      rowsOf("payment_flags").push({ id: "f-old", kind: "etransfer_press", ref: String(hold.id), cohort_id: null, created_at: new Date(Date.now() - minutesAgo * 60 * 1000).toISOString(), resolved_at: new Date().toISOString() });
      return sentIt(pat);
    };
    const later = await abandoned(10);
    check("a turn left behind long ago is taken over: the press records the sign-up, and leaves no turn", later.status === 200 && flags("etransfer_press").length === 0 && invites().length === 1 && liveHolds("pat@example.com")[0]?.invite_id === invites()[0].id && count(isInstructions) === 1, { later, flags: flags() });
    const began = Date.now();
    const stuck = await abandoned(0);
    check("one left a moment ago is waited for, and then the press goes on as it did: never refused", stuck.status === 200 && Date.now() - began >= 3000 && invites().length === 1 && liveHolds("pat@example.com")[0]?.invite_id === invites()[0].id && count(isInstructions) === 1, { stuck, waitedMs: Date.now() - began });

    // Without the flags table (migration 0015 not run) the route goes on as before.
    tables();
    setFlagsMigrated(false);
    const off = await sentIt(pat);
    const offAgain = await sentIt(pat);
    setFlagsMigrated(true);
    check("with no flags table the route goes on as it did: recorded once, and a second press sends nothing", off.status === 200 && offAgain.status === 200 && invites().length === 1 && count(isInstructions) === 1, { off, offAgain });
  }

  // ─── 5 ─────────────────────────────────────────────────────────────────────
  console.log("\n5. A second press saves no second pending record");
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
  console.log("\n6. An account email that failed is sent again, and never twice");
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
    check("…and the refusal is kept against the seat, with nothing about a person", flags("account_email_failed").length === 1 && rowsOf("payment_flags").filter((f) => f.kind === "account_email_failed").every((f) => f.email === null && f.player_name === null && f.cohort_id === null && f.resolved_at), flags());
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
