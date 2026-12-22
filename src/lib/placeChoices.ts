// The places a coach picks from in admin (backlog #72): the list behind the
// one Location field its forms share (src/components/admin/LocationField.tsx),
// what that field sends, and its words.
//
// A place is the text stored on a group or an assessment time
// (location_label), and nothing else: a new one is saved the moment a group
// or a time is made with it, and the list is read back from those same rows
// while their place can still be changed (src/lib/placesDb.ts, backlog #125).
// A club on our list (src/content/locations.ts) is stored by its name, so
// placeForCohort finds it as it does a typed note.
//
// Pure, with no React and no database: the server read, the admin pages (all
// "use client") and the tests share it.

import { PLACE_TO_BE_ANNOUNCED, locations, placeForCohort, placeKey } from "@/content/locations";

// ─── The list ─────────────────────────────────────────────────────────────────

/** The longest place the admin routes take (ADMIN_LIMITS.label, src/lib/adminInput.ts): npm test holds the two equal. */
export const PLACE_MAX = 120;

/** The clubs we know, by name: the start of every list, and all of it when the stored places can't be read. */
export const CLUB_PLACES: readonly string[] = locations.map((club) => club.name);

/**
 * One key per place, by the rule the public pages group places with
 * (placeKey): a club by its id, any other text with its case and spacing
 * folded, "" for no place.
 */
export function keyOfPlace(text: string | null | undefined): string {
  return placeKey(placeForCohort({ locationId: text ?? "" }));
}

/** A place as one group or one assessment time stores it, and when that row was made. */
export type StoredPlace = { label: string | null; madeAt: string | null };

// ─── Where a place can still be changed ───────────────────────────────────────
//
// One rule for the button and the list (backlog #125): a place shows
// "Change location" while its group or assessment time can still be changed,
// and the list offers a typed place only from such a row. So every typed
// place on the list can be put right where it is stored, and a mistyped one
// leaves the list once no group or time that can change still carries it.

/** A group's place can be changed until the group is cancelled or completed. */
export function groupPlaceOpen(status: string | null | undefined): boolean {
  return status !== "cancelled" && status !== "completed";
}

/**
 * An assessment time's place can be changed until its day has passed in
 * Toronto. `today` is Toronto's date, "YYYY-MM-DD" (todayIso,
 * src/lib/cohortVisibility.ts).
 */
export function timePlaceOpen(blockDate: string | null | undefined, today: string): boolean {
  return Boolean(blockDate) && (blockDate as string) >= today;
}

// The server keeps the same rule (backlog #130): a place sent where the page
// shows no "Change location" is refused, in a line the page shows as it shows
// any refused save. The page only hides the button.

/** The refusal for a group that is cancelled or completed (groupPlaceOpen), or null while its place can change. */
export function groupPlaceRefusal(status: string | null | undefined): string | null {
  if (groupPlaceOpen(status)) return null;
  return `This group is ${status === "cancelled" ? "cancelled" : "completed"}, so its location can no longer be changed. Refresh the page.`;
}

/** The refusal for an assessment time whose day has passed in Toronto (timePlaceOpen). */
export const TIME_PLACE_CLOSED = "This block's day has passed, so its location can no longer be changed. Refresh the page.";

/** TIME_PLACE_CLOSED for a time whose day has passed, or null while its place can change. `today` is Toronto's date (todayIso). */
export function timePlaceRefusal(blockDate: string | null | undefined, today: string): string | null {
  return timePlaceOpen(blockDate, today) ? null : TIME_PLACE_CLOSED;
}

/**
 * The places, in the order the field lists them: the clubs, then every other
 * stored place once, the most recently used first (the newest group or time
 * that has it) and spelled as that row spells it. Text that names a club is
 * that club, so no club is listed twice. Text over the limit is left out: it
 * could not be saved again.
 */
export function placeList(stored: readonly StoredPlace[]): string[] {
  const madeAt = (place: StoredPlace) => Date.parse(place.madeAt ?? "") || 0;
  const list = [...CLUB_PLACES];
  const listed = new Set(list.map(keyOfPlace));
  for (const { label } of [...stored].sort((a, b) => madeAt(b) - madeAt(a))) {
    const text = (label ?? "").trim();
    const key = keyOfPlace(text);
    if (!key || listed.has(key) || text.length > PLACE_MAX) continue;
    listed.add(key);
    list.push(text);
  }
  return list;
}

/** The places an admin route answered with, or the clubs alone when its answer has none. */
export function placesFrom(answer: unknown): string[] {
  const sent = Array.isArray(answer) ? answer.filter((p): p is string => typeof p === "string" && p.trim() !== "") : [];
  return sent.length > 0 ? sent : [...CLUB_PLACES];
}

/** A place as the list spells it, or "" when it is not there. */
export function listedPlace(places: readonly string[], text: string | null | undefined): string {
  const key = keyOfPlace(text);
  return key ? (places.find((place) => keyOfPlace(place) === key) ?? "") : "";
}

/** The list with this place on it: a group's own place stays a choice whatever the list holds. */
export function withPlace(places: readonly string[], text: string | null | undefined): string[] {
  return !keyOfPlace(text) || listedPlace(places, text) ? [...places] : [...places, (text ?? "").trim()];
}

// ─── The field ────────────────────────────────────────────────────────────────

/** The value behind "+ Add a location". It starts with a space and every stored place is trimmed, so none can equal it. */
export const ADD_PLACE = " add";

/** The field as it stands: the choice ("" for none decided, ADD_PLACE, or a place on the list) and the text typed for a new one. */
export type PlaceDraft = { choice: string; typed: string };

/** Nothing chosen, as every new form starts: no place is ever preselected (owner, 2026-11-30). */
export const NO_PLACE: PlaceDraft = { choice: "", typed: "" };

/** The field opened on a place already stored, or on none. */
export function draftOfPlace(places: readonly string[], current: string | null | undefined): PlaceDraft {
  return { choice: listedPlace(places, current), typed: "" };
}

/**
 * What the field sends: the place chosen, the new one typed, or null for none
 * decided. Typed text counts only while "+ Add a location" is chosen. An
 * empty one and one over the limit are refused here, in the field's own
 * words, so neither reaches the server.
 */
export function readPlace(draft: PlaceDraft): { ok: true; label: string | null } | { ok: false; error: string } {
  if (draft.choice !== ADD_PLACE) return { ok: true, label: draft.choice || null };
  const typed = draft.typed.trim();
  if (!typed) return { ok: false, error: PLACE_MISSING };
  if (typed.length > PLACE_MAX) return { ok: false, error: PLACE_TOO_LONG };
  return { ok: true, label: typed };
}

/**
 * Would saving this leave the group as it is? A choice from the list is
 * weighed as a place, so an old note that names the club stays as it was
 * typed. New text is weighed letter by letter, so a spelling can be put right.
 */
export function placeUnchanged(draft: PlaceDraft, label: string | null, current: string | null | undefined): boolean {
  return draft.choice === ADD_PLACE ? label === (current ?? "").trim() : keyOfPlace(label) === keyOfPlace(current);
}

/** What Save does with the field (placeSaveStep). */
export type PlaceSaveStep = { step: "refuse"; error: string } | { step: "keep" } | { step: "store"; label: string | null };

/**
 * What Save does with the field as it stands, against the place stored now:
 * refuse what was typed (readPlace), keep the place as it is when saving
 * would leave it so (placeUnchanged: nothing is sent and no line says who to
 * tell), or store this place. Opened on "newtonbrook, court 3" and saved
 * untouched, the field shows its club and keeps the note as it was typed.
 */
export function placeSaveStep(draft: PlaceDraft, current: string | null | undefined): PlaceSaveStep {
  const next = readPlace(draft);
  if (!next.ok) return { step: "refuse", error: next.error };
  if (placeUnchanged(draft, next.label, current)) return { step: "keep" };
  return { step: "store", label: next.label };
}

// ─── The words ────────────────────────────────────────────────────────────────

export const LOCATION_LABEL = "Location";
export const ADD_LOCATION = "+ Add a location";
export const NEW_LOCATION_LABEL = "Name and area";
export const NEW_LOCATION_EXAMPLE = "e.g. Downsview Park, North York";
export const CHANGE_LOCATION = "Change location";

/** None decided, as families read it: on a group's card and their dashboard… */
export const GROUP_NOT_DECIDED = PLACE_TO_BE_ANNOUNCED;
/** …and for an assessment time, whose email says "We'll confirm the exact court with you before your slot." */
export const SLOT_NOT_DECIDED = "Court to be confirmed";

/** Who sees it, under the field on a new group and on new assessment times. */
export const GROUP_LOCATION_HELP =
  "Players and parents see this on the group's card, its sign-up page and their invitation.";
export const SLOT_LOCATION_HELP =
  "Once you choose one, players and parents see it on the booking page and in their booking email.";

export const PLACE_MISSING = "Type the location, or pick one from the list.";
export const PLACE_TOO_LONG = `Keep the location to ${PLACE_MAX} characters or fewer.`;
