"use client";

import { useEffect, useRef, useState } from "react";
import { PinIcon } from "@/components/locations/LocationLine";
import { LocationField, newLocationId } from "@/components/admin/LocationField";
import { LiveStatus } from "@/components/ui/Input";
import { FOCUS_RING } from "@/components/ui/focus";
import { CHANGE_LOCATION, LOCATION_LABEL, draftOfPlace, withPlace, type PlaceDraft } from "@/lib/placeChoices";
import { LOCATION_SAVED, pressSave, type PlaceSent } from "@/lib/savePlace";

// A place on an admin page, and the way to change it (backlog #72, #125): the
// place, then "Change location", which opens the one Location field with Save
// and Cancel. A group's page (CohortLocation) and each assessment time on
// /admin/assessments (TimeLocation) draw it, so both change a place the same
// way. Save sends the place only when it changes (pressSave); once it lands,
// the line the page gives says who to tell, and a screen reader hears that it
// saved either way. Where the place can no longer change, it shows with no
// button.

const QUIET_BUTTON = `min-h-[44px] rounded-full border border-white/20 px-4 text-sm font-semibold text-white/70 transition hover:border-[#B4E655]/50 hover:text-white disabled:opacity-40 ${FOCUS_RING}`;
const LIME_BUTTON = `min-h-[44px] flex-1 rounded-full bg-[#B4E655] px-4 text-sm font-semibold text-[#061427] transition hover:brightness-110 disabled:opacity-40 ${FOCUS_RING}`;

export function PlaceChange<Read>({
  id,
  read,
  stored,
  show,
  places,
  notDecided,
  changeable,
  describedBy,
  send,
  afterSave,
  onSaved,
}: {
  /** The field's id; its button and its Save take it as their start. */
  id: string;
  /** The row as last read: a save's place shows until a newer read of it arrives. */
  read: Read;
  /** The place stored on that row. */
  stored: string | null | undefined;
  /** What the page shows for a place, and whether that is none decided (drawn quieter). */
  show: (label: string | null) => { text: string; unset: boolean };
  /** The places to pick from, as the page's read listed them. */
  places: readonly string[];
  /** The list's first choice: what families read while none is decided. */
  notDecided: string;
  /** Can the place still change? Then "Change location" shows. */
  changeable: boolean;
  /** The id of the line that says whose place the button changes, on a page with several. */
  describedBy?: string;
  /** Store the place, or null for none decided. */
  send: (label: string | null) => Promise<PlaceSent>;
  /** The line a save leaves, worked out as it lands: who to tell, or null when there is nobody. */
  afterSave: (label: string | null) => string | null;
  /** Read the row again. */
  onSaved: () => unknown;
}) {
  const changeId = `${id}-change`;
  const saveId = `${id}-save`;
  // The field while it is open, or null: the place and its button alone.
  const [draft, setDraft] = useState<PlaceDraft | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // What the last save stored, with the read it was made on: it shows until
  // the next read arrives, so a refresh that fails never leaves the old place
  // beside the line that says the new one shows.
  const [saved, setSaved] = useState<{ label: string | null; on: Read } | null>(null);
  // The line the last save left (who to tell, or null), and whether a save
  // has just landed.
  const [line, setLine] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);

  // The button gives way to the field, and the field to the button: the
  // keyboard goes along, once the next one is on the page.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (!focusNext.current) return;
    document.getElementById(focusNext.current)?.focus();
    focusNext.current = null;
  });

  const label = saved?.on === read ? saved.label : (stored ?? "").trim() || null;
  const shown = show(label);
  const listed = withPlace(places, label);
  const tell = justSaved && line !== null && changeable;

  function open() {
    setDraft(draftOfPlace(listed, label));
    setFieldError(null);
    setSaveError(null);
    setJustSaved(false);
    setLine(null);
    focusNext.current = id;
  }

  function close() {
    setDraft(null);
    focusNext.current = changeId;
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!draft || busy) return;
    const done = await pressSave(draft, label, {
      send,
      afterSave,
      sending: () => {
        setBusy(true);
        setSaveError(null);
      },
    });
    setBusy(false);
    if (done.step === "refuse") {
      setFieldError(done.error);
      document.getElementById(newLocationId(id))?.focus();
      return;
    }
    // Saving would have left the place as it is: nothing was sent, and no line.
    if (done.step === "keep") {
      close();
      return;
    }
    if (done.step === "failed") {
      setSaveError(done.error);
      focusNext.current = saveId;
      return;
    }
    setSaved({ label: done.label, on: read });
    setLine(done.line);
    setJustSaved(true);
    close();
    void onSaved();
  }

  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className={`flex min-w-0 items-start gap-2 text-sm ${shown.unset ? "text-white/60" : "text-white"}`}>
          <PinIcon className="mt-0.5 h-4 w-4 shrink-0 text-[#B4E655]" />
          <span className="min-w-0 break-words">
            <span className="sr-only">{LOCATION_LABEL}: </span>
            {shown.text}
          </span>
        </p>
        {!draft && changeable && (
          <button id={changeId} type="button" onClick={open} aria-describedby={describedBy} className={QUIET_BUTTON}>
            {CHANGE_LOCATION}
          </button>
        )}
      </div>
      {draft && changeable && (
        <form onSubmit={save} className="space-y-3 rounded-xl border border-white/10 bg-white/5 p-4">
          <LocationField
            id={id}
            places={listed}
            notDecided={notDecided}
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
            <button id={saveId} type="submit" disabled={busy} className={LIME_BUTTON}>
              {busy ? "Saving…" : "Save"}
            </button>
            <button type="button" disabled={busy} onClick={close} className={QUIET_BUTTON}>
              Cancel
            </button>
          </div>
        </form>
      )}
      <LiveStatus
        message={tell ? (line ?? "") : justSaved ? LOCATION_SAVED : ""}
        visible={tell}
        className="rounded-lg border border-yellow-400/30 bg-yellow-400/10 px-3 py-2 text-sm text-yellow-200"
      />
    </div>
  );
}
