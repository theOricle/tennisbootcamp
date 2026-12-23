// Whose $20 is whose once a sign-up has been recorded (backlog #127).
//
// The written agreement states one amount for each child: the price, or the
// price with a $20 assessment credit off. This is the one rule that keeps
// every later figure at that amount (the dashboard, the coach's screen, the
// receipt, a second "I've sent it"), whatever happens to a sibling's
// sign-up in between.
//
// What the agreement said is read from the seat hold the sign-up left: tied
// to the child's invitation, it names the $20 the amount took off, or none.
//
//   - A child who agreed to the full price stays at the full price. A $20
//     that turns up later (a sibling's spot lapses or is released) is never
//     theirs: it would put the amount below their agreement.
//   - A child who agreed to $20 off keeps that $20 for as long as their
//     sign-up still shows as pending, even once the hold's own time has run
//     out. A $20 withdrawn from a sibling changes that sibling's amount only.
//   - A sign-up that has lapsed or been released holds nothing. If its
//     transfer arrives late it gets its $20 only when no pending child has
//     taken it in the meantime.
//   - Two sign-ups that have both lapsed, each with an agreement that took
//     the same $20 off (the second was made after the first lapsed), are
//     each shown the amount their own agreement states (backlog #129). The
//     one whose transfer arrives is marked paid at that amount, and the $20
//     is then used. Before, the $20 was ranked to the newer of the two, so
//     the older one's late transfer read the full price against an
//     agreement that said $20 off.
//   - An invitation with no sign-up yet has no agreement: it is weighed from
//     what the others leave, earliest first, as before.
//   - The same child with two such lapsed sign-ups, both paid late (backlog
//     #132): the first payment uses the $20, and the second is still marked
//     paid at the amount its own agreement states (agreementQuotedAgain).
//     The $20 is used once and reserved for nobody; the coach is told that
//     it was quoted on two agreements, and decides. Before, the second
//     receipt read the full price against an agreement that said $20 off.
//
// Every child is weighed in one order, so no two are ever shown the same
// $20. Pure: the reads are in src/lib/cohortActions.ts (inviteCredit), and
// they fail closed: a read that fails is an error there, never a guess.

import { decideCredits, type CreditBooking, type SeatCredit } from "@/lib/creditRules";

/** A read the credit rule needs has failed: no amount is worked out on a guess. */
export class CreditRecordsUnavailable extends Error {
  constructor(what: string) {
    super(`Credit records unavailable: ${what}`);
    this.name = "CreditRecordsUnavailable";
  }
}

/** One unpaid invitation of an account, as the rule reads it. */
export type CreditRow = {
  id: string;
  participantId: string | null;
  status: string;
  invitedAt: string;
  expiresAt: string;
  /** "I've sent it" was recorded for it: its amount is an agreement's. */
  recorded: boolean;
};

/** The slice of a seat hold the rule reads. */
export type CreditHold = {
  id: string;
  invite_id?: string | null;
  status: string;
  expires_at: string;
  paid_at?: string | null;
  credit_booking_id?: string | null;
};

const isLive = (hold: CreditHold, now: Date) =>
  hold.status === "held" && new Date(hold.expires_at).getTime() > now.getTime();

/** Paid while its time was still running: it kept what it had reserved. */
const paidWhileLive = (hold: CreditHold) =>
  hold.status === "paid" &&
  Boolean(hold.paid_at) &&
  new Date(hold.paid_at as string).getTime() < new Date(hold.expires_at).getTime();

/** Still shows as pending: invited, and the invitation's own time has not run out. */
export function rowIsPending(row: Pick<CreditRow, "status" | "expiresAt">, now: Date): boolean {
  return row.status === "invited" && new Date(row.expiresAt).getTime() > now.getTime();
}

/**
 * The hold that carries a row's agreement: its live one, else the one that
 * was paid while live, else the latest tied to it (`holds` come oldest
 * first). `pendingHoldId` is a hold a request in progress has just taken and
 * not yet settled: while it names no $20 it says nothing about the
 * agreement, so it is passed over.
 */
export function agreementHoldOf(
  rowId: string,
  holds: readonly CreditHold[],
  now: Date,
  pendingHoldId?: string | null
): { hold: CreditHold; live: boolean } | null {
  const tied = holds.filter(
    (h) => h.invite_id === rowId && !(pendingHoldId && h.id === pendingHoldId && !h.credit_booking_id)
  );
  const live = tied.find((h) => isLive(h, now)) ?? tied.find(paidWhileLive);
  if (live) return { hold: live, live: true };
  const last = tied[tied.length - 1];
  return last ? { hold: last, live: false } : null;
}

/**
 * The $20 one invitation's amount takes off, or null.
 *
 * `others` are the account's other unpaid invitations (not the ones earlier
 * players on the same request landed on: their $20s are in `claimed`).
 * `holds` are the holds tied to any of them or to the target, oldest first.
 * `liveCreditHolds` are every live hold that names a $20, whoever's it is,
 * without the caller's own untied seats. `bookings` are the $20s this
 * account and these players can reach that are still unused.
 */
export function creditForInvite(input: {
  target: CreditRow;
  others: readonly CreditRow[];
  holds: readonly CreditHold[];
  liveCreditHolds: readonly CreditHold[];
  bookings: readonly CreditBooking[];
  accountId: string | null;
  claimed?: Iterable<string>;
  now: Date;
  pendingHoldId?: string | null;
}): SeatCredit | null {
  const { target, now } = input;
  const tier = (row: CreditRow) => (rowIsPending(row, now) ? 0 : row.recorded ? 1 : 2);
  const order = [...input.others.filter((row) => row.id !== target.id), target].sort((a, b) => {
    if (tier(a) !== tier(b)) return tier(a) - tier(b);
    const byTime = a.invitedAt === b.invitedAt ? a.id.localeCompare(b.id) : a.invitedAt.localeCompare(b.invitedAt);
    // Pending rows in the order they were made. Among rows that have lapsed
    // or been released, the newest first, for a $20 none of their
    // agreements names. One an agreement names follows that agreement,
    // whatever the order (below).
    return tier(a) === 0 ? byTime : -byTime;
  });
  const ids = new Set(order.map((row) => row.id));
  const agreements = new Map(
    order.map((row) => [row.id, agreementHoldOf(row.id, input.holds, now, row.id === target.id ? input.pendingHoldId : null)])
  );

  // The $20s that are somebody's already. A live hold's is its own row's, or
  // (tied to nothing here) an open payment's elsewhere. A pending child's
  // agreement keeps the one it names after the hold's time, too.
  const keptBy = new Map<string, string>();
  for (const hold of input.liveCreditHolds) {
    const booking = hold.credit_booking_id;
    if (!booking || keptBy.has(booking)) continue;
    keptBy.set(booking, hold.invite_id && ids.has(hold.invite_id) ? hold.invite_id : "~elsewhere");
  }
  for (const row of order) {
    const booking = agreements.get(row.id)?.live ? agreements.get(row.id)?.hold.credit_booking_id : null;
    if (booking && !keptBy.has(booking)) keptBy.set(booking, row.id);
  }
  for (const row of order) {
    const agreement = agreements.get(row.id);
    const booking = agreement?.hold.credit_booking_id;
    if (!booking || !row.recorded || tier(row) !== 0 || keptBy.has(booking)) continue;
    keptBy.set(booking, row.id);
  }

  const taken = new Set<string>(input.claimed ?? []);
  // The $20s that lapsed sign-ups have by their own agreements. One of them
  // stays open to another lapsed sign-up whose agreement names it too: the
  // $20 follows the agreement that quoted it, so whichever of the two is
  // paid, its receipt is its agreement's amount. To every other row it is
  // taken.
  const byLapsedAgreement = new Set<string>();
  for (const row of order) {
    const agreement = agreements.get(row.id) ?? null;
    let credit: SeatCredit | null = null;
    // Agreed at the full price: no $20, now or later.
    const fullPrice = row.recorded && agreement !== null && !agreement.hold.credit_booking_id;
    if (!fullPrice) {
      const named = agreement && (row.recorded || agreement.live) ? (agreement.hold.credit_booking_id ?? null) : null;
      const blocked = new Set(taken);
      for (const [booking, keeper] of keptBy) if (keeper !== row.id) blocked.add(booking);
      for (const booking of byLapsedAgreement) if (!(tier(row) === 1 && booking === named)) blocked.add(booking);
      const weigh = (bookings: readonly CreditBooking[], without: Iterable<string> = blocked) =>
        decideCredits({ accountId: input.accountId, seats: [row.participantId], bookings, claimed: without })[0] ?? null;
      // The $20 its agreement names first, while it still stands: one that
      // is kept for this row is its own whatever else was counted as taken
      // (a caller counts every reserved $20 as taken), and one it merely
      // names is its own while nobody else has it.
      if (named) {
        const own = input.bookings.filter((b) => b.id === named);
        credit = keptBy.get(named) === row.id ? weigh(own, []) : weigh(own);
      }
      credit ??= weigh(input.bookings);
    }
    if (row.id === target.id) return credit;
    if (!credit) continue;
    const ownAgreements =
      tier(row) === 1 && row.recorded && (agreements.get(row.id)?.hold.credit_booking_id ?? null) === credit.bookingId;
    if (ownAgreements) byLapsedAgreement.add(credit.bookingId);
    else taken.add(credit.bookingId);
  }
  return null;
}

/** One of the account's paid invitations, as agreementQuotedAgain reads it. */
export type PaidCreditRow = {
  id: string;
  participantId: string | null;
  paidAt: string | null;
  expiresAt: string | null;
  /** The $20 the row says its payment used (migration 0018), when it names one. */
  creditBookingId: string | null;
};

/**
 * The $20 a late payment's own agreement quoted, when the same child's
 * other lapsed sign-up, paid late too, has already used it (backlog #132).
 * Null in every other case, and it is asked only once creditForInvite has
 * found no $20 for the row.
 *
 * All of these, read from the records:
 *   - the row's sign-up was recorded and has lapsed (it no longer shows as
 *     pending), and the hold that carries its agreement names a $20;
 *   - another paid invitation of the account is for the same player, by the
 *     player's id;
 *   - that one was marked paid after its own time had run out, so both were
 *     lapsed when the first was paid (a child paid while still pending took
 *     the $20 by the rule above, and this row then stays at the full price);
 *   - its payment used that same $20, and its own agreement named it.
 *
 * The answer is this row's own agreement's $20 and the invitation that
 * used it first. Nothing is reserved or marked used by this: the caller
 * states the amount, and tells the coach.
 */
export function agreementQuotedAgain(input: {
  /** The row as it stood before the mark. */
  target: CreditRow;
  paid: readonly PaidCreditRow[];
  /** The holds tied to the row or to any of `paid`, oldest first. */
  holds: readonly CreditHold[];
  now: Date;
}): { bookingId: string; firstInviteId: string } | null {
  const { target, now } = input;
  const player = (target.participantId ?? "").trim();
  if (!player || !target.recorded || rowIsPending(target, now)) return null;
  const agreement = agreementHoldOf(target.id, input.holds, now);
  const booking = agreement && !agreement.live ? (agreement.hold.credit_booking_id ?? "").trim() : "";
  if (!booking) return null;
  const paidLate = (row: PaidCreditRow) =>
    Boolean(row.paidAt && row.expiresAt) &&
    new Date(row.paidAt as string).getTime() >= new Date(row.expiresAt as string).getTime();
  const first = input.paid.find((row) => {
    if (row.id === target.id || (row.participantId ?? "").trim() !== player || !paidLate(row)) return false;
    const theirs = input.holds.filter((h) => h.invite_id === row.id);
    const quoted = theirs.some((h) => (h.credit_booking_id ?? "").trim() === booking);
    const used =
      (row.creditBookingId ?? "").trim() ||
      (theirs.find((h) => h.status === "paid" && h.credit_booking_id)?.credit_booking_id ?? "");
    return quoted && used === booking;
  });
  return first ? { bookingId: booking, firstInviteId: first.id } : null;
}
