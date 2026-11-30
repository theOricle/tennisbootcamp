// The new-block form's levels rule, held by the form and by its create route
// alike (backlog #88): a youth group takes both a minimum and a maximum
// level, or neither. With both, the cards, the approval step and payment
// read the band the coach meant (blockByApproval, src/lib/groupBlocks.ts);
// with neither, the block takes every level ("All levels") and is by
// approval, as before. A youth block with one level alone is never saved.
// Adult groups are unchanged. Pure and client-safe: the admin form
// (src/app/admin/cohorts/AdminCohortsClient.tsx) and
// src/app/api/admin/cohorts/route.ts read it.

import { BOOTCAMP_AUDIENCE } from "@/content/programs";

/** The line under the form's level selects on a youth group, and what both refusals say. */
export const YOUTH_LEVELS_LINE = "A youth group needs both levels, or neither.";

/** Does the new-block form pair the two levels? On a youth group, yes; on any other, no. */
export function asksBothLevels(programId: string): boolean {
  return BOOTCAMP_AUDIENCE[programId] === "Youth";
}

/**
 * The refusal for a block about to be created: the line when a youth group
 * has one level and not the other, else null. Both set, or both left
 * blank, is allowed. A level counts as blank when it is empty, null or
 * absent.
 */
export function youthLevelsRefusal(
  programId: string,
  levelMin: number | string | null | undefined,
  levelMax: number | string | null | undefined
): string | null {
  const blank = (level: number | string | null | undefined) => level === null || level === undefined || level === "";
  return asksBothLevels(programId) && blank(levelMin) !== blank(levelMax) ? YOUTH_LEVELS_LINE : null;
}
