// What the admin routes accept (backlog #83). The admin pages build every
// request these routes get, so a coach never meets these lines; they are for
// a request sent past the pages. Each check answers null when the field is
// fine, or one plain line the route sends back with a 400, before anything
// is read from the database or written to it.
//
// Pure, with no I/O, so src/scripts/test-hardening-headers.ts pins each rule.

import { GROUP_MAX_PLAYERS, listedPrograms } from "@/content/programs";
import { CARD_MINIMUM_CENTS } from "@/lib/enrollGate";
import { isValidEmail } from "@/lib/formValidation";

/** The longest and largest values the admin routes take. */
export const ADMIN_LIMITS = {
  /** A cohort's label and its location note. */
  label: 120,
  /** A payment note (the page's own maxLength), a block's note. */
  note: 500,
  /** A coach's level note or assessment note. */
  coachNote: 2000,
  /** An id, whatever its kind: a uuid or a cohort's text id. */
  id: 200,
  weeks: 52,
  /** $10,000, in cents. */
  priceCents: 1_000_000,
  /** Thirty days. */
  holdHours: 720,
  makeupWeeks: 12,
  /** Weekly class slots on one cohort. */
  slots: 14,
  /** Players or emails on one invite request. */
  invites: 50,
  email: 254,
  /** The shortest and longest assessment slot, in minutes. */
  slotMinutesMin: 5,
  slotMinutesMax: 240,
} as const;

const DAYS = new Set(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
const PROGRAM_IDS: ReadonlySet<string> = new Set(listedPrograms.map((p) => p.id));

/** What a request that is no JSON object, or names no known action, is told. */
export const ADMIN_UNREADABLE = "That request couldn't be read. Refresh the page and try again.";

export const CAPACITY_OVER_LINE = `A group takes up to ${GROUP_MAX_PLAYERS} players. Set the minimum and the capacity to ${GROUP_MAX_PLAYERS} or fewer.`;
export const CAPACITY_ORDER_LINE = "Capacity max must be at least the minimum.";
export const CARD_PRICE_LINE = `A group paid by card needs a price of at least $${(CARD_MINIMUM_CENTS / 100).toFixed(2)}. Raise the price, or set the group to e-transfer.`;
export const PAYMENT_MODE_LINE = "Payment mode is card or etransfer.";

type Rec = Record<string, unknown>;

export function isPlainObject(v: unknown): v is Rec {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const blank = (v: unknown) => v === undefined || v === null || v === "";

/** A whole number sent as a number, or as digits in text (the forms send both). */
function wholeNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isInteger(v) ? v : null;
  if (typeof v === "string" && /^\d{1,9}$/.test(v.trim())) return Number(v.trim());
  return null;
}

/** A level: a number from 1.0 to 7.0 in half steps, as a number or as text. */
function level(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d(\.\d)?$/.test(v.trim()) ? Number(v.trim()) : NaN;
  return Number.isFinite(n) && n >= 1 && n <= 7 && Number.isInteger(n * 2) ? n : null;
}

/** "YYYY-MM-DD" that is a day on the calendar. */
export function isCalendarDate(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v.trim())) return false;
  const d = new Date(`${v.trim()}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v.trim();
}

/** "HH:MM" on the 24-hour clock ("HH:MM:SS" too, as Postgres sends a time back). */
export function isClockTime(v: unknown): v is string {
  return typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(v.trim());
}

/** An id as the pages send one: text, not empty, no spaces, of a sane length. Null when it is not. */
export function adminId(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const id = v.trim();
  return id.length > 0 && id.length <= ADMIN_LIMITS.id && /^[A-Za-z0-9_.:-]+$/.test(id) ? id : null;
}

/** Text no longer than `max`, or nothing at all. */
function optionalText(v: unknown, max: number): boolean {
  return blank(v) || (typeof v === "string" && v.trim().length <= max);
}

/**
 * An edit to an assessment block that sends its start alone, or its end
 * alone, weighed against the stored other end: the end comes after the
 * start. Null when both or neither are sent (assessmentBlockRefusal has
 * the pair), or when the times are in order.
 */
export function blockTimesRefusal(
  body: Rec,
  stored: { start_time: string; end_time: string }
): string | null {
  const sent = (key: string) => body[key] !== undefined && body[key] !== null;
  if (sent("startTime") === sent("endTime")) return null;
  const hhmm = (v: unknown) => String(v).trim().slice(0, 5);
  const start = hhmm(sent("startTime") ? body.startTime : stored.start_time);
  const end = hhmm(sent("endTime") ? body.endTime : stored.end_time);
  return end > start ? null : "End time must be after start time.";
}

// ─── Cohorts ─────────────────────────────────────────────────────────────────

/** The stored values an edit is weighed against. */
export type StoredCohortFields = {
  capacityMin: number;
  capacityMax: number;
  priceCents: number;
  paymentMode?: "card" | "etransfer" | null;
  levelMin?: number | null;
  levelMax?: number | null;
};

/**
 * One cohort field at a time: its type, its length, its allowed values and
 * its range. `body` holds only the fields to check; a field that is absent
 * is not checked here (the create route asks for its required ones itself).
 */
function cohortFieldRefusal(body: Rec): string | null {
  if (body.programId !== undefined && !(typeof body.programId === "string" && PROGRAM_IDS.has(body.programId.trim()))) {
    return "Pick a program.";
  }
  if (body.label !== undefined) {
    if (typeof body.label !== "string" || !body.label.trim()) return "Give the cohort a label.";
    if (body.label.trim().length > ADMIN_LIMITS.label) return `Keep the label to ${ADMIN_LIMITS.label} characters or fewer.`;
  }
  if (body.locationLabel !== undefined && !optionalText(body.locationLabel, ADMIN_LIMITS.label)) {
    return `Keep the location note to ${ADMIN_LIMITS.label} characters or fewer.`;
  }
  if (body.startDate !== undefined && !isCalendarDate(body.startDate)) return "Pick a start date.";
  if (body.weeks !== undefined) {
    const weeks = wholeNumber(body.weeks);
    if (weeks === null || weeks < 1) return "Weeks must be at least 1.";
    if (weeks > ADMIN_LIMITS.weeks) return `Weeks must be ${ADMIN_LIMITS.weeks} or fewer.`;
  }
  if (body.priceCents !== undefined) {
    const price = wholeNumber(body.priceCents);
    if (price === null || price < 0) return "Enter a price.";
    if (price > ADMIN_LIMITS.priceCents) return `Enter a price of $${(ADMIN_LIMITS.priceCents / 100).toLocaleString("en-CA")} or less.`;
  }
  if (body.capacityMin !== undefined) {
    const min = wholeNumber(body.capacityMin);
    if (min === null || min < 1) return "Minimum-to-run must be at least 1.";
    if (min > GROUP_MAX_PLAYERS) return CAPACITY_OVER_LINE;
  }
  if (body.capacityMax !== undefined) {
    const max = wholeNumber(body.capacityMax);
    if (max === null || max < 1) return CAPACITY_ORDER_LINE;
    if (max > GROUP_MAX_PLAYERS) return CAPACITY_OVER_LINE;
  }
  if (body.sessions !== undefined) {
    const slots = body.sessions;
    if (!Array.isArray(slots) || slots.length === 0) return "Add at least one weekly session slot.";
    if (slots.length > ADMIN_LIMITS.slots) return `Keep the weekly session slots to ${ADMIN_LIMITS.slots} or fewer.`;
    const good = slots.every(
      (s) =>
        isPlainObject(s) &&
        typeof s.day === "string" &&
        DAYS.has(s.day.trim()) &&
        isClockTime(s.start) &&
        isClockTime(s.end) &&
        s.end.trim() > s.start.trim()
    );
    if (!good) return "Check the weekly session slots. Each needs a day, a start time and a later end time.";
  }
  if (!blank(body.levelMin) && level(body.levelMin) === null) return "Level min must be between 1.0 and 7.0.";
  if (!blank(body.levelMax) && level(body.levelMax) === null) return "Level max must be between 1.0 and 7.0.";
  if (body.visibility !== undefined && body.visibility !== "public" && body.visibility !== "private") {
    return "Visibility is public or private.";
  }
  if (body.inviteHoldHours !== undefined) {
    const hours = wholeNumber(body.inviteHoldHours);
    if (hours === null || hours < 1 || hours > ADMIN_LIMITS.holdHours) {
      return `Hold hours must be between 1 and ${ADMIN_LIMITS.holdHours}.`;
    }
  }
  if (body.makeupMaxWeeks !== undefined) {
    const weeks = wholeNumber(body.makeupMaxWeeks);
    if (weeks === null || weeks < 0 || weeks > ADMIN_LIMITS.makeupWeeks) {
      return `Make-up weeks must be between 0 and ${ADMIN_LIMITS.makeupWeeks}.`;
    }
  }
  if (body.paymentMode !== undefined && body.paymentMode !== "card" && body.paymentMode !== "etransfer") {
    return PAYMENT_MODE_LINE;
  }
  return null;
}

/**
 * The rules that read two fields together: a minimum never above the
 * capacity, a level band the right way round, and a block paid by card never
 * priced under the card minimum (Stripe opens no payment for less, so the
 * block would show as enrollable and be refused at checkout). $0 is "price
 * not set": such a block is never offered for payment, so it stays allowed.
 */
function cohortPairRefusal(f: {
  capacityMin: number;
  capacityMax: number;
  priceCents: number;
  paymentMode: "card" | "etransfer";
  levelMin: number | null;
  levelMax: number | null;
}): string | null {
  if (f.capacityMin > f.capacityMax) return CAPACITY_ORDER_LINE;
  if (f.levelMin !== null && f.levelMax !== null && f.levelMin > f.levelMax) return "Level min can't be above level max.";
  if (f.paymentMode === "card" && f.priceCents > 0 && f.priceCents < CARD_MINIMUM_CENTS) return CARD_PRICE_LINE;
  return null;
}

const CREATE_FIELDS = [
  "programId",
  "label",
  "locationLabel",
  "startDate",
  "weeks",
  "priceCents",
  "capacityMin",
  "capacityMax",
  "sessions",
  "levelMin",
  "levelMax",
  "visibility",
  "inviteHoldHours",
  "makeupMaxWeeks",
  "paymentMode",
] as const;

/**
 * A new cohort: every field checked, then the pairs. The fields a cohort
 * cannot be made without are asked for here; the optional ones (the
 * location note, the levels, visibility, the hold, the make-up weeks and
 * the payment mode) are checked only when they are sent.
 */
export function cohortCreateRefusal(body: unknown): string | null {
  if (!isPlainObject(body)) return ADMIN_UNREADABLE;
  const sent: Rec = {};
  for (const key of CREATE_FIELDS) sent[key] = body[key];
  for (const key of ["locationLabel", "visibility", "inviteHoldHours", "makeupMaxWeeks", "paymentMode"] as const) {
    if (blank(sent[key])) delete sent[key];
  }
  // Asked for in the order the form shows them.
  for (const key of ["programId", "label", "startDate", "weeks", "priceCents", "capacityMin", "capacityMax", "sessions"] as const) {
    if (sent[key] === undefined) sent[key] = null;
  }
  const field = cohortFieldRefusal(sent);
  if (field) return field;
  return cohortPairRefusal({
    capacityMin: wholeNumber(body.capacityMin) ?? 0,
    capacityMax: wholeNumber(body.capacityMax) ?? 0,
    priceCents: wholeNumber(body.priceCents) ?? 0,
    // No mode sent is card, as the route has always read it.
    paymentMode: body.paymentMode === "etransfer" ? "etransfer" : "card",
    levelMin: blank(body.levelMin) ? null : level(body.levelMin),
    levelMax: blank(body.levelMax) ? null : level(body.levelMax),
  });
}

/** The fields the update action reads. */
export const COHORT_UPDATE_FIELDS = [
  "label",
  "locationLabel",
  "startDate",
  "weeks",
  "priceCents",
  "capacityMin",
  "capacityMax",
  "visibility",
  "inviteHoldHours",
  "makeupMaxWeeks",
  "sessions",
  "levelMin",
  "levelMax",
  "paymentMode",
] as const;

/**
 * The values an accepted edit writes: the ones cohortUpdateRefusal weighed,
 * trimmed and turned to numbers the same way, never the raw ones. Call it
 * only on a body cohortUpdateRefusal has passed. A field that is not sent
 * (or is null where null means "not sent") is left out.
 */
export function cohortUpdatePatch(body: Rec): Rec {
  const patch: Rec = {};
  const sent = (key: string) => body[key] !== undefined && body[key] !== null;
  if (sent("label")) patch.label = String(body.label).trim();
  if (body.locationLabel !== undefined) {
    patch.locationLabel = typeof body.locationLabel === "string" ? body.locationLabel.trim() || null : null;
  }
  if (sent("startDate")) patch.startDate = String(body.startDate).trim();
  for (const key of ["weeks", "priceCents", "capacityMin", "capacityMax", "inviteHoldHours", "makeupMaxWeeks"] as const) {
    if (sent(key)) patch[key] = wholeNumber(body[key]);
  }
  if (sent("visibility")) patch.visibility = body.visibility;
  if (sent("sessions")) {
    patch.sessions = (body.sessions as Rec[]).map((s) => ({
      day: String(s.day).trim(),
      start: String(s.start).trim(),
      end: String(s.end).trim(),
    }));
  }
  if (body.levelMin !== undefined) patch.levelMin = blank(body.levelMin) ? null : level(body.levelMin);
  if (body.levelMax !== undefined) patch.levelMax = blank(body.levelMax) ? null : level(body.levelMax);
  if (sent("paymentMode")) patch.paymentMode = body.paymentMode;
  return patch;
}

/**
 * An edit to a cohort: each field that is sent is checked as on create, and
 * a pair is weighed against the stored cohort only when the edit sends one
 * of its two fields, so a cohort saved before these rules can still have
 * its other fields edited.
 */
export function cohortUpdateRefusal(body: unknown, stored: StoredCohortFields): string | null {
  if (!isPlainObject(body)) return ADMIN_UNREADABLE;
  const sent: Rec = {};
  for (const key of COHORT_UPDATE_FIELDS) if (body[key] !== undefined) sent[key] = body[key];
  // A field the update writes only when it has a value: null is "not sent".
  for (const key of ["label", "startDate", "weeks", "priceCents", "capacityMin", "capacityMax", "visibility", "inviteHoldHours", "makeupMaxWeeks", "sessions", "paymentMode"] as const) {
    if (sent[key] === null) delete sent[key];
  }
  const field = cohortFieldRefusal(sent);
  if (field) return field;

  const has = (key: string) => sent[key] !== undefined;
  const storedMode = stored.paymentMode === "etransfer" ? "etransfer" : "card";
  return cohortPairRefusal({
    capacityMin: has("capacityMin") ? wholeNumber(sent.capacityMin)! : has("capacityMax") ? stored.capacityMin : 0,
    capacityMax: has("capacityMax") ? wholeNumber(sent.capacityMax)! : has("capacityMin") ? stored.capacityMax : 0,
    priceCents: has("priceCents") ? wholeNumber(sent.priceCents)! : has("paymentMode") ? stored.priceCents : 0,
    paymentMode: has("paymentMode") ? (sent.paymentMode as "card" | "etransfer") : has("priceCents") ? storedMode : "etransfer",
    levelMin: has("levelMin") ? (blank(sent.levelMin) ? null : level(sent.levelMin)) : has("levelMax") ? stored.levelMin ?? null : null,
    levelMax: has("levelMax") ? (blank(sent.levelMax) ? null : level(sent.levelMax)) : has("levelMin") ? stored.levelMax ?? null : null,
  });
}

// ─── The cohort page's actions ───────────────────────────────────────────────

const SESSION_REASONS = new Set(["weather", "court", "coach", "other"]);

/**
 * The fields of one action on a cohort (invite, cancel_session, mark_paid
 * and the rest), checked for type, length and allowed values before the
 * action runs. Null for an action with no fields, and for an unknown action
 * (the route answers that itself).
 */
export function cohortActionRefusal(body: unknown): string | null {
  if (!isPlainObject(body) || typeof body.action !== "string") return ADMIN_UNREADABLE;
  const action = body.action;

  if (action === "invite") {
    for (const key of ["participantIds", "emails"] as const) {
      const list = body[key];
      if (list === undefined || list === null) continue;
      if (!Array.isArray(list)) return "Tick a player or add an email.";
      if (list.length > ADMIN_LIMITS.invites) return `Invite ${ADMIN_LIMITS.invites} players or fewer at a time.`;
    }
    const ids = (body.participantIds ?? []) as unknown[];
    if (ids.some((id) => adminId(id) === null)) return "A ticked player couldn't be read. Refresh the page and try again.";
    const emails = (body.emails ?? []) as unknown[];
    const bad = emails.find((e) => typeof e !== "string" || e.trim().length > ADMIN_LIMITS.email || !isValidEmail(e));
    if (bad !== undefined) return "Check the email addresses. Each should look like name@example.com.";
    return null;
  }

  if (action === "cancel_session") {
    if (adminId(body.sessionId) === null) return "Pick the session and a reason.";
    if (body.reason !== undefined && !(typeof body.reason === "string" && SESSION_REASONS.has(body.reason))) {
      return "Pick the session and a reason.";
    }
    return null;
  }

  if (["mark_paid", "mark_unpaid", "record_credit", "release_hold", "account_link", "match_signup"].includes(action)) {
    if (adminId(body.inviteId) === null) return action === "match_signup" ? "Pick the invite and the sign-up." : "Pick the invite.";
    if (action === "match_signup" && adminId(body.enrollmentId) === null) return "Pick the invite and the sign-up.";
    if (action === "mark_paid" && !blank(body.note)) {
      if (typeof body.note !== "string" || body.note.length > ADMIN_LIMITS.note) {
        return `Keep the note to ${ADMIN_LIMITS.note} characters or fewer.`;
      }
    }
    return null;
  }

  if (action === "close_flag") return adminId(body.flagId) === null ? "Pick the line." : null;

  if (action === "set_status" && typeof body.status !== "string") return "Unknown status.";

  return null;
}

// ─── Players ─────────────────────────────────────────────────────────────────

/** A coach's edit to one player: the id, the level, the note, the week. */
export function playerUpdateRefusal(body: unknown): string | null {
  if (!isPlainObject(body)) return ADMIN_UNREADABLE;
  if (adminId(body.id) === null) return "Missing player id.";
  if (body.level !== undefined && level(body.level) === null) return "Level must be between 1.0 and 7.0.";
  if (body.levelNotes !== undefined) {
    if (typeof body.levelNotes !== "string") return "The note couldn't be read. Type it again.";
    if (body.levelNotes.length > ADMIN_LIMITS.coachNote) return `Keep the note to ${ADMIN_LIMITS.coachNote} characters or fewer.`;
  }
  if (body.availability !== undefined && !(isPlainObject(body.availability) && isPlainObject(body.availability.days))) {
    return "Those times couldn't be read. Refresh the page and try again.";
  }
  return null;
}

// ─── Assessments ─────────────────────────────────────────────────────────────

/**
 * An assessment block, new (`requireAll`) or edited: the date, the two
 * times, the slot length, the location note and the note.
 */
export function assessmentBlockRefusal(body: unknown, { requireAll }: { requireAll: boolean }): string | null {
  if (!isPlainObject(body)) return ADMIN_UNREADABLE;
  const sent = (key: string) => (requireAll ? true : body[key] !== undefined && body[key] !== null);
  if (requireAll && (blank(body.blockDate) || blank(body.startTime) || blank(body.endTime))) {
    return "Date, start time, and end time are required.";
  }
  if (sent("blockDate") && !isCalendarDate(body.blockDate)) return "Pick the block's date.";
  if (sent("startTime") && !isClockTime(body.startTime)) return "Enter the start time, like 09:00.";
  if (sent("endTime") && !isClockTime(body.endTime)) return "Enter the end time, like 11:00.";
  if (isClockTime(body.startTime) && isClockTime(body.endTime) && body.endTime.trim() <= body.startTime.trim()) {
    return "End time must be after start time.";
  }
  if (!blank(body.slotMinutes)) {
    const minutes = wholeNumber(body.slotMinutes);
    if (minutes === null || minutes < ADMIN_LIMITS.slotMinutesMin || minutes > ADMIN_LIMITS.slotMinutesMax) {
      return `Slot length must be between ${ADMIN_LIMITS.slotMinutesMin} and ${ADMIN_LIMITS.slotMinutesMax} minutes.`;
    }
  }
  if (!optionalText(body.locationLabel, ADMIN_LIMITS.label)) {
    return `Keep the location note to ${ADMIN_LIMITS.label} characters or fewer.`;
  }
  if (!optionalText(body.notes, ADMIN_LIMITS.note)) return `Keep the note to ${ADMIN_LIMITS.note} characters or fewer.`;
  return null;
}

/** Finishing an assessment: the booking, complete or no-show, the level and the coach's note. */
export function assessmentCompleteRefusal(body: unknown): string | null {
  if (!isPlainObject(body)) return ADMIN_UNREADABLE;
  if (adminId(body.bookingId) === null) return "Missing bookingId.";
  if (body.action !== undefined && body.action !== "complete" && body.action !== "no_show") return "Unknown action.";
  if (body.action === "no_show") return null;
  if (level(body.level) === null) return "Pick a level between 1.0 and 7.0.";
  if (typeof body.coachNotes !== "string" || body.coachNotes.trim().length < 3) {
    return "Add a short coach note (2–3 sentences).";
  }
  if (body.coachNotes.length > ADMIN_LIMITS.coachNote) return `Keep the coach note to ${ADMIN_LIMITS.coachNote} characters or fewer.`;
  return null;
}

/** A requested assessment: assign a slot, set a coordinated time, or mark it paid. */
export function assessmentRequestRefusal(body: unknown): string | null {
  if (!isPlainObject(body)) return ADMIN_UNREADABLE;
  if (adminId(body.bookingId) === null) return "Missing bookingId.";
  if (body.action === "assign") {
    return adminId(body.blockId) === null || !isClockTime(body.slotStart) ? "Pick an open slot to assign." : null;
  }
  if (body.action === "schedule") {
    return isCalendarDate(body.date) && isClockTime(body.time) ? null : "Enter the coordinated date and time.";
  }
  if (body.action === "set_paid") {
    return typeof body.paid === "boolean" ? null : "Say whether the assessment is paid or not.";
  }
  return "Unknown action.";
}
