// Run: npx tsx src/scripts/test-agreement-route.ts   (also part of `npm test`)
//
// Backlog #2b: the e-transfer route itself, run whole. The handler under
// src/app/api/enroll/etransfer/route.ts answers real requests here, against
// the in-memory stand-in for the database (stub-seat-db.ts) and a mail
// service that keeps what it is handed (stub-route-run.ts). Pinned:
//
//   one amount    the agreement's total is the amount "I've sent it" records
//                 and the instructions email repeats, with an earlier open
//                 invitation on the account and without;
//   the order     a corrected agreement is accepted before any invite row,
//                 hold link, instructions email or coach notice; refused,
//                 nothing is recorded, the holds and the try go back, and a
//                 retry sends the instructions and the coach notice once;
//   the budget    the agreement has a day's budget of its own, under its
//                 own keys: a household of 12, a parent enrolling three
//                 children one at a time and nineteen families on one
//                 network get through both steps; a script repeating the
//                 agreement step is stopped; a counted agreement that did
//                 not go is given back;
//   typed text    names cleaned and capped, a wrong type is a 400, a card
//                 block is refused, each before any email;
//   one email     the agreement is handed to the mail service with a key
//                 made from the message itself;
//   who owes      a player already paid is not in the agreement, and the
//                 agreement step answers who is paid and what the others owe;
//   the undo      a seat whose amount changed, a later player's refusal and
//                 the route's own failure leave no open row and no hold.
//
// Nothing leaves this process; sample people only (example.com).

import { readFileSync } from "node:fs";
import "./stub-server-only";
import { rowsOf, setAfterQuery, setTables, setWriteFailure } from "./stub-seat-db";
import { NextRequest, mail, runAfter, setSignedIn, type SentMail } from "./stub-route-run";
import { FILL_TIME_FIELD } from "../lib/botCheck";
import { FIELD_MESSAGES } from "../lib/formValidation";
import { MAX_PARTICIPANTS_PER_ACCOUNT, PARTICIPANT_NAME_MAX } from "../lib/participantInput";
import { AGREEMENT_BUSY_LINE, AGREEMENT_HELD_LINE, ETRANSFER_AMOUNT_CHANGED_ERROR } from "../lib/agreementLines";
import { moneyCAD } from "../lib/emailBodies";
import { agreementNames } from "../lib/agreementNames";
import { AGREEMENT_SENT_KIND, agreementRecordAccepted, agreementRecordDetail } from "../lib/agreementSend";
import { listOpenPaymentFlags } from "../lib/paymentFlagsDb";
import { LIMITS, SUBMISSION_LIMIT_ERROR, limitKeyHash, maxDailyEmailsPerAddress } from "../lib/submissionLimits";
import { seatKeys } from "../lib/seatHolds";
import { amountFromAnswer } from "../lib/etransferHandoff";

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
/** While set, every line a quiet run would have logged is kept here. */
let heard: string[] | null = null;
async function quiet<T>(run: () => Promise<T>): Promise<T> {
  console.log = console.warn = console.error = (...args: unknown[]) => void heard?.push(args.map(String).join(" "));
  try {
    return await run();
  } finally {
    Object.assign(console, loud);
  }
}

const PRICE = 21000;
const CREDIT = 2000;
const money = moneyCAD;
const X = "00000000-0000-4000-9000-00000000000a";
const soon = () => new Date(Date.now() + 6 * 3600 * 1000).toISOString();

function cohortRow(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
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
    ...over,
  };
}

function tables(over: Record<string, unknown[]> = {}) {
  setTables({
    cohorts: [cohortRow("et"), cohortRow("other"), cohortRow("card", { payment_mode: "card" })],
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
}

/** What is counted, by whose key: the forms' tries and the agreement's own count. */
const SECRET = String(process.env.SUPABASE_SERVICE_ROLE_KEY);
const counted = (kind: Parameters<typeof limitKeyHash>[1], value: string) =>
  rowsOf("submission_limits").filter((r) => r.key_hash === limitKeyHash(SECRET, kind, value));

const HOLDER = { id: "u1", email: "holder@example.com" };
const accountCredit = {
  id: X,
  user_id: "u1",
  participant_id: null,
  email: HOLDER.email,
  name: "Dana Reyes",
  status: "completed",
  paid: true,
  credit_status: "unused",
  created_at: "2026-11-10T00:00:00.000Z",
};

type Meta = Record<string, unknown>;
const adult = (email: string, name = "Dana Reyes"): Meta => ({
  contactEmail: email,
  contactPhone: "416-555-0199",
  accountName: name,
  participantName: name,
  participantDob: "1990-05-01",
  consentSignedName: name,
  consentAgreed: true,
  participants: [{ name, dob: "1990-05-01" }],
});

const isAgreement = (m: SentMail) => m.subject.startsWith("Your Tennis Bootcamp agreement");
const isInstructions = (m: SentMail) => /send your e-transfer/i.test(m.subject);
const isCoachNotice = (m: SentMail) => m.subject.startsWith("E-transfer pending");
const count = (pick: (m: SentMail) => boolean) => mail.sent.filter(pick).length;

async function main() {
  const { POST } = await import("../app/api/enroll/etransfer/route");
  const send = async (body: Record<string, unknown>, address = "203.0.113.5") => {
    const res = await quiet(() =>
      POST(
        new NextRequest("http://localhost/api/enroll/etransfer", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": address },
          body: JSON.stringify({ ...body, [FILL_TIME_FIELD]: 60000 }),
        })
      )
    );
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    await quiet(() => runAfter());
    return { status: res.status, json };
  };
  const agreementStep = (meta: Meta, address?: string, cohortId = "et") =>
    send({ stage: "agreement", cohortId, enrollmentMeta: meta }, address);
  const sentIt = (meta: Meta, address?: string, cohortId = "et") => send({ cohortId, enrollmentMeta: meta }, address);
  const liveHolds = (email: string) => rowsOf("seat_holds").filter((h) => h.email === email && h.status === "held");
  const tries = () => rowsOf("submission_limits").length;

  console.log("\n1. One amount: the agreement, the record and the instructions email");
  {
    // The account's one $20 belongs to its earliest open invitation, in
    // another group: this sign-up takes nothing off.
    setSignedIn(HOLDER);
    tables({
      assessment_bookings: [accountCredit],
      cohort_invites: [
        { id: "i-old", cohort_id: "other", email: HOLDER.email, status: "invited", token: "t-old", expires_at: soon(), invited_at: "2026-11-20T10:00:00.000Z", payment_method: null, payment_note: null, paid_at: null, participant_id: null, user_id: "u1" },
      ],
    });
    const meta = adult(HOLDER.email);
    const first = await agreementStep(meta, "203.0.113.10");
    check("the agreement step answers, with the $20s its total takes off", first.status === 200 && first.json.agreement === "sent" && first.json.dueCreditCents === 0 && first.json.dueCents === PRICE, first);
    const agreement = mail.sent.find(isAgreement);
    check("the agreement states the whole price: the earlier invitation holds the $20", Boolean(agreement?.text.includes(money(PRICE))) && !agreement?.text.includes(money(PRICE - CREDIT)), agreement?.text.slice(0, 200));
    check("the step tells nothing about paying", !("amountCents" in first.json) && !("recipientEmail" in first.json) && !("memo" in first.json));
    check("…and records no row and no hold", rowsOf("cohort_invites").filter((i) => i.cohort_id === "et").length === 0 && liveHolds(HOLDER.email).length === 0);
    const second = await sentIt(meta, "203.0.113.10");
    check('"I\'ve sent it" records the same amount', second.status === 200 && second.json.amountCents === PRICE && second.json.creditCents === 0, second);
    const instructions = mail.sent.find(isInstructions);
    check("the instructions email repeats it", Boolean(instructions?.text.includes(money(PRICE))) && !instructions?.text.includes(money(PRICE - CREDIT)));
    check("one agreement for the sign-up", count(isAgreement) === 1 && second.json.agreement === "already");

    // With no earlier invitation the $20 is this sign-up's, in all three.
    tables({ assessment_bookings: [accountCredit] });
    const a = await agreementStep(meta, "203.0.113.11");
    const b = await sentIt(meta, "203.0.113.11");
    check("with the $20: the agreement, the record and the email say the same", a.json.dueCreditCents === CREDIT && a.json.dueCents === PRICE - CREDIT && b.json.amountCents === PRICE - CREDIT && Boolean(mail.sent.find(isAgreement)?.text.includes(money(PRICE - CREDIT))) && Boolean(mail.sent.find(isInstructions)?.text.includes(money(PRICE - CREDIT))), { a, b });
    check("…and the hold reserves that $20", liveHolds(HOLDER.email)[0]?.credit_booking_id === X);
  }

  console.log("\n2. A corrected agreement comes before anything about paying");
  const takeCreditElsewhere = () =>
    rowsOf("seat_holds").push({ id: "h-else", cohort_id: "other", email: "else@example.com", seat_key: "n:else", kind: "card", status: "held", expires_at: soon(), paid_at: null, credit_booking_id: X, invite_id: null });
  {
    setSignedIn(HOLDER);
    tables({ assessment_bookings: [accountCredit] });
    const meta = adult(HOLDER.email);
    const first = await agreementStep(meta, "203.0.113.20");
    check("the agreement first states the price less the $20", first.json.dueCreditCents === CREDIT && Boolean(mail.sent[0]?.text.includes(money(PRICE - CREDIT))));
    // Another payment reserves that $20 before "I've sent it".
    takeCreditElsewhere();
    let atCorrection: { invites: number; linked: number; instructions: number; notices: number } | null = null;
    mail.onSend = (m) => {
      if (isAgreement(m) && !atCorrection) {
        atCorrection = {
          invites: rowsOf("cohort_invites").length,
          linked: liveHolds(HOLDER.email).filter((h) => h.invite_id).length,
          instructions: count(isInstructions),
          notices: count(isCoachNotice),
        };
      }
    };
    const second = await sentIt(meta, "203.0.113.20");
    const seen = atCorrection as { invites: number; linked: number; instructions: number; notices: number } | null;
    check("a corrected agreement goes, with the new total", count(isAgreement) === 2 && Boolean(mail.sent.filter(isAgreement)[1]?.text.includes(money(PRICE))), mail.sent.map((m) => m.subject));
    check("as it goes: no invite row, no hold link, no instructions email, no coach notice", seen !== null && seen.invites === 0 && seen.linked === 0 && seen.instructions === 0 && seen.notices === 0, seen);
    check("then the record, at the corrected amount", second.status === 200 && second.json.amountCents === PRICE && second.json.creditCents === 0, second);
    check("the emails in order: agreement, corrected agreement, instructions, coach notice", mail.sent.map((m) => (isAgreement(m) ? "a" : isInstructions(m) ? "i" : isCoachNotice(m) ? "c" : "?")).join("") === "aaic", mail.sent.map((m) => m.subject));
    check("the instructions email states the corrected amount", Boolean(mail.sent.find(isInstructions)?.text.includes(money(PRICE))) && !mail.sent.find(isInstructions)?.text.includes(money(PRICE - CREDIT)));
  }

  {
    // The $20 goes to another payment while this request is running: after
    // its seats are held, before anything is recorded. The second look at
    // the amount sees it.
    setSignedIn(HOLDER);
    tables({ assessment_bookings: [accountCredit] });
    const meta = adult(HOLDER.email);
    await agreementStep(meta, "203.0.113.21");
    let moved = false;
    let atCorrection: { invites: number; holds: number } | null = null;
    setAfterQuery(() => {
      if (moved || liveHolds(HOLDER.email).length === 0) return;
      moved = true;
      takeCreditElsewhere();
    });
    mail.onSend = (m) => {
      if (isAgreement(m) && moved && !atCorrection) atCorrection = { invites: rowsOf("cohort_invites").length, holds: liveHolds(HOLDER.email).filter((h) => h.invite_id).length };
    };
    const sent = await sentIt(meta, "203.0.113.21");
    setAfterQuery(null);
    const seen = atCorrection as { invites: number; holds: number } | null;
    check("the amount changed after the seats were held: the second look sends a corrected agreement", moved && count(isAgreement) === 2 && Boolean(mail.sent.filter(isAgreement)[1]?.text.includes(`Total you pay us: ${money(PRICE)}.`)), mail.sent.map((m) => m.subject));
    check("…before any invite row or hold link", seen !== null && seen.invites === 0 && seen.holds === 0, seen);
    check("…and the record is at the corrected amount, with the instructions after it", sent.status === 200 && sent.json.dueCents === PRICE && sent.json.agreement === "sent" && mail.sent.map((m) => (isAgreement(m) ? "a" : isInstructions(m) ? "i" : isCoachNotice(m) ? "c" : "?")).join("") === "aaic", sent);
  }

  console.log("\n3. A corrected agreement that is refused records nothing");
  {
    setSignedIn(HOLDER);
    tables({ assessment_bookings: [accountCredit] });
    const meta = adult(HOLDER.email);
    await agreementStep(meta, "203.0.113.30");
    takeCreditElsewhere();
    const triesBefore = tries();
    mail.refuse = (m) => isAgreement(m);
    const refused = await sentIt(meta, "203.0.113.30");
    check("the step is held (503) with the page's line", refused.status === 503 && refused.json.agreementHeld === true && refused.json.error === AGREEMENT_HELD_LINE, refused);
    check("nothing about paying is told", !("amountCents" in refused.json) && !("recipientEmail" in refused.json));
    check("no invite row, no enrollment row", rowsOf("cohort_invites").length === 0 && rowsOf("enrollments").length === 0);
    check("the holds are as they stood before the request: none", liveHolds(HOLDER.email).length === 0, rowsOf("seat_holds"));
    check("the try is given back, and so is the count of the corrected agreement that did not go", tries() === triesBefore && triesBefore === 2, { before: triesBefore, after: tries() });
    check("no instructions email, no coach notice", count(isInstructions) === 0 && count(isCoachNotice) === 0);
    // "Try again", the mail service answering again.
    mail.refuse = null;
    const retry = await sentIt(meta, "203.0.113.30");
    check("the retry records the sign-up at the corrected amount", retry.status === 200 && retry.json.amountCents === PRICE, retry);
    check("…with the instructions and the coach notice sent once each", count(isInstructions) === 1 && count(isCoachNotice) === 1, mail.sent.map((m) => m.subject));
    const again = await sentIt(meta, "203.0.113.30");
    check("a second \"I've sent it\" sends no third agreement", again.status === 200 && count(isAgreement) === 2, mail.sent.map((m) => m.subject));

    // A hold the family already had is left as it stood.
    setSignedIn(HOLDER);
    tables({ assessment_bookings: [accountCredit] });
    await agreementStep(meta, "203.0.113.31");
    await sentIt(meta, "203.0.113.31");
    const before = JSON.stringify(liveHolds(HOLDER.email));
    const invitesBefore = rowsOf("cohort_invites").length;
    // The $20 moves away, so the next "I've sent it" needs a corrected agreement.
    for (const h of liveHolds(HOLDER.email)) h.credit_booking_id = null;
    rowsOf("assessment_bookings")[0].credit_status = "applied";
    const stoodBefore = JSON.stringify(liveHolds(HOLDER.email));
    mail.refuse = (m) => isAgreement(m);
    const held = await sentIt(meta, "203.0.113.31");
    check("refused on a second \"I've sent it\": the earlier hold stands as it stood", held.status === 503 && JSON.stringify(liveHolds(HOLDER.email)) === stoodBefore && before !== "[]" && rowsOf("cohort_invites").length === invitesBefore, { held, holds: liveHolds(HOLDER.email) });
  }

  console.log("\n4. An amount that changes while it is being recorded");
  {
    setSignedIn(null);
    tables();
    const { prepareEtransferSeat, quoteEtransferIntent } = await import("../lib/cohortActions");
    const ask = { cohortId: "et", contactEmail: "pat@example.com", participantName: "Pat Lee", participantId: null, inviteToken: null, playerIndex: 0, accountId: null };
    const quote = await quiet(() => quoteEtransferIntent(ask));
    check("the quote reads the amount and writes nothing", quote.ok && quote.amountCents === PRICE && quote.inviteId === null && rowsOf("cohort_invites").length === 0, quote);
    const changed = await quiet(() => prepareEtransferSeat({ ...ask, quotedCreditCents: CREDIT }));
    check("a seat whose amount is not the agreement's is refused, with nothing left behind", !changed.ok && changed.status === 409 && changed.error === ETRANSFER_AMOUNT_CHANGED_ERROR && rowsOf("cohort_invites").filter((i) => i.status === "invited").length === 0, changed);
    const card = await quiet(() => quoteEtransferIntent({ ...ask, cohortId: "card" }));
    check("a card block has no e-transfer amount", !card.ok && card.status === 400);

    // The route itself. Two players on one account; the second one's own $20
    // is reserved by another payment at the moment their row is made, after
    // both looks at the amount.
    setSignedIn(HOLDER);
    const OWN2 = "00000000-0000-4000-9000-00000000000b";
    tables({
      participants: [
        { id: "p1", account_id: "u1", full_name: "Ana Reyes", relationship: "self", is_minor: false, age_band: "adult", created_at: "2026-10-01T00:00:00.000Z" },
        { id: "p2", account_id: "u1", full_name: "Ben Reyes", relationship: "child", is_minor: false, age_band: "adult", created_at: "2026-10-02T00:00:00.000Z" },
      ],
      assessment_bookings: [{ ...accountCredit, id: OWN2, participant_id: "p2" }],
    });
    const two: Meta = { ...adult(HOLDER.email), participants: [{ name: "Ana Reyes", dob: "1990-05-01", participantId: "p1" }, { name: "Ben Reyes", dob: "1990-05-01", participantId: "p2" }] };
    const step = await agreementStep(two, "203.0.113.35");
    check("two players, one with a $20 of their own: the agreement states the total less it", step.json.dueCents === 2 * PRICE - CREDIT && count(isAgreement) === 1, step);
    const rowsBefore = tries();
    let made = 0;
    setAfterQuery((table, op) => {
      if (table !== "cohort_invites" || op !== "insert" || ++made !== 2) return;
      rowsOf("seat_holds").push({ id: "h-else2", cohort_id: "other", email: "else@example.com", seat_key: "n:else", kind: "card", status: "held", expires_at: soon(), paid_at: null, credit_booking_id: OWN2, invite_id: null });
    });
    const refused = await sentIt(two, "203.0.113.35");
    setAfterQuery(null);
    check("the second seat's amount is no longer the agreement's: refused (409) with the page's line", made === 2 && refused.status === 409 && refused.json.error === ETRANSFER_AMOUNT_CHANGED_ERROR, refused);
    check("…both rows the request made are closed, the first player's too", rowsOf("cohort_invites").length === 2 && rowsOf("cohort_invites").every((i) => i.status === "expired"), rowsOf("cohort_invites").map((i) => i.status));
    check("…the holds are given back", liveHolds(HOLDER.email).length === 0, rowsOf("seat_holds").map((h) => [h.id, h.status]));
    check("…the try is given back", tries() === rowsBefore, { before: rowsBefore, after: tries() });
    check("…and no instructions email, coach notice or enrollment row", count(isInstructions) === 0 && count(isCoachNotice) === 0 && rowsOf("enrollments").length === 0);
    check("…nothing was recorded at an amount the agreement does not state", !("amountCents" in refused.json) && count(isAgreement) === 1);
  }

  console.log("\n5. The agreement step and the limits");
  {
    setSignedIn(null);
    tables();
    // The largest household the page allows, on one transfer.
    const names = Array.from({ length: MAX_PARTICIPANTS_PER_ACCOUNT }, (_, i) => `Player ${String.fromCharCode(65 + i)} Reyes`);
    const big: Meta = { ...adult("big@example.com"), participants: names.map((name) => ({ name, dob: "1990-05-01" })) };
    const a = await agreementStep(big, "203.0.113.40");
    const b = await sentIt(big, "203.0.113.40");
    check(`a household of ${MAX_PARTICIPANTS_PER_ACCOUNT} gets through the agreement step and "I've sent it"`, a.status === 200 && b.status === 200 && count(isAgreement) === 1 && count(isInstructions) === MAX_PARTICIPANTS_PER_ACCOUNT, { a: a.status, b });
    check("the agreement counted once under its own two keys, whatever the household's size", counted("agreement-address", "203.0.113.40").length === 1 && counted("agreement-email", "big@example.com").length === 1);
    check("…and the sign-up as one try of the form's, and once for each player against the email forms' budget", counted("address", "203.0.113.40").map((r) => r.scope).sort().join() === ["etransfer", ...Array<string>(MAX_PARTICIPANTS_PER_ACCOUNT - 1).fill("etransfer_player")].join(), counted("address", "203.0.113.40").map((r) => r.scope));
    check("…nothing else is counted", rowsOf("submission_limits").length === 2 + 2 * MAX_PARTICIPANTS_PER_ACCOUNT);

    // A parent enrolling three children, one at a time, inside the hour.
    tables();
    const child = (name: string, guardianName = "Sam Okafor", accountName = "Sam Okafor"): Meta => ({
      contactEmail: "parent@example.com",
      contactPhone: "416-555-0199",
      accountName,
      guardianName,
      guardianEmail: "parent@example.com",
      guardianPhone: "416-555-0199",
      participantName: name,
      participantDob: "2010-05-01",
      consentSignedName: "Sam Okafor",
      consentAgreed: true,
      participants: [{ name, dob: "2010-05-01" }],
    });
    const answers: number[] = [];
    for (const name of ["Ada Okafor", "Ben Okafor", "Cy Okafor"]) {
      const s1 = await agreementStep(child(name), "203.0.113.41");
      const s2 = await sentIt(child(name), "203.0.113.41");
      answers.push(s1.status, s2.status);
    }
    check("three children, one at a time: every agreement step and every \"I've sent it\" goes through", answers.every((s) => s === 200) && count(isAgreement) === 3 && count(isInstructions) === 3, answers);
    check("…as three tries of the form, as before, and three agreements", counted("email", "parent@example.com").length === 3 && counted("agreement-email", "parent@example.com").length === 3);

    // The guardian's name is in what makes a sign-up the same sign-up.
    tables();
    const g1 = await agreementStep(child("Ada Okafor", "Sam Okafor", "Dana Okafor"), "203.0.113.43");
    const g2 = await agreementStep(child("Ada Okafor", "Sam Okafor", "Dana Okafor"), "203.0.113.43");
    const g3 = await agreementStep(child("Ada Okafor", "Remi Okafor", "Dana Okafor"), "203.0.113.43");
    check("the same sign-up asked twice is one agreement", g1.json.agreement === "sent" && g2.json.agreement === "already");
    check("a corrected guardian's name is a new agreement, naming them", g3.json.agreement === "sent" && count(isAgreement) === 2 && Boolean(mail.sent.filter(isAgreement)[1]?.text.includes("Parent or guardian: Remi Okafor.")) && Boolean(mail.sent.filter(isAgreement)[0]?.text.includes("Parent or guardian: Sam Okafor.")), [g1.json, g2.json, g3.json]);
    check("an \"already sent\" answer is given back: only the two agreements that went are counted", counted("agreement-email", "parent@example.com").length === 2);

    // A script repeating the agreement step at one inbox.
    tables();
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await agreementStep(adult("loop@example.com", `Loop Name ${String.fromCharCode(65 + i)}`), "203.0.113.42")).status);
    const firstStop = statuses.indexOf(429);
    check("a script repeating the agreement step at one email is stopped at 8 a day", firstStop === LIMITS.agreement.emailDay && firstStop === 8 && statuses.slice(firstStop).every((s) => s === 429) && count(isAgreement) === 8, statuses);
    const stopped = await agreementStep(adult("loop@example.com", "Loop Again"), "203.0.113.42");
    check("…with the limits' own line", stopped.status === 429 && stopped.json.error === SUBMISSION_LIMIT_ERROR);
    check("a refused step is not counted, and nothing counts as a try of the form's", rowsOf("submission_limits").length === 2 * 8 && counted("address", "203.0.113.42").length === 0 && counted("email", "loop@example.com").length === 0);
    const formStill = await sentIt(adult("loop@example.com", "Loop Name A"), "203.0.113.42");
    check("…and the form's own budget is untouched by it: an agreement already sent can still be followed by \"I've sent it\"", formStill.status === 200 && formStill.json.agreement === "already", formStill);

    // A sign-up evening: nineteen one-player families on one shared network,
    // both steps each, all inside the hour.
    tables();
    const evening: number[] = [];
    for (let i = 0; i < 19; i++) {
      const family = adult(`family${i}@example.com`, `Robin Family${String.fromCharCode(65 + i)}`);
      evening.push((await agreementStep(family, "203.0.113.70")).status, (await sentIt(family, "203.0.113.70")).status);
    }
    check("nineteen families on one network: every agreement step and every \"I've sent it\" goes through", evening.length === 38 && evening.every((s) => s === 200) && count(isAgreement) === 19 && count(isInstructions) === 19 && count(isCoachNotice) === 19, evening);
    check("…counted as nineteen agreements and nineteen tries, each on its own key", counted("agreement-address", "203.0.113.70").length === 19 && counted("address", "203.0.113.70").length === 19);
    const late = adult("family19@example.com", "Robin FamilyT");
    const lateStep = await agreementStep(late, "203.0.113.70");
    const lateSent = await sentIt(late, "203.0.113.70");
    check("a twentieth from that network that day is refused at both steps, with the limits' line", lateStep.status === 429 && lateSent.status === 429 && lateSent.json.error === SUBMISSION_LIMIT_ERROR && count(isAgreement) === 19);
    check("the day's most for one address stays under the 100 emails", maxDailyEmailsPerAddress() === 98);
  }

  console.log("\n5b. A counted agreement that did not go is given back");
  {
    setSignedIn(null);
    tables();
    const meta = adult("back@example.com");
    mail.refuse = (m) => isAgreement(m);
    const held = await agreementStep(meta, "203.0.113.80");
    check("the agreement step, refused by the mail service: held, and nothing stays counted", held.status === 503 && held.json.agreementHeld === true && rowsOf("submission_limits").length === 0, rowsOf("submission_limits"));
    // "I've sent it" sent past the page: it sends the agreement itself.
    const direct = await sentIt(meta, "203.0.113.80");
    check("\"I've sent it\" with no agreement yet, refused by the mail service: held, and neither the try nor the agreement stays counted", direct.status === 503 && direct.json.agreementHeld === true && rowsOf("submission_limits").length === 0 && rowsOf("cohort_invites").length === 0 && liveHolds("back@example.com").length === 0, rowsOf("submission_limits"));
    mail.refuse = null;
    const went = await sentIt(meta, "203.0.113.80");
    check("the mail service answering again: the agreement \"I've sent it\" sends itself is counted as one, on the agreement's own keys", went.status === 200 && went.json.agreement === "sent" && count(isAgreement) === 1 && counted("agreement-address", "203.0.113.80").length === 1 && counted("agreement-email", "back@example.com").length === 1 && counted("address", "203.0.113.80").length === 1, rowsOf("submission_limits").map((r) => r.scope));

    // The same request from a network whose day of agreements is used up.
    tables();
    const full = limitKeyHash(SECRET, "agreement-address", "203.0.113.81");
    for (let i = 0; i < LIMITS.agreement.addressDay; i++) rowsOf("submission_limits").push({ id: `full-${i}`, key_hash: full, scope: "etransfer", created_at: new Date().toISOString() });
    const over = await sentIt(adult("over@example.com"), "203.0.113.81");
    check("with the network's agreements used up, \"I've sent it\" cannot send one itself: refused with the limits' line", over.status === 429 && over.json.error === SUBMISSION_LIMIT_ERROR, over);
    check("…no agreement, no row, no hold, and the try is given back", mail.sent.length === 0 && rowsOf("cohort_invites").length === 0 && liveHolds("over@example.com").length === 0 && rowsOf("submission_limits").length === LIMITS.agreement.addressDay);
  }

  console.log("\n6. Typed text, wrong types and card blocks");
  {
    setSignedIn(null);
    tables();
    const base = adult("typed@example.com");
    const long = "x".repeat(PARTICIPANT_NAME_MAX + 1);
    const cases: [string, Meta, string][] = [
      ["a player's name over the cap", { ...base, participants: [{ name: long, dob: "1990-05-01" }] }, FIELD_MESSAGES.nameTooLong],
      ["a signed name over the cap", { ...base, consentSignedName: long }, FIELD_MESSAGES.nameTooLong],
      ["an empty signed name", { ...base, consentSignedName: "   " }, FIELD_MESSAGES.signatureMissing],
      ["an account name over the cap", { ...base, accountName: long }, FIELD_MESSAGES.nameTooLong],
      ["a signed name that is a number", { ...base, consentSignedName: 7 }, FIELD_MESSAGES.nameMissing],
      ["a signed name that is a list", { ...base, consentSignedName: ["Dana"] }, FIELD_MESSAGES.nameMissing],
      ["an account name that is an object", { ...base, accountName: { a: 1 } }, FIELD_MESSAGES.nameMissing],
      ["a guardian name that is a number", { ...base, guardianName: 5 }, FIELD_MESSAGES.nameMissing],
      // A listed player whose name is not text: the players list's own check answers first (unreadablePlayers).
      ["a listed player's name that is a number", { ...base, participants: [{ name: 9, dob: "1990-05-01" }] }, FIELD_MESSAGES.playerNameMissing],
      ["the player's own name that is a number", { ...base, participantName: 9 }, FIELD_MESSAGES.nameMissing],
      ["a player's name that is a web address", { ...base, participants: [{ name: "www.example.com", dob: "1990-05-01" }] }, FIELD_MESSAGES.nameWebAddress],
    ];
    for (const [what, meta, line] of cases) {
      const step = await agreementStep(meta, "203.0.113.50");
      const sent = await sentIt(meta, "203.0.113.50");
      check(`${what}: 400 with the one name rule's line (or the page's, for an empty one) on both calls, before any email`, step.status === 400 && sent.status === 400 && step.json.error === line && sent.json.error === line && mail.sent.length === 0, { step, sent });
    }
    check("…and nothing was written or left counted", rowsOf("cohort_invites").length === 0 && rowsOf("seat_holds").length === 0 && rowsOf("payment_flags").length === 0 && rowsOf("submission_limits").length === 0, rowsOf("submission_limits"));

    const spaced = { ...base, consentSignedName: "  Dana \t  Reyes  ", accountName: " Dana\n Reyes " };
    const ok = await agreementStep(spaced, "203.0.113.51");
    const text = mail.sent.find(isAgreement)?.text ?? "";
    check("names reach the agreement cleaned: trimmed, spaces folded", ok.status === 200 && text.includes("Dana Reyes") && !/Dana\s{2,}Reyes/.test(text));

    tables();
    const cardStep = await agreementStep(base, "203.0.113.52", "card");
    const cardSent = await sentIt(base, "203.0.113.52", "card");
    check("a card-paid block refuses the agreement step and \"I've sent it\" (400, \"paid by card\")", cardStep.status === 400 && cardSent.status === 400 && cardStep.json.error === "This cohort is paid by card." && cardSent.json.error === cardStep.json.error, { cardStep, cardSent });
    check("…before any email, row, hold or counted try", mail.sent.length === 0 && rowsOf("cohort_invites").length === 0 && rowsOf("seat_holds").length === 0 && rowsOf("submission_limits").length === 0);

    // The same reading, as the card checkout uses it.
    const read = agreementNames({ players: ["  Ana   Reyes "], accountName: undefined, guardianName: null, signedName: " Dana  Reyes " });
    check("…and cleans what it lets through", read.ok && read.names.players[0] === "Ana Reyes" && read.names.signedName === "Dana Reyes" && read.names.accountName === "" && read.names.guardianName === "");
    check("…and refuses no players, an empty player name or an empty signature with the page's own lines", agreementNames({ players: [], accountName: "", guardianName: "", signedName: "Dana" }).ok === false && (agreementNames({ players: ["  "], accountName: "", guardianName: "", signedName: "Dana" }) as { error?: string }).error === FIELD_MESSAGES.playerNameMissing && (agreementNames({ players: ["Ana"], accountName: "", guardianName: "", signedName: " " }) as { error?: string }).error === FIELD_MESSAGES.signatureMissing);
    const NAMES_SRC = readFileSync("src/lib/agreementNames.ts", "utf8");
    check("…and holds no rule of its own on a name's type or length: the one rule (nameRefusal) is each route's first check on names", !/nameTypeRefusal|wrongType|tooLong/.test(NAMES_SRC) && [readFileSync("src/app/api/enroll/etransfer/route.ts", "utf8"), readFileSync("src/app/api/checkout/route.ts", "utf8")].every((src) => !src.includes("nameTypeRefusal") && src.indexOf("namesRefusal(signupTypedNames(enrollmentMeta))") > 0 && src.indexOf("namesRefusal(signupTypedNames(enrollmentMeta))") < src.indexOf("agreementNames({")));
  }

  console.log("\n7. A second tab");
  {
    setSignedIn(null);
    tables();
    const meta = adult("tab@example.com");
    // The first tab's send is still in the air when the second tab asks.
    let second: { status: number; json: Record<string, unknown> } | null = null;
    let asked = false;
    mail.onSend = async (m) => {
      if (isAgreement(m) && !asked) {
        asked = true;
        second = await agreementStep(meta, "203.0.113.60");
      }
    };
    const first = await agreementStep(meta, "203.0.113.60");
    const other = second as { status: number; json: Record<string, unknown> } | null;
    check("the first tab's agreement goes", first.status === 200 && count(isAgreement) === 1);
    check("the second tab is told the email is on its way, with \"Try again\" kept", other?.status === 503 && other.json.agreementHeld === true && other.json.agreementBusy === true && other.json.error === AGREEMENT_BUSY_LINE && !AGREEMENT_BUSY_LINE.includes("didn't go through"), other);
  }

  console.log("\n8. One email: the agreement's key at the mail service");
  {
    setSignedIn(null);
    tables();
    const { agreementIdempotencyKey } = await import("../lib/email");
    const meta = adult("key@example.com");
    const tried: (string | undefined)[] = [];
    mail.onSend = (m) => {
      if (isAgreement(m)) tried.push(m.idempotencyKey);
    };
    let refuseOnce = true;
    mail.refuse = (m) => isAgreement(m) && refuseOnce && !(refuseOnce = false);
    const first = await agreementStep(meta, "203.0.113.90");
    const again = await agreementStep(meta, "203.0.113.90");
    await sentIt(meta, "203.0.113.90");
    const agreement = mail.sent.find(isAgreement);
    check("the agreement is handed over with a key", first.status === 503 && again.status === 200 && /^agreement-[0-9a-f]{64}$/.test(agreement?.idempotencyKey ?? ""), agreement?.idempotencyKey);
    check("a try again of the same agreement carries the same key, so it is one email", tried.length === 2 && tried[0] === tried[1] && tried[0] === agreement?.idempotencyKey, tried);
    check("the key is made from the exact message", agreement !== undefined && agreement.idempotencyKey === agreementIdempotencyKey({ to: "key@example.com", subject: agreement.subject, html: agreement.html, text: agreement.text }));
    const base = { to: "key@example.com", subject: "S", html: "<p>h</p>", text: "t" };
    const k = agreementIdempotencyKey(base);
    check("…a different address, subject, HTML or text is a different key", [{ ...base, to: "other@example.com" }, { ...base, subject: "S2" }, { ...base, html: "<p>h2</p>" }, { ...base, text: "t2" }].every((m) => agreementIdempotencyKey(m) !== k) && agreementIdempotencyKey({ ...base, to: " KEY@example.com " }) === k);
    check("…and it holds no address and no name", !/key|example|dana|reyes|@/i.test(agreement?.idempotencyKey ?? "x@"));
    check("no other email carries a key", mail.sent.filter((m) => !isAgreement(m)).length === 2 && mail.sent.filter((m) => !isAgreement(m)).every((m) => m.idempotencyKey === undefined));
  }

  console.log("\n9. A player already paid is not in the agreement");
  {
    const people = [
      { id: "p1", account_id: "u1", full_name: "Ana Reyes", relationship: "self", is_minor: false, age_band: "adult", created_at: "2026-10-01T00:00:00.000Z" },
      { id: "p2", account_id: "u1", full_name: "Ben Reyes", relationship: "child", is_minor: false, age_band: "adult", created_at: "2026-10-02T00:00:00.000Z" },
    ];
    const paidRow = (id: string, over: Record<string, unknown>) => ({ id, cohort_id: "et", email: HOLDER.email, status: "paid", token: `t-${id}`, expires_at: soon(), invited_at: "2026-11-20T10:00:00.000Z", payment_method: "etransfer", payment_note: null, paid_at: "2026-11-25T10:00:00.000Z", participant_id: null, player_name: null, user_id: "u1", ...over });
    const two: Meta = { ...adult(HOLDER.email), participants: [{ name: "Ana Reyes", dob: "1990-05-01", participantId: "p1" }, { name: "Ben Reyes", dob: "1990-05-01", participantId: "p2" }] };

    // Signed in: Ana is paid and holds a $20 of her own; the account has one more.
    setSignedIn(HOLDER);
    tables({
      participants: people,
      cohort_invites: [paidRow("i-ana", { participant_id: "p1", player_name: "Ana Reyes" })],
      assessment_bookings: [{ ...accountCredit, id: "00000000-0000-4000-9000-00000000000c", participant_id: "p1" }, accountCredit],
    });
    const step = await agreementStep(two, "203.0.113.100");
    const text = mail.sent.find(isAgreement)?.text ?? "";
    check("the agreement step answers who is paid and what the other owes, in the fields \"I've sent it\" answers", step.status === 200 && JSON.stringify([step.json.alreadyPaid, step.json.paidPlayers, step.json.paidNamed, step.json.dueCents, step.json.dueCreditCents]) === JSON.stringify([false, [true, false], [true, false], PRICE - CREDIT, CREDIT]), step);
    check("the agreement names, counts and totals only the player who owes", text.includes("Ben Reyes") && !text.includes("Ana Reyes") && text.includes(`Total you pay us: ${money(PRICE - CREDIT)}.`) && !text.includes(money(2 * PRICE)), text.slice(0, 400));
    check("the paid player's own $20 is not taken: it is still unused, and nothing reserves it", rowsOf("assessment_bookings").every((b) => b.credit_status === "unused") && rowsOf("seat_holds").length === 0);
    const sent = await sentIt(two, "203.0.113.100");
    check("\"I've sent it\" answers the same, and records the same amount", sent.status === 200 && JSON.stringify([sent.json.paidPlayers, sent.json.paidNamed, sent.json.dueCents, sent.json.dueCreditCents]) === JSON.stringify([step.json.paidPlayers, step.json.paidNamed, step.json.dueCents, step.json.dueCreditCents]) && count(isAgreement) === 1 && sent.json.agreement === "already", sent);
    check("…the one hold kept is the owing player's, with the account's $20, and none names the paid player's", liveHolds(HOLDER.email).length === 1 && liveHolds(HOLDER.email)[0].credit_booking_id === X, rowsOf("seat_holds"));
    check("the page shows that amount from the start, and says who is paid", (() => {
      const due = amountFromAnswer(step.json, 2);
      return due !== null && due.dueCents === PRICE - CREDIT && due.paid.join() === "true,false" && due.named.join() === "true,false";
    })());

    // Every player paid: nothing to agree to.
    tables({
      participants: people,
      cohort_invites: [paidRow("i-ana", { participant_id: "p1" }), paidRow("i-ben", { participant_id: "p2" })],
    });
    const none = await agreementStep(two, "203.0.113.101");
    check("with every player already paid, no agreement is sent and the step says so", none.status === 200 && none.json.agreement === "none" && none.json.alreadyPaid === true && none.json.dueCents === 0 && mail.sent.length === 0, none);
    const allPaid = await sentIt(two, "203.0.113.101");
    check("…and \"I've sent it\" answers as it did: all paid, nothing sent", allPaid.status === 200 && allPaid.json.alreadyPaid === true && allPaid.json.agreement === "none" && mail.sent.length === 0, allPaid);
    check("…the page shows that nothing is due", amountFromAnswer(none.json, 2)?.paid.every(Boolean) === true);

    // Signed out: counted, never named, at both steps alike.
    setSignedIn(null);
    tables({ cohort_invites: [paidRow("i-pat", { email: "pat@example.com", user_id: null, player_name: "Pat Lee" })] });
    const guest: Meta = { ...adult("pat@example.com", "Pat Lee"), participants: [{ name: "Pat Lee", dob: "1990-05-01" }, { name: "Quinn Lee", dob: "1990-05-01" }] };
    const gStep = await agreementStep(guest, "203.0.113.102");
    const gText = mail.sent.find(isAgreement)?.text ?? "";
    const gSent = await sentIt(guest, "203.0.113.102");
    const told = (j: Record<string, unknown>) => JSON.stringify([j.alreadyPaid, j.paidPlayers, j.paidNamed, j.dueCents, j.dueCreditCents]);
    check("signed out, the agreement step tells exactly what \"I've sent it\" tells: a count, never a name", gStep.status === 200 && gSent.status === 200 && told(gStep.json) === told(gSent.json) && told(gStep.json) === JSON.stringify([false, [true, false], [false, false], PRICE, 0]), { gStep, gSent });
    check("…and the agreement is for the one who owes", gText.includes("Quinn Lee") && gText.includes(`Total you pay us: ${money(PRICE)}.`), gText.slice(0, 300));
  }

  console.log("\n10. A family's own unfinished card checkout hides no $20 from them");
  {
    setSignedIn(HOLDER);
    const meta = adult(HOLDER.email);
    const [key] = seatKeys([{ name: "Dana Reyes" }]);
    tables({
      assessment_bookings: [accountCredit],
      // The hold a card checkout for this same seat left behind, with their $20 on it.
      seat_holds: [{ id: "h-own", cohort_id: "et", email: HOLDER.email, seat_key: key, kind: "card", status: "held", expires_at: soon(), paid_at: null, credit_booking_id: X, invite_id: null }],
    });
    const step = await agreementStep(meta, "203.0.113.110");
    check("the agreement takes their $20 off", step.json.dueCents === PRICE - CREDIT && Boolean(mail.sent.find(isAgreement)?.text.includes(`Total you pay us: ${money(PRICE - CREDIT)}.`)), step);
    const sent = await sentIt(meta, "203.0.113.110");
    check("…and \"I've sent it\" records that amount", sent.status === 200 && sent.json.dueCents === PRICE - CREDIT && count(isAgreement) === 1, sent);
    // Another family's hold on that $20 still keeps it from them.
    tables({ assessment_bookings: [accountCredit] });
    takeCreditElsewhere();
    const other = await agreementStep(meta, "203.0.113.111");
    check("a $20 another payment has reserved is still not theirs", other.json.dueCents === PRICE, other);
  }

  console.log("\n11. The undo: holds put back, and rows never recorded closed");
  {
    const { giveBackSeatHolds } = await import("../lib/seatHoldsDb");
    const T0 = soon();
    const later = new Date(Date.now() + 40 * 3600 * 1000).toISOString();
    const prior: { id: string; kind: string; expires_at: string; credit_booking_id: string | null; invite_id: string | null } = { id: "h1", kind: "etransfer", expires_at: T0, credit_booking_id: X, invite_id: "i-old" };
    const holdNow = (invite_id: string | null) => ({ id: "h1", cohort_id: "et", email: "fam@example.com", seat_key: "n:fam", kind: "etransfer", status: "held", expires_at: later, paid_at: null, credit_booking_id: null, invite_id });
    const after = async (invite_id: string | null, was = prior, own: string[] = []) => {
      tables({ seat_holds: [holdNow(invite_id)] });
      await quiet(() => giveBackSeatHolds(["h1"], [was], own));
      const h = rowsOf("seat_holds")[0];
      return [h.status, h.expires_at === was.expires_at, h.credit_booking_id, h.invite_id];
    };
    check("a renewed hold still at its old invitation is put back as it stood", JSON.stringify(await after("i-old")) === JSON.stringify(["held", true, X, "i-old"]));
    check("one that another request has tied to a different invitation since is left as it stands", JSON.stringify(await after("i-theirs")) === JSON.stringify(["held", false, null, "i-theirs"]));
    check("one this request itself tied to its own row is put back", JSON.stringify(await after("i-mine", prior, ["i-mine"])) === JSON.stringify(["held", true, X, "i-old"]));
    const loose = { ...prior, invite_id: null };
    check("a hold that had no invitation is put back while it has none, and left alone once another request tied it", JSON.stringify(await after(null, loose)) === JSON.stringify(["held", true, X, null]) && JSON.stringify(await after("i-theirs", loose)) === JSON.stringify(["held", false, null, "i-theirs"]));
    tables({ seat_holds: [holdNow(null)] });
    await quiet(() => giveBackSeatHolds(["h1"], []));
    check("a hold the request took new is released, as before", rowsOf("seat_holds")[0].status === "released");

    // A later player's refusal: three typed players, and the second one's
    // record cannot be written.
    setSignedIn(null);
    tables();
    const trio: Meta = { ...adult("trio@example.com", "Uma Park"), participants: ["Uma Park", "Vic Park", "Wes Park"].map((name) => ({ name, dob: "1990-05-01" })) };
    await agreementStep(trio, "203.0.113.120");
    let marks = 0;
    setWriteFailure((table, op, payload) =>
      table === "cohort_invites" && op === "update" && (payload as Record<string, unknown> | null)?.payment_method === "etransfer" && ++marks === 2
        ? { code: "XX000", message: "stand-in: the write failed" }
        : null
    );
    const failedLate = await sentIt(trio, "203.0.113.120");
    setWriteFailure(null);
    const byName = (name: string) => rowsOf("cohort_invites").find((i) => i.player_name === name);
    check("the second player's record fails: the request stops there", failedLate.status === 500 && marks === 2, failedLate);
    check("…the first player's seat stays recorded", byName("Uma Park")?.status === "invited" && byName("Uma Park")?.payment_method === "etransfer");
    check("…and the row made for the third player, whose record never began, is closed", byName("Wes Park")?.status === "expired", rowsOf("cohort_invites").map((i) => [i.player_name, i.status, i.payment_method]));
    check("…with only the first player's hold left", liveHolds("trio@example.com").length === 1 && liveHolds("trio@example.com")[0].invite_id === byName("Uma Park")?.id, rowsOf("seat_holds").map((h) => [h.seat_key, h.status]));

    // The route's own failure: the database throws as the first record is written.
    tables();
    const pair: Meta = { ...adult("pair@example.com", "Xia Moss"), participants: ["Xia Moss", "Yul Moss"].map((name) => ({ name, dob: "1990-05-01" })) };
    await agreementStep(pair, "203.0.113.121");
    let thrown = false;
    setAfterQuery((table, op, payload) => {
      if (thrown || table !== "cohort_invites" || op !== "update" || (payload as Record<string, unknown> | null)?.payment_method !== "etransfer") return;
      thrown = true;
      throw new Error("stand-in: the database went away");
    });
    const crashed = await sentIt(pair, "203.0.113.121");
    setAfterQuery(null);
    check("the route's own failure answers 500", thrown && crashed.status === 500 && crashed.json.error === "Couldn't record your e-transfer.", crashed);
    check("…the row made for the player whose record never began is closed", byName("Yul Moss")?.status === "expired", rowsOf("cohort_invites").map((i) => [i.player_name, i.status]));
    check("…and no hold of the request is left", liveHolds("pair@example.com").length === 0, rowsOf("seat_holds").map((h) => [h.seat_key, h.status]));
    const retry = await sentIt(pair, "203.0.113.121");
    check("a retry records both players, one open row each", retry.status === 200 && retry.json.dueCents === 2 * PRICE && rowsOf("cohort_invites").filter((i) => i.status === "invited" && i.payment_method === "etransfer").length === 2, rowsOf("cohort_invites").map((i) => [i.player_name, i.status, i.payment_method]));
  }

  console.log("\n12. The sign-up page: what it asks again for, and what it shows");
  {
    const { agreementPageKey, etransferStepSubtitle, etransferDetailsStillDue } = await import("../app/enroll/[cohortId]/EnrollWizard");
    const { AGREEMENT_HELD_LEAD } = await import("../lib/agreementLines");
    const page = { email: "Dana@Example.com ", players: [{ participantId: "p1", name: "Ana Reyes" }], holderName: "Dana Reyes", guardianName: "", signedName: "Dana Reyes" };
    const key = agreementPageKey(page);
    check("the page's key holds everything the agreement names", [
      { ...page, email: "other@example.com" },
      { ...page, players: [{ participantId: "p1", name: "Ana R. Reyes" }] },
      { ...page, players: [...page.players, { participantId: null, name: "Ben Reyes" }] },
      { ...page, holderName: "Dana K. Reyes" },
      { ...page, guardianName: "Sam Reyes" },
      { ...page, signedName: "D. Reyes" },
    ].every((changed) => agreementPageKey(changed) !== key));
    check("…and is the same for the same sign-up, typed with other spacing or case in the address", agreementPageKey({ ...page, email: "dana@example.com", signedName: " Dana  Reyes " }) === key);

    const subtitles = ["a", "b", "c", "d", "Your spot is held while the coach confirms the transfer arrived."];
    check("the payment step says the spot is held only while it shows the payment details", etransferStepSubtitle({ step: 4, agreementReady: true, subtitles }) === subtitles[4]);
    check("…and after \"the amount changed\", or while the agreement email is awaited, that it isn't held yet", etransferStepSubtitle({ step: 4, agreementReady: false, subtitles }) === AGREEMENT_HELD_LEAD && AGREEMENT_HELD_LEAD.startsWith("Your spot isn't held yet."));
    check("…every other step keeps its own line", [0, 1, 2, 3].every((step) => etransferStepSubtitle({ step, agreementReady: false, subtitles }) === subtitles[step]));

    // The amount on the step and on the page after is the route's answer.
    const answer = { ok: true, alreadyPaid: false, paidPlayers: [false], paidNamed: [false], dueCents: PRICE, dueCreditCents: 0 };
    const due = amountFromAnswer(answer, 1);
    check("an answer with nobody paid is read too: the amount is the answer's own", due !== null && due.dueCents === PRICE && due.dueCreditCents === 0 && due.paid.join() === "false");
    const carried = due && etransferDetailsStillDue({ cohort: { priceCents: PRICE, label: "Winter A" }, playerNames: ["Dana Reyes"], settled: due, recipientEmail: "pay@example.com", signedIn: false });
    check("signed out, an amount corrected during \"I've sent it\" is the one carried to the page after", carried?.amount === `${money(PRICE)} CAD` && carried?.breakdown === null, carried);
    check("an answer of another shape is not read: the page keeps its own working", amountFromAnswer({ paidPlayers: [false, false], dueCents: PRICE }, 1) === null && amountFromAnswer({ paidPlayers: [false] }, 1) === null && amountFromAnswer({ paidPlayers: [false], dueCents: -1 }, 1) === null && amountFromAnswer(null, 1) === null);
    const wizard = (await import("node:fs")).readFileSync("src/app/enroll/[cohortId]/EnrollWizard.tsx", "utf8");
    check("the page carries the answer's amount, and shows the agreement step's from the start", wizard.includes("const answered = amountFromAnswer(sent, players.length);") && wizard.includes("const due = allPaid ? null : answered ? detailsAfter(answered) : stepDetails;") && wizard.includes("const stepDetails = routeAnswer ? detailsAfter(routeAnswer) : etransferDetails;") && wizard.includes("due: amountFromAnswer(answer, players.length),"));
    check("…an answer for another household is not shown: the step goes back to its own working", wizard.includes("settled?.key === signupKey ? settled.answer : agreement?.key === signupKey ? agreement.due : null;") && wizard.includes("const signupKey = agreementPageKey({") && wizard.includes("guardianName: isMinor ? form.guardianName : \"\",") && wizard.includes("signedName: form.consentSignedName,") && wizard.includes("holderName,"));
  }

  console.log("\n13. The record of an accepted agreement keeps what was sent");
  {
    setSignedIn(null);
    tables();
    const records = () => rowsOf("payment_flags").filter((r) => r.kind === AGREEMENT_SENT_KIND);
    const meta = adult("kept@example.com");
    heard = [];
    const step = await agreementStep(meta, "203.0.113.90");
    const lines = heard;
    heard = null;
    const went = mail.sent.filter(isAgreement);
    const detail = String(records()[0]?.detail ?? "");
    check("the agreement went once and its record reads accepted on the first line", step.status === 200 && went.length === 1 && records().length === 1 && detail.split("\n")[0] === "accepted" && agreementRecordAccepted(detail), { step, n: records().length });
    check("below it the record keeps the subject and the plain text, exactly as the mail service was handed them", went.length === 1 && detail === `accepted\n${went[0].subject}\n\n${went[0].text}` && went[0].text.length > 200 && went[0].text.includes("Dana Reyes"), detail.slice(0, 120));
    check("…in the row it always was: closed, no cohort, no name of its own, nothing new written beside it", records()[0]?.resolved_at != null && records()[0]?.cohort_id == null && records()[0]?.player_name == null && rowsOf("payment_flags").length === 1);
    check("none of it is in the answer to the visitor", !JSON.stringify(step.json).includes(went[0]?.subject ?? "x") && !JSON.stringify(step.json).includes("cancel") && !("detail" in step.json), step.json);
    check("…or in a log line", lines.every((l) => !l.includes(went[0]?.subject ?? "x") && !l.includes("Dana Reyes") && !l.includes("kept@example.com")), lines);
    check("…and no page reads it: the coach's open flags for the group are none, and only the agreement's own module names the record", (await quiet(() => listOpenPaymentFlags("et"))).length === 0 && ["src/lib/paymentFlagsDb.ts", "src/lib/paymentFlags.ts", "src/app/api/admin/cohorts/[id]/route.ts", "src/app/admin/cohorts/[id]/AdminCohortDetailClient.tsx"].every((f) => !/agreement_sent|AGREEMENT_SENT_KIND/.test(readFileSync(f, "utf8"))));

    const again = await agreementStep(meta, "203.0.113.90");
    const paying = await sentIt(meta, "203.0.113.90");
    check("a second request for the same sign-up still reads accepted and sends no agreement", again.status === 200 && paying.status === 200 && count(isAgreement) === 1 && String(records()[0]?.detail) === detail && records().length === 1, { again, paying, n: count(isAgreement) });

    // A refused send keeps no text.
    tables();
    mail.refuse = (m) => isAgreement(m);
    const refused = await agreementStep(adult("refused@example.com"), "203.0.113.91");
    check("a refused send keeps no text: the claim is released and nothing reads accepted", refused.status === 503 && refused.json.agreementHeld === true && records().length === 1 && records()[0].detail === "released", { refused, records: records().map((r) => r.detail) });
    mail.refuse = null;
    const retried = await agreementStep(adult("refused@example.com"), "203.0.113.91");
    check("…and \"Try again\" sends it and keeps what went that time", retried.status === 200 && count(isAgreement) === 1 && records()[0].detail === `accepted\n${mail.sent.filter(isAgreement)[0]?.subject}\n\n${mail.sent.filter(isAgreement)[0]?.text}`);

    // A copy that can't be saved never holds the payment step.
    tables();
    setWriteFailure((table, op, payload) =>
      table === "payment_flags" && op === "update" && String((payload as { detail?: unknown } | null)?.detail ?? "").includes("\n") ? { code: "54000", message: "stand-in: too large" } : null
    );
    heard = [];
    const unsaved = await agreementStep(adult("unsaved@example.com"), "203.0.113.92");
    const unsavedLines = heard;
    heard = null;
    check("a copy that can't be saved does not hold the step: the agreement went and the record reads accepted alone", unsaved.status === 200 && unsaved.json.agreement === "sent" && count(isAgreement) === 1 && records().length === 1 && records()[0].detail === "accepted", { unsaved, records: records().map((r) => r.detail) });
    check("…the log says so with the error's code and none of the text", unsavedLines.some((l) => l.includes("Agreement text not kept") && l.includes("54000")) && unsavedLines.every((l) => !l.includes(mail.sent.filter(isAgreement)[0]?.subject ?? "x") && !l.includes("unsaved@example.com")), unsavedLines);
    const unsavedAgain = await agreementStep(adult("unsaved@example.com"), "203.0.113.92");
    check("…and the same sign-up again sends nothing", unsavedAgain.status === 200 && count(isAgreement) === 1);
    setWriteFailure(null);

    // The module's own lines.
    check("the first line alone decides: text below it changes nothing, and no other first line reads accepted", agreementRecordAccepted("accepted") && agreementRecordAccepted("accepted\nSubject\n\naccepted text") && !agreementRecordAccepted("sending") && !agreementRecordAccepted("released\naccepted") && !agreementRecordAccepted("accepted and more") && !agreementRecordAccepted(null));
    check("a subject is kept on one line, so the text always starts after the first blank line", agreementRecordDetail({ subject: "A\r\nB", text: "T" }) === "accepted\nA B\n\nT" && agreementRecordDetail() === "accepted");
    const SEND_SRC = readFileSync("src/lib/agreementSend.ts", "utf8");
    const MAIL_SRC = readFileSync("src/lib/email.ts", "utf8");
    check("what is kept is the message handed to the mail service, never a second build of it", MAIL_SRC.includes("await deliver(message, { idempotencyKey: agreementIdempotencyKey(message) });") && MAIL_SRC.includes('return { status: "sent", subject: message.subject, text: message.text };') && !SEND_SRC.includes("buildEnrollmentAgreementEmail"));
  }

  console.log("\n14. Reloading the page uses up nothing, and the card checkout's agreement counts in the same budget");
  {
    // Ten walks through the page in one day, the same sign-up each time.
    setSignedIn(null);
    tables();
    const meta = adult("reload@example.com");
    const walks: number[] = [];
    for (let i = 0; i < 10; i++) walks.push((await agreementStep(meta, "203.0.113.100")).status);
    check("ten repeats of the agreement step in a day all answer with the payment details (the day's limit for one email is 8)", walks.every((status) => status === 200) && LIMITS.agreement.emailDay === 8, walks);
    check("…one agreement went, and one is counted: a repeat that sent no email is given back", count(isAgreement) === 1 && counted("agreement-email", "reload@example.com").length === 1 && counted("agreement-address", "203.0.113.100").length === 1, { mails: count(isAgreement), rows: rowsOf("submission_limits").length });
    const paying = await sentIt(meta, "203.0.113.100");
    check("…and \"I've sent it\" then records the sign-up", paying.status === 200 && count(isAgreement) === 1 && counted("agreement-email", "reload@example.com").length === 1, paying);

    // Every player already paid: no agreement goes, and nothing stays counted.
    setSignedIn(HOLDER);
    tables({ participants: [{ id: "p1", account_id: HOLDER.id, full_name: "Dana Reyes", relationship: "self", is_minor: false, age_band: "adult", created_at: "2026-10-01T00:00:00.000Z" }], cohort_invites: [{ id: "paid-1", cohort_id: "et", email: HOLDER.email, status: "paid", token: "tp", expires_at: soon(), invited_at: "2026-11-20T10:00:00.000Z", payment_method: "etransfer", payment_note: null, paid_at: "2026-11-25T10:00:00.000Z", participant_id: "p1", player_name: "Dana Reyes", user_id: HOLDER.id }] });
    const paidMeta = { ...adult(HOLDER.email), participants: [{ name: "Dana Reyes", dob: "1990-05-01", participantId: "p1" }] };
    const nothingDue = await agreementStep(paidMeta, "203.0.113.101");
    check("with every player already paid the step answers, sends no agreement and counts nothing", nothingDue.status === 200 && nothingDue.json.alreadyPaid === true && nothingDue.json.agreement === "none" && count(isAgreement) === 0 && rowsOf("submission_limits").length === 0, { nothingDue, rows: rowsOf("submission_limits").length });

    // The card checkout, run itself.
    const checkout = (await import("../app/api/checkout/route")).POST;
    const payByCard = async (email: string, address: string) => {
      setSignedIn({ id: `card-${email}`, email });
      const res = await quiet(() =>
        checkout(
          new NextRequest("http://localhost/api/checkout", {
            method: "POST",
            headers: { "content-type": "application/json", "x-forwarded-for": address },
            body: JSON.stringify({ cohortId: "card", enrollmentRowNumber: 2, enrollmentMeta: adult(email), [FILL_TIME_FIELD]: 60000 }),
          })
        )
      );
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      await quiet(() => runAfter());
      setSignedIn(null);
      return { status: res.status, json };
    };
    const fill = (address: string, n: number) => {
      const key = limitKeyHash(SECRET, "agreement-address", address);
      for (let i = 0; i < n; i++) rowsOf("submission_limits").push({ id: `fill-${address}-${i}`, key_hash: key, scope: "etransfer", created_at: new Date().toISOString() });
    };

    tables();
    const first = await payByCard("card1@example.com", "203.0.113.110");
    check("a card checkout's agreement is counted in the agreement's own budget, by address and by email", first.status === 200 && count(isAgreement) === 1 && counted("agreement-address", "203.0.113.110").length === 1 && counted("agreement-email", "card1@example.com").length === 1, { first, rows: rowsOf("submission_limits").map((r) => r.scope) });
    const again = await payByCard("card1@example.com", "203.0.113.110");
    check("…the same sign-up again sends no agreement and counts none", again.status === 200 && count(isAgreement) === 1 && counted("agreement-address", "203.0.113.110").length === 1, again);

    tables();
    mail.refuse = (m) => isAgreement(m);
    const refusedCard = await payByCard("card2@example.com", "203.0.113.111");
    check("an agreement the mail service refused is given back, and the checkout is held", refusedCard.status === 503 && refusedCard.json.agreementHeld === true && counted("agreement-address", "203.0.113.111").length === 0 && counted("agreement-email", "card2@example.com").length === 0 && liveHolds("card2@example.com").length === 0, { refusedCard, rows: rowsOf("submission_limits").map((r) => r.scope) });
    mail.refuse = null;

    // One budget for both ways to pay: the nineteenth of a day goes, by
    // either route, and the twentieth is refused, by either route.
    tables();
    fill("203.0.113.112", LIMITS.agreement.addressDay - 1);
    const lastByTransfer = await agreementStep(adult("mix1@example.com"), "203.0.113.112");
    const overByCard = await payByCard("mix2@example.com", "203.0.113.112");
    check("eighteen agreements, then an e-transfer's: the nineteenth goes, and a card checkout's twentieth is refused with the limits' line", lastByTransfer.status === 200 && overByCard.status === 429 && overByCard.json.error === SUBMISSION_LIMIT_ERROR && count(isAgreement) === 1, { lastByTransfer, overByCard });
    check("…with no checkout opened, no seat held and nothing more counted", !("sessionUrl" in overByCard.json) && liveHolds("mix2@example.com").length === 0 && counted("agreement-address", "203.0.113.112").length === LIMITS.agreement.addressDay && counted("agreement-email", "mix2@example.com").length === 0, rowsOf("seat_holds"));
    tables();
    fill("203.0.113.113", LIMITS.agreement.addressDay - 1);
    const lastByCard = await payByCard("mix3@example.com", "203.0.113.113");
    const overByTransfer = await agreementStep(adult("mix4@example.com"), "203.0.113.113");
    check("eighteen agreements, then a card checkout's: the nineteenth goes, and an e-transfer's twentieth is refused", lastByCard.status === 200 && overByTransfer.status === 429 && count(isAgreement) === 1 && counted("agreement-address", "203.0.113.113").length === LIMITS.agreement.addressDay, { lastByCard, overByTransfer });
    const CARD_SRC = readFileSync("src/app/api/checkout/route.ts", "utf8");
    check("so the day's most for one address is 98 with both ways to pay open: every agreement send in either route is counted there", maxDailyEmailsPerAddress() === 98 && LIMITS.agreement.addressDay === 19 && [CARD_SRC, readFileSync("src/app/api/enroll/etransfer/route.ts", "utf8")].every((src) => (src.match(/ensureEnrollmentAgreement\(\{/g) ?? []).length === 1 && src.includes("checkAgreementLimit(req,")) && CARD_SRC.includes("counted.ticket = await checkAgreementLimit(req, typedEmail);"));
  }

  console.log("\n15. Nothing left to pay: the step ends with the dashboard, not \"I've sent the e-transfer\"");
  {
    const { nothingLeftToPay, etransferDetailsStillDue } = await import("../app/enroll/[cohortId]/EnrollWizard");
    const cohort = { priceCents: PRICE, label: "Winter A" };
    const still = (paid: boolean[]) => etransferDetailsStillDue({ cohort, playerNames: ["Ana Reyes", "Ben Reyes"], settled: { paid, named: paid, dueCents: paid.every(Boolean) ? 0 : PRICE, dueCreditCents: 0 }, recipientEmail: "pay@example.com", signedIn: true });
    const state = (details: unknown, over: Partial<Parameters<typeof nothingLeftToPay>[0]> = {}) => nothingLeftToPay({ etransfer: true, isLastStep: true, agreementReady: true, details, ...over });
    check("the route's answer that every player is paid leaves the step no details, and that is \"nothing left to pay\"", still([true, true]) === null && state(still([true, true])) === true);
    check("one player still owing is not: the amount and the button stay", still([true, false]) !== null && state(still([true, false])) === false);
    check("…nor is any other step, a card group, or a step still waiting on the agreement", !state(null, { isLastStep: false }) && !state(null, { etransfer: false }) && !state(null, { agreementReady: false }));
    const W = readFileSync("src/app/enroll/[cohortId]/EnrollWizard.tsx", "utf8");
    const at = W.indexOf("{nothingDue ? (");
    const link = W.slice(at, W.indexOf("{ctaLabel}", at));
    check("the page then shows the dashboard link in the button's place, with the label the site already uses", at > 0 && link.includes('href="/dashboard"') && link.includes("{OPEN_DASHBOARD_LABEL}") && link.indexOf("<Link") < link.indexOf("<button") && W.includes('import { OPEN_DASHBOARD_LABEL } from "@/lib/quizStatus";'));
    check("…Enter or a press sends no \"I've sent it\"", W.includes("else if (step === ETRANSFER_STEPS - 1 && nothingDue) return;") && W.indexOf("else if (step === ETRANSFER_STEPS - 1 && nothingDue) return;") < W.indexOf("else if (step === ETRANSFER_STEPS - 1) void sendEtransfer();"));
    check("…the line under the title no longer says a spot is held, and the step's own line says there is nothing to send", W.includes("{nothingDue ? null : etransferStepSubtitle({ step, agreementReady, subtitles: STEP_SUBTITLES })}") && W.includes("{ETRANSFER_ALL_PAID_LINE}"));
  }

  if (failed > 0) {
    console.error(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll agreement route checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
