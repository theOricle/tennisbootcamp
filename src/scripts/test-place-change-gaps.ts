// Run from project root: npx tsx src/scripts/test-place-change-gaps.ts
//
// Pins backlog #130, the place change's last two gaps (from #125):
//   1. the server refuses a place where the page shows no "Change location":
//      on an assessment block whose day has passed in Toronto (timePlaceOpen,
//      with todayIso) and on a group that is cancelled or completed
//      (groupPlaceOpen). Same rule as the page, answered in a plain line the
//      page shows as it shows any refused save; nothing else is refused;
//   2. a family whose e-transfer arrived after its hold lapsed (expired, by
//      e-transfer: the desk's "awaiting receipt", transferIsWaiting) counts
//      as signed up in the line that says who to tell, once, and the line
//      shows when that is the group's only record. Whether the line shows
//      is the page's gate, anySpotTaken (src/lib/savePlace.ts), tested by
//      what it answers, record by record (backlog #131).
// The real functions and the real route handlers, on a database held in
// memory (./stub-seat-db) and a stand-in sign-in (./stub-admin-routes).
// Sample data only; nothing leaves this process. Exits non-zero on any
// failure.

import "./stub-server-only";
import { rowsOf, setTables } from "./stub-seat-db";
import { mail, setSignedIn } from "./stub-admin-routes";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { COHORT_TOTAL_CENTS, COHORT_WEEKS } from "../content/programs";
import { transferIsWaiting } from "../lib/adminDesk";
import { seatHeldOrPaid } from "../lib/cohortOpening";
import { todayIso } from "../lib/cohortVisibility";
import { CHANGE_LOCATION, TIME_PLACE_CLOSED, groupPlaceOpen, groupPlaceRefusal, timePlaceRefusal } from "../lib/placeChoices";
import {
  anySpotTaken,
  placeSavedLine,
  pressSave,
  savePlace,
  saveTimePlace,
  whoToTell,
  type InviteSeat,
  type PaymentSeat,
} from "../lib/savePlace";
import { CohortLocation } from "../components/admin/CohortLocation";
import { TimeLocation } from "../components/admin/TimeLocation";
import * as cohortRoute from "../app/api/admin/cohorts/[id]/route";
import * as blockRoute from "../app/api/assessment/admin/blocks/[id]/route";
import type { Cohort } from "../types/cohort";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) failed++;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8").replace(/\r\n/g, "\n");
/** Code with its comments blanked: block and JSX comments, and // to the end of a line. */
const withoutComments = (text: string) =>
  text.replace(/\{?\/\*[\s\S]*?\*\/\}?/g, (comment) => comment.replace(/[^\n]/g, "")).replace(/(^|\s)\/\/[^\n]*/g, "$1");
const render = (element: ReactElement) => renderToStaticMarkup(element);
const words = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
const noop = () => {};

// ── The sample data (fictional) ──
const PARK = "Downsview Park, North York";
const HALL = "Riverside Hall, Etobicoke";
const PLACES = [HALL, PARK];
const DAY = 86_400_000;
const TODAY = todayIso();
const dayFrom = (iso: string, days: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const YESTERDAY = dayFrom(TODAY, -1);
const TOMORROW = dayFrom(TODAY, 1);
const STATUSES = ["draft", "inviting", "confirmed", "running", "completed", "cancelled"] as const;

/** A Saturday at least three weeks out, so a sample group's first class is ahead. */
function saturdayAhead(): string {
  let at = Date.parse(`${TODAY}T12:00:00Z`) + 21 * DAY;
  while (new Date(at).getUTCDay() !== 6) at += DAY;
  return new Date(at).toISOString().slice(0, 10);
}

/** A group as the database stores it, at HALL. One that is over started weeks ago. */
const group = (id: string, status: string) => ({
  id,
  program_id: "bootcamps",
  label: `Sample ${id}`,
  level_min: 3,
  level_max: 3.5,
  location_label: HALL,
  start_date: status === "completed" || status === "cancelled" ? dayFrom(TODAY, -60) : saturdayAhead(),
  weeks: COHORT_WEEKS,
  sessions: [{ day: "Sat", start: "12:00", end: "13:00" }],
  price_cents: COHORT_TOTAL_CENTS,
  currency: "CAD",
  capacity_min: 3,
  capacity_max: 6,
  visibility: "public",
  status,
  invite_hold_hours: 48,
  makeup_max_weeks: 2,
  credit_followup: false,
  payment_mode: "etransfer",
  created_at: "2026-12-01T10:00:00.000Z",
});
/** An assessment block as the database stores it, at HALL. */
const time = (id: string, blockDate: string) => ({
  id,
  block_date: blockDate,
  start_time: "18:00:00",
  end_time: "19:00:00",
  slot_minutes: 20,
  location_label: HALL,
  notes: null,
  created_at: "2026-12-01T10:00:00.000Z",
});
/** An invitation to g1, as cohort_invites stores it. Its hold runs two more days unless `over` says otherwise. */
const invite = (id: string, email: string, status: string, over: Record<string, unknown> = {}) => ({
  id,
  cohort_id: "g1",
  email,
  token: `token-${id}`,
  status,
  invited_at: "2026-12-10T10:00:00.000Z",
  expires_at: new Date(Date.now() + 2 * DAY).toISOString(),
  paid_at: status === "paid" ? "2026-12-11T10:00:00.000Z" : null,
  payment_method: status === "paid" ? "etransfer" : null,
  payment_note: null,
  player_name: `Player ${id}`,
  participant_id: null,
  user_id: null,
  ...over,
});
const LAPSED = new Date(Date.now() - DAY).toISOString();

function seed(over: Record<string, Record<string, unknown>[]> = {}) {
  setTables({
    profiles: [{ id: "coach", role: "admin" }],
    cohorts: [],
    assessment_blocks: [],
    cohort_invites: [],
    cohort_sessions: [],
    enrollments: [],
    payment_flags: [],
    participants: [],
    seat_holds: [],
    assessment_bookings: [],
    ...over,
  });
}

// ── The routes, called as the pages call them ──
type Answer = { status: number; body: Record<string, unknown> };
const answer = async (res: Response): Promise<Answer> => ({ status: res.status, body: (await res.json()) as Record<string, unknown> });
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const request = (path: string, body?: unknown, method = "POST") =>
  new NextRequest(
    `http://localhost:3000${path}`,
    body === undefined ? undefined : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
  );
/** What a save sent, in order. */
const sent: unknown[] = [];
const groupSave = async (url: string, init: { body: string }) => {
  const body: unknown = JSON.parse(init.body);
  sent.push(body);
  return cohortRoute.POST(request(url, body), params(url.split("/").pop() ?? ""));
};
const timeSave = async (url: string, init: { method: string; body: string }) => {
  const body: unknown = JSON.parse(init.body);
  sent.push({ method: init.method, ...(body as Record<string, unknown>) });
  return blockRoute.PATCH(request(url, body, init.method), params(url.split("/").pop() ?? ""));
};
const groupRead = async (id: string) => (await answer(await cohortRoute.GET(request(`/api/admin/cohorts/${id}`), params(id)))).body;
const rowOf = (table: string, id: string) => rowsOf(table).find((row) => row.id === id);
const placeOf = (table: string, id: string) => rowOf(table, id)?.location_label;
const COACH = { id: "coach", email: "coach@example.com", aal: "aal2" as const };

/** A group as its page reads it. */
const cohort = (over: Partial<Cohort> = {}): Cohort => ({
  id: "g1",
  programId: "bootcamps",
  locationId: "",
  label: "Sample g1",
  startDate: saturdayAhead(),
  endDate: "",
  weeks: COHORT_WEEKS,
  sessions: [{ day: "Sat", start: "12:00", end: "13:00" }],
  capacityMin: 3,
  capacityMax: 6,
  priceCents: COHORT_TOTAL_CENTS,
  currency: "CAD",
  status: "open",
  levelMin: 3,
  levelMax: 3.5,
  visibility: "public",
  dbStatus: "inviting",
  ...over,
});
const OPEN_LINE = "The group's card, its sign-up page and signed-up families' dashboards now show the new location. Nobody is emailed about it, so tell";

/** What the assessments page draws for a block: its place, then "Change location" while it can change. */
const blockOnPage = (row: Record<string, unknown>) =>
  words(
    render(
      createElement(TimeLocation, {
        time: { id: String(row.id), block_date: String(row.block_date), location_label: (row.location_label as string | null) ?? null },
        today: todayIso(),
        places: PLACES,
        booked: 0,
        onSaved: noop,
      })
    )
  );
/** What a group's page draws in its header: its place, then "Change location" while it can change. */
const groupOnPage = (status: string) =>
  words(
    render(
      createElement(CohortLocation, {
        cohort: cohort({ id: `g-${status}`, locationId: HALL, dbStatus: status as Cohort["dbStatus"] }),
        places: PLACES,
        spotTaken: false,
        seats: { paidCount: 0, invites: [], payments: [] },
        onSaved: noop,
      })
    )
  );

async function main() {
  setSignedIn(COACH);
  process.env.RESEND_API_KEY = "stand-in"; // an email, if one were sent, would reach the stand-in mail service

  // ── 1. The server keeps the page's rule ───────────────────────────────────
  console.log('1. A place is refused where the page shows no "Change location": a past block, a cancelled or completed group');
  seed({ assessment_blocks: [time("b-past", YESTERDAY), time("b-today", TODAY), time("b-next", TOMORROW)] });
  sent.length = 0;
  mail.sent = 0;
  const pastBefore = { ...rowOf("assessment_blocks", "b-past") };
  const past = await saveTimePlace("b-past", PARK, timeSave);
  check(
    "a block whose day has passed: the page's own save is refused with the plain line, and nothing is written or emailed",
    same(past, { ok: false, error: TIME_PLACE_CLOSED }) && same(rowOf("assessment_blocks", "b-past"), pastBefore) && mail.sent === 0,
    { past, row: rowOf("assessment_blocks", "b-past") }
  );
  const pastCleared = await saveTimePlace("b-past", null, timeSave);
  check(
    "…and so is putting it back to none decided",
    same(pastCleared, { ok: false, error: TIME_PLACE_CLOSED }) && placeOf("assessment_blocks", "b-past") === HALL,
    { pastCleared, place: placeOf("assessment_blocks", "b-past") }
  );
  const pastRaw = await answer(
    await blockRoute.PATCH(request("/api/assessment/admin/blocks/b-past", { locationLabel: PARK }, "PATCH"), params("b-past"))
  );
  check("the route answers 400 with the line as its error, as it answers a field it refuses", pastRaw.status === 400 && same(pastRaw.body, { error: TIME_PLACE_CLOSED }), pastRaw);
  const todaySaved = await saveTimePlace("b-today", PARK, timeSave);
  const nextSaved = await saveTimePlace("b-next", null, timeSave);
  check(
    "a block on today's date or later still takes a new place, or none decided",
    same(todaySaved, { ok: true }) && same(nextSaved, { ok: true }) && placeOf("assessment_blocks", "b-today") === PARK && placeOf("assessment_blocks", "b-next") === null,
    { todaySaved, nextSaved }
  );
  const gone = await answer(await blockRoute.PATCH(request("/api/assessment/admin/blocks/b-gone", { locationLabel: PARK }, "PATCH"), params("b-gone")));
  check("a block that is not there is not found, as when a lone start time is weighed", gone.status === 404 && same(gone.body, { error: "Block not found." }), gone);
  seed({ assessment_blocks: [time("b-past", YESTERDAY)] });
  const note = await answer(await blockRoute.PATCH(request("/api/assessment/admin/blocks/b-past", { notes: "Rained out" }, "PATCH"), params("b-past")));
  check(
    "only the place is refused: the same past block's note is saved as before",
    note.status === 200 && rowOf("assessment_blocks", "b-past")?.notes === "Rained out" && placeOf("assessment_blocks", "b-past") === HALL,
    note
  );

  seed({ assessment_blocks: [time("b-past", YESTERDAY), time("b-today", TODAY), time("b-next", TOMORROW)] });
  const blocksAgree: { day: unknown; button: boolean; taken: boolean }[] = [];
  for (const row of rowsOf("assessment_blocks").map((r) => ({ ...r }))) {
    const button = blockOnPage(row).endsWith(CHANGE_LOCATION);
    const taken = (await saveTimePlace(String(row.id), PARK, timeSave)).ok;
    blocksAgree.push({ day: row.block_date, button, taken });
  }
  check(
    'the server takes a block\'s place exactly where the page draws "Change location": today and tomorrow, not yesterday (timePlaceOpen, todayIso)',
    blocksAgree.every((b) => b.button === b.taken) && same(blocksAgree.map((b) => b.button), [false, true, true]),
    blocksAgree
  );

  seed({ cohorts: STATUSES.map((status) => group(`g-${status}`, status)) });
  sent.length = 0;
  mail.sent = 0;
  const doneBefore = { ...rowOf("cohorts", "g-completed") };
  const done = await savePlace("g-completed", PARK, groupSave);
  check(
    "a completed group: the page's own save is refused with the plain line, and nothing is written or emailed",
    same(done, { ok: false, error: "This group is completed, so its location can no longer be changed. Refresh the page." }) &&
      same(rowOf("cohorts", "g-completed"), doneBefore) &&
      mail.sent === 0,
    { done, row: rowOf("cohorts", "g-completed") }
  );
  const cancelled = await savePlace("g-cancelled", null, groupSave);
  const cancelledRaw = await answer(
    await cohortRoute.POST(request("/api/admin/cohorts/g-cancelled", { action: "update", locationLabel: PARK }), params("g-cancelled"))
  );
  check(
    "a cancelled group the same, in its own word, answered 400 as a refused field is",
    same(cancelled, { ok: false, error: "This group is cancelled, so its location can no longer be changed. Refresh the page." }) &&
      cancelledRaw.status === 400 &&
      same(cancelledRaw.body, { error: cancelled.ok ? null : cancelled.error }) &&
      placeOf("cohorts", "g-cancelled") === HALL,
    { cancelled, cancelledRaw }
  );
  seed({ cohorts: STATUSES.map((status) => group(`g-${status}`, status)) });
  const groupsAgree: { status: string; button: boolean; taken: boolean }[] = [];
  for (const status of STATUSES) {
    const button = groupOnPage(status).endsWith(CHANGE_LOCATION);
    const taken = (await savePlace(`g-${status}`, PARK, groupSave)).ok && placeOf("cohorts", `g-${status}`) === PARK;
    groupsAgree.push({ status, button, taken });
  }
  check(
    'the server takes a group\'s place exactly where its page draws "Change location": draft to running, never cancelled or completed (groupPlaceOpen)',
    groupsAgree.every((g) => g.button === g.taken) && same(groupsAgree.map((g) => g.taken), [true, true, true, true, false, false]),
    groupsAgree
  );
  seed({ cohorts: [group("g-completed", "completed")] });
  const mode = await answer(await cohortRoute.POST(request("/api/admin/cohorts/g-completed", { action: "update", paymentMode: "card" }), params("g-completed")));
  check(
    "only the place is refused: the page's other edit, the payment mode, saves on a completed group as before",
    mode.status === 200 && rowOf("cohorts", "g-completed")?.payment_mode === "card" && placeOf("cohorts", "g-completed") === HALL,
    mode
  );

  seed({ assessment_blocks: [time("b-past", YESTERDAY)] });
  const pressed = await pressSave({ choice: PARK, typed: "" }, HALL, { send: (label) => saveTimePlace("b-past", label, timeSave), afterSave: () => "line" });
  const shared = read("src/components/admin/PlaceChange.tsx");
  check(
    "the page shows the refusal as it shows any refused save: Save hands back the line, and it goes in the field's alert",
    same(pressed, { step: "failed", error: TIME_PLACE_CLOSED }) &&
      /if \(done\.step === "failed"\) \{\s*setSaveError\(done\.error\);/.test(shared) &&
      /\{saveError && \(\s*<p role="alert"[^>]*>\s*\{saveError\}/.test(shared),
    pressed
  );
  check(
    "the words: what is wrong and the way out, null while the place can change",
    TIME_PLACE_CLOSED === "This block's day has passed, so its location can no longer be changed. Refresh the page." &&
      timePlaceRefusal(YESTERDAY, TODAY) === TIME_PLACE_CLOSED &&
      timePlaceRefusal(TODAY, TODAY) === null &&
      STATUSES.every((status) => (groupPlaceRefusal(status) === null) === groupPlaceOpen(status)),
    STATUSES.map(groupPlaceRefusal)
  );
  const blockSrc = read("src/app/api/assessment/admin/blocks/[id]/route.ts");
  const groupSrc = read("src/app/api/admin/cohorts/[id]/route.ts");
  check(
    "each route weighs the place by the page's rule, on the row as stored: the block's day against todayIso, the group's status",
    /const day = await getBlockDate\(id\);[\s\S]*?timePlaceRefusal\(day, todayIso\(\)\)/.test(blockSrc) &&
      /const stored = await getCohortById\(id\);[\s\S]*?groupPlaceRefusal\(stored\.dbStatus\)/.test(groupSrc)
  );

  // ── 2. A family whose e-transfer arrived late ─────────────────────────────
  console.log("2. An e-transfer sent after its hold lapsed counts as signed up in the line that says who to tell, once");
  seed({
    cohorts: [group("g1", "inviting")],
    cohort_invites: [invite("amy-1", "amy@example.com", "expired", { payment_method: "etransfer", expires_at: LAPSED })],
  });
  const page = await groupRead("g1");
  const seats = { paidCount: page.paidCount as number, invites: page.invites as InviteSeat[], payments: (page.payments ?? []) as { contactEmail: string | null; status: string }[] };
  const who = whoToTell(seats);
  check(
    "read by the group's page, the row the desk shows as awaiting receipt is a family signed up",
    same(who, { signedUp: true, invited: 0 }) && seats.invites.length === 1 && seats.invites.every(transferIsWaiting),
    { who, invites: seats.invites.map((i) => [i.email, i.status, i.payment_method]) }
  );
  const statuses = seats.invites.map((i) => i.status ?? "");
  check(
    "when it is the group's only record, the line shows: no seat paid or held reads it (seatHeldOrPaid), but the page's gate does (anySpotTaken, on the seats the page read), and the line says to tell them",
    seats.paidCount === 0 &&
      !seatHeldOrPaid({ inviteStatuses: statuses, enrollmentStatuses: [], sheetPaidRows: null }) &&
      anySpotTaken(seats) &&
      placeSavedLine(cohort(), PARK, who) === `${OPEN_LINE} them yourself.`,
    { paidCount: seats.paidCount, statuses, taken: anySpotTaken(seats) }
  );
  // The gate, record by record, by what it answers.
  const gate = (over: { paidCount?: number; invites?: InviteSeat[]; payments?: PaymentSeat[] }) =>
    anySpotTaken({ paidCount: over.paidCount ?? 0, invites: over.invites ?? [], payments: over.payments ?? [] });
  const asInvite = (status: string, payment_method: string | null, expires_at?: string): InviteSeat => ({ email: "a@example.com", status, payment_method, expires_at });
  const asPayment = (status: string): PaymentSeat => ({ contactEmail: "a@example.com", status });
  const NO_SPOT = {
    invites: [asInvite("expired", null, LAPSED), asInvite("expired", "card", LAPSED), asInvite("declined", "etransfer")],
    payments: ["test_paid", "refunded", "disputed", "pending"].map(asPayment),
  };
  const byRecord: [string, boolean][] = [
    ["nothing on record", gate({})],
    ["a seat paid, as the page counts it (paidCount)", gate({ paidCount: 1 })],
    ["an invitation held", gate({ invites: [asInvite("invited", null)] })],
    ["an invitation not yet marked expired, its hold lapsed (held, as Back to draft reads it)", gate({ invites: [asInvite("invited", null, LAPSED)] })],
    ["an invitation paid", gate({ invites: [asInvite("paid", "etransfer")] })],
    ["an e-transfer awaiting receipt, its hold running", gate({ invites: [asInvite("invited", "etransfer")] })],
    ["an e-transfer awaiting receipt, its hold lapsed", gate({ invites: [asInvite("expired", "etransfer", LAPSED)] })],
    ["a card payment paid", gate({ payments: [asPayment("paid")] })],
    ["an invitation that lapsed", gate({ invites: [NO_SPOT.invites[0]] })],
    ["a card checkout's invitation that lapsed", gate({ invites: [NO_SPOT.invites[1]] })],
    ["an invitation declined", gate({ invites: [NO_SPOT.invites[2]] })],
    ["a test payment", gate({ payments: [asPayment("test_paid")] })],
    ["a refund", gate({ payments: [asPayment("refunded")] })],
    ["a dispute", gate({ payments: [asPayment("disputed")] })],
    ["a checkout never paid", gate({ payments: [asPayment("pending")] })],
  ];
  check(
    "the gate takes a spot for a seat paid, an invitation held or paid, an e-transfer awaiting receipt (hold running or lapsed) and a card payment paid, and for nothing else",
    same(byRecord.map(([, taken]) => taken), [false, true, true, true, true, true, true, true, false, false, false, false, false, false, false]),
    byRecord
  );
  check(
    "…all the records that take none take none together, and any one that takes a spot takes it beside them",
    !gate(NO_SPOT) &&
      gate({ ...NO_SPOT, paidCount: 1 }) &&
      gate({ ...NO_SPOT, invites: [...NO_SPOT.invites, asInvite("expired", "etransfer", LAPSED)] }) &&
      gate({ ...NO_SPOT, payments: [...NO_SPOT.payments, asPayment("paid")] }),
    [gate(NO_SPOT), gate({ ...NO_SPOT, paidCount: 1 })]
  );
  // The page hands the gate its seats; read with its comments blanked, so a
  // call that is only in a comment is no call.
  const pageCode = withoutComments(read("src/app/admin/cohorts/[id]/AdminCohortDetailClient.tsx"));
  check(
    "the group's page takes its gate from anySpotTaken, on the seats it hands the header",
    pageCode.includes("const spotTaken = anySpotTaken({ paidCount, invites, payments: detail.payments ?? [] });") &&
      /<CohortLocation[\s\S]*?\sspotTaken=\{spotTaken\}\s+seats=\{\{ paidCount, invites, payments: detail\.payments \?\? \[\] \}\}/.test(pageCode)
  );
  const beside = whoToTell({
    paidCount: 0,
    invites: [
      { email: "amy@example.com", status: "expired", payment_method: "etransfer", expires_at: LAPSED },
      { email: "ben@example.com", status: "invited", payment_method: null },
    ],
  });
  check(
    "beside a family holding an invitation, the line names both",
    same(beside, { signedUp: true, invited: 1 }) && placeSavedLine(cohort(), PARK, beside) === `${OPEN_LINE} them and the family holding an invitation yourself.`,
    [beside, placeSavedLine(cohort(), PARK, beside)]
  );
  const onceEach = whoToTell({
    paidCount: 0,
    invites: [
      { email: "amy@example.com", status: "expired", payment_method: "etransfer", expires_at: LAPSED },
      { email: "Amy@Example.com ", status: "invited", payment_method: null }, // her second player, still invited
    ],
  });
  check(
    "once each: her second player's invitation does not count her again as a family holding one",
    same(onceEach, { signedUp: true, invited: 0 }) && placeSavedLine(cohort(), PARK, onceEach) === `${OPEN_LINE} them yourself.`,
    [onceEach, placeSavedLine(cohort(), PARK, onceEach)]
  );
  const rows: InviteSeat[] = [
    { email: "a@example.com", status: "paid", payment_method: "etransfer" },
    { email: "b@example.com", status: "invited", payment_method: "etransfer" }, // hold running
    { email: "c@example.com", status: "invited", payment_method: "etransfer", expires_at: LAPSED }, // hold lapsed, row not yet marked expired
    { email: "d@example.com", status: "expired", payment_method: "etransfer", expires_at: LAPSED },
    { email: "e@example.com", status: "expired", payment_method: null, expires_at: LAPSED },
    { email: "f@example.com", status: "expired", payment_method: "card", expires_at: LAPSED },
    { email: "g@example.com", status: "declined", payment_method: "etransfer" },
    { email: "h@example.com", status: "invited", payment_method: null },
  ];
  const oneRule = rows.map((row) => ({
    email: row.email,
    desk: row.status === "paid" || transferIsWaiting(row),
    line: whoToTell({ paidCount: 0, invites: [row] }).signedUp,
  }));
  check(
    "one rule with the desk: a row is signed up in the line exactly when it is paid or the desk has it awaiting receipt, hold lapsed or not",
    oneRule.every((r) => r.desk === r.line) && same(oneRule.map((r) => r.line), [true, true, true, true, false, false, false, false]),
    oneRule
  );
  const nobody = whoToTell({
    paidCount: 0,
    invites: [
      { email: "e@example.com", status: "expired", payment_method: null, expires_at: LAPSED },
      { email: "f@example.com", status: "expired", payment_method: "card", expires_at: LAPSED },
      { email: "g@example.com", status: "declined", payment_method: "etransfer" },
    ],
  });
  check("an invitation that lapsed or was declined with no e-transfer waiting is still nobody to tell", same(nobody, { signedUp: false, invited: 0 }), nobody);

  console.log(failed === 0 ? "\nAll place change gap checks passed." : `\n${failed} check(s) failed.`);
  process.exit(failed === 0 ? 0 : 1);
}

void main();
