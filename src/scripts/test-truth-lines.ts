// Run from project root: npx tsx src/scripts/test-truth-lines.ts
//
// Pins backlog #75 (with #58 and #61): About and the two assessment pages
// state only what the business does, and put no words in anyone's mouth.
//
//  - /assessment speaks of levels, never rungs, and never of seven: five
//    levels, by their names in src/lib/tiers.ts. The 2-minute quiz gives a
//    likely level, and our coaches set the level on court, at the assessment
//    or in week one (the coach-assigned level is the placement of record), so
//    no line has the quiz placing players. The FAQ answer on how groups form
//    ends on the invitation.
//  - /about makes no move-up promise while no move-up rule is on file
//    (TIER_RERATE_LINE is null), and carries no founder text until the
//    coach's own bio arrives. The page still reads complete: every section
//    heading has text under it, and nothing stands in for a person or a quote.
//  - /assessment/book's footnote names only what the Program Policies' "$20
//    assessment" section holds, weather rebooking and the $20 credit, and
//    never refunds.
//
// /about and /assessment are checked as rendered, and as source without
// comments; the booking page, a client page that loads live slots, is read
// as source without comments. Source reads normalise line endings. Exits
// non-zero on any failure.

// First (backlog #115): /about reads whether a block is open for its closing
// line, through the stand-in database client, never the real one.
import "./stub-server-only";
import "./stub-cohort-reads";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import AboutPage from "../app/about/page";
import AssessmentLandingPage from "../app/assessment/page";
import { coaches } from "../content/coaches";
import { COHORT_LENGTH_ADJ } from "../content/programs";
import { TIER_COUNT_WORD, TIER_LADDER_SPAN, TIER_RERATE_LINE, TIERS } from "../lib/tiers";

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
const count = (hay: string, needle: string) => hay.split(needle).length - 1;
const render = (el: ReactElement) => renderToStaticMarkup(el);
function withoutComments(src: string): string {
  return src.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}
// The words a visitor reads: tags out, entities and no-break spaces as plain
// text, one space between words, none before a stop.
function text(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;| /g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .replace(/ ([.,;:!?])/g, "$1")
    .trim();
}
const words = (s: string) => s.split(" ").filter(Boolean).length;

// ── /assessment ─────────────────────────────────────────────────────────────
console.log("/assessment: five levels, a likely level from the quiz, the level from our coaches");
const assessHtml = render(createElement(AssessmentLandingPage));
const assessText = text(assessHtml);
const assessSrc = withoutComments(read("src/app/assessment/page.tsx"));

check("levels, never rungs: no rung on the page or in its source", !/\brungs?\b/i.test(assessText) && !/\brungs?\b/i.test(assessSrc));
check(
  "five levels, never seven",
  TIER_COUNT_WORD === "five" && TIERS.length === 5 && ![assessText, assessSrc].some((s) => /\bseven\b|\b7\s+(?:levels|tiers|rungs)\b/i.test(s))
);
check(
  "the ladder paragraph: one of five, Beginner to High Performance, both from tiers.ts",
  assessText.includes(`Your level is one of ${TIER_COUNT_WORD}, ${TIER_LADDER_SPAN}.`) && assessSrc.includes("Your level is one of {TIER_COUNT_WORD}, {TIER_LADDER_SPAN}.")
);
check("the five levels by their names in tiers.ts", TIERS.every((t) => assessText.includes(t.name)), TIERS.filter((t) => !assessText.includes(t.name)).map((t) => t.name).join(", "));
check(
  "the quiz gives a likely level, and our coaches set it on court",
  assessText.includes("The 2-minute quiz gives a likely level, and our coaches set yours on court, at the assessment or in week one.")
);
check(
  "the hero opens on the one level every group trains at, which your coach confirms in week one",
  assessText.includes("Every group trains at one level, and your coach confirms yours on court in week one. The assessment is optional")
);
// The line that left: "Our coaches place every player from the 2-minute quiz."
const QUIZ_PLACES = [
  /\bquiz(?:zes)?\s+(?:places?|placed|placing|assigns?|sets?)\b/i,
  /\b(?:placed|assigned|set)\s+by\s+(?:the|your|a)\s+(?:2-minute\s+)?quiz\b/i,
  /\bplace[sd]?\s+(?:every\s+player|everyone|you|them|players)\s+(?:from|by|with|through)\s+(?:the|your|a)\s+(?:2-minute\s+)?quiz\b/i,
  /\bplace[sd]?\s+every\s+player\b/i,
];
const quizPlaces = [assessText, assessSrc].map((s) => QUIZ_PLACES.find((re) => re.test(s))).find(Boolean);
check("no line has the quiz placing players", !quizPlaces, String(quizPlaces ?? ""));
check(
  "the FAQ on how groups form ends on the invitation, with no guesswork tail",
  assessText.includes("and invite you to a private group that fits both.") && ![assessText, assessSrc].some((s) => /guesswork|mismatched/i.test(s))
);

// ── /about ──────────────────────────────────────────────────────────────────
// Re-pinned for backlog #115: About reads whether a block is open for its
// closing line, so the page is async and is rendered by awaiting it (no rows:
// no block open). Run last, below; the checks are unchanged.
async function aboutChecks() {
  console.log("/about: no move-up promise, no founder text, and the page still reads complete");
  const aboutHtml = render(await AboutPage());
  const aboutText = text(aboutHtml);
  const aboutSrc = withoutComments(read("src/app/about/page.tsx"));

  check(
    "the cohort card: a start date and an end date, and our coaches set each player's level",
    aboutText.includes(`Each ${COHORT_LENGTH_ADJ} block has a start date and an end date, and our coaches set each player's level.`)
  );
  // The promise that left: "at the end you move to a harder block, not the
  // same one again". It may return only with the owner's line (TIER_RERATE_LINE).
  const MOVE_UP = [
    /\bmove[sd]?\s+(?:you\s+|them\s+|players?\s+)?up\b/i,
    /\bmove[sd]?\s+(?:you\s+|them\s+)?(?:on\s+)?to\s+a\s+(?:harder|higher|new|next)\b/i,
    /\b(?:harder|higher|next)\s+(?:block|cohort|level|group)\b/i,
    /\bnot the same one again\b/i,
    /\bdefined objectives\b/i,
    /\bat the end,? you\b/i,
  ];
  const moveUp = MOVE_UP.find((re) => re.test(aboutText));
  check("no move-up promise while no move-up rule is on file (TIER_RERATE_LINE is null)", TIER_RERATE_LINE === null && !moveUp, String(moveUp ?? "TIER_RERATE_LINE is set: re-pin"));
  check(
    "no founder text: neither paragraph, no coach's name or title, nothing read from coaches.ts",
    !/single conviction|four pillars|His coaching|built Tennis Bootcamp/i.test(aboutText) &&
      coaches.every((c) => !aboutText.includes(c.name) && !aboutText.includes(c.role)) &&
      !/\b(?:Sina|Kassaian)\b/.test(aboutText) &&
      !aboutSrc.includes("content/coaches") &&
      !/\blead\.(?:name|role)\b/.test(aboutSrc)
  );
  const h2s = aboutHtml.split(/<h2\b/).slice(1).map((chunk) => {
    const end = chunk.indexOf("</h2>");
    return { heading: text(chunk.slice(chunk.indexOf(">") + 1, end)), under: words(text(chunk.slice(end + 5))) };
  });
  const bare = h2s.filter((h) => h.under < 8);
  check("every section heading has text under it", h2s.length >= 2 && bare.length === 0, bare.map((h) => h.heading).join(", "));
  const sections = [...aboutHtml.matchAll(/<section\b[^>]*>([\s\S]*?)<\/section>/g)].map((m) => words(text(m[1])));
  check("no empty section", sections.length >= 2 && sections.every((n) => n >= 8), sections.join(", "));
  check(
    "nothing stands in for a person or a quote: no placeholder, no blockquote, no quotation marks",
    !/lorem|placeholder|coming soon|\bTBD\b|\[NEED/i.test(aboutText) && !/<blockquote|<q\b|<figcaption/i.test(aboutHtml) && !/[“”]/.test(aboutText)
  );
}

// ── /assessment/book ────────────────────────────────────────────────────────
console.log("/assessment/book: the footnote names what the Program Policies hold, never refunds");
const bookSrc = withoutComments(read("src/app/assessment/book/page.tsx"));
const FOOTNOTE = 'Weather rebooking and the $20 credit are set out in our{" "}';
// What each footnote says before "are set out in our", from its opening tag.
const footnotes = bookSrc.split("are set out in our").slice(0, -1).map((before) => before.slice(before.lastIndexOf(">") + 1).trim());
check("both footnotes, the phone's and the summary's, name weather rebooking and the $20 credit", count(bookSrc, FOOTNOTE) === 2 && footnotes.length === 2, footnotes.join(" | "));
check("neither footnote names refunds", footnotes.length === 2 && footnotes.every((f) => !/refund/i.test(f)), footnotes.join(" | "));
check("each footnote links to the Program Policies", count(bookSrc, 'href="/legal/refund-policy"') >= 2);
// The footnote stays true only while the policy page's "$20 assessment"
// section holds both: read loosely, since that page changes on its own.
const policySrc = read("src/app/legal/refund-policy/page.tsx");
const sectionAt = policySrc.search(/<h2[^>]*>[^<]*\$20 assessment[^<]*<\/h2>/i);
const nextH2 = sectionAt < 0 ? -1 : policySrc.indexOf("<h2", sectionAt + 4);
const section = sectionAt < 0 ? "" : policySrc.slice(sectionAt, nextH2 < 0 ? undefined : nextH2);
check("the Program Policies' $20 assessment section holds weather rebooking and the credit", sectionAt >= 0 && /weather/i.test(section) && /credit|comes off/i.test(section));

aboutChecks()
  .catch((err) => check("/about renders", false, err instanceof Error ? err.message : String(err)))
  .then(() => {
    if (failed > 0) {
      console.error(`\n${failed} check(s) failed.`);
      process.exit(1);
    }
    console.log("\nAll truth-line checks passed.");
  });
