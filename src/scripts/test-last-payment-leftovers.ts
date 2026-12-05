// Run from project root: npx tsx src/scripts/test-last-payment-leftovers.ts
//
// Pins backlog #110, join and pay part 4: the last leftovers before real
// cards. One section per point, numbered as the points are.
//
// The real functions run against a database held in memory (./stub-seat-db):
// no network, no Supabase, no Stripe, no inbox. Exits non-zero on any failure.

import "./stub-server-only";
import { rowsOf, setFlagsMigrated, setMigrated, setTables, setWriteFailure } from "./stub-seat-db";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { adminMarkInvitePaid, adminRecordInviteCredit } from "../lib/cohortActions";
import { creditsForSeats } from "../lib/assessmentCredit";
import { listOpenPaymentFlags } from "../lib/paymentFlagsDb";
import {
  CREDIT_HELD_BY_PAYMENT_LINE,
  CREDIT_NOTHING_LEFT_LINE,
  RECORD_CREDIT_BUTTON,
} from "../lib/paymentFlags";
import { InviteItem, type InviteRow as AdminInviteRow } from "../app/admin/cohorts/[id]/AdminCohortDetailClient";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) failed++;
}

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
const words = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
/** No dash used as punctuation (the voice brief): a hyphen inside a word is fine. */
const noDash = (line: string) => !/[—–]| - /.test(line);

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

async function main() {
  console.log("1. \"Record the $20\" keeps its line while an open payment has that $20 reserved");
  {
    const BOOKING = "88888888-8888-4888-8888-888888888888";
    const HOLD = "00000000-0000-4000-8000-0000000000c1";
    const fixture = () => ({
      cohorts: [cohortRow("et", { payment_mode: "etransfer" }), cohortRow("card2")],
      cohort_invites: [{ id: "i-ana", cohort_id: "et", email: "parent@example.com", status: "invited", token: "t-ana", expires_at: inMinutes(600).toISOString(), invited_at: "2026-11-20T10:00:00.000Z", payment_method: "etransfer", payment_note: null, paid_at: null, participant_id: "pA", user_id: "u1", player_name: null }],
      participants: [{ id: "pA", account_id: "u1", full_name: "Ana Reyes", relationship: "child" }],
      enrollments: [{ id: "e-ana", cohort_id: "et", contact_email: "parent@example.com", participant_name: "Ana Reyes", status: "pending" }],
      assessment_bookings: [{ id: BOOKING, user_id: "u1", participant_id: "pA", email: "parent@example.com", name: "Parent", status: "completed", paid: true, credit_status: "unused", created_at: "2026-11-10T00:00:00.000Z" }],
      cohort_sessions: [], seat_holds: [] as Record<string, unknown>[], payment_flags: [],
    });
    const booking = () => rowsOf("assessment_bookings")[0];
    const failCreditWrite = () =>
      setWriteFailure((table, op) => (table === "assessment_bookings" && op === "update" ? { code: "57014", message: "timeout" } : null));
    /** The seat is marked paid with the $20 off, and the write that records the $20 fails. */
    const markWithFailedCredit = async () => {
      setMigrated(true);
      setFlagsMigrated(true);
      setTables(fixture());
      failCreditWrite();
      await quiet(() => adminMarkInvitePaid("et", "i-ana", null));
      setWriteFailure(null);
    };
    /** The same family opens a card checkout in another group: its hold reserves the same $20. */
    const openCheckout = (minutes: number) =>
      rowsOf("seat_holds").push({ id: HOLD, cohort_id: "card2", email: "parent@example.com", seat_key: "p:pA", kind: "card", status: "held", expires_at: inMinutes(minutes).toISOString(), paid_at: null, credit_booking_id: BOOKING, invite_id: null });

    await markWithFailedCredit();
    check("the unrecorded $20 has its line on the page", (await listOpenPaymentFlags("et")).length === 1 && booking().credit_status === "unused");
    openCheckout(20);
    const held = await quiet(() => adminRecordInviteCredit("et", "i-ana"));
    check("while the checkout is open nothing is recorded, and the answer says an open payment holds the $20", held.ok && held.recorded === false && held.heldByPayment === true && held.nothingLeft === undefined, held);
    check("…the line stays (it left, with \"It was already used\")", (await listOpenPaymentFlags("et")).length === 1, rowsOf("payment_flags"));
    check("…and the $20 still reads unused, which is why", booking().credit_status === "unused");

    // The checkout is abandoned: its hold runs out. The $20 reads unused
    // again and could come off a price, and the line is still there to say so.
    rowsOf("seat_holds")[0].expires_at = inMinutes(-1).toISOString();
    const [spendable] = await creditsForSeats({ accountId: "u1", seats: ["pA"] });
    check("the checkout abandoned, the $20 could come off a price again", spendable?.bookingId === BOOKING);
    check("…and its line is still on the page to warn the coach", (await listOpenPaymentFlags("et")).length === 1);
    const recorded = await quiet(() => adminRecordInviteCredit("et", "i-ana"));
    check("the next press records it, and only then does the line leave", recorded.recorded === true && recorded.heldByPayment === undefined && booking().credit_status === "applied" && (await listOpenPaymentFlags("et")).length === 0, recorded);
    const [after] = await creditsForSeats({ accountId: "u1", seats: ["pA"] });
    check("the $20 cannot come off a second price", after === null);

    // The other way out: the open payment is paid and uses the $20.
    await markWithFailedCredit();
    openCheckout(20);
    await quiet(() => adminRecordInviteCredit("et", "i-ana"));
    booking().credit_status = "applied";
    rowsOf("seat_holds")[0].status = "paid";
    const used = await quiet(() => adminRecordInviteCredit("et", "i-ana"));
    check("once that payment has used the $20 the line clears, and says it was used", used.recorded === true && used.nothingLeft === true && (await listOpenPaymentFlags("et")).length === 0, used);

    // An e-transfer on its way reserves a $20 the same way.
    await markWithFailedCredit();
    rowsOf("seat_holds").push({ id: HOLD, cohort_id: "card2", email: "parent@example.com", seat_key: "p:pA", kind: "etransfer", status: "held", expires_at: inMinutes(48 * 60).toISOString(), paid_at: null, credit_booking_id: BOOKING, invite_id: "i-other" });
    const byTransfer = await quiet(() => adminRecordInviteCredit("et", "i-ana"));
    check("an e-transfer on its way holds the $20 the same way: the line stays", byTransfer.heldByPayment === true && (await listOpenPaymentFlags("et")).length === 1, byTransfer);

    // The booking cannot be read at all: nothing is cleared on a guess.
    await markWithFailedCredit();
    openCheckout(20);
    const { setReadFailure } = await import("./stub-seat-db");
    setReadFailure((table) => (table === "assessment_bookings" ? { code: "57014", message: "timeout" } : null));
    const unread = await quiet(() => adminRecordInviteCredit("et", "i-ana"));
    setReadFailure(null);
    check("a $20 that cannot be read keeps its line too", unread.recorded === false && unread.nothingLeft === undefined && (await listOpenPaymentFlags("et")).length === 1, unread);

    // What the coach reads.
    check("the line says what is true and what to do", CREDIT_HELD_BY_PAYMENT_LINE === `Another payment that is still open is holding this $20, so nothing was recorded. This line stays until the $20 is used. Choose ${RECORD_CREDIT_BUTTON} again once that payment finishes or its hold runs out.`);
    check("…with no dash, no exclamation mark and no claim that it was used", noDash(CREDIT_HELD_BY_PAYMENT_LINE) && !/!/.test(CREDIT_HELD_BY_PAYMENT_LINE) && !CREDIT_HELD_BY_PAYMENT_LINE.includes("already used") && CREDIT_NOTHING_LEFT_LINE.includes("already used"));
    const row = { ...(rowsOf("cohort_invites")[0] as unknown as AdminInviteRow), amountDueCents: null };
    const drawn = renderToStaticMarkup(createElement(InviteItem, { cohortId: "et", invite: row, onChanged: () => {}, initialCredit: "held" }));
    check("the invite's row shows it in the page's yellow, with the button still there", words(drawn).includes(CREDIT_HELD_BY_PAYMENT_LINE) && drawn.includes("border-yellow-400/30 bg-yellow-400/10") && drawn.includes(`>${RECORD_CREDIT_BUTTON}<`));
    check("the API hands the page the answer, and the line under \"Needs a look\" reads it", read("src/app/api/admin/cohorts/[id]/route.ts").includes("heldByPayment: result.heldByPayment === true") && /data\?\.heldByPayment === true\) \{\s*setNote\(CREDIT_HELD_BY_PAYMENT_LINE\);/.test(read("src/components/admin/PaymentFlags.tsx")));
  }

  console.log("\nWiring");
  {
    const pkg = read("package.json");
    check("npm test runs this file", pkg.includes("npx tsx src/scripts/test-last-payment-leftovers.ts"));
  }

  if (failed > 0) {
    console.log(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll last payment leftovers checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
