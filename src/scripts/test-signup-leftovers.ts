// Run from project root: npx tsx src/scripts/test-signup-leftovers.ts
//
// Pins backlog #88, with #107 folded in: the sign-up path and the dashboard
// read the same from the group card to the receipt, the group's own name,
// the cards' dates and times, true lines in every paid state, and no line
// that disagrees with what is listed under it.
//   1. The confirmation page names the group as its card does, never the
//      coach's block label, with the card's dates and class days and times.
//   2. The dashboard's held spot follows the cards' first-class rule: it
//      stays the day after a typed Monday, says the first class's date, and
//      on that class's day is read to the minute, as the cards are.
//   3. A class's start time compares as a time: "9:00" begins at 9am.
//   4. The sign-up page's unreachable "Price will be confirmed…" is gone.
//   5. Adult Bootcamps names no level its groups do not have: the paragraph
//      says the groups go by level, the note under the tags is gone, checked
//      against the cards' own level tags.
//   6. The admin new-block form: a youth group takes both levels or neither;
//      one level alone is refused, in the form and its create route alike.
//   7. No arrow after a link's or a button's words on the sign-up pages,
//      the chooser's sign-in line included.
//   8. The sign-up page heads the block with the group's name.
//   9. The sign-up page's box reads "Classes", not "Sessions".
//  10. The voice brief says where the per-class line and the card's price
//      sit today, its locked strings untouched.
//  11. The copy check catches a per-class figure worked out in place and
//      followed by "each", and renders a program page.
//  12. The sign-up Total shows cents when the price has them.
//  14. The line for a family enrolling another player: "Enrolling someone
//      else?" on adult groups, and wherever "Already paid for …" shows signed
//      out, not only when every player is paid.
//  15. The dashboard (#107): the next step names "Open at your level" when it
//      lists a group; "Suggested for you" hides while it does; a paid group
//      with no class dates yet is named as its card is, with its card's dates.
// (Point 13, the admin form's slot row at 390, needed no change: checked on
// the pictures.) Every check catches its own error, so each reports on its
// own. Exits non-zero on any failure. Fictional people, example.com only.

// First: the pages import server-only modules, and the confirmation page reads
// one block and who is signed in through the stand-in clients.
import "./stub-server-only";
import { setSignupReads } from "./stub-signup-reads";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  BOOTCAMP_AUDIENCE,
  COHORT_LENGTH,
  COHORT_LENGTH_ADJ,
  COHORT_TOTAL_CENTS,
  COHORT_TOTAL_LABEL,
  COHORT_WEEKS,
  GROUP_PRICE,
  SESSION_PRICE_LABEL,
  groupsForProgram,
  programs,
} from "../content/programs";
import { TIERS, tierById } from "../lib/tiers";
import { firstClassStart, isCohortPublic, isCohortRenderable } from "../lib/cohortVisibility";
import { formatCohortPrice } from "../lib/cohorts";
import { blockByApproval, blockFacts, cardsLevelTags, groupCards, groupForBlock, perClassFigure, perClassLine } from "../lib/groupBlocks";
import { comingUp } from "../lib/dashboardCalm";
import { nextStepFor, type DashEnrollment, type DashInvite, type NextStepInput } from "../lib/dashboardState";
import { enrollConfirmation, otherPlayerLine } from "../lib/paymentConfirmation";
import { parseEtransferDetails, readEtransferRaw, saveEtransferDetails, type HandoffStorage } from "../lib/etransferHandoff";
import { EnrollWizard, EtransferStep, etransferDetailsStillDue } from "../app/enroll/[cohortId]/EnrollWizard";
import { EtransferDetailsSection } from "../components/enroll/EtransferDetails";
import { DashboardView, type DashboardViewProps } from "../app/dashboard/DashboardView";
import EnrollConfirmedPage from "../app/enroll/[cohortId]/confirmed/page";
import ProgramDetailPage from "../app/programs/[slug]/page";
import type { CohortRow } from "../lib/cohortsDb";
import type { PlayerRecord } from "../lib/players";
import type { Cohort } from "../types/cohort";

let failed = 0;
function check(name: string, test: () => boolean, detail?: () => string) {
  let ok = false;
  let why = "";
  try {
    ok = test();
    if (!ok && detail) why = detail();
  } catch (err) {
    why = `threw: ${err instanceof Error ? err.message : String(err)}`;
  }
  if (ok) {
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${why ? ` — ${why}` : ""}`);
  }
}

const ROOT = process.cwd();
/** A source file, its line endings normalised (this computer checks files out with CRLF). */
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
/** What a file renders: its code and strings, comments blanked line for line. */
const code = (path: string) =>
  read(path)
    .replace(/\{?\/\*[\s\S]*?\*\/\}?/g, (comment) => comment.replace(/[^\n]/g, ""))
    .replace(/(^|\s)\/\/[^\n]*/g, "$1");
/** What draws nothing: a word joiner, which keeps a time range whole. */
const WORD_JOINER = String.fromCharCode(0x2060);
const NBSP = String.fromCharCode(0xa0);
/** The words a piece of markup shows, in order. */
const words = (html: string) =>
  html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .split(WORD_JOINER)
    .join("")
    .split(NBSP)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
const noop = () => {};
const ROUTER = { back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop, hmrRefresh: noop };
const render = (el: ReactElement) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: ROUTER as never }, el));

// ─── Sample blocks (the coach's own label is "Winter Saturday") ─────────────
// Typed to start on Monday Jan 11, 2027; the class is on Saturdays 1–2pm, so
// the first class is Saturday Jan 16 and the last Feb 20.

const TYPED_MONDAY = "2027-01-11";
const LABEL = "Winter Saturday";
const row = (over: Partial<CohortRow> & Pick<CohortRow, "id" | "program_id" | "level_min" | "level_max">): CohortRow => ({
  location_label: "Newtonbrook Tennis Club",
  label: LABEL,
  start_date: TYPED_MONDAY,
  sessions: [{ day: "Sat", start: "13:00", end: "14:00" }],
  weeks: COHORT_WEEKS,
  price_cents: COHORT_TOTAL_CENTS,
  currency: "CAD",
  capacity_min: 3,
  capacity_max: 8,
  visibility: "public",
  status: "inviting",
  invite_hold_hours: 48,
  makeup_max_weeks: 2,
  credit_followup: false,
  payment_mode: "etransfer",
  created_at: "2026-11-20T17:00:00+00:00",
  ...over,
});
const ADULT_ROW = row({ id: "bootcamps-winter-saturday-2027-01-11", program_id: "bootcamps", level_min: 1, level_max: 1.5 });
const YOUTH_ROW = row({ id: "youth-programs-winter-saturday-2027-01-11", program_id: "youth-programs", level_min: 2, level_max: 2.5 });

const cohortOf = (r: CohortRow): Cohort => ({
  id: r.id,
  programId: r.program_id,
  locationId: r.location_label ?? "",
  label: r.label,
  startDate: r.start_date,
  endDate: "",
  weeks: r.weeks,
  sessions: r.sessions as Cohort["sessions"],
  capacityMin: r.capacity_min,
  capacityMax: r.capacity_max,
  priceCents: r.price_cents,
  currency: "CAD",
  status: "open",
  levelMin: Number(r.level_min),
  levelMax: Number(r.level_max),
  visibility: r.visibility,
  dbStatus: r.status,
  paymentMode: r.payment_mode === "etransfer" ? "etransfer" : "card",
});
const ADULT = cohortOf(ADULT_ROW);
const YOUTH = cohortOf(YOUTH_ROW);
const ADULT_GROUP = "Beginner Adult Bootcamp";
const YOUTH_GROUP = "Novice Youth Bootcamp";
const CARD_DATES = "Jan 16 – Feb 20";
const CARD_DAYS = "Saturdays 1–2pm";

const wizard = (cohort: Cohort, extra: Partial<Parameters<typeof EnrollWizard>[0]> = {}) =>
  render(
    createElement(EnrollWizard, {
      cohort,
      program: programs.find((p) => p.id === cohort.programId),
      group: groupForBlock(cohort),
      seatsRemaining: null,
      signInHref: "/login",
      signInLinkNext: `/enroll/${cohort.id}`,
      ...extra,
    })
  );

/** The confirmation page, rendered as a visitor reads it. */
async function confirmation(
  r: CohortRow,
  searchParams: Record<string, string>,
  who: { id: string; email: string } | null = null,
  env: { live?: boolean } = {}
): Promise<string> {
  setSignupReads({
    tables: {
      cohorts: [r],
      enrollments: who ? [{ user_id: who.id, cohort_id: r.id, participant_name: "Sam Okafor", created_at: "2026-11-29T15:00:00Z" }] : [],
    },
    user: who,
  });
  const saved = { key: process.env.STRIPE_SECRET_KEY, vercel: process.env.VERCEL_ENV };
  delete process.env.STRIPE_SECRET_KEY;
  // No key in production is the one rail whose card payments are not tests:
  // it shows a live payment's page without any key at all.
  if (env.live) process.env.VERCEL_ENV = "production";
  else delete process.env.VERCEL_ENV;
  try {
    const page = await EnrollConfirmedPage({ params: Promise.resolve({ cohortId: r.id }), searchParams: Promise.resolve(searchParams) });
    return render(page);
  } finally {
    if (saved.key === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = saved.key;
    if (saved.vercel === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = saved.vercel;
  }
}
/** The detail box's rows, in order: "Location … Group … Dates … Classes … Duration …". */
const rows = (html: string) => {
  const from = html.indexOf('<div class="mt-6 divide-y divide-white/10 rounded-xl border border-white/10 bg-white/5 text-sm">');
  return from < 0 ? "" : words(html.slice(from, html.indexOf("</div></div>", html.indexOf("Duration", from)) + 12));
};

async function main() {
  // ── 1. The confirmation page ──────────────────────────────────────────────
  console.log("1. The confirmation page names the group as its card does, with the card's dates and times");
  const etransferAdult = await confirmation(ADULT_ROW, { etransfer: "1" }).catch((e) => `ERROR ${e}`);
  const cardAdult = await confirmation(ADULT_ROW, {}, null, { live: true }).catch((e) => `ERROR ${e}`);
  const testCardYouth = await confirmation(YOUTH_ROW, {}).catch((e) => `ERROR ${e}`);
  check("after an e-transfer: Location, Group by its card's name, the card's dates and class days, Duration", () =>
    rows(etransferAdult) === `Location Newtonbrook Tennis Club North York, Toronto Group ${ADULT_GROUP} Dates ${CARD_DATES} Classes ${CARD_DAYS} Duration ${COHORT_WEEKS} weeks · 3–8 players`,
    () => rows(etransferAdult) || etransferAdult.slice(0, 300)
  );
  check("…and the same rows after a card payment, and after a test payment on a youth group", () =>
    rows(cardAdult) === rows(etransferAdult) &&
    words(cardAdult).includes("You're enrolled.") &&
    rows(testCardYouth) === `Location Newtonbrook Tennis Club North York, Toronto Group ${YOUTH_GROUP} Dates ${CARD_DATES} Classes ${CARD_DAYS} Duration ${COHORT_WEEKS} weeks · 3–8 players` &&
    words(testCardYouth).includes("This was a test payment."),
    () => `${rows(cardAdult)} | ${rows(testCardYouth)}`
  );
  check("the coach's block label, the typed start date and the old time style show nowhere on the page", () =>
    [etransferAdult, cardAdult, testCardYouth].every((html) => !words(html).includes(LABEL) && !words(html).includes("Jan 11") && !words(html).includes("Sat · 1pm–2pm") && !/>Cohort</.test(html) && !/>Program</.test(html)),
    () => words(etransferAdult)
  );
  check("…the rows read the card's own facts, the same ones the group card shows", () =>
    blockFacts(ADULT).dates === CARD_DATES && blockFacts(ADULT).days === CARD_DAYS && groupForBlock(ADULT)?.name === ADULT_GROUP &&
    code("src/app/enroll/[cohortId]/confirmed/page.tsx").includes("const facts = blockFacts(cohort);") &&
    !/cohort\.label|formatDateRange|formatDaysTimes/.test(code("src/app/enroll/[cohortId]/confirmed/page.tsx"))
  );

  // ── 2. The dashboard's held spot follows the cards' first-class rule ──────
  console.log("2. A held spot stays until its block's first class, and says that class's date");
  const sam = record({ id: "p_sam", full_name: "Sam Patel", relationship: "self", self_level: "rally", age_band: "adult" });
  const hold: DashInvite = {
    id: "inv_sam",
    cohort_id: ADULT.id,
    token: "tok_sam",
    status: "invited",
    expires_at: "2027-01-13T23:00:00.000Z",
    payment_method: null,
    participant_id: "p_sam",
    amountDueCents: ADULT.priceCents,
    creditBookingId: null,
  };
  const input = (over: Partial<NextStepInput>): NextStepInput => ({
    selfId: "p_sam",
    roster: [sam],
    voice: "you",
    enrollments: [],
    cohorts: [ADULT],
    sessionsByCohort: {},
    programs: programs.map((p) => ({ id: p.id, title: p.title })),
    invites: [hold],
    bookings: [],
    recipientEmail: "pay@example.com",
    today: "2027-01-12",
    now: "2027-01-12T15:00:00.000Z",
    ...over,
  });
  check("the day after the typed Monday, the next step is still the held spot, as the card is still on /programs", () => {
    const step = nextStepFor(input({}));
    return step.kind === "invite" && step.headline.startsWith("Your spot is held until") && isCohortPublic(ADULT, "2027-01-12T10:00");
  }, () => JSON.stringify(nextStepFor(input({}))));
  check("…and it gives the first class's date, never the typed start date", () => {
    const step = nextStepFor(input({}));
    return step.detail.startsWith(`${ADULT_GROUP}. ${CARD_DAYS}, starting Jan 16. `) && !step.detail.includes("Jan 11");
  }, () => nextStepFor(input({})).detail);
  check("…on every day up to the first class; the day after it, no held spot", () =>
    ["2027-01-13", "2027-01-15", "2027-01-16"].every((day) => nextStepFor(input({ today: day, now: `${day}T05:00:00.000Z`, invites: [{ ...hold, expires_at: `${day}T23:00:00.000Z` }] })).kind === "invite") &&
    nextStepFor(input({ today: "2027-01-17", now: "2027-01-17T05:00:00.000Z", invites: [{ ...hold, expires_at: "2027-01-17T23:00:00.000Z" }] })).kind !== "invite"
  );
  // The first class is Saturday Jan 16 at 1pm in Toronto, 18:00 UTC (EST).
  const onTheDay = (now: string) =>
    input({ today: "2027-01-16", now, invites: [{ ...hold, expires_at: "2027-01-16T23:00:00.000Z" }, { ...hold, id: "inv_two", token: "tok_two", expires_at: "2027-01-16T23:30:00.000Z" }] });
  check("on the first class's day the held spot is read to the minute, as the cards: there at 12:59pm, gone at 1pm when its sign-up page closes", () =>
    nextStepFor(onTheDay("2027-01-16T17:59:00.000Z")).kind === "invite" &&
    isCohortRenderable(ADULT, "2027-01-16T12:59") &&
    nextStepFor(onTheDay("2027-01-16T18:00:00.000Z")).kind !== "invite" &&
    !isCohortRenderable(ADULT, "2027-01-16T13:00") &&
    nextStepFor(onTheDay("2027-01-16T19:30:00.000Z")).kind !== "invite",
    () => `${nextStepFor(onTheDay("2027-01-16T17:59:00.000Z")).kind} / ${nextStepFor(onTheDay("2027-01-16T18:00:00.000Z")).kind}`
  );
  check("…and Coming up drops the other held spot at the same minute", () =>
    comingUp({ ...onTheDay("2027-01-16T17:59:00.000Z"), shown: { inviteId: hold.id } }).some((i) => i.id === "hold-inv_two") &&
    !comingUp({ ...onTheDay("2027-01-16T18:00:00.000Z"), shown: { inviteId: hold.id } }).some((i) => i.id === "hold-inv_two")
  );
  check("…the page hands the step the instant, and the rule reads it on the Toronto clock", () =>
    read("src/app/dashboard/page.tsx").includes("const now = new Date().toISOString();") &&
    code("src/lib/dashboardState.ts").includes("return Number.isNaN(at.getTime()) ? input.today : torontoNow(at);") &&
    code("src/lib/dashboardState.ts").includes("cohortIsLive(cohortById.get(i.cohort_id), moment)")
  );
  check("…a waiting e-transfer stays as long, and Coming up lists a second held spot by the same rule", () => {
    const sent = { ...hold, payment_method: "etransfer" as const, payment_note: "Sam Patel" };
    const second = { ...hold, id: "inv_two", cohort_id: "bootcamps-two", token: "tok_two", expires_at: "2027-01-14T23:00:00.000Z" };
    const two = { ...ADULT, id: "bootcamps-two" };
    const items = comingUp({ ...input({ cohorts: [ADULT, two], invites: [hold, second] }), shown: { inviteId: hold.id } });
    return nextStepFor(input({ invites: [sent] })).kind === "etransfer" && items.some((i) => i.id === "hold-inv_two");
  });

  // ── 3. Class start times compare as times ─────────────────────────────────
  console.log("3. A class stored as 9:00 begins at 9am");
  const nine = (start: string) => ({ ...ADULT, startDate: "2027-01-16", sessions: [{ day: "Sat" as const, start, end: "10:00" }] });
  check("a first class stored as 9:00 closes the block at 9am, not after 10am", () =>
    isCohortRenderable(nine("9:00"), "2027-01-16T08:59") && !isCohortRenderable(nine("9:00"), "2027-01-16T09:00") && !isCohortRenderable(nine("9:00"), "2027-01-16T10:00") && !isCohortRenderable(nine("9:00"), "2027-01-16T11:30")
  );
  check("…stored with seconds, 9:00:00, the same", () => isCohortRenderable(nine("9:00:00"), "2027-01-16T08:59") && !isCohortRenderable(nine("9:00:00"), "2027-01-16T10:00"));
  check("…and the first class's time reads 09:00", () => firstClassStart(nine("9:00")).start === "09:00" && firstClassStart(nine("09:00:00")).start === "09:00");
  check("two classes on the first day: the earlier begins it, whatever their text order", () => {
    const both = { ...ADULT, startDate: "2027-01-16", sessions: [{ day: "Sat" as const, start: "10:00", end: "11:00" }, { day: "Sat" as const, start: "9:00", end: "10:00" }] };
    return firstClassStart(both).start === "09:00" && !isCohortRenderable(both, "2027-01-16T09:30");
  });

  // ── 4. The unreachable sentence is gone ───────────────────────────────────
  console.log("4. No 'Price will be confirmed' on the sign-up page");
  check("a block with no price shows Pricing TBA and no promise about it", () => {
    const html = words(wizard({ ...ADULT, priceCents: 0 }));
    return html.includes("Total Pricing TBA") && !/Price will be confirmed/i.test(html) && !read("src/app/enroll/[cohortId]/EnrollWizard.tsx").includes("Price will be confirmed");
  });
  check("…the page itself never gets that far: a block with no price is refused first", () => read("src/app/enroll/[cohortId]/page.tsx").includes("if (priceRefusal(cohort)) {"));

  // ── 5. Adult Bootcamps names no level its groups do not have ──────────────
  console.log("5. Adult Bootcamps: no line names a level no adult group has");
  const adults = programs.find((p) => p.id === "bootcamps")!;
  // The page's own lines about its groups: what it says of the program, and
  // the note under the Levels block's tags (none now).
  const adultLines = [
    adults.description,
    adults.longDescription,
    adults.metaDescription ?? "",
    adults.levelNote ?? "",
    adults.schedule ?? "",
    adults.priceLine ?? "",
    ...(adults.includes ?? []),
  ];
  /** The level names the page's cards carry as tags, by the page's own rule (groupCards, cardsLevelTags). */
  const tagNames = (open: Cohort[]) =>
    (cardsLevelTags(groupCards(groupsForProgram("bootcamps"), open).filter((c) => c.group.status !== "arranged")) ?? []).map((id) => tierById(id).name);
  const novice = { ...ADULT, id: "bootcamps-novice-open", levelMin: 2, levelMax: 2.5 };
  check("the cards' own tags are the adult groups' levels: Beginner, Intermediate and Advanced (and Novice once a Novice block opens)", () =>
    tagNames([]).join() === "Beginner,Intermediate,Advanced" && tagNames([novice]).join() === "Beginner,Novice,Intermediate,Advanced",
    () => `${tagNames([]).join()} | ${tagNames([novice]).join()}`
  );
  check("…and no Adult page line names a level outside those tags, with no block open or with one", () =>
    [tagNames([]), tagNames([novice])].every((tags) => {
      const absent = TIERS.map((t) => t.name).filter((name) => !tags.includes(name));
      return absent.length > 0 && adultLines.every((line) => absent.every((name) => !line.includes(name)));
    }),
    () => adultLines.filter((line) => /Novice|High Performance/.test(line)).join(" | ")
  );
  // Re-pinned for backlog #76: the paragraph said "The groups go by level.
  // Players 16 and up are welcome."; the line over the cards, the chips and
  // each card say both, so it names no level and no age at all.
  check("…the paragraph leaves the levels and the ages to the cards, and the note under the tags is gone", () =>
    !/\blevel|\bages?\b|\d/i.test(adults.longDescription) && TIERS.every((t) => !adults.longDescription.includes(t.name)) && adults.levelNote === undefined,
    () => `${adults.longDescription} | ${adults.levelNote}`
  );
  {
    setSignupReads({ tables: { cohorts: [] } });
    const page = await ProgramDetailPage({ params: Promise.resolve({ slug: "bootcamps" }) }).then(render).catch((e) => `ERROR ${e}`);
    // What a visitor reads in the Levels block's own column: its heading, the
    // tags and the lines under them (not the ladder drawn beside it, which
    // shows all five, nor its screen-reader description of that ladder).
    const levelsColumn = (() => {
      const from = page.indexOf('<h2 id="levels"');
      const to = page.indexOf("How levels work", from);
      return from < 0 || to < 0 ? "" : words(page.slice(from, to).replace(/<span class="sr-only">[\s\S]*?<\/span>/g, " "));
    })();
    const paragraph = (() => {
      const at = page.indexOf("Each cohort is a fixed group");
      return at < 0 ? "" : words(page.slice(page.lastIndexOf("<p", at), page.indexOf("</p>", at)));
    })();
    check("on /programs/bootcamps: the Levels block reads the tags and the week-one line, and nothing names a level outside the tags", () => {
      const absent = TIERS.map((t) => t.name).filter((name) => !tagNames([]).includes(name));
      return (
        levelsColumn === "Levels in this program Beginner, Intermediate and Advanced Every group trains at one level, and your coach confirms yours on court in week one." &&
        paragraph === adults.longDescription &&
        [levelsColumn, paragraph].every((text) => absent.every((name) => !text.includes(name)))
      );
    }, () => `${levelsColumn} || ${paragraph.slice(0, 200)}`);
  }

  // ── 6. The admin form: a youth group takes both levels or neither ─────────
  console.log("6. The admin new-block form: a youth group takes both levels or neither, in the form and the route");
  // Read when this point runs, so code from before the rule existed fails here alone.
  const rule = await import("../lib/youthLevels").catch(() => null);
  const YOUTH_LEVELS_LINE = rule?.YOUTH_LEVELS_LINE;
  const asksBothLevels = (programId: string) => rule!.asksBothLevels(programId);
  const youthLevelsRefusal = (...args: Parameters<NonNullable<typeof rule>["youthLevelsRefusal"]>) => rule!.youthLevelsRefusal(...args);
  check("a youth program pairs its levels; an adult one and private lessons do not", () =>
    asksBothLevels("youth-programs") && !asksBothLevels("bootcamps") && !asksBothLevels("private-lessons") && BOOTCAMP_AUDIENCE["youth-programs"] === "Youth"
  );
  check("one level alone on a youth group is refused, in the form's words, min or max, typed or blank", () =>
    YOUTH_LEVELS_LINE === "A youth group needs both levels, or neither." &&
    youthLevelsRefusal("youth-programs", 2, null) === YOUTH_LEVELS_LINE &&
    youthLevelsRefusal("youth-programs", null, 2.5) === YOUTH_LEVELS_LINE &&
    youthLevelsRefusal("youth-programs", "2", "") === YOUTH_LEVELS_LINE &&
    youthLevelsRefusal("youth-programs", undefined, 2.5) === YOUTH_LEVELS_LINE
  );
  check("both levels set on a youth group is allowed", () =>
    youthLevelsRefusal("youth-programs", 2, 2.5) === null && youthLevelsRefusal("youth-programs", "5", "7") === null
  );
  check("both levels blank on a youth group is allowed, as before: all levels, by approval", () =>
    youthLevelsRefusal("youth-programs", null, null) === null &&
    youthLevelsRefusal("youth-programs", "", "") === null &&
    youthLevelsRefusal("youth-programs", undefined, undefined) === null &&
    blockByApproval({ programId: "youth-programs", levelMin: null, levelMax: null }) &&
    groupForBlock({ programId: "youth-programs", levelMin: null, levelMax: null })?.level === null &&
    groupForBlock({ programId: "youth-programs", levelMin: null, levelMax: null })?.joining === "approval"
  );
  check("an adult group is never refused for its levels", () =>
    youthLevelsRefusal("bootcamps", 2, null) === null && youthLevelsRefusal("bootcamps", null, null) === null && youthLevelsRefusal("bootcamps", 3, 3.5) === null
  );
  {
    const form = read("src/app/admin/cohorts/AdminCohortsClient.tsx");
    const levels = form.slice(form.indexOf('htmlFor="new-cohort-level-min"'), form.indexOf("{/* The band as the players will see it"));
    check("on a youth group each level select is required once the other is set, tied to one line that says so", () =>
      levels.includes("required={youthGroup && levelMax !== \"\"}") &&
      levels.includes("required={youthGroup && levelMin !== \"\"}") &&
      !levels.includes("required={youthGroup}") &&
      (levels.match(/aria-describedby=\{youthGroup \? "new-cohort-levels-youth" : undefined\}/g) ?? []).length === 2 &&
      levels.includes('<p id="new-cohort-levels-youth" className="col-span-2 -mt-1 text-xs text-white/60">\n            {YOUTH_LEVELS_LINE}\n          </p>') &&
      form.includes("const youthGroup = asksBothLevels(programId);"),
      () => levels.slice(0, 500)
    );
    check("…and the form never sends a youth block with one level alone, wherever the browser does not stop it", () => {
      const submit = form.slice(form.indexOf("async function submit"), form.indexOf("setBusy(true);", form.indexOf("async function submit")));
      return submit.includes("const levelsRefusal = youthLevelsRefusal(programId, levelMin, levelMax);\n    if (levelsRefusal) {\n      setError(levelsRefusal);\n      return;\n    }") && form.indexOf("youthLevelsRefusal(programId") < form.indexOf('fetch("/api/admin/cohorts"');
    });
    check("…an adult group's form is unchanged: nothing required, no line", () => !asksBothLevels("bootcamps") && levels.includes("{youthGroup && ("));
    const route = code("src/app/api/admin/cohorts/route.ts");
    const parse = route.slice(route.indexOf("function parseInput("), route.indexOf("export async function POST("));
    check("the create route refuses the same block, with the form's words, before anything is created", () =>
      route.includes('import { youthLevelsRefusal } from "@/lib/youthLevels";') &&
      parse.includes("const levelsRefusal = youthLevelsRefusal(programId, levelMin, levelMax);\n  if (levelsRefusal) return levelsRefusal;") &&
      parse.indexOf("youthLevelsRefusal(") < parse.indexOf("return {\n    programId,") &&
      route.includes('if (typeof input === "string") {\n      return NextResponse.json({ error: input }, { status: 400 });\n    }\n    const result = await createCohort(input);'),
      () => parse.slice(-600)
    );
  }

  // ── 7. No arrow after a link's or a button's words on the sign-up pages ───
  console.log("7. No arrow typed after a link's or a button's words on the sign-up pages");
  const SIGN_UP_FILES = ["src/app/enroll/[cohortId]/EnrollWizard.tsx", "src/app/enroll/[cohortId]/page.tsx", "src/app/enroll/[cohortId]/confirmed/page.tsx"];
  check("no right arrow in what the three files render", () => SIGN_UP_FILES.every((f) => !code(f).includes("→")), () => SIGN_UP_FILES.filter((f) => code(f).includes("→")).join(", "));
  check("…nor in the chooser the sign-up page shows signed out: Sign in to choose your player", () => {
    const chooser = code("src/components/participants/WhoIsThisFor.tsx");
    return !chooser.includes("→") && /Have an account\?\{" "\}\s*<Link[\s\S]*?>\s*Sign in to choose your player\s*<\/Link>/.test(chooser);
  });
  check("the wizard's button reads Continue, Continue to Payment and I've sent the e-transfer, each with no arrow", () => {
    const src = code("src/app/enroll/[cohortId]/EnrollWizard.tsx");
    return (
      src.includes('ctaLabel = "I\'ve sent the e-transfer";') &&
      src.includes('ctaLabel = "Continue to Payment";') &&
      src.includes('ctaLabel = "Continue";') &&
      /<button[^>]*>Continue<\/button>/.test(wizard(ADULT)) &&
      !wizard(ADULT).includes("→")
    );
  }, () => (wizard(ADULT).match(/<button[^>]*>[^<]*<\/button>/g) ?? []).join(" | "));
  check("…and the right groups a link away read See the groups for their age, with no arrow", () =>
    (code("src/app/enroll/[cohortId]/EnrollWizard.tsx").match(/>\s*See the groups for their age\s*<\/Link>/g) ?? []).length === 2
  );
  {
    const signedIn = await confirmation(ADULT_ROW, { etransfer: "1" }, { id: "user_sam", email: "sam@example.com" }).catch((e) => `ERROR ${e}`);
    check("…signed in, the confirmation's button reads Go to Dashboard, and the page has no arrow at all", () =>
      /<a [^>]*href="\/dashboard"[^>]*>Go to Dashboard<\/a>/.test(signedIn) && !words(signedIn).includes("→") && !words(etransferAdult).includes("→"),
      () => (signedIn.match(/<a [^>]*href="\/dashboard"[^>]*>[^<]*<\/a>/) ?? [signedIn.slice(0, 200)])[0]
    );
    check("…and the two gates' mail buttons read Email us", () => (code("src/app/enroll/[cohortId]/page.tsx").match(/>\s*Email us\s*<\/a>/g) ?? []).length === 2);
  }

  // ── 8. The sign-up page heads the block with the group's name ─────────────
  console.log("8. The sign-up page heads the block with the group's name");
  {
    const html = wizard(ADULT);
    const text = words(html);
    check("the summary's heading is the group's name, Beginner Adult Bootcamp, not the program's", () =>
      html.includes(`<p class="mt-0.5 text-xl font-semibold text-white">${ADULT_GROUP}</p>`) && !text.includes("Adult Bootcamps"),
      () => text.slice(0, 400)
    );
    check("…and the line over every step names the group too, never the coach's block label", () =>
      html.includes(`<div class="text-xs font-semibold uppercase tracking-wide text-[#B4E655]">${ADULT_GROUP}</div>`) && !text.includes(LABEL) && !text.includes("ENROLLMENT —"),
      () => text.slice(0, 200)
    );
    check("…the youth block's reads its own group", () => new RegExp(`Step 1 of \\d ${YOUTH_GROUP} Step 1 of \\d: Review your enrollment`).test(words(wizard(YOUTH))), () => words(wizard(YOUTH)).slice(0, 120));
    const page = code("src/app/enroll/[cohortId]/page.tsx");
    check("the tab and the full gate name the group, never the block label", () =>
      page.includes("title: `Enroll — ${group?.name ?? program.title}`,") &&
      page.includes("eyebrow={group?.name ?? program?.title ?? cohort.programId}") &&
      !/cohort\.label|cohortLabel/.test(page)
    );
  }

  // ── 9. "Classes", not "Sessions" ──────────────────────────────────────────
  console.log("9. The sign-up page's box reads Classes");
  check("the box over the class days reads Classes, and nothing reads Sessions", () => {
    const text = words(wizard(ADULT));
    return text.includes(`Classes ${CARD_DAYS} 3–8 players`) && !/\bSessions\b/.test(text);
  }, () => words(wizard(ADULT)).slice(0, 600));

  // ── 10. The voice brief ───────────────────────────────────────────────────
  console.log("10. The voice brief says where the per-class line and the card's price sit today");
  {
    const voice = read("ops/briefs/voice.md");
    const locked = voice.slice(voice.indexOf("## Locked strings"), voice.indexOf("## Surface-specific notes"));
    const price = voice.slice(voice.indexOf("## Price (owner, 2026-11-17)"), voice.indexOf("## Bootcamp words"));
    check("no line says the per-class figure arrives with join-and-pay, or that the per-session figure is nowhere they browse", () =>
      !/join-and-pay/.test(price) && !/arrives with/.test(price) && !/nowhere they browse/.test(voice) && !/waits for the sign-up step/.test(voice)
    );
    // Today's values, read from the setting (the voice brief quotes them at today's setting).
    const perClassToday = `${COHORT_WEEKS} classes, ${SESSION_PRICE_LABEL} each`;
    check("the locked prices line names the card's price and the sign-up page's per-class line", () =>
      locked.includes(`a group card reads "${GROUP_PRICE}"`) && locked.includes(`the per-class line, "${perClassToday}", sits on the sign-up page of one block only`)
    );
    check("the Price section's per-class bullet: the sign-up page of one block, and no other page", () =>
      price.includes("- **The per-class figure** shows on one public page only, the sign-up page of one block") && price.includes(`"${perClassToday}"`) && price.includes("No other page, no card, no page description")
    );
    check("row 28's after is marked superseded by the card's price with its class count", () => {
      const row28 = voice.split("\n").find((line) => line.startsWith("| 28 |")) ?? "";
      return row28.includes(`~~${COHORT_TOTAL_LABEL}, then "for ${COHORT_LENGTH}" under it~~ **SUPERSEDED 2026-11-20**`) && row28.includes(`"${GROUP_PRICE}"`) && !/waits for/.test(row28);
    });
    check("…and the locked strings are untouched", () =>
      locked.includes(`weekend classes **${SESSION_PRICE_LABEL} a session** · **${COHORT_TOTAL_LABEL} per ${COHORT_LENGTH_ADJ} cohort**`) &&
      locked.includes('Assessment **$20** · Private Lessons **"Rates on request"**') &&
      locked.includes("If you took the $20 assessment, that $20 comes off the price.") &&
      locked.includes("**Beginner, Novice, Intermediate, Advanced, High Performance**")
    );
  }

  // ── 11. The copy check ────────────────────────────────────────────────────
  console.log("11. The copy check catches a figure worked out in place, and renders a program page");
  {
    const copy = read("src/scripts/test-copy-truth.ts");
    const literal = /const PER_CLASS_WORDS =\s*\/(.+)\/([a-z]*);/.exec(copy);
    const pattern = literal ? new RegExp(literal[1], literal[2]) : null;
    check("its pattern catches a figure worked out in place and followed by each, which types no amount", () =>
      pattern !== null &&
      ["`${formatDollars(block.priceCents / 100 / classes)} each`", "{formatDollars(total / classes)} each", "{money(cents / count)}&nbsp;each"].every((s) => pattern.test(s)) &&
      ["each player", "{count} players, each with a seat", "from $280 for 8 classes"].every((s) => !pattern.test(s)),
      () => literal?.[1] ?? "no PER_CLASS_WORDS"
    );
    check("…and it renders a program page with open blocks and reads it for a figure", () =>
      copy.includes('import ProgramDetailPage from "../app/programs/[slug]/page";') &&
      copy.includes("renderToStaticMarkup(await ProgramDetailPage({ params: Promise.resolve({ slug }) }))") &&
      copy.includes("setCohortRows(samples.map((s) => s.row));")
    );
  }

  // ── 12. The Total shows cents ─────────────────────────────────────────────
  console.log("12. The sign-up Total shows cents when the price has them");
  check("$200.50 reads $200.50 CAD, and a whole price stays whole", () =>
    formatCohortPrice({ ...ADULT, priceCents: 20050 }) === "$200.50 CAD" && formatCohortPrice({ ...ADULT, priceCents: 28000 }) === "$280 CAD" && formatCohortPrice({ ...ADULT, priceCents: 20005 }) === "$200.05 CAD" && formatCohortPrice({ ...ADULT, priceCents: 0 }) === "Pricing TBA"
  );
  check("…on the page: Total $200.50 CAD over 6 classes, $33.42 each, never $201", () => {
    const b = { ...ADULT, priceCents: 20050, weeks: 6 };
    const text = words(wizard(b));
    const line = perClassLine(perClassFigure(b)!).split(NBSP).join(" ");
    return line === "6 classes, $33.42 each" && text.includes(`Total $200.50 CAD ${line}`) && !text.includes("$201");
  }, () => words(wizard({ ...ADULT, priceCents: 20050, weeks: 6 })).match(/Total.{0,60}/)?.[0] ?? "");

  // ── 14. The line for a family enrolling another player ────────────────────
  console.log("14. Enrolling someone else? on adult groups, wherever Already paid for shows signed out");
  const conf = (over: Partial<Parameters<typeof enrollConfirmation>[0]>) =>
    enrollConfirmation({ viaEtransfer: true, testPayment: false, signedIn: false, firstName: null, allPaid: true, ...over });
  check("every player paid, signed out: an adult group asks Enrolling someone else?, a youth group Enrolling a different child?", () =>
    conf({ youth: false }).otherChildLine === "Enrolling someone else? Email info@tennisbootcamp.ca and our coaches will add them." &&
    conf({ youth: true }).otherChildLine === "Enrolling a different child? Email info@tennisbootcamp.ca and our coaches will add them." &&
    otherPlayerLine(false) === conf({ youth: false }).otherChildLine &&
    conf({ youth: true, signedIn: true }).otherChildLine === undefined
  );
  {
    const allPaidAdult = await confirmation(ADULT_ROW, { etransfer: "1", paid: "1" }).catch((e) => `ERROR ${e}`);
    const allPaidYouth = await confirmation(YOUTH_ROW, { etransfer: "1", paid: "1" }).catch((e) => `ERROR ${e}`);
    check("…on the page, read from the block's own group", () =>
      words(allPaidAdult).includes("We haven't sent a new email. Enrolling someone else? Email info@tennisbootcamp.ca and our coaches will add them.") &&
      words(allPaidYouth).includes("We haven't sent a new email. Enrolling a different child? Email info@tennisbootcamp.ca and our coaches will add them.") &&
      !words(allPaidAdult).includes("different child"),
      () => `${words(allPaidAdult).slice(0, 300)} || ${words(allPaidYouth).slice(0, 300)}`
    );
  }
  const onePaid = { paid: [true, false], named: [false, false], dueCents: ADULT.priceCents, dueCreditCents: 0 };
  const partial = () =>
    etransferDetailsStillDue({ cohort: ADULT, playerNames: ["Maya Reyes", "Leo Reyes"], settled: onePaid, recipientEmail: "pay@example.com", signedIn: false });
  check("one of two paid, signed out: the details say so, and carry the fact for the page after", () => {
    const d = partial();
    return d?.breakdown === "Already paid for one player." && d.somePaid === true;
  }, () => JSON.stringify(partial()));
  const stepWords = (details: ReturnType<typeof partial>, otherLine: string | null) =>
    words(renderToStaticMarkup(createElement(EtransferStep, { details, cardOffer: false, submitting: false, onPayByCard: noop, otherLine })));
  check("…the step shows the line under the details; signed in (no line handed over), or with nobody paid, it does not", () => {
    const line = otherPlayerLine(false);
    const nobody = { ...partial()!, breakdown: null, somePaid: undefined };
    return (
      stepWords(partial(), line).includes("Already paid for one player.") &&
      stepWords(partial(), line).includes(`We've also emailed you these details. ${line}`) &&
      !stepWords(partial(), null).includes(line) &&
      !stepWords(nobody, line).includes(line)
    );
  }, () => stepWords(partial(), otherPlayerLine(false)).slice(-300));
  check("…the page after shows it under the same details, from the tab", () => {
    const store = new Map<string, string>();
    const storage: HandoffStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) };
    saveEtransferDetails(storage, ADULT.id, partial()!);
    const back = parseEtransferDetails(readEtransferRaw(storage, ADULT.id));
    const html = words(renderToStaticMarkup(createElement(EtransferDetailsSection, { details: back!, otherLine: otherPlayerLine(false) })));
    const plain = words(renderToStaticMarkup(createElement(EtransferDetailsSection, { details: { ...back!, somePaid: undefined }, otherLine: otherPlayerLine(false) })));
    return back?.somePaid === true && html.includes("Already paid for one player.") && html.endsWith(otherPlayerLine(false)) && !plain.includes("Enrolling someone else?");
  });
  check("…the page hands the line over, and only signed out (the details show only then)", () =>
    code("src/app/enroll/[cohortId]/confirmed/page.tsx").includes("<EtransferDetailsFromStep cohortId={cohortId} inboxLine={copy.inboxLine} otherLine={otherPlayerLine(youth)} />") &&
    code("src/app/enroll/[cohortId]/EnrollWizard.tsx").includes("otherLine={household.signedIn ? null : otherPlayerLine(youthGroup)}")
  );
  check("…a stored flag other than true reads as nobody paid", () =>
    parseEtransferDetails(JSON.stringify({ amount: "$280 CAD", recipientEmail: "pay@example.com", memo: "m", somePaid: "yes" }))?.somePaid === undefined
  );

  // ── 15. The dashboard (#107) ──────────────────────────────────────────────
  console.log("15. The dashboard: Open at your level as the other path, no suggestions beside it, a paid group's dates");
  const leveled = { ...sam, level: 3 };
  const placing = (over: Partial<NextStepInput>) =>
    nextStepFor(input({ invites: [], cohorts: [], roster: [leveled], ...over }));
  check("with a group under Open at your level, the next step names that path, not nothing else to do", () => {
    const step = placing({ levelGroupsBelow: true });
    return step.detail.startsWith("Or pick a group open at your level below. ") && !/nothing else you need to do/i.test(step.detail);
  }, () => placing({ levelGroupsBelow: true }).detail);
  check("…in the section's own words for a household and for one child", () => {
    const maya = record({ id: "p_maya", full_name: "Maya Reyes", relationship: "child", is_minor: true, level: 3 });
    const leo = record({ id: "p_leo", full_name: "Leo Reyes", relationship: "child", is_minor: true, level: 3 });
    const family = placing({ selfId: "p_dana", roster: [maya, leo], voice: "named", levelGroupsBelow: true });
    const one = placing({ selfId: "p_dana", roster: [leo], voice: "named", levelGroupsBelow: true });
    return family.detail.startsWith("Or pick a group open at your players' levels below. ") && one.detail.startsWith("Or pick a group open at Leo's level below. ");
  });
  check("…Groups with dates still comes first, and with nothing listed the old sentence stays", () =>
    placing({ levelGroupsBelow: true, groupsBelow: true }).detail.startsWith("Or pick a group with dates below. ") &&
    placing({}).detail.startsWith("There is nothing else you need to do. ") &&
    read("src/app/dashboard/page.tsx").includes("levelGroupsBelow: openForTier.length > 0,")
  );
  const PRIVATE = { ...ADULT, id: "bootcamps-winter-tuesday", label: "Winter Tuesday", startDate: TYPED_MONDAY, levelMin: 3, levelMax: 3.5, visibility: "private" as const, sessions: [{ day: "Tue" as const, start: "19:00", end: "20:00" }] };
  const view = (over: Partial<DashboardViewProps>, step = placing({ levelGroupsBelow: true })) =>
    render(
      createElement(DashboardView, {
        heading: "Welcome back, Sam",
        self: leveled,
        players: [leveled],
        roster: [leveled],
        voice: "you",
        nextStep: step,
        creditLine: null,
        enrollments: [],
        cohorts: [PRIVATE],
        sessionsByCohort: {},
        openForTier: [{ cohort: PRIVATE, players: [leveled] }],
        openGroups: [],
        anyGroupOpen: false,
        suggestions: [{ program: programs.find((p) => p.id === "bootcamps")!, fit: { name: null } } as unknown as DashboardViewProps["suggestions"][number]],
        programs,
        today: "2027-01-05",
        now: "2027-01-05T15:00:00.000Z",
        ...over,
      })
    );
  check("Suggested for you hides while Open at your level lists a group", () => {
    const html = view({});
    return html.includes('id="open-for-tier"') && !html.includes('id="suggested"') && !words(html).includes("Suggested for you");
  });
  check("…and shows again when nothing is listed", () => view({ openForTier: [] }, placing({})).includes('id="suggested"'));
  check("…the section's heading and the next step read the same words", () => {
    const html = view({});
    return words(html).includes("Open at your level Groups with spots left") && words(html).includes("Or pick a group open at your level below.");
  });
  // Typed Monday Jan 11, its class on Tuesdays: the first class is Tuesday Jan 12.
  check("…and its group starts on its first class, the date its sign-up page shows, never the typed one", () =>
    firstClassStart(PRIVATE).date === "2027-01-12" && words(view({})).includes("Intermediate Adult Bootcamp Starts Jan 12 ·") && !words(view({})).includes("Starts Jan 11"),
    () => words(view({})).match(/Starts [^·]*·/)?.[0] ?? ""
  );
  {
    const NOVICE = { ...ADULT, id: "bootcamps-winter-wednesday", label: "Winter Wednesday", startDate: TYPED_MONDAY, levelMin: 2, levelMax: 2.5, sessions: [{ day: "Wed" as const, start: "19:00", end: "20:00" }], paymentMode: "card" as const };
    const paid: DashEnrollment = { id: "e_sam", cohort_id: NOVICE.id, program: "bootcamps", participant_name: "Sam Patel", status: "paid", created_at: "2026-11-29T15:00:00Z" };
    const step = nextStepFor(input({ invites: [], cohorts: [NOVICE], enrollments: [paid], today: "2026-12-01", now: "2026-12-01T15:00:00.000Z" }));
    const html = view({ openForTier: [], cohorts: [NOVICE], enrollments: [paid], suggestions: [] }, step);
    const myGroup = (() => {
      const from = html.indexOf('id="my-programs"');
      return from < 0 ? "" : words(html.slice(from, html.indexOf("</section>", from)));
    })();
    check("a paid group with no class dates yet: the step names it as its card does, with its card's dates", () =>
      step.kind === "dates-coming" &&
      step.headline === "The Novice Adult Bootcamp runs Jan 13 – Feb 17." &&
      step.detail === "Wednesdays 7–8pm. Each class date shows here once our coaches confirm the group.",
      () => `${step.headline} | ${step.detail}`
    );
    check("…and the card under it shows the same dates and days, so nothing disagrees", () =>
      myGroup.includes("Novice Adult Bootcamp Jan 13 – Feb 17 Wednesdays 7–8pm") && !words(html).includes("Session dates are coming") && !words(html).includes("Adult Bootcamps trains"),
      () => myGroup
    );
  }

  if (failed > 0) {
    console.log(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll sign-up leftovers checks passed.");
}

function record(over: Partial<PlayerRecord> & Pick<PlayerRecord, "id" | "full_name" | "relationship">): PlayerRecord {
  return {
    account_id: "acct_sam",
    is_minor: false,
    level: null,
    level_assessed_at: null,
    level_notes: null,
    availability: { days: {}, v: 1 } as unknown as PlayerRecord["availability"],
    availability_updated_at: null,
    availability_source: null,
    availability_note: null,
    age_band: null,
    self_level: null,
    ...over,
  };
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
