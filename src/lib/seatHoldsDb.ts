import "server-only";
import { createServiceClient } from "@/lib/supabase/service";
import { creditsStillStanding } from "@/lib/assessmentCredit";
import {
  heldSeats,
  holdIsLive,
  notSetUp,
  invitedSpots,
  type HeldSeats,
  type OpenInvitation,
  type OwnInvitations,
  reservedCredits,
  type ClaimedSeat,
  type SeatClaim,
  type SeatHold,
  type SeatHoldStore,
} from "@/lib/seatHolds";
import { paidInviteOf, paidSeatCount, type PaidEnrollment } from "@/lib/paidSeats";
import { normalizeParticipantName } from "@/lib/participantInput";

// The reads and writes behind src/lib/seatHolds.ts (backlog #87), on the
// service-role client. Every one of them answers "not set up" (null, or
// nothing done) while migration 0014 has not run, and none of them throws:
// a hold that cannot be read or written never stops a payment or a page.

function configured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

function logFailure(what: string, error: { code?: string | null; message?: string | null } | null): void {
  if (!error || notSetUp(error)) return;
  console.error(`${what} failed (non-blocking):`, error.code ?? "unknown");
}

/**
 * The holds that may still count for these groups: held, or paid a moment
 * ago. Null when holds are not set up or the read failed; the caller then
 * counts paid seats alone, as before.
 */
export async function readSeatHolds(cohortIds: readonly string[]): Promise<SeatHold[] | null> {
  const ids = [...new Set(cohortIds.filter(Boolean))];
  if (!configured()) return null;
  if (ids.length === 0) return [];
  try {
    const { data, error } = await createServiceClient()
      .from("seat_holds")
      .select("id, cohort_id, email, seat_key, kind, status, expires_at, paid_at, credit_booking_id, invite_id")
      .in("cohort_id", ids)
      .in("status", ["held", "paid"]);
    if (error) {
      logFailure("Seat holds read", error);
      return null;
    }
    return (data as SeatHold[] | null) ?? [];
  } catch (err) {
    console.error("Seat holds read failed (non-blocking):", err instanceof Error ? err.name : typeof err);
    return null;
  }
}

/**
 * How many live holds one cohort has (fix round 96b): held and not run out,
 * a card payment's or an e-transfer's, tied to an invitation or not. A family
 * paying with no invitation leaves this and no other record until the payment
 * lands, so the admin's seat records count it (cohortSeatRecords).
 *
 * Unlike readSeatHolds, it tells a database with no seat_holds table from a
 * read that failed: no table (migration 0014 not run), or no database at
 * all, is 0, as the sign-up page counts no holds there; a failed read is
 * null, and the caller refuses instead of guessing.
 */
export async function countLiveSeatHolds(cohortId: string): Promise<number | null> {
  if (!configured()) return 0;
  try {
    const { data, error } = await createServiceClient()
      .from("seat_holds")
      .select("status, expires_at")
      .eq("cohort_id", cohortId)
      .eq("status", "held");
    if (error) {
      if (notSetUp(error)) return 0;
      console.error("Live seat holds read failed:", error.code ?? "unknown");
      return null;
    }
    const now = new Date();
    return ((data as Pick<SeatHold, "status" | "expires_at">[] | null) ?? []).filter((h) => holdIsLive(h, now)).length;
  } catch (err) {
    console.error("Live seat holds read failed:", err instanceof Error ? err.name : typeof err);
    return null;
  }
}

/**
 * What holds each group's seats, read once for a page: other people's seats
 * being paid for, the invited players' held spots, and the paid seats on the
 * database's own records. Null when holds are not set up (then nothing here
 * is counted: the count is the Sheet's paid rows, as it was).
 *
 * `exceptIds` are the visitor's own holds (the cookie); `own` their own
 * invitations (the link they hold, their signed-in email).
 */
export async function readHeldDetail(
  cohortIds: readonly string[],
  exceptIds: readonly string[] = [],
  own: OwnInvitations = {}
): Promise<Record<string, HeldSeats> | null> {
  const holds = await readSeatHolds(cohortIds);
  if (!holds) return null;
  const ids = [...new Set(cohortIds.filter(Boolean))];
  type InviteRecord = OpenInvitation & { player_name?: string | null };
  let invites: InviteRecord[] = [];
  let enrollments: (PaidEnrollment & { cohort_id: string | null })[] = [];
  const names = new Map<string, string>();
  if (ids.length > 0) {
    try {
      const supabase = createServiceClient();
      const [inviteRead, rowRead] = await Promise.all([
        supabase.from("cohort_invites").select("*").in("cohort_id", ids).in("status", ["invited", "paid"]),
        supabase
          .from("enrollments")
          .select("cohort_id, contact_email, participant_name, status")
          .in("cohort_id", ids)
          .eq("status", "paid"),
      ]);
      if (inviteRead.error) logFailure("Invitations read", inviteRead.error);
      if (rowRead.error) logFailure("Paid rows read", rowRead.error);
      invites = (inviteRead.data as InviteRecord[] | null) ?? [];
      enrollments = (rowRead.data as typeof enrollments | null) ?? [];
      const players = [
        ...new Set(invites.filter((i) => i.status === "paid" && i.participant_id).map((i) => i.participant_id as string)),
      ];
      if (players.length > 0) {
        const { data } = await supabase.from("participants").select("id, full_name").in("id", players);
        for (const p of (data as { id: string; full_name: string | null }[] | null) ?? []) {
          if (p.full_name) names.set(p.id, p.full_name);
        }
      }
    } catch (err) {
      console.error("Seat records read failed (non-blocking):", err instanceof Error ? err.name : typeof err);
    }
  }
  const now = new Date();
  return Object.fromEntries(
    cohortIds.map((id) => [
      id,
      {
        paying: heldSeats(holds, id, now, exceptIds),
        // The visitor's own holds stand for nobody's invitation here.
        invited: invitedSpots(invites, holds, id, now, (h) => exceptIds.includes(h.id)),
        own,
        paidOnRecord: paidSeatCount(
          invites
            .filter((i) => i.cohort_id === id)
            .map((i) => paidInviteOf(i, names.get(i.participant_id ?? "") ?? i.player_name ?? null)),
          enrollments.filter((e) => e.cohort_id === id)
        ),
      } satisfies HeldSeats,
    ])
  );
}

/**
 * The $20s open payments have reserved (a live hold names the booking), other
 * than through the holds named. Empty when holds are not set up.
 */
export async function readReservedCredits(input: {
  bookingIds?: readonly string[];
  exceptHoldIds?: readonly string[];
  /** The caller's own seats: a hold it already has for one of them is left out. */
  exceptSeats?: { cohortId: string; email: string; seatKeys: readonly string[] };
  /** Holds tied to these invites are left out: their $20 is theirs to be quoted. */
  exceptInviteIds?: readonly string[];
} = {}): Promise<string[]> {
  if (!configured()) return [];
  try {
    let q = createServiceClient()
      .from("seat_holds")
      .select("id, cohort_id, email, seat_key, kind, status, expires_at, paid_at, credit_booking_id, invite_id")
      .eq("status", "held")
      .not("credit_booking_id", "is", null);
    if (input.bookingIds && input.bookingIds.length > 0) q = q.in("credit_booking_id", [...input.bookingIds]);
    const { data, error } = await q;
    if (error) {
      logFailure("Reserved credits read", error);
      return [];
    }
    const skip = input.exceptInviteIds ?? [];
    const own = input.exceptSeats;
    const ownEmail = own?.email.trim().toLowerCase();
    const rows = ((data as SeatHold[] | null) ?? [])
      .filter((h) => !h.invite_id || !skip.includes(h.invite_id))
      .filter((h) => !(own && h.cohort_id === own.cohortId && h.email === ownEmail && own.seatKeys.includes(h.seat_key)));
    return reservedCredits(rows, new Date(), input.exceptHoldIds ?? []);
  } catch (err) {
    console.error("Reserved credits read failed (non-blocking):", err instanceof Error ? err.name : typeof err);
    return [];
  }
}

/**
 * Which of these invitations an open payment has a $20 reserved for (a live
 * hold tied to the invitation names a booking). Such an invitation keeps
 * that $20; the credit rule does not weigh it again. Empty when holds are
 * not set up or the read fails. Never throws.
 *
 * The $20 a hold names is that invitation's only while two things are true:
 * the hold is live (one that lapsed reserves nothing), and the booking still
 * reads completed, paid and unused, the test every other surface applies
 * (creditsStillStanding). A booking the coach has since marked unpaid, or
 * whose card payment was refunded, no longer counts, whatever the hold
 * says: the invitation is then weighed like any other, so the $20 that is
 * left goes to the earliest child, as their agreement said.
 */
export async function readInvitesWithReservedCredit(inviteIds: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (!configured() || inviteIds.length === 0) return out;
  try {
    const { data, error } = await createServiceClient()
      .from("seat_holds")
      .select("id, cohort_id, email, seat_key, kind, status, expires_at, paid_at, credit_booking_id, invite_id")
      .eq("status", "held")
      .not("credit_booking_id", "is", null)
      .in("invite_id", [...inviteIds]);
    if (error) {
      logFailure("Reserved credits read", error);
      return out;
    }
    const now = new Date();
    const live = ((data as SeatHold[] | null) ?? []).filter(
      (hold) => hold.invite_id && inviteIds.includes(hold.invite_id) && reservedCredits([hold], now, []).length > 0
    );
    const standing = await creditsStillStanding(live.map((hold) => hold.credit_booking_id as string));
    for (const hold of live) {
      if (hold.invite_id && standing.has(hold.credit_booking_id as string)) out.add(hold.invite_id);
    }
  } catch (err) {
    console.error("Reserved credits read failed (non-blocking):", err instanceof Error ? err.name : typeof err);
  }
  return out;
}

/**
 * The $20 one invitation's own hold names, or null: a hold tied to the
 * invitation that is live, or that became its paid seat while it was live.
 * A hold that lapsed names nothing, and neither does one the coach released
 * (its time ends at the release). Marking a late transfer paid turns such a
 * hold into a paid one, but does not give it back the $20 it had lost: it
 * was paid after its time, so it still names nothing, and the receipt states
 * the amount the coach's screen showed. Null when holds are not set up or
 * the read fails. Never throws.
 */
export async function readInviteHoldCredit(inviteId: string): Promise<string | null> {
  if (!configured() || !inviteId) return null;
  try {
    const { data, error } = await createServiceClient()
      .from("seat_holds")
      .select("id, status, expires_at, paid_at, credit_booking_id, invite_id")
      .eq("invite_id", inviteId)
      .not("credit_booking_id", "is", null);
    if (error) {
      logFailure("Reserved credits read", error);
      return null;
    }
    const now = new Date();
    const paidWhileLive = (h: Pick<SeatHold, "status" | "expires_at" | "paid_at">) =>
      h.status === "paid" && Boolean(h.paid_at) && new Date(h.paid_at as string).getTime() < new Date(h.expires_at).getTime();
    const hold = (
      (data as Pick<SeatHold, "status" | "expires_at" | "paid_at" | "credit_booking_id" | "invite_id">[] | null) ?? []
    ).find((h) => h.invite_id === inviteId && (paidWhileLive(h) || holdIsLive(h, now)));
    return hold?.credit_booking_id ?? null;
  } catch (err) {
    console.error("Reserved credits read failed (non-blocking):", err instanceof Error ? err.name : typeof err);
    return null;
  }
}

/**
 * The paid seats whose price took this $20 off (fix round 110b): the holds
 * that became paid seats and name the booking, oldest first. A card payment's
 * hold and an e-transfer's both keep the booking they reserved once they are
 * paid, so this is each payment's own record of the $20 it used. Empty when
 * holds are not set up or the read fails. Never throws.
 */
export async function readPaidCreditUses(
  bookingId: string
): Promise<Pick<SeatHold, "id" | "cohort_id" | "email" | "seat_key" | "invite_id">[]> {
  if (!configured() || !bookingId) return [];
  try {
    const { data, error } = await createServiceClient()
      .from("seat_holds")
      .select("id, cohort_id, email, seat_key, status, paid_at, credit_booking_id, invite_id")
      .eq("status", "paid")
      .eq("credit_booking_id", bookingId)
      .order("paid_at", { ascending: true });
    if (error) {
      logFailure("Paid credit uses read", error);
      return [];
    }
    return (data as SeatHold[] | null) ?? [];
  } catch (err) {
    console.error("Paid credit uses read failed (non-blocking):", err instanceof Error ? err.name : typeof err);
    return [];
  }
}

/** The database's claim (claim_seat_holds), as the payment routes' store. */
export const seatHoldStore: SeatHoldStore = {
  async claim(claim: SeatClaim) {
    if (!configured()) return null;
    const supabase = createServiceClient();
    const { data, error } = await supabase.rpc("claim_seat_holds", {
      p_cohort_id: claim.cohortId,
      p_email: claim.email.trim().toLowerCase(),
      p_kind: claim.kind,
      p_seat_keys: [...claim.seatKeys],
      p_credit_ids: claim.seatKeys.map((_, i) => claim.creditBookingIds?.[i] ?? null),
      p_capacity: claim.capacityMax,
      p_paid: claim.paidSeats,
      p_expires_at: claim.expiresAt.toISOString(),
      p_invite_ids: claim.inviteIds && claim.inviteIds.length > 0 ? [...claim.inviteIds] : null,
    });
    if (error) {
      // Only "the function is not there yet" means holds are not set up.
      // Any other error is a claim that could not be made (backlog #110):
      // it throws, and the route refuses the payment. Before, every error
      // read as not set up and the payment went on with no hold.
      if (notSetUp(error)) return null;
      logFailure("Seat hold claim", error);
      throw new Error(`Seat hold claim failed: ${error.code ?? "unknown"}`);
    }
    const answer = data as {
      held?: boolean;
      by?: string;
      seats?: { key: string; id: string; credit: string | null }[];
    } | null;
    // An answer that is no answer is no hold either.
    if (!answer || typeof answer.held !== "boolean") throw new Error("Seat hold claim failed: no answer");
    if (!answer.held) return { held: false, by: answer.by === "invite" ? "invite" : "payment" };
    const seats: ClaimedSeat[] = (answer.seats ?? []).map((s) => ({
      key: s.key,
      id: s.id,
      creditBookingId: s.credit ?? null,
    }));
    return { held: true, seats };
  },
};

async function updateHolds(
  what: string,
  patch: Record<string, unknown>,
  match: {
    ids?: readonly string[];
    inviteId?: string;
    from: readonly string[];
    /** With `ids`: only a hold whose invitation is still this one (null: none). */
    whileInvite?: { id: string | null };
  }
): Promise<void> {
  if (!configured()) return;
  const ids = [...new Set((match.ids ?? []).filter(Boolean))];
  if (!match.inviteId && ids.length === 0) return;
  try {
    let q = createServiceClient().from("seat_holds").update(patch).in("status", [...match.from]);
    q = match.inviteId ? q.eq("invite_id", match.inviteId) : q.in("id", ids);
    if (!match.inviteId && match.whileInvite) {
      q = match.whileInvite.id === null ? q.is("invite_id", null) : q.eq("invite_id", match.whileInvite.id);
    }
    const { error } = await q;
    logFailure(what, error);
  } catch (err) {
    console.error(`${what} failed (non-blocking):`, err instanceof Error ? err.name : typeof err);
  }
}

/** The payment failed, was a test, or was never started: the seats are free again. */
export function releaseSeatHolds(ids: readonly string[]): Promise<void> {
  return updateHolds("Seat hold release", { status: "released" }, { ids, from: ["held"] });
}

/** A card payment landed: its holds are paid seats now (the paid rows carry the count). */
export function markSeatHoldsPaid(ids: readonly string[]): Promise<void> {
  return updateHolds(
    "Seat hold paid mark",
    { status: "paid", paid_at: new Date().toISOString() },
    { ids, from: ["held", "released"] }
  );
}

/** The coach marked an e-transfer invite paid: its hold is a paid seat now. */
export function markInviteHoldPaid(inviteId: string): Promise<void> {
  return updateHolds(
    "Invite hold paid mark",
    { status: "paid", paid_at: new Date().toISOString() },
    { inviteId, from: ["held", "released"] }
  );
}

/**
 * The coach released an e-transfer spot early: its hold counts for nobody
 * from now, and its time ends now too, so a transfer marked paid later is
 * read as paid after the hold's time (readInviteHoldCredit).
 */
export function releaseInviteHold(inviteId: string): Promise<void> {
  return updateHolds(
    "Invite hold release",
    { status: "released", expires_at: new Date().toISOString() },
    { inviteId, from: ["held"] }
  );
}

/** The coach took a paid mark back: the hold stands again until its own time runs out. */
export function reholdInvite(inviteId: string): Promise<void> {
  return updateHolds("Invite hold restore", { status: "held", paid_at: null }, { inviteId, from: ["paid"] });
}

/**
 * Tie an e-transfer hold to the invite its player's transfer lands on: the
 * hold then runs out when the invite's own hold does (the time the dashboard
 * and the invitation email name), and reserves the $20 the amount takes off.
 *
 * Answers whether that $20 is this hold's (backlog #108). The reservation is
 * one guarded write against "one live hold per $20": when another open
 * payment reserved the booking at the same moment the write is refused, and
 * the answer is false, so the caller quotes the amount without the $20.
 * Before, the refusal was swallowed and the family was quoted a $20 a card
 * checkout was taking off at that instant. True when no $20 was asked for,
 * and when holds are not set up (nothing reserves anything then, as before).
 */
export async function linkSeatHold(
  holdId: string,
  link: { inviteId: string; expiresAt?: string | null; creditBookingId?: string | null }
): Promise<{ creditReserved: boolean }> {
  const patch: Record<string, unknown> = { invite_id: link.inviteId };
  if (link.expiresAt && new Date(link.expiresAt).getTime() > Date.now()) patch.expires_at = link.expiresAt;
  await updateHolds("Seat hold link", patch, { ids: [holdId], from: ["held"] });
  if (!link.creditBookingId || !configured()) return { creditReserved: true };
  // On its own statement, so a refusal leaves the link above standing.
  try {
    // A hold on this $20 whose time has run out reserves nothing, but it
    // still reads "held" until some claim sweeps it, and the claim that
    // sweeps is another group's (108b). Left there it refused this
    // reservation, and the family was quoted the full price with their $20
    // unused. It is released first, as the claim releases it.
    const { error: sweepError } = await createServiceClient()
      .from("seat_holds")
      .update({ status: "released" })
      .eq("credit_booking_id", link.creditBookingId)
      .eq("status", "held")
      .lt("expires_at", new Date().toISOString())
      .neq("id", holdId);
    if (sweepError) logFailure("Lapsed credit hold release", sweepError);
    const { data, error } = await createServiceClient()
      .from("seat_holds")
      .update({ credit_booking_id: link.creditBookingId })
      .eq("id", holdId)
      .eq("status", "held")
      .select("id");
    if (error) {
      if (notSetUp(error)) return { creditReserved: true };
      // 23505: another open payment holds this $20. Anything else: it cannot
      // be shown to be reserved, so it is not quoted.
      if (error.code !== "23505") logFailure("Seat hold credit", error);
      return { creditReserved: false };
    }
    // No row: the hold is no longer live, so it reserves nothing.
    return { creditReserved: ((data as { id: string }[] | null) ?? []).length > 0 };
  } catch (err) {
    console.error("Seat hold credit failed (non-blocking):", err instanceof Error ? err.name : typeof err);
    return { creditReserved: false };
  }
}

/**
 * What the e-transfer step hands recordEtransferIntent for one player's
 * hold: it ties the hold to the invite and reserves the $20 before the
 * amount is told or emailed, and answers whether the $20 is the player's.
 */
export function etransferCreditReserver(
  holdId: string
): (creditBookingId: string, invite: { id: string; expiresAt: string | null }) => Promise<boolean> {
  return async (creditBookingId, invite) =>
    (await linkSeatHold(holdId, { inviteId: invite.id, expiresAt: invite.expiresAt, creditBookingId })).creditReserved;
}

// ─── A request that fails part-way gives back only what it took (108b) ───────

/** One of the payer's holds as it stood before a request renewed it. */
export type PriorHold = {
  id: string;
  kind: string;
  expires_at: string;
  credit_booking_id: string | null;
  invite_id: string | null;
};

/**
 * The payer's own live holds for these seats, read before a claim renews
 * them: a second "I've sent the e-transfer" renews the hold the first one
 * took. Empty when holds are not set up or the read fails.
 */
export async function readOwnLiveHolds(input: {
  cohortId: string;
  email: string;
  seatKeys: readonly string[];
}): Promise<PriorHold[]> {
  if (!configured() || input.seatKeys.length === 0) return [];
  try {
    const { data, error } = await createServiceClient()
      .from("seat_holds")
      .select("id, kind, expires_at, credit_booking_id, invite_id, seat_key, status")
      .eq("cohort_id", input.cohortId)
      .eq("email", input.email.trim().toLowerCase())
      .eq("status", "held")
      .in("seat_key", [...input.seatKeys]);
    if (error) {
      logFailure("Own holds read", error);
      return [];
    }
    const now = Date.now();
    return ((data as PriorHold[] | null) ?? [])
      .filter((h) => new Date(h.expires_at).getTime() > now)
      .map((h) => ({
        id: h.id,
        kind: h.kind,
        expires_at: h.expires_at,
        credit_booking_id: h.credit_booking_id ?? null,
        invite_id: h.invite_id ?? null,
      }));
  } catch (err) {
    console.error("Own holds read failed (non-blocking):", err instanceof Error ? err.name : typeof err);
    return [];
  }
}

/**
 * Give back the holds of a request that failed before they were recorded.
 * A hold the request took new is released. A hold it only renewed was the
 * family's already, from an earlier "I've sent the e-transfer": it is put
 * back exactly as it stood, with its time, its invitation and its $20.
 * Before, the renewed hold was released with the rest, and a retry that
 * failed half-way cost the family their held spot and their reserved $20.
 *
 * It is put back only while its invitation is still the one it had before
 * this request (or one this request itself tied it to, `ownInviteIds`), and
 * that is checked in the write itself. A hold that something else has tied
 * to another invitation since (the family's other tab recording the same
 * sign-up) is that record's now, and is left as it stands.
 */
export async function giveBackSeatHolds(
  ids: readonly string[],
  prior: readonly PriorHold[],
  ownInviteIds: readonly string[] = []
): Promise<void> {
  const before = new Map(prior.map((h) => [h.id, h]));
  await releaseSeatHolds(ids.filter((id) => !before.has(id)));
  for (const id of ids) {
    const was = before.get(id);
    if (!was) continue;
    const mayStandAt = [...new Set<string | null>([was.invite_id, ...ownInviteIds.filter(Boolean)])];
    for (const inviteId of mayStandAt) {
      await updateHolds(
        "Seat hold restore",
        { kind: was.kind, expires_at: was.expires_at, credit_booking_id: was.credit_booking_id, invite_id: was.invite_id },
        { ids: [id], from: ["held"], whileInvite: { id: inviteId } }
      );
    }
  }
}

/**
 * Release an e-transfer hold that was never tied to its invite (108b): the
 * write that ties the two can fail, and the hold then went on counting
 * after the coach released the spot. It is found the way the claim made
 * it: this group, this email, an e-transfer hold with no invite on it, for
 * this player's seat. `seatKeys` null: every such hold under the email (the
 * caller has checked the email has no other e-transfer on its way here).
 * Never throws.
 */
export async function releaseUntiedEtransferHolds(input: {
  cohortId: string;
  email: string;
  seatKeys: readonly string[] | null;
}): Promise<void> {
  if (!configured()) return;
  if (input.seatKeys && input.seatKeys.length === 0) return;
  try {
    let q = createServiceClient()
      .from("seat_holds")
      .update({ status: "released" })
      .eq("cohort_id", input.cohortId)
      .eq("email", input.email.trim().toLowerCase())
      .eq("kind", "etransfer")
      .eq("status", "held")
      .is("invite_id", null);
    if (input.seatKeys) q = q.in("seat_key", [...input.seatKeys]);
    const { error } = await q;
    logFailure("Untied hold release", error);
  } catch (err) {
    console.error("Untied hold release failed (non-blocking):", err instanceof Error ? err.name : typeof err);
  }
}

/**
 * The seat keys of this player's untied e-transfer holds that are keyed by
 * a player's id (backlog #110). An invitation sent to an email alone names
 * its player by the name on the seat, so the coach's release looked its
 * untied hold up by that name. But a family that chose "I've sent the
 * e-transfer" signed in has a hold keyed by their player's id, which that
 * look-up missed: the hold went on counting after the release.
 *
 * Found among the untied e-transfer holds under this email in this group:
 * each one keyed by a player whose name is the seat's name. A player who has
 * a live e-transfer invitation of their own here is left out: that hold is
 * theirs, not this seat's. Empty when holds are not set up, the seat names
 * nobody, or a read fails. Never throws.
 */
export async function untiedPlayerHoldKeys(input: {
  cohortId: string;
  email: string;
  playerName: string | null | undefined;
}): Promise<string[]> {
  const wanted = normalizeParticipantName(input.playerName);
  if (!configured() || !wanted) return [];
  try {
    const supabase = createServiceClient();
    const { data: holds, error } = await supabase
      .from("seat_holds")
      .select("id, seat_key, cohort_id, email, kind, status, invite_id")
      .eq("cohort_id", input.cohortId)
      .eq("email", input.email.trim().toLowerCase())
      .eq("kind", "etransfer")
      .eq("status", "held")
      .is("invite_id", null);
    if (error) {
      logFailure("Untied holds read", error);
      return [];
    }
    const keyed = ((holds as { seat_key: string }[] | null) ?? []).flatMap((h) => {
      const match = /^p:(.+)$/.exec(h.seat_key ?? "");
      return match ? [{ key: h.seat_key, playerId: match[1] }] : [];
    });
    if (keyed.length === 0) return [];
    const ids = [...new Set(keyed.map((k) => k.playerId))];
    const [players, own] = await Promise.all([
      supabase.from("participants").select("id, full_name").in("id", ids),
      supabase
        .from("cohort_invites")
        .select("participant_id, cohort_id, status, payment_method")
        .eq("cohort_id", input.cohortId)
        .eq("status", "invited")
        .eq("payment_method", "etransfer")
        .in("participant_id", ids),
    ]);
    if (players.error || own.error) {
      logFailure("Untied holds read", players.error ?? own.error);
      return [];
    }
    const named = new Set(
      ((players.data as { id: string; full_name: string | null }[] | null) ?? [])
        .filter((p) => normalizeParticipantName(p.full_name) === wanted)
        .map((p) => p.id)
    );
    const invited = new Set(
      ((own.data as { participant_id: string | null }[] | null) ?? []).map((i) => i.participant_id ?? "")
    );
    return [...new Set(keyed.filter((k) => named.has(k.playerId) && !invited.has(k.playerId)).map((k) => k.key))];
  } catch (err) {
    console.error("Untied holds read failed (non-blocking):", err instanceof Error ? err.name : typeof err);
    return [];
  }
}
