// Run: npx tsx src/scripts/test-payment-leftovers-fix-round.ts   (also part of `npm test`)
//
// Backlog #110, fix round 110b. A live card payment that lands on a cohort
// that is not open always reaches the coach, exactly once, and never leaves a
// paid spot on a hidden draft, even when a read fails or a Cancel lands at
// the same moment; and every "Record the $20" line tells the coach what is
// true. The real functions run against the in-memory stand-in for the
// database (stub-seat-db.ts): nothing leaves this process, sample people only.

import "./stub-server-only";
import { rowsOf, setAfterQuery, setFlagsMigrated, setMigrated, setReadFailure, setTables } from "./stub-seat-db";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { maybeConfirmCohort, reopenDraftForPayment, setCohortStatus } from "../lib/cohortActions";
import { OPENING_ERRORS } from "../lib/cohortOpening";
import { enrollmentStatuses, participantNamesOf, setEnrollmentStatusByIds } from "../lib/supabase/enrollmentActions";
import { buildPaidOntoClosedCohortAdminEmail } from "../lib/paymentNoticeBodies";
import { settleEnrollmentPayment, type SettlementDeps, type SettlementInput } from "../lib/paymentSettlement";
import { paymentRowsToMove } from "../lib/enrollGate";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) failed++;
}

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");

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

const PRICE = 21000;
const EMAIL = "parent@example.com";
const TIMEOUT = { code: "57014", message: "canceling statement due to statement timeout" };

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

/**
 * One live card payment whose hold ran out before it landed, settled by the
 * real steps on the rows in memory: the real status check and reopen, the
 * real confirmation, the real claim, and the coach's email as the webhook
 * builds it (kept here, never sent). `min` 2: this payment's spot meets the
 * minimum. `withRows` false: a checkout that saved no database rows, so its
 * Sheet row is the claim and a step that fails after it is held to the end.
 */
function payment(status: string, opts: { min?: number; withRows?: boolean } = {}) {
  const min = opts.min ?? 3;
  const withRows = opts.withRows ?? true;
  setMigrated(true);
  setFlagsMigrated(true);
  setTables({
    cohorts: [cohortRow("c1", { status, capacity_min: min })],
    cohort_invites: [],
    participants: [],
    enrollments: [
      { id: "e-leo", cohort_id: "c1", contact_email: EMAIL, participant_name: "Leo Reyes", status: withRows ? "pending" : "paid", created_at: "2026-11-20T10:00:00.000Z" },
      { id: "e-old", cohort_id: "c1", contact_email: "first@example.com", participant_name: "Ivy Stone", status: min === 2 ? "paid" : "pending", created_at: "2026-11-19T10:00:00.000Z" },
    ],
    cohort_sessions: [],
    seat_holds: [],
    assessment_bookings: [],
    payment_flags: [],
  });
  const snapshot = { header: ["cohort_id", "contact_email", "status"], rows: [["c1", EMAIL, "pending"]] };
  const sent: ReturnType<typeof buildPaidOntoClosedCohortAdminEmail>[] = [];
  const w = { account: 0, confirmAsked: 0 };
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
    reopenIfDraft: () => reopenDraftForPayment("c1"),
    emailClosedCohort: async ({ reopened }) => {
      const playerNames = await participantNamesOf(["e-leo"]).catch(() => []);
      sent.push(buildPaidOntoClosedCohortAdminEmail({ sessionId: "cs_live_late", cohortLabel: "Winter A", cohortId: "c1", payerEmail: EMAIL, playerNames, reopened }));
    },
    confirmCohort: () => {
      w.confirmAsked += 1;
      return maybeConfirmCohort("c1");
    },
    log: () => {},
    warn: () => {},
  };
  const input: SettlementInput = { sessionId: "cs_live_late", outcome: "paid", cohortId: "c1", contactEmail: EMAIL, sheetRows: [2], enrollmentIds: withRows ? ["e-leo"] : [], creditBookingIds: [], perCreditCents: 0, participantIds: [], holdIds: [] };
  /** One delivery: its result, or `threw` when it failed (Stripe sends it again). */
  const deliver = async () => {
    try {
      return { threw: false as const, result: await quiet(() => settleEnrollmentPayment(deps, input)) };
    } catch {
      return { threw: true as const, result: null };
    }
  };
  return { w, sent, snapshot, deps, input, deliver };
}
const cohortStatus = () => String(rowsOf("cohorts")[0].status);
const leo = () => String(rowsOf("enrollments").find((r) => r.id === "e-leo")?.status);
const sessions = () => rowsOf("cohort_sessions").length;

/** The cohort's read fails `times` times, then works again. */
function failCohortReads(times: number) {
  let left = times;
  setReadFailure((table) => (table === "cohorts" && left-- > 0 ? TIMEOUT : null));
}

async function main() {
  console.log("1. A cohort read that fails is retried, never read as \"nothing to do\"");
  {
    // The spot meets the minimum: the case where the draft went straight to confirmed.
    {
      const p = payment("draft", { min: 2 });
      failCohortReads(1);
      const first = await p.deliver();
      setReadFailure(null);
      check("a live payment onto a draft whose cohort read fails: that delivery fails, so Stripe sends it again (it answered 200)", first.threw, first);
      check("…the money and the paid records are in place all the same", leo() === "paid" && p.snapshot.rows[0][2] === "paid");
      check("…nothing confirms: the cohort is still a draft, with no class dates (it went straight to confirmed)", cohortStatus() === "draft" && sessions() === 0 && p.w.confirmAsked === 0, { status: cohortStatus(), confirmAsked: p.w.confirmAsked });
      check("…and nobody is emailed about the cohort yet", p.sent.length === 0);
      const second = await p.deliver();
      check("the next delivery reopens the cohort and confirms it as usual at its minimum, with its class dates", !second.threw && cohortStatus() === "confirmed" && sessions() > 0, { second, status: cohortStatus() });
      check("…and emails the coach once: paid onto a draft, opened again", p.sent.length === 1 && p.sent[0].subject === "Paid onto a draft, opened again: Leo Reyes, Winter A", p.sent.map((e) => e.subject));
      const third = await p.deliver();
      check("a third delivery changes nothing and sends nothing", !third.threw && cohortStatus() === "confirmed" && p.sent.length === 1 && p.w.account === 1);
    }
    // Under the minimum: opened again, not confirmed.
    {
      const p = payment("draft");
      failCohortReads(1);
      const first = await p.deliver();
      setReadFailure(null);
      const second = await p.deliver();
      check("under the minimum: the failed delivery leaves the draft, the next opens it and tells the coach once", first.threw && !second.threw && cohortStatus() === "inviting" && sessions() === 0 && p.sent.length === 1, { first, second, status: cohortStatus(), sent: p.sent.length });
    }
    // The read keeps failing: every delivery fails, and the draft is never confirmed.
    {
      const p = payment("draft", { min: 2 });
      failCohortReads(2);
      const a = await p.deliver();
      const b = await p.deliver();
      setReadFailure(null);
      check("a read that fails twice fails both deliveries: still a draft, nobody emailed", a.threw && b.threw && cohortStatus() === "draft" && p.sent.length === 0 && sessions() === 0);
      await p.deliver();
      check("…and the delivery after it settles it: confirmed, one email", cohortStatus() === "confirmed" && p.sent.length === 1);
    }
    // A payment with no database rows: its later steps still run, the confirmation does not.
    {
      const p = payment("draft", { min: 2, withRows: false });
      failCohortReads(1);
      const first = await p.deliver();
      setReadFailure(null);
      check("a payment with no database rows: the failed read is held to the end, and the confirmation waits for the next delivery", first.threw && p.w.confirmAsked === 0 && cohortStatus() === "draft" && p.sent.length === 0 && p.w.account === 1, { first, w: p.w, status: cohortStatus() });
      await p.deliver();
      check("…which opens it, tells the coach once and confirms it", cohortStatus() === "confirmed" && p.sent.length === 1 && p.w.account === 1);
    }
    // The function itself.
    {
      payment("draft");
      failCohortReads(1);
      let threw = false;
      await quiet(() => reopenDraftForPayment("c1")).catch(() => void (threw = true));
      setReadFailure(null);
      check("the status check throws on a failed read and writes nothing", threw && cohortStatus() === "draft");
      check("a cohort that is not there is still left alone: null, no throw", (await quiet(() => reopenDraftForPayment("nope"))) === null);
      for (const status of ["inviting", "confirmed", "running", "completed"]) {
        payment(status);
        check(`a ${status} cohort is still the ordinary payment: null, nothing moved`, (await quiet(() => reopenDraftForPayment("c1"))) === null && cohortStatus() === status);
      }
      // A site with no database (local development) answers null without a read, as before.
      payment("draft");
      const saved = process.env.SUPABASE_SERVICE_ROLE_KEY;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      let offThrew = false;
      const off = await quiet(() => reopenDraftForPayment("c1")).catch(() => void (offThrew = true));
      process.env.SUPABASE_SERVICE_ROLE_KEY = saved;
      check("with no database set up it answers null and does not throw, as before", off === null && !offThrew && cohortStatus() === "draft");
    }
    const actions = read("src/lib/cohortActions.ts");
    const at = actions.indexOf("export async function reopenDraftForPayment(");
    const body = actions.slice(at, actions.indexOf("\n}\n", at));
    check("the status check reads with the reader that throws, never with getCohortById", body.includes("await readCohortOrThrow(cohortId)") && !body.includes("getCohortById("));
  }

  console.log("\n2. A Cancel between the status check and the reopen is still reported");
  {
    /** Run `step` once, right after the next read of the cohort: what another request does in that instant. */
    const afterNextCohortRead = (step: () => Promise<unknown> | void) => {
      let done = false;
      setAfterQuery(async (table, op) => {
        if (done || table !== "cohorts" || op !== "select") return;
        done = true;
        await step();
      });
    };
    const setStatus = (status: string) => void (rowsOf("cohorts")[0].status = status);

    // The Cancel lands first: after the payment read "draft", before its reopen.
    {
      const p = payment("draft", { min: 2 });
      afterNextCohortRead(() => setStatus("cancelled"));
      const first = await p.deliver();
      setAfterQuery(null);
      check("the coach's Cancel lands between the read and the reopen: the cohort stays cancelled, nothing reopens or confirms", !first.threw && cohortStatus() === "cancelled" && sessions() === 0 && leo() === "paid", { first, status: cohortStatus() });
      check("…and the coach is told, as for any cancelled cohort (nothing was sent)", p.sent.length === 1 && p.sent[0].subject === "Paid onto a cancelled cohort: Leo Reyes, Winter A" && p.sent[0].text.includes("the cohort stays cancelled, and nothing has been refunded"), p.sent.map((e) => e.subject));
      await p.deliver();
      check("delivered again: still cancelled, still one email", cohortStatus() === "cancelled" && p.sent.length === 1);
    }
    // The other order: the reopen lands first, inside the coach's Cancel.
    {
      const p = payment("draft");
      let delivery: Awaited<ReturnType<typeof p.deliver>> | null = null;
      // The coach's request read "draft"; the payment settles before its write.
      afterNextCohortRead(async () => {
        setAfterQuery(null);
        delivery = await p.deliver();
      });
      const cancel = await quiet(() => setCohortStatus("c1", "cancelled"));
      setAfterQuery(null);
      check("the reopen lands first: the cohort is open with its paid spot, and the coach is emailed that it was opened again", delivery !== null && cohortStatus() === "inviting" && leo() === "paid" && p.sent.length === 1 && p.sent[0].subject.startsWith("Paid onto a draft, opened again"), { status: cohortStatus(), sent: p.sent.map((e) => e.subject) });
      check("…and the Cancel that read a draft moves nothing: the coach is told to refresh", !cancel.ok && cancel.error === OPENING_ERRORS.changed && cohortStatus() === "inviting", cancel);
    }
    // The function's own answers when its write moves nothing.
    {
      payment("draft");
      afterNextCohortRead(() => setStatus("cancelled"));
      const found = await quiet(() => reopenDraftForPayment("c1"));
      setAfterQuery(null);
      check("cancelled in between answers \"cancelled\" (it answered null)", found === "cancelled" && cohortStatus() === "cancelled", found);
    }
    for (const status of ["inviting", "confirmed"]) {
      payment("draft");
      afterNextCohortRead(() => setStatus(status));
      const found = await quiet(() => reopenDraftForPayment("c1"));
      setAfterQuery(null);
      check(`opened in between (${status}) answers null, as before: whoever opened it has told the coach or is the coach`, found === null && cohortStatus() === status, found);
    }
    {
      // Cancelled and reopened to a draft in between: the write moved nothing, yet it is a draft.
      const p = payment("draft");
      // The reopen's write misses a cohort that reads "cancelled" as it is written; then it is a draft again.
      afterNextCohortRead(() => {
        setStatus("cancelled");
        setAfterQuery((table, op) => {
          if (table === "cohorts" && op === "update") {
            setAfterQuery(null);
            setStatus("draft");
          }
        });
      });
      const first = await p.deliver();
      setAfterQuery(null);
      check("still a draft after a write that moved nothing: the delivery fails, nothing confirms, nobody is emailed", first.threw && cohortStatus() === "draft" && p.sent.length === 0 && p.w.confirmAsked === 0, { first, status: cohortStatus() });
      const second = await p.deliver();
      check("…and the next delivery opens it and tells the coach once", !second.threw && cohortStatus() === "inviting" && p.sent.length === 1 && p.sent[0].subject.startsWith("Paid onto a draft, opened again"));
    }
    {
      // The second read fails: thrown, so the delivery is sent again.
      const p = payment("draft");
      afterNextCohortRead(() => {
        setStatus("cancelled");
        setReadFailure((table) => (table === "cohorts" ? TIMEOUT : null));
      });
      const first = await p.deliver();
      setAfterQuery(null);
      setReadFailure(null);
      check("a second read that fails sends the delivery back to Stripe, with nobody emailed yet", first.threw && p.sent.length === 0 && cohortStatus() === "cancelled");
    }
  }

  console.log("\nWiring");
  {
    const pkg = read("package.json");
    check("npm test runs this file", pkg.includes("npx tsx src/scripts/test-payment-leftovers-fix-round.ts"));
  }

  // Keep the stand-in's hooks clear for whatever runs next in this process.
  setAfterQuery(null);
  setReadFailure(null);

  if (failed > 0) {
    console.log(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll fix round 110b checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
