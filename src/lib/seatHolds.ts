// A seat held while a person pays (backlog #87).
//
// Before, the seat count was capacity minus paid rows and nothing else, so two
// people at the last seat both passed the check and both could pay. Now the
// moment a person starts paying (card checkout, or "I've sent the
// e-transfer") a hold is taken for each of their players, and a hold counts
// against the group's seats until it is paid, its time runs out or the
// payment turns out to be a test. The group cards, the sign-up page and the
// payment routes all count with `seatsLeft` below.
//
// A hold is taken in one place, the database function claim_seat_holds
// (supabase/migrations/0014_seat_holds.sql), under a lock for the group.
// `planSeatClaim` is that function's rule in TypeScript: `npm test`
// (src/scripts/test-seats-and-counting.ts) drives it with rows in memory,
// and the page counts (`heldSeats`) read the same two tests of a row.
//
// Until the migration runs there is no table: every read answers "not set up"
// and the site counts and matches exactly as before.
//
// Pure and client-safe: no Supabase, Next or React import.

import { normalizeParticipantName } from "@/lib/participantInput";
import { sameChildName } from "@/lib/childName";

/** How long a card checkout holds its seats, as the sign-up page says it. */
export const CARD_HOLD_MINUTES = 30;

/**
 * Stripe is asked to close the checkout a minute after the stated time, and
 * the hold itself lasts a few minutes past that, so a payment can never land
 * on a seat whose hold has already run out.
 */
export const CARD_SESSION_MINUTES = CARD_HOLD_MINUTES + 1;
export const CARD_HOLD_ROW_MINUTES = CARD_HOLD_MINUTES + 5;

/**
 * A hold that was just paid still counts for this long. The paid row and the
 * hold are two records: a count that read the paid rows a moment before the
 * payment landed would otherwise see neither.
 */
export const PAID_ECHO_SECONDS = 60;

export type SeatHoldKind = "card" | "etransfer";
export type SeatHoldStatus = "held" | "paid" | "released";

/** A row of public.seat_holds. */
export type SeatHold = {
  id: string;
  cohort_id: string;
  email: string;
  seat_key: string;
  kind: SeatHoldKind;
  status: SeatHoldStatus;
  expires_at: string;
  paid_at?: string | null;
  credit_booking_id?: string | null;
  invite_id?: string | null;
};

/**
 * Which player a seat is for: the account's own player by id, else the typed
 * name (spaces and case aside). The same player paying again, by card after
 * an e-transfer or from a second tab, renews one hold instead of taking two.
 */
export function seatKey(player: { participantId?: string | null; name?: string | null }): string {
  const id = (player.participantId ?? "").trim();
  if (id) return `p:${id}`;
  return `n:${normalizeParticipantName(player.name)}`;
}

/**
 * One key per player on a payment, in order. Two typed players with the same
 * name (or none) are still two seats, so a repeat gets its place in the list.
 */
export function seatKeys(players: readonly { participantId?: string | null; name?: string | null }[]): string[] {
  const seen = new Map<string, number>();
  return players.map((p) => {
    const key = seatKey(p);
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return n === 1 ? key : `${key}#${n}`;
  });
}

/**
 * Whether a hold is a card checkout this family opened and has not paid
 * (backlog #122): under the sign-up's own block and email, still held, and
 * either a card hold as it stands or one this request's claim has just
 * renewed from one (`cardHoldIds`: the claim writes its own kind over the
 * card's, so the request names the holds it found as card holds).
 *
 * Such a hold says nothing about any written agreement. The claim of a card
 * checkout opened from an invitation's link ties the first seat's hold to
 * that invitation, and an e-transfer sign-up made afterwards, with the
 * children in another order or one more of them, used to read that tie as
 * the invitation's own agreement: the child who landed on the invitation was
 * quoted the $20 a brother's or sister's hold had reserved, the reservation
 * was refused, and "I've sent it" answered "the amount changed" until the
 * card's hold ran out.
 */
export function ownUnfinishedCardHold(
  hold: Pick<SeatHold, "id" | "cohort_id" | "email" | "kind" | "status">,
  own: { cohortId: string; email: string; cardHoldIds?: readonly string[] }
): boolean {
  if (hold.status !== "held") return false;
  if (hold.cohort_id !== own.cohortId || hold.email !== own.email.trim().toLowerCase()) return false;
  return hold.kind === "card" || (own.cardHoldIds ?? []).includes(hold.id);
}

/** Held, and its time has not run out. */
export function holdIsLive(hold: Pick<SeatHold, "status" | "expires_at">, now: Date): boolean {
  return hold.status === "held" && new Date(hold.expires_at).getTime() > now.getTime();
}

/** Counts against the group's seats: live, or paid within the last minute. */
export function holdCounts(hold: Pick<SeatHold, "status" | "expires_at" | "paid_at">, now: Date): boolean {
  if (holdIsLive(hold, now)) return true;
  if (hold.status !== "paid" || !hold.paid_at) return false;
  return new Date(hold.paid_at).getTime() > now.getTime() - PAID_ECHO_SECONDS * 1000;
}

/**
 * The seats of one group that holds take, as a page counts them. `exceptIds`
 * are the visitor's own holds (the cookie the payment routes set), so the
 * person who holds the last seat is not told the group is full.
 */
export function heldSeats(
  holds: readonly SeatHold[],
  cohortId: string,
  now: Date,
  exceptIds: readonly string[] = []
): number {
  return holds.filter((h) => h.cohort_id === cohortId && !exceptIds.includes(h.id) && holdCounts(h, now)).length;
}

/** The slice of an invitation the seat count reads. */
export type OpenInvitation = {
  id: string;
  cohort_id: string;
  email: string;
  status: string;
  expires_at: string;
  invited_at?: string | null;
  participant_id?: string | null;
  /** The typed player a seat names (migration 0014), when the row carries it. */
  player_name?: string | null;
  /** The name on file of the account's player it names, when the reader joined it. */
  participant_name?: string | null;
};

/** One invited player's held spot: every open invitation to the same email and player is this one spot. */
export type InvitedSpot = {
  id: string;
  ids: string[];
  email: string;
  /** The account's player the invitation names, or null. */
  participantId: string | null;
  invitedAt: string;
  /**
   * The seat keys of the player it names (seatKey): the account's player by
   * id and by the name on file, or the typed player by name. Empty when it
   * names nobody.
   */
  keys?: string[];
  /** It names nobody: sent to the email alone. */
  open?: boolean;
  /** The name on file of the account's player it names, when the reader joined it. */
  nameOnFile?: string | null;
};

/**
 * Whether a seat key is for the player an invited spot names (migration
 * 0019): one of the spot's own keys, or, for a spot that names an account's
 * player, a typed name that is that player's name on file typed another way
 * (sameChildName). The sign-up gate takes an edited name for the invited
 * child the same way (inviteServesPlayer), so the claim must too: with the
 * exact name alone, a family who edited the invited child's name and had no
 * link was refused her last seat. A spot that names a typed player is that
 * exact name's, as at the gate. public.same_child_name() is the same test
 * in the database function.
 */
export function spotIsFor(spot: InvitedSpot, seatKey: string): boolean {
  if ((spot.keys ?? []).includes(seatKey)) return true;
  if (!spot.participantId || !seatKey.startsWith("n:")) return false;
  return sameChildName(spot.nameOnFile, seatKey.slice(2));
}

/** A name as a seat key carries it, or null for none. */
function nameSeatKey(name: string | null | undefined): string | null {
  const n = normalizeParticipantName(name);
  return n ? `n:${n}` : null;
}

/**
 * The invited spots of one group, earliest first: an invitation still
 * invited and inside its hold holds a spot, since its player is told "Your
 * spot is held until …". It stops when the invitation lapses, is declined
 * or is paid (then the paid seat counts).
 *
 *   - One spot per player: a second invitation to the same email and player
 *     (a re-invite) is the same spot.
 *   - Not one a live hold is tied to (an e-transfer on its way): that seat
 *     is counted as the hold.
 *   - Not one whose family is paying by card right now: a live hold under
 *     the same email, tied to no invitation, stands for that email's
 *     earliest invited spot. `ignoreHold` leaves a claim's own holds out of
 *     that (they are renewed, not counted).
 *
 * `byChild` is the seat claim's rule since migration 0019 (backlog #129): a
 * family's hold stands for an invited spot only when it is for the player
 * that spot names, or the spot names nobody. Before, any hold under the
 * email stood for the email's earliest spot, so a sibling's checkout hid the
 * spot held for the invited child and another family could take it. A page
 * leaves it out and counts as it did.
 */
export function invitedSpots(
  invitations: readonly OpenInvitation[],
  holds: readonly SeatHold[],
  cohortId: string,
  now: Date,
  ignoreHold: (hold: SeatHold) => boolean = () => false,
  byChild = false
): InvitedSpot[] {
  const live = holds.filter((h) => h.cohort_id === cohortId && holdIsLive(h, now));
  const tied = new Set(live.filter((h) => h.invite_id).map((h) => h.invite_id as string));
  const groups = new Map<string, InvitedSpot>();
  for (const i of invitations) {
    if (i.cohort_id !== cohortId || i.status !== "invited") continue;
    if (new Date(i.expires_at).getTime() <= now.getTime() || tied.has(i.id)) continue;
    const email = i.email.trim().toLowerCase();
    const key = `${email}|${i.participant_id ?? ""}`;
    const at = i.invited_at ?? "";
    let g = groups.get(key);
    if (!g) {
      g = { id: i.id, ids: [i.id], email, participantId: i.participant_id ?? null, invitedAt: at, keys: [], open: false, nameOnFile: null };
      groups.set(key, g);
    } else {
      g.ids.push(i.id);
      if (at < g.invitedAt || (at === g.invitedAt && i.id < g.id)) {
        g.id = i.id;
        g.invitedAt = at;
      }
    }
    // Who the spot is for, as a seat key names a player.
    const named = i.participant_id
      ? [`p:${i.participant_id}`, nameSeatKey(i.participant_name)]
      : [nameSeatKey(i.player_name)];
    for (const k of named) if (k && !(g.keys as string[]).includes(k)) (g.keys as string[]).push(k);
    if (!i.participant_id && !nameSeatKey(i.player_name)) g.open = true;
    if (i.participant_id && !g.nameOnFile && (i.participant_name ?? "").trim()) g.nameOnFile = i.participant_name;
  }
  const byTime = (x: InvitedSpot, y: InvitedSpot) =>
    x.invitedAt === y.invitedAt ? x.id.localeCompare(y.id) : x.invitedAt.localeCompare(y.invitedAt);
  const spots = [...groups.values()].sort(byTime);
  if (byChild) {
    // A hold tied to no invitation stands for the spot of the player it is
    // for; one for a player no invitation names stands for the email's spot
    // that names nobody.
    const untied = live.filter((h) => !h.invite_id && !ignoreHold(h));
    const namesAPlayer = (h: SeatHold) =>
      spots.some((s) => s.email === h.email && s.participantId && spotIsFor(s, h.seat_key));
    return spots.filter(
      (spot) =>
        !untied.some(
          (h) => h.email === spot.email && (spotIsFor(spot, h.seat_key) || (Boolean(spot.open) && !namesAPlayer(h)))
        )
    );
  }
  // A card checkout under the same email is that email's earliest invited spot.
  const paying = new Map<string, number>();
  for (const h of live) {
    if (h.invite_id || ignoreHold(h)) continue;
    paying.set(h.email, (paying.get(h.email) ?? 0) + 1);
  }
  return spots.filter((spot) => {
    const n = paying.get(spot.email) ?? 0;
    if (n === 0) return true;
    paying.set(spot.email, n - 1);
    return false;
  });
}

/** Whose invitations are the asker's own: the links they hold, and their email. */
export type OwnInvitations = {
  inviteIds?: readonly string[];
  email?: string | null;
  /** How many spots under the email are theirs; left out, all of them (a page's view). */
  emailSeats?: number;
  /**
   * The players being paid for, as seat keys (the seat claim since migration
   * 0019, backlog #129). With it, a spot under the email is the asker's own
   * only when it is for one of these players or names nobody, and at most
   * one for each seat the link's own spot does not cover.
   */
  seatKeys?: readonly string[];
};

/**
 * How many invited spots count against the asker. Only as many as there is
 * room for, earliest first: invitations sent beyond the free seats hold
 * nothing, so they can never lock the earlier invited players out. Then the
 * asker's own are left out: the one whose link they hold, whatever email
 * they type, and those under their own email.
 */
export function invitedSeatsAgainst(spots: readonly InvitedSpot[], room: number, own: OwnInvitations = {}): number {
  const counted = spots.slice(0, Math.max(0, Math.floor(room)));
  const ids = own.inviteIds ?? [];
  const email = (own.email ?? "").trim().toLowerCase();
  const byLink = counted.filter((spot) => spot.ids.some((id) => ids.includes(id)));
  const keys = own.seatKeys;
  const byEmail = counted.filter(
    (spot) =>
      !byLink.includes(spot) &&
      email !== "" &&
      spot.email === email &&
      (!keys || (spot.open ?? true) || keys.some((k) => spotIsFor(spot, k)))
  );
  const emailSeats = keys
    ? Math.max(0, keys.length - byLink.length)
    : own.emailSeats === undefined
      ? byEmail.length
      : Math.max(0, own.emailSeats);
  return counted.length - byLink.length - Math.min(byEmail.length, emailSeats);
}

/**
 * What holds a group's seats, as a page reads it once and the count below
 * weighs it against the group's capacity and paid seats.
 */
export type HeldSeats = {
  /** Other people's seats held while they pay. */
  paying: number;
  /** The group's invited spots, earliest first (invitedSpots). */
  invited: readonly InvitedSpot[];
  /** The visitor's own invitations, never counted against them. */
  own?: OwnInvitations;
  /**
   * The group's paid seats by the database's own records (paidSeatList):
   * the count goes by the larger of this and the Sheet's paid rows, as the
   * seat claim does, so a card never shows a spot the claim refuses.
   */
  paidOnRecord?: number;
};

/** The seats a group has taken: paid, being paid for, and held for invited players. */
export function seatsTaken(input: { capacityMax: number; paidRows: number; held?: HeldSeats | number | null }): {
  paid: number;
  paying: number;
  invited: number;
} {
  const held = input.held;
  if (held == null || typeof held === "number") {
    return { paid: Math.max(0, input.paidRows), paying: Math.max(0, held ?? 0), invited: 0 };
  }
  const paid = Math.max(0, input.paidRows, held.paidOnRecord ?? 0);
  const paying = Math.max(0, held.paying);
  return { paid, paying, invited: invitedSeatsAgainst(held.invited, input.capacityMax - paid - paying, held.own) };
}

/** Seats left: capacity, minus paid seats, minus held seats. Never below zero. */
export function seatsLeft(input: { capacityMax: number; paidSeats: number; heldSeats?: number | null }): number {
  return Math.max(0, input.capacityMax - Math.max(0, input.paidSeats) - Math.max(0, input.heldSeats ?? 0));
}

export type SeatClaim = {
  cohortId: string;
  /** The contact email the payment carries. */
  email: string;
  kind: SeatHoldKind;
  /** One per player (seatKeys). */
  seatKeys: readonly string[];
  /** The assessment booking each player's $20 comes from, in the same order; null for none. */
  creditBookingIds?: readonly (string | null | undefined)[];
  capacityMax: number;
  /** The group's paid seats, as the caller counted them. */
  paidSeats: number;
  expiresAt: Date;
  /**
   * The invitations this payment claims: the one whose link the payer holds.
   * It is left out of the count whatever email they type, so an invited
   * player is never refused by their own invitation, and the first player's
   * hold is tied to it inside the claim, so the spot is counted once.
   */
  inviteIds?: readonly string[];
};

export type ClaimedSeat = { key: string; id: string; creditBookingId: string | null };

/** What stands in the way of a refused claim: an invited player's held spot, or someone paying. */
export type SeatBlocker = "invite" | "payment";

export type SeatClaimPlan =
  | { held: false; by: SeatBlocker; holds: SeatHold[] }
  | { held: true; holds: SeatHold[]; seats: ClaimedSeat[] };

/**
 * claim_seat_holds, step for step: free what ran out, count everyone else's
 * seats, and take a hold for each player only when all of them fit. A
 * player's own live hold is renewed, and keeps the $20 it had reserved when
 * the renewal names none. A $20 another open payment has reserved is not
 * given again: the seat is held without it. Answers the rows as they stand
 * after the claim.
 *
 * `invitations` are the group's invitations: each invited spot holds a seat
 * too (invitedSpots), only as many as there is room for, and never the
 * payer's own (invitedSeatsAgainst). `claim.paidSeats` is the paid
 * count the function settles on: the larger of the caller's and the
 * database's own, read inside the lock.
 *
 * A spot held for one child stays that child's (migration 0019, backlog
 * #129): of the spots under the payer's own email, only one that is for a
 * player on this payment, or that names nobody, is theirs. Before, any spot
 * under the email was, so with one seat left and held for an invited child,
 * a sibling under the same email took it. `rule: "0016"` is the function as
 * it stands until 0019 runs.
 */
export function planSeatClaim(
  holds: readonly SeatHold[],
  claim: SeatClaim,
  now: Date,
  newId: () => string,
  invitations: readonly OpenInvitation[] = [],
  rule: "0019" | "0016" = "0019"
): SeatClaimPlan {
  const email = claim.email.trim().toLowerCase();
  const credits = claim.creditBookingIds ?? [];
  const wanted = credits.filter((c): c is string => Boolean(c));
  const mine = (h: SeatHold, key: string) => h.cohort_id === claim.cohortId && h.email === email && h.seat_key === key;

  // Time ran out: those seats, and any $20 they reserved, are free again.
  const rows: SeatHold[] = holds.map((h) =>
    h.status === "held" &&
    new Date(h.expires_at).getTime() <= now.getTime() &&
    (h.cohort_id === claim.cohortId || (h.credit_booking_id != null && wanted.includes(h.credit_booking_id)))
      ? { ...h, status: "released" as const }
      : h
  );
  if (claim.seatKeys.length === 0) return { held: false, by: "payment", holds: rows };

  const others = rows.filter(
    (h) => h.cohort_id === claim.cohortId && holdCounts(h, now) && !(h.status === "held" && claim.seatKeys.some((k) => mine(h, k)))
  ).length;
  const paid = Math.max(0, claim.paidSeats);
  const renewed = (h: SeatHold) => claim.seatKeys.some((k) => mine(h, k));
  const byChild = rule === "0019";
  const spots = invitedSpots(invitations, rows, claim.cohortId, now, renewed, byChild);
  const byLink = spots.filter((spot) => spot.ids.some((id) => (claim.inviteIds ?? []).includes(id))).length;
  const invited = invitedSeatsAgainst(
    spots,
    claim.capacityMax - paid - others,
    byChild
      ? { inviteIds: claim.inviteIds, email, seatKeys: claim.seatKeys }
      : { inviteIds: claim.inviteIds, email, emailSeats: Math.max(0, claim.seatKeys.length - byLink) }
  );
  if (paid + others + invited + claim.seatKeys.length > claim.capacityMax) {
    return { held: false, by: invited > 0 ? "invite" : "payment", holds: rows };
  }

  const seats: ClaimedSeat[] = [];
  claim.seatKeys.forEach((key, i) => {
    // The invitation whose link the payer holds is tied to the first
    // player's hold as it is taken (backlog #108), never in a later write.
    const invite = i === 0 ? ((claim.inviteIds ?? [])[0] ?? null) : null;
    let credit = credits[i] ?? null;
    if (credit && rows.some((h) => h.status === "held" && h.credit_booking_id === credit && !mine(h, key))) {
      credit = null;
    }
    const at = rows.findIndex((h) => h.status === "held" && mine(h, key));
    if (at !== -1) {
      // A renewal that names no $20 keeps the one the hold had reserved
      // (backlog #108): a second "I've sent the e-transfer" frees nothing.
      rows[at] = {
        ...rows[at],
        kind: claim.kind,
        expires_at: claim.expiresAt.toISOString(),
        credit_booking_id: credit ?? rows[at].credit_booking_id ?? null,
        invite_id: invite ?? rows[at].invite_id ?? null,
      };
      seats.push({ key, id: rows[at].id, creditBookingId: credit });
      return;
    }
    const id = newId();
    rows.push({
      id,
      cohort_id: claim.cohortId,
      email,
      seat_key: key,
      kind: claim.kind,
      status: "held",
      expires_at: claim.expiresAt.toISOString(),
      paid_at: null,
      credit_booking_id: credit,
      invite_id: invite,
    });
    seats.push({ key, id, creditBookingId: credit });
  });
  return { held: true, holds: rows, seats };
}

/** The $20s that open payments have reserved, other than through the holds named. */
export function reservedCredits(holds: readonly SeatHold[], now: Date, exceptIds: readonly string[] = []): string[] {
  return [
    ...new Set(
      holds
        .filter((h) => holdIsLive(h, now) && h.credit_booking_id && !exceptIds.includes(h.id))
        .map((h) => h.credit_booking_id as string)
    ),
  ];
}

// ─── What the payment routes do with a claim ─────────────────────────────────

/** The store a claim goes through: the database (seatHoldsDb.ts), or rows in memory in `npm test`. */
export type SeatHoldStore = {
  /**
   * null: holds are not set up (the migration has not run). A claim that
   * could not be made for any other reason throws (backlog #110).
   */
  claim(claim: SeatClaim): Promise<{ held: false; by?: SeatBlocker } | { held: true; seats: ClaimedSeat[] } | null>;
};

export type SeatHoldOutcome =
  /** Not set up: the route goes on as it did before holds, on the paid count alone. */
  | { status: "off" }
  /**
   * The claim could not be made: the database answered with an error that is
   * not "not set up", or the store threw (backlog #110). Holds are set up, so
   * a payment that went on here would go on with no hold and no second look
   * at the cohort, as before holds existed. The route refuses it with its
   * records-unavailable line and gives the try back.
   */
  | { status: "failed" }
  /** Other people hold the seats this payment needs: refused before any money moves. */
  | { status: "taken"; by: SeatBlocker }
  | { status: "held"; seats: ClaimedSeat[] };

/**
 * Take the holds for one payment, before any row, coupon or Stripe session
 * exists. Only a store that answers "not set up" (null) is `off`: the
 * payment then goes on exactly as before holds existed. A store that throws
 * is `failed` (backlog #110): before, it counted as not set up too, so one
 * database error let a payment through with no hold at the last seat.
 */
export async function holdSeatsForPayment(store: SeatHoldStore, claim: SeatClaim): Promise<SeatHoldOutcome> {
  let answer: Awaited<ReturnType<SeatHoldStore["claim"]>>;
  try {
    answer = await store.claim(claim);
  } catch {
    return { status: "failed" };
  }
  if (answer === null) return { status: "off" };
  return answer.held ? { status: "held", seats: answer.seats } : { status: "taken", by: answer.by ?? "payment" };
}

/** A database answer that means "this table, column or function is not there yet". */
export function notSetUp(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  const code = error.code ?? "";
  // 42P01 undefined table, 42883 undefined function, 42703 undefined column;
  // PGRST202 / PGRST204 / PGRST205: the API does not know the function, column or table.
  if (["42P01", "42883", "42703", "PGRST202", "PGRST204", "PGRST205"].includes(code)) return true;
  return /seat_holds|claim_seat_holds|player_name/i.test(error.message ?? "") && /not (exist|find)|schema cache/i.test(error.message ?? "");
}

// ─── What the person paying is told ──────────────────────────────────────────

/** "48 hours", "1 hour". */
export function holdHoursLabel(hours: number): string {
  const h = Math.max(1, Math.round(hours));
  return h === 1 ? "1 hour" : `${h} hours`;
}

/** The slice of a block the hold wording reads: how it is paid, and how long an invitation or an e-transfer is waited for. */
export type HoldTerms = { paymentMode?: "card" | "etransfer" | null; inviteHoldHours?: number | null };

const isEtransfer = (block: HoldTerms) => (block.paymentMode ?? "card") === "etransfer";
const inviteHours = (block: HoldTerms) => holdHoursLabel(block.inviteHoldHours ?? 48);

/**
 * Why a spot is held, and the longest it can stay held, in one sentence
 * pair. An invited player's spot and an e-transfer on its way last as long
 * as an invitation does; a card checkout lasts as long as its hold row
 * (CARD_HOLD_ROW_MINUTES, a few minutes past the time the payer is told).
 */
function heldBecause(block: HoldTerms, by: SeatBlocker, spot: string): string {
  if (by === "invite") {
    return `${spot} is held for an invited player. If they don't take it, the spot opens again within ${inviteHours(block)}.`;
  }
  return isEtransfer(block)
    ? `${spot} is held while another player's e-transfer arrives. If it doesn't arrive, the spot opens again within ${inviteHours(block)}.`
    : `Someone else is paying for ${spot === "One" ? "one" : "the last spot in this group"}. If they don't finish, the spot opens again within ${CARD_HOLD_ROW_MINUTES} minutes.`;
}

/**
 * Sent back with a 409 when other people's held spots leave too few for this
 * payment: said before anything is created or any money moves, with when
 * the spot can come back and the way to reach a person.
 */
export function seatHeldError(block: HoldTerms, by: SeatBlocker = "payment"): string {
  return `There aren't enough open spots in this group right now. ${heldBecause(block, by, "One")} Try again then, or email info@tennisbootcamp.ca.`;
}

/** The sign-up page's heading when every open spot is held and none is paid for yet. */
export const SEAT_HELD_HEADING = "No open spots right now";

/** Under that heading: why, and when a spot can come back. */
export function seatHeldGateLine(block: HoldTerms, by: SeatBlocker = "payment"): string {
  return heldBecause(block, by, "The last spot in this group");
}

/**
 * What the coach reads when an invitation would go beyond the free seats:
 * who was not invited, why (no spot was free, or the players just invited
 * took the last of them: `freeSeats` is what was free before this batch),
 * and the step that is theirs to take. It is read after the batch, when no
 * spot is free any more, and a block's capacity cannot be changed from its
 * page, so it points to neither.
 */
export function inviteRoomRefusal(freeSeats: number, notInvited: readonly string[]): string {
  const free = Math.max(0, Math.floor(freeSeats));
  const who = `Not invited: ${notInvited.join(", ")}.`;
  const why =
    free === 0
      ? "This group has no free spots."
      : free === 1
        ? "The player you just invited took the last free spot."
        : `The ${free} players you just invited took the last free spots.`;
  return `${who} ${why} Invite ${notInvited.length === 1 ? "this player" : "them"} again when a spot opens.`;
}

/** Under "Continue to Payment" on a card group: how long the spot is held. */
export const CARD_HOLD_LINE = `Your spot is held for ${CARD_HOLD_MINUTES} minutes once you continue to payment.`;

/** On the e-transfer step: how long the spot is held once "I've sent the e-transfer" is chosen. */
export function etransferHoldLine(hours: number): string {
  return `Choose "I've sent the e-transfer" and your spot is held for ${holdHoursLabel(hours)}.`;
}

/** The same step for an invited player, whose invitation already names the time. */
export function etransferHoldUntilLine(deadline: string): string {
  return `Your spot is held until ${deadline}.`;
}

/**
 * The sign-up page's line on how long a spot is held, or null while holds
 * are not set up (the page then reads as it did). A card group says it under
 * "Continue to Payment"; an e-transfer group says it on the e-transfer step,
 * by the invitation's own deadline when the visitor holds one.
 */
export function signupHoldLine(input: {
  holdsOn: boolean;
  block: HoldTerms;
  /** An invited player's hold deadline, already in words ("Fri, Nov 27, 6pm"). */
  invitedUntil?: string | null;
}): string | null {
  if (!input.holdsOn) return null;
  if (!isEtransfer(input.block)) return CARD_HOLD_LINE;
  return input.invitedUntil
    ? etransferHoldUntilLine(input.invitedUntil)
    : etransferHoldLine(input.block.inviteHoldHours ?? 48);
}

// ─── The visitor's own holds (a cookie the payment routes set) ───────────────

export const SEAT_HOLD_COOKIE = "tb_seats";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The hold ids a cookie value names; anything that is not an id is dropped. */
export function holdIdsFromCookie(value: string | null | undefined): string[] {
  return (value ?? "")
    .split(".")
    .map((v) => v.trim())
    .filter((v) => UUID.test(v))
    .slice(0, 24);
}

/**
 * The cookie that tells this group's sign-up page which holds are the
 * visitor's own, so a person who comes back from a cancelled checkout is not
 * told their own held spot is taken. It names hold ids only, is scoped to the
 * one sign-up page and lasts as long as the hold does.
 */
export function seatHoldCookie(
  cohortId: string,
  holdIds: readonly string[],
  opts: { secure: boolean; maxAgeSeconds: number }
): {
  name: string;
  value: string;
  httpOnly: true;
  sameSite: "lax";
  secure: boolean;
  path: string;
  maxAge: number;
} {
  return {
    name: SEAT_HOLD_COOKIE,
    value: holdIds.filter((id) => UUID.test(id)).join("."),
    httpOnly: true,
    sameSite: "lax",
    secure: opts.secure,
    path: `/enroll/${cohortId}`,
    maxAge: Math.max(0, Math.floor(opts.maxAgeSeconds)),
  };
}

// ─── The coach releases an e-transfer spot early (backlog #108) ──────────────

/** On the invite's row, beside "Mark paid…": opens the confirm step. */
export const RELEASE_SPOT_BUTTON = "Release spot…";

/** The confirm step's two buttons. */
export const RELEASE_SPOT_CONFIRM = "Release spot";
export const RELEASE_SPOT_KEEP = "Keep held";

/**
 * What the coach reads before releasing: what changes now, what stays, and
 * that the family hears nothing from the site. `until` is when the hold
 * would have run out on its own, already in words, or null.
 */
export function releaseSpotLine(player: string, until: string | null): string {
  const who = player.trim() || "This player";
  const when = until ? `, instead of on ${until}` : "";
  return `${who}'s spot opens to other players now${when}. Their sign-up stays, and you can still mark it paid if the transfer arrives while a spot is free. The family is not emailed.`;
}

/** Refused: only an e-transfer spot that is still held can be released. */
export const RELEASE_SPOT_REFUSAL = "Only a spot still held for an e-transfer can be released. Refresh the page.";

// ─── What the e-transfer email says about the hold (backlog #108) ────────────

/**
 * When an e-transfer spot stops being held, as an ISO time, or null while
 * holds are not set up (the email then reads as it did before them).
 *
 * It is the hold's real end: the invitation's own time when that is still
 * ahead (the hold is set to run out with it, linkSeatHold), else the hold's
 * own time from the claim.
 */
export function etransferHeldUntil(input: {
  /** The seat hold's own end from the claim; null or left out: no hold was taken. */
  holdExpiresAt?: string | null;
  inviteExpiresAt?: string | null;
  now: Date;
}): string | null {
  const hold = input.holdExpiresAt ? new Date(input.holdExpiresAt).getTime() : NaN;
  if (Number.isNaN(hold)) return null;
  const invite = input.inviteExpiresAt ? new Date(input.inviteExpiresAt).getTime() : NaN;
  const until = !Number.isNaN(invite) && invite > input.now.getTime() ? invite : hold;
  return until > input.now.getTime() ? new Date(until).toISOString() : null;
}
