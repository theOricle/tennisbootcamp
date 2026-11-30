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
    check("…and says the step is the coach's, with no refund made", line.body.includes("refund one in Stripe if it was a mistake") && line.body.includes("Nothing was refunded"));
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
    check("the coach's email says who, how, and that nothing was refunded", email.subject.startsWith("Possible second payment: Leo") && email.text.includes("may be paid twice for Winter A") && email.text.includes("nothing was refunded") && email.text.includes("cs_live_second"));
    check("…with a typed name escaped in the HTML", !email.html.includes("<b>Reyes</b>") && email.html.includes("&lt;b&gt;Reyes"));

    const migration = read("supabase/migrations/0015_payment_flags.sql");
    check("migration 0015 is additive and idempotent, server only, with a verify block", /create table if not exists public\.payment_flags/.test(migration) && /create unique index if not exists payment_flags_once/.test(migration) && /enable row level security/.test(migration) && /revoke all on table public\.payment_flags from public, anon, authenticated/.test(migration) && migration.includes("-- verify:") && !/\bdrop\b/i.test(statements(migration)));
    check("the webhook runs the step on every delivery of a live payment", read("src/app/api/webhooks/stripe/route.ts").includes("noteDoublePayments: async (duplicateInviteIds)"));
    check("a refund of the payment clears its line", read("src/lib/paymentReversal.ts").includes("resolvePaymentFlags({ stripeSessionId: sessionId })"));
  }

  console.log("\nWiring");
  {
    const pkg = read("package.json");
    check("npm test runs this file", pkg.includes("npx tsx src/scripts/test-payment-records.ts"));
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
