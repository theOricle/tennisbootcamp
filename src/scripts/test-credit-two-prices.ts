// Run: npx tsx src/scripts/test-credit-two-prices.ts   (also part of `npm test`)
//
// Backlog #110, fix round 110c. "Record the $20" tells the coach a family had
// the $20 off two prices only when the other spot is still paid by its own
// player's row, and when it does, the cohort page shows it as something to
// act on. The real functions run against the in-memory stand-in for the
// database (stub-seat-db.ts): nothing leaves this process, sample people only.

import "./stub-server-only";
import { rowsOf, setFlagsMigrated, setMigrated, setTables, setWriteFailure } from "./stub-seat-db";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { adminMarkInvitePaid, adminRecordInviteCredit } from "../lib/cohortActions";
import { InviteItem, type InviteRow as AdminInviteRow } from "../app/admin/cohorts/[id]/AdminCohortDetailClient";
import { listOpenPaymentFlags } from "../lib/paymentFlagsDb";
import { CREDIT_NOTHING_LEFT_LINE, RECORD_CREDIT_BUTTON, creditUsedTwiceLine } from "../lib/paymentFlags";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) failed++;
}

const words = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const inMinutes = (n: number) => new Date(Date.now() + n * 60 * 1000);
const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8").replace(/\r\n/g, "\n");

const loud = { log: console.log, warn: console.warn, error: console.error };
async function quiet<T>(run: () => Promise<T>): Promise<T> {
  console.log = console.warn = console.error = () => {};
  try {
    return await run();
  } finally {
    Object.assign(console, loud);
  }
}

const TIMEOUT = { code: "57014", message: "canceling statement due to statement timeout" };
const BOOKING = "88888888-8888-4888-8888-888888888888";
const PARENT = "parent@example.com";
const TAIL = "The $20 is recorded as used on the other one, so nothing was recorded here. Settle the extra $20 with the family.";

function cohortRow(id: string, over: Record<string, unknown> = {}) {
  return {
    id, program_id: "bootcamps", label: "Winter A", level_min: null, level_max: null, location_label: null,
    start_date: "2027-01-10", weeks: 6, sessions: [{ day: "Sun", start: "16:00", end: "17:00" }],
    price_cents: 21000, currency: "CAD", capacity_min: 3, capacity_max: 6, visibility: "public", status: "inviting",
    invite_hold_hours: 48, makeup_max_weeks: 2, credit_followup: false, payment_mode: "card",
    created_at: "2026-11-01T00:00:00.000Z", ...over,
  };
}

/** Ana's spot in Winter A is marked paid with the $20 off, and the write that records the $20 fails: its line is on the page. */
async function markWithFailedCredit() {
  setMigrated(true);
  setFlagsMigrated(true);
  setTables({
    cohorts: [cohortRow("et", { payment_mode: "etransfer" }), cohortRow("b", { label: "Winter B" })],
    cohort_invites: [{ id: "i-ana", cohort_id: "et", email: PARENT, status: "invited", token: "t-ana", expires_at: inMinutes(600).toISOString(), invited_at: "2026-11-20T10:00:00.000Z", payment_method: "etransfer", payment_note: null, paid_at: null, participant_id: "pA", user_id: "u1", player_name: null }],
    participants: [
      { id: "pA", account_id: "u1", full_name: "Ana Reyes", relationship: "child" },
      { id: "pM", account_id: "u1", full_name: "Mia Reyes", relationship: "child" },
      { id: "pL", account_id: "u1", full_name: "Leo Reyes", relationship: "child" },
    ],
    enrollments: [{ id: "e-ana", cohort_id: "et", contact_email: PARENT, participant_name: "Ana Reyes", status: "pending" }],
    assessment_bookings: [{ id: BOOKING, user_id: "u1", participant_id: null, email: PARENT, name: "Parent", status: "completed", paid: true, credit_status: "unused", created_at: "2026-11-10T00:00:00.000Z" }],
    cohort_sessions: [], seat_holds: [], payment_flags: [],
  });
  setWriteFailure((table, op) => (table === "assessment_bookings" && op === "update" ? TIMEOUT : null));
  await quiet(() => adminMarkInvitePaid("et", "i-ana", null));
  setWriteFailure(null);
}

/** Mia's own card payment took the same $20 off its price and landed: its hold is a paid spot that names the booking. */
function miaPaidWithTheCredit(over: Record<string, unknown> = {}) {
  rowsOf("seat_holds").push({ id: "h-mia", cohort_id: "b", email: PARENT, seat_key: "p:pM", kind: "card", status: "paid", expires_at: inMinutes(-5).toISOString(), paid_at: new Date().toISOString(), credit_booking_id: BOOKING, invite_id: null, ...over });
  rowsOf("assessment_bookings")[0].credit_status = "applied";
}
const signup = (id: string, cohort: string, name: string, status: string) =>
  rowsOf("enrollments").push({ id, cohort_id: cohort, contact_email: PARENT, participant_name: name, status });
const press = () => quiet(() => adminRecordInviteCredit("et", "i-ana"));
const isToday = (r: Awaited<ReturnType<typeof press>>) => r.ok && r.nothingLeft === true && r.usedOn === undefined;

async function main() {
  console.log("1. Only the other spot's own paid row counts");
  {
    // (a) Same cohort: Mia's card payment used the $20 and was refunded in
    // full. Ana's own paid row sits in that cohort under the same email.
    await markWithFailedCredit();
    miaPaidWithTheCredit({ cohort_id: "et" });
    signup("e-mia", "et", "Mia Reyes", "refunded");
    const ownRowPaid = rowsOf("enrollments").some((r) => r.id === "e-ana" && r.status === "paid");
    const sameCohort = await press();
    check("same cohort: this spot's own paid row is there", ownRowPaid);
    check("…and a sibling's refunded payment is not a second price: today's line (it read as two prices)", isToday(sameCohort), sameCohort);
    check("…the line clears, since nothing is left to record", sameCohort.recorded === true && (await listOpenPaymentFlags("et")).length === 0);

    // (b) Another cohort: Mia's row was refunded; her brother Leo paid there
    // on a payment of his own, with no $20 off.
    await markWithFailedCredit();
    miaPaidWithTheCredit();
    signup("e-mia", "b", "Mia Reyes", "refunded");
    signup("e-leo", "b", "Leo Reyes", "paid");
    const otherCohort = await press();
    check("another cohort: the refunded sibling's row plus a second sibling's own paid row is not a second price", isToday(otherCohort), otherCohort);

    // The same, with the refunded spot typed by name.
    await markWithFailedCredit();
    miaPaidWithTheCredit({ seat_key: "n:mia reyes" });
    signup("e-mia", "b", "Mia Reyes", "refunded");
    signup("e-leo", "b", "Leo Reyes", "paid");
    const typedRefund = await press();
    check("…nor when the refunded spot was typed by name", isToday(typedRefund), typedRefund);

    // Another family's paid row for a player of the same name never counts.
    await markWithFailedCredit();
    miaPaidWithTheCredit();
    signup("e-mia", "b", "Mia Reyes", "refunded");
    rowsOf("enrollments").push({ id: "e-x", cohort_id: "b", contact_email: "other@example.com", participant_name: "Mia Reyes", status: "paid" });
    const otherFamily = await press();
    check("…nor for another family's paid player of the same name", isToday(otherFamily), otherFamily);
  }

  console.log("\n2. Every case that is two prices still says so");
  {
    await markWithFailedCredit();
    miaPaidWithTheCredit();
    signup("e-mia", "b", "Mia Reyes", "paid");
    signup("e-leo", "b", "Leo Reyes", "paid");
    const sibling = await press();
    check("a sibling still paid in another cohort, beside a second sibling's row", sibling.usedOn?.cohort === "Winter B" && sibling.usedOn.player === "Mia Reyes" && !sibling.usedOn.sameCohort, sibling);
    check("…in the same words", sibling.usedOn !== undefined && creditUsedTwiceLine(sibling.usedOn) === `This family had the $20 off two prices: this spot and the one for Mia Reyes in Winter B. ${TAIL}`);

    await markWithFailedCredit();
    miaPaidWithTheCredit({ seat_key: "p:pA" });
    signup("e-ana-b", "b", "Ana Reyes", "paid");
    const samePlayer = await press();
    check("the same player's spot in another cohort", samePlayer.usedOn?.cohort === "Winter B" && samePlayer.usedOn.player === "Ana Reyes", samePlayer);

    await markWithFailedCredit();
    miaPaidWithTheCredit({ cohort_id: "et" });
    signup("e-mia", "et", "Mia Reyes", "paid");
    const sameCohort = await press();
    check("a sibling still paid in this cohort, by id", sameCohort.usedOn?.sameCohort === true && sameCohort.usedOn.player === "Mia Reyes", sameCohort);

    await markWithFailedCredit();
    miaPaidWithTheCredit({ cohort_id: "et", seat_key: "n:mia reyes", kind: "etransfer", invite_id: "i-mia" });
    signup("e-mia", "et", "  mia   REYES ", "paid");
    const typed = await press();
    check("…and typed by name, matched the way spots match names", typed.usedOn?.sameCohort === true && typed.usedOn.player === "mia   REYES", typed);

    await markWithFailedCredit();
    miaPaidWithTheCredit({ invite_id: "i-mia" });
    rowsOf("cohort_invites").push({ id: "i-mia", cohort_id: "b", email: PARENT, status: "paid", token: "t-mia", expires_at: inMinutes(600).toISOString(), invited_at: "2026-11-20T10:00:00.000Z", payment_method: "etransfer", payment_note: null, paid_at: new Date().toISOString(), participant_id: "pM", user_id: "u1", player_name: null });
    const byInvite = await press();
    check("a spot whose own invite still reads paid, with no sign-up row", byInvite.usedOn?.cohort === "Winter B" && byInvite.usedOn.player === "Mia Reyes", byInvite);
  }

  console.log("\n3. The two-prices answer looks like something to act on");
  {
    const row = { id: "i-ana", cohort_id: "et", email: PARENT, user_id: null, participant_id: null, player_name: "Ana Reyes", token: "t-ana", status: "paid", invited_at: "2026-11-29T10:00:00.000Z", expires_at: inMinutes(600).toISOString(), payment_method: "etransfer", payment_note: null, paid_at: "2026-12-01T10:00:00.000Z", amountDueCents: null } as unknown as AdminInviteRow;
    const LINE = creditUsedTwiceLine({ cohort: "Winter B", player: "Mia Reyes" });
    const twice = renderToStaticMarkup(createElement(InviteItem, { cohortId: "et", invite: row, onChanged: () => {}, initialCredit: "nothing-left", initialCreditUse: { cohort: "Winter B", player: "Mia Reyes" } }));
    const box = /<div class="([^"]*)" role="alert"[^>]*><p class="([^"]*)">([^<]*)<\/p><\/div>/.exec(twice);
    check("the cohort page shows it in the page's yellow box, as an alert (it was quiet grey)", box !== null && box[1].includes("border-yellow-400/30 bg-yellow-400/10") && box[2] === "text-sm text-yellow-200", twice.slice(0, 400));
    check("…the same words, unchanged", box !== null && words(box[3]) === LINE && words(twice).includes(LINE), box?.[3]);
    check("…with no button, since nothing is left to record", !twice.includes(`>${RECORD_CREDIT_BUTTON}<`));
    check("…and never in the quiet style", !/text-xs text-white\/60">This family had/.test(twice));
    const held = renderToStaticMarkup(createElement(InviteItem, { cohortId: "et", invite: row, onChanged: () => {}, initialCredit: "held" }));
    const heldBox = /<div class="([^"]*)" role="alert"/.exec(held);
    check("…the same box as the \"Record the $20\" line", box !== null && heldBox !== null && heldBox[1] === box[1] && held.includes(`>${RECORD_CREDIT_BUTTON}<`));

    const plain = renderToStaticMarkup(createElement(InviteItem, { cohortId: "et", invite: row, onChanged: () => {}, initialCredit: "nothing-left" }));
    check("today's \"nothing left\" line keeps its quiet style", plain.includes(`<p class="mt-0.5 text-xs text-white/60">${CREDIT_NOTHING_LEFT_LINE}</p>`) && !plain.includes("bg-yellow-400/10") && !plain.includes('role="alert"'), plain.slice(0, 400));
    check("no wording change", CREDIT_NOTHING_LEFT_LINE === "No unused $20 is left for this spot, so there was nothing to record. It was already used." && LINE === `This family had the $20 off two prices: this spot and the one for Mia Reyes in Winter B. ${TAIL}`);
  }

  console.log("\nWiring");
  check("npm test runs this file", read("package.json").includes("npx tsx src/scripts/test-credit-two-prices.ts"));

  setWriteFailure(null);
  if (failed > 0) {
    console.log(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll fix round 110c checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
