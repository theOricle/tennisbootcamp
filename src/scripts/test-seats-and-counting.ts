// Run from project root: npx tsx src/scripts/test-seats-and-counting.ts
//
// Pins backlog #87, join and pay part 2:
//   1. A seat is held from the moment a person starts paying. Of two people
//      at the last seat one gets the hold and the other is told before
//      paying; a hold that runs out frees the seat; the group cards, the
//      sign-up page and the payment routes count the same way.
//   2. Every paid seat counts toward the minimum, invited or not: a walk-in's
//      card payment confirms a block at its minimum and makes its class
//      dates, and the coach's count and Cancel list read the same seats.
//   3. One $20 is reserved by the checkout that uses it, and an account's
//      $20 is quoted to one of two separately invited siblings.
//   4. Signed out, each typed player is matched to their own seat by a name
//      the coach's "Mark paid" note cannot replace.
//   5. Before migration 0014 runs, everything behaves as it did.
//
// The real functions run against a database held in memory (./stub-seat-db):
// no network, no Supabase, no Stripe, no inbox. Exits non-zero on any failure.

import "./stub-server-only";
import { newId, rowsOf, setMigrated, setTables } from "./stub-seat-db";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { npmTestRuns } from "./run-tests.mjs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CARD_HOLD_LINE,
  CARD_HOLD_MINUTES,
  CARD_HOLD_ROW_MINUTES,
  CARD_SESSION_MINUTES,
  SEAT_HELD_HEADING,
  SEAT_HOLD_COOKIE,
  etransferHoldLine,
  heldSeats,
  holdIdsFromCookie,
  holdSeatsForPayment,
  inviteRoomRefusal,
  invitedSpots,
  seatsTaken,
  notSetUp,
  planSeatClaim,
  seatHeldError,
  seatHeldGateLine,
  seatHoldCookie,
  seatKeys,
  seatsLeft,
  signupHoldLine,
  type SeatHold,
} from "../lib/seatHolds";
import {
  linkSeatHold,
  markSeatHoldsPaid,
  readHeldDetail,
  readReservedCredits,
  releaseSeatHolds,
  seatHoldStore,
} from "../lib/seatHoldsDb";
import { cohortsWithSeats, seatsFromSnapshot } from "../lib/seatCount";
import { blockSeatsFromSnapshot } from "../lib/groupSeats";
import { groupStatus } from "../lib/programCatalog";
import { groupById } from "../content/programs";
import { inviteRowPlan, paidSeatCount, paidSeatList } from "../lib/paidSeats";
import {
  adminMarkInvitePaid,
  adminMarkInviteUnpaid,
  cohortMembers,
  createInvites,
  inviteAmountDue,
  maybeConfirmCohort,
  paidSeatsByCohort,
  paidSeatsIn,
  recordEtransferIntent,
  type InviteRow,
} from "../lib/cohortActions";
import { getCohortById } from "../lib/cohortsDb";
import { creditsForSeats } from "../lib/assessmentCredit";
import { decideCredits, invitesAhead, type CreditBooking } from "../lib/creditRules";
import { enrollmentRowsToFlip, pickEtransferSeat, seatNamesStored, seatsRefuse } from "../lib/enrollGate";
import { settleEnrollmentPayment, type SettlementDeps } from "../lib/paymentSettlement";
import { enrollmentSessionParams } from "../lib/payments";
import { etransferTally, settledFromAnswer } from "../lib/etransferHandoff";
import { EtransferStep, etransferDetailsStillDue } from "../app/enroll/[cohortId]/EnrollWizard";

/** Held seats by group as one number each (people paying plus invited spots), with room for all of them. */
async function readHeldSeats(
  ids: readonly string[],
  exceptIds: readonly string[] = [],
  own: { inviteIds?: readonly string[]; email?: string | null } = {}
): Promise<Record<string, number> | null> {
  const detail = await readHeldDetail(ids, exceptIds, own);
  if (!detail) return null;
  return Object.fromEntries(
    Object.entries(detail).map(([id, held]) => {
      const taken = seatsTaken({ capacityMax: 99, paidRows: 0, held: { ...held, paidOnRecord: 0 } });
      return [id, taken.paying + taken.invited];
    })
  );
}

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) failed++;
}

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
const words = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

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

/** An enrollments Sheet with `paid` paid rows for a cohort. */
function sheet(cohortId: string, paid: number) {
  return {
    header: ["submitted_at", "cohort_id", "contact_email", "status"],
    rows: Array.from({ length: paid }, (_, i) => ["", cohortId, `paid${i}@example.com`, "paid"]),
  };
}

async function main() {
  // ─── 1. A seat held while a person pays ────────────────────────────────────
  console.log("Two people at the last seat: one holds it, the other is told before paying");
  {
    setMigrated(true);
    setTables({ seat_holds: [] });
    // Capacity 6, five paid: one seat left.
    const pay = (email: string, name: string) =>
      holdSeatsForPayment(seatHoldStore, {
        cohortId: "c1",
        email,
        kind: "card",
        seatKeys: seatKeys([{ name }]),
        capacityMax: 6,
        paidSeats: 5,
        expiresAt: inMinutes(CARD_HOLD_ROW_MINUTES),
      });
    // On the paid count alone both pass, as before holds.
    check("the paid count alone lets both through (the hole)", !seatsRefuse(seatsFromSnapshot(sheet("c1", 5), "c1", 6), 1));
    const [first, second] = await quiet(() => Promise.all([pay("a@example.com", "Maya Chen"), pay("b@example.com", "Leo Park")]));
    check("at the same moment, exactly one gets the hold", [first.status, second.status].sort().join() === "held,taken", [first.status, second.status]);
    check("one hold exists for the group", rowsOf("seat_holds").filter((h) => h.status === "held").length === 1);
    const third = await pay("c@example.com", "Sam Lee");
    check("a third person is refused too, while it is held", third.status === "taken");
    check("the refusal says someone is paying, the real time the spot can come back, and the way to a person", seatHeldError({ paymentMode: "card" }) === `There aren't enough open spots in this group right now. Someone else is paying for one. If they don't finish, the spot opens again within ${CARD_HOLD_ROW_MINUTES} minutes. Try again then, or email info@tennisbootcamp.ca.` && CARD_HOLD_ROW_MINUTES === 35);
    check("…on an e-transfer group, by the group's own hold time", seatHeldError({ paymentMode: "etransfer", inviteHoldHours: 48 }) === "There aren't enough open spots in this group right now. One is held while another player's e-transfer arrives. If it doesn't arrive, the spot opens again within 48 hours. Try again then, or email info@tennisbootcamp.ca.");
    check("…and when an invited player's spot is in the way, it says that", seatHeldError({ paymentMode: "card", inviteHoldHours: 48 }, "invite") === "There aren't enough open spots in this group right now. One is held for an invited player. If they don't take it, the spot opens again within 48 hours. Try again then, or email info@tennisbootcamp.ca.");
    check("no refusal names a gesture or promises a time shorter than the hold", [seatHeldError({}), seatHeldError({}, "invite"), seatHeldGateLine({}), etransferHoldLine(48), CARD_HOLD_LINE].every((line) => !/\b(tap|click)\b/i.test(line)) && !seatHeldError({}).includes(`within ${CARD_HOLD_MINUTES} minutes`));

    const holder = first.status === "held" ? "a@example.com" : "b@example.com";
    const again = await pay(holder, holder === "a@example.com" ? "Maya Chen" : "Leo Park");
    check("the holder's own retry renews the one hold", again.status === "held" && rowsOf("seat_holds").filter((h) => h.status === "held").length === 1);

    // The time runs out.
    for (const h of rowsOf("seat_holds")) h.expires_at = inMinutes(-1).toISOString();
    const late = await pay("c@example.com", "Sam Lee");
    check("a hold that runs out frees the seat for the next person", late.status === "held");
    check("…and the old hold reads released", rowsOf("seat_holds").some((h) => h.email === holder && h.status === "released"));

    // A payment that never started gives the seat back.
    if (late.status === "held") await releaseSeatHolds(late.seats.map((s) => s.id));
    const afterRelease = await pay("d@example.com", "Ava Roy");
    check("a released hold frees the seat at once", afterRelease.status === "held");

    // Paid: the hold becomes a paid seat, and the paid rows carry the count.
    if (afterRelease.status === "held") await markSeatHoldsPaid(afterRelease.seats.map((s) => s.id));
    const justPaid = await pay("e@example.com", "Noa Kim");
    check("a seat paid a moment ago still counts, before the paid count has it", justPaid.status === "taken");

    setTables({ seat_holds: [] });
    const two = await pay("f@example.com", "x");
    const household = await holdSeatsForPayment(seatHoldStore, {
      cohortId: "c1",
      email: "g@example.com",
      kind: "card",
      seatKeys: seatKeys([{ name: "Ada" }, { name: "Ben" }]),
      capacityMax: 6,
      paidSeats: 4,
      expiresAt: inMinutes(35),
    });
    check("two players need two open seats: with one held, neither is held", two.status === "held" && household.status === "taken" && rowsOf("seat_holds").length === 1);
    check("two typed players with one name are still two seats", seatKeys([{ name: "Sam" }, { name: " sam " }]).length === 2 && new Set(seatKeys([{ name: "Sam" }, { name: " sam " }])).size === 2);
    check("an account's player is keyed by id, a typed one by name", seatKeys([{ participantId: "p1", name: "Maya" }, { name: "Maya  Chen" }]).join() === "p:p1,n:maya chen");
  }

  console.log("The cards, the sign-up page and the payment routes count the same seats");
  {
    setTables({ seat_holds: [] });
    const claim = await holdSeatsForPayment(seatHoldStore, {
      cohortId: "c1", email: "a@example.com", kind: "card", seatKeys: ["n:maya"], capacityMax: 6, paidSeats: 5, expiresAt: inMinutes(35),
    });
    const held = await readHeldSeats(["c1", "c2"]);
    check("one seat is read as held for the group, none for another", held?.c1 === 1 && held?.c2 === 0, held);
    const snap = sheet("c1", 5);
    check("the sign-up page's count: capacity − paid − held = 0", seatsFromSnapshot(snap, "c1", 6, held?.c1 ?? 0) === 0);
    const cards = blockSeatsFromSnapshot([{ id: "c1", capacityMax: 6 }], snap, held);
    check("the card's count is the same number", cards.c1 === 0, cards);
    const group = groupById("adult-newer");
    if (group) check("…so a card at its last, held seat reads Full", groupStatus(group, cards.c1)?.label === "Full");
    check("without holds the card reads 1 spot left, as before", blockSeatsFromSnapshot([{ id: "c1", capacityMax: 6 }], snap, null).c1 === 1);
    check("seatsLeft never goes below zero", seatsLeft({ capacityMax: 6, paidSeats: 6, heldSeats: 2 }) === 0);

    // The holder's own page does not count their own hold against them.
    const ownIds = claim.status === "held" ? claim.seats.map((s) => s.id) : [];
    const cookie = seatHoldCookie("c1", ownIds, { secure: true, maxAgeSeconds: 2100 });
    const mine = await readHeldSeats(["c1"], holdIdsFromCookie(cookie.value));
    check("the holder's own sign-up page still shows their spot", mine?.c1 === 0 && seatsFromSnapshot(snap, "c1", 6, mine?.c1 ?? 0) === 1);
    check("the cookie names hold ids only, for this group's sign-up page", cookie.name === SEAT_HOLD_COOKIE && cookie.httpOnly && cookie.path === "/enroll/c1" && cookie.value === ownIds.join("."));
    check("a cookie value that is not a list of ids names nothing", holdIdsFromCookie("x.<script>.1").length === 0 && holdIdsFromCookie(undefined).length === 0);

    const rows = rowsOf("seat_holds") as unknown as SeatHold[];
    check("a hold whose time ran out is not counted by a page", heldSeats(rows.map((h) => ({ ...h, expires_at: inMinutes(-1).toISOString() })), "c1", new Date()) === 0);
  }

  console.log("Card checkout: the checkout closes before the hold runs out");
  {
    check("the stated time, the checkout and the hold are in order", CARD_HOLD_MINUTES === 30 && CARD_SESSION_MINUTES > CARD_HOLD_MINUTES && CARD_HOLD_ROW_MINUTES > CARD_SESSION_MINUTES);
    const base = { cohortId: "c1", programTitle: "Adult Bootcamps", priceCents: PRICE, enrollmentRowNumber: 2, successUrl: "https://example.com/ok", cancelUrl: "https://example.com/back" };
    const withHold = enrollmentSessionParams({ ...base, seatHoldIds: ["h1", "h2"], expiresAt: 1800000000 });
    check("a checkout with held seats carries their ids and its closing time", withHold.metadata?.seatHoldIds === "h1,h2" && withHold.expires_at === 1800000000);
    const without = enrollmentSessionParams(base);
    check("a checkout without holds is asked for as before: no closing time", without.metadata?.seatHoldIds === "" && !("expires_at" in without));
  }

  // ─── 2. Every paid seat counts ─────────────────────────────────────────────
  console.log("Paid seats: invited or not, one per player");
  {
    const walkIn = { contact_email: "walk@example.com", participant_name: "Ivy Stone", status: "paid" };
    check("a walk-in's paid row is a seat", paidSeatCount([], [walkIn]) === 1);
    check("an invite and the row its payment saved are one seat", paidSeatCount([{ email: "a@example.com", status: "paid", playerName: "Maya Chen" }], [{ contact_email: "A@example.com ", participant_name: "Maya Chen", status: "paid" }]) === 1);
    check("one invite, two children on its payment: two seats", paidSeatCount([{ email: "a@example.com", status: "paid" }], [{ contact_email: "a@example.com", participant_name: "Maya", status: "paid" }, { contact_email: "a@example.com", participant_name: "Leo", status: "paid" }]) === 2);
    // Backlog #110: two paid rows in one name that no invite names were each
    // paid for by card, so they are two seats (two children with one name).
    // An invited child's sign-up saved twice is still one (test-payment-records).
    check("two paid rows in one name that no invite names are two seats", paidSeatCount([], [walkIn, { ...walkIn, participant_name: " ivy  stone " }]) === 2);
    check("a coach-marked invite with no sign-up row is a seat", paidSeatCount([{ email: "c@example.com", status: "paid" }], []) === 1);
    check("a test payment, a pending row and an unpaid invite are no seat", paidSeatCount([{ email: "a@example.com", status: "invited" }], [{ ...walkIn, status: "test_paid" }, { ...walkIn, status: "pending" }, { ...walkIn, status: "refunded" }]) === 0);
    const list = paidSeatList([{ email: "a@example.com", status: "paid", playerName: "Maya Chen" }], [{ contact_email: "a@example.com", participant_name: "Maya Chen", status: "paid" }, walkIn]);
    check("the list names each seat once", list.map((s) => s.participantName).sort().join() === "Ivy Stone,Maya Chen", list);
  }

  console.log("A walk-in's card payment confirms a block at its minimum and makes its class dates");
  {
    setTables({
      cohorts: [cohortRow("walk", { capacity_min: 2, status: "inviting" })],
      cohort_invites: [],
      cohort_sessions: [],
      // Two walk-ins: one already paid, one whose card payment is landing now.
      enrollments: [
        { id: "e1", cohort_id: "walk", contact_email: "one@example.com", participant_name: "Ivy Stone", status: "paid", user_id: null },
        { id: "e2", cohort_id: "walk", contact_email: "two@example.com", participant_name: "Omar Aziz", status: "pending", user_id: null },
      ],
      seat_holds: [],
    });
    const hold = await holdSeatsForPayment(seatHoldStore, { cohortId: "walk", email: "two@example.com", kind: "card", seatKeys: ["n:omar aziz"], capacityMax: 6, paidSeats: 1, expiresAt: inMinutes(35) });
    const holdIds = hold.status === "held" ? hold.seats.map((s) => s.id) : [];

    await quiet(() => maybeConfirmCohort("walk"));
    check("one paid seat of two: not confirmed yet", rowsOf("cohorts")[0].status === "inviting" && (await paidSeatsIn("walk")) === 1);

    const steps: string[] = [];
    const deps: SettlementDeps = {
      readEnrollmentStatuses: async (ids) => rowsOf("enrollments").filter((r) => ids.includes(String(r.id))).map((r) => String(r.status)),
      flipSheetRows: async () => {
        steps.push("sheet");
        return { moved: [3], own: [3], unresolved: [] };
      },
      settleHolds: async (ids, paid) => {
        steps.push(`holds:${paid ? "paid" : "released"}`);
        await (paid ? markSeatHoldsPaid(ids) : releaseSeatHolds(ids));
      },
      applyCredit: async () => {},
      recordSheetCredit: async () => {},
      requiresInvite: async () => false,
      // A walk-in has no invite: nothing to settle onto.
      settleInvite: async () => ({ matched: false, alreadyPaid: false }),
      flagDuplicate: async () => {},
      moveEnrollments: async (ids, from, to) => {
        steps.push("rows");
        const hit = rowsOf("enrollments").filter((r) => ids.includes(String(r.id)) && from.includes(String(r.status)));
        for (const r of hit) r.status = to;
        return hit.map((r) => String(r.id));
      },
      emailUnmatched: async () => {},
      notifyAccount: async () => {},
      confirmCohort: async () => {
        steps.push("confirm");
        await maybeConfirmCohort("walk");
      },
      log: () => {},
      warn: () => {},
    };
    const input = { sessionId: "cs_live_1", outcome: "paid" as const, cohortId: "walk", contactEmail: "two@example.com", sheetRows: [3], enrollmentIds: ["e2"], creditBookingIds: [], perCreditCents: 2000, participantIds: [], holdIds };
    const result = await quiet(() => settleEnrollmentPayment(deps, input));
    check("the payment settles", result.stage === "settled");
    check("the block is confirmed by its paid seats, with no invite at all", rowsOf("cohorts")[0].status === "confirmed" && rowsOf("cohort_invites").length === 0);
    check("…and its six class dates exist", rowsOf("cohort_sessions").length === 6 && rowsOf("cohort_sessions").every((s) => s.cohort_id === "walk" && s.status === "scheduled"), rowsOf("cohort_sessions").length);
    check("the hold is settled after the paid rows, before the confirmation", steps.join() === "sheet,holds:paid,rows,confirm", steps);
    check("…and reads paid", rowsOf("seat_holds").every((h) => h.status === "paid"));
    check("the coach's count: 2 paid seats", (await paidSeatsIn("walk")) === 2);
    const members = await quiet(() => cohortMembers("walk"));
    check("the confirmation list and the Cancel list name both walk-ins", members.map((m) => m.participantName).sort().join() === "Ivy Stone,Omar Aziz", members);

    // A test payment: the rows read test_paid, the hold is released, nothing confirms.
    setTables({
      cohorts: [cohortRow("walk", { capacity_min: 1, status: "inviting" })],
      cohort_invites: [],
      cohort_sessions: [],
      enrollments: [{ id: "e3", cohort_id: "walk", contact_email: "t@example.com", participant_name: "Tess", status: "pending", user_id: null }],
      seat_holds: [],
    });
    const testHold = await holdSeatsForPayment(seatHoldStore, { cohortId: "walk", email: "t@example.com", kind: "card", seatKeys: ["n:tess"], capacityMax: 6, paidSeats: 0, expiresAt: inMinutes(35) });
    steps.length = 0;
    await quiet(() => settleEnrollmentPayment(deps, { ...input, sessionId: "cs_test_1", outcome: "test", contactEmail: "t@example.com", enrollmentIds: ["e3"], holdIds: testHold.status === "held" ? testHold.seats.map((s) => s.id) : [] }));
    check("a test payment releases its hold and confirms nothing", steps.includes("holds:released") && rowsOf("seat_holds").every((h) => h.status === "released") && rowsOf("cohorts")[0].status === "inviting" && rowsOf("enrollments")[0].status === "test_paid");
    check("a payment from before holds settles as before (no hold step)", await quiet(async () => {
      steps.length = 0;
      rowsOf("enrollments")[0].status = "pending";
      await settleEnrollmentPayment(deps, { ...input, outcome: "paid", contactEmail: "t@example.com", enrollmentIds: ["e3"], holdIds: [] });
      return !steps.some((s) => s.startsWith("holds")) && rowsOf("cohorts")[0].status === "confirmed";
    }));
  }

  console.log("The coach's count with walk-ins");
  {
    setTables({
      cohorts: [cohortRow("a"), cohortRow("b")],
      cohort_invites: [
        { id: "i1", cohort_id: "a", email: "inv@example.com", status: "paid", user_id: null, participant_id: null, player_name: "Maya Chen" },
        { id: "i2", cohort_id: "a", email: "open@example.com", status: "invited", user_id: null, participant_id: null, player_name: null },
      ],
      enrollments: [
        { id: "e1", cohort_id: "a", contact_email: "inv@example.com", participant_name: "Maya Chen", status: "paid" },
        { id: "e2", cohort_id: "a", contact_email: "walk@example.com", participant_name: "Ivy Stone", status: "paid" },
        { id: "e3", cohort_id: "b", contact_email: "walk2@example.com", participant_name: "Omar Aziz", status: "paid" },
        { id: "e4", cohort_id: "b", contact_email: "test@example.com", participant_name: "Tess", status: "test_paid" },
      ],
    });
    const counts = await paidSeatsByCohort(["a", "b"]);
    check("\"x/y paid to run\": the invited player and the walk-in are 2; a block of walk-ins alone is 1", counts.get("a") === 2 && counts.get("b") === 1, [...counts]);
    const list = read("src/app/api/admin/cohorts/route.ts");
    const detail = read("src/app/api/admin/cohorts/[id]/route.ts");
    check("the coach's list and the block's page read that count", list.includes("await paidSeatsByCohort(ids)") && detail.includes("paidCount: members.length") && detail.includes("paidPlayers: members.map("));
  }

  console.log("Two siblings on separate invites: marking one paid counts one");
  {
    setMigrated(true);
    const invite = (id: string, name: string, at: string) => ({
      id, cohort_id: "sib2", email: "family@example.com", user_id: null, participant_id: null, token: `t-${id}`, status: "invited", invited_at: at, expires_at: inMinutes(600).toISOString(), payment_method: "etransfer", payment_note: name, paid_at: null, player_name: name,
    });
    setTables({
      cohorts: [cohortRow("sib2", { payment_mode: "etransfer", capacity_min: 2 })],
      cohort_invites: [invite("iMaya", "Maya Chen", "2026-11-28T10:00:00.000Z"), invite("iLeo", "Leo Chen", "2026-11-28T10:01:00.000Z")],
      enrollments: [
        { id: "eMaya", cohort_id: "sib2", contact_email: "Family@example.com", participant_name: "Maya Chen", status: "pending", user_id: null },
        { id: "eLeo", cohort_id: "sib2", contact_email: "family@example.com", participant_name: "Leo Chen", status: "pending", user_id: null },
      ],
      cohort_sessions: [], assessment_bookings: [], seat_holds: [],
    });
    const status = (id: string) => rowsOf("enrollments").find((r) => r.id === id)?.status;
    const first = await quiet(() => adminMarkInvitePaid("sib2", "iMaya", "received"));
    check("the marked child's sign-up row reads paid, the sibling's stays pending", first.ok && status("eMaya") === "paid" && status("eLeo") === "pending", [status("eMaya"), status("eLeo")]);
    check("one of two siblings marked paid counts 1", (await paidSeatsIn("sib2")) === 1);
    const one = await quiet(() => cohortMembers("sib2"));
    check("…and only that child is on the confirm and Cancel lists", one.map((m) => m.participantName).join() === "Maya Chen", one);
    check("…so a block that needs two is not confirmed, and has no class dates", rowsOf("cohorts")[0].status === "inviting" && rowsOf("cohort_sessions").length === 0);
    const second = await quiet(() => adminMarkInvitePaid("sib2", "iLeo", null));
    check("both marked paid count 2, and the block confirms with its dates", second.ok && status("eLeo") === "paid" && (await paidSeatsIn("sib2")) === 2 && rowsOf("cohorts")[0].status === "confirmed" && rowsOf("cohort_sessions").length === 6);
    const undo = await quiet(() => adminMarkInviteUnpaid("sib2", "iLeo"));
    check("taking one mark back moves only that child's row", undo.ok && status("eLeo") === "pending" && status("eMaya") === "paid" && (await paidSeatsIn("sib2")) === 1);

    const rows = [{ id: "a", participant_name: "Maya Chen" }, { id: "b", participant_name: "Leo Chen" }];
    check("plan: a named invite moves its player's rows only, on the Sheet too, in the name the row has", JSON.stringify(inviteRowPlan({ namesStored: true, seatName: " maya  chen ", rows })) === JSON.stringify({ ids: ["a"], sheet: { name: "Maya Chen" } }));
    check("plan: an invite that names nobody moves no row: a leftover row can be a sibling's", JSON.stringify(inviteRowPlan({ namesStored: true, seatName: null, rows: [rows[0]] })) === JSON.stringify({ ids: [], sheet: "none" }));
    check("plan: a named invite with no row in its player's name moves none, in the database and on the Sheet", JSON.stringify(inviteRowPlan({ namesStored: true, seatName: "Leo Chen", rows: [rows[0]] })) === JSON.stringify({ ids: [], sheet: "none" }));
    check("plan: before migration 0014 every row for the email moves, as it did", JSON.stringify(inviteRowPlan({ namesStored: false, seatName: null, rows })) === JSON.stringify({ ids: ["a", "b"], sheet: "all" }));
    const snapshot = { header: ["cohort_id", "participant_name", "contact_email", "status", "participant_id"], rows: [["sib2", "Maya Chen", "family@example.com", "pending_etransfer", ""], ["sib2", "Leo Chen", "family@example.com", "pending_etransfer", ""]] };
    check("the Sheet flip by name moves one child's row", enrollmentRowsToFlip(snapshot, { cohortId: "sib2", email: "family@example.com", from: ["pending_etransfer"], playerName: "leo chen" }).join() === "3");
    check("…and without a name it moves both, as before", enrollmentRowsToFlip(snapshot, { cohortId: "sib2", email: "family@example.com", from: ["pending_etransfer"] }).join() === "2,3");

    const coachMarked = { email: "family@example.com", status: "paid", playerName: "Maya Chen" };
    const siblingWalkIn = { contact_email: "family@example.com", participant_name: "Leo Chen", status: "paid" };
    check("a coach-marked invite with no row plus a sibling's walk-in row counts 2", paidSeatCount([coachMarked], [siblingWalkIn]) === 2 && paidSeatList([coachMarked], [siblingWalkIn]).map((s) => s.participantName).sort().join() === "Leo Chen,Maya Chen");
    check("…and an invite that names nobody is still one of the paid rows, not a seat more", paidSeatCount([{ email: "family@example.com", status: "paid" }], [siblingWalkIn]) === 1);
  }

  console.log("An open invitation holds its spot");
  {
    const invitation = (id: string, email: string, over: Record<string, unknown> = {}) => ({
      id, cohort_id: "inv", email, user_id: null, participant_id: null, token: `t-${id}`, status: "invited", invited_at: "2026-11-29T10:00:00.000Z", expires_at: inMinutes(600).toISOString(), payment_method: null, payment_note: null, paid_at: null, player_name: null, ...over,
    });
    setTables({ cohorts: [cohortRow("inv", { capacity_max: 2 })], cohort_invites: [invitation("i1", "invited@example.com")], enrollments: [], seat_holds: [] });
    const claimFor = (email: string, key: string, paidSeats = 1) =>
      holdSeatsForPayment(seatHoldStore, { cohortId: "inv", email, kind: "card", seatKeys: [key], capacityMax: 2, paidSeats, expiresAt: inMinutes(35) });
    // Capacity 2, one paid, one open invitation: nothing is open.
    const held = await readHeldSeats(["inv"]);
    check("the cards and the sign-up page count the invitation as a held spot", held?.inv === 1 && seatsFromSnapshot(sheet("inv", 1), "inv", 2, held?.inv ?? 0) === 0);
    const walkIn = await claimFor("walkin@example.com", "n:walk");
    check("a walk-in is refused the spot, and told an invited player holds it", walkIn.status === "taken" && walkIn.by === "invite");
    check("the invited player's own page does not count their invitation against them", (await readHeldSeats(["inv"], [], { inviteIds: ["i1"] }))?.inv === 0 && (await readHeldSeats(["inv"], [], { email: "Invited@example.com" }))?.inv === 0);
    const invited = await claimFor("invited@example.com", "n:kid");
    check("the invited player is never refused by it", invited.status === "held");
    if (invited.status === "held") await linkSeatHold(invited.seats[0].id, { inviteId: "i1" });
    check("an invitation with a live hold tied to it counts once", (await readHeldSeats(["inv"]))?.inv === 1);

    setTables({ cohorts: [cohortRow("inv", { capacity_max: 2 })], cohort_invites: [invitation("i1", "invited@example.com", { expires_at: inMinutes(-1).toISOString() }), invitation("i2", "no@example.com", { status: "declined" })], enrollments: [], seat_holds: [] });
    check("a lapsed or declined invitation holds nothing", (await readHeldSeats(["inv"]))?.inv === 0 && (await claimFor("walkin@example.com", "n:walk")).status === "held");
    setTables({ cohorts: [cohortRow("inv", { capacity_max: 2 })], cohort_invites: [invitation("i1", "invited@example.com", { status: "paid", player_name: "Kid" })], enrollments: [], seat_holds: [] });
    check("a paid invitation is a paid seat, counted once, not a held one", (await readHeldSeats(["inv"]))?.inv === 0 && (await paidSeatsIn("inv")) === 1);
    const open = [invitation("a", "x@example.com"), invitation("b", "y@example.com", { expires_at: inMinutes(-1).toISOString() })] as never[];
    check("the rule: only invitations still inside their hold", invitedSpots(open, [], "inv", new Date()).length === 1);
  }

  console.log("The paid count is read inside the seat lock");
  {
    // The caller's count (the Sheet) says nobody has paid: a flip failed, or the webhook is late.
    setTables({ cohorts: [cohortRow("lock", { capacity_max: 2 })], cohort_invites: [{ id: "p", cohort_id: "lock", email: "a@example.com", status: "paid", user_id: null, participant_id: null, player_name: "Maya Chen", expires_at: inMinutes(600).toISOString() }], enrollments: [{ id: "e", cohort_id: "lock", contact_email: "b@example.com", participant_name: "Ivy Stone", status: "paid" }], seat_holds: [] });
    const stale = await holdSeatsForPayment(seatHoldStore, { cohortId: "lock", email: "c@example.com", kind: "card", seatKeys: ["n:new"], capacityMax: 2, paidSeats: 0, expiresAt: inMinutes(35) });
    check("two paid seats on record fill a group of two, whatever the caller counted", stale.status === "taken" && stale.by === "payment");
    const sql = read("supabase/migrations/0014_seat_holds.sql");
    check("the function counts paid seats itself, after taking the lock, and goes by the larger", sql.indexOf("pg_advisory_xact_lock(") < sql.indexOf("into v_db_paid") && sql.includes("v_paid := greatest(p_paid, v_db_paid, 0);") && sql.includes("if v_paid + v_others + v_invited + v_want > p_capacity then"));
    check("…and the invited spots: one per player, only up to the free seats, less the payer's own", sql.includes("limit greatest(p_capacity - v_paid - v_others, 0)") && sql.includes("group by lower(trim(i.email)), i.participant_id") && sql.includes("v_invited := v_invited - v_own_id - least(v_own, greatest(v_want - v_own_id, 0));") && sql.includes("p_invite_ids  uuid[] default null"));
  }

  console.log("More invitations than free seats never lock the invited players out");
  {
    const invitation = (cohort: string, id: string, email: string, minute: number, over: Record<string, unknown> = {}) => ({
      id, cohort_id: cohort, email, user_id: null, participant_id: null, token: `t-${id}`, status: "invited", invited_at: `2026-11-29T10:0${minute}:00.000Z`, expires_at: inMinutes(600).toISOString(), payment_method: null, payment_note: null, paid_at: null, player_name: null, ...over,
    });
    const three = (cohort: string) => [invitation(cohort, `${cohort}-a`, "a@example.com", 1), invitation(cohort, `${cohort}-b`, "b@example.com", 2), invitation(cohort, `${cohort}-c`, "c@example.com", 3)];
    const paidRows = (cohort: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${cohort}-e${i}`, cohort_id: cohort, contact_email: `paid${i}@example.com`, participant_name: `Paid ${i}`, status: "paid" }));
    // Capacity 2 with three open invitations; and 4 paid of 6 with three.
    for (const [cohort, capacity, paid] of [["two", 2, 0], ["six", 6, 4]] as const) {
      setTables({ cohorts: [cohortRow(cohort, { capacity_max: capacity })], cohort_invites: three(cohort), enrollments: paidRows(cohort, paid), seat_holds: [] });
      const claimFor = (email: string) =>
        holdSeatsForPayment(seatHoldStore, { cohortId: cohort, email, kind: "card", seatKeys: [`n:${email}`], capacityMax: capacity, paidSeats: paid, expiresAt: inMinutes(35) });
      const left = async (own: { email?: string } = {}) => seatsFromSnapshot(sheet(cohort, paid), cohort, capacity, (await readHeldDetail([cohort], [], own))?.[cohort] ?? 0);
      const label = `${paid} paid of ${capacity}, three invitations`;
      check(`${label}: a visitor sees no open spot`, (await left()) === 0);
      check(`${label}: the first two invited players each see their spot`, (await left({ email: "a@example.com" })) === 1 && (await left({ email: "b@example.com" })) === 1);
      check(`${label}: the third, invited beyond the free seats, holds nothing`, (await left({ email: "c@example.com" })) === 0);
      const third = await claimFor("c@example.com");
      const walkIn = await claimFor("walkin@example.com");
      check(`${label}: the third and a walk-in are refused`, third.status === "taken" && third.by === "invite" && walkIn.status === "taken");
      const first = await claimFor("a@example.com");
      const second = await claimFor("b@example.com");
      check(`${label}: the first two are never refused by the extra invitation`, first.status === "held" && second.status === "held", [first.status, second.status]);
    }

    // The invited player types a different email, holding the invitation's link.
    setTables({ cohorts: [cohortRow("link", { capacity_max: 1 })], cohort_invites: [invitation("link", "i-link", "parent@example.com", 1), invitation("link", "i-again", "parent@example.com", 2)], enrollments: [], seat_holds: [] });
    const claim = (inviteIds: string[]) =>
      holdSeatsForPayment(seatHoldStore, { cohortId: "link", email: "typed.other@example.com", kind: "card", seatKeys: ["n:kid"], capacityMax: 1, paidSeats: 0, expiresAt: inMinutes(35), inviteIds });
    check("two invitations to one email and player are one held spot", (await readHeldSeats(["link"]))?.link === 1);
    const stranger = await claim([]);
    check("another email without the link is refused the invited spot", stranger.status === "taken" && stranger.by === "invite");
    const invitee = await claim(["i-again"]);
    check("an invitee under a different email is never refused by their own invitation", invitee.status === "held");
    const checkout = read("src/app/api/checkout/route.ts");
    const etransfer = read("src/app/api/enroll/etransfer/route.ts");
    check("both payment routes hand the claim the invitation whose link the payer holds", checkout.includes("inviteIds: inviteId ? [inviteId] : [],") && etransfer.includes("const linkInvite = claimedInvite(gate.lookup);") && /const serves = await inviteIsForPlayer\(\s+linkInvite,/.test(etransfer) && etransfer.includes("const claimedInviteId = linkInvite && linkPlayer >= 0 ? linkInvite.id : null;") && etransfer.includes("inviteIds: claimedInviteId ? [claimedInviteId] : [],"));
    // Backlog #108: the claim itself ties the hold to the invitation; the route's second write is gone.
    check("a card checkout's hold stands for the invitation while they pay, tied by the claim itself", rowsOf("seat_holds").some((h) => h.status === "held" && h.invite_id === "i-again") && !checkout.includes("linkSeatHold("));
    // A family paying by card under the invited email: the hold is the spot, counted once.
    setTables({ cohorts: [cohortRow("once", { capacity_max: 2 })], cohort_invites: [invitation("once", "i-once", "parent@example.com", 1)], enrollments: [], seat_holds: [] });
    await holdSeatsForPayment(seatHoldStore, { cohortId: "once", email: "parent@example.com", kind: "card", seatKeys: ["n:kid"], capacityMax: 2, paidSeats: 0, expiresAt: inMinutes(35) });
    check("an invited family paying by card holds one spot, not two", (await readHeldSeats(["once"]))?.once === 1 && seatsFromSnapshot(sheet("once", 0), "once", 2, (await readHeldDetail(["once"]))?.once ?? 0) === 1);
  }

  console.log("The coach cannot invite beyond the free seats");
  {
    const open = { id: "i-open", cohort_id: "adm", email: "held@example.com", user_id: null, participant_id: null, token: "t-open", status: "invited", invited_at: "2026-11-29T10:00:00.000Z", expires_at: inMinutes(600).toISOString(), payment_method: null, payment_note: null, paid_at: null, player_name: null };
    const tables = () => ({ cohorts: [cohortRow("adm", { capacity_max: 3 })], cohort_invites: [{ ...open }], enrollments: [{ id: "e1", cohort_id: "adm", contact_email: "paid@example.com", participant_name: "Ivy Stone", status: "paid" }], seat_holds: [], participants: [], assessment_bookings: [] });
    // Capacity 3: one paid, one invited spot held, one free.
    setTables(tables());
    const two = await quiet(() => createInvites("adm", ["x@example.com", "y@example.com"]));
    check("with one spot free, one of two invitations goes out", two.sent === 1 && rowsOf("cohort_invites").length === 2 && rowsOf("cohort_invites").some((r) => r.email === "x@example.com"));
    check("…and the coach is told who was not invited, that the player just invited took the last spot, and a step they can take", two.errors.includes("Not invited: y@example.com. The player you just invited took the last free spot. Invite this player again when a spot opens."), two.errors);
    const none = await quiet(() => createInvites("adm", ["z@example.com"]));
    check("with no spot free, none goes out", none.sent === 0 && rowsOf("cohort_invites").length === 2 && none.errors.includes("Not invited: z@example.com. This group has no free spots. Invite this player again when a spot opens."), none.errors);
    const again = await quiet(() => createInvites("adm", ["held@example.com"]));
    check("a second invitation to a player who already holds one still goes out, and holds no second spot", again.sent === 1 && (await readHeldSeats(["adm"]))?.adm === 2);
    check("the words for more than one", inviteRoomRefusal(2, ["Leo Park", "c@example.com"]) === "Not invited: Leo Park, c@example.com. The 2 players you just invited took the last free spots. Invite them again when a spot opens.");
    check("it points to no spot that is gone and to no step the block's page lacks", [inviteRoomRefusal(0, ["a"]), inviteRoomRefusal(1, ["a"]), inviteRoomRefusal(3, ["a", "b"])].every((line) => !/capacity|invite up to|invite \d/i.test(line)));
    const actions = read("src/lib/cohortActions.ts");
    check("players ticked by name go through the same check", /export async function createInvitesForParticipants\([\s\S]*?const result = await createInvites\(cohortId, emails, pairedIds\);/.test(actions));
    // Before the migration an invitation holds nothing in the count, and none is refused.
    setMigrated(false);
    const before = tables();
    setTables({ ...before, cohort_invites: before.cohort_invites.map((row) => Object.fromEntries(Object.entries(row).filter(([column]) => column !== "player_name"))) });
    const asToday = await quiet(() => createInvites("adm", ["x@example.com", "y@example.com"]));
    check("before migration 0014 both go out, as today", asToday.sent === 2 && !asToday.errors.some((e) => e.startsWith("Not invited")));
    setMigrated(true);
  }

  console.log("A paid mark on an invite from before the name was kept, and a name typed another way");
  {
    // Before 0014 the player's name lived in the note only (player_name is null on those rows).
    const old = (id: string, name: string, minute: number) => ({ id, cohort_id: "old", email: "family@example.com", user_id: null, participant_id: null, token: `t-${id}`, status: "invited", invited_at: `2026-11-20T10:0${minute}:00.000Z`, expires_at: inMinutes(600).toISOString(), payment_method: "etransfer", payment_note: name, paid_at: null, player_name: null });
    setTables({
      cohorts: [cohortRow("old", { payment_mode: "etransfer", capacity_min: 2 })],
      cohort_invites: [old("oMaya", "Maya Chen", 1), old("oLeo", "Leo Chen", 2)],
      enrollments: [
        { id: "eMaya", cohort_id: "old", contact_email: "family@example.com", participant_name: "Maya Chen", status: "pending", user_id: null },
        { id: "eLeo", cohort_id: "old", contact_email: "family@example.com", participant_name: "Leo Chen", status: "pending", user_id: null },
      ],
      cohort_sessions: [], assessment_bookings: [], seat_holds: [], participants: [],
    });
    const status = (id: string) => rowsOf("enrollments").find((r) => r.id === id)?.status;
    const marked = await quiet(() => adminMarkInvitePaid("old", "oMaya", "received Dec 1"));
    check("the note finds the child's row: hers reads paid, her sibling's stays pending", marked.ok && status("eMaya") === "paid" && status("eLeo") === "pending", [status("eMaya"), status("eLeo")]);
    check("…and the paid seat counts once", (await paidSeatsIn("old")) === 1 && rowsOf("cohorts")[0].status === "inviting");

    // Leo's invite is marked paid; the only pending row under the email is his sister's, a walk-in no invite names.
    const named = (id: string, name: string | null) => ({ id, cohort_id: "walkrow", email: "family@example.com", user_id: null, participant_id: null, token: `t-${id}`, status: "invited", invited_at: "2026-11-29T10:00:00.000Z", expires_at: inMinutes(600).toISOString(), payment_method: "etransfer", payment_note: null, paid_at: null, player_name: name });
    const walkRow = (name: string) => ({ id: "eRow", cohort_id: "walkrow", contact_email: "family@example.com", participant_name: name, status: "pending", user_id: null });
    const setUp = (invite: ReturnType<typeof named>, row: ReturnType<typeof walkRow>, capacity = 6) =>
      setTables({ cohorts: [cohortRow("walkrow", { payment_mode: "etransfer", capacity_min: 2, capacity_max: capacity })], cohort_invites: [invite], enrollments: [row], cohort_sessions: [], assessment_bookings: [], seat_holds: [], participants: [] });
    const rowStatus = () => rowsOf("enrollments")[0].status;

    setUp(named("iLeo", "Leo Chen"), walkRow("Maya Chen"));
    const leo = await quiet(() => adminMarkInvitePaid("walkrow", "iLeo", null));
    check("Leo marked paid beside Maya's pending walk-in row leaves Maya pending", leo.ok && rowStatus() === "pending");
    const listed = await quiet(() => cohortMembers("walkrow"));
    check("…the count is 1, only Leo is listed as paid, and the block is not confirmed", (await paidSeatsIn("walkrow")) === 1 && listed.map((m) => m.participantName).join() === "Leo Chen" && rowsOf("cohorts")[0].status === "inviting");

    // The family typed "Leonardo Chen" on the sign-up; the invite names "Leo Chen".
    setUp(named("iLeo", "Leo Chen"), walkRow("Leonardo Chen"), 1);
    const typedOther = await quiet(() => adminMarkInvitePaid("walkrow", "iLeo", null));
    check("a row typed another way than the invite's name stays unmoved, and the count is 1", typedOther.ok && rowStatus() === "pending" && (await paidSeatsIn("walkrow")) === 1);
    const oneSeat = (await readHeldDetail(["walkrow"]))?.walkrow ?? null;
    const refused = await holdSeatsForPayment(seatHoldStore, { cohortId: "walkrow", email: "new@example.com", kind: "etransfer", seatKeys: ["n:new"], capacityMax: 1, paidSeats: 0, expiresAt: inMinutes(600) });
    check("…and the cards and the claim agree: the one seat is paid, through the invite", oneSeat?.paidOnRecord === 1 && seatsFromSnapshot(sheet("walkrow", 0), "walkrow", 1, oneSeat) === 0 && blockSeatsFromSnapshot([{ id: "walkrow", capacityMax: 1 }], sheet("walkrow", 0), { walkrow: oneSeat! }).walkrow === 0 && refused.status === "taken");

    // An invitation sent to the email alone names nobody: the same sibling's row, the same rule.
    setUp(named("iAny", null), walkRow("Maya Chen"));
    const unnamed = await quiet(() => adminMarkInvitePaid("walkrow", "iAny", null));
    check("an invite that names nobody leaves a row under the email alone too, and counts once", unnamed.ok && rowStatus() === "pending" && (await paidSeatsIn("walkrow")) === 1);
    const tab = { header: ["cohort_id", "participant_name", "contact_email", "status", "participant_id"], rows: [["old", "Maya C.", "family@example.com", "pending_etransfer", ""], ["old", "Leo Chen", "family@example.com", "pending_etransfer", ""]] };
    check("the Sheet flip by name moves only the row in that name", enrollmentRowsToFlip(tab, { cohortId: "old", email: "family@example.com", from: ["pending_etransfer"], playerName: "Leo Chen" }).join() === "3" && enrollmentRowsToFlip(tab, { cohortId: "old", email: "family@example.com", from: ["pending_etransfer"], playerName: "Maya Chen" }).length === 0);

    // A paid seat the Sheet has no row for (the coach marked an invite paid): the cards count it as the claim does.
    setTables({ cohorts: [cohortRow("same", { capacity_max: 2 })], cohort_invites: [{ id: "p1", cohort_id: "same", email: "a@example.com", user_id: null, participant_id: null, status: "paid", invited_at: "2026-11-20T10:00:00.000Z", expires_at: inMinutes(600).toISOString(), player_name: "Maya Chen" }], enrollments: [{ id: "e1", cohort_id: "same", contact_email: "b@example.com", participant_name: "Ivy Stone", status: "paid" }], seat_holds: [], participants: [] });
    const held = (await readHeldDetail(["same"]))?.same ?? null;
    const emptySheet = sheet("same", 0);
    const claim = await holdSeatsForPayment(seatHoldStore, { cohortId: "same", email: "c@example.com", kind: "card", seatKeys: ["n:new"], capacityMax: 2, paidSeats: 0, expiresAt: inMinutes(35) });
    check("the card and the claim count the same paid seats: no spot shown that the claim refuses", held?.paidOnRecord === 2 && seatsFromSnapshot(emptySheet, "same", 2, held) === 0 && blockSeatsFromSnapshot([{ id: "same", capacityMax: 2 }], emptySheet, { same: held! }).same === 0 && claim.status === "taken");
    check("the Sheet's paid rows still count when they are the larger", seatsFromSnapshot(sheet("same", 2), "same", 3, { paying: 0, invited: [], paidOnRecord: 1 }) === 1);
  }

  console.log("The dashboard's \"Open at your level\" uses the shared seat count");
  {
    setTables({ cohorts: [cohortRow("lvl", { capacity_max: 2 }), cohortRow("room", { capacity_max: 3 })], cohort_invites: [{ id: "i1", cohort_id: "lvl", email: "invited@example.com", user_id: null, participant_id: null, status: "invited", invited_at: "2026-11-29T10:00:00.000Z", expires_at: inMinutes(600).toISOString(), player_name: null }], enrollments: [], seat_holds: [], participants: [] });
    const cohorts = [{ id: "lvl", capacityMax: 2 }, { id: "room", capacityMax: 3 }];
    const snap = { header: ["submitted_at", "cohort_id", "contact_email", "status"], rows: [["", "lvl", "p@example.com", "paid"], ["", "room", "q@example.com", "paid"]] };
    const held = await readHeldDetail(["lvl", "room"]);
    check("on paid rows alone both groups were listed", cohortsWithSeats(cohorts, snap).map((c) => c.id).join() === "lvl,room");
    check("with the shared count, the group whose last spot an invited player holds is not", cohortsWithSeats(cohorts, snap, held).map((c) => c.id).join() === "room");
    const db = read("src/lib/cohortsDb.ts");
    check("the dashboard's list reads the held seats and hands them to that count", db.includes("const held = await readHeldDetail(matching.map((m) => m.cohort.id));") && db.includes("cohortsWithSeats(matching.map((m) => m.cohort), sheet.snapshot, held)"));
  }

  // ─── 3. One $20, once ──────────────────────────────────────────────────────
  const booking = (id: string, over: Partial<CreditBooking> = {}): CreditBooking & Record<string, unknown> => ({
    id, user_id: "u1", participant_id: null, email: "parent@example.com", name: "Parent", status: "completed", paid: true, credit_status: "unused", created_at: "2026-11-10T00:00:00.000Z", ...over,
  });

  console.log("Two open checkouts and one $20");
  {
    const X = "11111111-1111-4111-8111-111111111111";
    setTables({ assessment_bookings: [booking(X, { participant_id: "pA" })], seat_holds: [] });
    const [first] = await creditsForSeats({ accountId: "u1", seats: ["pA"] });
    check("the first checkout is offered the $20", first?.bookingId === X);
    const one = await holdSeatsForPayment(seatHoldStore, { cohortId: "c1", email: "parent@example.com", kind: "card", seatKeys: ["p:pA"], creditBookingIds: [X], capacityMax: 6, paidSeats: 0, expiresAt: inMinutes(35) });
    check("…and its hold reserves it", one.status === "held" && one.seats[0].creditBookingId === X);

    // A second checkout for the same player in another group, opened before the first is paid.
    const reserved = await readReservedCredits({ exceptSeats: { cohortId: "c2", email: "parent@example.com", seatKeys: ["p:pA"] } });
    const [second] = await creditsForSeats({ accountId: "u1", seats: ["pA"], claimed: reserved });
    check("the second open checkout is not offered the same $20", reserved.join() === X && second === null);
    // Both decided at the same moment, before either hold existed: the claim itself drops it.
    const race = await holdSeatsForPayment(seatHoldStore, { cohortId: "c2", email: "parent@example.com", kind: "card", seatKeys: ["p:pA"], creditBookingIds: [X], capacityMax: 6, paidSeats: 0, expiresAt: inMinutes(35) });
    check("…and at the very same moment, its hold comes back without it", race.status === "held" && race.seats[0].creditBookingId === null);
    check("before holds, both checkouts were offered it (the hole)", (await creditsForSeats({ accountId: "u1", seats: ["pA"] }))[0]?.bookingId === X);
    // The first checkout's own retry keeps its $20.
    const own = await readReservedCredits({ exceptSeats: { cohortId: "c1", email: "parent@example.com", seatKeys: ["p:pA"] } });
    check("the first checkout's own retry still has it", own.length === 0);
    // The first one ran out of time: the $20 is free again.
    for (const h of rowsOf("seat_holds")) if (h.cohort_id === "c1") h.expires_at = inMinutes(-1).toISOString();
    check("a reservation that ran out is nobody's", (await readReservedCredits()).length === 0);
  }

  console.log("Separately invited siblings and one account $20");
  {
    const X = "22222222-2222-4222-8222-222222222222";
    const invite = (id: string, participant: string, invitedAt: string, over: Record<string, unknown> = {}) => ({
      id, cohort_id: "sib", email: "parent@example.com", user_id: "u1", participant_id: participant, token: `t-${id}`, status: "invited", invited_at: invitedAt, expires_at: inMinutes(60 * 24).toISOString(), payment_method: null, payment_note: null, paid_at: null, player_name: null, ...over,
    });
    setTables({
      cohorts: [cohortRow("sib", { payment_mode: "etransfer" })],
      cohort_invites: [invite("iA", "pA", "2026-11-28T10:00:00.000Z"), invite("iB", "pB", "2026-11-28T10:05:00.000Z")],
      // Linked to the account, to no player: it comes off once, for one player.
      assessment_bookings: [booking(X)],
      seat_holds: [],
    });
    const cohort = (await getCohortById("sib"))!;
    const [a, b] = rowsOf("cohort_invites") as unknown as InviteRow[];
    const dueA = await inviteAmountDue(a, cohort);
    const dueB = await inviteAmountDue(b, cohort);
    check("the $20 is quoted to one sibling, the one invited first", dueA.amountDueCents === PRICE - 2000 && dueA.creditBookingId === X, dueA);
    check("…and not to the other", dueB.amountDueCents === PRICE && dueB.creditBookingId === null, dueB);
    check("before, each was quoted it (the rule alone gives it to whoever asks)", decideCredits({ accountId: "u1", seats: ["pB"], bookings: [booking(X)] })[0]?.bookingId === X);

    // The first sibling's invitation lapses: the $20 passes to the other.
    rowsOf("cohort_invites")[0].expires_at = inMinutes(-5).toISOString();
    check("when the first invitation's hold runs out, the other is quoted it", (await inviteAmountDue(b, cohort)).amountDueCents === PRICE - 2000);
    rowsOf("cohort_invites")[0].expires_at = inMinutes(600).toISOString();

    // A player's own $20 stays theirs, whatever the order.
    rowsOf("assessment_bookings").push(booking("33333333-3333-4333-8333-333333333333", { participant_id: "pB", created_at: "2026-11-11T00:00:00.000Z" }));
    const ownB = await inviteAmountDue(b, cohort);
    check("a sibling's own $20 is still theirs", ownB.creditBookingId === "33333333-3333-4333-8333-333333333333" && (await inviteAmountDue(a, cohort)).creditBookingId === X);

    const open = [
      { id: "2", participant_id: "pB", status: "invited", invited_at: "2026-11-28T10:05:00.000Z", expires_at: inMinutes(60).toISOString() },
      { id: "1", participant_id: "pA", status: "invited", invited_at: "2026-11-28T10:00:00.000Z", expires_at: inMinutes(60).toISOString() },
      { id: "0", participant_id: "pC", status: "paid", invited_at: "2026-11-27T10:00:00.000Z", expires_at: inMinutes(60).toISOString() },
    ];
    check("only open invitations sent earlier come first", invitesAhead(open[0], open, new Date()).map((i) => i.id).join() === "1" && invitesAhead(open[1], open, new Date()).length === 0);
  }

  // ─── 4. Each child matched to their own seat ───────────────────────────────
  console.log("Signed out: each typed player is matched to their own seat");
  {
    setMigrated(true);
    setTables({ cohorts: [cohortRow("et", { payment_mode: "etransfer" })], cohort_invites: [], enrollments: [], assessment_bookings: [], seat_holds: [], cohort_sessions: [] });
    const tap = (name: string, playerIndex = 0, claimedInviteIds: string[] = []) =>
      quiet(() => recordEtransferIntent({ cohortId: "et", contactEmail: "Family@Example.com", participantName: name, participantId: null, inviteToken: null, playerIndex, claimedInviteIds, accountId: null }));

    const maya = await tap("Maya Chen");
    check("the first child gets a seat and the amount", maya.ok && !maya.alreadyPaid && maya.amountCents === PRICE);
    const mayaRow = rowsOf("cohort_invites")[0];
    check("the seat keeps her name apart from the note", mayaRow.player_name === "Maya Chen" && mayaRow.payment_method === "etransfer");

    const mayaAgain = await tap("maya  chen");
    check("the same child sent again lands on her own seat: no second row, not billed twice", mayaAgain.ok && mayaAgain.inviteId === mayaRow.id && rowsOf("cohort_invites").length === 1);

    // The coach marks her paid, with a note.
    const marked = await quiet(() => adminMarkInvitePaid("et", String(mayaRow.id), "received Nov 30, ref 4471"));
    check("the coach's note replaces the note, never the name", marked.ok && mayaRow.status === "paid" && mayaRow.payment_note === "received Nov 30, ref 4471" && mayaRow.player_name === "Maya Chen", mayaRow);

    const mayaAfter = await tap("Maya Chen");
    check("the same child after the coach's note is \"already paid\"", mayaAfter.ok && mayaAfter.alreadyPaid === true && rowsOf("cohort_invites").length === 1);

    const leo = await tap("Leo Chen");
    check("a different child alone is not told \"already paid\": a seat and an amount", leo.ok && leo.alreadyPaid === false && leo.amountCents === PRICE && leo.inviteId !== mayaRow.id);
    check("…on a seat of his own, in his name", rowsOf("cohort_invites").length === 2 && rowsOf("cohort_invites")[1].player_name === "Leo Chen");

    // A household: Leo (still due) first, Maya (paid) second.
    const first = await tap("Leo Chen", 0);
    const second = await tap("Maya Chen", 1, first.ok ? [first.inviteId] : []);
    check("a paid child listed second is not billed again", first.ok && !first.alreadyPaid && second.ok && second.alreadyPaid === true && rowsOf("cohort_invites").length === 2);

    // A third child, with a sibling's unpaid seat on file.
    const sam = await tap("Sam Chen");
    const leoRow = rowsOf("cohort_invites")[1];
    check("an unmatched child does not take a sibling's unpaid seat", sam.ok && sam.inviteId !== leoRow.id && leoRow.player_name === "Leo Chen" && rowsOf("cohort_invites").length === 3);

    // The transfer message names the child still due.
    const outcomes = [mayaAfter, leo].map((r) => (r.ok ? { alreadyPaid: r.alreadyPaid, amountCents: r.amountCents, creditCents: r.creditCents, paidNamesPlayer: r.paidNamesPlayer } : { alreadyPaid: false, amountCents: 0, creditCents: 0 }));
    const tally = etransferTally(outcomes);
    const settled = settledFromAnswer({ alreadyPaid: tally.alreadyPaid, paidPlayers: tally.paidPlayers, paidNamed: tally.paidNamed, dueCents: tally.dueCents, dueCreditCents: tally.dueCreditCents }, 2);
    const details = settled && etransferDetailsStillDue({ cohort: { priceCents: PRICE, label: "Winter A" }, playerNames: ["Maya Chen", "Leo Chen"], settled, recipientEmail: "pay@example.com", signedIn: false });
    check("the transfer message names the child still due, not the one already paid", Boolean(details) && details!.memo.includes("Leo Chen") && !details!.memo.includes("Maya") && details!.amount.startsWith(`$${PRICE / 100}`), details);
    check("…and so does each player's own message", leo.ok && leo.memo.includes("Leo Chen") && !leo.memo.includes("Maya"));
    const route = read("src/app/api/enroll/etransfer/route.ts");
    check("the route's own message is built from the players still due", route.includes("if (!result.alreadyPaid) {\n        dueNames.push(") && route.includes("memo: dueMemo ?? "));

    // An invitation the coach sent to the email alone names nobody: the typed player takes it.
    setTables({ cohorts: [cohortRow("et", { payment_mode: "etransfer" })], cohort_invites: [{ id: "free", cohort_id: "et", email: "family@example.com", user_id: null, participant_id: null, token: "tok", status: "invited", invited_at: "2026-11-29T10:00:00.000Z", expires_at: inMinutes(600).toISOString(), payment_method: null, payment_note: null, paid_at: null, player_name: null }], enrollments: [], assessment_bookings: [], seat_holds: [] });
    const onFree = await tap("Ava Chen");
    check("a seat that names nobody is taken, and takes the player's name", onFree.ok && onFree.inviteId === "free" && rowsOf("cohort_invites")[0].player_name === "Ava Chen" && rowsOf("cohort_invites").length === 1);

    // The rule itself.
    const rows = [
      { id: "paid-maya", status: "paid", player_name: "Maya Chen", payment_note: "received", invited_at: "1" },
      { id: "open-leo", status: "invited", player_name: "Leo Chen", payment_note: "Leo Chen", invited_at: "2" },
      { id: "old-note", status: "invited", player_name: null, payment_note: "Ines Roy", invited_at: "3" },
      { id: "owned", status: "invited", player_name: null, payment_note: null, participant_id: "p9", invited_at: "4" },
    ];
    check("pick: a different child matches nothing here", pickEtransferSeat({ rows, playerName: "Sam Chen" }) === null);
    check("pick: a row from before the name column still matches by its note", pickEtransferSeat({ rows, playerName: "ines roy" })?.id === "old-note");
    check("pick: a seat that names an account's player is never taken by a typed name", pickEtransferSeat({ rows: [rows[3]], playerName: "Anyone" }) === null);
    check("pick: a seat an earlier player on the request landed on is not taken twice", pickEtransferSeat({ rows, playerName: "Leo Chen", claimed: ["open-leo"] }) === null);
    check("pick: no name typed matches no named seat", pickEtransferSeat({ rows, playerName: " " }) === null);
  }

  console.log("Signed in: the participant decides, as before");
  {
    setTables({
      cohorts: [cohortRow("et", { payment_mode: "etransfer" })],
      cohort_invites: [
        { id: "inv-p1", cohort_id: "et", email: "holder@example.com", user_id: "u1", participant_id: "p1", token: "t1", status: "invited", invited_at: "2026-11-29T10:00:00.000Z", expires_at: inMinutes(600).toISOString(), payment_method: null, payment_note: null, paid_at: null, player_name: null },
        { id: "inv-p2", cohort_id: "et", email: "holder@example.com", user_id: "u1", participant_id: "p2", token: "t2", status: "paid", invited_at: "2026-11-29T10:01:00.000Z", expires_at: inMinutes(600).toISOString(), payment_method: "etransfer", payment_note: null, paid_at: "2026-11-30T10:00:00.000Z", player_name: null },
      ],
      enrollments: [], assessment_bookings: [], seat_holds: [],
    });
    const tap = (participantId: string, name: string) =>
      quiet(() => recordEtransferIntent({ cohortId: "et", contactEmail: "holder@example.com", participantName: name, participantId, inviteToken: null, playerIndex: 0, accountId: "u1" }));
    const p1 = await tap("p1", "Kai Holder");
    check("a player with an invitation lands on it", p1.ok && p1.inviteId === "inv-p1" && !p1.alreadyPaid);
    const p2 = await tap("p2", "Kai Holder");
    check("a paid player is \"already paid\" and named, by id whatever the name typed", p2.ok && p2.alreadyPaid && p2.paidNamesPlayer === true && p2.inviteId === "inv-p2");
    const p3 = await tap("p3", "Rae Holder");
    const made = rowsOf("cohort_invites").find((r) => r.id === (p3.ok ? p3.inviteId : ""));
    check("a player with none gets a seat of their own, on the account", p3.ok && !p3.alreadyPaid && made?.participant_id === "p3" && made?.user_id === "u1" && rowsOf("cohort_invites").length === 3);
  }

  // ─── 5. Before the migration runs ──────────────────────────────────────────
  console.log("With migration 0014 not run: as before, and never an error");
  {
    setMigrated(false);
    // Rows as the database holds them today: no player_name column.
    const legacy = (id: string, over: Record<string, unknown>) => ({ id, cohort_id: "et", email: "family@example.com", user_id: null, participant_id: null, token: `t-${id}`, status: "invited", invited_at: "2026-11-29T10:00:00.000Z", expires_at: inMinutes(600).toISOString(), payment_method: "etransfer", payment_note: "Maya Chen", paid_at: null, ...over });
    setTables({ cohorts: [cohortRow("et", { payment_mode: "etransfer" })], cohort_invites: [legacy("old", {})], enrollments: [], assessment_bookings: [] });

    const off = await quiet(() => holdSeatsForPayment(seatHoldStore, { cohortId: "et", email: "a@example.com", kind: "card", seatKeys: ["n:maya"], capacityMax: 6, paidSeats: 5, expiresAt: inMinutes(35) }));
    check("no seat is held: the claim answers \"not set up\", not an error", off.status === "off");
    // Backlog #110: a store that throws is a claim that failed, never "not set up".
    check("a store that throws is not \"not set up\": the claim failed", (await holdSeatsForPayment({ claim: async () => { throw new Error("down"); } }, { cohortId: "et", email: "a@example.com", kind: "card", seatKeys: ["n:x"], capacityMax: 6, paidSeats: 0, expiresAt: inMinutes(35) })).status === "failed");
    check("the pages read no holds", (await quiet(() => readHeldSeats(["et"]))) === null);
    check("…so the count is capacity minus paid, as today", seatsFromSnapshot(sheet("et", 5), "et", 6) === 1 && blockSeatsFromSnapshot([{ id: "et", capacityMax: 6 }], sheet("et", 5), null).et === 1);
    check("no $20 reads reserved", (await quiet(() => readReservedCredits())).length === 0);
    check("the sign-up page says nothing about a hold", signupHoldLine({ holdsOn: false, block: { paymentMode: "card" } }) === null);
    await quiet(async () => {
      await releaseSeatHolds([newId()]);
      await markSeatHoldsPaid([newId()]);
      await linkSeatHold(newId(), { inviteId: newId() });
    });
    check("giving back, marking paid and linking a hold do nothing and throw nothing", true);
    check("the missing table, function and column are read as \"not set up\"", notSetUp({ code: "42P01" }) && notSetUp({ code: "PGRST202" }) && notSetUp({ code: "PGRST204" }) && notSetUp({ code: "42883" }) && !notSetUp({ code: "23505" }) && !notSetUp(null));

    const tap = (name: string, playerIndex = 0) =>
      quiet(() => recordEtransferIntent({ cohortId: "et", contactEmail: "family@example.com", participantName: name, participantId: null, inviteToken: null, playerIndex, accountId: null }));
    check("rows without the name column are told apart", !seatNamesStored(rowsOf("cohort_invites")) && seatNamesStored([{ player_name: null }]));
    const first = await tap("Leo Chen");
    check("the first player lands on the email's newest seat, as today", first.ok && first.inviteId === "old" && rowsOf("cohort_invites").length === 1);
    setTables({ cohorts: [cohortRow("et", { payment_mode: "etransfer" })], cohort_invites: [], enrollments: [], assessment_bookings: [] });
    const fresh = await tap("Leo Chen");
    check("a new seat is still made, without the name column", fresh.ok && !fresh.alreadyPaid && rowsOf("cohort_invites").length === 1 && !("player_name" in rowsOf("cohort_invites")[0]) && rowsOf("cohort_invites")[0].payment_note === "Leo Chen");

    // Paid seats need no new table: walk-ins count before the migration too.
    setTables({ cohorts: [cohortRow("walk", { capacity_min: 1 })], cohort_invites: [], cohort_sessions: [], enrollments: [{ id: "e1", cohort_id: "walk", contact_email: "w@example.com", participant_name: "Ivy", status: "paid" }] });
    await quiet(() => maybeConfirmCohort("walk"));
    check("a walk-in's paid seat still confirms its block", rowsOf("cohorts")[0].status === "confirmed" && rowsOf("cohort_sessions").length === 6);
    setMigrated(true);
  }

  // ─── What the pages say, and the wiring ────────────────────────────────────
  console.log("The sign-up page says how long the spot is held");
  {
    check("a card group: under the payment button", signupHoldLine({ holdsOn: true, block: { paymentMode: "card" } }) === CARD_HOLD_LINE && CARD_HOLD_LINE === "Your spot is held for 30 minutes once you continue to payment.");
    check("an e-transfer group: by its own hold hours, in the button's own words", signupHoldLine({ holdsOn: true, block: { paymentMode: "etransfer", inviteHoldHours: 48 } }) === "Choose \"I've sent the e-transfer\" and your spot is held for 48 hours." && etransferHoldLine(1).endsWith("for 1 hour."));
    check("an invited player: by their invitation's deadline", signupHoldLine({ holdsOn: true, block: { paymentMode: "etransfer" }, invitedUntil: "Fri, Nov 27, 6pm" }) === "Your spot is held until Fri, Nov 27, 6pm.");
    const details = { amount: `$${(PRICE / 100).toFixed(2)} CAD`, breakdown: null, recipientEmail: "pay@example.com", memo: "Leo Chen – Winter A" };
    const withLine = words(renderToStaticMarkup(createElement(EtransferStep, { details, cardOffer: false, submitting: false, onPayByCard: () => {}, holdLine: etransferHoldLine(48) })));
    check("the e-transfer step shows it", withLine.includes("Send an Interac e-transfer with the details below. Choose \"I've sent the e-transfer\" and your spot is held for 48 hours. Once the coach confirms the transfer arrived, you're in, and the confirmation email follows."), withLine);
    const asBefore = words(renderToStaticMarkup(createElement(EtransferStep, { details, cardOffer: false, submitting: false, onPayByCard: () => {} })));
    check("…and reads as it did while holds are not set up", asBefore.includes("Your spot stays held until the coach confirms the transfer arrived. Once it does, you're in"));
    const wizard = read("src/app/enroll/[cohortId]/EnrollWizard.tsx");
    check("a card group shows the line on the step with \"Continue to Payment\"", wizard.includes("{isConsentStep && !etransfer && holdLine && ("));
    const page = read("src/app/enroll/[cohortId]/page.tsx");
    check("the page counts other people's held seats and open invitations, never the visitor's own", page.includes("holdIdsFromCookie((await cookies()).get(SEAT_HOLD_COOKIE)?.value)") && page.includes("readHeldDetail([cohort.id], ownHoldIds, {\n    inviteIds: claimed ? [claimed.id] : [],\n    email: sessionEmail,\n  })") && page.includes("getSeatsRemaining(cohort.id, cohort.capacityMax, heldSeats)"));
    check("full only by held spots: the page says so, and when one comes back", page.includes("? seatHeldGateLine(cohort, heldSeats && heldSeats.paying > 0 ? \"payment\" : \"invite\")") && SEAT_HELD_HEADING === "No open spots right now" && seatHeldGateLine({ paymentMode: "card" }) === "Someone else is paying for the last spot in this group. If they don't finish, the spot opens again within 35 minutes." && seatHeldGateLine({ inviteHoldHours: 48 }, "invite") === "The last spot in this group is held for an invited player. If they don't take it, the spot opens again within 48 hours.");
  }

  console.log("The payment routes hold the seat before anything is created");
  {
    const order = (source: string, ...marks: string[]) => marks.every((m, i) => source.indexOf(m) !== -1 && (i === 0 || source.indexOf(marks[i - 1]) < source.indexOf(m)));
    const checkout = read("src/app/api/checkout/route.ts");
    check("card: the paid count, then the hold, then the rows and the Stripe session", order(checkout, "seatsRefuse(seatsRemaining, players.length)", "holdSeatsForPayment(seatHoldStore", "saveEnrollmentToSupabase(", "createCheckoutSession("));
    check("card: a taken seat is a 409 with the reason, and the try is given back", /if \(hold\.status === "taken"\) \{\s*await ticket\.release\(\);\s*return NextResponse\.json\(\{ error: seatHeldError\(cohort, hold\.by\) \}, \{ status: 409 \}\);/.test(checkout));
    check("card: only the $20s the hold kept come off", checkout.includes("seat && seatOf(i)?.creditBookingId === seat.bookingId ? seat : null") && order(checkout, "holdSeatsForPayment(seatHoldStore", "seat && seatOf(i)?.creditBookingId === seat.bookingId ? seat : null", "seatCreditCents: credits.map((c) => c.cents),"));
    check("card: the checkout carries the holds and closes in time; a failure or a test run gives them back", checkout.includes("seatHoldIds: heldSeatIds,") && checkout.includes("expiresAt: sessionExpiresAt,") && order(checkout, "to: \"test_paid\",", "await releaseCardSeatHolds(heldSeatIds);") && /catch \(err\) \{\s*(\/\/[^\n]*\n\s*)+await giveBackSeatHolds\(heldSeatIds, priorHolds, tiedInviteIds\);/.test(checkout));
    const etransfer = read("src/app/api/enroll/etransfer/route.ts");
    check("e-transfer: the hold, then the invite rows, emails and Sheet", order(etransfer, "seatsRefuse(seatsRemaining, players.length)", "holdSeatsForPayment(seatHoldStore", "recordEtransferIntent(", "setEnrollmentStatusByEmail("));
    check("e-transfer: a paid player's hold goes back; the others are tied to their invite", order(etransfer, "if (result.alreadyPaid) {\n          await releaseSeatHolds([holdId]);", "await linkSeatHold(holdId, {"));
    const hook = read("src/app/api/webhooks/stripe/route.ts");
    check("the webhook settles the holds the checkout carried", hook.includes("const seatHoldIds = csv(session.metadata?.seatHoldIds);") && hook.includes("settleHolds: (ids, paid) => (paid ? markSeatHoldsPaid(ids) : releaseCardSeatHolds(ids)),") && hook.includes("holdIds: seatHoldIds,"));
    const actions = read("src/lib/cohortActions.ts");
    check("a seat marked paid refreshes the cohort pages even when the block does not confirm", order(actions, "if (params.confirm !== false) await maybeConfirmCohort(cohortId);", "if (seatMarkedPaid) revalidateCohortPages();") && hook.includes("await maybeConfirmCohort(cohortId);\n          revalidateCohortPages();"));
    check("the minimum, and a reopened block, count paid seats", actions.includes("if ((await paidSeatsIn(cohortId)) < cohort.capacityMin) return;") && actions.includes("paidSeats: paidSeatsIn,") && read("src/lib/cohortOpening.ts").includes("if (input.paidSeats >= input.capacityMin) return \"confirmed\";"));
    const groupSeats = read("src/lib/groupSeats.ts");
    const programPage = read("src/app/programs/[slug]/page.tsx");
    check("every card reads the held seats with the paid ones", groupSeats.includes("blockSeatsFromSnapshot(blocks, snapshot, await readHeldDetail(") && programPage.includes("heldSeats?.[c.id] ?? 0"));
  }

  console.log("The migration: one file, additive, safe to run twice, never run here");
  {
    const sql = read("supabase/migrations/0014_seat_holds.sql");
    const [body, verify] = sql.split("-- verify:");
    const code = body.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
    check("it creates only what is missing", code.includes("create table if not exists public.seat_holds") && code.includes("add column if not exists player_name") && code.includes("create or replace function public.claim_seat_holds") && (code.match(/create (unique )?index/g) ?? []).length === (code.match(/create (unique )?index if not exists/g) ?? []).length);
    check("it drops, deletes and rewrites nothing", !/\bdrop\b|delete from|\btruncate\b|alter column|\bupdate public\.(?!seat_holds)/i.test(code));
    check("the claim runs under one lock for the group", code.includes("pg_advisory_xact_lock("));
    check("the table is the server's alone", code.includes("enable row level security") && code.includes("revoke all on table public.seat_holds from anon, authenticated") && code.includes("from public, anon, authenticated;") && code.includes("to service_role;"));
    check("it ends with a verify block that reads and writes nothing", Boolean(verify) && /\bselect\b/.test(verify) && !/\b(insert|update|delete|create|alter|drop)\b/i.test(verify.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n")));
    const twin = planSeatClaim([], { cohortId: "c", email: "A@Example.com", kind: "card", seatKeys: ["n:a"], capacityMax: 1, paidSeats: 0, expiresAt: inMinutes(5) }, new Date(), () => "id-1");
    check("its TypeScript twin holds a seat, lowercasing the email as the routes do", twin.held && twin.holds[0].email === "a@example.com" && twin.holds[0].status === "held");
    check("npm test runs this file", npmTestRuns("src/scripts/test-seats-and-counting.ts"));
  }

  if (failed > 0) {
    console.log(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll seats and counting checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
