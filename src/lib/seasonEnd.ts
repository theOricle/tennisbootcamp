import type { SessionSlot } from "@/types/cohort";
import { formatStartDate } from "@/lib/cohorts";
import { addDaysISO, scheduledEndDate } from "@/lib/makeup";

// Admin's season-end guard on a new cohort (/admin/cohorts): a warning, never
// a block, when the cohort's last class plus its make-up headroom would run
// past the season's end. The season is the owner's to set (SEASON_END_DATE,
// read by the admin page): with none set there is no warning at all. Until
// the owner's word of 2026-11-30 an unset value read as Nov 15, the close of
// the outdoor fall season, and the warning named "the outdoor season"; the
// words now fit any season. Pure, so the page and the tests read one rule.

/** A season end as the admin page reads it: an ISO date ("2027-03-28"), or null when none is set. */
export function seasonEndFrom(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : null;
}

/**
 * "Make-ups could run to Mar 14, past the season's end on Mar 1. Consider an
 * earlier start.": when the last class plus the make-up headroom runs past
 * the season end. Null with no season end, no start date or no class, and
 * when it fits.
 */
export function seasonEndWarning(input: {
  startDate: string;
  weeks: number;
  slots: readonly SessionSlot[];
  makeupMaxWeeks: number;
  seasonEndDate: string | null;
}): string | null {
  const { startDate, weeks, slots, makeupMaxWeeks, seasonEndDate } = input;
  if (!seasonEndDate || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || slots.length === 0) return null;
  const end = scheduledEndDate(startDate, weeks, [...slots]);
  const withMakeups = addDaysISO(end, makeupMaxWeeks * 7);
  if (withMakeups <= seasonEndDate) return null;
  return `Make-ups could run to ${formatStartDate(withMakeups)}, past the season's end on ${formatStartDate(seasonEndDate)}. Consider an earlier start.`;
}
