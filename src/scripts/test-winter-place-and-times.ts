// Run from project root: npx tsx src/scripts/test-winter-place-and-times.ts
//
// Pins backlog #111 (owner, 2026-11-30: the season is winter; the club and
// the class days and times are not decided, so they read as not set yet;
// only a group the coach opens shows a place and times):
//   1. planned groups show no place and no times: every surface that shows
//      one reads "Days and times to be announced" and "Location to be
//      announced" in plain words (the card, a program page's lines, home's
//      cards and "Where we train", /programs, /locations, the quiz's group
//      lines, the dashboard's suggestion line), and never the fall club,
//      its Saturdays or its Sundays;
//   2. a block the coach opens shows its own place: a typed note as typed
//      (escaped in an email's HTML), a note naming a club on the list (that
//      club, with its map link where a page shows one), no note (to be
//      announced), never a default club; and its own days and times, as
//      before;
//   3. an assessment slot: its own label when the coach gave one, else the
//      booking's true line, and no club it does not name; the club-
//      membership line only for a slot at the club it describes;
//   4. the quiz matches by age and level, never by times: the same groups
//      whatever week a player gives, no day in any reason or line, and its
//      hint says the days are not set; the Sheet row keeps its 29 columns;
//   5. admin's season-end warning: none with no season end, and in words for
//      any season with one; the fall default is gone;
//   6. the fall lines are gone, and structured data names no club while none
//      is set;
//   7. the fix round: a program page's paragraph stays true with no block
//      open and with blocks open; the /locations card with no place names
//      its list "Groups with no location yet"; a program page's search
//      description is its own schedule line, days and times once every card
//      has them; choosing a club keeps private lessons listed; admin's
//      location fields ask for a club or place and say who sees it.
// The lineup on main before #111 named the club and the Saturday and Sunday
// times, so these checks fail there. Sample data only, never a database: the
// pages read the open blocks through the stand-in client. Exits non-zero on
// any failure. Never spells the cohort length or total.

// First: the pages import server-only modules and read the open blocks
// through the stand-in database client, never the real one.
import "./stub-server-only";
import { setCohortRows } from "./stub-cohort-reads";
import "./stub-static-images";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  COHORT_LENGTH,
  COHORT_LENGTH_ADJ,
  COHORT_TOTAL_CENTS,
  COHORT_WEEKS,
  groupsForProgram,
  listedPrograms,
  programGroups,
} from "../content/programs";
import {
  PLACE_GROUPS_LABEL,
  PLACE_TO_BE_ANNOUNCED,
  UNSET_PLACE_GROUPS_LABEL,
  UNSET_PLACE_NEXT_STEP,
  UNSET_PLACE_VALUE,
  WHERE_WE_TRAIN_CITY,
  WHERE_WE_TRAIN_LINE,
  locations,
  placeForCohort,
} from "../content/locations";
import {
  DATES_COMING_SOON,
  TIMES_TO_BE_ANNOUNCED,
  formatGroupWhen,
  groupClassDays,
  programHeadingLine,
  programWhoWhenLine,
} from "../lib/programCatalog";
import {
  blockFacts,
  cardsDaysLabel,
  cardsHeading,
  cardsPlaces,
  cardsProgramLine,
  cardsScheduleLine,
  groupCards,
  signedInOpenCards,
} from "../lib/groupBlocks";
import { cohortWhereLine } from "../lib/locationCatalog";
import { EMPTY_QUERY, catalogLocations, effectiveCatalogQuery, filterGroups } from "../lib/programFilters";
import { groupSummaryLine, matchGroupsLabel, recommendPrograms, recommendationHref, type IntakeFormSnapshot } from "../lib/recommend";
import { quizCatalogHref } from "../lib/programFilters";
import { rightGroupHref } from "../lib/enrollPlayers";
import { emailGroup } from "../lib/groupForEmail";
import { buildBookingConfirmationEmail, buildCohortInviteEmail } from "../lib/emailBodies";
import { MEMBERSHIP_CLUB_ID, membershipNoteFor } from "../lib/membership";
import { seasonEndFrom, seasonEndWarning } from "../lib/seasonEnd";
import { QUIZ_AVAILABILITY_HINT } from "../lib/availability";
import * as availability from "../lib/availability";
import { INTAKE_ALL_HEADERS } from "../lib/intakeRow";
import { courseJsonLd, organizationJsonLd } from "../lib/structuredData";
import { todayIso } from "../lib/cohortVisibility";
import type { CohortRow } from "../lib/cohortsDb";
import { ProgramGroupCard } from "../components/sections/ProgramGroupCard";
import { ProgramCatalogView } from "../components/sections/ProgramCatalog";
import { PlaceLine } from "../components/locations/LocationLine";
import { AvailabilityHoursLegend } from "../components/ui/AvailabilityGrid";
import HomePage from "../app/page";
import LocationsPage from "../app/locations/page";
import ProgramDetailPage from "../app/programs/[slug]/page";
import type { Cohort } from "../types/cohort";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`  ✓ ${name}`);
  } else {
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
    failed++;
  }
}

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
const render = (el: ReactElement) => renderToStaticMarkup(el);
/** The words a piece of markup shows, in order, with the markup gone. */
const words = (html: string) =>
  html
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, "\"")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;| /g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** A page's JSON-LD node of this type, parsed from its script. */
function jsonLdOf(html: string, type: string): Record<string, unknown> | null {
  for (const [, body] of html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
    const data = JSON.parse(body) as Record<string, unknown>;
    if (data["@type"] === type) return data;
  }
  return null;
}
/** The sentence a program page's paragraph ended on until backlog #76: each card says whether its dates are set. */
const DATES_SENTENCE = "Each group below shows its dates and class times once our coaches set them.";
/** That paragraph now: what happens in a class, and one fixed group for the whole cohort. */
const PARAGRAPH = `In every class, players rotate between tennis drills and fitness drills built for tennis, then finish with point play. Each cohort is a fixed group that trains together for ${COHORT_LENGTH}.`;

const CLUB = locations[0];
/** The fall lineup's own words: the club, its days, and a class time. */
const FALL = /Newtonbrook|North York|Saturdays?|Sundays?|\b\d{1,2}(:\d{2})?(am|pm)\b|\d{1,2}:\d{2}/;
const WEEKDAY = /\b(mon|tues|wednes|thurs|fri|satur|sun)days?\b/i;
const LENGTH_LEAD = `${COHORT_LENGTH_ADJ.charAt(0).toUpperCase()}${COHORT_LENGTH_ADJ.slice(1)} cohorts`;

/** A block the coach could open (fictional), Intermediate adults on Saturdays at noon, with this location note. */
const block = (id: string, note: string, over: Partial<Cohort> = {}): Cohort => ({
  id,
  programId: "bootcamps",
  locationId: note,
  label: `Sample ${id}`,
  startDate: "2027-01-09",
  endDate: "2027-02-13",
  weeks: COHORT_WEEKS,
  sessions: [{ day: "Sat", start: "12:00", end: "13:00" }],
  capacityMin: 3,
  capacityMax: 8,
  priceCents: COHORT_TOTAL_CENTS,
  currency: "CAD",
  status: "open",
  levelMin: 3,
  levelMax: 3.5,
  visibility: "public",
  ...over,
});

/** The same block as the admin stores it, for the pages that read the stand-in database, dated from today. */
function upcoming(weekday: number): string {
  const DAY = 86_400_000;
  let at = Date.parse(`${todayIso()}T12:00:00Z`) + 21 * DAY;
  while (new Date(at).getUTCDay() !== weekday) at += DAY;
  return new Date(at).toISOString().slice(0, 10);
}
const row = (id: string, note: string | null, over: Partial<CohortRow> = {}): CohortRow => ({
  id,
  program_id: "bootcamps",
  label: `Sample ${id}`,
  level_min: 3,
  level_max: 3.5,
  location_label: note,
  start_date: upcoming(6),
  weeks: COHORT_WEEKS,
  sessions: [{ day: "Sat", start: "12:00", end: "13:00" }],
  price_cents: COHORT_TOTAL_CENTS,
  currency: "CAD",
  capacity_min: 3,
  capacity_max: 8,
  visibility: "public",
  status: "inviting",
  invite_hold_hours: 48,
  makeup_max_weeks: 0,
  credit_followup: false,
  payment_mode: "etransfer",
  created_at: "2026-11-01T00:00:00Z",
  ...over,
});

async function main() {
  // ── 1. Planned groups show no place and no times ──────────────────────────
  console.log("1. Planned groups: no place, no times, in plain words");
  const bootcampGroups = programGroups.filter((g) => g.status !== "arranged");
  check("no planned group carries a club, a day or a time", programGroups.every((g) => g.locationId === null && g.day === null && g.start === null && g.end === null));
  check("the words are plain, never TBD", TIMES_TO_BE_ANNOUNCED === "Days and times to be announced" && PLACE_TO_BE_ANNOUNCED === "Location to be announced" && !/\bTB[DA]\b/.test(TIMES_TO_BE_ANNOUNCED + PLACE_TO_BE_ANNOUNCED));
  for (const g of bootcampGroups) {
    const card = render(createElement(ProgramGroupCard, { group: g }));
    check(
      `${g.id}: its card reads Dates coming soon, the days and times and the location to be announced, and no fall club or time`,
      words(card).includes(`Dates coming soon ${TIMES_TO_BE_ANNOUNCED} ${PLACE_TO_BE_ANNOUNCED}`) && !FALL.test(words(card)),
      words(card)
    );
  }
  check("the helpers say it too, and private lessons stay by arrangement", bootcampGroups.every((g) => groupClassDays(g) === TIMES_TO_BE_ANNOUNCED && formatGroupWhen(g) === TIMES_TO_BE_ANNOUNCED) && groupClassDays(programGroups.find((g) => g.status === "arranged")!) === "By arrangement");
  check("every program's schedule line: the cohort length, then the days and times to be announced", listedPrograms.filter((p) => p.enrollmentStatus).every((p) => p.schedule === `${LENGTH_LEAD} · ${TIMES_TO_BE_ANNOUNCED}`) && listedPrograms.every((p) => !(p.timetable ?? []).length));

  const planned = groupCards(programGroups, []);
  const youthPlanned = planned.filter((c) => c.group.programSlug === "youth-programs");
  check("a program page's heading counts its groups and names no day", cardsHeading(youthPlanned) === "Three groups" && cardsDaysLabel(youthPlanned) === "");
  check("…its schedule line says the days and times are to be announced", cardsScheduleLine(youthPlanned) === `${LENGTH_LEAD} · ${TIMES_TO_BE_ANNOUNCED}`);
  check("…its place line says the location is to be announced", cardsPlaces(youthPlanned).length === 1 && words(render(createElement(PlaceLine, { place: cardsPlaces(youthPlanned)[0], mapLink: true }))) === PLACE_TO_BE_ANNOUNCED);
  check("/programs: the line beside each program's title names the ages, no day", cardsProgramLine(youthPlanned) === "Ages 7–17" && programHeadingLine(groupsForProgram("bootcamps")) === "Ages 16 and up");
  check("home's program cards and the dashboard's suggestion line: who, then the days and times to be announced", programWhoWhenLine(groupsForProgram("youth-programs")) === `Ages 7–17 · ${TIMES_TO_BE_ANNOUNCED}` && programWhoWhenLine(groupsForProgram("bootcamps")) === `16 and up · ${TIMES_TO_BE_ANNOUNCED}` && read("src/app/dashboard/DashboardView.tsx").includes("programWhoWhenLine(groups)"));

  setCohortRows([]);
  // Re-pinned for backlog #115: the home page reads whether a block is open
  // for its closing line, so it is async and is rendered by awaiting it.
  const home = render(await HomePage());
  const homeWords = words(home);
  check("home: the program cards say the days and times are to be announced", homeWords.includes(`Ages 7–17 · ${TIMES_TO_BE_ANNOUNCED}`) && homeWords.includes(`16 and up · ${TIMES_TO_BE_ANNOUNCED}`));
  check("home: Where we train names the city and how a group's place is set, and no club", homeWords.includes(`Where we train ${WHERE_WE_TRAIN_CITY} ${WHERE_WE_TRAIN_LINE}`) && !home.includes(CLUB.name) && !home.includes("google.com/maps"));
  check("home: no fall club, day or class time anywhere on the page", !FALL.test(homeWords), homeWords.match(FALL)?.[0]);

  for (const slug of ["youth-programs", "bootcamps", "private-lessons"]) {
    const page = words(render(await ProgramDetailPage({ params: Promise.resolve({ slug }) })));
    const fixed = slug !== "private-lessons";
    // Re-pinned for backlog #76: each card says its location is to be
    // announced, so the top of the page says it no second time, and Private
    // Lessons, with no card and a place set with the player, not at all. The
    // phone's line of days and times, then the price, left too: the cards
    // under it say both.
    check(
      fixed
        ? `/programs/${slug} with no open block: the location to be announced on each card and nowhere else, the schedule line says the days and times are, and the heading names no day`
        : `/programs/${slug}: no place named, and none to be announced`,
      (page.match(new RegExp(PLACE_TO_BE_ANNOUNCED, "g")) ?? []).length === groupsForProgram(slug).filter((g) => g.status !== "arranged").length &&
        !page.includes(CLUB.name) &&
        !WEEKDAY.test(page) &&
        (!fixed || (page.includes(`${LENGTH_LEAD} · ${TIMES_TO_BE_ANNOUNCED}`) && !page.includes(`${TIMES_TO_BE_ANNOUNCED} · $`) && /Three groups Pick a group/.test(page))),
      page.slice(0, 600)
    );
    // Re-pinned for backlog #76: the paragraph says nothing about dates or
    // class times, so it can promise none over cards that read Dates coming
    // soon.
    if (fixed) {
      check(
        `/programs/${slug} with no open block: the paragraph leaves the dates and class times to the cards, which read Dates coming soon`,
        page.includes(PARAGRAPH) && !page.includes(DATES_SENTENCE) && !page.includes("shows its dates and class times") && page.includes(DATES_COMING_SOON)
      );
    }
  }

  const catalogHtml = render(createElement(ProgramCatalogView, { programs: listedPrograms.map((p) => ({ slug: p.slug, title: p.title })), cards: planned, header: null, query: { location: null, age: null, tier: null }, onChange: () => {} }));
  const catalog = words(catalogHtml);
  check("/programs: no Location dropdown with nothing behind it, every card to be announced, and no fall club or day", !catalogHtml.includes(">Location</label>") && !catalog.includes("All locations") && (catalog.match(new RegExp(PLACE_TO_BE_ANNOUNCED, "g")) ?? []).length === bootcampGroups.length && !catalog.includes(CLUB.name) && !WEEKDAY.test(catalog));

  const locationsPage = words(render(await LocationsPage()));
  check("/locations: one place, Location to be announced in Toronto, and no club named", locationsPage.includes(`${PLACE_TO_BE_ANNOUNCED} ${WHERE_WE_TRAIN_CITY}`) && !locationsPage.includes(CLUB.name) && !locationsPage.includes("We train at one club right now") && !WEEKDAY.test(locationsPage));
  // Fix round: its list read "What runs here", at a place not named yet.
  check("…its groups listed as the groups with no location yet, never as what runs there", UNSET_PLACE_GROUPS_LABEL === "Groups with no location yet" && locationsPage.includes(`${PLACE_TO_BE_ANNOUNCED} ${WHERE_WE_TRAIN_CITY} ${UNSET_PLACE_GROUPS_LABEL} `) && !locationsPage.includes(PLACE_GROUPS_LABEL), locationsPage.slice(0, 400));

  // ── 2. A block's place ────────────────────────────────────────────────────
  console.log("2. A block the coach opens: its own place and its own times");
  const typed = block("typed", 'Downsview Park, court 3 <"north gate">', { levelMin: 1, levelMax: 1.5 });
  const named = block("named", "Newtonbrook Tennis Club, courts 1–2");
  const noNote = block("no-note", "", { levelMin: 4, levelMax: 4.5 });
  const cards = groupCards(programGroups, [typed, named, noNote]);
  const cardOf = (id: string) => cards.find((c) => c.block?.cohortId === id)!;
  const cardHtml = (id: string) => render(createElement(ProgramGroupCard, { group: cardOf(id).group, block: cardOf(id).block }));
  check("a typed note: the card shows it as typed, escaped, and no club", cardHtml("typed").includes(">Downsview Park, court 3 &lt;&quot;north gate&quot;&gt;</span></li>") && !cardHtml("typed").includes(CLUB.name) && cardOf("typed").group.locationId === null);
  check("a note naming a club on the list: the club's name on the card", cardHtml("named").includes(`>${CLUB.name}</span></li>`) && cardOf("named").group.locationId === CLUB.id && placeForCohort(named).kind === "club");
  check("no note: Location to be announced, never the default club", cardHtml("no-note").includes(`>${PLACE_TO_BE_ANNOUNCED}</span></li>`) && !cardHtml("no-note").includes(CLUB.name) && cardOf("no-note").group.locationId === null);
  check("each block keeps its own class days and times, as before", [typed, named, noNote].every((b) => cardHtml(b.id).includes(">Saturdays ") && cardHtml(b.id).includes(">12–1pm<")) && blockFacts(named).days === "Saturdays 12–1pm" && emailGroup(named).days === "Saturdays 12–1pm");
  check("the program page's place line: the club with its map link; a note as typed; none, to be announced", render(createElement(PlaceLine, { place: placeForCohort(named), mapLink: true })).includes(CLUB.mapsUrl.replace(/&/g, "&amp;")) && words(render(createElement(PlaceLine, { place: placeForCohort(typed), mapLink: true }))) === 'Downsview Park, court 3 <"north gate">' && !render(createElement(PlaceLine, { place: placeForCohort(typed), mapLink: true })).includes("google.com/maps") && words(render(createElement(PlaceLine, { place: placeForCohort(noNote) }))) === PLACE_TO_BE_ANNOUNCED);
  check("/programs: only the club a block names becomes a Location choice", catalogLocations(cards.map((c) => c.group)).map((l) => l.id).join() === CLUB.id);

  const inviteFor = (cohort: Cohort) =>
    buildCohortInviteEmail({
      participantName: "Sam Doe",
      tierNames: [],
      group: emailGroup(cohort),
      weeks: COHORT_WEEKS,
      priceCents: COHORT_TOTAL_CENTS,
      creditCents: 0,
      holdHours: 48,
      enrollUrl: "https://example.test/enroll/x?invite=t",
      locationLine: cohortWhereLine(cohort),
    });
  const typedInvite = inviteFor(typed);
  check("the invitation: a typed note as typed in the text, escaped in the HTML", typedInvite.text.includes('Where:    Downsview Park, court 3 <"north gate">') && typedInvite.html.includes("Downsview Park, court 3 &lt;&quot;north gate&quot;&gt;") && !typedInvite.html.includes('<"north gate">'));
  check("…a note naming the club: the club on one line", inviteFor(named).text.includes(`Where:    ${CLUB.name}, ${CLUB.area}`));
  const noNoteInvite = inviteFor(noNote);
  check("…no note: to be announced, and when we confirm it, never the club", noNoteInvite.text.includes(`Where:    ${UNSET_PLACE_VALUE}. ${UNSET_PLACE_NEXT_STEP}`) && !noNoteInvite.text.includes(CLUB.name) && !noNoteInvite.html.includes(CLUB.name));
  check("…and the invitation still names the block's own days", noNoteInvite.text.includes("Saturdays 12–1pm"));

  const wizard = read("src/app/enroll/[cohortId]/EnrollWizard.tsx");
  const confirmed = read("src/app/enroll/[cohortId]/confirmed/page.tsx");
  check("the sign-up page and its confirmation read the block's own place, never a default", wizard.includes("const place = placeForCohort(cohort);") && confirmed.includes("const place = placeForCohort(cohort);") && !wizard.includes("locationForCohort") && !confirmed.includes("locationForCohort") && wizard.includes("{UNSET_PLACE_NEXT_STEP}"));
  check("the dashboard's group card reads the block's own place", read("src/app/dashboard/DashboardView.tsx").includes("placeForCohort(group.cohort)"));
  check("no source falls back to a default club any more", !/defaultLocation/.test(["src/content/locations.ts", "src/lib/groupBlocks.ts", "src/lib/programFilters.ts", "src/lib/quizStatus.ts"].map(read).join("\n")));

  setCohortRows([row("named-row", "newtonbrook"), row("typed-row", "Downsview Park, court 3", { level_min: 1, level_max: 1.5 })]);
  const placedLocations = words(render(await LocationsPage()));
  check("/locations with blocks: the club's card, the typed place's card, then Location to be announced", placedLocations.indexOf(CLUB.name) > 0 && placedLocations.indexOf(CLUB.name) < placedLocations.indexOf("Downsview Park, court 3") && placedLocations.indexOf("Downsview Park, court 3") < placedLocations.indexOf(PLACE_TO_BE_ANNOUNCED));
  check(
    "…each place's card lists What runs here, and the card with none Groups with no location yet, last",
    (placedLocations.match(new RegExp(PLACE_GROUPS_LABEL, "g")) ?? []).length === 2 &&
      (placedLocations.match(new RegExp(UNSET_PLACE_GROUPS_LABEL, "g")) ?? []).length === 1 &&
      placedLocations.indexOf("Downsview Park, court 3") < placedLocations.lastIndexOf(PLACE_GROUPS_LABEL) &&
      placedLocations.lastIndexOf(PLACE_GROUPS_LABEL) < placedLocations.indexOf(UNSET_PLACE_GROUPS_LABEL)
  );
  const adultHtml = render(await ProgramDetailPage({ params: Promise.resolve({ slug: "bootcamps" }) }));
  const adultPage = words(adultHtml);
  // Re-pinned for backlog #76: the top named the club and the typed place here, though one group has none yet. It names places only once every card has one, as the schedule line names days (test-groups-first.ts pins both sides); until then each card says its own.
  const adultTop = adultPage.slice(0, adultPage.indexOf(" groups Pick a group"));
  check("a program page with a block at the club and a group with no place yet: its top names no place, and its cards say the club, the typed place and to be announced", adultTop.includes("Adult Bootcamps") && [CLUB.name, "Google Maps", "Downsview Park", PLACE_TO_BE_ANNOUNCED].every((s) => !adultTop.includes(s)) && [CLUB.name, "Downsview Park, court 3", PLACE_TO_BE_ANNOUNCED].every((s) => adultPage.includes(s)), adultTop);
  /** Every CourseInstance in a page's Course markup. */
  const instancesOf = (html: string) => [jsonLdOf(html, "Course")?.hasCourseInstance].flat() as (Record<string, unknown> | undefined)[];
  // Fix round: the search description is the page's own schedule line.
  check(
    "…its paragraph the same with blocks open, and while only some cards have days, the schedule line and the search description are the length alone",
    adultPage.includes(PARAGRAPH) && !adultPage.includes(DATES_SENTENCE) && adultPage.includes(`${LENGTH_LEAD} `) && !adultPage.includes(`${LENGTH_LEAD} · `) && instancesOf(adultHtml).length > 0 && instancesOf(adultHtml).every((i) => i?.description === LENGTH_LEAD),
    JSON.stringify(instancesOf(adultHtml))
  );
  setCohortRows([row("named-row", "newtonbrook"), row("typed-row", "Downsview Park, court 3", { level_min: 1, level_max: 1.5 }), row("adv-row", null, { level_min: 4, level_max: 4.5 })]);
  const timedHtml = render(await ProgramDetailPage({ params: Promise.resolve({ slug: "bootcamps" }) }));
  const timedLine = `${LENGTH_LEAD} · Saturdays 12–1pm`;
  check(
    "every adult card with its days and times: the schedule line names them, and the search description is that line, never to be announced",
    words(timedHtml).includes(timedLine) && instancesOf(timedHtml).length > 0 && instancesOf(timedHtml).every((i) => i?.description === timedLine) && !JSON.stringify(jsonLdOf(timedHtml, "Course")).includes(TIMES_TO_BE_ANNOUNCED),
    JSON.stringify(instancesOf(timedHtml))
  );
  setCohortRows([]);

  // ── 3. An assessment slot ─────────────────────────────────────────────────
  console.log("3. An assessment slot: its own label, or the booking's true line");
  const booking = (locationLabel: string | null) =>
    buildBookingConfirmationEmail({ name: "Sam Doe", dateLabel: "Sat Dec 5", timeLabel: "10:20am", locationLabel });
  const flag = process.env.NEXT_PUBLIC_CLUB_GUEST_OK;
  delete process.env.NEXT_PUBLIC_CLUB_GUEST_OK;
  const labelled = booking("Court 4 <east>");
  check("a slot with a label: the email's Where reads it as typed, escaped in the HTML", labelled.text.includes("Where: Court 4 <east>") && labelled.html.includes("Court 4 &lt;east&gt;"));
  check("…and no club or club-membership line for a place that is not the club", !labelled.text.includes(CLUB.name) && !labelled.text.includes("club requirements"));
  const bare = booking(null);
  check("a slot with no label: the true line, and no club named", bare.text.includes("Where: We'll confirm the exact court with you before your slot.") && !bare.text.includes(CLUB.name) && !bare.html.includes(CLUB.name) && !bare.text.includes("club requirements"));
  const atClub = booking("Newtonbrook Tennis Club, court 2");
  check("a slot at the club: its label, and the club-membership line (neutral, D19)", atClub.text.includes("Where: Newtonbrook Tennis Club, court 2") && atClub.text.includes("Court details and any club requirements are confirmed in your booking email.") && atClub.html.includes("Court details and any club requirements"));
  process.env.NEXT_PUBLIC_CLUB_GUEST_OK = "false";
  // Re-pinned for backlog #48/#49: the variants read "$100 until November"; the fee is per season, with no month.
  check("the flag's variants name the club's season fee, with no month, so they show only for a slot at that club", booking("Newtonbrook Tennis Club, court 2").text.includes("$100 a season") && !/November|until/.test(membershipNoteFor({ id: MEMBERSHIP_CLUB_ID }) ?? "") && !booking("Court 4").text.includes("$100") && !booking(null).text.includes("$100") && MEMBERSHIP_CLUB_ID === CLUB.id && membershipNoteFor(null) === null);
  if (flag === undefined) delete process.env.NEXT_PUBLIC_CLUB_GUEST_OK;
  else process.env.NEXT_PUBLIC_CLUB_GUEST_OK = flag;
  check("the booking page and the dashboard show a slot's label only when there is one, and name no club", read("src/app/assessment/book/page.tsx").includes("{b.locationLabel && (") && read("src/lib/dashboardCalm.ts").includes('["20 minutes on court", b.locationLabel].filter(Boolean)') && read("src/lib/dashboardState.ts").includes("booking.locationLabel ? `, ${booking.locationLabel}` : \"\"") && !/locationForCohort|locations\b/.test(read("src/lib/assessments.ts")));
  check("/assessment shows no club-membership line: it names one club's season, and an assessment's place is its slot's", !read("src/app/assessment/page.tsx").includes("membershipNote"));

  // ── 4. The quiz ───────────────────────────────────────────────────────────
  console.log("4. The quiz matches by age and level, never by times");
  const base: IntakeFormSnapshot = { goals: [], programs: [], preferredLocationIds: [], availability: [] };
  const weeks = [[], ["weekday-evening"], ["weekend-morning", "weekend-afternoon"], ["weekday-morning", "weekday-afternoon", "weekday-evening", "weekend-morning", "weekend-afternoon"]];
  const players: IntakeFormSnapshot[] = [
    { ...base, who: "youth", ageBand: "junior", level: "new" },
    { ...base, who: "youth", ageBand: "teen", level: "rally" },
    { ...base, who: "youth", ageBand: "teen", level: "elite" },
    { ...base, who: "adult", ageBand: "adult", level: "new" },
    { ...base, who: "adult", ageBand: "adult", level: "competitive" },
    { ...base, who: "adult", ageBand: "adult" },
  ];
  const groupsOf = (form: IntakeFormSnapshot) => recommendPrograms(form).map((r) => `${r.program.id}:${r.groups.map((g) => g.id).join(",")}`).join("|");
  check("the same programs and groups for a player whatever week they give", players.every((p) => weeks.every((w) => groupsOf({ ...p, availability: w }) === groupsOf(p))));
  check("the match is by age and level: a junior beginner is the Beginner Junior Bootcamp first; an adult beginner, the Beginner Adult Bootcamp", recommendPrograms(players[0])[0].groups[0].id === "youth-7-10" && recommendPrograms(players[3])[0].groups.map((g) => g.id).join() === "adult-newer");
  const recs = players.flatMap((p) => recommendPrograms(p));
  check("no reason names a day, a weekend or a start", recs.every((r) => !WEEKDAY.test(r.reason) && !/weekend|\d:\d\d/i.test(r.reason)), recs.find((r) => WEEKDAY.test(r.reason) || /weekend|\d:\d\d/i.test(r.reason))?.reason);
  check("each group line on the result: the days and times to be announced, then the ages", recs.flatMap((r) => r.groups).filter((g) => g.status !== "arranged").every((g) => groupSummaryLine(g).startsWith(`${TIMES_TO_BE_ANNOUNCED} · Ages `)));
  const one = recommendPrograms(players[3])[0];
  check("one fitting group still reads Group and links to its card", matchGroupsLabel(one.groups) === "Group" && recommendationHref(one) === "/programs/bootcamps#adult-newer");
  check("the quiz-taker's links name no club, so no planned group is hidden", quizCatalogHref("junior", "new") === "/programs?age=junior&level=beginner" && rightGroupHref("teen") === "/programs?age=teen");
  check("a block's real days still count where they did: the signed-in lists show its card with its own days", signedInOpenCards(groupCards(programGroups, [named])).map((c) => c.block?.days).join() === "Saturdays 12–1pm");
  const intake = read("src/app/intake/page.tsx");
  check("the availability hint says the class days and times are not set, and the week runs Monday first", QUIZ_AVAILABILITY_HINT === "Class days and times aren't set yet." && intake.includes("{AVAILABILITY_HINT}") && !intake.includes("weekendFirst") && !intake.includes("Classes run on Saturdays and Sundays"));
  check("the Sheet row keeps its 29 columns (test-intake-row runs in npm test, untouched)", INTAKE_ALL_HEADERS.length === 29 && read("package.json").includes("npx tsx src/scripts/test-intake-row.ts"));

  // ── 5. Admin's season-end warning ─────────────────────────────────────────
  console.log("5. The season-end warning: only with a season end, for any season");
  // A sample block with a length of its own, whatever the setting says: from
  // Jan 9 its last class is Feb 13, and two make-up weeks run to Feb 27.
  const form = { startDate: "2027-01-09", weeks: 6, slots: [{ day: "Sat" as const, start: "12:00", end: "13:00" }], makeupMaxWeeks: 2 };
  check("no season end set: no default, and no warning however long the make-ups run", seasonEndFrom(undefined) === null && seasonEndFrom("") === null && seasonEndFrom("  ") === null && seasonEndFrom("soon") === null && seasonEndWarning({ ...form, seasonEndDate: null }) === null);
  const warning = seasonEndWarning({ ...form, seasonEndDate: seasonEndFrom("2027-02-20") });
  check("a season end before the make-ups end: the warning, in words for any season", warning === "Make-ups could run to Feb 27, past the season's end on Feb 20. Consider an earlier start." && !/outdoor|fall|winter|summer|spring/i.test(warning ?? ""), warning ?? "none");
  check("a season end after them: no warning", seasonEndWarning({ ...form, seasonEndDate: "2027-03-31" }) === null && seasonEndWarning({ ...form, startDate: "", seasonEndDate: "2027-01-01" }) === null);
  const adminPage = read("src/app/admin/cohorts/page.tsx");
  const adminClient = read("src/app/admin/cohorts/AdminCohortsClient.tsx");
  check("the admin page reads the season end only as set, with no fall default, and the form reads the one rule", adminPage.includes("seasonEndFrom(process.env.SEASON_END_DATE)") && !adminPage.includes("2026-11-15") && adminClient.includes("seasonEndWarning({") && !adminClient.includes("outdoor season"));

  // ── 6. The fall lines, and structured data ────────────────────────────────
  console.log("6. The fall lines are gone; structured data names no club while none is set");
  const legend = words(render(createElement(AvailabilityHoursLegend)));
  check("the hours legend carries no season line", legend === "Morning 8am–12pm Afternoon 12–4pm Evening 4–8pm" && !("EVENING_FALL_NOTE" in availability), legend);
  check("no visible fall line is left in the app's code", !/Outdoor evenings end at dark|outdoor season/i.test(["src/lib/availability.ts", "src/components/ui/AvailabilityGrid.tsx", "src/app/admin/cohorts/AdminCohortsClient.tsx"].map(read).join("\n").replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "")));
  const org = JSON.stringify(organizationJsonLd());
  check("the Organization names the city and no club", org.includes('"Toronto"') && !org.includes(CLUB.name) && !org.includes('"Place"'));
  const youthCourse = courseJsonLd(listedPrograms[0]);
  check("a Course names no club while no block is at one, and no day or time", !!youthCourse && !JSON.stringify(youthCourse).includes(CLUB.name) && !JSON.stringify(youthCourse).includes('"Place"') && !WEEKDAY.test(JSON.stringify(youthCourse)));
  check("…and the club, as a Place with no street address, where an open block trains at it", JSON.stringify(courseJsonLd(listedPrograms[0], [CLUB])).includes(`"location":{"@type":"Place","name":"${CLUB.name}"`) && !JSON.stringify(courseJsonLd(listedPrograms[0], [CLUB])).includes("streetAddress"));

  // ── 7. The fix round: admin's location fields; a chosen club ──────────────
  console.log("7. Admin's location fields say who sees them; a chosen club keeps private lessons");
  const cohortForm = read("src/app/admin/cohorts/AdminCohortsClient.tsx");
  const slotForm = read("src/app/admin/assessments/AdminAssessmentsClient.tsx");
  /** A form's location hint and helper, as its constants say them. */
  const hintOf = (src: string) => /const LOCATION_PLACEHOLDER = "([^"]*)";/.exec(src)?.[1];
  const helpOf = (src: string) =>
    (/const LOCATION_HELP =\s*(?:`([^`]*)`|"([^"]*)");/.exec(src) ?? []).slice(1).find(Boolean)?.replace(/\$\{PLACE_TO_BE_ANNOUNCED\}/, PLACE_TO_BE_ANNOUNCED);
  check(
    "a new block's location note asks for a club or place, and says who sees it and what the card reads with none",
    hintOf(cohortForm) === "Club or place, e.g. Newtonbrook" &&
      helpOf(cohortForm) === `Players and parents see this on the group's card, its sign-up page and their invitation. If you leave it empty, the card reads "${PLACE_TO_BE_ANNOUNCED}".` &&
      !cohortForm.includes("Court / meeting details"),
    String(helpOf(cohortForm))
  );
  check(
    "…the helper tied to its field, under it, in the labels' size and colour",
    /id="new-cohort-location"[\s\S]{0,200}placeholder=\{LOCATION_PLACEHOLDER\}\s*aria-describedby="new-cohort-location-help"/.test(cohortForm) &&
      cohortForm.includes('<p id="new-cohort-location-help" className="mt-1 text-xs text-white/60">\n          {LOCATION_HELP}\n        </p>')
  );
  check(
    "an assessment slot's location note: the same hint, and where players and parents see it",
    hintOf(slotForm) === "Club or place, e.g. Newtonbrook" &&
      helpOf(slotForm) === "Players and parents see this on the booking page and in their booking email." &&
      /id="block-location"[\s\S]{0,200}placeholder=\{LOCATION_PLACEHOLDER\}\s*aria-describedby="block-location-help"/.test(slotForm) &&
      slotForm.includes('<p id="block-location-help" className="mt-1 text-xs text-white/60">\n          {LOCATION_HELP}\n        </p>') &&
      !slotForm.includes("Court / meeting details"),
    String(helpOf(slotForm))
  );
  // The catalog says a group booked by arrangement is always listed;
  // choosing a club dropped private lessons until the fix round.
  const clubGroups = groupCards(programGroups, [named]).map((c) => c.group);
  const listedAtClub = filterGroups(clubGroups, effectiveCatalogQuery({ ...EMPTY_QUERY, location: CLUB }, catalogLocations(clubGroups)));
  check(
    "choosing the club lists its block's group and private lessons, and no group with no place yet",
    listedAtClub.map((g) => g.id).join() === "adult-intermediate,private-lessons",
    listedAtClub.map((g) => g.id).join()
  );

  // ── Wiring ────────────────────────────────────────────────────────────────
  console.log("Wiring");
  check("npm test runs this file", read("package.json").includes("npx tsx src/scripts/test-winter-place-and-times.ts"));

  if (failed > 0) {
    console.log(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll winter place-and-times checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
