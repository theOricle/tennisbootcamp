// Every email the site sends, as a pure builder: params in, { subject, html,
// text } out. No Resend, no server-only import, so src/scripts/test-privacy.ts
// can render each one and check what a player actually receives. email.ts
// does the sending.
//
// Typed values (backlog #43): anything a person typed (a visitor, an account
// holder or the coach) is escaped with escapeHtml where it enters the HTML,
// never earlier, so it shows as text and never as a tag. The plain text keeps
// it as typed, and a subject keeps it as typed on one line (oneLine). Links,
// prices and dates the app builds go in as they are.

import type { Recommendation } from "@/lib/recommend";
import { escapeHtml } from "@/lib/escapeHtml";
import { membershipNoteFor } from "@/lib/membership";
import { cohortWhereLine } from "@/lib/locationCatalog";
import { locationForCohort } from "@/content/locations";
import {
  LEVEL_STEPS,
  TIERS,
  tierEmblemPath,
  tierForLevel,
  tierOrdinal,
  tierProgress,
  type Tier,
} from "@/lib/tiers";
import { SITE_URL } from "@/lib/siteUrl";
import { senderLine, unsubscribeLine, commercialFooterText, type FooterKind } from "@/lib/casl";
import {
  CPA_RIGHTS_HEADING,
  CPA_RIGHTS_NOTICE,
  CPA_RIGHTS_STATEMENT,
  type AgreementTerms,
} from "@/lib/agreementTerms";

// Follows NEXT_PUBLIC_SITE_URL (vercel.app fallback), so the domain switch is an env change.
export const BASE_URL = SITE_URL;

/** Where "See it on your dashboard" lands (audit M35). */
export const DASHBOARD_URL = `${BASE_URL}/dashboard`;

// Secondary text inks (audit L22). The rgba whites they replace were
// unreliable in Outlook and fell below 4.5:1 on the card; each of these is a
// solid hex at 4.5:1 or better on the navy and on the card (test-tiers.ts
// pins the ratios). Body copy, muted labels, and the brighter emphasis line.
export const INK_BODY = "#C9D1DB";
export const INK_MUTED = "#A7B0BC";
export const INK_STRONG = "#E6EBF0";
/** An unlit pip on the email tier line: a step above the player's level. */
export const INK_UNLIT = "#1C2A3C";

export type EmailBody = { subject: string; html: string; text: string };

/**
 * A subject is one line (backlog #43): a line break typed into a name or a
 * label becomes a space. The subject is plain text, so nothing is escaped.
 * The breaks: CR, LF, VT, FF, NEL and the Unicode line and paragraph
 * separators (U+2028, U+2029).
 */
export function oneLine(subject: string): string {
  return subject.replace(/[\r\n\v\f\u0085\u{2028}\u{2029}]+/gu, " ");
}

// ─── Shared branded wrapper ───────────────────────────────────────────────────

/**
 * `leadHtml` goes above everything else in the message, the brand line
 * included: the written agreement's rights notice has to come first.
 */
export function emailLayout(bodyHtml: string, leadHtml = ""): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
</head>
<body style="margin:0;padding:0;background:#061427;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#fff;">
  <div style="height:4px;background:#B4E655;"></div>
  <div style="max-width:580px;margin:0 auto;padding:40px 24px 48px;">${leadHtml}
    <div style="margin-bottom:28px;">
      <span style="font-size:16px;font-weight:700;letter-spacing:0.12em;color:#B4E655;text-transform:uppercase;">Tennis Bootcamp</span>
    </div>
    <div style="background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.10);border-radius:16px;padding:32px;">
      ${bodyHtml}
    </div>
    <div style="margin-top:24px;text-align:center;font-size:13px;color:${INK_MUTED};line-height:1.6;">
      Sent by Tennis Bootcamp &middot;
      <a href="${BASE_URL}" style="color:${INK_MUTED};">Tennis Bootcamp</a>
      &middot; info@tennisbootcamp.ca
    </div>
  </div>
</body>
</html>`;
}

export function limeButton(href: string, label: string): string {
  return `<a href="${href}" style="display:inline-block;margin-top:20px;padding:14px 28px;background:#B4E655;color:#061427;font-size:15px;font-weight:700;text-decoration:none;border-radius:100px;">${label}</a>`;
}

function outlineButton(href: string, label: string): string {
  return `<a href="${href}" style="display:inline-block;margin-top:16px;padding:12px 24px;border:1px solid #B4E655;color:#B4E655;font-size:14px;font-weight:600;text-decoration:none;border-radius:100px;">${label}</a>`;
}

export function smallText(text: string): string {
  return `<p style="margin:16px 0 0;font-size:13px;color:${INK_MUTED};">${text}</p>`;
}

/**
 * Sender and unsubscribe lines (CASL) for every email to a player except the
 * password/activation link. Invitations use their own unsubscribe wording.
 */
function commercialFooter(kind: FooterKind): string {
  const style = `margin:0;font-size:13px;color:${INK_MUTED};line-height:1.6;`;
  return `<div style="margin-top:24px;padding-top:16px;border-top:1px solid rgba(255,255,255,0.10);">
    <p style="${style}">${senderLine()}</p>
    <p style="${style}">${unsubscribeLine(kind)}</p>
  </div>`;
}

/**
 * Who signs every email (owner, 2026-10-12): the coaching team, never one
 * coach by name. The supplier is still named where the law asks for it, in
 * the CASL sender line (src/lib/casl.ts).
 */
export const SIGN_OFF_NAME = "The Tennis Bootcamp coaching team";

/** The plain-text sign-off, word for word the HTML one. */
const SIGN_OFF_TEXT = `See you on the court,\n${SIGN_OFF_NAME}`;

export function signOff(): string {
  return `<p style="margin:28px 0 0;font-size:14px;color:${INK_BODY};">
    See you on the court,<br/>
    <strong style="color:#fff;">${SIGN_OFF_NAME}</strong>
  </p>`;
}

// ─── Who the message is about (household accounts, backlog #11) ───────────────
// Every email goes to the account holder. When the person it concerns is
// someone else on the account — a child, a spouse — the subject and the copy
// name them, so a parent with two kids can tell two emails apart at a glance.

export function firstNameOf(name: string | null | undefined): string {
  return (name ?? "").trim().split(/\s+/)[0] ?? "";
}

export type Subject = {
  /** The holder's first name — who is reading. */
  holderFirst: string;
  /** The player's first name — who the email is about. */
  playerFirst: string;
  /** True when the holder is the player (the ordinary single-user case). */
  isSelf: boolean;
  /** "your" / "Maya's" — drops into a sentence either way. */
  possessive: string;
  /** "Your" / "Maya's" — sentence-initial. */
  Possessive: string;
};

function subjectOf(holderName: string, participantName?: string | null): Subject {
  const holderFirst = firstNameOf(holderName) || "Athlete";
  const playerFirst = firstNameOf(participantName) || holderFirst;
  const isSelf =
    playerFirst.toLowerCase() === holderFirst.toLowerCase() ||
    !participantName?.trim();
  return {
    holderFirst,
    playerFirst,
    isSelf,
    possessive: isSelf ? "your" : `${playerFirst}'s`,
    Possessive: isSelf ? "Your" : `${playerFirst}'s`,
  };
}

/**
 * subjectOf for the HTML part (backlog #43): the same first names, self check
 * and possessives, with the typed names escaped. Escaping adds no spaces and
 * keeps letters as they are, so the names split and compare as they do in
 * subjectOf.
 */
function htmlSubjectOf(holderName: string, participantName?: string | null): Subject {
  return subjectOf(escapeHtml(holderName), escapeHtml(participantName));
}

export function moneyCAD(cents: number): string {
  return `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}

// ─── The group, as its card names it (backlog #109) ───────────────────────────
// Every email a family receives about a group names it the way the site does:
// the title on the block's card on /programs, with the card's class days and
// its dates, never the coach's block label or the start date the coach typed.
// Every builder below that names a group requires it, built by emailGroup
// (src/lib/groupForEmail.ts) from the card's own helpers. The e-transfer
// message keeps the block's label: the coach matches payments by it. A
// cancelled session's email shows the class days and no dates: a make-up
// moves the end, which the email states once, on its own line.

/** A group as a family's email names it: plain strings the app builds. */
export type EmailGroup = {
  /** "Beginner Adult Bootcamp": the title on the block's card. */
  name: string;
  /** "Saturdays 12–1pm" · "Saturdays 3–4pm, Wednesdays 6–7pm": the card's class days; null with no class set. */
  days: string | null;
  /** "Jan 16 – Feb 20": the card's dates, from the first class to the last; null with no start date. */
  dates: string | null;
};

/** "Saturdays 12–1pm, Jan 16 – Feb 20": the card's class days, then its dates; "" with neither. */
function groupWhen(group: EmailGroup): string {
  return [group.days, group.dates].filter(Boolean).join(", ");
}

/** The group inside a sentence: "the Beginner Adult Bootcamp (Saturdays 12–1pm, Jan 16 – Feb 20)". */
function groupPhrase(group: EmailGroup): string {
  const when = groupWhen(group);
  return when ? `the ${group.name} (${when})` : `the ${group.name}`;
}

/**
 * The group for the HTML part: the same words, escaped where they enter it.
 * The app builds them, so this changes nothing today; it keeps the rule
 * every other value in these emails follows.
 */
function htmlGroupOf(group: EmailGroup): EmailGroup {
  return {
    name: escapeHtml(group.name),
    days: group.days === null ? null : escapeHtml(group.days),
    dates: group.dates === null ? null : escapeHtml(group.dates),
  };
}

/**
 * The tier's emblem as an <img> (audit M35): the PNG the tier-emblem route
 * prerenders, scaled to `size`. `alt` is "" when the text beside it names the
 * tier. Width and height are attributes, so Outlook sizes it too.
 */
function emblemImg(tier: Tier, size: number, alt: string, extraStyle = ""): string {
  return `<img src="${BASE_URL}${tierEmblemPath(tier)}" width="${size}" height="${size}" alt="${alt}" style="display:inline-block;width:${size}px;height:${size}px;border:0;${extraStyle}" />`;
}

/** The inline tier chip on the invite: a 16px emblem beside the name. */
function tierChip(name: string): string {
  const tier = TIERS.find((t) => t.name === name);
  const mark = tier ? emblemImg(tier, 16, "", "vertical-align:-3px;margin-right:6px;") : "";
  return `<span style="display:inline-block;padding:3px 10px;border:1px solid rgba(180,230,85,0.4);border-radius:100px;font-size:13px;font-weight:700;color:#B4E655;">${mark}${name}</span>`;
}

/**
 * The tier line's cell width and total width. Thirteen 14px cells plus eight
 * 2px and four 6px gaps come to 222px, which fits the card's content box on a
 * 375px phone (about 261px wide); 18px cells spilled past its border.
 */
const TIER_LINE_CELL = 14;

/**
 * The gap after step `i`: 2px within a tier, 6px between tiers, none after
 * the last. The tier comes from tierForLevel, so 5.0 to 7.0 reads as one
 * group (a whole-number floor would cut High Performance into three).
 */
function tierLineGap(i: number): number {
  const next = LEVEL_STEPS[i + 1];
  if (next === undefined) return 0;
  return tierForLevel(next)?.id === tierForLevel(LEVEL_STEPS[i])?.id ? 2 : 6;
}

const TIER_LINE_WIDTH = LEVEL_STEPS.reduce(
  (width, _step, i) => width + TIER_LINE_CELL + tierLineGap(i),
  0
);

/**
 * The tier line as a table (design specs §3.9), so it reads with images off:
 * thirteen `<td bgcolor>` cells, 2px apart within a tier and 6px between
 * tiers, lit in each tier's colour up to the player's level and unlit above
 * it, with the lowest and highest tier names ("Beginner", "High Performance")
 * captioned under the ends.
 */
export function tierLineTable(level: number): string {
  const steps = LEVEL_STEPS.map((step, i) => {
    const tier = tierForLevel(step)!;
    const lit = step <= level;
    const color = lit ? tier.color : INK_UNLIT;
    const gap = tierLineGap(i);
    const cell = `<td width="${TIER_LINE_CELL}" height="8" bgcolor="${color}" style="width:${TIER_LINE_CELL}px;height:8px;background:${color};font-size:0;line-height:0;">&nbsp;</td>`;
    const spacer = gap ? `<td width="${gap}" style="width:${gap}px;font-size:0;line-height:0;">&nbsp;</td>` : "";
    return cell + spacer;
  }).join("");
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin:14px 0 0;">
      <tr>${steps}</tr>
    </table>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="${TIER_LINE_WIDTH}" style="border-collapse:collapse;width:${TIER_LINE_WIDTH}px;">
      <tr>
        <td style="padding:6px 0 0;font-size:13px;color:${INK_MUTED};">${TIERS[0].name}</td>
        <td align="right" style="padding:6px 0 0;font-size:13px;color:${INK_MUTED};text-align:right;">${TIERS[TIERS.length - 1].name}</td>
      </tr>
    </table>`;
}

/**
 * "Tier 3 of 5. Next tier: Advanced at 4.0." · "Tier 5 of 5. High Performance
 * runs 5.0–7.0. Next step: 6.0." · "Tier 5 of 5. That's the top of the ladder."
 */
export function tierStandingLine(level: number | string): string {
  const progress = tierProgress(level);
  if (!progress) return "";
  const caption = progress.atTop ? "That's the top of the ladder." : progress.caption;
  return `${tierOrdinal(progress.tier)}. ${caption}`;
}

// ─── Link email (password / activation) — no footer ───────────────────────────

export function buildLinkEmail(
  subject: string,
  link: string,
  actionLabel: string
): EmailBody {
  const bodyHtml = `
    <p style="margin:0 0 8px;font-size:16px;font-weight:600;color:#fff;">One quick step</p>
    <p style="margin:0 0 4px;font-size:14px;color:${INK_BODY};">Click the button below to ${actionLabel}:</p>
    ${limeButton(link, `${actionLabel.charAt(0).toUpperCase()}${actionLabel.slice(1)} →`)}
    ${smallText("This link expires in 24 hours. If you didn't request this, you can safely ignore it.")}
    ${signOff()}
  `;

  return {
    subject,
    html: emailLayout(bodyHtml),
    text: `Click the link below to ${actionLabel}:\n${link}\n\nThis link expires in 24 hours.\n\n${SIGN_OFF_TEXT}`,
  };
}

// ─── Quiz result ──────────────────────────────────────────────────────────────

/**
 * The quiz result (audit M17, M35). `provisionalTierName` is the tier the
 * self-estimate maps to (owner D4), or null when the player answered "Not
 * sure" or "Prefer not to say" — then the email says thanks and names no
 * tier, and the subject never claims one either way. `participantName` is
 * the first player the quiz was about, so a parent reads "Maya's likely tier".
 */
export function buildRecommendationEmail(
  name: string,
  recommendations: Recommendation[],
  provisionalTierName?: string | null,
  participantName?: string | null
): EmailBody {
  const who = subjectOf(name, participantName);
  const whoHtml = htmlSubjectOf(name, participantName);
  const firstName = who.holderFirst;
  const top = recommendations[0];
  const programTitle = top?.program.title ?? "one of our programs";
  const subject = oneLine(`Your Tennis Bootcamp answers are in — ${firstName}`);

  // Confirmation first; the assessment is a suggestion, never a required step
  // (backlog #19). HTML and text say the same thing in the same order.
  const done =
    "Your answers to the 2-minute quiz are in and there's nothing else you need to do. Our coaches review each player's level and schedule, then place them in a group and a time that fit.";
  const newAccount =
    "The first time you use an email address with us, we send it a link to set a password.";
  const tierSentence = provisionalTierName
    ? `From your answers, ${who.possessive} likely tier is ${provisionalTierName}. It's provisional — we confirm it when we place ${who.isSelf ? "you" : who.playerFirst}.`
    : `Thanks for telling us about ${who.possessive} game.`;
  const tierHtml = provisionalTierName
    ? `From your answers, ${whoHtml.possessive} likely tier is <strong style="color:#fff;">${provisionalTierName}</strong>. It's provisional — we confirm it when we place ${whoHtml.isSelf ? "you" : whoHtml.playerFirst}.`
    : `Thanks for telling us about ${whoHtml.possessive} game.`;
  const fit = `Based on your answers, ${programTitle} looks like ${who.possessive} fit.`;
  const fitHtml = `Based on your answers, <strong style="color:#B4E655;">${programTitle}</strong> looks like ${whoHtml.possessive} fit.`;
  const dashboardLine =
    "Your dashboard shows the availability you gave us and, once our coaches set it, every player's tier.";
  const suggestionFor = (w: Subject) =>
    w.isSelf
      ? "If you'd like your level confirmed on court before you're placed, you can book a 20-minute assessment with one of our coaches. It's optional. The assessment is $20, and if you enroll in a program afterward that $20 comes off the price."
      : `If you'd like ${w.playerFirst}'s level confirmed on court before they're placed, you can book a 20-minute assessment with one of our coaches. It's optional. The assessment is $20, and if ${w.playerFirst} enrolls in a program afterward that $20 comes off the price.`;
  const suggestion = suggestionFor(who);

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:16px;font-weight:600;color:#fff;">Hi ${whoHtml.holderFirst},</p>
    <p style="margin:0 0 16px;font-size:14px;color:${INK_BODY};">${done}</p>
    <p style="margin:0 0 16px;font-size:14px;color:${INK_BODY};">${newAccount}</p>
    <p style="margin:0 0 16px;font-size:14px;color:${INK_BODY};">${tierHtml} ${fitHtml}</p>
    <p style="margin:0;font-size:14px;color:${INK_BODY};">${dashboardLine}</p>
    <div>
      ${outlineButton(DASHBOARD_URL, "See it on your dashboard")}
    </div>
    <p style="margin:20px 0 4px;font-size:13px;color:${INK_MUTED};">${suggestionFor(whoHtml)}</p>
    <div>
      ${outlineButton(`${BASE_URL}/assessment/book`, "Book Your Assessment")}
    </div>
    ${signOff()}
    ${commercialFooter("general")}
  `;

  return {
    subject,
    html: emailLayout(bodyHtml),
    text: `Hi ${firstName},\n\n${done}\n\n${newAccount}\n\n${tierSentence} ${fit}\n\n${dashboardLine}\n\nSee it on your dashboard: ${DASHBOARD_URL}\n\n${suggestion}\n\nBook Your Assessment: ${BASE_URL}/assessment/book\n\n${SIGN_OFF_TEXT}\n${BASE_URL}\n\n${commercialFooterText("general")}`,
  };
}

// ─── Assessment booking confirmation ──────────────────────────────────────────

export function buildBookingConfirmationEmail(params: {
  name: string;
  participantName?: string | null;
  dateLabel: string;
  timeLabel: string;
  locationLabel?: string | null;
}): EmailBody {
  const { name, participantName, dateLabel, timeLabel, locationLabel } = params;
  const who = subjectOf(name, participantName);
  const whoHtml = htmlSubjectOf(name, participantName);
  const subject = oneLine(
    who.isSelf
      ? `You're booked: ${dateLabel} at ${timeLabel}`
      : `${who.playerFirst}'s assessment is booked: ${dateLabel} at ${timeLabel}`
  );

  const firstName = who.holderFirst;
  // The slot's own place (owner, 2026-11-30): its location label as the
  // coach typed it in admin, else what the booking tells the family. Never
  // a club the slot does not name.
  const whereLine = locationLabel
    ? locationLabel
    : "We'll confirm the exact court with you before your slot.";
  const whereHtml = locationLabel ? escapeHtml(locationLabel) : whereLine;
  // The club-membership line names one club's season: only for a slot whose
  // label names that club.
  const membership = membershipNoteFor(locationForCohort({ locationId: locationLabel ?? "" }));

  const detailRow = (label: string, value: string) => `
    <tr>
      <td style="padding:6px 0;font-size:13px;color:${INK_MUTED};width:96px;vertical-align:top;">${label}</td>
      <td style="padding:6px 0;font-size:14px;color:#fff;font-weight:600;">${value}</td>
    </tr>`;

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:16px;font-weight:600;color:#fff;">${
      whoHtml.isSelf ? `You're on court, ${whoHtml.holderFirst}.` : `${whoHtml.playerFirst} is on court.`
    }</p>
    <p style="margin:0 0 16px;font-size:14px;color:${INK_BODY};">
      ${whoHtml.Possessive} 20-minute player assessment is booked. Here's everything you need.
    </p>
    <table style="width:100%;border-collapse:collapse;border-top:1px solid rgba(255,255,255,0.10);margin-top:8px;">
      ${detailRow("When", `${dateLabel}, ${timeLabel}`)}
      ${detailRow("Where", whereHtml)}
      ${detailRow("Bring", "A racquet if you have one, water, and court shoes.")}
    </table>
    <p style="margin:20px 0 0;font-size:13px;color:${INK_MUTED};">
      Need to move it? One free reschedule with 24 hours' notice — just reply to this email.
    </p>
    ${membership ? smallText(membership) : ""}
    ${signOff()}
    ${commercialFooter("general")}
  `;

  const text = `${
    who.isSelf ? `You're booked, ${firstName}.` : `${who.playerFirst} is booked, ${firstName}.`
  }

${who.Possessive} 20-minute player assessment:
  When:  ${dateLabel}, ${timeLabel}
  Where: ${whereLine}
  Bring: A racquet if you have one, water, and court shoes.

Need to move it? One free reschedule with 24 hours' notice — just reply to this email.

${membership ? `${membership}\n\n` : ""}${SIGN_OFF_TEXT}

${commercialFooterText("general")}`;

  return { subject, html: emailLayout(bodyHtml), text };
}

// ─── Assessment request received ──────────────────────────────────────────────

export function buildAssessmentRequestReceivedEmail(params: {
  name: string;
  participantName?: string | null;
}): EmailBody {
  const { name, participantName } = params;
  const who = subjectOf(name, participantName);
  const whoHtml = htmlSubjectOf(name, participantName);
  const subject = oneLine(
    who.isSelf
      ? "Your assessment request is in — we'll set your time"
      : `${who.playerFirst}'s assessment request is in — we'll set the time`
  );

  const firstName = who.holderFirst;

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:16px;font-weight:600;color:#fff;">Got it, ${whoHtml.holderFirst}.</p>
    <p style="margin:0 0 16px;font-size:14px;color:${INK_BODY};">
      ${whoHtml.Possessive} 20-minute assessment request is in. We'll reach out within a day to set a time that fits the availability you gave us.
    </p>
    <p style="margin:0;font-size:14px;color:${INK_BODY};">
      No payment now — we'll confirm your time first. The assessment is $20, and if you enroll in a program afterward that $20 comes off the price.
    </p>
    ${smallText("Anything change on your end? Just reply to this email.")}
    ${signOff()}
    ${commercialFooter("general")}
  `;

  const text = `Got it, ${firstName}.

Your 20-minute assessment request is in. We'll reach out within a day to set a time that fits the availability you gave us.

No payment now — we'll confirm your time first. The assessment is $20, and if you enroll in a program afterward that $20 comes off the price.

Anything change on your end? Just reply to this email.

${SIGN_OFF_TEXT}

${commercialFooterText("general")}`;

  return { subject, html: emailLayout(bodyHtml), text };
}

// ─── Assessment request → Sina (admin) — no footer ────────────────────────────

export function buildAssessmentRequestAdminEmail(params: {
  name: string;
  participantName?: string | null;
  email: string;
  phone?: string | null;
  selfLevel?: string | null;
  preferredTimes: string[];
  note?: string | null;
}): EmailBody {
  const { name, participantName, email, phone, selfLevel, preferredTimes, note } = params;
  const player = (participantName ?? "").trim();
  const subject = oneLine(
    player && player.toLowerCase() !== name.trim().toLowerCase()
      ? `New assessment request: ${player} (account: ${name})`
      : `New assessment request: ${name}`
  );

  const detailRow = (label: string, value: string) => `
    <tr>
      <td style="padding:6px 0;font-size:13px;color:${INK_MUTED};width:110px;vertical-align:top;">${label}</td>
      <td style="padding:6px 0;font-size:14px;color:#fff;font-weight:600;">${value}</td>
    </tr>`;

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:16px;font-weight:600;color:#fff;">New assessment request</p>
    <p style="margin:0 0 16px;font-size:14px;color:${INK_BODY};">
      They're waiting on a time — the site told them we'd reach out within a day.
    </p>
    <table style="width:100%;border-collapse:collapse;border-top:1px solid rgba(255,255,255,0.10);margin-top:8px;">
      ${detailRow("Name", escapeHtml(name))}
      ${detailRow("Email", escapeHtml(email))}
      ${phone ? detailRow("Phone", escapeHtml(phone)) : ""}
      ${selfLevel ? detailRow("Self level", escapeHtml(selfLevel)) : ""}
      ${detailRow("Preferred", preferredTimes.length ? preferredTimes.map(escapeHtml).join(" · ") : "No times given")}
      ${note ? detailRow("Note", escapeHtml(note)) : ""}
    </table>
    ${limeButton(`${BASE_URL}/admin/assessments`, "Open requests →")}
  `;

  const text = `New assessment request

Name:      ${name}
Email:     ${email}${phone ? `\nPhone:     ${phone}` : ""}${selfLevel ? `\nSelf level: ${selfLevel}` : ""}
Preferred: ${preferredTimes.length ? preferredTimes.join(", ") : "No times given"}${note ? `\nNote:      ${note}` : ""}

Assign a slot or record a time: ${BASE_URL}/admin/assessments`;

  return { subject, html: emailLayout(bodyHtml), text };
}

// ─── Cohort invitation ────────────────────────────────────────────────────────

export type CohortInviteParams = {
  /** Which player on the account the spot is for. */
  participantName?: string | null;
  tierNames: string[];       // ["Intermediate"] or ["Intermediate","Advanced"]; [] when not tier-gated
  /** The group as its card names it, with its class days and dates (backlog #109). */
  group: EmailGroup;
  weeks: number;
  priceCents: number;
  creditCents: number;       // 0 when the invitee has no unused assessment credit
  holdHours: number;
  enrollUrl: string;
  /**
   * Where the cohort trains, on one line (cohortWhereLine): the club its note
   * names ("Newtonbrook Tennis Club, North York, Toronto"), the note as
   * typed, or that it is to be announced. Unset reads to be announced, never
   * a default club (owner, 2026-11-30).
   */
  locationLine?: string | null;
};

/**
 * "Alex's Intermediate Adult Bootcamp": the group as its card names it
 * (backlog #109). The card's title leads with its level, as the tier led the
 * invitation's name before it (owner D9).
 */
export function cohortInviteGroupName(params: Pick<CohortInviteParams, "participantName" | "group">): string {
  const player = (params.participantName ?? "").trim();
  const forWhom = player ? `${player.split(/\s+/)[0]}'s` : "Your";
  return `${forWhom} ${params.group.name}`;
}

/**
 * The subject: "Alex's Intermediate Adult Bootcamp is forming: Saturdays
 * 9–10am, Oct 17 – Nov 21", the card's class days and dates (backlog #109).
 * The stub log reads it too when Resend isn't configured.
 */
export function cohortInviteSubject(params: Pick<CohortInviteParams, "participantName" | "group">): string {
  const name = cohortInviteGroupName(params);
  const when = groupWhen(params.group);
  return oneLine(when ? `${name} is forming: ${when}` : `${name} is forming`);
}

export function buildCohortInviteEmail(params: CohortInviteParams): EmailBody {
  const { tierNames, group, weeks, priceCents, creditCents, holdHours, enrollUrl } = params;

  const groupName = cohortInviteGroupName(params);
  // The player's name and the group escaped; the tiers are the app's own.
  const groupNameHtml = cohortInviteGroupName({
    participantName: escapeHtml(params.participantName),
    group: htmlGroupOf(group),
  });
  const subject = cohortInviteSubject(params);
  // The block's own place (owner, 2026-11-30): the club its note names, the
  // note as the admin typed it (so the line is escaped), or to be announced
  // with when we confirm it (cohortWhereLine). Never a default club.
  const where = params.locationLine?.trim() || cohortWhereLine({ locationId: "" });

  const priceMath =
    creditCents > 0
      ? `${moneyCAD(priceCents)} − ${moneyCAD(creditCents)} assessment credit = <strong style="color:#fff;">${moneyCAD(priceCents - creditCents)}</strong>`
      : `<strong style="color:#fff;">${moneyCAD(priceCents)}</strong>`;
  const priceMathText =
    creditCents > 0
      ? `${moneyCAD(priceCents)} − ${moneyCAD(creditCents)} assessment credit = ${moneyCAD(priceCents - creditCents)}`
      : moneyCAD(priceCents);

  const tierLine = tierNames.length
    ? `<p style="margin:0 0 12px;">${tierNames.map(tierChip).join(`<span style="color:${INK_MUTED};margin:0 6px;">–</span>`)}</p>`
    : "";

  const detailRow = (label: string, value: string) => `
    <tr>
      <td style="padding:6px 0;font-size:13px;color:${INK_MUTED};width:96px;vertical-align:top;">${label}</td>
      <td style="padding:6px 0;font-size:14px;color:#fff;font-weight:600;">${value}</td>
    </tr>`;

  // The group (backlog #109): the card's title, its class days with the
  // cohort's length, and its dates; a row with nothing to say is left out.
  const weeksText = `${weeks} week${weeks === 1 ? "" : "s"}`;
  const schedule = group.days ? `${group.days} · ${weeksText}` : weeksText;
  const datesRowHtml = group.dates ? detailRow("Dates", escapeHtml(group.dates)) : "";
  const datesRowText = group.dates ? `  Dates:    ${group.dates}\n` : "";

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:16px;font-weight:600;color:#fff;">${groupNameHtml} is forming.</p>
    ${tierLine}
    <p style="margin:0 0 16px;font-size:14px;color:${INK_BODY};">
      We've built this group around your level and the availability you gave us. Here's the schedule.
    </p>
    <table style="width:100%;border-collapse:collapse;border-top:1px solid rgba(255,255,255,0.10);margin-top:8px;">
      ${detailRow("Group", escapeHtml(group.name))}
      ${detailRow("Schedule", escapeHtml(schedule))}
      ${datesRowHtml}
      ${detailRow("Where", escapeHtml(where))}
      ${detailRow("Price", priceMath)}
    </table>
    <p style="margin:20px 0 0;font-size:14px;color:${INK_STRONG};">
      Your spot is held for ${holdHours} hours.
    </p>
    ${limeButton(enrollUrl, "Claim my spot →")}
    ${smallText(`The link is personal to you. Terms: <a href="${BASE_URL}/legal/refund-policy" style="color:${INK_MUTED};">program policies</a>.`)}
    ${signOff()}
    ${commercialFooter("invitation")}
  `;

  const text = `${groupName} is forming.

We've built this group around your level and the availability you gave us.

  Group:    ${group.name}
  Schedule: ${schedule}
${datesRowText}  Where:    ${where}
  Price:    ${priceMathText}

Your spot is held for ${holdHours} hours.

Claim my spot: ${enrollUrl}

The link is personal to you. Terms: ${BASE_URL}/legal/refund-policy

${SIGN_OFF_TEXT}

${commercialFooterText("invitation")}`;

  return { subject, html: emailLayout(bodyHtml), text };
}

// ─── Cohort confirmed ─────────────────────────────────────────────────────────

export function buildCohortConfirmedEmail(params: {
  participantName?: string | null;
  /** The group as its card names it, with its class days and dates (backlog #109). */
  group: EmailGroup;
  sessionLines: string[]; // "Tue Sep 8 · 6–7pm"
}): EmailBody {
  const { participantName, group, sessionLines } = params;
  const player = (participantName ?? "").trim().split(/\s+/)[0] ?? "";
  // The group by its card's name and dates, the way the site's buttons tell
  // two blocks of one group apart ("Beginner Adult Bootcamp, Jan 16 – Feb 20").
  const named = group.dates ? `${group.name}, ${group.dates}` : group.name;
  const subject = oneLine(player ? `${player} is in: ${named}` : `You're in: ${named}`);
  // The lead names the group, then when it runs.
  const leadFor = (g: EmailGroup) => {
    const when = groupWhen(g);
    return when ? `The ${g.name} reached its minimum and runs ${when}.` : `The ${g.name} reached its minimum.`;
  };
  const lead = leadFor(group);
  const leadHtml = leadFor(htmlGroupOf(group));

  const sessionsHtml = sessionLines
    .map(
      (l) =>
        `<li style="padding:5px 0;font-size:14px;color:#fff;border-bottom:1px solid rgba(255,255,255,0.06);">${l}</li>`
    )
    .join("");
  const dashboardLine =
    "Every session date is on your dashboard too, with the rest of your programs.";

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:16px;font-weight:600;color:#fff;">${
      player ? `${escapeHtml(player)}'s group is confirmed.` : "Your group is confirmed."
    }</p>
    <p style="margin:0 0 16px;font-size:14px;color:${INK_BODY};">
      ${leadHtml} Every session, in order:
    </p>
    <ul style="margin:0;padding:0;list-style:none;border-top:1px solid rgba(255,255,255,0.10);">
      ${sessionsHtml}
    </ul>
    <p style="margin:20px 0 0;font-size:14px;color:${INK_BODY};">
      Bring a racquet if you have one, water, and court shoes. If we cancel a session, it is made up inside your cohort's make-up window or becomes a credit on your account. The full rules are in our
      <a href="${BASE_URL}/legal/refund-policy" style="color:#B4E655;">Program Policies</a>.
    </p>
    <p style="margin:20px 0 0;font-size:14px;color:${INK_BODY};">${dashboardLine}</p>
    ${outlineButton(DASHBOARD_URL, "See it on your dashboard")}
    ${signOff()}
    ${commercialFooter("general")}
  `;

  const text = `${player ? `${player}'s group is confirmed.` : "Your group is confirmed."}

${lead} Every session, in order:

${sessionLines.map((l) => `  ${l}`).join("\n")}

Bring a racquet if you have one, water, and court shoes. If we cancel a session, it is made up inside your cohort's make-up window or becomes a credit on your account. Program Policies: ${BASE_URL}/legal/refund-policy

${dashboardLine}

See it on your dashboard: ${DASHBOARD_URL}

${SIGN_OFF_TEXT}

${commercialFooterText("general")}`;

  return { subject, html: emailLayout(bodyHtml), text };
}

// ─── Session cancelled ────────────────────────────────────────────────────────

export function buildSessionCancelledEmail(params: {
  /** The group as its card names it (backlog #109); this email reads its name and class days. */
  group: EmailGroup;
  dateLabel: string;      // "Wednesday, July 30"
  reasonLine: string;     // one plain sentence
  makeup: { dateLabel: string; newEndDateLabel: string } | null;
  makeupMaxWeeks: number;
}): EmailBody {
  const { group, dateLabel, reasonLine, makeup, makeupMaxWeeks } = params;
  // The session's group by its card's name, with its class days and times on
  // the line under it. Never the card's dates: a make-up moves the cohort's
  // end, and the line about the make-up says where it moves to.
  const daysLineHtml = group.days
    ? `\n    <p style="margin:0 0 12px;font-size:13px;color:${INK_MUTED};">${escapeHtml(group.days)}</p>`
    : "";
  const subject = makeup
    ? `${dateLabel}'s session is cancelled — your make-up is set`
    : `${dateLabel}'s session is cancelled — it converts to credit`;

  const outcomeHtml = makeup
    ? `<p style="margin:0 0 16px;font-size:14px;color:${INK_STRONG};">
        Make-up: <strong style="color:#B4E655;">${makeup.dateLabel}</strong>, same time. Your cohort now ends ${makeup.newEndDateLabel}.
      </p>`
    : `<p style="margin:0 0 16px;font-size:14px;color:${INK_STRONG};">
        Make-ups extend a cohort by at most ${makeupMaxWeeks} week${makeupMaxWeeks === 1 ? "" : "s"}, and this cancellation passes that cap — so this session converts to a credit toward your next program, prorated per session. We'll follow up by email with the amount.
      </p>`;

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:16px;font-weight:600;color:#fff;">${dateLabel}'s ${escapeHtml(group.name)} session is cancelled.</p>${daysLineHtml}
    <p style="margin:0 0 12px;font-size:14px;color:${INK_BODY};">${reasonLine}</p>
    ${outcomeHtml}
    ${smallText(`You don't lose a session you didn't miss — the full rules are in the <a href="${BASE_URL}/legal/refund-policy" style="color:${INK_MUTED};">program policies</a>.`)}
    ${signOff()}
    ${commercialFooter("general")}
  `;

  const text = `${dateLabel}'s ${group.name} session is cancelled.${group.days ? `\n${group.days}` : ""}

${reasonLine}

${
  makeup
    ? `Make-up: ${makeup.dateLabel}, same time. Your cohort now ends ${makeup.newEndDateLabel}.`
    : `Make-ups extend a cohort by at most ${makeupMaxWeeks} week${makeupMaxWeeks === 1 ? "" : "s"}, and this cancellation passes that cap — so this session converts to a credit toward your next program, prorated per session. We'll follow up by email with the amount.`
}

Full rules: ${BASE_URL}/legal/refund-policy

${SIGN_OFF_TEXT}

${commercialFooterText("general")}`;

  return { subject, html: emailLayout(bodyHtml), text };
}

// ─── Assessment complete ──────────────────────────────────────────────────────

/**
 * The level moment (audit M35): the tier's emblem, "You're in the
 * Intermediate tier.", where that sits on the ladder ("Tier 3 of 5. Next
 * tier: Advanced at 4.0.") and the
 * tier line as a table that reads with images off. The dashboard shows the
 * same card. HTML and text carry the same facts in the same order.
 */
export function buildAssessmentCompleteEmail(params: {
  name: string;
  participantName?: string | null;
  levelLabel: string;
  coachNote: string;
}): EmailBody {
  const { name, participantName, levelLabel, coachNote } = params;
  const who = subjectOf(name, participantName);
  const whoHtml = htmlSubjectOf(name, participantName);
  const subject = oneLine(`${who.Possessive} level: ${levelLabel} — here's ${who.possessive} next step`);

  const tier = tierForLevel(levelLabel);
  const level = Number(levelLabel);
  const standing = tierStandingLine(levelLabel);
  // The coach's entry: levelLabel keeps it as typed when it isn't a number.
  const levelHtml = escapeHtml(levelLabel);

  // These lines name the player and the level, so they are built once for the
  // text and once, with both escaped, for the HTML.
  const linesFor = (w: Subject, levelText: string) => ({
    headline: w.isSelf
      ? `Nice work out there, ${w.holderFirst}.`
      : `${w.playerFirst}'s read from the court is in, ${w.holderFirst}.`,
    intro: w.isSelf
      ? "Here's your read from the court."
      : `Here's ${w.playerFirst}'s level and what comes next.`,
    tierSentence: tier ? `${w.isSelf ? "You're" : `${w.playerFirst} is`} in the ${tier.name} tier.` : "",
    forming: `We're forming ${w.possessive} ${levelText} group around everyone's availability — invitations go out by email.`,
    dashboardLine: `${w.Possessive} tier, level and what comes next are on your dashboard.`,
  });
  const { headline, intro, tierSentence, forming, dashboardLine } = linesFor(who, levelLabel);
  const htmlLines = linesFor(whoHtml, levelHtml);
  const sooner = "Want to move sooner?";

  const tierBlock = tier
    ? `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin:16px 0 0;">
      <tr>
        <td style="vertical-align:middle;padding-right:16px;">${emblemImg(tier, 64, `${tier.name} emblem`)}</td>
        <td style="vertical-align:middle;">
          <p style="margin:0;font-size:13px;color:${INK_MUTED};">${whoHtml.Possessive} level</p>
          <p style="margin:2px 0 0;font-size:22px;font-weight:700;color:#fff;">${htmlLines.tierSentence}</p>
          <p style="margin:4px 0 0;font-size:14px;color:${INK_BODY};">Level <strong style="color:#B4E655;">${levelHtml}</strong> · ${standing}</p>
        </td>
      </tr>
    </table>
    ${Number.isFinite(level) ? tierLineTable(level) : ""}`
    : `
    <div style="margin:8px 0 4px;">
      <span style="font-size:13px;color:${INK_MUTED};">${whoHtml.Possessive} level</span><br/>
      <span style="font-size:28px;font-weight:700;color:#B4E655;">${levelHtml}</span>
    </div>`;

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:16px;font-weight:600;color:#fff;">${htmlLines.headline}</p>
    <p style="margin:0;font-size:14px;color:${INK_BODY};">${htmlLines.intro}</p>
    ${tierBlock}
    <p style="margin:20px 0 0;font-size:14px;color:${INK_STRONG};font-style:italic;border-left:2px solid #B4E655;padding-left:14px;">
      ${escapeHtml(coachNote)}
    </p>
    <p style="margin:20px 0 0;font-size:14px;color:${INK_BODY};">${htmlLines.forming}</p>
    <p style="margin:12px 0 0;font-size:14px;color:${INK_BODY};">${htmlLines.dashboardLine}</p>
    ${outlineButton(DASHBOARD_URL, "See it on your dashboard")}
    <p style="margin:20px 0 0;font-size:14px;color:${INK_BODY};">${sooner}</p>
    ${limeButton(`${BASE_URL}/programs`, "Browse Programs")}
    ${signOff()}
    ${commercialFooter("general")}
  `;

  const text = `${headline}

${intro}

${who.Possessive} level: ${levelLabel}${tier ? `\n${tierSentence}\n${standing}` : ""}

${coachNote}

${forming}

${dashboardLine}

See it on your dashboard: ${DASHBOARD_URL}

${sooner}

Browse Programs: ${BASE_URL}/programs

${SIGN_OFF_TEXT}

${commercialFooterText("general")}`;

  return { subject, html: emailLayout(bodyHtml), text };
}

// ─── E-transfer instructions (backlog #12) ────────────────────────────────────

/**
 * The email's line on how long the spot is held (backlog #108). `heldUntil`
 * is the hold's own end, in words, once seats are held for a stated time;
 * null is today's wording, from before they are.
 */
export function etransferEmailHoldLine(heldUntil: string | null): string {
  return heldUntil
    ? `Your spot is held until ${heldUntil}, and after that it opens to other players. Once our coaches confirm the transfer arrived, you're in, and the confirmation email follows.`
    : "Your spot stays held until the coach confirms the transfer arrived. Once it does, you're in, and the confirmation email follows.";
}

export function buildEtransferInstructionsEmail(params: {
  firstName: string;
  /** The group as its card names it, with its class days and dates (backlog #109). */
  group: EmailGroup;
  priceCents: number;
  creditCents: number;   // 0 when no unused assessment credit
  amountCents: number;   // price − credit
  recipientEmail: string;
  /**
   * The message to put on the transfer, shown as given (etransferMemo): the
   * player's name and the block's label as the coach typed it, which the
   * coach matches payments by.
   */
  memo: string;
  /**
   * The enroll link (with invite token) behind "pay by card instead", or null
   * while card payments are not live (backlog #101): then the email carries
   * no card line at all, in the HTML or the text.
   */
  cardUrl: string | null;
  /**
   * When the spot stops being held, already in words ("Fri, Nov 27, 6pm"),
   * once seats are held for a stated time (backlog #108). Left out or null,
   * the email reads as it did: nothing lets a held spot go by the clock yet.
   */
  heldUntil?: string | null;
}): EmailBody {
  const {
    firstName, group, priceCents, creditCents,
    amountCents, recipientEmail, memo, cardUrl,
  } = params;
  // How long the spot is held: what the code does. With a time, the hold
  // ends then and the spot opens to other players; without one, it waits on
  // the coach's confirmation, as before.
  const heldUntil = (params.heldUntil ?? "").trim();
  const holdText = etransferEmailHoldLine(heldUntil || null);
  const holdHtml = etransferEmailHoldLine(heldUntil ? escapeHtml(heldUntil) : null);
  // The group by its card's name; in the lead, with its class days and dates.
  const subject = oneLine(`Your spot in the ${group.name} is held — send your e-transfer`);
  const enrolling = groupPhrase(group);
  const enrollingHtml = groupPhrase(htmlGroupOf(group));

  const greeting = firstName ? `Your spot is held, ${firstName}.` : "Your spot is held.";
  const greetingHtml = firstName ? `Your spot is held, ${escapeHtml(firstName)}.` : "Your spot is held.";
  // The card link carries the invite token as the request sent it, matched or
  // not, so it is escaped for the attribute. It opens the same page.
  const cardOfferHtml = cardUrl
    ? `Prefer to pay by card? <a href="${escapeHtml(cardUrl)}" style="color:${INK_MUTED};">Pay by card instead</a>. `
    : "";
  const cardOfferText = cardUrl ? `Prefer to pay by card? ${cardUrl}
` : "";
  const amountMath =
    creditCents > 0
      ? `${moneyCAD(priceCents)} − ${moneyCAD(creditCents)} assessment credit = <strong style="color:#fff;">${moneyCAD(amountCents)}</strong>`
      : `<strong style="color:#fff;">${moneyCAD(amountCents)}</strong>`;
  const amountMathText =
    creditCents > 0
      ? `${moneyCAD(priceCents)} − ${moneyCAD(creditCents)} assessment credit = ${moneyCAD(amountCents)}`
      : moneyCAD(amountCents);

  const detailRow = (label: string, value: string) => `
    <tr>
      <td style="padding:6px 0;font-size:13px;color:${INK_MUTED};width:96px;vertical-align:top;">${label}</td>
      <td style="padding:6px 0;font-size:14px;color:#fff;font-weight:600;">${value}</td>
    </tr>`;

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:16px;font-weight:600;color:#fff;">${greetingHtml}</p>
    <p style="margin:0 0 16px;font-size:14px;color:${INK_BODY};">
      To finish enrolling in ${enrollingHtml}, send an Interac e-transfer with the details below. ${holdHtml}
    </p>
    <table style="width:100%;border-collapse:collapse;border-top:1px solid rgba(255,255,255,0.10);margin-top:8px;">
      ${detailRow("Amount", amountMath)}
      ${detailRow("Send to", `<a href="mailto:${recipientEmail}" style="color:#B4E655;">${recipientEmail}</a>`)}
      ${detailRow("Message", escapeHtml(memo))}
    </table>
    <p style="margin:20px 0 0;font-size:14px;color:${INK_STRONG};">
      Put the message on the transfer exactly as shown — it's how we match your payment to your spot.
    </p>
    ${smallText(`${cardOfferHtml}Refund terms: <a href="${BASE_URL}/legal/refund-policy" style="color:${INK_MUTED};">program policies</a>.`)}
    ${signOff()}
    ${commercialFooter("general")}
  `;

  const text = `${greeting}

To finish enrolling in ${enrolling}, send an Interac e-transfer with the details below. ${holdText}

  Amount:   ${amountMathText}
  Send to:  ${recipientEmail}
  Message:  ${memo}

Put the message on the transfer exactly as shown — it's how we match your payment to your spot.

${cardOfferText}Refund terms: ${BASE_URL}/legal/refund-policy

${SIGN_OFF_TEXT}

${commercialFooterText("general")}`;

  return { subject, html: emailLayout(bodyHtml), text };
}

// ─── The written agreement (backlog #2b) ──────────────────────────────────────
// Sent before the site asks a family to pay: Ontario's Consumer Protection
// Act asks for a written agreement first, and the Program Policies count the
// 10-day window from it. Its terms come from the block (agreementTerms,
// src/lib/agreementTerms.ts). Three things here are the regulation's and are
// pinned by npm test (test-agreement-email.ts): the rights notice is the
// first thing in the message, in bold at 12 point (16px); section 5 is the
// statement of O. Reg. 17/05 s. 28 (3) word for word, its heading bold at 12
// point and its text at 14px, above the 10 point the regulation asks for;
// and nothing a person typed reaches the HTML unescaped.
// It ends with the sender and unsubscribe lines every player email carries.
// The agreement itself is not something a family can opt out of: the next
// sign-up gets one whatever they asked about other emails. The supplier is
// named in section 1.

/** The agreement's title, over its sections. */
export const AGREEMENT_TITLE = "Tennis Bootcamp Program Agreement";

/** "Maya Reyes" · "Maya Reyes and Leo Reyes" · "Maya, Leo and Ana". */
function nameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** One section of the agreement: its heading and its lines, each a plain string. */
type AgreementSection = { heading: string; lines: string[] };

/**
 * Sections 1 to 4 and 6, in words. Called once with the terms as they are
 * (the plain text) and once with every typed value escaped (the HTML), so
 * the two parts say the same thing.
 */
function agreementSections(t: AgreementTerms): { before: AgreementSection[]; after: AgreementSection[] } {
  const many = t.players.length > 1;
  const price = t.price;
  const classCount = t.classLines.length;

  const who: string[] = [
    `Supplier: ${[
      t.supplier.name,
      t.supplier.address,
      t.supplier.phone,
      t.supplier.email,
    ].filter(Boolean).join(", ")}. Tennis Bootcamp is the name of ${t.supplier.name}'s coaching programs and website.`,
    `This agreement was offered and concluded through the Tennis Bootcamp website for the supplier, ${t.supplier.name}.`,
    `${many ? "Players" : "Player"}: ${nameList(t.players)}.`,
    `Account holder, who pays: ${[t.holder.name, t.holder.email].filter(Boolean).join(", ")}.`,
  ];
  if (t.guardianName) who.push(`Parent or guardian: ${t.guardianName}.`);
  who.push(`Agreement date: ${t.agreementDate}.`);

  const buying: string[] = [
    `${t.group.name}: ${classCount} group class${classCount === 1 ? "" : "es"}, with ${t.classIdea}.`,
  ];
  if (classCount > 0) {
    // One class to a line: a break in the plain text, a <br/> in the HTML.
    buying.push(["Class dates:", ...t.classLines].join("\n"));
    buying.push(
      t.firstClass === t.lastClass
        ? `The agreement starts and ends on ${t.firstClass}.`
        : `The agreement starts on ${t.firstClass} and ends on ${t.lastClass}.`
    );
  }
  buying.push(`Where: ${t.where.replace(/\.$/, "")}.`);
  buying.push(`Group size: up to ${t.groupMax} players.`);

  const perClass = price.classes ? ` for ${price.classes} class${price.classes === 1 ? "" : "es"}` : "";
  const paying: string[] = [
    many
      ? `Program price: ${moneyCAD(price.seatCents)} a player${perClass}. ${price.seats} players: ${moneyCAD(price.subtotalCents)}.`
      : `Program price: ${moneyCAD(price.seatCents)}${perClass}.`,
  ];
  if (price.creditCents > 0) {
    paying.push(
      `Assessment credit: −${moneyCAD(price.creditCents)}. The $20 paid for ${price.creditCents > 2000 ? "each assessment" : "the assessment"} comes off this price.`
    );
  }
  paying.push(`Total you pay us: ${moneyCAD(price.totalCents)}.`);
  paying.push(
    t.payment.method === "etransfer"
      ? `How you pay: by Interac e-transfer to ${t.payment.recipientEmail}. The sign-up page shows the amount and the message to put on the transfer.${t.payment.cardAlso ? " This group also takes card payment on its sign-up page, and the total is the same." : ""}`
      : "How you pay: by card, in the checkout that opens from the sign-up page."
  );
  if (price.halfCents !== null) {
    // A card block's checkout opens at once, so "before you pay" could not
    // be done there: it takes the policies page's own words.
    const ask =
      t.payment.method === "etransfer"
        ? `To pay in two, email ${t.supplier.email} before you pay.`
        : `To pay in two, tell us at ${t.supplier.email} when you enroll.`;
    paying.push(
      `Paying in two: you can pay in full, or in two equal monthly payments of ${moneyCAD(price.halfCents)} at no extra cost. ${ask} The total is the same either way.`
    );
  }
  if (t.membershipLine) {
    paying.push(`Club membership: ${t.membershipLine} It is not part of our price and is never paid through us.`);
  }

  const c = t.cancelling;
  const credit = c.sessionCredit ? `a ${c.sessionCredit} credit on your account` : "a credit on your account for that class's share of the price";
  const cancelling: string[] = [
    `First ${c.coolingOffDays} days, no reason needed: you can cancel for any reason and get a full refund, with no fee of any kind. The ${c.coolingOffDays} days run from the later of two dates: the day you receive this agreement, and the day of your cohort's first session.`,
    `If the cohort doesn't run: it runs once at least ${t.groupMin} player${t.groupMin === 1 ? " has" : "s have"} paid. If it doesn't reach that minimum, you choose: a full refund, or your payment moved to another cohort. We tell you as soon as the invite hold ends, and always before the scheduled first session.`,
    c.makeupWeeks > 0 && c.makeupUntil
      ? `Once it has started: sessions you miss are not refunded. Sessions we cancel are made up inside this cohort's make-up window: the ${c.makeupWeeks} week${c.makeupWeeks === 1 ? "" : "s"} after its last class, up to ${c.makeupUntil}. Each cancelled session the window can't hold becomes ${credit}.`
      : `Once it has started: sessions you miss are not refunded. This cohort has no make-up window, so each session we cancel becomes ${credit}.`,
    "Renewal: this agreement doesn't renew or extend. Booking another cohort is a new agreement.",
  ];

  const made: string[] = [
    t.signedName
      ? `You agreed to this on the sign-up page on ${t.agreementDate}: you ticked the box and typed your name, ${t.signedName}, as your signature.`
      : `You agreed to this on the sign-up page on ${t.agreementDate} by ticking the box.`,
    `By agreeing you confirmed you have read the Program Policies (${t.links.policies}) and the Terms & Liability Waiver (${t.links.waiver}).`,
    `Signed for the supplier: ${t.supplier.name}, ${t.agreementDate}.`,
    "Keep this email. It is your written copy of the agreement.",
  ];

  return {
    before: [
      { heading: "1. Who this is between", lines: who },
      { heading: "2. What you're buying", lines: buying },
      { heading: "3. Price and payment (Canadian dollars)", lines: paying },
      { heading: "4. Cancelling", lines: cancelling },
    ],
    after: [{ heading: "6. How this agreement is made", lines: made }],
  };
}

/** The terms with every value a person typed escaped for the HTML part. */
function htmlAgreementTerms(t: AgreementTerms): AgreementTerms {
  return {
    ...t,
    group: htmlGroupOf(t.group),
    supplier: { ...t.supplier, address: escapeHtml(t.supplier.address), phone: escapeHtml(t.supplier.phone) },
    players: t.players.map((p) => escapeHtml(p)),
    holder: { name: escapeHtml(t.holder.name), email: escapeHtml(t.holder.email) },
    guardianName: t.guardianName === null ? null : escapeHtml(t.guardianName),
    signedName: escapeHtml(t.signedName),
    where: escapeHtml(t.where),
    payment: { ...t.payment, recipientEmail: escapeHtml(t.payment.recipientEmail) },
    membershipLine: t.membershipLine === null ? null : escapeHtml(t.membershipLine),
  };
}

export function buildEnrollmentAgreementEmail(terms: AgreementTerms): EmailBody {
  const t = terms;
  const h = htmlAgreementTerms(t);
  const when = groupWhen(t.group);
  const subject = oneLine(
    `Your Tennis Bootcamp agreement: ${t.group.name}${t.group.dates ? `, ${t.group.dates}` : ""}`
  );
  const first = firstNameOf(t.holder.name);
  const greeting = first ? `Hi ${first},` : "Hi,";
  const greetingHtml = first ? `Hi ${escapeHtml(first)},` : "Hi,";
  const days = t.cancelling.coolingOffDays;
  const lead = (group: EmailGroup) =>
    `This is the written agreement for ${groupPhrase(group)}. We send it before any payment, so you can read the terms first.`;
  const keep = `Your ${days} days to cancel run from the day you get this email, or from your first class if that comes later.`;

  const textSection = (s: AgreementSection) =>
    [s.heading, ...s.lines.map((l) => `- ${l.replace(/\n/g, "\n    ")}`)].join("\n");
  const text = [
    CPA_RIGHTS_NOTICE,
    greeting,
    lead(t.group),
    keep,
    AGREEMENT_TITLE.toUpperCase(),
    ...agreementSections(t).before.map(textSection),
    [`5. ${CPA_RIGHTS_HEADING}`, ...CPA_RIGHTS_STATEMENT].join("\n\n"),
    ...agreementSections(t).after.map(textSection),
    SIGN_OFF_TEXT,
    // A transactional message: CASL exempts it from consent, not from the
    // sender and unsubscribe lines every player email carries.
    commercialFooterText("general"),
  ].join("\n\n");

  // 16px is 12 point; 14px is above the 10 point section 5 asks for.
  const noticeHtml = `
    <p style="margin:0 0 24px;font-size:16px;font-weight:700;line-height:1.5;color:#fff;">${CPA_RIGHTS_NOTICE}</p>`;
  const link = (href: string) => `<a href="${href}" style="color:#B4E655;">${href}</a>`;
  const sectionHtml = (s: AgreementSection) => `
    <p style="margin:24px 0 8px;font-size:16px;font-weight:700;color:#fff;">${s.heading}</p>
    <ul style="margin:0;padding:0 0 0 18px;font-size:14px;line-height:1.6;color:${INK_BODY};">
      ${s.lines
        .map((l) => `<li style="margin:0 0 6px;">${l.replace(h.links.policies, link(h.links.policies)).replace(h.links.waiver, link(h.links.waiver)).replace(/\n/g, "<br/>")}</li>`)
        .join("\n      ")}
    </ul>`;
  const htmlSections = agreementSections(h);
  const rightsHtml = `
    <p style="margin:24px 0 8px;font-size:16px;font-weight:700;color:#fff;">5. ${CPA_RIGHTS_HEADING}</p>
    ${CPA_RIGHTS_STATEMENT.map((p) => `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:${INK_STRONG};">${p}</p>`).join("\n    ")}`;

  const bodyHtml = `
    <p style="margin:0 0 12px;font-size:16px;font-weight:600;color:#fff;">${greetingHtml}</p>
    <p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:${INK_BODY};">${lead(h.group)}</p>
    <p style="margin:0 0 4px;font-size:14px;line-height:1.6;color:${INK_STRONG};">${keep}</p>
    <p style="margin:28px 0 0;padding-top:20px;border-top:1px solid rgba(255,255,255,0.10);font-size:18px;font-weight:700;color:#B4E655;">${AGREEMENT_TITLE}</p>
    ${when ? `<p style="margin:4px 0 0;font-size:13px;color:${INK_MUTED};">${escapeHtml(t.group.name)} &middot; ${escapeHtml(when)}</p>` : ""}
    ${htmlSections.before.map(sectionHtml).join("")}
    ${rightsHtml}
    ${htmlSections.after.map(sectionHtml).join("")}
    ${signOff()}
    ${commercialFooter("general")}
  `;

  return { subject, html: emailLayout(bodyHtml, noticeHtml), text };
}

// ─── Payment received (backlog #15) ───────────────────────────────────────────

export function buildPaymentReceivedEmail(params: {
  participantName?: string | null;
  programTitle: string;
  /** The group as its card names it, with its class days and dates (backlog #109). */
  group: EmailGroup;
  amountCents: number;
}): EmailBody {
  const { participantName, programTitle, group, amountCents } = params;
  const player = (participantName ?? "").trim().split(/\s+/)[0] ?? "";
  // The group by its card's name, then the card's class days and dates as
  // rows of their own.
  const groupName = group.name;
  const subject = oneLine(
    player
      ? `Payment received for ${player} — ${groupName}`
      : `Payment received — ${groupName}`
  );
  const groupFacts: [string, string][] = [
    ...(group.days ? [["Schedule", group.days] as [string, string]] : []),
    ...(group.dates ? [["Dates", group.dates] as [string, string]] : []),
  ];

  // Built once for the text and once, with the name escaped, for the HTML.
  const headlineFor = (p: string) => (p ? `${p}'s payment is in.` : "Your payment is in.");
  const spotLineFor = (p: string) => (p ? `${p}'s spot is held.` : "Your spot is held.");
  const headline = headlineFor(player);
  const spotLine = spotLineFor(player);
  const playerHtml = escapeHtml(player);
  const dashboardLine = "The program and its weekly slot are on your dashboard.";

  const detailRow = (label: string, value: string) => `
    <tr>
      <td style="padding:6px 0;font-size:13px;color:${INK_MUTED};width:96px;vertical-align:top;">${label}</td>
      <td style="padding:6px 0;font-size:14px;color:#fff;font-weight:600;">${value}</td>
    </tr>`;

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:16px;font-weight:600;color:#fff;">${headlineFor(playerHtml)}</p>
    <p style="margin:0 0 16px;font-size:14px;color:${INK_BODY};">
      We've received your e-transfer. ${spotLineFor(playerHtml)} Nothing else to do on your side.
    </p>
    <table style="width:100%;border-collapse:collapse;border-top:1px solid rgba(255,255,255,0.10);margin-top:8px;">
      ${detailRow("Program", escapeHtml(programTitle))}
      ${detailRow("Group", escapeHtml(groupName))}${groupFacts.map(([label, value]) => detailRow(label, escapeHtml(value))).join("")}
      ${detailRow("Received", `<strong style="color:#fff;">${moneyCAD(amountCents)}</strong>`)}
    </table>
    <p style="margin:20px 0 0;font-size:14px;color:${INK_STRONG};">
      The group runs once enough players have paid to meet its minimum. The moment it does, we'll email you every session date and time.
    </p>
    <p style="margin:12px 0 0;font-size:14px;color:${INK_BODY};">${dashboardLine}</p>
    ${outlineButton(DASHBOARD_URL, "See it on your dashboard")}
    ${smallText(`Refund terms: <a href="${BASE_URL}/legal/refund-policy" style="color:${INK_MUTED};">program policies</a>.`)}
    ${signOff()}
    ${commercialFooter("general")}
  `;

  const text = `${headline}

We've received your e-transfer. ${spotLine} Nothing else to do on your side.

  Program:  ${programTitle}
  Group:    ${groupName}${groupFacts.map(([label, value]) => `\n  ${`${label}:`.padEnd(10)}${value}`).join("")}
  Received: ${moneyCAD(amountCents)}

The group runs once enough players have paid to meet its minimum. The moment it does, we'll email you every session date and time.

${dashboardLine}

See it on your dashboard: ${DASHBOARD_URL}

Refund terms: ${BASE_URL}/legal/refund-policy

${SIGN_OFF_TEXT}

${commercialFooterText("general")}`;

  return { subject, html: emailLayout(bodyHtml), text };
}

// ─── You're enrolled (audit H5) ───────────────────────────────────────────────
// To an email that already had an account when its enrollment was saved. A
// brand-new address gets the set-password link instead; this one already has
// a password (or a "Forgot password?" away from one), so it gets the fact and
// the dashboard, never a second "set your password".

export function buildEnrolledEmail(params: {
  /** The account holder — who is reading. */
  name: string;
  /** The player, when that isn't the holder. */
  participantName?: string | null;
  /** The group as its card names it, with its class days and dates (backlog #109). */
  group: EmailGroup;
  /** True once the payment is in (card); false while an e-transfer is on its way. */
  paid: boolean;
}): EmailBody {
  const { name, participantName, group, paid } = params;
  const who = subjectOf(name, participantName);
  const whoHtml = htmlSubjectOf(name, participantName);
  // The group by its card's name; in the status line, the player's spot in it
  // with the card's class days and dates.
  const spotFor = (w: Subject, g: EmailGroup) => `${w.Possessive} spot in ${groupPhrase(g)}`;
  const statusGroup = spotFor(who, group);
  const statusGroupHtml = spotFor(whoHtml, htmlGroupOf(group));

  const subject = oneLine(
    paid
      ? who.isSelf
        ? `You're enrolled: ${group.name}`
        : `${who.playerFirst} is enrolled: ${group.name}`
      : `${who.Possessive} spot in the ${group.name} is on your account`
  );

  // Built once for the text and once, with the names and the group escaped,
  // for the HTML.
  const headlineFor = (w: Subject) =>
    paid
      ? w.isSelf
        ? `You're enrolled, ${w.holderFirst}.`
        : `${w.playerFirst} is enrolled.`
      : w.isSelf
        ? `Your spot is on your account, ${w.holderFirst}.`
        : `${w.playerFirst}'s spot is on your account.`;

  const statusLineFor = (w: Subject, g: string) =>
    paid
      ? `${g} is paid and recorded on your Tennis Bootcamp account. The group runs once enough players have paid to meet its minimum; the moment it does, we'll email every session date and time.`
      : `${g} is recorded on your Tennis Bootcamp account. Once your e-transfer arrives and the coach marks it received, ${
          w.isSelf ? "you're" : `${w.playerFirst} is`
        } in, and the confirmation email follows.`;
  const headline = headlineFor(who);
  const statusLine = statusLineFor(who, statusGroup);
  const dashboardLine =
    "Your dashboard shows every program on the account, its weekly slot and, once the group is set, every session date.";
  const signInLine =
    "Sign in with your email and password. Never set one? Use “Forgot password?” on the sign-in page and we'll email you a link.";
  const dashboardUrl = `${BASE_URL}/dashboard`;

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:16px;font-weight:600;color:#fff;">${headlineFor(whoHtml)}</p>
    <p style="margin:0 0 16px;font-size:14px;color:${INK_BODY};">${statusLineFor(whoHtml, statusGroupHtml)}</p>
    <p style="margin:0;font-size:14px;color:${INK_BODY};">${dashboardLine}</p>
    ${limeButton(dashboardUrl, "Open your dashboard →")}
    ${smallText(signInLine)}
    ${signOff()}
    ${commercialFooter("general")}
  `;

  const text = `${headline}

${statusLine}

${dashboardLine}

Open your dashboard: ${dashboardUrl}

${signInLine}

${SIGN_OFF_TEXT}

${commercialFooterText("general")}`;

  return { subject, html: emailLayout(bodyHtml), text };
}

// ─── Set up your account (guest enrollment, owner 2026-10-12) — no footer ─────
// The one email a guest enrollment sends to an address with no usable
// account yet: the players it enrolled, the fact of the enrollment, and the
// set-password link that opens the dashboard. An activation link email, so
// it carries no commercial footer, like buildLinkEmail.

export function buildAccountSetupEmail(params: {
  /** The players this enrollment is for, in the order they were enrolled. */
  playerNames: readonly string[];
  /** The group as its card names it, with its class days and dates (backlog #109). */
  group: EmailGroup;
  /** True once the payment is in (card); false while an e-transfer is on its way. */
  paid: boolean;
  /** The set-password link (an invite or magic link through /auth/callback). */
  link: string;
}): EmailBody {
  const { group: card, paid, link } = params;
  const names = params.playerNames.map((n) => n.trim()).filter(Boolean);
  const several = names.length > 1;
  // The group by its card's name; in the status line, with the card's class
  // days and dates.
  const group = groupPhrase(card);
  const groupHtml = groupPhrase(htmlGroupOf(card));

  const subject = oneLine(
    paid
      ? `Set up your account: ${names.length === 0 ? "you're" : `${listNames(names)} ${several ? "are" : "is"}`} enrolled in the ${card.name}`
      : `Set up your account: ${names.length === 0 ? "your spot" : `the spot for ${listNames(names)}`} in the ${card.name} is held`
  );

  const headline = "One step left: set your password.";
  // Built once for the text and once, with the names and the group escaped,
  // for the HTML.
  const statusLineFor = (players: readonly string[], g: string) => {
    const who =
      players.length === 0 ? "You are" : players.length > 1 ? `${listNames(players)} are` : `${players[0]} is`;
    return paid
      ? `${who} enrolled in ${g}, and the payment is in.`
      : `${who} down for ${g}. Once your e-transfer arrives and our coaches mark it received, the spot is confirmed and the confirmation email follows.`;
  };
  const statusLine = statusLineFor(names, group);
  const statusLineHtml = statusLineFor(names.map(escapeHtml), groupHtml);
  const whyLine =
    "We created a Tennis Bootcamp account for this email address. Set a password and your dashboard opens with this enrollment, its weekly slot and, once the group is set, every session date.";
  const expiryLine =
    "This link expires in 24 hours. Need a new one? Use “Forgot password?” on the sign-in page and we'll send another.";

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:16px;font-weight:600;color:#fff;">${headline}</p>
    <p style="margin:0 0 16px;font-size:14px;color:${INK_BODY};">${statusLineHtml}</p>
    <p style="margin:0;font-size:14px;color:${INK_BODY};">${whyLine}</p>
    ${limeButton(link, "Set your password →")}
    ${smallText(expiryLine)}
    ${signOff()}
  `;

  const text = `${headline}

${statusLine}

${whyLine}

Set your password: ${link}

${expiryLine}

${SIGN_OFF_TEXT}`;

  return { subject, html: emailLayout(bodyHtml), text };
}

/** "Maya", "Maya and Leo", "Maya, Leo and Sam". */
function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

// ─── E-transfer pending → Sina (admin) — no footer ────────────────────────────

export function buildEtransferPendingAdminEmail(params: {
  playerName: string;
  playerEmail: string;
  cohortLabel: string;
  cohortId: string;
  amountCents: number;
  memo: string;
}): EmailBody & { adminUrl: string } {
  const { playerName, playerEmail, cohortLabel, cohortId, amountCents, memo } = params;
  const subject = oneLine(`E-transfer pending: ${playerName || playerEmail} — ${cohortLabel}`);
  const adminUrl = `${BASE_URL}/admin/cohorts/${cohortId}`;
  const nameHtml = escapeHtml(playerName);
  const emailHtml = escapeHtml(playerEmail);

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:16px;font-weight:600;color:#fff;">${nameHtml || emailHtml} says their e-transfer is on its way.</p>
    <p style="margin:0 0 16px;font-size:14px;color:${INK_BODY};">
      Expect <strong style="color:#fff;">${moneyCAD(amountCents)}</strong> with the message “${escapeHtml(memo)}”. When it lands, mark the invite paid — the cohort confirms on its own once paid invites reach the minimum.
    </p>
    <p style="margin:0;font-size:14px;color:${INK_BODY};">Player: ${nameHtml || "—"} · ${emailHtml}</p>
    ${limeButton(adminUrl, "Open the cohort →")}
  `;

  const text = `${playerName || playerEmail} says their e-transfer is on its way.

Expect ${moneyCAD(amountCents)} with the message "${memo}". When it lands, mark the invite paid — the cohort confirms on its own once paid invites reach the minimum.

Player: ${playerName || "—"} · ${playerEmail}
Cohort: ${cohortLabel}

${adminUrl}`;

  return { subject, html: emailLayout(bodyHtml), text, adminUrl };
}

// ─── Payment settled to no invite → Sina (admin) — no footer ──────────────────
// Backlog #38: a paid card session whose player matched no invite row (by id,
// participant or — on a public cohort — email). The money is banked and the
// Sheet row is paid; only the invite needs the coach's hand.

export function buildPaymentUnmatchedAdminEmail(params: {
  sessionId: string;
  cohortLabel: string;
  cohortId: string;
  /** 1-based position of the player on the session, and how many it covered. */
  playerIndex: number;
  playerCount: number;
  /** The payer's address, so the coach knows whose invite to mark. */
  payerEmail: string;
}): EmailBody & { adminUrl: string } {
  const { sessionId, cohortLabel, cohortId, playerIndex, playerCount, payerEmail } = params;
  const subject = oneLine(`Paid, no invite matched: ${cohortLabel} — player ${playerIndex} of ${playerCount}`);
  const adminUrl = `${BASE_URL}/admin/cohorts/${cohortId}`;
  const who = payerEmail || "the payer";
  const whoHtml = escapeHtml(payerEmail) || "the payer";

  const bodyHtml = `
    <p style="margin:0 0 4px;font-size:16px;font-weight:600;color:#fff;">A payment landed that no invite claims.</p>
    <p style="margin:0 0 16px;font-size:14px;color:${INK_BODY};">
      ${whoHtml} paid for ${escapeHtml(cohortLabel)}; the enrollment row is marked paid, but player ${playerIndex} of ${playerCount} on that payment matched no invite in the cohort. Find their invite on the cohort page and mark it paid by hand, or send one — the cohort confirms on its own once paid invites reach the minimum.
    </p>
    <p style="margin:0;font-size:14px;color:${INK_BODY};">Stripe session: ${sessionId}</p>
    ${limeButton(adminUrl, "Open the cohort →")}
  `;

  const text = `A payment landed that no invite claims.

${who} paid for ${cohortLabel}; the enrollment row is marked paid, but player ${playerIndex} of ${playerCount} on that payment matched no invite in the cohort. Find their invite on the cohort page and mark it paid by hand, or send one — the cohort confirms on its own once paid invites reach the minimum.

Stripe session: ${sessionId}
Cohort: ${cohortLabel}

${adminUrl}`;

  return { subject, html: emailLayout(bodyHtml), text, adminUrl };
}
