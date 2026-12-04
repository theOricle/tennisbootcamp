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
//      (./stub-seat-db), with the hold taken by the real claim.
// No network, no Supabase, no Stripe, no inbox. Exits non-zero on any failure.

import "./stub-server-only";
import { rowsOf, setMigrated, setReadFailure, setTables } from "./stub-seat-db";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EDIT_ERRORS, OPENING_ERRORS, REOPEN_ERRORS, seatHeldOrPaid, type SeatRecords } from "../lib/cohortOpening";
import { moveCohortOpening, reopenCohort, updateCohort } from "../lib/cohortActions";
import { holdSeatsForPayment, seatKeys, type SeatHoldKind } from "../lib/seatHolds";
import { countLiveSeatHolds, seatHoldStore } from "../lib/seatHoldsDb";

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

const SUNDAY = { day: "Sun", start: "16:00", end: "17:00" };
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

  console.log(failed === 0 ? "\nAll cohort-status fix-round checks passed." : `\n${failed} check(s) failed.`);
  process.exit(failed === 0 ? 0 : 1);
}

void main();
