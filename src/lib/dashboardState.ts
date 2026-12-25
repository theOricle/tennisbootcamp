// The dashboard's states (audit M25, M26, M30, M32): what the next-step card
// says, what each enrollment's chip reads, and the credit line. Pure — no
// React, no database — so the page and test-dashboard-state.ts read one
// rule. src/app/dashboard/page.tsx reads the rows; this decides the words.
//
// The next-step card is the one primary on the page and picks the most
// urgent thing on the account, in this order:
//   1. an open invite: a spot held for a player, with its hold deadline
//   2. an e-transfer waiting on the coach: amount, recipient and memo
//   3. a booked assessment: date, time and what to bring
//   4. the next session of a paid enrollment (pending and cancelled ones
//      never drive it)
//   5. a paid cohort whose dates aren't generated yet: the group by its
//      card's name and its card's dates (backlog #88)
//   6. nothing on file at all (no quiz answers, times or level, nothing
//      booked, held or enrolled): pick a group, the main action, with the
//      quiz as its side line (backlog #98)
//   7. otherwise: our coaches are placing the players, and the groups listed
//      below are the other path ("Groups with dates", or "Open at your
//      level", backlog #88); with none listed, nothing else to do.
// A held spot or a waiting e-transfer counts until its block's first class,
// the group cards' own rule (beforeFirstClass, backlog #88), never the start
// date the coach typed: a held spot to the minute, as the cards, so "Claim
// my spot" never leads to a sign-up page that has closed; a waiting
// e-transfer by the day.
// Every other dated item on the account (another held spot, an assessment,
// each group's next class) is listed under it in "Coming up"
// (src/lib/dashboardCalm.ts), which leaves out the one the step shows
// (`shown`), so nothing booked is hidden and no date is said twice.

import type { Cohort } from "@/types/cohort";
import { formatDollars, numberInWords } from "@/content/programs";
import { hasAnyAvailability } from "@/lib/availability";
import { beforeFirstClass, firstClassStart, torontoNow } from "@/lib/cohortVisibility";
import { JOIN_CTA_HREF, JOIN_CTA_LABEL } from "@/lib/mainAction";
import { dayNameForDate } from "@/lib/makeup";
import { etransferMemo } from "@/lib/paymentTransitions";
import { accountQuizStatus, type QuizEvidencePlayer } from "@/lib/quizStatus";
import { noteWithoutMarks } from "@/lib/stripeOutcome";
import { formatClassHours } from "@/lib/programCatalog";
import { blockFacts, blockScheduleParts, groupForBlock } from "@/lib/groupBlocks";
import { formatTierSpan, hasLevel } from "@/lib/tiers";
import { firstNameOf, namesList, possessive, type RosterPlayer } from "@/lib/householdView";

// ─── Row shapes (what page.tsx hands over) ────────────────────────────────────

export type DashEnrollment = {
  id: string;
  cohort_id: string;
  program: string | null;
  participant_name: string | null;
  status: string;
  created_at: string;
};

export type DashSession = {
  id: string;
  cohort_id: string;
  session_date: string;
  start_time: string;
  end_time: string;
  status: "scheduled" | "completed" | "cancelled";
  makeup_for: string | null;
};

export type DashInvite = {
  id: string;
  cohort_id: string;
  token: string;
  status: "invited" | "paid" | "declined" | "expired";
  expires_at: string;
  payment_method?: "card" | "etransfer" | null;
  participant_id?: string | null;
  /**
   * The player's name as the e-transfer intent wrote it (backlog #38), for an
   * invite that names no participant (a signed-out enroll). A card payment
   * and its refund write their own lines in front of it; the name is read
   * with those removed (noteWithoutMarks, src/lib/stripeOutcome.ts).
   */
  payment_note?: string | null;
  /** Price minus the player's unused $20, for an unpaid invite. */
  amountDueCents: number | null;
  /**
   * The assessment booking whose $20 `amountDueCents` takes off, if any. Two
   * invites under one email with no participant find the same booking; the
   * $20 comes off once (etransferTotalCents).
   */
  creditBookingId?: string | null;
};

export type DashBooking = {
  id: string;
  participantId: string | null;
  playerName: string;
  /** "YYYY-MM-DD" */
  date: string;
  /** "HH:MM" */
  start: string;
  locationLabel: string | null;
};

export type DashCredit = {
  bookingId: string;
  participantId: string | null;
  playerName: string;
  creditCents: number;
};

type ProgramRef = { id: string; title: string };

// ─── Formatting (fixed, so server and tests agree) ────────────────────────────

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "17:00" | "17:00:00" → "5pm"; "17:30" → "5:30pm". */
export function fmt12h(time: string): string {
  const [h, m] = time.slice(0, 5).split(":").map(Number);
  const suffix = h >= 12 ? "pm" : "am";
  const hour = h % 12 || 12;
  return m === 0 ? `${hour}${suffix}` : `${hour}:${String(m).padStart(2, "0")}${suffix}`;
}

/** "2026-10-18" → "Oct 18". */
export function fmtMonthDay(iso: string): string {
  const [, mo, d] = iso.split("-").map(Number);
  return `${MONTHS[mo - 1]} ${d}`;
}

/** "2026-10-18" → "Sat Oct 18". */
export function fmtDayDate(iso: string): string {
  return `${dayNameForDate(iso)} ${fmtMonthDay(iso)}`;
}

/**
 * An invite's hold deadline in Toronto time: "Fri, Oct 17, 6pm" ("6:30pm"
 * off the hour), the time as "Coming up" writes it. Holds are stored as UTC
 * instants; the player reads the clock they live on.
 */
export function fmtHoldDeadline(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const dayPeriod = get("dayPeriod").toLowerCase().replace(/\./g, "").replace(/\s/g, "");
  const minute = get("minute") === "00" ? "" : `:${get("minute")}`;
  return `${get("weekday").replace(/\.$/, "")}, ${get("month").replace(/\.$/, "")} ${get("day")}, ${get("hour")}${minute}${dayPeriod}`;
}

/**
 * "Saturdays 12–1pm" ("Saturdays 3–4pm, Wednesdays 6–7pm" for two days): a
 * block's class days and times as its group card writes them, in the order
 * they come in its first week (blockScheduleParts, src/lib/groupBlocks.ts).
 */
export function weeklySlots(cohort: Pick<Cohort, "startDate" | "weeks" | "sessions">): string {
  return blockScheduleParts(cohort).days;
}

function money(cents: number): string {
  return formatDollars(Math.round(cents) / 100);
}

function weeksPhrase(weeks: number): string {
  return `${numberInWords(weeks)} week${weeks === 1 ? "" : "s"}`;
}

// ─── Enrollment status (audit M25, M30) ───────────────────────────────────────

export type EnrollmentState =
  | "enrolled"
  | "etransfer-pending"
  | "payment-pending"
  | "refunded"
  | "disputed"
  | "cancelled"
  | "on-file";

/**
 * What an enrollment row is right now. A cancelled cohort wins over the
 * row's own status (audit M30): the sessions are off whatever was paid. A
 * test card payment (test_paid) reads enrolled, as a real one will (owner
 * 2026-12-24, backlog #136): the family's pages show the flow they will get.
 * It still holds no seat; the coach's admin says "Test payment"
 * (src/lib/adminLabels.ts).
 */
export function enrollmentState(
  enrollment: Pick<DashEnrollment, "status">,
  cohort: Pick<Cohort, "dbStatus" | "paymentMode"> | null | undefined
): EnrollmentState {
  if (cohort?.dbStatus === "cancelled") return "cancelled";
  if (enrollment.status === "paid" || enrollment.status === "test_paid") return "enrolled";
  // A card payment that went back (backlog #84): the spot is released.
  if (enrollment.status === "refunded") return "refunded";
  if (enrollment.status === "disputed") return "disputed";
  if (enrollment.status === "pending" || enrollment.status === "pending_etransfer") {
    return cohort?.paymentMode === "etransfer" ? "etransfer-pending" : "payment-pending";
  }
  return "on-file";
}

/** True when the enrollment's sessions are the player's own (it drives "Next session"). */
export function enrollmentIsActive(state: EnrollmentState): boolean {
  return state === "enrolled";
}

/** The chip on My programs and /profile: sentence case, never a raw status. */
export const ENROLLMENT_CHIP: Record<EnrollmentState, { label: string; tone: "lime" | "neutral" | "warn" | "muted" }> = {
  enrolled: { label: "Enrolled", tone: "lime" },
  "etransfer-pending": { label: "E-transfer pending", tone: "warn" },
  "payment-pending": { label: "Payment pending", tone: "warn" },
  refunded: { label: "Refunded", tone: "muted" },
  disputed: { label: "Payment disputed", tone: "warn" },
  cancelled: { label: "Cancelled", tone: "muted" },
  "on-file": { label: "On file", tone: "neutral" },
};

/** The line under a card whose state needs one; null for the ordinary ones. */
export function enrollmentNote(state: EnrollmentState): string | null {
  switch (state) {
    case "cancelled":
      // Owner decision D22 (what a cancellation tells players) is open, so
      // the card promises nothing beyond the fact and who follows up.
      return "This cohort was cancelled. Our coaches will contact you directly.";
    case "etransfer-pending":
      return "The spot is held while our coaches confirm the e-transfer arrived.";
    case "payment-pending":
      return "The card payment didn't complete. Email info@tennisbootcamp.ca if that looks wrong.";
    case "refunded":
      return "The payment was refunded, so this spot is no longer held.";
    case "disputed":
      return "The card payment is under dispute, so this spot is no longer held. Email info@tennisbootcamp.ca to sort it out.";
    default:
      return null;
  }
}

// ─── Who a row is about ───────────────────────────────────────────────────────

function norm(name: string | null | undefined): string {
  return (name ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/** The roster player an invite, booking or credit names, by id then by name. */
export function playerFor<T extends RosterPlayer>(
  roster: readonly T[],
  ref: { participantId?: string | null; name?: string | null }
): T | null {
  if (ref.participantId) {
    const byId = roster.find((p) => p.id === ref.participantId);
    if (byId) return byId;
  }
  const name = norm(ref.name);
  if (name) return roster.find((p) => norm(p.full_name) === name) ?? null;
  return null;
}

// ─── Next step ────────────────────────────────────────────────────────────────

export type NextStepKind =
  | "invite"
  | "etransfer"
  | "assessment"
  | "session"
  | "dates-coming"
  | "start"
  | "placing"
  | "placed";

/** The item the next step itself shows, so "Coming up" never repeats it. */
export type NextStepShown = { inviteId?: string; bookingId?: string; sessionId?: string };

export type NextStep = {
  kind: NextStepKind;
  /** The card's heading: a whole sentence, so it needs no label over it. */
  headline: string;
  detail: string;
  /**
   * What to type into a waiting e-transfer, as labelled values: the amount,
   * who it goes to and the message. Shown between the headline and the detail.
   */
  facts?: { label: string; value: string }[];
  /** The dated item this step shows; "Coming up" lists every other one. */
  shown: NextStepShown;
  /** The page's one lime button, only when there is something to do. */
  primary?: { href: string; label: string };
  secondary?: { href: string; label: string };
  /**
   * The quiz as the side line under the buttons, "Not sure which group? Take
   * the 2-minute quiz" (QuizSideLine): on the first step of an account with
   * nothing on file, whose primary is the main action (backlog #98).
   */
  quizSideLine?: boolean;
};

/** Who is on the account and how its rows are worded. */
export type AccountVoice = {
  /** The holder's own player record. */
  selfId: string | null;
  /** The people on the account who train (src/lib/householdView.ts). */
  roster: readonly RosterPlayer[];
  /** "you" when the holder is the only player; "named" otherwise. */
  voice: "you" | "named";
};

export type NextStepInput = AccountVoice & {
  enrollments: readonly DashEnrollment[];
  cohorts: readonly Cohort[];
  sessionsByCohort: Record<string, readonly DashSession[]>;
  programs: readonly ProgramRef[];
  invites: readonly DashInvite[];
  bookings: readonly DashBooking[];
  /** Interac recipient (src/lib/paymentTransitions.ts etransferRecipient). */
  recipientEmail: string;
  /** "YYYY-MM-DD" in Toronto. */
  today: string;
  /** The current instant (ISO); invite holds are compared against it. */
  now: string;
  /** The dashboard lists at least one open group below the next step (backlog #85). */
  groupsBelow?: boolean;
  /**
   * "Open at your level" lists at least one group below the next step
   * (backlog #88): the private groups a player's level admits, each with
   * "Enroll". The next step then names that path, as it names "Groups with
   * dates" with `groupsBelow`.
   */
  levelGroupsBelow?: boolean;
  /**
   * Nothing on file for the account (nothingOnFile): no quiz answers, no
   * times, no level, nothing booked, held or enrolled. The next step is then
   * to pick a group, never "our coaches are placing you" (backlog #98).
   */
  nothingOnFile?: boolean;
};

// Every level is confirmed on court in week one; the assessment is optional,
// for certainty before paying (joining flow, owner 2026-10-12).
const ASSESSMENT_LINE =
  "Our coaches confirm every level on court in week one. For certainty before you enroll, the 20-minute assessment is optional. It costs $20, and if you enroll in a program afterward that $20 comes off the price.";
const BRING_LINE = "Bring a racquet if you have one, water, and court shoes.";

function programTitle(programs: readonly ProgramRef[], cohort: Cohort | undefined, fallback: string): string {
  return programs.find((p) => p.id === cohort?.programId)?.title ?? fallback;
}

/** "Intermediate group" for a banded cohort, else the cohort's own label. */
function groupName(cohort: Cohort): string {
  const span = formatTierSpan(cohort.levelMin, cohort.levelMax);
  return span ? `${span} group` : cohort.label;
}

/**
 * True when a row's own name (an e-transfer note, a booking's player name)
 * is the holder's: the full name, or the first name alone, folded for case
 * and spaces.
 */
function namesHolder(input: AccountVoice, name: string | null): boolean {
  const holder = input.roster.find((p) => p.id === input.selfId)?.full_name;
  if (!norm(holder) || !norm(name)) return false;
  return norm(name) === norm(holder) || norm(firstNameOf(name)) === norm(firstNameOf(holder));
}

/**
 * The player a row is for: "your" / "Maya's", and the name used in buttons.
 * A row with no roster player is the holder's under "you" only when it names
 * nobody or names the holder; a row named for someone else (a signed-out
 * enroll's note, "Leo Chen") reads by that name.
 */
export function whose(
  input: AccountVoice,
  player: RosterPlayer | null,
  fallbackName: string | null
): { owner: string; Owner: string; name: string | null; isSelf: boolean } {
  const isSelf =
    (player !== null && player.id === input.selfId) ||
    (player === null &&
      input.voice === "you" &&
      (!norm(fallbackName) || namesHolder(input, fallbackName)));
  if (isSelf) return { owner: "your", Owner: "Your", name: null, isSelf: true };
  const name = firstNameOf(player?.full_name ?? fallbackName) || "your player";
  const p = name === "your player" ? "your player's" : possessive(name);
  return { owner: p, Owner: p.charAt(0).toUpperCase() + p.slice(1), name, isSelf: false };
}

/**
 * Which of two waiting rows for one player stands: a live hold over a lapsed
 * one, else the newer hold.
 */
function replacesHold(kept: DashInvite, next: DashInvite): boolean {
  if (kept.status !== next.status) return next.status === "invited";
  return next.expires_at > kept.expires_at;
}

/**
 * A block a held spot or a waiting e-transfer still counts in: not cancelled
 * or completed, and its first class still to come by the group cards' own
 * rule (beforeFirstClass, src/lib/cohortVisibility.ts; backlog #88). A block
 * typed to start on a Monday whose class is on Saturdays keeps its held spot
 * all week, as it keeps its card. `when` is a moment on the Toronto clock,
 * "YYYY-MM-DDTHH:MM" (read to the minute), or a bare date (read by the day).
 */
function cohortIsLive(cohort: Cohort | undefined, when: string): cohort is Cohort {
  return (
    !!cohort &&
    cohort.dbStatus !== "cancelled" &&
    cohort.dbStatus !== "completed" &&
    beforeFirstClass(cohort, when)
  );
}

/**
 * The moment a held spot is read at: the Toronto clock to the minute, as the
 * cards read it (torontoNow), so a spot leaves the next step the minute its
 * block's first class begins, when the sign-up page behind "Claim my spot"
 * stops taking it (backlog #88). The day alone when `now` is not a time.
 */
function holdMoment(input: Pick<NextStepInput, "now" | "today">): string {
  const at = new Date(input.now);
  return Number.isNaN(at.getTime()) ? input.today : torontoNow(at);
}

/**
 * Whose level "Open at …" lists groups for, in its heading's own words:
 * "your level" (the holder alone), "your players' levels" (a household),
 * "Leo's level" (one player, not the holder). The heading and the next step's
 * line read this one rule (backlog #88).
 */
export function openAtLevelWords(input: AccountVoice): string {
  if (input.voice === "you") return "your level";
  if (input.roster.length > 1) return "your players' levels";
  const first = input.roster[0];
  const name = first ? (first.id === input.selfId ? "you" : firstNameOf(first.full_name) || "your player") : "your player";
  return `${possessive(name)} level`;
}

/** An invite whose spot is still held: invited, its hold not lapsed. */
export function holdIsOpen(invite: Pick<DashInvite, "status" | "expires_at">, now: string): boolean {
  return invite.status === "invited" && invite.expires_at > now;
}

/**
 * An e-transfer sent and not yet confirmed: an invite invited or expired (a
 * lapsed hold), paid by e-transfer. Its spot is held while our coaches
 * confirm it arrived.
 */
function transferIsWaiting(invite: Pick<DashInvite, "status" | "payment_method">): boolean {
  return (invite.status === "invited" || invite.status === "expired") && invite.payment_method === "etransfer";
}

/**
 * The blocks the account holds a spot in (backlog #98): an invite still
 * invited with its hold not lapsed, or a waiting e-transfer, lapsed hold or
 * not. The dashboard leaves them out of "Groups with dates"
 * (accountOpenCards), so a held spot is never offered twice.
 */
export function heldCohortIds(
  invites: readonly Pick<DashInvite, "cohort_id" | "status" | "expires_at" | "payment_method">[],
  now: string
): string[] {
  return [...new Set(invites.filter((i) => holdIsOpen(i, now) || transferIsWaiting(i)).map((i) => i.cohort_id))];
}

/**
 * Nothing on file for the account (backlog #98): no player has quiz answers
 * (a self-estimate or an age band), times or a coach level, and nothing is
 * booked, held, enrolled or credited. Our coaches then have nothing to place
 * from, so the next step is to pick a group, with the quiz beside it.
 */
export function nothingOnFile(account: {
  players: readonly QuizEvidencePlayer[];
  enrollments: readonly unknown[];
  invites: readonly unknown[];
  bookings: readonly unknown[];
  credits: readonly unknown[];
}): boolean {
  if (accountQuizStatus(account.players).taken) return false;
  if (account.players.some((p) => hasAnyAvailability(p.availability))) return false;
  return (
    account.enrollments.length === 0 &&
    account.invites.length === 0 &&
    account.bookings.length === 0 &&
    account.credits.length === 0
  );
}

/**
 * Step 1's held spots, the soonest hold first: invited, not by e-transfer, in
 * a live cohort, read to the minute (holdMoment).
 */
export function openHolds(
  input: AccountVoice & Pick<NextStepInput, "enrollments" | "invites" | "now" | "today">,
  cohortById: ReadonlyMap<string, Cohort>
): DashInvite[] {
  const paidCohorts = new Set(
    input.enrollments
      .filter((e) => enrollmentIsActive(enrollmentState(e, cohortById.get(e.cohort_id))))
      .map((e) => e.cohort_id)
  );
  const moment = holdMoment(input);
  return input.invites
    .filter(
      (i) =>
        holdIsOpen(i, input.now) &&
        i.payment_method !== "etransfer" &&
        cohortIsLive(cohortById.get(i.cohort_id), moment) &&
        !(paidCohorts.has(i.cohort_id) && input.voice === "you")
    )
    .sort((a, b) => a.expires_at.localeCompare(b.expires_at));
}

/**
 * Step 2's waiting e-transfers: sent, not yet confirmed, in a live cohort (a
 * lapsed hold included), read by the day: the step sends nobody to the
 * sign-up page, and the transfer stays on it through its first class's day.
 */
function isWaitingTransfer(invite: DashInvite, cohort: Cohort | undefined, today: string): boolean {
  return transferIsWaiting(invite) && cohortIsLive(cohort, today);
}

/** Step 4's next class: the soonest upcoming session of an enrolled row (paid, or a test payment). */
function nextClass(
  input: NextStepInput,
  cohortById: ReadonlyMap<string, Cohort>
): { row: DashSession; enrollment: DashEnrollment } | null {
  let soonest: { row: DashSession; enrollment: DashEnrollment } | null = null;
  for (const enrollment of input.enrollments) {
    const cohort = cohortById.get(enrollment.cohort_id);
    if (!enrollmentIsActive(enrollmentState(enrollment, cohort))) continue;
    for (const row of input.sessionsByCohort[enrollment.cohort_id] ?? []) {
      if (row.status === "cancelled" || row.session_date < input.today) continue;
      if (
        !soonest ||
        row.session_date < soonest.row.session_date ||
        (row.session_date === soonest.row.session_date && row.start_time < soonest.row.start_time)
      ) {
        soonest = { row, enrollment };
      }
    }
  }
  return soonest;
}

/** "2026-11-27T18:00": an instant on the Toronto clock, to sort beside a booking's or a class's local time. */
export function torontoStamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

/**
 * The $20s a waiting transfer's amount already took (backlog #98), said once,
 * the way the invite step says its own: "Leo's $20 assessment came off the
 * price." Each booking once, as etransferTotalCents counts them; "" when the
 * amount took none.
 */
function transferCreditSentence(
  people: readonly { invite: DashInvite; who: ReturnType<typeof whose> }[],
  priceCents: number
): string {
  const used = new Set<string>();
  const owners: { Owner: string; label: string }[] = [];
  for (const { invite, who } of people) {
    const booking = invite.creditBookingId ?? null;
    if (!booking || used.has(booking)) continue;
    if (invite.amountDueCents === null || invite.amountDueCents >= priceCents) continue;
    used.add(booking);
    owners.push({ Owner: who.Owner, label: who.isSelf ? "yours" : possessive(who.name ?? "your player") });
  }
  if (owners.length === 0) return "";
  if (owners.length === 1) return `${owners[0].Owner} $20 assessment came off the price.`;
  const labels = owners.map((o) => o.label);
  if (new Set(labels).size < labels.length) {
    const word = numberInWords(owners.length);
    return `${word.charAt(0).toUpperCase()}${word.slice(1)} $20 assessments came off the price.`;
  }
  return `The $20 assessments (${namesList(labels)}) each came off the price.`;
}

export function nextStepFor(input: NextStepInput): NextStep {
  const cohortById = new Map(input.cohorts.map((c) => [c.id, c]));
  const { step, shown } = mostUrgent(input, cohortById);
  return { ...step, shown };
}

function mostUrgent(
  input: NextStepInput,
  cohortById: ReadonlyMap<string, Cohort>
): { step: Omit<NextStep, "shown">; shown: NextStepShown } {
  const { roster, enrollments, sessionsByCohort, programs, today } = input;

  // 1. An open invite: a held spot, not yet paid for or sent by e-transfer.
  const open = openHolds(input, cohortById);
  if (open.length > 0) {
    const invite = open[0];
    const cohort = cohortById.get(invite.cohort_id) as Cohort;
    const who = whose(input, playerFor(roster, { participantId: invite.participant_id }), null);
    const price = money(cohort.priceCents);
    const due =
      invite.amountDueCents !== null && invite.amountDueCents < cohort.priceCents
        ? ` ${who.isSelf ? "Your" : who.Owner} $20 assessment comes off the price, so ${money(invite.amountDueCents)} is due.`
        : "";
    // The group by the name on its card ("Novice Adult Bootcamp"), with the
    // card's class days and its first class (backlog #88: never the start
    // date the coach typed, which may be days before it); a block of a
    // program with no group cards keeps its program and level.
    const name = groupForBlock(cohort)?.name ?? `${programTitle(programs, cohort, cohort.programId)}, ${groupName(cohort)}`;
    return {
      shown: { inviteId: invite.id },
      step: {
        kind: "invite",
        headline: `${who.Owner} spot is held until ${fmtHoldDeadline(invite.expires_at)}.`,
        detail:
          `${name}. ${weeklySlots(cohort)}, starting ${fmtMonthDay(firstClassStart(cohort).date)}. ` +
          `${price} for the ${weeksPhrase(cohort.weeks)}.${due}`,
        primary: {
          href: `/enroll/${encodeURIComponent(cohort.id)}?invite=${encodeURIComponent(invite.token)}`,
          label: who.isSelf ? "Claim my spot" : `Claim ${who.name}'s spot`,
        },
      },
    };
  }

  // 2. An e-transfer sent and waiting on Sina's confirmation. One transfer
  // can cover a household (the enroll wizard sends one for every player in a
  // cohort), so the card adds up every waiting invite in that cohort and
  // repeats the wizard's memo, everyone's name joined with " + ".
  const waiting = input.invites
    .filter((i) => isWaitingTransfer(i, cohortById.get(i.cohort_id), today))
    .sort((a, b) =>
      (cohortById.get(a.cohort_id)?.startDate ?? "").localeCompare(cohortById.get(b.cohort_id)?.startDate ?? "")
    );
  if (waiting.length > 0) {
    const cohort = cohortById.get(waiting[0].cohort_id) as Cohort;
    // One row per player: a lapsed hold beside a newer row for the same
    // player (the coach re-invited, or the player sent it again) is one
    // spot and one amount, not two.
    const byPlayer = new Map<
      string,
      { invite: DashInvite; who: ReturnType<typeof whose>; fullName: string }
    >();
    for (const i of waiting) {
      if (i.cohort_id !== cohort.id) continue;
      // The name in the note, never a payment mark: a card payment and its
      // refund write their own lines in front of it (noteWithoutMarks).
      const note = noteWithoutMarks(i.payment_note);
      const player = playerFor(roster, { participantId: i.participant_id, name: note });
      const who = whose(input, player, note);
      // "self" only for a row tied to the holder by player or note. Two rows
      // that name nobody (one email invited twice before the account
      // existed) can't be told apart, so each keeps its own spot and amount.
      const key = who.isSelf && (player || note)
        ? "self"
        : player
          ? `p:${player.id}`
          : i.participant_id
            ? `p:${i.participant_id}`
            : note
              ? `n:${norm(note)}`
              : `r:${i.id}`;
      const kept = byPlayer.get(key);
      if (kept && !replacesHold(kept.invite, i)) continue;
      byPlayer.set(key, { invite: i, who, fullName: player?.full_name?.trim() || note || kept?.fullName || "" });
    }
    const people = [...byPlayer.values()];
    const group = people.map((p) => p.invite);
    const amount = etransferTotalCents(group, cohort.priceCents);
    const memo = etransferMemo(
      people.map((p) => p.fullName).filter(Boolean).join(" + "),
      cohort.label
    );
    const program = programTitle(programs, cohort, cohort.programId);
    const [one] = people;
    const several = people.length > 1;
    const labels = people.map((p) => (p.who.isSelf ? "you" : p.who.name ?? "your player"));
    // Rows that read the same ("you and you": two rows naming nobody) are
    // counted instead of named.
    const counted = new Set(labels).size < labels.length;
    const names = namesList(labels);
    // A $20 the amount already took is said here, once (backlog #98); the
    // credit line under the card leaves it out (creditLine's transfers).
    const credited = transferCreditSentence(people, cohort.priceCents);
    return {
      shown: {},
      step: {
        kind: "etransfer",
        headline:
          !several && one.who.isSelf
            ? "Our coaches are confirming your e-transfer."
            : counted
              ? `Our coaches are confirming the e-transfer for ${people.length} spots.`
              : `Our coaches are confirming the e-transfer for ${names}.`,
        // What to type, as three labelled values a phone can copy; the
        // message keeps the coach's block label, which payments are matched by.
        facts: [
          { label: "Amount", value: money(amount) },
          { label: "Send to", value: input.recipientEmail },
          { label: "Message", value: memo },
        ],
        detail:
          (credited ? `${credited} ` : "") +
          (counted
            ? `The ${people.length} spots in ${program} are held while our coaches confirm it arrived.`
            : several
              ? `The spots for ${names} in ${program} are held while our coaches confirm it arrived.`
              : `${one.who.Owner} spot in ${program} is held while our coaches confirm it arrived.`),
      },
    };
  }

  // 3. A booked assessment.
  const booking = input.bookings.find((b) => b.date >= today);
  if (booking) {
    const who = whose(input, playerFor(roster, { participantId: booking.participantId, name: booking.playerName }), booking.playerName);
    return {
      shown: { bookingId: booking.id },
      step: {
        kind: "assessment",
        headline: `${who.Owner} assessment is ${fmtDayDate(booking.date)} at ${fmt12h(booking.start)}.`,
        detail: `20 minutes on court with one of our coaches${booking.locationLabel ? `, ${booking.locationLabel}` : ""}. ${BRING_LINE}`,
        secondary: { href: "#availability", label: "Update my availability" },
      },
    };
  }

  // 4. The next session of a paid enrollment.
  const soonest = nextClass(input, cohortById);
  if (soonest) {
    const { row, enrollment } = soonest;
    const cohort = cohortById.get(enrollment.cohort_id);
    // Everyone on the account with a paid spot in that block, by first name.
    const inClass = enrollments
      .filter((e) => e.cohort_id === enrollment.cohort_id && enrollmentIsActive(enrollmentState(e, cohort)))
      .map((e) => firstNameOf(e.participant_name))
      .filter(Boolean);
    const what = row.makeup_for ? "make-up class" : "next class";
    return {
      shown: { sessionId: row.id },
      step: {
        kind: "session",
        headline: `${input.voice === "you" ? "Your" : "The"} ${what} is ${fmtDayDate(row.session_date)} at ${fmt12h(row.start_time)}.`,
        // The group's name as a family reads it on /programs, never the
        // coach's block label; then the class hours and who is in it.
        detail: [
          (cohort && groupForBlock(cohort)?.name) ||
            programTitle(programs, cohort, enrollment.program ?? enrollment.cohort_id),
          formatClassHours(row.start_time.slice(0, 5), row.end_time.slice(0, 5)),
          input.voice === "named" ? namesList([...new Set(inClass)]) : null,
        ]
          .filter(Boolean)
          .join(" · "),
      },
    };
  }

  // 5. Paid into a block whose classes aren't dated yet (the dated rows are
  // made when our coaches confirm the group). Backlog #88: the group by its
  // card's name and the card's own dates and class days, then what is still
  // to come, so the step agrees with "Your group" under it.
  const placed = enrollments
    .filter((e) => enrollmentIsActive(enrollmentState(e, cohortById.get(e.cohort_id))))
    .map((e) => cohortById.get(e.cohort_id))
    .find((c) => c && c.sessions.length > 0 && !(sessionsByCohort[c.id] ?? []).length);
  if (placed) {
    const facts = blockFacts(placed);
    const group = groupForBlock(placed);
    return {
      shown: {},
      step: {
        kind: "dates-coming",
        headline: group
          ? `The ${group.name} runs ${facts.dates}.`
          : `${programTitle(programs, placed, placed.programId)} runs ${facts.dates}.`,
        detail: `${facts.days}. Each class date shows here once our coaches confirm the group.`,
      },
    };
  }

  const solo = input.voice === "you" || roster.length === 0;
  const everyone = roster.map((p) => (p.id === input.selfId ? "you" : firstNameOf(p.full_name) || "your player"));
  const many = roster.length > 1;

  // 6. Nothing on file at all (backlog #98): no quiz answers, no times, no
  // level, nothing booked, held or enrolled. Our coaches have nothing to
  // place from, so the next step is the site's own first one: pick a group.
  // Its one primary is the main action, "Join a bootcamp" to the groups; the
  // quiz is its side line, never a lime button (design-system.md); the
  // optional assessment stays the outline, with its $20 spelled out. Never
  // "nothing else you need to do".
  if (input.nothingOnFile) {
    return {
      shown: {},
      step: {
        kind: "start",
        headline: solo
          ? "Pick the group for your age and level."
          : many
            ? "Pick a group for each player's age and level."
            : `Pick the group for ${possessive(everyone[0] ?? "your player")} age and level.`,
        detail:
          "Our coaches confirm every level on court in week one. The optional 20-minute assessment costs $20, and that $20 comes off the price if you enroll in a program afterward.",
        primary: { href: JOIN_CTA_HREF, label: JOIN_CTA_LABEL },
        secondary: { href: "/assessment/book", label: "Book Your Assessment" },
        quizSideLine: true,
      },
    };
  }

  // 7. Something on file and nothing booked: the coaches place the players.
  // A group listed below is the other path, named as its section is: "Groups
  // with dates" first, else "Open at your level" (backlog #88); with none,
  // nothing else to do.
  const lead = input.groupsBelow
    ? "Or pick a group with dates below."
    : input.levelGroupsBelow
      ? `Or pick a group open at ${openAtLevelWords(input)} below.`
      : "There is nothing else you need to do.";
  const unplaced = roster.filter((p) => !hasLevel(p.level));
  if (solo) {
    return {
      shown: {},
      step:
        unplaced.length > 0 || roster.length === 0
          ? {
              kind: "placing",
              headline: "Our coaches are placing you in a group and time.",
              detail: `${lead} ${ASSESSMENT_LINE}`,
              primary: { href: "#availability", label: "Update my availability" },
              secondary: { href: "/assessment/book", label: "Book Your Assessment" },
            }
          : {
              kind: "placed",
              headline: "Your level is set. Our coaches are placing you in a group.",
              detail: `${lead} Your group, dates and price land here once they are set.`,
              primary: { href: "#availability", label: "Update my availability" },
              secondary: { href: "/programs", label: "Browse Programs" },
            },
    };
  }
  return {
    shown: {},
    step: {
      kind: unplaced.length > 0 ? "placing" : "placed",
      headline: `Our coaches are placing ${namesList(everyone)} in ${many ? "groups and times" : "a group and time"}.`,
      detail:
        unplaced.length > 0
          ? `${lead} ${ASSESSMENT_LINE}`
          : `${lead} Groups, dates and prices land here once they are set.`,
      primary: { href: "#availability", label: many ? "Update availability" : `Update ${possessive(everyone[0] ?? "their")} availability` },
      secondary:
        unplaced.length > 0
          ? { href: "/assessment/book", label: "Book Your Assessment" }
          : { href: "/programs", label: "Browse Programs" },
    },
  };
}

/**
 * What one e-transfer for these invites comes to: each player's amount due
 * (the cohort price when it couldn't be read), with a $20 that two invites
 * found on the same assessment booking taken off once, as the enroll wizard
 * and recordEtransferIntent take it.
 */
export function etransferTotalCents(
  invites: readonly Pick<DashInvite, "amountDueCents" | "creditBookingId">[],
  priceCents: number
): number {
  const used = new Set<string>();
  let total = 0;
  for (const invite of invites) {
    const booking = invite.creditBookingId ?? null;
    if (booking && used.has(booking)) {
      total += priceCents;
      continue;
    }
    if (booking) used.add(booking);
    total += invite.amountDueCents ?? priceCents;
  }
  return total;
}

// ─── Credit line (audit M25) ──────────────────────────────────────────────────

/**
 * The $20 still waiting to come off a price, said with its condition (voice
 * rule 2): "Your $20 assessment comes off the price when you enroll in a
 * program." Null with no unused credit.
 *
 * With `transfers` (the account's invites, the cohorts, today), a $20 that a
 * waiting e-transfer's amount already took is left out (backlog #98: matched
 * on the transfer's creditBookingId). The e-transfer step says that one, so
 * it is never promised a second time; a $20 no transfer used keeps its line.
 */
export function creditLine(
  credits: readonly DashCredit[],
  roster: readonly RosterPlayer[],
  selfId: string | null,
  transfers?: { invites: readonly DashInvite[]; cohorts: readonly Cohort[]; today: string }
): string | null {
  const used = new Set<string>();
  if (transfers) {
    const cohortById = new Map(transfers.cohorts.map((c) => [c.id, c]));
    for (const i of transfers.invites) {
      if (i.creditBookingId && isWaitingTransfer(i, cohortById.get(i.cohort_id), transfers.today)) {
        used.add(i.creditBookingId);
      }
    }
  }
  const left = credits.filter((c) => !used.has(c.bookingId));
  if (left.length === 0) return null;
  const owners = left.map((c) => {
    // Linked to the account but to no player: it comes off the account's
    // next enrollment, whoever it is for (src/lib/creditRules.ts).
    if (!c.participantId) return "you";
    const player = playerFor(roster, { participantId: c.participantId, name: c.playerName });
    if (player && player.id === selfId) return "you";
    return firstNameOf(player?.full_name ?? c.playerName) || "your player";
  });
  const unique = [...new Set(owners)];
  if (unique.length === 1 && unique[0] === "you") {
    return "Your $20 assessment comes off the price when you enroll in a program.";
  }
  if (unique.length === 1) {
    return `${possessive(unique[0])} $20 assessment comes off the price when ${unique[0]} enrolls in a program.`;
  }
  const label = namesList(unique.map((o) => (o === "you" ? "yours" : possessive(o))));
  return `The $20 assessments (${label}) each come off the price when that player enrolls in a program.`;
}

// ─── Header (audit M32) ───────────────────────────────────────────────────────

/**
 * "Welcome back, Dana" once the account has history (an enrollment, a booking,
 * an invite or a level); a first visit reads "Welcome, Dana".
 */
export function welcomeHeading(firstName: string, returning: boolean): string {
  const base = returning ? "Welcome back" : "Welcome";
  return firstName ? `${base}, ${firstName}` : base;
}
