// Run from project root: npx tsx src/scripts/test-structured-data.ts
//
// Pins backlog #7: the home page Organization and the /programs/[slug] Course
// JSON-LD carry their required fields, every absolute URL starts with
// SITE_URL, the Offer price is the whole price of one cohort (SESSION_PRICE ×
// COHORT_WEEKS; owner, 2026-11-17: never a per-session figure), no class
// length, workload or weekly schedule is stated (owner, 2026-11-17: no general
// claim about how long a class is or how many there are a week), and no
// invented data (ratings, reviews, street address)
// appears. Since 2026-10-12 a club can be named: a Place with a PostalAddress
// of locality, province and country only. "location" and "address" are
// allowed in that shape and no other. Re-pinned for backlog #111 (owner,
// 2026-11-30: the club is not decided, and only a group the coach opens
// shows a place): no club is ours by default, so the
// Organization's areaServed is the city alone, and a CourseInstance is held
// at a club only where an open block of the program trains at one (the
// page passes those clubs); with none, it names no place.
// Exits non-zero on any failure.

import { COHORT_TOTAL, COHORT_WEEKS, SESSION_PRICE, listedPrograms } from "../content/programs";
import { locations } from "../content/locations";
import { TIMES_TO_BE_ANNOUNCED } from "../lib/programCatalog";
import { coaches } from "../content/coaches";
import { site } from "../content/site";
import { SITE_URL } from "../lib/siteUrl";
import {
  ORGANIZATION_ID,
  courseJsonLd,
  organizationJsonLd,
  placeJsonLd,
  serializeJsonLd,
  type JsonLdObject,
} from "../lib/structuredData";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`  ✓ ${name}`);
  } else {
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
    failed++;
  }
}

// No ratings or reviews, and nothing about the club the owner has not given:
// no street address, postal code, phone, coordinates, hours or map.
const BANNED_KEYS = [
  "aggregateRating", "review", "reviews", "streetAddress", "postalCode", "telephone",
  "geo", "hasMap", "openingHours", "openingHoursSpecification", "postOfficeBoxNumber",
];
const ADDRESS_KEYS = ["@type", "addressLocality", "addressRegion", "addressCountry"];

/** Every value stored under `key`, anywhere in the tree. */
function valuesOf(key: string, value: unknown, out: unknown[] = []): unknown[] {
  if (Array.isArray(value)) value.forEach((v) => valuesOf(key, v, out));
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (k === key) out.push(v);
      valuesOf(key, v, out);
    }
  }
  return out;
}

/** A Place for one of our locations: its name, and an address of locality, province and country only. */
function isOwnPlace(value: unknown): boolean {
  const place = value as JsonLdObject | undefined;
  const address = place?.address as JsonLdObject | undefined;
  const own = locations.find((l) => l.name === place?.name);
  return (
    place?.["@type"] === "Place" &&
    own !== undefined &&
    address?.["@type"] === "PostalAddress" &&
    Object.keys(address).every((k) => ADDRESS_KEYS.includes(k)) &&
    address.addressLocality === own.locality &&
    address.addressRegion === own.region &&
    address.addressCountry === own.country
  );
}

function allKeys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => allKeys(v, out));
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      allKeys(v, out);
    }
  }
  return out;
}

function urlsIn(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string" && /^https?:\/\//.test(value)) out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => urlsIn(v, out));
  else if (value && typeof value === "object") Object.values(value).forEach((v) => urlsIn(v, out));
  return out;
}

function noInventedData(label: string, data: JsonLdObject) {
  const keys = allKeys(data);
  const hit = BANNED_KEYS.filter((k) => keys.includes(k));
  check(`${label}: no ratings, reviews, street address, hours or map`, hit.length === 0, hit.join(", "));
  const addresses = valuesOf("address", data) as JsonLdObject[];
  check(
    `${label}: every address is locality, province and country only`,
    addresses.every((a) => a?.["@type"] === "PostalAddress" && Object.keys(a).every((k) => ADDRESS_KEYS.includes(k))),
    JSON.stringify(addresses)
  );
  const places = valuesOf("location", data);
  check(`${label}: every location is one of our clubs, as a Place`, places.every(isOwnPlace), JSON.stringify(places));
  const foreign = urlsIn(data).filter((u) => u !== "https://schema.org" && !u.startsWith(SITE_URL));
  check(`${label}: every absolute URL starts with SITE_URL`, foreign.length === 0, foreign.join(", "));
  const roundTrip = JSON.parse(serializeJsonLd(data));
  check(`${label}: serialises to valid JSON`, JSON.stringify(roundTrip) === JSON.stringify(data));
}

// ── Organization ────────────────────────────────────────────────────────────
console.log("Organization (home page)");
const org = organizationJsonLd();
check("@context is schema.org", org["@context"] === "https://schema.org");
check("@type is Organization", org["@type"] === "Organization");
check("@id is SITE_URL/#organization", org["@id"] === `${SITE_URL}/#organization`);
check("name is the site name", org.name === site.name && org.name === "Tennis Bootcamp");
check("url is SITE_URL", org.url === SITE_URL);
check("email is info@tennisbootcamp.ca", org.email === "info@tennisbootcamp.ca");
const served = org.areaServed as JsonLdObject[];
check("areaServed leads with Toronto (City)", Array.isArray(served) && served[0]?.["@type"] === "City" && served[0]?.name === "Toronto");
// Re-pinned for backlog #111: it named every location as a Place (owner,
// 2026-10-12); no club is ours by default now, so it names none.
check(
  "areaServed is the city alone: no club is named while none is set (owner, 2026-11-30)",
  served.length === 1 && !served.some((s) => s?.["@type"] === "Place") && !JSON.stringify(org).includes(locations[0].name),
  JSON.stringify(served)
);
check("Newtonbrook Tennis Club, North York, ON, CA, and no street address", JSON.stringify(placeJsonLd(locations[0])) === JSON.stringify({
  "@type": "Place",
  name: "Newtonbrook Tennis Club",
  address: { "@type": "PostalAddress", addressLocality: "North York", addressRegion: "ON", addressCountry: "CA" },
}));
const founder = org.founder as JsonLdObject | undefined;
check("founder is Sina Kassaian (Person)", founder?.["@type"] === "Person" && founder?.name === "Sina Kassaian");
check("founder carries the coach title (owner, 2026-10-12)", founder?.jobTitle === "Program Coordinator / High Performance Coach");
check("logo is the brand logo on SITE_URL", org.logo === `${SITE_URL}/images/brand/logo.svg`);
noInventedData("Organization", org);

// ── Course, one per listed program ──────────────────────────────────────────
// The lead coach is the first in src/content/coaches.ts; "Head Coach" is retired.
const leadCoach = coaches[0];
check("no coach is titled Head Coach", coaches.every((c) => c.role !== "Head Coach"));
// Removed for backlog #70: the two "ISO 8601 durations" checks pinned
// isoDuration(), which wrote a class length and a workload into the markup.
// Both fields are gone (the site states no general class length), and the
// helper with them.

for (const program of listedPrograms) {
  console.log(`Course (/programs/${program.slug})`);
  const course = courseJsonLd(program);
  // Re-pinned for backlog #111: it read the timetable, which is empty now
  // that the groups carry no times; a stated price decides it.
  if (program.comingSoon || program.priceCents === undefined) {
    check("no stated price: no Course markup at all", course === null);
    continue;
  }
  if (!course) {
    check("Course is emitted", false);
    continue;
  }
  check("@type is Course", course["@type"] === "Course");
  check("name is the program title", course.name === program.title);
  check("description is present", typeof course.description === "string" && (course.description as string).length > 0);
  // Every group is a group bootcamp (backlog #69): the Course says what a class is, in the program's own card line.
  check("description is the program's card line, and says tennis and fitness in every class", course.description === program.description && (course.description as string).startsWith("Tennis and fitness in every class"), course.description as string);
  check("url is the program page on SITE_URL", course.url === `${SITE_URL}/programs/${program.slug}`);
  check("provider is the Organization by @id", (course.provider as JsonLdObject)?.["@id"] === ORGANIZATION_ID);
  check("provider carries its name and url inline (audit M10)", (course.provider as JsonLdObject)?.name === "Tennis Bootcamp" && typeof (course.provider as JsonLdObject)?.url === "string" && (course.provider as JsonLdObject)?.["@type"] === "Organization");

  const instance = course.hasCourseInstance as JsonLdObject | undefined;
  check("CourseInstance is present", instance?.["@type"] === "CourseInstance");
  check("courseMode is onsite", instance?.courseMode === "onsite");
  check("schedule text is the CourseInstance description", instance?.description === program.schedule);
  check("…and it names no day or time: they are to be announced (owner, 2026-11-30)", (program.schedule ?? "").endsWith(TIMES_TO_BE_ANNOUNCED) && !/day\b|\d:\d\d|am\b|pm\b/i.test(program.schedule ?? ""), program.schedule);
  // Backlog #111 (fix round): the program page passes the schedule line it
  // shows, read from its cards, so the search description names a block's
  // class days and times once every card has them.
  const withDays = `${(program.schedule ?? "").split(" · ")[0]} · Sundays 4–5pm`;
  const timedInstance = courseJsonLd(program, [], withDays)?.hasCourseInstance as JsonLdObject | undefined;
  check("the page's schedule line, days and times set, is the CourseInstance description", timedInstance?.description === withDays && !("courseSchedule" in (timedInstance ?? {})), String(timedInstance?.description));
  // Re-pinned for backlog #70 (owner, 2026-11-17: no general claim about how
  // long a class is). The instance carried courseWorkload (the class length
  // × the weeks) and a Schedule duration (one class); both fields are
  // dropped rather than state a length. Three checks that pinned them, and
  // the one that tied the class length to the schedule copy, became these.
  check("no courseWorkload: the markup states no total class time", instance !== undefined && !("courseWorkload" in instance));
  check("no duration of any kind anywhere in the Course", !allKeys(course).some((key) => /duration|workload|timeRequired/i.test(key)) && !/"PT?\d+[HM]/.test(JSON.stringify(course)));
  // Re-pinned for backlog #70, fix round (owner, 2026-11-17: no general claim
  // about how many classes there are a week, structured data included). The
  // instance carried a Schedule repeating "Weekly", COHORT_WEEKS times; the
  // three checks that pinned it became these. The instance, its place and
  // the Offer stay.
  check("no courseSchedule: the CourseInstance states no rhythm", instance !== undefined && !("courseSchedule" in instance));
  check(
    "no repeat frequency, no duration and no workload anywhere in the Course",
    !allKeys(course).some((key) => /schedule|repeat|frequency|byDay|duration|workload|timeRequired/i.test(key)) &&
      !/"(Weekly|Daily|Monthly|P\d+[DWM]|PT\d+[HM])"/.test(JSON.stringify(course)),
    allKeys(course).filter((key) => /schedule|repeat|frequency|byDay|duration|workload|timeRequired/i.test(key)).join(", ")
  );
  check("the schedule copy states no class length and no classes a week",
    !/\d+ minutes|minute|hour|once a week|a week\b/i.test(program.schedule ?? ""), program.schedule);
  const instructor = instance?.instructor as JsonLdObject | undefined;
  check("instructor is the lead coach (Person) with the coach title",
    instructor?.["@type"] === "Person" && instructor?.name === leadCoach.name && instructor?.jobTitle === leadCoach.role);
  // Re-pinned for backlog #111: the CourseInstance was held at the club every
  // group trained at. A club is named only where an open block trains at it.
  check("with no open block at a club, the CourseInstance names no place and no club", instance !== undefined && !("location" in instance) && !JSON.stringify(course).includes(locations[0].name));
  const atClub = courseJsonLd(program, [locations[0]]);
  const clubInstance = atClub?.hasCourseInstance as JsonLdObject | undefined;
  check(
    "with an open block at a club, the CourseInstance is held there (a Place, no street address)",
    isOwnPlace(clubInstance?.location) && (clubInstance?.location as JsonLdObject)?.name === locations[0].name
  );
  if (atClub) noInventedData("Course at a club", atClub);

  const offer = course.offers as JsonLdObject | undefined;
  check("Offer is present", offer?.["@type"] === "Offer");
  check("category is Paid", offer?.category === "Paid");
  // Re-pinned for backlog #70 (owner, 2026-11-17: the whole price only).
  // The Offer stated the price per session, with a unit-price specification
  // ("per session") and an eligible quantity of sessions; it states the
  // cohort total now, and the three per-session checks became these.
  check("price is the cohort total, SESSION_PRICE × COHORT_WEEKS", offer?.price === COHORT_TOTAL && COHORT_TOTAL === SESSION_PRICE * COHORT_WEEKS);
  check("currency is CAD", offer?.priceCurrency === "CAD");
  check("no per-session price: no unit-price specification and no quantity of sessions", offer !== undefined && !("priceSpecification" in offer) && !("eligibleQuantity" in offer) && !allKeys(course).includes("referenceQuantity"));
  check("the per-session amount appears nowhere in the Course, as a number or in words", !JSON.stringify(course).includes(`:${SESSION_PRICE},`) && !JSON.stringify(course).includes(`:${SESSION_PRICE}}`) && !/a session|per session|"session"|"sessions"/i.test(JSON.stringify(course)));
  check("offer description is the page's price line, the whole price", offer?.description === program.priceLine && (program.priceLine ?? "").startsWith(`$${COHORT_TOTAL} for `));
  noInventedData("Course", course);
}

// ── Serialiser can't be closed early ────────────────────────────────────────
console.log("Serialiser");
check("escapes < so </script> can't break out",
  !serializeJsonLd({ x: "</script><b>" }).includes("<"));

if (failed > 0) {
  console.log(`\n${failed} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll structured data checks passed.");
