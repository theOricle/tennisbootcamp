// Run from project root: npx tsx src/scripts/test-payment-records.ts
//
// Pins backlog #108, join and pay part 3: payment records and guards. One
// section per point, numbered as the points are.
//
// The real functions run against a database held in memory (./stub-seat-db):
// no network, no Supabase, no Stripe, no inbox. Exits non-zero on any failure.

import "./stub-server-only";

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { npmTestRuns } from "./run-tests.mjs";
import { ROW_PROOF_ERROR, ROW_TOKEN_MINUTES, issueRowToken, rowsWithoutProof } from "../lib/enrollRowToken";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { rowsOf, setFlagsMigrated, setMigrated, setTables } from "./stub-seat-db";
import { settleEnrollmentPayment, type SettlementInput } from "../lib/paymentSettlement";
import { flagDuplicatePayment, markInvitePaidAndMaybeConfirm } from "../lib/cohortActions";
import { closePaymentFlag, listOpenPaymentFlags, noteDoublePayments, resolvePaymentFlags } from "../lib/paymentFlagsDb";
import { PAYMENT_FLAGS_HEADING, paymentFlagLine } from "../lib/paymentFlags";
import { PaymentFlags } from "../components/admin/PaymentFlags";
import { buildDoublePaymentAdminEmail } from "../lib/paymentNoticeBodies";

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
import {
  SIGN_IN_LINK_DAILY_CAP,
  takeSignInLinkTicket,
  type SignInLinkHit,
  type SignInLinkStore,
} from "../lib/signInLink";
import { PLAYER_MAIL_SCOPE, takeTicket, type LimitStore, type StoredHit } from "../lib/submissionLimits";
import { setWriteFailure } from "./stub-seat-db";
import { adminMarkInvitePaid, adminRecordInviteCredit } from "../lib/cohortActions";
import { creditsForSeats } from "../lib/assessmentCredit";
import {
  CREDIT_NOT_RECORDED_LINE,
  CREDIT_RECORDED_LINE,
  CREDIT_STILL_NOT_RECORDED_LINE,
  RECORD_CREDIT_BUTTON,
  flagInviteId,
} from "../lib/paymentFlags";
import { InviteItem, type InviteRow as AdminInviteRow } from "../app/admin/cohorts/[id]/AdminCohortDetailClient";
import type { SettlementDeps } from "../lib/paymentSettlement";
import {
  cardPaidNote,
  duplicatePaymentNote,
  duplicateReversedNote,
  noteNamesDuplicate,
  noteSettledBy,
  noteWithoutMarks,
  reversalNote,
  reversalReleasesInvite,
} from "../lib/stripeOutcome";
import { confirmBooking } from "../lib/assessments";
import { SLOT_TAKEN_ADMIN_LINE, paidWithoutSlot } from "../lib/stripeOutcome";
import { buildAssessmentSlotTakenAdminEmail, buildAssessmentSlotTakenEmail } from "../lib/paymentNoticeBodies";
import { BookingCard, type Booking as AdminBookingRow } from "../app/admin/assessments/AdminAssessmentsClient";
import { recordEtransferIntent } from "../lib/cohortActions";
import { holdSeatsForPayment, seatKeys } from "../lib/seatHolds";
import { etransferCreditReserver, linkSeatHold, seatHoldStore } from "../lib/seatHoldsDb";
import { adminReleaseHold } from "../lib/cohortActions";
import { readHeldDetail } from "../lib/seatHoldsDb";
import {
  RELEASE_SPOT_BUTTON,
  RELEASE_SPOT_CONFIRM,
  RELEASE_SPOT_KEEP,
  RELEASE_SPOT_REFUSAL,
  releaseSpotLine,
  seatsTaken,
} from "../lib/seatHolds";

const words = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
import { adminMarkInviteUnpaid, cohortMembers, paidSeatsIn } from "../lib/cohortActions";
import { getCohortById } from "../lib/cohortsDb";
import { inviteRowPlan, paidSeatCount } from "../lib/paidSeats";
import { enrollmentRowsToFlip } from "../lib/enrollGate";
import { FullGate } from "../app/enroll/[cohortId]/FullGate";
import { JOIN_CTA_HREF, JOIN_CTA_LABEL, QUIZ_CTA_LABEL, QUIZ_SIDE_LEAD } from "../lib/mainAction";
import { SEAT_HELD_HEADING, seatHeldGateLine } from "../lib/seatHolds";
import { buildEtransferInstructionsEmail, etransferEmailHoldLine } from "../lib/emailBodies";
import { etransferHeldUntil } from "../lib/seatHolds";
import { fmtHoldDeadline } from "../lib/dashboardState";
import { adminMatchSignup, listInvites, unmatchedSignups } from "../lib/cohortActions";
import { MATCH_SIGNUP_CONFIRM, MATCH_SIGNUP_LEAD, accountRowsWithPaidSeats, paidInviteOf } from "../lib/paidSeats";
import { enrollmentState } from "../lib/dashboardState";
import { paymentRowsToMove } from "../lib/enrollGate";
import { sheetScopeWithoutRow } from "../lib/cohortActions";
import { accountSeatName } from "../lib/paidSeats";
import { inviteSeatName, matchSignupLine } from "../lib/paidSeats";
import { giveBackSeatHolds, readOwnLiveHolds } from "../lib/seatHoldsDb";
import { CREDIT_NOTHING_LEFT_LINE } from "../lib/paymentFlags";
import { releaseUntiedEtransferHolds } from "../lib/seatHoldsDb";
import { FULL_LINE_SIGNED_IN, FULL_LINE_SIGNED_OUT } from "../app/enroll/[cohortId]/FullGate";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) failed++;
}

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
/** A SQL file with its comments taken out: what the database would run. */
const statements = (sql: string) => sql.replace(/--.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");

async function main() {
  console.log("1. Migration 0008 run again links nobody's row");
  {
    const sql = read("supabase/migrations/0008_link_enrollments_to_accounts.sql");
    const runs = statements(sql);
    check("it writes nothing: no update, insert, delete or alter", !/\b(update|insert|delete|alter|create|drop|grant|revoke)\b/i.test(runs), runs.trim().slice(0, 80));
    check("it never reads auth.users, so no row is matched to an account by a typed email", !/auth\.users/i.test(runs));
    check("its header says it was retired, and why", /RETIRED/.test(sql) && /typed/.test(sql));
    check("it keeps a verify block that only reads", /-- verify:/.test(sql) && /^\s*select\b/im.test(runs));
  }

  console.log("\n2. Signed out, a row attaches to a card checkout only from the browser that saved it");
  {
    const secret = "stand-in-secret";
    const now = Date.parse("2026-12-01T15:00:00Z");
    const base = { secret, cohortId: "c-winter", email: "Parent@Example.com", now };
    const token = issueRowToken({ ...base, rowNumbers: [14, 15] });
    check("the enroll step issues a token for the rows it saved", typeof token === "string" && token.length > 40);
    check("the token carries no email and no cohort", !/example|winter/i.test(token ?? ""));
    const asked = (over: Partial<Parameters<typeof rowsWithoutProof>[0]>) =>
      rowsWithoutProof({ signedIn: false, production: true, token, rowNumbers: [14, 15], ...base, ...over });
    check("the browser that saved the rows pays for them", asked({}).length === 0);
    check("the email matches with case and spaces aside", asked({ email: " parent@example.com " }).length === 0);
    check("a typed email and a row number alone attach nothing", asked({ token: null }).join() === "14,15");
    check("a token for other rows does not cover a family's row", asked({ rowNumbers: [14, 99] }).join() === "99");
    check("another family's email with this token attaches nothing", asked({ email: "other@example.com" }).length === 2);
    check("the token is good for its own cohort only", asked({ cohortId: "c-spring" }).length === 2);
    check("it runs out", asked({ now: now + ROW_TOKEN_MINUTES * 60 * 1000 + 1 }).length === 2);
    check("it still stands a minute before that", asked({ now: now + (ROW_TOKEN_MINUTES - 1) * 60 * 1000 }).length === 0);
    const [v, exp, rows, mac] = (token ?? "").split(".");
    check("row numbers added to a token are refused", asked({ token: `${v}.${exp}.${rows}-99.${mac}`, rowNumbers: [99] }).length === 1);
    check("a later expiry written into a token is refused", asked({ token: `${v}.${Number(exp) + 1}.${rows}.${mac}` }).length === 2);
    check("a token signed with another secret is refused", asked({ token: issueRowToken({ ...base, secret: "other", rowNumbers: [14, 15] }) }).length === 2);
    check("garbage is refused, never thrown on", asked({ token: "v1.x.y.z" }).length === 2 && asked({ token: "a".repeat(5000) }).length === 2);
    check("signed in, the account's own email is the proof and no token is asked", asked({ signedIn: true, token: null }).length === 0);
    check("no secret in production refuses every row", asked({ secret: undefined }).length === 2);
    check("no secret outside production asks nothing (local development)", asked({ secret: undefined, production: false }).length === 0);
    check("no token is issued without an email or a row", issueRowToken({ ...base, email: "", rowNumbers: [14] }) === null && issueRowToken({ ...base, rowNumbers: [] }) === null);
    check("the refusal says what to do and where to write", ROW_PROOF_ERROR.includes("info@tennisbootcamp.ca"));

    const checkout = read("src/app/api/checkout/route.ts");
    check("the checkout asks for the proof before it reads the records or creates anything",
      checkout.indexOf("rowsWithoutProof(") > 0 && checkout.indexOf("rowsWithoutProof(") < checkout.indexOf("readEnrollmentSheet()"));
    check("the enroll step answers with the token", read("src/app/api/enroll/route.ts").includes("rowToken: issueRowToken("));
    check("the wizard hands it to the checkout", read("src/app/enroll/[cohortId]/EnrollWizard.tsx").includes("rowToken: row.rowToken"));
  }

  console.log("\n3. A card payment for a seat already paid is recorded, shown to the coach and emailed once");
  {
    const EMAIL = "parent@example.com";
    /** One delivery of a live card payment's event, wired as the webhook wires it. */
    const told: string[][] = [];
    const deliver = (sessionId: string, enrollmentIds: string[], over: Partial<SettlementInput> = {}) =>
      quiet(() =>
        settleEnrollmentPayment(
          {
            readEnrollmentStatuses: async (ids) =>
              rowsOf("enrollments").filter((r) => ids.includes(String(r.id))).map((r) => String(r.status)),
            flipSheetRows: async () => null,
            applyCredit: async () => {},
            recordSheetCredit: async () => {},
            requiresInvite: async () => false,
            settleInvite: (by) =>
              markInvitePaidAndMaybeConfirm({ cohortId: "c1", ...by, confirm: false, cardSessionId: sessionId }),
            flagDuplicate: async () => {},
            noteDoublePayments: async (duplicateInviteIds) => {
              await noteDoublePayments({
                cohortId: "c1",
                contactEmail: EMAIL,
                sessionId,
                enrollmentIds,
                duplicateInviteIds,
                noteInvite: (id) => flagDuplicatePayment("c1", id, sessionId),
                tellCoach: async (fresh) => void told.push(fresh.map((f) => `${f.playerName}:${f.first}`)),
              });
            },
            moveEnrollments: async (ids, from, to) => {
              const moved = rowsOf("enrollments").filter((r) => ids.includes(String(r.id)) && from.includes(String(r.status)));
              for (const r of moved) r.status = to;
              return moved.map((r) => String(r.id));
            },
            emailUnmatched: async () => {},
            notifyAccount: async () => {},
            confirmCohort: async () => {},
            log: () => {},
            warn: () => {},
          },
          {
            sessionId,
            outcome: "paid",
            cohortId: "c1",
            contactEmail: EMAIL,
            sheetRows: [],
            enrollmentIds,
            creditBookingIds: [],
            perCreditCents: 0,
            participantIds: [],
            ...over,
          }
        )
      );
    const row = (id: string, name: string, status: string, email = EMAIL) => ({
      id,
      cohort_id: "c1",
      contact_email: email,
      participant_name: name,
      status,
    });
    const invite = (id: string, name: string | null, over: Record<string, unknown> = {}) => ({
      id,
      cohort_id: "c1",
      email: EMAIL,
      status: "paid",
      token: `t-${id}`,
      expires_at: inMinutes(600).toISOString(),
      invited_at: "2026-11-20T10:00:00.000Z",
      payment_method: "etransfer",
      payment_note: "e-transfer received Nov 28",
      paid_at: "2026-11-28T10:00:00.000Z",
      participant_id: null,
      user_id: null,
      player_name: name,
      ...over,
    });

    // The checkout tab left open: the coach marked the e-transfer, which
    // marked the family's rows paid, the card checkout's own row included.
    setMigrated(true);
    setFlagsMigrated(true);
    told.length = 0;
    setTables({
      cohorts: [cohortRow("c1")],
      cohort_invites: [invite("i-leo", "Leo Reyes")],
      enrollments: [row("e-transfer-row", "Leo Reyes", "paid"), row("e-card-row", "leo  reyes", "paid")],
      payment_flags: [],
    });
    const first = await deliver("cs_live_second", ["e-card-row"]);
    check("the payment's own rows were already paid, so this delivery claims nothing (the hole)", first.spoke === false);
    const flags = rowsOf("payment_flags");
    check("it is recorded all the same: one line for the player", flags.length === 1 && flags[0].kind === "double_payment" && flags[0].player_name === "leo  reyes", flags);
    check("the record says how: the e-transfer, then the card", flags[0]?.detail === "etransfer_then_card" && flags[0]?.stripe_session_id === "cs_live_second");
    check("the coach is emailed", told.length === 1 && told[0].join() === "leo  reyes:etransfer", told);
    check("the invitation's own note names the second payment", String(rowsOf("cohort_invites")[0].payment_note).startsWith("Second card payment on this invite (Stripe cs_live_second)"));
    check("no seat, row or invitation is changed, and nothing is refunded", rowsOf("enrollments").every((r) => r.status === "paid") && rowsOf("cohort_invites")[0].status === "paid");

    await deliver("cs_live_second", ["e-card-row"]);
    await deliver("cs_live_second", ["e-card-row"]);
    check("the event delivered again records nothing more", rowsOf("payment_flags").length === 1);
    check("…and emails nobody again", told.length === 1, told);

    const open = await listOpenPaymentFlags("c1");
    const line = paymentFlagLine(open[0]);
    check("the group's admin page reads who was paid twice and how", open.length === 1 && line.title === "leo  reyes may be paid twice" && line.body.includes("The e-transfer was marked paid, and then a card payment came in for the same spot."), line);
    check("…and says the step is the coach's, with no refund made", line.body.includes("refund one in Stripe if it was a mistake") && line.body.includes("Nothing has been refunded."));
    const page = renderToStaticMarkup(createElement(PaymentFlags, { cohortId: "c1", flags: open, onChanged: () => {} }));
    check("the page draws the line under its heading, with the Stripe session", page.includes(PAYMENT_FLAGS_HEADING) && page.includes("may be paid twice") && page.includes("Stripe cs_live_second") && page.includes("Mark checked"));
    check("with nothing flagged the page draws nothing", renderToStaticMarkup(createElement(PaymentFlags, { cohortId: "c1", flags: [], onChanged: () => {} })) === "");

    // The second payment is refunded in Stripe: its line leaves the page.
    await resolvePaymentFlags({ stripeSessionId: "cs_live_second" });
    check("a refund of the second payment clears its line", (await listOpenPaymentFlags("c1")).length === 0);
    check("a line cleared once is not cleared twice", (await closePaymentFlag("c1", String(flags[0].id))) === false);

    // An ordinary card payment through an invitation: nothing to flag, on
    // the first delivery or any later one.
    told.length = 0;
    setTables({
      cohorts: [cohortRow("c1")],
      cohort_invites: [invite("i-mia", "Mia Reyes", { status: "invited", payment_method: null, payment_note: "Mia Reyes", paid_at: null })],
      enrollments: [row("e-mia", "Mia Reyes", "pending")],
      payment_flags: [],
    });
    const plain = await deliver("cs_live_plain", ["e-mia"], { inviteId: "i-mia" });
    await deliver("cs_live_plain", ["e-mia"], { inviteId: "i-mia" });
    check("an ordinary card payment is not flagged, delivered once or twice", plain.spoke && rowsOf("payment_flags").length === 0 && told.length === 0, rowsOf("payment_flags"));
    check("…and it settled its invitation", rowsOf("cohort_invites")[0].status === "paid" && rowsOf("enrollments")[0].status === "paid");

    // A sibling's seat was paid by e-transfer; this card payment is for the
    // other child.
    setTables({
      cohorts: [cohortRow("c1")],
      cohort_invites: [invite("i-leo", "Leo Reyes")],
      enrollments: [row("e-leo", "Leo Reyes", "paid"), row("e-mia", "Mia Reyes", "pending")],
      payment_flags: [],
    });
    await deliver("cs_live_sibling", ["e-mia"]);
    check("a sibling's paid seat is never called a second payment", rowsOf("payment_flags").length === 0 && told.length === 0);
    await deliver("cs_live_other_family", ["e-other"]);
    check("another family's paid seat under another email is never one either", rowsOf("payment_flags").length === 0);

    // Two card payments for one player, each with its own row.
    setTables({
      cohorts: [cohortRow("c1")],
      cohort_invites: [],
      enrollments: [row("e-first", "Sam Lee", "paid"), row("e-second", "Sam Lee", "pending")],
      payment_flags: [],
    });
    await deliver("cs_live_twice", ["e-second"]);
    await deliver("cs_live_twice", ["e-second"]);
    const twice = rowsOf("payment_flags");
    check("two card payments for one player are flagged once", twice.length === 1 && twice[0].detail === "card_then_card" && told.length === 1, twice);
    check("…in words that say so", paymentFlagLine(twice[0] as never).body.startsWith("Two card payments came in for the same spot."));
    check("the coach can clear a line they have checked", (await closePaymentFlag("c1", String(twice[0].id))) === true && (await listOpenPaymentFlags("c1")).length === 0);
    check("…and never one of another group", (await closePaymentFlag("c2", String(twice[0].id))) === false);

    // Before migration 0015: no table. Nothing errors; the invitation's note
    // is the record, and its first write is what emails the coach.
    setFlagsMigrated(false);
    told.length = 0;
    setTables({
      cohorts: [cohortRow("c1")],
      cohort_invites: [invite("i-leo", "Leo Reyes")],
      enrollments: [row("e-transfer-row", "Leo Reyes", "paid"), row("e-card-row", "Leo Reyes", "paid")],
    });
    await deliver("cs_live_before", ["e-card-row"]);
    await deliver("cs_live_before", ["e-card-row"]);
    check("before the migration nothing errors and the invitation's note is the record", String(rowsOf("cohort_invites")[0].payment_note).includes("Second card payment on this invite (Stripe cs_live_before)"));
    check("…the coach is still emailed once", told.length === 1, told);
    check("…and the admin page lists nothing rather than failing", (await listOpenPaymentFlags("c1")).length === 0 && rowsOf("payment_flags").length === 0);
    setFlagsMigrated(true);

    // A test payment settles nothing, so it flags nothing.
    setTables({
      cohorts: [cohortRow("c1")],
      cohort_invites: [invite("i-leo", "Leo Reyes")],
      enrollments: [row("e-transfer-row", "Leo Reyes", "paid"), row("e-card-row", "Leo Reyes", "pending")],
      payment_flags: [],
    });
    await deliver("cs_test_x", ["e-card-row"], { outcome: "test" });
    check("a test payment is never a second payment", rowsOf("payment_flags").length === 0);

    const email = buildDoublePaymentAdminEmail({
      sessionId: "cs_live_second",
      cohortLabel: "Winter A",
      cohortId: "c1",
      payerEmail: EMAIL,
      players: [{ playerName: "Leo <b>Reyes</b>", first: "etransfer" }],
    });
    check("the coach's email says who, how, and that nothing was refunded", email.subject.startsWith("Possible second payment: Leo") && email.text.includes("may be paid twice for Winter A") && email.text.includes("nothing has been refunded") && email.text.includes("cs_live_second"));
    check("…with a typed name escaped in the HTML", !email.html.includes("<b>Reyes</b>") && email.html.includes("&lt;b&gt;Reyes"));

    const migration = read("supabase/migrations/0015_payment_flags.sql");
    check("migration 0015 is additive and idempotent, server only, with a verify block", /create table if not exists public\.payment_flags/.test(migration) && /create unique index if not exists payment_flags_once/.test(migration) && /enable row level security/.test(migration) && /revoke all on table public\.payment_flags from public, anon, authenticated/.test(migration) && migration.includes("-- verify:"));
    // The one thing it replaces is the check on which kinds of row 0011's table takes, by a wider one (point 4).
    check("…and it drops nothing but that one check, to widen it", (statements(migration).match(/\bdrop\b[^;]*/gi) ?? []).every((d) => /^drop\s+constraint if exists submission_limits_scope_check$/i.test(d.trim())));
    check("the webhook runs the step on every delivery of a live payment", read("src/app/api/webhooks/stripe/route.ts").includes("noteDoublePayments: async (duplicateInviteIds)"));
    check("a refund of the payment clears its line", read("src/lib/paymentReversal.ts").includes("resolvePaymentFlags({ stripeSessionId: sessionId })"));
  }

  console.log("\n4. The sign-in link's limit is counted on the server, in one step");
  {
    /** The table in memory: `at` is the clock a new row is stamped with. */
    function memoryStore(opts: { takes?: boolean } = {}) {
      const rows: SignInLinkHit[] = [];
      let serial = 0;
      const store: SignInLinkStore & { rows: SignInLinkHit[]; at: number } = {
        rows,
        at: 0,
        async insert(hits) {
          if (opts.takes === false) return "missing";
          return hits.map((hit) => {
            const id = `hit-${++serial}`;
            rows.push({ id, key_hash: hit.key_hash, scope: hit.scope, created_at: new Date(store.at).toISOString() });
            return id;
          });
        },
        async readWindow(keys, since) {
          return rows.filter((r) => keys.includes(r.key_hash) && r.created_at > since).map((r) => ({ ...r }));
        },
        async remove(ids) {
          for (const id of ids) {
            const i = rows.findIndex((r) => r.id === id);
            if (i !== -1) rows.splice(i, 1);
          }
        },
      };
      return store;
    }
    const T0 = Date.parse("2026-12-01T15:00:00Z");
    const MIN = 60 * 1000;
    const ask = async (store: ReturnType<typeof memoryStore>, at: number, accountKey = "a".repeat(64)) => {
      store.at = at;
      const answer = await takeSignInLinkTicket(store, { accountKey, now: at });
      return answer === "missing" ? "missing" : answer.allowed;
    };

    const store = memoryStore();
    check("the first link goes out", (await ask(store, T0)) === true);
    check("a second inside the minute does not", (await ask(store, T0 + 30_000)) === false);
    check("a refused ask is not counted", store.rows.length === 1);
    check("after the minute the next one goes", (await ask(store, T0 + MIN + 1)) === true);
    for (let i = 2; i < 5; i++) await ask(store, T0 + i * 2 * MIN);
    check("five go out in a day", store.rows.length === SIGN_IN_LINK_DAILY_CAP);
    check("the sixth does not, however long after the last", (await ask(store, T0 + 10 * 60 * MIN)) === false);
    check("…and asking while refused never pushes the wait out", store.rows.length === SIGN_IN_LINK_DAILY_CAP);
    check("a day after the first, one more goes", (await ask(store, T0 + 24 * 60 * MIN + 1)) === true);
    check("another account is counted on its own", (await ask(store, T0 + 30_000, "b".repeat(64))) === true);

    // Checked and counted in one step: two asks at the same moment.
    const racing = memoryStore();
    racing.at = T0;
    const both = await Promise.all([
      takeSignInLinkTicket(racing, { accountKey: "c".repeat(64), now: T0 }),
      takeSignInLinkTicket(racing, { accountKey: "c".repeat(64), now: T0 }),
    ]);
    const sent = both.filter((b) => b !== "missing" && b.allowed).length;
    check("two asks at the same moment never both send (read-then-write let both through)", sent <= 1, both);
    check("…and the very next ask after the minute goes", (await ask(racing, T0 + MIN + 1, "c".repeat(64))) === true);

    // A read that fails leaves no record behind to count against the account.
    const outage = memoryStore();
    outage.at = T0;
    const healthyRead = outage.readWindow;
    outage.readWindow = async () => {
      throw new Error("stand-in: the read failed");
    };
    const threw: boolean[] = [];
    for (let i = 0; i < 6; i++) threw.push(await takeSignInLinkTicket(outage, { accountKey: "d".repeat(64), now: T0 + i }).then(() => false, () => true));
    check("a read that fails is passed on, so the caller can count another way", threw.every(Boolean), threw);
    check("…and each ask takes its own record back (six asks left six, and the day's five were spent)", outage.rows.length === 0, outage.rows.length);
    outage.readWindow = healthyRead;
    check("the table answering again two hours on, the link goes", (await ask(outage, T0 + 120 * MIN, "d".repeat(64))) === true);

    // What the account's own session can rewrite is not read.
    const counted = memoryStore();
    await ask(counted, T0);
    check("the new count takes no metadata, so wiping it resets nothing", takeSignInLinkTicket.length === 2 && (await ask(counted, T0 + 1)) === false);

    check("before migration 0015 the table refuses the row and the answer is 'not set up'", (await ask(memoryStore({ takes: false }), T0)) === "missing");

    const route = read("src/app/api/auth/sign-in-link/route.ts");
    const db = read("src/lib/submissionLimitsDb.ts");
    const tableFirst = db.indexOf("await takeSignInLinkTicket(limitStore(createServiceClient()), { accountKey, now })");
    check("the route asks the server's count before it sends", route.includes("if (!(await checkSignInLinkLimit(user.id))) return") && route.indexOf("checkSignInLinkLimit(user.id)") < route.indexOf("await sendLinkEmail("));
    check("…which counts in the table first, and in memory only when the table fails", tableFirst > 0 && tableFirst < db.indexOf("return takeSignInLinkTicketInMemory(signInLinkMemory, { accountKey, now })"));
    check("…and the route neither reads nor writes the account's metadata", !/user_metadata|updateUserById/.test(route));
    check("the account reaches the count only as a keyed hash", db.includes('const accountKey = limitKeyHash(secret, "account", accountId);'));
    check("a row the table's check refuses reads as not set up, never an error", db.includes('error.code === "23514"'));
    const migration = read("supabase/migrations/0015_payment_flags.sql");
    check("migration 0015 lets the table take the sign-in link's rows, and every kind it took before", ["intake", "book", "enroll", "checkout", "etransfer", "newsletter", "interest", "sign_in_link"].every((scope) => new RegExp(`check \\(scope in \\([^)]*'${scope}'`).test(migration)));
    check("the helper stays safe for the browser: no server import", !/node:crypto|server-only/.test(read("src/lib/signInLink.ts")));
  }

  console.log("\n5. \"I've sent the e-transfer\" is limited by tries, not by players");
  {
    /** The limits table in memory. `takesPlayers` false is the table before migration 0015. */
    function limitTable(takesPlayers = true) {
      const rows: StoredHit[] = [];
      let serial = 0;
      const store: LimitStore & { rows: StoredHit[]; at: number } = {
        rows,
        at: 0,
        async insert(hits) {
          if (!takesPlayers && hits.some((h) => h.scope === PLAYER_MAIL_SCOPE)) return "missing";
          return hits.map((h) => {
            const id = `l-${++serial}`;
            rows.push({ id, key_hash: h.key_hash, scope: h.scope, created_at: new Date(store.at).toISOString() });
            return id;
          });
        },
        async readWindow(keys, since) {
          return rows.filter((r) => keys.includes(r.key_hash) && r.created_at > since).map((r) => ({ ...r }));
        },
        async remove(ids) {
          for (const id of ids) {
            const i = rows.findIndex((r) => r.id === id);
            if (i !== -1) rows.splice(i, 1);
          }
        },
      };
      return store;
    }
    const T0 = Date.parse("2026-12-01T15:00:00Z");
    const MIN = 60 * 1000;
    const send = async (store: ReturnType<typeof limitTable>, at: number, players: number, email = "family@example.com", address = "203.0.113.9") => {
      store.at = at;
      const ticket = await takeTicket(store, { secret: "stand-in", scope: "etransfer", address, email, now: at, weight: players });
      return ticket === "missing" ? "missing" : ticket.allowed;
    };

    // A household of five, sending again inside the hour (a mistyped name, a
    // second look at the amount).
    const five = limitTable();
    check("a household of five gets its first try", (await send(five, T0, 5)) === true);
    check("…and a second inside the same hour (it was refused: five players used the hour's five)", (await send(five, T0 + 10 * MIN, 5)) === true);
    check("the form's own count is one a try", five.rows.filter((r) => r.scope === "etransfer").length === 2 * 2);
    check("every player still counts toward the day's email budget", five.rows.filter((r) => r.scope === PLAYER_MAIL_SCOPE).length === 2 * 2 * 4);
    check("a third try the same day is one too many emails for one inbox", (await send(five, T0 + 20 * MIN, 5)) === true && (await send(five, T0 + 30 * MIN, 5)) === false);

    // One player: the hour's five tries, as before.
    const one = limitTable();
    const tries: unknown[] = [];
    for (let i = 0; i < 6; i++) tries.push(await send(one, T0 + i * MIN, 1));
    check("one player keeps five tries an hour, and the sixth is refused", tries.join() === "true,true,true,true,true,false", tries);

    // Tries, not players, against the hour: six households of two from six
    // inboxes on one address all get through; by players that was twelve.
    const club = limitTable();
    const evening: unknown[] = [];
    for (let i = 0; i < 6; i++) evening.push(await send(club, T0 + i * MIN, 2, `family${i}@example.com`));
    check("six families of two on one Wi-Fi all get through", evening.every((ok) => ok === true), evening);

    // The email budget still holds against a script: one address, households
    // of twelve.
    const script = limitTable();
    const burst: unknown[] = [];
    for (let i = 0; i < 4; i++) burst.push(await send(script, T0 + i * MIN, 12, `victim${i}@example.com`));
    check("a script sending full households from one address is stopped by the day's email budget", burst.join() === "true,true,false,false", burst);
    const victim = limitTable();
    check("one inbox is never sent more than its day's budget of household emails", (await send(victim, T0, 12)) === true && (await send(victim, T0 + MIN, 12, "family@example.com", "198.51.100.7")) === false);

    // Before migration 0015 the table refuses the player rows: counted as it was.
    const before = limitTable(false);
    check("before the migration a household still gets its first try", (await send(before, T0, 5)) === true);
    check("…recorded once for each player under the form's own kind, as before", before.rows.every((r) => r.scope === "etransfer") && before.rows.length === 10);
    check("…so the second try inside the hour is refused, as before", (await send(before, T0 + 10 * MIN, 5)) === false);
    check("a table that is not there at all still reads as not set up", (await takeTicket({ insert: async () => "missing", readWindow: async () => [], remove: async () => {} }, { secret: "s", scope: "etransfer", address: "a", email: "e@example.com", now: T0, weight: 3 })) === "missing");

    check("the route still weighs the try by its players, for the email budget", /checkSubmissionLimit\(\s*req,\s*"etransfer",\s*String\(enrollmentMeta\.contactEmail\),\s*sent\.length\s*\)/.test(read("src/app/api/enroll/etransfer/route.ts")));
    check("migration 0015 lets the table take the player rows", /check \(scope in \([^)]*'etransfer_player'/.test(read("supabase/migrations/0015_payment_flags.sql")));
  }

  console.log("\n6. \"Mark paid\" that cannot record the $20 still marks the seat, and says so");
  {
    const BOOKING = "44444444-4444-4444-8444-444444444444";
    const fixture = () => ({
      cohorts: [cohortRow("et", { payment_mode: "etransfer" })],
      cohort_invites: [
        {
          id: "i-ana",
          cohort_id: "et",
          email: "parent@example.com",
          status: "invited",
          token: "t-ana",
          expires_at: inMinutes(600).toISOString(),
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
    });
    const failCreditWrite = () =>
      setWriteFailure((table, op) => (table === "assessment_bookings" && op === "update" ? { code: "57014", message: "canceling statement due to statement timeout" } : null));

    setMigrated(true);
    setFlagsMigrated(true);
    setTables(fixture());
    failCreditWrite();
    const marked = await quiet(() => adminMarkInvitePaid("et", "i-ana", "e-transfer received Dec 1"));
    setWriteFailure(null);
    check("the seat is still marked paid", marked.ok && rowsOf("cohort_invites")[0].status === "paid" && rowsOf("enrollments")[0].status === "paid", marked);
    check("the $20 still reads unused: its write failed", rowsOf("assessment_bookings")[0].credit_status === "unused");
    check("the coach is told on the receipt line's answer (it was logged and nothing else)", marked.creditNotRecorded === true);
    const flag = rowsOf("payment_flags")[0];
    check("…and a line stays on the group's page", rowsOf("payment_flags").length === 1 && flag.kind === "credit_not_recorded" && flag.ref === BOOKING && flag.cohort_id === "et", rowsOf("payment_flags"));
    const open = await listOpenPaymentFlags("et");
    const line = paymentFlagLine(open[0]);
    check("the line says the spot is paid, the $20 is not recorded, and the step", /not recorded as used/.test(line.title) && line.body.includes("could come off a second price") && line.body.includes(`Choose ${RECORD_CREDIT_BUTTON}.`), line);
    check("its button records the $20 for that invite", flagInviteId(open[0]) === "i-ana" && renderToStaticMarkup(createElement(PaymentFlags, { cohortId: "et", flags: open, onChanged: () => {} })).includes(`>${RECORD_CREDIT_BUTTON}<`));

    const row = { ...(rowsOf("cohort_invites")[0] as unknown as AdminInviteRow), amountDueCents: null };
    const drawn = (credit: "missing" | "recorded" | "failed" | null) =>
      renderToStaticMarkup(createElement(InviteItem, { cohortId: "et", invite: row, onChanged: () => {}, initialCredit: credit }));
    check("the invite's row says it in red with the button", drawn("missing").includes(CREDIT_NOT_RECORDED_LINE.replace("can't", "can&#x27;t")) && drawn("missing").includes(`>${RECORD_CREDIT_BUTTON}<`) && drawn("missing").includes('role="alert"'));
    check("…and nothing of the kind when the $20 was recorded", !drawn(null).includes(RECORD_CREDIT_BUTTON));

    // The write still fails: said again, nothing changes.
    failCreditWrite();
    const again = await quiet(() => adminRecordInviteCredit("et", "i-ana"));
    setWriteFailure(null);
    check("the button says so when the write fails again", again.ok && again.recorded === false && (await listOpenPaymentFlags("et")).length === 1);
    check("…in words with the way out", drawn("failed").includes("info@tennisbootcamp.ca") && CREDIT_STILL_NOT_RECORDED_LINE.includes("Try again"));

    // The write lands.
    const fixed = await quiet(() => adminRecordInviteCredit("et", "i-ana"));
    check("the button records the $20 as used", fixed.recorded === true && rowsOf("assessment_bookings")[0].credit_status === "applied");
    check("…its line leaves the page", (await listOpenPaymentFlags("et")).length === 0);
    check("…and the row reads that it is recorded", drawn("recorded").includes(CREDIT_RECORDED_LINE));
    const twice = await quiet(() => adminRecordInviteCredit("et", "i-ana"));
    check("a second click records nothing twice", twice.recorded === true && rowsOf("assessment_bookings")[0].credit_status === "applied");
    const [nextCredit] = await creditsForSeats({ accountId: "u1", seats: ["pA"] });
    check("the $20 cannot come off a second price", nextCredit === null);

    // The ordinary case, and the case before migration 0015.
    setTables(fixture());
    const plain = await quiet(() => adminMarkInvitePaid("et", "i-ana", null));
    check("a mark-paid whose $20 is recorded says nothing extra", plain.ok && plain.creditNotRecorded === undefined && rowsOf("assessment_bookings")[0].credit_status === "applied" && rowsOf("payment_flags").length === 0);
    setFlagsMigrated(false);
    setTables(Object.fromEntries(Object.entries(fixture()).filter(([table]) => table !== "payment_flags")));
    failCreditWrite();
    const before = await quiet(() => adminMarkInvitePaid("et", "i-ana", null));
    setWriteFailure(null);
    check("before migration 0015 the seat is marked and the coach is still told", before.ok && before.creditNotRecorded === true && rowsOf("cohort_invites")[0].status === "paid");
    const beforeFix = await quiet(() => adminRecordInviteCredit("et", "i-ana"));
    check("…and the button still records the $20", beforeFix.recorded === true && rowsOf("assessment_bookings")[0].credit_status === "applied");
    setFlagsMigrated(true);
    check("an invite that is not paid is refused", (await quiet(() => adminRecordInviteCredit("et", "nope"))).ok === false);

    const api = read("src/app/api/admin/cohorts/[id]/route.ts");
    check("the admin API hands the page the answer and takes the button's action", api.includes("creditNotRecorded: result.creditNotRecorded === true") && api.includes('action === "record_credit"'));
  }

  console.log("\n7. A Stripe retry still runs every step when checkout saved no database rows and the credit write threw");
  {
    /** A payment whose checkout saved no enrollment rows: the Sheet is all it has. */
    function payment(creditFailures: number) {
      const w = {
        sheetStatus: "pending",
        creditTries: 0,
        creditApplied: 0,
        sheetCredits: 0,
        invitesSettled: 0,
        doubleChecks: 0,
        accountEmails: 0,
        confirmations: 0,
        warnings: [] as string[],
      };
      const deps: SettlementDeps = {
        readEnrollmentStatuses: async () => [],
        flipSheetRows: async ({ from, to }) => {
          if (!from.includes(w.sheetStatus)) return { moved: [], own: [12], unresolved: [] };
          w.sheetStatus = to;
          return { moved: [12], own: [12], unresolved: [] };
        },
        applyCredit: async () => {
          w.creditTries += 1;
          if (w.creditTries <= creditFailures) throw new Error("Credit write failed: 57014");
          w.creditApplied = 1;
        },
        recordSheetCredit: async () => void (w.sheetCredits += 1),
        requiresInvite: async () => false,
        settleInvite: async () => {
          w.invitesSettled += 1;
          return { matched: true };
        },
        flagDuplicate: async () => {},
        noteDoublePayments: async () => void (w.doubleChecks += 1),
        moveEnrollments: async () => [],
        emailUnmatched: async () => {},
        notifyAccount: async () => void (w.accountEmails += 1),
        confirmCohort: async () => void (w.confirmations += 1),
        log: () => {},
        warn: (line) => void w.warnings.push(line),
      };
      const input: SettlementInput = {
        sessionId: "cs_live_norows",
        outcome: "paid",
        cohortId: "c1",
        contactEmail: "parent@example.com",
        sheetRows: [12],
        enrollmentIds: [],
        creditBookingIds: ["b1"],
        perCreditCents: 2000,
        participantIds: [],
      };
      return { w, deliver: () => settleEnrollmentPayment(deps, input) };
    }

    // Two database failures on one payment: checkout saved no rows, and the
    // credit write throws on the first delivery.
    const p = payment(1);
    const first = await p.deliver().then(
      () => "answered",
      (err: Error) => err.message
    );
    check("the first delivery fails, so Stripe sends it again", first === "Credit write failed: 57014", first);
    check("…but its rows were marked, so it is the one that speaks: the account email goes", p.w.sheetStatus === "paid" && p.w.accountEmails === 1);
    check("…and the steps after the failed one still ran", p.w.invitesSettled === 1 && p.w.confirmations === 1 && p.w.doubleChecks === 1);
    check("…with one plain line for the log", p.w.warnings.length === 1 && p.w.warnings[0].includes("will be delivered again"));

    const second = await p.deliver();
    check("the retry records the $20 (it returned before any step: the credit stayed spendable)", p.w.creditApplied === 1 && p.w.sheetCredits === 1, p.w);
    check("…walks the invites and the confirmation again, which change nothing twice", p.w.invitesSettled === 2 && p.w.confirmations === 2);
    check("…and sends no second account email", second.stage === "redelivery" && second.spoke === false && p.w.accountEmails === 1);
    const third = await p.deliver();
    check("a further retry changes nothing more", third.stage === "redelivery" && p.w.creditApplied === 1 && p.w.accountEmails === 1);

    // Nothing fails: as before.
    const ok = payment(0);
    const a = await ok.deliver();
    const b = await ok.deliver();
    check("with no failure the first delivery settles and speaks, the second is a redelivery", a.stage === "settled" && a.spoke && b.stage === "redelivery" && ok.w.accountEmails === 1 && ok.w.creditApplied === 1);

    // A payment that has its rows keeps its order: a throw before the claim
    // stops the delivery there, and the retry does everything.
    let moved = 0;
    let tries = 0;
    let emails = 0;
    const withRows: SettlementDeps = {
      readEnrollmentStatuses: async () => [moved ? "paid" : "pending"],
      flipSheetRows: async () => null,
      applyCredit: async () => {
        tries += 1;
        if (tries === 1) throw new Error("Credit write failed: 57014");
      },
      recordSheetCredit: async () => {},
      requiresInvite: async () => false,
      settleInvite: async () => ({ matched: true }),
      flagDuplicate: async () => {},
      moveEnrollments: async (ids) => (moved ? [] : ((moved = 1), [...ids])),
      emailUnmatched: async () => {},
      notifyAccount: async () => void (emails += 1),
      confirmCohort: async () => {},
      log: () => {},
      warn: () => {},
    };
    const rowsInput: SettlementInput = { sessionId: "cs_live_rows", outcome: "paid", cohortId: "c1", contactEmail: "p@example.com", sheetRows: [], enrollmentIds: ["e1"], creditBookingIds: ["b1"], perCreditCents: 2000, participantIds: [] };
    const threw = await settleEnrollmentPayment(withRows, rowsInput).then(() => false, () => true);
    check("a payment with database rows still stops at the failed credit, before its claim", threw && moved === 0 && emails === 0);
    const retried = await settleEnrollmentPayment(withRows, rowsInput);
    check("…and its retry makes the claim and speaks once", retried.stage === "settled" && moved === 1 && emails === 1);
  }

  console.log("\n8. A payment note never cuts into a name");
  {
    const session = (n: number) => `cs_live_${String(n).padStart(2, "0")}${"a".repeat(48)}`;
    const NAME = "Maya Chen-Okafor";
    // An e-transfer seat's note holds the player's name. A card payment
    // settles it, then one second payment after another is noted on it.
    let note = cardPaidNote(session(0), NAME);
    for (let i = 1; i <= 12; i++) note = duplicatePaymentNote(session(i), note);
    const entries = note.split(" · ");
    check("after twelve payment lines the name is still whole (the slice cut it after about six)", entries.includes(NAME) && noteWithoutMarks(note) === NAME, noteWithoutMarks(note));
    check("the note stays inside its 500 characters", note.length <= 500, note.length);
    check("every entry left is a whole line, none cut short", entries.every((e) => e === NAME || /^(Paid by card \(Stripe cs_\w+\)|Second card payment on this invite \(Stripe cs_\w+\): refund it in Stripe if it was a mistake)$/.test(e)), entries);
    check("the newest line is first", noteNamesDuplicate(note, session(12)) && entries[0].includes(session(12)));
    check("the line that says which payment settled the invite is never the one dropped", noteSettledBy(note) === session(0));
    check("…so that payment's refund still gives the invite back, and a second payment's refund does not", reversalReleasesInvite(note, session(0), true) && !reversalReleasesInvite(note, session(12), true) && !reversalReleasesInvite(note, session(3), true));
    check("the oldest second-payment lines are the ones that went", !noteNamesDuplicate(note, session(1)) && noteNamesDuplicate(note, session(11)));

    const reversed = duplicateReversedNote("refunded", session(12), note);
    check("rewriting a line for a refund keeps the name whole too", reversed.split(" · ").includes(NAME) && reversed.includes(`Second card payment refunded in Stripe (${session(12)})`) && reversed.length <= 500);
    const released = reversalNote("refunded", note);
    check("…and so does the line a released invite carries", released.startsWith("Card payment refunded in Stripe") && released.split(" · ").includes(NAME) && released.length <= 500);

    // What a person wrote is never dropped or cut, even when it is long.
    const words = `e-transfer received Dec 1, ref C1A2B3. ${"Parent called twice about the amount. ".repeat(12)}`.trim();
    const long = cardPaidNote(session(1), words);
    check("only several hundred characters of typed text can pass the cap, and then the end reads as shortened", words.length > 400 && long.length <= 500 && long.endsWith("…") && long.startsWith("Paid by card (Stripe "), long.length);
    const longName = "Maximiliana Alexandrina Featherstonehaugh-Cholmondeley de la Fontaine";
    let crowded = cardPaidNote(session(0), longName);
    for (let i = 1; i <= 12; i++) crowded = duplicatePaymentNote(session(i), crowded);
    check("a very long name is still whole after twelve payment lines", crowded.split(" · ").includes(longName) && crowded.length <= 500);
    check("a short note reads as it always did", cardPaidNote("cs_live_1", "Maya Chen") === "Paid by card (Stripe cs_live_1) · Maya Chen" && cardPaidNote("cs_live_1", null) === "Paid by card (Stripe cs_live_1)" && duplicatePaymentNote("cs_live_2", "  ") === "Second card payment on this invite (Stripe cs_live_2): refund it in Stripe if it was a mistake");
    check("the module no longer slices a note at 500 whatever it holds", !/\.slice\(0, 500\)/.test(read("src/lib/stripeOutcome.ts")));
  }

  console.log("\n9. A card payment on a lapsed assessment hold whose time was taken: the family and the coach are told");
  {
    const BOOKING = "55555555-5555-4555-8555-555555555555";
    const fixture = () => ({
      assessment_blocks: [{ id: "blk1", block_date: "2026-12-05", start_time: "10:00", end_time: "12:00", slot_minutes: 20, location_label: null, active: true }],
      assessment_bookings: [
        // The 15-minute hold ran out and was swept to expired.
        { id: BOOKING, block_id: "blk1", slot_start: "10:20", name: "Leo Reyes", email: "parent@example.com", phone: null, user_id: null, self_level: null, availability: null, status: "expired", stripe_session_id: null, paid: false, level_result: null, coach_notes: null, credit_status: "unused", request_note: null, participant_id: null, created_at: "2026-12-01T15:00:00.000Z", expires_at: "2026-12-01T15:15:00.000Z" },
      ],
      participants: [],
      profiles: [],
    });
    /** One delivery of the payment's event, with what the site would have emailed. */
    async function land(sessionId: string) {
      const lines: string[] = [];
      const saved = { log: console.log, warn: console.warn, error: console.error };
      console.log = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
      console.warn = console.error = () => {};
      try {
        const booked = await confirmBooking(BOOKING, { stripeSessionId: sessionId, paid: true });
        return { booked, emails: lines.filter((l) => l.startsWith("[STUB EMAIL")) };
      } finally {
        Object.assign(console, saved);
      }
    }
    // Someone else holds the time: the database's one-hold-per-time rule
    // refuses to book this one again.
    const slotTaken = () =>
      setWriteFailure((table, op, payload) =>
        table === "assessment_bookings" && op === "update" && (payload as Record<string, unknown>)?.status === "booked"
          ? { code: "23505", message: 'duplicate key value violates unique constraint "assessment_bookings_active_slot"' }
          : null
      );

    setTables(fixture());
    slotTaken();
    const first = await land("cs_live_late");
    const booking = () => rowsOf("assessment_bookings")[0];
    check("the payment is kept on a booking that holds no time, and nobody is booked", first.booked === null && booking().status === "cancelled" && booking().paid === true && booking().stripe_session_id === "cs_live_late", booking());
    const toFamily = first.emails.find((l) => l.endsWith("An assessment time taken email was skipped."));
    const toCoach = first.emails.find((l) => l.includes("An admin assessment time taken email was skipped → info@tennisbootcamp.ca"));
    check("the family is emailed that the time was taken (nobody was told)", Boolean(toFamily) && !/@|Reyes/.test(toFamily ?? ""), first.emails);
    check("the coach is emailed too", Boolean(toCoach) && !/Reyes|parent@/.test(toCoach ?? ""), first.emails);
    check("no booking confirmation goes out for a time they do not have", first.emails.length === 2 && !first.emails.some((l) => /booking confirmation/.test(l)));
    check("nothing is refunded and no $20 credit is spent by the site", booking().credit_status === "unused" && booking().paid === true);

    const again = await land("cs_live_late");
    check("the event delivered again emails nobody twice", again.emails.length === 0 && booking().status === "cancelled", again.emails);
    setWriteFailure(null);

    check("the admin's list reads such a booking as paid with no time", paidWithoutSlot(booking() as never) && !paidWithoutSlot({ status: "cancelled", paid: false }) && !paidWithoutSlot({ status: "booked", paid: true }) && !paidWithoutSlot({ status: "refunded", paid: false }));
    const card = (status: string, paid: boolean) =>
      renderToStaticMarkup(
        createElement(BookingCard, {
          booking: { ...(booking() as never as AdminBookingRow), status, paid, block_date: "2026-12-05", block_start: "10:00", location_label: null },
          onChanged: () => {},
        })
      );
    check("the booking's card says so, with the coach's step", card("cancelled", true).includes(SLOT_TAKEN_ADMIN_LINE) && SLOT_TAKEN_ADMIN_LINE.includes("Move this booking to another time or refund the payment in Stripe."));
    check("…and no other booking's card does", !card("cancelled", false).includes("data-slot-taken") && !card("booked", true).includes("data-slot-taken"));

    // The time is still free: booked again, as before, and the ordinary
    // confirmation goes.
    setTables(fixture());
    const free = await land("cs_live_free");
    check("when the time is still free the booking is restored and confirmed, as before", free.booked !== null && booking().status === "booked" && free.emails.some((l) => /booking confirmation/.test(l)) && !free.emails.some((l) => /time taken/.test(l)), free.emails);

    const family = buildAssessmentSlotTakenEmail({ name: "Dana <i>Reyes</i>", participantName: "Leo <b>Reyes</b>", dateLabel: "Sat, Dec 5", timeLabel: "10:20am", holdMinutes: 15, price: "$20" });
    check("the family's email states the fact in its subject", family.subject === "Leo's assessment time on Sat, Dec 5 was taken");
    check("it says the payment went through and the player is not booked", family.text.includes("Your $20 payment for Leo's assessment went through, but Leo is not booked for Sat, Dec 5 at 10:20am."));
    check("it says why, by the hold's own length", family.text.includes("A time is held for 15 minutes while it is paid for."));
    check("it says our coaches will move the booking or refund the $20", family.text.includes("Our coaches will move Leo's booking to another time or refund your $20."));
    check("it gives the way to a person, greets by first name and signs off as the team", family.text.includes("info@tennisbootcamp.ca") && family.text.startsWith("Hi Dana,") && family.text.trimEnd().endsWith("See you on the court,\nThe Tennis Bootcamp coaching team"));
    check("it promises no automatic refund, no deadline and uses no exclamation mark", !/automatic|within \d|!/.test(family.text));
    check("the HTML says the same and escapes what was typed", family.html.includes("Our coaches will move Leo&#x27;s booking to another time or refund your $20.") || family.html.includes("Our coaches will move Leo&#39;s booking to another time or refund your $20."), family.html.slice(0, 0));
    check("…with no typed markup let through", !/<i>|<b>/.test(family.html.replace(/<br\/>|<strong[^>]*>|<\/strong>/g, "")));
    const self = buildAssessmentSlotTakenEmail({ name: "Dana Reyes", participantName: null, dateLabel: "Sat, Dec 5", timeLabel: "10:20am", holdMinutes: 15, price: "$20" });
    check("booked for themselves, it speaks to them", self.subject === "Your assessment time on Sat, Dec 5 was taken" && self.text.includes("for your assessment went through, but you are not booked"));
    const coach = buildAssessmentSlotTakenAdminEmail({ payerEmail: "parent@example.com", playerName: "Leo <b>Reyes</b>", dateLabel: "Sat, Dec 5", timeLabel: "10:20am", holdMinutes: 15, price: "$20", bookingId: BOOKING, sessionId: "cs_live_late" });
    check("the coach's email says what happened, the step, and that the family expects it", coach.text.includes("The booking is cancelled with the payment kept, and nothing has been refunded.") && coach.text.includes("Move the booking to another time or refund the $20 in Stripe.") && coach.text.includes("The family has been emailed that you will do one or the other.") && coach.text.includes("cs_live_late") && coach.adminUrl.endsWith("/admin/assessments"));
    check("…with the typed name escaped", !coach.html.includes("<b>Reyes</b>"));
  }

  console.log("\n10. The e-transfer step reserves the $20 it quotes, and a second \"I've sent it\" never frees it");
  {
    const X = "66666666-6666-4666-8666-666666666666";
    const EMAIL = "parent@example.com";
    const fixture = () => ({
      cohorts: [cohortRow("et", { payment_mode: "etransfer" }), cohortRow("card2")],
      cohort_invites: [],
      participants: [{ id: "pA", account_id: "u1", full_name: "Ana Reyes", relationship: "child" }],
      enrollments: [],
      assessment_bookings: [
        { id: X, user_id: "u1", participant_id: "pA", email: EMAIL, name: "Parent", status: "completed", paid: true, credit_status: "unused", created_at: "2026-11-10T00:00:00.000Z" },
      ],
      cohort_sessions: [],
      seat_holds: [],
      payment_flags: [],
    });
    /** The e-transfer step's own hold for the player, as the route takes it. */
    const etransferHold = () =>
      holdSeatsForPayment(seatHoldStore, {
        cohortId: "et",
        email: EMAIL,
        kind: "etransfer",
        seatKeys: seatKeys([{ participantId: "pA" }]),
        capacityMax: 6,
        paidSeats: 0,
        expiresAt: inMinutes(48 * 60),
      });
    /** A card checkout for the same player in another group, taking the same $20. */
    const cardCheckout = () =>
      holdSeatsForPayment(seatHoldStore, {
        cohortId: "card2",
        email: EMAIL,
        kind: "card",
        seatKeys: seatKeys([{ participantId: "pA" }]),
        creditBookingIds: [X],
        capacityMax: 6,
        paidSeats: 0,
        expiresAt: inMinutes(35),
      });
    const sent = (holdId: string, before?: () => Promise<unknown>) =>
      quiet(() =>
        recordEtransferIntent({
          cohortId: "et",
          contactEmail: EMAIL,
          participantName: "Ana Reyes",
          participantId: "pA",
          accountId: "u1",
          reserveCredit: async (bookingId, invite) => {
            // What happens "at the same instant": after the amount was
            // worked out, before this step's reservation lands.
            if (before) await before();
            return etransferCreditReserver(holdId)(bookingId, invite);
          },
        })
      );
    const holdsOf = (cohortId: string) => rowsOf("seat_holds").filter((h) => h.cohort_id === cohortId && h.status === "held");

    // The ordinary case: the $20 is quoted and reserved by the family's hold.
    setMigrated(true);
    setTables(fixture());
    const hold = await etransferHold();
    const holdId = hold.status === "held" ? hold.seats[0].id : "";
    const first = await sent(holdId);
    check("the player is quoted the price less the $20", first.ok && first.amountCents === PRICE - 2000 && first.creditBookingId === X, first);
    check("…and the family's hold reserves that $20 (the claim reserved none)", holdsOf("et").length === 1 && holdsOf("et")[0].credit_booking_id === X);
    const rival = await cardCheckout();
    check("so a card checkout opened next cannot take the same $20", rival.status === "held" && rival.seats[0].creditBookingId === null);

    // A second "I've sent it": the hold is renewed by a claim that names no $20.
    const again = await etransferHold();
    check("a second \"I've sent it\" renews the one hold", again.status === "held" && holdsOf("et").length === 1);
    check("…and the $20 stays reserved (the renewal wiped it until it was linked back)", holdsOf("et")[0].credit_booking_id === X, holdsOf("et")[0]);
    const inTheGap = await cardCheckout();
    check("…so a card checkout in that moment still cannot take it", inTheGap.status === "held" && inTheGap.seats[0].creditBookingId === null);
    const second = await sent(holdId);
    check("the second tap is quoted the same amount", second.ok && second.amountCents === PRICE - 2000 && holdsOf("et")[0].credit_booking_id === X);

    // The same instant: a card checkout reserves the $20 after this step
    // worked out its amount and before its own reservation lands.
    setTables(fixture());
    const racing = await etransferHold();
    const racingId = racing.status === "held" ? racing.seats[0].id : "";
    const lost = await sent(racingId, cardCheckout);
    check("when a card checkout takes the $20 at the same instant, the card keeps it", holdsOf("card2")[0]?.credit_booking_id === X);
    check("…and the e-transfer is quoted the full price (the refusal was swallowed and both took $20 off)", lost.ok && lost.amountCents === PRICE && lost.creditCents === 0 && lost.creditBookingId === null, lost);
    check("…its hold reserves nothing, and still holds the seat for the invite", holdsOf("et")[0].credit_booking_id == null && holdsOf("et")[0].invite_id === (lost.ok ? lost.inviteId : ""));
    check("one $20 is reserved once", rowsOf("seat_holds").filter((h) => h.status === "held" && h.credit_booking_id === X).length === 1);

    // The reservation's answer, on its own.
    setTables({ ...fixture(), seat_holds: [] });
    const a = await etransferHold();
    const aId = a.status === "held" ? a.seats[0].id : "";
    check("a link that asks for no $20 reserves nothing and says yes", (await linkSeatHold(aId, { inviteId: "inv-1" })).creditReserved === true);
    check("a hold that is no longer live reserves nothing and says no", (await linkSeatHold("00000000-0000-4000-8000-00000000dead", { inviteId: "inv-1", creditBookingId: X })).creditReserved === false);
    setWriteFailure((table, op) => (table === "seat_holds" && op === "update" ? { code: "57014", message: "timeout" } : null));
    const unsure = await quiet(() => linkSeatHold(aId, { inviteId: "inv-1", creditBookingId: X }));
    setWriteFailure(null);
    check("a write that fails for any reason is not taken for a reservation", unsure.creditReserved === false);

    // Before migration 0014: no holds, nothing reserved, quoted as before.
    setMigrated(false);
    setTables(Object.fromEntries(Object.entries(fixture()).filter(([table]) => table !== "seat_holds")));
    const off = await etransferHold();
    const before = await quiet(() => recordEtransferIntent({ cohortId: "et", contactEmail: EMAIL, participantName: "Ana Reyes", participantId: "pA", accountId: "u1" }));
    check("before the migration there is no hold and the $20 is quoted as it was", off.status === "off" && before.ok && before.amountCents === PRICE - 2000);
    check("…and a reservation asked of a database without holds answers yes, never an error", (await linkSeatHold("x", { inviteId: "i", creditBookingId: X })).creditReserved === true);
    setMigrated(true);

    const route = read("src/app/api/enroll/etransfer/route.ts");
    check("the route hands each player's hold to the step that quotes", route.includes("return etransferCreditReserver(holdIdByPlayer[i] as string)(bookingId, row);"));
    const sql = statements(read("supabase/migrations/0014_seat_holds.sql"));
    check("the database function keeps a renewed hold's $20 when the renewal names none", sql.includes("credit_booking_id = coalesce(excluded.credit_booking_id, h.credit_booking_id)") && !/credit_booking_id = null\s+returning/.test(sql));
  }

  console.log("\n11. The coach can release an e-transfer spot early, after a confirm step");
  {
    const fixture = () => ({
      cohorts: [cohortRow("last", { payment_mode: "etransfer", capacity_max: 1, capacity_min: 1 })],
      cohort_invites: [],
      participants: [],
      enrollments: [],
      assessment_bookings: [],
      cohort_sessions: [],
      seat_holds: [],
      payment_flags: [],
    });
    /** "I've sent the e-transfer" for one typed player, as the route does it. */
    async function sendTransfer(email: string, name: string) {
      const hold = await holdSeatsForPayment(seatHoldStore, {
        cohortId: "last",
        email,
        kind: "etransfer",
        seatKeys: seatKeys([{ name }]),
        capacityMax: 1,
        paidSeats: 0,
        expiresAt: inMinutes(48 * 60),
      });
      if (hold.status !== "held") return { hold, intent: null };
      const intent = await quiet(() => recordEtransferIntent({ cohortId: "last", contactEmail: email, participantName: name, accountId: null }));
      if (intent.ok) await linkSeatHold(hold.seats[0].id, { inviteId: intent.inviteId, expiresAt: intent.inviteExpiresAt });
      return { hold, intent };
    }

    setMigrated(true);
    setTables(fixture());
    const first = await sendTransfer("first@example.com", "Maya Chen");
    const inviteId = first.intent?.ok ? first.intent.inviteId : "";
    const second = await sendTransfer("second@example.com", "Leo Park");
    check("the last spot is held for the first family's e-transfer, and the next family is refused", first.hold.status === "held" && second.hold.status === "taken");

    const released = await quiet(() => adminReleaseHold("last", inviteId));
    const invite = () => rowsOf("cohort_invites").find((r) => r.id === inviteId) as Record<string, unknown>;
    check("the coach releases it", released.ok && invite().status === "expired" && new Date(String(invite().expires_at)).getTime() <= Date.now(), invite());
    check("its seat hold counts for nobody from that moment", rowsOf("seat_holds").filter((h) => h.status === "held").length === 0);
    const held = await readHeldDetail(["last"]);
    check("the cards and the sign-up page see the spot as open", held !== null && seatsTaken({ capacityMax: 1, paidRows: 0, held: held.last }).paying + seatsTaken({ capacityMax: 1, paidRows: 0, held: held.last }).invited === 0, held);
    const third = await sendTransfer("second@example.com", "Leo Park");
    check("…and the next family gets it", third.hold.status === "held" && third.intent?.ok === true);
    check("a second release of the same spot is refused, nothing changes twice", (await quiet(() => adminReleaseHold("last", inviteId))).error === RELEASE_SPOT_REFUSAL);

    // What it leaves alone.
    setTables({ ...fixture(), cohorts: [cohortRow("last", { payment_mode: "etransfer", capacity_max: 2, capacity_min: 2 })], enrollments: [{ id: "e-maya", cohort_id: "last", contact_email: "first@example.com", participant_name: "Maya Chen", status: "pending" }] });
    const kept = await sendTransfer("first@example.com", "Maya Chen");
    const keptId = kept.intent?.ok ? kept.intent.inviteId : "";
    await quiet(() => adminReleaseHold("last", keptId));
    check("the family's sign-up stays as it was", rowsOf("enrollments")[0].status === "pending" && rowsOf("cohort_invites").length === 1);
    const late = await quiet(() => adminMarkInvitePaid("last", keptId, "arrived after all"));
    check("…and a transfer that arrives later can still be marked paid", late.ok && rowsOf("cohort_invites")[0].status === "paid" && rowsOf("enrollments")[0].status === "paid", late);
    check("a paid spot cannot be released", (await quiet(() => adminReleaseHold("last", keptId))).ok === false);

    // Only an e-transfer on its way: never a plain invitation.
    setTables({ ...fixture(), cohort_invites: [{ id: "i-plain", cohort_id: "last", email: "invited@example.com", status: "invited", token: "t", expires_at: inMinutes(600).toISOString(), invited_at: "2026-11-20T10:00:00.000Z", payment_method: null, payment_note: null, paid_at: null, participant_id: null, user_id: null, player_name: null }] });
    check("an invitation with no e-transfer on its way is not released here", (await quiet(() => adminReleaseHold("last", "i-plain"))).ok === false && rowsOf("cohort_invites")[0].status === "invited");
    check("an invite of another group is not found", (await quiet(() => adminReleaseHold("other", "i-plain"))).ok === false);

    // Before migration 0014: no holds to release, the invitation still lapses.
    setMigrated(false);
    setTables({ cohorts: [cohortRow("last", { payment_mode: "etransfer" })], cohort_invites: [{ id: "i-old", cohort_id: "last", email: "first@example.com", status: "invited", token: "t", expires_at: inMinutes(600).toISOString(), invited_at: "2026-11-20T10:00:00.000Z", payment_method: "etransfer", payment_note: "Maya Chen", paid_at: null, participant_id: null, user_id: null }], enrollments: [], participants: [], cohort_sessions: [], assessment_bookings: [] });
    const before = await quiet(() => adminReleaseHold("last", "i-old"));
    check("before the migration the release still works, with no error", before.ok && rowsOf("cohort_invites")[0].status === "expired");
    setMigrated(true);

    // The page: the button on the row, then the confirm step.
    const row = (over: Partial<AdminInviteRow>): AdminInviteRow => ({ id: "i1", email: "first@example.com", participant_name: "Maya Chen", token: "t", status: "invited", invited_at: "2026-12-01T15:00:00.000Z", expires_at: "2026-12-03T15:00:00.000Z", payment_method: "etransfer", payment_note: null, paid_at: null, amountDueCents: 21000, ...over });
    const draw = (over: Partial<AdminInviteRow>, initialMode: "idle" | "releasing" = "idle") =>
      words(renderToStaticMarkup(createElement(InviteItem, { cohortId: "last", invite: row(over), onChanged: () => {}, initialMode })));
    check("a spot held for an e-transfer shows the button", draw({}).includes(RELEASE_SPOT_BUTTON));
    check("a plain invitation, a paid one and an expired one do not", ![draw({ payment_method: null }), draw({ status: "paid" }), draw({ status: "expired" })].some((html) => html.includes("Release spot")));
    const confirm = draw({}, "releasing");
    check("the confirm step says what changes now, what stays, and that the family is not emailed", confirm.includes("Maya Chen's spot opens to other players now, instead of on") && confirm.includes("Their sign-up stays, and you can still mark it paid if the transfer arrives while a spot is free.") && confirm.includes("The family is not emailed."), confirm);
    check("…with the two buttons, and the row's other buttons put away", confirm.includes(RELEASE_SPOT_CONFIRM) && confirm.includes(RELEASE_SPOT_KEEP) && !confirm.includes("Mark paid…"));
    check("the line reads right without a name or a time", releaseSpotLine("", null) === "This player's spot opens to other players now. Their sign-up stays, and you can still mark it paid if the transfer arrives while a spot is free. The family is not emailed.");
    check("nothing is released on the first click: the API is asked only by the confirm button", read("src/app/admin/cohorts/[id]/AdminCohortDetailClient.tsx").split('action: "release_hold"').length === 2 && read("src/app/api/admin/cohorts/[id]/route.ts").includes('action === "release_hold"'));
  }

  console.log("\n13. A card checkout's hold is tied to its invitation inside the claim");
  {
    const invitation = (id: string, email: string, at: string) => ({ id, cohort_id: "c1", email, status: "invited", token: `t-${id}`, expires_at: inMinutes(600).toISOString(), invited_at: at, payment_method: null, payment_note: null, paid_at: null, participant_id: null, user_id: null, player_name: null });
    const pay = (email: string, name: string, inviteIds: string[] = []) =>
      holdSeatsForPayment(seatHoldStore, { cohortId: "c1", email, kind: "card", seatKeys: seatKeys([{ name }]), capacityMax: 2, paidSeats: 0, expiresAt: inMinutes(35), inviteIds });

    setMigrated(true);
    setTables({
      cohorts: [cohortRow("c1", { capacity_max: 2 })],
      cohort_invites: [invitation("i-one", "one@example.com", "2026-11-01T10:00:00.000Z"), invitation("i-two", "two@example.com", "2026-11-01T11:00:00.000Z")],
      enrollments: [],
      participants: [],
      seat_holds: [],
    });
    // The first invited family pays by card with their link, under another
    // email. The claim is all that has happened: no second write.
    const one = await pay("typed@example.com", "Player One", ["i-one"]);
    const hold = rowsOf("seat_holds")[0];
    check("the claim itself ties the hold to the invitation", one.status === "held" && hold.invite_id === "i-one", hold);
    const detail = await readHeldDetail(["c1"]);
    const taken = seatsTaken({ capacityMax: 2, paidRows: 0, held: detail?.c1 });
    check("the pages count that spot once: one paying, one other invited (it read two invited and one paying)", taken.paying === 1 && taken.invited === 1, taken);
    // The next invited player pays by their own email alone, in that instant.
    const two = await pay("two@example.com", "Player Two");
    check("the next invited player is not refused before any link lands", two.status === "held", two);
    const three = await pay("walkin@example.com", "Walk In");
    check("…and nobody else gets a third seat in a group of two", three.status === "taken");
    const again = await pay("typed@example.com", "Player One");
    check("a renewal that names no link keeps the tie", again.status === "held" && rowsOf("seat_holds").find((h) => h.email === "typed@example.com")?.invite_id === "i-one");

    const checkout = read("src/app/api/checkout/route.ts");
    check("the checkout hands the claim the invitation and writes no link after it", checkout.includes("inviteIds: inviteId ? [inviteId] : [],") && !checkout.includes("linkSeatHold"));
    const sql = statements(read("supabase/migrations/0014_seat_holds.sql"));
    check("the database function writes the invitation with the hold, in the same statement", /insert into public\.seat_holds as h \(cohort_id, email, seat_key, kind, status, expires_at, credit_booking_id, invite_id\)/.test(sql) && sql.includes("invite_id = coalesce(excluded.invite_id, h.invite_id)"));
  }

  console.log("\n14. Two same-named children on one email each flip and count as their own seat");
  {
    const EMAIL = "parent@example.com";
    const seat = (id: string, at: string, over: Record<string, unknown> = {}) => ({
      id,
      cohort_id: "twins",
      email: EMAIL,
      status: "invited",
      token: `t-${id}`,
      expires_at: inMinutes(600).toISOString(),
      invited_at: at,
      payment_method: "etransfer",
      payment_note: "Alex Kim",
      paid_at: null,
      participant_id: null,
      user_id: null,
      player_name: "Alex Kim",
      ...over,
    });
    const signup = (id: string, at: string, name = "Alex Kim") => ({ id, cohort_id: "twins", contact_email: EMAIL, participant_name: name, status: "pending", created_at: at });
    const fixture = () => ({
      cohorts: [cohortRow("twins", { payment_mode: "etransfer", capacity_min: 2, capacity_max: 6 })],
      cohort_invites: [seat("i-first", "2026-11-20T10:00:00.000Z"), seat("i-second", "2026-11-20T10:00:01.000Z")],
      enrollments: [signup("e-first", "2026-11-20T10:00:00.000Z"), signup("e-second", "2026-11-20T10:00:01.000Z", "alex  kim")],
      participants: [],
      assessment_bookings: [],
      cohort_sessions: [],
      seat_holds: [],
      payment_flags: [],
    });
    const statuses = () => rowsOf("enrollments").map((r) => `${r.id}:${r.status}`).join();

    setMigrated(true);
    setTables(fixture());
    await quiet(() => adminMarkInvitePaid("twins", "i-first", "first transfer"));
    check("the first child's transfer marks one sign-up paid, the other child's stays pending (both flipped)", statuses() === "e-first:paid,e-second:pending", statuses());
    check("one seat is paid, so a group that needs two is not confirmed", (await paidSeatsIn("twins")) === 1 && (await getCohortById("twins"))?.dbStatus === "inviting");
    await quiet(() => adminMarkInvitePaid("twins", "i-second", "second transfer"));
    check("the second child's transfer marks the other", statuses() === "e-first:paid,e-second:paid");
    check("two seats are paid (it counted 1) and the group confirms", (await paidSeatsIn("twins")) === 2 && (await getCohortById("twins"))?.dbStatus === "confirmed", await paidSeatsIn("twins"));
    check("each child is a member of their own", (await cohortMembers("twins")).length === 2);

    // Taking one mark back gives one seat back, not both.
    await quiet(() => adminMarkInviteUnpaid("twins", "i-second"));
    check("undoing one child's mark puts one sign-up back, never both", rowsOf("enrollments").filter((r) => r.status === "paid").length === 1 && (await paidSeatsIn("twins")) === 1, statuses());

    // One child, sign-up saved twice: both rows are that child's, both move.
    setTables({ ...fixture(), cohort_invites: [seat("i-only", "2026-11-20T10:00:00.000Z")] });
    await quiet(() => adminMarkInvitePaid("twins", "i-only", null));
    check("one child whose sign-up was saved twice has both rows marked, and is one seat", statuses() === "e-first:paid,e-second:paid" && (await paidSeatsIn("twins")) === 1, statuses());

    // A differently named sibling is untouched either way.
    setTables({ ...fixture(), enrollments: [...fixture().enrollments, signup("e-mia", "2026-11-20T10:00:02.000Z", "Mia Kim")] });
    await quiet(() => adminMarkInvitePaid("twins", "i-first", null));
    await quiet(() => adminMarkInvitePaid("twins", "i-second", null));
    check("a sibling with another name is never moved or counted by either mark", rowsOf("enrollments").find((r) => r.id === "e-mia")?.status === "pending" && (await paidSeatsIn("twins")) === 2);

    // The rules on their own.
    check("two paid invites that name one player are two seats", paidSeatCount([{ email: EMAIL, status: "paid", playerName: "Alex Kim" }, { email: EMAIL, status: "paid", playerName: "alex kim" }], []) === 2);
    check("…with or without sign-up rows in that name", paidSeatCount([{ email: EMAIL, status: "paid", playerName: "Alex Kim" }, { email: EMAIL, status: "paid", playerName: "Alex Kim" }], [{ contact_email: EMAIL, participant_name: "Alex Kim", status: "paid" }, { contact_email: EMAIL, participant_name: "Alex Kim", status: "paid" }]) === 2);
    check("one paid invite and a sign-up saved twice is still one seat", paidSeatCount([{ email: EMAIL, status: "paid", playerName: "Alex Kim" }], [{ contact_email: EMAIL, participant_name: "Alex Kim", status: "paid" }, { contact_email: EMAIL, participant_name: "ALEX KIM", status: "paid" }]) === 1);
    check("an invite still unpaid is no seat", paidSeatCount([{ email: EMAIL, status: "paid", playerName: "Alex Kim" }, { email: EMAIL, status: "invited", playerName: "Alex Kim" }], []) === 1);
    const rows = [{ id: "a", participant_name: "Alex Kim", created_at: "2026-11-20T10:00:01.000Z" }, { id: "b", participant_name: "Alex Kim", created_at: "2026-11-20T10:00:00.000Z" }, { id: "c", participant_name: "Mia Kim", created_at: "2026-11-20T09:00:00.000Z" }];
    check("with another child of that name still to pay, one row moves: the earliest", JSON.stringify(inviteRowPlan({ namesStored: true, seatName: "Alex Kim", rows, sameNameOthers: 1 })) === JSON.stringify({ ids: ["b"], sheet: { name: "Alex Kim", limit: 1 } }));
    check("with none, every row in the name moves, as before", JSON.stringify(inviteRowPlan({ namesStored: true, seatName: "Alex Kim", rows })) === JSON.stringify({ ids: ["b", "a"], sheet: { name: "Alex Kim" } }));
    check("a child with one row and a namesake still to pay keeps that row", inviteRowPlan({ namesStored: true, seatName: "Alex Kim", rows: [rows[0]], sameNameOthers: 1 }).ids.join() === "a");

    // The Sheet moves the same number of rows.
    const sheet = { header: ["cohort_id", "participant_name", "contact_email", "status", "participant_id"], rows: [["twins", "Alex Kim", EMAIL, "pending_etransfer", ""], ["twins", "Alex Kim", EMAIL, "pending_etransfer", ""], ["twins", "Mia Kim", EMAIL, "pending_etransfer", ""]] };
    check("the Sheet marks one of the two same-named rows, the earliest", enrollmentRowsToFlip(sheet, { cohortId: "twins", email: EMAIL, from: ["pending_etransfer"], playerName: "Alex Kim", limit: 1 }).join() === "2");
    check("…and both when one child signed up twice", enrollmentRowsToFlip(sheet, { cohortId: "twins", email: EMAIL, from: ["pending_etransfer"], playerName: "Alex Kim" }).join() === "2,3");
  }

  console.log("\n15. The full or held panel: the quiz is the side line, never a lime button");
  {
    const draw = (signedIn: boolean, heldLine: string | null = null) =>
      renderToStaticMarkup(createElement(FullGate, { eyebrow: "Beginner Adult Bootcamp", signedIn, heldLine }));
    /** Every link on the panel: its words, where it goes, and whether it is drawn as the lime button. */
    const links = (html: string) =>
      [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map((m) => ({
        text: words(m[2]),
        href: /href="([^"]*)"/.exec(m[1])?.[1] ?? "",
        lime: /bg-\[#B4E655\](?!\/)/.test(m[1]),
      }));

    const out = draw(false);
    const outLinks = links(out);
    const quiz = outLinks.find((l) => l.text === QUIZ_CTA_LABEL);
    check("signed out, the quiz is on the panel by its exact label", Boolean(quiz) && quiz?.href === "/intake", outLinks);
    check("…and it is not a lime button (it was)", quiz?.lime === false);
    check("…it is the side line, in the site's one wording", words(out).includes(`${QUIZ_SIDE_LEAD} ${QUIZ_CTA_LABEL}`));
    const lime = outLinks.filter((l) => l.lime);
    check("the one lime button is the site's main one, to the groups", lime.length === 1 && lime[0].text === JOIN_CTA_LABEL && lime[0].href === JOIN_CTA_HREF, lime);
    check("the main button comes first, the side line after it", outLinks.findIndex((l) => l.lime) < outLinks.findIndex((l) => l.text === QUIZ_CTA_LABEL));
    check("no second button leads to the same list", outLinks.filter((l) => l.href === "/programs").length === 1 && !words(out).includes("Browse Programs"));
    check("the quiz is said once, not twice", words(out).split("2-minute quiz").length === 2 && !words(out).includes("Not on our list yet"));
    check("the panel still says the group is full", words(out).includes("This group is full") && words(out).includes("Beginner Adult Bootcamp"));

    const held = draw(false, seatHeldGateLine({ paymentMode: "card" }));
    check("the held panel reads the same way: its heading, its reason, the main button, the side line", words(held).includes(SEAT_HELD_HEADING) && words(held).includes("Someone else is paying for the last spot in this group.") && links(held).filter((l) => l.lime).length === 1 && links(held).some((l) => l.text === QUIZ_CTA_LABEL && !l.lime));

    const signedIn = links(draw(true));
    check("signed in, the panel is as it was: the dashboard on the lime, Browse Programs beside it, no quiz", JSON.stringify(signedIn.map((l) => [l.text, l.href, l.lime])) === JSON.stringify([["Open your dashboard", "/dashboard", true], ["Browse Programs", "/programs", false]]), signedIn);

    const page = read("src/app/enroll/[cohortId]/page.tsx");
    check("the sign-up page draws this panel for a group with no open spot", page.includes("<FullGate") && page.includes('from "./FullGate"') && !page.includes('source="enroll-full"'));
  }

  console.log("\n16. The e-transfer email says how long the spot is held, as the code holds it");
  {
    const TODAY = "Your spot stays held until the coach confirms the transfer arrived. Once it does, you're in, and the confirmation email follows.";
    const group = { name: "Beginner Adult Bootcamp", days: "Sundays 4–5pm", dates: "Jan 10 – Feb 14" } as Parameters<typeof buildEtransferInstructionsEmail>[0]["group"];
    const email = (heldUntil?: string | null) =>
      buildEtransferInstructionsEmail({ firstName: "Dana", group, priceCents: 21000, creditCents: 0, amountCents: 21000, recipientEmail: "info@tennisbootcamp.ca", memo: "Dana Reyes – Winter A", cardUrl: null, heldUntil });

    const before = email();
    check("before holds run, the email reads as it does today", before.text.includes(TODAY) && before.html.includes(TODAY) && email(null).text === before.text);
    const held = email("Fri, Dec 4, 6pm");
    check("once holds run, it names when the hold ends", held.text.includes("Your spot is held until Fri, Dec 4, 6pm, and after that it opens to other players."), held.text.slice(0, 400));
    check("…and no longer says it stays held until the coach confirms (it would not)", !held.text.includes("stays held until") && !held.html.includes("stays held until"));
    check("…and still says what happens when the transfer arrives", held.text.includes("Once our coaches confirm the transfer arrived, you're in, and the confirmation email follows."));
    check("the HTML and the text say the same", held.html.includes("Your spot is held until Fri, Dec 4, 6pm, and after that it opens to other players."));
    check("the rest of the email is unchanged", held.subject === before.subject && held.text.replace(etransferEmailHoldLine("Fri, Dec 4, 6pm"), TODAY) === before.text);
    check("a time is escaped like any other value", !email("<b>soon</b>").html.includes("<b>soon</b>"));

    // The time is the hold's real end.
    const now = new Date("2026-12-02T15:00:00Z");
    const claimEnd = "2026-12-04T15:00:00.000Z";
    check("no hold was taken (before the migration): no time, so today's words", etransferHeldUntil({ holdExpiresAt: null, inviteExpiresAt: "2026-12-03T23:00:00.000Z", now }) === null && etransferHeldUntil({ now }) === null);
    check("a walk-in's hold ends with the invite the step made for them", etransferHeldUntil({ holdExpiresAt: claimEnd, inviteExpiresAt: "2026-12-04T15:00:02.000Z", now }) === "2026-12-04T15:00:02.000Z");
    check("an invited player's hold ends when their invitation's does", etransferHeldUntil({ holdExpiresAt: claimEnd, inviteExpiresAt: "2026-12-03T23:00:00.000Z", now }) === "2026-12-03T23:00:00.000Z");
    check("an invitation already past its time leaves the hold its own time", etransferHeldUntil({ holdExpiresAt: claimEnd, inviteExpiresAt: "2026-12-01T23:00:00.000Z", now }) === claimEnd);
    check("the time reads as the sign-up page and the dashboard write it", fmtHoldDeadline("2026-12-04T23:00:00.000Z") === "Fri, Dec 4, 6pm");

    // The same rule as linkSeatHold, which sets the hold's end: run both.
    setMigrated(true);
    setTables({ cohorts: [cohortRow("et", { payment_mode: "etransfer" })], cohort_invites: [], enrollments: [], participants: [], assessment_bookings: [], seat_holds: [], cohort_sessions: [] });
    const claimExpires = inMinutes(48 * 60);
    const hold = await holdSeatsForPayment(seatHoldStore, { cohortId: "et", email: "dana@example.com", kind: "etransfer", seatKeys: seatKeys([{ name: "Dana Reyes" }]), capacityMax: 6, paidSeats: 0, expiresAt: claimExpires });
    const intent = await quiet(() => recordEtransferIntent({ cohortId: "et", contactEmail: "dana@example.com", participantName: "Dana Reyes", accountId: null, holdExpiresAt: claimExpires.toISOString() }));
    if (hold.status === "held" && intent.ok) await linkSeatHold(hold.seats[0].id, { inviteId: intent.inviteId, expiresAt: intent.inviteExpiresAt });
    const row = rowsOf("seat_holds")[0];
    const told = etransferHeldUntil({ holdExpiresAt: claimExpires.toISOString(), inviteExpiresAt: intent.ok ? intent.inviteExpiresAt : null, now: new Date() });
    check("the time the email names is the time the hold really ends", intent.ok && told !== null && new Date(String(row.expires_at)).getTime() === new Date(told).getTime(), [row.expires_at, told]);

    const actions = read("src/lib/cohortActions.ts");
    check("the step hands the email that time, in words", actions.includes("heldUntil: heldUntilIso ? fmtHoldDeadline(heldUntilIso) : null,") && read("src/app/api/enroll/etransfer/route.ts").includes("holdExpiresAt: holdExpiresAt.toISOString()"));
  }

  console.log("\n17. Counting and record leftovers: a paid seat is counted, seen and written as paid, and no sibling's row moves");
  {
    const EMAIL = "parent@example.com";
    const invite = (id: string, over: Record<string, unknown> = {}) => ({
      id,
      cohort_id: "left",
      email: EMAIL,
      status: "invited",
      token: `t-${id}`,
      expires_at: inMinutes(600).toISOString(),
      invited_at: "2026-11-20T10:00:00.000Z",
      payment_method: null,
      payment_note: null,
      paid_at: null,
      participant_id: null,
      user_id: null,
      player_name: null,
      ...over,
    });
    const base = (over: Record<string, unknown[]>) => ({
      cohorts: [cohortRow("left", { payment_mode: "etransfer", capacity_min: 2, capacity_max: 6 })],
      cohort_invites: [],
      enrollments: [],
      participants: [],
      assessment_bookings: [],
      cohort_sessions: [],
      seat_holds: [],
      payment_flags: [],
      ...over,
    });
    const rowStatus = (id: string) => rowsOf("enrollments").find((r) => r.id === id)?.status;

    // (a) An invitation to the email alone, marked paid with no sign-up at
    // all, beside a sibling's card-paid walk-in row.
    setMigrated(true);
    setTables(base({
      cohort_invites: [invite("i-bare")],
      enrollments: [{ id: "e-mia", cohort_id: "left", contact_email: EMAIL, participant_name: "Mia Reyes", status: "paid", created_at: "2026-11-21T10:00:00.000Z" }],
    }));
    check("one seat is paid before the mark: the sibling's card payment", (await paidSeatsIn("left")) === 1);
    await quiet(() => adminMarkInvitePaid("left", "i-bare", "cash at the club"));
    check("the invite marked paid with no sign-up is a second seat (it counted 1)", (await paidSeatsIn("left")) === 2, await paidSeatsIn("left"));
    check("…so a group that needs two confirms", (await getCohortById("left"))?.dbStatus === "confirmed");
    check("…and the sibling's row is not touched", rowStatus("e-mia") === "paid" && rowsOf("enrollments").length === 1);
    check("an invite that names nobody and was paid by card is still its own paid row, once", paidSeatCount([paidInviteOf({ email: EMAIL, status: "paid", payment_method: "card", player_name: null } as never, null)], [{ contact_email: EMAIL, participant_name: "Mia Reyes", status: "paid" }]) === 1);
    check("before migration 0014 the count is as it was", paidSeatCount([paidInviteOf({ email: EMAIL, status: "paid", payment_method: "etransfer" }, null)], [{ contact_email: EMAIL, participant_name: "Mia Reyes", status: "paid" }]) === 1);

    // (b) The sign-up row was typed another way than the account's player's
    // name; a sibling's row waits on her own invite.
    const household = () => base({
      participants: [{ id: "pLeo", account_id: "u1", full_name: "Leo Reyes", relationship: "child" }, { id: "pMia", account_id: "u1", full_name: "Mia Reyes", relationship: "child" }],
      cohort_invites: [invite("i-leo", { participant_id: "pLeo", user_id: "u1", payment_method: "etransfer" }), invite("i-mia", { participant_id: "pMia", user_id: "u1", payment_method: "etransfer", invited_at: "2026-11-20T10:00:01.000Z" })],
      enrollments: [
        { id: "e-leo", cohort_id: "left", contact_email: EMAIL, participant_name: "Leonardo R.", status: "pending", user_id: "u1", created_at: "2026-11-21T10:00:00.000Z" },
        { id: "e-mia", cohort_id: "left", contact_email: EMAIL, participant_name: "Mia Reyes", status: "pending", user_id: "u1", created_at: "2026-11-21T10:00:01.000Z" },
      ],
    });
    setTables(household());
    await quiet(() => adminMarkInvitePaid("left", "i-leo", null));
    check("the row typed another way is not moved by the mark, and neither is the sibling's", rowStatus("e-leo") === "pending" && rowStatus("e-mia") === "pending");
    check("the seat counts once, through the paid invite", (await paidSeatsIn("left")) === 1);
    const seats = () => rowsOf("cohort_invites").map((i) => ({ id: String(i.id), cohort_id: "left", status: String(i.status), seatName: i.participant_id === "pLeo" ? "Leo Reyes" : "Mia Reyes", paid_at: (i.paid_at as string | null) ?? null }));
    const dash = () => accountRowsWithPaidSeats(rowsOf("enrollments").map((r) => ({ id: String(r.id), cohort_id: "left", participant_name: (r.participant_name as string | null) ?? null, status: String(r.status) })), seats(), (seat) => ({ id: `seat-${seat.id}`, cohort_id: seat.cohort_id, participant_name: seat.seatName, status: "paid" }));
    const seen = dash();
    check("the family's dashboard reads that seat as paid (it read \"Payment pending\")", seen.find((r) => r.id === "e-leo")?.status === "paid", seen);
    check("…and the sibling, who has not paid, still reads pending", seen.find((r) => r.id === "e-mia")?.status === "pending" && seen.length === 2);
    check("…which the page's own state rule turns into \"Enrolled\"", enrollmentState({ status: seen.find((r) => r.id === "e-leo")?.status ?? "" }, { dbStatus: "inviting", paymentMode: "etransfer" }) === "enrolled");
    check("nothing was written to do it", rowStatus("e-leo") === "pending");

    // The coach can match the row by hand.
    const offered = await unmatchedSignups("left", (await listInvites("left")) as never);
    check("the admin page offers the row typed another way under the paid invite, and never the sibling's", JSON.stringify(offered.get("i-leo")) === JSON.stringify([{ id: "e-leo", participantName: "Leonardo R." }]) && !offered.has("i-mia"), [...offered]);
    check("a sibling's row cannot be matched to this seat", (await quiet(() => adminMatchSignup("left", "i-leo", "e-mia"))).ok === false && rowStatus("e-mia") === "pending");
    check("nor a row to an invite that is not paid", (await quiet(() => adminMatchSignup("left", "i-mia", "e-leo"))).ok === false);
    const matched = await quiet(() => adminMatchSignup("left", "i-leo", "e-leo"));
    check("matching marks the row paid and gives it the seat's player's name", matched.ok && rowStatus("e-leo") === "paid" && rowsOf("enrollments").find((r) => r.id === "e-leo")?.participant_name === "Leo Reyes", rowsOf("enrollments"));
    check("…so the seat is still counted once", (await paidSeatsIn("left")) === 1);
    check("…and nothing is offered or matched twice", !(await unmatchedSignups("left", (await listInvites("left")) as never)).has("i-leo") && (await quiet(() => adminMatchSignup("left", "i-leo", "e-leo"))).ok === false);
    check("the sibling's row is as it was", rowStatus("e-mia") === "pending");

    // More unmatched rows than paid seats: nobody's row is guessed.
    const guess = accountRowsWithPaidSeats(
      [{ id: "a", cohort_id: "left", participant_name: "Leonardo R.", status: "pending" }, { id: "b", cohort_id: "left", participant_name: "Sam Reyes", status: "pending" }],
      [{ id: "i-leo", cohort_id: "left", status: "paid", seatName: "Leo Reyes" }],
      (seat) => ({ id: `seat-${seat.id}`, cohort_id: seat.cohort_id, participant_name: seat.seatName, status: "paid" })
    );
    check("with two unmatched rows and one paid seat, neither is shown as paid", guess.every((r) => r.status === "pending") && guess.length === 2);
    const fine = accountRowsWithPaidSeats(
      [{ id: "a", cohort_id: "left", participant_name: "Leo Reyes", status: "paid" }, { id: "b", cohort_id: "other", participant_name: "Leo Reyes", status: "pending" }],
      [{ id: "i-leo", cohort_id: "left", status: "paid", seatName: "Leo Reyes" }],
      (seat) => ({ id: `seat-${seat.id}`, cohort_id: seat.cohort_id, participant_name: seat.seatName, status: "paid" })
    );
    check("a seat whose row already reads paid changes nothing, and another group's row is never touched", JSON.stringify(fine.map((r) => r.status)) === JSON.stringify(["paid", "pending"]));

    // (c) The family never chose "I've sent the e-transfer": no database row.
    setTables(base({
      participants: [{ id: "pLeo", account_id: "u1", full_name: "Leo Reyes", relationship: "child" }],
      cohort_invites: [invite("i-leo", { participant_id: "pLeo", user_id: "u1" })],
    }));
    await quiet(() => adminMarkInvitePaid("left", "i-leo", null));
    const shown = accountRowsWithPaidSeats([], [{ id: "i-leo", cohort_id: "left", status: "paid", seatName: "Leo Reyes", paid_at: "2026-12-01T10:00:00.000Z" }], (seat) => ({ id: `seat-${seat.id}`, cohort_id: seat.cohort_id, participant_name: seat.seatName, status: "paid" }));
    check("a paid seat with no sign-up row at all shows on the dashboard as paid, in the player's name", shown.length === 1 && shown[0].status === "paid" && shown[0].participant_name === "Leo Reyes", shown);
    check("…and counts once", (await paidSeatsIn("left")) === 1);

    // The Sheet says paid too, where the row is certain to be the seat's.
    const sheet = (rows: string[][]) => ({ header: ["cohort_id", "participant_name", "contact_email", "status", "participant_id"], rows });
    const withId = sheet([["left", "Leonardo R.", EMAIL, "pending", "pLeo"], ["left", "Mia Reyes", EMAIL, "pending", "pMia"]]);
    check("the Sheet row is found by the player's own id, whatever name was typed (it stayed \"pending\")", enrollmentRowsToFlip(withId, { cohortId: "left", email: EMAIL, from: ["pending", "pending_etransfer"], participantId: "pLeo", only: "participant" }).join() === "2");
    check("…and never falls back to the household when no row carries the id", enrollmentRowsToFlip(sheet([["left", "Leonardo R.", EMAIL, "pending", ""], ["left", "Mia Reyes", EMAIL, "pending", ""]]), { cohortId: "left", email: EMAIL, from: ["pending"], participantId: "pLeo", only: "participant" }).length === 0);
    check("an invite to the email alone takes the email's one waiting row", enrollmentRowsToFlip(sheet([["left", "Leo Reyes", EMAIL, "pending", ""], ["left", "Other Family", "other@example.com", "pending", ""]]), { cohortId: "left", email: EMAIL, from: ["pending"], only: "single" }).join() === "2");
    check("…and none when there are two: one could be a sibling's", enrollmentRowsToFlip(sheet([["left", "Leo Reyes", EMAIL, "pending", ""], ["left", "Mia Reyes", EMAIL, "pending", ""]]), { cohortId: "left", email: EMAIL, from: ["pending"], only: "single" }).length === 0);
    const actions = read("src/lib/cohortActions.ts");
    check("a paid mark that found no row by name still writes the Sheet, by that rule only", /const only = plan\.sheet === "none" \? await sheetScopeWithoutRow\(cohortId, invite\) : null;/.test(actions) && actions.includes('if (invite.participant_id) return "participant";') && actions.includes('every((row) => row.id === invite.id) ? "single" : null'));

    // The admin row: the offer, then the confirm step.
    const adminRow: AdminInviteRow = { id: "i-leo", email: EMAIL, participant_name: "Leo Reyes", token: "t", status: "paid", invited_at: "2026-12-01T15:00:00.000Z", expires_at: "2026-12-03T15:00:00.000Z", payment_method: "etransfer", payment_note: null, paid_at: "2026-12-01T16:00:00.000Z", amountDueCents: null, unmatchedRows: [{ id: "e-leo", participantName: "Leonardo R." }], seat_name: "Leo Reyes" };
    const idle = words(renderToStaticMarkup(createElement(InviteItem, { cohortId: "left", invite: adminRow, onChanged: () => {} })));
    check("the paid invite's row says no sign-up is marked paid and offers the waiting one", idle.includes(MATCH_SIGNUP_LEAD) && idle.includes("Mark Leonardo R. paid…"));
    const confirm = words(renderToStaticMarkup(createElement(InviteItem, { cohortId: "left", invite: adminRow, onChanged: () => {}, initialMode: "matching" })));
    check("the confirm step says what changes and the one condition", confirm.includes("Leonardo R.'s sign-up will read paid for this spot and take the name Leo Reyes. Do this only if it is the same player. No other sign-up changes.") && confirm.includes(MATCH_SIGNUP_CONFIRM), confirm);
    check("a paid invite whose row is matched shows none of it", !words(renderToStaticMarkup(createElement(InviteItem, { cohortId: "left", invite: { ...adminRow, unmatchedRows: [] }, onChanged: () => {} }))).includes(MATCH_SIGNUP_LEAD));
    check("the dashboard page draws its rows through the rule", read("src/app/dashboard/page.tsx").includes("accountRowsWithPaidSeats<DashboardEnrollment>("));
  }

  console.log("\n108b-1. A payment with no database rows whose Sheet rows were refunded settles nothing when its event comes again");
  {
    /** A payment whose checkout saved no rows, against a real Sheet snapshot and the real row rule. */
    function payment(status: string) {
      const snapshot = { header: ["cohort_id", "contact_email", "status"], rows: [["c1", "parent@example.com", status]] };
      const w = { credits: 0, invites: 0, confirmations: 0, emails: 0, holds: 0 };
      const deps: SettlementDeps = {
        readEnrollmentStatuses: async () => [],
        flipSheetRows: async (params) => {
          const plan = paymentRowsToMove(snapshot, { ...params, ...(params.guardReversed ? { reversedUnless: params.to } : {}) });
          if (plan.reversed) return { moved: [], own: plan.own, unresolved: plan.unresolved, reversed: true };
          for (const n of plan.rows) snapshot.rows[n - 2][2] = params.to;
          return { moved: plan.rows, own: plan.own, unresolved: plan.unresolved };
        },
        settleHolds: async () => void (w.holds += 1),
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
      const input: SettlementInput = { sessionId: "cs_live_refunded", outcome: "paid", cohortId: "c1", contactEmail: "parent@example.com", sheetRows: [2], enrollmentIds: [], creditBookingIds: ["b1"], perCreditCents: 2000, participantIds: [], holdIds: ["h1"] };
      return { w, snapshot, deliver: () => settleEnrollmentPayment(deps, input) };
    }

    for (const reversal of ["refunded", "disputed"]) {
      const p = payment(reversal);
      const again = await p.deliver();
      check(`rows ${reversal} first: the completed event delivered again is left alone`, again.stage === "reversed" && again.spoke === false, again);
      check("…the $20 is not spent, the released invite is not marked paid again, the group is not confirmed, nobody is emailed", p.w.credits === 0 && p.w.invites === 0 && p.w.confirmations === 0 && p.w.emails === 0 && p.w.holds === 0, p.w);
      check("…and the Sheet row still reads as the reversal left it", p.snapshot.rows[0][2] === reversal);
    }

    // The whole life of one payment: settled, redelivered, refunded, redelivered.
    const life = payment("pending");
    const first = await life.deliver();
    const retry = await life.deliver();
    check("a real first delivery settles, and its retry still walks every guarded step (point 7)", first.stage === "settled" && retry.stage === "redelivery" && life.w.credits === 2 && life.w.invites === 2 && life.w.confirmations === 2 && life.w.emails === 1, life.w);
    life.snapshot.rows[0][2] = "refunded";
    const after = await life.deliver();
    check("after its refund, one more delivery of the completed event does nothing", after.stage === "reversed" && life.w.credits === 2 && life.w.invites === 2 && life.w.confirmations === 2 && life.w.emails === 1, life.w);

    // A payment that has database rows is guarded by them, as before, and asks no guard of the Sheet.
    let asked: boolean | undefined;
    const withRows = payment("pending");
    await settleEnrollmentPayment(
      { readEnrollmentStatuses: async () => ["pending"], flipSheetRows: async (params) => { asked = params.guardReversed; return null; }, applyCredit: async () => {}, recordSheetCredit: async () => {}, requiresInvite: async () => false, settleInvite: async () => ({ matched: true }), flagDuplicate: async () => {}, moveEnrollments: async (ids) => [...ids], emailUnmatched: async () => {}, notifyAccount: async () => {}, confirmCohort: async () => {}, log: () => {}, warn: () => {} },
      { sessionId: "cs_live_rows", outcome: "paid", cohortId: "c1", contactEmail: "parent@example.com", sheetRows: [2], enrollmentIds: ["e1"], creditBookingIds: [], perCreditCents: 0, participantIds: [] }
    );
    check("a payment with database rows keeps its own guard and its Sheet move as it was", asked === false && withRows.w.credits === 0);
    check("the Sheet's own flip passes the guard through", read("src/lib/enrollmentSheet.ts").includes("...(params.guardReversed ? { reversedUnless: params.to } : {})") && read("src/app/api/webhooks/stripe/route.ts").includes("flipSheetRows: flipPaymentRows,"));
  }

  console.log("\n108b-2. A coach's note is never a player's name");
  {
    const EMAIL = "p@example.com";
    const NOTE = "e-transfer received 2026-09-30, ref C1A2B3";
    const seat = (id: string, over: Record<string, unknown> = {}) => ({ id, cohort_id: "note", email: EMAIL, status: "invited", token: `t-${id}`, expires_at: inMinutes(600).toISOString(), invited_at: "2026-11-20T10:00:00.000Z", payment_method: null, payment_note: null, paid_at: null, participant_id: null, user_id: null, player_name: null, ...over });
    const tables = (over: Record<string, unknown[]>) => ({ cohorts: [cohortRow("note", { payment_mode: "etransfer", capacity_min: 3, capacity_max: 6 })], cohort_invites: [], enrollments: [], participants: [], assessment_bookings: [], cohort_sessions: [], seat_holds: [], payment_flags: [], ...over });
    const invite = (id: string) => rowsOf("cohort_invites").find((r) => r.id === id) as Record<string, unknown>;
    const rowStatus = (id: string) => rowsOf("enrollments").find((r) => r.id === id)?.status;

    // An invitation to the email alone, marked paid with the coach's note.
    setMigrated(true);
    setTables(tables({
      cohort_invites: [seat("i-bare")],
      enrollments: [{ id: "e-wait", cohort_id: "note", contact_email: EMAIL, participant_name: "Leo Reyes", status: "pending", created_at: "2026-11-21T10:00:00.000Z" }],
    }));
    await quiet(() => adminMarkInvitePaid("note", "i-bare", NOTE));
    check("the note is the coach's, and the seat names nobody", invite("i-bare").payment_note === NOTE && invite("i-bare").player_name === "");
    check("the dashboard reads no player from it (it showed the note as a player)", accountSeatName(invite("i-bare") as never, new Map()) === null);
    const shown = accountRowsWithPaidSeats([], [{ id: "i-bare", cohort_id: "note", status: "paid", seatName: accountSeatName(invite("i-bare") as never, new Map()) }], (s) => ({ id: `seat-${s.id}`, cohort_id: s.cohort_id, participant_name: s.seatName, status: "paid" }));
    check("…and adds no row for a seat that names nobody", shown.length === 0, shown);
    check("…while a seat that names its player still shows", accountRowsWithPaidSeats([], [{ id: "i", cohort_id: "note", status: "paid", seatName: "Leo Reyes" }], (s) => ({ id: `seat-${s.id}`, cohort_id: s.cohort_id, participant_name: s.seatName, status: "paid" })).length === 1);
    check("the account's own player's name still wins", accountSeatName({ participant_id: "pA", player_name: null }, new Map([["pA", "Ana Reyes"]])) === "Ana Reyes" && accountSeatName({ participant_id: null, player_name: " Leo Reyes " }, new Map()) === "Leo Reyes");

    // Undo: the Sheet row the mark flipped is found again the same way.
    check("with a note on it, the paid seat's Sheet row is still found as the email's one row, so Undo puts it back (it stayed \"paid\" and counted)", (await sheetScopeWithoutRow("note", invite("i-bare") as never)) === "single");
    await quiet(() => adminMarkInviteUnpaid("note", "i-bare"));
    check("undo moves no sign-up row by the note", rowStatus("e-wait") === "pending" && invite("i-bare").status === "invited");

    // A second mark does not store the first mark's note as the player.
    await quiet(() => adminMarkInvitePaid("note", "i-bare", "second note"));
    check("a second mark never stores a note as the seat's player (it did)", invite("i-bare").player_name === "" && invite("i-bare").payment_note === "second note", invite("i-bare"));
    check("…and the waiting sign-up is not renamed or moved by it", rowsOf("enrollments")[0].participant_name === "Leo Reyes" && rowStatus("e-wait") === "pending");

    // An invite from before 0014, its player's name in the note: the first
    // mark still finds the child's row, and keeps the name for good.
    setTables(tables({
      cohort_invites: [seat("i-old", { payment_method: "etransfer", payment_note: "Maya Chen" })],
      enrollments: [
        { id: "e-maya", cohort_id: "note", contact_email: EMAIL, participant_name: "Maya Chen", status: "pending", created_at: "2026-11-21T10:00:00.000Z" },
        { id: "e-leo", cohort_id: "note", contact_email: EMAIL, participant_name: "Leo Chen", status: "pending", created_at: "2026-11-21T10:00:01.000Z" },
      ],
    }));
    await quiet(() => adminMarkInvitePaid("note", "i-old", NOTE));
    check("its first mark finds the child's row by the name it held, and keeps that name on the seat", rowStatus("e-maya") === "paid" && rowStatus("e-leo") === "pending" && invite("i-old").player_name === "Maya Chen" && invite("i-old").payment_note === NOTE);
    await quiet(() => adminMarkInviteUnpaid("note", "i-old"));
    check("undo puts that child's row back by the stored name, not by the note", rowStatus("e-maya") === "pending" && rowStatus("e-leo") === "pending");
    await quiet(() => adminMarkInvitePaid("note", "i-old", "third note"));
    check("a later mark still knows the child, whatever the notes said", rowStatus("e-maya") === "paid" && rowStatus("e-leo") === "pending" && invite("i-old").player_name === "Maya Chen");

    // A payment line in the note is not a name either.
    setTables(tables({ cohort_invites: [seat("i-card", { payment_method: "etransfer", payment_note: "Card payment refunded in Stripe" })], enrollments: [{ id: "e-x", cohort_id: "note", contact_email: EMAIL, participant_name: "Card payment refunded in Stripe", status: "pending", created_at: "2026-11-21T10:00:00.000Z" }] }));
    await quiet(() => adminMarkInvitePaid("note", "i-card", null));
    check("one of the site's own payment lines in the note is never taken for a name", invite("i-card").player_name === "" && rowStatus("e-x") === "pending");

    const actions = read("src/lib/cohortActions.ts");
    const body = actions.slice(actions.indexOf("function seatNameOf("), actions.indexOf("function firstMarkSeatName("));
    check("a seat's name is read from its stored name only", !body.slice(0, body.indexOf("\n}\n")).includes("payment_note"));
    check("the dashboard and the second-payment check read no note for a name", !read("src/app/dashboard/page.tsx").includes("noteWithoutMarks") && !read("src/lib/paymentFlagsDb.ts").includes("noteWithoutMarks"));
  }

  console.log("\n108b-3. A hand match counts one seat once");
  {
    const EMAIL = "p@example.com";
    setMigrated(true);
    setTables({
      cohorts: [cohortRow("match", { payment_mode: "etransfer", capacity_min: 2, capacity_max: 2 })],
      cohort_invites: [{ id: "i-bare", cohort_id: "match", email: EMAIL, status: "invited", token: "t", expires_at: inMinutes(600).toISOString(), invited_at: "2026-11-20T10:00:00.000Z", payment_method: null, payment_note: null, paid_at: null, participant_id: null, user_id: null, player_name: null }],
      enrollments: [{ id: "e-wait", cohort_id: "match", contact_email: EMAIL, participant_name: "Leo Reyes", status: "pending", created_at: "2026-11-21T10:00:00.000Z" }],
      participants: [], assessment_bookings: [], cohort_sessions: [], seat_holds: [], payment_flags: [],
    });
    await quiet(() => adminMarkInvitePaid("match", "i-bare", "e-transfer received 2026-09-30, ref C1A2B3"));
    check("one seat is paid after the mark", (await paidSeatsIn("match")) === 1);
    const offered = await unmatchedSignups("match", (await listInvites("match")) as never);
    check("the waiting sign-up is offered under the paid invite", offered.get("i-bare")?.[0]?.id === "e-wait");
    const matched = await quiet(() => adminMatchSignup("match", "i-bare", "e-wait"));
    const invite = rowsOf("cohort_invites")[0];
    const row = rowsOf("enrollments")[0];
    check("the match marks the sign-up paid under its own name, never the coach's note", matched.ok && row.status === "paid" && row.participant_name === "Leo Reyes", row);
    check("…and the seat takes that name, so the two records are one seat", invite.player_name === "Leo Reyes", invite);
    check("one seat is still paid (it counted 2)", (await paidSeatsIn("match")) === 1 && (await cohortMembers("match")).length === 1, await paidSeatsIn("match"));
    check("…so the group of two is not confirmed on one payment", (await getCohortById("match"))?.dbStatus === "inviting");
    const next = await holdSeatsForPayment(seatHoldStore, { cohortId: "match", email: "next@example.com", kind: "etransfer", seatKeys: seatKeys([{ name: "Next Player" }]), capacityMax: 2, paidSeats: 0, expiresAt: inMinutes(60) });
    check("…and the next payer gets the second seat (the claim refused them)", next.status === "held", next);
    check("nothing is offered for that seat any more", !(await unmatchedSignups("match", (await listInvites("match")) as never)).has("i-bare"));
  }

  console.log("\n108b-4. The match's confirm step names what the server will write");
  {
    const EMAIL = "p@example.com";
    // An invite to the email alone: the admin list shows the email where a name would be.
    const typed: AdminInviteRow = { id: "i-bare", email: EMAIL, participant_name: EMAIL, token: "t", status: "paid", invited_at: "2026-12-01T15:00:00.000Z", expires_at: "2026-12-03T15:00:00.000Z", payment_method: "etransfer", payment_note: "e-transfer received 2026-09-30, ref C1A2B3", paid_at: "2026-12-01T16:00:00.000Z", amountDueCents: null, unmatchedRows: [{ id: "e-wait", participantName: "Leo Reyes" }], seat_name: inviteSeatName({ participant_id: null, participant_name: EMAIL, player_name: "", email: EMAIL }) };
    const confirm = words(renderToStaticMarkup(createElement(InviteItem, { cohortId: "match", invite: typed, onChanged: () => {}, initialMode: "matching" })));
    check("for a seat that names nobody, it says the spot takes the sign-up's name (it read \"…and take the name p@example.com\")", confirm.includes("Leo Reyes's sign-up will read paid for this spot, and the spot will take the name Leo Reyes. Do this only if it is the same player. No other sign-up changes."), confirm);
    check("…and never offers the email or the coach's note as a name", !/take the name (p@example\.com|e-transfer)/.test(confirm));
    check("the seat's name is the account's player, else the stored name, never the email", inviteSeatName({ participant_id: "pA", participant_name: "Ana Reyes", player_name: null, email: EMAIL }) === "Ana Reyes" && inviteSeatName({ participant_id: null, participant_name: EMAIL, player_name: "Leo Reyes", email: EMAIL }) === "Leo Reyes" && inviteSeatName({ participant_id: null, participant_name: EMAIL, player_name: null, email: EMAIL }) === null && inviteSeatName({ participant_id: "pA", participant_name: EMAIL, player_name: null, email: EMAIL }) === null);
    check("a seat that names its player: the sign-up takes that name", matchSignupLine("Leonardo R.", "Leo Reyes") === "Leonardo R.'s sign-up will read paid for this spot and take the name Leo Reyes. Do this only if it is the same player. No other sign-up changes.");
    check("the same name both sides: nothing is renamed, so nothing is said about it", matchSignupLine("leo reyes", "Leo Reyes") === "leo reyes's sign-up will read paid for this spot. Do this only if it is the same player. No other sign-up changes.");
    check("no name on either side reads plainly", matchSignupLine(null, null) === "This sign-up will read paid for this spot. Do this only if it is the same player. No other sign-up changes.");

    // What the line says is what the server writes (the two cases of 108b-3 and point 17).
    check("the API hands the page that name", read("src/app/api/admin/cohorts/[id]/route.ts").includes("seat_name: inviteSeatName(i),") && read("src/app/admin/cohorts/[id]/AdminCohortDetailClient.tsx").includes("matchSignupLine(matching.participantName, invite.seat_name ?? null)"));
  }

  console.log("\n108b-5. A sibling's abandoned row never reads paid for another child's seat");
  {
    const make = (s: { id: string; cohort_id: string; seatName: string | null }) => ({ id: `seat-${s.id}`, cohort_id: s.cohort_id, participant_name: s.seatName, status: "paid" });
    const household = ["Dana Reyes", "Leo Reyes", "Mia Reyes"];
    // Leo's invite is paid and has no sign-up row. Mia's card checkout was abandoned: her row waits.
    const rows = [{ id: "e-mia", cohort_id: "g", participant_name: "Mia Reyes", status: "pending" }];
    const seats = [{ id: "i-leo", cohort_id: "g", status: "paid", seatName: "Leo Reyes" }];
    const seen = accountRowsWithPaidSeats(rows, seats, make, household);
    check("the sibling's abandoned row stays pending (it read \"Paid\")", seen.find((r) => r.id === "e-mia")?.status === "pending", seen);
    check("…and the child who paid is shown, as paid (he was not shown at all)", seen.some((r) => r.participant_name === "Leo Reyes" && r.status === "paid") && seen.length === 2, seen);
    check("without the household's names the old reading comes back, which is why the page passes them", accountRowsWithPaidSeats(rows, seats, make).find((r) => r.id === "e-mia")?.status === "paid");
    const typedOtherWay = accountRowsWithPaidSeats([{ id: "e-leo", cohort_id: "g", participant_name: "Leonardo R.", status: "pending" }, ...rows], seats, make, household);
    check("the paid child's own row, typed another way, still reads paid beside the sibling's pending one", typedOtherWay.find((r) => r.id === "e-leo")?.status === "paid" && typedOtherWay.find((r) => r.id === "e-mia")?.status === "pending" && typedOtherWay.length === 2, typedOtherWay);
    check("names match with case and spaces aside", accountRowsWithPaidSeats([{ id: "e-mia", cohort_id: "g", participant_name: " mia  reyes ", status: "pending" }], seats, make, household).find((r) => r.id === "e-mia")?.status === "pending");
    check("the dashboard hands the rule its players' names", /players\.map\(\(p\) => p\.full_name\)\s*\);/.test(read("src/app/dashboard/page.tsx")));
  }

  console.log("\n108b-6. A lapsed hold elsewhere does not block the $20, and a failed second \"I've sent it\" leaves the hold and its $20 as they were");
  {
    const X = "77777777-7777-4777-8777-777777777777";
    const EMAIL = "parent@example.com";
    const fixture = (holds: Record<string, unknown>[]) => ({
      cohorts: [cohortRow("et", { payment_mode: "etransfer" }), cohortRow("card2")],
      cohort_invites: [],
      participants: [{ id: "pA", account_id: "u1", full_name: "Ana Reyes", relationship: "child" }],
      enrollments: [],
      assessment_bookings: [{ id: X, user_id: "u1", participant_id: "pA", email: EMAIL, name: "Parent", status: "completed", paid: true, credit_status: "unused", created_at: "2026-11-10T00:00:00.000Z" }],
      cohort_sessions: [],
      seat_holds: holds,
      payment_flags: [],
    });
    const keys = seatKeys([{ participantId: "pA" }]);
    const claim = () => holdSeatsForPayment(seatHoldStore, { cohortId: "et", email: EMAIL, kind: "etransfer", seatKeys: keys, capacityMax: 6, paidSeats: 0, expiresAt: inMinutes(48 * 60) });
    const send = (holdId: string) =>
      quiet(() => recordEtransferIntent({ cohortId: "et", contactEmail: EMAIL, participantName: "Ana Reyes", participantId: "pA", accountId: "u1", reserveCredit: etransferCreditReserver(holdId) }));
    const holdsOf = (cohortId: string, status = "held") => rowsOf("seat_holds").filter((h) => h.cohort_id === cohortId && h.status === status);

    // A card checkout in another group was abandoned 40 minutes ago: its
    // hold ran out, and nothing has swept it yet.
    setMigrated(true);
    setTables(fixture([{ id: "00000000-0000-4000-8000-0000000000aa", cohort_id: "card2", email: EMAIL, seat_key: "p:pA", kind: "card", status: "held", expires_at: inMinutes(-5).toISOString(), paid_at: null, credit_booking_id: X, invite_id: null }]));
    const hold = await claim();
    const holdId = hold.status === "held" ? hold.seats[0].id : "";
    const quoted = await send(holdId);
    check("the family is quoted the price less their $20 (the lapsed hold refused it: full price, $20 unused)", quoted.ok && quoted.amountCents === PRICE - 2000 && quoted.creditBookingId === X, quoted);
    check("…the lapsed hold is released, and this hold reserves the $20", holdsOf("card2").length === 0 && holdsOf("card2", "released").length === 1 && holdsOf("et")[0]?.credit_booking_id === X);

    // A hold on the $20 that is still live does block it, as it should.
    setTables(fixture([{ id: "00000000-0000-4000-8000-0000000000ab", cohort_id: "card2", email: EMAIL, seat_key: "p:pA", kind: "card", status: "held", expires_at: inMinutes(20).toISOString(), paid_at: null, credit_booking_id: X, invite_id: null }]));
    const blocked = await claim();
    const blockedHold = blocked.status === "held" ? blocked.seats[0].id : "";
    check("a live hold on the $20 still keeps it, and is not released", (await linkSeatHold(blockedHold, { inviteId: "inv", creditBookingId: X })).creditReserved === false && holdsOf("card2").length === 1);

    // A second "I've sent it" that fails part-way.
    setTables(fixture([]));
    const first = await claim();
    const firstId = first.status === "held" ? first.seats[0].id : "";
    await send(firstId);
    const stood = { ...holdsOf("et")[0] };
    check("after the first \"I've sent it\" the hold is tied to the invite and reserves the $20", Boolean(stood.invite_id) && stood.credit_booking_id === X);

    const prior = await readOwnLiveHolds({ cohortId: "et", email: EMAIL, seatKeys: keys });
    const second = await claim();
    check("the second tap renews that same hold", second.status === "held" && second.seats[0].id === firstId && prior.length === 1 && prior[0].id === firstId);
    // …and then the request fails before anything is recorded for the player.
    await giveBackSeatHolds([firstId], prior);
    const after = holdsOf("et")[0];
    check("the hold is still the family's (it was released, with its $20)", holdsOf("et").length === 1 && after.id === firstId, rowsOf("seat_holds"));
    check("…with its $20, its invitation and its own time, exactly as it stood", after.credit_booking_id === X && after.invite_id === stood.invite_id && after.expires_at === stood.expires_at && after.kind === stood.kind, [after, stood]);
    const rival = await holdSeatsForPayment(seatHoldStore, { cohortId: "card2", email: EMAIL, kind: "card", seatKeys: keys, creditBookingIds: [X], capacityMax: 6, paidSeats: 0, expiresAt: inMinutes(35) });
    check("…so a card checkout opened next still cannot take that $20", rival.status === "held" && rival.seats[0].creditBookingId === null);

    // A hold the failed request took new is released, as before.
    setTables(fixture([]));
    const fresh = await claim();
    const freshId = fresh.status === "held" ? fresh.seats[0].id : "";
    await giveBackSeatHolds([freshId], []);
    check("a hold the failed request took new is still given back", holdsOf("et").length === 0 && holdsOf("et", "released").length === 1);

    setMigrated(false);
    check("before migration 0014 there is nothing to read or give back, and nothing errors", (await readOwnLiveHolds({ cohortId: "et", email: EMAIL, seatKeys: keys })).length === 0 && (await giveBackSeatHolds(["x"], []).then(() => true)));
    setMigrated(true);

    const route = read("src/app/api/enroll/etransfer/route.ts");
    check("the route reads the family's holds before the claim and gives back through the rule, in both failure paths", route.indexOf("readOwnLiveHolds(") < route.indexOf("holdSeatsForPayment(seatHoldStore") && route.split("giveBackSeatHolds(unrecordedHoldIds, priorHolds, tiedInviteIds)").length === 3 && !route.includes("releaseSeatHolds(unrecordedHoldIds)"));
  }

  console.log("\n108b-7. \"Record the $20\" with nothing left to record says so and clears its line; one colour for the one problem");
  {
    const BOOKING = "88888888-8888-4888-8888-888888888888";
    const fixture = () => ({
      cohorts: [cohortRow("et", { payment_mode: "etransfer" })],
      cohort_invites: [{ id: "i-ana", cohort_id: "et", email: "parent@example.com", status: "invited", token: "t-ana", expires_at: inMinutes(600).toISOString(), invited_at: "2026-11-20T10:00:00.000Z", payment_method: "etransfer", payment_note: null, paid_at: null, participant_id: "pA", user_id: "u1", player_name: null }],
      participants: [{ id: "pA", account_id: "u1", full_name: "Ana Reyes", relationship: "child" }],
      enrollments: [{ id: "e-ana", cohort_id: "et", contact_email: "parent@example.com", participant_name: "Ana Reyes", status: "pending" }],
      assessment_bookings: [{ id: BOOKING, user_id: "u1", participant_id: "pA", email: "parent@example.com", name: "Parent", status: "completed", paid: true, credit_status: "unused", created_at: "2026-11-10T00:00:00.000Z" }],
      cohort_sessions: [], seat_holds: [], payment_flags: [],
    });
    setMigrated(true);
    setFlagsMigrated(true);
    setTables(fixture());
    setWriteFailure((table, op) => (table === "assessment_bookings" && op === "update" ? { code: "57014", message: "timeout" } : null));
    await quiet(() => adminMarkInvitePaid("et", "i-ana", null));
    setWriteFailure(null);
    check("the unrecorded $20 has its line on the page", (await listOpenPaymentFlags("et")).length === 1);
    // The $20 is then used on another price before the coach presses the button.
    rowsOf("assessment_bookings")[0].credit_status = "applied";
    const answer = await quiet(() => adminRecordInviteCredit("et", "i-ana"));
    check("the button finds no unused $20 and says exactly that", answer.ok && answer.recorded === true && answer.nothingLeft === true, answer);
    check("…and its line leaves the page (it answered \"recorded\" and the line stayed)", (await listOpenPaymentFlags("et")).length === 0, rowsOf("payment_flags"));
    check("the line is true: nothing was written, the $20 was already used", CREDIT_NOTHING_LEFT_LINE === "No unused $20 is left for this spot, so there was nothing to record. It was already used." && rowsOf("assessment_bookings")[0].credit_status === "applied");

    // The ordinary path still says "recorded" and clears the line.
    setTables(fixture());
    setWriteFailure((table, op) => (table === "assessment_bookings" && op === "update" ? { code: "57014", message: "timeout" } : null));
    await quiet(() => adminMarkInvitePaid("et", "i-ana", null));
    setWriteFailure(null);
    const landed = await quiet(() => adminRecordInviteCredit("et", "i-ana"));
    check("when the write lands it still says recorded, with no \"nothing left\"", landed.recorded === true && landed.nothingLeft === undefined && (await listOpenPaymentFlags("et")).length === 0);

    const row = { ...(rowsOf("cohort_invites")[0] as unknown as AdminInviteRow), amountDueCents: null };
    const drawn = (credit: "missing" | "nothing-left" | "failed") => renderToStaticMarkup(createElement(InviteItem, { cohortId: "et", invite: row, onChanged: () => {}, initialCredit: credit }));
    check("the row says so in plain words, with no button left to press", words(drawn("nothing-left")).includes(CREDIT_NOTHING_LEFT_LINE) && !drawn("nothing-left").includes(`>${RECORD_CREDIT_BUTTON}<`));
    const flagHtml = renderToStaticMarkup(createElement(PaymentFlags, { cohortId: "et", flags: [{ id: "f", kind: "credit_not_recorded", ref: BOOKING, cohort_id: "et", email: "parent@example.com", player_name: "Ana Reyes", detail: "invite:i-ana", stripe_session_id: null, created_at: "2026-12-01T21:40:00.000Z" }], onChanged: () => {} }));
    const yellow = "border-yellow-400/30 bg-yellow-400/10";
    check("the unrecorded $20 is one colour in its row and under \"Needs a look\" (it was red in one, yellow in the other)", drawn("missing").includes(yellow) && drawn("failed").includes(yellow) && flagHtml.includes(yellow) && !/border-red-400\/40 bg-red-400\/10/.test(drawn("missing")));
    check("the API hands the page the answer", read("src/app/api/admin/cohorts/[id]/route.ts").includes("nothingLeft: result.nothingLeft === true"));
  }

  console.log("\n108b-8. Releasing a spot also releases a hold whose tie to the invite was never written");
  {
    const fixture = () => ({
      cohorts: [cohortRow("last", { payment_mode: "etransfer", capacity_max: 1, capacity_min: 1 })],
      cohort_invites: [], participants: [], enrollments: [], assessment_bookings: [], cohort_sessions: [], seat_holds: [], payment_flags: [],
    });
    const hold = (email: string, name: string) =>
      holdSeatsForPayment(seatHoldStore, { cohortId: "last", email, kind: "etransfer", seatKeys: seatKeys([{ name }]), capacityMax: 1, paidSeats: 0, expiresAt: inMinutes(48 * 60) });

    // "I've sent the e-transfer", and the write that ties the hold to the invite fails.
    setMigrated(true);
    setTables(fixture());
    const first = await hold("first@example.com", "Maya Chen");
    const intent = await quiet(() => recordEtransferIntent({ cohortId: "last", contactEmail: "first@example.com", participantName: "Maya Chen", accountId: null }));
    setWriteFailure((table, op) => (table === "seat_holds" && op === "update" ? { code: "57014", message: "timeout" } : null));
    if (first.status === "held" && intent.ok) await quiet(() => linkSeatHold(first.seats[0].id, { inviteId: intent.inviteId, expiresAt: intent.inviteExpiresAt }));
    setWriteFailure(null);
    check("the hold stands with no invite on it", rowsOf("seat_holds").length === 1 && rowsOf("seat_holds")[0].status === "held" && rowsOf("seat_holds")[0].invite_id == null);

    const released = await quiet(() => adminReleaseHold("last", intent.ok ? intent.inviteId : ""));
    check("releasing the spot releases that hold too (it went on holding the last seat)", released.ok && rowsOf("seat_holds")[0].status === "released", rowsOf("seat_holds"));
    const next = await hold("second@example.com", "Leo Park");
    check("…so the next family gets the spot", next.status === "held");

    // Another family's hold, and a sibling's under the same email, are left alone.
    setTables(fixture());
    setTables({ ...fixture(), cohorts: [cohortRow("last", { payment_mode: "etransfer", capacity_max: 4, capacity_min: 1 })] });
    const take = (email: string, name: string) =>
      holdSeatsForPayment(seatHoldStore, { cohortId: "last", email, kind: "etransfer", seatKeys: seatKeys([{ name }]), capacityMax: 4, paidSeats: 0, expiresAt: inMinutes(48 * 60) });
    await take("first@example.com", "Maya Chen");
    await take("first@example.com", "Sam Chen");
    await take("other@example.com", "Maya Chen");
    const maya = await quiet(() => recordEtransferIntent({ cohortId: "last", contactEmail: "first@example.com", participantName: "Maya Chen", accountId: null }));
    await quiet(() => adminReleaseHold("last", maya.ok ? maya.inviteId : ""));
    const held = rowsOf("seat_holds").filter((h) => h.status === "held").map((h) => `${h.email}:${h.seat_key}`).sort();
    check("only that player's untied hold is released: a sibling's and another family's stay", JSON.stringify(held) === JSON.stringify(["first@example.com:n:sam chen", "other@example.com:n:maya chen"]), held);

    setMigrated(false);
    check("before migration 0014 there is no hold to release and nothing errors", (await releaseUntiedEtransferHolds({ cohortId: "last", email: "first@example.com", seatKeys: null }).then(() => true)));
    setMigrated(true);
  }

  console.log("\n108b-9. The full panel promises a signed-out visitor nothing it cannot keep");
  {
    const draw = (signedIn: boolean, heldLine: string | null = null) =>
      words(renderToStaticMarkup(createElement(FullGate, { eyebrow: "Beginner Adult Bootcamp", signedIn, heldLine })));
    const out = draw(false);
    check("signed out, it says what is true: this group is full, others may have room", out.includes("This group is full") && out.includes(FULL_LINE_SIGNED_OUT) && FULL_LINE_SIGNED_OUT === "Other groups may have room. Pick one that fits your age and level.");
    check("…and promises no email and no placement to a visitor who gave no address (it did)", !/email|place you|coaches/i.test(out.slice(0, out.indexOf("Join a bootcamp"))), out);
    check("…with the main button and the quiz as its side line after it", out.indexOf(FULL_LINE_SIGNED_OUT) < out.indexOf(JOIN_CTA_LABEL) && out.indexOf(JOIN_CTA_LABEL) < out.indexOf(`${QUIZ_SIDE_LEAD} ${QUIZ_CTA_LABEL}`));
    const signedIn = draw(true);
    check("signed in, the coaches' line stays, as two plain sentences", signedIn.includes("Our coaches will place you in the next group that fits your level and schedule. You'll hear by email."));
    check("no dash in either line", ![FULL_LINE_SIGNED_OUT, FULL_LINE_SIGNED_IN].some((line) => /[—–]/.test(line)) && !/[—–]/.test(read("src/app/enroll/[cohortId]/FullGate.tsx").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "")));
    check("neither line is hype: no exclamation mark, no invented scarcity", ![FULL_LINE_SIGNED_OUT, FULL_LINE_SIGNED_IN].some((line) => /!|limited|hurry|last chance/i.test(line)));
    check("the held panel keeps its own reason in place of either line", draw(false, seatHeldGateLine({ paymentMode: "card" })).includes("Someone else is paying for the last spot in this group.") && !draw(false, seatHeldGateLine({ paymentMode: "card" })).includes(FULL_LINE_SIGNED_OUT));
  }

  console.log("\nWiring");
  {
    check("npm test runs this file", npmTestRuns("src/scripts/test-payment-records.ts"));
  }

  if (failed > 0) {
    console.log(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll payment records and guards checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
