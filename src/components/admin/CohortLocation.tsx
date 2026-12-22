"use client";

import type { Cohort } from "@/types/cohort";
import { placeForCohort, placeName } from "@/content/locations";
import { PlaceChange } from "@/components/admin/PlaceChange";
import { GROUP_NOT_DECIDED, groupPlaceOpen } from "@/lib/placeChoices";
import { placeSavedLine, savePlace, whoToTell, type InviteSeat, type PaymentSeat } from "@/lib/savePlace";

// The place in the header of a group's admin page, and the way to change it
// (backlog #72): "Change location" opens the new-group form's own Location
// field, with Save and Cancel (PlaceChange; savePlace, src/lib/savePlace.ts).
// It works whatever the group's status or seats are, but for a cancelled or
// completed group, which shows its place with no button (groupPlaceOpen).
// Once a place is saved on a group someone holds or has paid a spot in, the
// line says where it shows now and who to tell: the signed-up families and
// the families holding an invitation, each once (whoToTell, backlog #125).

export function CohortLocation({
  cohort,
  places,
  spotTaken,
  seats,
  onSaved,
}: {
  cohort: Cohort;
  /** The places to pick from, as the page's read listed them. */
  places: readonly string[];
  /** Does anyone hold a spot, or has anyone paid for one? A save then says who to tell. */
  spotTaken: boolean;
  /** The group's seats as its page read them: who a save leaves the coach to tell. */
  seats: { paidCount: number; invites: readonly InviteSeat[]; payments: readonly PaymentSeat[] };
  /** Read the group again. */
  onSaved: () => unknown;
}) {
  return (
    <PlaceChange
      id="cohort-location"
      read={cohort}
      stored={cohort.locationId}
      show={(label) => {
        const place = placeForCohort({ locationId: label ?? "" });
        return { text: placeName(place), unset: place.kind === "unset" };
      }}
      places={places}
      notDecided={GROUP_NOT_DECIDED}
      changeable={groupPlaceOpen(cohort.dbStatus)}
      send={(label) => savePlace(cohort.id, label)}
      afterSave={(label) => (spotTaken ? placeSavedLine(cohort, label, whoToTell(seats)) : null)}
      onSaved={onSaved}
    />
  );
}
