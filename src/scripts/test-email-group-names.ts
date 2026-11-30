// Run from project root: npx tsx src/scripts/test-email-group-names.ts
//
// Pins backlog #109: every email a family receives about a group names it the
// way the site does, the title on the block's card on /programs ("Beginner
// Adult Bootcamp"), with the card's class days ("Saturdays 12–1pm") and its
// dates ("Jan 16 – Feb 20"); never the coach's block label ("Winter
// Saturday") or the start date the coach typed ("Jan 11").
//
//   1. Each family email, rendered with the group as its send passes it: the
//      card's name in the subject (the cancellation's subject names only the
//      session's date, as before), the card's name, class days and dates in
//      the HTML and the text alike, and neither the label nor the typed date
//      anywhere but in the e-transfer message, which keeps the label word for
//      word: the coach matches payments by it. A cancelled session's email
//      names the group and its class days and never the card's dates: a
//      make-up moves the end, and the make-up line says where to.
//   2. A name a person typed, and the group itself, stay text in the HTML.
//   3. emailGroup reads the card itself: for each block, what its card on
//      /programs shows (groupCards), on the planned lineup or off it, twice a
//      week, by approval, into a new year; and a name that still reads for a
//      block with no class, no start date, no group card, or none at all.
//   4. Every family builder and send requires the group and takes no block
//      label; cohortActions, the account emails and the three routes that send
//      them pass emailGroup(cohort), to the same people as before; the old
//      first-slot and band labels are gone; the coach's own emails keep the
//      label; this script is in the npm test chain.
//
// Sections 3 and 4 load emailGroup through import(), so sections 1 and 2
// still run, and fail check by check, on a checkout from before #109.
// Checks that read source text accept either line ending (`read`). Pure: no
// network, no Resend, no env. Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COHORT_TOTAL_CENTS, programGroups } from "../content/programs";
import { groupCards } from "../lib/groupBlocks";
import { escapeHtml } from "../lib/escapeHtml";
import { etransferMemo } from "../lib/paymentTransitions";
import {
  type EmailBody,
  type EmailGroup,
  buildAccountSetupEmail,
  buildCohortConfirmedEmail,
  buildCohortInviteEmail,
  buildEnrolledEmail,
  buildEtransferInstructionsEmail,
  buildEtransferPendingAdminEmail,
  buildPaymentReceivedEmail,
  buildSessionCancelledEmail,
} from "../lib/emailBodies";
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
/** A source file, its line endings normalised (this computer checks files out with CRLF). */
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
const count = (hay: string, needle: string) => hay.split(needle).length - 1;

/** The five entities read back, as a mail client reads them. */
const decode = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
/** The words an inbox shows: tags dropped, spaces collapsed, entities read back. */
const visibleText = (html: string) => decode(html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " "));
/** A tag a typed value would add if it were live: a bold, an italic, a link to x.test, an image of x. */
const liveInputTags = (html: string) =>
  (html.match(/<[^>]*>/g) ?? []).filter(
    (tag) =>
      /^<[bi][\s>/]/i.test(tag) ||
      /^<a\s[^>]*\bhref=["']?https:\/\/x\.test/i.test(tag) ||
      /^<img\s[^>]*\bsrc=["']?x["'\s>/]/i.test(tag)
  );

// ─── The sample block ─────────────────────────────────────────────────────────

/** The block's label, as the coach typed it in /admin/cohorts. */
const LABEL = "Winter Saturday";
/** The start date the coach typed: a Monday, so the first class is the Saturday after. */
const TYPED_START = "Jan 11";

/** A public block as the coach builds one: Beginner adults, Saturdays at noon. */
const block = (over: Partial<Cohort> & Pick<Cohort, "id">): Cohort => ({
  programId: "bootcamps",
  locationId: "",
  label: LABEL,
  startDate: "2027-01-11",
  endDate: "",
  weeks: 6,
  sessions: [{ day: "Sat", start: "12:00", end: "13:00" }],
  capacityMin: 3,
  capacityMax: 8,
  priceCents: COHORT_TOTAL_CENTS,
  currency: "CAD",
  status: "open",
  levelMin: 1,
  levelMax: 1.5,
  visibility: "public",
  dbStatus: "inviting",
  ...over,
});
const BLOCK = block({ id: "c-winter-saturday" });

/** What the block's own card on /programs shows. */
const cardOf = (b: Cohort): EmailGroup | null => {
  const card = groupCards(programGroups, [b]).find((c) => c.block?.cohortId === b.id);
  return card?.block ? { name: card.group.name, days: card.block.days, dates: card.block.dates } : null;
};
const CARD = cardOf(BLOCK) ?? { name: "(no card)", days: null, dates: null };

console.log("The sample block, as its card on /programs shows it");
check(
  "Beginner Adult Bootcamp · Saturdays 12–1pm · Jan 16 – Feb 20, from the first class, not the date the coach typed",
  CARD.name === "Beginner Adult Bootcamp" && CARD.days === "Saturdays 12–1pm" && CARD.dates === "Jan 16 – Feb 20",
  JSON.stringify(CARD)
);

const MEMO = etransferMemo("Leo Reyes", LABEL);
const SESSIONS = ["Sat Jan 16 · 12–1pm", "Sat Jan 23 · 12–1pm", "Sat Jan 30 · 12–1pm"];
const ENROLL_URL = "https://tennisbootcamp.ca/enroll/c-winter-saturday?invite=tok123";
const SETUP_LINK = "https://tennisbootcamp.ca/auth/callback?token_hash=abc&type=invite&next=/set-password";

/**
 * A render that throws, as a builder from before #109 does without the
 * block's label, fails its own checks with the error instead of stopping
 * the script.
 */
const safely = (build: () => EmailBody): EmailBody => {
  try {
    return build();
  } catch (err) {
    const failed = `(render failed: ${err instanceof Error ? err.message : String(err)})`;
    return { subject: failed, html: failed, text: failed };
  }
};

const invite = (group: EmailGroup, participantName: string | null = "Leo Reyes") =>
  safely(() =>
    buildCohortInviteEmail({
      participantName,
      tierNames: ["Beginner"],
      group,
      weeks: 6,
      priceCents: COHORT_TOTAL_CENTS,
      creditCents: 0,
      holdHours: 48,
      enrollUrl: ENROLL_URL,
    })
  );
const confirmed = (group: EmailGroup, participantName: string | null = "Leo Reyes") =>
  safely(() => buildCohortConfirmedEmail({ participantName, group, sessionLines: SESSIONS }));
const cancelled = (group: EmailGroup, makeup = true) =>
  safely(() =>
    buildSessionCancelledEmail({
      group,
      dateLabel: "Saturday, January 23",
      reasonLine: "Weather made the courts unplayable.",
      makeup: makeup ? { dateLabel: "Saturday, February 27", newEndDateLabel: "Saturday, February 27" } : null,
      makeupMaxWeeks: 2,
    })
  );
const etransfer = (group: EmailGroup, firstName = "Leo") =>
  safely(() =>
    buildEtransferInstructionsEmail({
      firstName,
      group,
      priceCents: COHORT_TOTAL_CENTS,
      creditCents: 0,
      amountCents: COHORT_TOTAL_CENTS,
      recipientEmail: "pay@example.com",
      memo: MEMO,
      cardUrl: null,
    })
  );
const received = (group: EmailGroup, participantName: string | null = "Leo Reyes") =>
  safely(() => buildPaymentReceivedEmail({ participantName, programTitle: "Adult Bootcamps", group, amountCents: COHORT_TOTAL_CENTS }));
const enrolled = (group: EmailGroup, paid: boolean, participantName: string | null = "Leo Reyes", name = "Maya Reyes") =>
  safely(() => buildEnrolledEmail({ name, participantName, group, paid }));
const setup = (group: EmailGroup, paid: boolean, playerNames: string[] = ["Leo Reyes"]) =>
  safely(() => buildAccountSetupEmail({ playerNames, group, paid, link: SETUP_LINK }));

// ─── 1. Each family email ─────────────────────────────────────────────────────

/** What each email shows of the group: a cancellation, its name and class days and never the card's dates. */
const EMAILS: { name: string; email: EmailBody; subjectNamesGroup: boolean; memo?: string; noDates?: boolean }[] = [
  { name: "the invitation", email: invite(CARD), subjectNamesGroup: true },
  { name: "“You're in” when the group confirms", email: confirmed(CARD), subjectNamesGroup: true },
  { name: "a session cancelled, with its make-up", email: cancelled(CARD), subjectNamesGroup: false, noDates: true },
  { name: "a session cancelled, past the make-up cap", email: cancelled(CARD, false), subjectNamesGroup: false, noDates: true },
  { name: "the e-transfer instructions", email: etransfer(CARD), subjectNamesGroup: true, memo: MEMO },
  { name: "the payment confirmation", email: received(CARD), subjectNamesGroup: true },
  { name: "“You're enrolled”, paid", email: enrolled(CARD, true), subjectNamesGroup: true },
  { name: "“You're enrolled”, an e-transfer on its way", email: enrolled(CARD, false), subjectNamesGroup: true },
  { name: "the account set-up, paid", email: setup(CARD, true), subjectNamesGroup: true },
  { name: "the account set-up, an e-transfer on its way", email: setup(CARD, false), subjectNamesGroup: true },
];

console.log("Each family email names the group as its card does, with the card's class days and dates");
for (const { name, email, subjectNamesGroup, memo, noDates } of EMAILS) {
  const shown = visibleText(email.html);
  const facts = noDates ? [CARD.name, CARD.days ?? "(no days)"] : [CARD.name, CARD.days ?? "(no days)", CARD.dates ?? "(no dates)"];
  if (noDates) {
    check(
      `${name}: never the card's dates, which a make-up would contradict`,
      ![email.subject, shown, email.text].some((s) => s.includes(CARD.dates ?? "(no dates)") || s.includes("Feb 20"))
    );
  }
  check(
    `${name}: the subject ${subjectNamesGroup ? "names the group as its card does" : "names the session's date and no block"}`,
    subjectNamesGroup ? email.subject.includes(CARD.name) && !email.subject.includes(LABEL) : !email.subject.includes(LABEL),
    email.subject
  );
  check(`${name}: the HTML names the group, its class days${noDates ? "" : " and its dates"}`, facts.every((f) => shown.includes(f)), shown.slice(0, 400));
  check(`${name}: the text says the same`, facts.every((f) => email.text.includes(f)), email.text.slice(0, 400));
  // The label shows only where the e-transfer message carries it.
  const labels = count(email.subject, LABEL) + count(shown, LABEL) + count(email.text, LABEL);
  const inMemo = memo ? count(shown, memo) + count(email.text, memo) : 0;
  check(`${name}: no block label where the group's name belongs`, labels === inMemo, `${labels} label(s), ${inMemo} in the message`);
  check(
    `${name}: no start date the coach typed`,
    ![email.subject, shown, email.text].some((s) => s.includes(TYPED_START))
  );
  check(
    `${name}: nothing left unfilled`,
    !/undefined|null|\$\{|\(\)/.test(email.subject + email.html + email.text)
  );
}

console.log("The words, subject and body");
{
  const e = invite(CARD);
  check(
    "invitation: the subject",
    e.subject === "Leo's Beginner Adult Bootcamp is forming: Saturdays 12–1pm, Jan 16 – Feb 20",
    e.subject
  );
  check(
    "invitation: the holder's own reads Your",
    invite(CARD, null).subject === "Your Beginner Adult Bootcamp is forming: Saturdays 12–1pm, Jan 16 – Feb 20"
  );
  check(
    "invitation: the headline and the line under it, HTML and text alike",
    visibleText(e.html).includes("Leo's Beginner Adult Bootcamp is forming.") &&
      e.text.startsWith("Leo's Beginner Adult Bootcamp is forming.\n") &&
      visibleText(e.html).includes("We've built this group around your level and the availability you gave us. Here's the schedule.") &&
      e.text.includes("We've built this group around your level and the availability you gave us.")
  );
  check(
    "invitation: the rows read Group, Schedule, Dates, then Where",
    e.text.includes("  Group:    Beginner Adult Bootcamp\n  Schedule: Saturdays 12–1pm · 6 weeks\n  Dates:    Jan 16 – Feb 20\n  Where:    ") &&
      visibleText(e.html).includes("Group Beginner Adult Bootcamp Schedule Saturdays 12–1pm · 6 weeks Dates Jan 16 – Feb 20 Where"),
    e.text
  );
  check("invitation: no numeric band where the group's name belongs", !e.subject.includes("1.0") && !visibleText(e.html).includes("(1.0"));
  check("invitation: the level chip and Claim my spot stay", e.html.includes("/tier-emblem/beginner") && e.html.includes(`href="${ENROLL_URL}"`));
}
{
  const e = confirmed(CARD);
  check("You're in: the subject names the player, the group and its dates", e.subject === "Leo is in: Beginner Adult Bootcamp, Jan 16 – Feb 20", e.subject);
  check("You're in: the holder's own", confirmed(CARD, null).subject === "You're in: Beginner Adult Bootcamp, Jan 16 – Feb 20");
  const lead = "The Beginner Adult Bootcamp reached its minimum and runs Saturdays 12–1pm, Jan 16 – Feb 20. Every session, in order:";
  check("You're in: the lead, HTML and text alike", visibleText(e.html).includes(lead) && e.text.includes(lead), e.text);
  check("You're in: every session still listed", SESSIONS.every((s) => e.text.includes(`  ${s}`) && visibleText(e.html).includes(s)));
}
{
  const e = cancelled(CARD);
  check(
    "a cancelled session: the headline names the group, its class days alone on the line under it",
    visibleText(e.html).includes("Saturday, January 23's Beginner Adult Bootcamp session is cancelled. Saturdays 12–1pm Weather made") &&
      e.text.startsWith("Saturday, January 23's Beginner Adult Bootcamp session is cancelled.\nSaturdays 12–1pm\n\nWeather made"),
    e.text.slice(0, 200)
  );
  check(
    "a cancelled session with a make-up: one end date, the new one, on the make-up's line",
    e.text.includes("Make-up: Saturday, February 27, same time. Your cohort now ends Saturday, February 27.") &&
      count(e.text, "ends") === 1 && count(visibleText(e.html), "ends") === 1 && !/Feb 20|February 20/.test(e.text + visibleText(e.html))
  );
  const credit = cancelled(CARD, false);
  check(
    "a cancelled session past the cap, after earlier make-ups: no end date at all, so none can be stale",
    !/Feb 20|February 20|ends/.test(credit.text + visibleText(credit.html)) && credit.text.includes("converts to a credit toward your next program")
  );
  check("a cancelled session: the subject and the make-up are as before", e.subject === "Saturday, January 23's session is cancelled — your make-up is set" && e.text.includes("Make-up: Saturday, February 27, same time."));
}
{
  const e = etransfer(CARD);
  check("e-transfer: the subject", e.subject === "Your spot in the Beginner Adult Bootcamp is held — send your e-transfer", e.subject);
  const lead = "To finish enrolling in the Beginner Adult Bootcamp (Saturdays 12–1pm, Jan 16 – Feb 20), send an Interac e-transfer with the details below.";
  check("e-transfer: the lead, HTML and text alike", visibleText(e.html).includes(lead) && e.text.includes(lead), e.text);
  check("e-transfer: the message keeps the block's label, word for word", MEMO === "Leo Reyes – Winter Saturday" && e.text.includes(`  Message:  ${MEMO}\n`) && e.html.includes(`>${escapeHtml(MEMO)}</td>`));
  check("e-transfer: …and says why, as before", e.text.includes("Put the message on the transfer exactly as shown — it's how we match your payment to your spot."));
}
{
  const e = received(CARD);
  check("payment: the subject", e.subject === "Payment received for Leo — Beginner Adult Bootcamp" && received(CARD, null).subject === "Payment received — Beginner Adult Bootcamp", e.subject);
  check(
    "payment: the rows read Program, Group, Schedule, Dates, then Received",
    e.text.includes("  Program:  Adult Bootcamps\n  Group:    Beginner Adult Bootcamp\n  Schedule: Saturdays 12–1pm\n  Dates:    Jan 16 – Feb 20\n  Received: ") &&
      visibleText(e.html).includes("Program Adult Bootcamps Group Beginner Adult Bootcamp Schedule Saturdays 12–1pm Dates Jan 16 – Feb 20 Received"),
    e.text
  );
}
{
  const paidChild = enrolled(CARD, true);
  const pendingChild = enrolled(CARD, false);
  const paidSelf = enrolled(CARD, true, null, "Leo Reyes");
  const pendingSelf = enrolled(CARD, false, null, "Leo Reyes");
  check("You're enrolled: the subjects", paidChild.subject === "Leo is enrolled: Beginner Adult Bootcamp" && paidSelf.subject === "You're enrolled: Beginner Adult Bootcamp", paidChild.subject);
  check(
    "You're enrolled, an e-transfer on its way: the subjects",
    pendingChild.subject === "Leo's spot in the Beginner Adult Bootcamp is on your account" && pendingSelf.subject === "Your spot in the Beginner Adult Bootcamp is on your account",
    pendingChild.subject
  );
  const paidLine = "Leo's spot in the Beginner Adult Bootcamp (Saturdays 12–1pm, Jan 16 – Feb 20) is paid and recorded on your Tennis Bootcamp account.";
  const pendingLine = "Your spot in the Beginner Adult Bootcamp (Saturdays 12–1pm, Jan 16 – Feb 20) is recorded on your Tennis Bootcamp account. Once your e-transfer arrives";
  check("You're enrolled: the status line, HTML and text alike", visibleText(paidChild.html).includes(paidLine) && paidChild.text.includes(paidLine), paidChild.text);
  check("You're enrolled, on its way: the status line, HTML and text alike", visibleText(pendingSelf.html).includes(pendingLine) && pendingSelf.text.includes(pendingLine), pendingSelf.text);
}
{
  const paid = setup(CARD, true);
  const held = setup(CARD, false);
  check(
    "set-up: the subjects",
    paid.subject === "Set up your account: Leo Reyes is enrolled in the Beginner Adult Bootcamp" &&
      held.subject === "Set up your account: the spot for Leo Reyes in the Beginner Adult Bootcamp is held" &&
      setup(CARD, true, []).subject === "Set up your account: you're enrolled in the Beginner Adult Bootcamp",
    `${paid.subject} | ${held.subject}`
  );
  const paidLine = "Leo Reyes is enrolled in the Beginner Adult Bootcamp (Saturdays 12–1pm, Jan 16 – Feb 20), and the payment is in.";
  const heldLine = "Leo Reyes is down for the Beginner Adult Bootcamp (Saturdays 12–1pm, Jan 16 – Feb 20). Once your e-transfer arrives";
  check("set-up: the status lines, HTML and text alike", visibleText(paid.html).includes(paidLine) && paid.text.includes(paidLine) && visibleText(held.html).includes(heldLine) && held.text.includes(heldLine), paid.text);
}

console.log("A block with no class set yet: the group's name alone, and no empty brackets or rows");
{
  const bare: EmailGroup = { name: "Beginner Adult Bootcamp", days: null, dates: null };
  const all = [invite(bare), confirmed(bare), cancelled(bare), etransfer(bare), received(bare), enrolled(bare, true), setup(bare, false)];
  check("every email still names the group", all.every((e) => visibleText(e.html).includes("Beginner Adult Bootcamp") && e.text.includes("Beginner Adult Bootcamp")));
  check("…with no empty brackets, stray commas or null", all.every((e) => !/\(\)|\( |, \.|null|undefined/.test(e.subject + e.text + visibleText(e.html))));
  check(
    "…and the lines that have nothing to say left out",
    invite(bare).subject === "Leo's Beginner Adult Bootcamp is forming" &&
      invite(bare).text.includes("  Schedule: 6 weeks\n  Where:") &&
      !received(bare).text.includes("Schedule:") &&
      confirmed(bare).text.includes("The Beginner Adult Bootcamp reached its minimum. Every session") &&
      etransfer(bare).text.includes("To finish enrolling in the Beginner Adult Bootcamp, send") &&
      cancelled(bare).text.startsWith("Saturday, January 23's Beginner Adult Bootcamp session is cancelled.\n\nWeather made")
  );
}

console.log("The coach's own emails keep the block's label");
{
  const pending = buildEtransferPendingAdminEmail({ playerName: "Leo Reyes", playerEmail: "leo@example.com", cohortLabel: LABEL, cohortId: BLOCK.id, amountCents: COHORT_TOTAL_CENTS, memo: MEMO });
  check("the e-transfer note to the coach names the block as the coach typed it", pending.subject.includes(LABEL) && pending.text.includes(`Cohort: ${LABEL}`));
}

// ─── 2. Typed names and the group stay text in the HTML ──────────────────────

console.log("A name a person typed, and the group itself, stay text in the HTML");
{
  const HOSTILE = ['<a href="https://x.test">x</a>', "<img src=x>", '"><b>'];
  const MARKED: EmailGroup = { name: "<b>Beginner</b> Adult Bootcamp", days: "Saturdays & Sundays <i>12–1pm</i>", dates: "Jan 16 & Feb 20" };
  for (const who of HOSTILE) {
    const all: [string, EmailBody][] = [
      ["invitation", invite(MARKED, who)],
      ["You're in", confirmed(MARKED, who)],
      ["cancelled", cancelled(MARKED)],
      ["e-transfer", etransfer(MARKED, who)],
      ["payment", received(MARKED, who)],
      ["enrolled", enrolled(MARKED, true, who, who)],
      ["set-up", setup(MARKED, false, [who])],
    ];
    const live = all.filter(([, e]) => liveInputTags(e.html).length > 0).map(([n]) => n);
    check(`${who}: no link, image, bold or italic from it is live`, live.length === 0, live.join(", "));
    const hidden = all.filter(([, e]) => !visibleText(e.html).includes(MARKED.name) || !visibleText(e.html).includes("Saturdays & Sundays <i>12–1pm</i>")).map(([n]) => n);
    check(`${who}: the group shows in the inbox as text`, hidden.length === 0, hidden.join(", "));
    const subjects = all.filter(([, e]) => /&(?:amp|lt|gt|quot|#39);/.test(e.subject)).map(([n]) => n);
    check(`${who}: the subject keeps it as typed`, subjects.length === 0, subjects.join(", "));
  }
}

// ─── 3 and 4. emailGroup, the sends and their callers ─────────────────────────

import("../lib/groupForEmail")
  .then(({ emailGroup, UNREAD_GROUP_NAME }) => {
    console.log("emailGroup reads the block's card on /programs");
    check("the sample block: its card's name, class days and dates", JSON.stringify(emailGroup(BLOCK)) === JSON.stringify(CARD), JSON.stringify(emailGroup(BLOCK)));
    const others: [string, Cohort][] = [
      ["twice a week at two times", block({ id: "twice", sessions: [{ day: "Sat", start: "15:00", end: "16:00" }, { day: "Wed", start: "18:00", end: "19:00" }] })],
      ["off the planned lineup (a Novice adult block)", block({ id: "novice", levelMin: 2, levelMax: 2.5 })],
      ["by approval (High Performance, youth)", block({ id: "hp", programId: "youth-programs", startDate: "2027-01-09", levelMin: 5, levelMax: 7 })],
      ["into a new year", block({ id: "new-year", startDate: "2026-12-05" })],
    ];
    for (const [name, b] of others) {
      const card = cardOf(b);
      const got = emailGroup(b);
      check(`${name}: what its card shows`, card !== null && JSON.stringify(got) === JSON.stringify(card), `${JSON.stringify(got)} vs ${JSON.stringify(card)}`);
      check(`${name}: never the block's label`, !got.name.includes(LABEL));
    }
    check(
      "a block with no class set yet: its group's name, no class days, no dates",
      JSON.stringify(emailGroup(block({ id: "empty", sessions: [] }))) === JSON.stringify({ name: "Beginner Adult Bootcamp", days: null, dates: null })
    );
    check(
      "a block with no start date yet: its class days, no dates (never a date it does not have)",
      JSON.stringify(emailGroup(block({ id: "undated", startDate: "" }))) === JSON.stringify({ name: "Beginner Adult Bootcamp", days: "Saturdays 12–1pm", dates: null })
    );
    check("a block of a program with no group cards: its program's title", emailGroup(block({ id: "private", programId: "private-lessons" })).name === "Private Lessons group");
    check(
      "a block that could not be read: a name that still reads after “the”",
      JSON.stringify(emailGroup(undefined)) === JSON.stringify({ name: UNREAD_GROUP_NAME, days: null, dates: null }) && UNREAD_GROUP_NAME === "Tennis Bootcamp group"
    );
  })
  .catch((err) => check("emailGroup loads from src/lib/groupForEmail.ts", false, err instanceof Error ? err.message : String(err)))
  .then(() => {
    console.log("Every family builder and send requires the group, and every caller passes emailGroup(cohort)");
    /** One exported function in a source, from its signature to the next export. */
    const part = (src: string, start: string) => {
      const at = src.indexOf(start);
      if (at < 0) return "";
      const next = src.indexOf("\nexport ", at + 1);
      return src.slice(at, next < 0 ? undefined : next);
    };
    const OLD_NAMING = /cohortLabel|startDateLabel|dayTimeLabel|levelLabel/;
    const bodies = read("src/lib/emailBodies.ts");
    const BUILDERS = [
      "export type CohortInviteParams",
      "export function buildCohortConfirmedEmail(",
      "export function buildSessionCancelledEmail(",
      "export function buildEtransferInstructionsEmail(",
      "export function buildPaymentReceivedEmail(",
      "export function buildEnrolledEmail(",
      "export function buildAccountSetupEmail(",
    ];
    for (const start of BUILDERS) {
      const body = part(bodies, start);
      check(`${start.replace(/^export (type|function) /, "").replace("(", "")}: requires the group, and names no block any other way`, /\n\s+group: EmailGroup;/.test(body) && !OLD_NAMING.test(body));
    }
    check("no builder reads a group that may be missing", !/group\?: EmailGroup/.test(bodies) && !OLD_NAMING.test(part(bodies, "export function buildCohortInviteEmail(")));
    const email = read("src/lib/email.ts");
    const FAMILY = [
      "sendCohortConfirmedEmail",
      "sendSessionCancelledEmail",
      "sendEtransferInstructionsEmail",
      "sendPaymentReceivedEmail",
      "sendEnrolledEmail",
      "sendAccountSetupEmail",
    ];
    check("sendCohortInviteEmail: the invitation's own params, which require the group", part(email, "export async function sendCohortInviteEmail(").includes("params: CohortInviteParams & {"));
    for (const name of FAMILY) {
      const body = part(email, `export async function ${name}(`);
      check(`${name}: requires the group and takes no block label or typed date`, /\n\s+group: EmailGroup;/.test(body) && !OLD_NAMING.test(body));
    }
    check(
      "the coach's own sends keep the block's label",
      part(email, "export async function sendEtransferPendingAdminEmail(").includes("cohortLabel: string;") && bodies.includes("export function buildPaymentUnmatchedAdminEmail(params: {\n  sessionId: string;\n  cohortLabel: string;")
    );

    const actions = read("src/lib/cohortActions.ts");
    /** One send's argument in cohortActions, from its call to the end of its object. */
    const call = (name: string) => {
      const at = actions.indexOf(`await ${name}({`);
      return at < 0 ? "" : actions.slice(at, actions.indexOf("})", at));
    };
    const SAME_PEOPLE: [string, string][] = [
      ["sendCohortInviteEmail", "to: email,"],
      ["sendPaymentReceivedEmail", "to: invite.email,"],
      ["sendEtransferInstructionsEmail", "to: email,"],
      ["sendCohortConfirmedEmail", "to: member.email,"],
      ["sendSessionCancelledEmail", "to,"],
    ];
    for (const [name, to] of SAME_PEOPLE) {
      const c = call(name);
      check(
        `cohortActions: ${name} passes emailGroup(cohort), no block label or typed date, to the same people`,
        c.includes("group: emailGroup(cohort),") && !c.includes("cohortLabel") && !c.includes("startDateLabel") && c.includes(to),
        c.slice(0, 160)
      );
    }
    check("cohortActions: the e-transfer message is built from the block's label, as before", actions.includes("const memo = etransferMemo(params.participantName, cohort.label);") && call("sendEtransferInstructionsEmail").includes("memo,"));
    check("cohortActions: the coach's e-transfer note keeps the label", call("sendEtransferPendingAdminEmail").includes("cohortLabel: cohort.label,"));
    check("cohortActions: the old first-slot and band labels are gone", !/cohortDayTimeLabel|cohortLevelLabel|DAY_PLURAL/.test(actions));

    const accounts = read("src/lib/supabase/enrollmentActions.ts");
    check(
      "the account emails pass the group the caller gave, and no block label",
      (accounts.match(/group: params\.enrolled\.group,/g) ?? []).length === 2 && accounts.includes("group: params.group,") && !accounts.includes("cohortLabel")
    );
    for (const route of ["src/app/api/enroll/etransfer/route.ts", "src/app/api/webhooks/stripe/route.ts", "src/app/api/admin/cohorts/[id]/route.ts"]) {
      const src = read(route);
      check(`${route}: the account email names the group by emailGroup(cohort)`, src.includes("group: emailGroup(cohort),") && !/programTitle: programs\.find/.test(src));
    }
    check("the webhook's note to the coach keeps the block's label", read("src/app/api/webhooks/stripe/route.ts").includes("cohortLabel: cohort?.label ?? cohortId,"));

    const pkg = JSON.parse(read("package.json")) as { scripts: { test: string } };
    check("this script is in the npm test chain", pkg.scripts.test.includes("npx tsx src/scripts/test-email-group-names.ts"));
  })
  .then(() => {
    if (failed > 0) {
      console.log(`\n${failed} check(s) failed.`);
      process.exit(1);
    }
    console.log("\nAll email group-name checks passed.");
  });
