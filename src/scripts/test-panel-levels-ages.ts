// Run from project root: npx tsx src/scripts/test-panel-levels-ages.ts
//
// Pins backlog #123: the signed-in panel on a program page compares each
// player with the levels and the ages the program's groups really carry.
//  (a) It compared a player's level with the span from the program's lowest
//      group to its highest, so an Intermediate child on Youth Bootcamps
//      (Beginner, Novice and High Performance groups, no Intermediate one)
//      read "inside this program's levels". They now read that no group
//      here trains at that level, and where to go: Private Lessons.
//  (b) It never looked at age, so a player under 16 on Adult Bootcamps,
//      whose groups are for 16 and up, read that they fit. They now read
//      the groups' ages, and are pointed to the Youth group at their level,
//      or to Youth Bootcamps while they have no level.
//  Then: a placed player who fits is told which group; the groups are the
//  page's cards, so an open block at a level the lineup has none for counts;
//  the rail lights the levels of the groups whose ages take the player, with
//  their marker, and is left out when none does; a group's name in a line
//  may wrap, so it never runs past the panel on a narrow phone; the
//  three-way age answer never says more than the site's one age rule; the
//  wiring.
//
// The pages render through the stand-in database client
// (stub-cohort-reads.ts), with sample blocks only, never real people or
// dates. The panel is drawn with the facts the page hands it and sample
// players, as the browser draws it after the page's one request. Exits
// non-zero on any failure.

// First: the page imports server-only modules and reads the open blocks
// through the stand-in client.
import "./stub-server-only";
import { setCohortRows } from "./stub-cohort-reads";
import "./stub-static-images";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ProgramDetailPage from "../app/programs/[slug]/page";
import { HolderPanel, ProgramViewerPanel } from "../components/programs/ProgramViewer";
import { TierLine } from "../components/tiers";
import { COHORT_TOTAL_CENTS, COHORT_WEEKS, listedPrograms, programGroups } from "../content/programs";
import { todayIso } from "../lib/cohortVisibility";
import type { CohortRow } from "../lib/cohortsDb";
import { groupAgeFit, groupTakesPlayerAge, type AgePlayer } from "../lib/groupBlocks";
import type { PanelFit } from "../lib/panelFit";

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
const count = (hay: string, needle: string) => hay.split(needle).length - 1;

const YOUTH = "youth-programs";
const ADULT = "bootcamps";
const LESSONS = "private-lessons";

// ── Sample blocks (never real people or dates) ──────────────────────────────
function saturdayFrom(days: number): string {
  const day = new Date(Date.parse(`${todayIso()}T12:00:00Z`) + days * 86_400_000);
  while (day.getUTCDay() !== 6) day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
}
const block = (id: string, over: Partial<CohortRow> = {}): CohortRow => ({
  id,
  program_id: YOUTH,
  label: `Sample ${id}`,
  level_min: 1,
  level_max: 1.5,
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

// ── What the page hands the panel ───────────────────────────────────────────
type PanelProps = { fit?: PanelFit; span?: unknown; ruled?: boolean };

/** Every ProgramViewerPanel in a page's tree, by its props, wherever the page puts it (a ViewerSwap's member included). */
function panelsIn(node: ReactNode, out: PanelProps[] = []): PanelProps[] {
  if (Array.isArray(node)) {
    for (const child of node) panelsIn(child, out);
    return out;
  }
  if (!isValidElement(node)) return out;
  const props = node.props as Record<string, unknown>;
  if (node.type === ProgramViewerPanel) out.push(props as PanelProps);
  for (const value of Object.values(props)) {
    if (isValidElement(value) || Array.isArray(value)) panelsIn(value as ReactNode, out);
  }
  return out;
}

async function pageTree(slug: string): Promise<ReactNode> {
  return ProgramDetailPage({ params: Promise.resolve({ slug }) });
}

/** The facts the page hands its panel (each copy the same), or null. */
async function fitFor(slug: string): Promise<PanelFit | null> {
  const panels = panelsIn(await pageTree(slug));
  return panels[0]?.fit ?? null;
}

/** The ids of the group cards a page draws: where a link in the panel lands. */
async function cardIds(slug: string): Promise<string[]> {
  const html = renderToStaticMarkup(createElement("div", null, await pageTree(slug)));
  return [...html.matchAll(/<article[^>]*\sid="([^"]+)"/g)].map(([, id]) => id);
}

// ── Drawing the panel with sample players ───────────────────────────────────
type Player = Parameters<typeof HolderPanel>[0]["viewer"]["players"][number];
const player = (over: Partial<Player> = {}): Player => ({
  id: "child",
  name: "Leo Sample",
  relationship: "child",
  level: null,
  isMinor: true,
  ageBand: "junior",
  selfLevel: null,
  ...over,
});
/** A parent who signed up only their child: by the dashboard's rule, not one of the players. */
const parent = (): Player => player({ id: "holder", name: "Sample Parent", relationship: "self", isMinor: false, ageBand: null });
/** The holder as the one player. */
const self = (over: Partial<Player> = {}): Player =>
  player({ id: "holder", name: "Sample Holder", relationship: "self", isMinor: false, ageBand: "adult", ...over });

const unescape = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const words = (html: string) => unescape(html.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();

type Drawn = { html: string; lines: string[]; links: { href: string; text: string }[]; rail: string | null };

function draw(fit: PanelFit, players: Player[]): Drawn {
  const html = renderToStaticMarkup(createElement(HolderPanel, { viewer: { players }, fit }));
  const lines = [...html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map(([, inner]) => words(inner));
  const links = [...html.matchAll(/<a[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)]
    .map(([, href, text]) => ({ href: unescape(href), text: words(text) }))
    .filter((link) => !link.href.startsWith("/dashboard"));
  const rail = html.match(/role="img" aria-label="([^"]*)"/)?.[1];
  return { html, lines, links, rail: rail === undefined ? null : unescape(rail) };
}

const hasLink = (drawn: Drawn, href: string, text: string) => drawn.links.some((l) => l.href === href && l.text === text);
/** The classes on the drawn link with these words, or null when there is none. */
function linkClasses(drawn: Drawn, text: string): string[] | null {
  const link = [...drawn.html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].find(([, , inner]) => words(inner) === text);
  return link ? (link[1].match(/class="([^"]*)"/)?.[1] ?? "").split(/\s+/) : null;
}
/** A sentence that tells a player a group here fits them. */
const FIT_HERE = /Bootcamp (?:trains at that level|takes every level)/;

// ── 1. The page ─────────────────────────────────────────────────────────────
async function pageChecks() {
  console.log("1. What the page hands its panel: the groups, never the span");
  setCohortRows([]);
  const order = listedPrograms.map((p) => p.slug);
  for (const slug of order) {
    const panels = panelsIn(await pageTree(slug));
    const fit = panels[0]?.fit;
    const copies = slug === LESSONS ? 1 : 2;
    check(
      `${slug}: ${copies === 1 ? "its one panel gets" : "both copies of the panel get"} the same groups, and no span`,
      panels.length === copies && panels.every((p) => p.fit !== undefined && p.span === undefined && JSON.stringify(p.fit) === JSON.stringify(fit)),
      `${panels.length} panels`
    );
    check(
      `${slug}: its own program, then every other listed one, in catalog order`,
      fit?.here.slug === slug && JSON.stringify(fit.elsewhere.map((p) => p.slug)) === JSON.stringify(order.filter((s) => s !== slug))
    );
  }
  const youth = (await fitFor(YOUTH))!;
  check(
    "Youth Bootcamps: Beginner, Novice and High Performance groups, no Intermediate one (the span read Beginner to High Performance)",
    JSON.stringify(youth.here.groups.map((g) => g.level)) === "[1,2,5]",
    JSON.stringify(youth.here.groups.map((g) => g.level))
  );
  const adult = (await fitFor(ADULT))!;
  check("Adult Bootcamps: every group is for 16 and up", adult.here.groups.length === 3 && adult.here.groups.every((g) => g.ageMin === 16 && g.ageMax === null));
  const lessons = (await fitFor(LESSONS))!;
  check(
    "Private Lessons: one group, booked by arrangement, for any age and level, linked to its page",
    lessons.here.groups.length === 1 && lessons.here.groups.every((g) => g.arranged && g.level === null && g.ageMin === null && g.ageMax === null && g.href === "/programs/private-lessons")
  );
  // Every group link lands on a card the program's page draws.
  for (const program of youth.elsewhere.concat(youth.here)) {
    if (program.slug === LESSONS) continue;
    const ids = await cardIds(program.slug);
    check(
      `${program.slug}: each group links to its card`,
      program.groups.every((g) => g.href.startsWith(`/programs/${program.slug}#`) && ids.includes(g.href.split("#")[1])),
      JSON.stringify(program.groups.map((g) => g.href))
    );
  }
  const src = read("src/app/programs/[slug]/page.tsx");
  check(
    "the page passes the facts to both panels, never the span",
    count(src, "<ProgramViewerPanel fit={fit}") === 2 && !/<ProgramViewerPanel[^>]*span=/.test(src) && src.includes("panelFit(program, groupCards(programGroups, publicCohorts), listedPrograms)")
  );
}

// ── 2. Fault (a): an Intermediate child on Youth Bootcamps ──────────────────
async function youthChecks() {
  console.log("2. (a) Youth Bootcamps has no Intermediate group, and the panel says so");
  setCohortRows([]);
  const fit = (await fitFor(YOUTH))!;

  const junior = draw(fit, [parent(), player({ level: 3 })]);
  check(
    "(a) an Intermediate junior is told no group here trains at that level, and where to go",
    junior.lines.join("|") === "Leo: Intermediate · 3.0. No group here trains at that level. Private Lessons are for any age and level.",
    junior.lines.join(" | ")
  );
  check("(a) …never that they are inside this program's levels, nor that a group here fits", !/inside this program|this program's levels/.test(junior.html) && !junior.lines.some((l) => FIT_HERE.test(l)));
  check("(a) …and Private Lessons is a link to its page", hasLink(junior, "/programs/private-lessons", "Private Lessons"), JSON.stringify(junior.links));
  check(
    "(a) the rail lights the levels the groups here carry, and says Intermediate is not one of them",
    junior.rail === "Built for Beginner, Novice and High Performance. Leo's tier, Intermediate, is not one of them.",
    String(junior.rail)
  );
  check("(a) the parent who only signed up their child gets no line", junior.lines.length === 1);

  const teen = draw(fit, [player({ level: 3.5, ageBand: "teen" })]);
  check(
    "an Intermediate teen reads the same, and the rail lights only the groups a teen's age takes",
    teen.lines.join("|") === "Leo: Intermediate · 3.5. No group here trains at that level. Private Lessons are for any age and level." &&
      teen.rail === "Built for Novice and High Performance. Leo's tier, Intermediate, is not one of them.",
    `${teen.lines.join(" | ")} / ${teen.rail}`
  );
  const beginnerTeen = draw(fit, [player({ level: 1, ageBand: "teen" })]);
  check(
    "a Beginner teen is told the Beginner group's ages, never that no group trains at Beginner",
    beginnerTeen.lines.join("|") === "Leo: Beginner · 1.0. The Beginner Junior Bootcamp is for ages 7–10. Private Lessons are for any age and level.",
    beginnerTeen.lines.join(" | ")
  );
  const adultHere = draw(fit, [self({ level: 3 })]);
  check(
    "an adult is told the groups' ages here, then the Adult group at their level, linked to its card; no rail",
    adultHere.lines.join("|") === "You: Intermediate · 3.0. The groups here are for ages 7–17. The Intermediate Adult Bootcamp trains at that level." &&
      hasLink(adultHere, "/programs/bootcamps#adult-intermediate", "Intermediate Adult Bootcamp") &&
      adultHere.rail === null,
    `${adultHere.lines.join(" | ")} / ${JSON.stringify(adultHere.links)} / ${adultHere.rail}`
  );

  const fits = draw(fit, [player({ id: "leo", level: 1.5 }), player({ id: "ava", name: "Ava Sample", level: 5.5, ageBand: "teen" })]);
  check(
    "a player who fits is told which group; its ages only where their band does not settle it (a junior, 7–13, and the 7–10 group)",
    fits.lines.join("|") === "Leo: Beginner · 1.5. The Beginner Junior Bootcamp trains at that level, for ages 7–10.|Ava: High Performance · 5.5. The High Performance Youth Bootcamp trains at that level.",
    fits.lines.join(" | ")
  );
  check("…the group here is named, not linked, and the marker is the first placed player's, on a lit tier", fits.links.length === 0 && fits.rail === "Built for Beginner, Novice and High Performance. Leo's tier, Beginner, is one of them.", `${JSON.stringify(fits.links)} / ${fits.rail}`);
}

// ── 3. Fault (b): a player under 16 on Adult Bootcamps ──────────────────────
async function adultChecks() {
  console.log("3. (b) Adult Bootcamps is for 16 and up, and the panel reads age");
  setCohortRows([]);
  const fit = (await fitFor(ADULT))!;

  const novice = draw(fit, [parent(), player({ level: 2 })]);
  check(
    "(b) a Novice junior is not told they fit: the groups' ages, then the Youth group at their level",
    novice.lines.join("|") === "Leo: Novice · 2.0. The groups here are for ages 16 and up. The Novice Youth Bootcamp trains at that level, for ages 11–15.",
    novice.lines.join(" | ")
  );
  check("(b) …linked to its card on Youth Bootcamps", hasLink(novice, "/programs/youth-programs#youth-11-15", "Novice Youth Bootcamp"), JSON.stringify(novice.links));
  check("(b) …and no rail, which would light the adult groups' levels as theirs", novice.rail === null && !/is in this range|is one of them/.test(novice.html));

  const intermediate = draw(fit, [player({ level: 3 })]);
  check(
    "(b) an Intermediate junior, whose level is one an adult group carries, is still not told they fit",
    intermediate.lines.join("|") === "Leo: Intermediate · 3.0. The groups here are for ages 16 and up. Private Lessons are for any age and level." && intermediate.rail === null,
    `${intermediate.lines.join(" | ")} / ${intermediate.rail}`
  );
  for (const [who, over] of [
    ["a teen, 14–17", { ageBand: "teen" }],
    ["a minor with no age band", { ageBand: null, isMinor: true }],
  ] as const) {
    const drawn = draw(fit, [player({ level: 3, ...over })]);
    check(
      `(b) ${who}: not told they fit, by the adult line's rule`,
      drawn.lines.join("|") === "Leo: Intermediate · 3.0. The groups here are for ages 16 and up. Private Lessons are for any age and level.",
      drawn.lines.join(" | ")
    );
  }
  const unranked = draw(fit, [player()]);
  check(
    "(b) a junior with no level yet is pointed to Youth Bootcamps",
    unranked.lines.join("|") === "Leo: The groups here are for ages 16 and up. Youth Bootcamps are for ages 7–17." && hasLink(unranked, "/programs/youth-programs", "Youth Bootcamps"),
    `${unranked.lines.join(" | ")} / ${JSON.stringify(unranked.links)}`
  );

  const you = draw(fit, [self({ level: 3 })]);
  check(
    "an adult at Intermediate is told the Intermediate Adult Bootcamp, with the rail's marker on a lit tier",
    you.lines.join("|") === "You: Intermediate · 3.0. The Intermediate Adult Bootcamp trains at that level." &&
      you.rail === "Built for Beginner, Intermediate and Advanced. Your tier, Intermediate, is one of them.",
    `${you.lines.join(" | ")} / ${you.rail}`
  );
  const between = draw(fit, [self({ level: 2.5 })]);
  check(
    "an adult at Novice, which no adult group carries, is told so",
    between.lines.join("|") === "You: Novice · 2.5. No group here trains at that level. Private Lessons are for any age and level." &&
      between.rail === "Built for Beginner, Intermediate and Advanced. Your tier, Novice, is not one of them.",
    `${between.lines.join(" | ")} / ${between.rail}`
  );
  const top = draw(fit, [self({ level: 6 })]);
  check(
    "…and at High Performance, the line says \"that level\", never \"High Performance\" alone, which would read as the youth group",
    top.lines.join("|") === "You: High Performance · 6.0. No group here trains at that level. Private Lessons are for any age and level.",
    top.lines.join(" | ")
  );
  const unrankedAdult = draw(fit, [self()]);
  check("an adult with no level yet, whose age the groups take, gets no line", unrankedAdult.lines.length === 0 && unrankedAdult.rail === null);

  const topChild = draw(fit, [player({ level: 6 })]);
  const groupName = linkClasses(topChild, "High Performance Youth Bootcamp");
  const programName = linkClasses(intermediate, "Private Lessons");
  check(
    "a High Performance child is pointed to the High Performance Youth Bootcamp, whose name may wrap, so it never runs past the panel on a 320px phone; a program's name stays whole",
    topChild.lines.join("|") === "Leo: High Performance · 6.0. The groups here are for ages 16 and up. The High Performance Youth Bootcamp trains at that level, for ages 12–17." &&
      groupName !== null && !groupName.includes("whitespace-nowrap") &&
      programName !== null && programName.includes("whitespace-nowrap"),
    `${topChild.lines.join(" | ")} / ${groupName?.join(" ")} / ${programName?.join(" ")}`
  );
}

// ── 4. Private Lessons ──────────────────────────────────────────────────────
async function lessonsChecks() {
  console.log("4. Private Lessons: any age and level");
  setCohortRows([]);
  const fit = (await fitFor(LESSONS))!;
  const drawn = draw(fit, [player({ level: 3 }), player({ id: "ava", name: "Ava Sample" })]);
  check(
    "a placed child reads that Private Lessons are for any age and level; one with no level gets no line",
    drawn.lines.join("|") === "Leo: Intermediate · 3.0. Private Lessons are for any age and level." && drawn.links.length === 0,
    drawn.lines.join(" | ")
  );
  check("the rail spans the whole ladder, with the marker in it", drawn.rail === "Built for Beginner to High Performance, levels 1.0 to 7.0. Leo's tier, Intermediate, is in this range.", String(drawn.rail));
}

// ── 5. The cards are the source ─────────────────────────────────────────────
async function blockChecks() {
  console.log("5. An open block counts, at a level the lineup has none for");
  setCohortRows([block("youth-intermediate", { level_min: 3, level_max: 3.5 })]);
  const youth = (await fitFor(YOUTH))!;
  const drawn = draw(youth, [player({ level: 3 })]);
  check(
    "an open Youth block at Intermediate: the Intermediate child is told that group, and the rail lights Intermediate",
    drawn.lines.join("|") === "Leo: Intermediate · 3.0. The Intermediate Youth Bootcamp trains at that level." &&
      drawn.rail === "Built for Beginner, Novice, Intermediate and High Performance. Leo's tier, Intermediate, is one of them.",
    `${drawn.lines.join(" | ")} / ${drawn.rail}`
  );
  const adultPage = draw((await fitFor(ADULT))!, [player({ level: 3 })]);
  check(
    "…and the Adult page points the same child to it, linked to its card",
    adultPage.lines.join("|") === "Leo: Intermediate · 3.0. The groups here are for ages 16 and up. The Intermediate Youth Bootcamp trains at that level." &&
      adultPage.links.some((l) => l.text === "Intermediate Youth Bootcamp" && l.href.startsWith("/programs/youth-programs#")) &&
      (await cardIds(YOUTH)).includes(adultPage.links[0].href.split("#")[1]),
    `${adultPage.lines.join(" | ")} / ${JSON.stringify(adultPage.links)}`
  );

  setCohortRows([block("adult-any", { program_id: ADULT, level_min: 1, level_max: 7 })]);
  const anyLevel = draw((await fitFor(ADULT))!, [self({ level: 2 })]);
  check(
    "an open Adult block for every level: an adult at Novice is told it takes every level, and the rail spans the ladder",
    anyLevel.lines.join("|") === "You: Novice · 2.0. The Adult Bootcamp takes every level." &&
      anyLevel.rail === "Built for Beginner to High Performance, levels 1.0 to 7.0. Your tier, Novice, is in this range.",
    `${anyLevel.lines.join(" | ")} / ${anyLevel.rail}`
  );
  setCohortRows([]);
}

// ── 6. The age answer ───────────────────────────────────────────────────────
function ageChecks() {
  console.log("6. The three-way age answer never says more than the site's age rule");
  const players: AgePlayer[] = [
    { age_band: "junior", is_minor: true },
    { age_band: "teen", is_minor: true },
    { age_band: "adult", is_minor: false },
    { age_band: "", is_minor: false },
    { age_band: null, is_minor: true },
    { age_band: null, is_minor: false },
  ];
  const groups = [...programGroups, { ageMin: 7, ageMax: 17 }, { ageMin: null, ageMax: 12 }];
  const mismatches = groups.flatMap((g) =>
    players.filter((p) => (groupAgeFit(g, p) === "none") !== !groupTakesPlayerAge(g, p)).map((p) => `${g.ageMin}-${g.ageMax}/${p.age_band}`)
  );
  check('"none" exactly where groupTakesPlayerAge says no', mismatches.length === 0, mismatches.join(", "));
  const fit = (min: number | null, max: number | null, p: AgePlayer) => groupAgeFit({ ageMin: min, ageMax: max }, p);
  check(
    '"all" only where every age the band allows is in the group\'s range',
    fit(16, null, players[2]) === "all" && fit(12, 17, players[1]) === "all" && fit(null, null, players[0]) === "all" && fit(7, 17, players[0]) === "all" &&
      fit(7, 10, players[0]) === "some" && fit(11, 15, players[1]) === "some" && fit(7, 10, players[4]) === "some" &&
      fit(16, null, players[1]) === "none" && fit(16, null, players[4]) === "none" && fit(7, 17, players[2]) === "none"
  );
}

// ── 7. The rail ─────────────────────────────────────────────────────────────
function railChecks() {
  console.log("7. The rail: a marker on a set of tiers, the span's unchanged");
  const rail = (props: Parameters<typeof TierLine>[0]) => renderToStaticMarkup(createElement(TierLine, props));
  const label = (html: string) => unescape(html.match(/role="img" aria-label="([^"]*)"/)?.[1] ?? "");
  const off = rail({ variant: "rail", size: "sm", tiers: [1, 2, 5], marker: { level: 3, label: "Maya" }, labels: "ends" });
  check("a set with a marker off it: named, drawn over its pip", label(off) === "Built for Beginner, Novice and High Performance. Maya's tier, Intermediate, is not one of them." && off.includes(">Maya</span>"), label(off));
  const on = rail({ variant: "rail", size: "sm", tiers: [1, 3, 4], marker: { level: 3.5, label: "You" }, labels: "ends" });
  check("…on it: \"Your tier, Intermediate, is one of them.\"", label(on) === "Built for Beginner, Intermediate and Advanced. Your tier, Intermediate, is one of them.", label(on));
  check("a set with no marker reads as before", label(rail({ variant: "rail", tiers: [1, 2, 5] })) === "Built for Beginner, Novice and High Performance");
  check(
    "a span's marker reads as before",
    label(rail({ variant: "rail", span: { min: 1, max: 2.5 }, marker: { level: 2.5, label: "Maya" } })) === "Built for Beginner to Novice, levels 1.0 to 2.5. Maya's tier, Novice, is in this range."
  );
}

// ── 8. The wiring ───────────────────────────────────────────────────────────
function wiringChecks() {
  console.log("8. The wiring");
  const viewer = read("src/components/programs/ProgramViewer.tsx");
  check(
    "the panel reads each line and its rail from src/lib/panelFit.ts, and no longer compares with a span",
    viewer.includes("panelLine(p, fit)") && viewer.includes("panelRail(first, fit.here)") && !/this program's levels|cohortAdmitsLevel|formatTierSpan|span=\{span\}/.test(viewer)
  );
  check("the request lists whether each player is a minor, as the panel reads it", read("src/app/api/participants/route.ts").includes("isMinor: playerIsMinor(p),") && viewer.includes("isMinor?: boolean;"));
  const voice = read("ops/briefs/voice.md");
  check(
    "the voice brief has the new lines, and the old ones as retired",
    voice.includes("No group here trains at that level.") && voice.includes("The groups here are for ages 16 and up.") && voice.includes("inside this program's levels")
  );
  const testLine = (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts.test;
  check("npm test runs this file exactly once", count(testLine, "test-panel-levels-ages.ts") === 1);
}

async function main() {
  await pageChecks();
  await youthChecks();
  await adultChecks();
  await lessonsChecks();
  await blockChecks();
  ageChecks();
  railChecks();
  wiringChecks();
  if (failed > 0) {
    console.error(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
