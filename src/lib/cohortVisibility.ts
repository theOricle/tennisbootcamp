import type { Cohort } from "@/types/cohort";
import { generateSessionDates } from "@/lib/makeup";

// What a visitor may see (backlog #1, production cleanup). Client-safe and
// pure so pages, server modules and scripts share one rule:
//
//   renderable → lives in Supabase (dbStatus set), is inviting or confirmed
//                (never draft or cancelled — nor running/completed, which have
//                started), and has not started yet.
//   public     → renderable and listed publicly (program pages, homepage grid).
//
// "Started" is the block's first class, never the start date the coach typed
// (backlog #85, safety review): a block typed to start on a Monday whose
// class is on Saturdays stays until that Saturday's class begins. Dates are
// compared as ISO strings in Toronto local time, and times as times (backlog
// #88): a class stored as "9:00" begins at 9am, not after "10:00".

const RENDERABLE_DB_STATUS = new Set<NonNullable<Cohort["dbStatus"]>>([
  "inviting",
  "confirmed",
]);

/** Today's date in Toronto as "YYYY-MM-DD". */
export function todayIso(now: Date = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
}

/** The date and time in Toronto as "YYYY-MM-DDTHH:MM", on the 24-hour clock. */
export function torontoNow(now: Date = new Date()): string {
  const time = now.toLocaleTimeString("en-GB", {
    timeZone: "America/Toronto",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return `${todayIso(now)}T${time}`;
}

/**
 * A clock time as minutes after midnight: "9:00", "09:00" and "09:00:00"
 * (Postgres sends the seconds) are all 540. Null when it is not a time.
 */
export function clockMinutes(time: string | null | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec((time ?? "").trim());
  if (!m) return null;
  const hours = Number(m[1]);
  const minutes = Number(m[2]);
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
}

/** "HH:MM" from minutes after midnight: 540 is "09:00". */
function clockText(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/**
 * When a block's first class begins: its date, and its start time as
 * "HH:MM". The first class is the earliest its weekly classes bring from the
 * start date the coach typed (the same dates the group cards show), the
 * earlier time first when two fall on that day. A block with no class to
 * date falls back to its start date, with no time.
 */
export function firstClassStart(
  c: Pick<Cohort, "startDate" | "weeks" | "sessions">
): { date: string; start: string | null } {
  const dated = generateSessionDates(c.startDate, Math.max(1, c.weeks || 0), c.sessions ?? []);
  if (dated.length === 0) return { date: c.startDate, start: null };
  const day = dated[0].date;
  const starts = dated
    .filter((s) => s.date === day)
    .map((s) => clockMinutes(s.start))
    .filter((m): m is number => m !== null);
  return { date: day, start: starts.length > 0 ? clockText(Math.min(...starts)) : null };
}

/**
 * Has the block's first class still to begin at `when`? The cards' own rule
 * (backlog #85), read by isCohortRenderable and by the dashboard's held
 * spots (backlog #88), so a held spot never vanishes while its block is still
 * open. `when` is the moment in Toronto, "YYYY-MM-DDTHH:MM" (torontoNow); a
 * bare date, "YYYY-MM-DD", is read by the day, and the block then counts
 * through the day of its first class.
 */
export function beforeFirstClass(
  c: Pick<Cohort, "startDate" | "weeks" | "sessions">,
  when: string = torontoNow()
): boolean {
  if (!c.startDate) return false;
  const first = firstClassStart(c);
  const day = when.slice(0, 10);
  if (first.date !== day) return first.date > day;
  const time = when.length > 10 ? clockMinutes(when.slice(11)) : null;
  const start = clockMinutes(first.start);
  return time === null || start === null || start > time;
}

/**
 * A cohort a visitor or player may see or enroll in: until its first class
 * has started (beforeFirstClass).
 */
export function isCohortRenderable(c: Cohort, when: string = torontoNow()): boolean {
  if (!c.dbStatus || !RENDERABLE_DB_STATUS.has(c.dbStatus)) return false;
  return beforeFirstClass(c, when);
}

/** A renderable cohort that is listed publicly. */
export function isCohortPublic(c: Cohort, when: string = torontoNow()): boolean {
  return isCohortRenderable(c, when) && (c.visibility ?? "public") === "public";
}
