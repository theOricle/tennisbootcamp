import type { Cohort } from "@/types/cohort";
import type { TrainingLocation } from "@/types/location";

// The clubs we know by name (owner, 2026-10-12), the one editable list. A
// club here is not where every group trains: since the owner's word of
// 2026-11-30 (the season is winter, the club and the times are not decided,
// and only a group he opens shows a place and times), a
// planned group carries no place, and a block the coach opens shows its own,
// from its location note (placeForCohort). A note that names a club on this
// list shows that club with its map link; a new club is a new entry here.
// Nothing here imports the programs, so the catalog, the cards and the
// structured data can all read it.
//
// The owner gave a name and an area only: no street address, hours or court
// counts are published, and the map link searches the club's name.

/** A Google Maps search link (Maps URLs API): it searches by name, so no address is invented. */
export function mapsSearchUrl(query: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

export const locations: readonly TrainingLocation[] = [
  {
    id: "newtonbrook",
    name: "Newtonbrook Tennis Club",
    area: "North York, Toronto",
    locality: "North York",
    region: "ON",
    country: "CA",
    mapsUrl: mapsSearchUrl("Newtonbrook Tennis Club North York"),
  },
];

/** A location by id, or undefined. */
export function locationById(id: string | null | undefined): TrainingLocation | undefined {
  if (!id) return undefined;
  return locations.find((l) => l.id === id);
}

/** "Newtonbrook Tennis Club, North York, Toronto": a location on one line. */
export function locationLine(location: TrainingLocation): string {
  return `${location.name}, ${location.area}`;
}

// ─── Where a group trains (owner, 2026-11-30) ───────────────────────────────

/**
 * What a group shows where its place goes while none is set: every planned
 * group, and a block whose coach left no location note.
 */
export const PLACE_TO_BE_ANNOUNCED = "Location to be announced";

/** The same, as the value beside a "Location" or "Where" label. */
export const UNSET_PLACE_VALUE = "To be announced";

/** What happens next for a block with no place yet, where a player pays or is invited. */
export const UNSET_PLACE_NEXT_STEP = "We'll confirm it before your first class.";

/**
 * Where we train, said so it stays true whether or not a group has a place
 * yet: the city (the hero tag's and the structured data's area), then how a
 * group's place is set. The home page's "Where we train" column reads them,
 * and reads no block; the "to be announced" place on /locations carries the
 * city too.
 */
export const WHERE_WE_TRAIN_CITY = "Toronto";
export const WHERE_WE_TRAIN_LINE = "Each group shows its location once our coaches choose it.";

/** The lead on /locations, true whether or not a group has a place yet. */
export const LOCATIONS_LEAD =
  "Our coaches choose a location for each group. Once they have, it shows here and on the group's card.";

/**
 * The label over a /locations card's groups: what runs at a club or a typed
 * place; for the "Location to be announced" card, the groups with none yet,
 * since nothing runs at a place not named.
 */
export const PLACE_GROUPS_LABEL = "What runs here";
export const UNSET_PLACE_GROUPS_LABEL = "Groups with no location yet";

/**
 * The club a block's location note names (cohorts.location_label, "Location"
 * in admin: a place picked from a list or typed, src/lib/placeChoices.ts), by
 * id or by name, or null. Never a default club (owner, 2026-11-30): a note
 * that names no club on the list names none, and so does no note.
 */
export function locationForCohort(cohort: Pick<Cohort, "locationId">): TrainingLocation | null {
  const note = (cohort.locationId ?? "").trim().toLowerCase();
  if (!note) return null;
  return (
    locations.find((l) => note === l.id || note.includes(l.id) || note.includes(l.name.toLowerCase())) ?? null
  );
}

/**
 * Where a block trains, from its location note (owner, 2026-11-30): the club
 * the note names, with its map link; else the note as the coach typed it;
 * with no note, none yet ("to be announced"). Plain data, so a client
 * component can read it.
 */
export type BlockPlace =
  | { kind: "club"; location: TrainingLocation }
  | { kind: "note"; text: string }
  | { kind: "unset" };

/** No place yet. */
export const PLACE_UNSET: BlockPlace = { kind: "unset" };

/** A block's place: the club its note names, the note as typed, or none. */
export function placeForCohort(cohort: Pick<Cohort, "locationId">): BlockPlace {
  const text = (cohort.locationId ?? "").trim();
  if (!text) return PLACE_UNSET;
  const club = locationForCohort(cohort);
  return club ? { kind: "club", location: club } : { kind: "note", text };
}

/** A place in one short line: the club's name, the note as typed, or "Location to be announced". */
export function placeName(place: BlockPlace): string {
  if (place.kind === "club") return place.location.name;
  if (place.kind === "note") return place.text;
  return PLACE_TO_BE_ANNOUNCED;
}

/**
 * One key per place, so two blocks at the same one read as one: the club's
 * id, the note with its case and spacing folded, or "" for none.
 */
export function placeKey(place: BlockPlace): string {
  if (place.kind === "club") return `club:${place.location.id}`;
  if (place.kind === "note") return `note:${place.text.toLowerCase().replace(/\s+/g, " ")}`;
  return "";
}
