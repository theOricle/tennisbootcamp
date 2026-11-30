// The new-block form's levels rule, held by the form and by its create route
// alike (backlog #88): a youth group takes both a minimum and a maximum
// level, so no youth block is saved with only one, and the cards, the
// approval step and payment all read the band the coach meant
// (blockByApproval, src/lib/groupBlocks.ts). Adult groups are unchanged.
// Pure and client-safe: the admin form (src/app/admin/cohorts/
// AdminCohortsClient.tsx) and src/app/api/admin/cohorts/route.ts read it.

import { BOOTCAMP_AUDIENCE } from "@/content/programs";

/** The line under the form's level selects on a youth group, and what both refusals say. */
export const YOUTH_LEVELS_LINE = "A youth group needs both levels.";

/** Does the new-block form ask for both levels? On a youth group, yes; on any other, no. */
export function asksBothLevels(programId: string): boolean {
  return BOOTCAMP_AUDIENCE[programId] === "Youth";
}

/**
 * The refusal for a block about to be created: the line when a youth group
 * is missing a level (one, or both), else null. A level counts as missing
 * when it is empty, null or absent.
 */
export function youthLevelsRefusal(
  programId: string,
  levelMin: number | string | null | undefined,
  levelMax: number | string | null | undefined
): string | null {
  const missing = (level: number | string | null | undefined) => level === null || level === undefined || level === "";
  return asksBothLevels(programId) && (missing(levelMin) || missing(levelMax)) ? YOUTH_LEVELS_LINE : null;
}
