"use client";

import { useEffect, useRef, useState } from "react";
import type { Cohort } from "@/types/cohort";
import { placeForCohort, placeName } from "@/content/locations";
import { PinIcon } from "@/components/locations/LocationLine";
import { LocationField, newLocationId } from "@/components/admin/LocationField";
import { LiveStatus } from "@/components/ui/Input";
import {
  CHANGE_LOCATION,
  GROUP_NOT_DECIDED,
  LOCATION_LABEL,
  draftOfPlace,
  placeUnchanged,
  readPlace,
  withPlace,
  type PlaceDraft,
} from "@/lib/placeChoices";
import { LOCATION_SAVED, placeSavedLine, savePlace } from "@/lib/savePlace";

// The place in the header of a group's admin page, and the way to change it
// (backlog #72): the new-group form's own Location field, with Save and
// Cancel (savePlace, src/lib/savePlace.ts). It works whatever the group's
// status or seats are, but for a cancelled or completed group, which shows
// its place with no button.

const FIELD_ID = "cohort-location";
const CHANGE_ID = "cohort-location-change";
const SAVE_ID = "cohort-location-save";

const QUIET_BUTTON =
  "min-h-[44px] rounded-full border border-white/20 px-4 text-sm font-semibold text-white/70 transition hover:border-[#B4E655]/50 hover:text-white";

export function CohortLocation({
  cohort,
  places,
  spotTaken,
  onSaved,
}: {
  cohort: Cohort;
  /** The places to pick from, as the page's read listed them. */
  places: readonly string[];
  /** Does anyone hold a spot, or has anyone paid for one? A save then says who to tell. */
  spotTaken: boolean;
  /** Read the group again. */
  onSaved: () => unknown;
}) {
  // The field while it is open, or null: the place and its button alone.
  const [draft, setDraft] = useState<PlaceDraft | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // What the last save stored, with the read of the group it was made on: it
  // shows until the next read arrives, so a refresh that fails never leaves
  // the old place beside the line that says the new one shows.
  const [saved, setSaved] = useState<{ label: string | null; on: Cohort } | null>(null);
  const [justSaved, setJustSaved] = useState(false);

  // The button gives way to the field, and the field to the button: the
  // keyboard goes along, once the next one is on the page.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (!focusNext.current) return;
    document.getElementById(focusNext.current)?.focus();
    focusNext.current = null;
  });

  const label = saved?.on === cohort ? saved.label : cohort.locationId.trim() || null;
  const place = placeForCohort({ locationId: label ?? "" });
  const listed = withPlace(places, label);
  const ended = cohort.dbStatus === "cancelled" || cohort.dbStatus === "completed";
  const tell = justSaved && spotTaken && !ended;

  function open() {
    setDraft(draftOfPlace(listed, label));
    setFieldError(null);
    setSaveError(null);
    setJustSaved(false);
    focusNext.current = FIELD_ID;
  }

  function close() {
    setDraft(null);
    focusNext.current = CHANGE_ID;
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!draft || busy) return;
    const next = readPlace(draft);
    if (!next.ok) {
      setFieldError(next.error);
      document.getElementById(newLocationId(FIELD_ID))?.focus();
      return;
    }
    if (placeUnchanged(draft, next.label, label)) {
      close();
      return;
    }
    setBusy(true);
    setSaveError(null);
    const result = await savePlace(cohort.id, next.label);
    setBusy(false);
    if (!result.ok) {
      setSaveError(result.error);
      focusNext.current = SAVE_ID;
      return;
    }
    setSaved({ label: next.label, on: cohort });
    setJustSaved(true);
    close();
    void onSaved();
  }

  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <p className={`flex min-w-0 items-start gap-2 text-sm ${place.kind === "unset" ? "text-white/60" : "text-white"}`}>
          <PinIcon className="mt-0.5 h-4 w-4 shrink-0 text-[#B4E655]" />
          <span className="min-w-0 break-words">
            <span className="sr-only">{LOCATION_LABEL}: </span>
            {placeName(place)}
          </span>
        </p>
        {!draft && !ended && (
          <button id={CHANGE_ID} type="button" onClick={open} className={QUIET_BUTTON}>
            {CHANGE_LOCATION}
          </button>
        )}
      </div>
      {draft && !ended && (
        <form onSubmit={save} className="space-y-3 rounded-xl border border-white/10 bg-white/5 p-4">
          <LocationField
            id={FIELD_ID}
            places={listed}
            notDecided={GROUP_NOT_DECIDED}
            value={draft}
            error={fieldError}
            onChange={(changed) => {
              setDraft(changed);
              setFieldError(null);
            }}
          />
          {saveError && (
            <p role="alert" className="text-sm text-red-300">
              {saveError}
            </p>
          )}
          <div className="flex gap-2">
            <button
              id={SAVE_ID}
              type="submit"
              disabled={busy}
              className="min-h-[44px] flex-1 rounded-full bg-[#B4E655] px-4 py-2 text-sm font-semibold text-[#061427] transition hover:brightness-110 disabled:opacity-40"
            >
              {busy ? "Saving…" : "Save"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={close}
              className="min-h-[44px] rounded-full border border-white/20 px-4 py-2 text-sm font-semibold text-white/70 hover:text-white disabled:opacity-40"
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      <LiveStatus
        message={tell ? placeSavedLine(cohort, label) : justSaved ? LOCATION_SAVED : ""}
        visible={tell}
        className="rounded-lg border border-yellow-400/30 bg-yellow-400/10 px-3 py-2 text-sm text-yellow-200"
      />
    </div>
  );
}
