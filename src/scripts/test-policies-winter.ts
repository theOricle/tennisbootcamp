// Run from project root: npx tsx src/scripts/test-policies-winter.ts
//
// Pins backlog #48 and #49: the Program Policies (/legal/refund-policy), which
// a family agrees to when it joins, say what is true this winter, and their
// rules do not change.
//   1. The banner says the policies are interim and not yet reviewed by a
//      lawyer, and keeps its promise: a change is emailed to everyone
//      affected and applies going forward.
//   2. "Once your cohort has started" keeps its rule (make-ups inside the
//      cohort's make-up window, else account credit) with no fall clause,
//      and the policies name no season end and no club.
//   3. "What you're buying" names today's programs and the competitive group
//      as src/content/programs.ts names them, with the figures from the
//      constants; no retired program, and no class length or classes per
//      week, since each block the coach opens sets its own class days.
//   4. "Club membership" holds only for a group whose place is a club that
//      asks for one, paid to the club directly, and promises nothing about
//      the sign-up page, which names no membership while
//      NEXT_PUBLIC_CLUB_GUEST_OK is unset. The club-membership lines
//      (src/lib/membership.ts) name the fee per season, with no month.
//   5. "If a cohort doesn't run" names no fixed number of players: a cohort
//      runs once its paid players meet its own minimum, the first number of
//      the player range its sign-up page shows. The remedy and its timing
//      stay word for word.
//   6. EFFECTIVE_DATE moved; every other section reads word for word as
//      before, the 10-day rule first among them.
// On main before this change the page named the fall season's end, a retired
// program and a review in progress, so these checks fail there. Renders the
// page with no server and no database. Exits non-zero on any failure. Never
// spells the cohort length or total: they come from the constants.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import RefundPolicyPage from "../app/legal/refund-policy/page";
import * as policies from "../content/policies";
import {
  ASSESSMENT_CREDIT_MONTHS,
  COOLING_OFF_DAYS,
  EFFECTIVE_DATE,
  MAKEUP_WEEKS_DEFAULT,
} from "../content/policies";
import {
  BOOTCAMP_AUDIENCE,
  COHORT_LENGTH,
  COHORT_LENGTH_ADJ,
  COHORT_TOTAL_LABEL,
  COHORT_WEEKS,
  INSTALMENT_LABEL,
  SESSION_PRICE_LABEL,
  groupById,
  programBySlug,
} from "../content/programs";
import { locations } from "../content/locations";
import { MEMBERSHIP_CLUB_ID, membershipNoteFor } from "../lib/membership";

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
/** The words a piece of markup shows, in order, with the markup gone. */
const words = (html: string) =>
  html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, "\"")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;| /g, " ")
    .replace(/\s+/g, " ")
    .trim();

// ── The page, rendered ──────────────────────────────────────────────────────
const html = renderToStaticMarkup(createElement(RefundPolicyPage));
const pageText = words(html);
const banner = words(html.match(/<div class="mb-8[^"]*">([\s\S]*?)<\/div>/)?.[1] ?? "");
const sections = [...html.matchAll(/<section>([\s\S]*?)<\/section>/g)].map(([, inner]) => ({
  heading: words(inner.match(/<h2[^>]*>([\s\S]*?)<\/h2>/)?.[1] ?? ""),
  body: words(inner.replace(/<h2[^>]*>[\s\S]*?<\/h2>/, "")),
}));
const body = (heading: string) => sections.find((s) => s.heading === heading)?.body ?? "";

const pageSource = read("src/app/legal/refund-policy/page.tsx");
const policiesSource = read("src/content/policies.ts");
const membershipSource = read("src/lib/membership.ts");

/** The club-membership line for the club it describes, under one state of NEXT_PUBLIC_CLUB_GUEST_OK. */
function membershipLineWith(flag: string | undefined): string {
  const saved = process.env.NEXT_PUBLIC_CLUB_GUEST_OK;
  if (flag === undefined) delete process.env.NEXT_PUBLIC_CLUB_GUEST_OK;
  else process.env.NEXT_PUBLIC_CLUB_GUEST_OK = flag;
  const line = membershipNoteFor({ id: MEMBERSHIP_CLUB_ID }) ?? "";
  if (saved === undefined) delete process.env.NEXT_PUBLIC_CLUB_GUEST_OK;
  else process.env.NEXT_PUBLIC_CLUB_GUEST_OK = saved;
  return line;
}
const neutralLine = membershipLineWith(undefined);
const guestsLine = membershipLineWith("true");
const membersLine = membershipLineWith("false");

// ── 1. The words that left ──────────────────────────────────────────────────
console.log("1. The policy page and the club-membership copy: the stale words are gone");
const GONE = ["November", "fall 2026", "Summer Camp", "$499", "Counsel is reviewing", "Every player holds"];
const SURFACES: [string, string][] = [
  ["the rendered policy page", pageText],
  ["the policy page's source", pageSource],
  ["the policy values (src/content/policies.ts)", policiesSource],
  ["the neutral club-membership line", neutralLine],
  ["the guests-allowed line", guestsLine],
  ["the members-only line", membersLine],
  ["src/lib/membership.ts", membershipSource],
];
for (const [name, text] of SURFACES) {
  const found = GONE.filter((word) => text.toLowerCase().includes(word.toLowerCase()));
  check(`${name}: none of ${GONE.map((w) => `"${w}"`).join(", ")}`, found.length === 0, found.join(", "));
}
check("the policy page and its values say nothing about fall", !/\bfall\b/i.test(pageText) && !/\bfall\b/i.test(pageSource) && !/\bfall\b/i.test(policiesSource));
check("the fall make-up setting is gone, from the values and the page", !("MAKEUP_WEEKS_FALL_2026" in policies) && !pageSource.includes("MAKEUP_WEEKS_FALL_2026") && !pageSource.includes("fallMakeups") && !policiesSource.includes("MAKEUP_WEEKS_FALL_2026"));

// ── 2. The banner ───────────────────────────────────────────────────────────
console.log("2. The banner: interim, not yet reviewed by a lawyer, and the promise kept");
check(
  "the banner, word for word",
  banner ===
    `Interim, not yet reviewed by a lawyer. These policies replace our previously published refund policy and apply to every program purchased from ${EFFECTIVE_DATE}. If anything changes we will email everyone affected, and the change applies going forward, not backward.`,
  banner
);
check("no review in progress and none promised", !/counsel|pending legal review|is reviewing|scheduled/i.test(banner), banner);

// ── 3. EFFECTIVE_DATE ───────────────────────────────────────────────────────
console.log("3. EFFECTIVE_DATE moved to the day these policies change");
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const effectiveDate: string = EFFECTIVE_DATE; // widened from its literal type so the comparison typechecks
check("EFFECTIVE_DATE is no longer October 2, 2026", effectiveDate !== "October 2, 2026", EFFECTIVE_DATE);
check(
  "EFFECTIVE_DATE is a full date (\"December 8, 2026\" or the later merge day)",
  new RegExp(`^(${MONTHS.join("|")}) \\d{1,2}, \\d{4}$`).test(EFFECTIVE_DATE) && Date.parse(EFFECTIVE_DATE) >= Date.parse("December 8, 2026"),
  EFFECTIVE_DATE
);
check("the banner shows it", banner.includes(`purchased from ${EFFECTIVE_DATE}.`));

// ── 4. No season end and no club, anywhere in the policies ──────────────────
console.log("4. No season end date and no club anywhere in the policies");
const withoutEffectiveDate = pageText.split(EFFECTIVE_DATE).join(" ");
check("no month is named but the effective date's", MONTHS.every((m) => !withoutEffectiveDate.includes(m)), MONTHS.filter((m) => withoutEffectiveDate.includes(m)).join(", "));
check("no season end", !/season (closes|ends|end)|end of the season/i.test(pageText));
check(
  "no club is named, by its name or its first word",
  locations.length > 0 && locations.every((l) => !pageText.includes(l.name) && !pageText.includes(l.name.split(" ")[0])),
  locations.map((l) => l.name).join(", ")
);
const dollars = [...new Set(pageText.match(/\$\d[\d,.]*/g) ?? [])];
const ALLOWED_DOLLARS = [SESSION_PRICE_LABEL, COHORT_TOTAL_LABEL, INSTALMENT_LABEL, "$20"];
check("the only amounts are the setting's and the $20 assessment's: no club fee, no retired price", dollars.every((d) => ALLOWED_DOLLARS.includes(d.replace(/[.,]$/, ""))), dollars.join(", "));
check("no amount is typed in the page's source but the $20 assessment's", [...pageSource.matchAll(/\$(\d[\d,.]*)/g)].every(([, n]) => n.replace(/[.,]$/, "") === "20"), (pageSource.match(/\$\d[\d,.]*/g) ?? []).join(", "));

// ── 5. What you're buying ───────────────────────────────────────────────────
console.log("5. What you're buying: today's groups, the constants' figures, nothing every block cannot hold");
const youth = programBySlug("youth-programs")?.title ?? "";
const adults = programBySlug("bootcamps")?.title ?? "";
const competitive = groupById("high-performance")?.name ?? "";
const buying = body("What you're buying");
check("programs.ts names them Youth Bootcamps, Adult Bootcamps and the High Performance Youth Bootcamp", youth === "Youth Bootcamps" && adults === "Adult Bootcamps" && competitive === "High Performance Youth Bootcamp", [youth, adults, competitive].join(" | "));
check(
  "the section, word for word, its names and figures read from programs.ts",
  buying ===
    `A cohort is a fixed group that trains together for ${COHORT_LENGTH}. Every group in ${youth} and ${adults}, the ${competitive} included, costs ${SESSION_PRICE_LABEL} a session: ${COHORT_TOTAL_LABEL} for ${COHORT_WEEKS} classes. Six players per court is the standard cap and eight is the maximum.`,
  buying
);
check("every program that runs bootcamp groups is named", Object.keys(BOOTCAMP_AUDIENCE).every((slug) => buying.includes(programBySlug(slug)?.title ?? "\u0000")));
check("no retired program or name: no Youth Programs, no summer camp, no Group Lessons", !/Youth Programs|Summer Camp|Kids'|Group Lessons/i.test(buying), buying);
check(
  "no class length and no classes per week: each block sets its own class days and times",
  !/minute|hour|once a week|twice a week|\ba week\b|per week|weekly|every week/i.test(buying),
  buying
);

// ── 6. Once your cohort has started ─────────────────────────────────────────
console.log("6. Once your cohort has started: the rule, with no fall clause");
check(
  "the section, word for word",
  body("Once your cohort has started") ===
    "Sessions you miss are not refunded. Sessions we cancel are made up inside your cohort's make-up window, which your written agreement states. Any cancelled session the window can't hold becomes a credit on your account rather than a session you lose.",
  body("Once your cohort has started")
);
check("the default make-up window stays 2 weeks, its comment pointing at no season", MAKEUP_WEEKS_DEFAULT === 2 && /Make-up weeks appended after a cohort's final week/.test(policiesSource) && !/every other cohort|Nov 15/i.test(policiesSource));

// ── 7. Club membership ──────────────────────────────────────────────────────
console.log("7. Club membership: only where a group's club asks, paid to the club, and no promise about the sign-up page");
const club = body("Club membership");
check(
  "the section, word for word",
  club ===
    "If your group trains at a club that asks players to hold a membership, you pay that membership directly to the club. It is not part of our price, we never charge it, and it never goes through our checkout.",
  club
);
check("never every player, and no fee or season of one club", !/every player|\$|season/i.test(club), club);
const wizard = read("src/app/enroll/[cohortId]/EnrollWizard.tsx");
check("the section promises nothing about the sign-up page", !/sign-up page|says so/i.test(club), club);
check(
  "…whose only club line is the one the flag chooses: with NEXT_PUBLIC_CLUB_GUEST_OK unset, the neutral line, which names no membership",
  wizard.includes('const membership = place.kind === "club" ? membershipNoteFor(place.location) : null;') && wizard.includes("{membership && <p") && !/membership/i.test(neutralLine),
  neutralLine
);
check(
  "the line shows for the club the lines describe, whatever the flag, and for no other place",
  [neutralLine, guestsLine, membersLine].every((l) => l.length > 0) && membershipNoteFor({ id: "elsewhere" }) === null && membershipNoteFor(null) === null
);
check("the neutral line is unchanged", neutralLine === "Court details and any club requirements are confirmed in your booking email.", neutralLine);
check(
  "guests allowed: the line, with the fee per season and no month",
  guestsLine ===
    "No membership needed for your assessment. When you join a program, the club asks for a season membership — $100 a season, paid directly to the club — which also gives you court access all season.",
  guestsLine
);
check(
  "members only: the line, with the fee per season and no month",
  membersLine ===
    "The club hosting us asks that every player on court holds a season membership — $100 a season, paid directly to the club. It covers your assessment, your program, and open court access all season.",
  membersLine
);
check("membership.ts says the season, never a month", membershipSource.includes('its season membership ("$100 a season")') && !/until November|fall season/.test(membershipSource));

// ── 8. If a cohort doesn't run ──────────────────────────────────────────────
console.log("8. If a cohort doesn't run: its own minimum, found on its sign-up page; the remedy and its timing word for word");
const notRun = body("If a cohort doesn't run");
check(
  "the section, word for word",
  notRun ===
    "A cohort runs once enough players have paid to meet its own minimum: the first number in the player range on its sign-up page (“3–6 players” means a minimum of 3). If it doesn't reach that minimum, you choose: a full refund, or your payment moved to another cohort. We tell you which it is as soon as the invite hold ends, and always before the scheduled first session.",
  notRun
);
check("no fixed number of players for every cohort: no five", !/\bfive\b|\b5\b/i.test(notRun), notRun);
check(
  "the remedy and its timing, word for word as before",
  notRun.includes(
    "you choose: a full refund, or your payment moved to another cohort. We tell you which it is as soon as the invite hold ends, and always before the scheduled first session."
  ),
  notRun
);
check(
  "a cohort confirms once its paid seats meet its own minimum, the coach's Min to run",
  read("src/lib/cohortActions.ts").includes("if ((await paidSeatsIn(cohortId)) < cohort.capacityMin) return;") &&
    read("src/app/admin/cohorts/AdminCohortsClient.tsx").includes(">Min to run</label>")
);
check(
  "the sign-up page prints that minimum first in its player range",
  wizard.includes("{cohort.capacityMin}–{cohort.capacityMax} players")
);
const example = notRun.match(/“(\d+)–(\d+) players” means a minimum of (\d+)\)/);
check(
  "the example reads as the sign-up page prints a range, and its minimum is the range's first number",
  example !== null && example[1] === example[3] && Number(example[1]) <= Number(example[2]),
  notRun
);

// ── 9. Every other section, word for word ───────────────────────────────────
console.log("9. The rules that stay: every other section, word for word");
check(
  "the sections, in order",
  sections.map((s) => s.heading).join(" | ") ===
    [
      "What you're buying",
      "What you get in writing, and when",
      `Cancelling in the first ${COOLING_OFF_DAYS} days — no reason needed`,
      "If a cohort doesn't run",
      "Once your cohort has started",
      "Paying in instalments",
      "The $20 assessment",
      "Club membership",
      "Questions",
    ].join(" | "),
  sections.map((s) => s.heading).join(" | ")
);
check("the cancellation window is still 10 days, and the assessment credit 12 months", COOLING_OFF_DAYS === 10 && ASSESSMENT_CREDIT_MONTHS === 12);
check(
  "the 10-day rule and how it is counted, word for word",
  body(`Cancelling in the first ${COOLING_OFF_DAYS} days — no reason needed`) ===
    `You can cancel for any reason within ${COOLING_OFF_DAYS} days and get a full refund, with no fee of any kind. The ${COOLING_OFF_DAYS} days run from the later of two dates: the day you receive the written agreement, and the day of your cohort's first session.`,
  body(`Cancelling in the first ${COOLING_OFF_DAYS} days — no reason needed`)
);
check(
  "what you get in writing, word for word",
  body("What you get in writing, and when") ===
    `You see these policies and the consent items before you pay, and we email you the written agreement before any payment is taken: the program, the dates, the price, these policies, and the consents you gave. Keep that email — the ${COOLING_OFF_DAYS}-day window below is counted from it.`,
  body("What you get in writing, and when")
);
check(
  "the instalments, word for word",
  body("Paying in instalments") ===
    `You can pay in full, or in two equal monthly instalments at no extra cost: 2 × ${INSTALMENT_LABEL} for a ${COHORT_LENGTH_ADJ} cohort. Tell us at info@tennisbootcamp.ca when you enroll and we set it up; once it's built into checkout you'll pick it there. The total is identical either way. There is no uplift, interest, or fee for paying in two parts.`,
  body("Paying in instalments")
);
check(
  "the $20 assessment, word for word (the booking page's footnote points at it)",
  body("The $20 assessment") ===
    `The assessment is $20, and if you enroll in a program afterward that $20 comes off the price. If weather cancels your slot, you rebook free — your $20 stays with your booking. Assessment credit is valid for ${ASSESSMENT_CREDIT_MONTHS} months.`,
  body("The $20 assessment")
);
check("questions: the address", body("Questions") === "info@tennisbootcamp.ca", body("Questions"));

if (failed > 0) {
  console.log(`\n${failed} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll Program Policies checks passed.");
