import type { Program, ProgramGroup } from "@/types/program";
import { CLASS_IDEA } from "@/content/bootcamp";
import {
  COHORT_LENGTH,
  groupsForProgram,
  programs as allPrograms,
} from "@/content/programs";
import { AGE_BAND_QUERIES, groupTakesAge, groupTakesTierNear } from "@/lib/programFilters";
import { formatGroupWhen, isArrangedGroup, twelveHourStart } from "@/lib/programCatalog";
import { provisionalTierFor } from "@/lib/level";
import type { AgeBand } from "@/lib/ageBand";

// Deterministic, client-side program match for the intake quiz. It ranks
// programs and names the groups inside them that fit the player's age band
// and provisional tier — cohorts live in Supabase and are rendered by the
// program pages, so the tentative-match screen links to the program (and the
// one group when exactly one fits), never to a cohort it cannot verify.
//
// It matches by age and level only, never by the week the player gave: the
// planned groups have no days or times yet (owner, 2026-11-30), so no line
// here names a day, and a group is never ruled in or out by a time that is
// not set. Where a block's real days and times count, they come from the
// block's own classes (its sessions), never from here.

export type IntakeFormSnapshot = {
  who?: "adult" | "youth";
  /**
   * The player's age band, asked per person since backlog #14. Optional: a
   * caller that only knows the legacy adult/youth split (an older payload,
   * the recommendation email) still gets the pre-#14 gating.
   */
  ageBand?: AgeBand;
  level?: "new" | "rally" | "competitive" | "elite";
  goals: string[];
  programs: string[];
  preferredLocationIds: string[];
  availability: string[];
};

export type Recommendation = {
  program: Program;
  /**
   * The program's groups that fit the player, in lineup order (the
   * competitive track first for a competitive or tournament player). Never
   * empty for a program with groups: when the band and tier rule out every
   * group, every group stays, and our coaches decide.
   */
  groups: ProgramGroup[];
  score: number;
  reason: string;
};

// Catalog (owner, 2026-10-12):
//   junior or teen   → Youth Bootcamps (id "youth-programs"); a competitive or
//                      tournament player's first group is High Performance
//   adult            → Adult Bootcamps (id "bootcamps"), the group by level
//   "private" chosen → Private Lessons first, then the group program: every
//                      surface (the result screen, the household screen, the
//                      email, Sheet column 17 (recommended_program)) reads
//                      recommendations[0] alone, so a visitor who asked about
//                      private lessons sees them
// Retired programs are never recommended.

function isYouth(form: IntakeFormSnapshot): boolean {
  return form.ageBand ? form.ageBand !== "adult" : form.who === "youth";
}

function isCompetitive(form: IntakeFormSnapshot): boolean {
  return form.level === "competitive" || form.level === "elite";
}

/**
 * How far a group's level tag may sit from the provisional tier and still be
 * named on the result: one tier either way. The quiz knows an age band and a
 * self-estimate, not an exact age or a coach level, and a tag is one tier
 * wide (owner, 2026-10-13), so the neighbour tiers stay on the card and our
 * coaches confirm the level on court in week one.
 */
const TIER_REACH = 1;

/**
 * The groups of a program that fit the player: the age band's range
 * overlaps the group's ages, and the provisional tier (when the quiz could
 * name one) is the group's level tag or the tier next to it. A competitive
 * or tournament youth is shown the High Performance group first whenever
 * their age fits it (its tag is the top tier, by approval). Falls back to
 * every group when nothing fits, so the card never goes blank.
 */
export function groupsFor(program: Program, form: IntakeFormSnapshot): ProgramGroup[] {
  const groups = groupsForProgram(program.slug);
  const age = form.ageBand ? AGE_BAND_QUERIES[form.ageBand] : null;
  const tier = provisionalTierFor(form.level);
  const byAge = groups.filter((g) => !age || groupTakesAge(g, age));
  const fitting = byAge.filter((g) => !tier || groupTakesTierNear(g, tier, TIER_REACH));
  let list = fitting.length > 0 ? fitting : groups;
  if (isCompetitive(form)) {
    const hp = byAge.find((g) => g.id === "high-performance");
    if (hp) list = [hp, ...list.filter((g) => g !== hp)];
  }
  return list;
}

/**
 * "Beginner Junior Bootcamp": the group's name, with its day and start only
 * if the lineup ever sets them ("…group, Saturday at 12:00"). Names come from
 * src/content/programs.ts, which sets no day or time today (owner, 2026-11-30).
 */
function groupLine(g: ProgramGroup): string {
  return g.day && g.start ? `${g.name} group, ${g.day} at ${twelveHourStart(g.start)}` : g.name;
}

/**
 * The one-line reason for a match. For the two bootcamp programs it says what
 * a class is (owner, 2026-11-16: every group is a group bootcamp, tennis and
 * fitness in every class), in the words of src/content/bootcamp.ts.
 */
function buildReason(program: Program, groups: ProgramGroup[], form: IntakeFormSnapshot): string {
  const { level, goals } = form;
  const first = groups[0];

  if (program.id === "youth-programs") {
    if (first?.id === "high-performance" && isCompetitive(form)) {
      const when = first.day && first.start ? `, every ${first.day} at ${twelveHourStart(first.start)}` : "";
      return level === "elite"
        ? `The competitive track — ${CLASS_IDEA}, pattern play and match play with the score on${when}.`
        : `Built for players who compete — ${CLASS_IDEA}, and match play with the score on${when}.`;
    }
    if (groups.length === 1 && first) {
      return `${groupLine(first)} — ${CLASS_IDEA}, finishing with point play.`;
    }
    // No day named (owner, 2026-11-30): the groups' days are not set.
    return `Bootcamps grouped by age and level — ${CLASS_IDEA}, finishing with point play.`;
  }

  if (program.id === "bootcamps") {
    if (level === "new" && first)
      return `${groupLine(first)} — ${CLASS_IDEA}, with corrections every session.`;
    if (level === "rally")
      return `Bootcamps grouped by level — ${CLASS_IDEA}, finishing with point play.`;
    if (goals.includes("technique"))
      return `Corrections from the coach every session, with ${CLASS_IDEA}.`;
    return `Bootcamps for adults, grouped by level — ${CLASS_IDEA} for ${COHORT_LENGTH}.`;
  }

  if (program.id === "private-lessons") {
    return "One player, one coach, at a time arranged with you — built around the parts of your game you want to work on.";
  }

  return "A strong fit based on your level and goals.";
}

export function recommendPrograms(form: IntakeFormSnapshot): Recommendation[] {
  const { programs: selectedPrograms } = form;
  const youth = isYouth(form);
  const results: Recommendation[] = [];

  for (const program of allPrograms) {
    // Never: coming-soon and retired programs.
    if (program.comingSoon || program.unlisted) continue;

    let score: number;
    if (program.id === "youth-programs") {
      if (!youth) continue;
      score = 60;
    } else if (program.id === "bootcamps") {
      if (youth) continue;
      // Without a band or a "who", the player is read as an adult.
      score = 60;
    } else if (program.id === "private-lessons") {
      // Only when asked for: a one-to-one lesson is never the default pitch.
      // Asked for, it outranks the group program (70 against its 60, or 65
      // when that program was chosen too), so the one match every surface
      // shows is the program the visitor clicked through from.
      if (!selectedPrograms.includes("private")) continue;
      score = 70;
    } else {
      continue;
    }

    // ── Explicit program selection (?program=) ────────────────────────────
    if (program.id === "youth-programs" && (selectedPrograms.includes("youth") || selectedPrograms.includes("high-performance")))
      score += 5;
    if (program.id === "bootcamps" && selectedPrograms.includes("bootcamp")) score += 5;

    const groups = groupsFor(program, form);
    results.push({
      program,
      groups,
      score,
      reason: buildReason(program, groups, form),
    });
  }

  return results.sort((a, b) => b.score - a.score);
}

/**
 * Where a match card sends the player: the program page, or the one fitting
 * group's card on it ("/programs/youth-programs#high-performance"). A group
 * with no fixed class (private lessons) has no card on its page, so its link
 * carries no anchor.
 */
export function recommendationHref(rec: Pick<Recommendation, "program" | "groups">): string {
  const page = `/programs/${rec.program.slug}`;
  const [only] = rec.groups;
  return rec.groups.length === 1 && !isArrangedGroup(only) ? `${page}#${only.id}` : page;
}

/**
 * "Days and times to be announced · Ages 12–17": one line per fitting group,
 * for the quiz result: its class days and times once the lineup sets them
 * ("Saturdays 2:00–3:00 pm"), and to be announced until then (owner,
 * 2026-11-30), then its ages.
 */
export function groupSummaryLine(g: ProgramGroup): string {
  const ages = g.ageMin === null && g.ageMax === null ? "Any age" : g.ageMax === null ? `Ages ${g.ageMin} and up` : `Ages ${g.ageMin}–${g.ageMax}`;
  return `${formatGroupWhen(g)} · ${ages}`;
}

/**
 * The match card's label for its group rows: "Group" for one bootcamp
 * group, with its days set or not; "Lesson" for the one arranged with the
 * player (private lessons are one-to-one, never a group); "Groups" for
 * several.
 */
export function matchGroupsLabel(groups: Pick<ProgramGroup, "status">[]): string {
  if (groups.length !== 1) return "Groups";
  return isArrangedGroup(groups[0]) ? "Lesson" : "Group";
}
