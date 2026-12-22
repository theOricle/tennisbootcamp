// Run: npx tsx src/scripts/test-one-row-per-player.ts   (also part of `npm test`)
//
// Backlog #121: every player a family signs up gets their own row, their own
// seat and their own amount, and pressing "I've sent it" again sends the
// instructions once. The e-transfer route and the card checkout answer real
// requests here, against the in-memory stand-in for the database
// (stub-seat-db.ts) and a mail service that keeps what it is handed
// (stub-route-run.ts). Pinned:
//
//   the rule        an invitation that names a player is used for that
//                   player only (inviteServesPlayer), and when a second
//                   press is told nothing new (etransferAlreadyTold);
//   the other child a family with an open invitation for one child signs up
//                   the other first: two rows, two seats and two amounts, on
//                   the payment step, the agreement, the instructions email,
//                   the dashboard, the coach's screen and the receipt;
//   the link        the invitation's own link, held by the family, is still
//                   only the invited child's; signed out, the invited child
//                   still lands on it by the name on file;
//   by card         the checkout hands Stripe the invitation only for the
//                   player it names, and a payment that names no player
//                   never settles onto a named player's invitation;
//   one email       a second press while the hold lasts sends no second
//                   instructions email and no second coach notice, and
//                   answers with the same details; for a family whose
//                   account is activated it sends no second "spot is on
//                   your account" email either: no email of any kind.
//
// Nothing leaves this process; sample people only (example.com).

import "./stub-server-only";
import { rowsOf, setAfterQuery, setAuthUsers, setMigrated, setTables, setWriteFailure } from "./stub-seat-db";
import { NextRequest, mail, runAfter, setSignedIn, type SentMail } from "./stub-route-run";
import { FILL_TIME_FIELD } from "../lib/botCheck";
import { moneyCAD } from "../lib/emailBodies";
import { etransferAlreadyTold, inviteServesPlayer } from "../lib/enrollGate";
import { issueRowToken } from "../lib/enrollRowToken";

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
  console.log = console.warn = console.error = () => undefined;
  try {
    return await run();
  } finally {
    Object.assign(console, loud);
  }
}

const PRICE = 21000;
const CREDIT = 2000;
const money = moneyCAD;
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

const HOLDER = { id: "u1", email: "holder@example.com" };
const AVA = "p-ava";
const ava = { id: AVA, account_id: HOLDER.id, full_name: "Ava Reyes", relationship: "child", is_minor: false, age_band: "adult", created_at: "2026-10-01T00:00:00.000Z" };
/** Ava's own $20: it names her, so it is never her sibling's. */
const avaCredit = { id: "00000000-0000-4000-9000-00000000000a", user_id: HOLDER.id, participant_id: AVA, email: HOLDER.email, name: "Ava Reyes", status: "completed", paid: true, credit_status: "unused", created_at: "2026-11-10T00:00:00.000Z" };
/** The coach's invitation: for Ava, by name. */
const avaInvite = (over: Record<string, unknown> = {}) => ({ id: "i-ava", cohort_id: "et", email: HOLDER.email, status: "invited", token: "t-ava", expires_at: soon(), invited_at: "2026-11-20T10:00:00.000Z", payment_method: null, payment_note: null, paid_at: null, participant_id: AVA, player_name: null, user_id: HOLDER.id, ...over });
/** An invitation sent to the email alone: it names nobody. */
const openInvite = (over: Record<string, unknown> = {}) => ({ id: "i-open", cohort_id: "et", email: "pat@example.com", status: "invited", token: "t-open", expires_at: soon(), invited_at: "2026-11-20T10:00:00.000Z", payment_method: null, payment_note: null, paid_at: null, participant_id: null, player_name: null, user_id: null, ...over });

function tables(over: Record<string, unknown[]> = {}) {
  setMigrated(true);
  setTables({
    cohorts: [cohortRow("et"), cohortRow("card", { payment_mode: "card" })],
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

const isAgreement = (m: SentMail) => m.subject.startsWith("Your Tennis Bootcamp agreement");
const isInstructions = (m: SentMail) => /send your e-transfer/i.test(m.subject);
const isCoachNotice = (m: SentMail) => m.subject.startsWith("E-transfer pending");
const isAccountNotice = (m: SentMail) => /spot is on your account/i.test(m.text);
const count = (pick: (m: SentMail) => boolean) => mail.sent.filter(pick).length;
const invitesIn = (cohortId: string) => rowsOf("cohort_invites").filter((i) => i.cohort_id === cohortId);
const invite = (id: string) => rowsOf("cohort_invites").find((i) => i.id === id) as Record<string, unknown>;
const rowNaming = (name: string) => rowsOf("cohort_invites").find((i) => i.player_name === name) as Record<string, unknown> | undefined;
const liveHolds = (email: string) => rowsOf("seat_holds").filter((h) => h.email === email && h.status === "held");

async function main() {
  console.log("\n1. The rule: an invitation that names a player is that player's only");
  {
    const named = { participant_id: AVA, player_name: null };
    check("it serves the player it names, by id, wherever they are on the request", inviteServesPlayer({ invite: named, player: { participantId: AVA, name: "Ava Reyes" }, playerIndex: 0 }) && inviteServesPlayer({ invite: named, player: { participantId: AVA }, playerIndex: 2 }));
    check("not another of the account's players", !inviteServesPlayer({ invite: named, player: { participantId: "p-other", name: "Ava Reyes" }, playerIndex: 0 }));
    check("not a typed player of another name, first on the request or not", !inviteServesPlayer({ invite: named, nameOnFile: "Ava Reyes", player: { name: "Ben Reyes" }, playerIndex: 0 }) && !inviteServesPlayer({ invite: named, nameOnFile: "Ava Reyes", player: { name: "Ben Reyes" }, playerIndex: 1 }));
    check("a typed player of the name on file, spaces and case aside (signed out, the page starts on the invited player)", inviteServesPlayer({ invite: named, nameOnFile: "Ava Reyes", player: { name: "  ava   REYES " }, playerIndex: 1 }));
    check("a name on file that could not be read matches nobody, an empty typed name included", !inviteServesPlayer({ invite: named, nameOnFile: null, player: { name: "Ava Reyes" }, playerIndex: 0 }) && !inviteServesPlayer({ invite: named, nameOnFile: "", player: { name: "" }, playerIndex: 0 }));
    const seat = { participant_id: null, player_name: "Quinn Lee" };
    check("a seat that names a typed player serves that name only", inviteServesPlayer({ invite: seat, player: { name: "quinn lee" }, playerIndex: 3 }) && !inviteServesPlayer({ invite: seat, player: { name: "Pat Lee" }, playerIndex: 0 }));
    const nobody = { participant_id: null, player_name: "  " };
    check("one that names nobody serves the first player, as before, and no later one", inviteServesPlayer({ invite: nobody, player: { name: "Pat Lee" }, playerIndex: 0 }) && inviteServesPlayer({ invite: {}, player: { participantId: AVA }, playerIndex: 0 }) && !inviteServesPlayer({ invite: nobody, player: { name: "Pat Lee" }, playerIndex: 1 }));

    const row = { id: "i1", payment_method: "etransfer" };
    const prior = { kind: "etransfer", invite_id: "i1", credit_booking_id: null };
    check("a second press: the player's own e-transfer hold was live, tied to this row, at this $20", etransferAlreadyTold({ priorHold: prior, invite: row, creditBookingId: null }) && etransferAlreadyTold({ priorHold: { ...prior, credit_booking_id: "c1" }, invite: row, creditBookingId: "c1" }));
    check("not without a live hold of their own", !etransferAlreadyTold({ priorHold: null, invite: row, creditBookingId: null }) && !etransferAlreadyTold({ priorHold: undefined, invite: row, creditBookingId: null }));
    check("not a card checkout's hold, nor a hold tied to another row or to none", !etransferAlreadyTold({ priorHold: { ...prior, kind: "card" }, invite: row, creditBookingId: null }) && !etransferAlreadyTold({ priorHold: { ...prior, invite_id: "i2" }, invite: row, creditBookingId: null }) && !etransferAlreadyTold({ priorHold: { ...prior, invite_id: null }, invite: row, creditBookingId: null }));
    check("not when the $20 differs: the amount is new, so it is told", !etransferAlreadyTold({ priorHold: prior, invite: row, creditBookingId: "c1" }) && !etransferAlreadyTold({ priorHold: { ...prior, credit_booking_id: "c1" }, invite: row, creditBookingId: null }));
    check("not a row that is not yet marked as an e-transfer", !etransferAlreadyTold({ priorHold: prior, invite: { id: "i1", payment_method: null }, creditBookingId: null }) && !etransferAlreadyTold({ priorHold: prior, invite: { id: "i1" }, creditBookingId: null }));
  }

  const { POST } = await import("../app/api/enroll/etransfer/route");
  const checkout = (await import("../app/api/checkout/route")).POST;
  const { adminMarkInvitePaid, inviteAmountDueCents, listInvitesForAccount, markInvitePaidAndMaybeConfirm } = await import("../lib/cohortActions");
  const { getCohortById } = await import("../lib/cohortsDb");
  let caller = 0;
  const post = async (handler: typeof POST, path: string, body: Record<string, unknown>) => {
    const res = await quiet(() =>
      handler(
        new NextRequest(`http://localhost${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": `203.0.113.${(caller++ % 200) + 1}` },
          body: JSON.stringify({ ...body, [FILL_TIME_FIELD]: 60000 }),
        })
      )
    );
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    await quiet(() => runAfter());
    return { status: res.status, json };
  };
  const agreementStep = (meta: Meta, inviteToken?: string) => post(POST, "/api/enroll/etransfer", { stage: "agreement", cohortId: "et", enrollmentMeta: meta, inviteToken });
  const sentIt = (meta: Meta, inviteToken?: string) => post(POST, "/api/enroll/etransfer", { cohortId: "et", enrollmentMeta: meta, inviteToken });
  // Signed out, the checkout asks for the enroll step's proof that the row
  // is this browser's own: the test hands it the same token.
  const payByCard = (meta: Meta, inviteToken?: string) =>
    post(checkout, "/api/checkout", {
      cohortId: "card",
      enrollmentRowNumber: 2,
      enrollmentMeta: meta,
      inviteToken,
      rowToken: issueRowToken({ secret: process.env.SUPABASE_SERVICE_ROLE_KEY, cohortId: "card", email: String(meta.contactEmail), rowNumbers: [2], now: Date.now() }),
    });

  console.log("\n2. The other child first: two rows, two seats, two amounts");
  {
    setSignedIn(HOLDER);
    tables({ participants: [ava], assessment_bookings: [avaCredit], cohort_invites: [avaInvite()] });
    // Ben has no record yet: the family types him.
    const benStep = await agreementStep(signup(HOLDER.email, [BEN]));
    check("the payment step states Ben's own amount, the whole price: Ava's $20 is hers", benStep.status === 200 && benStep.json.dueCents === PRICE && benStep.json.dueCreditCents === 0, benStep);
    check("the agreement states it too", Boolean(mail.sent.find(isAgreement)?.text.includes(money(PRICE))) && !mail.sent.find(isAgreement)?.text.includes(money(PRICE - CREDIT)));
    const benSent = await sentIt(signup(HOLDER.email, [BEN]));
    check('"I\'ve sent it" records that amount', benSent.status === 200 && benSent.json.amountCents === PRICE && benSent.json.creditCents === 0 && benSent.json.alreadyPaid === false, benSent);
    const benRow = rowNaming("Ben Reyes");
    check("Ben has a row of his own, marked as an e-transfer", invitesIn("et").length === 2 && Boolean(benRow) && benRow?.id !== "i-ava" && benRow?.payment_method === "etransfer" && !benRow?.participant_id, invitesIn("et"));
    check("Ava's invitation is as the coach made it: open, hers, not an e-transfer", invite("i-ava").status === "invited" && invite("i-ava").participant_id === AVA && invite("i-ava").payment_method === null && !invite("i-ava").player_name, invite("i-ava"));
    check("Ben's seat is held at his own row, never at Ava's invitation", liveHolds(HOLDER.email).length === 1 && liveHolds(HOLDER.email)[0].invite_id === benRow?.id && liveHolds(HOLDER.email)[0].credit_booking_id === null, liveHolds(HOLDER.email));
    check("the instructions email states the whole price, and the coach's notice names Ben", count(isInstructions) === 1 && Boolean(mail.sent.find(isInstructions)?.text.includes(money(PRICE))) && !mail.sent.find(isInstructions)?.text.includes(money(PRICE - CREDIT)) && count(isCoachNotice) === 1 && Boolean(mail.sent.find(isCoachNotice)?.text.includes("Ben Reyes")), mail.sent.map((m) => m.subject));

    // Then Ava, picked from the account.
    mail.sent = [];
    const avaStep = await agreementStep(signup(HOLDER.email, [AVA_PICKED]));
    check("Ava's payment step states her amount, with her $20", avaStep.status === 200 && avaStep.json.dueCents === PRICE - CREDIT && avaStep.json.dueCreditCents === CREDIT && avaStep.json.alreadyPaid === false, avaStep);
    check("her agreement states it", Boolean(mail.sent.find(isAgreement)?.text.includes(money(PRICE - CREDIT))));
    const avaSent = await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    check("her sign-up lands on her own invitation, at her amount", avaSent.status === 200 && avaSent.json.amountCents === PRICE - CREDIT && avaSent.json.creditCents === CREDIT && invite("i-ava").payment_method === "etransfer", avaSent);
    check("still two rows, one for each child", invitesIn("et").length === 2);
    const holds = liveHolds(HOLDER.email);
    check("two seats held, each at its own row, the $20 reserved by Ava's alone", holds.length === 2 && new Set(holds.map((h) => h.invite_id)).size === 2 && holds.find((h) => h.invite_id === "i-ava")?.credit_booking_id === avaCredit.id && holds.find((h) => h.invite_id === benRow?.id)?.credit_booking_id === null, holds);
    check("her instructions email states her amount", count(isInstructions) === 1 && Boolean(mail.sent.find(isInstructions)?.text.includes(money(PRICE - CREDIT))));
    check("two sign-up records, one for each child", rowsOf("enrollments").length === 2 && new Set(rowsOf("enrollments").map((e) => e.participant_name)).size === 2, rowsOf("enrollments").map((e) => e.participant_name));

    // The dashboard, the coach's screen and the receipt.
    const cohort = (await getCohortById("et")) as NonNullable<Awaited<ReturnType<typeof getCohortById>>>;
    const onDashboard = await quiet(() => listInvitesForAccount({ accountId: HOLDER.id, email: HOLDER.email, participantIds: [AVA], cohorts: [cohort] }));
    check("the dashboard reads two invitations, each with its own amount", onDashboard.length === 2 && onDashboard.find((i) => i.id === "i-ava")?.amountDueCents === PRICE - CREDIT && onDashboard.find((i) => i.id === benRow?.id)?.amountDueCents === PRICE, onDashboard.map((i) => [i.id, i.amountDueCents]));
    const coachSays = (row: Record<string, unknown>) => quiet(() => inviteAmountDueCents(row as Parameters<typeof inviteAmountDueCents>[0], cohort));
    check("the coach's screen shows two rows to mark, each with its own amount", (await coachSays(benRow as Record<string, unknown>)) === PRICE && (await coachSays(invite("i-ava"))) === PRICE - CREDIT);
    mail.sent = [];
    const benPaid = await quiet(() => adminMarkInvitePaid("et", String(benRow?.id)));
    await quiet(() => runAfter());
    check("marking Ben's transfer received pays his row only: Ava still owes", benPaid.ok && rowNaming("Ben Reyes")?.status === "paid" && invite("i-ava").status === "invited", { benPaid, ava: invite("i-ava").status });
    check("his receipt states his amount", benPaid.receipt?.status === "sent" && mail.sent.some((m) => m.text.includes(money(PRICE))) && !mail.sent.some((m) => m.text.includes(money(PRICE - CREDIT))), mail.sent.map((m) => m.subject));
    mail.sent = [];
    const avaPaid = await quiet(() => adminMarkInvitePaid("et", "i-ava"));
    await quiet(() => runAfter());
    check("then Ava's: her receipt states hers", avaPaid.ok && invite("i-ava").status === "paid" && avaPaid.receipt?.status === "sent" && mail.sent.some((m) => m.text.includes(money(PRICE - CREDIT))), mail.sent.map((m) => m.subject));
  }

  {
    // Both children on one request, the new one first.
    setSignedIn(HOLDER);
    tables({ participants: [ava], assessment_bookings: [avaCredit], cohort_invites: [avaInvite()] });
    const both = signup(HOLDER.email, [BEN, AVA_PICKED]);
    const step = await agreementStep(both);
    const sent = await sentIt(both);
    check("on one request: the total is the two amounts, in the payment step and in the record", step.json.dueCents === 2 * PRICE - CREDIT && sent.status === 200 && sent.json.amountCents === 2 * PRICE - CREDIT && sent.json.creditCents === CREDIT, { step, sent });
    check("…two rows, two seats, two instructions emails, two coach notices", invitesIn("et").length === 2 && rowNaming("Ben Reyes")?.id !== "i-ava" && invite("i-ava").payment_method === "etransfer" && new Set(liveHolds(HOLDER.email).map((h) => h.invite_id)).size === 2 && count(isInstructions) === 2 && count(isCoachNotice) === 2, { invites: invitesIn("et").length, holds: liveHolds(HOLDER.email) });
  }

  {
    // Ava is already paid: the child typed first is not told "already paid".
    setSignedIn(HOLDER);
    tables({ participants: [ava], cohort_invites: [avaInvite({ status: "paid", payment_method: "etransfer", paid_at: "2026-11-25T10:00:00.000Z" })] });
    const step = await agreementStep(signup(HOLDER.email, [BEN]));
    const sent = await sentIt(signup(HOLDER.email, [BEN]));
    check("a sibling's paid invitation never reads as this child's payment", step.json.alreadyPaid === false && step.json.dueCents === PRICE && sent.json.alreadyPaid === false && sent.json.amountCents === PRICE && invitesIn("et").length === 2 && count(isInstructions) === 1, { step, sent });
  }

  console.log("\n3. The invitation's own link is the invited child's only");
  {
    setSignedIn(HOLDER);
    tables({ participants: [ava], assessment_bookings: [avaCredit], cohort_invites: [avaInvite()] });
    const step = await agreementStep(signup(HOLDER.email, [BEN]), "t-ava");
    const sent = await sentIt(signup(HOLDER.email, [BEN]), "t-ava");
    check("signed in, with Ava's link, signing up Ben: his own row and his own amount", step.json.dueCents === PRICE && sent.status === 200 && sent.json.amountCents === PRICE && invitesIn("et").length === 2 && rowNaming("Ben Reyes")?.payment_method === "etransfer", { step, sent });
    check("…Ava's invitation is untouched, and Ben's hold is not tied to it", invite("i-ava").payment_method === null && invite("i-ava").status === "invited" && liveHolds(HOLDER.email).length === 1 && liveHolds(HOLDER.email)[0].invite_id === rowNaming("Ben Reyes")?.id, liveHolds(HOLDER.email));
    const avaSent = await sentIt(signup(HOLDER.email, [AVA_PICKED]), "t-ava");
    check("then Ava, with the same link: her invitation, her amount", avaSent.status === 200 && avaSent.json.amountCents === PRICE - CREDIT && invite("i-ava").payment_method === "etransfer" && invitesIn("et").length === 2, avaSent);
  }

  {
    // Signed out: the account's players cannot be picked, so the invited
    // child is known by the name on file the page starts on.
    setSignedIn(null);
    tables({ participants: [ava], assessment_bookings: [avaCredit], cohort_invites: [avaInvite()] });
    const sent = await sentIt(signup(HOLDER.email, [{ name: "ava reyes" }]), "t-ava");
    check("signed out, the invited child typed by name still lands on her invitation, with its $20", sent.status === 200 && sent.json.amountCents === PRICE - CREDIT && invitesIn("et").length === 1 && invite("i-ava").payment_method === "etransfer", { sent, rows: invitesIn("et").length });

    tables({ participants: [ava], assessment_bookings: [avaCredit], cohort_invites: [avaInvite()] });
    const two = await sentIt(signup(HOLDER.email, [BEN, { name: "Ava Reyes" }]), "t-ava");
    check("signed out, her sibling typed first: he gets his own row, and she lands on her invitation", two.status === 200 && two.json.amountCents === 2 * PRICE - CREDIT && invitesIn("et").length === 2 && rowNaming("Ben Reyes")?.id !== "i-ava" && invite("i-ava").payment_method === "etransfer", { two, rows: invitesIn("et") });
    check("…two seats, each at its own row", new Set(liveHolds(HOLDER.email).map((h) => h.invite_id)).size === 2 && liveHolds(HOLDER.email).length === 2, liveHolds(HOLDER.email));

    tables({ participants: [ava], cohort_invites: [avaInvite()] });
    const other = await sentIt(signup(HOLDER.email, [BEN]), "t-ava");
    check("signed out, only her sibling: his own row, and her invitation stays open for her", other.status === 200 && invitesIn("et").length === 2 && invite("i-ava").payment_method === null && invite("i-ava").status === "invited", invitesIn("et"));
  }

  {
    // The last seat is Ava's, held by her invitation. A relative with her
    // link and their own email signs up Ben: the link does not make her
    // seat his, so there is no room; Ava herself still gets in.
    setSignedIn(null);
    const lastSeat = () => tables({ cohorts: [cohortRow("et", { capacity_max: 1, capacity_min: 1 })], participants: [ava], cohort_invites: [avaInvite()] });
    lastSeat();
    const ben = await sentIt(signup("gran@example.com", [BEN], "Gran Reyes"), "t-ava");
    check("with one seat left, held for Ava: her link does not hand it to her sibling", ben.status === 409 && invitesIn("et").length === 1 && liveHolds("gran@example.com").length === 0 && count(isInstructions) === 0, ben);
    lastSeat();
    const own = await sentIt(signup("gran@example.com", [{ name: "Ava Reyes" }], "Gran Reyes"), "t-ava");
    check("…and Ava, by the same link, takes it", own.status === 200 && invite("i-ava").payment_method === "etransfer" && liveHolds("gran@example.com")[0]?.invite_id === "i-ava", own);
  }

  {
    // An invitation sent to the email alone names nobody: the first player
    // takes it, as before, and it then names them.
    setSignedIn(null);
    tables({ cohort_invites: [openInvite()] });
    const pat = signup("pat@example.com", [{ name: "Pat Lee" }, { name: "Quinn Lee" }], "Pat Lee");
    const sent = await sentIt(pat, "t-open");
    check("a link that names nobody is the first player's; the second gets a row of their own", sent.status === 200 && invitesIn("et").length === 2 && invite("i-open").player_name === "Pat Lee" && invite("i-open").payment_method === "etransfer" && rowNaming("Quinn Lee")?.id !== "i-open", invitesIn("et"));
    // The same link again, for a third child: the seat names Pat now.
    const third = await sentIt(signup("pat@example.com", [{ name: "Robin Lee" }], "Pat Lee"), "t-open");
    check("the same link again for another child: a third row, never Pat's", third.status === 200 && third.json.alreadyPaid === false && invitesIn("et").length === 3 && invite("i-open").player_name === "Pat Lee" && Boolean(rowNaming("Robin Lee")), invitesIn("et").map((i) => [i.id, i.player_name]));
  }

  console.log("\n4. By card: the invitation goes to Stripe only for the player it names");
  {
    const cardInvite = () => avaInvite({ id: "i-ava-card", cohort_id: "card", token: "t-ava-card" });
    setSignedIn(HOLDER);
    tables({ participants: [ava], cohort_invites: [cardInvite()] });
    const benCard = await payByCard(signup(HOLDER.email, [BEN]), "t-ava-card");
    const benHold = rowsOf("seat_holds").find((h) => h.cohort_id === "card");
    check("Ben's checkout, opened with Ava's link, is not an invited payment", benCard.status === 200 && typeof benCard.json.sessionUrl === "string" && !String(benCard.json.sessionUrl).includes("invite=1"), benCard);
    check("…and his hold is not tied to her invitation", Boolean(benHold) && benHold?.invite_id == null, benHold);

    tables({ participants: [ava], cohort_invites: [cardInvite()] });
    const avaCard = await payByCard(signup(HOLDER.email, [AVA_PICKED]), "t-ava-card");
    check("Ava's own checkout is: her invitation goes with it, and her hold is tied to it", avaCard.status === 200 && String(avaCard.json.sessionUrl).includes("invite=1") && rowsOf("seat_holds").find((h) => h.cohort_id === "card")?.invite_id === "i-ava-card", { avaCard, holds: rowsOf("seat_holds") });

    setSignedIn(null);
    tables({ participants: [ava], cohort_invites: [cardInvite()] });
    const typedAva = await payByCard(signup(HOLDER.email, [{ name: "Ava Reyes" }]), "t-ava-card");
    check("signed out, the invited child typed by name is still an invited payment", typedAva.status === 200 && String(typedAva.json.sessionUrl).includes("invite=1"), typedAva);
    tables({ participants: [ava], cohort_invites: [cardInvite()] });
    const typedBen = await payByCard(signup(HOLDER.email, [BEN]), "t-ava-card");
    check("signed out, her sibling is not", typedBen.status === 200 && !String(typedBen.json.sessionUrl).includes("invite=1"), typedBen);

    const lastSeat = () => tables({ cohorts: [cohortRow("card", { payment_mode: "card", capacity_max: 1, capacity_min: 1 })], participants: [ava], cohort_invites: [cardInvite()] });
    lastSeat();
    const granBen = await payByCard(signup("gran@example.com", [BEN], "Gran Reyes"), "t-ava-card");
    check("with one seat left, held for Ava: her link does not open a checkout for her sibling", granBen.status === 409 && !("sessionUrl" in granBen.json), granBen);
    lastSeat();
    const granAva = await payByCard(signup("gran@example.com", [{ name: "Ava Reyes" }], "Gran Reyes"), "t-ava-card");
    check("…and it does for Ava", granAva.status === 200 && String(granAva.json.sessionUrl).includes("invite=1"), granAva);

    tables({ cohort_invites: [openInvite({ id: "i-open-card", cohort_id: "card", token: "t-open-card" })] });
    const open = await payByCard(signup("pat@example.com", [{ name: "Pat Lee" }], "Pat Lee"), "t-open-card");
    check("a link that names nobody is the first player's, as before", open.status === 200 && String(open.json.sessionUrl).includes("invite=1"), open);

    // The payment's settlement: one that names no player (a typed child)
    // looks its invitation up by the payer's email.
    tables({ participants: [ava], cohort_invites: [cardInvite()] });
    const byEmail = await quiet(() => markInvitePaidAndMaybeConfirm({ cohortId: "card", email: HOLDER.email, confirm: false, cardSessionId: "cs_ben" }));
    check("a card payment that names no player never settles onto a named player's invitation", byEmail.ok && byEmail.matched === false && invite("i-ava-card").status === "invited", { byEmail, status: invite("i-ava-card").status });
    const byPlayer = await quiet(() => markInvitePaidAndMaybeConfirm({ cohortId: "card", participantId: AVA, confirm: false, cardSessionId: "cs_ava" }));
    check("that player's own payment settles it, by their id", byPlayer.ok && byPlayer.matched === true && invite("i-ava-card").status === "paid", byPlayer);
    const after = await quiet(() => markInvitePaidAndMaybeConfirm({ cohortId: "card", email: HOLDER.email, confirm: false, cardSessionId: "cs_ben" }));
    check("…and once it is paid, a sibling's payment is not read as already paid or as a second payment", after.matched === false && after.alreadyPaid === false && !after.duplicateInviteId, after);

    tables({ cohort_invites: [openInvite({ id: "i-open-card", cohort_id: "card", token: "t-open-card" })] });
    const unnamed = await quiet(() => markInvitePaidAndMaybeConfirm({ cohortId: "card", email: "pat@example.com", confirm: false, cardSessionId: "cs_pat" }));
    check("an invitation that names nobody is still settled by the payer's email", unnamed.matched === true && invite("i-open-card").status === "paid", unnamed);
  }

  console.log("\n5. One set of instructions: a second press sends nothing more");
  {
    setSignedIn(null);
    tables();
    const pat = signup("pat@example.com", [{ name: "Pat Lee" }], "Pat Lee");
    const first = await sentIt(pat);
    check("the first press sends the instructions and the coach's notice, once each", first.status === 200 && count(isInstructions) === 1 && count(isCoachNotice) === 1, mail.sent.map((m) => m.subject));
    const second = await sentIt(pat);
    check("a second press sends no second instructions email and no second coach notice", second.status === 200 && count(isInstructions) === 1 && count(isCoachNotice) === 1, mail.sent.map((m) => m.subject));
    const details = (a: Record<string, unknown>) => JSON.stringify([a.ok, a.alreadyPaid, a.amountCents, a.creditCents, a.paidPlayers, a.dueCents, a.dueCreditCents, a.recipientEmail, a.memo]);
    check("…and answers with the same details", details(second.json) === details(first.json) && second.json.amountCents === PRICE && second.json.recipientEmail === "pay@example.com" && Boolean(second.json.memo), { first, second });
    check("…on the same row and the same held seat", invitesIn("et").length === 1 && liveHolds("pat@example.com").length === 1 && liveHolds("pat@example.com")[0].invite_id === invitesIn("et")[0].id, { invites: invitesIn("et").length, holds: liveHolds("pat@example.com") });
    const third = await sentIt(pat);
    check("a third press too", third.status === 200 && count(isInstructions) === 1 && count(isCoachNotice) === 1 && details(third.json) === details(first.json));

    // A sibling added on a later press is new: told once, and Pat not again.
    const withQuinn = await sentIt(signup("pat@example.com", [{ name: "Pat Lee" }, { name: "Quinn Lee" }], "Pat Lee"));
    check("a child added on a later press gets their instructions; the first child gets no second set", withQuinn.status === 200 && count(isInstructions) === 2 && count(isCoachNotice) === 2 && Boolean(mail.sent.filter(isCoachNotice)[1]?.text.includes("Quinn Lee")) && invitesIn("et").length === 2, mail.sent.map((m) => m.subject));

    // Once the hold has run out the spot is no longer held: a press then is
    // a new record, and is told.
    for (const hold of rowsOf("seat_holds")) hold.expires_at = new Date(Date.now() - 60 * 1000).toISOString();
    const later = await sentIt(pat);
    check("after the hold has run out, a press is told again", later.status === 200 && count(isInstructions) === 3, mail.sent.map((m) => m.subject));
  }

  {
    // Signed in, with the $20: the second press reads the same reserved $20.
    setSignedIn(HOLDER);
    tables({ participants: [ava], assessment_bookings: [avaCredit], cohort_invites: [avaInvite()] });
    const first = await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    const second = await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    check("with a $20 taken off: one set of instructions, the same amount both times", first.json.amountCents === PRICE - CREDIT && second.status === 200 && second.json.amountCents === PRICE - CREDIT && count(isInstructions) === 1 && count(isCoachNotice) === 1 && liveHolds(HOLDER.email)[0]?.credit_booking_id === avaCredit.id, { first, second });
  }

  {
    // A family whose account is activated (fix round 1): the first press
    // also sends "spot is on your account". A second press while the hold
    // lasts sends nothing at all, counted over every email there is.
    setSignedIn(HOLDER);
    tables({ participants: [ava] });
    setAuthUsers([{ id: HOLDER.id, email: HOLDER.email, email_confirmed_at: "2026-10-01T00:00:00.000Z", last_sign_in_at: "2026-11-20T00:00:00.000Z", user_metadata: {} }]);
    const subjects = () => mail.sent.map((m) => m.subject);
    const details = (a: Record<string, unknown>) => JSON.stringify([a.ok, a.alreadyPaid, a.amountCents, a.creditCents, a.paidPlayers, a.dueCents, a.dueCreditCents, a.recipientEmail, a.memo]);
    const first = await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    check("an activated family, first press: the instructions, the coach's notice and the account email, once each", first.status === 200 && count(isInstructions) === 1 && count(isCoachNotice) === 1 && count(isAccountNotice) === 1, subjects());
    const afterFirst = mail.sent.length;
    const second = await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    check("a second press sends no email of any kind, the account email included", second.status === 200 && mail.sent.length === afterFirst && count(isAccountNotice) === 1, subjects().slice(afterFirst));
    check("…and answers with the same details", details(second.json) === details(first.json) && second.json.amountCents === PRICE, { first, second });
    const third = await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    check("a third press too: still no email of any kind", third.status === 200 && mail.sent.length === afterFirst, subjects().slice(afterFirst));

    // A sibling added on a later press has not been told: every email goes
    // for them, the account email too, and Ava gets no second instructions.
    const withBen = await sentIt(signup(HOLDER.email, [AVA_PICKED, BEN]));
    check("a press that adds a player still sends the account email, with that player's instructions and coach notice", withBen.status === 200 && count(isAccountNotice) === 2 && count(isInstructions) === 2 && count(isCoachNotice) === 2 && Boolean(mail.sent.filter(isCoachNotice)[1]?.text.includes("Ben Reyes")), subjects().slice(afterFirst));
    const afterBen = mail.sent.length;
    const both = await sentIt(signup(HOLDER.email, [AVA_PICKED, BEN]));
    check("…and pressing again for both sends no email of any kind", both.status === 200 && mail.sent.length === afterBen, subjects().slice(afterBen));

    // Once the hold has run out, a press is a new record: told again. (It
    // is hours later, so the count of recent tries has run out too.)
    rowsOf("submission_limits").length = 0;
    for (const hold of rowsOf("seat_holds")) hold.expires_at = new Date(Date.now() - 60 * 1000).toISOString();
    const later = await sentIt(signup(HOLDER.email, [AVA_PICKED]));
    check("after the hold has run out, the account email goes again with the instructions", later.status === 200 && count(isAccountNotice) === 3 && count(isInstructions) === 3, { later, sent: subjects().slice(afterBen) });
    setAuthUsers([]);
  }

  {
    // Before the seat holds exist (migration 0014 not run) there is no hold
    // to tell a second press by: it is told again, as before.
    setSignedIn(null);
    tables();
    setMigrated(false);
    const pat = signup("pat@example.com", [{ name: "Pat Lee" }], "Pat Lee");
    await sentIt(pat);
    const again = await sentIt(pat);
    check("with no seat holds yet, the route goes on as it did", again.status === 200 && count(isInstructions) === 2);
    setMigrated(true);
  }

  setSignedIn(null);
  if (failed > 0) {
    console.error(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll one-row-per-player checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
