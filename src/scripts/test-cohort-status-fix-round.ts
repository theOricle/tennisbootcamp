// Run from project root: npx tsx src/scripts/test-cohort-status-fix-round.ts
//
// Pins fix round 96b of backlog #96: no admin action and no payment leaves a
// family's spot on a cohort that is hidden, or whose dates and class times
// changed under them. Points 1 and 4 (Mark paid's two lines) are pinned in
// test-mark-paid-draft.ts; this file holds the rest, by point:
//   2. the seat records count a family mid-payment: a live seat hold, by card
//      or by e-transfer, stops Back to draft, locks the dates and class
//      times, and reopens a cancelled cohort open. The real moveCohortOpening,
//      updateCohort and reopenCohort run on a database held in memory
//      (./stub-seat-db), with the hold taken by the real claim;
//   3. Back to draft and a payment can't pass each other: the payment routes
//      read the cohort again after their claim (closedSinceHold) and Back to
//      draft reads the seats again after its write. Each order the two can
//      fall in is run with the real functions, one placed between the
//      other's steps; whichever goes second sees the other, both may refuse,
//      and no order leaves a held seat on a draft. A cohort that can't be
//      put back is reported as the draft it is;
//   5. "no change" saves as no change: the start date is compared whole and
//      the class slots trimmed, and both are stored trimmed, so what the
//      edit guard compared is what the database holds, seat held or not;
//   6. a direct status change follows the page: Mark running only from
//      confirmed, Mark completed only from confirmed or running, Cancel from
//      any status but cancelled and completed, each a compare-and-set on the
//      status it was read at. The real setCohortStatus runs every pair.
// No network, no Supabase, no Stripe, no inbox. Exits non-zero on any failure.

import "./stub-server-only";
import { rowsOf, setAfterQuery, setMigrated, setReadFailure, setTables, setWriteFailure } from "./stub-seat-db";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DIRECT_MOVE_ERRORS,
  DIRECT_STATUS_ERROR,
  DIRECT_STATUS_FROM,
  EDIT_ERRORS,
  OPENING_ERRORS,
  REOPEN_ERRORS,
  directMoveRefusal,
  lockedChanges,
  runDirectStatus,
  seatHeldOrPaid,
  type SeatRecords,
} from "../lib/cohortOpening";
import { moveCohortOpening, reopenCohort, setCohortStatus, updateCohort } from "../lib/cohortActions";
import { isCohortPublic } from "../lib/cohortVisibility";
import { holdSeatsForPayment, seatKeys, type SeatHoldKind } from "../lib/seatHolds";
import { countLiveSeatHolds, giveBackSeatHolds, releaseSeatHolds, seatHoldStore } from "../lib/seatHoldsDb";
import { closedSinceHold, RECORDS_UNAVAILABLE_ERROR } from "../lib/enrollGate";
import { getCohortById } from "../lib/cohortsDb";
import type { Cohort, CohortDbStatus } from "../types/cohort";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) failed++;
}

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");

/** Run with the console quiet: the functions under test log skipped page refreshes and failed reads. */
async function quiet<T>(run: () => Promise<T>): Promise<T> {
  const saved = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = () => {};
  try {
    return await run();
  } finally {
    Object.assign(console, saved);
  }
}

const SUNDAY = { day: "Sun" as const, start: "16:00", end: "17:00" };
const TIMEOUT = { code: "57014", message: "canceling statement due to statement timeout" };
const NONE: SeatRecords = { inviteStatuses: [], enrollmentStatuses: [], sheetPaidRows: 0 };
const inMinutes = (n: number) => new Date(Date.now() + n * 60 * 1000);

/** A cohort row as Supabase stores it: public, open, first class far ahead. */
function cohortRow(over: Record<string, unknown> = {}) {
  return {
    id: "c",
    program_id: "bootcamps",
    label: "Winter A",
    level_min: null,
    level_max: null,
    location_label: null,
    start_date: "2099-01-04",
    weeks: 6,
    sessions: [SUNDAY],
    price_cents: 21000,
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

/** The database with one cohort and no seat record of any kind. */
function seed(over: Record<string, unknown> = {}, tables: Record<string, Record<string, unknown>[]> = {}) {
  setTables({ cohorts: [cohortRow(over)], cohort_invites: [], enrollments: [], cohort_sessions: [], participants: [], seat_holds: [], ...tables });
}
const cohortNow = () => rowsOf("cohorts")[0];
const liveHolds = () => rowsOf("seat_holds").filter((h) => h.status === "held" && new Date(String(h.expires_at)).getTime() > Date.now());

/**
 * A family with no invitation reaches payment: the real claim the payment
 * routes make (claim_seat_holds, by its twin), for one player. A card hold
 * runs 35 minutes; an e-transfer hold, the cohort's hold hours.
 */
function claimSeat(kind: SeatHoldKind, email = "walkin@example.com") {
  return holdSeatsForPayment(seatHoldStore, {
    cohortId: "c",
    email,
    kind,
    seatKeys: seatKeys([{ name: "Sam Lee" }]),
    capacityMax: 6,
    paidSeats: 0,
    expiresAt: kind === "card" ? inMinutes(35) : inMinutes(48 * 60),
  });
}

async function main() {
  setMigrated(true);

  // ─── 2. The seat records see a family mid-payment ──────────────────────────
  console.log("2. A live seat hold is a seat record: Back to draft, the edit lock and reopen see it");
  {
    check("the rule: a live hold alone is a held seat; none, or the field left out, is not", seatHeldOrPaid({ ...NONE, liveHolds: 1 }) && !seatHeldOrPaid({ ...NONE, liveHolds: 0 }) && !seatHeldOrPaid(NONE));

    for (const kind of ["card", "etransfer"] as const) {
      seed();
      const hold = await claimSeat(kind);
      check(`a walk-in paying by ${kind}: the claim holds the seat, and leaves no invite and no paid row`, hold.status === "held" && liveHolds().length === 1 && rowsOf("cohort_invites").length === 0 && rowsOf("enrollments").length === 0, hold);
      check("…the cohort's live holds count it", (await countLiveSeatHolds("c")) === 1 && (await countLiveSeatHolds("another")) === 0);

      const back = await quiet(() => moveCohortOpening("c", "back_to_draft"));
      check("…Back to draft is refused with its line, and the cohort stays open", !back.ok && back.error === OPENING_ERRORS.seatTaken && cohortNow().status === "inviting", back);

      const moved = await quiet(() => updateCohort("c", { startDate: "2099-01-11", sessions: [{ day: "Sat", start: "12:00", end: "13:00" }] }));
      check("…the dates and class times are locked, and nothing is saved", !moved.ok && moved.error === EDIT_ERRORS.locked(["startDate", "sessions"]) && cohortNow().start_date === "2099-01-04" && JSON.stringify(cohortNow().sessions) === JSON.stringify([SUNDAY]), moved);
      const label = await quiet(() => updateCohort("c", { label: "Winter A, evenings" }));
      check("…a label still saves", label.ok && cohortNow().label === "Winter A, evenings", label);

      seed({ status: "cancelled" });
      await claimSeat(kind);
      const reopened = await quiet(() => reopenCohort("c"));
      check("…and a cancelled cohort reopens open, never a hidden draft", reopened.ok && reopened.status === "inviting" && cohortNow().status === "inviting", reopened);
    }

    // A hold that holds nothing stops nothing.
    const DEAD: [string, Record<string, unknown>][] = [
      ["a hold whose time has run out", { status: "held", expires_at: inMinutes(-1).toISOString() }],
      ["a released hold", { status: "released", expires_at: inMinutes(30).toISOString() }],
    ];
    for (const [name, over] of DEAD) {
      const hold = { id: "h1", cohort_id: "c", email: "walkin@example.com", seat_key: "name:sam lee", kind: "card", paid_at: null, credit_booking_id: null, invite_id: null, ...over };
      seed({}, { seat_holds: [hold] });
      check(`${name} counts for nothing`, (await countLiveSeatHolds("c")) === 0);
      const edit = await quiet(() => updateCohort("c", { startDate: "2099-01-11" }));
      check("…the start date saves", edit.ok && cohortNow().start_date === "2099-01-11", edit);
      const back = await quiet(() => moveCohortOpening("c", "back_to_draft"));
      check("…and the cohort goes back to draft", back.ok && cohortNow().status === "draft", back);
    }
    seed({}, { seat_holds: [{ id: "h2", cohort_id: "other", email: "walkin@example.com", seat_key: "name:sam lee", kind: "card", status: "held", expires_at: inMinutes(30).toISOString(), paid_at: null, credit_booking_id: null, invite_id: null }] });
    const elsewhere = await quiet(() => moveCohortOpening("c", "back_to_draft"));
    check("a live hold in another cohort is not this cohort's: it goes back to draft", elsewhere.ok && cohortNow().status === "draft", elsewhere);
    seed();
    const empty = await quiet(() => moveCohortOpening("c", "back_to_draft"));
    check("with nothing held, no guard refuses: Back to draft moves", empty.ok && cohortNow().status === "draft", empty);

    // The holds can't be read: refused, never guessed as none.
    seed();
    setReadFailure((table) => (table === "seat_holds" ? TIMEOUT : null));
    const count = await quiet(() => countLiveSeatHolds("c"));
    const back = await quiet(() => moveCohortOpening("c", "back_to_draft"));
    const edit = await quiet(() => updateCohort("c", { startDate: "2099-01-11" }));
    const label = await quiet(() => updateCohort("c", { label: "Renamed" }));
    setReadFailure(null);
    check("holds that can't be read are no count at all (null)", count === null);
    check("…Back to draft is refused with its line, the cohort still open", !back.ok && back.error === OPENING_ERRORS.seatsUnread && cohortNow().status === "inviting", back);
    check("…a new start date is refused with its line, nothing saved", !edit.ok && edit.error === EDIT_ERRORS.seatsUnread && cohortNow().start_date === "2099-01-04", edit);
    check("…and a label alone still saves", label.ok && cohortNow().label === "Renamed", label);
    seed({ status: "cancelled" });
    setReadFailure((table) => (table === "seat_holds" ? TIMEOUT : null));
    const reopen = await quiet(() => reopenCohort("c"));
    setReadFailure(null);
    check("…and a reopen is refused, the cohort still cancelled", !reopen.ok && reopen.error === REOPEN_ERRORS.seatsUnread && cohortNow().status === "cancelled", reopen);

    // A database without the table (before migration 0014) counts no holds.
    setMigrated(false);
    seed();
    const before0014 = await quiet(() => countLiveSeatHolds("c"));
    const backBefore = await quiet(() => moveCohortOpening("c", "back_to_draft"));
    setMigrated(true);
    check("a database with no seat_holds table counts no holds, as the sign-up page does: 0, not a refusal", before0014 === 0 && backBefore.ok && cohortNow().status === "draft", backBefore);

    const actions = read("src/lib/cohortActions.ts");
    const seatsAt = actions.indexOf("async function cohortSeatRecords(");
    const seats = actions.slice(seatsAt, actions.indexOf("\n}\n", seatsAt));
    check("the seat records read the live holds, and give none at all when they can't be read", seats.includes("const liveHolds = await countLiveSeatHolds(cohort.id);\n  if (liveHolds === null) return null;") && seats.includes("    liveHolds,\n"));
    check("…one reader serves Back to draft, the edit lock and reopen", (actions.match(/readSeatRecords: cohortSeatRecords,/g) ?? []).length === 3);
  }

  // ─── 3. Back to draft and a payment can't pass each other ──────────────────
  console.log("3. Back to draft and a payment, at the same moment: whichever goes second sees the other");
  {
    // The payment routes' second look, on its own.
    const at = (dbStatus: CohortDbStatus | undefined, over: Partial<Cohort> = {}): Cohort => ({
      id: "c", programId: "bootcamps", locationId: "", label: "Winter A", startDate: "2099-01-04", endDate: "", weeks: 6,
      sessions: [SUNDAY], capacityMin: 3, capacityMax: 6, priceCents: 21000, currency: "CAD", status: "upcoming", visibility: "public", dbStatus, ...over,
    });
    const look = async (readCohort: () => Promise<Cohort | null | undefined>, when?: string) => {
      const done = { gaveBack: 0, ticket: 0 };
      const refusal = await closedSinceHold({ cohortId: "c", readCohort, giveBack: async () => void done.gaveBack++, releaseTicket: async () => void done.ticket++, when });
      return { refusal, ...done };
    };
    for (const status of ["inviting", "confirmed"] as const) {
      const open = await look(async () => at(status));
      check(`the second look: a cohort still ${status} takes the payment, and nothing is given back`, open.refusal === null && open.gaveBack === 0 && open.ticket === 0, open);
    }
    const CLOSED: [string, () => Promise<Cohort | null | undefined>, string?][] = [
      ["a draft", async () => at("draft")],
      ["a cancelled cohort", async () => at("cancelled")],
      ["a running cohort", async () => at("running")],
      ["a completed cohort", async () => at("completed")],
      ["a cohort whose first class has started", async () => at("inviting", { startDate: "2026-12-06" }), "2026-12-06T16:30"],
      ["a cohort that isn't there", async () => undefined],
    ];
    for (const [name, readCohort, when] of CLOSED) {
      const closed = await look(readCohort, when);
      check(`…${name}: refused as the gate refuses a closed cohort, the holds and the try given back once`, closed.refusal?.status === 404 && closed.refusal.error === "Cohort not found." && closed.gaveBack === 1 && closed.ticket === 1, closed);
    }

    {
      // Backlog #110: a read that fails is not a closed cohort. The holds and
      // the try still go back, and the answer is "try again", not "not found".
      const failed = await look(async () => Promise.reject(new Error("unreachable")));
      check("…a cohort that can't be read: the holds and the try given back once, and the records line with a 503", failed.refusal?.status === 503 && failed.refusal.error === RECORDS_UNAVAILABLE_ERROR && failed.gaveBack === 1 && failed.ticket === 1, failed);
    }

    /** One family's payment request, in the routes' own steps: the claim, then the second look. */
    type Payer = { ids: string[]; refusal: { error: string; status: number } | null; ticketBack: boolean; held: boolean };
    const payer = (): Payer => ({ ids: [], refusal: null, ticketBack: false, held: false });
    const claim = async (p: Payer, kind: SeatHoldKind) => {
      const hold = await claimSeat(kind);
      p.held = hold.status === "held";
      if (hold.status === "held") p.ids = hold.seats.map((s) => s.id);
    };
    const secondLook = async (p: Payer, kind: SeatHoldKind) => {
      p.refusal = await closedSinceHold({
        cohortId: "c",
        readCohort: getCohortById,
        // As each route gives back: the card route releases, the e-transfer
        // route gives back holds it took new (none was renewed here).
        giveBack: () => (kind === "card" ? releaseSeatHolds(p.ids) : giveBackSeatHolds(p.ids, [])),
        releaseTicket: async () => void (p.ticketBack = true),
      });
    };
    /** Place steps inside Back to draft: each runs once, right after the query it names. */
    type Moment = "seats read" | "written to draft" | "seats read again";
    function during(steps: Partial<Record<Moment, () => Promise<void> | void>>) {
      let holdReads = 0;
      let busy = false;
      setAfterQuery(async (table, op, payload) => {
        if (busy) return;
        let moment: Moment | null = null;
        if (table === "seat_holds" && op === "select") moment = ++holdReads === 1 ? "seats read" : holdReads === 2 ? "seats read again" : null;
        if (table === "cohorts" && op === "update" && (payload as Record<string, unknown>)?.status === "draft") moment = "written to draft";
        const step = moment ? steps[moment] : undefined;
        if (!step) return;
        busy = true;
        try {
          await step();
        } finally {
          busy = false;
        }
      });
    }
    const backToDraft = async () => {
      const result = await quiet(() => moveCohortOpening("c", "back_to_draft"));
      setAfterQuery(null);
      return result;
    };
    const stranded = () => cohortNow().status === "draft" && liveHolds().length > 0;

    for (const kind of ["card", "etransfer"] as const) {
      // The payment first: its claim and its second look both land between
      // Back to draft's read of the seats and its write.
      seed();
      let p = payer();
      during({ "seats read": async () => { await claim(p, kind); await secondLook(p, kind); } });
      let back = await backToDraft();
      check(`${kind}, the payment first: it goes on (the cohort still read open at its second look)`, p.held && p.refusal === null && !p.ticketBack, p);
      check("…Back to draft sees the hold after its write, puts the cohort back to open, and is refused with the held-seat line", !back.ok && back.error === OPENING_ERRORS.seatTaken && cohortNow().status === "inviting" && liveHolds().length === 1, back);

      // Back to draft first: its write lands before the payment's claim.
      seed();
      p = payer();
      during({ "written to draft": async () => { await claim(p, kind); await secondLook(p, kind); } });
      back = await backToDraft();
      check(`${kind}, Back to draft first: the payment's second look finds a draft and refuses as the gate does`, p.held && p.refusal?.status === 404 && p.refusal.error === "Cohort not found.", p);
      check("…its holds and its try are given back, before any row, coupon or session", liveHolds().length === 0 && rowsOf("seat_holds").every((h) => h.status === "released") && p.ticketBack && rowsOf("cohort_invites").length === 0 && rowsOf("enrollments").length === 0);
      check("…and the move stands: a draft with no seat on it", back.ok && back.status === "draft" && cohortNow().status === "draft" && !stranded(), back);

      // Interleaved: the claim before the write, the second look after it.
      seed();
      p = payer();
      during({ "seats read": () => claim(p, kind), "written to draft": () => secondLook(p, kind) });
      back = await backToDraft();
      check(`${kind}, the claim before the write and the second look after it: the payment is refused and gives back, the draft stands empty`, p.refusal?.status === 404 && back.ok && cohortNow().status === "draft" && liveHolds().length === 0 && !stranded(), { p, back });

      // Interleaved the other way: Back to draft's second read comes before the payment's second look.
      seed();
      p = payer();
      during({ "seats read": () => claim(p, kind) });
      back = await backToDraft();
      await secondLook(p, kind);
      check(`${kind}, the claim before the write, Back to draft's second read first: the cohort is put back and the payment goes on`, !back.ok && back.error === OPENING_ERRORS.seatTaken && p.refusal === null && cohortNow().status === "inviting" && liveHolds().length === 1, { p, back });

      // Both look while the other's step stands: both refuse, nothing is stranded.
      seed();
      p = payer();
      during({ "seats read": () => claim(p, kind), "seats read again": () => secondLook(p, kind) });
      back = await backToDraft();
      check(`${kind}, each looks while the other's step stands: both refuse, which is fine`, !back.ok && back.error === OPENING_ERRORS.seatTaken && p.refusal?.status === 404, { p, back });
      check("…the cohort is open again with no hold left on it: no seat on a draft", cohortNow().status === "inviting" && liveHolds().length === 0 && !stranded());
    }

    // The putting back.
    const PUT_BACK_FAILS = (table: string, op: string, payload: unknown) =>
      table === "cohorts" && op === "update" && (payload as Record<string, unknown>)?.status === "inviting" ? { code: "57014", message: "canceling statement due to statement timeout" } : null;

    seed();
    let p = payer();
    during({ "seats read": () => claim(p, "card") });
    setWriteFailure(PUT_BACK_FAILS);
    let back = await backToDraft();
    setWriteFailure(null);
    check("the cohort can't be put back: the coach is told it is a draft now and to open it again, never that the move went through", !back.ok && back.error === OPENING_ERRORS.seatTakenStillDraft && cohortNow().status === "draft", back);
    check("…the line", OPENING_ERRORS.seatTakenStillDraft === "A player took a seat while this cohort went back to draft. It's a draft now, so open it again.");

    seed();
    during({ "written to draft": () => setReadFailure((table) => (table === "seat_holds" ? TIMEOUT : null)) });
    back = await backToDraft();
    setReadFailure(null);
    check("the seats can't be read again after the write: the cohort is put back to open, and the line says to try again", !back.ok && back.error === OPENING_ERRORS.seatsUnread && cohortNow().status === "inviting", back);

    seed();
    during({ "written to draft": () => setReadFailure((table) => (table === "seat_holds" ? TIMEOUT : null)) });
    setWriteFailure(PUT_BACK_FAILS);
    back = await backToDraft();
    setReadFailure(null);
    setWriteFailure(null);
    check("…and when it can't be put back either: the coach is told it is a draft now", !back.ok && back.error === OPENING_ERRORS.seatsUnreadStillDraft && cohortNow().status === "draft", back);
    check("…the line", OPENING_ERRORS.seatsUnreadStillDraft === "Couldn't check the seats, and this cohort is a draft now. Open it again, then try once more.");
    check("…neither line has a dash, an exclamation mark or filler", [OPENING_ERRORS.seatTakenStillDraft, OPENING_ERRORS.seatsUnreadStillDraft].every((l) => !/[!—–]|really|actually|\bjust\b/i.test(l)));

    // An invitation opened the draft before it could be put back: it is open, and the page's own line says to refresh.
    seed();
    p = payer();
    during({ "seats read": () => claim(p, "card"), "seats read again": () => void (rowsOf("cohorts")[0].status = "inviting") });
    back = await backToDraft();
    check("a cohort something else opened before the putting back: the changed-state line, and it is open with its hold", !back.ok && back.error === OPENING_ERRORS.changed && cohortNow().status === "inviting" && liveHolds().length === 1, back);

    // No hold in the instant: the move goes through as before.
    seed();
    during({});
    back = await backToDraft();
    check("nobody paying: Back to draft goes through as before", back.ok && back.status === "draft" && cohortNow().status === "draft", back);

    // The wiring: each route looks again right after its claim, before anything is created.
    const checkout = read("src/app/api/checkout/route.ts");
    const heldAt = checkout.indexOf('if (hold.status === "held") {');
    const lookAt = checkout.indexOf("await closedSinceHold({");
    check(
      "the card route: the second look follows the claim, before any enrollment row, coupon or Stripe session",
      heldAt > 0 && lookAt > heldAt && lookAt < checkout.indexOf("await saveEnrollmentToSupabase({") && lookAt < checkout.indexOf("await createCheckoutSession({") &&
        checkout.slice(lookAt, lookAt + 500).includes("readCohort: readCohortOrThrow,") && checkout.slice(lookAt, lookAt + 500).includes("const taken = heldSeatIds;\n            heldSeatIds = [];\n            await giveBackSeatHolds(taken, priorHolds, tiedInviteIds);") && checkout.slice(lookAt, lookAt + 500).includes("releaseTicket: () => ticket.release(),") &&
        checkout.slice(lookAt, lookAt + 700).includes("return NextResponse.json({ error: closed.error }, { status: closed.status });")
    );
    const etransfer = read("src/app/api/enroll/etransfer/route.ts");
    const eHeldAt = etransfer.indexOf('if (hold.status === "held") {');
    const eLookAt = etransfer.indexOf("await closedSinceHold({");
    check(
      "the e-transfer route: the second look follows the claim, before any invite row, email or Sheet write",
      eHeldAt > 0 && eLookAt > eHeldAt && eLookAt < etransfer.indexOf("await recordEtransferIntent({") && eLookAt < etransfer.indexOf("await saveEnrollmentToSupabase({") && eLookAt < etransfer.indexOf("await setEnrollmentStatusByEmail({") &&
        etransfer.slice(eLookAt, eLookAt + 500).includes("readCohort: readCohortOrThrow,") && etransfer.slice(eLookAt, eLookAt + 500).includes("const taken = unrecordedHoldIds;\n            unrecordedHoldIds = [];\n            await giveBackSeatHolds(taken, priorHolds, tiedInviteIds);") && etransfer.slice(eLookAt, eLookAt + 500).includes("releaseTicket: () => ticket.release(),") &&
        etransfer.slice(eLookAt, eLookAt + 700).includes("return NextResponse.json({ error: closed.error }, { status: closed.status });")
    );
    const actions = read("src/lib/cohortActions.ts");
    const editAt = actions.indexOf("export async function updateCohort(");
    check("the edit guard says where it stands: one read, and an edit in that same instant is accepted", actions.slice(editAt, editAt + 1400).includes("that one instant is accepted (fix round 96b)"));
  }

  // ─── 5. "No change" saves as no change ─────────────────────────────────────
  console.log("5. What the edit guard reads as no change is stored as the value already there");
  {
    const stored: Cohort = {
      id: "c", programId: "bootcamps", locationId: "", label: "Winter A", startDate: "2099-01-04", endDate: "", weeks: 6,
      sessions: [SUNDAY], capacityMin: 3, capacityMax: 6, priceCents: 21000, currency: "CAD", status: "upcoming", visibility: "public", dbStatus: "inviting",
    };
    check("the rule: a start date with anything after it is a change (its first ten characters read as none before)", lockedChanges(stored, { startDate: "2099-01-04 BC" }).join() === "startDate" && lockedChanges(stored, { startDate: "2099-01-04T00:00:00" }).join() === "startDate");
    check("…the stored date, with or without spaces around it, is none", lockedChanges(stored, { startDate: "2099-01-04" }).length === 0 && lockedChanges(stored, { startDate: " 2099-01-04 " }).length === 0);
    check("…a class slot with spaces around its day or times is none, and seconds on a time still read the same", lockedChanges(stored, { sessions: [{ day: "Sun ", start: " 16:00", end: "17:00 " }] }).length === 0 && lockedChanges(stored, { sessions: [{ day: "Sun", start: "16:00:00", end: "17:00:00" }] }).length === 0);
    check("…a time with anything else after its minute is a change, never cut off", lockedChanges(stored, { sessions: [{ day: "Sun", start: "16:00 BC", end: "17:00" }] }).join() === "sessions" && lockedChanges(stored, { sessions: [{ day: "Sun", start: "16:00", end: "17:00x" }] }).join() === "sessions");

    const paidSeat = { enrollments: [{ id: "e1", cohort_id: "c", contact_email: "walkin@example.com", participant_name: "Sam Lee", status: "paid" }] };
    const classDays = async () => (await quiet(() => getCohortById("c")))?.sessions.map((s) => s.day).join() ?? "";

    // A paid seat: an edit the guard reads as no change.
    seed({}, paidSeat);
    const spaced = await quiet(() => updateCohort("c", { label: "Winter A, evenings", startDate: " 2099-01-04 ", sessions: [{ day: "Sun ", start: " 16:00", end: "17:00 " }] as never }));
    check("a paid seat: a form that sends the same date and class day with stray spaces saves (it is no change)", spaced.ok && cohortNow().label === "Winter A, evenings", spaced);
    check("…and stores exactly what was there: the date and the slot, trimmed", cohortNow().start_date === "2099-01-04" && JSON.stringify(cohortNow().sessions) === JSON.stringify([SUNDAY]), cohortNow());
    check("…so the paid cohort keeps its class day when it is read back (a day stored as \"Sun \" was dropped on read)", (await classDays()) === "Sun");

    // A paid seat: an edit that only looked like no change.
    for (const [name, edit] of [
      ["a start date with \"BC\" after it", { startDate: "2099-01-04 BC" }],
      ["a class time with \"BC\" after it", { sessions: [{ day: "Sun", start: "16:00 BC", end: "17:00" }] }],
    ] as const) {
      seed({}, paidSeat);
      const before = JSON.stringify(cohortNow());
      const result = await quiet(() => updateCohort("c", { ...(edit as object), label: "Renamed" } as never));
      check(`a paid seat: ${name} is refused as the change it is, and nothing is written`, !result.ok && String(result.error).startsWith("A player holds or has paid for a seat, so ") && JSON.stringify(cohortNow()) === before, result);
    }

    // No seat: the same trimming, so the stored value is the compared one.
    seed();
    const free = await quiet(() => updateCohort("c", { startDate: " 2099-01-11 ", sessions: [{ day: " Sat", start: "12:00 ", end: " 13:00" }] as never }));
    check("no seat held: a new date and class day save trimmed too", free.ok && cohortNow().start_date === "2099-01-11" && JSON.stringify(cohortNow().sessions) === JSON.stringify([{ day: "Sat", start: "12:00", end: "13:00" }]), cohortNow());
    check("…and the class day is there when the cohort is read back", (await classDays()) === "Sat");
    seed();
    const other = await quiet(() => updateCohort("c", { label: "  Winter B  ", locationLabel: " Court 3 " }));
    check("every other field saves as it was sent, as before", other.ok && cohortNow().label === "  Winter B  " && cohortNow().location_label === " Court 3 ", cohortNow());

    const actions = read("src/lib/cohortActions.ts");
    const editAt = actions.indexOf("export async function updateCohort(");
    const body = actions.slice(editAt, actions.indexOf("\n}\n", editAt));
    check("updateCohort stores the date and the slots through the guard's own trimming, after the guard", body.includes("patch.start_date = storedStartDate(input.startDate);") && body.includes("patch.sessions = storedSlots(input.sessions);") && body.indexOf("await editRefusal({") < body.indexOf("storedStartDate("));
  }

  // ─── 6. A direct status change follows the page ────────────────────────────
  console.log("6. set_status makes only the changes the cohort page offers, from the status it read");
  {
    const STATUSES: CohortDbStatus[] = ["draft", "inviting", "confirmed", "running", "completed", "cancelled"];
    // What the page offers, written out: the buttons' own conditions.
    const OFFERED: Record<string, CohortDbStatus[]> = {
      running: ["confirmed"],
      completed: ["confirmed", "running"],
      cancelled: ["draft", "inviting", "confirmed", "running"],
    };
    const page = read("src/app/admin/cohorts/[id]/AdminCohortDetailClient.tsx");
    check(
      "the page's buttons: Mark running on confirmed, Mark completed on confirmed or running, Cancel on any but cancelled and completed",
      /\{dbStatus === "confirmed" && \(\s*<button[^>]*?onClick=\{\(\) => void setStatus\("running"\)\}/.test(page) &&
        /\{\["confirmed", "running"\]\.includes\(dbStatus\) && \(\s*<button[^>]*?onClick=\{\(\) => void setStatus\("completed"\)\}/.test(page) &&
        page.includes('{dbStatus !== "cancelled" && dbStatus !== "completed" && !confirmingCancel && (') &&
        page.includes('if (await setStatus("cancelled")) setConfirmingCancel(false);')
    );
    check("…and the API's table is the same", Object.keys(OFFERED).every((to) => DIRECT_STATUS_FROM[to].join() === OFFERED[to].join()) && Object.keys(DIRECT_STATUS_FROM).join() === "running,completed,cancelled");

    const wrong: string[] = [];
    for (const to of ["running", "completed", "cancelled"]) {
      for (const from of STATUSES) {
        seed({ status: from });
        const before = JSON.stringify(cohortNow());
        const result = await quiet(() => setCohortStatus("c", to));
        const offered = OFFERED[to].includes(from);
        const good = offered
          ? result.ok && result.status === to && cohortNow().status === to
          : !result.ok && result.error === DIRECT_MOVE_ERRORS[to] && JSON.stringify(cohortNow()) === before;
        if (!good) wrong.push(`${from} → ${to}: ${JSON.stringify(result)}`);
      }
    }
    check("every status to running, completed and cancelled, on the real setCohortStatus: made where the page offers it, else refused with its line and nothing written", wrong.length === 0, wrong);

    for (const to of ["running", "completed"]) {
      seed({ status: "inviting" });
      const result = await quiet(() => setCohortStatus("c", to));
      const shown = await quiet(() => getCohortById("c"));
      check(`an open cohort can't be marked ${to} by a direct request: it stays open and on the site`, !result.ok && cohortNow().status === "inviting" && Boolean(shown) && isCohortPublic(shown as Cohort, "2026-12-10T10:00"), result);
    }
    for (const to of ["draft", "inviting", "confirmed"]) {
      seed({ status: "confirmed" });
      const result = await quiet(() => setCohortStatus("c", to));
      check(`${to} still can't be set directly, as before`, !result.ok && result.error === DIRECT_STATUS_ERROR && cohortNow().status === "confirmed", result);
    }
    seed();
    const missing = await quiet(() => setCohortStatus("nope", "cancelled"));
    check("a cohort that isn't there: its line, nothing written", !missing.ok && missing.error === "Cohort not found." && cohortNow().status === "inviting", missing);

    check("the lines: what the change needs, then the way out", DIRECT_MOVE_ERRORS.running === "Only a confirmed cohort can be marked running. Refresh the page." && DIRECT_MOVE_ERRORS.completed === "Only a confirmed or running cohort can be marked completed. Refresh the page." && DIRECT_MOVE_ERRORS.cancelled === "A cancelled or completed cohort can't be cancelled. Refresh the page.");
    check("…each says to refresh, with no dash, exclamation mark or filler", Object.values(DIRECT_MOVE_ERRORS).every((l) => l.endsWith(" Refresh the page.") && !/[!—–]|really|actually|\bjust\b/i.test(l)));
    check("…and the rule reads the same table", directMoveRefusal("confirmed", "running") === null && directMoveRefusal("inviting", "running") === DIRECT_MOVE_ERRORS.running && directMoveRefusal(undefined, "cancelled") === DIRECT_MOVE_ERRORS.cancelled && directMoveRefusal("confirmed", "draft") === DIRECT_STATUS_ERROR);

    // The compare-and-set: the cohort moved between the read and the write.
    const MOVED: [CohortDbStatus, string, CohortDbStatus][] = [
      ["confirmed", "completed", "cancelled"],
      ["confirmed", "running", "cancelled"],
      ["inviting", "cancelled", "confirmed"],
      ["running", "cancelled", "completed"],
    ];
    for (const [from, to, since] of MOVED) {
      seed({ status: from });
      let done = false;
      setAfterQuery((table, op) => {
        if (done || table !== "cohorts" || op !== "select") return;
        done = true;
        rowsOf("cohorts")[0].status = since;
      });
      const result = await quiet(() => setCohortStatus("c", to));
      setAfterQuery(null);
      check(`read as ${from}, ${since} by the time of the write: ${to} is refused with the line that says to refresh, and it stays ${since}`, !result.ok && result.error === OPENING_ERRORS.changed && /refresh/i.test(result.error) && cohortNow().status === since, result);
    }

    // The move's order, on a fake store: nothing is written on a refusal.
    const fake = (dbStatus: CohortDbStatus | undefined, opts: { error?: string } = {}) => {
      const log = { writes: [] as [string, string, string][], refreshed: 0 };
      const cohort = dbStatus === undefined ? undefined : ({ id: "c", dbStatus } as Cohort);
      return {
        log,
        store: {
          readCohort: async () => cohort,
          setStatusIf: async (id: string, from: string, to: string) => {
            log.writes.push([id, from, to]);
            return opts.error ? { moved: false, error: opts.error } : { moved: true };
          },
          revalidate: () => void log.refreshed++,
        },
      };
    };
    const made = fake("confirmed");
    const madeResult = await runDirectStatus(made.store, { cohortId: "c", status: "running" });
    check("an allowed change is one compare-and-set from the status read, then the pages refresh", madeResult.ok && JSON.stringify(made.log.writes) === JSON.stringify([["c", "confirmed", "running"]]) && made.log.refreshed === 1);
    const refusedMove = fake("inviting");
    const refusedResult = await runDirectStatus(refusedMove.store, { cohortId: "c", status: "completed" });
    check("a refused change writes nothing and refreshes nothing", !refusedResult.ok && refusedMove.log.writes.length === 0 && refusedMove.log.refreshed === 0);
    const broken = fake("confirmed", { error: "permission denied" });
    const brokenResult = await runDirectStatus(broken.store, { cohortId: "c", status: "running" });
    check("a write the database refuses: its error, no refresh", !brokenResult.ok && brokenResult.error === "permission denied" && broken.log.refreshed === 0);

    const route = read("src/app/api/admin/cohorts/[id]/route.ts");
    const setStatus = route.slice(route.indexOf('if (action === "set_status") {'), route.indexOf('if (action === "reopen") {'));
    check("the route's set_status writes through setCohortStatus alone and answers its refusal with a 400", setStatus.includes("const result = await setCohortStatus(id, status);\n      if (!result.ok) {\n        return NextResponse.json({ error: result.error }, { status: 400 });") && !setStatus.includes("updateCohort("));
    check("…class dates are still made when a cohort is marked running", setStatus.includes('if (["confirmed", "running"].includes(status)) {\n        await ensureCohortSessions(id);'));
    check("…and the page shows the refusal where it shows every status change's error", page.includes('const setStatus = (status: string) => postStatus({ action: "set_status", status });') && page.includes('setStatusError(typeof data.error === "string" ? data.error : "That didn\'t save. Try again.");'));
    const actions = read("src/lib/cohortActions.ts");
    const at = actions.indexOf("export async function setCohortStatus(");
    check("setCohortStatus: the cohort read by id, the shared compare-and-set, then the pages refresh", at > 0 && actions.slice(at, actions.indexOf("\n}\n", at)).includes("{ readCohort: getCohortById, setStatusIf: setCohortStatusIf, revalidate: revalidateCohortPages }"));
  }

  console.log(failed === 0 ? "\nAll cohort-status fix-round checks passed." : `\n${failed} check(s) failed.`);
  process.exit(failed === 0 ? 0 : 1);
}

void main();
