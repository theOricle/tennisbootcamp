// Run: npx tsx src/scripts/test-payment-leftovers-fix-round.ts   (also part of `npm test`)
//
// Backlog #110, fix round 110b. A live card payment that lands on a cohort
// that is not open always reaches the coach, exactly once, and never leaves a
// paid spot on a hidden draft, even when a read fails or a Cancel lands at
// the same moment; and every "Record the $20" line tells the coach what is
// true. The real functions run against the in-memory stand-in for the
// database (stub-seat-db.ts): nothing leaves this process, sample people only.

import "./stub-server-only";
import { rowsOf, setAfterQuery, setFlagsMigrated, setMigrated, setReadFailure, setTables, setWriteFailure } from "./stub-seat-db";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { adminMarkInvitePaid, adminMarkInviteUnpaid, adminRecordInviteCredit, maybeConfirmCohort, reopenDraftForPayment, setCohortStatus } from "../lib/cohortActions";
import { InviteItem, type InviteRow as AdminInviteRow } from "../app/admin/cohorts/[id]/AdminCohortDetailClient";
import { OPENING_ERRORS } from "../lib/cohortOpening";
import { enrollmentStatuses, participantNamesOf, setEnrollmentStatusByIds } from "../lib/supabase/enrollmentActions";
import { buildPaidOntoClosedCohortAdminEmail } from "../lib/paymentNoticeBodies";
import { settleEnrollmentPayment, type SettlementDeps, type SettlementInput } from "../lib/paymentSettlement";
import { paymentRowsToMove } from "../lib/enrollGate";
import { claimCancelledCohortNotice, listOpenPaymentFlags } from "../lib/paymentFlagsDb";
import { CANCELLED_NOTICE_KIND, CREDIT_HELD_BY_PAYMENT_LINE, CREDIT_NOTHING_LEFT_LINE, RECORD_CREDIT_BUTTON, creditUsedTwiceLine } from "../lib/paymentFlags";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) failed++;
}

const words = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
/** No dash used as punctuation (the voice brief): a hyphen inside a word is fine. */
const noDash = (line: string) => !/[—–]| - /.test(line);
const wordCount = (line: string) => line.trim().split(/\s+/).length;
const inMinutes = (n: number) => new Date(Date.now() + n * 60 * 1000);

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");

/**
 * Run with the console quiet: the functions under test log stub emails and
 * skipped page refreshes. Two runs at the same moment share one quiet spell.
 */
const loud = { log: console.log, warn: console.warn, error: console.error };
let quietRuns = 0;
async function quiet<T>(run: () => Promise<T>): Promise<T> {
  quietRuns += 1;
  console.log = console.warn = console.error = () => {};
  try {
    return await run();
  } finally {
    quietRuns -= 1;
    if (quietRuns === 0) Object.assign(console, loud);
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
function payment(status: string, opts: { min?: number; withRows?: boolean; outcome?: "paid" | "test" } = {}) {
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
    claimCancelledNotice: () => claimCancelledCohortNotice({ sessionId: "cs_live_late", cohortId: "c1", email: EMAIL }),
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
  const input: SettlementInput = { sessionId: "cs_live_late", outcome: opts.outcome ?? "paid", cohortId: "c1", contactEmail: EMAIL, sheetRows: [2], enrollmentIds: withRows ? ["e-leo"] : [], creditBookingIds: [], perCreditCents: 0, participantIds: [], holdIds: [] };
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

  console.log("\n3. The cancelled-cohort email goes once, whichever delivery gets there");
  {
    const CANCELLED = "Paid onto a cancelled cohort: Leo Reyes, Winter A";
    const notices = () => rowsOf("payment_flags").filter((f) => f.kind === CANCELLED_NOTICE_KIND);

    // The read fails on the delivery that makes the claim.
    {
      const p = payment("cancelled", { min: 1 });
      failCohortReads(1);
      const first = await p.deliver();
      setReadFailure(null);
      check("a failed read on the claiming delivery: it fails with its paid records in place, and nobody is emailed yet", first.threw && leo() === "paid" && p.w.account === 1 && p.sent.length === 0 && notices().length === 0, { first, sent: p.sent.length });
      const retry = await p.deliver();
      check("the retry tells the coach, though it made no claim (the email was lost for good)", !retry.threw && retry.result?.stage === "redelivery" && p.sent.length === 1 && p.sent[0].subject === CANCELLED, { retry, sent: p.sent.map((e) => e.subject) });
      check("…and the cohort stays cancelled, with nothing confirmed", cohortStatus() === "cancelled" && sessions() === 0);
      await p.deliver();
      await p.deliver();
      check("delivered twice more: still one email", p.sent.length === 1 && notices().length === 1);
    }
    // A delivery that stopped right after its claim.
    {
      const p = payment("cancelled", { min: 1 });
      await setEnrollmentStatusByIds(["e-leo"], ["pending"], "paid");
      p.snapshot.rows[0][2] = "paid";
      const retry = await p.deliver();
      check("a delivery that stopped right after its claim is finished by the retry, email included", !retry.threw && retry.result?.stage === "redelivery" && p.sent.length === 1 && p.sent[0].subject === CANCELLED && p.w.account === 0, { retry, sent: p.sent.length });
    }
    // Two deliveries that both read cancelled.
    {
      const p = payment("cancelled", { min: 1 });
      const both = await Promise.all([p.deliver(), p.deliver()]);
      check("two deliveries at the same moment that both read cancelled: one email", both.every((d) => !d.threw) && p.sent.length === 1 && notices().length === 1, { sent: p.sent.length, notices: notices().length });
    }
    {
      const p = payment("cancelled", { min: 1 });
      await p.deliver();
      await p.deliver();
      check("…and one after the other: one email, from the first", p.sent.length === 1 && p.sent[0].subject === CANCELLED);
    }
    // A payment with no database rows.
    {
      const p = payment("cancelled", { min: 1, withRows: false });
      failCohortReads(1);
      const first = await p.deliver();
      setReadFailure(null);
      const retry = await p.deliver();
      check("a payment with no database rows, read failed then delivered again: one email", first.threw && !retry.threw && p.sent.length === 1, { first, retry, sent: p.sent.length });
    }
    // A Cancel between the read and the reopen (point 2), then delivered again.
    {
      const p = payment("draft");
      let done = false;
      setAfterQuery((table, op) => {
        if (done || table !== "cohorts" || op !== "select") return;
        done = true;
        rowsOf("cohorts")[0].status = "cancelled";
      });
      await p.deliver();
      setAfterQuery(null);
      await p.deliver();
      check("a Cancel that landed mid-delivery, then a redelivery: one email between them", p.sent.length === 1 && p.sent[0].subject === CANCELLED && notices().length === 1);
    }
    // The record itself fails to write.
    {
      const p = payment("cancelled", { min: 1 });
      let failures = 1;
      setWriteFailure((table, op) => (table === "payment_flags" && op === "insert" && failures-- > 0 ? TIMEOUT : null));
      const first = await p.deliver();
      setWriteFailure(null);
      check("a record that fails to write sends the delivery back to Stripe: no email without its record", first.threw && p.sent.length === 0 && notices().length === 0, first);
      await p.deliver();
      check("…and the next delivery writes it and sends the one email", p.sent.length === 1 && notices().length === 1);
    }
    // What the record is, and that the admin page never lists it.
    {
      const p = payment("cancelled", { min: 1 });
      await p.deliver();
      const row = notices()[0];
      check("the record is one row per checkout session, of its own kind", notices().length === 1 && row?.ref === "cs_live_late" && row.stripe_session_id === "cs_live_late" && row.cohort_id === "c1" && row.email === EMAIL && /^[a-z_]{1,40}$/.test(CANCELLED_NOTICE_KIND), row);
      check("…written already closed, so \"Needs a look\" never lists it", Boolean(row?.resolved_at) && (await listOpenPaymentFlags("c1")).length === 0, row);
      check("asked again for the same session it answers false; another session is its own", (await claimCancelledCohortNotice({ sessionId: "cs_live_late", cohortId: "c1" })) === false && (await claimCancelledCohortNotice({ sessionId: "cs_live_other", cohortId: "c1" })) === true);
    }
    // Before migration 0015: no record to keep, so the claiming delivery sends it, as before.
    {
      const p = payment("cancelled", { min: 1 });
      setFlagsMigrated(false);
      const first = await p.deliver();
      const again = await p.deliver();
      check("with no flags table the email is the claiming delivery's, once, as before", !first.threw && !again.threw && p.sent.length === 1 && (await quiet(() => claimCancelledCohortNotice({ sessionId: "cs_x", cohortId: "c1" }))) === null, { first, again, sent: p.sent.length });
      setFlagsMigrated(true);
    }
    // A draft that is opened again writes no such record, and a test payment asks for nothing.
    {
      const p = payment("draft");
      await p.deliver();
      check("a draft opened again keeps its own once-only rule and writes no record", p.sent.length === 1 && notices().length === 0);
      const t = payment("cancelled", { min: 1, outcome: "test" });
      const result = await t.deliver();
      check("a test payment onto a cancelled cohort reads nothing, records nothing and emails nobody", !result.threw && leo() === "test_paid" && t.sent.length === 0 && rowsOf("payment_flags").length === 0 && cohortStatus() === "cancelled");
    }
    const hook = read("src/app/api/webhooks/stripe/route.ts");
    check("the webhook asks for the record by its checkout session", /claimCancelledNotice: \(\) =>\s*claimCancelledCohortNotice\(\{ sessionId: session\.id, cohortId, email: contactEmail \}\),/.test(hook));
    const flagsDb = read("src/lib/paymentFlagsDb.ts");
    const at = flagsDb.indexOf("export async function claimCancelledCohortNotice(");
    check("no migration: the record is a row of the flags table that is already live", at > 0 && flagsDb.slice(at, at + 900).includes('.from("payment_flags").insert({') && !/cancelled_cohort_notice/.test(read("supabase/migrations/0016_paid_rows_each_a_seat.sql")));
  }

  console.log("\n4. The coach learns when one $20 came off two prices");
  {
    const BOOKING = "88888888-8888-4888-8888-888888888888";
    const PARENT = "parent@example.com";
    const fixture = () => ({
      cohorts: [cohortRow("et", { payment_mode: "etransfer" }), cohortRow("b", { label: "Winter B" })],
      cohort_invites: [{ id: "i-ana", cohort_id: "et", email: PARENT, status: "invited", token: "t-ana", expires_at: inMinutes(600).toISOString(), invited_at: "2026-11-20T10:00:00.000Z", payment_method: "etransfer", payment_note: null, paid_at: null, participant_id: "pA", user_id: "u1", player_name: null }],
      participants: [
        { id: "pA", account_id: "u1", full_name: "Ana Reyes", relationship: "child" },
        { id: "pM", account_id: "u1", full_name: "Mia Reyes", relationship: "child" },
      ],
      enrollments: [{ id: "e-ana", cohort_id: "et", contact_email: PARENT, participant_name: "Ana Reyes", status: "pending" }] as Record<string, unknown>[],
      assessment_bookings: [{ id: BOOKING, user_id: "u1", participant_id: null, email: PARENT, name: "Parent", status: "completed", paid: true, credit_status: "unused", created_at: "2026-11-10T00:00:00.000Z" }],
      cohort_sessions: [], seat_holds: [] as Record<string, unknown>[], payment_flags: [],
    });
    /** Ana's spot is marked paid with the $20 off, and the write that records the $20 fails: its line is on the page. */
    const markWithFailedCredit = async () => {
      setMigrated(true);
      setFlagsMigrated(true);
      setTables(fixture());
      setWriteFailure((table, op) => (table === "assessment_bookings" && op === "update" ? TIMEOUT : null));
      await quiet(() => adminMarkInvitePaid("et", "i-ana", null));
      setWriteFailure(null);
    };
    /** Another payment takes the same $20 off its own price and lands: its hold is a paid seat that names the booking. */
    const otherPayment = (over: Record<string, unknown>, row: Record<string, unknown> | null) => {
      rowsOf("seat_holds").push({ id: "h-other", cohort_id: "b", email: PARENT, seat_key: "p:pM", kind: "card", status: "paid", expires_at: inMinutes(-5).toISOString(), paid_at: new Date().toISOString(), credit_booking_id: BOOKING, invite_id: null, ...over });
      if (row) rowsOf("enrollments").push({ id: "e-other", cohort_id: "b", contact_email: PARENT, participant_name: "Mia Reyes", status: "paid", ...row });
      rowsOf("assessment_bookings")[0].credit_status = "applied";
    };
    const press = () => quiet(() => adminRecordInviteCredit("et", "i-ana"));
    const TAIL = "The $20 is recorded as used on the other one, so nothing was recorded here. Settle the extra $20 with the family.";

    await markWithFailedCredit();
    check("the unrecorded $20 has its line on the page, and still reads unused", (await listOpenPaymentFlags("et")).length === 1 && rowsOf("assessment_bookings")[0].credit_status === "unused");
    otherPayment({}, {});
    const twice = await press();
    check("a sibling's card payment in another cohort used the same $20: the answer names that cohort and player (it only said \"It was already used\")", twice.ok && twice.nothingLeft === true && twice.usedOn?.cohort === "Winter B" && twice.usedOn.player === "Mia Reyes" && !twice.usedOn.sameCohort, twice);
    check("…in plain words, with the coach's step", twice.usedOn !== undefined && creditUsedTwiceLine(twice.usedOn) === `This family had the $20 off two prices: this spot and the one for Mia Reyes in Winter B. ${TAIL}`, twice.usedOn && creditUsedTwiceLine(twice.usedOn));
    check("…and the line clears as today, since there is nothing left to record", twice.recorded === true && (await listOpenPaymentFlags("et")).length === 0);

    await markWithFailedCredit();
    otherPayment({ cohort_id: "b", seat_key: "p:pA" }, { participant_name: "Ana Reyes" });
    const samePlayer = await press();
    check("the same player's spot in another cohort is a second price too", samePlayer.usedOn?.cohort === "Winter B" && samePlayer.usedOn.player === "Ana Reyes", samePlayer);

    await markWithFailedCredit();
    otherPayment({ cohort_id: "et", seat_key: "n:mia reyes", kind: "etransfer", invite_id: "i-mia" }, { cohort_id: "et" });
    const sibling = await press();
    check("a sibling's spot in this cohort, typed by name: named as the family typed it, \"in this cohort\"", sibling.usedOn?.sameCohort === true && sibling.usedOn.player === "Mia Reyes" && creditUsedTwiceLine(sibling.usedOn) === `This family had the $20 off two prices: this spot and the one for Mia Reyes in this cohort. ${TAIL}`, sibling);

    // This seat's own record is never a second price.
    await markWithFailedCredit();
    otherPayment({ cohort_id: "et", seat_key: "p:pA", kind: "etransfer", invite_id: "i-ana" }, null);
    const ownTied = await press();
    check("this spot's own e-transfer hold names the $20: not two prices, today's line stays", ownTied.nothingLeft === true && ownTied.usedOn === undefined && (await listOpenPaymentFlags("et")).length === 0, ownTied);
    await markWithFailedCredit();
    otherPayment({ cohort_id: "et", seat_key: "p:pA" }, null);
    const ownCard = await press();
    check("…nor is a card payment for this same spot (a spot paid twice has its own line)", ownCard.nothingLeft === true && ownCard.usedOn === undefined, ownCard);

    // Nothing says who used it.
    await markWithFailedCredit();
    rowsOf("assessment_bookings")[0].credit_status = "applied";
    const unknown = await press();
    check("when no record says who used it, today's line stays", unknown.nothingLeft === true && unknown.usedOn === undefined && CREDIT_NOTHING_LEFT_LINE === "No unused $20 is left for this spot, so there was nothing to record. It was already used.", unknown);

    // The other payment went back.
    await markWithFailedCredit();
    otherPayment({}, { status: "refunded" });
    const refunded = await press();
    check("a payment that was refunded since is not a second price", refunded.nothingLeft === true && refunded.usedOn === undefined, refunded);

    // The records cannot be read: nothing is claimed on a guess.
    await markWithFailedCredit();
    otherPayment({}, {});
    setReadFailure((table) => (table === "seat_holds" ? TIMEOUT : null));
    const unread = await press();
    setReadFailure(null);
    check("holds that cannot be read claim nothing: today's line", unread.nothingLeft === true && unread.usedOn === undefined, unread);

    // An open payment still holding it is the held line, as before.
    await markWithFailedCredit();
    rowsOf("seat_holds").push({ id: "h-open", cohort_id: "b", email: PARENT, seat_key: "p:pM", kind: "card", status: "held", expires_at: inMinutes(20).toISOString(), paid_at: null, credit_booking_id: BOOKING, invite_id: null });
    const held = await press();
    check("a payment that is still open is the held line, never two prices", held.heldByPayment === true && held.usedOn === undefined && (await listOpenPaymentFlags("et")).length === 1, held);

    // The line, whatever the records hold.
    check("with the cohort alone", creditUsedTwiceLine({ cohort: "Winter B", player: null }) === `This family had the $20 off two prices: this spot and one in Winter B. ${TAIL}`);
    check("with another unnamed spot of this cohort", creditUsedTwiceLine({ cohort: null, sameCohort: true, player: null }) === `This family had the $20 off two prices: this spot and another in this cohort. ${TAIL}`);
    check("with the player alone", creditUsedTwiceLine({ cohort: null, player: "Mia Reyes" }) === `This family had the $20 off two prices: this spot and the one for Mia Reyes. ${TAIL}`);
    check("with neither, it still says so plainly", creditUsedTwiceLine({ cohort: null, player: " " }) === `This family had the $20 off two prices. ${TAIL}`);
    const FULL = creditUsedTwiceLine({ cohort: "Winter B", player: "Mia Reyes" });
    check("no dash, no exclamation mark, the admin's words", noDash(FULL) && !FULL.includes("!") && FULL.includes("spot") && !/seat|group/.test(FULL), FULL);

    // Where the page shows that action's answers.
    const row = { ...(rowsOf("cohort_invites")[0] as unknown as AdminInviteRow), amountDueCents: null };
    const typed = '<b>Mia</b> "Reyes" & Co';
    const drawn = renderToStaticMarkup(createElement(InviteItem, { cohortId: "et", invite: row, onChanged: () => {}, initialCredit: "nothing-left", initialCreditUse: { cohort: "Winter <B>", player: typed } }));
    check("the cohort page shows it where the row shows that answer, in place of \"It was already used\"", words(drawn).includes(`this spot and the one for ${typed} in Winter <B>. ${TAIL}`) && !words(drawn).includes(CREDIT_NOTHING_LEFT_LINE), words(drawn).slice(0, 300));
    check("…with every typed value escaped", !drawn.includes("<b>Mia</b>") && !drawn.includes("Winter <B>") && drawn.includes("&lt;b&gt;Mia&lt;/b&gt;"));
    const plain = renderToStaticMarkup(createElement(InviteItem, { cohortId: "et", invite: row, onChanged: () => {}, initialCredit: "nothing-left" }));
    check("…and today's line when nothing names another use", words(plain).includes(CREDIT_NOTHING_LEFT_LINE));
    check("the API hands the page the answer", read("src/app/api/admin/cohorts/[id]/route.ts").includes("usedOn: result.usedOn ?? null,"));
    check("\"Needs a look\" shows the same line in its note", /data\?\.nothingLeft === true\) \{[\s\S]{0,120}setNote\(data\.usedOn \? creditUsedTwiceLine\(data\.usedOn\) : CREDIT_NOTHING_LEFT_LINE\);/.test(read("src/components/admin/PaymentFlags.tsx")));
    check("the cohort page keeps what the answer named", /setCreditUse\(\(data\.usedOn as CreditOtherUse \| null \| undefined\) \?\? null\);/.test(read("src/app/admin/cohorts/[id]/AdminCohortDetailClient.tsx")));
  }

  console.log("\n5. The held line, shorter");
  {
    const HELD = "An open payment is holding this $20, so nothing was recorded. Choose Record the $20 again once that payment finishes or its hold runs out.";
    check("the held line says the same in 25 words (it ran to 36)", CREDIT_HELD_BY_PAYMENT_LINE === HELD && wordCount(CREDIT_HELD_BY_PAYMENT_LINE) === 25, wordCount(CREDIT_HELD_BY_PAYMENT_LINE));
    check("…what is true (an open payment holds it, nothing was recorded) and the coach's step, by the button's own name", HELD.includes("An open payment is holding this $20") && HELD.includes("so nothing was recorded") && HELD.includes(`Choose ${RECORD_CREDIT_BUTTON} again`) && HELD.includes("once that payment finishes or its hold runs out"));
    check("…with no dash, no exclamation mark and no claim that it was used", noDash(HELD) && !HELD.includes("!") && !HELD.includes("already used"));
    const row = { id: "i-5", cohort_id: "et", email: "parent@example.com", user_id: null, participant_id: null, player_name: "Ana Reyes", token: "t-5", status: "paid", invited_at: "2026-11-29T10:00:00.000Z", expires_at: inMinutes(600).toISOString(), payment_method: "etransfer", payment_note: null, paid_at: "2026-12-01T10:00:00.000Z", amountDueCents: null } as unknown as AdminInviteRow;
    const drawn = renderToStaticMarkup(createElement(InviteItem, { cohortId: "et", invite: row, onChanged: () => {}, initialCredit: "held" }));
    check("the cohort page shows it in the page's yellow, with the button still under it", words(drawn).includes(HELD) && drawn.includes("border-yellow-400/30 bg-yellow-400/10") && drawn.includes(`>${RECORD_CREDIT_BUTTON}<`));
    check("\"Needs a look\" shows the same constant", /data\?\.heldByPayment === true\) \{\s*setNote\(CREDIT_HELD_BY_PAYMENT_LINE\);/.test(read("src/components/admin/PaymentFlags.tsx")));
  }

  console.log("\n6. The last two dashes");
  {
    const CHANGED = "That invite changed state. Refresh and try again.";
    const seed = (status: "invited" | "paid") => {
      setMigrated(true);
      setFlagsMigrated(true);
      setTables({
        cohorts: [cohortRow("et", { payment_mode: "etransfer" })],
        cohort_invites: [{ id: "i-6", cohort_id: "et", email: "parent@example.com", status, token: "t-6", expires_at: inMinutes(600).toISOString(), invited_at: "2026-11-20T10:00:00.000Z", payment_method: "etransfer", payment_note: null, paid_at: status === "paid" ? "2026-12-01T10:00:00.000Z" : null, participant_id: null, user_id: null, player_name: "Ana Reyes" }],
        participants: [], enrollments: [], assessment_bookings: [], cohort_sessions: [], seat_holds: [], payment_flags: [],
      });
    };
    /**
     * The coach's press loses a race: after the `n`th read of the invite,
     * another request moves it, so the guarded write finds nothing to move.
     */
    const raced = async (status: "invited" | "paid", movedTo: string, press: () => Promise<{ ok: boolean; error?: string }>) => {
      const errors: string[] = [];
      for (let n = 1; n <= 6; n++) {
        seed(status);
        let reads = 0;
        setAfterQuery((table, op) => {
          if (table === "cohort_invites" && op === "select" && ++reads === n) rowsOf("cohort_invites")[0].status = movedTo;
        });
        const result = await quiet(press);
        setAfterQuery(null);
        if (!result.ok && result.error) errors.push(result.error);
      }
      return errors;
    };
    const paidRace = await raced("invited", "released", () => adminMarkInvitePaid("et", "i-6", null));
    check("Mark paid on an invite that moved under the coach: two plain sentences (it had a dash)", paidRace.includes(CHANGED) && paidRace.every(noDash), paidRace);
    const unpaidRace = await raced("paid", "invited", () => adminMarkInviteUnpaid("et", "i-6"));
    check("Undo paid on an invite that moved under the coach: the same line", unpaidRace.includes(CHANGED) && unpaidRace.every(noDash), unpaidRace);
    const actions = read("src/lib/cohortActions.ts");
    check("both places say it, and neither keeps the dash", actions.split(`error: "${CHANGED}"`).length === 3 && !actions.includes("changed state —"));
    check("no dash, no exclamation mark", noDash(CHANGED) && !CHANGED.includes("!"));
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
