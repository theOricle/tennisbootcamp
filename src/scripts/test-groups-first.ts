// Run from project root: npx tsx src/scripts/test-groups-first.ts
//
// Pins backlog #76: a program page shows its groups first on a phone.
//  1. On a phone (below md) the page reads: the breadcrumb, the photo, the
//     label, the title, its sentence, the ages and levels, then the groups:
//     the heading, one line that says how to pick (by age only where the
//     groups' ages differ) and offers the quiz, the cards. The paragraph,
//     the price box and the line that summed the cards up no longer come
//     before them. Private Lessons, which has no card, keeps its paragraph
//     and its price box there, with its one ask.
//  2. A signed-in holder's panel is under the cards on a phone and in the
//     price box from md: one of them at any width, so a screen reader meets
//     it once. It says there is nothing else to do only to a family whose
//     players are all placed or have taken the quiz.
//  3. From md the photo has no height of its own, so it ends level with the
//     text beside it; each photo says where its crop holds. The paragraph is
//     two sentences at 16px, about 65 characters a line.
//  4. At every width: the top names the places only once every card has one,
//     and the Course markup lists the named clubs either way;
//     one hairline parts "Good to know" from what follows; "Cancellations
//     and make-ups" says one sentence, built from COOLING_OFF_DAYS and true
//     to the Program Policies; with no block open the email form stands
//     alone under #cohorts for a visitor; and on a phone no sentence outside
//     the cards is under 16px, while a computer keeps the line heights it had.
//
// Pages render through the stand-in database client (stub-cohort-reads.ts),
// with sample blocks only. What a width shows is read from each element's own
// display classes, as Tailwind orders them. Exits non-zero on any failure.

// First: the page imports server-only modules and reads the open blocks
// through the stand-in client.
import "./stub-server-only";
import { setCohortRows } from "./stub-cohort-reads";
import "./stub-static-images";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Fragment, cloneElement, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import RefundPolicyPage from "../app/legal/refund-policy/page";
import ProgramDetailPage from "../app/programs/[slug]/page";
import { ProgramViewerPanel, ViewerSwap, everyPlayerPastQuiz } from "../components/programs/ProgramViewer";
import { EmailCapture } from "../components/sections/EmailCapture";
import { GoodToKnow } from "../components/sections/GoodToKnow";
import { PLACE_TO_BE_ANNOUNCED, locations } from "../content/locations";
import { CANCELLATION_LINE, COOLING_OFF_DAYS } from "../content/policies";
import {
  COHORT_LENGTH,
  COHORT_LENGTH_ADJ,
  COHORT_TOTAL_CENTS,
  COHORT_WEEKS,
  groupsForProgram,
  listedPrograms,
  priceLineFor,
} from "../content/programs";
import { todayIso } from "../lib/cohortVisibility";
import type { CohortRow } from "../lib/cohortsDb";
import { groupCards, cardsHeading } from "../lib/groupBlocks";
import { GROUPS_ANCHOR, JOIN_CTA_LABEL, QUIZ_CTA_LABEL, QUIZ_SIDE_LEAD } from "../lib/mainAction";
import { TIMES_TO_BE_ANNOUNCED, agesChipLabel, groupAgeLabel, isArrangedGroup, programLevelTags } from "../lib/programCatalog";
import { tierById } from "../lib/tiers";
import type { Program } from "../types/program";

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

// ── What a width shows ──────────────────────────────────────────────────────
/** A phone, a tablet, a small laptop and a desktop. */
const PHONE = 390;
const TABLET = 768;
const LAPTOP = 1024;
const DESKTOP = 1440;

type El = { tag: string; attrs: Record<string, string>; classes: string[]; children: (El | string)[] };

const unescape = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

const VOID = new Set(["img", "input", "br", "hr", "meta", "link"]);

/** React's static markup as a tree. Its attribute values hold no raw "<" or ">". */
function parse(html: string): El {
  const root: El = { tag: "root", attrs: {}, classes: [], children: [] };
  const open = [root];
  const clean = html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<!--[\s\S]*?-->/g, "");
  for (const [, close, tag, attrText, selfClosed, text] of clean.matchAll(
    /<\/([\w-]+)>|<([\w-]+)((?:\s+[\w:@.-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g
  )) {
    const parent = open[open.length - 1];
    if (text !== undefined) parent.children.push(unescape(text));
    else if (close !== undefined) open.pop();
    else {
      const attrs = Object.fromEntries(
        [...attrText.matchAll(/([\w:@.-]+)(?:="([^"]*)")?/g)].map(([, name, value]) => [name, unescape(value ?? "")])
      );
      const el: El = { tag, attrs, classes: (attrs.class ?? "").split(/\s+/).filter(Boolean), children: [] };
      parent.children.push(el);
      if (!selfClosed && !VOID.has(tag)) open.push(el);
    }
  }
  return root;
}

const SCREENS = { sm: 640, md: 768, lg: 1024, xl: 1280 };
const DISPLAY = /^(?:block|inline|inline-block|flex|inline-flex|grid|inline-grid|contents|table)$/;

/** Whether an element is drawn at this width: its plain display class, then each screen's, narrow to wide. */
function drawn(el: El, width: number): boolean {
  let shown = true;
  const apply = (cls: string) => {
    if (cls === "hidden") shown = false;
    else if (DISPLAY.test(cls)) shown = true;
  };
  el.classes.filter((c) => !c.includes(":")).forEach(apply);
  for (const [name, from] of Object.entries(SCREENS)) {
    const prefix = width >= from ? `${name}:` : `max-${name}:`;
    el.classes.filter((c) => c.startsWith(prefix)).forEach((c) => apply(c.slice(prefix.length)));
  }
  return shown;
}

/** The tree with everything `display: none` at this width gone, as a browser, a Tab key and a screen reader all meet it. */
function at(el: El, width: number): El {
  return { ...el, children: el.children.flatMap((c): (El | string)[] => (typeof c === "string" ? [c] : drawn(c, width) ? [at(c, width)] : [])) };
}

/** Every element, in the order the page gives them. */
const elements = (el: El): El[] => el.children.flatMap((c) => (typeof c === "string" ? [] : [c, ...elements(c)]));

const tidy = (s: string) => s.replace(/\s+/g, " ").replace(/ ([,.?;:])/g, "$1").trim();
/** The words an element shows; without the ones only a screen reader gets, unless asked. */
const words = (el: El | undefined, readerToo = false): string =>
  el
    ? tidy(
        el.children
          .map((c) => (typeof c === "string" ? c : c.classes.includes("sr-only") && !readerToo ? "" : words(c, readerToo)))
          .join(" ")
      )
    : "";

// ── Who is looking ──────────────────────────────────────────────────────────
/** Stands for the holder's panel, whose own words need the signed-in request. */
const PANEL = "The holder's panel";

/** The page with its "who is looking" parts settled one way, as the browser settles them after its one request. */
function settle(node: ReactNode, who: "guest" | "member"): ReactNode {
  if (Array.isArray(node)) return node.map((child) => settle(child, who));
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<{ guest?: ReactNode; member?: ReactNode; children?: ReactNode }>;
  if (el.type === ViewerSwap) return settle(el.props[who], who);
  const { children } = el.props;
  // Passed as arguments, the way JSX passes them, so React asks for no keys.
  const settled = Array.isArray(children) ? children.map((c) => settle(c, who)) : [settle(children, who)];
  if (el.type === ProgramViewerPanel) {
    return who === "guest" ? createElement(Fragment, null, ...settled) : createElement("div", { "data-viewer-panel": "" }, PANEL);
  }
  return children === undefined ? el : cloneElement(el, undefined, ...settled);
}

async function pageFor(slug: string, who: "guest" | "member" = "guest"): Promise<El> {
  const tree = await ProgramDetailPage({ params: Promise.resolve({ slug }) });
  return parse(renderToStaticMarkup(createElement("div", null, settle(tree, who))));
}

/** The page's Course markup, as a search engine reads it; "" when it has none. */
async function courseMarkup(slug: string): Promise<string> {
  const html = renderToStaticMarkup(createElement("div", null, await ProgramDetailPage({ params: Promise.resolve({ slug }) })));
  const scripts = [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map(([, json]) => json);
  return scripts.find((json) => JSON.parse(json)["@type"] === "Course") ?? "";
}

// ── Sample blocks (never real people or dates) ──────────────────────────────
const CLUB = locations[0];
function saturdayFrom(days: number): string {
  const day = new Date(Date.parse(`${todayIso()}T12:00:00Z`) + days * 86_400_000);
  while (day.getUTCDay() !== 6) day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
}
const block = (id: string, note: string | null, over: Partial<CohortRow> = {}): CohortRow => ({
  id,
  program_id: "youth-programs",
  label: `Sample ${id}`,
  level_min: 1,
  level_max: 1.5,
  location_label: note,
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

// ── Finding things on a page ────────────────────────────────────────────────
const program = (slug: string): Program => listedPrograms.find((p) => p.slug === slug)!;
const WITH_CARDS = ["youth-programs", "bootcamps"];
const LESSONS = "private-lessons";
/** How to pick, over the cards: by age only where the groups' ages differ (the check on it is in part 1). */
const LINE: Record<string, string> = {
  "youth-programs": "Pick a group by age and level.",
  bootcamps: "Pick a group by level.",
};
const QUIZ_LINE = `${QUIZ_SIDE_LEAD} ${QUIZ_CTA_LABEL}`;

const isCard = (el: El) => el.tag === "article";
const isPanel = (el: El) => "data-viewer-panel" in el.attrs;
const isPriceBox = (el: El) => el.classes.includes("bg-[#B4E655]/5") && el.classes.includes("p-5");
const isHeading = (text: string) => (el: El) => /^h[1-6]$/.test(el.tag) && words(el) === text;
const isParagraph = (p: Program) => (el: El) => el.tag === "p" && words(el) === p.longDescription;
const find = (page: El, test: (el: El) => boolean) => elements(page).find(test);
const all = (page: El, test: (el: El) => boolean) => elements(page).filter(test);
/** Where each of these stands in the page's order, -1 for one that is not drawn. */
const places = (page: El, ...tests: ((el: El) => boolean)[]) => tests.map((t) => elements(page).findIndex(t));
const ascending = (spots: number[]) => spots.every((spot, i) => spot !== -1 && (i === 0 || spot > spots[i - 1]));
/** The words from the title to the groups' heading: what the top of the page says. */
function topWords(page: El, p: Program): string {
  const text = words(page);
  const from = text.indexOf(p.description);
  const to = p.slug in LINE ? text.indexOf(LINE[p.slug]) : -1;
  return text.slice(from, to === -1 ? undefined : to);
}

// ── 1. A phone ──────────────────────────────────────────────────────────────
async function phoneChecks() {
  console.log("1. On a phone: photo, title, ages and levels, then the groups");
  // The line read "Pick a group by age and level." on both programs, beside
  // three adult cards that all say "Ages 16 and up".
  const ages = Object.fromEntries(WITH_CARDS.map((slug) => [slug, [...new Set(groupsForProgram(slug).filter((g) => !isArrangedGroup(g)).map(groupAgeLabel))]]));
  check(
    "the line over the cards names the age only where the groups' ages differ: youth's do, every adult group is 16 and up",
    ages["youth-programs"].length > 1 && ages.bootcamps.join() === "16 and up" && WITH_CARDS.every((slug) => LINE[slug].includes("age") === ages[slug].length > 1),
    JSON.stringify(ages)
  );
  for (const rows of [[], [block("open", "newtonbrook"), block("adult-open", null, { program_id: "bootcamps", level_min: 3, level_max: 3.5 })]]) {
    setCohortRows(rows);
    const state = rows.length ? "a block open" : "no block open";
    for (const slug of WITH_CARDS) {
      const p = program(slug);
      const groups = groupsForProgram(slug).filter((g) => !isArrangedGroup(g));
      const page = at(await pageFor(slug), PHONE);
      const spots = places(
        page,
        (el) => el.attrs["aria-label"] === "Breadcrumb",
        (el) => el.tag === "img" && el.attrs.alt === p.photo?.alt,
        (el) => el.tag === "span" && words(el) === p.type,
        isHeading(p.title),
        (el) => el.tag === "p" && words(el) === p.description,
        (el) => el.tag === "span" && words(el) === agesChipLabel(groups),
        (el) => el.tag === "h2" && el.attrs.id === GROUPS_ANCHOR,
        (el) => el.tag === "p" && words(el) === `${LINE[slug]} ${QUIZ_LINE}`,
        isCard
      );
      check(`${slug}, ${state}: breadcrumb, photo, label, title, its sentence, ages, then the groups' heading, one line and the first card`, ascending(spots), spots.join(", "));
      check(
        `${slug}, ${state}: no paragraph, no price box and no line summing the cards up, before the cards or after`,
        !find(page, isParagraph(p)) && !find(page, isPriceBox) && !topWords(page, p).includes("$"),
        topWords(page, p)
      );
      const quizLinks = all(page, (el) => el.tag === "a" && words(el) === QUIZ_CTA_LABEL);
      check(
        `${slug}, ${state}: the quiz is a link with its exact label in the line over the cards, for this program, and again only in the closing`,
        quizLinks.length === 2 && quizLinks.every((a) => a.attrs.href === `/intake?program=${slug}`) && words(find(page, (el) => el.tag === "p" && elements(el).includes(quizLinks[0]))).startsWith(LINE[slug]),
        quizLinks.map((a) => a.attrs.href).join(", ")
      );
    }
  }

  setCohortRows([]);
  for (const slug of WITH_CARDS) {
    const p = program(slug);
    const groups = groupsForProgram(slug).filter((g) => !isArrangedGroup(g));
    const cards = groupCards(groups, []);
    const tags = programLevelTags(groups) ?? [];
    const expected = [
      `Our Programs › ${p.title}`,
      p.type,
      p.title,
      p.description,
      agesChipLabel(groups),
      ...tags.map((id) => tierById(id).name),
      cardsHeading(cards),
      LINE[slug],
      QUIZ_LINE,
      tierById(cards[0].group.level!).name,
      cards[0].group.name,
    ].join(" ");
    const text = words(at(await pageFor(slug), PHONE));
    check(`${slug}: and those are all the words over the first card's title`, text.startsWith(expected), `${text.slice(0, expected.length)} | ${expected}`);
  }

  const lessons = at(await pageFor(LESSONS), PHONE);
  const p = program(LESSONS);
  check(
    "Private Lessons: the sentence, the paragraph, then the price box with its one ask, before the levels",
    ascending(
      places(
        lessons,
        isHeading(p.title),
        (el) => el.tag === "p" && words(el) === p.description,
        isParagraph(p),
        isPriceBox,
        (el) => el.tag === "a" && words(el) === "Ask about lessons",
        isHeading("Levels in this program")
      )
    ) && all(lessons, isPriceBox).length === 1
  );
  const hp = find(at(await pageFor("youth-programs"), PHONE), (el) => isCard(el) && el.attrs.id === "high-performance");
  check("the High Performance card still answers to #high-performance, clear of the header", hp !== undefined && hp.classes.some((c) => c.startsWith("scroll-mt-")));
}

// ── 2. A signed-in holder ───────────────────────────────────────────────────
async function holderChecks() {
  console.log("2. A signed-in holder: one panel at any width, under the cards on a phone");
  setCohortRows([]);
  for (const slug of WITH_CARDS) {
    const whole = await pageFor(slug, "member");
    const phone = at(whole, PHONE);
    const lastCard = elements(phone).lastIndexOf(all(phone, isCard).at(-1)!);
    const [panel, goodToKnow] = places(phone, isPanel, isHeading("Good to know"));
    check(`${slug} on a phone: one panel, after the last card and before Good to know`, all(phone, isPanel).length === 1 && lastCard !== -1 && panel > lastCard && panel < goodToKnow, `${lastCard}, ${panel}, ${goodToKnow}`);
    for (const width of [TABLET, LAPTOP, DESKTOP]) {
      const page = at(whole, width);
      check(
        `${slug} at ${width}: one panel, in the price box, before the groups`,
        all(page, isPanel).length === 1 && all(page, (el) => isPriceBox(el) && elements(el).some(isPanel)).length === 1 && ascending(places(page, isHeading(program(slug).title), isPanel, isCard))
      );
    }
    const form = find(phone, (el) => el.attrs.id === "cohorts");
    check(`${slug}: their own line over the email form, and no closing`, words(form).startsWith("You're on our list: our coaches place you in a group by level and schedule, and your group, dates and price land on your dashboard. ") && !find(phone, (el) => el.attrs.id === "join-closing-title"), words(form));
  }
  for (const width of [PHONE, DESKTOP]) {
    const page = at(await pageFor(LESSONS, "member"), width);
    check(`${LESSONS} at ${width}: one panel, in the price box`, all(page, isPanel).length === 1 && elements(find(page, isPriceBox)!).some(isPanel));
  }
  const viewer = read("src/components/programs/ProgramViewer.tsx");
  check("the panel's copies share the page's one request, and its sentences are 16px on a phone", count(viewer, "fetch(") === 1 && !/(?<![:\w-])text-(?:sm|xs)\b/.test(viewer.slice(viewer.indexOf("export function ProgramViewerPanel"))));

  // "There is nothing else you need to do." stood in every holder's panel, under a line that still offered some of them the quiz. The players are as the page's one request lists them.
  const player = (over: Partial<Parameters<typeof everyPlayerPastQuiz>[0][number]> = {}) => ({ id: "child", name: "Sample Child", relationship: "child", level: null, ageBand: null, selfLevel: null, ...over });
  const holder = (over: Parameters<typeof player>[0] = {}) => player({ id: "holder", name: "Sample Holder", relationship: "self", ...over });
  const asked = { ageBand: "junior", selfLevel: "rally" };
  check("nothing else to do: not a holder with no quiz answers, nor an account with no player", !everyPlayerPastQuiz([holder()]) && !everyPlayerPastQuiz([]));
  check("…a holder placed by a coach, or with any quiz answer on file (\"\" is Prefer not to say)", [{ level: 3 }, { ageBand: "adult" }, { selfLevel: "rally" }, { selfLevel: "" }].every((over) => everyPlayerPastQuiz([holder(over)])));
  check("…a family only when that is true of every player: one child still to take it leaves the sentence out", everyPlayerPastQuiz([holder(asked), player(asked), player({ id: "second", level: 2 })]) && !everyPlayerPastQuiz([holder(asked), player(asked), player({ id: "second" })]) && !everyPlayerPastQuiz([holder(asked), player()]));
  check("…a parent who signed up only their children is not one of the players, by the dashboard's rule", everyPlayerPastQuiz([holder(), player(asked)]));
  check(
    "…and until then the panel ends after its first sentence",
    /Our coaches place every player by level and schedule\.\s*\{everyPlayerPastQuiz\(viewer\.players\) && " There is nothing else you need to do\."\}\s*<\/p>/.test(viewer) && count(viewer, "nothing else you need to do") === 1
  );
  const participants = read("src/app/api/participants/route.ts");
  check("the request lists each player's level and quiz answers", ["level: p.level,", "ageBand: p.age_band ?? null,", "selfLevel: p.self_level ?? null,"].every((field) => participants.includes(field)));
  const src = read("src/app/programs/[slug]/page.tsx");
  check("the page is still one static page: rebuilt each minute, reading no request and fetching nothing itself", src.includes("export const revalidate = 60;") && !/\b(?:cookies|headers|fetch)\(|searchParams|"use client"|force-dynamic/.test(src));
}

// ── 3. A computer ───────────────────────────────────────────────────────────
async function computerChecks() {
  console.log("3. From md: the photo as tall as the text, the paragraph two sentences");
  setCohortRows([]);
  const twoSentences = `In every class, players rotate between tennis drills and fitness drills built for tennis, then finish with point play. Each cohort is a fixed group that trains together for ${COHORT_LENGTH}.`;
  for (const slug of WITH_CARDS) check(`${slug}: the paragraph is what happens in a class and the fixed group, nothing more`, program(slug).longDescription === twoSentences, program(slug).longDescription);

  for (const p of listedPrograms) {
    const whole = await pageFor(p.slug);
    for (const width of [TABLET, DESKTOP]) {
      const page = at(whole, width);
      const order = [(el: El) => el.tag === "img" && el.attrs.alt === p.photo?.alt, isHeading(p.title), isParagraph(p), isPriceBox];
      check(`${p.slug} at ${width}: photo, title, paragraph, price box${p.slug === LESSONS ? "" : ", then the cards"}, in that order`, ascending(places(page, ...order, ...(p.slug === LESSONS ? [] : [isCard]))));
    }
    const paragraph = find(whole, isParagraph(p));
    check(`${p.slug}: the paragraph is 16px, its lines at most 28rem (about 65 characters)`, paragraph !== undefined && ["text-base", "max-w-md"].every((c) => paragraph.classes.includes(c)), paragraph?.classes.join(" "));

    const figure = find(whole, (el) => el.tag === "figure");
    const image = figure && elements(figure).find((el) => el.tag === "img");
    check(
      `${p.slug}: the photo is 2:1 on a phone and has no height of its own from md, so it fills the rows beside it`,
      ["aspect-[2/1]", "md:aspect-auto", "lg:row-span-2"].every((c) => figure?.classes.includes(c)) && ["absolute", "inset-0", "h-full", "w-full", "object-cover"].every((c) => image?.classes.includes(c)),
      `${figure?.classes.join(" ")} | ${image?.classes.join(" ")}`
    );
    check(`${p.slug}: …cropped where the photo says the player is`, /^object-\[\d+%_\d+%\]/.test(p.photo?.crop ?? "") && (p.photo?.crop ?? "-").split(" ").every((c) => image?.classes.includes(c)), p.photo?.crop);
    const hero = find(whole, (el) => el.children.includes(figure!));
    check(`${p.slug}: …${p.photo?.pair ? "in a wider column, for two people" : "in the usual column, for one player"}`, hero !== undefined && hero.classes.some((c) => c.startsWith("lg:grid-cols-")) === (p.photo?.pair === true), hero?.classes.join(" "));
    // The level ladder is drawn from the top down; it holds nothing to Tab to.
    const moved = elements(whole).filter((el) => el.classes.some((c) => /(?:^|:)-?order-|flex-(?:row|col)-reverse/.test(c)));
    const tabStops = (el: El) => elements(el).filter((e) => ["a", "button", "input", "select", "textarea"].includes(e.tag) || "tabindex" in e.attrs);
    check(`${p.slug}: nothing a Tab key reaches is drawn out of its order`, tabStops(whole).length > 1 && moved.every((el) => tabStops(el).length === 0) && tabStops(whole).every((el) => !(Number(el.attrs.tabindex) > 0)), moved.map((el) => el.classes.join(" ")).join(" | "));
  }

  const boxWords = [
    `${COHORT_LENGTH_ADJ.charAt(0).toUpperCase()}${COHORT_LENGTH_ADJ.slice(1)} cohorts · ${TIMES_TO_BE_ANNOUNCED}`,
    priceLineFor(`$${COHORT_TOTAL_CENTS / 100} for ${COHORT_WEEKS} classes`),
    JOIN_CTA_LABEL,
    QUIZ_LINE,
    "Book Your Assessment Optional, if you want your level confirmed before you enroll.",
  ].join(" ");
  for (const slug of WITH_CARDS) {
    const box = words(find(at(await pageFor(slug), DESKTOP), isPriceBox));
    check(`${slug}: the price box as it was: schedule, price, ${JOIN_CTA_LABEL}, the quiz, the optional assessment`, box === boxWords, box);
  }
  for (const slug of WITH_CARDS) {
    const line = words(find(at(await pageFor(slug), DESKTOP), (el) => el.tag === "p" && words(el).startsWith("Pick a group")));
    check(`${slug}: the line over the cards leaves the quiz to the price box there`, line === LINE[slug], line);
  }
}

// ── 4. Every width ──────────────────────────────────────────────────────────
async function everyWidthChecks() {
  console.log("4. At every width: places, one line, the cancellation sentence, one email form");
  // Place: at the top only once every card has one.
  setCohortRows([]);
  for (const p of listedPrograms) {
    const page = await pageFor(p.slug);
    check(`${p.slug}, no block open: the top says no "${PLACE_TO_BE_ANNOUNCED}"`, [PHONE, DESKTOP].every((w) => topWords(at(page, w), p) !== "" && !topWords(at(page, w), p).includes(PLACE_TO_BE_ANNOUNCED)), topWords(at(page, DESKTOP), p));
  }
  const youth = program("youth-programs");
  setCohortRows([block("unplaced", null)]);
  const unplaced = at(await pageFor(youth.slug), DESKTOP);
  check("a block open with no place set: still no place line at the top, and its card says it", !topWords(unplaced, youth).includes(PLACE_TO_BE_ANNOUNCED) && words(find(unplaced, isCard)).includes(PLACE_TO_BE_ANNOUNCED), topWords(unplaced, youth));
  // Re-pinned: the top named whatever places the open blocks had, so one group
  // at a club read as the whole program at that club, beside a card that still
  // said "Location to be announced". Every card has a place now, or the top has none.
  const TYPED = "Sample Park, court 3";
  const second = { level_min: 2, level_max: 2.5 };
  const third = { level_min: 5, level_max: 7 };
  const partly: [string, CohortRow[], string[]][] = [
    ["one group open, at a club", [block("club", CLUB.id)], [CLUB.name, PLACE_TO_BE_ANNOUNCED, PLACE_TO_BE_ANNOUNCED]],
    ["all three open, one with no place yet", [block("club", CLUB.id), block("typed", TYPED, second), block("none", null, third)], [CLUB.name, TYPED, PLACE_TO_BE_ANNOUNCED]],
  ];
  for (const [state, rows, onCards] of partly) {
    setCohortRows(rows);
    for (const width of [PHONE, DESKTOP]) {
      const page = at(await pageFor(youth.slug), width);
      const top = topWords(page, youth);
      check(`${state}, at ${width}: the top names no place and links no map`, top !== "" && ![CLUB.name, TYPED, PLACE_TO_BE_ANNOUNCED, "Google Maps"].some((s) => top.includes(s)), top);
      const said = all(page, isCard).map((card) => words(card));
      check(`${state}, at ${width}: …each card says its own`, said.length === onCards.length && onCards.every((place, i) => said[i].includes(place)), said.join(" | "));
    }
    check(`${state}: …and the Course markup still lists the club`, (await courseMarkup(youth.slug)).includes(`"location":{"@type":"Place","name":"${CLUB.name}"`));
  }
  setCohortRows([block("club", CLUB.id), block("typed", TYPED, second), block("club-again", CLUB.id, third)]);
  for (const width of [PHONE, DESKTOP]) {
    // The dots between the club's facts show from lg, where they fit one line.
    const top = topWords(at(await pageFor(youth.slug), width), youth).replace(/ · /g, " ");
    check(`every card with a place, at ${width}: the top names each once, the club with its map link and the typed one`, top.includes(`${CLUB.name} ${CLUB.area} Open in Google Maps`) && count(top, CLUB.name) === 1 && count(top, TYPED) === 1 && !top.includes(PLACE_TO_BE_ANNOUNCED), top);
  }

  // One line after "Good to know".
  setCohortRows([]);
  const isLine = (el: El) => el.classes.some((c) => /^(?:[\w-]+:)*border-[tby]$/.test(c));
  for (const slug of WITH_CARDS) {
    for (const width of [PHONE, DESKTOP]) {
      const page = at(await pageFor(slug), width);
      const list = elements(page);
      const rows = list.filter((el) => el.tag === "li" && elements(find(page, (s) => s.attrs.id === "good-to-know")!).includes(el));
      const from = list.findIndex((el) => el.tag === "a" && el.attrs.href === "/legal/refund-policy");
      const to = list.findIndex(isHeading("What's included"));
      const between = list.slice(from, to).filter(isLine);
      check(
        `${slug} at ${width}: one line between Good to know and What's included; its rows draw theirs on top only`,
        from !== -1 && to > from && between.length === 1 && rows.length > 2 && rows.every((li) => li.classes.includes("border-t") && !li.classes.some((c) => /border-[by]$/.test(c))),
        between.map((el) => el.classes.join(" ")).join(" | ")
      );
    }
  }

  // The cancellation sentence.
  const policies = read("src/content/policies.ts");
  const sentence = policies.slice(policies.indexOf("export const CANCELLATION_LINE"), policies.indexOf(";\n", policies.indexOf("export const CANCELLATION_LINE")));
  check("the cancellation sentence reads COOLING_OFF_DAYS and types no number", sentence.includes("${COOLING_OFF_DAYS} days after the first class") && !/\d/.test(sentence), sentence);
  // Re-pinned: it ended "a class we cancel is made up inside your cohort's
  // make-up window or becomes a credit on your account.", whose "or" read as
  // a free choice. The policy makes the class up first.
  check(
    "it is one sentence: any reason, the days, a full refund, then a class we cancel, made up first and a credit only if the make-up window can't hold it; no fee, percentage or guarantee",
    CANCELLATION_LINE ===
      `Cancel for any reason up to ${COOLING_OFF_DAYS} days after the first class for a full refund; we make up any class we cancel, and it becomes a credit on your account only if your cohort's make-up window can't hold it.` &&
      (CANCELLATION_LINE.match(/[.!?](?=\s|$)/g) ?? []).length === 1 &&
      !/fee|%|guarantee|always|!/i.test(CANCELLATION_LINE),
    CANCELLATION_LINE
  );
  // Each part is what /legal/refund-policy says. If the policy's words
  // change, read the sentence against them again before changing these.
  const policy = words(parse(renderToStaticMarkup(createElement(RefundPolicyPage))));
  const backing = [
    `You can cancel for any reason within ${COOLING_OFF_DAYS} days and get a full refund, with no fee of any kind. The ${COOLING_OFF_DAYS} days run from the later of two dates: the day you receive the written agreement, and the day of your cohort's first session.`,
    "Sessions we cancel are made up inside your cohort's make-up window, which your written agreement states. Any cancelled session the window can't hold becomes a credit on your account",
  ];
  check("…and the Program Policies say both parts of it", backing.every((s) => policy.includes(s)), backing.filter((s) => !policy.includes(s)).join(" | "));
  const rowOf = (page: El) => find(page, (el) => el.tag === "li" && elements(el).some(isHeading("Cancellations and make-ups")));
  const onPrograms = rowOf(parse(renderToStaticMarkup(createElement(GoodToKnow, { source: "programs-good-to-know" }))));
  const onProgram = rowOf(at(await pageFor("bootcamps"), PHONE));
  check("…on /programs and on a program page: the sentence, then the way to the policies", [onPrograms, onProgram].every((row) => words(row) === `Cancellations and make-ups ${CANCELLATION_LINE} Program Policies →`), `${words(onPrograms)} | ${words(onProgram)}`);
  check("/programs shows that same component", read("src/app/programs/page.tsx").includes("<GoodToKnow"));

  // With no block open, the email form alone.
  const formWords = words(parse(renderToStaticMarkup(createElement(EmailCapture, { source: "test" }))));
  for (const slug of WITH_CARDS) {
    const page = at(await pageFor(slug), PHONE);
    const box = find(page, (el) => el.attrs.id === "cohorts");
    const fields = all(page, (el) => el.tag === "input" && el.attrs.type === "email");
    check(`${slug}, no block open: one email form, alone under #cohorts, where Notify me lands; no "Upcoming cohorts"`, words(box) === formWords && fields.length === 1 && elements(box!).includes(fields[0]) && !/Upcoming cohorts|public yet/.test(words(page)) && all(page, (el) => el.tag === "a" && el.attrs.href === "#cohorts").length === all(page, isCard).length, words(box));
    check(`${slug}: and the closing says the dates are coming, once`, count(words(page), "Dates for new cohorts are coming.") === 1);
  }
  setCohortRows([block("open", null)]);
  const withBlock = await pageFor("youth-programs");
  check("a block open: no email form on the page, as before", !find(withBlock, (el) => el.attrs.id === "cohorts") && !find(withBlock, (el) => el.tag === "input"));
  setCohortRows([]);
  const title = find(parse(renderToStaticMarkup(createElement(EmailCapture, { source: "test" }))), (el) => el.tag === "h2");
  check("the email form's heading wraps balanced", title?.classes.includes("text-balance") === true);
  const lessonsLine = listedPrograms.find((p) => p.slug === "private-lessons")?.priceLine ?? "-";
  const lessonsLines = all(await pageFor("private-lessons"), (el) => el.tag === "p" && words(el) === lessonsLine);
  check("…and so does the Private Lessons price line, so its last two words never sit alone", lessonsLines.length === 1 && lessonsLines[0].classes.includes("text-balance"), lessonsLines.map((el) => el.classes.join(" ")).join(" | "));

  // Body text on a phone.
  const SIZES: Record<string, number> = { xs: 12, sm: 14, base: 16, lg: 18, xl: 20, "2xl": 24, "3xl": 30, "4xl": 36, "5xl": 48 };
  const sizeClass = (cls: string): number | null => {
    const [, name, px] = /^text-(?:(xs|sm|base|lg|xl|\dxl)|\[(\d+)px\])$/.exec(cls) ?? [];
    return name ? SIZES[name] : px ? Number(px) : null;
  };
  /** Every sentence on the page with the size a phone draws it at; a link, a button, a heading and a card keep their own. */
  function sentences(el: El, size = 16, forP: number | null = null): { text: string; size: number }[] {
    if (isCard(el) || ["a", "button", "label", "nav", "h1", "h2", "h3"].includes(el.tag) || el.classes.includes("sr-only")) return [];
    const own = el.classes.map(sizeClass).find((s) => s !== null) ?? size;
    const here = el.tag === "p" && forP !== null ? forP : own;
    const passed = el.classes.map((c) => /^max-md:\[&_p\]:(text-.+)$/.exec(c)?.[1]).map((c) => (c ? sizeClass(c) : null)).find((s) => s !== null) ?? forP;
    const mine = el.children.filter((c): c is string => typeof c === "string" && /[.?](?:\s|$)/.test(c)).map((c) => ({ text: c.trim(), size: here }));
    return [...mine, ...el.children.flatMap((c) => (typeof c === "string" ? [] : sentences(c, here, passed)))];
  }
  for (const rows of [[], [block("open", "Sample Park, court 3")]]) {
    setCohortRows(rows);
    for (const p of listedPrograms) {
      for (const who of ["guest", "member"] as const) {
        const read16 = sentences(find(at(await pageFor(p.slug, who), PHONE), (el) => el.tag === "main")!);
        const small = read16.filter((s) => s.size < 16);
        check(`${p.slug}, ${rows.length ? "a block open" : "no block open"}, ${who === "guest" ? "a visitor" : "a holder"}: every sentence outside the cards is 16px or more on a phone`, read16.length > 2 && small.length === 0, small.map((s) => `${s.size}px ${s.text}`).join(" | "));
      }
    }
  }
  setCohortRows([]);

  // …and a computer reads the lines it did. A named size sets a line height
  // of its own (md:text-sm undoes leading-relaxed) and a typed one sets none
  // (md:text-[15px] keeps the phone's 24px), so a line that is 16px on a
  // phone names its line height again from md where the size would change it.
  const keepsItsLines = (el: El) => {
    const size = el.classes.find((c) => /^md:text-(?:xs|sm|lg|\[\d+px\])$/.test(c));
    if (!el.classes.includes("text-base") || !size) return true;
    const leading = el.classes.find((c) => c.startsWith("leading-"));
    return leading ? el.classes.includes(`md:${leading}`) : !size.includes("[") || el.classes.includes("md:leading-normal");
  };
  for (const p of listedPrograms) {
    for (const who of ["guest", "member"] as const) {
      const page = await pageFor(p.slug, who);
      const resized = all(page, (el) => el.classes.includes("text-base") && el.classes.some((c) => c.startsWith("md:text-")));
      const lost = resized.filter((el) => !keepsItsLines(el));
      check(`${p.slug}, ${who === "guest" ? "a visitor" : "a holder"}: a computer keeps the line heights it had`, resized.length > 1 && lost.length === 0, lost.map((el) => el.classes.join(" ")).join(" | "));
    }
  }
}

phoneChecks()
  .then(holderChecks)
  .then(computerChecks)
  .then(everyWidthChecks)
  .catch((err) => check("the pages render", false, err instanceof Error ? (err.stack ?? err.message) : String(err)))
  .then(() => {
    // ── Wiring ──────────────────────────────────────────────────────────────
    console.log("Wiring");
    const pkg = JSON.parse(read("package.json")) as { scripts: { test: string } };
    check("npm test runs this script, once", count(pkg.scripts.test, "npx tsx src/scripts/test-groups-first.ts") === 1);

    if (failed > 0) {
      console.log(`\n${failed} check(s) failed.`);
      process.exit(1);
    }
    console.log("\nAll groups-first checks passed.");
  });
