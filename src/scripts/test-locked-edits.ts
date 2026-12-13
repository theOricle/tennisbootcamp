// Run from project root: npx tsx src/scripts/test-locked-edits.ts
//
// Pins backlog #96, point 2: while a player holds or has paid for a seat,
// the admin's update no longer changes what that player was shown.
//   1. the rule (lockedChanges): visibility, start date, weeks and class days
//      and times are locked; a field sent with its stored value is no change;
//   2. the guard (editRefusal): an edit that changes no locked field reads no
//      seats and is never refused; one that does is refused while a seat is
//      held or paid, or when the seat records can't be read, with one line;
//   3. the real updateCohort on a database held in memory (./stub-seat-db):
//      each locked field refused with nothing written while a seat is held
//      or paid and saved when none is; every other field saves either way;
//   4. the route and the page: the refusal reaches the coach as the update's
//      own error line.
// No network, no Supabase, no inbox. Exits non-zero on any failure.

import "./stub-server-only";
import { rowsOf, setMigrated, setReadFailure, setTables } from "./stub-seat-db";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  EDIT_ERRORS,
  LOCKED_FIELDS,
  editRefusal,
  lockedChanges,
  seatHeldOrPaid,
  type LockedEdit,
  type SeatRecords,
} from "../lib/cohortOpening";
import { updateCohort, type CohortInput } from "../lib/cohortActions";
import type { Cohort, SessionSlot } from "../types/cohort";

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

const SUNDAY: SessionSlot = { day: "Sun", start: "16:00", end: "17:00" };
const TUESDAY: SessionSlot = { day: "Tue", start: "19:00", end: "20:00" };
const NONE: SeatRecords = { inviteStatuses: [], enrollmentStatuses: [], sheetPaidRows: 0 };

const stored: Cohort = {
  id: "winter-a",
  programId: "bootcamps",
  locationId: "",
  label: "Winter A",
  startDate: "2027-01-10",
  endDate: "",
  weeks: 6,
  sessions: [SUNDAY, TUESDAY],
  capacityMin: 3,
  capacityMax: 6,
  priceCents: 21000,
  currency: "CAD",
  status: "upcoming",
  visibility: "public",
  dbStatus: "inviting",
};

/** One changed value per locked field. */
const CHANGES: Record<(typeof LOCKED_FIELDS)[number], LockedEdit> = {
  visibility: { visibility: "private" },
  startDate: { startDate: "2027-01-17" },
  weeks: { weeks: 8 },
  sessions: { sessions: [{ day: "Sat", start: "12:00", end: "13:00" }] },
};
/** Every locked field, sent with the value the cohort already has. */
const SAME: LockedEdit = { visibility: "public", startDate: "2027-01-10", weeks: 6, sessions: [SUNDAY, TUESDAY] };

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
    sessions: [SUNDAY, TUESDAY],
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
const invite = (status: string) => ({ id: `i-${status}`, cohort_id: "c", email: "player@example.com", status });
const enrollment = (status: string) => ({ id: `e-${status}`, cohort_id: "c", contact_email: "walkin@example.com", participant_name: "Sam Lee", status });

/** Each way a seat is held or paid, and each record that holds none. */
const HELD: [string, { cohort_invites: unknown[]; enrollments: unknown[] }][] = [
  ["an invitation's hold", { cohort_invites: [invite("invited")], enrollments: [] }],
  ["a paid invite", { cohort_invites: [invite("paid")], enrollments: [] }],
  ["a card payment with no invite", { cohort_invites: [], enrollments: [enrollment("paid")] }],
];
const FREE: [string, { cohort_invites: unknown[]; enrollments: unknown[] }][] = [
  ["no records", { cohort_invites: [], enrollments: [] }],
  ["an expired invite, a test payment and a refund", { cohort_invites: [invite("expired")], enrollments: [enrollment("test_paid"), enrollment("refunded")] }],
];

async function main() {
  // ─── 1. The rule ───────────────────────────────────────────────────────────
  console.log("1. What counts as a change to a locked field");
  {
    check("the locked fields: visibility, start date, weeks, class days and times", LOCKED_FIELDS.join() === "visibility,startDate,weeks,sessions");
    for (const field of LOCKED_FIELDS) {
      check(`a new ${field} is a change`, lockedChanges(stored, CHANGES[field]).join() === field);
    }
    check("every locked field sent with its stored value: no change", lockedChanges(stored, SAME).length === 0);
    check("…nor a field left out, or sent as null", lockedChanges(stored, {}).length === 0 && lockedChanges(stored, { visibility: null, startDate: null, weeks: null, sessions: null }).length === 0);
    check("weeks as the form's text, and times with seconds, read the same", lockedChanges(stored, { weeks: "6", sessions: [{ day: "Sun", start: "16:00:00", end: "17:00:00" }, TUESDAY] }).length === 0);
    check("the same class slots in another order: no change", lockedChanges(stored, { sessions: [TUESDAY, SUNDAY] }).length === 0);
    check("a slot's day, its start or its end changed, a slot dropped or one added: each a change", [
      [{ ...SUNDAY, day: "Sat" }, TUESDAY],
      [{ ...SUNDAY, start: "15:00" }, TUESDAY],
      [{ ...SUNDAY, end: "17:30" }, TUESDAY],
      [SUNDAY],
      [SUNDAY, TUESDAY, { day: "Thu", start: "19:00", end: "20:00" }],
      [],
    ].every((sessions) => lockedChanges(stored, { sessions }).join() === "sessions"));
    check("class slots that aren't a list: a change, never a guess", lockedChanges(stored, { sessions: "Sun 4pm" as unknown as [] }).join() === "sessions");
    check("several at once, named in one order", lockedChanges(stored, { ...CHANGES.sessions, ...CHANGES.startDate, ...CHANGES.visibility }).join() === "visibility,startDate,sessions");
  }

  // ─── 2. The guard ──────────────────────────────────────────────────────────
  console.log("2. The guard: refused only for a real change, only while a seat is held or paid");
  {
    let reads = 0;
    const reader = (records: SeatRecords | null | "throws") => async () => {
      reads++;
      if (records === "throws") throw new Error("read failed");
      return records;
    };
    const paid: SeatRecords = { ...NONE, enrollmentStatuses: ["paid"] };

    reads = 0;
    check("an edit with no locked field is never refused…", (await editRefusal({ cohort: stored, edit: {}, readSeatRecords: reader(paid) })) === null);
    check("…and every locked field sent with its stored value is no change either", (await editRefusal({ cohort: stored, edit: SAME, readSeatRecords: reader(paid) })) === null);
    check("…neither reads the seats, so a label saves even when they can't be read", reads === 0 && (await editRefusal({ cohort: stored, edit: SAME, readSeatRecords: reader("throws") })) === null && reads === 0);

    for (const field of LOCKED_FIELDS) {
      const held = await editRefusal({ cohort: stored, edit: CHANGES[field], readSeatRecords: reader(paid) });
      const free = await editRefusal({ cohort: stored, edit: CHANGES[field], readSeatRecords: reader(NONE) });
      check(`${field}: refused while a seat is paid, allowed with none`, held === EDIT_ERRORS.locked([field]) && free === null, held);
    }
    check("held is the Back-to-draft guard's own rule", seatHeldOrPaid(paid) && !seatHeldOrPaid(NONE));
    for (const [name, records] of [["null", null], ["a throw", "throws"]] as const) {
      check(`seat records that can't be read (${name}) refuse a change to a locked field`, (await editRefusal({ cohort: stored, edit: CHANGES.startDate, readSeatRecords: reader(records) })) === EDIT_ERRORS.seatsUnread);
    }
    check("a cohort that isn't there: a locked field is refused, any other edit is left to the write", (await editRefusal({ cohort: undefined, edit: CHANGES.weeks, readSeatRecords: reader(NONE) })) === "Cohort not found." && (await editRefusal({ cohort: undefined, edit: {}, readSeatRecords: reader(NONE) })) === null);

    check("one field: the line names it, says nothing was saved, and what to do", EDIT_ERRORS.locked(["startDate"]) === "A player holds or has paid for a seat, so the start date can't change. Nothing was saved. Undo that change and save again.");
    check("two fields", EDIT_ERRORS.locked(["startDate", "sessions"]) === "A player holds or has paid for a seat, so the start date and the class days and times can't change. Nothing was saved. Undo that change and save again.");
    check("all four", EDIT_ERRORS.locked(LOCKED_FIELDS) === "A player holds or has paid for a seat, so the visibility, the start date, the number of weeks and the class days and times can't change. Nothing was saved. Undo that change and save again.");
    check("when the seats can't be read", EDIT_ERRORS.seatsUnread === "Couldn't check the seats, so nothing was saved. Try again.");
    check("no line carries a dash, an exclamation or a filler word", [EDIT_ERRORS.locked(LOCKED_FIELDS), EDIT_ERRORS.seatsUnread].every((l) => !/[!—–]|really|actually|\bjust\b/i.test(l)));
  }

  // ─── 3. The real updateCohort, on a database held in memory ────────────────
  console.log("3. updateCohort itself, on a database held in memory");
  {
    setMigrated(true);
    const row = () => rowsOf("cohorts").find((c) => c.id === "c") as Record<string, unknown>;
    const snapshot = () => JSON.stringify(row());
    const update = (input: Partial<CohortInput> & { status?: string }) => quiet(() => updateCohort("c", input));
    const seed = (seats: { cohort_invites: unknown[]; enrollments: unknown[] }, over: Record<string, unknown> = {}) =>
      setTables({ cohorts: [cohortRow("c", over)], ...(seats as Record<string, Record<string, unknown>[]>) });
    /** The column each locked field writes, and its changed value. */
    const COLUMN = { visibility: "visibility", startDate: "start_date", weeks: "weeks", sessions: "sessions" } as const;

    for (const [seatName, seats] of HELD) {
      for (const field of LOCKED_FIELDS) {
        seed(seats);
        const before = snapshot();
        // Sent with a new label, as an edit form would: nothing of it is saved.
        const result = await update({ ...(CHANGES[field] as Partial<CohortInput>), label: "Renamed" });
        check(`${seatName}: a new ${field} is refused, and nothing is written`, !result.ok && result.error === EDIT_ERRORS.locked([field]) && snapshot() === before, result);
      }
    }
    for (const [seatName, seats] of FREE) {
      for (const field of LOCKED_FIELDS) {
        seed(seats);
        const result = await update(CHANGES[field] as Partial<CohortInput>);
        const want = (CHANGES[field] as Record<string, unknown>)[field];
        check(`${seatName}: a new ${field} saves`, result.ok && JSON.stringify(row()[COLUMN[field]]) === JSON.stringify(want), result);
      }
    }

    // Every other field saves while a seat is held or paid.
    const OTHER: [string, Partial<CohortInput>, string, unknown][] = [
      ["label", { label: "Winter A, evenings" }, "label", "Winter A, evenings"],
      ["location note", { locationLabel: "Court 3" }, "location_label", "Court 3"],
      ["minimum", { capacityMin: 4 }, "capacity_min", 4],
      ["capacity", { capacityMax: 8 }, "capacity_max", 8],
      ["lower level", { levelMin: 2 }, "level_min", 2],
      ["upper level", { levelMax: 2.5 }, "level_max", 2.5],
      ["hold hours", { inviteHoldHours: 24 }, "invite_hold_hours", 24],
      ["make-up weeks", { makeupMaxWeeks: 3 }, "makeup_max_weeks", 3],
      ["price (as today)", { priceCents: 28000 }, "price_cents", 28000],
      ["payment mode (as today)", { paymentMode: "etransfer" }, "payment_mode", "etransfer"],
    ];
    for (const [name, input, column, want] of OTHER) {
      seed(HELD[2][1]);
      const result = await update(input);
      check(`a paid seat: the ${name} still saves`, result.ok && row()[column] === want, result);
    }

    seed(HELD[1][1]);
    const whole = await update({ ...(SAME as Partial<CohortInput>), label: "Winter A, evenings", locationLabel: "Court 3", capacityMax: 8 });
    check("a paid seat: a form that sends every field, its locked ones unchanged, saves the label and the note", whole.ok && row().label === "Winter A, evenings" && row().location_label === "Court 3" && row().capacity_max === 8 && row().start_date === "2027-01-10", whole);

    // The seat records can't be read.
    for (const table of ["enrollments", "cohort_invites"]) {
      seed(FREE[0][1]);
      const before = snapshot();
      setReadFailure((t) => (t === table ? { code: "57014", message: "canceling statement due to statement timeout" } : null));
      const locked = await update({ startDate: "2027-01-17", label: "Renamed" });
      const label = await update({ label: "Renamed" });
      setReadFailure(null);
      check(`${table} can't be read: a new start date is refused with its line, nothing written`, !locked.ok && locked.error === "Couldn't check the seats, so nothing was saved. Try again." && before.includes('"start_date":"2027-01-10"') && row().start_date === "2027-01-10", locked);
      check("…and a label alone still saves", label.ok && row().label === "Renamed", label);
    }

    // set_status goes through updateCohort with a status alone: untouched.
    seed(HELD[2][1]);
    const cancelled = await update({ status: "cancelled" });
    check("a status alone (Cancel cohort, Mark running) is not this guard's: it saves with a paid seat", cancelled.ok && row().status === "cancelled", cancelled);

    // A draft and a cancelled cohort that still hold a paid seat are locked too.
    for (const status of ["draft", "cancelled", "confirmed", "running"]) {
      seed(HELD[2][1], { status });
      const result = await update({ startDate: "2027-01-17" });
      check(`a ${status} cohort with a paid seat: its start date is locked too`, !result.ok && row().start_date === "2027-01-10", result);
    }
  }

  // ─── 4. The route and the page ─────────────────────────────────────────────
  console.log("4. The refusal reaches the coach as the update's own error line");
  {
    const actions = read("src/lib/cohortActions.ts");
    const at = actions.indexOf("export async function updateCohort(");
    const body = actions.slice(at, actions.indexOf("\n}\n", at));
    check("updateCohort asks the guard before it builds or sends any write", at > 0 && body.indexOf("await editRefusal({") > 0 && body.indexOf("await editRefusal({") < body.indexOf("createServiceClient()") && body.includes("if (refused) return { ok: false, error: refused };"));
    check("…on the cohort read by id and the Back-to-draft guard's seat records", body.includes("cohort: await getCohortById(id),") && body.includes("readSeatRecords: cohortSeatRecords,"));
    const route = read("src/app/api/admin/cohorts/[id]/route.ts");
    const update = route.slice(route.indexOf('if (action === "update") {'), route.indexOf('return NextResponse.json({ error: "Unknown action." }'));
    check("the route's update writes only through updateCohort and answers its refusal with a 400", update.includes("const result = await updateCohort(id, patch as Partial<CohortInput>);\n      if (!result.ok) {\n        return NextResponse.json({ error: result.error }, { status: 400 });") && !/createServiceClient|\.from\(/.test(route));
    // The route hands updateCohort the values it checked (backlog #83):
    // each locked field that is sent still reaches the guard.
    const { cohortUpdatePatch } = await import("../lib/adminInput");
    const sentLocked = cohortUpdatePatch({ startDate: "2027-01-16", weeks: 6, visibility: "public", sessions: [{ day: "Sat", start: "12:00", end: "13:00" }] });
    check("…and passes each locked field through as sent", update.includes("const patch = cohortUpdatePatch(body);") && JSON.stringify(sentLocked) === JSON.stringify({ startDate: "2027-01-16", weeks: 6, visibility: "public", sessions: [{ day: "Sat", start: "12:00", end: "13:00" }] }));
    const page = read("src/app/admin/cohorts/[id]/AdminCohortDetailClient.tsx");
    const settings = page.slice(page.indexOf("function PaymentSettings("), page.indexOf("// ─── Invite section"));
    check("the page shows a refused update's line where it shows its other refusals", settings.includes('body: JSON.stringify({ action: "update", paymentMode: mode })') && settings.includes('setError(data.error ?? "That didn\'t save. Try again.");') && settings.includes('{error && <p className="text-sm text-red-300">{error}</p>}'));
  }

  console.log(failed === 0 ? "\nAll locked-edit checks passed." : `\n${failed} check(s) failed.`);
  process.exit(failed === 0 ? 0 : 1);
}

void main();
