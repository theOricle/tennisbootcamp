"use client";

import { useEffect, useRef } from "react";
import { FieldError, fieldA11y } from "@/components/ui/Input";
import {
  ADD_LOCATION,
  ADD_PLACE,
  LOCATION_LABEL,
  NEW_LOCATION_EXAMPLE,
  NEW_LOCATION_LABEL,
  listedPlace,
  withPlace,
  type PlaceDraft,
} from "@/lib/placeChoices";

// The one Location field in admin (backlog #72): a new group, new assessment
// times and a group's own page all use it. A list first, the browser's own
// (with its own arrow, as every admin select keeps): none decided, in the
// words families read, then the places (src/lib/placesDb.ts), then
// "+ Add a location", which shows one text field and puts the keyboard in it.
// Going back to the list hides that field. The form around it holds the
// draft and reads it with readPlace (src/lib/placeChoices.ts).

/** The admin forms' field look, with the red border a refused field takes. */
const CONTROL_CLASS =
  "w-full rounded-lg border border-white/35 bg-white/5 px-3 py-2.5 text-base text-white " +
  "placeholder:text-white/50 focus:border-[#B4E655]/60 focus:outline-none focus:ring-2 focus:ring-[#B4E655]/30 " +
  "aria-[invalid=true]:border-red-400";

const LABEL_CLASS = "mb-1 block text-xs text-white/60";
const OPTION_CLASS = "bg-[#061427]";

/** The id of the text field a Location field opens: where the form puts focus when it refuses what was typed. */
export function newLocationId(fieldId: string): string {
  return `${fieldId}-new`;
}

export function LocationField({
  id,
  places,
  notDecided,
  help,
  value,
  error,
  onChange,
}: {
  id: string;
  /** The places to pick from, in order. */
  places: readonly string[];
  /** The first choice: what families read while none is decided. */
  notDecided: string;
  /** Who sees the place, under the field. */
  help?: string;
  value: PlaceDraft;
  /** What is wrong with the typed location, from readPlace. */
  error?: string | null;
  onChange: (next: PlaceDraft) => void;
}) {
  const adding = value.choice === ADD_PLACE;
  // The chosen place stays listed, and selected, when a newer read of the
  // list leaves it out or spells it another way.
  const listed = adding ? places : withPlace(places, value.choice);
  const newId = newLocationId(id);
  const textRef = useRef<HTMLInputElement>(null);

  // Choosing "+ Add a location" puts the keyboard in the new field. A form
  // that reopens with it already chosen leaves the focus alone.
  const justChosen = useRef(false);
  useEffect(() => {
    if (!adding || !justChosen.current) return;
    justChosen.current = false;
    textRef.current?.focus();
  }, [adding]);

  return (
    <div>
      <label htmlFor={id} className={LABEL_CLASS}>
        {LOCATION_LABEL}
      </label>
      <select
        id={id}
        value={adding ? ADD_PLACE : listedPlace(listed, value.choice)}
        onChange={(e) => {
          justChosen.current = e.target.value === ADD_PLACE;
          onChange({ ...value, choice: e.target.value });
        }}
        aria-describedby={help ? `${id}-help` : undefined}
        className={CONTROL_CLASS}
      >
        <option value="" className={OPTION_CLASS}>
          {notDecided}
        </option>
        {listed.map((place) => (
          <option key={place} value={place} className={OPTION_CLASS}>
            {place}
          </option>
        ))}
        <option value={ADD_PLACE} className={OPTION_CLASS}>
          {ADD_LOCATION}
        </option>
      </select>
      {adding && (
        <div className="mt-3 space-y-1.5">
          <div>
            <label htmlFor={newId} className={LABEL_CLASS}>
              {NEW_LOCATION_LABEL}
            </label>
            <input
              ref={textRef}
              id={newId}
              type="text"
              value={value.typed}
              onChange={(e) => onChange({ ...value, typed: e.target.value })}
              placeholder={NEW_LOCATION_EXAMPLE}
              autoComplete="off"
              aria-required="true"
              className={CONTROL_CLASS}
              {...fieldA11y(newId, { error })}
            />
          </div>
          <FieldError fieldId={newId} message={error} />
        </div>
      )}
      {help && (
        <p id={`${id}-help`} className="mt-1 text-xs text-white/60">
          {help}
        </p>
      )}
    </div>
  );
}
