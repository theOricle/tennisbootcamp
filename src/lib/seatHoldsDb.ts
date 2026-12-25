import "server-only";
import { createServiceClient } from "@/lib/supabase/service";
import { CreditRecordsUnavailable } from "@/lib/agreementCredit";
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

// ─── Which rule the seat claim counts by (backlog #129) ──────────────────────

/** How long "0019 has not run" is taken as read before the database is asked again. */
const CHILD_RULE_RECHECK_MS = 60_000;
let childRule: { byChild: boolean; at: number } | null = null;

/** Forget what was read of the claim's rule: the next read asks the database. For the tests, which change it. */
export function forgetSeatClaimRule(): void {
  childRule = null;
}

/**
 * Whether the seat claim keeps a spot for its own child (migration 0019 has
 * run). Read from the database itself: 0019 brings public.same_child_name(),
 * so that function answering means the claim counts by child, and "no such
 * function" means it counts as it did (0016).
 *
 * The pages count held seats as the claim does, so a card never shows a seat
 * the claim then refuses. The two rules differ in one case: a hold tied to
 * no invitation, under an invited family's email, for another child than
 * the invited one. 0016 takes it for the invited child's spot; 0019 counts
 * both. A sibling's e-transfer press that stopped dead between taking the
 * seat and writing its row leaves such a hold for as long as the hold lasts
 * (so does a sibling's card checkout, once cards hold seats). A page that
 * counted the old way after 0019 would then show one seat more than the
 * claim gives. So the pages ask which rule the claim has, and count by it.
 *
 * Any other answer (an error, no database) reads as the old rule, which is
 * what the pages did before. Once the new rule has been seen it is kept for
 * the life of the process (a migration is never taken back); the old one is
 * asked about again after a minute. Never throws.
 */
export async function seatClaimKeepsChildSpots(): Promise<boolean> {
  if (!configured()) return false;
  if (childRule && (childRule.byChild || Date.now() - childRule.at < CHILD_RULE_RECHECK_MS)) return childRule.byChild;
  let byChild = false;
  try {
    const supabase = createServiceClient();
    const { data, error } = await supabase.rpc("same_child_name", { p_on_file: "a b", p_typed: "a b" });
    byChild = !error && data === true;
    if (error && !notSetUp(error)) logFailure("Seat claim rule read", error);
  } catch (err) {
    console.error("Seat claim rule read failed (non-blocking):", err instanceof Error ? err.name : typeof err);
  }
  childRule = { byChild, at: Date.now() };
  return byChild;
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
  // The claim's own rule for a hold tied to no invitation (seatClaimKeepsChildSpots).
  const byChild = await seatClaimKeepsChildSpots();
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
      // The paid seats' players by name; and, when the claim counts by
      // child, the invited ones too: a spot is then for its player by name
      // as well as by id.
      const players = [
        ...new Set(
          invites
            .filter((i) => (i.status === "paid" || byChild) && i.participant_id)
            .map((i) => i.participant_id as string)
        ),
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
        invited: invitedSpots(
          byChild ? invites.map((i) => ({ ...i, participant_name: names.get(i.participant_id ?? "") ?? null })) : invites,
          holds,
          id,
          now,
          (h) => exceptIds.includes(h.id),
          byChild
        ),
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
 * What the rule that holds each child to their written agreement reads of
 * the holds (backlog #127, src/lib/agreementCredit.ts): `tied`, every hold
 * tied to one of these invitations, whatever its state, oldest first; and
 * `live`, every live hold that names a $20, whoever's it is.
 *
 * It fails closed. Before, a read that failed here answered "nothing
 * reserved", and for that one request the amount was worked out as if no
 * sign-up had been recorded: a child could be shown, or emailed, less than
 * their agreement says. Now a failed read throws, and the caller answers
 * with an error instead of an amount. Only "holds are not set up" (migration
 * 0014 has not run) reads as no holds, as everywhere else.
 */
/** Letters, digits and hyphens only, as a uuid is: anything else is no row's id. */
function couldBeRowId(id: string): boolean {
  return /^[0-9a-zA-Z-]+$/.test(id);
}

export async function readAgreementHolds(inviteIds: readonly string[]): Promise<{ tied: SeatHold[]; live: SeatHold[] }> {
  if (!configured()) return { tied: [], live: [] };
  // `invite_id` is a uuid column: one value that cannot be a uuid and
  // Postgres refuses the whole read. Such a value ties no hold, so it is
  // left out.
  const ids = [...new Set(inviteIds.filter((id) => Boolean(id) && couldBeRowId(id)))];
  const columns = "id, cohort_id, email, seat_key, kind, status, expires_at, paid_at, credit_booking_id, invite_id, created_at";
  const read = async (what: string, run: () => PromiseLike<{ data: unknown; error: { code?: string | null; message?: string | null } | null }>) => {
    let answer: Awaited<ReturnType<typeof run>>;
    try {
      answer = await run();
    } catch {
      throw new CreditRecordsUnavailable(what);
    }
    if (answer.error) {
      if (notSetUp(answer.error)) return [];
      logFailure(what, answer.error);
      throw new CreditRecordsUnavailable(what);
    }
    return (answer.data as SeatHold[] | null) ?? [];
  };
  const supabase = createServiceClient();
  const tied =
    ids.length > 0
      ? await read("Agreement holds read", () =>
          supabase.from("seat_holds").select(columns).in("invite_id", ids).order("created_at", { ascending: true })
        )
      : [];
  const held = await read("Reserved credits read", () =>
    supabase.from("seat_holds").select(columns).eq("status", "held").not("credit_booking_id", "is", null)
  );
  const now = new Date();
  return { tied, live: held.filter((hold) => holdIsLive(hold, now)) };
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
    /** With `ids`: only a hold of this kind. */
    kind?: string;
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
    if (!match.inviteId && match.kind) q = q.eq("kind", match.kind);
    const { error } = await q;
    logFailure(what, error);
  } catch (err) {
    console.error(`${what} failed (non-blocking):`, err instanceof Error ? err.name : typeof err);
  }
}

/**
 * The payment failed, was a test, or was never started: the seats are free
 * again, and the hold's time ends now (backlog #127), as it does when the
 * coach releases a spot (releaseInviteHold). Before, a released hold kept
 * its old time. One tied to a coach's invitation could then be marked paid
 * inside that window and read as "paid while it was live", so it took back
 * a $20 it had given up, after a sibling had been shown it.
 */
export function releaseSeatHolds(ids: readonly string[]): Promise<void> {
  return updateHolds(
    "Seat hold release",
    { status: "released", expires_at: new Date().toISOString() },
    { ids, from: ["held"] }
  );
}

/**
 * A test payment holds no seat: the holds its checkout took go back. Only
 * the card holds (fix round 122a): a hold the checkout renewed from the
 * family's e-transfer is the e-transfer's (keepEtransferHolds), and stays
 * held for the transfer on its way.
 */
export function releaseCardSeatHolds(ids: readonly string[]): Promise<void> {
  return updateHolds(
    "Seat hold release",
    { status: "released", expires_at: new Date().toISOString() },
    { ids, from: ["held"], kind: "card" }
  );
}

/**
 * A card checkout never shortens an e-transfer's hold (fix round 122a). The
 * checkout's claim renews the family's own live holds as card holds, for
 * the card's 35 minutes. One that was an e-transfer hold (`prior`, read
 * before the claim) is written back as an e-transfer hold, with the later
 * of its own time and the card's, so it holds the seat for the transfer on
 * its way whatever becomes of the checkout.
 *
 * Before, a checkout the family simply left let their e-transfer holds run
 * out with it. The rows of typed brothers and sisters then counted as one
 * spot, another family took a seat, and once the coach marked the
 * transfers paid the group had more paid seats than places.
 *
 * Its invitation and its $20 are left as the claim wrote them. Never
 * throws.
 */
export async function keepEtransferHolds(
  ids: readonly string[],
  prior: readonly PriorHold[],
  cardUntil: Date
): Promise<void> {
  for (const was of prior) {
    if (was.kind !== "etransfer" || !ids.includes(was.id)) continue;
    const own = new Date(was.expires_at).getTime();
    const patch: Record<string, unknown> = { kind: was.kind };
    if (own > cardUntil.getTime()) patch.expires_at = was.expires_at;
    await updateHolds("E-transfer hold keep", patch, { ids: [was.id], from: ["held"] });
  }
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
 * An invitation with no sign-up recorded was marked paid at the full price
 * (backlog #132): a hold a request left tied to it keeps no $20. Such a
 * request was never finished, so no agreement stated that $20, and the
 * payment did not use it. Before, the hold went on naming it, and once the
 * mark had made the row read as an e-transfer sign-up, the hold read as an
 * agreement that took $20 off.
 */
export function clearInviteHoldCredit(inviteId: string): Promise<void> {
  return updateHolds(
    "Invite hold credit clear",
    { credit_booking_id: null },
    { inviteId, from: ["paid", "held", "released"] }
  );
}

/**
 * The coach released an e-transfer spot early: its hold counts for nobody
 * from now, and its time ends now too, so a transfer marked paid later is
 * read as paid after the hold's time (agreementHoldOf).
 */
export function releaseInviteHold(inviteId: string): Promise<void> {
  return updateHolds(
    "Invite hold release",
    { status: "released", expires_at: new Date().toISOString() },
    { inviteId, from: ["held"] }
  );
}

/**
 * The coach took a paid mark back: the hold reads "held" again, and counts
 * for a seat only until its own time runs out. A hold that was released
 * before the mark (by the coach, or by a payment that failed) had its time
 * ended at the release, so it comes back already run out: it holds no seat
 * and reserves no $20. The invitation itself goes back to invited or expired
 * by its own time (planMarkUnpaid), and an invited one holds its spot as any
 * invitation does.
 */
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

/**
 * An e-transfer sign-up has just been recorded on this row: a card checkout
 * the family left unfinished no longer has a hold tied to it (backlog #122).
 * The card checkout's claim tied its first seat's hold to the invitation
 * whose link it was opened from; when the sign-up that follows lands another
 * child on that invitation, the row would have two holds, and marking it
 * paid would mark both. The holds are the family's own for this block: ones
 * still held as card holds, and ones this request's claim renewed from a
 * card hold (`cardHoldIds`). The hold the sign-up itself stands on is left.
 * Nothing else about them changes: their time and their $20 stay. Never
 * throws.
 */
export async function untieUnfinishedCardHolds(input: {
  cohortId: string;
  email: string;
  inviteId: string;
  exceptHoldId: string;
  cardHoldIds: readonly string[];
}): Promise<void> {
  if (!configured() || !input.inviteId) return;
  const renewed = input.cardHoldIds.filter((id) => id && id !== input.exceptHoldId);
  await updateHolds("Card hold untie", { invite_id: null }, { ids: renewed, from: ["held"], whileInvite: { id: input.inviteId } });
  try {
    const { error } = await createServiceClient()
      .from("seat_holds")
      .update({ invite_id: null })
      .eq("cohort_id", input.cohortId)
      .eq("email", input.email.trim().toLowerCase())
      .eq("kind", "card")
      .eq("status", "held")
      .eq("invite_id", input.inviteId)
      .neq("id", input.exceptHoldId);
    logFailure("Card hold untie", error);
  } catch (err) {
    console.error("Card hold untie failed (non-blocking):", err instanceof Error ? err.name : typeof err);
  }
}

// ─── A request that fails part-way gives back only what it took (108b) ───────

/** One of the payer's holds as it stood before a request renewed it. */
export type PriorHold = {
  id: string;
  kind: string;
  expires_at: string;
  credit_booking_id: string | null;
  invite_id: string | null;
  /**
   * The hold's $20 could not be read (fix round 129e): a put-back leaves
   * the reservation the hold has, and writes none.
   */
  creditAsItStands?: boolean;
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
  return (await readOwnLiveHoldsOrNull(input)) ?? [];
}

/**
 * The same read, for a caller that must tell a read that failed from one
 * that found no hold (fix round 129e): null when the read failed. Empty when
 * holds are not set up.
 */
export async function readOwnLiveHoldsOrNull(input: {
  cohortId: string;
  email: string;
  seatKeys: readonly string[];
}): Promise<PriorHold[] | null> {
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
      return notSetUp(error) ? [] : null;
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
    return null;
  }
}

/**
 * When each of these invitations ends, by id (fix round 129d). A hold tied
 * to an invitation never outlives it: a request that puts such a hold back
 * reads the invitation's own time here and not the time its own claim gave
 * the hold. An invitation with no time, or one that cannot be read, is left
 * out. Never throws.
 */
export async function readInviteEnds(inviteIds: readonly (string | null)[]): Promise<Map<string, string>> {
  const ends = new Map<string, string>();
  const ids = [...new Set(inviteIds.filter((id): id is string => Boolean(id)))];
  if (!configured() || ids.length === 0) return ends;
  try {
    const { data, error } = await createServiceClient().from("cohort_invites").select("id, expires_at").in("id", ids);
    if (error) {
      logFailure("Invitation ends read", error);
      return ends;
    }
    for (const row of (data as { id: string; expires_at: string | null }[] | null) ?? []) {
      if (row.expires_at && !Number.isNaN(new Date(row.expires_at).getTime())) ends.set(row.id, row.expires_at);
    }
  } catch (err) {
    console.error("Invitation ends read failed (non-blocking):", err instanceof Error ? err.name : typeof err);
  }
  return ends;
}

/**
 * The time a hold tied to an invitation is put back with: the earlier of
 * the time it had before the request (when that is known) and its
 * invitation's own end. Null when neither is known.
 */
export function restoredHoldEnd(priorEnd: string | null | undefined, inviteEnd: string | null | undefined): string | null {
  const known = [priorEnd, inviteEnd].filter((t): t is string => Boolean(t) && !Number.isNaN(new Date(String(t)).getTime()));
  if (known.length === 0) return null;
  return known.reduce((a, b) => (new Date(b).getTime() < new Date(a).getTime() ? b : a));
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
 *
 * A hold whose $20 could not be read (`creditAsItStands`, fix round 129e)
 * goes back with its time and its invitation, and its reservation is left
 * as the hold has it.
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
        {
          kind: was.kind,
          expires_at: was.expires_at,
          ...(was.creditAsItStands ? {} : { credit_booking_id: was.credit_booking_id }),
          invite_id: was.invite_id,
        },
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
