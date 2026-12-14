// Form validation, the pure half (audit M18, M19). Every public form keeps
// its primary button enabled, checks its fields when the button is pressed
// (and a field when it loses focus), and says what is wrong in plain words
// next to the field. These are the rules and the words; the components wire
// them to FieldError (src/components/ui/Input.tsx).
//
// No I/O, no React, so src/scripts/test-forms-a11y.ts can pin every message.

import { PARTICIPANT_NAME_MAX } from "@/lib/participantInput";

/** The human fallback every submit failure offers (voice.md, errors). */
export const INFO_EMAIL = "info@tennisbootcamp.ca";

/** The shortest phone number the quiz accepts, counted in digits. */
export const MIN_PHONE_DIGITS = 7;

/** The shortest password Supabase is configured to accept. */
export const MIN_PASSWORD_LENGTH = 8;

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

/** Digits only: "(647) 555-1234" has 10. */
export function phoneDigitCount(phone: string): number {
  return phone.replace(/\D/g, "").length;
}

export function isValidPhone(phone: string): boolean {
  return phoneDigitCount(phone) >= MIN_PHONE_DIGITS;
}

/** The words, in one place. Each says what is wrong and the one way out. */
export const FIELD_MESSAGES = {
  nameMissing: "Add your full name.",
  emailMissing: "Add your email address.",
  emailInvalid: "Check your email address. It should look like name@example.com.",
  phoneMissing: "Add a phone number your coach can text, like (647) 555-1234.",
  phoneInvalid: `Check the phone number. It needs at least ${MIN_PHONE_DIGITS} digits, like (647) 555-1234.`,
  passwordMissing: "Add your password.",
  passwordShort: `Use at least ${MIN_PASSWORD_LENGTH} characters.`,
  passwordMismatch: "The two passwords don't match. Type the same password in both.",
  availabilityMissing: "Tap at least one time that works, or choose Skip for now.",
  slotMissing: "Pick a time above.",
  dobMissing: "Add a date of birth.",
  dobInvalid: "Check the date of birth.",
  playerNameMissing: `This player has no name on file. Go back and choose someone else, or email ${INFO_EMAIL} and we'll add it.`,
  consentMissing: "Tick the box to agree before you continue.",
  signatureMissing: "Type your full name to sign.",
  nameWebAddress: "A name can't include a web address. Type the name only, with a space after any period.",
  nameTooLong: `Keep the name to ${PARTICIPANT_NAME_MAX} characters or fewer.`,
} as const;

/**
 * True when a typed name carries a web address (backlog #83): "www.", "://"
 * or a bare domain, a word, a period and two or more letters with no space
 * between ("example.com", "bit.ly/x", "sam@example.com"). Mail apps turn
 * each into a link, so a name could put one into an email we sign. Names
 * with a period, a hyphen or an apostrophe pass ("St. John", "Mary-Ann",
 * "J.R. O'Neil"): a period followed by a space, or by one letter, is no
 * domain. It reads text only; nameRefusal refuses anything else first.
 */
export function nameHasWebAddress(value: unknown): boolean {
  if (typeof value !== "string") return false;
  // Each alternative reads a fixed few characters from where it starts, so
  // the check takes time in step with the name's length, however long.
  return /www\.|:\/\/|[\p{L}\p{N}]\.\p{L}{2}/iu.test(value);
}

/**
 * Null when a typed name can be kept, else the line to show (backlog #83):
 * sent as something other than text, longer than a name may be, or carrying
 * a web address. A list, a number or an object is refused, never passed on
 * as "no name": a route that then made text of it (`String(["www.…"])`)
 * would keep a name none of these checks had read. A field left out
 * (undefined or null) passes; whether a name is needed is the caller's
 * question. The length is weighed before the pattern, so the pattern never
 * reads more than a name's worth of text.
 */
export function nameRefusal(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return FIELD_MESSAGES.nameMissing;
  if (nameTooLong(value)) return FIELD_MESSAGES.nameTooLong;
  return nameHasWebAddress(value) ? FIELD_MESSAGES.nameWebAddress : null;
}

/** True when a typed name is longer than a name may be. */
export function nameTooLong(value: unknown): boolean {
  return typeof value === "string" && value.length > PARTICIPANT_NAME_MAX && value.trim().length > PARTICIPANT_NAME_MAX;
}

/** The first refusal among these typed names, or null. */
export function namesRefusal(names: readonly unknown[]): string | null {
  for (const name of names) {
    const refused = nameRefusal(name);
    if (refused) return refused;
  }
  return null;
}

/**
 * Every name a sign-up request types (the enroll, checkout and e-transfer
 * routes): the player's, each listed player's, the account holder's, the
 * guardian's and the signature. Each comes back exactly as it was sent, so
 * namesRefusal sees one that is not text and refuses it; a field left out
 * adds nothing.
 */
export function signupTypedNames(body: unknown): unknown[] {
  if (typeof body !== "object" || body === null) return [];
  const b = body as Record<string, unknown>;
  const players = Array.isArray(b.participants) ? b.participants : [];
  return [
    b.participantName,
    b.accountName,
    b.guardianName,
    b.consentSignedName,
    ...players.map((p) => (typeof p === "object" && p !== null ? (p as Record<string, unknown>).name : undefined)),
  ];
}

/** Null when the email is fine. */
export function emailError(value: string): string | null {
  if (!value.trim()) return FIELD_MESSAGES.emailMissing;
  return isValidEmail(value) ? null : FIELD_MESSAGES.emailInvalid;
}

/** Null when the phone is fine; an optional phone may be left empty. */
export function phoneError(value: string, { required = true } = {}): string | null {
  if (!value.trim()) return required ? FIELD_MESSAGES.phoneMissing : null;
  return isValidPhone(value) ? null : FIELD_MESSAGES.phoneInvalid;
}

/**
 * Null when the name is fine. `missing` overrides the default words. A name
 * that carries a web address is refused in its own words (backlog #83).
 */
export function requiredError(value: string, missing: string = FIELD_MESSAGES.nameMissing): string | null {
  if (!value.trim()) return missing;
  return nameRefusal(value);
}

/** Null when the new password is fine. */
export function newPasswordError(value: string): string | null {
  if (!value) return FIELD_MESSAGES.passwordMissing;
  return value.length >= MIN_PASSWORD_LENGTH ? null : FIELD_MESSAGES.passwordShort;
}

/**
 * A submit failure always ends with the human fallback (voice.md, errors). A
 * message that already names info@ is left as it is.
 */
export function withHumanFallback(message: string): string {
  const text = message.trim();
  if (text.includes(INFO_EMAIL)) return text;
  const sentence = /[.!?]$/.test(text) ? text : `${text}.`;
  return `${sentence} If it keeps happening, email ${INFO_EMAIL}.`;
}

/**
 * Supabase's updateUser errors in plain words, each with the way out and the
 * human fallback, never the raw message (audit M19, M20).
 */
export function passwordUpdateErrorMessage(raw: string | null | undefined): string {
  const message = (raw ?? "").trim();
  if (/different from the old|same as the old|same_password/i.test(message)) {
    return withHumanFallback("Choose a password you haven't used on this account before.");
  }
  if (/session|jwt|expired|not authenticated|unauthori[sz]ed/i.test(message)) {
    return `This link has expired. Send yourself a new one from "Forgot password?" on the sign-in page, or email ${INFO_EMAIL}.`;
  }
  if (/weak|at least|too short|characters/i.test(message)) {
    return withHumanFallback(`That password is too easy to guess. ${FIELD_MESSAGES.passwordShort}`);
  }
  if (/failed to fetch|network|fetch failed|load failed/i.test(message)) {
    return `We couldn't reach the server. Check your connection and try again, or email ${INFO_EMAIL}.`;
  }
  return withHumanFallback("We couldn't save your password. Try again.");
}

/** One problem on a form: the field to focus and the words to show. */
export type FieldIssue = { id: string; message: string };

/** The first problem's field, for focus; null when the form is fine. */
export function firstIssueId(issues: readonly FieldIssue[]): string | null {
  return issues[0]?.id ?? null;
}

/** Issues keyed by field id, the shape the field components read. */
export function issuesById(issues: readonly FieldIssue[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of issues) if (!(issue.id in out)) out[issue.id] = issue.message;
  return out;
}
