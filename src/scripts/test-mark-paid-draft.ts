// Run from project root: npx tsx src/scripts/test-mark-paid-draft.ts
//
// Pins backlog #96, point 3: the coach's "Mark paid" on a draft cohort is
// refused before anything is written, so a draft never holds a paid seat.
// A hold that lapsed (its invite reads expired) no longer stops a cohort
// going back to draft, and "Mark paid" still took its payment there.
//   1. the rule and its line (markPaidRefusal): a draft only, and the way
//      out is true for a public draft and a private one;
//   2. the real adminMarkInvitePaid on a database held in memory
//      (./stub-seat-db): on a draft nothing is written: no invite, sign-up
//      row, $20, hold, class date or flag changes, and nobody is emailed;
//      on every other status it marks the seat as before;
//   3. the route: mark_paid answers the refusal with its line.
// Fix round 96b, point 1: a cohort that can't be read is refused too, before
// any write, with its own line (it was let through to the steps that follow).
// Point 4: the draft line stays true once the first class has started, when
// "Open to the public" refuses and the page no longer shows it: it leads
// with the invitation, which opens a draft of either kind at any time.
// No network, no Supabase, no Stripe, no inbox. Exits non-zero on any failure.

import "./stub-server-only";
import { rowsOf, setFlagsMigrated, setMigrated, setReadFailure, setTables } from "./stub-seat-db";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MARK_PAID_DRAFT_ERROR, MARK_PAID_UNREAD_ERROR, OPENING_ERRORS, OPEN_BUTTON, PRIVATE_LINE, REOPEN_ERRORS, decideOpening, markPaidRefusal, openingControl } from "../lib/cohortOpening";
import { adminMarkInvitePaid, createInvites } from "../lib/cohortActions";
import type { Cohort, CohortDbStatus } from "../types/cohort";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) failed++;
}

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");

/** Run with the console quiet, keeping what was logged: a stub email logs its send. */
async function quiet<T>(run: () => Promise<T>): Promise<{ result: T; logged: string }> {
  const saved = { log: console.log, warn: console.warn, error: console.error };
  const lines: string[] = [];
  console.log = console.warn = console.error = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  try {
    return { result: await run(), logged: lines.join("\n") };
  } finally {
    Object.assign(console, saved);
  }
}

const inMinutes = (n: number) => new Date(Date.now() + n * 60 * 1000);
const BOOKING = "44444444-4444-4444-8444-444444444444";
const TABLES = ["cohorts", "cohort_invites", "enrollments", "assessment_bookings", "cohort_sessions", "seat_holds", "payment_flags", "participants"];
const snapshot = () => JSON.stringify(TABLES.map((t) => rowsOf(t)));

/**
 * An e-transfer cohort with one player's spot: the invite (a live hold, or
 * one that lapsed), the sign-up row waiting on the transfer, and an unused
 * $20 from the player's assessment.
 */
function fixture(cohortStatus: string, inviteStatus: string, visibility = "public") {
  return {
    cohorts: [
      {
        id: "et",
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
        visibility,
        status: cohortStatus,
        invite_hold_hours: 48,
        makeup_max_weeks: 2,
        credit_followup: false,
        payment_mode: "etransfer",
        created_at: "2026-11-01T00:00:00.000Z",
      },
    ],
    cohort_invites: [
      {
        id: "i-ana",
        cohort_id: "et",
        email: "parent@example.com",
        status: inviteStatus,
        token: "t-ana",
        expires_at: inMinutes(inviteStatus === "expired" ? -600 : 600).toISOString(),
        invited_at: "2026-11-20T10:00:00.000Z",
        payment_method: "etransfer",
        payment_note: null,
        paid_at: null,
        participant_id: "pA",
        user_id: "u1",
        player_name: null,
      },
    ],
    participants: [{ id: "pA", account_id: "u1", full_name: "Ana Reyes", relationship: "child" }],
    enrollments: [{ id: "e-ana", cohort_id: "et", contact_email: "parent@example.com", participant_name: "Ana Reyes", status: "pending" }],
    assessment_bookings: [
      { id: BOOKING, user_id: "u1", participant_id: "pA", email: "parent@example.com", name: "Parent", status: "completed", paid: true, credit_status: "unused", created_at: "2026-11-10T00:00:00.000Z" },
    ],
    cohort_sessions: [],
    seat_holds: [],
    payment_flags: [],
  };
}

async function main() {
  // ─── 1. The rule and its line ──────────────────────────────────────────────
  console.log("1. Mark paid is refused on a draft, and only on a draft");
  {
    const STATUSES: CohortDbStatus[] = ["draft", "inviting", "confirmed", "running", "completed", "cancelled"];
    check("a draft is refused; every other status is not", STATUSES.every((s) => (markPaidRefusal({ dbStatus: s }) !== null) === (s === "draft")));
    check("a cohort that could not be read is refused too, with its own line (96b-1)", [markPaidRefusal(null), markPaidRefusal(undefined), markPaidRefusal({ dbStatus: undefined })].every((line) => line === MARK_PAID_UNREAD_ERROR));
    check("…the line: what happened, what it left alone, what to do", MARK_PAID_UNREAD_ERROR === "Couldn't check the cohort, so nothing was marked paid. Try again.");
    check("…in the pattern of the reopen line, with no dash, exclamation or filler", /^Couldn't check the \w+, so .+\. Try again\.$/.test(MARK_PAID_UNREAD_ERROR) && /^Couldn't check the \w+, so .+\. Try again\.$/.test(REOPEN_ERRORS.seatsUnread) && !/[!—–]|really|actually|\bjust\b/i.test(MARK_PAID_UNREAD_ERROR));
    check("the line: what is true, then what to do (96b-4)", MARK_PAID_DRAFT_ERROR === "This cohort is a draft, so nothing was marked paid. Open it again first: send an invitation, or use “Open to the public” if the page shows it.");
    check("…shorter than the line it replaces (28 words for 30)", MARK_PAID_DRAFT_ERROR.split(/\s+/).length === 28);
    check("…it names the page's own button", MARK_PAID_DRAFT_ERROR.includes(`“${OPEN_BUTTON}”`));
    check("…no dash, no exclamation, no filler", !/[!—–]|really|actually|\bjust\b/i.test(MARK_PAID_DRAFT_ERROR));
    // True for both: the button opens a public draft only, and a private one
    // opens by invitation, as its own line on the page says.
    const draft = (visibility: "public" | "private"): Cohort => ({
      id: "et", programId: "bootcamps", locationId: "", label: "Winter A", startDate: "2027-01-10", endDate: "", weeks: 6,
      sessions: [{ day: "Sun", start: "16:00", end: "17:00" }], capacityMin: 3, capacityMax: 6, priceCents: 21000, currency: "CAD",
      status: "upcoming", visibility, dbStatus: "draft",
    });
    check("true for a public draft: the button opens it", decideOpening({ move: "open", cohort: draft("public"), when: "2026-12-10T10:00" }).ok);
    const privateOpen = decideOpening({ move: "open", cohort: draft("private"), when: "2026-12-10T10:00" });
    check("true for a private draft: the button doesn't, an invitation does", !privateOpen.ok && privateOpen.error === PRIVATE_LINE && PRIVATE_LINE === "A private cohort opens when you send its first invitation.");
    check("…and an invitation sent from a draft opens it, public or private", read("src/lib/cohortActions.ts").includes('if (sent > 0 && cohort.dbStatus === "draft") {\n    await supabase.from("cohorts").update({ status: "inviting" }).eq("id", cohortId);'));

    // 96b-4: once the first class has started, the button refuses and the
    // page stops showing it, so the line may not send the coach to it.
    const STARTED = "2027-01-10T16:30";
    const startedOpen = decideOpening({ move: "open", cohort: draft("public"), when: STARTED });
    check("a public draft whose first class has started: “Open to the public” refuses", !startedOpen.ok && startedOpen.error === OPENING_ERRORS.started);
    const NO_SEATS = { inviteStatuses: [], enrollmentStatuses: [], sheetPaidRows: null };
    check("…and the page shows no such button there, as the line says (“if the page shows it”)", openingControl(draft("public"), NO_SEATS, STARTED) === null && openingControl(draft("private"), NO_SEATS, STARTED) === null && openingControl(draft("public"), NO_SEATS, "2026-12-10T10:00") === "open");
    check("…the line names the button only on that condition, and puts the invitation first", MARK_PAID_DRAFT_ERROR.includes(`use “${OPEN_BUTTON}” if the page shows it`) && MARK_PAID_DRAFT_ERROR.indexOf("send an invitation") < MARK_PAID_DRAFT_ERROR.indexOf(OPEN_BUTTON) && !/A public cohort opens with/.test(MARK_PAID_DRAFT_ERROR));
    // The invitation, for real: a draft of either kind, its first class long past.
    for (const visibility of ["public", "private"]) {
      setMigrated(true);
      setTables({ ...fixture("draft", "expired", visibility), cohorts: [{ ...fixture("draft", "expired", visibility).cohorts[0], start_date: "2026-11-01" }] });
      const sent = await quiet(() => createInvites("et", ["newplayer@example.com"]));
      check(`an invitation opens a ${visibility} draft whose first class has started`, sent.result.sent === 1 && rowsOf("cohorts")[0].status === "inviting", sent.result);
      const paid = await quiet(() => adminMarkInvitePaid("et", "i-ana", null));
      check("…and Mark paid then goes through", paid.result.ok && rowsOf("cohort_invites").find((i) => i.id === "i-ana")?.status === "paid", paid.result);
    }
  }

  // ─── 2. The real adminMarkInvitePaid, on a database held in memory ─────────
  console.log("2. adminMarkInvitePaid itself, on a database held in memory");
  {
    setMigrated(true);
    setFlagsMigrated(true);

    for (const visibility of ["public", "private"]) {
      for (const inviteStatus of ["expired", "invited"]) {
        setTables(fixture("draft", inviteStatus, visibility));
        const before = snapshot();
        const { result, logged } = await quiet(() => adminMarkInvitePaid("et", "i-ana", "e-transfer received Dec 1"));
        check(`a ${visibility} draft, the invite ${inviteStatus}: refused with the line`, !result.ok && result.error === MARK_PAID_DRAFT_ERROR, result);
        check("…nothing written: the invite, the sign-up row, the $20, holds, class dates and flags read as they did", snapshot() === before);
        check("…no receipt outcome, and nobody emailed", !("receipt" in result) && !/email|resend|receipt/i.test(logged), logged);
      }
    }

    setTables(fixture("draft", "expired"));
    const missing = await quiet(() => adminMarkInvitePaid("et", "i-nobody", null));
    check("an invite that isn't there still reads \"Invite not found.\"", !missing.result.ok && missing.result.error === "Invite not found.");

    // Every other status: the seat is marked exactly as before.
    for (const status of ["inviting", "confirmed", "running", "completed", "cancelled"]) {
      for (const inviteStatus of ["invited", "expired"]) {
        setTables(fixture(status, inviteStatus));
        const { result } = await quiet(() => adminMarkInvitePaid("et", "i-ana", "e-transfer received Dec 1"));
        const invite = rowsOf("cohort_invites")[0];
        check(
          `a ${status} cohort, the invite ${inviteStatus}: marked paid as before (the invite, its note, the sign-up row, the $20)`,
          result.ok && invite.status === "paid" && invite.payment_method === "etransfer" && String(invite.payment_note).includes("e-transfer received Dec 1") && rowsOf("enrollments")[0].status === "paid" && rowsOf("assessment_bookings")[0].credit_status !== "unused" && result.receipt !== undefined,
          result
        );
      }
    }

    // The cohort can't be read (96b-1): refused before any write, on every
    // status it might have, and marked as before once the read is back.
    for (const status of ["draft", "inviting", "confirmed"]) {
      for (const inviteStatus of ["invited", "expired"]) {
        setTables(fixture(status, inviteStatus));
        const before = snapshot();
        setReadFailure((table) => (table === "cohorts" ? { code: "57014", message: "canceling statement due to statement timeout" } : null));
        const { result, logged } = await quiet(() => adminMarkInvitePaid("et", "i-ana", "e-transfer received Dec 1"));
        setReadFailure(null);
        check(`the cohort can't be read (it is ${status}, the invite ${inviteStatus}): refused with its line`, !result.ok && result.error === MARK_PAID_UNREAD_ERROR, result);
        check("…nothing written: the invite, the sign-up row, the $20, holds, class dates and flags read as they did", snapshot() === before);
        check("…no receipt outcome, and nobody emailed", !("receipt" in result) && !/email|resend|receipt/i.test(logged), logged);
      }
    }
    setTables(fixture("inviting", "invited"));
    setReadFailure((table) => (table === "cohorts" ? { code: "57014", message: "canceling statement due to statement timeout" } : null));
    const unread = await quiet(() => adminMarkInvitePaid("et", "i-ana", null));
    setReadFailure(null);
    const retried = await quiet(() => adminMarkInvitePaid("et", "i-ana", null));
    check("…and the same click once the cohort reads again marks the seat", !unread.result.ok && retried.result.ok && rowsOf("cohort_invites")[0].status === "paid" && rowsOf("enrollments")[0].status === "paid", retried.result);
    setTables({ ...fixture("inviting", "invited"), cohorts: [] });
    const gone = await quiet(() => adminMarkInvitePaid("et", "i-ana", null));
    check("a cohort that isn't there is refused the same way, nothing marked", !gone.result.ok && gone.result.error === MARK_PAID_UNREAD_ERROR && rowsOf("cohort_invites")[0].status === "invited", gone.result);

    // A draft ends with no paid seat, whichever record is read.
    setTables(fixture("draft", "expired"));
    await quiet(() => adminMarkInvitePaid("et", "i-ana", null));
    check("after the refusal the draft holds no paid seat on any record", rowsOf("cohort_invites").every((i) => i.status !== "paid") && rowsOf("enrollments").every((e) => e.status !== "paid") && rowsOf("cohorts")[0].status === "draft");
  }

  // ─── 3. The wiring ─────────────────────────────────────────────────────────
  console.log("3. The refusal comes before every write, and reaches the coach");
  {
    const actions = read("src/lib/cohortActions.ts");
    const at = actions.indexOf("export async function adminMarkInvitePaid(");
    const body = actions.slice(at, actions.indexOf("\n}\n", at));
    const refusedAt = body.indexOf("markPaidRefusal(cohortBefore)");
    check("adminMarkInvitePaid asks the rule before it marks, settles, spends a credit or sends", refusedAt > 0 && ["markInvitePaidAndMaybeConfirm(", "settleEtransferEnrollment(", "inviteAmountDueCents(", "sendMarkPaidReceipt("].every((step) => body.indexOf(step) > refusedAt));
    check("…and the card rails are untouched: the rule sits in the coach's action only", (actions.match(/markPaidRefusal\(/g) ?? []).length === 1);
    const route = read("src/app/api/admin/cohorts/[id]/route.ts");
    check("the route's mark_paid answers a refusal with its line and a 400", route.includes("const result = await adminMarkInvitePaid(id, inviteId, note);\n      if (!result.ok) {\n        return NextResponse.json({ error: result.error }, { status: 400 });"));
    const page = read("src/app/admin/cohorts/[id]/AdminCohortDetailClient.tsx");
    check("the page shows it on the invite's own row, where its other refusals show", page.includes('onClick={() => void post({ action: "mark_paid", inviteId: invite.id, note })}') && page.includes('setError(data.error ?? "Failed.");'));
  }

  console.log(failed === 0 ? "\nAll mark-paid-on-a-draft checks passed." : `\n${failed} check(s) failed.`);
  process.exit(failed === 0 ? 0 : 1);
}

void main();
