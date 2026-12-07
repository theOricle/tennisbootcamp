// Interim Program Policies (backlog #2a) — the configurable values rendered by
// /legal/refund-policy and echoed in the enroll wizard. Change a number here and
// both surfaces move together.

/** No-reason cancellation window, in days, with no fee of any kind inside it. */
export const COOLING_OFF_DAYS = 10;

/**
 * Make-up weeks appended after a cohort's final week, unless the coach sets
 * its own cap in admin ("Make-up cap (wks)"; cohorts.makeup_max_weeks, whose
 * default is the same 2).
 */
export const MAKEUP_WEEKS_DEFAULT = 2;

/** How long the $20 assessment credit stays valid, in months. */
export const ASSESSMENT_CREDIT_MONTHS = 12;

/** Date these policies take effect. Must equal the date the change merges. */
export const EFFECTIVE_DATE = "December 7, 2026";
