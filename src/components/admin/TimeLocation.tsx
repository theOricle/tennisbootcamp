"use client";

import { PlaceChange } from "@/components/admin/PlaceChange";
import { SLOT_NOT_DECIDED, timePlaceOpen } from "@/lib/placeChoices";
import { saveTimePlace, timePlaceSavedLine } from "@/lib/savePlace";

// An assessment time's place on /admin/assessments, and the way to change it
// (backlog #125), the way a group's page changes a group's (PlaceChange): the
// place as the coach typed it, which is how the booking page and the booking
// email show it, or "Court to be confirmed", then "Change location" until the
// time's day has passed in Toronto (timePlaceOpen). Once a place is saved on
// a time a family is booked in, the line says nobody is emailed, and who to
// tell (timePlaceSavedLine).

export function TimeLocation({
  time,
  today,
  places,
  booked,
  describedBy,
  onSaved,
}: {
  /** The time as the page's read gave it. */
  time: { id: string; block_date: string; location_label: string | null };
  /** Toronto's date, "YYYY-MM-DD" (todayIso). */
  today: string;
  /** The places to pick from, as the page's read listed them. */
  places: readonly string[];
  /** The families booked in the time (familiesBooked), or null when the bookings could not be read. */
  booked: number | null;
  /** The id of the time's date and hours, which the button changes the place of. */
  describedBy?: string;
  /** Read the times again. */
  onSaved: () => unknown;
}) {
  return (
    <PlaceChange
      id={`time-location-${time.id}`}
      read={time}
      stored={time.location_label}
      show={(label) => ({ text: label ?? SLOT_NOT_DECIDED, unset: label === null })}
      places={places}
      notDecided={SLOT_NOT_DECIDED}
      changeable={timePlaceOpen(time.block_date, today)}
      describedBy={describedBy}
      send={(label) => saveTimePlace(time.id, label)}
      afterSave={() => timePlaceSavedLine(booked)}
      onSaved={onSaved}
    />
  );
}
