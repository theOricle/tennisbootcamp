// Run from project root: npx tsx src/scripts/test-location-dropdown.ts
//
// Pins backlog #72: the coach picks a group's or an assessment time's place
// from a list, or adds a new one, and can change a group's place later.
//   1. the list: the clubs by name, then every other stored place once, the
//      most recently used first; case and spacing folded; a club never twice;
//   2. the three admin routes give it to an admin alone, from both tables; a
//      read of it that fails leaves the clubs and the rest of the page; a
//      place typed on a new group or a new time is on it next time;
//   3. the field: none decided, the places, "+ Add a location"; nothing
//      preselected; the new-location field only once that is chosen;
//   4. what it sends: a place, a new one trimmed, or none; an empty new one
//      and one over the server's own limit refused in the form's own words;
//   5. a group's page: the place and "Change location" in every status but
//      cancelled and completed; a save sends the place alone, works with a
//      paid spot, refreshes the public pages and emails nobody;
//   6. the line after a save names each page only while it shows the group.
// The real functions and the real route handlers, on a database held in
// memory (./stub-seat-db) and a stand-in sign-in (./stub-admin-routes).
// Sample data only; nothing leaves this process. Exits non-zero on any
// failure.

import "./stub-server-only";
import { rowsOf, setReadFailure, setTables } from "./stub-seat-db";
import { createServiceClient, failPlaces, mail, refreshed, setSignedIn, tablesRead } from "./stub-admin-routes";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { PLACE_TO_BE_ANNOUNCED, locationForCohort, locations, placeForCohort, placeName } from "../content/locations";
import { COHORT_TOTAL_CENTS, COHORT_WEEKS, programGroups } from "../content/programs";
import { ADMIN_LIMITS, assessmentBlockRefusal, cohortUpdateRefusal } from "../lib/adminInput";
import { loadCohortList } from "../lib/adminLoad";
import { isCohortPublic, isCohortRenderable, todayIso } from "../lib/cohortVisibility";
import { getAllCohorts, getCohortById, getPublicCohorts } from "../lib/cohortsDb";
import { groupCards } from "../lib/groupBlocks";
import {
  ADD_LOCATION,
  ADD_PLACE,
  CHANGE_LOCATION,
  CLUB_PLACES,
  GROUP_LOCATION_HELP,
  GROUP_NOT_DECIDED,
  NEW_LOCATION_EXAMPLE,
  NEW_LOCATION_LABEL,
  NO_PLACE,
  PLACE_MAX,
  PLACE_MISSING,
  PLACE_TOO_LONG,
  SLOT_LOCATION_HELP,
  SLOT_NOT_DECIDED,
  draftOfPlace,
  listedPlace,
  placeList,
  placeUnchanged,
  placesFrom,
  readPlace,
  withPlace,
  type PlaceDraft,
} from "../lib/placeChoices";
import { listPlaces } from "../lib/placesDb";
import { LOCATION_SAVED, placeSavedLine, savePlace } from "../lib/savePlace";
import { CohortLocation } from "../components/admin/CohortLocation";
import { LocationField, newLocationId } from "../components/admin/LocationField";
import { EMPTY_LISTS, loadAssessmentLists } from "../app/admin/assessments/AdminAssessmentsClient";
import * as cohortsRoute from "../app/api/admin/cohorts/route";
import * as cohortRoute from "../app/api/admin/cohorts/[id]/route";
import * as blocksRoute from "../app/api/assessment/admin/blocks/route";
import type { Cohort, CohortDbStatus } from "../types/cohort";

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

/** Run with the console quiet: a read that fails logs itself. */
async function quiet<T>(run: () => Promise<T>): Promise<T> {
  const error = console.error;
  console.error = () => {};
  try {
    return await run();
  } finally {
    console.error = error;
  }
}

// ── The sample data (fictional) ──
const CLUB = locations[0].name;
const PARK = "Downsview Park, North York";
const HALL = "Riverside Hall, Etobicoke";

/** A Saturday at least three weeks out, so a sample group's first class is ahead. */
function saturdayAhead(): string {
  const DAY = 86_400_000;
  let at = Date.parse(`${todayIso()}T12:00:00Z`) + 21 * DAY;
  while (new Date(at).getUTCDay() !== 6) at += DAY;
  return new Date(at).toISOString().slice(0, 10);
}
const STARTED = "2026-01-03";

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
/** An assessment block as the database stores it. */
const block = (id: string, place: string | null, madeAt: string) => ({
  id,
  block_date: saturdayAhead(),
  start_time: "18:00:00",
  end_time: "19:00:00",
  slot_minutes: 20,
  location_label: place,
  notes: null,
  created_at: madeAt,
});
/** A spot in g1, taken or held. */
const spot = (status: string) => ({
  id: "invite-1",
  cohort_id: "g1",
  email: "dana@example.com",
  token: "stand-in",
  status,
  invited_at: "2026-11-20T10:00:00.000Z",
  expires_at: "2026-11-22T10:00:00.000Z",
  paid_at: status === "paid" ? "2026-11-21T10:00:00.000Z" : null,
  payment_method: status === "paid" ? "etransfer" : null,
  payment_note: null,
  player_name: "Maya Chen",
  participant_id: null,
  user_id: null,
});

/** Three groups and two times, the place on each typed on another day. */
function seed(over: Record<string, Record<string, unknown>[]> = {}) {
  setTables({
    profiles: [
      { id: "coach", role: "admin" },
      { id: "player", role: "user" },
    ],
    cohorts: [
      group("g1", null, "2026-12-05T10:00:00.000Z"),
      group("g2", "newtonbrook, court 3", "2026-12-04T10:00:00.000Z"),
      group("g3", PARK, "2026-10-01T10:00:00.000Z"),
    ],
    assessment_blocks: [
      block("b1", HALL, "2026-11-01T10:00:00.000Z"),
      block("b2", "downsview  PARK,  north york", "2026-12-01T10:00:00.000Z"),
    ],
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
/** What that seed lists: the club; the park once, as its newest row spells it; the hall. */
const SEEDED = [CLUB, "downsview  PARK,  north york", HALL];

// ── The routes, called as the pages call them ──
type Answer = { status: number; body: Record<string, unknown> };
const answer = async (res: Response): Promise<Answer> => ({
  status: res.status,
  body: (await res.json()) as Record<string, unknown>,
});
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const request = (path: string, body?: unknown) =>
  new NextRequest(
    `http://localhost:3000${path}`,
    body === undefined
      ? undefined
      : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
  );
const ROUTES: { path: string; get: () => Promise<Answer> }[] = [
  { path: "/api/admin/cohorts", get: async () => answer(await cohortsRoute.GET()) },
  {
    path: "/api/admin/cohorts/g1",
    get: async () => answer(await cohortRoute.GET(request("/api/admin/cohorts/g1"), params("g1"))),
  },
  { path: "/api/assessment/admin/blocks", get: async () => answer(await blocksRoute.GET()) },
];
const COACH = { id: "coach", email: "coach@example.com", aal: "aal2" as const };
const PLAYER = { id: "player", email: "player@example.com", aal: "aal2" as const };

async function main() {
  // ── 1. The list ───────────────────────────────────────────────────────────
  console.log("1. The list: the clubs, then every other place once, the most recently used first");
  const day = (n: number) => `2026-12-0${n}T09:30:00.123456+00:00`;
  check("with nothing stored: the clubs, by name", same(placeList([]), locations.map((l) => l.name)) && CLUB_PLACES[0] === CLUB);
  const mixed = placeList([
    { label: PARK, madeAt: day(1) },
    { label: "  ", madeAt: day(9) },
    { label: HALL, madeAt: day(3) },
    { label: null, madeAt: day(8) },
    { label: "Court 5", madeAt: null },
  ]);
  check("then the others, the newest row's place first; empty text is no place; one with no date goes last", same(mixed, [...CLUB_PLACES, HALL, PARK, "Court 5"]), mixed);
  const folded = placeList([
    { label: PARK, madeAt: day(1) },
    { label: "  downsview PARK,   North york ", madeAt: day(5) },
    { label: HALL, madeAt: day(4) },
  ]);
  check("one place typed in another case or spacing is listed once, where and as it was last used", same(folded, [...CLUB_PLACES, "downsview PARK,   North york", HALL]), folded);
  const clubNotes = ["newtonbrook", "Newtonbrook", CLUB.toUpperCase(), `${CLUB}, court 3`, "Indoor courts at Newtonbrook"];
  check(
    "a club is never listed twice, however a note names it",
    clubNotes.every((note) => locationForCohort({ locationId: note }) !== null) &&
      same(placeList(clubNotes.map((label, i) => ({ label, madeAt: day(i + 1) }))), [...CLUB_PLACES])
  );
  check(
    "text over the limit is left out: it could not be saved again",
    same(
      placeList([
        { label: "x".repeat(PLACE_MAX + 1), madeAt: day(1) },
        { label: "x".repeat(PLACE_MAX), madeAt: day(1) },
      ]),
      [...CLUB_PLACES, "x".repeat(PLACE_MAX)]
    )
  );
  check(
    "a group's own place stays a choice when the list has no such place, and is never there twice",
    same(withPlace([CLUB], PARK), [CLUB, PARK]) &&
      same(withPlace([CLUB, PARK], "downsview park, north york"), [CLUB, PARK]) &&
      same(withPlace([CLUB], "newtonbrook"), [CLUB]) &&
      same(withPlace([CLUB], null), [CLUB])
  );

  // ── 2. The routes ─────────────────────────────────────────────────────────
  console.log("2. The three admin routes: an admin alone, both tables, and a failed read leaves the clubs");
  seed();
  for (const [who, account] of [
    ["signed out", null],
    ["an ordinary account", PLAYER],
    ["an admin who has not entered the sign-in code", { ...COACH, aal: "aal1" as const }],
  ] as const) {
    setSignedIn(account);
    for (const route of ROUTES) {
      tablesRead.length = 0;
      const got = await route.get();
      check(
        `${who}: ${route.path} answers 403 with no places, and no group or time is read`,
        got.status === 403 && same(got.body, { error: "Forbidden" }) && !tablesRead.includes("cohorts") && !tablesRead.includes("assessment_blocks"),
        got
      );
    }
  }
  setSignedIn(COACH);
  for (const route of ROUTES) {
    const got = await route.get();
    check(`an admin: ${route.path} lists the places of both tables`, got.status === 200 && same(got.body.places, SEEDED), got.body.places);
  }
  for (const how of ["error", "throw"] as const) {
    failPlaces(how);
    const [list, one, times] = await quiet(async () => [await ROUTES[0].get(), await ROUTES[1].get(), await ROUTES[2].get()]);
    check(
      `the read of the places fails (${how}): all three answer with the clubs`,
      [list, one, times].every((got) => got.status === 200 && same(got.body.places, [...CLUB_PLACES]))
    );
    check(
      "…and the rest of each page is whole: the three groups, the one group, the two times",
      list.body.dbReady === true &&
        (list.body.cohorts as unknown[]).length === 3 &&
        (one.body.cohort as Cohort).id === "g1" &&
        (times.body.blocks as unknown[]).length === 2
    );
  }
  failPlaces(null);
  setReadFailure((table) => (table === "assessment_blocks" ? { code: "57014", message: "stand-in: statement timeout" } : null));
  const halfRead = await quiet(() => listPlaces());
  setReadFailure(null);
  const db = createServiceClient();
  const cutOff = await quiet(() =>
    listPlaces({
      from: (table) => {
        if (table === "assessment_blocks") throw new Error("stand-in: the connection dropped");
        return db.from(table);
      },
    })
  );
  check(
    "one table alone can't be read, refused or cut off: the clubs and the other table's places",
    [halfRead, cutOff].every((list) => same(list, [CLUB, PARK])),
    [halfRead, cutOff]
  );
  const before = JSON.stringify([rowsOf("cohorts"), rowsOf("assessment_blocks")]);
  await listPlaces();
  check("reading the list writes nothing", JSON.stringify([rowsOf("cohorts"), rowsOf("assessment_blocks")]) === before);

  const newTime = await answer(
    await blocksRoute.POST(
      request("/api/assessment/admin/blocks", { blockDate: saturdayAhead(), startTime: "10:00", endTime: "11:00", slotMinutes: 20, locationLabel: "Lakeshore Courts, Mimico" })
    )
  );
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
  const nextTime = await Promise.all(ROUTES.map((route) => route.get()));
  check(
    "a place typed on a new time or a new group is on every form's list next time, the latest first",
    newTime.status === 200 &&
      newGroup.status === 200 &&
      nextTime.every((got) => same(got.body.places, [CLUB, "Highland Dome, Scarborough", "Lakeshore Courts, Mimico", ...SEEDED.slice(1)])),
    [newTime, newGroup, nextTime[0].body.places]
  );

  const fakeFetch = (body: unknown, status = 200) => async () => ({ ok: status === 200, status, json: async () => body });
  const listed = await loadCohortList<{ id: string }>(fakeFetch({ cohorts: [{ id: "g1" }], dbReady: true, places: SEEDED }));
  const bare = await loadCohortList<{ id: string }>(fakeFetch({ cohorts: [{ id: "g1" }], dbReady: true }));
  check(
    "the groups page reads its rows and the places together, and has the clubs when the answer brings none",
    listed.ok && same(listed.places, SEEDED) && listed.data.length === 1 && bare.ok && same(bare.places, [...CLUB_PLACES])
  );
  check("…as it does when what came back is no list of places", [null, "x", {}, [], [1, ""]].every((bad) => same(placesFrom(bad), [...CLUB_PLACES])));
  const first = await loadAssessmentLists(EMPTY_LISTS, fakeFetch({ blocks: [], places: SEEDED }));
  const down = await loadAssessmentLists(first.lists, fakeFetch({}, 500));
  check(
    "the assessments page starts on the clubs, takes the places with its times, and keeps them when a refresh fails",
    same(EMPTY_LISTS.places, [...CLUB_PLACES]) && same(first.lists.places, SEEDED) && same(down.lists.places, SEEDED)
  );

  // ── 3. The field ──────────────────────────────────────────────────────────
  console.log('3. The field: none decided, the places, then "+ Add a location"');
  const field = (value: PlaceDraft, over: Partial<Parameters<typeof LocationField>[0]> = {}) =>
    render(
      createElement(LocationField, { id: "place", places: SEEDED, notDecided: GROUP_NOT_DECIDED, help: GROUP_LOCATION_HELP, value, onChange: noop, ...over })
    );
  const options = (html: string) =>
    [...html.matchAll(/<option([^>]*)>([^<]*)<\/option>/g)].map((m) => ({ text: m[2], selected: / selected=""/.test(m[1]) }));
  const chosen = (html: string) =>
    options(html)
      .filter((o) => o.selected)
      .map((o) => o.text);
  const closed = field(NO_PLACE);
  check(
    'labelled "Location", a native list in that order, with what families read first',
    /<label for="place"[^>]*>Location<\/label><select id="place"/.test(closed) && same(options(closed).map((o) => o.text), [PLACE_TO_BE_ANNOUNCED, ...SEEDED, ADD_LOCATION]),
    options(closed)
  );
  check("nothing is preselected: none decided is the choice, and it sends no place", same(chosen(closed), [PLACE_TO_BE_ANNOUNCED]) && same(readPlace(NO_PLACE), { ok: true, label: null }));
  check(
    "who sees it is under the list and tied to it",
    closed.includes('aria-describedby="place-help"') && closed.includes('<p id="place-help" class="mt-1 text-xs text-white/60">') && words(closed).endsWith(GROUP_LOCATION_HELP)
  );
  check('no text field until "+ Add a location" is chosen, nor after going back to the list', !closed.includes("<input") && !field({ choice: PARK, typed: "left over" }).includes("<input"));
  const adding = field({ choice: ADD_PLACE, typed: "" });
  check(
    "…then one, labelled, with its example",
    (adding.match(/<input/g) ?? []).length === 1 &&
      new RegExp(`<label for="${newLocationId("place")}"[^>]*>${NEW_LOCATION_LABEL}</label><input id="${newLocationId("place")}"`).test(adding) &&
      adding.includes(`placeholder="${NEW_LOCATION_EXAMPLE}"`) &&
      same(chosen(adding), [ADD_LOCATION]),
    adding
  );
  const refused = field({ choice: ADD_PLACE, typed: "" }, { error: PLACE_MISSING });
  check(
    "a refusal shows under that field and is tied to it",
    /<input[^>]*aria-invalid="true"[^>]*aria-describedby="place-new-error"/.test(refused) && /<p id="place-new-error"/.test(refused) && words(refused).includes(PLACE_MISSING) && !adding.includes("aria-invalid"),
    refused
  );
  check("no limit on the field itself: a long paste is refused, never cut short", !/maxlength/i.test(adding));
  const source = read("src/components/admin/LocationField.tsx");
  check(
    "choosing it puts the keyboard in the new field",
    source.includes("justChosen.current = e.target.value === ADD_PLACE;") &&
      /if \(!adding \|\| !justChosen\.current\) return;\s*justChosen\.current = false;\s*textRef\.current\?\.focus\(\);/.test(source)
  );
  check(
    'no stored place is taken for the "+ Add" choice, not even one typed in those words',
    placeList([
      { label: ADD_PLACE, madeAt: day(1) },
      { label: ADD_LOCATION, madeAt: day(2) },
    ]).every((place) => place !== ADD_PLACE)
  );
  check(
    "a chosen place stays chosen when a newer list spells it another way or leaves it out",
    same(chosen(field({ choice: PARK, typed: "" }, { places: [CLUB, "DOWNSVIEW PARK, North York"] })), ["DOWNSVIEW PARK, North York"]) &&
      same(chosen(field({ choice: PARK, typed: "" }, { places: [CLUB] })), [PARK])
  );

  // ── 4. What it sends ──────────────────────────────────────────────────────
  console.log("4. What the field sends, and what it refuses");
  const typed = (text: string) => readPlace({ choice: ADD_PLACE, typed: text });
  check("a place from the list as it is listed; a new one trimmed", same(readPlace({ choice: PARK, typed: "left over" }), { ok: true, label: PARK }) && same(typed(`  ${HALL} `), { ok: true, label: HALL }));
  check('"+ Add a location" with nothing typed is refused, never saved as none decided', same(typed("   "), { ok: false, error: PLACE_MISSING }) && PLACE_MISSING === "Type the location, or pick one from the list.");
  check(
    "a place over the limit is refused in the form's own words; one at the limit is sent",
    same(typed("x".repeat(PLACE_MAX + 1)), { ok: false, error: PLACE_TOO_LONG }) && PLACE_TOO_LONG === "Keep the location to 120 characters or fewer." && typed("x".repeat(PLACE_MAX)).ok
  );
  const stored = { capacityMin: 3, capacityMax: 6, priceCents: COHORT_TOTAL_CENTS, paymentMode: "etransfer" as const, levelMin: null, levelMax: null };
  const serverTakes = (length: number) =>
    cohortUpdateRefusal({ action: "update", locationLabel: "x".repeat(length) }, stored) === null &&
    assessmentBlockRefusal({ locationLabel: "x".repeat(length) }, { requireAll: false }) === null;
  check("the limit is the server's own: it takes what the form sends and refuses one letter more", PLACE_MAX === ADMIN_LIMITS.label && serverTakes(PLACE_MAX) && !serverTakes(PLACE_MAX + 1));
  check("a club picked from the list is found by its name, as a typed note is", CLUB_PLACES.every((name, i) => locationForCohort({ locationId: name })?.id === locations[i].id));
  check(
    "old notes read as they did: the club a note names, else the note as typed",
    placeName(placeForCohort({ locationId: "newtonbrook, court 3" })) === CLUB && placeName(placeForCohort({ locationId: " Court 3 " })) === "Court 3" && placeName(placeForCohort({ locationId: "" })) === PLACE_TO_BE_ANNOUNCED
  );
  for (const [name, path, unset, help] of [
    ["the new-group form", "src/app/admin/cohorts/AdminCohortsClient.tsx", "GROUP_NOT_DECIDED", "GROUP_LOCATION_HELP"],
    ["the assessment-times form", "src/app/admin/assessments/AdminAssessmentsClient.tsx", "SLOT_NOT_DECIDED", "SLOT_LOCATION_HELP"],
  ]) {
    const form = read(path);
    check(
      `${name}: this one field, read before anything is sent, and back to none once the form has saved`,
      new RegExp(`<LocationField\\s+id=\\{LOCATION_ID\\}\\s+places=\\{places\\}\\s+notDecided=\\{${unset}\\}\\s+help=\\{${help}\\}`).test(form) &&
        /const place = readPlace\(location\);\s*if \(!place\.ok\) \{[^}]*setLocationError\(place\.error\);[^}]*\(newLocationId\(LOCATION_ID\)\)\?\.focus\(\);\s*return;\s*\}\s*setBusy\(true\);/.test(form) &&
        form.includes("locationLabel: place.label") &&
        form.split("setLocation(NO_PLACE);").length === 2 &&
        !form.includes("Location note")
    );
  }
  check(
    "an assessment time with none decided says what its booking email says",
    SLOT_NOT_DECIDED === "Court to be confirmed" &&
      SLOT_LOCATION_HELP === "Once you choose one, players and parents see it on the booking page and in their booking email." &&
      read("src/lib/emailBodies.ts").includes(`: "We'll confirm the exact court with you before your slot.";`)
  );

  // ── 5. A group's page ─────────────────────────────────────────────────────
  console.log('5. A group\'s page: the place, "Change location", and a save that sends the place alone');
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
  const header = (over: Partial<Cohort>) =>
    words(render(createElement(CohortLocation, { cohort: cohort(over), places: SEEDED, spotTaken: true, seats: { paidCount: 1, invites: [], payments: [] }, onSaved: noop })));
  check(
    "it shows the place and the button, and says nothing more before a save: none yet, the club a note names, a note as typed",
    header({}) === `Location: ${PLACE_TO_BE_ANNOUNCED} ${CHANGE_LOCATION}` &&
      header({ locationId: "newtonbrook" }) === `Location: ${CLUB} ${CHANGE_LOCATION}` &&
      header({ locationId: HALL }) === `Location: ${HALL} ${CHANGE_LOCATION}`,
    [header({}), header({ locationId: "newtonbrook" }), header({ locationId: HALL })]
  );
  const STATUSES: CohortDbStatus[] = ["draft", "inviting", "confirmed", "running", "completed", "cancelled"];
  const changeable = STATUSES.filter((dbStatus) => header({ dbStatus }).endsWith(CHANGE_LOCATION));
  check('"Change location" in every status but completed and cancelled, which show the place alone', same(changeable, ["draft", "inviting", "confirmed", "running"]) && header({ dbStatus: "cancelled" }) === `Location: ${PLACE_TO_BE_ANNOUNCED}`, changeable);

  // The page's own save, answered by the real route.
  const sent: unknown[] = [];
  const viaRoute = async (url: string, init: { body: string }) => {
    const body: unknown = JSON.parse(init.body);
    sent.push(body);
    return cohortRoute.POST(request(url, body), params(url.split("/").pop() ?? ""));
  };
  process.env.RESEND_API_KEY = "stand-in"; // an email, if one were sent, would reach the stand-in mail service
  const PUBLIC_PAGES = ["/", "/programs", "/locations", "/programs/[slug]"];
  for (const status of ["draft", "inviting", "confirmed", "running"]) {
    seed({ cohorts: [group("g1", null, "2026-12-05T10:00:00.000Z", { status })], cohort_invites: [spot("paid")] });
    const was = { ...rowsOf("cohorts")[0] };
    sent.length = refreshed.length = mail.sent = 0;
    const result = await savePlace("g1", CLUB, viaRoute);
    check(
      `status ${status}, with a paid spot: the save sends the place alone, and nothing else on the group changes`,
      result.ok && same(sent, [{ action: "update", locationLabel: CLUB }]) && was.location_label === null && same(rowsOf("cohorts")[0], { ...was, location_label: CLUB }),
      { result, sent, row: rowsOf("cohorts")[0] }
    );
    check("…the public pages are refreshed at once, and nobody is emailed", PUBLIC_PAGES.every((page) => refreshed.includes(page)) && mail.sent === 0, { refreshed, sent: mail.sent });
  }
  seed({ cohort_invites: [spot("invited")] });
  await cohortRoute.POST(request("/api/admin/cohorts/g1", { action: "mark_paid", inviteId: "invite-1" }), params("g1"));
  check("(the stand-in mail service does hear an email: a payment marked received sends its receipt)", mail.sent > 0, mail.sent);

  seed({ cohort_invites: [spot("paid")] });
  await savePlace("g1", HALL, viaRoute);
  const shown = (await ROUTES[1].get()).body;
  check("read again, the page has the new place, the paid spot and the list", (shown.cohort as Cohort).locationId === HALL && shown.paidCount === 1 && same(shown.places, [CLUB, HALL, "downsview  PARK,  north york"]), shown.places);
  // The line after a save says the card, the sign-up page and the dashboards
  // show it: here is what each of those pages reads, by its own read.
  const listedNow = groupCards(programGroups, await getPublicCohorts()).find((c) => c.block?.cohortId === "g1")?.block;
  const onSignUpPage = await getCohortById("g1");
  const onDashboards = (await getAllCohorts()).find((c) => c.id === "g1");
  check(
    "…and so do the three pages the line after a save names: the group's card, its sign-up page, the dashboards",
    !!listedNow && placeName(listedNow.place) === HALL && [onSignUpPage, onDashboards].every((c) => !!c && placeName(placeForCohort(c)) === HALL),
    [listedNow?.place, onSignUpPage?.locationId, onDashboards?.locationId]
  );
  const cleared = await savePlace("g1", null, viaRoute);
  check("it can go back to none decided", cleared.ok && rowsOf("cohorts")[0].location_label === null && same(sent.at(-1), { action: "update", locationLabel: null }));
  const tooLong = await savePlace("g1", "x".repeat(PLACE_MAX + 1), viaRoute);
  setSignedIn(PLAYER);
  const stranger = await savePlace("g1", HALL, viaRoute);
  setSignedIn(COACH);
  check("whatever a page sends, the server refuses one over the limit and anyone but an admin, and writes nothing", !tooLong.ok && !stranger.ok && rowsOf("cohorts")[0].location_label === null, { tooLong, stranger });
  const offline = await savePlace("g1", HALL, () => Promise.reject(new Error("offline")));
  const wordless = await savePlace("g1", HALL, async () => ({ ok: false, json: () => Promise.reject(new Error("no body")) }));
  check("a save that never arrives, or fails without a word, says so", same(offline, { ok: false, error: "Network error. Try again." }) && same(wordless, { ok: false, error: "That didn't save. Try again." }));

  const opened = draftOfPlace(SEEDED, "newtonbrook, court 3");
  check("opened on an old note the field shows its club, and saving it unchanged leaves the note as it was", opened.choice === CLUB && placeUnchanged(opened, CLUB, "newtonbrook, court 3") && placeUnchanged(draftOfPlace(SEEDED, ""), null, ""));
  check(
    "another place is a change, none decided is a change, and so is the same place spelled better",
    !placeUnchanged({ choice: HALL, typed: "" }, HALL, CLUB) &&
      !placeUnchanged(NO_PLACE, null, CLUB) &&
      !placeUnchanged({ choice: ADD_PLACE, typed: PARK }, PARK, "downsview  PARK,  north york") &&
      placeUnchanged({ choice: ADD_PLACE, typed: PARK }, PARK, PARK)
  );
  check("a place is found on the list however it is spelled", listedPlace(SEEDED, PARK) === SEEDED[1] && listedPlace(SEEDED, "Elsewhere") === "" && listedPlace(SEEDED, "") === "");
  const page = read("src/app/admin/cohorts/[id]/AdminCohortDetailClient.tsx");
  check(
    "the page shows it in its header, with the list its own read brought, and reads the group again after a save",
    /\{\/\* Header \*\/\}\s*<header>[\s\S]*<CohortLocation\s+cohort=\{cohort\}\s+places=\{placesFrom\(detail\.places\)\}\s+spotTaken=\{spotTaken\}\s+seats=\{\{ paidCount, invites, payments: detail\.payments \?\? \[\] \}\}\s+onSaved=\{refresh\}\s+\/>[\s\S]*<\/header>/.test(page) &&
      page.includes("const spotTaken = anySpotTaken({ paidCount, invites, payments: detail.payments ?? [] });")
  );

  // ── 6. The line after a save ──────────────────────────────────────────────
  console.log("6. The line after a save names each page only while it shows the group");
  const OPEN = "The group's card, its sign-up page and signed-up families' dashboards now show the new location. Nobody is emailed about it, so tell them yourself.";
  check("an open public group: the card, the sign-up page and the dashboards", placeSavedLine(cohort(), CLUB) === OPEN, placeSavedLine(cohort(), CLUB));
  check("an open private group has no card", placeSavedLine(cohort({ visibility: "private" }), CLUB) === OPEN.replace("The group's card, its sign-up page", "The group's sign-up page"));
  check(
    "a draft, and a group that has started, are on the dashboards alone",
    [cohort({ dbStatus: "draft" }), cohort({ dbStatus: "running" }), cohort({ dbStatus: "confirmed", startDate: STARTED })].every(
      (c) => placeSavedLine(c, CLUB) === OPEN.replace("The group's card, its sign-up page and signed-up", "Signed-up")
    )
  );
  check("back to none decided: what they read now", placeSavedLine(cohort(), null) === OPEN.replace("the new location", `"${PLACE_TO_BE_ANNOUNCED}"`));
  const everyWay = STATUSES.flatMap((dbStatus) =>
    (["public", "private"] as const).flatMap((visibility) =>
      [COHORT_TOTAL_CENTS, 0].flatMap((priceCents) => [saturdayAhead(), STARTED].map((startDate) => cohort({ dbStatus, visibility, priceCents, startDate })))
    )
  );
  const untrue = everyWay.filter((c) => {
    const line = placeSavedLine(c, CLUB);
    const hasCard = groupCards(programGroups, [c].filter((x) => isCohortPublic(x))).some((card) => card.block !== null);
    return line.includes("card") !== hasCard || line.includes("sign-up page") !== isCohortRenderable(c);
  });
  check(
    "in all 48 ways a group can stand, the card is named exactly when the site shows one, and the sign-up page exactly when it opens",
    everyWay.length === 48 && untrue.length === 0,
    untrue.map((c) => [c.dbStatus, c.visibility, c.priceCents, c.startDate])
  );
  check(
    "that line shows only when a spot is held or paid; a screen reader hears that it saved either way",
    LOCATION_SAVED === "Location saved." &&
      // The shared place-and-button (PlaceChange, backlog #125) shows the line
      // a save leaves; on a group's page that is this one, while a spot is taken.
      /message=\{tell \? \(line \?\? ""\) : justSaved \? LOCATION_SAVED : ""\}\s*visible=\{tell\}/.test(read("src/components/admin/PlaceChange.tsx")) &&
      read("src/components/admin/PlaceChange.tsx").includes("const tell = justSaved && line !== null && changeable;") &&
      read("src/components/admin/CohortLocation.tsx").includes("afterSave={(label) => (spotTaken ? placeSavedLine(cohort, label, whoToTell(seats)) : null)}")
  );

  console.log(failed === 0 ? "\nAll location checks passed." : `\n${failed} check(s) failed.`);
  process.exit(failed === 0 ? 0 : 1);
}

void main();
