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
//
// That is the rule for a new quote, and for which payment uses the $20. The
// amount a recorded sign-up is shown and receipted is simpler (backlog #132):
// it is always what its own written agreement states (agreementBooking). When
// the rule above finds no $20 for it today, because a brother's or sister's
// pending sign-up has it or another payment has used it, the agreement's $20
// still comes off. The $20 is then honoured a second time, and the coach is
// told once for each paid seat after the first (honouredSeats), and decides.
// Before, such a receipt read the full price against an agreement that said
// $20 off. The same holds when that $20 was withdrawn since (its assessment
// marked unpaid or refunded): the family was told the amount in writing, so
// it stands, nothing is marked used, and the coach gets a line of its own.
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


/**
 * The $20 a recorded sign-up's own written agreement took off, or null: the
 * one the hold that carries its agreement names (backlog #132). Null for an
 * invitation with no sign-up recorded, which has no agreement, and for an
 * agreement at the full price. Whether the sign-up is pending, lapsed or
 * released makes no difference: the agreement said what it said.
 */
export function agreementBooking(
  row: Pick<CreditRow, "id" | "recorded">,
  /** The holds tied to the row, oldest first. */
  holds: readonly CreditHold[],
  now: Date
): string | null {
  if (!row.recorded) return null;
  return (agreementHoldOf(row.id, holds, now)?.hold.credit_booking_id ?? "").trim() || null;
}

/** A paid invitation, as honouredSeats reads it. */
export type PaidCreditRow = {
  id: string;
  paidAt: string | null;
  /** The $20 the row itself says its amount took off (migration 0018), or none. */
  creditBookingId: string | null;
};

/**
 * The paid seats whose amount took one $20 off (backlog #132): the one paid
 * first, then each one after it in the order they were paid. Null when no
 * paid seat names it. Each seat after the first is one more time the $20 was
 * honoured, and has its own line for the coach.
 *
 * It is worked out from the whole paid set every time, never from a count
 * taken at one mark. Before, a line was named by that count: two marks made
 * in the same moment after a first one read the same count and left one line
 * for two seats, and a seat marked after another's mark was taken back read
 * the count the earlier line already had, and got none.
 *
 * It is read from each paid row's own record of its $20 and nothing else. A
 * paid hold keeps the $20 it had reserved whatever its payment came to, so a
 * hold is no proof that a payment used one. A seat receipted its agreement's
 * amount after its $20 was withdrawn names none: the caller counts it only
 * once that $20 stands again (planWithdrawnLines, src/lib/paymentFlags.ts).
 * Seats paid in the same millisecond are ordered by their ids: the same
 * answer on every read.
 *
 * A paid seat with no time of payment comes last (fix round 132c). A mark
 * that is half written reads so: paid, its time not yet on the row. Before,
 * such a seat was sorted first, so a count made in that moment took the seat
 * in the middle of its mark for the one paid first, and gave the line to the
 * seat that really was.
 */
export function honouredSeats(input: {
  bookingId: string;
  paid: readonly PaidCreditRow[];
}): { firstInviteId: string; extraInviteIds: string[] } | null {
  const booking = input.bookingId.trim();
  if (!booking) return null;
  const when = (row: PaidCreditRow) => {
    const time = row.paidAt ? Date.parse(row.paidAt) : NaN;
    return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
  };
  const byTime = (a: PaidCreditRow, b: PaidCreditRow) => (when(a) === when(b) ? 0 : when(a) < when(b) ? -1 : 1);
  const seats = input.paid
    .filter((row) => (row.creditBookingId ?? "").trim() === booking)
    .sort((a, b) => byTime(a, b) || a.id.localeCompare(b.id))
    .map((row) => row.id);
  const [first, ...extra] = [...new Set(seats)];
  return first ? { firstInviteId: first, extraInviteIds: extra } : null;
}
