// Interim Program Policies (backlog #2a) — the configurable values rendered by
// /legal/refund-policy and echoed in the enroll wizard and under "Good to
// know". Change a number here and every surface moves together.

/** No-reason cancellation window, in days, with no fee of any kind inside it. */
export const COOLING_OFF_DAYS = 10;

/**
 * The cancellation and make-up rules in one sentence, for "Good to know"
 * (backlog #76); the link under it opens the Program Policies, which say the
 * rest. It names where the days are counted from, so "10 days" is never read
 * as days from paying. The policy counts them from the later of the written
 * agreement and the first session, so the window never ends before this
 * sentence says it does. "The first class", never "your first class": a
 * player who joins late has a first class of their own, and the policy counts
 * the cohort's. No fee, percentage or window length: the policies carry those.
 */
export const CANCELLATION_LINE =
  `Cancel for any reason up to ${COOLING_OFF_DAYS} days after the first class for a full refund; ` +
  "a class we cancel is made up inside your cohort's make-up window or becomes a credit on your account.";

/**
 * Make-up weeks appended after a cohort's final week, unless the coach sets
 * its own cap in admin ("Make-up cap (wks)"; cohorts.makeup_max_weeks, whose
 * default is the same 2).
 */
export const MAKEUP_WEEKS_DEFAULT = 2;

/** How long the $20 assessment credit stays valid, in months. */
export const ASSESSMENT_CREDIT_MONTHS = 12;

/** Date these policies take effect. Must equal the date the change merges. */
export const EFFECTIVE_DATE = "December 8, 2026";
