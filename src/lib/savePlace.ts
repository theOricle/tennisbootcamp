// Saving a place from an admin page (backlog #72, #125): a group's, from its
// own page, and an assessment time's, from /admin/assessments. The request,
// and what the coach reads after it. Pure and client-safe; `fetchImpl` is the
// browser's fetch on the page and a stand-in in the tests.

import type { Cohort } from "@/types/cohort";
import { PLACE_TO_BE_ANNOUNCED } from "@/content/locations";
import { transferIsWaiting } from "@/lib/adminDesk";
import { seatHeldOrPaid } from "@/lib/cohortOpening";
import { isCohortPublic, isCohortRenderable } from "@/lib/cohortVisibility";
import { blockHasPrice, isBootcampBlock } from "@/lib/groupBlocks";
import { placeSaveStep, type PlaceDraft } from "@/lib/placeChoices";

type Send = (
  url: string,
  init: { method: "POST" | "PATCH"; headers: Record<string, string>; body: string }
) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

/** What a save came to: stored, or refused in the server's words. */
export type PlaceSent = { ok: true } | { ok: false; error: string };

async function sendPlace(
  fetchImpl: Send,
  url: string,
  method: "POST" | "PATCH",
  body: Record<string, unknown>
): Promise<PlaceSent> {
  try {
    const res = await fetchImpl(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) return { ok: true };
    const { error } = ((await res.json().catch(() => null)) ?? {}) as { error?: unknown };
    return { ok: false, error: typeof error === "string" ? error : "That didn't save. Try again." };
  } catch {
    return { ok: false, error: "Network error. Try again." };
  }
}

/**
 * Store a group's place, or null for none decided, through the group page's
 * own `update` action. The place is all it sends, so no seat held or paid
 * stands in its way (it is no locked field: LOCKED_FIELDS,
 * src/lib/cohortOpening.ts). A refusal comes back in the server's words.
 */
export async function savePlace(cohortId: string, label: string | null, fetchImpl: Send = fetch): Promise<PlaceSent> {
  return sendPlace(fetchImpl, `/api/admin/cohorts/${cohortId}`, "POST", { action: "update", locationLabel: label });
}

/**
 * Store an assessment time's place, or null for none decided (backlog #125),
 * through the time's own route, the way a group's is stored: the place is all
 * it sends, so the time's date, hours and slots stay as they are.
 */
export async function saveTimePlace(blockId: string, label: string | null, fetchImpl: Send = fetch): Promise<PlaceSent> {
  return sendPlace(fetchImpl, `/api/assessment/admin/blocks/${blockId}`, "PATCH", { locationLabel: label });
}

/** Said to a screen reader once a save lands; on screen the new place shows. */
export const LOCATION_SAVED = "Location saved.";

/** What one press of Save came to (pressSave). */
export type PressedSave =
  | { step: "refuse"; error: string }
  | { step: "keep" }
  | { step: "failed"; error: string }
  | { step: "saved"; label: string | null; line: string | null };

/**
 * One press of Save on a place (PlaceChange, backlog #125): the field read as
 * placeSaveStep reads it, then the place sent only when it changes, and the
 * line who to tell worked out once it has landed. A place left as it was
 * sends nothing and leaves no line: opened on "newtonbrook, court 3" and saved
 * untouched, the stored note stays as typed. `sending` runs just before the
 * place is sent.
 */
export async function pressSave(
  draft: PlaceDraft,
  current: string | null | undefined,
  how: {
    send: (label: string | null) => Promise<PlaceSent>;
    afterSave: (label: string | null) => string | null;
    sending?: () => void;
  }
): Promise<PressedSave> {
  const next = placeSaveStep(draft, current);
  if (next.step !== "store") return next;
  how.sending?.();
  const sent = await how.send(next.label);
  if (!sent.ok) return { step: "failed", error: sent.error };
  return { step: "saved", label: next.label, line: how.afterSave(next.label) };
}

// ─── Who to tell, on a group ──────────────────────────────────────────────────

/** An invitation as a group's page reads it (cohort_invites): what telling its family needs. */
export type InviteSeat = {
  email: string | null;
  status: string | null;
  expires_at?: string | null;
  payment_method?: string | null;
};

/** A card payment as a group's page reads it (backlog #84). */
export type PaymentSeat = { contactEmail: string | null; status: string };

/**
 * Does anyone hold a spot in a group, or has anyone paid for one, on the
 * records its page read? Then a place saved on it comes with the line that
 * says who to tell (placeSavedLine, backlog #72). Any one of these is enough:
 * a seat paid (paidCount, every paid seat, invited or not); an invitation
 * held or paid, or a card payment paid (seatHeldOrPaid, the Back-to-draft
 * guard's rule, on what the page reads: no Sheet rows and no live holds); an
 * e-transfer awaiting receipt, its hold lapsed or not (transferIsWaiting, the
 * desk's rule: backlog #130).
 */
export function anySpotTaken(seats: {
  paidCount: number;
  invites: readonly InviteSeat[];
  payments?: readonly PaymentSeat[];
}): boolean {
  return (
    seats.paidCount > 0 ||
    seatHeldOrPaid({
      inviteStatuses: seats.invites.map((i) => i.status),
      enrollmentStatuses: (seats.payments ?? []).map((p) => p.status),
      sheetPaidRows: null,
    }) ||
    seats.invites.some(transferIsWaiting)
  );
}

/** Who a group's new place leaves the coach to tell: anyone signed up, and the families holding an invitation. */
export type WhoToTell = { signedUp: boolean; invited: number };

/** A family, by the email its invitations and payments go to. */
const familyOf = (email: string | null | undefined) => (email ?? "").trim().toLowerCase();

/** An invitation that still holds its spot at `now`: neither paid, declined nor lapsed, its hold still running. */
function holdsSpot(invite: InviteSeat, now: number): boolean {
  if (invite.status !== "invited") return false;
  const ends = Date.parse(invite.expires_at ?? "");
  return Number.isNaN(ends) || ends > now;
}

/**
 * Who the coach is to tell once a group's place is saved, from what its page
 * read (backlog #125). Signed up: a seat paid (by invitation, card or the
 * Sheet: paidCount) or an e-transfer sent and not yet marked received, its
 * hold running or lapsed (transferIsWaiting, the desk's rule: backlog #130).
 * Holding an invitation: an invitation still waiting on the family at `now`,
 * whose email named the place as it was. Each family counts once, by its
 * email, however many of its players are invited, and not at all when it has
 * signed up already: the line names it with those. A lapsed or declined
 * invitation with no e-transfer waiting is none.
 */
export function whoToTell(
  seats: { paidCount: number; invites: readonly InviteSeat[]; payments?: readonly PaymentSeat[] },
  now: number = Date.now()
): WhoToTell {
  const signedUp = new Set<string>();
  for (const invite of seats.invites) {
    if (invite.status === "paid" || transferIsWaiting(invite)) {
      signedUp.add(familyOf(invite.email));
    }
  }
  for (const payment of seats.payments ?? []) {
    if (payment.status === "paid") signedUp.add(familyOf(payment.contactEmail));
  }
  const invited = new Set<string>();
  for (const invite of seats.invites) {
    const family = familyOf(invite.email);
    if (family && holdsSpot(invite, now) && invite.payment_method !== "etransfer" && !signedUp.has(family)) {
      invited.add(family);
    }
  }
  return { signedUp: seats.paidCount > 0 || signedUp.size > 0, invited: invited.size };
}

/**
 * Where a place that was just saved shows now, for a group someone holds or
 * has paid a spot in, and that telling them is the coach's to do. Each page
 * is named only while it shows the group:
 *   - the card, while the site lists the group (isCohortPublic) and the
 *     group makes a card (groupCards: a bootcamp with a class and a price).
 *     Saving refreshes those pages (revalidateCohortPages);
 *   - the sign-up page, until the first class starts (isCohortRenderable).
 *     It reads the group afresh on every visit;
 *   - the dashboard of every family signed up for the group, in any status,
 *     read afresh too.
 * The update that saves the place sends no email, so the line names who to
 * tell (whoToTell): the signed-up families, and the families holding an
 * invitation, whose email named the place as it was (backlog #125).
 */
export function placeSavedLine(
  cohort: Cohort,
  label: string | null,
  who: WhoToTell = { signedUp: true, invited: 0 },
  when?: string
): string {
  const card = isCohortPublic(cohort, when) && isBootcampBlock(cohort) && blockHasPrice(cohort);
  const pages = card
    ? "The group's card, its sign-up page and signed-up families' dashboards"
    : isCohortRenderable(cohort, when)
      ? "The group's sign-up page and signed-up families' dashboards"
      : "Signed-up families' dashboards";
  const shows = label ? "the new location" : `"${PLACE_TO_BE_ANNOUNCED}"`;
  const invited = who.invited === 1 ? "the family holding an invitation" : `the ${who.invited} families holding an invitation`;
  const tell = who.invited === 0 ? "them" : who.signedUp ? `them and ${invited}` : invited;
  return `${pages} now show ${shows}. Nobody is emailed about it, so tell ${tell} yourself.`;
}

// ─── Who to tell, on an assessment time ───────────────────────────────────────

/** A booking as /admin/assessments reads it: what telling its family needs. */
export type BookingSeat = { block_id?: string | null; email: string | null; status: string };

/**
 * The families booked in one assessment time whose booking email has gone
 * out, so named the place as it was: a booking that is `booked`. A checkout
 * still pending is emailed when it is paid, with the place as it is then.
 * Each family once, by its email.
 */
export function familiesBooked(bookings: readonly BookingSeat[], blockId: string): number {
  return new Set(
    bookings
      .filter((b) => b.block_id === blockId && b.status === "booked")
      .map((b) => familyOf(b.email))
      .filter(Boolean)
  ).size;
}

/**
 * What the coach reads once an assessment time's place is saved (backlog
 * #125), or null when nobody is booked in it: the update emails nobody, so
 * the line names who to tell. `booked` is null when the bookings could not
 * be read, and the line then names anyone booked.
 */
export function timePlaceSavedLine(booked: number | null): string | null {
  if (booked === 0) return null;
  const who =
    booked === null
      ? "anyone booked in this block"
      : booked === 1
        ? "the family booked in this block"
        : `the ${booked} families booked in this block`;
  return `Nobody is emailed about the change, so tell ${who} yourself.`;
}
