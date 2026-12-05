// Open a draft cohort to the public from its admin page, and take an open one
// back to draft while nobody holds a seat in it (backlog #95). Pure and
// client-safe: the admin API's guard and the cohort page's controls read the
// same rules, so the page offers a move only when the API would make it, and
// the API checks every request again before it writes.
//
//   draft → inviting   only when the cohort is public and its first class is
//                      still ahead in Toronto: the moment the site would list
//                      it (isCohortRenderable and isCohortPublic,
//                      src/lib/cohortVisibility.ts, read here, never changed).
//   inviting → draft   only while no seat is held or paid (seatHeldOrPaid).
//
// Every other request is refused with a plain line and writes nothing. The
// admin screens call `inviting` "Open" (src/lib/adminLabels.ts).

import type { Cohort } from "@/types/cohort";
import { isCohortRenderable } from "@/lib/cohortVisibility";

/** The two moves, by the admin API's action names. */
export const OPENING_MOVES = ["open", "back_to_draft"] as const;
export type OpeningMove = (typeof OPENING_MOVES)[number];

// ─── Seats ────────────────────────────────────────────────────────────────────

/**
 * The seat records one cohort holds, as the enrollment path writes them
 * (traced from /enroll/[cohortId], /api/checkout, /api/enroll/etransfer and
 * the Stripe webhook):
 *   - its cohort_invites rows. `invited` is a held spot: an invitation's
 *     hold, or an e-transfer the player says is on its way (the hold row
 *     recordEtransferIntent writes). `paid` is a seat paid for, by card or by
 *     an e-transfer the coach marked received;
 *   - its enrollments rows (Supabase), `paid` once a card payment settles or
 *     the coach marks an e-transfer received. A card payment on a public
 *     cohort with no invitation settles onto no invite, so this row is its
 *     record;
 *   - its rows on the Sheet's enrollments tab marked `paid`: the record the
 *     sign-up page's seat count reads (seatsFromSnapshot, src/lib/seatCount.ts);
 *   - its live seat holds (seat_holds, migration 0014): a family paying right
 *     now, by card or by e-transfer. A walk-in with no invitation leaves no
 *     invite and no paid row until the payment lands, so the hold is the only
 *     record of the seat while they pay (fix round 96b).
 * As the seat count reads them, none of these holds a seat: a test payment
 * (test_paid), a refund or a dispute, an expired or declined invite, or a
 * checkout that was never paid (pending).
 */
export type SeatRecords = {
  /** The status of each of the cohort's cohort_invites rows. */
  inviteStatuses: readonly (string | null | undefined)[];
  /** The status of each of the cohort's enrollments rows. */
  enrollmentStatuses: readonly (string | null | undefined)[];
  /**
   * The cohort's paid rows on the Sheet, or null when the Sheet isn't set up
   * (local development), where the sign-up page skips its seat count too.
   */
  sheetPaidRows: number | null;
  /**
   * The cohort's live seat holds: held and not run out, either kind. Left
   * out it counts none: the cohort page cannot read them and judges on the
   * rest, and the API reads them before it moves anything.
   */
  liveHolds?: number;
};

/** The invite statuses that hold a seat: a live hold, or paid. */
export const SEAT_INVITE_STATUSES: readonly string[] = ["invited", "paid"];
/** The enrollment row status that holds a seat. */
export const SEAT_ENROLLMENT_STATUSES: readonly string[] = ["paid"];

/** Does any record hold a seat, or show one paid for? */
export function seatHeldOrPaid(records: SeatRecords): boolean {
  return (
    records.inviteStatuses.some((s) => SEAT_INVITE_STATUSES.includes(s ?? "")) ||
    records.enrollmentStatuses.some((s) => SEAT_ENROLLMENT_STATUSES.includes(s ?? "")) ||
    (records.sheetPaidRows ?? 0) > 0 ||
    (records.liveHolds ?? 0) > 0
  );
}

// ─── The rules ────────────────────────────────────────────────────────────────

/**
 * Is the cohort's first class still ahead in Toronto? The site's own rule and
 * clock (isCohortRenderable), read as if the cohort were open. `when` is the
 * moment in Toronto, "YYYY-MM-DDTHH:MM"; left out, it is now.
 */
export function firstClassAhead(cohort: Cohort, when?: string): boolean {
  return isCohortRenderable({ ...cohort, dbStatus: "inviting" }, when);
}

/** The button that opens a draft, and the line under it. */
export const OPEN_BUTTON = "Open to the public";
export const OPEN_LINE = "A draft is hidden from the site. Once it's open, the site lists it until its first class.";
/** A private draft's line on its page, and the API's answer when asked to open one. */
export const PRIVATE_LINE = "A private cohort opens when you send its first invitation.";
/** The button that takes an open cohort back to draft. */
export const BACK_TO_DRAFT_BUTTON = "Back to draft";

/** What a refused move says, shown in the cohort page's status line. */
export const OPENING_ERRORS = {
  notFound: "Cohort not found.",
  notDraft: "Only a draft can open.",
  private: PRIVATE_LINE,
  started: "Its first class has started, so it can't open.",
  notOpen: "Only an open cohort can go back to draft.",
  seatTaken: "A player holds or has paid for a seat, so it can't go back to draft.",
  seatsUnread: "Couldn't check the seats. Try again.",
  // Back to draft looks at the seats again after its write (fix round 96b).
  // These two are for the rare case where a seat turned up, or the look
  // failed, and the cohort could not be put back to open: it is a draft, and
  // the coach is told so and what to do.
  seatTakenStillDraft: "A player took a seat while this cohort went back to draft. It's a draft now, so open it again.",
  seatsUnreadStillDraft: "Couldn't check the seats, and this cohort is a draft now. Open it again, then try once more.",
  // The line every other status change on the page gives when it loses the race.
  changed: "That cohort changed state — refresh and try again.",
  unknown: "Unknown action.",
} as const;

export type OpeningDecision =
  | { ok: true; from: "draft"; to: "inviting" }
  | { ok: true; from: "inviting"; to: "draft" }
  | { ok: false; error: string };

/**
 * May this cohort make this move now? Open: a public draft whose first class
 * is still ahead. Back to draft: an open cohort with no seat held or paid;
 * `seatHeldOrPaid` is read for that move only, and left out it counts as
 * held. Anything else is refused.
 */
export function decideOpening(input: {
  move: string;
  cohort: Cohort | null | undefined;
  seatHeldOrPaid?: boolean;
  when?: string;
}): OpeningDecision {
  const { move, cohort } = input;
  if (!cohort || !cohort.dbStatus) return { ok: false, error: OPENING_ERRORS.notFound };
  if (move === "open") {
    if (cohort.dbStatus !== "draft") return { ok: false, error: OPENING_ERRORS.notDraft };
    if (cohort.visibility !== "public") return { ok: false, error: OPENING_ERRORS.private };
    if (!firstClassAhead(cohort, input.when)) return { ok: false, error: OPENING_ERRORS.started };
    return { ok: true, from: "draft", to: "inviting" };
  }
  if (move === "back_to_draft") {
    if (cohort.dbStatus !== "inviting") return { ok: false, error: OPENING_ERRORS.notOpen };
    if (input.seatHeldOrPaid !== false) return { ok: false, error: OPENING_ERRORS.seatTaken };
    return { ok: true, from: "inviting", to: "draft" };
  }
  return { ok: false, error: OPENING_ERRORS.unknown };
}

/** The opening row on the cohort page: at most one per cohort. */
export type OpeningControl = "open" | "private" | "back_to_draft" | null;

/**
 * Which opening row the cohort page shows: "open" (the button and its line)
 * for a draft the API would open; "private" (the line alone) for a private
 * draft whose first class is still ahead; "back_to_draft" (the button) for an
 * open cohort the API would take back, judged on the records the page has
 * read; none for a draft whose first class has passed, or any other status.
 */
export function openingControl(cohort: Cohort, records: SeatRecords, when?: string): OpeningControl {
  if (decideOpening({ move: "open", cohort, when }).ok) return "open";
  if (cohort.dbStatus === "draft" && cohort.visibility === "private" && firstClassAhead(cohort, when)) {
    return "private";
  }
  if (decideOpening({ move: "back_to_draft", cohort, seatHeldOrPaid: seatHeldOrPaid(records), when }).ok) {
    return "back_to_draft";
  }
  return null;
}

// ─── The API's move ───────────────────────────────────────────────────────────

/** What the API's move reads and writes, passed in so the tests can run it on a fake store. */
export type OpeningStore = {
  readCohort: (id: string) => Promise<Cohort | null | undefined>;
  /** The cohort's seat records; null, or a throw, when one could not be read. */
  readSeatRecords: (cohort: Cohort) => Promise<SeatRecords | null>;
  /**
   * Compare-and-set: the cohort moves from `from` to `to` only while it still
   * reads `from`. `moved` is false when it no longer did.
   */
  setStatusIf: (id: string, from: string, to: string) => Promise<{ moved: boolean; error?: string }>;
  /** Mark the public pages that list cohorts stale. */
  revalidate: () => void;
};

export type OpeningResult = { ok: true; status: "inviting" | "draft" } | { ok: false; error: string };

/**
 * The admin API's two actions, "open" and "back_to_draft": read the cohort,
 * and for back_to_draft its seat records; decide; then one compare-and-set on
 * the status the decision allowed the move from, and the public pages
 * refresh. A refusal writes nothing.
 *
 * Back to draft then looks at the seats once more (fix round 96b). A family
 * may have reached payment between the read above and the write: their hold
 * did not exist when the seats were read. The payment routes read the cohort
 * again after their claim (closedSinceHold, src/lib/enrollGate.ts) and this
 * reads the seats again after its write, so whichever goes second sees the
 * other. A seat that turned up, or a look that failed, puts the cohort back
 * to the status it left (a compare-and-set from draft) and the move is
 * refused; both sides may refuse, and neither leaves a seat on a draft. A
 * cohort that could not be put back is reported as the draft it is, never as
 * a move that went through.
 */
export async function runOpeningMove(
  store: OpeningStore,
  input: { cohortId: string; move: string; when?: string }
): Promise<OpeningResult> {
  const cohort = await store.readCohort(input.cohortId);
  let held: boolean | undefined;
  if (input.move === "back_to_draft" && cohort?.dbStatus === "inviting") {
    const records = await store.readSeatRecords(cohort).catch(() => null);
    if (!records) return { ok: false, error: OPENING_ERRORS.seatsUnread };
    held = seatHeldOrPaid(records);
  }
  const decision = decideOpening({ move: input.move, cohort, seatHeldOrPaid: held, when: input.when });
  if (!decision.ok) return decision;
  const flip = await store.setStatusIf(input.cohortId, decision.from, decision.to);
  if (flip.error) return { ok: false, error: flip.error };
  if (!flip.moved) return { ok: false, error: OPENING_ERRORS.changed };
  if (decision.to === "draft") {
    const after = await store.readSeatRecords({ ...(cohort as Cohort), dbStatus: "draft" }).catch(() => null);
    if (!after || seatHeldOrPaid(after)) {
      const back = await store.setStatusIf(input.cohortId, "draft", decision.from);
      // The pages refresh either way: one built while the cohort read draft is stale.
      store.revalidate();
      if (back.error) {
        console.error(`Back to draft: cohort ${input.cohortId} could not be put back to ${decision.from}:`, back.error);
        return { ok: false, error: after ? OPENING_ERRORS.seatTakenStillDraft : OPENING_ERRORS.seatsUnreadStillDraft };
      }
      if (!back.moved) {
        // Something else moved it off draft meanwhile (an invitation opens a draft).
        console.error(`Back to draft: cohort ${input.cohortId} left draft before it could be put back.`);
        return { ok: false, error: OPENING_ERRORS.changed };
      }
      if (!after) console.error(`Back to draft: the seats of cohort ${input.cohortId} could not be read again; it was put back to ${decision.from}.`);
      return { ok: false, error: after ? OPENING_ERRORS.seatTaken : OPENING_ERRORS.seatsUnread };
    }
  }
  store.revalidate();
  return { ok: true, status: decision.to };
}

// ─── set_status ───────────────────────────────────────────────────────────────

/**
 * The statuses the API's set_status still sets, exactly as before: draft and
 * open move only through the two actions above, and a cohort is confirmed
 * when its paid players reach the minimum (or by Reopen cohort).
 */
export const DIRECT_STATUSES: readonly string[] = ["running", "completed", "cancelled"];
export const DIRECT_STATUS_ERROR = "That status can't be set directly.";

/** set_status's refusal for a status it doesn't set, else null. */
export function directStatusRefusal(status: string): string | null {
  return DIRECT_STATUSES.includes(status) ? null : DIRECT_STATUS_ERROR;
}

/**
 * The statuses each direct change may be made from: exactly what the cohort
 * page offers (fix round 96b). Mark running on a confirmed cohort; Mark
 * completed on a confirmed or running one; Cancel on any cohort not already
 * cancelled or completed. Before, set_status checked the new status alone,
 * so a direct request could mark an open cohort running or completed and
 * take it off the site under the families in it.
 */
export const DIRECT_STATUS_FROM: Record<string, readonly string[]> = {
  running: ["confirmed"],
  completed: ["confirmed", "running"],
  cancelled: ["draft", "inviting", "confirmed", "running"],
};

/** What a direct change from the wrong status says. The page never offers one, so its copy is stale. */
export const DIRECT_MOVE_ERRORS: Record<string, string> = {
  running: "Only a confirmed cohort can be marked running. Refresh the page.",
  completed: "Only a confirmed or running cohort can be marked completed. Refresh the page.",
  cancelled: "A cancelled or completed cohort can't be cancelled. Refresh the page.",
};

/** set_status's refusal for this change from this status, else null. */
export function directMoveRefusal(from: string | null | undefined, to: string): string | null {
  const refused = directStatusRefusal(to);
  if (refused) return refused;
  return DIRECT_STATUS_FROM[to].includes(from ?? "") ? null : DIRECT_MOVE_ERRORS[to];
}

/** What set_status reads and writes, passed in so the tests can run it on a fake store. */
export type DirectStatusStore = Pick<OpeningStore, "readCohort" | "setStatusIf" | "revalidate">;
export type DirectStatusResult = { ok: true; status: string } | { ok: false; error: string };

/**
 * The admin API's set_status: read the cohort, refuse a change the page
 * would not offer from the status it reads, then one compare-and-set on that
 * status, and the public pages refresh. A cohort that moved between the read
 * and the write is refused with the page's own line for a lost race, which
 * says to refresh. A refusal writes nothing.
 */
export async function runDirectStatus(
  store: DirectStatusStore,
  input: { cohortId: string; status: string }
): Promise<DirectStatusResult> {
  const unset = directStatusRefusal(input.status);
  if (unset) return { ok: false, error: unset };
  const cohort = await store.readCohort(input.cohortId);
  if (!cohort || !cohort.dbStatus) return { ok: false, error: OPENING_ERRORS.notFound };
  const refused = directMoveRefusal(cohort.dbStatus, input.status);
  if (refused) return { ok: false, error: refused };
  const flip = await store.setStatusIf(input.cohortId, cohort.dbStatus, input.status);
  if (flip.error) return { ok: false, error: flip.error };
  if (!flip.moved) return { ok: false, error: OPENING_ERRORS.changed };
  store.revalidate();
  return { ok: true, status: input.status };
}

// ─── Reopen a cancelled cohort (backlog #96) ──────────────────────────────────

/** What a refused reopen says, shown in the cohort page's status line. */
export const REOPEN_ERRORS = {
  notFound: OPENING_ERRORS.notFound,
  notCancelled: "Only a cancelled cohort can be reopened.",
  seatsUnread: "Couldn't check the seats, so this cohort is still cancelled. Try again.",
  changed: OPENING_ERRORS.changed,
} as const;

export type ReopenStatus = "confirmed" | "inviting" | "draft";

/**
 * The status a cancelled cohort returns to, read from the seats it holds:
 * confirmed when its paid seats meet the minimum; open when anyone was
 * invited, or any seat is held or paid (a card payment with no invitation
 * leaves an enrollment row and no invite, and a draft would hide the cohort
 * from the player who paid); else draft.
 */
export function reopenStatus(input: {
  paidSeats: number;
  capacityMin: number;
  records: SeatRecords;
}): ReopenStatus {
  if (input.paidSeats >= input.capacityMin) return "confirmed";
  if (input.records.inviteStatuses.length > 0 || seatHeldOrPaid(input.records)) return "inviting";
  return "draft";
}

/** What a reopen reads and writes, passed in so the tests can run it on a fake store. */
export type ReopenStore = Pick<OpeningStore, "readCohort" | "readSeatRecords" | "setStatusIf" | "revalidate"> & {
  /** The cohort's paid seats, as the minimum-to-run counts them. */
  paidSeats: (cohortId: string) => Promise<number>;
  /** Make the class dates of a cohort that comes back confirmed, if missing. */
  ensureSessions: (cohortId: string) => Promise<void>;
};

export type ReopenResult = { ok: true; status: ReopenStatus } | { ok: false; error: string };

/**
 * "Reopen cohort": read the cohort and its seat records, pick the status
 * (reopenStatus), then one compare-and-set from cancelled. Seat records that
 * can't be read refuse the reopen, and nothing is written. Nobody is emailed.
 */
export async function runReopen(store: ReopenStore, cohortId: string): Promise<ReopenResult> {
  const cohort = await store.readCohort(cohortId);
  if (!cohort || !cohort.dbStatus) return { ok: false, error: REOPEN_ERRORS.notFound };
  if (cohort.dbStatus !== "cancelled") return { ok: false, error: REOPEN_ERRORS.notCancelled };
  const records = await store.readSeatRecords(cohort).catch(() => null);
  if (!records) return { ok: false, error: REOPEN_ERRORS.seatsUnread };
  const status = reopenStatus({
    paidSeats: await store.paidSeats(cohortId),
    capacityMin: cohort.capacityMin,
    records,
  });
  const flip = await store.setStatusIf(cohortId, "cancelled", status);
  if (flip.error) return { ok: false, error: flip.error };
  if (!flip.moved) return { ok: false, error: REOPEN_ERRORS.changed };
  if (status === "confirmed") await store.ensureSessions(cohortId);
  store.revalidate();
  return { ok: true, status };
}

// ─── Edits while a seat is held or paid (backlog #96) ─────────────────────────

/**
 * What a player who holds or paid for a seat was shown, and so what the
 * admin's update no longer changes under them: whether the site lists the
 * cohort, its dates and its class days and times.
 */
export const LOCKED_FIELDS = ["visibility", "startDate", "weeks", "sessions"] as const;
export type LockedField = (typeof LOCKED_FIELDS)[number];

/** Each locked field as the refusal names it. */
export const LOCKED_FIELD_NAMES: Record<LockedField, string> = {
  visibility: "the visibility",
  startDate: "the start date",
  weeks: "the number of weeks",
  sessions: "the class days and times",
};

/** The locked fields an update may carry. A field left out, or null, is not sent. */
export type LockedEdit = {
  visibility?: string | null;
  startDate?: string | null;
  weeks?: number | string | null;
  sessions?: readonly { day?: unknown; start?: unknown; end?: unknown }[] | null;
};

/**
 * One class slot as a comparable word: its day and its times, each whole
 * after trimming. A time sent with seconds ("16:00:00") reads as its minute;
 * anything else after the minute is a change ("16:00 BC"), never cut off.
 */
function slotKey(slot: { day?: unknown; start?: unknown; end?: unknown }): string {
  const time = (t: unknown) => {
    const text = String(t ?? "").trim();
    return /^\d{1,2}:\d{2}:\d{2}$/.test(text) ? text.slice(0, -3) : text;
  };
  return `${String(slot?.day ?? "").trim()}|${time(slot?.start)}|${time(slot?.end)}`;
}

/** A typed value without the spaces around it; anything else as it is. */
function trimmed<T>(value: T): T {
  return (typeof value === "string" ? value.trim() : value) as T;
}

/**
 * The start date and the class slots as the admin's update stores them (fix
 * round 96b): trimmed, the way lockedChanges compares them, so a value the
 * guard read as "no change" is stored as the value already there. Before, a
 * day sent as "Sun " passed the guard, was saved with its space, and the
 * cohort then read back without that class day.
 */
export function storedStartDate<T>(startDate: T): T {
  return trimmed(startDate);
}
export function storedSlots<T>(sessions: T): T {
  if (!Array.isArray(sessions)) return sessions;
  return sessions.map((slot) =>
    slot && typeof slot === "object"
      ? { ...slot, day: trimmed(slot.day), start: trimmed(slot.start), end: trimmed(slot.end) }
      : slot
  ) as T;
}

/**
 * The locked fields this edit would change, in LOCKED_FIELDS order. A field
 * sent with its stored value is no change (the edit form may send every
 * field); the class slots are compared as a set, whatever their order. The
 * start date is compared whole after trimming: "2027-01-10 BC" is a change,
 * where its first ten characters alone read as none (fix round 96b).
 */
export function lockedChanges(stored: Cohort, edit: LockedEdit): LockedField[] {
  const changed: LockedField[] = [];
  if (edit.visibility != null && String(edit.visibility) !== (stored.visibility ?? "")) changed.push("visibility");
  if (edit.startDate != null && String(edit.startDate).trim() !== stored.startDate.trim()) {
    changed.push("startDate");
  }
  if (edit.weeks != null && Number(edit.weeks) !== stored.weeks) changed.push("weeks");
  if (edit.sessions != null) {
    const sent = Array.isArray(edit.sessions) ? edit.sessions.map(slotKey).sort() : null;
    const kept = stored.sessions.map(slotKey).sort();
    if (!sent || sent.join(",") !== kept.join(",")) changed.push("sessions");
  }
  return changed;
}

/** "a", "a and b", "a, b and c". */
function listed(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** What a refused edit says, shown where the cohort page shows a save that failed. */
export const EDIT_ERRORS = {
  notFound: OPENING_ERRORS.notFound,
  seatsUnread: "Couldn't check the seats, so nothing was saved. Try again.",
  locked: (fields: readonly LockedField[]) =>
    `A player holds or has paid for a seat, so ${listed(fields.map((f) => LOCKED_FIELD_NAMES[f]))} can't change. Nothing was saved. Undo that change and save again.`,
} as const;

/**
 * May this edit be saved? Null when it may; else the one line that refuses
 * it, and the caller writes nothing. An edit that changes no locked field is
 * never refused and reads no seat records, so a label or a location note
 * saves whatever the seats are. One that does is refused while any seat is
 * held or paid, and when the seat records can't be read.
 */
export async function editRefusal(input: {
  cohort: Cohort | null | undefined;
  edit: LockedEdit;
  readSeatRecords: (cohort: Cohort) => Promise<SeatRecords | null>;
}): Promise<string | null> {
  const sent = LOCKED_FIELDS.some((f) => input.edit[f] != null);
  if (!sent) return null;
  if (!input.cohort) return EDIT_ERRORS.notFound;
  const changed = lockedChanges(input.cohort, input.edit);
  if (changed.length === 0) return null;
  const records = await input.readSeatRecords(input.cohort).catch(() => null);
  if (!records) return EDIT_ERRORS.seatsUnread;
  return seatHeldOrPaid(records) ? EDIT_ERRORS.locked(changed) : null;
}

// ─── Mark paid on a draft (backlog #96) ───────────────────────────────────────

/**
 * The coach's "Mark paid" on a draft cohort: a draft is hidden from the site
 * and holds no seat, so it takes no payment. True for a public draft and a
 * private one, before its first class and after it: an invitation opens a
 * draft of either kind at any time, and the page shows the button only while
 * the button would open it (a public draft whose first class is still ahead;
 * fix round 96b).
 */
export const MARK_PAID_DRAFT_ERROR = `This cohort is a draft, so nothing was marked paid. Open it again first: send an invitation, or use “${OPEN_BUTTON}” if the page shows it.`;

/** Mark paid's line when the cohort, or its status, could not be read. */
export const MARK_PAID_UNREAD_ERROR = "Couldn't check the cohort, so nothing was marked paid. Try again.";

/**
 * Mark paid's refusal for this cohort, else null. A draft is refused, and so
 * is a cohort that could not be read: its status is not known, so it may be a
 * draft, and nothing is marked on a guess.
 */
export function markPaidRefusal(cohort: Pick<Cohort, "dbStatus"> | null | undefined): string | null {
  if (!cohort || !cohort.dbStatus) return MARK_PAID_UNREAD_ERROR;
  return cohort.dbStatus === "draft" ? MARK_PAID_DRAFT_ERROR : null;
}
