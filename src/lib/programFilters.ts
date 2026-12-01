// The /programs catalog filters (owner, 2026-10-12): the location first
// ("People need to choose location first"), then an age filter and a level
// filter over the groups, carried in the URL
// (?location=newtonbrook&age=14&level=intermediate) so a filtered list can be
// shared and the quiz result can link to one. Since the owner's word of
// 2026-11-30 a group has a place only once a block the coach opens names a
// club, so no location is preselected: the choice offers the clubs the cards
// name (catalogLocations), and the page draws no location dropdown while
// they name none. Pure and server-safe: the client components read and
// write the URL, the page and the tests read the rules here.

import { AGE_BAND_LABELS, type AgeBand } from "@/lib/ageBand";
import { catalogTierFor } from "@/lib/level";
import { isArrangedGroup } from "@/lib/programCatalog";
import { tierBySlug, type Tier } from "@/lib/tiers";
import { locationById, locations } from "@/content/locations";
import type { ProgramGroup } from "@/types/program";
import type { TrainingLocation } from "@/types/location";

/** What the age filter asks: a band or an exact age, as an inclusive range. */
export type AgeQuery = {
  /** The URL value: "junior", "teen", "adult" or an age ("14"). */
  value: string;
  min: number;
  /** null: no upper bound. */
  max: number | null;
  /** The select's option text. */
  label: string;
  /** How the results line names it: "juniors (7–13)", "age 14". */
  phrase: string;
};

/** The three bands as ranges, the same numbers as AGE_BAND_LABELS. */
export const AGE_BAND_QUERIES: Record<AgeBand, AgeQuery> = {
  junior: { value: "junior", min: 7, max: 13, label: AGE_BAND_LABELS.junior, phrase: "juniors (7–13)" },
  teen: { value: "teen", min: 14, max: 17, label: AGE_BAND_LABELS.teen, phrase: "teens (14–17)" },
  adult: { value: "adult", min: 18, max: null, label: AGE_BAND_LABELS.adult, phrase: "adults (18+)" },
};

/** The exact ages the select offers: every age the youth groups take. */
export const EXACT_AGES: readonly number[] = Array.from({ length: 11 }, (_, i) => 7 + i);

const AGE_MIN = 4;
const AGE_MAX = 99;

/** An exact age as a query, or null outside 4–99. */
export function exactAgeQuery(age: number): AgeQuery | null {
  if (!Number.isInteger(age) || age < AGE_MIN || age > AGE_MAX) return null;
  return { value: String(age), min: age, max: age, label: String(age), phrase: `age ${age}` };
}

/** The age query for a URL value: a band, an exact age, or null for anything else. */
export function ageQueryFor(value: string | null | undefined): AgeQuery | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (trimmed in AGE_BAND_QUERIES) return AGE_BAND_QUERIES[trimmed as AgeBand];
  if (/^\d{1,2}$/.test(trimmed)) return exactAgeQuery(Number(trimmed));
  return null;
}

/** The tier for a URL value (its slug), or null. A retired slug reads as "any". */
export function tierQueryFor(value: string | null | undefined): Tier | null {
  return tierBySlug(value);
}

/** The location for a URL value (its id), or null. */
export function locationQueryFor(value: string | null | undefined): TrainingLocation | null {
  if (!value) return null;
  return locationById(value.trim().toLowerCase()) ?? null;
}

/**
 * Where the player trains (null: every location), then who they are. The
 * location is a choice, not a filter: "Clear filters" keeps it.
 */
export type CatalogQuery = { location: TrainingLocation | null; age: AgeQuery | null; tier: Tier | null };

/** No location, no filter: every group. */
export const EMPTY_QUERY: CatalogQuery = { location: null, age: null, tier: null };

/**
 * The catalog as a visitor first sees it: every location, no filter. No club
 * is preselected (owner, 2026-11-30): a group trains at one only once a
 * block the coach opens names it.
 */
export function initialCatalogQuery(): CatalogQuery {
  return { ...EMPTY_QUERY };
}

/** The query a URL carries. An unknown or missing location reads as every location; unknown filters read as "any". */
export function parseCatalogQuery(params: { get(name: string): string | null }): CatalogQuery {
  return {
    location: locationQueryFor(params.get("location")),
    age: ageQueryFor(params.get("age")),
    tier: tierQueryFor(params.get("level")),
  };
}

/**
 * "location=…&age=14&level=intermediate", or "" for the default view. Keys in
 * a fixed order, so equal queries share a URL; with no location chosen and
 * no filter, /programs itself, the canonical link.
 */
export function catalogQueryString(q: CatalogQuery): string {
  const params = new URLSearchParams();
  if (q.location) params.set("location", q.location.id);
  if (q.age) params.set("age", q.age.value);
  if (q.tier) params.set("level", q.tier.slug);
  return params.toString();
}

/**
 * The clubs the location dropdown offers: the ones these groups train at,
 * in list order. A planned group trains at none (owner, 2026-11-30), so
 * while no open block names a club the list is empty and the page draws no
 * location dropdown at all, never a choice with nothing behind it.
 */
export function catalogLocations(groups: readonly Pick<ProgramGroup, "locationId">[]): TrainingLocation[] {
  const ids = new Set(groups.flatMap((g) => (g.locationId ? [g.locationId] : [])));
  return locations.filter((l) => ids.has(l.id));
}

/**
 * The query as the list applies it: a chosen location counts only while it
 * is one of the dropdown's clubs, so an old link to a club no group trains
 * at yet lists every group instead of none.
 */
export function effectiveCatalogQuery(q: CatalogQuery, offered: readonly TrainingLocation[]): CatalogQuery {
  if (!q.location || offered.some((l) => l.id === q.location?.id)) return q;
  return { ...q, location: null };
}

/** "/programs" or "/programs?age=14&level=intermediate". */
export function catalogHref(q: CatalogQuery): string {
  const qs = catalogQueryString(q);
  return qs ? `/programs?${qs}` : "/programs";
}

/**
 * Does the group take a player in this age range? Ranges overlap: a teen
 * (14–17) sees the 11–15 group and the 16-and-up adult groups, an exact age
 * sees only the groups that take it, and a group with no age bounds takes
 * everyone.
 */
export function groupTakesAge(group: Pick<ProgramGroup, "ageMin" | "ageMax">, age: AgeQuery): boolean {
  const aboveMin = group.ageMin === null || age.max === null || group.ageMin <= age.max;
  const belowMax = group.ageMax === null || group.ageMax >= age.min;
  return aboveMin && belowMax;
}

/**
 * Is the group's one level tag this tier? Exact (owner, 2026-10-13: "the
 * level filter matches the tag exactly"); a group built for any level
 * (private lessons) takes every tier.
 */
export function groupTakesTier(group: Pick<ProgramGroup, "level">, tier: Tier): boolean {
  return group.level === null || group.level === tier.id;
}

/**
 * How far a group's level tag sits from a tier, in tiers: 0 for an exact
 * match or a group that takes any level, 1 for the tier next door. The
 * recommender and the catalog's "Closest fit" read this.
 */
export function tierDistance(group: Pick<ProgramGroup, "level">, tier: Tier): number {
  return group.level === null ? 0 : Math.abs(group.level - tier.id);
}

/** Is the group's level tag within `steps` tiers of this one (an exact match at 0)? */
export function groupTakesTierNear(group: Pick<ProgramGroup, "level">, tier: Tier, steps: number): boolean {
  return tierDistance(group, tier) <= steps;
}

/**
 * Does the query list the group? A chosen club lists the groups an open
 * block there carries; a group booked by arrangement (private lessons)
 * takes every location, as it takes every age and level, so it stays listed
 * (the catalog promises it is always listed).
 */
export function groupMatches(group: ProgramGroup, q: CatalogQuery): boolean {
  if (q.location && !isArrangedGroup(group) && group.locationId !== q.location.id) return false;
  if (q.age && !groupTakesAge(group, q.age)) return false;
  if (q.tier && !groupTakesTier(group, q.tier)) return false;
  return true;
}

export function filterGroups(groups: readonly ProgramGroup[], q: CatalogQuery): ProgramGroup[] {
  return groups.filter((g) => groupMatches(g, q));
}

/**
 * "Closest fit" (owner, 2026-10-13: only when nothing matches), decided per
 * program and capped by the whole list: for each program whose tagged groups
 * fit the chosen location and age but none of which carries the chosen
 * level, the groups whose tag is nearest it (ties kept), as long as that
 * nearest is within reach; the whole list in lineup order. The reach is the
 * shortest distance any tagged group in the list has to the level, and one
 * tier when a group somewhere matches exactly. Per program, because the age
 * ranges overlap across programs: a 16-and-up adult group matches a teen
 * (14–17) at Intermediate exactly, and that must not hide the youth
 * program's nearest group, Novice next door, from a 14-year-old who cannot
 * join the adult one. Capped, because the only youth group a 16- or
 * 17-year-old fits is High Performance (by approval), four tiers above a
 * Beginner with an exact adult match right above it: a far group is never
 * the closest fit while a near one exists. Empty when there is no level
 * filter, when every program that fits has an exact tagged match and no
 * other program sits one tier away, or when nothing fits the age at all. A
 * group built for any level (private lessons) is an exact match, never a
 * "closest" one, so a parent filtering age 9 at Intermediate still sees the
 * Beginner Junior Bootcamp here.
 */
export function closestGroups(groups: readonly ProgramGroup[], q: CatalogQuery): ProgramGroup[] {
  const tier = q.tier;
  if (!tier) return [];
  const tagged = groups.filter((g) => g.level !== null && groupMatches(g, { ...q, tier: null }));
  if (tagged.length === 0) return [];
  const best = Math.min(...tagged.map((g) => tierDistance(g, tier)));
  const reach = Math.max(1, best);
  const keep = new Set<string>();
  for (const slug of new Set(tagged.map((g) => g.programSlug))) {
    const mine = tagged.filter((g) => g.programSlug === slug);
    if (mine.some((g) => groupTakesTier(g, tier))) continue;
    const nearest = Math.min(...mine.map((g) => tierDistance(g, tier)));
    if (nearest > reach) continue;
    for (const g of mine) if (tierDistance(g, tier) === nearest) keep.add(g.id);
  }
  return groups.filter((g) => keep.has(g.id));
}

/** No age or level filter. The location is a choice, not a filter, so it never counts. */
export function isEmptyQuery(q: CatalogQuery): boolean {
  return q.age === null && q.tier === null;
}

/** "Clear filters": the age and level go, the chosen location stays. */
export function clearFilters(q: CatalogQuery): CatalogQuery {
  return { ...q, age: null, tier: null };
}

/** "for age 14 at Intermediate" · "for juniors (7–13)" · "at Intermediate" · "" */
export function describeQuery(q: CatalogQuery): string {
  const parts: string[] = [];
  if (q.age) parts.push(`for ${q.age.phrase}`);
  if (q.tier) parts.push(`at ${q.tier.name}`);
  return parts.join(" ");
}

/**
 * The results line, announced when the filters change: "7 groups" · "3 groups
 * for age 14 at Intermediate" · "No groups for juniors (7–13) at Pro yet."
 */
export function resultsLine(count: number, q: CatalogQuery): string {
  const scope = describeQuery(q);
  if (count === 0) return `No groups ${scope} yet.`.replace(/\s+/g, " ");
  const noun = count === 1 ? "group" : "groups";
  return scope ? `${count} ${noun} ${scope}` : `${count} ${noun}`;
}

/**
 * The quiz result's link into the catalog: the player's age band and, when
 * the quiz could name one, their provisional tier (audit M17, owner D4),
 * except for a competitive or tournament youth, whose link carries the band
 * alone so the High Performance Youth Bootcamp the result put first is in
 * the list (catalogTierFor).
 */
export function quizCatalogHref(ageBand: AgeBand | undefined, selfLevel: string | null | undefined): string {
  return catalogHref({
    location: null,
    age: ageBand ? AGE_BAND_QUERIES[ageBand] : null,
    tier: catalogTierFor(ageBand, selfLevel),
  });
}
