// What the signed-in panel on a program page says about each player
// (backlog #123). It compared a player's level with the span from the
// program's lowest group to its highest, and never looked at age: it told an
// Intermediate child on Youth Bootcamps, which has no Intermediate group,
// that they were "inside this program's levels", and could tell a child on
// Adult Bootcamps, whose groups are for 16 and up, that they fit.
//
// It now compares each player with the groups the program's page shows
// (groupCards: the planned lineup and the open blocks, one off the lineup
// included), by their one level tag each and their ages, through the site's
// one age rule (groupAgeFit, src/lib/groupBlocks.ts). Where no group here
// fits, it says why and names where one does: a group of another program,
// linked to its card, or Private Lessons, which are for any age and level.
//
// Pure, with no database and no React: the page builds the plain data on the
// server (panelFit), the panel reads the players in the browser (panelLine,
// panelRail), and the tests read the same functions.

import type { Program } from "@/types/program";
import { groupAgeFit, type AgeFit, type AgePlayer, type GroupCard } from "@/lib/groupBlocks";
import { groupAgeLabel, isArrangedGroup, programAgeLabel, programLevelTags } from "@/lib/programCatalog";
import { LEVEL_MAX, LEVEL_MIN, formatTierLevel, tierForLevel, type TierId } from "@/lib/tiers";

/** A group as the panel compares a player with it: plain data, for a client component. */
export type PanelGroup = {
  /** Its title, as its card reads ("Novice Youth Bootcamp"). */
  name: string;
  /** Its card on its program's page; the program's page for a group with no card (private lessons). */
  href: string;
  /** Its one level tag; null for a group that takes every level. */
  level: TierId | null;
  ageMin: number | null;
  ageMax: number | null;
  /** Booked by arrangement (private lessons): no class of its own. */
  arranged: boolean;
};

/** A listed program and the groups its page shows. */
export type PanelProgram = { slug: string; title: string; href: string; groups: PanelGroup[] };

/** One program page's facts: its own program, then every other listed one, in catalog order. */
export type PanelFit = { here: PanelProgram; elsewhere: PanelProgram[] };

/**
 * A program and its groups, from the page's cards: one entry per group (two
 * open blocks of one group are one entry, linked to the first card).
 */
export function panelProgram(program: Pick<Program, "slug" | "title">, cards: readonly GroupCard[]): PanelProgram {
  const href = `/programs/${program.slug}`;
  const groups: PanelGroup[] = [];
  const seen = new Set<string>();
  for (const { group } of cards) {
    const key = `${group.name}|${group.level}|${group.ageMin}|${group.ageMax}`;
    if (group.programSlug !== program.slug || seen.has(key)) continue;
    seen.add(key);
    const arranged = isArrangedGroup(group);
    groups.push({
      name: group.name,
      href: arranged ? href : `${href}#${group.id}`,
      level: group.level,
      ageMin: group.ageMin,
      ageMax: group.ageMax,
      arranged,
    });
  }
  return { slug: program.slug, title: program.title, href, groups };
}

/**
 * The panel's facts for one program page, from every card the listed
 * programs show (groupCards over the whole lineup and every public block):
 * this program's groups, and the others', so a player with no group here is
 * told where one is.
 */
export function panelFit(
  program: Pick<Program, "slug" | "title">,
  cards: readonly GroupCard[],
  listed: readonly Pick<Program, "slug" | "title">[]
): PanelFit {
  return {
    here: panelProgram(program, cards),
    elsewhere: listed.filter((p) => p.slug !== program.slug).map((p) => panelProgram(p, cards)),
  };
}

/** A player as the page's one request lists them (src/app/api/participants/route.ts). */
export type PanelPlayer = {
  level: number | string | null;
  /** The band they last answered ("" is "Prefer not to say"), null when never asked. */
  ageBand: string | null;
  /** Under 18 by the sign-up routes' rule; read only when there is no band. */
  isMinor?: boolean;
};

function agePlayer(player: PanelPlayer): AgePlayer {
  return { age_band: player.ageBand, is_minor: player.isMinor === true };
}

/** A run of a player's line: words, or a group or program named with a link to it, `kind` saying which. */
export type PanelPart = string | { text: string; href: string; kind: "group" | "program" };

/** "Novice Youth Bootcamp" · "One-to-one coaching group": a group's name as a sentence names it after "The". */
function suffixFor(group: PanelGroup): string {
  return /bootcamp$/i.test(group.name) ? "" : " group";
}

/**
 * The group in this list for a player at this tier: one with that level tag,
 * or one that takes every level, whose ages take them. One with their level
 * tag first, then one whose ages take their whole band. Null when none.
 */
function groupFor(
  groups: readonly PanelGroup[],
  tier: TierId,
  player: AgePlayer
): { group: PanelGroup; fit: AgeFit } | null {
  let best: { group: PanelGroup; fit: AgeFit; score: number } | null = null;
  for (const group of groups) {
    if (group.level !== null && group.level !== tier) continue;
    const fit = groupAgeFit(group, player);
    if (fit === "none") continue;
    const score = (group.level === tier ? 2 : 0) + (fit === "all" ? 1 : 0);
    if (!best || score > best.score) best = { group, fit, score };
  }
  return best && { group: best.group, fit: best.fit };
}

/** "Private Lessons are for any age and level." · "Youth Bootcamps are for ages 7–17.": a program by its groups' ages. */
function programSentence(program: PanelProgram, linked: boolean): PanelPart[] {
  const name: PanelPart = linked ? { text: program.title, href: program.href, kind: "program" } : program.title;
  const ages = programAgeLabel(program.groups);
  if (ages !== "Any age") return [name, ` are for ages ${ages}.`];
  return [name, programLevelTags(program.groups) === null ? " are for any age and level." : " are for any age."];
}

/**
 * "The Novice Youth Bootcamp trains at that level, for ages 11–15.": the
 * group for a player, its ages named only where their band does not settle
 * it (AgeFit "some"); "The … does" right after "No group here trains at that
 * level." Private lessons speak as their program: "Private Lessons are for
 * any age and level."
 */
function groupSentence(
  group: PanelGroup,
  fit: AgeFit,
  program: PanelProgram,
  linked: boolean,
  afterNoGroup = false
): PanelPart[] {
  if (group.arranged && group.level === null && group.ageMin === null && group.ageMax === null) {
    return programSentence(program, linked);
  }
  const what = group.level === null ? "takes every level" : afterNoGroup ? "does" : "trains at that level";
  const ages = fit === "some" ? `, for ages ${groupAgeLabel(group)}` : "";
  return ["The ", linked ? { text: group.name, href: group.href, kind: "group" } : group.name, `${suffixFor(group)} ${what}${ages}.`];
}

/** A placed player's group in another program: the first, in catalog order, with a group for their level and age. */
function groupElsewhere(
  tier: TierId,
  player: AgePlayer,
  elsewhere: readonly PanelProgram[],
  afterNoGroup: boolean
): PanelPart[] {
  for (const program of elsewhere) {
    const found = groupFor(program.groups, tier, player);
    if (found) return groupSentence(found.group, found.fit, program, true, afterNoGroup);
  }
  return [];
}

/** For a player with no level: the first other program, in catalog order, with a group whose ages take them. */
function programElsewhere(player: AgePlayer, elsewhere: readonly PanelProgram[]): PanelPart[] {
  const program = elsewhere.find((p) => p.groups.some((g) => groupAgeFit(g, player) !== "none"));
  return program ? programSentence(program, true) : [];
}

function then(first: string, next: PanelPart[]): PanelPart[] {
  return next.length > 0 ? [first, " ", ...next] : [first];
}

/**
 * What the panel says after a player's name, or null when it says nothing.
 *
 * A placed player (a level on file): their tier and level, then the group
 * here that trains at that level and takes their age. With none, why, then
 * where one is: the ages of the groups here when none takes their age; the
 * ages of the group at their level when that is what keeps them out; else
 * that no group here trains at their level. "That level", never the tier's
 * name: "High Performance" alone would read as the High Performance Youth
 * Bootcamp (ops/briefs/voice.md, the tier and the group).
 *
 * A player with no level gets a line only when no group here takes their
 * age: the ages here, then the program whose groups do.
 */
export function panelLine(player: PanelPlayer, { here, elsewhere }: PanelFit): PanelPart[] | null {
  if (here.groups.length === 0) return null;
  const age = agePlayer(player);
  const takesAge = here.groups.some((g) => groupAgeFit(g, age) !== "none");
  const agesHere = `The groups here are for ages ${programAgeLabel(here.groups)}.`;
  const tier = tierForLevel(player.level);
  if (!tier) return takesAge ? null : then(agesHere, programElsewhere(age, elsewhere));

  const lead = `${formatTierLevel(player.level)}. `;
  const mine = groupFor(here.groups, tier.id, age);
  if (mine) return [lead, ...groupSentence(mine.group, mine.fit, here, false)];

  const atLevel = here.groups.find((g) => g.level === tier.id || g.level === null);
  const noGroup = takesAge && !atLevel;
  const why = !takesAge
    ? agesHere
    : atLevel
      ? `The ${atLevel.name}${suffixFor(atLevel)} is for ages ${groupAgeLabel(atLevel)}.`
      : "No group here trains at that level.";
  return [lead, ...then(why, groupElsewhere(tier.id, age, elsewhere, noGroup))];
}

/** What the panel's rail lights: a set of level tags, or the whole ladder as a span. */
export type PanelRail = { tiers: TierId[] } | { span: { min: number; max: number } };

/**
 * The rail under the lines, for the player its marker names: the level tags
 * of the groups here whose ages take them (a span over the whole ladder when
 * one of those takes every level). Null when no group here takes their age:
 * their line says so, and a rail lit for other ages would read as a fit.
 */
export function panelRail(player: PanelPlayer, here: PanelProgram): PanelRail | null {
  const age = agePlayer(player);
  const open = here.groups.filter((g) => groupAgeFit(g, age) !== "none");
  if (open.length === 0) return null;
  const tags = programLevelTags(open);
  return tags === null ? { span: { min: LEVEL_MIN, max: LEVEL_MAX } } : { tiers: tags };
}
