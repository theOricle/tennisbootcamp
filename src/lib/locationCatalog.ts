import type { Cohort } from "@/types/cohort";
import type { Program } from "@/types/program";
import { cardPlace, type GroupCard } from "@/lib/groupBlocks";
import { DATES_COMING_SOON, formatGroupWhen, groupClassDays, isArrangedGroup } from "@/lib/programCatalog";
import {
  UNSET_PLACE_NEXT_STEP,
  UNSET_PLACE_VALUE,
  locationLine,
  locations,
  placeForCohort,
  placeKey,
  type BlockPlace,
} from "@/content/locations";
import { listedPrograms } from "@/content/programs";

// Where the groups train, as the location surfaces print it (owner,
// 2026-10-12; the place only from a block the coach opens, owner
// 2026-11-30). Pure and server-safe, so the pages, the emails and the tests
// read one rule. The lookups that need no programs (locationLine,
// placeForCohort) live in src/content/locations.ts, so a client component
// can read them without the catalog.

/**
 * A cohort's "Where" line for an email: the club its location note names, on
 * one line; else the note as the coach typed it; with no note, that it is to
 * be announced and when we confirm it. Never a default club (owner,
 * 2026-11-30).
 */
export function cohortWhereLine(cohort: Pick<Cohort, "locationId">): string {
  const place = placeForCohort(cohort);
  if (place.kind === "club") return locationLine(place.location);
  if (place.kind === "note") return place.text;
  return `${UNSET_PLACE_VALUE}. ${UNSET_PLACE_NEXT_STEP}`;
}

// ─── What runs where, from the group cards (backlog #99) ────────────────────
// /locations lists what /programs shows: the same cards (groupCards,
// src/lib/groupBlocks.ts), so a row never says a group runs on a day its card
// does not. A card trains where its open block's location note says
// (cardPlace); a planned group has no place yet (owner, 2026-11-30).

export type CardsAtLocation = {
  program: Program;
  /** The program's cards at this place, in the order /programs shows them. */
  cards: GroupCard[];
};

/** One place and what runs there, program by program. */
export type CardsAtPlace = {
  /** A club on the list, a place typed in a block's note, or none yet. */
  place: BlockPlace;
  programs: CardsAtLocation[];
};

/** Each listed program with cards among these, in catalog order, each with its cards in page order. */
function programsOf(cards: readonly GroupCard[]): CardsAtLocation[] {
  return listedPrograms.flatMap((program) => {
    const mine = cards.filter((c) => c.group.programSlug === program.slug);
    return mine.length > 0 ? [{ program, cards: mine }] : [];
  });
}

/**
 * Every place the cards train at, with what runs there: the clubs on the
 * list first, in list order, then each place typed in a block's note, in the
 * order it first comes, then the groups with no place yet. A card is listed
 * at its own place only, so while no block names one, every group is under
 * "Location to be announced".
 */
export function cardsByPlace(cards: readonly GroupCard[]): CardsAtPlace[] {
  const byKey = new Map<string, { place: BlockPlace; cards: GroupCard[] }>();
  for (const card of cards) {
    const place = cardPlace(card);
    const key = placeKey(place);
    const entry = byKey.get(key) ?? { place, cards: [] };
    entry.cards.push(card);
    byKey.set(key, entry);
  }
  const rank = (place: BlockPlace): number => {
    if (place.kind === "club") return locations.findIndex((l) => l.id === place.location.id);
    return place.kind === "note" ? locations.length : locations.length + 1;
  };
  return [...byKey.values()]
    .map((entry, order) => ({ ...entry, order }))
    .sort((a, b) => rank(a.place) - rank(b.place) || a.order - b.order)
    .flatMap(({ place, cards: here }) => {
      const programs = programsOf(here);
      return programs.length > 0 ? [{ place, programs }] : [];
    });
}

/** When a card says its group runs: its class days and times, then its dates (none for a group with no fixed class). */
export type CardWhen = { classDays: string; dates: string | null };

/**
 * When a card's group runs, in the card's own words
 * (src/components/sections/ProgramGroupCard.tsx): an open block's class days
 * and times and its dates ("Saturdays 12–1pm", "Jan 9 – Feb 13"); a planned
 * group with no open block, "Days and times to be announced" and "Dates
 * coming soon"; a group with no fixed class, "By arrangement", as its row on
 * /programs reads.
 */
export function cardWhen(card: GroupCard): CardWhen {
  const g = card.group;
  if (isArrangedGroup(g)) return { classDays: formatGroupWhen(g), dates: null };
  return card.block
    ? { classDays: card.block.days, dates: card.block.dates }
    : { classDays: groupClassDays(g), dates: DATES_COMING_SOON };
}
