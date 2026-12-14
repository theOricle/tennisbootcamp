// Run from project root: npx tsx src/scripts/test-locations.ts
//
// Pins where we train. Audit item N (owner, 2026-10-12: "Right now we are
// only at Newtonbrook Tennis Club in North York") named one club everywhere;
// backlog #111 (owner, 2026-11-30: the club is not decided, and only a group
// the coach opens shows a place) retired that: no group trains at a club by
// default.
//   1. the clubs we know by name: a name, an area and a Google Maps search
//      link, and nothing the owner has not given (no street address, hours
//      or court counts); no group carries one, and there is no default;
//   2. a block's place: the club its note names, else the note as typed,
//      else to be announced, never a default club (the invitation's Where
//      line too);
//   3. the catalog query: no club is preselected; the Location dropdown
//      offers only the clubs open blocks name and is not drawn while there
//      is none; an old link to a club no group trains at lists every group;
//   4. the surfaces: group cards and program pages read the block's place
//      (to be announced with none), home's "Where we train" names the city
//      and how a place is set, /locations lists one card per place, the
//      enroll summary and its confirmation show the block's place first, and
//      the dashboard's group card names it;
//   5. the stand-ins stay gone, and the club-membership line (D19) shows
//      only for a place that is the club it describes.
// Exits non-zero on any failure.

// First: /locations reads the open blocks through a server-only module (backlog #99),
// and through the stand-in database client, never the real one (backlog #100).
import "./stub-server-only";
import { setCohortRows } from "./stub-cohort-reads";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  LOCATIONS_LEAD,
  PLACE_TO_BE_ANNOUNCED,
  UNSET_PLACE_NEXT_STEP,
  UNSET_PLACE_VALUE,
  WHERE_WE_TRAIN_CITY,
  WHERE_WE_TRAIN_LINE,
  locationById,
  locationForCohort,
  locationLine,
  locations,
  mapsSearchUrl,
  placeForCohort,
  placeName,
} from "../content/locations";
import { COHORT_TOTAL_CENTS, COHORT_WEEKS, listedPrograms, programGroups } from "../content/programs";
import { JOIN_CTA_LABEL } from "../lib/mainAction";
import { CLOSING_NO_DATES_HEADING, CLOSING_OPEN_HEADING } from "../components/sections/JoinClosing";
import { cohortWhereLine } from "../lib/locationCatalog";
import {
  EMPTY_QUERY,
  catalogHref,
  catalogLocations,
  catalogQueryString,
  clearFilters,
  effectiveCatalogQuery,
  filterGroups,
  initialCatalogQuery,
  isEmptyQuery,
  locationQueryFor,
  parseCatalogQuery,
} from "../lib/programFilters";
import { MEMBERSHIP_CLUB_ID, membershipNoteFor } from "../lib/membership";
import { buildCohortInviteEmail } from "../lib/emailBodies";
import { groupCards, type GroupCard } from "../lib/groupBlocks";
import { todayIso } from "../lib/cohortVisibility";
import type { CohortRow } from "../lib/cohortsDb";
import { NAV_LINKS, FOOTER_GROUPS } from "../content/site";
import sitemap from "../app/sitemap";
import { LocationBlock, LocationLine, PlaceLine } from "../components/locations/LocationLine";
import { ProgramCatalogView } from "../components/sections/ProgramCatalog";
import { ProgramGroupCard } from "../components/sections/ProgramGroupCard";
import { WhereAndWho } from "../components/sections/WhereAndWho";
import { coaches } from "../content/coaches";
import LocationsPage from "../app/locations/page";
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
const render = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const at = (hay: string, needle: string) => hay.indexOf(needle);
const params = (s: string) => new URLSearchParams(s);
const words = (html: string) => html.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

const NAME = "Newtonbrook Tennis Club";
const AREA = "North York, Toronto";
const MAPS = "https://www.google.com/maps/search/?api=1&query=Newtonbrook%20Tennis%20Club%20North%20York";

/** A block the coach could open (fictional), on Saturdays at noon, with this location note. */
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

// ── 1. The data ─────────────────────────────────────────────────────────────
console.log("The clubs we know by name (owner, 2026-10-12)");
const club = locationById("newtonbrook");
check("one club on the list: Newtonbrook Tennis Club", locations.length === 1 && club?.name === NAME);
check("its area is North York, Toronto", club?.area === AREA && club?.locality === "North York" && club?.region === "ON" && club?.country === "CA");
check("the map link is a Google Maps search for the club, no address", club?.mapsUrl === MAPS && mapsSearchUrl("Newtonbrook Tennis Club North York") === MAPS);
check(
  "nothing the owner has not given: no address, hours, courts, phone or website",
  locations.every((l) => Object.keys(l).every((k) => ["id", "name", "area", "locality", "region", "country", "mapsUrl"].includes(k)))
);
check("locationLine is name, then area", club !== undefined && locationLine(club) === `${NAME}, ${AREA}`);
console.log("No group trains at a club by default (owner, 2026-11-30)");
const locationsSrc = read("src/content/locations.ts");
check("there is no default club any more", !/export function defaultLocation/.test(locationsSrc) && !locationsSrc.includes("defaultLocation()"));
check("no planned group carries a club, a day or a time", programGroups.every((g) => g.locationId === null && g.day === null && g.start === null && g.end === null));
check("the dropdown has no club to offer from the lineup", catalogLocations(programGroups).length === 0);

// ── 2. A block's place ──────────────────────────────────────────────────────
console.log("Where a block trains: its own note, never a default");
check("no note: no club, and the place is to be announced", locationForCohort({ locationId: "" }) === null && placeForCohort({ locationId: "  " }).kind === "unset" && placeName(placeForCohort({ locationId: "" })) === PLACE_TO_BE_ANNOUNCED);
check("a note naming the club picks it, by name or id", locationForCohort({ locationId: "Newtonbrook, court 3" })?.id === "newtonbrook" && locationForCohort({ locationId: "newtonbrook" })?.id === "newtonbrook" && placeForCohort({ locationId: "Newtonbrook Tennis Club" }).kind === "club");
check("a note naming no club on the list is the place as typed, never the club", locationForCohort({ locationId: "Court 2, meet at the gate" }) === null && JSON.stringify(placeForCohort({ locationId: " Court 2, meet at the gate " })) === JSON.stringify({ kind: "note", text: "Court 2, meet at the gate" }));
check("the invitation's Where line: the club's line, the note as typed, or to be announced with when we confirm it", cohortWhereLine({ locationId: "Newtonbrook, court 3" }) === `${NAME}, ${AREA}` && cohortWhereLine({ locationId: "Court 2, meet at the gate" }) === "Court 2, meet at the gate" && cohortWhereLine({ locationId: "" }) === `${UNSET_PLACE_VALUE}. ${UNSET_PLACE_NEXT_STEP}`);
check("…in plain words, never TBD", !/\bTBD\b|\bTBA\b/i.test([PLACE_TO_BE_ANNOUNCED, UNSET_PLACE_VALUE, UNSET_PLACE_NEXT_STEP].join(" ")));

// ── 3. The catalog query ────────────────────────────────────────────────────
console.log("The catalog query: no club preselected");
check("?location= is read", parseCatalogQuery(params("location=newtonbrook")).location?.id === "newtonbrook" && locationQueryFor("Newtonbrook")?.id === "newtonbrook");
check("no or unknown location reads as every location", parseCatalogQuery(params("")).location === null && parseCatalogQuery(params("location=nowhere")).location === null);
check("the first view is every location, no filter, and /programs is its link", initialCatalogQuery().location === null && isEmptyQuery(initialCatalogQuery()) && catalogHref(initialCatalogQuery()) === "/programs");
check("a chosen club is kept in the URL", catalogQueryString(parseCatalogQuery(params("location=newtonbrook&age=14"))) === "location=newtonbrook&age=14");
check("the location is a choice, not a filter", isEmptyQuery(parseCatalogQuery(params("location=newtonbrook"))));
const chosen = parseCatalogQuery(params("location=newtonbrook&age=14&level=intermediate"));
const cleared = clearFilters(chosen);
check("Clear filters keeps the location", cleared.location?.id === "newtonbrook" && cleared.age === null && cleared.tier === null);
const clubCards = groupCards(programGroups, [block("int-club", "Newtonbrook Tennis Club")]);
const clubGroups = clubCards.map((c) => c.group);
check("an open block that names the club puts it in the dropdown, once", catalogLocations(clubGroups).map((l) => l.id).join() === "newtonbrook");
// Re-pinned for backlog #111 (fix round): choosing the club dropped private
// lessons, though the catalog says a group booked by arrangement is always
// listed; it takes every location, as it takes every age and level.
check(
  "choosing the club lists the groups at it and private lessons; every location lists every group",
  filterGroups(clubGroups, effectiveCatalogQuery(chosen, catalogLocations(clubGroups))).map((g) => g.id).join() === "private-lessons" &&
    filterGroups(clubGroups, effectiveCatalogQuery({ ...EMPTY_QUERY, location: club ?? null }, catalogLocations(clubGroups))).map((g) => g.name).join() === "Intermediate Adult Bootcamp,One-to-one coaching" &&
    filterGroups(clubGroups, EMPTY_QUERY).length === clubGroups.length,
  filterGroups(clubGroups, effectiveCatalogQuery({ ...EMPTY_QUERY, location: club ?? null }, catalogLocations(clubGroups))).map((g) => g.name).join()
);
check(
  "an old link to a club no group trains at lists every group, never none",
  effectiveCatalogQuery(chosen, []).location === null && filterGroups(programGroups, effectiveCatalogQuery({ ...EMPTY_QUERY, location: club ?? null }, catalogLocations(programGroups))).length === programGroups.length
);

// ── 4. The surfaces ─────────────────────────────────────────────────────────
console.log("/programs: the Location dropdown only once a block names a club");
const catalogPrograms = listedPrograms.map((p) => ({ slug: p.slug, title: p.title }));
const catalogView = (cards: GroupCard[], query = initialCatalogQuery()) =>
  render(createElement(ProgramCatalogView, { programs: catalogPrograms, cards, header: null, query, onChange: () => {} }));
const planned = catalogView(groupCards(programGroups, []));
check("no open block names a club: no Location dropdown, Age and Level only", !planned.includes(">Location</label>") && (planned.match(/<select /g) ?? []).length === 2 && !planned.includes("All locations") && !planned.includes(NAME));
check("each dropdown is tied to its label, in a fieldset with a legend", (planned.match(/<label for="/g) ?? []).length === 2 && [...planned.matchAll(/<label for="([^"]+)"/g)].every(([, id]) => planned.includes(`<select id="${id}"`)) && planned.includes('<legend class="sr-only">Filter the groups</legend>'));
const withClub = catalogView(clubCards);
check("with a block at the club: the Location first, All locations chosen, then the club and its area", at(withClub, ">Location</label>") > 0 && at(withClub, ">Location</label>") < at(withClub, ">Player&#x27;s age</label>") && withClub.includes(`<option value="" selected="">All locations</option><option value="newtonbrook">${NAME} · North York</option>`) && (withClub.match(/<select /g) ?? []).length === 3);
check("…and the club chosen from a link, while a block trains there", catalogView(clubCards, parseCatalogQuery(params("location=newtonbrook"))).includes(`<option value="newtonbrook" selected="">${NAME} · North York</option>`));
const clubChosen = catalogView(clubCards, parseCatalogQuery(params("location=newtonbrook")));
check("…which lists the block's group and the private lessons row, and no group with no place yet", clubChosen.includes(">Intermediate Adult Bootcamp</h3>") && clubChosen.includes('id="private-lessons"') && clubChosen.includes(">Ask about lessons</a>") && !clubChosen.includes(">Beginner Junior Bootcamp</h3>") && (clubChosen.match(/<article /g) ?? []).length === 2);
check("no map link in the band", !withClub.includes("google.com/maps") && !planned.includes("google.com/maps"));
const catalogSrc = read("src/components/sections/ProgramCatalog.tsx");
check("the catalog clears filters but keeps the location, starts on every location, and offers the clubs the cards name", catalogSrc.includes("onChange(clearFilters(applied))") && !catalogSrc.includes("onChange(EMPTY_QUERY)") && catalogSrc.includes("query={initialCatalogQuery()}") && catalogSrc.includes("const offered = catalogLocations(groups);") && catalogSrc.includes('<option value="">All locations</option>') && !catalogSrc.includes("locations.length > 1"));
check("the dropdown writes the same ?location= the catalog reads, in Suspense, with replaceState", catalogSrc.includes("location: locationQueryFor(e.target.value)") && catalogSrc.includes("useSearchParams()") && catalogSrc.includes("<Suspense") && catalogSrc.includes("window.history.replaceState(null"));
const programsPage = read("src/app/programs/page.tsx");
check("/programs: no location section of its own, the catalog carries the dropdown", !programsPage.includes("LocationChoice") && programsPage.includes("<ProgramCatalog"));

console.log("Group cards: the block's place, or to be announced");
const plannedCard = render(createElement(ProgramGroupCard, { group: programGroups[0] }));
check("a planned group: the where line reads Location to be announced, a plain line with a pin and no label", plannedCard.includes(`>${PLACE_TO_BE_ANNOUNCED}</span></li>`) && !plannedCard.includes(NAME) && !plannedCard.includes(">Where<") && !plannedCard.includes("<dt"));
const [noteCard, clubCard, unsetCard] = groupCards(programGroups, [
  block("noted", "Court 2, <meet> at the gate", { levelMin: 1, levelMax: 1.5 }),
  block("club", "newtonbrook"),
  block("unset", "", { levelMin: 4, levelMax: 4.5 }),
]).filter((c) => c.block !== null);
const html = (card: GroupCard) => render(createElement(ProgramGroupCard, { group: card.group, block: card.block }));
check("a block with a typed note: the note as typed, escaped", html(noteCard).includes(">Court 2, &lt;meet&gt; at the gate</span></li>") && !html(noteCard).includes(NAME));
check("a block whose note names the club: the club's name, and the area left to the page", html(clubCard).includes(`>${NAME}</span></li>`) && !html(clubCard).includes("North York"));
check("a block with no note: Location to be announced, never the club", html(unsetCard).includes(`>${PLACE_TO_BE_ANNOUNCED}</span></li>`) && !html(unsetCard).includes(NAME));
check("where sits after when and before the price, and the card keeps one link (no map link on a card)", at(html(clubCard), ">12–1pm") < at(html(clubCard), `>${NAME}</span></li>`) && (html(clubCard).match(/<a /g) ?? []).length === 1 && !html(clubCard).includes("google.com/maps"));

console.log("Program pages: the place their blocks name");
const line = render(createElement(LocationLine, { location: club!, mapLink: true }));
check("LocationLine: name · area · map link", line.includes(`>${NAME}</span>`) && line.includes(`</span>${AREA}</span>`) && line.includes("Open in Google Maps"));
check("PlaceLine: a club with its map link; a note as typed; none, Location to be announced", render(createElement(PlaceLine, { place: placeForCohort({ locationId: "newtonbrook" }), mapLink: true })) === render(createElement(LocationLine, { location: club!, mapLink: true })) && words(render(createElement(PlaceLine, { place: placeForCohort({ locationId: "Downsview Park" }), mapLink: true }))) === "Downsview Park" && words(render(createElement(PlaceLine, { place: placeForCohort({ locationId: "" }) }))) === PLACE_TO_BE_ANNOUNCED);
const detail = read("src/app/programs/[slug]/page.tsx");
// Re-pinned for backlog #76: the top names places only once every card has one. It also read "Location to be announced", which every card without one says.
check("program pages read the places from their cards, never the lineup, and name them at the top only once every card has one", detail.includes('const places = cardsPlaces(cards).filter((place) => place.kind !== "unset");') && detail.includes('const topPlaces = cards.every((card) => cardPlace(card).kind !== "unset") ? places : [];') && /\{topPlaces\.map\(\(place\) => \(\s*<PlaceLine key=\{placeKey\(place\)\} place=\{place\} mapLink/.test(detail) && (detail.match(/<PlaceLine /g) ?? []).length === 1 && !detail.includes("PLACE_UNSET") && !detail.includes("locationsForProgram") && !detail.includes("VENUE_LINE"));
check("no club-membership line on a program page (the sign-up page shows it beside a club it describes)", !detail.includes("membershipNote"));

console.log("Home: Where we train, true either way");
const home = read("src/app/page.tsx");
check("the home page renders where and who after the programs and the joining steps", home.includes("<WhereAndWho />") && at(home, "<ProgramsGrid") < at(home, "<WhereAndWho />") && at(home, "<HowJoiningWorks") < at(home, "<WhereAndWho />"));
const section = render(createElement(WhereAndWho));
check("a labelled section headed Where we train", section.includes('<section aria-labelledby="where-we-train"') && /<h2 id="where-we-train"[^>]*>.*Where we train<\/h2>/.test(section));
check("the city, then how a group's place is set: no club, no area and no map link", section.includes(`>${WHERE_WE_TRAIN_CITY}</p>`) && WHERE_WE_TRAIN_CITY === "Toronto" && section.includes(`>${WHERE_WE_TRAIN_LINE.replace(/'/g, "&#x27;")}</p>`) && !section.includes(NAME) && !section.includes("North York") && !section.includes("google.com/maps"));
check("no boxes: hairlines only", !section.includes("rounded-2xl") && !section.includes("bg-white/"));
check("beside it, Coaching: the lead coach's name and title from coaches.ts, and the way to About", section.includes('<section aria-labelledby="coaching"') && section.includes(`>${coaches[0].name}</p>`) && section.includes(`>${coaches[0].role}</p>`) && /<a [^>]*href="\/about"[^>]*>About us/.test(section));
check("the component types no club and no coach: both come from content", !read("src/components/sections/WhereAndWho.tsx").includes("Newtonbrook") && read("src/components/sections/WhereAndWho.tsx").includes("{lead.name}") && read("src/components/sections/WhereAndWho.tsx").includes("{WHERE_WE_TRAIN_CITY}"));

// /locations reads the open blocks as /programs does (backlog #99), so it
// renders async: its checks run once it has rendered, at the end. The
// stand-in answers with the rows given (none by default; backlog #100: even
// where a database is configured).
const DAY = 86_400_000;
const addDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + days * DAY).toISOString().slice(0, 10);
function upcomingSaturday(): string {
  let iso = addDays(todayIso(), 21);
  while (new Date(`${iso}T12:00:00Z`).getUTCDay() !== 6) iso = addDays(iso, 1);
  return iso;
}
const row = (id: string, note: string | null): CohortRow => ({
  id,
  program_id: "bootcamps",
  label: `Sample ${id}`,
  level_min: 3,
  level_max: 3.5,
  location_label: note,
  start_date: upcomingSaturday(),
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
});

async function locationsPageChecks() {
  console.log("/locations: one card per place");
  setCohortRows([]);
  const page = render(await LocationsPage());
  const shown = words(page);
  check("an h1, Our Locations, and the lead that stays true either way", page.includes(">Our Locations</h1>") && shown.includes(LOCATIONS_LEAD));
  check("\"We train at one club right now\" is gone, and no club is named while none is set", !shown.includes("We train at one club right now") && !shown.includes("meets there") && !page.includes(NAME) && !page.includes("google.com/maps"));
  check("one card: Location to be announced, the city under it, every group listed in it", (page.match(/<section aria-labelledby="location-/g) ?? []).length === 1 && page.includes(`id="location-unset" class="mt-4 break-words text-2xl font-semibold tracking-tight text-white">${PLACE_TO_BE_ANNOUNCED}</h2>`) && page.includes(`>${WHERE_WE_TRAIN_CITY}</p>`) && programGroups.every((g) => page.includes(`>${g.name}</span>`)));
  check("what runs there, as each card says it: days and times to be announced, Dates coming soon, By arrangement", shown.includes("Days and times to be announced") && shown.includes("Dates coming soon") && shown.includes("By arrangement") && !/Saturdays|Sundays/.test(shown));
  // Re-pinned for backlog #115: the closing read "Groups are open to join."
  // with no block open; it says so only while one is (checked below, too).
  check("each program links to its page; Browse Programs to the whole catalog; the main action to close", listedPrograms.every((p) => page.includes(`href="/programs/${p.slug}"`)) && page.includes(">Browse Programs<") && page.includes('href="/programs"') && page.includes(`>${CLOSING_NO_DATES_HEADING}</h2>`) && !page.includes(`>${CLOSING_OPEN_HEADING}</h2>`) && page.includes(`>${JOIN_CTA_LABEL}</a>`) && JOIN_CTA_LABEL === "Join a bootcamp" && page.includes("Not sure which group?") && page.includes("Take the 2-minute quiz"));
  check("no club-membership line while no group trains at the club it describes", !shown.includes("club requirements") && !shown.includes("$100"));

  setCohortRows([row("at-club", "Newtonbrook Tennis Club, courts 1–2"), row("typed", "Downsview Park, court 3")]);
  const placed = render(await LocationsPage());
  const placedWords = words(placed);
  check("a block at the club: the club's card first, with its area and map link", placed.includes(`>${NAME}</h2>`) && placed.includes(`>${AREA}</p>`) && placed.includes(MAPS.replace(/&/g, "&amp;")) && at(placed, `>${NAME}</h2>`) < at(placed, ">Downsview Park, court 3</h2>") && at(placed, ">Downsview Park, court 3</h2>") < at(placed, `>${PLACE_TO_BE_ANNOUNCED}</h2>`));
  check("…its club-membership line on its own card (neutral, D19), and nowhere else", (placedWords.match(/Court details and any club requirements/g) ?? []).length === 1 && at(placed, "Court details and any club requirements") > at(placed, `>${NAME}</h2>`) && at(placed, "Court details and any club requirements") < at(placed, ">Downsview Park, court 3</h2>"));
  check("…its Browse Programs chooses the club; the others open the whole catalog", placed.includes('href="/programs?location=newtonbrook"'));
  check("a typed place: its own card, as typed, with no area and no map link of its own", (placed.match(/google\.com\/maps/g) ?? []).length === 1 && placed.includes(">Downsview Park, court 3</h2>"));
  check("the groups with no place yet stay under Location to be announced", placed.includes(`>${PLACE_TO_BE_ANNOUNCED}</h2>`) && (placed.match(/<section aria-labelledby="location-/g) ?? []).length === 3);
  check("…and with a block open, the closing says groups are open to join", placed.includes(`>${CLOSING_OPEN_HEADING}</h2>`) && !placed.includes(`>${CLOSING_NO_DATES_HEADING}</h2>`));
  setCohortRows([]);

  const locationsSrc = read("src/app/locations/page.tsx");
  check("its metadata: a canonical and a description under 155 characters, naming no club", locationsSrc.includes('alternates: { canonical: "/locations" }') && /LOCATIONS_META_DESCRIPTION =/.test(locationsSrc) && !locationsSrc.includes("Newtonbrook"));
  check("no street address, hours or courts on the page", !/\b(St|Ave|Rd|Blvd)\b\.?\s|\bhours\b/i.test(shown));
  // Owner, 2026-11-16: the top menu is Programs and About; Locations moved to the footer.
  check("Locations in the footer, beside Programs, and no longer in the top menu", FOOTER_GROUPS[0].links[1]?.href === "/locations" && FOOTER_GROUPS[0].links[1]?.label === "Locations" && !NAV_LINKS.some((l) => l.href === "/locations"));
  check("/locations in the sitemap", sitemap().some((e) => e.url.endsWith("/locations")));
}

console.log("Enrollment shows the block's place first");
const wizard = read("src/app/enroll/[cohortId]/EnrollWizard.tsx");
const summary = wizard.slice(at(wizard, "function OrderSummary("), at(wizard, "function RegistrantStep("));
check("the summary resolves the block's own place, never a default", summary.includes("const place = placeForCohort(cohort);") && !summary.includes("locationForCohort"));
// Re-pinned for backlog #88: the summary names the group by its card's name (it read the program's title).
check("the Location box is the first fact, before the plate and the group", at(summary, ">Location</p>") > 0 && at(summary, ">Location</p>") < at(summary, "<ProgramPlate") && at(summary, ">Location</p>") < at(summary, "{group?.name ?? program?.title ?? cohort.programId}"));
check("a club: its name, area and map link; a note as typed; none, To be announced and when we confirm it", summary.includes("{place.location.name}") && summary.includes("{place.location.area}") && summary.includes("<MapLink location={place.location}") && summary.includes('{place.kind === "note" ? place.text : UNSET_PLACE_VALUE}') && summary.includes("{UNSET_PLACE_NEXT_STEP}"));
check(
  "the club-membership line sits under the Location box, before the plate, only for a club it describes (D19)",
  summary.includes('const membership = place.kind === "club" ? membershipNoteFor(place.location) : null;') && at(summary, "{membership &&") > at(summary, "<MapLink location={place.location}") && at(summary, "{membership &&") < at(summary, "<ProgramPlate")
);
const confirmed = read("src/app/enroll/[cohortId]/confirmed/page.tsx");
// Re-pinned for backlog #88: the row after it names the group (it read "Program", then "Cohort").
check("the confirmation lists the Location first: the club, the note, or To be announced", at(confirmed, ">Location</span>") > 0 && at(confirmed, ">Location</span>") < at(confirmed, ">Group</span>") && confirmed.includes("{place.location.name}") && confirmed.includes('{place.kind === "note" ? place.text : UNSET_PLACE_VALUE}') && !confirmed.includes("locationForCohort"));
const locationBlock = render(createElement(LocationBlock, { location: club! }));
check("the location block: name, area, a 44px map link", locationBlock.includes(`>${NAME}</p>`) && locationBlock.includes(`>${AREA}</p>`) && locationBlock.includes("min-h-[44px]"));
// Backlog #105: the "Where we train" card left the dashboard; each group's card names its place.
const dashboard = read("src/app/dashboard/DashboardView.tsx");
check("the dashboard names the block's own place on each group's card", dashboard.includes("const place = group.cohort ? placeForCohort(group.cohort) : null;") && dashboard.includes("{placeName(place)}") && !dashboard.includes("locationForCohort") && !dashboard.includes("Where we train") && !read("src/app/dashboard/DashboardStates.tsx").includes("Where we train"));

// ── 5. The stand-ins and the club-membership line ───────────────────────────
console.log("No venue stand-ins; the club-membership line only for its club");
const sources = [
  "src/app/programs/[slug]/page.tsx",
  "src/app/enroll/[cohortId]/EnrollWizard.tsx",
  "src/app/enroll/[cohortId]/confirmed/page.tsx",
  "src/app/dashboard/DashboardView.tsx",
  "src/app/dashboard/page.tsx",
  "src/lib/membership.ts",
];
check("VENUE_LINE is gone from every surface and from membership.ts", sources.every((f) => !read(f).includes("VENUE_LINE")));
{
  const flag = process.env.NEXT_PUBLIC_CLUB_GUEST_OK;
  delete process.env.NEXT_PUBLIC_CLUB_GUEST_OK;
  check(
    "the club-membership line is unchanged and neutral (D19, locked), for the club it describes",
    MEMBERSHIP_CLUB_ID === "newtonbrook" && membershipNoteFor(club) === "Court details and any club requirements are confirmed in your booking email."
  );
  check("…and for any other place, or none, there is no line", membershipNoteFor(null) === null && membershipNoteFor(undefined) === null && membershipNoteFor({ id: "elsewhere" }) === null && membershipNoteFor(locationForCohort({ locationId: "Downsview Park" })) === null);
  process.env.NEXT_PUBLIC_CLUB_GUEST_OK = "true";
  // Re-pinned for backlog #48/#49: the variants read "$100 until November"; the fee is per season, with no month.
  check("the flag's variants name the club's season fee, with no month, so they too show only for that club", (membershipNoteFor(club) ?? "").includes("$100 a season") && !/November|until/.test(membershipNoteFor(club) ?? "") && membershipNoteFor({ id: "elsewhere" }) === null);
  if (flag === undefined) delete process.env.NEXT_PUBLIC_CLUB_GUEST_OK;
  else process.env.NEXT_PUBLIC_CLUB_GUEST_OK = flag;
}
const invite = (locationLine?: string) =>
  buildCohortInviteEmail({
    participantName: "Alex Doe",
    tierNames: ["Intermediate"],
    group: { name: "Intermediate Adult Bootcamp", days: "Sundays 5–6pm", dates: "Oct 18 – Nov 22" },
    weeks: 6,
    priceCents: 21000,
    creditCents: 0,
    holdHours: 48,
    enrollUrl: "https://example.test/enroll/x?invite=t",
    locationLine,
  });
const atClub = invite(cohortWhereLine({ locationId: "Newtonbrook, court 3" }));
check("an invitation to a block at the club names it (HTML and text)", atClub.html.includes(`${NAME}, ${AREA}`) && atClub.text.includes(`Where:    ${NAME}, ${AREA}`));
const unset = invite();
const unsetWhere = `${UNSET_PLACE_VALUE}. ${UNSET_PLACE_NEXT_STEP}`;
check("an invitation with no place: to be announced, and when we confirm it, never the club", unset.text.includes(`Where:    ${unsetWhere}`) && unset.html.includes(unsetWhere.replace(/'/g, "&#39;")) && !unset.html.includes(NAME) && !unset.text.includes(NAME));
check("the invitation no longer defers the venue to another email", !atClub.html.includes("Court details are confirmed") && !atClub.text.includes("Court details are confirmed"));
check("the admin action passes the cohort's place", read("src/lib/cohortActions.ts").includes("locationLine: cohortWhereLine(cohort),"));

locationsPageChecks()
  .catch((err) => check("/locations renders", false, err instanceof Error ? err.message : String(err)))
  .then(() => {
    // ── Wiring ──────────────────────────────────────────────────────────────
    console.log("Wiring");
    const pkg = JSON.parse(read("package.json")) as { scripts: { test: string } };
    check("npm test runs this script", pkg.scripts.test.includes("npx tsx src/scripts/test-locations.ts"));

    if (failed > 0) {
      console.log(`\n${failed} check(s) failed.`);
      process.exit(1);
    }
    console.log("\nAll location checks passed.");
  });
