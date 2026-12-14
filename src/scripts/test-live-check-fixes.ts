// Run from project root: npx tsx src/scripts/test-live-check-fixes.ts
//
// Pins backlog #115:
//  1. The closing (JoinClosing) reads "Groups are open to join." only while
//     a block is open to join, and "Dates for new cohorts are coming." while
//     none is: on home, About and /locations, any group's block, as the
//     /programs lead reads it (anyBlockOpenToJoin); on a program page, one of
//     its own groups'. A full block is not open to join, and seats that could
//     not be read leave a block open, as its card then reads. Each page reads
//     it on the server, where it reads its groups and their seats, and passes
//     it in: the closing itself fetches nothing.
//  2. Private Lessons asks for one thing: one button to the email ("Ask
//     about lessons", the subject filled in), the address under it as plain
//     text, one lime button on the page, and a closing of its own, never the
//     group bootcamps' one, its address a text link to the same email.
//  3. The newsletter's two email fields ("Email address" in the footer's
//     line, "Your email" in the band), whose placeholder is the only words a
//     sighted visitor reads in them, hold it at white/50 (4.5:1 or more).
//  4. /locations: each program's link is a 44px target on a phone, by inline
//     padding, so it stays an inline link with its look at every width.
//
// Pages render through the stand-in database client (stub-cohort-reads.ts),
// with sample blocks only. Exits non-zero on any failure.

// First: the pages import server-only modules, read the open blocks through
// the stand-in client, and the home page's hero imports a PNG.
import "./stub-server-only";
import { setCohortRows } from "./stub-cohort-reads";
import "./stub-static-images";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import HomePage from "../app/page";
import AboutPage from "../app/about/page";
import LocationsPage from "../app/locations/page";
import ProgramDetailPage from "../app/programs/[slug]/page";
import { EmailCapture } from "../components/sections/EmailCapture";
import { CLOSING_NO_DATES_HEADING, CLOSING_OPEN_HEADING, JoinClosing } from "../components/sections/JoinClosing";
import { LESSONS_CLOSING_HEADING } from "../components/sections/LessonsClosing";
import { PADDED_INLINE_LINK, SIDE_LINE_LINK } from "../components/ui/MainAction";
import { ASK_ABOUT_LESSONS_HREF, COHORT_TOTAL_CENTS, COHORT_WEEKS, CONTACT_EMAIL, programGroups } from "../content/programs";
import { PROGRAMS_NO_DATES_LINE } from "../content/site";
import { COHORT_PAGES } from "../lib/cohortRevalidate";
import { mapRowToCohort, type CohortRow } from "../lib/cohortsDb";
import { anyBlockOpenToJoin, cardOpenToJoin, groupCards } from "../lib/groupBlocks";
import { groupStatus } from "../lib/programCatalog";
import { todayIso } from "../lib/cohortVisibility";
import { JOIN_CTA_LABEL, QUIZ_CTA_LABEL, QUIZ_SIDE_LEAD } from "../lib/mainAction";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const ROOT = process.cwd();
/** A source file, its line endings normalised. */
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
const render = (el: ReactElement) => renderToStaticMarkup(el);
const count = (hay: string, needle: string) => hay.split(needle).length - 1;
const unescape = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
/** The words a piece of markup shows, one space apart. */
const words = (html: string) =>
  unescape(html.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .replace(/ ([,.?])/g, "$1")
    .trim();

type Anchor = { href: string; classes: string[]; text: string; html: string };
/** Every link in a piece of markup: its href, its class tokens, its words and its markup. */
function anchors(html: string): Anchor[] {
  return [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map(([whole, attrs, inner]) => ({
    href: unescape(/\bhref="([^"]*)"/.exec(attrs)?.[1] ?? ""),
    classes: (/\bclass="([^"]*)"/.exec(attrs)?.[1] ?? "").split(/\s+/).filter(Boolean),
    text: words(inner),
    html: whole,
  }));
}
/** Every Button is a pill (src/components/ui/Button.tsx); a text link never is. */
const isButton = (a: Anchor) => a.classes.includes("rounded-full");
const isLime = (a: Anchor) => a.classes.includes("bg-[#B4E655]");

/** The closing's heading on a rendered page, or null when it has none. */
const closingHeading = (html: string) => /<h2[^>]*id="join-closing-title"[^>]*>([^<]*)<\/h2>/.exec(html)?.[1] ?? null;

// ── Sample blocks (never real people or dates) ──────────────────────────────
const DAY = 86_400_000;
const addDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + days * DAY).toISOString().slice(0, 10);
function saturdayFrom(days: number): string {
  let iso = addDays(todayIso(), days);
  while (new Date(`${iso}T12:00:00Z`).getUTCDay() !== 6) iso = addDays(iso, 1);
  return iso;
}
/** An Intermediate Adult Bootcamp block, public and inviting, three weeks out. */
const adultBlock = (over: Partial<CohortRow> = {}): CohortRow => ({
  id: "sample-adult-block",
  program_id: "bootcamps",
  label: "Sample adult block",
  level_min: 3,
  level_max: 3.5,
  location_label: null,
  start_date: saturdayFrom(21),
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

const program = (slug: string) => ProgramDetailPage({ params: Promise.resolve({ slug }) });

async function closingChecks() {
  // ── 1. The closing tells the truth ────────────────────────────────────────
  console.log("1. The closing: Groups are open to join. only while a block is open");
  check("the two lines", CLOSING_OPEN_HEADING === "Groups are open to join." && CLOSING_NO_DATES_HEADING === "Dates for new cohorts are coming.");
  const leadFirst = PROGRAMS_NO_DATES_LINE.split(". ")[0] + ".";
  check(
    "the none-open line agrees with the cards' Dates coming soon and the /programs lead, in the same shape",
    /^Dates for .+ are coming\.$/.test(CLOSING_NO_DATES_HEADING) && /^Dates for .+ are coming\.$/.test(leadFirst),
    `${CLOSING_NO_DATES_HEADING} | ${leadFirst}`
  );
  check(
    "…and it promises no moment, no email and no move up: never next cohort, coming soon, TBD or an email",
    !/\bnext\s+(?:block|cohort|level|group)\b|coming soon|\bTB[DA]\b|e-?mail|notify|!/i.test(CLOSING_NO_DATES_HEADING)
  );

  const openClosing = render(createElement(JoinClosing, { source: "test", open: true }));
  const shutClosing = render(createElement(JoinClosing, { source: "test", open: false }));
  check("the component: open, it reads Groups are open to join.", closingHeading(openClosing) === CLOSING_OPEN_HEADING, String(closingHeading(openClosing)));
  check("…none open, Dates for new cohorts are coming.", closingHeading(shutClosing) === CLOSING_NO_DATES_HEADING, String(closingHeading(shutClosing)));
  check(
    "…either way the lime Join a bootcamp and the quiz side line stay",
    [openClosing, shutClosing].every(
      (html) =>
        anchors(html).filter(isLime).length === 1 &&
        anchors(html).some((a) => isLime(a) && a.text === JOIN_CTA_LABEL && a.href === "/programs" && a.html.includes("data-main-cta")) &&
        words(html).includes(`${QUIZ_SIDE_LEAD} ${QUIZ_CTA_LABEL}`)
    )
  );
  check(
    "…and the line wraps balanced, never one word alone on a phone's second line",
    [openClosing, shutClosing].every((html) => /<h2 id="join-closing-title" class="[^"]*\btext-balance\b/.test(html))
  );
  const closingSrc = read("src/components/sections/JoinClosing.tsx");
  check(
    "the closing fetches nothing: a server component, told by its page",
    !closingSrc.includes('"use client"') && !/\bfetch\(|useEffect|getPublicCohorts|cohortsDb/.test(closingSrc) && /\n\s+open: boolean;\n/.test(closingSrc)
  );
  const PAGES = {
    home: read("src/app/page.tsx"),
    about: read("src/app/about/page.tsx"),
    locations: read("src/app/locations/page.tsx"),
    program: read("src/app/programs/[slug]/page.tsx"),
  };
  check(
    "each page reads it on the server where it reads its groups and their seats, as /programs does, and passes it in",
    [PAGES.home, PAGES.about].every(
      (src) =>
        src.includes("const publicCohorts = await getPublicCohorts();") &&
        src.includes("const seats = await readBlockSeats(publicCohorts);") &&
        src.includes("const open = anyBlockOpenToJoin(groupCards(programGroups, publicCohorts, seats));")
    ) &&
      PAGES.locations.includes("const open = anyBlockOpenToJoin(cards);") &&
      PAGES.program.includes("const open = anyBlockOpenToJoin(cards);") &&
      !Object.values(PAGES).some((src) => src.includes("openBlockCards")) &&
      PAGES.home.includes('<JoinClosing source="home-closing" open={open} />') &&
      PAGES.about.includes('<JoinClosing source="about-closing" open={open} />') &&
      PAGES.locations.includes('<JoinClosing source="locations-closing" open={open} />') &&
      /<JoinClosing\s+className="mt-12[^"]*"\s+source="program-closing"\s+open=\{open\}/.test(PAGES.program) &&
      read("src/app/programs/page.tsx").includes("const anyOpen = anyBlockOpenToJoin(cards);")
  );
  check(
    "home and About follow a change: rebuilt within the minute, and at once by the cohort actions",
    /\nexport const revalidate = 60;\n/.test(PAGES.home) && /\nexport const revalidate = 60;\n/.test(PAGES.about) && (COHORT_PAGES as readonly string[]).includes("/") && (COHORT_PAGES as readonly string[]).includes("/about")
  );

  // No block open anywhere.
  setCohortRows([]);
  const none = {
    home: render(await HomePage()),
    about: render(await AboutPage()),
    locations: render(await LocationsPage()),
    youth: render(await program("youth-programs")),
    adults: render(await program("bootcamps")),
  };
  for (const [name, html] of Object.entries(none)) {
    check(`no block open: ${name} closes on Dates for new cohorts are coming.`, closingHeading(html) === CLOSING_NO_DATES_HEADING && !html.includes(`>${CLOSING_OPEN_HEADING}<`), String(closingHeading(html)));
  }

  // One public block open, an adult group's.
  setCohortRows([adultBlock()]);
  const one = {
    home: render(await HomePage()),
    about: render(await AboutPage()),
    locations: render(await LocationsPage()),
    adults: render(await program("bootcamps")),
  };
  for (const [name, html] of Object.entries(one)) {
    check(`one block open: ${name} closes on Groups are open to join.`, closingHeading(html) === CLOSING_OPEN_HEADING, String(closingHeading(html)));
  }
  const youthWithAdultBlock = render(await program("youth-programs"));
  check(
    "…but a program page reads its own groups: Youth Bootcamps, with only an adult block open, still says dates are coming",
    closingHeading(youthWithAdultBlock) === CLOSING_NO_DATES_HEADING,
    String(closingHeading(youthWithAdultBlock))
  );

  // A block that is not open to the public does not count.
  setCohortRows([adultBlock({ visibility: "private" })]);
  const privateOnly = render(await HomePage());
  check("a private block (by invitation only) does not open the closing", closingHeading(privateOnly) === CLOSING_NO_DATES_HEADING, String(closingHeading(privateOnly)));
  setCohortRows([adultBlock({ start_date: saturdayFrom(-28) })]);
  const startedOnly = render(await HomePage());
  check("nor a block whose first class has passed", closingHeading(startedOnly) === CLOSING_NO_DATES_HEADING, String(closingHeading(startedOnly)));
  setCohortRows([]);

  // A full block is not open to join: the rule the /programs lead and every
  // closing read, on the cards each page builds with its seats. The seats
  // come from the enrollment sheet, which `npm test` never reads, so the
  // states are built here the way the pages build them.
  const full = mapRowToCohort(adultBlock());
  const roomy = mapRowToCohort(adultBlock({ id: "sample-adult-block-2", label: "Second sample block", level_min: 1, level_max: 1.5 }));
  const cardOf = (cards: ReturnType<typeof groupCards>, id: string) => cards.find((c) => c.block?.cohortId === id);
  const closingOn = (cards: ReturnType<typeof groupCards>) =>
    closingHeading(render(createElement(JoinClosing, { source: "test", open: anyBlockOpenToJoin(cards) })));
  const soldOut = groupCards(programGroups, [full], { [full.id]: 0 });
  const soldOutCard = cardOf(soldOut, full.id);
  check(
    "one block, sold out: its card still shows it as Full, nothing is open to join, and the closing says dates are coming",
    soldOutCard !== undefined &&
      groupStatus(soldOutCard.group, soldOutCard.block?.seatsLeft)?.kind === "full" &&
      !cardOpenToJoin(soldOutCard) &&
      !anyBlockOpenToJoin(soldOut) &&
      closingOn(soldOut) === CLOSING_NO_DATES_HEADING,
    String(closingOn(soldOut))
  );
  const mixed = groupCards(programGroups, [full, roomy], { [full.id]: 0, [roomy.id]: 3 });
  check(
    "one block full and one with seats: the one with seats is open to join, so the closing says Groups are open to join.",
    cardOf(mixed, full.id) !== undefined &&
      !cardOpenToJoin(cardOf(mixed, full.id)!) &&
      cardOf(mixed, roomy.id) !== undefined &&
      cardOpenToJoin(cardOf(mixed, roomy.id)!) &&
      anyBlockOpenToJoin(mixed) &&
      closingOn(mixed) === CLOSING_OPEN_HEADING,
    String(closingOn(mixed))
  );
  const lastSpot = groupCards(programGroups, [full], { [full.id]: 1 });
  check("a block down to its last spot is still open to join", anyBlockOpenToJoin(lastSpot) && closingOn(lastSpot) === CLOSING_OPEN_HEADING);
  const unread = groupCards(programGroups, [full], {});
  check(
    "seats that could not be read leave a block open, as its card then reads Open to join (the fallback before this rule)",
    anyBlockOpenToJoin(unread) && groupStatus(cardOf(unread, full.id)!.group, null)?.kind === "open" && closingOn(unread) === CLOSING_OPEN_HEADING
  );
  check(
    "no block at all: nothing is open to join",
    !anyBlockOpenToJoin(groupCards(programGroups, [], {})) && groupCards(programGroups, [], {}).every((c) => !cardOpenToJoin(c))
  );
}

/**
 * The Private Lessons paragraph, with no email line since backlog #115, and
 * since backlog #118 no "Any age and any level. Times are arranged with you,
 * and rates are on request.": the subtitle, the chips and the panel say each.
 */
const LESSONS_PARAGRAPH =
  "A private lesson is one player and one coach on court, built around your game: the strokes, patterns or match situations you want to work on, at a pace set by you.";

async function lessonsChecks() {
  // ── 2. Private Lessons asks for one thing ─────────────────────────────────
  console.log("2. Private Lessons: one button to the email, and a closing of its own");
  check("the email: to info@, the subject Private lessons", ASK_ABOUT_LESSONS_HREF === `mailto:${CONTACT_EMAIL}?subject=Private%20lessons` && CONTACT_EMAIL === "info@tennisbootcamp.ca");
  for (const rows of [[], [adultBlock()]]) {
    setCohortRows(rows);
    const state = rows.length ? "a block open elsewhere" : "no block open";
    const page = render(await program("private-lessons"));
    const links = anchors(page);
    const mailButtons = links.filter((a) => isButton(a) && a.href.startsWith("mailto:"));
    check(
      `${state}: one button to the email, the lime Ask about lessons`,
      mailButtons.length === 1 && mailButtons[0].text === "Ask about lessons" && mailButtons[0].href === ASK_ABOUT_LESSONS_HREF && isLime(mailButtons[0]),
      mailButtons.map((a) => a.text).join(" | ")
    );
    check(`${state}: no outline Email info@ button`, !links.some((a) => a.text === `Email ${CONTACT_EMAIL}`) && !words(page).includes(`Email ${CONTACT_EMAIL} Email`));
    const ask = mailButtons[0]?.html ?? "";
    const afterAsk = ask ? page.slice(page.indexOf(ask) + ask.length) : "";
    check(
      `${state}: the address under the button, as plain text`,
      /^<p [^>]*>info@tennisbootcamp\.ca<\/p>/.test(afterAsk),
      afterAsk.slice(0, 120)
    );
    check(`${state}: one lime button on the page`, links.filter(isLime).length === 1, links.filter(isLime).map((a) => a.text).join(" | "));
    // Re-pinned for backlog #76: the paragraph is 16px and at most about 65 characters a line (it was text-sm, the column's full width).
    const paragraph = words(/<p class="mt-5 max-w-md text-pretty text-base leading-relaxed text-white\/75">([\s\S]*?)<\/p>/.exec(page)?.[1] ?? "");
    check(
      `${state}: the paragraph says what a lesson is and leaves the ask to the panel and the closing: the address shows twice, under the button and in the closing`,
      paragraph === LESSONS_PARAGRAPH && count(words(page), CONTACT_EMAIL) === 2,
      `${paragraph} | ${count(words(page), CONTACT_EMAIL)}`
    );
    const closing = /<section aria-labelledby="lessons-closing-title"[\s\S]*?<\/section>/.exec(page)?.[0] ?? "";
    const closingLinks = anchors(closing);
    check(
      `${state}: the page closes on its own ask, Tell us what you want to work on., with the address a text link to the same email`,
      words(closing) === `${LESSONS_CLOSING_HEADING} Email ${CONTACT_EMAIL}` &&
        closingLinks.length === 1 &&
        closingLinks[0].text === CONTACT_EMAIL &&
        closingLinks[0].href === ASK_ABOUT_LESSONS_HREF &&
        !isButton(closingLinks[0]) &&
        !isLime(closingLinks[0]) &&
        page.indexOf(closing) > page.indexOf(ask),
      words(closing)
    );
    check(
      `${state}: the address sits under the line at every width, and the line wraps balanced`,
      /^<section aria-labelledby="lessons-closing-title" class="grid gap-\[18px\][^"]*"/.test(closing) &&
        !/md:grid-cols|md:flex-row/.test(closing.slice(0, closing.indexOf(">"))) &&
        /<h2 id="lessons-closing-title" class="[^"]*\btext-balance\b/.test(closing),
      closing.slice(0, 160)
    );
    check(
      `${state}: no group bootcamps closing: no Groups are open, no dates line, no Join a bootcamp, no quiz side line`,
      closingHeading(page) === null &&
        !page.includes(`>${CLOSING_OPEN_HEADING}<`) &&
        !page.includes(`>${CLOSING_NO_DATES_HEADING}<`) &&
        !words(page).includes(JOIN_CTA_LABEL) &&
        !words(page).includes(QUIZ_SIDE_LEAD),
      words(page).match(/.{0,40}(Join a bootcamp|Not sure which group).{0,20}/)?.[0] ?? ""
    );
  }
  setCohortRows([]);
  const lessonsSrc = read("src/components/sections/LessonsClosing.tsx");
  check(
    "the closing's link is a 44px target with the side line's look, and reports its click as a lessons click",
    SIDE_LINE_LINK.includes(PADDED_INLINE_LINK) &&
      /<TrackedLink href=\{ASK_ABOUT_LESSONS_HREF\} track="lessons" source="program-closing" className=\{SIDE_LINE_LINK\}>/.test(lessonsSrc) &&
      !lessonsSrc.includes('"use client"')
  );
  check(
    "the program page: the closing of its own for a program booked by arrangement, the group closing for the others",
    /\{arranged \? \(\s*<LessonsClosing className="mt-12" \/>\s*\) : \(\s*<ViewerSwap/.test(read("src/app/programs/[slug]/page.tsx"))
  );
}

function fieldChecks() {
  // ── 3. The newsletter's two email fields ──────────────────────────────────
  console.log("3. The email fields whose placeholder is their only visible words: white/50");
  const src = read("src/components/sections/EmailCapture.tsx");
  check(
    "the field's placeholder is white/50, and nothing in the file is dimmer",
    src.includes("`placeholder:text-white/50 aria-[invalid=true]:border-red-400 ${FOCUS_RING} md:text-sm`") && !/placeholder:text-white\/(?:[0-4]\d|[1-9])\b/.test(src)
  );
  const lineField = render(createElement(EmailCapture, { source: "test", variant: "line" }));
  const bandField = render(createElement(EmailCapture, { source: "test", variant: "band" }));
  for (const [name, html, placeholder] of [
    ["the footer's line", lineField, "Email address"],
    ["the newsletter band", bandField, "Your email"],
  ] as const) {
    const input = /<input\b[^>]*type="email"[^>]*>/.exec(html)?.[0] ?? "";
    const classes = (/\bclass="([^"]*)"/.exec(input)?.[1] ?? "").split(/\s+/);
    check(
      `${name}: "${placeholder}" at white/50, its label for screen readers only`,
      input.includes(`placeholder="${placeholder}"`) && classes.includes("placeholder:text-white/50") && !classes.some((c) => c.startsWith("placeholder:text-white/4")) && /<label [^>]*class="sr-only"/.test(html),
      input
    );
  }
}

async function locationsChecks() {
  // ── 4. /locations: 44px program links on a phone ──────────────────────────
  console.log("4. /locations: each program's link is a 44px target, inline, its look unchanged");
  const src = read("src/app/locations/page.tsx");
  check("the link class is the title's look plus the inline padding", src.includes("const PROGRAM_LINK = `underline-offset-4 hover:underline ${PADDED_INLINE_LINK}`;"));
  check("the padding is 13px above and below, on an inline box: 44px or more, nothing moved", PADDED_INLINE_LINK.startsWith("relative py-[13px] "));
  for (const rows of [[], [adultBlock({ location_label: "Sample Park, court 1" })]]) {
    setCohortRows(rows);
    const page = render(await LocationsPage());
    const programLinks = anchors(page).filter((a) => /^\/programs\/[a-z-]+$/.test(a.href));
    const bad = programLinks.filter(
      (a) =>
        !a.classes.includes("py-[13px]") ||
        !a.classes.includes("relative") ||
        !a.classes.includes("underline-offset-4") ||
        a.classes.some((c) => /^(?:block|flex|inline-flex|inline-block|grid)$|^min-h-|^h-\d/.test(c))
    );
    check(
      `${rows.length ? "with a block placed" : "no block open"}: every program link carries the padding and stays inline`,
      programLinks.length >= 3 && bad.length === 0,
      `${programLinks.length} links; ${bad.map((a) => a.text).join(" | ")}`
    );
  }
  setCohortRows([]);
}

closingChecks()
  .then(lessonsChecks)
  .then(fieldChecks)
  .then(locationsChecks)
  .catch((err) => check("the pages render", false, err instanceof Error ? (err.stack ?? err.message) : String(err)))
  .then(() => {
    // ── Wiring ──────────────────────────────────────────────────────────────
    console.log("Wiring");
    const pkg = JSON.parse(read("package.json")) as { scripts: { test: string } };
    check("npm test runs this script", pkg.scripts.test.includes("npx tsx src/scripts/test-live-check-fixes.ts"));
    check("this script is named once on the test line", count(pkg.scripts.test, "test-live-check-fixes.ts") === 1);

    if (failed > 0) {
      console.log(`\n${failed} check(s) failed.`);
      process.exit(1);
    }
    console.log("\nAll live-check-fixes checks passed.");
  });
