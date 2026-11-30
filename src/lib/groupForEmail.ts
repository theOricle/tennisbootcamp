// The group as a family's email names it (backlog #109): the title on the
// block's card on /programs, with the card's class days and its dates, read
// through the card's own helpers (groupForBlock and blockScheduleParts in
// src/lib/groupBlocks.ts, which read formatClassDays and formatBlockDates in
// src/lib/programCatalog.ts). Never the coach's block label: that stays in
// admin, in the coach's own emails and in the e-transfer message a family
// types, which the coach matches payments by.
//
// Pure, with no database: every send that names a group reads this, and
// src/scripts/test-email-group-names.ts checks it against the card itself.

import type { Cohort } from "@/types/cohort";
import type { EmailGroup } from "@/lib/emailBodies";
import { blockScheduleParts, groupForBlock } from "@/lib/groupBlocks";
import { programs } from "@/content/programs";

/** What an email calls a group whose block it cannot read; it still reads after "the". */
export const UNREAD_GROUP_NAME = "Tennis Bootcamp group";

/**
 * The group a block trains in, as its card names it: "Beginner Adult
 * Bootcamp", "Saturdays 12–1pm", "Jan 16 – Feb 20" (the first class to the
 * last, never the start date the coach typed). A block of a program with no
 * group cards reads its program's title ("Private Lessons group"); a block
 * that could not be read, UNREAD_GROUP_NAME. Class days are null with no
 * class set, and dates null with no start date.
 */
export function emailGroup(
  cohort: Pick<Cohort, "programId" | "levelMin" | "levelMax" | "startDate" | "weeks" | "sessions"> | null | undefined
): EmailGroup {
  if (!cohort) return { name: UNREAD_GROUP_NAME, days: null, dates: null };
  const { days, dates } = blockScheduleParts(cohort);
  const program = programs.find((p) => p.id === cohort.programId);
  return {
    name: groupForBlock(cohort)?.name ?? (program ? `${program.title} group` : UNREAD_GROUP_NAME),
    days: days || null,
    dates,
  };
}
