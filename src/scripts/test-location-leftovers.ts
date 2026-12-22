// Run from project root: npx tsx src/scripts/test-location-leftovers.ts
//
// Pins backlog #125, the last details of the admin place list (#72):
//   1. the list's behaviour: Save on a place left as it was sends nothing, so
//      "newtonbrook, court 3" stays as typed and no line says who to tell; a
//      place typed on a new group or a new time is in both forms' lists once
//      the page reads again;
//   2. who is told: once a group's place is saved, the line names the
//      families holding an invitation as well as the signed-up ones, each
//      family once, never a lapsed or declined invitation;
//   3. a typo does not stay on the list: it offers a typed place only from a
//      group or an assessment time whose place can still change, and each
//      time's place changes the way a group's does;
//   4. the refusal says "location", the word the screens use, and the voice
//      brief's "Last updated" line names #72.
// (The dropdown exemption, narrowed to the Location field, is pinned in
// test-small-finish.ts.)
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
import { locations } from "../content/locations";
import { COHORT_TOTAL_CENTS, COHORT_WEEKS } from "../content/programs";
import { ADMIN_LIMITS, assessmentBlockRefusal, cohortCreateRefusal, cohortUpdateRefusal } from "../lib/adminInput";
import { loadCohortList } from "../lib/adminLoad";
import { todayIso } from "../lib/cohortVisibility";
import {
  ADD_PLACE,
  CHANGE_LOCATION,
  CLUB_PLACES,
  GROUP_NOT_DECIDED,
  NO_PLACE,
  PLACE_MISSING,
  PLACE_TOO_LONG,
  SLOT_NOT_DECIDED,
  draftOfPlace,
  groupPlaceOpen,
  keyOfPlace,
  placeSaveStep,
  readPlace,
  timePlaceOpen,
} from "../lib/placeChoices";
import { listPlaces } from "../lib/placesDb";
import {
  familiesBooked,
  placeSavedLine,
  pressSave,
  savePlace,
  saveTimePlace,
  timePlaceSavedLine,
  whoToTell,
  type InviteSeat,
} from "../lib/savePlace";
import { CohortLocation } from "../components/admin/CohortLocation";
import { LocationField } from "../components/admin/LocationField";
import { TimeLocation } from "../components/admin/TimeLocation";
import { EMPTY_LISTS, loadAssessmentLists } from "../app/admin/assessments/AdminAssessmentsClient";
import * as cohortsRoute from "../app/api/admin/cohorts/route";
import * as cohortRoute from "../app/api/admin/cohorts/[id]/route";
import * as blocksRoute from "../app/api/assessment/admin/blocks/route";
import * as blockRoute from "../app/api/assessment/admin/blocks/[id]/route";
import * as bookingsRoute from "../app/api/assessment/admin/bookings/route";
import type { Cohort } from "../types/cohort";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) failed++;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8").replace(/\r\n/g, "\n");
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
const CLUB = locations[0].name;
const PARK = "Downsview Park, North York";
const HALL = "Riverside Hall, Etobicoke";
const DAY = 86_400_000;
const TODAY = todayIso();
const dayFrom = (iso: string, days: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const YESTERDAY = dayFrom(TODAY, -1);

/** A Saturday at least three weeks out, so a sample group's first class is ahead. */
function saturdayAhead(): string {
  let at = Date.parse(`${TODAY}T12:00:00Z`) + 21 * DAY;
  while (new Date(at).getUTCDay() !== 6) at += DAY;
  return new Date(at).toISOString().slice(0, 10);
}

/** A group as the database stores it. */
const group = (id: string, place: string | null, madeAt: string, over: Record<string, unknown> = {}) => ({
  id,
  program_id: "bootcamps",
  label: `Sample ${id}`,
  level_min: 3,
  level_max: 3.5,
  location_label: place,
  start_date: saturdayAhead(),
  weeks: COHORT_WEEKS,
  sessions: [{ day: "Sat", start: "12:00", end: "13:00" }],
  price_cents: COHORT_TOTAL_CENTS,
  currency: "CAD",
  capacity_min: 3,
  capacity_max: 6,
  visibility: "public",
  status: "inviting",
  invite_hold_hours: 48,
  makeup_max_weeks: 2,
  credit_followup: false,
  payment_mode: "etransfer",
  created_at: madeAt,
  ...over,
});
/** An assessment time as the database stores it. */
const time = (id: string, place: string | null, madeAt: string, blockDate = saturdayAhead()) => ({
  id,
  block_date: blockDate,
  start_time: "18:00:00",
  end_time: "19:00:00",
  slot_minutes: 20,
  location_label: place,
  notes: null,
  created_at: madeAt,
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
/** A booking in an assessment time. */
const booking = (id: string, blockId: string, email: string, status: string) => ({
  id,
  block_id: blockId,
  slot_start: "18:00:00",
  name: `Player ${id}`,
  email,
  phone: null,
  user_id: null,
  self_level: null,
  availability: null,
  status,
  stripe_session_id: null,
  paid: status === "booked",
  level_result: null,
  coach_notes: null,
  credit_status: "none",
  request_note: null,
  participant_id: null,
  created_at: "2026-12-12T10:00:00.000Z",
  expires_at: null,
});

function seed(over: Record<string, Record<string, unknown>[]> = {}) {
  setTables({
    profiles: [{ id: "coach", role: "admin" }],
    cohorts: [group("g1", null, "2026-12-05T10:00:00.000Z"), group("g2", "newtonbrook, court 3", "2026-12-04T10:00:00.000Z")],
    assessment_blocks: [time("b1", HALL, "2026-11-01T10:00:00.000Z")],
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
/** A page's GET, answered by the real route: the two admin pages' reads. */
const routed = async (url: string): Promise<Response> => {
  const path = url.split("?")[0];
  if (path === "/api/admin/cohorts") return cohortsRoute.GET();
  if (path === "/api/assessment/admin/blocks") return blocksRoute.GET();
  if (path === "/api/assessment/admin/bookings") return bookingsRoute.GET(request(url));
  return Response.json(path === "/api/assessment/admin/requests" ? { requests: [] } : { blocks: [] });
};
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
const placeOf = (table: string, id: string) => rowsOf(table).find((row) => row.id === id)?.location_label;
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

async function main() {
  setSignedIn(COACH);
  process.env.RESEND_API_KEY = "stand-in"; // an email, if one were sent, would reach the stand-in mail service

  // ── 1. The list's behaviour ───────────────────────────────────────────────
  console.log("1. Save on a place left as it was sends nothing; a typed place reaches both forms' lists");
  seed({ cohort_invites: [invite("paid-1", "dana@example.com", "paid", { cohort_id: "g2" })] });
  const listed = await listPlaces();
  const opened = draftOfPlace(listed, "newtonbrook, court 3");
  check(
    'opened on "newtonbrook, court 3", the field shows its club: sent, Save would store the club\'s name',
    opened.choice === CLUB && same(readPlace(opened), { ok: true, label: CLUB }),
    { opened, listed }
  );
  sent.length = 0;
  mail.sent = 0;
  const g2 = cohort({ id: "g2", locationId: "newtonbrook, court 3" });
  const untouched = await pressSave(opened, "newtonbrook, court 3", {
    send: (label) => savePlace("g2", label, groupSave),
    afterSave: (label) => placeSavedLine(g2, label, whoToTell({ paidCount: 1, invites: [] })),
  });
  check(
    "…saved untouched, nothing is sent, the note stays as typed, and no line says who to tell",
    same(untouched, { step: "keep" }) && sent.length === 0 && placeOf("cohorts", "g2") === "newtonbrook, court 3" && mail.sent === 0,
    { untouched, sent, place: placeOf("cohorts", "g2") }
  );
  check(
    "…as when the field is put back on the same place, or on none with none stored",
    same(placeSaveStep({ choice: CLUB, typed: "" }, "newtonbrook, court 3"), { step: "keep" }) &&
      same(placeSaveStep({ choice: ADD_PLACE, typed: "  newtonbrook, court 3 " }, "newtonbrook, court 3"), { step: "keep" }) &&
      same(placeSaveStep(NO_PLACE, null), { step: "keep" })
  );
  const moved = await pressSave({ choice: PARK, typed: "" }, "newtonbrook, court 3", {
    send: (label) => savePlace("g2", label, groupSave),
    afterSave: (label) => placeSavedLine(g2, label, whoToTell({ paidCount: 1, invites: [] })),
  });
  check(
    "another place is sent alone, stored, and leaves the line that says who to tell",
    moved.step === "saved" && moved.label === PARK && moved.line === `${OPEN_LINE} them yourself.` && same(sent, [{ action: "update", locationLabel: PARK }]) && placeOf("cohorts", "g2") === PARK,
    { moved, sent }
  );
  sent.length = 0;
  const refusedEmpty = await pressSave({ choice: ADD_PLACE, typed: "  " }, PARK, { send: (label) => savePlace("g2", label, groupSave), afterSave: () => "line" });
  const refusedLong = await pressSave({ choice: ADD_PLACE, typed: "x".repeat(ADMIN_LIMITS.label + 1) }, PARK, { send: (label) => savePlace("g2", label, groupSave), afterSave: () => "line" });
  const lost = await pressSave({ choice: HALL, typed: "" }, PARK, { send: () => Promise.resolve({ ok: false, error: "Network error. Try again." }), afterSave: () => "line" });
  check(
    "a refused field sends nothing; a save that fails says so; neither leaves a line",
    same(refusedEmpty, { step: "refuse", error: PLACE_MISSING }) &&
      same(refusedLong, { step: "refuse", error: PLACE_TOO_LONG }) &&
      same(lost, { step: "failed", error: "Network error. Try again." }) &&
      sent.length === 0 &&
      placeOf("cohorts", "g2") === PARK,
    { refusedEmpty, refusedLong, lost, sent }
  );
  const shared = read("src/components/admin/PlaceChange.tsx");
  check(
    "the page's Save is that press: it closes on a place left as it was, and only a stored place shows the line",
    /const done = await pressSave\(draft, label, \{\s*send,\s*afterSave,/.test(shared) &&
      /if \(done\.step === "keep"\) \{\s*close\(\);\s*return;\s*\}/.test(shared) &&
      /setSaved\(\{ label: done\.label, on: read \}\);\s*setLine\(done\.line\);\s*setJustSaved\(true\);/.test(shared) &&
      !/\bsend\(/.test(shared),
    "src/components/admin/PlaceChange.tsx"
  );
  check(
    "a group's page and each assessment time save through it",
    /<PlaceChange\s+id="cohort-location"/.test(read("src/components/admin/CohortLocation.tsx")) && /<PlaceChange\s+id=\{`time-location-\$\{time\.id\}`\}/.test(read("src/components/admin/TimeLocation.tsx"))
  );

  // A place typed on a new group or a new time, through the forms' own routes
  // and the pages' own reads.
  seed();
  const newGroup = await answer(
    await cohortsRoute.POST(
      request("/api/admin/cohorts", {
        programId: "bootcamps",
        label: "Sample new",
        levelMin: null,
        levelMax: null,
        locationLabel: "Highland Dome, Scarborough",
        startDate: saturdayAhead(),
        weeks: COHORT_WEEKS,
        sessions: [{ day: "Sat", start: "12:00", end: "13:00" }],
        priceCents: COHORT_TOTAL_CENTS,
        capacityMin: 3,
        capacityMax: 6,
        visibility: "public",
        paymentMode: "etransfer",
        inviteHoldHours: 48,
        makeupMaxWeeks: 2,
      })
    )
  );
  const newTime = await answer(
    await blocksRoute.POST(
      request("/api/assessment/admin/blocks", { blockDate: saturdayAhead(), startTime: "10:00", endTime: "11:00", slotMinutes: 20, locationLabel: "Lakeshore Courts, Mimico" })
    )
  );
  const groupsPage = await loadCohortList<{ id: string }>(routed);
  const timesPage = await loadAssessmentLists(EMPTY_LISTS, routed);
  const drawn = (places: readonly string[]) =>
    [...render(createElement(LocationField, { id: "place", places, notDecided: GROUP_NOT_DECIDED, value: NO_PLACE, onChange: noop })).matchAll(/<option[^>]*>([^<]*)<\/option>/g)].map((m) => m[1]);
  const typed = ["Highland Dome, Scarborough", "Lakeshore Courts, Mimico"];
  check(
    "a place typed on a new group and one typed on a new time are in both pages' reads, as the field draws them",
    newGroup.status === 200 &&
      newTime.status === 200 &&
      groupsPage.ok &&
      typed.every((place) => groupsPage.places.includes(place) && timesPage.lists.places.includes(place)) &&
      typed.every((place) => drawn(groupsPage.ok ? groupsPage.places : []).includes(place) && drawn(timesPage.lists.places).includes(place)),
    { newGroup, newTime, groups: groupsPage.ok && groupsPage.places, times: timesPage.lists.places }
  );
  const groupsClient = read("src/app/admin/cohorts/AdminCohortsClient.tsx");
  check(
    "the groups page gives the new-group form the places each read brings, and reads again once a group is made",
    /const result = await loadCohortList<AdminCohort>\(\);\s*if \(result\.ok\) \{\s*setCohorts\(result\.data\);\s*setPlaces\(result\.places\);/.test(groupsClient) &&
      /<CreateCohortForm\s+seasonEndDate=\{seasonEndDate\}\s+places=\{places\}\s+pool=\{pool\}\s+poolLoading=\{poolLoading\}\s+onCreated=\{refresh\}\s*\/>/.test(groupsClient)
  );
  const timesClient = read("src/app/admin/assessments/AdminAssessmentsClient.tsx");
  check(
    "the assessments page gives the new-times form, and each time's own field, the places each read brings, and reads again after a save",
    /const next = await loadAssessmentLists\(shown\.current\);\s*shown\.current = next\.lists;\s*setLists\(next\.lists\);/.test(timesClient) &&
      /<CreateBlock places=\{lists\.places\} onCreated=\{refresh\} \/>/.test(timesClient) &&
      /<TimeLocation\s+time=\{b\}\s+today=\{today\}\s+places=\{lists\.places\}[\s\S]*?onSaved=\{refresh\}\s*\/>/.test(timesClient)
  );

  // ── 2. Who is told ────────────────────────────────────────────────────────
  console.log("2. After a group's place is saved: the families holding an invitation, each once");
  const past = new Date(Date.now() - DAY).toISOString();
  seed({
    cohort_invites: [
      invite("ana-1", "ana@example.com", "invited"),
      invite("ana-2", "ana@example.com", "invited"), // her second player: the same family
      invite("ben-1", "ben@example.com", "invited"),
      invite("cy-1", "cy@example.com", "invited", { expires_at: past }), // its hold has run out
      invite("dee-1", "dee@example.com", "declined"),
      invite("eve-1", "eve@example.com", "expired"),
      invite("fay-1", "fay@example.com", "paid"), // signed up…
      invite("fay-2", "fay@example.com", "invited"), // …with another player invited
      invite("gus-1", "gus@example.com", "invited", { payment_method: "etransfer" }), // an e-transfer on its way
    ],
  });
  const page = await groupRead("g1");
  const seats = { paidCount: page.paidCount as number, invites: page.invites as InviteSeat[], payments: (page.payments ?? []) as { contactEmail: string | null; status: string }[] };
  const who = whoToTell(seats);
  check(
    "read by the group's page: two families hold a live invitation (one with two players), beside the signed-up ones",
    same(who, { signedUp: true, invited: 2 }),
    { who, invites: seats.invites.map((i) => [i.email, i.status, i.payment_method]) }
  );
  check(
    "the line names them with the signed-up families",
    placeSavedLine(cohort(), CLUB, who) === `${OPEN_LINE} them and the 2 families holding an invitation yourself.`,
    placeSavedLine(cohort(), CLUB, who)
  );
  const lapsedOnly = whoToTell({
    paidCount: 0,
    invites: [
      { email: "cy@example.com", status: "invited", expires_at: past },
      { email: "dee@example.com", status: "declined" },
      { email: "eve@example.com", status: "expired" },
    ],
  });
  check("a lapsed, declined or expired invitation is nobody to tell", same(lapsedOnly, { signedUp: false, invited: 0 }), lapsedOnly);
  const oneFamily = whoToTell({ paidCount: 0, invites: [{ email: "Ana@Example.com ", status: "invited", expires_at: null }, { email: "ana@example.com", status: "invited" }] });
  check(
    "one family, by its email however it is typed, is one family; with nobody signed up, the line names it alone",
    same(oneFamily, { signedUp: false, invited: 1 }) && placeSavedLine(cohort(), CLUB, oneFamily) === `${OPEN_LINE} the family holding an invitation yourself.`,
    [oneFamily, placeSavedLine(cohort(), CLUB, oneFamily)]
  );
  const byCard = whoToTell({
    paidCount: 1,
    invites: [{ email: "hal@example.com", status: "invited" }, { email: "ivy@example.com", status: "invited" }],
    payments: [{ contactEmail: "HAL@example.com", status: "paid" }, { contactEmail: "ivy@example.com", status: "pending" }],
  });
  check("a family that paid by card is signed up, not told twice; a checkout still pending is not paid", same(byCard, { signedUp: true, invited: 1 }), byCard);
  check(
    "with no invitation held, the line reads as before",
    placeSavedLine(cohort(), CLUB, whoToTell({ paidCount: 1, invites: [] })) === `${OPEN_LINE} them yourself.` && placeSavedLine(cohort(), CLUB) === `${OPEN_LINE} them yourself.`
  );
  check(
    "the group's page hands its seats over, and the line it shows after a save is worked out from them",
    /<CohortLocation[\s\S]*?seats=\{\{ paidCount, invites, payments: detail\.payments \?\? \[\] \}\}/.test(read("src/app/admin/cohorts/[id]/AdminCohortDetailClient.tsx")) &&
      read("src/components/admin/CohortLocation.tsx").includes("afterSave={(label) => (spotTaken ? placeSavedLine(cohort, label, whoToTell(seats)) : null)}")
  );

  // ── 3. A typo does not stay ───────────────────────────────────────────────
  console.log("3. The list offers a typed place only where it can still be changed, and a time's place changes as a group's does");
  seed({
    cohorts: [
      group("g1", "Riversde Hall, Etobicoke", "2026-12-05T10:00:00.000Z"),
      group("g4", "Old Court Typo", "2026-12-06T10:00:00.000Z", { status: "completed" }),
      group("g5", "Gone Court Typo", "2026-12-07T10:00:00.000Z", { status: "cancelled" }),
      group("g6", "Draft Court", "2026-12-01T10:00:00.000Z", { status: "draft" }),
    ],
    assessment_blocks: [
      time("b1", "Lakeshre Courts, Mimico", "2026-12-08T10:00:00.000Z", TODAY),
      time("b2", "Yesterday Court Typo", "2026-12-09T10:00:00.000Z", YESTERDAY),
      time("b3", null, "2026-12-10T10:00:00.000Z"),
    ],
  });
  const before = await listPlaces();
  check(
    "a place on a group that is cancelled or completed, or on a time whose day has passed, is not offered",
    same(before, [CLUB, "Lakeshre Courts, Mimico", "Riversde Hall, Etobicoke", "Draft Court"]),
    before
  );
  check(
    "one rule for the list and the button: a group until cancelled or completed, a time until its day has passed in Toronto",
    ["draft", "inviting", "confirmed", "running"].every(groupPlaceOpen) &&
      !groupPlaceOpen("cancelled") &&
      !groupPlaceOpen("completed") &&
      timePlaceOpen(TODAY, TODAY) &&
      !timePlaceOpen(YESTERDAY, TODAY) &&
      !timePlaceOpen(null, TODAY)
  );
  const header = (row: Record<string, unknown>) =>
    words(
      render(
        createElement(CohortLocation, {
          cohort: cohort({ id: String(row.id), locationId: String(row.location_label ?? ""), dbStatus: row.status as Cohort["dbStatus"] }),
          places: before,
          spotTaken: false,
          seats: { paidCount: 0, invites: [], payments: [] },
          onSaved: noop,
        })
      )
    );
  const timeRow = (row: Record<string, unknown>, booked: number | null = 0) =>
    words(
      render(
        createElement(TimeLocation, {
          time: { id: String(row.id), block_date: String(row.block_date), location_label: (row.location_label as string | null) ?? null },
          today: TODAY,
          places: before,
          booked,
          onSaved: noop,
        })
      )
    );
  const fixable = before
    .filter((place) => !CLUB_PLACES.includes(place))
    .every(
      (place) =>
        rowsOf("cohorts").some((row) => keyOfPlace(row.location_label as string) === keyOfPlace(place) && header(row).endsWith(CHANGE_LOCATION)) ||
        rowsOf("assessment_blocks").some((row) => keyOfPlace(row.location_label as string) === keyOfPlace(place) && timeRow(row).endsWith(CHANGE_LOCATION))
    );
  check("every typed place offered is on a group or a time that shows \"Change location\", so it can be put right where it is stored", fixable);
  check(
    "a time shows its place as typed, or what its booking email says with none, then \"Change location\" until its day has passed",
    timeRow(rowsOf("assessment_blocks")[0]) === `Location: Lakeshre Courts, Mimico ${CHANGE_LOCATION}` &&
      timeRow(rowsOf("assessment_blocks")[2]) === `Location: ${SLOT_NOT_DECIDED} ${CHANGE_LOCATION}` &&
      timeRow(rowsOf("assessment_blocks")[1]) === "Location: Yesterday Court Typo",
    rowsOf("assessment_blocks").map((row) => timeRow(row))
  );

  sent.length = 0;
  mail.sent = 0;
  const timeBefore = { ...rowsOf("assessment_blocks")[0] };
  const fixedTime = await saveTimePlace("b1", "Lakeshore Courts, Mimico", timeSave);
  check(
    "a time's place is saved through its own route: the place alone is sent and changed, and nobody is emailed",
    same(fixedTime, { ok: true }) &&
      same(sent, [{ method: "PATCH", locationLabel: "Lakeshore Courts, Mimico" }]) &&
      same(rowsOf("assessment_blocks")[0], { ...timeBefore, location_label: "Lakeshore Courts, Mimico" }) &&
      mail.sent === 0,
    { fixedTime, sent, row: rowsOf("assessment_blocks")[0] }
  );
  const fixedGroup = await savePlace("g1", HALL, groupSave);
  const after = await listPlaces();
  check(
    "once both typos are put right, neither is offered again",
    fixedGroup.ok && same(after, [CLUB, "Lakeshore Courts, Mimico", HALL, "Draft Court"]),
    after
  );
  const cleared = await saveTimePlace("b1", null, timeSave);
  check(
    "a time can go back to none decided, and a place over the limit is refused there as on a group",
    same(cleared, { ok: true }) &&
      placeOf("assessment_blocks", "b1") === null &&
      same(await saveTimePlace("b1", "x".repeat(ADMIN_LIMITS.label + 1), timeSave), { ok: false, error: PLACE_TOO_LONG }) &&
      placeOf("assessment_blocks", "b1") === null
  );
  setSignedIn(null);
  const stranger = await saveTimePlace("b1", HALL, timeSave);
  setSignedIn(COACH);
  check("anyone but an admin is refused, and nothing is written", !stranger.ok && placeOf("assessment_blocks", "b1") === null, stranger);

  seed({
    assessment_blocks: [time("b1", HALL, "2026-11-01T10:00:00.000Z"), time("b2", PARK, "2026-11-02T10:00:00.000Z")],
    assessment_bookings: [
      booking("k1", "b1", "kim@example.com", "booked"),
      booking("k2", "b1", "kim@example.com", "booked"), // her second player
      booking("k3", "b1", "lee@example.com", "booked"),
      booking("k4", "b1", "max@example.com", "pending"), // emailed once paid, with the place as it is then
      booking("k5", "b1", "ned@example.com", "cancelled"),
      booking("k6", "b2", "ola@example.com", "booked"),
    ],
  });
  const lists = await loadAssessmentLists(EMPTY_LISTS, routed);
  check(
    "read by the assessments page, a time's bookings name it: two families are booked in one time, one in the other",
    familiesBooked(lists.lists.bookings, "b1") === 2 && familiesBooked(lists.lists.bookings, "b2") === 1 && familiesBooked(lists.lists.bookings, "b9") === 0,
    lists.lists.bookings.map((b) => [b.block_id, b.email, b.status])
  );
  check(
    "after a time's place is saved, the line says nobody is emailed and who to tell; with nobody booked, none",
    timePlaceSavedLine(2) === "Nobody is emailed about the change, so tell the 2 families booked in this block yourself." &&
      timePlaceSavedLine(1) === "Nobody is emailed about the change, so tell the family booked in this block yourself." &&
      timePlaceSavedLine(null) === "Nobody is emailed about the change, so tell anyone booked in this block yourself." &&
      timePlaceSavedLine(0) === null
  );
  check(
    "the times list shows each time's date and hours, then its place, no longer on the hours' line",
    /<TimeLocation\s+time=\{b\}\s+today=\{today\}\s+places=\{lists\.places\}\s+booked=\{problems\.bookings \? null : familiesBooked\(bookings, b\.id\)\}/.test(timesClient) &&
      !timesClient.includes("b.location_label ? ` · ${b.location_label}` : \"\"") &&
      timesClient.includes("const today = todayIso();")
  );

  // ── 4. The word ───────────────────────────────────────────────────────────
  console.log('4. A place too long is refused with "location", the word the screens use');
  const long = "x".repeat(ADMIN_LIMITS.label + 1);
  const stored = { capacityMin: 3, capacityMax: 6, priceCents: COHORT_TOTAL_CENTS, paymentMode: "etransfer" as const, levelMin: null, levelMax: null };
  check(
    "on a new group, a group's own page and an assessment time, the server says what the field says",
    PLACE_TOO_LONG === "Keep the location to 120 characters or fewer." &&
      cohortCreateRefusal({ programId: "bootcamps", label: "Sample", locationLabel: long }) === PLACE_TOO_LONG &&
      cohortUpdateRefusal({ action: "update", locationLabel: long }, stored) === PLACE_TOO_LONG &&
      assessmentBlockRefusal({ locationLabel: long }, { requireAll: false }) === PLACE_TOO_LONG,
    [cohortUpdateRefusal({ action: "update", locationLabel: long }, stored), assessmentBlockRefusal({ locationLabel: long }, { requireAll: false })]
  );
  seed();
  check("…and a group's page shows it as the server sent it", same(await savePlace("g1", long, groupSave), { ok: false, error: PLACE_TOO_LONG }));
  check('"location note" is gone from the admin checks', !/location note/i.test(read("src/lib/adminInput.ts")));
  const lastUpdated = read("ops/briefs/voice.md").split("\n").find((line) => line.startsWith("Last updated:")) ?? "";
  const at = (item: string) => lastUpdated.indexOf(`(backlog ${item}:`);
  check(
    "the voice brief's \"Last updated\" line names #72, newest first: #125, #123, #72, #80",
    at("#125") > 0 && at("#125") < at("#123") && at("#123") < at("#72") && at("#72") < at("#80"),
    ["#125", "#123", "#72", "#80"].map(at)
  );

  console.log(failed === 0 ? "\nAll location leftover checks passed." : `\n${failed} check(s) failed.`);
  process.exit(failed === 0 ? 0 : 1);
}

void main();
