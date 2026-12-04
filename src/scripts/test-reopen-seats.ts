// Run from project root: npx tsx src/scripts/test-reopen-seats.ts
//
// Pins backlog #96, point 1: "Reopen cohort" reads the seats a cancelled
// cohort holds from the same records as the Back-to-draft guard, so a cohort
// a player paid for by card (an enrollment row, no invitation) never comes
// back as a hidden draft.
//   1. the rule (reopenStatus): paid seats at the minimum → confirmed; any
//      invite, or any seat held or paid → open; else draft;
//   2. the move (runReopen) on a fake store: the order of its reads, one
//      compare-and-set from cancelled, and nothing written on any refusal,
//      seat records that can't be read among them;
//   3. the real reopenCohort on a database held in memory (./stub-seat-db):
//      each acceptance case, and a read that fails.
// No network, no Supabase, no inbox. Exits non-zero on any failure.

import "./stub-server-only";
import { rowsOf, setMigrated, setReadFailure, setTables } from "./stub-seat-db";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  OPENING_ERRORS,
  REOPEN_ERRORS,
  reopenStatus,
  runReopen,
  seatHeldOrPaid,
  type ReopenStore,
  type SeatRecords,
} from "../lib/cohortOpening";
import { reopenCohort } from "../lib/cohortActions";
import { isCohortPublic } from "../lib/cohortVisibility";
import { getCohortById } from "../lib/cohortsDb";
import type { Cohort } from "../types/cohort";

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

const NONE: SeatRecords = { inviteStatuses: [], enrollmentStatuses: [], sheetPaidRows: 0 };

/** A cohort row as Supabase stores it: minimum 3, cancelled, public. */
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
    price_cents: 21000,
    currency: "CAD",
    capacity_min: 3,
    capacity_max: 6,
    visibility: "public",
    status: "cancelled",
    invite_hold_hours: 48,
    makeup_max_weeks: 2,
    credit_followup: false,
    payment_mode: "card",
    created_at: "2026-11-01T00:00:00.000Z",
    ...over,
  };
}

/** A card payment with no invitation: its enrollment row, as the Stripe webhook leaves it. */
const cardPaid = (cohortId: string, n: number, status = "paid") => ({
  id: `e-${cohortId}-${n}`,
  cohort_id: cohortId,
  contact_email: `player${n}@example.com`,
  participant_name: `Player ${n}`,
  status,
});
const invite = (cohortId: string, n: number, status: string, over: Record<string, unknown> = {}) => ({
  id: `i-${cohortId}-${n}`,
  cohort_id: cohortId,
  email: `invited${n}@example.com`,
  status,
  token: `t-${cohortId}-${n}`,
  expires_at: "2027-01-01T00:00:00.000Z",
  invited_at: "2026-12-01T00:00:00.000Z",
  user_id: null,
  participant_id: null,
  payment_method: null,
  payment_note: null,
  paid_at: null,
  player_name: null,
  ...over,
});

async function main() {
  // ─── 1. The rule ───────────────────────────────────────────────────────────
  console.log("1. The status a cancelled cohort returns to, read from its seats");
  {
    const at = (paidSeats: number, records: SeatRecords) => reopenStatus({ paidSeats, capacityMin: 3, records });
    check("nothing held, paid or invited: draft", at(0, NONE) === "draft");
    check("a Sheet that isn't set up, and nothing else: draft", at(0, { ...NONE, sheetPaidRows: null }) === "draft");
    check("a card-paid seat with no invite (an enrollment row), under the minimum: open, never draft", at(1, { ...NONE, enrollmentStatuses: ["paid"] }) === "inviting");
    check("…and a paid row the Sheet alone holds: open", at(0, { ...NONE, sheetPaidRows: 1 }) === "inviting");
    check("an invitation's hold: open", at(0, { ...NONE, inviteStatuses: ["invited"] }) === "inviting");
    check("today's invite rule, unchanged: any invite at all, expired or declined too: open", at(0, { ...NONE, inviteStatuses: ["expired"] }) === "inviting" && at(0, { ...NONE, inviteStatuses: ["declined"] }) === "inviting");
    check("a checkout never paid, a test payment, a refund and a dispute hold no seat: draft", at(0, { ...NONE, enrollmentStatuses: ["pending", "test_paid", "refunded", "disputed"] }) === "draft");
    check("paid seats at the minimum: confirmed", at(3, { ...NONE, enrollmentStatuses: ["paid", "paid", "paid"] }) === "confirmed" && at(4, { ...NONE, inviteStatuses: ["paid"] }) === "confirmed");
    check("one under the minimum: open", at(2, { ...NONE, enrollmentStatuses: ["paid", "paid"] }) === "inviting");
    check("the seats are the Back-to-draft guard's own rule", [{ ...NONE, enrollmentStatuses: ["paid"] }, { ...NONE, sheetPaidRows: 1 }, { ...NONE, enrollmentStatuses: ["test_paid"] }].every((r) => (at(0, r) === "inviting") === seatHeldOrPaid(r)));
    check("the refusal says what is true and what to do, with no dash", REOPEN_ERRORS.seatsUnread === "Couldn't check the seats, so this cohort is still cancelled. Try again." && !/[—–]/.test(REOPEN_ERRORS.seatsUnread));
    check("the lines it already gave are the same lines", REOPEN_ERRORS.notFound === "Cohort not found." && REOPEN_ERRORS.notCancelled === "Only a cancelled cohort can be reopened." && REOPEN_ERRORS.changed === OPENING_ERRORS.changed);
  }

  // ─── 2. The move, on a fake store ──────────────────────────────────────────
  console.log("2. The move: its reads, one compare-and-set, nothing written on a refusal");
  {
    const cohort = (over: Partial<Cohort> = {}): Cohort => ({
      id: "winter-adult",
      programId: "bootcamps",
      locationId: "",
      label: "Winter Adult",
      startDate: "2027-01-11",
      endDate: "",
      weeks: 6,
      sessions: [{ day: "Sat", start: "15:00", end: "16:00" }],
      capacityMin: 3,
      capacityMax: 8,
      priceCents: 21000,
      currency: "CAD",
      status: "upcoming",
      levelMin: 1,
      levelMax: 1.5,
      visibility: "public",
      dbStatus: "cancelled",
      ...over,
    });
    type Log = { calls: string[]; writes: string[]; sessions: number; refreshed: number };
    const fake = (
      c: Cohort | null,
      records: SeatRecords | null | "throws",
      opts: { paid?: number; moved?: boolean; error?: string } = {}
    ): { store: ReopenStore; log: Log } => {
      const log: Log = { calls: [], writes: [], sessions: 0, refreshed: 0 };
      return {
        log,
        store: {
          readCohort: async () => (log.calls.push("cohort"), c),
          readSeatRecords: async () => {
            log.calls.push("seats");
            if (records === "throws") throw new Error("read failed");
            return records;
          },
          paidSeats: async () => (log.calls.push("paid"), opts.paid ?? 0),
          setStatusIf: async (_id, from, to) => {
            log.writes.push(`${from}→${to}`);
            return opts.error ? { moved: false, error: opts.error } : { moved: opts.moved ?? true };
          },
          ensureSessions: async () => void log.sessions++,
          revalidate: () => void log.refreshed++,
        },
      };
    };

    const card = fake(cohort(), { ...NONE, enrollmentStatuses: ["paid"] }, { paid: 1 });
    const cardResult = await runReopen(card.store, "winter-adult");
    check("a cancelled cohort with a card-paid seat reopens open: one write, from cancelled", cardResult.ok && cardResult.status === "inviting" && card.log.writes.join() === "cancelled→inviting", cardResult);
    check("…the pages refresh, and no class dates are made", card.log.refreshed === 1 && card.log.sessions === 0);
    check("…it read the cohort, then its seat records, before it wrote", card.log.calls.slice(0, 2).join() === "cohort,seats");

    const empty = fake(cohort(), NONE);
    const emptyResult = await runReopen(empty.store, "winter-adult");
    check("with no seat and no invite it reopens draft", emptyResult.ok && emptyResult.status === "draft" && empty.log.writes.join() === "cancelled→draft");

    const full = fake(cohort(), { ...NONE, enrollmentStatuses: ["paid", "paid", "paid"] }, { paid: 3 });
    const fullResult = await runReopen(full.store, "winter-adult");
    check("at the minimum it reopens confirmed, and its class dates are made", fullResult.ok && fullResult.status === "confirmed" && full.log.writes.join() === "cancelled→confirmed" && full.log.sessions === 1);

    for (const [name, records] of [["null", null], ["a throw", "throws"]] as const) {
      const unread = fake(cohort(), records, { paid: 3 });
      const result = await runReopen(unread.store, "winter-adult");
      check(`seat records that can't be read (${name}) refuse the reopen: its line, nothing written, no refresh`, !result.ok && result.error === REOPEN_ERRORS.seatsUnread && unread.log.writes.length === 0 && unread.log.refreshed === 0 && unread.log.sessions === 0, result);
    }

    for (const status of ["draft", "inviting", "confirmed", "running", "completed"] as const) {
      const other = fake(cohort({ dbStatus: status }), { ...NONE, enrollmentStatuses: ["paid"] });
      const result = await runReopen(other.store, "winter-adult");
      check(`a ${status} cohort is refused as before, with no read of its seats and no write`, !result.ok && result.error === "Only a cancelled cohort can be reopened." && other.log.writes.length === 0 && !other.log.calls.includes("seats"));
    }
    const missing = fake(null, NONE);
    const missingResult = await runReopen(missing.store, "nope");
    check("a cohort that isn't there: its line, nothing written", !missingResult.ok && missingResult.error === "Cohort not found." && missing.log.writes.length === 0);

    const raced = fake(cohort(), NONE, { moved: false });
    const racedResult = await runReopen(raced.store, "winter-adult");
    check("a cohort that changed meanwhile: the page's own line, no refresh", !racedResult.ok && racedResult.error === OPENING_ERRORS.changed && raced.log.refreshed === 0);
    const broken = fake(cohort(), NONE, { error: "database is down" });
    const brokenResult = await runReopen(broken.store, "winter-adult");
    check("a write the database refuses: its error, no refresh", !brokenResult.ok && brokenResult.error === "database is down" && broken.log.refreshed === 0);
  }

  // ─── 3. The real reopenCohort, on a database held in memory ────────────────
  console.log("3. reopenCohort itself, on a database held in memory");
  {
    setMigrated(true);
    const statusOf = (id: string) => rowsOf("cohorts").find((c) => c.id === id)?.status;
    const reopen = (id: string) => quiet(() => reopenCohort(id));
    const base = { cohort_sessions: [], participants: [], seat_holds: [] };

    // A public cohort a walk-in paid for by card, then cancelled.
    setTables({ ...base, cohorts: [cohortRow("card")], cohort_invites: [], enrollments: [cardPaid("card", 1)] });
    const card = await reopen("card");
    check("a cancelled public cohort with one card-paid seat and no invite reopens open, never draft", card.ok && card.status === "inviting" && statusOf("card") === "inviting", card);
    const shown = await quiet(() => getCohortById("card"));
    check("…so the site lists it again for the player who paid", Boolean(shown) && isCohortPublic(shown as Cohort, "2026-12-10T10:00"));
    check("…and no class dates were made under the minimum", rowsOf("cohort_sessions").length === 0);

    setTables({ ...base, cohorts: [cohortRow("none")], cohort_invites: [], enrollments: [] });
    const none = await reopen("none");
    check("with no seat and no invite it reopens draft", none.ok && none.status === "draft" && statusOf("none") === "draft", none);

    setTables({ ...base, cohorts: [cohortRow("tests")], cohort_invites: [], enrollments: [cardPaid("tests", 1, "test_paid"), cardPaid("tests", 2, "refunded"), cardPaid("tests", 3, "pending")] });
    const tests = await reopen("tests");
    check("a test payment, a refund and an unpaid checkout hold no seat: draft", tests.ok && tests.status === "draft", tests);

    setTables({ ...base, cohorts: [cohortRow("min")], cohort_invites: [], enrollments: [cardPaid("min", 1), cardPaid("min", 2), cardPaid("min", 3)] });
    const min = await reopen("min");
    check("three card-paid seats at a minimum of three: confirmed", min.ok && min.status === "confirmed" && statusOf("min") === "confirmed", min);
    check("…with its class dates made", rowsOf("cohort_sessions").filter((s) => s.cohort_id === "min").length === 6, rowsOf("cohort_sessions").length);

    setTables({ ...base, cohorts: [cohortRow("mixed")], cohort_invites: [invite("mixed", 1, "paid", { payment_method: "etransfer" })], enrollments: [cardPaid("mixed", 2), cardPaid("mixed", 3)] });
    const mixed = await reopen("mixed");
    check("a paid invite and two card-paid walk-ins meet the minimum together: confirmed", mixed.ok && mixed.status === "confirmed", mixed);

    setTables({ ...base, cohorts: [cohortRow("old", { visibility: "private" })], cohort_invites: [invite("old", 1, "expired")], enrollments: [] });
    const old = await reopen("old");
    check("today's invite rule, unchanged: one expired invite reopens open", old.ok && old.status === "inviting", old);

    // The seat records can't be read: refused, nothing written.
    for (const table of ["enrollments", "cohort_invites"]) {
      setTables({ ...base, cohorts: [cohortRow("down")], cohort_invites: [], enrollments: [cardPaid("down", 1)] });
      setReadFailure((t) => (t === table ? { code: "57014", message: "canceling statement due to statement timeout" } : null));
      const down = await reopen("down");
      setReadFailure(null);
      check(`${table} can't be read: refused with its line, and the cohort still reads cancelled`, !down.ok && down.error === "Couldn't check the seats, so this cohort is still cancelled. Try again." && statusOf("down") === "cancelled", down);
    }

    setTables({ ...base, cohorts: [cohortRow("open", { status: "inviting" })], cohort_invites: [], enrollments: [] });
    const open = await reopen("open");
    check("a cohort that isn't cancelled is refused as before", !open.ok && open.error === "Only a cancelled cohort can be reopened." && statusOf("open") === "inviting");
  }

  // ─── 4. The wiring ─────────────────────────────────────────────────────────
  console.log("4. The server reads the guard's own seat records");
  {
    const actions = read("src/lib/cohortActions.ts");
    const at = actions.indexOf("export async function reopenCohort(");
    const body = actions.slice(at, actions.indexOf("\n}\n", at));
    check("reopenCohort goes through runReopen, on the cohort read by id and cohortSeatRecords", at > 0 && body.includes("return runReopen(") && body.includes("readCohort: getCohortById,") && body.includes("readSeatRecords: cohortSeatRecords,"));
    check("…counts paid seats as the minimum-to-run does, and emails nobody", body.includes("paidSeats: paidSeatsIn,") && !/Email\(/.test(body));
    check("…and the same records serve Back to draft", actions.slice(actions.indexOf("export async function moveCohortOpening("), actions.indexOf("async function cohortSeatRecords(")).includes("readSeatRecords: cohortSeatRecords,"));
    const route = read("src/app/api/admin/cohorts/[id]/route.ts");
    check("the route still answers a refused reopen with its line and a 400", route.includes('if (action === "reopen") {\n      const result = await reopenCohort(id);\n      if (!result.ok) {\n        return NextResponse.json({ error: result.error }, { status: 400 });'));
  }

  console.log(failed === 0 ? "\nAll reopen checks passed." : `\n${failed} check(s) failed.`);
  process.exit(failed === 0 ? 0 : 1);
}

void main();
