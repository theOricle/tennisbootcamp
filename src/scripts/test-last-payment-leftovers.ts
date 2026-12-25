// Run from project root: npx tsx src/scripts/test-last-payment-leftovers.ts
//
// Pins backlog #110, join and pay part 4: the last leftovers before real
// cards. One section per point, numbered as the points are.
//
// The real functions run against a database held in memory (./stub-seat-db):
// no network, no Supabase, no Stripe, no inbox. Exits non-zero on any failure.

import "./stub-server-only";
import { rowsOf, setFlagsMigrated, setMigrated, setReadFailure, setRpcFailure, setTables, setWriteFailure } from "./stub-seat-db";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { npmTestRuns } from "./run-tests.mjs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { adminMarkInvitePaid, adminRecordInviteCredit, adminReleaseHold, cohortMembers, maybeConfirmCohort, paidSeatsByCohort, paidSeatsIn, recordEtransferIntent, reopenDraftForPayment } from "../lib/cohortActions";
import { enrollmentStatuses, participantNamesOf, setEnrollmentStatusByIds } from "../lib/supabase/enrollmentActions";
import { buildPaidOntoClosedCohortAdminEmail } from "../lib/paymentNoticeBodies";
import { paidSeatCount, paidSeatList } from "../lib/paidSeats";
import { OPENING_ERRORS, REOPEN_ERRORS, runOpeningMove } from "../lib/cohortOpening";
import { paidSeatRows } from "../lib/seatCount";
import { holdSeatsForPayment, seatKeys } from "../lib/seatHolds";
import { giveBackSeatHolds, linkSeatHold, markSeatHoldsPaid, readOwnLiveHolds, releaseSeatHolds, seatHoldStore, untiedPlayerHoldKeys } from "../lib/seatHoldsDb";
import { settleEnrollmentPayment, type SettlementDeps, type SettlementInput } from "../lib/paymentSettlement";
import { closedSinceHold, paymentRowsToMove, RECORDS_UNAVAILABLE_ERROR } from "../lib/enrollGate";
import { getCohortById, readCohortOrThrow } from "../lib/cohortsDb";
import { creditsForSeats } from "../lib/assessmentCredit";
import { listOpenPaymentFlags } from "../lib/paymentFlagsDb";
import {
  CREDIT_HELD_BY_PAYMENT_LINE,
  CREDIT_NOTHING_LEFT_LINE,
  RECORD_CREDIT_BUTTON,
} from "../lib/paymentFlags";
import { InviteItem, type InviteRow as AdminInviteRow } from "../app/admin/cohorts/[id]/AdminCohortDetailClient";
import { FULL_LINE_SIGNED_IN, FULL_LINE_SIGNED_OUT, FullGate, secondaryButton } from "../app/enroll/[cohortId]/FullGate";
import { buttonClass } from "../components/ui/Button";
import { JOIN_CTA_HREF, JOIN_CTA_LABEL, QUIZ_CTA_LABEL, QUIZ_SIDE_LEAD } from "../lib/mainAction";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) failed++;
}

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
const words = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
/** No dash used as punctuation (the voice brief): a hyphen inside a word is fine. */
const noDash = (line: string) => !/[—–]| - /.test(line);

/** Run with the console quiet: the functions under test log stub emails and skipped page refreshes. */
async function quiet<T>(run: () => Promise<T>): Promise<T> {
  const saved = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = () => {};
  try {
    return await run();
  } finally {
    Object.assign(console, saved);
  }
}

const inMinutes = (n: number) => new Date(Date.now() + n * 60 * 1000);
const PRICE = 21000;

/** A cohort row as Supabase stores it. */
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
    capacity_max: 6,
    visibility: "public",
    status: "inviting",
    invite_hold_hours: 48,
    makeup_max_weeks: 2,
    credit_followup: false,
    payment_mode: "card",
    created_at: "2026-11-01T00:00:00.000Z",
    ...over,
  };
}

async function main() {
  console.log("1. \"Record the $20\" keeps its line while an open payment has that $20 reserved");
  {
    const BOOKING = "88888888-8888-4888-8888-888888888888";
    const HOLD = "00000000-0000-4000-8000-0000000000c1";
    const fixture = () => ({
      cohorts: [cohortRow("et", { payment_mode: "etransfer" }), cohortRow("card2")],
      cohort_invites: [{ id: "i-ana", cohort_id: "et", email: "parent@example.com", status: "invited", token: "t-ana", expires_at: inMinutes(600).toISOString(), invited_at: "2026-11-20T10:00:00.000Z", payment_method: "etransfer", payment_note: null, paid_at: null, participant_id: "pA", user_id: "u1", player_name: null }],
      participants: [{ id: "pA", account_id: "u1", full_name: "Ana Reyes", relationship: "child" }],
      enrollments: [{ id: "e-ana", cohort_id: "et", contact_email: "parent@example.com", participant_name: "Ana Reyes", status: "pending" }],
      assessment_bookings: [{ id: BOOKING, user_id: "u1", participant_id: "pA", email: "parent@example.com", name: "Parent", status: "completed", paid: true, credit_status: "unused", created_at: "2026-11-10T00:00:00.000Z" }],
      cohort_sessions: [], seat_holds: [] as Record<string, unknown>[], payment_flags: [],
    });
    const booking = () => rowsOf("assessment_bookings")[0];
    const failCreditWrite = () =>
      setWriteFailure((table, op) => (table === "assessment_bookings" && op === "update" ? { code: "57014", message: "timeout" } : null));
    /** The seat is marked paid with the $20 off, and the write that records the $20 fails. */
    const markWithFailedCredit = async () => {
      setMigrated(true);
      setFlagsMigrated(true);
      setTables(fixture());
      failCreditWrite();
      await quiet(() => adminMarkInvitePaid("et", "i-ana", null));
      setWriteFailure(null);
    };
    /** The same family opens a card checkout in another group: its hold reserves the same $20. */
    const openCheckout = (minutes: number) =>
      rowsOf("seat_holds").push({ id: HOLD, cohort_id: "card2", email: "parent@example.com", seat_key: "p:pA", kind: "card", status: "held", expires_at: inMinutes(minutes).toISOString(), paid_at: null, credit_booking_id: BOOKING, invite_id: null });

    await markWithFailedCredit();
    check("the unrecorded $20 has its line on the page", (await listOpenPaymentFlags("et")).length === 1 && booking().credit_status === "unused");
    openCheckout(20);
    const held = await quiet(() => adminRecordInviteCredit("et", "i-ana"));
    check("while the checkout is open nothing is recorded, and the answer says an open payment holds the $20", held.ok && held.recorded === false && held.heldByPayment === true && held.nothingLeft === undefined, held);
    check("…the line stays (it left, with \"It was already used\")", (await listOpenPaymentFlags("et")).length === 1, rowsOf("payment_flags"));
    check("…and the $20 still reads unused, which is why", booking().credit_status === "unused");

    // The checkout is abandoned: its hold runs out. The $20 reads unused
    // again and could come off a price, and the line is still there to say so.
    rowsOf("seat_holds")[0].expires_at = inMinutes(-1).toISOString();
    const [spendable] = await creditsForSeats({ accountId: "u1", seats: ["pA"] });
    check("the checkout abandoned, the $20 could come off a price again", spendable?.bookingId === BOOKING);
    check("…and its line is still on the page to warn the coach", (await listOpenPaymentFlags("et")).length === 1);
    const recorded = await quiet(() => adminRecordInviteCredit("et", "i-ana"));
    check("the next press records it, and only then does the line leave", recorded.recorded === true && recorded.heldByPayment === undefined && booking().credit_status === "applied" && (await listOpenPaymentFlags("et")).length === 0, recorded);
    const [after] = await creditsForSeats({ accountId: "u1", seats: ["pA"] });
    check("the $20 cannot come off a second price", after === null);

    // The other way out: the open payment is paid and uses the $20.
    await markWithFailedCredit();
    openCheckout(20);
    await quiet(() => adminRecordInviteCredit("et", "i-ana"));
    booking().credit_status = "applied";
    rowsOf("seat_holds")[0].status = "paid";
    const used = await quiet(() => adminRecordInviteCredit("et", "i-ana"));
    check("once that payment has used the $20 the line clears, and says it was used", used.recorded === true && used.nothingLeft === true && (await listOpenPaymentFlags("et")).length === 0, used);

    // An e-transfer on its way reserves a $20 the same way.
    await markWithFailedCredit();
    rowsOf("seat_holds").push({ id: HOLD, cohort_id: "card2", email: "parent@example.com", seat_key: "p:pA", kind: "etransfer", status: "held", expires_at: inMinutes(48 * 60).toISOString(), paid_at: null, credit_booking_id: BOOKING, invite_id: "i-other" });
    const byTransfer = await quiet(() => adminRecordInviteCredit("et", "i-ana"));
    check("an e-transfer on its way holds the $20 the same way: the line stays", byTransfer.heldByPayment === true && (await listOpenPaymentFlags("et")).length === 1, byTransfer);

    // The booking cannot be read at all: nothing is cleared on a guess.
    await markWithFailedCredit();
    openCheckout(20);
    const { setReadFailure } = await import("./stub-seat-db");
    setReadFailure((table) => (table === "assessment_bookings" ? { code: "57014", message: "timeout" } : null));
    const unread = await quiet(() => adminRecordInviteCredit("et", "i-ana"));
    setReadFailure(null);
    check("a $20 that cannot be read keeps its line too", unread.recorded === false && unread.nothingLeft === undefined && (await listOpenPaymentFlags("et")).length === 1, unread);

    // What the coach reads.
    check("the line says what is true and what to do", CREDIT_HELD_BY_PAYMENT_LINE === `An open payment is holding this $20, so nothing was recorded. Choose ${RECORD_CREDIT_BUTTON} again once that payment finishes or its hold runs out.`);
    check("…with no dash, no exclamation mark and no claim that it was used", noDash(CREDIT_HELD_BY_PAYMENT_LINE) && !/!/.test(CREDIT_HELD_BY_PAYMENT_LINE) && !CREDIT_HELD_BY_PAYMENT_LINE.includes("already used") && CREDIT_NOTHING_LEFT_LINE.includes("already used"));
    const row = { ...(rowsOf("cohort_invites")[0] as unknown as AdminInviteRow), amountDueCents: null };
    const drawn = renderToStaticMarkup(createElement(InviteItem, { cohortId: "et", invite: row, onChanged: () => {}, initialCredit: "held" }));
    check("the invite's row shows it in the page's yellow, with the button still there", words(drawn).includes(CREDIT_HELD_BY_PAYMENT_LINE) && drawn.includes("border-yellow-400/30 bg-yellow-400/10") && drawn.includes(`>${RECORD_CREDIT_BUTTON}<`));
    check("the API hands the page the answer, and the line under \"Needs a look\" reads it", read("src/app/api/admin/cohorts/[id]/route.ts").includes("heldByPayment: result.heldByPayment === true") && /data\?\.heldByPayment === true\) \{\s*setNote\(CREDIT_HELD_BY_PAYMENT_LINE\);/.test(read("src/components/admin/PaymentFlags.tsx")));
  }

  console.log("\n2. The coach's release finds an email-only invite's untied hold, keyed by name or by player id");
  {
    const EMAIL = "parent@example.com";
    const fixture = (capacity = 1) => ({
      cohorts: [cohortRow("last", { payment_mode: "etransfer", capacity_max: capacity, capacity_min: 1 })],
      // The coach invited an email alone: the invitation names no player of the account.
      cohort_invites: [{ id: "i-maya", cohort_id: "last", email: EMAIL, status: "invited", token: "t-maya", expires_at: inMinutes(48 * 60).toISOString(), invited_at: "2026-11-20T10:00:00.000Z", payment_method: null, payment_note: null, paid_at: null, participant_id: null, user_id: null, player_name: null }],
      participants: [
        { id: "pM", account_id: "u1", full_name: "Maya Chen", relationship: "child" },
        { id: "pS", account_id: "u1", full_name: "Sam Chen", relationship: "child" },
      ],
      enrollments: [], assessment_bookings: [], cohort_sessions: [], seat_holds: [], payment_flags: [],
    });
    const take = (player: { participantId?: string; name?: string }, capacity = 1, email = EMAIL) =>
      holdSeatsForPayment(seatHoldStore, { cohortId: "last", email, kind: "etransfer", seatKeys: seatKeys([player]), capacityMax: capacity, paidSeats: 0, expiresAt: inMinutes(48 * 60), inviteIds: ["i-maya"] });
    const failTie = () => setWriteFailure((table, op) => (table === "seat_holds" && op === "update" ? { code: "57014", message: "timeout" } : null));
    const heldKeys = () => rowsOf("seat_holds").filter((h) => h.status === "held").map((h) => `${h.email}:${h.seat_key}`).sort();

    // The family signs in and chooses "I've sent the e-transfer" for their
    // own player: the hold is keyed by the player's id. The claim's own tie
    // to the invitation is undone here to stand for the case the release is
    // for: a hold that was never tied.
    setMigrated(true);
    setTables(fixture());
    const hold = await take({ participantId: "pM", name: "Maya Chen" });
    const sent = await quiet(() => recordEtransferIntent({ cohortId: "last", contactEmail: EMAIL, participantName: "Maya Chen", participantId: "pM", inviteToken: "t-maya", accountId: "u1" }));
    rowsOf("seat_holds")[0].invite_id = null;
    failTie();
    if (hold.status === "held" && sent.ok) await quiet(() => linkSeatHold(hold.seats[0].id, { inviteId: sent.inviteId, expiresAt: sent.inviteExpiresAt }));
    setWriteFailure(null);
    const invite = rowsOf("cohort_invites")[0];
    check("the transfer landed on the email-only invitation, which names the player by name only", sent.ok && sent.inviteId === "i-maya" && invite.participant_id == null && invite.player_name === "Maya Chen" && invite.payment_method === "etransfer", invite);
    check("the hold is keyed by the player's id, with no invite on it", JSON.stringify(heldKeys()) === JSON.stringify([`${EMAIL}:p:pM`]) && rowsOf("seat_holds")[0].invite_id == null, rowsOf("seat_holds"));
    const released = await quiet(() => adminReleaseHold("last", "i-maya"));
    check("the coach's release frees it (looked up by name alone, it went on holding the last spot)", released.ok && heldKeys().length === 0 && rowsOf("seat_holds")[0].status === "released", rowsOf("seat_holds"));
    const next = await holdSeatsForPayment(seatHoldStore, { cohortId: "last", email: "second@example.com", kind: "etransfer", seatKeys: seatKeys([{ name: "Leo Park" }]), capacityMax: 1, paidSeats: 0, expiresAt: inMinutes(48 * 60) });
    check("…so the next family gets the spot", next.status === "held", next);

    // Signed out, the same family's hold is keyed by the typed name: still found.
    setTables(fixture());
    const typed = await take({ name: "Maya Chen" });
    const sentTyped = await quiet(() => recordEtransferIntent({ cohortId: "last", contactEmail: EMAIL, participantName: "Maya Chen", inviteToken: "t-maya", accountId: null }));
    rowsOf("seat_holds")[0].invite_id = null;
    check("signed out, the hold is keyed by the typed name", typed.status === "held" && sentTyped.ok && JSON.stringify(heldKeys()) === JSON.stringify([`${EMAIL}:n:maya chen`]));
    await quiet(() => adminReleaseHold("last", "i-maya"));
    check("…and the release still frees it", heldKeys().length === 0);

    // Nobody else's hold goes with it: a sibling's (by id), another
    // family's player of the same name, and a player with a live e-transfer
    // invitation of their own.
    setTables({ ...fixture(4), participants: [...fixture().participants, { id: "pX", account_id: "u2", full_name: "Maya Chen", relationship: "child" }, { id: "pM2", account_id: "u1", full_name: "maya  chen", relationship: "child" }] });
    rowsOf("cohort_invites").push({ id: "i-maya2", cohort_id: "last", email: EMAIL, status: "invited", token: "t-maya2", expires_at: inMinutes(48 * 60).toISOString(), invited_at: "2026-11-20T11:00:00.000Z", payment_method: "etransfer", payment_note: null, paid_at: null, participant_id: "pM2", user_id: "u1", player_name: null });
    const untied = (email: string, key: string) =>
      rowsOf("seat_holds").push({ id: `00000000-0000-4000-8000-0000000000${rowsOf("seat_holds").length + 10}`, cohort_id: "last", email, seat_key: key, kind: "etransfer", status: "held", expires_at: inMinutes(48 * 60).toISOString(), paid_at: null, credit_booking_id: null, invite_id: null });
    untied(EMAIL, "p:pM");
    untied(EMAIL, "p:pS");
    untied(EMAIL, "p:pM2");
    untied("other@example.com", "p:pX");
    rowsOf("cohort_invites")[0].payment_method = "etransfer";
    rowsOf("cohort_invites")[0].player_name = "Maya Chen";
    check("the look-up names this seat's player only", JSON.stringify(await untiedPlayerHoldKeys({ cohortId: "last", email: EMAIL, playerName: "Maya Chen" })) === JSON.stringify(["p:pM"]));
    await quiet(() => adminReleaseHold("last", "i-maya"));
    check("a sibling's hold, another family's, and a player's with their own invitation all stay", JSON.stringify(heldKeys()) === JSON.stringify(["other@example.com:p:pX", `${EMAIL}:p:pM2`, `${EMAIL}:p:pS`]), heldKeys());

    check("a seat that names nobody looks nothing up by player", (await untiedPlayerHoldKeys({ cohortId: "last", email: EMAIL, playerName: " " })).length === 0);
    setMigrated(false);
    check("before migration 0014 there is no hold to find and nothing errors", (await untiedPlayerHoldKeys({ cohortId: "last", email: EMAIL, playerName: "Maya Chen" })).length === 0);
    setMigrated(true);
  }

  console.log("\n3. A test payment that stops early gives its hold back");
  {
    const HOLD = "00000000-0000-4000-8000-0000000000d1";
    /**
     * A payment whose checkout saved no database rows, against a Sheet
     * snapshot and the real row rule, with its hold in the database and the
     * holds settled as the webhook settles them.
     */
    function payment(outcome: "paid" | "test", sheetStatus: string, enrollmentStatuses: string[] = []) {
      setMigrated(true);
      setTables({
        cohorts: [cohortRow("c1")], cohort_invites: [], participants: [], enrollments: [], assessment_bookings: [], cohort_sessions: [], payment_flags: [],
        seat_holds: [{ id: HOLD, cohort_id: "c1", email: "parent@example.com", seat_key: "n:leo reyes", kind: "card", status: "held", expires_at: inMinutes(35).toISOString(), paid_at: null, credit_booking_id: null, invite_id: null }],
      });
      const snapshot = { header: ["cohort_id", "contact_email", "status"], rows: [["c1", "parent@example.com", sheetStatus]] };
      const w = { credits: 0, invites: 0, confirmations: 0, emails: 0 };
      const deps: SettlementDeps = {
        readEnrollmentStatuses: async () => enrollmentStatuses,
        flipSheetRows: async (params) => {
          const plan = paymentRowsToMove(snapshot, { ...params, ...(params.guardReversed ? { reversedUnless: params.to } : {}) });
          if (plan.reversed) return { moved: [], own: plan.own, unresolved: plan.unresolved, reversed: true };
          for (const n of plan.rows) snapshot.rows[n - 2][2] = params.to;
          return { moved: plan.rows, own: plan.own, unresolved: plan.unresolved };
        },
        // As src/app/api/webhooks/stripe/route.ts wires it.
        settleHolds: (ids, paid) => (paid ? markSeatHoldsPaid(ids) : releaseSeatHolds(ids)),
        applyCredit: async () => void (w.credits += 1),
        recordSheetCredit: async () => {},
        requiresInvite: async () => false,
        settleInvite: async () => {
          w.invites += 1;
          return { matched: true };
        },
        flagDuplicate: async () => {},
        moveEnrollments: async () => [],
        emailUnmatched: async () => {},
        notifyAccount: async () => void (w.emails += 1),
        confirmCohort: async () => void (w.confirmations += 1),
        log: () => {},
        warn: () => {},
      };
      const input: SettlementInput = { sessionId: "cs_1", outcome, cohortId: "c1", contactEmail: "parent@example.com", sheetRows: [2], enrollmentIds: enrollmentStatuses.map((_, i) => `e${i}`), creditBookingIds: [], perCreditCents: 0, participantIds: [], holdIds: [HOLD] };
      return { w, snapshot, deliver: () => quiet(() => settleEnrollmentPayment(deps, input)) };
    }
    const hold = () => String(rowsOf("seat_holds")[0].status);

    for (const status of ["pending_etransfer", "paid"]) {
      const p = payment("test", status);
      const result = await p.deliver();
      check(`a test payment landing on a ${status} Sheet row settles nothing`, result.stage === "reversed" && p.snapshot.rows[0][2] === status && p.w.credits + p.w.invites + p.w.confirmations + p.w.emails === 0, { result, w: p.w });
      check("…and its hold is released before it returns (it lingered until it ran out)", hold() === "released", rowsOf("seat_holds"));
      const again = await p.deliver();
      check("…delivered again, nothing changes", again.stage === "reversed" && hold() === "released");
    }
    {
      const p = payment("test", "pending_etransfer", ["pending_etransfer"]);
      const result = await p.deliver();
      check("the same with database rows a test payment never moves: its hold is released", result.stage === "reversed" && hold() === "released", rowsOf("seat_holds"));
    }
    {
      const p = payment("test", "pending");
      await p.deliver();
      check("an ordinary test payment still releases its hold, as before", p.snapshot.rows[0][2] === "test_paid" && hold() === "released");
    }
    for (const reversal of ["refunded", "disputed"]) {
      const p = payment("paid", reversal);
      const result = await p.deliver();
      check(`a live payment whose rows were ${reversal} first is left exactly as it was: nothing settled, its hold untouched`, result.stage === "reversed" && hold() === "held" && p.w.credits + p.w.invites + p.w.confirmations + p.w.emails === 0, rowsOf("seat_holds"));
    }
    {
      const p = payment("paid", "pending");
      await p.deliver();
      check("a live payment's hold still becomes a paid seat", p.snapshot.rows[0][2] === "paid" && hold() === "paid");
    }
  }

  console.log("\n5. Two children with one name, each paid by card with no invitation, are two spots");
  {
    const EMAIL = "parent@example.com";
    const paidRow = (name: string | null, over: Record<string, unknown> = {}) => ({ contact_email: EMAIL, participant_name: name, status: "paid", ...over });
    const twins = [paidRow("Alex Kim"), paidRow(" alex  kim ")];
    check("two paid rows in one name, no invitation: two spots (they counted as one)", paidSeatCount([], twins) === 2, paidSeatCount([], twins));
    check("…each listed once, in the name the family typed", paidSeatList([], twins).map((s) => `${s.email}:${s.participantName}`).join() === `${EMAIL}:Alex Kim,${EMAIL}:Alex Kim`, paidSeatList([], twins));
    check("a sibling beside them is a third, never counted twice", paidSeatCount([], [...twins, paidRow("Mia Kim")]) === 3);
    check("three children with one name are three", paidSeatCount([], [...twins, paidRow("Alex Kim")]) === 3);
    check("another family's child of the same name is their own spot", paidSeatCount([], [...twins, paidRow("Alex Kim", { contact_email: "other@example.com" })]) === 3);
    check("a test payment, a pending row and a refunded row in that name are no spot", paidSeatCount([], [...twins, paidRow("Alex Kim", { status: "test_paid" }), paidRow("Alex Kim", { status: "pending" }), paidRow("Alex Kim", { status: "refunded" })]) === 2);
    check("two rows with no name typed are two spots as well", paidSeatCount([], [paidRow(null), paidRow("  ")]) === 2);

    // What an invitation accounts for is unchanged.
    const invite = (playerName: string | null, over: Record<string, unknown> = {}) => ({ email: EMAIL, status: "paid", playerName, ...over });
    check("one invited child whose sign-up was saved twice is still one spot", paidSeatCount([invite("Alex Kim")], twins) === 1);
    check("two invited children with one name and a row each are still two", paidSeatCount([invite("Alex Kim"), invite("Alex Kim")], twins) === 2);
    check("an invitation that names nobody is one of the twins' rows, not a third spot", paidSeatCount([invite(null)], twins) === 2);
    check("…two of them are the two rows", paidSeatCount([invite(null), invite(null)], twins) === 2);
    check("…and a third is a spot of its own", paidSeatCount([invite(null), invite(null), invite(null)], twins) === 3);
    check("a nameless e-transfer mark that moved no row is a spot beside the twins", paidSeatCount([invite(null, { ownSeat: true })], twins) === 3);
    check("an invited sibling and the twins: three", paidSeatCount([invite("Mia Kim")], [...twins, paidRow("Mia Kim")]) === 3);

    // Everywhere the count and the minimum read, on the database's own rows.
    const enrollment = (id: string, name: string, status = "paid", cohort = "tw") => ({ id, cohort_id: cohort, contact_email: EMAIL, participant_name: name, status, created_at: "2026-11-20T10:00:00.000Z" });
    const seed = (status: string, min: number) =>
      setTables({
        cohorts: [cohortRow("tw", { capacity_min: min, capacity_max: 2, status })],
        cohort_invites: [],
        participants: [],
        enrollments: [enrollment("e-1", "Alex Kim"), enrollment("e-2", "Alex Kim"), enrollment("e-x", "Alex Kim", "paid", "other")],
        cohort_sessions: [],
        seat_holds: [],
        assessment_bookings: [],
        payment_flags: [],
      });
    setMigrated(true);
    seed("inviting", 2);
    check("the coach's \"x/y paid to run\" reads 2", (await paidSeatsIn("tw")) === 2 && (await paidSeatsByCohort(["tw", "other"])).get("tw") === 2, await paidSeatsIn("tw"));
    check("…and the group's members are two players", (await cohortMembers("tw")).length === 2);
    check("no row moved and none was counted for another group", rowsOf("enrollments").map((r) => `${r.id}:${r.cohort_id}:${r.status}`).join() === "e-1:tw:paid,e-2:tw:paid,e-x:other:paid" && (await paidSeatsIn("other")) === 1);
    await quiet(() => maybeConfirmCohort("tw"));
    check("a group whose minimum is two confirms on the twins (it stayed open, one short)", rowsOf("cohorts")[0].status === "confirmed", rowsOf("cohorts")[0].status);
    seed("inviting", 3);
    await quiet(() => maybeConfirmCohort("tw"));
    check("…and one whose minimum is three does not", rowsOf("cohorts")[0].status === "inviting");

    // The seat claim: a group of two with the twins paid has no spot left.
    seed("inviting", 2);
    const third = await holdSeatsForPayment(seatHoldStore, { cohortId: "tw", email: "next@example.com", kind: "card", seatKeys: seatKeys([{ name: "Noa Reed" }]), capacityMax: 2, paidSeats: 0, expiresAt: inMinutes(35) });
    check("the claim refuses a third player in a group of two (it held a third spot)", third.status === "taken" && rowsOf("seat_holds").length === 0, third);
    // The twins signed up together: one payment, two keys, two holds.
    setTables({ cohorts: [cohortRow("tw", { capacity_max: 2 })], cohort_invites: [], participants: [], enrollments: [], seat_holds: [], assessment_bookings: [], payment_flags: [] });
    const both = await holdSeatsForPayment(seatHoldStore, { cohortId: "tw", email: EMAIL, kind: "card", seatKeys: seatKeys([{ name: "Alex Kim" }, { name: "alex kim" }]), capacityMax: 2, paidSeats: 0, expiresAt: inMinutes(35) });
    check("on one payment the twins hold two spots", both.status === "held" && both.seats.length === 2 && rowsOf("seat_holds").filter((h) => h.status === "held").length === 2, both);

    // The Sheet's count (src/lib/seatCount.ts) already took every paid row.
    const sheet = { header: ["cohort_id", "contact_email", "participant_name", "status"], rows: [["tw", EMAIL, "Alex Kim", "paid"], ["tw", EMAIL, "Alex Kim", "paid"], ["tw", EMAIL, "Alex Kim", "pending"], ["other", EMAIL, "Alex Kim", "paid"]] };
    check("the Sheet's seat count reads the twins as two", paidSeatRows(sheet, "tw") === 2);

    // The database function, for when it counts on its own: migration 0016.
    const fn = (file: string) => {
      const sql = read(`supabase/migrations/${file}`);
      const from = sql.indexOf("create or replace function public.claim_seat_holds(");
      return sql.slice(from, sql.indexOf("-- verify:", from)).trim();
    };
    const was = fn("0014_seat_holds.sql");
    const now = fn("0016_paid_rows_each_a_seat.sql");
    const DISTINCT = "select distinct lower(trim(en.contact_email)) as e,";
    check("migration 0016 is 0014's claim function less one word: the distinct over its paid rows", was.split(DISTINCT).length === 2 && now === was.replace(DISTINCT, "select lower(trim(en.contact_email)) as e,") && now !== was);
    const file = read("supabase/migrations/0016_paid_rows_each_a_seat.sql");
    const outside = file.replace(now, "");
    check("…it replaces that function and nothing else: no table, column, index, row or policy", !/\b(create table|alter table|create (unique )?index|drop |insert into|update public|delete from|create policy)\b/i.test(outside.replace(/^--.*$/gm, "")) && /^create or replace function/.test(now));
    check("…with a verify block that reads one row", /-- verify:\n(--.*\n)+select\b/.test(file) && /counts_each_paid_row/.test(file));
    check("…and the server alone may call it, as before", /revoke execute on function public\.claim_seat_holds\([^)]*\)\s+from public, anon, authenticated;/.test(now) && /to service_role;/.test(now));
  }

  console.log("\n7. The full panel: a line that says what to do next, and the design system's outline button");
  {
    const html = (signedIn: boolean) => renderToStaticMarkup(createElement(FullGate, { eyebrow: "Beginner Adult Bootcamp", signedIn }));
    const out = words(html(false));
    const HEADING = "This group is full";
    check("signed out, the heading still says the group is full", out.includes(HEADING));
    check("the line under it reads as written", FULL_LINE_SIGNED_OUT === "Other groups may have room. Pick one that fits your age and level." && out.includes(FULL_LINE_SIGNED_OUT));
    check("…and no longer says the heading over again (it read \"Every spot in this group is taken.\")", !/every spot|is taken|\bfull\b/i.test(FULL_LINE_SIGNED_OUT) && out.split(/this group is full/i).length === 2 && !/every spot in this group is taken/i.test(out), out);
    check("…it says what the visitor can do next, in the first joining step's words", /^Other groups may have room\. Pick one that fits your age and level\.$/.test(FULL_LINE_SIGNED_OUT) && /Pick (a group|one)/.test(FULL_LINE_SIGNED_OUT));
    check("…and the button under it is the one that does it: the main button, to the groups", html(false).includes(`href="${JOIN_CTA_HREF}"`) && out.indexOf(FULL_LINE_SIGNED_OUT) < out.indexOf(JOIN_CTA_LABEL) && out.indexOf(JOIN_CTA_LABEL) < out.indexOf(`${QUIZ_SIDE_LEAD} ${QUIZ_CTA_LABEL}`));
    check("…it promises nothing: no email, no placement, no invented scarcity, no dash, no exclamation mark", !/email|place you|coaches|hurry|last chance|limited|!/i.test(FULL_LINE_SIGNED_OUT) && noDash(FULL_LINE_SIGNED_OUT));
    check("signed in, the coaches' line is as it was", words(html(true)).includes(FULL_LINE_SIGNED_IN) && FULL_LINE_SIGNED_IN === "Our coaches will place you in the next group that fits your level and schedule. You'll hear by email.");

    // "Browse Programs", signed in: the outline secondary, not the grey pill.
    const browse = /<a[^>]*class="([^"]*)"[^>]*href="\/programs"[^>]*>Browse Programs<\/a>|<a[^>]*href="\/programs"[^>]*class="([^"]*)"[^>]*>Browse Programs<\/a>/.exec(html(true));
    const browseClass = browse?.[1] ?? browse?.[2] ?? "";
    const OUTLINE = buttonClass("secondary");
    check("signed in, \"Browse Programs\" wears the design system's outline secondary", browseClass === OUTLINE && secondaryButton === OUTLINE, browseClass);
    check("…an outline: a border and no fill (it was a filled grey pill)", /\bborder border-white\/25\b/.test(browseClass) && !/\bbg-/.test(browseClass) && /min-h-\[44px\]/.test(browseClass) && /focus-visible:ring-2/.test(browseClass), browseClass);
    check("…beside the lime \"Open your dashboard\", the panel's one filled button", /<a[^>]*href="\/dashboard"[^>]*>Open your dashboard<\/a>/.test(html(true)) && (html(true).match(/bg-\[#B4E655\]/g) ?? []).length === 1);

    // Every other use of that grey pill on the sign-up pages.
    const GREY_PILL = /rounded-full bg-white\/10 px-\d[^"`]*hover:bg-white\/15/;
    const pages = ["src/app/enroll/[cohortId]/FullGate.tsx", "src/app/enroll/[cohortId]/page.tsx", "src/app/enroll/[cohortId]/confirmed/page.tsx", "src/app/enroll/[cohortId]/EnrollWizard.tsx"];
    check("no sign-up page draws the filled grey pill any more", pages.every((path) => !GREY_PILL.test(read(path))), pages.filter((path) => GREY_PILL.test(read(path))));
    const page = read("src/app/enroll/[cohortId]/page.tsx");
    check("the sign-up page's other panels take the same outline, from the one constant", (page.match(/className=\{secondaryButton\}/g) ?? []).length === 4 && /import \{ FullGate, GateShell, primaryButton, secondaryButton \} from "\.\/FullGate";/.test(page));
    const confirmed = read("src/app/enroll/[cohortId]/confirmed/page.tsx");
    check("the page after payment: \"View Program\" is the outline, beside the lime \"Go to Dashboard\", which is as it was", /className=\{buttonClass\("secondary"\)\}>\s*View Program/.test(confirmed) && /className="rounded-full bg-\[#B4E655\] px-6 py-2\.5 text-sm font-semibold text-\[#061427\] transition hover:brightness-110"\s*>\s*Go to Dashboard/.test(confirmed) && /<div className="mt-8 flex flex-wrap gap-3">/.test(confirmed));
    const wizard = read("src/app/enroll/[cohortId]/EnrollWizard.tsx");
    check("the sign-up steps' \"Back\" is the outline too", /className=\{buttonClass\("secondary", "compact"\)\}\s*>\s*Back\s*<\/button>/.test(wizard));
    check("the outline keeps a 44px target, the focus ring and a disabled look for \"Back\"", /min-h-\[44px\]/.test(OUTLINE) && /focus-visible:ring-\[#B4E655\]\/50/.test(OUTLINE) && /disabled:opacity-50/.test(OUTLINE));
  }

  console.log("\n8. A card payment that settles onto a cohort that is not open");
  {
    const EMAIL = "parent@example.com";
    const TYPED = '<b>Leo</b> "Reyes" & Co';
    /**
     * One card payment whose hold ran out before it landed, settled by the
     * real steps on the rows in memory: the real status check and reopen,
     * the real confirmation, the real claim, and the coach's email as the
     * webhook builds it (kept here, never sent).
     */
    function payment(outcome: "paid" | "test", status: string, min = 3, withRows = true) {
      setMigrated(true);
      setFlagsMigrated(true);
      setTables({
        cohorts: [cohortRow("c8", { status, capacity_min: min, label: "Winter <A>" })],
        cohort_invites: [],
        participants: [],
        enrollments: [
          // `withRows` false: a checkout that saved no database rows, so the Sheet row is the payment's claim.
          { id: "e-leo", cohort_id: "c8", contact_email: EMAIL, participant_name: TYPED, status: withRows ? "pending" : "paid", created_at: "2026-11-20T10:00:00.000Z" },
          { id: "e-old", cohort_id: "c8", contact_email: "first@example.com", participant_name: "Ivy Stone", status: min === 2 ? "paid" : "pending", created_at: "2026-11-19T10:00:00.000Z" },
        ],
        cohort_sessions: [],
        seat_holds: [],
        assessment_bookings: [],
        payment_flags: [],
      });
      const snapshot = { header: ["cohort_id", "contact_email", "status"], rows: [["c8", EMAIL, "pending"]] };
      const sent: ReturnType<typeof buildPaidOntoClosedCohortAdminEmail>[] = [];
      const w = { account: 0, reopenAsked: 0 };
      const deps: SettlementDeps = {
        readEnrollmentStatuses: enrollmentStatuses,
        flipSheetRows: async (params) => {
          const plan = paymentRowsToMove(snapshot, { ...params, ...(params.guardReversed ? { reversedUnless: params.to } : {}) });
          if (plan.reversed) return { moved: [], own: plan.own, unresolved: plan.unresolved, reversed: true };
          for (const n of plan.rows) snapshot.rows[n - 2][2] = params.to;
          return { moved: plan.rows, own: plan.own, unresolved: plan.unresolved };
        },
        settleHolds: async () => {},
        applyCredit: async () => {},
        recordSheetCredit: async () => {},
        requiresInvite: async () => false,
        settleInvite: async () => null,
        flagDuplicate: async () => {},
        moveEnrollments: setEnrollmentStatusByIds,
        emailUnmatched: async () => {},
        notifyAccount: async () => void (w.account += 1),
        // As src/app/api/webhooks/stripe/route.ts wires them.
        reopenIfDraft: () => {
          w.reopenAsked += 1;
          return reopenDraftForPayment("c8");
        },
        emailClosedCohort: async ({ reopened }) => {
          const playerNames = await participantNamesOf(["e-leo"]).catch(() => []);
          sent.push(buildPaidOntoClosedCohortAdminEmail({ sessionId: "cs_live_late", cohortLabel: "Winter <A>", cohortId: "c8", payerEmail: EMAIL, playerNames, reopened }));
        },
        confirmCohort: () => maybeConfirmCohort("c8"),
        log: () => {},
        warn: () => {},
      };
      const input: SettlementInput = { sessionId: "cs_live_late", outcome, cohortId: "c8", contactEmail: EMAIL, sheetRows: [2], enrollmentIds: withRows ? ["e-leo"] : [], creditBookingIds: [], perCreditCents: 0, participantIds: [], holdIds: [] };
      return { w, sent, snapshot, deliver: () => quiet(() => settleEnrollmentPayment(deps, input)) };
    }
    const cohortStatus = () => String(rowsOf("cohorts")[0].status);
    const leo = () => String(rowsOf("enrollments").find((r) => r.id === "e-leo")?.status);

    // A live payment onto a draft.
    {
      const p = payment("paid", "draft");
      const first = await p.deliver();
      check("a live payment onto a draft: the money and the paid records land as today", first.stage === "settled" && leo() === "paid" && p.snapshot.rows[0][2] === "paid" && p.w.account === 1, { first, leo: leo() });
      check("…and the cohort is open again, not a hidden draft with a paid spot", cohortStatus() === "inviting", cohortStatus());
      check("…the coach is emailed once: which cohort, which player, and that it was opened again", p.sent.length === 1 && p.sent[0].subject === `Paid onto a draft, opened again: ${TYPED}, Winter <A>` && p.sent[0].text.includes(`${TYPED} paid by card for Winter <A> while it was a draft.`) && p.sent[0].text.includes("The site opened it again") && p.sent[0].text.includes("/admin/cohorts/c8"), p.sent.map((e) => e.subject));
      const again = await p.deliver();
      check("delivered again: nothing moves and no second email", again.stage === "redelivery" && cohortStatus() === "inviting" && p.sent.length === 1 && p.w.account === 1);
      check("one paid spot under a minimum of three: open, not confirmed", (await paidSeatsIn("c8")) === 1 && cohortStatus() === "inviting");
    }
    {
      const p = payment("paid", "draft", 2);
      await p.deliver();
      check("when that spot meets the minimum, the reopened cohort confirms as usual, with its class dates", cohortStatus() === "confirmed" && rowsOf("cohort_sessions").length > 0 && p.sent.length === 1 && p.sent[0].subject.startsWith("Paid onto a draft, opened again"), { status: cohortStatus(), sessions: rowsOf("cohort_sessions").length });
    }
    {
      // The first delivery stopped right after its claim: the retry finishes it, email included.
      const p = payment("paid", "draft");
      await setEnrollmentStatusByIds(["e-leo"], ["pending"], "paid");
      p.snapshot.rows[0][2] = "paid";
      const retry = await p.deliver();
      check("a delivery that stopped after its claim is finished by the retry: reopened, and the coach told", retry.stage === "redelivery" && cohortStatus() === "inviting" && p.sent.length === 1 && p.w.account === 0, { retry, status: cohortStatus(), sent: p.sent.length });
    }
    {
      // The write fails: the delivery is sent again, and nothing is said until it lands.
      const p = payment("paid", "draft");
      setWriteFailure((table, op) => (table === "cohorts" && op === "update" ? { code: "57014", message: "timeout" } : null));
      let threw = false;
      await p.deliver().catch(() => void (threw = true));
      setWriteFailure(null);
      check("a reopen that fails to write sends the delivery back to Stripe, with the paid rows already in place", threw && leo() === "paid" && cohortStatus() === "draft" && p.sent.length === 0);
      await p.deliver();
      check("…and the next delivery opens it and tells the coach, once", cohortStatus() === "inviting" && p.sent.length === 1);
    }

    {
      // The same failure on a payment with no database rows, whose later
      // steps still run: the confirmation must not flip the draft straight
      // to confirmed while the reopen is unsettled.
      const p = payment("paid", "draft", 2, false);
      let failures = 1;
      setWriteFailure((table, op) => (table === "cohorts" && op === "update" && failures-- > 0 ? { code: "57014", message: "timeout" } : null));
      let threw = false;
      await p.deliver().catch(() => void (threw = true));
      setWriteFailure(null);
      check("a reopen that fails is never followed by a confirmation of the draft: it stays a draft until the next delivery", threw && cohortStatus() === "draft" && rowsOf("cohort_sessions").length === 0 && p.sent.length === 0, { threw, status: cohortStatus() });
      await p.deliver();
      check("…which opens it, tells the coach, and then confirms it at its minimum", cohortStatus() === "confirmed" && p.sent.length === 1 && p.sent[0].subject.startsWith("Paid onto a draft, opened again"), cohortStatus());
    }

    // A live payment onto a cancelled cohort.
    {
      const p = payment("paid", "cancelled", 1);
      const first = await p.deliver();
      check("a live payment onto a cancelled cohort: paid records land, and nothing reopens or confirms", first.stage === "settled" && leo() === "paid" && cohortStatus() === "cancelled" && rowsOf("cohort_sessions").length === 0, cohortStatus());
      check("…the coach is emailed once, and told it stays cancelled and nothing was refunded", p.sent.length === 1 && p.sent[0].subject === `Paid onto a cancelled cohort: ${TYPED}, Winter <A>` && p.sent[0].text.includes("the cohort stays cancelled, and nothing has been refunded") && !p.sent[0].text.includes("opened it again"), p.sent.map((e) => e.subject));
      await p.deliver();
      await p.deliver();
      check("delivered again, twice: still cancelled, still one email", cohortStatus() === "cancelled" && p.sent.length === 1);
    }

    // A test payment changes nothing and sends nothing.
    for (const status of ["draft", "cancelled"]) {
      const p = payment("test", status, 1);
      const result = await p.deliver();
      check(`a test payment onto a ${status} cohort: the cohort is not read, not moved, and nobody is emailed`, result.stage === "settled" && cohortStatus() === status && p.w.reopenAsked === 0 && p.sent.length === 0 && leo() === "test_paid", { result, status: cohortStatus(), w: p.w });
    }

    // An open or confirmed cohort is the ordinary payment: no email.
    for (const status of ["inviting", "confirmed", "running"]) {
      const p = payment("paid", status);
      await p.deliver();
      check(`a live payment onto a ${status} cohort is as before: no reopen, no email`, cohortStatus() === status && p.sent.length === 0 && leo() === "paid");
    }
    {
      // Two deliveries at once on a draft: one caller moves it.
      payment("paid", "draft");
      const both = await quiet(() => Promise.all([reopenDraftForPayment("c8"), reopenDraftForPayment("c8")]));
      check("of two deliveries at the same moment one reopens the draft, so one email", both.filter((r) => r === "reopened").length === 1 && cohortStatus() === "inviting", both);
      check("a cohort that is not there is left alone", (await quiet(() => reopenDraftForPayment("nope"))) === null);
    }

    // The email: typed names escaped, plain words, no dash.
    for (const reopened of [true, false]) {
      const email = buildPaidOntoClosedCohortAdminEmail({ sessionId: "cs_<x>", cohortLabel: "Winter <A>", cohortId: "c8", payerEmail: "p<i>@example.com", playerNames: [TYPED, "Mia <script>alert(1)</script>"], reopened });
      check(`the ${reopened ? "reopened" : "cancelled"} email escapes every typed value in its HTML`, !/<b>Leo<\/b>|<script>|Winter <A>|p<i>@|cs_<x>/.test(email.html) && email.html.includes("&lt;b&gt;Leo&lt;/b&gt;") && email.html.includes("Winter &lt;A&gt;") && email.html.includes("&lt;script&gt;"), email.html.slice(0, 200));
      check("…names both players, keeps its subject to one line, and uses no dash or exclamation mark", email.text.includes(`${TYPED} and Mia <script>alert(1)</script> paid by card`) && !/[\r\n]/.test(email.subject) && noDash(email.text.replace(/https?:\S+/g, "")) && noDash(email.subject) && !email.text.includes("!"), email.subject);
      check("…and says what the coach can do next", reopened ? email.text.includes("To close it after all, refund the payment in Stripe first, then take the cohort back to draft.") : email.text.includes("Refund the payment in Stripe, or reopen the cohort if it will run."));
    }
    const nameless = buildPaidOntoClosedCohortAdminEmail({ sessionId: "cs_1", cohortLabel: "Winter A", cohortId: "c8", payerEmail: EMAIL, playerNames: [null, " "], reopened: true });
    check("with no name on the rows it names the payer's email instead", nameless.subject === `Paid onto a draft, opened again: ${EMAIL}, Winter A`);

    const hook = read("src/app/api/webhooks/stripe/route.ts");
    check("the webhook wires both: the fresh status check and the coach's email, with the rows' names", /reopenIfDraft: \(\) => reopenDraftForPayment\(cohortId\)/.test(hook) && /emailClosedCohort: async \(\{ reopened \}\) => \{[\s\S]{0,400}participantNamesOf\(paidEnrollmentIds\)[\s\S]{0,300}sendPaidOntoClosedCohortAdminEmail\(/.test(hook));
    check("the sender never throws, and goes to the coach's inbox only", /export async function sendPaidOntoClosedCohortAdminEmail[\s\S]{0,500}try \{[\s\S]{0,400}deliver\(\{ to: INBOX, \.\.\.email \}\)[\s\S]{0,200}catch/.test(read("src/lib/email.ts")));
  }

  console.log("\n9. A seat claim that errors refuses the payment");
  {
    const claimFor = (kind: "card" | "etransfer") => ({ cohortId: "c9", email: "parent@example.com", kind, seatKeys: seatKeys([{ name: "Leo Reyes" }]), capacityMax: 1, paidSeats: 0, expiresAt: inMinutes(35) });
    const seed = () => setTables({ cohorts: [cohortRow("c9", { capacity_max: 1 })], cohort_invites: [], participants: [], enrollments: [], seat_holds: [], assessment_bookings: [], payment_flags: [] });
    setMigrated(true);
    seed();

    // The database answers with a real error: a timeout, a lock, a lost connection.
    for (const error of [{ code: "57014", message: "canceling statement due to statement timeout" }, { code: "40P01", message: "deadlock detected" }, { code: "", message: "TypeError: fetch failed" }]) {
      setRpcFailure(() => error);
      let threw = false;
      await quiet(() => seatHoldStore.claim(claimFor("card"))).catch(() => void (threw = true));
      const outcome = await quiet(() => holdSeatsForPayment(seatHoldStore, claimFor("card")));
      check(`a claim the database fails (${error.code || "no code"}) is not "not set up": the store throws and the payment is refused`, threw && outcome.status === "failed", outcome);
    }
    setRpcFailure(() => "throw");
    check("a store that throws is refused the same way, card and e-transfer", (await quiet(() => holdSeatsForPayment(seatHoldStore, claimFor("card")))).status === "failed" && (await quiet(() => holdSeatsForPayment(seatHoldStore, claimFor("etransfer")))).status === "failed");
    setRpcFailure(() => "empty");
    check("an answer that is no answer is no hold either", (await quiet(() => holdSeatsForPayment(seatHoldStore, claimFor("card")))).status === "failed");
    check("no hold was written by any of them", rowsOf("seat_holds").length === 0);

    // Only "not set up" is still off.
    for (const error of [{ code: "PGRST202", message: "Could not find the function public.claim_seat_holds in the schema cache" }, { code: "42883", message: "function public.claim_seat_holds does not exist" }, { code: "42P01", message: 'relation "public.seat_holds" does not exist' }]) {
      setRpcFailure(() => error);
      const outcome = await quiet(() => holdSeatsForPayment(seatHoldStore, claimFor("card")));
      check(`"not set up" (${error.code}) still means off: the payment goes on as before holds`, outcome.status === "off", outcome);
    }
    setRpcFailure(null);
    setMigrated(false);
    check("…and so does a database before migration 0014", (await quiet(() => holdSeatsForPayment(seatHoldStore, claimFor("card")))).status === "off");
    setMigrated(true);
    seed();
    const held = await holdSeatsForPayment(seatHoldStore, claimFor("card"));
    const taken = await holdSeatsForPayment(seatHoldStore, { ...claimFor("card"), email: "next@example.com" });
    check("a claim that works is as it was: held, then taken for the next family", held.status === "held" && taken.status === "taken");

    // What the two routes do with it: 503 with the records line, the try
    // given back, before any row, coupon or Stripe session.
    const RECORDS = "Couldn't reach the enrollment records";
    const refusal = /if \(hold\.status === "failed"\) \{\s*await ticket\.release\(\);\s*return NextResponse\.json\(\{ error: RECORDS_UNAVAILABLE_ERROR \}, \{ status: 503 \}\);\s*\}/;
    const card = read("src/app/api/checkout/route.ts");
    const et = read("src/app/api/enroll/etransfer/route.ts");
    const at = (source: string, needle: string) => {
      const i = source.indexOf(needle);
      if (i === -1) throw new Error(`not found: ${needle}`);
      return i;
    };
    const cardRefusal = card.search(refusal);
    check("card: a failed claim gives the try back and answers 503 with the records line", cardRefusal > at(card, "holdSeatsForPayment(seatHoldStore") && read("src/lib/enrollGate.ts").includes(`RECORDS_UNAVAILABLE_ERROR =\n  "${RECORDS}`));
    check("…before any enrollment row, coupon or Stripe session", cardRefusal !== -1 && cardRefusal < at(card, "saveEnrollmentToSupabase({") && cardRefusal < at(card, "createCheckoutSession({") && cardRefusal < at(card, "const credits = decided.flatMap"));
    const etRefusal = et.search(refusal);
    check("e-transfer: the same refusal", etRefusal > at(et, "holdSeatsForPayment(seatHoldStore"));
    check("…before any invite row, email, Sheet write or enrollment row", etRefusal !== -1 && etRefusal < at(et, "recordEtransferIntent({") && etRefusal < at(et, "saveEnrollmentToSupabase({"));
    check("neither route goes on from a failed claim as if holds were off", !/hold\.status === "off"/.test(card + et) && (card.match(refusal) ?? []).length === 1 && (et.match(refusal) ?? []).length === 1);
  }

  console.log("\n10. The second look: a read that fails says try again, a closed cohort says what the gate says");
  {
    setMigrated(true);
    const seed = (status: string) =>
      setTables({ cohorts: [cohortRow("c10", { status, start_date: "2099-01-04" })], cohort_invites: [], participants: [], enrollments: [], seat_holds: [], assessment_bookings: [], payment_flags: [] });
    /** A family's request as the routes run it: the claim, then the second look with the routes' own reader. */
    const request = async () => {
      const hold = await holdSeatsForPayment(seatHoldStore, { cohortId: "c10", email: "parent@example.com", kind: "card", seatKeys: seatKeys([{ name: "Leo Reyes" }]), capacityMax: 6, paidSeats: 0, expiresAt: inMinutes(35) });
      const ids = hold.status === "held" ? hold.seats.map((s) => s.id) : [];
      let ticketBack = 0;
      const refusal = await quiet(() => closedSinceHold({ cohortId: "c10", readCohort: readCohortOrThrow, giveBack: () => releaseSeatHolds(ids), releaseTicket: async () => void (ticketBack += 1) }));
      return { held: hold.status === "held", refusal, ticketBack, live: rowsOf("seat_holds").filter((h) => h.status === "held").length };
    };

    seed("inviting");
    const open = await request();
    check("an open cohort read fine: the payment goes on with its hold", open.held && open.refusal === null && open.ticketBack === 0 && open.live === 1, open);

    seed("inviting");
    setReadFailure((table) => (table === "cohorts" ? { code: "57014", message: "canceling statement due to statement timeout" } : null));
    const failed = await request();
    setReadFailure(null);
    check("the cohort can't be read again: 503 and the records line, try again (it said \"Cohort not found.\")", failed.held && failed.refusal?.status === 503 && failed.refusal.error === RECORDS_UNAVAILABLE_ERROR && failed.refusal.error.startsWith("Couldn't reach the enrollment records"), failed.refusal);
    check("…the hold it had just taken and the try are given back", failed.live === 0 && failed.ticketBack === 1, failed);
    check("…and the cohort itself is untouched: still open", rowsOf("cohorts")[0].status === "inviting");

    for (const status of ["draft", "cancelled", "running", "completed"]) {
      seed(status);
      const closed = await request();
      check(`a cohort read fine but now ${status} keeps the gate's answer: "Cohort not found." (404), hold and try given back`, closed.held && closed.refusal?.status === 404 && closed.refusal.error === "Cohort not found." && closed.live === 0 && closed.ticketBack === 1, closed);
    }
    seed("inviting");
    const gone = await quiet(() => closedSinceHold({ cohortId: "nope", readCohort: readCohortOrThrow, giveBack: async () => {}, releaseTicket: async () => {} }));
    check("a cohort that is gone is the gate's 404 too, not a records failure", gone?.status === 404 && gone.error === "Cohort not found.", gone);

    // The reader itself, beside the one every other caller keeps.
    seed("inviting");
    check("the reader answers the cohort, and null for none", (await readCohortOrThrow("c10"))?.id === "c10" && (await readCohortOrThrow("nope")) === null);
    setReadFailure((table) => (table === "cohorts" ? { code: "08006", message: "connection failure" } : null));
    let threw = false;
    await readCohortOrThrow("c10").catch(() => void (threw = true));
    const quietRead = await quiet(() => getCohortById("c10"));
    setReadFailure(null);
    check("a failed read throws there, where getCohortById still answers undefined for its other callers", threw && quietRead === undefined);

    for (const path of ["src/app/api/checkout/route.ts", "src/app/api/enroll/etransfer/route.ts"]) {
      const route = read(path);
      const lookAt = route.indexOf("await closedSinceHold({");
      check(`${path.includes("checkout") ? "card" : "e-transfer"}: the second look reads with it and answers with the look's own status`, lookAt > 0 && route.slice(lookAt, lookAt + 400).includes("readCohort: readCohortOrThrow,") && route.slice(lookAt, lookAt + 900).includes("return NextResponse.json({ error: closed.error }, { status: closed.status });"));
    }
  }

  console.log("\n11. The card route gives a renewed hold back as it stood");
  {
    const EMAIL = "parent@example.com";
    const CREDIT = "00000000-0000-4000-8000-0000000000b1";
    const INVITE = "00000000-0000-4000-8000-0000000000a1";
    const keys = seatKeys([{ name: "Leo Reyes" }, { name: "Mia Reyes" }]);
    const hold = (key: string) => rowsOf("seat_holds").find((h) => h.seat_key === key);
    /**
     * A family whose first checkout holds Leo's spot (with his $20 and his
     * invitation), back for a second try with Mia added: the card route's
     * own steps up to a failure after the claim.
     */
    async function secondTry(status = "inviting") {
      setMigrated(true);
      const firstUntil = inMinutes(20).toISOString();
      setTables({
        cohorts: [cohortRow("c11", { status, start_date: "2099-01-04" })],
        cohort_invites: [],
        participants: [],
        enrollments: [],
        assessment_bookings: [],
        payment_flags: [],
        seat_holds: [{ id: "h-first", cohort_id: "c11", email: EMAIL, seat_key: keys[0], kind: "card", status: "held", expires_at: firstUntil, paid_at: null, credit_booking_id: CREDIT, invite_id: INVITE }],
      });
      const prior = await readOwnLiveHolds({ cohortId: "c11", email: EMAIL, seatKeys: keys });
      const claim = await holdSeatsForPayment(seatHoldStore, { cohortId: "c11", email: EMAIL, kind: "card", seatKeys: keys, creditBookingIds: [null, null], capacityMax: 6, paidSeats: 0, expiresAt: inMinutes(35) });
      const taken = claim.status === "held" ? claim.seats.map((s) => s.id) : [];
      return { prior, taken, firstUntil };
    }

    {
      const t = await secondTry();
      check("the second try's claim renews the first hold and takes one new", t.taken.length === 2 && t.taken.includes("h-first") && t.prior.length === 1 && t.prior[0].id === "h-first" && hold(keys[0])?.expires_at !== t.firstUntil, { taken: t.taken, prior: t.prior });
      // A failure after the claim (the catch at the end of the route).
      await giveBackSeatHolds(t.taken, t.prior);
      const first = hold(keys[0]);
      check("a failure after the claim: the family's first hold is still theirs (it was released with the rest)", first?.status === "held" && first.id === "h-first", first);
      check("…exactly as it stood: its time, its invitation and its $20", first?.expires_at === t.firstUntil && first.invite_id === INVITE && first.credit_booking_id === CREDIT && first.kind === "card", first);
      check("…and the hold the failed try took new is released", hold(keys[1])?.status === "released");
      const rival = await holdSeatsForPayment(seatHoldStore, { cohortId: "c11", email: "next@example.com", kind: "card", seatKeys: seatKeys([{ name: "Noa Reed" }]), capacityMax: 1, paidSeats: 0, expiresAt: inMinutes(35) });
      check("…so in a group of one the spot is still the family's, not the next person's", rival.status === "taken", rival);
    }
    {
      // The second look's refusal: Back to draft landed while the second try was claiming.
      const t = await secondTry("draft");
      let ticketBack = 0;
      const refusal = await quiet(() => closedSinceHold({ cohortId: "c11", readCohort: readCohortOrThrow, giveBack: () => giveBackSeatHolds(t.taken, t.prior), releaseTicket: async () => void (ticketBack += 1) }));
      const first = hold(keys[0]);
      check("the second look's refusal gives back the same way: the first hold as it stood, the new one released", refusal?.status === 404 && ticketBack === 1 && first?.status === "held" && first.expires_at === t.firstUntil && first.credit_booking_id === CREDIT && hold(keys[1])?.status === "released", { refusal, first });
    }
    {
      const t = await secondTry();
      await releaseSeatHolds(t.taken);
      check("(what the route did before: releasing them all loses the first hold)", hold(keys[0])?.status === "released");
    }
    {
      // A first try: nothing to renew, so everything it took goes back.
      setTables({ cohorts: [cohortRow("c11")], cohort_invites: [], participants: [], enrollments: [], assessment_bookings: [], payment_flags: [], seat_holds: [] });
      const prior = await readOwnLiveHolds({ cohortId: "c11", email: EMAIL, seatKeys: keys });
      const claim = await holdSeatsForPayment(seatHoldStore, { cohortId: "c11", email: EMAIL, kind: "card", seatKeys: keys, capacityMax: 6, paidSeats: 0, expiresAt: inMinutes(35) });
      await giveBackSeatHolds(claim.status === "held" ? claim.seats.map((s) => s.id) : [], prior);
      check("a first try that fails gives back everything it took, as before", prior.length === 0 && rowsOf("seat_holds").length === 2 && rowsOf("seat_holds").every((h) => h.status === "released"));
    }

    // The route: the read before the claim, and both failure paths through the rule.
    const card = read("src/app/api/checkout/route.ts");
    const claimAt = card.indexOf("holdSeatsForPayment(seatHoldStore");
    const readAt = card.indexOf("priorHolds = await readOwnLiveHolds({");
    check("the card route reads the family's own live holds before its claim, for the claim's own email and seats", readAt > 0 && readAt < claimAt && card.slice(readAt, claimAt).includes("cohortId: cohort.id,") && card.slice(readAt, claimAt).includes("email: typedEmail,") && card.slice(readAt, claimAt).includes("seatKeys: playerSeatKeys,"));
    const lookAt = card.indexOf("await closedSinceHold({");
    check("the second look's refusal gives back through the rule", card.slice(lookAt, lookAt + 600).includes("await giveBackSeatHolds(taken, priorHolds, tiedInviteIds);"));
    const catchAt = card.lastIndexOf("} catch (err) {");
    check("…and so does the failure at the end, after a coupon or Stripe session could not be made", catchAt > claimAt && card.slice(catchAt, catchAt + 400).includes("await giveBackSeatHolds(heldSeatIds, priorHolds, tiedInviteIds);") && /let priorHolds: PriorHold\[\] = \[\];\s*(\/\/[^\n]*\n\s*)*let tiedInviteIds: string\[\] = \[\];\s*try \{/.test(card));
    const afterClaim = card.slice(claimAt);
    const releases = afterClaim.match(/await release\w*SeatHolds\(/g) ?? [];
    check("no failure path after the claim still releases a hold outright: the one release left is the test payment's, which holds no seat", releases.length === 1 && /to: "test_paid",\s*\}\);\s*\/\/ A test payment holds no seat[^\n]*\n(\s*\/\/[^\n]*\n)*\s*await releaseCardSeatHolds\(heldSeatIds\);/.test(afterClaim), releases.length);
    check("the e-transfer route still does the same", read("src/app/api/enroll/etransfer/route.ts").split("giveBackSeatHolds(unrecordedHoldIds, priorHolds, tiedInviteIds)").length === 3);
  }

  console.log("\n12. Two admin strings lose their dash");
  {
    const CHANGED = "That cohort changed state. Refresh and try again.";
    check("the lost-race line reads as two plain sentences", OPENING_ERRORS.changed === CHANGED && noDash(OPENING_ERRORS.changed), OPENING_ERRORS.changed);
    check("…and reopening a cancelled cohort gives the same line", REOPEN_ERRORS.changed === CHANGED);
    // The coach presses Open; someone else moved the cohort in between, so the guarded write moves nothing.
    setMigrated(true);
    setTables({ cohorts: [cohortRow("c12", { status: "draft", start_date: "2099-01-04" })], cohort_invites: [], participants: [], enrollments: [], seat_holds: [], assessment_bookings: [], payment_flags: [] });
    const lost = await quiet(() =>
      runOpeningMove(
        { readCohort: getCohortById, readSeatRecords: async () => null, setStatusIf: async () => ({ moved: false }), revalidate: () => {} },
        { cohortId: "c12", move: "open" }
      )
    );
    check("a coach who loses the race is told so in those words, and nothing is written", !lost.ok && lost.error === CHANGED && rowsOf("cohorts")[0].status === "draft", lost);
    check("no other line in that file uses a dash as punctuation in what the coach reads", [...Object.values(OPENING_ERRORS), ...Object.values(REOPEN_ERRORS)].every((v: unknown) => typeof v !== "string" || noDash(v)));

    // The Mark paid panel's note label.
    const invited = { id: "i-12", cohort_id: "c12", email: "parent@example.com", user_id: null, participant_id: null, player_name: "Leo Reyes", token: "t-12", status: "invited", invited_at: "2026-11-29T10:00:00.000Z", expires_at: inMinutes(600).toISOString(), payment_method: "etransfer", payment_note: null, paid_at: null, amountDueCents: PRICE } as unknown as AdminInviteRow;
    const panel = words(renderToStaticMarkup(createElement(InviteItem, { cohortId: "c12", invite: invited, onChanged: () => {}, initialMode: "paying" })));
    const LABEL = "Note (optional): what arrived and when";
    check("the Mark paid panel's note label reads with a colon", panel.includes(LABEL), panel.slice(0, 400));
    check("…and no dash is left in it (it read \"Note (optional) — what arrived and when\")", !panel.includes("Note (optional) —") && noDash(LABEL));
    const closedPanel = words(renderToStaticMarkup(createElement(InviteItem, { cohortId: "c12", invite: invited, onChanged: () => {} })));
    check("the label shows only once the coach opens Mark paid, as before", !closedPanel.includes(LABEL));
    check("the label is still tied to its field", /<label for="note-i-12"[^>]*>\s*Note \(optional\): what arrived and when\s*<\/label>/.test(renderToStaticMarkup(createElement(InviteItem, { cohortId: "c12", invite: invited, onChanged: () => {}, initialMode: "paying" }))));
  }

  console.log("\nWiring");
  {
    check("npm test runs this file", npmTestRuns("src/scripts/test-last-payment-leftovers.ts"));
  }

  if (failed > 0) {
    console.log(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll last payment leftovers checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
