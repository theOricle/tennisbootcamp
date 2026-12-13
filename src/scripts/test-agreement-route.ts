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
//   the budget    the agreement step is one email and no try of the form's:
//                 a household of 12, and a parent enrolling three children
//                 one at a time, get through; a script repeating the
//                 agreement step is stopped;
//   typed text    names cleaned and capped, a wrong type is a 400, a card
//                 block is refused, each before any email.
//
// Nothing leaves this process; sample people only (example.com).

import "./stub-server-only";
import { rowsOf, setTables } from "./stub-seat-db";
import { NextRequest, mail, runAfter, setSignedIn, type SentMail } from "./stub-route-run";
import { FILL_TIME_FIELD } from "../lib/botCheck";
import { FIELD_MESSAGES } from "../lib/formValidation";
import { MAX_PARTICIPANTS_PER_ACCOUNT, PARTICIPANT_NAME_MAX } from "../lib/participantInput";
import { AGREEMENT_BUSY_LINE, AGREEMENT_HELD_LINE, ETRANSFER_AMOUNT_CHANGED_ERROR } from "../lib/agreementLines";
import { moneyCAD } from "../lib/emailBodies";
import { agreementNames, nameTypeRefusal } from "../lib/agreementNames";
import { SUBMISSION_LIMIT_ERROR } from "../lib/submissionLimits";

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
async function quiet<T>(run: () => Promise<T>): Promise<T> {
  console.log = console.warn = console.error = () => {};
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
}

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
  const tries = () => rowsOf("submission_limits").filter((r) => r.scope === "etransfer").length;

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
    check("the agreement step answers, with the $20s its total takes off", first.status === 200 && first.json.agreement === "sent" && first.json.creditCents === 0, first);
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
    check("with the $20: the agreement, the record and the email say the same", a.json.creditCents === CREDIT && b.json.amountCents === PRICE - CREDIT && Boolean(mail.sent.find(isAgreement)?.text.includes(money(PRICE - CREDIT))) && Boolean(mail.sent.find(isInstructions)?.text.includes(money(PRICE - CREDIT))), { a, b });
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
    check("the agreement first states the price less the $20", first.json.creditCents === CREDIT && Boolean(mail.sent[0]?.text.includes(money(PRICE - CREDIT))));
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
    check("the try is given back", tries() === triesBefore, { before: triesBefore, after: tries() });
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
    const bigRows = rowsOf("submission_limits");
    check("the agreement step counted as one email and no try: one try in all for the sign-up", bigRows.filter((r) => r.scope === "etransfer").length === 2 && bigRows.filter((r) => r.scope === "etransfer_player").length === 2 * MAX_PARTICIPANTS_PER_ACCOUNT, bigRows.map((r) => r.scope));

    // A parent enrolling three children, one at a time, inside the hour.
    tables();
    const child = (name: string): Meta => ({
      contactEmail: "parent@example.com",
      contactPhone: "416-555-0199",
      accountName: "Sam Okafor",
      guardianName: "Sam Okafor",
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
    check("…as three tries of the form, as before", rowsOf("submission_limits").filter((r) => r.scope === "etransfer").length === 2 * 3);

    // A script repeating the agreement step.
    tables();
    const statuses: number[] = [];
    for (let i = 0; i < 16; i++) statuses.push((await agreementStep(adult("loop@example.com", `Loop Name ${i}`), "203.0.113.42")).status);
    const firstStop = statuses.indexOf(429);
    check("a script repeating the agreement step is stopped by the day's email budget", firstStop === 12 && statuses.slice(firstStop).every((s) => s === 429) && count(isAgreement) === 12, statuses);
    const stopped = await agreementStep(adult("loop@example.com", "Loop Again"), "203.0.113.42");
    check("…with the limits' own line", stopped.status === 429 && stopped.json.error === SUBMISSION_LIMIT_ERROR);
    check("a refused step is not counted, and counts no try of the form's", rowsOf("submission_limits").filter((r) => r.scope === "etransfer").length === 0);
  }

  console.log("\n6. Typed text, wrong types and card blocks");
  {
    setSignedIn(null);
    tables();
    const base = adult("typed@example.com");
    const long = "x".repeat(PARTICIPANT_NAME_MAX + 1);
    const cases: [string, Meta, string][] = [
      ["a player's name over the cap", { ...base, participants: [{ name: long, dob: "1990-05-01" }] }, FIELD_MESSAGES.playerNameMissing],
      ["a signed name over the cap", { ...base, consentSignedName: long }, FIELD_MESSAGES.signatureMissing],
      ["an empty signed name", { ...base, consentSignedName: "   " }, FIELD_MESSAGES.signatureMissing],
      ["an account name over the cap", { ...base, accountName: long }, FIELD_MESSAGES.nameMissing],
      ["a signed name that is a number", { ...base, consentSignedName: 7 }, FIELD_MESSAGES.signatureMissing],
      ["a signed name that is a list", { ...base, consentSignedName: ["Dana"] }, FIELD_MESSAGES.signatureMissing],
      ["an account name that is an object", { ...base, accountName: { a: 1 } }, FIELD_MESSAGES.nameMissing],
      ["a guardian name that is a number", { ...base, guardianName: 5 }, FIELD_MESSAGES.nameMissing],
      ["a player's name that is a number", { ...base, participants: [{ name: 9, dob: "1990-05-01" }] }, FIELD_MESSAGES.playerNameMissing],
    ];
    for (const [what, meta, line] of cases) {
      const step = await agreementStep(meta, "203.0.113.50");
      const sent = await sentIt(meta, "203.0.113.50");
      check(`${what}: 400 with the page's line on both calls, before any email`, step.status === 400 && sent.status === 400 && step.json.error === line && sent.json.error === line && mail.sent.length === 0, { step, sent });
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
    check("the names helper refuses a wrong type first", nameTypeRefusal({ consentSignedName: 7 })?.status === 400 && nameTypeRefusal({ participants: [{ name: {} }] })?.error === FIELD_MESSAGES.playerNameMissing && nameTypeRefusal(adult("a@example.com")) === null);
    const read = agreementNames({ players: ["  Ana   Reyes "], accountName: undefined, guardianName: null, signedName: " Dana  Reyes " });
    check("…and cleans what it lets through", read.ok && read.names.players[0] === "Ana Reyes" && read.names.signedName === "Dana Reyes" && read.names.accountName === "" && read.names.guardianName === "");
    check("…and refuses no players, or one over the cap", !agreementNames({ players: [], accountName: "", guardianName: "", signedName: "Dana" }).ok && !agreementNames({ players: [long], accountName: "", guardianName: "", signedName: "Dana" }).ok);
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
