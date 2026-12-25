import "server-only";
import { randomBytes } from "crypto";
import { createServiceClient } from "@/lib/supabase/service";
import { getCohortById, readCohortOrThrow } from "@/lib/cohortsDb";
import { revalidateCohortPages } from "@/lib/cohortRevalidate";
import type { Cohort } from "@/types/cohort";
import {
  blockMakeupWeeks,
  generateSessionDates,
  planMakeup,
  currentEndDate,
  dayNameForDate,
  normTime,
  type ExistingSession,
} from "@/lib/makeup";
import {
  findUserIdByEmail,
  resolveParticipantId,
  getParticipant,
  listPlayers,
  listAccounts,
  type PlayerRecord,
} from "@/lib/players";
import { programs } from "@/content/programs";
import { cohortWhereLine } from "@/lib/locationCatalog";
import { emailGroup } from "@/lib/groupForEmail";
import {
  ASSESSMENT_CREDIT_CENTS,
  creditReadsUnused,
  loadCreditBookingsOrThrow,
  markCreditApplied,
  readCreditState,
  assessmentStands,
  type SeatCredit,
} from "@/lib/assessmentCredit";
import {
  CreditRecordsUnavailable,
  agreementBooking,
  creditForInvite,
  honouredSeats,
  type CreditRow,
  type PaidCreditRow,
} from "@/lib/agreementCredit";
import { ETRANSFER_AMOUNT_CHANGED_ERROR } from "@/lib/agreementLines";
import {
  inviteRowPlan,
  paidInviteOf,
  paidSeatCount,
  paidSeatCounts,
  paidSeatList,
  type InviteRowPlan,
  type PaidEnrollment,
  type PaidInvite,
} from "@/lib/paidSeats";
import {
  countLiveSeatHolds,
  clearInviteHoldCredit,
  markInviteHoldPaid,
  readHeldDetail,
  readAgreementHolds,
  readPaidCreditUses,
  readReservedCredits,
  reholdInvite,
  releaseInviteHold,
  releaseUntiedEtransferHolds,
  untiedPlayerHoldKeys,
} from "@/lib/seatHoldsDb";
import {
  RELEASE_SPOT_REFUSAL,
  etransferHeldUntil,
  inviteRoomRefusal,
  ownUnfinishedCardHold,
  seatKey,
  type SeatHold,
} from "@/lib/seatHolds";
import { fmtHoldDeadline } from "@/lib/dashboardState";
import { normalizeParticipantName } from "@/lib/participantInput";
import {
  listPaymentFlagsByRef,
  openCreditFlagBooking,
  patchPaymentFlag,
  recordPaymentFlag,
  resolvePaymentFlags,
} from "@/lib/paymentFlagsDb";
import {
  CREDIT_QUOTED_TWICE_KIND,
  CREDIT_WITHDRAWN_KIND,
  creditLineDetailSetAside,
  creditLineOf,
  creditQuotedTwiceDetail,
  creditQuotedTwiceRef,
  creditWithdrawnDetail,
  creditWithdrawnRef,
  planWithdrawnLines,
  planCreditTwiceLines,
  type CreditOtherUse,
} from "@/lib/paymentFlags";
import { tierRangeForLevels } from "@/lib/tiers";
import {
  emailFailureForLog,
  emailConfigured,
  sendCohortInviteEmail,
  sendCohortConfirmedEmail,
  sendSessionCancelledEmail,
  sendEtransferInstructionsEmail,
  sendEtransferPendingAdminEmail,
  sendPaymentReceivedEmail,
} from "@/lib/email";
import {
  planMarkPaid,
  planMarkUnpaid,
  planPaymentReceipt,
  amountDueCents,
  etransferMemo,
  etransferRecipient,
  PAYABLE_STATUSES,
  type PaymentMethod,
  type CohortPaymentMode,
} from "@/lib/paymentTransitions";
import { setEnrollmentStatusByEmail, setEnrollmentCredit } from "@/lib/enrollmentSheet";
import { DECLINED_INVITE_ERROR, type CheckoutInviteRow } from "@/lib/checkoutInvite";
import {
  RECORDS_UNAVAILABLE_ERROR,
  etransferCardUrl,
  etransferRowPlan,
  inviteServesPlayer,
  pickCardSeat,
  rowWaitsOnAnotherPlayer,
  pickEtransferSeat,
  seatNamesStored,
} from "@/lib/enrollGate";
import { ilikePattern, rowsWithEmail } from "@/lib/enrollmentLink";
import { normalizeEmail } from "@/lib/supabase/adminUsers";
import { INVALID_EMAIL_ERROR, isValidEmail } from "@/lib/botCheck";
import {
  cardPaidNote,
  duplicatePaymentNote,
  noteNamesDuplicate,
  noteSettledBy,
  noteWithoutMarks,
  paidInviteHit,
} from "@/lib/stripeOutcome";
import { cardPaymentIsLive } from "@/lib/payments";
import {
  LOCKED_FIELDS,
  editRefusal,
  markPaidRefusal,
  runOpeningMove,
  runDirectStatus,
  runReopen,
  storedSlots,
  storedStartDate,
  type DirectStatusResult,
  type OpeningResult,
  type ReopenResult,
  type SeatRecords,
} from "@/lib/cohortOpening";
import { paidSeatRows, readEnrollmentSheet } from "@/lib/seatCount";

// Server-side cohort operations (Phase 3): invite flow with expiring holds,
// minimum-to-run confirmation, session generation, and cancellation → make-up
// appending per src/lib/makeup.ts. All writes go through the service-role
// client, matching the enrollments/assessments model.

// ─── Row shapes ───────────────────────────────────────────────────────────────

export type InviteRow = {
  id: string;
  cohort_id: string;
  /** The account holder's email — one payer, one inbox, many players. */
  email: string;
  user_id: string | null;
  /** Which player on that account the spot is for (migration 0007). */
  participant_id?: string | null;
  token: string;
  status: "invited" | "paid" | "declined" | "expired";
  invited_at: string;
  expires_at: string;
  // Payment details (migration 0006) — undefined on rows read before it runs.
  payment_method?: PaymentMethod | null;
  payment_note?: string | null;
  paid_at?: string | null;
  /**
   * The player the seat is for (migration 0014), kept apart from the note the
   * coach's "Mark paid" replaces. Absent on rows read before 0014 runs.
   */
  player_name?: string | null;
  /**
   * The assessment booking whose $20 this seat's payment used (migration
   * 0018), kept when a paid mark is taken back, so marking it paid again
   * uses no second $20. Absent on rows read before 0018 runs.
   */
  credit_booking_id?: string | null;
};

export type SessionRow = {
  id: string;
  cohort_id: string;
  session_date: string;
  start_time: string;
  end_time: string;
  status: "scheduled" | "completed" | "cancelled";
  cancellation_reason: string | null;
  makeup_for: string | null;
  created_at: string;
};

// ─── Formatting helpers (shared by emails) ────────────────────────────────────

function fmtTime(t: string): string {
  const [h, m] = normTime(t).split(":").map(Number);
  const suffix = h >= 12 ? "pm" : "am";
  const hour = h % 12 || 12;
  return m === 0 ? `${hour}${suffix}` : `${hour}:${String(m).padStart(2, "0")}${suffix}`;
}

function fmtDateLong(iso: string): string {
  const [y, mo, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d)).toLocaleDateString("en-CA", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

function fmtDateShort(iso: string): string {
  const [y, mo, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d)).toLocaleDateString("en-CA", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function programTitle(programId: string): string {
  return programs.find((p) => p.id === programId)?.title ?? programId;
}

// ─── Invites ──────────────────────────────────────────────────────────────────

function newToken(): string {
  return randomBytes(24).toString("hex");
}

const siteUrl = () =>
  process.env.NEXT_PUBLIC_SITE_URL ?? "https://tennisbootcamp-seven.vercel.app";

/** Flip stale invited rows to expired. Called lazily on every invite read. */
export async function expireStaleInvites(cohortId?: string): Promise<void> {
  const supabase = createServiceClient();
  let query = supabase
    .from("cohort_invites")
    .update({ status: "expired" })
    .eq("status", "invited")
    .lt("expires_at", new Date().toISOString());
  if (cohortId) query = query.eq("cohort_id", cohortId);
  await query;
}

/** Player + account, so the invite list reads "Maya Chen · Dana Chen". */
export type InviteWithHousehold = InviteRow & {
  participant_name: string;
  account_name: string;
};

export async function listInvites(
  cohortId: string
): Promise<InviteWithHousehold[]> {
  await expireStaleInvites(cohortId);
  const supabase = createServiceClient();
  const { data } = await supabase
    .from("cohort_invites")
    .select("*")
    .eq("cohort_id", cohortId)
    .order("invited_at", { ascending: false });
  const rows = (data as InviteRow[]) ?? [];
  if (rows.length === 0) return [];

  const [participants, accounts] = await Promise.all([
    listPlayers().catch(() => [] as PlayerRecord[]),
    listAccounts().catch(() => new Map()),
  ]);
  const byId = new Map(participants.map((p) => [p.id, p]));
  const accountByEmail = new Map<string, string>();
  for (const [id, a] of accounts) {
    if (a.email) accountByEmail.set(a.email.trim().toLowerCase(), id);
  }
  const selfByAccount = new Map<string, PlayerRecord>();
  for (const p of participants) {
    if (p.relationship === "self" && !selfByAccount.has(p.account_id)) {
      selfByAccount.set(p.account_id, p);
    }
  }

  return rows.map((r) => {
    const accountId =
      byId.get(r.participant_id ?? "")?.account_id ??
      r.user_id ??
      accountByEmail.get(r.email.trim().toLowerCase()) ??
      null;
    const participant =
      byId.get(r.participant_id ?? "") ??
      (accountId ? selfByAccount.get(accountId) : undefined);
    const account = accountId ? accounts.get(accountId) : undefined;
    return {
      ...r,
      participant_name: participant?.full_name?.trim() || r.email,
      account_name: account?.name?.trim() || r.email,
    };
  });
}

/**
 * Invite a set of emails to a cohort: one personal single-use token each, a
 * hold of cohort.invite_hold_hours, and the branded invite email (with the
 * invitee's $20 credit already shown in the price math when they have one).
 * A draft cohort flips to `inviting`. Re-inviting an email issues a fresh
 * token — that's also the "re-invite after expiry" path.
 */
export async function createInvites(
  cohortId: string,
  emails: string[],
  /**
   * Optional player per email, positionally matched. Without it an invite goes
   * to the account holder — the pre-household behaviour.
   */
  participantIds?: (string | null)[]
): Promise<{ sent: number; emailed: number; errors: string[] }> {
  const cohort = await getCohortById(cohortId);
  if (!cohort || !cohort.dbStatus) {
    return { sent: 0, emailed: 0, errors: ["Cohort not found in the database."] };
  }
  if (!["draft", "inviting"].includes(cohort.dbStatus)) {
    return {
      sent: 0,
      emailed: 0,
      errors: [`Cohort is ${cohort.dbStatus} — invites go out from draft or open.`],
    };
  }

  const supabase = createServiceClient();
  const holdHours = cohort.inviteHoldHours ?? 48;
  const range = tierRangeForLevels(cohort.levelMin, cohort.levelMax);
  const tierNames = range
    ? range.min.id === range.max.id
      ? [range.min.name]
      : [range.min.name, range.max.name]
    : [];

  const errors: string[] = [];
  // `sent` counts invite rows written (a held spot); `emailed` counts the ones
  // the provider actually accepted. They are not the same number when email is
  // misconfigured, and the coach has to be told which is which.
  let sent = 0;
  let emailed = 0;

  // Without a key every send logs a stub and returns normally, so nothing
  // below may count those as delivered.
  const canEmail = emailConfigured();
  if (!canEmail) {
    errors.push(
      "Email is not configured (RESEND_API_KEY is unset), so no invite email was sent."
    );
  }

  // An invitation holds a spot (backlog #87), so none goes out beyond the
  // free seats: capacity less the paid seats, the seats being paid for and
  // the invited players' held spots. Sent anyway, the extra invitation would
  // promise a spot that the earlier invited players hold. A second
  // invitation to a player who already holds one is a re-invite and takes no
  // new spot. `held` is null until migration 0014 runs: an invitation then
  // holds nothing in the count, and none is refused, as before.
  const held = (await readHeldDetail([cohortId]))?.[cohortId] ?? null;
  const freeAtStart = held
    ? Math.max(0, cohort.capacityMax - (held.paidOnRecord ?? 0) - held.paying - held.invited.length)
    : null;
  let free = freeAtStart;
  const notInvited: string[] = [];

  // One invite per (email, player) pair, matched by position (audit M28): two
  // children under one parent's email are two pairs with the same email. A
  // map keyed by email used to fold them into one, so the second child got
  // the first child's spot.
  for (const [i, raw] of emails.entries()) {
    const email = raw.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      if (raw.trim()) errors.push(`"${raw.trim()}" doesn't look like an email.`);
      continue;
    }

    const token = newToken();
    const expiresAt = new Date(Date.now() + holdHours * 3600 * 1000).toISOString();
    const userId = await findUserIdByEmail(email);

    // Which player on that account the spot is for. An email-only invite goes
    // to the holder themselves; `participantIds` names someone else — and
    // then their own $20 assessment credit is the one the price math uses.
    const participantId =
      participantIds?.[i] ||
      (await resolveParticipantId({ accountId: userId, email }).catch(() => null));
    const participant = participantId
      ? await getParticipant(participantId).catch(() => null)
      : null;

    if (held && free !== null) {
      const reinvite = held.invited.some(
        (spot) => spot.email === email && spot.participantId === (participantId ?? null)
      );
      if (!reinvite) {
        if (free <= 0) {
          notInvited.push(participant?.full_name?.trim() || email);
          continue;
        }
        free -= 1;
      }
    }

    const inviteRow: Record<string, unknown> = {
      cohort_id: cohortId,
      email,
      user_id: userId,
      token,
      status: "invited",
      expires_at: expiresAt,
    };
    if (participantId) inviteRow.participant_id = participantId;

    // The row comes back so the $20 below is read by the invitation's own
    // place among the account's open invitations (backlog #87).
    const insert = () => supabase.from("cohort_invites").insert(inviteRow).select("*").maybeSingle();
    let { data: created, error } = await insert();
    if (error && /participant_id/i.test(error.message)) {
      // Migration 0007 hasn't been pasted yet — invite on the email alone.
      delete inviteRow.participant_id;
      ({ data: created, error } = await insert());
    }
    if (error) {
      errors.push(`${email}: ${error.message}`);
      continue;
    }

    sent++;

    // The invited player's credit, by the rule the amount due reads (#84):
    // an account's $20 is quoted to one invitation, never to each sibling's.
    // A read that fails (inviteCredit throws then, backlog #127) must not
    // lose this email or skip the players after it: the row is written and
    // the spot is held. The email then goes without a credit line. It never
    // states a $20 that could not be checked; the amount the family is
    // shown when they sign up is worked out then.
    const credit = await inviteCredit(
      (created as InviteRef | null) ?? { email, user_id: userId, participant_id: participantId }
    ).catch((err) => {
      console.error("Invite credit read failed; the email goes without a credit line:", err instanceof Error ? err.name : typeof err);
      return null;
    });
    const enrollUrl = `${siteUrl()}/enroll/${cohortId}?invite=${token}`;
    try {
      await sendCohortInviteEmail({
        to: email,
        participantName: participant?.full_name ?? null,
        tierNames,
        group: emailGroup(cohort),
        weeks: cohort.weeks,
        priceCents: cohort.priceCents,
        creditCents: credit ? Math.min(credit.creditCents, cohort.priceCents) : 0,
        holdHours,
        enrollUrl,
        locationLine: cohortWhereLine(cohort),
      });
      if (canEmail) emailed++;
    } catch (err) {
      // The spot is held and the token is valid — only the message failed.
      // Re-inviting the same email issues a fresh token and tries again.
      console.error("Invite email failed:", emailFailureForLog(err));
      if (canEmail) {
        errors.push(
          `${email}: spot held, but the email didn't go out ` +
            `(${err instanceof Error ? err.message : String(err)}). Re-invite to retry.`
        );
      }
    }
  }

  if (notInvited.length > 0 && freeAtStart !== null) {
    errors.push(inviteRoomRefusal(freeAtStart, notInvited));
  }

  if (sent > 0 && cohort.dbStatus === "draft") {
    await supabase.from("cohorts").update({ status: "inviting" }).eq("id", cohortId);
    // An inviting public cohort now renders on the program pages (audit M39).
    revalidateCohortPages();
  }

  return { sent, emailed, errors };
}

/**
 * Invite players, not emails (audit M28): the coach ticks names in "Who's
 * free" or on /admin/players, and each tick carries a participant id. The
 * invite goes to that player's account holder's inbox, the spot (and the
 * $20 credit lookup) is the player's own. An id that resolves to no account
 * email is reported, never guessed.
 */
export async function createInvitesForParticipants(
  cohortId: string,
  participantIds: string[]
): Promise<{ sent: number; emailed: number; errors: string[] }> {
  const ids = [...new Set(participantIds.map((id) => id.trim()).filter(Boolean))];
  if (ids.length === 0) return { sent: 0, emailed: 0, errors: ["Pick at least one player."] };
  const [players, accounts] = await Promise.all([
    listPlayers().catch(() => [] as PlayerRecord[]),
    listAccounts().catch(() => new Map<string, { email: string }>()),
  ]);
  const byId = new Map(players.map((p) => [p.id, p]));
  const emails: string[] = [];
  const pairedIds: string[] = [];
  const errors: string[] = [];
  for (const id of ids) {
    const player = byId.get(id);
    const email = player ? accounts.get(player.account_id)?.email?.trim() : "";
    if (!player || !email) {
      errors.push(`${player?.full_name?.trim() || "A player"}: no account email on file, so no invite.`);
      continue;
    }
    emails.push(email);
    pairedIds.push(id);
  }
  if (emails.length === 0) return { sent: 0, emailed: 0, errors };
  const result = await createInvites(cohortId, emails, pairedIds);
  return { ...result, errors: [...errors, ...result.errors] };
}

/** An invite as the account's own dashboard reads it (audit M25). */
export type AccountInvite = InviteRow & {
  /** Price minus this player's unused $20 credit, for an unpaid invite. */
  amountDueCents: number | null;
  /** The booking that $20 comes from, so a shared one is counted once. */
  creditBookingId: string | null;
};

/**
 * Every invite on one account (audit M25): by the account id, by the
 * account's email (invites store it lowercased) and by its players' ids.
 * Read only — expiry is judged by the caller against `expires_at`, so a
 * dashboard visit never writes. Missing tables or columns read as none.
 */
export async function listInvitesForAccount(input: {
  accountId: string;
  email: string;
  participantIds: string[];
  cohorts: Cohort[];
}): Promise<AccountInvite[]> {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return [];
  const supabase = createServiceClient();
  const email = input.email.trim().toLowerCase();
  const reads = [
    supabase.from("cohort_invites").select("*").eq("user_id", input.accountId),
    email ? supabase.from("cohort_invites").select("*").eq("email", email) : null,
    input.participantIds.length > 0
      ? supabase.from("cohort_invites").select("*").in("participant_id", input.participantIds)
      : null,
  ];
  const results = await Promise.all(reads.map((q) => (q ? q.then((r) => r, () => null) : null)));
  const byId = new Map<string, InviteRow>();
  for (const r of results) {
    for (const row of ((r?.data as InviteRow[] | null) ?? [])) byId.set(row.id, row);
  }
  const cohortById = new Map(input.cohorts.map((c) => [c.id, c]));
  const rows = [...byId.values()].sort((a, b) => a.invited_at.localeCompare(b.invited_at));
  const invites = await Promise.all(
    rows.map(async (row) => {
      const cohort = cohortById.get(row.cohort_id);
      const due =
        row.status === "paid" || !cohort
          ? null
          : await inviteAmountDue(row, cohort).catch(() => null);
      return {
        ...row,
        amountDueCents: due?.amountDueCents ?? null,
        creditBookingId: due?.creditBookingId ?? null,
      };
    })
  );
  // Each amount is its own agreement's (backlog #132). Two sign-ups that
  // have both lapsed can each have the same $20 off by their agreements
  // (backlog #129). The page counts a booking once when it adds a
  // household's transfer up, and would add the second child's back at the
  // full price, so the booking is named on the first of them only. The
  // amounts stay as they are.
  const named = new Set<string>();
  return invites.map((invite) => {
    const booking = invite.creditBookingId;
    if (!booking) return invite;
    if (named.has(booking)) return { ...invite, creditBookingId: null };
    named.add(booking);
    return invite;
  });
}

export type InviteLookup =
  | { state: "valid"; invite: InviteRow }
  | { state: "expired" }
  | { state: "invalid" };

/**
 * Resolve an invite token for the enroll page. Expires on read: a stale
 * `invited` row flips to `expired` before answering. A `paid` invite stays
 * valid so the payer can revisit their confirmation.
 */
export async function getInviteByToken(
  cohortId: string,
  token: string
): Promise<InviteLookup> {
  const supabase = createServiceClient();
  const { data } = await supabase
    .from("cohort_invites")
    .select("*")
    .eq("token", token)
    .eq("cohort_id", cohortId)
    .maybeSingle();
  if (!data) return { state: "invalid" };

  const invite = data as InviteRow;
  if (invite.status === "invited" && invite.expires_at < new Date().toISOString()) {
    await supabase
      .from("cohort_invites")
      .update({ status: "expired" })
      .eq("id", invite.id)
      .eq("status", "invited");
    return { state: "expired" };
  }
  if (invite.status === "expired") return { state: "expired" };
  if (invite.status === "declined") return { state: "invalid" };
  return { state: "valid", invite };
}

// ─── Confirmation ─────────────────────────────────────────────────────────────

/** One entry per player in the cohort: who is in, and whose inbox to use. */
export type CohortMember = { email: string; participantName: string | null };

/**
 * The records every paid seat leaves, for one or more cohorts: its paid
 * invites (each with its player's name, when one is on file) and its paid
 * enrollment rows. An enrollment read that fails counts none, which is the
 * count as it was before walk-ins counted; it never throws.
 */
async function paidSeatRecords(cohortIds: readonly string[]): Promise<{
  invites: (PaidInvite & { cohort_id: string })[];
  enrollments: (PaidEnrollment & { cohort_id: string | null })[];
}> {
  const ids = [...new Set(cohortIds.filter(Boolean))];
  if (ids.length === 0) return { invites: [], enrollments: [] };
  const supabase = createServiceClient();
  const [{ data: invites }, { data: enrollments, error }] = await Promise.all([
    supabase.from("cohort_invites").select("*").in("cohort_id", ids).eq("status", "paid"),
    supabase
      .from("enrollments")
      .select("cohort_id, contact_email, participant_name, status")
      .in("cohort_id", ids)
      .eq("status", "paid"),
  ]);
  if (error) console.error("Paid enrollments read failed (non-blocking):", error);

  const rows = (invites as InviteRow[] | null) ?? [];
  const participants = rows.some((r) => r.participant_id)
    ? await listPlayers().catch(() => [] as PlayerRecord[])
    : [];
  const byId = new Map(participants.map((p) => [p.id, p]));
  return {
    invites: rows.map((r) => ({
      cohort_id: r.cohort_id,
      ...paidInviteOf(r, byId.get(r.participant_id ?? "")?.full_name ?? r.player_name ?? null),
    })),
    enrollments: (enrollments as (PaidEnrollment & { cohort_id: string | null })[] | null) ?? [],
  };
}

/**
 * Members: every paid seat, invited or not (backlog #87; paidSeatList,
 * src/lib/paidSeats.ts). One entry per player, so a parent with two children
 * in the same cohort gets one email per child, and a seat that left both an
 * invite and an enrollment row is one member. A test payment (test_paid) is
 * no member (backlog #84): it never hears "confirmed", a cancellation or a
 * make-up meant for the group.
 */
export async function cohortMembers(cohortId: string): Promise<CohortMember[]> {
  const { invites, enrollments } = await paidSeatRecords([cohortId]);
  return paidSeatList(invites, enrollments);
}

/**
 * How many paid seats a cohort has: what the minimum-to-run is weighed
 * against, and the coach's "x/y paid to run" (backlog #87).
 */
export async function paidSeatsIn(cohortId: string): Promise<number> {
  const { invites, enrollments } = await paidSeatRecords([cohortId]);
  return paidSeatCount(invites, enrollments);
}

/** The same count for several cohorts at once, for the coach's list. */
export async function paidSeatsByCohort(cohortIds: readonly string[]): Promise<Map<string, number>> {
  const { invites, enrollments } = await paidSeatRecords(cohortIds);
  return paidSeatCounts(invites, enrollments);
}

/** One card payment on the cohort page (backlog #84). */
export type CohortPayment = {
  id: string;
  participantName: string | null;
  contactEmail: string | null;
  /** The enrollment row's status: paid, test_paid (and, after a refund or a dispute, refunded or disputed). */
  status: string;
  createdAt: string | null;
};

/** The enrollment row statuses the cohort page lists as payments. */
export const PAYMENT_ROW_STATUSES = ["paid", "test_paid", "refunded", "disputed"];

/**
 * The cohort's card payments, newest first, for the admin (backlog #84): so
 * a test payment is labelled a test, never mistaken for a seat. Rows still
 * pending (a checkout that was never finished) are not payments and are left
 * out. A read that fails lists none.
 */
export async function cohortPayments(cohortId: string): Promise<CohortPayment[]> {
  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from("enrollments")
    .select("id, participant_name, contact_email, status, created_at")
    .eq("cohort_id", cohortId)
    .in("status", PAYMENT_ROW_STATUSES)
    .order("created_at", { ascending: false });
  if (error) {
    console.error("Cohort payments read failed (non-blocking):", error);
    return [];
  }
  return ((data ?? []) as {
    id: string;
    participant_name: string | null;
    contact_email: string | null;
    status: string;
    created_at: string | null;
  }[]).map((r) => ({
    id: r.id,
    participantName: r.participant_name,
    contactEmail: r.contact_email,
    status: r.status,
    createdAt: r.created_at,
  }));
}

/** Distinct member emails (one per inbox, players collapsed). */
export async function memberEmails(cohortId: string): Promise<string[]> {
  return [...new Set((await cohortMembers(cohortId)).map((m) => m.email))];
}

/**
 * Generate the cohort's dated session rows if none exist yet (on confirmation,
 * and lazily for seeded already-confirmed cohorts). The unique index on
 * (cohort_id, session_date, start_time) makes double-generation harmless.
 */
export async function ensureCohortSessions(cohortId: string): Promise<void> {
  const cohort = await getCohortById(cohortId);
  if (!cohort || !cohort.dbStatus) return;

  const supabase = createServiceClient();
  const { count } = await supabase
    .from("cohort_sessions")
    .select("id", { count: "exact", head: true })
    .eq("cohort_id", cohortId);
  if ((count ?? 0) > 0) return;

  const planned = generateSessionDates(cohort.startDate, cohort.weeks, cohort.sessions);
  if (planned.length === 0) return;
  await supabase.from("cohort_sessions").upsert(
    planned.map((p) => ({
      cohort_id: cohortId,
      session_date: p.date,
      start_time: p.start,
      end_time: p.end,
      status: "scheduled",
    })),
    { onConflict: "cohort_id,session_date,start_time", ignoreDuplicates: true }
  );
}

export async function listSessions(cohortId: string): Promise<SessionRow[]> {
  const supabase = createServiceClient();
  const { data } = await supabase
    .from("cohort_sessions")
    .select("*")
    .eq("cohort_id", cohortId)
    .order("session_date", { ascending: true })
    .order("start_time", { ascending: true });
  return (data as SessionRow[]) ?? [];
}

function sessionLine(s: SessionRow): string {
  const day = dayNameForDate(s.session_date);
  const base = `${day} ${fmtDateShort(s.session_date)} · ${fmtTime(s.start_time)}–${fmtTime(s.end_time)}`;
  return s.makeup_for ? `${base} (make-up)` : base;
}

type InviteRef = Pick<
  InviteRow,
  | "id"
  | "email"
  | "status"
  | "expires_at"
  | "payment_method"
  | "payment_note"
  | "participant_id"
  | "user_id"
> &
  Partial<Pick<InviteRow, "invited_at" | "player_name" | "token" | "cohort_id" | "credit_booking_id">>;

async function findInviteById(cohortId: string, inviteId: string): Promise<InviteRef | null> {
  const supabase = createServiceClient();
  const { data } = await supabase
    .from("cohort_invites")
    .select("*")
    .eq("id", inviteId)
    .eq("cohort_id", cohortId)
    .maybeSingle();
  return (data as InviteRef | null) ?? null;
}

/**
 * The invite row (id + status) for a token, whatever the status. The checkout
 * route decides from it (`checkoutInviteLink`, src/lib/checkoutInvite.ts):
 * the id — never the token — goes into Stripe metadata (backlog #30), so a
 * hold that lapses between page load and paying still settles onto its own
 * invite row instead of the email fallback; a declined row is refused before
 * any Stripe session is created (backlog #34).
 */
export async function findInviteRefByToken(
  cohortId: string,
  token: string
): Promise<(CheckoutInviteRow & { participant_id?: string | null; player_name?: string | null }) | null> {
  const supabase = createServiceClient();
  const { data } = await supabase
    .from("cohort_invites")
    // The whole row: the checkout route also reads who the invitation names
    // (backlog #121). `*` and not the columns by name, so a database from
    // before a column's migration still answers.
    .select("*")
    .eq("token", token)
    .eq("cohort_id", cohortId)
    .maybeSingle();
  return (data as (CheckoutInviteRow & { participant_id?: string | null; player_name?: string | null }) | null) ?? null;
}

/**
 * Whether an invitation may be used for this player (backlog #121): one that
 * names a player is only ever used for that player. The rule is
 * inviteServesPlayer (src/lib/enrollGate.ts); this reads the one thing it
 * may need, the name on file of the account's player the invitation names,
 * and only for a typed player. A read that fails matches nobody: the player
 * gets a row of their own, never a share of someone else's.
 */
export async function inviteIsForPlayer(
  invite: { participant_id?: string | null; player_name?: string | null },
  player: { participantId?: string | null; name?: string | null },
  playerIndex: number
): Promise<boolean> {
  const named = (invite.participant_id ?? "").trim();
  const typedPlayer = !(player.participantId ?? "").trim();
  const onFile = named && typedPlayer ? await getParticipant(named).catch(() => null) : null;
  return inviteServesPlayer({ invite, nameOnFile: onFile?.full_name ?? null, player, playerIndex });
}

/**
 * Mark the invite paid and confirm the cohort once paid invites reach
 * capacity_min: status → confirmed, sessions generated, confirmed email to
 * every member. The invite is found by id (admin mark-paid, and since backlog
 * #30 the Stripe webhook and mock checkout too), else the newest live invite
 * for the email. Never by its token: that read left with backlog #39.
 *
 * `invited` and `expired` both flip to `paid` — paying inside checkout, or an
 * e-transfer landing late, honors a hold that lapsed in the meantime. The
 * transition table lives in src/lib/paymentTransitions.ts.
 *
 * Payment details (payment_method / payment_note / paid_at, migration 0006)
 * are written in the same update as the flip (fix round 132c). Only on a
 * database that hasn't run 0006 yet are they a second, best-effort update,
 * so the card path keeps working there.
 */
export async function markInvitePaidAndMaybeConfirm(params: {
  cohortId: string;
  email?: string;
  inviteId?: string;
  /** Narrows the email lookup when one account holds several invites. */
  participantId?: string;
  payment?: { method: PaymentMethod; note?: string | null };
  /**
   * Admin calls surface a missing or already-paid invite as an error. The
   * payment rails (Stripe webhook, mock checkout) stay silent and still run
   * the minimum-to-run check, exactly as they did when they looked the invite
   * up by token (backlog #30).
   */
  strict?: boolean;
  /**
   * False leaves the minimum-to-run check to the caller (safety review): the
   * Stripe webhook runs maybeConfirmCohort itself, as its last step, once the
   * payment's enrollment rows read paid. Everyone else confirms here.
   */
  confirm?: boolean;
  /**
   * The Stripe Checkout session behind a card payment (safety review). The
   * flip that settles the invite writes it into the invite's note, so a
   * refund gives back only an invite its own payment settled; and when the
   * invite is already paid by something else, the answer names it as a
   * second payment (`duplicateInviteId`) for the caller to flag.
   */
  cardSessionId?: string;
  /**
   * A card payment looked up by its email settles only onto the row for its
   * own player (backlog #122, pickCardSeat): the one that names this player,
   * else one that names nobody, never a brother's or sister's. `playerName`
   * is the payment's own record of the name; null when it could not be read.
   * Left out, the lookup by email is as it was (the newest row).
   *
   * With `inviteId` (fix round 122a): the row is not settled when it has
   * since come to wait on another player's e-transfer
   * (rowWaitsOnAnotherPlayer). The payment then settles onto its own
   * player's row, found as a lookup by `participantId` or `email` finds it,
   * or onto none. Left out, the row found by id is settled as it was.
   */
  seatFor?: { playerName: string | null; participantId?: string | null; email?: string };
}): Promise<{
  ok: boolean;
  error?: string;
  matched?: boolean;
  alreadyPaid?: boolean;
  duplicateInviteId?: string;
  /** The row the lookup landed on, if any. */
  inviteId?: string;
  /**
   * The row is paid by this very payment (backlog #122): this call marked
   * it, or an earlier delivery of the same card payment did. False for a row
   * something else had paid for.
   */
  settledByPayment?: boolean;
}> {
  const { cohortId, email, inviteId, payment } = params;
  let participantId = params.participantId;
  const cardSessionId = (params.cardSessionId ?? "").trim();
  let duplicateInviteId: string | undefined;
  // Invites store the address lowercased (createInvites, recordEtransferIntent).
  let address = normalizeEmail(email ?? "");
  const strict = params.strict ?? false;
  const supabase = createServiceClient();

  // Whether this call moved the invite to paid (a seat was marked paid now).
  let seatMarkedPaid = false;
  // Whether the row was already paid by this same card payment (a delivery
  // sent again).
  let paidByThisBefore = false;
  let target: InviteRef | null = null;
  // The row found by id was left alone: the payment's own player is looked up.
  let rerouted = false;
  if (inviteId) {
    target = await findInviteById(cohortId, inviteId);
    if (!target && strict) return { ok: false, error: "Invite not found." };
    // The row now waits on another player's e-transfer (fix round 122a):
    // this payment is looked up as its own player's, below.
    if (target && params.seatFor) {
      const named = (target.participant_id ?? "").trim();
      const own = (params.seatFor.participantId ?? "").trim();
      const onFile = named && !own ? await getParticipant(named).catch(() => null) : null;
      if (
        rowWaitsOnAnotherPlayer({
          row: target,
          nameOnFile: onFile?.full_name ?? null,
          player: { participantId: own, playerName: params.seatFor.playerName },
        })
      ) {
        target = null;
        rerouted = true;
        participantId = own || undefined;
        address = normalizeEmail(params.seatFor.email ?? "");
      }
    }
  }
  if ((!inviteId || rerouted) && (participantId || address)) {
    // With several players on one account the email alone is ambiguous, so
    // the participant narrows it. The newest-live-invite-for-the-email
    // fallback only serves a caller that names no participant (backlog #38);
    // the payment rails pass email alone solely for legacy sessions on a
    // cohort anyone may join (src/lib/enrollGate.ts inviteSettlement).
    const byParticipant = participantId
      ? await supabase
          .from("cohort_invites")
          .select("*")
          .eq("cohort_id", cohortId)
          .eq("participant_id", participantId)
          .in("status", PAYABLE_STATUSES)
          .order("invited_at", { ascending: false })
          .limit(1)
          .maybeSingle()
      : null;
    if (byParticipant?.data) {
      target = byParticipant.data as InviteRef;
    } else if (address && !participantId) {
      // Invites store the address lowercased: an exact match, so a wildcard
      // in a typed address lands on nobody else's invite (backlog #84).
      // Never an invitation that names an account's player (backlog #121):
      // a payment that names no player is not that player's, so it used to
      // settle a second child's payment onto the first child's invitation.
      // That player's own payment finds it by their id, above.
      // Nor one that names another typed player (backlog #122): with
      // `seatFor`, only the row for this payment's own player, or one that
      // names nobody. On a database that keeps no names apart (before
      // migration 0014) the newest row is taken, as it was.
      const { data } = await supabase
        .from("cohort_invites")
        .select("*")
        .eq("cohort_id", cohortId)
        .eq("email", address)
        .in("status", PAYABLE_STATUSES)
        .is("participant_id", null)
        .order("invited_at", { ascending: false });
      const rows = (data as InviteRef[] | null) ?? [];
      target =
        params.seatFor && seatNamesStored(rows)
          ? pickCardSeat({ rows, playerName: params.seatFor.playerName })
          : (rows[0] ?? null);
    }
  }

  if (target) {
    const plan = planMarkPaid(target, {
      method: payment?.method ?? "card",
      note: payment?.note,
      now: new Date(),
    });
    if (!plan.ok) {
      // Admin double-tap (or a paid invite re-hit by a duplicate webhook):
      // surface it to the admin, stay silent for the payment rails.
      if (strict) return { ok: false, error: plan.error };
      // A card payment on an invite something else already paid for is a
      // second payment; its own redelivery is not (safety review).
      const hit =
        cardSessionId && target.status === "paid" ? paidInviteHit(target.payment_note, cardSessionId) : null;
      if (hit === "duplicate") duplicateInviteId = target.id;
      paidByThisBefore = hit === "own";
    } else {
      const { status, ...details } = plan.patch;
      const flip = (patch: Record<string, unknown>) =>
        supabase
          .from("cohort_invites")
          .update(patch)
          .eq("id", target.id)
          .in("status", PAYABLE_STATUSES)
          .select("id")
          .maybeSingle();
      // A card payment's session goes into the note in the same statement as
      // the flip, so no delivery ever sees the invite paid without it.
      const session = cardSessionId ? { payment_note: cardPaidNote(cardSessionId, target.payment_note) } : {};
      // The payment's details go in that statement too (fix round 132c), so
      // no read ever finds the seat paid with no time of payment. Before,
      // they were a second update, and a count of a $20's paid seats made
      // between the two took this seat for the one paid first.
      let detailsWritten = true;
      let { data: flipped, error: flipError } = await flip({ status, ...details, ...session });
      if (flipError && /payment_method|payment_note|paid_at/i.test(flipError.message ?? "")) {
        // Migration 0006 hasn't been pasted yet: the flip on its own, as
        // before, and the details after it, best-effort.
        detailsWritten = false;
        ({ data: flipped, error: flipError } = await flip({ status, ...session }));
        if (flipError && cardSessionId && /payment_note/i.test(flipError.message)) {
          ({ data: flipped, error: flipError } = await flip({ status }));
        }
      }
      if (!flipped) {
        if (strict) {
          return { ok: false, error: "That invite changed state. Refresh and try again." };
        }
      } else {
        seatMarkedPaid = true;
        // The hold this seat waited on is a paid seat now (backlog #87).
        await markInviteHoldPaid(target.id);
        if (!detailsWritten) {
          const { error } = await supabase
            .from("cohort_invites")
            .update(details)
            .eq("id", target.id);
          if (error) {
            console.warn(
              "Invite payment details not recorded (run migration 0006?):",
              error.message
            );
          }
        }
      }
    }
  }

  // `matched`: the lookup landed on an invite row in this cohort (backlog
  // #38) — the payment rails use it to chain a household's later players and
  // to flag a payment that settled onto nothing. `alreadyPaid`: the lookup
  // found nothing payable only because this player's invite is paid already
  // (a Stripe retry of a settled session) — nothing to flag.
  let alreadyPaid = false;
  if (!target && !inviteId && (participantId || email)) {
    let q = supabase
      .from("cohort_invites")
      .select("*")
      .eq("cohort_id", cohortId)
      .eq("status", "paid");
    // By the email, only a seat that names no account's player (backlog
    // #121), as the lookup above: a sibling's paid invitation does not make
    // this payment "already paid".
    q = participantId ? q.eq("participant_id", participantId) : q.eq("email", address).is("participant_id", null);
    const { data } = await q.order("paid_at", { ascending: false });
    const paidRows = (data as InviteRef[] | null) ?? [];
    // By the email, with `seatFor`: a paid seat that names another typed
    // player is not this player's either (backlog #122), so it does not
    // quiet the coach's notice for a payment that matched nothing.
    const paid =
      !participantId && params.seatFor && seatNamesStored(paidRows)
        ? pickCardSeat({ rows: paidRows, playerName: params.seatFor.playerName })
        : (paidRows[0] ?? null);
    alreadyPaid = Boolean(paid);
    // By the player's own id only: an invite found by the email could be a
    // sibling's, so it is never called a second payment.
    if (
      paid &&
      participantId &&
      cardSessionId &&
      paidInviteHit(paid.payment_note, cardSessionId) === "duplicate"
    ) {
      duplicateInviteId = paid.id;
    }
  }

  if (params.confirm !== false) await maybeConfirmCohort(cohortId);
  // A seat marked paid shows on the cohort pages at once, whether or not it
  // confirmed the block (maybeConfirmCohort refreshes them only when it does).
  if (seatMarkedPaid) revalidateCohortPages();
  return {
    ok: true,
    matched: Boolean(target),
    alreadyPaid,
    duplicateInviteId,
    ...(target ? { inviteId: target.id, settledByPayment: seatMarkedPaid || paidByThisBefore } : {}),
  };
}

/**
 * A card payment has settled, and its price took these $20s off (backlog
 * #122). Each seat's own row is given the name of the $20 it used
 * (`credit_booking_id`, as an e-transfer's row is when the coach marks it
 * paid), and the coach's count of a $20 that came off more than one paid
 * seat is run for each of them (syncCreditTwiceLines, backlog #132: the one
 * count, never a second). Before, that count ran only when the coach marked
 * a seat paid or took a mark back, and a card-paid row named no $20: one
 * first used by card was never counted, so a second seat it came off drew
 * no line.
 *
 * `inviteId` is the row this payment settled for the seat, or null when it
 * settled onto none (there is no row to name; the count still runs). A row
 * is named only while it reads paid, only once the $20 reads used, and only
 * when it names none already: a row that kept the $20 of an earlier payment
 * keeps it, and is still counted here as a seat of this one. Safe on every delivery: a name written twice and a count run
 * twice change nothing. Never throws.
 */
export async function countCardSeatCredits(
  cohortId: string,
  uses: readonly { bookingId: string; inviteId: string | null }[]
): Promise<void> {
  for (const use of uses) {
    if (!use.bookingId) continue;
    let marked: (InviteRef & { cohort_id: string }) | undefined;
    try {
      const invite = use.inviteId ? await findInviteById(cohortId, use.inviteId) : null;
      if (invite?.status === "paid" && (await readCreditState(use.bookingId)) === "applied") {
        const named = (invite.credit_booking_id ?? "").trim();
        if (!named) await keepSeatCredit(invite.id, use.bookingId);
        // Counted as a paid seat of this $20 either way: this payment took
        // it off this seat.
        marked = { ...invite, cohort_id: cohortId };
      }
    } catch (err) {
      console.error("A card-paid seat's $20 was not named on its row (non-blocking):", err instanceof Error ? err.name : typeof err);
    }
    await syncCreditTwiceLines(use.bookingId, marked);
  }
}

/**
 * Tell the coach a second card payment came through an invite that was
 * already paid (safety review): one line in front of the invite's payment
 * note, where the cohort page shows it, naming the Stripe session to look up.
 * Guarded on the invite still being paid, and written once per session: the
 * payment that settled the invite, or one already named, changes nothing.
 * Never throws. Resolves to whether the note was written.
 */
export async function flagDuplicatePayment(
  cohortId: string,
  inviteId: string,
  sessionId: string
): Promise<boolean> {
  try {
    const invite = await findInviteById(cohortId, inviteId);
    if (!invite || invite.status !== "paid") return false;
    const note = invite.payment_note ?? null;
    if (noteSettledBy(note) === sessionId || noteNamesDuplicate(note, sessionId)) return false;
    const supabase = createServiceClient();
    const { data, error } = await supabase
      .from("cohort_invites")
      .update({ payment_note: duplicatePaymentNote(sessionId, note) })
      .eq("id", inviteId)
      .eq("status", "paid")
      .select("id")
      .maybeSingle();
    if (error) console.error("Second-payment note not written (non-blocking):", error.code ?? "unknown");
    return Boolean(data);
  } catch (err) {
    console.error(
      "Second-payment note not written (non-blocking):",
      err instanceof Error ? err.name : typeof err
    );
    return false;
  }
}

// ─── E-transfer rail (backlog #12) ────────────────────────────────────────────
// Cohorts with payment_mode = 'etransfer' collect money outside Stripe: the
// enroll wizard shows Interac instructions, the player taps "I've sent it"
// (recordEtransferIntent), and the coach marks the invite paid in the admin
// (adminMarkInvitePaid) — which reuses markInvitePaidAndMaybeConfirm so the
// minimum-to-run confirmation and its email behave exactly as after a card
// payment. Card checkout stays available on every cohort.

/**
 * The invite's price after the assessment credit, as the coach's screens
 * show it. It is the amount "Mark paid" will state on the receipt and the
 * amount the family's own pages show (backlog #132): one rule,
 * inviteAmountDue.
 */
export async function inviteAmountDueCents(invite: CreditInvite, cohort: Cohort): Promise<number> {
  return (await inviteAmountDue(invite, cohort)).amountDueCents;
}

/** The slice of an invite the credit rule reads; `id` and `invited_at` place it among its account's invitations. */
type CreditInvite = Pick<InviteRow, "email" | "participant_id" | "user_id"> &
  Partial<Pick<InviteRow, "id" | "invited_at" | "status" | "expires_at" | "payment_method" | "credit_booking_id">>;

/**
 * The $20 one invitation's price takes off, or null (backlog #87, #127).
 *
 * A player's own credit is theirs. One linked to the account but to no
 * player comes off once, for one child. Which child is one rule,
 * src/lib/agreementCredit.ts: a child whose sign-up was recorded keeps the
 * amount their written agreement states (the $20 their seat hold names, or
 * none), and the rest are weighed from what is left, earliest first. A $20
 * that an open payment elsewhere has reserved is nobody's to be quoted.
 * `claimed` are bookings earlier players on the same request already used;
 * those players' own rows (`claimedInviteIds`) are not weighed again.
 *
 * A seat whose payment already used a $20 (the coach marked it paid, then
 * took the mark back) keeps that one and takes no other: marking it paid
 * again uses nothing new.
 *
 * It fails closed (backlog #127): a read that fails throws
 * CreditRecordsUnavailable. Before, a failed read was taken for "nothing
 * recorded", and that one request worked the amount out by the old rule.
 */
async function inviteCredit(
  invite: CreditInvite,
  opts: {
    claimed?: Iterable<string>;
    participantId?: string | null;
    /** Invite rows of earlier players on the same request. */
    claimedInviteIds?: readonly string[];
    /**
     * The request's own seat: an untied hold it already has for it hides no
     * $20 from it. `cardHoldIds` are the holds its claim renewed from a card
     * checkout the family left unfinished (backlog #122).
     */
    exceptSeats?: { cohortId: string; email: string; seatKeys: readonly string[]; cardHoldIds?: readonly string[] };
    /** A hold the request has just taken for this seat and not yet settled. */
    pendingHoldId?: string | null;
  } = {}
): Promise<SeatCredit | null> {
  const accountId = invite.user_id ?? null;
  const own = opts.participantId ?? invite.participant_id ?? null;
  const now = new Date();
  // The $20 this seat's own payment used, when the row says so (0018).
  const used = (invite.credit_booking_id ?? "").trim();
  if (used && (await readCreditState(used)) === "applied") {
    return { bookingId: used, creditCents: ASSESSMENT_CREDIT_CENTS };
  }
  const sameRequest = opts.claimedInviteIds ?? [];
  type Sibling = Pick<
    InviteRow,
    "id" | "participant_id" | "status" | "invited_at" | "expires_at" | "payment_method" | "credit_booking_id"
  >;
  const siblings: Sibling[] = [];
  // A sibling's seat whose payment already used a $20 takes no other.
  const usedBySiblings: string[] = [];
  // The account's paid seats (backlog #129): the $20 one names is used, even
  // in the moment before its booking is marked so. They are never weighed.
  const paidSiblingIds: string[] = [];
  if (accountId) {
    let answer: { data: unknown; error: { code?: string | null } | null };
    try {
      answer = await createServiceClient()
        .from("cohort_invites")
        .select("*")
        .eq("user_id", accountId)
        .in("status", ["invited", "expired", "paid"]);
    } catch {
      throw new CreditRecordsUnavailable("invitations");
    }
    if (answer.error) {
      console.error("Sibling invites read failed:", answer.error.code ?? "unknown");
      throw new CreditRecordsUnavailable("invitations");
    }
    for (const row of (answer.data as Sibling[] | null) ?? []) {
      if (row.id === invite.id || sameRequest.includes(row.id)) continue;
      if ((row.credit_booking_id ?? "").trim()) usedBySiblings.push(row.credit_booking_id as string);
      else if (row.status === "paid") paidSiblingIds.push(row.id);
      else siblings.push(row);
    }
  }
  const asRow = (row: Sibling): CreditRow => ({
    id: row.id,
    participantId: row.participant_id ?? null,
    status: row.status,
    invitedAt: row.invited_at,
    expiresAt: row.expires_at,
    recorded: row.payment_method === "etransfer",
  });
  const target: CreditRow = {
    id: invite.id ?? PROSPECTIVE_INVITE_ID,
    participantId: own,
    // A seat just marked paid is weighed as it stood before the mark.
    status: !invite.status || invite.status === "paid" ? "invited" : invite.status,
    invitedAt: invite.invited_at ?? now.toISOString(),
    expiresAt: invite.expires_at ?? new Date(now.getTime() + 3600 * 1000).toISOString(),
    recorded: invite.payment_method === "etransfer",
  };
  // A row that does not exist yet has no hold tied to it, and its
  // placeholder id is no uuid: Postgres refuses the whole read for one
  // value that is not (22P02), and a refused read here is a 503.
  const holds = await readAgreementHolds(
    [
      ...siblings.map((row) => row.id),
      ...paidSiblingIds,
      ...(invite.id && invite.id !== PROSPECTIVE_INVITE_ID ? [invite.id] : []),
    ]
  );
  // A paid sibling's hold that was paid inside its own time kept the $20 it
  // had reserved: that payment's own record of the $20 it used.
  for (const hold of holds.tied) {
    if (
      hold.invite_id &&
      paidSiblingIds.includes(hold.invite_id) &&
      hold.status === "paid" &&
      hold.credit_booking_id &&
      hold.paid_at &&
      new Date(hold.paid_at).getTime() < new Date(hold.expires_at).getTime()
    ) {
      usedBySiblings.push(hold.credit_booking_id);
    }
  }
  const seats = opts.exceptSeats;
  const ownEmail = seats?.email.trim().toLowerCase();
  // A card checkout this family left unfinished is tied to no agreement
  // (backlog #122, ownUnfinishedCardHold). Its hold is read as tied to
  // nothing, unless the row it is tied to has an e-transfer sign-up on
  // record: that hold was the sign-up's own before the card checkout renewed
  // it, and still carries what the sign-up agreed to.
  const recordedRows = new Set([...siblings.map(asRow), target].filter((row) => row.recorded).map((row) => row.id));
  const leftUnfinished = (h: SeatHold) =>
    Boolean(seats) &&
    ownUnfinishedCardHold(h, seats as NonNullable<typeof seats>) &&
    !(h.invite_id && recordedRows.has(h.invite_id));
  const bookings = await loadCreditBookingsOrThrow({
    accountId,
    participantIds: [own, ...siblings.map((row) => row.participant_id ?? null)].filter((id): id is string => Boolean(id)),
  });
  return creditForInvite({
    target,
    others: siblings.map(asRow),
    holds: holds.tied.filter((h) => !leftUnfinished(h)),
    // The caller's own seat, held and tied to nothing (a card checkout left
    // unfinished), hides no $20 from it. A brother's or sister's stays
    // theirs: it reads as an open payment elsewhere.
    liveCreditHolds: holds.live
      .map((h) => (leftUnfinished(h) ? { ...h, invite_id: null } : h))
      .filter(
        (h) =>
          !(seats && !h.invite_id && h.cohort_id === seats.cohortId && h.email === ownEmail && seats.seatKeys.includes(h.seat_key))
      ),
    bookings,
    accountId,
    claimed: [...(opts.claimed ?? []), ...usedBySiblings],
    now,
    pendingHoldId: opts.pendingHoldId ?? null,
  });
}

/**
 * What a recorded sign-up's own written agreement took off: the $20 it
 * names, and whether that $20 has been withdrawn since.
 */
type AgreedCredit = SeatCredit & {
  /**
   * The assessment the $20 came from is now marked unpaid or refunded. The
   * amount still stands; the $20 is not there to be marked used.
   */
  withdrawn: boolean;
};

/**
 * The $20 a recorded sign-up's own written agreement took off, or null
 * (backlog #132; agreementBooking, src/lib/agreementCredit.ts). It is asked
 * only after inviteCredit answered none, by the amount a sign-up is shown
 * (inviteAmountDue) and by the coach's "Mark paid". So a receipt, the
 * coach's screen and the family's pages always read what that sign-up's
 * agreement states, whoever has the $20 today.
 *
 * That holds for a $20 that was withdrawn since, too (fix round 132b): its
 * assessment was marked unpaid or refunded after the family was told the
 * amount in writing. The amount stands and `withdrawn` says so, so that the
 * mark uses no $20 and the coach is told. Before, such a sign-up read the
 * full price against its agreement, and which of two children that happened
 * to could turn on the order their transfers were marked in.
 *
 * Never by a sign-up in progress: a new quote is inviteCredit's alone, so a
 * $20 that is used, reserved or withdrawn is never quoted anew from here.
 * Nothing is reserved or marked used here.
 *
 * It reads the holds tied to this invitation and the state of the $20 the
 * agreement names. It fails closed, as inviteCredit does: a read that fails
 * throws CreditRecordsUnavailable.
 */
async function ownAgreementCredit(invite: CreditInvite): Promise<AgreedCredit | null> {
  // Only a sign-up that was recorded has an agreement: anything else is
  // answered without a read.
  if (!invite.id || invite.id === PROSPECTIVE_INVITE_ID || invite.payment_method !== "etransfer") return null;
  const holds = await readAgreementHolds([invite.id]);
  const booking = agreementBooking({ id: invite.id, recorded: true }, holds.tied, new Date());
  if (!booking) return null;
  return {
    bookingId: booking,
    creditCents: ASSESSMENT_CREDIT_CENTS,
    withdrawn: (await readCreditState(booking)) === "gone",
  };
}

/**
 * The amount an invitation is shown, plus the booking whose $20 it takes
 * off (if any). One rule for the coach's screens (inviteAmountDueCents), the
 * family's own pages (listInvitesForAccount) and, by the same two steps,
 * the receipt (adminMarkInvitePaid).
 *
 * The credit is the one the invite row itself reaches: its player's own, else
 * one linked to its account but to no player (creditsForSeats): the
 * participant and the account the coach's invite (or a signed-in session)
 * named, never one found by the invite's email (backlog #84).
 *
 * When that rule finds none for a recorded sign-up whose own agreement took
 * a $20 off, the agreement's amount stands (backlog #132, ownAgreementCredit),
 * whether that $20 stands, is used or was withdrawn. No booking is named for
 * it then: that $20 is somebody else's on today's records, or nobody's, and
 * the family's page counts a booking once.
 *
 * A new quote never comes through here: the sign-up route reads inviteCredit
 * (etransferSeatCredit), so this changes no amount a new agreement states.
 */
export async function inviteAmountDue(
  invite: CreditInvite,
  cohort: Cohort
): Promise<{ amountDueCents: number; creditBookingId: string | null }> {
  const credit = await inviteCredit(invite);
  const agreed = credit ? null : await ownAgreementCredit(invite);
  return {
    amountDueCents: amountDueCents(cohort.priceCents, (credit ?? agreed)?.creditCents ?? 0),
    creditBookingId: credit?.bookingId ?? null,
  };
}

/** Mark paid, refused because the records behind the amount could not be read. */
export const MARK_PAID_RECORDS_ERROR =
  "Couldn't read this player's records, so nothing was marked. Try again, or email info@tennisbootcamp.ca.";

/** What the mark-paid receipt did, for the admin's confirmation line. */
export type ReceiptOutcome =
  | { status: "sent" }
  | { status: "skipped"; detail: string }
  | { status: "failed"; detail: string };

/**
 * Coach confirms an e-transfer arrived: invite → paid (with method, note,
 * paid_at), the enrollee's assessment credit is consumed, and the enrollment
 * row (Supabase + Sheet) flips to paid so seat counts and the dashboard agree.
 * Then the same confirmation path as a card payment.
 *
 * Last, the player gets a receipt (backlog #15). It lives here and not in
 * markInvitePaidAndMaybeConfirm on purpose: the Stripe webhook and the
 * checkout routes share that function, and card payers already have a Stripe
 * receipt — their path must stay exactly as it was. planPaymentReceipt keeps
 * a double-tap silent and stands the receipt down when this payment is the one
 * that confirmed the cohort, because maybeConfirmCohort has then already
 * emailed every paid member the schedule. The send is awaited but never
 * blocking: a Resend failure leaves the invite paid and is reported back.
 */
export async function adminMarkInvitePaid(
  cohortId: string,
  inviteId: string,
  note?: string | null
): Promise<{ ok: boolean; error?: string; receipt?: ReceiptOutcome; creditNotRecorded?: true }> {
  const invite = await findInviteById(cohortId, inviteId);
  if (!invite) return { ok: false, error: "Invite not found." };

  const cohortBefore = await getCohortById(cohortId);
  // A draft takes no payment (backlog #96): refused before anything is
  // written (the invite, the sign-up rows, the Sheet, the $20, an email),
  // with the line that says how to open the cohort again. A hold that lapsed
  // no longer stops a cohort going back to draft, and its invite stays
  // payable, so without this a draft could end up holding a paid seat.
  // A cohort that could not be read is refused the same way, with its own
  // line: its status is unknown, and nothing is marked on a guess.
  const refused = markPaidRefusal(cohortBefore);
  if (refused) return { ok: false, error: refused };
  // The $20 this seat's amount takes off, read once and before anything is
  // written (backlog #127): the receipt states it and the settlement spends
  // it, so the two cannot differ. If the records cannot be read, nothing is
  // marked: an amount is never worked out on a guess.
  // A recorded sign-up is marked at the amount its own agreement states
  // (backlog #132): when today's rule finds it no $20, the agreement's still
  // comes off, and the coach is told below if that $20 has now come off
  // more than one paid seat.
  // An agreement's $20 that was withdrawn since comes off the amount too,
  // and is no seat credit: nothing is marked used, the row names no $20, and
  // the coach is told below.
  let seatCredit: SeatCredit | null;
  let withdrawnBooking: string | null = null;
  try {
    seatCredit = await inviteCredit(invite);
    if (!seatCredit) {
      const agreed = await ownAgreementCredit(invite);
      if (agreed?.withdrawn) withdrawnBooking = agreed.bookingId;
      else if (agreed) seatCredit = { bookingId: agreed.bookingId, creditCents: agreed.creditCents };
    }
  } catch (err) {
    console.error("Mark paid refused, the credit records could not be read:", err instanceof Error ? err.name : typeof err);
    return { ok: false, error: MARK_PAID_RECORDS_ERROR };
  }
  // The row names its $20 before it turns paid (backlog #129). Before, a
  // row was paid for a moment with its $20 still reading unused and named
  // nowhere, and a sibling's "I've sent it" in that moment was quoted the
  // same $20. A mark that is then refused takes the name back off.
  const namedEarly =
    seatCredit && (invite.credit_booking_id ?? "").trim() !== seatCredit.bookingId
      ? await keepSeatCredit(invite.id, seatCredit.bookingId)
      : false;
  const result = await markInvitePaidAndMaybeConfirm({
    cohortId,
    inviteId,
    payment: { method: "etransfer", note },
    strict: true,
  });
  if (!result.ok) {
    if (namedEarly && seatCredit) {
      await restoreSeatCredit(invite.id, seatCredit.bookingId, (invite.credit_booking_id ?? "").trim() || null);
    }
    return result;
  }

  // An invitation nobody recorded a sign-up on had no agreement. Paid at the
  // full price, a hold that an unfinished request left on it keeps no $20:
  // the mark makes the row read as an e-transfer sign-up from here on, and
  // that hold would then read as an agreement that took $20 off.
  if (!seatCredit && invite.payment_method !== "etransfer") await clearInviteHoldCredit(invite.id);

  // What came off the amount: the seat's $20, or the $20 its agreement took
  // off and that was withdrawn since.
  const offCents = seatCredit?.creditCents ?? (withdrawnBooking ? ASSESSMENT_CREDIT_CENTS : 0);
  const amountCents = cohortBefore ? amountDueCents(cohortBefore.priceCents, offCents) : null;

  const settled = await settleEtransferEnrollment(cohortId, invite, seatCredit, offCents).catch((err) => {
    console.error("E-transfer settlement bookkeeping failed (non-blocking):", err);
    return { creditNotRecorded: false };
  });
  // A $20 whose "used" write failed is not yet this seat's on record: the
  // name written before the mark comes back off, and "Record the $20" keeps
  // it once the write goes through, as before.
  if (settled.creditNotRecorded && namedEarly && seatCredit) {
    await restoreSeatCredit(invite.id, seatCredit.bookingId, (invite.credit_booking_id ?? "").trim() || null, true);
  }
  // The seat is marked paid either way. A $20 whose "used" write failed is
  // said on the coach's receipt line, with the step that records it (backlog
  // #108): logged only, it stayed spendable and nobody saw it.
  const credit = settled.creditNotRecorded ? { creditNotRecorded: true as const } : {};
  if (seatCredit) await syncCreditTwiceLines(seatCredit.bookingId, { ...invite, cohort_id: cohortId });
  if (withdrawnBooking) await flagCreditWithdrawn(cohortId, invite, withdrawnBooking);

  const cohortAfter = await getCohortById(cohortId);
  const decision = planPaymentReceipt({
    statusBefore: invite.status,
    // With an inviteId, markInvitePaidAndMaybeConfirm only reports ok on a
    // guarded flip — a refused plan or a lost race returns an error above.
    flipped: true,
    cohortStatusBefore: cohortBefore?.dbStatus ?? null,
    cohortStatusAfter: cohortAfter?.dbStatus ?? null,
  });
  if (!decision.send) {
    return { ok: true, receipt: { status: "skipped", detail: RECEIPT_SKIP[decision.reason] }, ...credit };
  }

  const receipt = await sendMarkPaidReceipt(invite, cohortAfter ?? cohortBefore ?? null, amountCents);
  return { ok: true, receipt, ...credit };
}

/**
 * The coach's "Needs a look" lines for one $20 that has come off more than
 * one paid seat (backlog #132): one line for each paid seat after the first,
 * on that seat's cohort page. Asked after every mark that took a $20 off,
 * however that $20 was found, and after every mark taken back. The paid
 * seats are their own check, across the rows that name the booking
 * (honouredSeats), so the lines do not depend on which rule set an amount,
 * on who paid in time, or on which mark came first.
 *
 * The lines are worked out whole each time, from every paid seat and every
 * line on record (planCreditTwiceLines): a seat with no line gets one, named
 * by the $20 and the seat; a seat that is no longer a paid seat after the
 * first has its line closed; one that becomes one again has it opened
 * again. So two seats marked in the same moment have a line each (the
 * database keeps one row for each name), and a seat marked after another's
 * mark was taken back has its own. A line the coach closed stays closed
 * while its seat stays where it is. Nothing is deleted.
 *
 * `marked` is the seat a mark has just paid. It counts as a paid seat of
 * this $20 even when its row does not name it yet (the $20's "used" write
 * failed, and "Record the $20" will name it), for as long as its row still
 * reads paid.
 *
 * A seat paid at its agreement's amount on a $20 that was withdrawn names no
 * $20 and has a line of its own (flagCreditWithdrawn). Once the assessment
 * is paid for again, that seat did have this $20 off: it counts among the
 * paid seats here, so the next seat gets its line, and its own line, whose
 * words are no longer true, is closed. If the assessment is marked unpaid or
 * refunded again, the next count puts both back (planWithdrawnLines).
 *
 * The lines are worked out again until a pass changes nothing, eight passes
 * at most (fix round 132c; it was three until 132d, and three were not
 * always enough). Two presses at the same moment each read the records and
 * then write, so the one that read first can write last, from what is no
 * longer so. Reading again after its own writes, it sees what the other
 * press did and puts it right.
 *
 * Each line names the seat paid first, with its cohort and its player when
 * they are not the line's own. Nothing is charged, refunded or reserved: the
 * coach decides. Until migration 0018 runs no row names its $20, so there is
 * nothing to count and no line. Never throws.
 */
const CREDIT_LINE_PASSES = 8;

async function syncCreditTwiceLines(bookingId: string, marked?: InviteRef & { cohort_id: string }): Promise<void> {
  try {
    for (let pass = 0; pass < CREDIT_LINE_PASSES; pass++) {
      if (!(await syncCreditTwiceLinesOnce(bookingId, marked))) return;
    }
  } catch (err) {
    console.error("A $20 that came off two agreements was not noted (non-blocking):", err instanceof Error ? err.name : typeof err);
  }
}

/** One pass of syncCreditTwiceLines. True when it wrote something: the records are then read again. */
async function syncCreditTwiceLinesOnce(bookingId: string, marked?: InviteRef & { cohort_id: string }): Promise<boolean> {
  const supabase = createServiceClient();
  // The lines are read first and the seats last, so that as little as can
  // be happens between reading who is paid and writing what follows from it.
  const goneLines = await listPaymentFlagsByRef([CREDIT_WITHDRAWN_KIND], `${bookingId}|%`);
  const lines = await listPaymentFlagsByRef([CREDIT_QUOTED_TWICE_KIND], `${bookingId}|%`);
  const stands = goneLines.length > 0 ? await assessmentStands(bookingId) : false;
  const { data, error } = await supabase
    .from("cohort_invites")
    .select("*")
    .eq("credit_booking_id", bookingId)
    .eq("status", "paid");
  if (error) {
    if (!/credit_booking_id/i.test(error.message ?? "")) {
      console.error("The paid seats of a $20 could not be read (non-blocking):", error.code ?? "unknown");
    }
    return false;
  }
  type Seat = Pick<InviteRow, "id" | "cohort_id" | "email" | "participant_id"> & {
    player_name?: string | null;
    paid_at?: string | null;
  };
  const paid: Seat[] = [...((data as InviteRow[] | null) ?? [])];
  if (marked && !paid.some((row) => row.id === marked.id)) {
    // Only while its row still reads paid: a mark taken back in the same
    // moment is no paid seat, whatever this mark saw.
    const { data: now } = await supabase.from("cohort_invites").select("*").eq("id", marked.id).maybeSingle();
    const row = now as InviteRow | null;
    if (row?.status === "paid") paid.push({ ...marked, paid_at: row.paid_at ?? new Date().toISOString() });
  }
  // The seats paid on this $20 while it was withdrawn, by their own lines.
  let gone: ReturnType<typeof planWithdrawnLines> = { counted: [], close: [], reopen: [] };
  if (goneLines.length > 0) {
    const ids = [...new Set(goneLines.map((line) => creditLineOf(line.ref)?.inviteId ?? "").filter(Boolean))];
    const { data: found, error: readError } = await supabase.from("cohort_invites").select("*").in("id", ids).eq("status", "paid");
    if (readError) {
      console.error("The paid seats of a withdrawn $20 could not be read (non-blocking):", readError.code ?? "unknown");
      return false;
    }
    const rows = (found as InviteRow[] | null) ?? [];
    gone = planWithdrawnLines({ bookingId, stands, lines: goneLines, paidSeats: rows.map((row) => row.id) });
    for (const inviteId of gone.counted) {
      const row = rows.find((r) => r.id === inviteId);
      if (row && !paid.some((seat) => seat.id === row.id)) paid.push(row);
    }
  }
  const seats = honouredSeats({
    bookingId,
    paid: paid.map((row): PaidCreditRow => ({ id: row.id, paidAt: row.paid_at ?? null, creditBookingId: bookingId })),
  });
  const plan = planCreditTwiceLines({ bookingId, extraSeats: seats?.extraInviteIds ?? [], lines });

  // Each write lands only while the line is as it was read (patchPaymentFlag),
  // open or closed included (fix round 132d): a set-aside worked out from a
  // closed line, written after another press opened that line again, left
  // it open with the mark on it, on a seat that was not paid.
  for (const line of plan.setAside) {
    await patchPaymentFlag(
      line.id,
      { detail: creditLineDetailSetAside(line.detail), ...(line.open ? { open: false } : {}) },
      { open: line.open, detail: line.detail }
    );
  }
  for (const line of gone.close) {
    await patchPaymentFlag(line.id, { open: false, detail: creditWithdrawnDetail("stands") }, { open: true, detail: line.detail });
  }
  for (const line of gone.reopen) await patchPaymentFlag(line.id, { open: true, detail: null }, { detail: line.detail });
  let wrote = plan.setAside.length + gone.close.length + gone.reopen.length > 0;
  if (!seats || plan.write.length + plan.reopen.length + plan.refresh.length === 0) return wrote;

  const byId = new Map(paid.map((row) => [row.id, row]));
  const first = byId.get(seats.firstInviteId) as Seat;
  const names = new Map<string, string>();
  const nameOf = async (row: Seat) => {
    if (!names.has(row.id)) {
      names.set(
        row.id,
        ((row.participant_id ? (await getParticipant(row.participant_id).catch(() => null))?.full_name : null) ??
          seatNameOf(row) ??
          "").trim()
      );
    }
    return names.get(row.id) as string;
  };
  const labels = new Map<string, string>();
  /** What one seat's line says of the seat paid first. */
  const about = async (seat: Seat) => {
    const player = await nameOf(seat);
    const otherPlayer = await nameOf(first);
    const sameChild =
      seat.participant_id && first.participant_id
        ? seat.participant_id === first.participant_id
        : normalizeParticipantName(player) === normalizeParticipantName(otherPlayer);
    const elsewhere = first.cohort_id !== seat.cohort_id;
    if (elsewhere && !labels.has(first.cohort_id)) {
      labels.set(first.cohort_id, ((await getCohortById(first.cohort_id).catch(() => null))?.label ?? "").trim());
    }
    return {
      player,
      detail: creditQuotedTwiceDetail({
        cohort: elsewhere ? labels.get(first.cohort_id) || null : null,
        sameCohort: !elsewhere,
        player: sameChild ? null : otherPlayer || null,
      }),
    };
  };
  for (const inviteId of plan.write) {
    const seat = byId.get(inviteId) as Seat;
    const { player, detail } = await about(seat);
    await recordPaymentFlag({
      kind: CREDIT_QUOTED_TWICE_KIND,
      ref: creditQuotedTwiceRef(bookingId, seat.id),
      cohortId: seat.cohort_id,
      email: seat.email,
      playerName: player || null,
      detail,
    });
  }
  for (const line of plan.reopen) {
    const { detail } = await about(byId.get(line.inviteId) as Seat);
    await patchPaymentFlag(line.id, { open: true, detail }, { detail: line.detail });
  }
  wrote ||= plan.write.length + plan.reopen.length > 0;
  for (const line of plan.refresh) {
    const { detail } = await about(byId.get(line.inviteId) as Seat);
    if (detail === line.detail) continue;
    await patchPaymentFlag(line.id, { detail }, { open: true, detail: line.detail });
    wrote = true;
  }
  return wrote;
}

/**
 * The coach's "Needs a look" line for a seat marked paid at its agreement's
 * amount after the $20 that agreement took off was withdrawn (fix round
 * 132b). One line for the seat, named by the $20 and the seat. A mark taken
 * back closes it (closeLinesOfUnpaidSeat), and the mark made again opens it
 * again, whatever its state before. It is closed too once the assessment is
 * paid for again (syncCreditTwiceLines): its words are then no longer true. Nothing is charged, refunded or marked
 * used: the coach decides. Never throws.
 *
 * The line is written, or opened again, only while the seat's row still
 * reads paid, read again just before (fix round 132d). A mark taken back in
 * the same moment, from another tab, had already closed the seat's lines:
 * the line written after it stayed open on a seat that was not paid. A line
 * opened again is written only while it is as it was read. The row is read
 * once more after the write: a mark taken back between the read and the
 * write found no line to close, so the line is closed and set aside here.
 */
async function flagCreditWithdrawn(cohortId: string, invite: InviteRef, bookingId: string): Promise<void> {
  try {
    const ref = creditWithdrawnRef(bookingId, invite.id);
    const player =
      ((invite.participant_id ? (await getParticipant(invite.participant_id).catch(() => null))?.full_name : null) ??
        seatNameOf(invite) ??
        "").trim();
    if (!(await seatReadsPaid(invite.id))) return;
    const written = await recordPaymentFlag({
      kind: CREDIT_WITHDRAWN_KIND,
      ref,
      cohortId,
      email: invite.email,
      playerName: player || null,
    });
    if (written === null) return;
    if (written === false) {
      for (const line of await listPaymentFlagsByRef([CREDIT_WITHDRAWN_KIND], ref)) {
        if (!line.resolved_at && !line.detail) continue;
        if (!(await seatReadsPaid(invite.id))) return;
        await patchPaymentFlag(line.id, { open: true, detail: null }, { open: !line.resolved_at, detail: line.detail ?? null });
      }
    }
    if ((await seatReadsPaid(invite.id)) !== false) return;
    for (const line of await listPaymentFlagsByRef([CREDIT_WITHDRAWN_KIND], ref)) {
      await patchPaymentFlag(line.id, { open: false, detail: creditWithdrawnDetail("setAside") });
    }
  } catch (err) {
    console.error("A withdrawn $20 on a paid agreement was not noted (non-blocking):", err instanceof Error ? err.name : typeof err);
  }
}

/**
 * Whether a seat's row reads paid at this moment. Null when the row cannot
 * be read: no line is then written on a guess, and none is closed on one.
 */
async function seatReadsPaid(inviteId: string): Promise<boolean | null> {
  const { data, error } = await createServiceClient().from("cohort_invites").select("*").eq("id", inviteId).maybeSingle();
  if (error) return null;
  return (data as InviteRow | null)?.status === "paid";
}

/**
 * A paid mark was taken back: the seat's own lines about its $20 no longer
 * hold (fix round 132b). Its line for a $20 that came off two agreements is
 * closed, and the lines of that $20's other seats are worked out again: a
 * seat that was paid after this one may now be the first. Its line for a
 * withdrawn $20 is closed and set aside, so the seat is not counted as one
 * that had that $20 off while it is unpaid. Before, such a line stayed on
 * the page naming a seat that was not paid. Never throws.
 */
async function closeLinesOfUnpaidSeat(invite: InviteRef): Promise<void> {
  try {
    const mine = await listPaymentFlagsByRef([CREDIT_QUOTED_TWICE_KIND, CREDIT_WITHDRAWN_KIND], `%|${invite.id}`);
    const bookings = new Set<string>();
    const named = (invite.credit_booking_id ?? "").trim();
    if (named) bookings.add(named);
    for (const line of mine) {
      const name = creditLineOf(line.ref);
      if (line.kind === CREDIT_WITHDRAWN_KIND) {
        // Closed and set aside: the seat is no paid seat of that $20 now,
        // and the others of it are counted again without it. Closed in the
        // same write whatever was read (fix round 132d): a line read closed
        // and opened since would keep the mark and stay open.
        await patchPaymentFlag(line.id, { open: false, detail: creditWithdrawnDetail("setAside") });
        if (name) bookings.add(name.bookingId);
        continue;
      }
      if (name) bookings.add(name.bookingId);
    }
    for (const bookingId of bookings) await syncCreditTwiceLines(bookingId);
  } catch (err) {
    console.error("The lines of a seat marked unpaid were not closed (non-blocking):", err instanceof Error ? err.name : typeof err);
  }
}

/**
 * Record the $20 of a paid invite as used, again (backlog #108): the step
 * behind "Record the $20", for a mark-paid whose credit write failed. It is
 * the same credit the mark-paid reached (inviteCredit) and the same guarded
 * write, so a credit already recorded changes nothing. On success the
 * group's flag for it is closed.
 *
 * The line leaves the page only once the booking it names no longer reads
 * unused (backlog #110). While another open payment has that $20 reserved
 * (a card checkout, or an e-transfer on its way), no credit is found for
 * this seat, yet the $20 still reads unused: if that payment is never
 * finished, it can come off a price again. Before, that case answered "It
 * was already used" and cleared the line, so nothing was left to warn the
 * coach. Now nothing is written, the line stays, and the answer says why
 * (`heldByPayment`); the next press records the $20 once it is free, or
 * clears the line once it is used.
 *
 * When the $20 reads used and another payment's own record names that
 * booking (a paid seat that is not this one), the family had it off two
 * prices: the answer says so (`usedOn`, fix round 110b), naming the other
 * cohort and player when the records hold them, and the line clears as for
 * any $20 with nothing left. Before, that case only said "It was already
 * used", and nothing told the coach there was $20 to settle.
 */
export async function adminRecordInviteCredit(
  cohortId: string,
  inviteId: string
): Promise<{
  ok: boolean;
  error?: string;
  recorded?: boolean;
  nothingLeft?: true;
  heldByPayment?: true;
  usedOn?: CreditOtherUse;
}> {
  const invite = await findInviteById(cohortId, inviteId);
  if (!invite) return { ok: false, error: "Invite not found." };
  if (invite.status !== "paid") return { ok: false, error: "Mark this invite paid first." };
  const credit = await inviteCredit(invite).catch(() => null);
  if (!credit) {
    // No credit was found for this seat. The booking the line names decides
    // what that means: still unused (reserved by an open payment, or it
    // could not be read), and the line stays; used, and it leaves.
    const flagged = await openCreditFlagBooking(invite.id);
    if (flagged && (await creditReadsUnused(flagged)) !== false) {
      const reserved = await readReservedCredits({ bookingIds: [flagged] });
      return reserved.includes(flagged)
        ? { ok: true, recorded: false, heldByPayment: true }
        : { ok: true, recorded: false };
    }
    // No unused $20 is left for this seat: it was recorded in the meantime,
    // or used on another price. There is nothing to write, so the coach is
    // told that, and the seat's line leaves the page (108b: it answered
    // "recorded" and the line stayed for good).
    // Who used it, when another payment's record says: read before the
    // line is cleared, since the line is what names the booking.
    const usedOn = flagged ? await creditOtherUse(cohortId, invite, flagged) : null;
    await resolvePaymentFlags({ kind: "credit_not_recorded", detail: `invite:${invite.id}` });
    return { ok: true, recorded: true, nothingLeft: true, ...(usedOn ? { usedOn } : {}) };
  }
  try {
    await markCreditApplied(credit.bookingId);
    await keepSeatCredit(invite.id, credit.bookingId);
  } catch (err) {
    console.error(`Assessment booking ${credit.bookingId} still not marked used:`, err);
    return { ok: true, recorded: false };
  }
  await resolvePaymentFlags({ kind: "credit_not_recorded", ref: credit.bookingId });
  await resolvePaymentFlags({ kind: "credit_not_recorded", detail: `invite:${invite.id}` });
  return { ok: true, recorded: true };
}

/**
 * The other paid seat whose price took this booking's $20 off, or null
 * (fix round 110b). Read only from what is stored today: a seat hold keeps
 * the booking it reserved once it is paid, with its cohort, its contact
 * email and its player's seat key.
 *
 * This seat's own record is never the other one: a hold tied to this
 * invite, or one in this cohort under this invite's email for the same
 * player (by id, or by the name on the seat). So a seat that was simply
 * paid with its $20 off, by e-transfer or by a card payment of its own, is
 * never called two prices; a seat paid twice has its own line. The other
 * seat must still be paid today: a paid sign-up row under its email for its
 * own player (the name typed on the seat, or the account player's name,
 * matched the way seats match names), or its paid invite. So a payment that
 * was refunded is not counted, whoever else in the family holds a paid row
 * in that cohort (fix round 110c: any paid row under the email counted). A
 * read that fails finds none, and today's line stays. Never throws.
 */
async function creditOtherUse(
  cohortId: string,
  invite: InviteRef,
  bookingId: string
): Promise<CreditOtherUse | null> {
  try {
    const uses = (await readPaidCreditUses(bookingId)).filter((h) => !h.invite_id || h.invite_id !== invite.id);
    if (uses.length === 0) return null;
    const supabase = createServiceClient();
    const base = (key: string) => key.replace(/#\d+$/, "");
    const playerIdOf = (key: string) => /^p:(.+)$/.exec(base(key))?.[1] ?? null;
    const ids = [
      ...new Set([invite.participant_id, ...uses.map((h) => playerIdOf(h.seat_key))].filter((id): id is string => Boolean(id))),
    ];
    const names = new Map<string, string>();
    if (ids.length > 0) {
      const { data } = await supabase.from("participants").select("id, full_name").in("id", ids);
      for (const p of (data as { id: string; full_name: string | null }[] | null) ?? []) {
        if (p.full_name) names.set(p.id, p.full_name);
      }
    }
    const ownEmail = invite.email.trim().toLowerCase();
    const ownName = normalizeParticipantName(names.get(invite.participant_id ?? "") ?? seatNameOf(invite));
    const isOwn = (h: (typeof uses)[number]): boolean => {
      if (h.cohort_id !== cohortId || h.email.trim().toLowerCase() !== ownEmail) return false;
      const playerId = playerIdOf(h.seat_key);
      if (playerId) {
        if (invite.participant_id) return playerId === invite.participant_id;
        return ownName !== "" && normalizeParticipantName(names.get(playerId)) === ownName;
      }
      return ownName !== "" && base(h.seat_key) === `n:${ownName}`;
    };
    for (const other of uses.filter((h) => !isOwn(h))) {
      // Still a paid seat today: a refund or a dispute moves the seat's
      // sign-up rows and gives its invite back, but leaves the hold reading
      // paid. A seat that went back is not a second price.
      const email = other.email.trim().toLowerCase();
      const { data: rows, error } = await supabase
        .from("enrollments")
        .select("contact_email, participant_name, status")
        .eq("cohort_id", other.cohort_id)
        .eq("status", "paid");
      if (error) continue;
      // Its own player's row only: a brother's or sister's paid row in that
      // cohort, or this seat's own, says nothing about the seat that had the
      // $20 off.
      const otherId = playerIdOf(other.seat_key);
      const wanted = otherId ? normalizeParticipantName(names.get(otherId)) : base(other.seat_key).replace(/^n:/, "");
      const paidRows = ((rows as { contact_email: string | null; participant_name: string | null }[] | null) ?? []).filter(
        (r) =>
          (r.contact_email ?? "").trim().toLowerCase() === email &&
          wanted !== "" &&
          normalizeParticipantName(r.participant_name) === wanted
      );
      let stillPaid = paidRows.length > 0;
      if (!stillPaid && other.invite_id) {
        const { data: tied } = await supabase.from("cohort_invites").select("id, status").eq("id", other.invite_id).maybeSingle();
        stillPaid = (tied as { status?: string | null } | null)?.status === "paid";
      }
      if (!stillPaid) continue;

      // The player: the account's player by id, else the name as the family
      // typed it on that seat's paid sign-up row (the key holds it lowercased).
      const typed = otherId ? null : paidRows[0];
      const player = otherId ? (names.get(otherId) ?? null) : ((typed?.participant_name ?? "").trim() || null);
      const sameCohort = other.cohort_id === cohortId;
      const cohort = sameCohort ? null : ((await getCohortById(other.cohort_id))?.label ?? null);
      return { cohort, player, ...(sameCohort ? { sameCohort: true } : {}) };
    }
    return null;
  } catch (err) {
    console.error("Other use of a $20 not read (non-blocking):", err instanceof Error ? err.name : typeof err);
    return null;
  }
}

const RECEIPT_SKIP: Record<"no-transition" | "confirmed-instead", string> = {
  "no-transition": "No receipt sent — the invite was already paid.",
  "confirmed-instead":
    "No receipt sent — this payment confirmed the group, so every member got the schedule email instead.",
};

/** Send the player their receipt; never throws, reports what happened. */
async function sendMarkPaidReceipt(
  invite: InviteRef,
  cohort: Cohort | null,
  amountCents: number | null
): Promise<ReceiptOutcome> {
  if (!cohort) return { status: "failed", detail: "Cohort not found." };
  if (amountCents == null) {
    return { status: "failed", detail: "Could not read the amount due." };
  }
  // Without a key the send logs a stub and returns normally. Reporting that
  // as "sent" is the same lie the invite notice used to tell, so name it.
  if (!emailConfigured()) {
    return {
      status: "failed",
      detail: "Email is not configured (RESEND_API_KEY is unset), so no receipt was sent.",
    };
  }
  try {
    const participant = invite.participant_id
      ? await getParticipant(invite.participant_id).catch(() => null)
      : null;
    await sendPaymentReceivedEmail({
      to: invite.email,
      participantName: participant?.full_name ?? null,
      programTitle: programTitle(cohort.programId),
      group: emailGroup(cohort),
      amountCents,
    });
    return { status: "sent" };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error("Payment receipt email failed (non-blocking):", emailFailureForLog(err));
    return { status: "failed", detail };
  }
}

/**
 * The player a seat is for: the name kept on it (migration 0014), and
 * nothing else (108b). The payment note is never read as a name here: the
 * coach's "Mark paid" note replaces it, so a note such as "e-transfer
 * received 2026-09-30, ref C1A2B3" was taken for a player once the mark
 * was undone, matched by hand or shown on a dashboard.
 */
function seatNameOf(invite: Pick<InviteRef, "player_name">): string | null {
  return (invite.player_name ?? "").trim() || null;
}

/**
 * The name a seat takes the first time it is marked paid, when it has none
 * stored: an invite recorded before migration 0014 kept its player's name
 * in the note, and until a first mark nothing but the family's typed name
 * and this module's own payment lines is ever written there. So this reads
 * the note with those lines taken out, from the invite as it was before the
 * mark. It applies once: the mark then settles `player_name` (to the name,
 * or to "" for a seat that names nobody), and from then on the note is
 * never read again, whatever the coach writes in it.
 */
function firstMarkSeatName(invite: Pick<InviteRef, "player_name" | "payment_note" | "participant_id">): string | null {
  const stored = seatNameOf(invite);
  if (stored) return stored;
  if (invite.player_name != null || invite.participant_id || !seatNamesStored([invite])) return null;
  return noteWithoutMarks(invite.payment_note);
}

/**
 * The players the same address's other invites in this cohort name, in one
 * of `statuses`, each as a name is compared. How many of them name this
 * invite's own player says there are two children with one name (backlog
 * #108). And a sign-up row in one of these exact names is that player's
 * own: it is never taken for this invite's player typed another way
 * (backlog #129). A read that fails names none, which is the rule as it was.
 */
async function otherSeatNames(
  cohortId: string,
  invite: InviteRef,
  seatName: string | null,
  statuses: readonly string[]
): Promise<string[]> {
  const wanted = normalizeParticipantName(seatName);
  const email = normalizeEmail(invite.email);
  if (!wanted || !email) return [];
  try {
    const { data } = await createServiceClient()
      .from("cohort_invites")
      .select("*")
      .eq("cohort_id", cohortId)
      .eq("email", email)
      .in("status", [...statuses]);
    const others = ((data as InviteRef[] | null) ?? []).filter((row) => row.id !== invite.id);
    const names: string[] = [];
    for (const row of others) {
      const player = row.participant_id ? await getParticipant(row.participant_id).catch(() => null) : null;
      const name = normalizeParticipantName(player?.full_name ?? seatNameOf(row));
      if (name) names.push(name);
    }
    return names;
  } catch (err) {
    console.error("Same-name invites read failed (non-blocking):", err instanceof Error ? err.name : typeof err);
    return [];
  }
}

/**
 * This cohort's enrollment rows for one address, moved from `from` to `to`.
 * The address is escaped for the ilike and every candidate is re-checked
 * exactly (PostgREST reads `*` as `%`), so a wildcard in an address reaches
 * no one else's row (backlog #84). The update is guarded on `from`.
 */
async function setEnrollmentRowsStatus(
  cohortId: string,
  invite: InviteRef,
  from: string,
  to: string
): Promise<InviteRowPlan> {
  const nothing: InviteRowPlan = { ids: [], sheet: "none" };
  const target = normalizeEmail(invite.email);
  if (!target) return nothing;
  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from("enrollments")
    .select("id, contact_email, participant_name, created_at")
    .eq("cohort_id", cohortId)
    .eq("status", from)
    .ilike("contact_email", ilikePattern(target));
  if (error) {
    console.error("Enrollment status read failed (non-blocking):", error);
    return nothing;
  }
  const rows = rowsWithEmail(
    (data ?? []) as { id: string; contact_email: string | null; participant_name: string | null; created_at?: string | null }[],
    target,
    (r) => r.contact_email
  );
  // Only this invite's player's rows (backlog #87), never a sibling's.
  const namesStored = seatNamesStored([invite]);
  const participant =
    namesStored && invite.participant_id ? await getParticipant(invite.participant_id).catch(() => null) : null;
  const seatName =
    participant?.full_name ?? (from === "pending" ? firstMarkSeatName(invite) : seatNameOf(invite));
  // Two children with one name under one email (backlog #108): this mark
  // moves one child's rows and leaves the other's.
  const others = namesStored
    ? await otherSeatNames(cohortId, invite, seatName, from === "paid" ? ["paid"] : PAYABLE_STATUSES)
    : [];
  const everyOther =
    namesStored && participant?.full_name
      ? await otherSeatNames(cohortId, invite, seatName, ["invited", "paid", "declined", "expired"])
      : [];
  const plan = inviteRowPlan({
    namesStored,
    // An invite recorded before 0014 has the player's name only in its
    // note: on its first mark that note finds the child's row
    // (firstMarkSeatName). Never afterwards, and never on an undo.
    seatName,
    rows,
    sameNameOthers: others.filter((name) => name === normalizeParticipantName(seatName)).length,
    // The invite names an account's player: that child's rows, typed
    // another way too (backlog #129). Never a row in the exact name of a
    // player another of the email's invites names, in any state.
    nameOnFile: Boolean((participant?.full_name ?? "").trim()),
    otherSeatNames: everyOther,
  });
  const ids = plan.ids;
  if (ids.length === 0) return plan;
  const { error: updateError } = await supabase
    .from("enrollments")
    // Rows found as the same child typed another way take the name on file
    // with the mark, so the row and the paid seat are one seat, counted
    // once (as adminMatchSignup does by hand).
    .update({ status: to, ...(plan.takeName ? { participant_name: plan.takeName } : {}) })
    .in("id", ids)
    .eq("status", from);
  if (updateError) {
    console.error("Enrollment status update failed (non-blocking):", updateError);
  }
  return plan;
}

/**
 * How the Sheet row of a paid seat may be found when no sign-up row in the
 * database is in its player's name (backlog #108): by the player's own id
 * when the invite names an account's player; or, for an invite that names
 * nobody, as the email's one waiting row, and only when that email has no
 * other invite in the group (so no sibling's row is in play). Null: it
 * cannot be told apart, and the coach matches the row by hand.
 */
export async function sheetScopeWithoutRow(
  cohortId: string,
  invite: Pick<InviteRef, "id" | "email" | "participant_id" | "player_name">
): Promise<"participant" | "single" | null> {
  if (!seatNamesStored([invite])) return null;
  if (invite.participant_id) return "participant";
  if (seatNameOf(invite)) return null;
  const email = normalizeEmail(invite.email);
  if (!email) return null;
  try {
    const { data, error } = await createServiceClient()
      .from("cohort_invites")
      .select("id")
      .eq("cohort_id", cohortId)
      .eq("email", email);
    if (error) return null;
    return ((data as { id: string }[] | null) ?? []).every((row) => row.id === invite.id) ? "single" : null;
  } catch {
    return null;
  }
}

// ─── Matching a sign-up row to a paid seat by hand (backlog #108) ────────────

/** A waiting sign-up row the coach may match to a paid seat. */
export type UnmatchedSignup = { id: string; participantName: string | null };

/**
 * For each paid invite that has no paid sign-up row in its player's name:
 * the waiting rows under the same email that the coach may match to it. A
 * row in another invite's player's name is that player's own and is never
 * offered. Empty for every invite whose seat already has its row. A read
 * that fails offers nothing.
 */
export async function unmatchedSignups(
  cohortId: string,
  invites: readonly (InviteRow & { participant_name?: string })[]
): Promise<Map<string, UnmatchedSignup[]>> {
  const out = new Map<string, UnmatchedSignup[]>();
  const paid = invites.filter((i) => i.status === "paid");
  if (paid.length === 0) return out;
  try {
    const { data, error } = await createServiceClient()
      .from("enrollments")
      .select("id, contact_email, participant_name, status")
      .eq("cohort_id", cohortId)
      .in("status", ["pending", "paid"]);
    if (error) return out;
    const rows = (data ?? []) as { id: string; contact_email: string | null; participant_name: string | null; status: string }[];
    const nameOf = (i: InviteRow & { participant_name?: string }) =>
      normalizeParticipantName(i.participant_id ? i.participant_name ?? null : seatNameOf(i));
    for (const invite of paid) {
      const email = normalizeEmail(invite.email);
      const mine = rows.filter((r) => normalizeEmail(r.contact_email ?? "") === email);
      const seat = nameOf(invite);
      if (seat && mine.some((r) => r.status === "paid" && normalizeParticipantName(r.participant_name) === seat)) continue;
      // A nameless invite paid by card has its own paid row already.
      if (!seat && mine.some((r) => r.status === "paid")) continue;
      const others = new Set(
        invites.filter((i) => i.id !== invite.id && normalizeEmail(i.email) === email).map(nameOf).filter(Boolean)
      );
      const waiting = mine
        .filter((r) => r.status === "pending" && !others.has(normalizeParticipantName(r.participant_name)))
        .map((r) => ({ id: r.id, participantName: r.participant_name }));
      if (waiting.length > 0) out.set(invite.id, waiting);
    }
  } catch (err) {
    console.error("Unmatched sign-ups read failed (non-blocking):", err instanceof Error ? err.name : typeof err);
  }
  return out;
}

/**
 * The coach says a waiting sign-up row is a paid seat's own. The row reads
 * paid, and the two records end up under one name, so they are one seat and
 * are counted once: the row takes the seat's player's name when the invite
 * names one, and a seat that names nobody takes the row's. The Sheet's row in the name
 * the family typed reads paid too. Guarded: the invite is paid, the row is
 * in the same group under the same email and still waiting, and the seat
 * has no paid row yet. Nothing else moves.
 */
export async function adminMatchSignup(
  cohortId: string,
  inviteId: string,
  enrollmentId: string
): Promise<{ ok: boolean; error?: string }> {
  const invite = await findInviteById(cohortId, inviteId);
  if (!invite) return { ok: false, error: "Invite not found." };
  if (invite.status !== "paid") return { ok: false, error: "Mark this invite paid first." };
  const supabase = createServiceClient();
  const { data } = await supabase
    .from("enrollments")
    .select("id, cohort_id, contact_email, participant_name, status")
    .eq("id", enrollmentId)
    .maybeSingle();
  const row = data as { id: string; cohort_id: string; contact_email: string | null; participant_name: string | null; status: string } | null;
  const refusal = "That sign-up can't be matched to this spot. Refresh the page.";
  if (!row || row.cohort_id !== cohortId || row.status !== "pending") return { ok: false, error: refusal };
  if (normalizeEmail(row.contact_email ?? "") !== normalizeEmail(invite.email)) return { ok: false, error: refusal };
  const player = invite.participant_id ? await getParticipant(invite.participant_id).catch(() => null) : null;
  const seatName = (player?.full_name ?? seatNameOf(invite) ?? "").trim();
  // Only a row the page would offer: never one in another invite's player's name.
  const offered = (await unmatchedSignups(cohortId, await listInvites(cohortId))).get(invite.id) ?? [];
  if (!offered.some((r) => r.id === row.id)) return { ok: false, error: refusal };
  const typed = (row.participant_name ?? "").trim();
  const { data: moved, error } = await supabase
    .from("enrollments")
    .update({ status: "paid", ...(seatName ? { participant_name: seatName } : {}) })
    .eq("id", row.id)
    .eq("status", "pending")
    .select("id");
  if (error || ((moved as { id: string }[] | null) ?? []).length === 0) return { ok: false, error: refusal };
  // A seat that names nobody takes the sign-up's name (108b), so the invite
  // and the row are one seat. Left nameless, the invite counted as a seat of
  // its own beside the row it had just been matched to: one real seat read
  // as two, and the next payer could be refused.
  if (!seatName && typed && !invite.participant_id && seatNamesStored([invite])) {
    const { error: nameError } = await supabase
      .from("cohort_invites")
      .update({ player_name: typed.slice(0, 500) })
      .eq("id", invite.id);
    if (nameError) console.error("Seat name not written on a hand match:", nameError.code ?? "unknown");
  }
  if (typed) {
    await setEnrollmentStatusByEmail({
      cohortId,
      email: invite.email,
      from: ["pending", "pending_etransfer"],
      to: "paid",
      playerName: typed,
      limit: 1,
    });
  }
  revalidateCohortPages();
  return { ok: true };
}

/**
 * Keep, on the seat's own row, which $20 its payment used (migration 0018,
 * backlog #127): written once that $20 is marked used by this seat. A paid
 * mark taken back and made again then uses that one and never a second.
 * Until 0018 runs there is no column: nothing is kept, and a second mark
 * behaves as it did. Never throws.
 */
async function keepSeatCredit(inviteId: string, bookingId: string): Promise<boolean> {
  try {
    const { error } = await createServiceClient()
      .from("cohort_invites")
      .update({ credit_booking_id: bookingId })
      .eq("id", inviteId);
    if (error && !/credit_booking_id/i.test(error.message ?? "")) {
      console.error("The seat's $20 not kept on its row (non-blocking):", error.code ?? "unknown");
    }
    return !error;
  } catch (err) {
    console.error("The seat's $20 not kept on its row (non-blocking):", err instanceof Error ? err.name : typeof err);
    return false;
  }
}

/**
 * A mark that was refused after its row was given its $20's name, or one
 * whose $20 could not be marked used (backlog #129): the row reads as it
 * did before, and only if it still names that $20. Never throws.
 */
async function restoreSeatCredit(
  inviteId: string,
  bookingId: string,
  before: string | null,
  /** The seat was marked paid, and its $20's "used" write failed. */
  paid = false
): Promise<void> {
  try {
    const write = createServiceClient()
      .from("cohort_invites")
      .update({ credit_booking_id: before })
      .eq("id", inviteId)
      .eq("credit_booking_id", bookingId);
    const { error } = await (paid ? write : write.neq("status", "paid"));
    if (error) console.error("The seat's $20 not taken back off its row (non-blocking):", error.code ?? "unknown");
  } catch (err) {
    console.error("The seat's $20 not taken back off its row (non-blocking):", err instanceof Error ? err.name : typeof err);
  }
}

async function settleEtransferEnrollment(
  cohortId: string,
  invite: InviteRef,
  /** The $20 the amount on the receipt took off (adminMarkInvitePaid read it before the mark). */
  credit: SeatCredit | null,
  /**
   * What came off the amount, for the Sheet's row: the seat's $20, or one
   * its agreement took off and that was withdrawn since (no `credit` then,
   * and nothing is marked used).
   */
  offCents: number = credit?.creditCents ?? 0
): Promise<{ creditNotRecorded: boolean }> {
  const { email, participant_id: participantId } = invite;
  // A failed credit write throws (fix round 2). Nothing delivers the coach's
  // click again, so the rows below are still marked paid: the family paid
  // the amount with the $20 off. The booking still reads unused, so the
  // coach is told on the receipt line and, once migration 0015 has run, by a
  // line that stays on the group's page until the $20 is recorded (backlog
  // #108). Before, it was logged and nothing else.
  let creditNotRecorded = false;
  if (credit) {
    try {
      await markCreditApplied(credit.bookingId);
    } catch (err) {
      creditNotRecorded = true;
      console.error(
        `E-transfer marked paid, but assessment booking ${credit.bookingId} was not marked used: its $20 still reads unused.`,
        err
      );
      await recordPaymentFlag({
        kind: "credit_not_recorded",
        ref: credit.bookingId,
        cohortId,
        email,
        playerName: seatNameOf(invite),
        detail: `invite:${invite.id}`,
      });
    }
    // The seat keeps which $20 its payment used, once it is marked used
    // (backlog #127). One not marked yet is kept by "Record the $20". The
    // mark wrote it before the row turned paid (backlog #129); written
    // again here, it changes nothing.
    if (!creditNotRecorded) await keepSeatCredit(invite.id, credit.bookingId);
  }

  // A first mark settles who the seat names (108b), on a database that
  // keeps names apart: the name an invite from before 0014 held in the note
  // this mark has just replaced, or "" for a seat that names nobody. Either
  // way `player_name` is no longer null, so no later mark, undo or match
  // ever reads the note for a name: by then it may hold the coach's words.
  if (seatNamesStored([invite]) && !invite.participant_id && invite.player_name == null) {
    const { error } = await createServiceClient()
      .from("cohort_invites")
      .update({ player_name: (firstMarkSeatName(invite) ?? "").slice(0, 500) })
      .eq("id", invite.id)
      .is("player_name", null);
    if (error) console.error("Seat name not kept (non-blocking):", error.code ?? "unknown");
  }

  const plan = await setEnrollmentRowsStatus(cohortId, invite, "pending", "paid");

  // The Sheet flip is this player's rows too: by the participant id when a
  // row carries it, else by the player's name; a sibling's row stays as it
  // is (backlog #87). `all` is the database before migration 0014.
  // No sign-up row was found in the player's name (backlog #108): it was
  // typed another way, or the family never chose "I've sent the e-transfer"
  // and so has no database row. The seat counts through the paid invite,
  // and the Sheet must say paid too. It is flipped only where the row is
  // certain to be this seat's: by the player's own id, or the email's one
  // waiting row when the email has no other invite in the group. Never a
  // row found by guessing among a household's.
  const only = plan.sheet === "none" ? await sheetScopeWithoutRow(cohortId, invite) : null;
  const rows =
    plan.sheet === "none"
      ? only
        ? await setEnrollmentStatusByEmail({
            cohortId,
            email,
            from: ["pending", "pending_etransfer"],
            to: "paid",
            participantId,
            only,
          })
        : []
      : await setEnrollmentStatusByEmail({
          cohortId,
          email,
          from: ["pending", "pending_etransfer"],
          to: "paid",
          participantId,
          ...(plan.sheet === "all"
            ? {}
            : { playerName: plan.sheet.name, limit: plan.sheet.limit, sameChild: plan.sheet.sameChild }),
        });
  if (offCents > 0) {
    for (const rowNumber of rows) {
      await setEnrollmentCredit(rowNumber, (offCents / 100).toFixed(2));
    }
  }
  return { creditNotRecorded };
}

/**
 * Reverse a paid mark without deleting the invite (mis-tap, bounced
 * transfer). The cohort's confirmed status is not rolled back — that's a
 * one-way event whose emails have already gone out — so the paid count can
 * temporarily sit under capacity_min on a confirmed cohort. E-transfer
 * enrollments drop back to pending; a card-paid enrollment is left alone.
 * An assessment credit consumed by mark-paid is not restored here: the seat
 * keeps which $20 it used (migration 0018), so marking it paid again uses
 * that one and no second (backlog #127).
 */
export async function adminMarkInviteUnpaid(
  cohortId: string,
  inviteId: string
): Promise<{ ok: boolean; error?: string }> {
  const invite = await findInviteById(cohortId, inviteId);
  if (!invite) return { ok: false, error: "Invite not found." };

  const plan = planMarkUnpaid(invite, new Date());
  if (!plan.ok) return { ok: false, error: plan.error };

  const supabase = createServiceClient();
  const { data: flipped, error } = await supabase
    .from("cohort_invites")
    .update(plan.patch)
    .eq("id", inviteId)
    .eq("status", "paid")
    .select("id")
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!flipped) return { ok: false, error: "That invite changed state. Refresh and try again." };

  if (invite.payment_method === "etransfer") {
    // Only this invite's player's rows go back, never a paid sibling's.
    const plan = await setEnrollmentRowsStatus(cohortId, invite, "paid", "pending");
    if (plan.sheet === "none") {
      // The Sheet row a mark flipped without a database row goes back the
      // same way it was found (backlog #108).
      const only = await sheetScopeWithoutRow(cohortId, invite);
      if (only) {
        await setEnrollmentStatusByEmail({
          cohortId,
          email: invite.email,
          from: ["paid"],
          to: "pending_etransfer",
          participantId: invite.participant_id,
          only,
        });
      }
    }
    if (plan.sheet !== "none") {
      await setEnrollmentStatusByEmail({
        cohortId,
        email: invite.email,
        from: ["paid"],
        to: "pending_etransfer",
        ...(plan.sheet === "all"
          ? {}
          : {
              participantId: invite.participant_id,
              playerName: plan.sheet.name,
              limit: plan.sheet.limit,
              sameChild: plan.sheet.sameChild,
            }),
      });
    }
  }
  // The seat is no longer paid: its hold stands again until its own time
  // runs out, and the cohort pages show the count as it is now (backlog #87).
  await reholdInvite(inviteId);
  // Nor is it a paid seat that had a $20 off: its lines are closed, and the
  // other seats of that $20 are counted again without it.
  await closeLinesOfUnpaidSeat(invite);
  revalidateCohortPages();
  return { ok: true };
}

/**
 * The coach releases an e-transfer spot before its hold runs out (backlog
 * #108): a family chose "I've sent the e-transfer" and the transfer is not
 * coming, or the coach wants the spot for the next player now. The
 * invitation reads expired from this moment and its seat hold is released,
 * so the cards, the sign-up page and the next payment all see the spot as
 * open. Guarded on the invitation still being held for an e-transfer.
 *
 * Nothing else moves: the family's sign-up rows stay, nobody is emailed, and
 * an expired invitation can still be marked paid if the transfer arrives
 * (the same rule as a hold that lapsed on its own). Works before migration
 * 0014 too: there is no hold to release then, and the invitation expires.
 */
export async function adminReleaseHold(
  cohortId: string,
  inviteId: string
): Promise<{ ok: boolean; error?: string }> {
  const invite = await findInviteById(cohortId, inviteId);
  if (!invite) return { ok: false, error: "Invite not found." };
  if (invite.status !== "invited" || invite.payment_method !== "etransfer") {
    return { ok: false, error: RELEASE_SPOT_REFUSAL };
  }
  const supabase = createServiceClient();
  const { data: released, error } = await supabase
    .from("cohort_invites")
    .update({ status: "expired", expires_at: new Date().toISOString() })
    .eq("id", inviteId)
    .eq("cohort_id", cohortId)
    .eq("status", "invited")
    .eq("payment_method", "etransfer")
    .select("id")
    .maybeSingle();
  if (error) return { ok: false, error: "Couldn't release that spot. Try again, or email info@tennisbootcamp.ca." };
  if (!released) return { ok: false, error: RELEASE_SPOT_REFUSAL };
  await releaseInviteHold(inviteId);
  // And the hold that was never tied to this invite, should the write that
  // ties them have failed (108b): found by the player's own seat. For a
  // seat that names nobody, only when no other e-transfer is on its way
  // under this email here, so nobody else's hold is released.
  const seatKeysOf = invite.participant_id
    ? [seatKey({ participantId: invite.participant_id })]
    : seatNameOf(invite)
      ? [seatKey({ name: seatNameOf(invite) })]
      : null;
  let alone = true;
  if (!seatKeysOf) {
    const { data: others } = await supabase
      .from("cohort_invites")
      .select("id")
      .eq("cohort_id", cohortId)
      .eq("email", normalizeEmail(invite.email))
      .eq("status", "invited")
      .eq("payment_method", "etransfer");
    alone = ((others as { id: string }[] | null) ?? []).length === 0;
  }
  // An invitation sent to an email alone names its player by name, while a
  // family that sent the e-transfer signed in holds the seat under their
  // player's id (backlog #110): that hold is this seat's too, and it was
  // missed, so it went on counting after the release.
  const byPlayerId =
    seatKeysOf && !invite.participant_id
      ? await untiedPlayerHoldKeys({ cohortId, email: invite.email, playerName: seatNameOf(invite) })
      : [];
  if (seatKeysOf || alone) {
    await releaseUntiedEtransferHolds({
      cohortId,
      email: invite.email,
      seatKeys: seatKeysOf ? [...seatKeysOf, ...byPlayerId] : null,
    });
  }
  revalidateCohortPages();
  return { ok: true };
}

/** What the e-transfer step answers for a block that is paid by card. */
export const PAID_BY_CARD_ERROR = "This cohort is paid by card.";

export type EtransferIntentResult =
  | {
      ok: true;
      amountCents: number;
      creditCents: number;
      recipientEmail: string;
      memo: string;
      alreadyPaid: boolean;
      /** Already paid, and the paid seat is this signed-in account's own player. */
      paidNamesPlayer: boolean;
      /** The invite row this player's transfer lands on. */
      inviteId: string;
      /** The assessment booking whose $20 this player's amount used, if any. */
      creditBookingId: string | null;
      /** When the invite's own hold runs out: the seat hold runs out with it. */
      inviteExpiresAt: string | null;
    }
  | { ok: false; error: string; status: number };

/**
 * Player taps "I've sent it" on an e-transfer cohort. Records
 * payment_method = 'etransfer' on their invite (status stays `invited` —
 * awaiting the coach's confirmation), emails them the amount / recipient /
 * memo with the hold line, and pings the inbox so the coach knows to look.
 * A player admitted without a token (public cohort, or a tier-gated private
 * one) gets an invite row created here so the coach has something to mark.
 */
/** What one player's "I've sent it" is asked with. */
export type EtransferIntentParams = {
  cohortId: string;
  /** The account holder's email — one payer. */
  contactEmail: string;
  /** The player this spot is for. */
  participantName: string;
  participantId?: string | null;
  inviteToken?: string | null;
  /**
   * 0-based position of this player on the transfer. Only the first player
   * may land on the newest live invite for the email; a later player with no
   * token and no participant gets a row of their own (backlog #38), so the
   * coach has one row per player to mark paid.
   */
  playerIndex?: number;
  /** Invite rows earlier players on this request already landed on. */
  claimedInviteIds?: string[];
  /** Assessment bookings earlier players on this request already used. */
  claimedCreditBookingIds?: string[];
  /**
   * The signed-in account, or null (backlog #84). It owns any invite created
   * here; signed out, a new invite is nobody's and the email fallback only
   * lands on an invite nobody owns — never one that belongs to the account
   * that exists for the typed email.
   */
  accountId?: string | null;
  /**
   * The seats this request is for (the block, the address, each player's
   * seat key): a hold the family already has for one of them, such as a
   * card checkout they did not finish, hides none of their $20s from them.
   */
  ownSeats?: { cohortId: string; email: string; seatKeys: readonly string[]; cardHoldIds?: readonly string[] };
  /**
   * Reserve the $20 this player's amount takes off, before the amount is
   * told or emailed (backlog #108): the e-transfer step ties the player's
   * seat hold to the invite and to the booking, in one guarded write. False:
   * another open payment reserved that $20 at the same moment, so the
   * amount is told without it. Left out (no holds yet), nothing is reserved,
   * as before.
   */
  reserveCredit?: (creditBookingId: string, invite: { id: string; expiresAt: string | null }) => Promise<boolean>;
  /**
   * The hold this request has just taken new for this player's seat. Until
   * the request settles it, it says nothing about what the player agreed to
   * (backlog #127): the claim ties it to an invitation before any $20 is
   * reserved on it.
   */
  pendingHoldId?: string | null;
  /**
   * When this player's seat hold runs out by its own claim (backlog #108),
   * as the e-transfer step took it. With it, the instructions email names
   * the hold's real end. Left out (no holds yet), the email reads as before.
   */
  holdExpiresAt?: string | null;
  /**
   * "I've sent it" was already recorded and answered for this seat while its
   * hold lasts (backlog #121, etransferAlreadyTold): the instructions email
   * and the coach's notice went with that first press, so this one sends
   * neither again. The answer is the same.
   */
  alreadyTold?: boolean;
};

/**
 * recordEtransferIntent's own parameters: the request's, and the seat the
 * e-transfer step prepared for this player (prepareEtransferSeat), when it
 * prepared every player's seat before recording any (backlog #2b).
 */
export async function recordEtransferIntent(
  params: EtransferIntentParams & { prepared?: PreparedEtransferSeat }
): Promise<EtransferIntentResult> {
  let seat = params.prepared ?? null;
  if (!seat) {
    const prepared = await prepareEtransferSeat(params);
    if (!prepared.ok) return { ok: false, error: prepared.error, status: prepared.status };
    seat = prepared.seat;
  }
  return commitEtransferSeat(seat, params);
}

/** The seat an e-transfer lands on, as the records stand: nothing is written. */
type FoundEtransferSeat = {
  cohort: Cohort;
  email: string;
  accountId: string | null;
  /** The invite row this player's transfer lands on; null when one would be made. */
  invite: InviteRef | null;
  /** The invitation the request's token matched in this block, if any. */
  tokenInvite: InviteRef | null;
};

async function findEtransferSeat(
  params: EtransferIntentParams
): Promise<{ ok: true; seat: FoundEtransferSeat } | { ok: false; error: string; status: number }> {
  const { cohortId, inviteToken } = params;
  const claimedInvites = params.claimedInviteIds ?? [];
  const accountId = params.accountId ?? null;
  const plan = etransferRowPlan({
    hasToken: Boolean(inviteToken),
    participantId: params.participantId,
    playerIndex: params.playerIndex ?? 0,
  });
  const email = normalizeEmail(params.contactEmail);
  // The same format check as every other form (backlog #84). It lets a `%`
  // or `_` through, as an address may hold them, so every lookup below is
  // an exact match on this normalized address.
  if (!isValidEmail(email)) {
    return { ok: false, error: INVALID_EMAIL_ERROR, status: 400 };
  }

  const cohort = await getCohortById(cohortId);
  if (!cohort || !cohort.dbStatus) {
    return { ok: false, error: "Cohort not found.", status: 404 };
  }
  if ((cohort.paymentMode ?? "card") !== "etransfer") {
    return { ok: false, error: PAID_BY_CARD_ERROR, status: 400 };
  }

  const supabase = createServiceClient();

  // Resolve the invite: token first, then the newest live invite for the
  // email, else create one so the admin has a row to mark paid.
  let invite: InviteRef | null = null;
  // The invitation the request's token matched in this block, if any: the
  // instructions email reads it for its card link (backlog #83).
  let tokenInvite: InviteRef | null = null;
  if (inviteToken) {
    const { data } = await supabase
      .from("cohort_invites")
      .select("*")
      .eq("token", inviteToken)
      .eq("cohort_id", cohortId)
      .maybeSingle();
    invite = (data as InviteRef | null) ?? null;
    // A declined invite is refused here exactly as the card route refuses it
    // (#34/#38): it never becomes an e-transfer hold, and it never falls
    // through to a sibling's invite by email.
    if (invite?.status === "declined") {
      return { ok: false, error: DECLINED_INVITE_ERROR, status: 409 };
    }
    // The invitation is used only for the player it names (backlog #121),
    // and once: for anyone else on the request the link is not theirs, and
    // they are matched to their own seat by the steps below. Before, the
    // first player took it whoever it named, so a second child signed up
    // first shared the invited child's row.
    if (
      invite &&
      (claimedInvites.includes(invite.id) ||
        !(await inviteIsForPlayer(
          invite,
          { participantId: params.participantId, name: params.participantName },
          params.playerIndex ?? 0
        )))
    ) {
      invite = null;
    }
    tokenInvite = invite;
  }
  if (!invite && params.participantId) {
    // Several players on one account: match this player's own invite first.
    const { data } = await supabase
      .from("cohort_invites")
      .select("*")
      .eq("cohort_id", cohortId)
      .eq("participant_id", params.participantId)
      .in("status", ["invited", "paid"])
      .order("invited_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    invite = (data as InviteRef | null) ?? null;
  }
  // A typed player (no participant on an account): matched to their own seat
  // by name, every player and not the first only (backlog #87). The name is
  // read from `player_name`, which the coach's "Mark paid" note never
  // replaces. Until migration 0014 adds that column the rows carry no such
  // name, and the two steps below match as they did before.
  let matchedByName = false;
  if (!invite && !params.participantId) {
    let q = supabase
      .from("cohort_invites")
      .select("*")
      .eq("cohort_id", cohortId)
      .eq("email", email)
      .in("status", ["invited", "paid"])
      .is("participant_id", null);
    // Signed out (#84), only seats nobody owns.
    if (!accountId) q = q.is("user_id", null);
    const { data } = await q.order("invited_at", { ascending: false });
    const rows = (data as InviteRef[] | null) ?? [];
    if (seatNamesStored(rows)) {
      matchedByName = true;
      invite = pickEtransferSeat({
        rows,
        playerName: params.participantName,
        claimed: claimedInvites,
      });
    }
  }
  if (!invite && !matchedByName && plan.includes("email")) {
    let q = supabase
      .from("cohort_invites")
      .select("*")
      .eq("cohort_id", cohortId)
      .eq("email", email)
      .in("status", ["invited", "paid"])
      // Never an invitation that names an account's player (backlog #121):
      // this player carries no such id, so it is not theirs. Signed in, the
      // newest one for the email used to be taken here, and a child with no
      // record yet landed on the invitation made for a sibling.
      .is("participant_id", null);
    // Signed out (#84), only an invite nobody owns: a typed email never
    // lands on the invite of the account that exists for it.
    if (!accountId) q = q.is("user_id", null);
    const { data } = await q
      .order("invited_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    invite = (data as InviteRef | null) ?? null;
  }
  if (!invite && !matchedByName && plan.includes("reuse")) {
    // A later player with no participant: a live e-transfer row for this
    // email that names nobody and that no earlier player on this request
    // claimed — so "I've sent it" tapped twice adds no rows. Signed out,
    // only a row nobody owns (#84).
    let q = supabase
      .from("cohort_invites")
      .select("*")
      .eq("cohort_id", cohortId)
      .eq("email", email)
      .eq("status", "invited")
      .eq("payment_method", "etransfer")
      .is("participant_id", null);
    if (!accountId) q = q.is("user_id", null);
    const { data } = await q.order("invited_at", { ascending: true });
    const free = ((data as InviteRef[] | null) ?? []).find(
      (r) => !claimedInvites.includes(r.id)
    );
    invite = free ?? null;
  }
  return { ok: true, seat: { cohort, email, accountId, invite, tokenInvite } };
}

/** The id a row that does not exist yet is weighed under; no row carries it. */
const PROSPECTIVE_INVITE_ID = "~new";

/**
 * The $20 one player's amount takes off, by the one rule (inviteCredit): for
 * the invite row the transfer lands on, or, when a row would be made, for
 * that row as it will stand (this account's, invited now). A seat already
 * paid owes nothing, so it takes no $20 and leaves every one of them for the
 * players who still owe.
 */
async function etransferSeatCredit(
  seat: Pick<FoundEtransferSeat, "invite" | "email" | "accountId">,
  params: EtransferIntentParams
): Promise<SeatCredit | null> {
  if (seat.invite?.status === "paid") return null;
  const invite: CreditInvite = seat.invite ?? {
    email: seat.email,
    participant_id: params.participantId ?? null,
    user_id: seat.accountId,
    id: PROSPECTIVE_INVITE_ID,
    invited_at: new Date().toISOString(),
  };
  return inviteCredit(invite, {
    participantId: params.participantId ?? null,
    claimed: params.claimedCreditBookingIds ?? [],
    claimedInviteIds: params.claimedInviteIds ?? [],
    ...(params.ownSeats ? { exceptSeats: params.ownSeats } : {}),
    pendingHoldId: params.pendingHoldId ?? null,
  });
}

/** What a sign-up is answered when the records behind its amount cannot be read. */
const AMOUNT_UNREADABLE = { ok: false as const, error: RECORDS_UNAVAILABLE_ERROR, status: 503 };

/** What one player's transfer will come to, before anything is recorded. */
export type EtransferQuote =
  | {
      ok: true;
      amountCents: number;
      creditCents: number;
      /** The assessment booking whose $20 the amount takes off, if any. */
      creditBookingId: string | null;
      /** The invite row it lands on; null when a row would be made. */
      inviteId: string | null;
      alreadyPaid: boolean;
      /** The paid seat is this account's own player (as commitEtransferSeat says it). */
      paidNamesPlayer: boolean;
    }
  | { ok: false; error: string; status: number };

/**
 * One player's amount, read and never written (backlog #2b): the seat the
 * transfer would land on and the $20 it would take off, by the very steps
 * recordEtransferIntent records with. The written agreement states this
 * amount, the e-transfer step records only this amount, and the
 * instructions email repeats it. A player already paid is quoted no $20.
 */
export async function quoteEtransferIntent(params: EtransferIntentParams): Promise<EtransferQuote> {
  const found = await findEtransferSeat(params);
  if (!found.ok) return found;
  const { seat } = found;
  let credit: SeatCredit | null;
  try {
    credit = await etransferSeatCredit(seat, params);
  } catch (err) {
    // Fail closed (backlog #127): no amount, lower or higher, on a guess.
    if (err instanceof CreditRecordsUnavailable) return AMOUNT_UNREADABLE;
    throw err;
  }
  const creditCents = Math.min(credit?.creditCents ?? 0, seat.cohort.priceCents);
  return {
    ok: true,
    amountCents: amountDueCents(seat.cohort.priceCents, creditCents),
    creditCents,
    creditBookingId: credit?.bookingId ?? null,
    inviteId: seat.invite?.id ?? null,
    alreadyPaid: seat.invite?.status === "paid",
    // As commitEtransferSeat says it: the signed-in account's player the
    // paid seat names, never a typed name.
    paidNamesPlayer:
      seat.invite?.status === "paid" &&
      Boolean(params.participantId) &&
      seat.invite.participant_id === params.participantId,
  };
}

/** A player's seat with its amount settled and its $20 reserved: ready to record. */
export type PreparedEtransferSeat = {
  cohort: Cohort;
  email: string;
  invite: InviteRef;
  tokenInvite: InviteRef | null;
  credit: SeatCredit | null;
  creditCents: number;
  amountCents: number;
  /** The row was made by this request: taken back if the request stops before recording. */
  created: boolean;
};

/** A row this request made and will not use: closed, so it holds nothing and matches nothing. */
export async function discardPreparedEtransferSeat(seat: PreparedEtransferSeat): Promise<void> {
  if (!seat.created || seat.invite.status === "paid") return;
  try {
    const { error } = await createServiceClient()
      .from("cohort_invites")
      .update({ status: "expired" })
      .eq("id", seat.invite.id)
      .eq("status", "invited");
    if (error) console.error("Unused e-transfer row not closed:", error.code ?? "unknown");
  } catch (err) {
    console.error("Unused e-transfer row not closed:", err instanceof Error ? err.name : typeof err);
  }
}

/**
 * The first half of "I've sent it" for one player: the invite row (made when
 * there is none) and the $20, reserved before the amount is told. Nothing is
 * emailed and the row is not yet marked as an e-transfer. With
 * `quotedCreditCents` (the amount the accepted agreement states), a seat
 * whose $20 no longer matches is refused with `changed: true` and leaves
 * nothing behind, so the agreement and the recorded amount never differ.
 */
export async function prepareEtransferSeat(
  params: EtransferIntentParams & { quotedCreditCents?: number }
): Promise<
  | { ok: true; seat: PreparedEtransferSeat }
  | { ok: false; error: string; status: number; changed?: true }
> {
  const found = await findEtransferSeat(params);
  if (!found.ok) return found;
  const { cohort, email, accountId, tokenInvite } = found.seat;
  const cohortId = cohort.id;
  const supabase = createServiceClient();
  const quoted = params.quotedCreditCents;
  const changed = { ok: false as const, error: ETRANSFER_AMOUNT_CHANGED_ERROR, status: 409, changed: true as const };
  const capped = (c: SeatCredit | null) => Math.min(c?.creditCents ?? 0, cohort.priceCents);
  // The amount is checked against the agreement's before a row is made.
  if (!found.seat.invite && quoted !== undefined) {
    let before: SeatCredit | null;
    try {
      before = await etransferSeatCredit(found.seat, params);
    } catch (err) {
      if (err instanceof CreditRecordsUnavailable) return AMOUNT_UNREADABLE;
      throw err;
    }
    if (capped(before) !== quoted) return changed;
  }
  let invite = found.seat.invite;
  let created = false;
  if (!invite) {
    const holdHours = cohort.inviteHoldHours ?? 48;
    const row: Record<string, unknown> = {
      cohort_id: cohortId,
      email,
      // The session's, or nobody's (#84): never looked up by the typed email.
      user_id: accountId,
      token: newToken(),
      status: "invited",
      expires_at: new Date(Date.now() + holdHours * 3600 * 1000).toISOString(),
    };
    if (params.participantId) row.participant_id = params.participantId;
    // The player's name on the row, so sibling rows under one email read
    // apart in /admin/cohorts/[id].
    const note = params.participantName.trim().replace(/\s+/g, " ").slice(0, 500);
    if (note) row.payment_note = note;
    // And on its own column (migration 0014), where the coach's "Mark paid"
    // note cannot replace it: the next sign-up matches this player by it.
    if (note) row.player_name = note;
    let { data, error } = await supabase
      .from("cohort_invites")
      .insert(row)
      .select("*")
      .single();
    if (error && /player_name/i.test(error.message)) {
      // Migration 0014 hasn't been run yet: the row as it was before.
      delete row.player_name;
      ({ data, error } = await supabase
        .from("cohort_invites")
        .insert(row)
        .select("*")
        .single());
    }
    if (error && /participant_id|payment_note/i.test(error.message)) {
      if (/participant_id/i.test(error.message)) delete row.participant_id;
      if (/payment_note/i.test(error.message)) delete row.payment_note;
      ({ data, error } = await supabase
        .from("cohort_invites")
        .insert(row)
        .select("*")
        .single());
    }
    if (error || !data) {
      return { ok: false, error: "Couldn't hold your spot — please try again.", status: 500 };
    }
    invite = data as InviteRef;
    created = true;
  }

  // The $20 credit is this player's own: the participant a signed-in account
  // named (the route keeps only its own), else the one the invite names; or
  // one linked to the invite's account but to no player — never one found by
  // the typed email (backlog #84). The account is the invite row's own: the
  // one the coach invited, or the session that made the row above. It is the
  // same rule the coach's "amount due" and "mark paid" read (inviteAmountDue,
  // settleEtransferEnrollment), so the amount told, the amount expected and
  // the credit spent agree. A booking an earlier player on this request
  // already used is no credit for this one.
  // An account's $20 that names no player is quoted to one invitation, the
  // account's earliest open one, and a $20 an open payment has reserved is
  // not given again (backlog #87, inviteCredit). A seat already paid takes
  // none (etransferSeatCredit).
  const stop = async (seat: PreparedEtransferSeat) => {
    await discardPreparedEtransferSeat(seat);
    return changed;
  };
  let credit: SeatCredit | null;
  try {
    credit = await etransferSeatCredit({ invite, email, accountId }, params);
  } catch (err) {
    if (!(err instanceof CreditRecordsUnavailable)) throw err;
    // The row this request made is closed; nothing is recorded.
    await discardPreparedEtransferSeat({ cohort, email, invite, tokenInvite, credit: null, creditCents: 0, amountCents: cohort.priceCents, created });
    return AMOUNT_UNREADABLE;
  }
  const asSeat = (c: SeatCredit | null): PreparedEtransferSeat => ({
    cohort,
    email,
    invite: invite as InviteRef,
    tokenInvite,
    credit: c,
    creditCents: capped(c),
    amountCents: amountDueCents(cohort.priceCents, capped(c)),
    created,
  });
  if (quoted !== undefined && capped(credit) !== quoted) return stop(asSeat(credit));
  // The $20 is reserved before it is quoted (backlog #108). A seat already
  // paid is quoted nothing new, so it reserves nothing.
  if (credit && params.reserveCredit && invite.status !== "paid") {
    const reserved = await params
      .reserveCredit(credit.bookingId, { id: invite.id, expiresAt: invite.expires_at ?? null })
      .catch(() => false);
    if (!reserved) credit = null;
  }
  // Another payment reserved that $20 in the same moment: the amount would
  // no longer be the agreement's, so nothing is recorded.
  if (quoted !== undefined && capped(credit) !== quoted) return stop(asSeat(credit));
  return { ok: true, seat: asSeat(credit) };
}

/**
 * The second half: the row is marked as an e-transfer, the instructions go
 * to the player and the notice to the coach. A seat already paid records and
 * sends nothing.
 */
async function commitEtransferSeat(
  seat: PreparedEtransferSeat,
  params: EtransferIntentParams
): Promise<EtransferIntentResult> {
  const { cohort, email, invite, tokenInvite, credit, creditCents, amountCents } = seat;
  const cohortId = cohort.id;
  const supabase = createServiceClient();
  const recipientEmail = etransferRecipient();
  const memo = etransferMemo(params.participantName, cohort.label);
  const settled = {
    amountCents,
    creditCents,
    recipientEmail,
    memo,
    inviteId: invite.id,
    creditBookingId: credit?.bookingId ?? null,
    inviteExpiresAt: invite.expires_at ?? null,
  };

  if (invite.status === "paid") {
    // Whether the paid seat is this player's own (backlog #102): the
    // signed-in account's player the seat names. Only then may the page
    // name them as paid; a typed name, signed out, is never matched.
    const paidNamesPlayer =
      Boolean(params.participantId) && invite.participant_id === params.participantId;
    return { ok: true, ...settled, alreadyPaid: true, paidNamesPlayer };
  }

  // The seat takes this player's name when it named nobody (an invitation
  // sent to the email alone), on a database that has the column (0014).
  const playerName = params.participantName.trim().replace(/\s+/g, " ").slice(0, 500);
  const namesSeat =
    Boolean(playerName) && seatNamesStored([invite]) && !(invite.player_name ?? "").trim();
  const { error } = await supabase
    .from("cohort_invites")
    .update({ payment_method: "etransfer", ...(namesSeat ? { player_name: playerName } : {}) })
    .eq("id", invite.id);
  if (error) {
    console.error("recordEtransferIntent update failed (run migration 0006?):", error);
    return {
      ok: false,
      error: "Couldn't record your e-transfer — please email info@tennisbootcamp.ca.",
      status: 500,
    };
  }

  const firstName = params.participantName.trim().split(/\s+/)[0] || "";
  const heldUntilIso = etransferHeldUntil({
    holdExpiresAt: params.holdExpiresAt ?? null,
    inviteExpiresAt: invite.expires_at ?? null,
    now: new Date(),
  });
  // "Pay by card instead" is offered only while card payments are live
  // (backlog #101), decided here on the server from the payment settings: in
  // test mode the email carries no card line.
  // Its link carries the invitation's token only when the token the request
  // sent matched an invitation for this block and this address (backlog
  // #83): text a request made up never rides in an email the site sends.
  const cardUrl = etransferCardUrl({
    cardLive: cardPaymentIsLive(),
    siteUrl: siteUrl(),
    cohortId,
    email,
    tokenInvite: tokenInvite
      ? { token: tokenInvite.token ?? "", cohortId: tokenInvite.cohort_id ?? "", email: tokenInvite.email }
      : null,
  });
  // A second press while the hold lasts (backlog #121): the row is marked
  // and the answer is the same, and the instructions and the coach's notice,
  // which went with the first press at this amount, are not sent again.
  if (params.alreadyTold && invite.payment_method === "etransfer") {
    return { ok: true, ...settled, alreadyPaid: false, paidNamesPlayer: false };
  }
  await sendEtransferInstructionsEmail({
    to: email,
    firstName,
    group: emailGroup(cohort),
    priceCents: cohort.priceCents,
    creditCents,
    amountCents,
    recipientEmail,
    memo,
    cardUrl,
    // The email says what the code does: the hold's own end once seats are
    // held for a stated time, and today's words until then.
    heldUntil: heldUntilIso ? fmtHoldDeadline(heldUntilIso) : null,
  }).catch((err) =>
    console.error("E-transfer instructions email failed (non-blocking):", emailFailureForLog(err))
  );
  await sendEtransferPendingAdminEmail({
    playerName: params.participantName,
    playerEmail: email,
    cohortLabel: cohort.label,
    cohortId,
    amountCents,
    memo,
  }).catch((err) =>
    console.error("E-transfer admin notification failed (non-blocking):", emailFailureForLog(err))
  );

  return { ok: true, ...settled, alreadyPaid: false, paidNamesPlayer: false };
}

/**
 * Confirm when the paid seats reach the minimum; idempotent. Every paid seat
 * counts, invited or not (backlog #87): a block paid by walk-ins confirms and
 * gets its class dates like one paid through invitations.
 */
export async function maybeConfirmCohort(cohortId: string): Promise<void> {
  const cohort = await getCohortById(cohortId);
  if (!cohort || !cohort.dbStatus) return;
  if (!["draft", "inviting"].includes(cohort.dbStatus)) return;

  const supabase = createServiceClient();
  if ((await paidSeatsIn(cohortId)) < cohort.capacityMin) return;

  // Guarded flip — only one caller wins on concurrent webhooks.
  const { data: flipped } = await supabase
    .from("cohorts")
    .update({ status: "confirmed" })
    .eq("id", cohortId)
    .in("status", ["draft", "inviting"])
    .select("id")
    .maybeSingle();
  if (!flipped) return;
  revalidateCohortPages();

  await ensureCohortSessions(cohortId);
  const sessions = await listSessions(cohortId);
  const lines = sessions
    .filter((s) => s.status !== "cancelled")
    .map(sessionLine);

  const members = await cohortMembers(cohortId);
  for (const member of members) {
    await sendCohortConfirmedEmail({
      to: member.email,
      participantName: member.participantName,
      group: emailGroup(cohort),
      sessionLines: lines,
    }).catch((err) =>
      console.error("Confirmed email failed (non-blocking):", emailFailureForLog(err))
    );
  }
}

// ─── Cancellation + make-ups ──────────────────────────────────────────────────

const REASON_LINES: Record<string, string> = {
  weather: "Weather made the courts unplayable.",
  court: "The court wasn't available.",
  coach: "The coach couldn't make it.",
  other: "A conflict on our side.",
};

export type CancelResult =
  | { ok: true; makeupDate: string | null; overCap: boolean }
  | { ok: false; error: string };

/**
 * Cancel a session: mark it cancelled with the reason, append the make-up row
 * per the Appendix B rules, and email every member. Over the make-up cap no row
 * is appended — the cohort is flagged for credit follow-up instead.
 */
export async function cancelSession(
  sessionId: string,
  reason: "weather" | "court" | "coach" | "other"
): Promise<CancelResult> {
  const supabase = createServiceClient();
  const { data: session } = await supabase
    .from("cohort_sessions")
    .select("*")
    .eq("id", sessionId)
    .maybeSingle();
  if (!session) return { ok: false, error: "Session not found." };
  const row = session as SessionRow;
  if (row.status === "cancelled") {
    return { ok: false, error: "That session is already cancelled." };
  }

  const cohort = await getCohortById(row.cohort_id);
  if (!cohort) return { ok: false, error: "Cohort not found." };

  const all = await listSessions(row.cohort_id);
  const existing: ExistingSession[] = all.map((s) => ({
    date: s.session_date,
    start: s.start_time,
    status: s.id === row.id ? "cancelled" : s.status,
  }));

  const plan = planMakeup({
    cancelledDate: row.session_date,
    cancelledStart: row.start_time,
    cancelledEnd: row.end_time,
    startDate: cohort.startDate,
    weeks: cohort.weeks,
    makeupMaxWeeks: blockMakeupWeeks(cohort),
    slots: cohort.sessions,
    sessions: existing,
  });

  // Guarded flip so a double-tap can't cancel twice / append two make-ups.
  const { data: cancelled } = await supabase
    .from("cohort_sessions")
    .update({ status: "cancelled", cancellation_reason: reason })
    .eq("id", sessionId)
    .neq("status", "cancelled")
    .select("id")
    .maybeSingle();
  if (!cancelled) return { ok: false, error: "That session is already cancelled." };

  let makeupDate: string | null = null;
  if (plan.ok) {
    makeupDate = plan.date;
    await supabase.from("cohort_sessions").upsert(
      [
        {
          cohort_id: row.cohort_id,
          session_date: plan.date,
          start_time: normTime(row.start_time),
          end_time: plan.end,
          status: "scheduled",
          makeup_for: row.id,
        },
      ],
      { onConflict: "cohort_id,session_date,start_time", ignoreDuplicates: true }
    );
  } else {
    await supabase
      .from("cohorts")
      .update({ credit_followup: true })
      .eq("id", row.cohort_id);
  }

  // A make-up can move the cohort's end date on the program page (audit M39).
  revalidateCohortPages();

  const after = await listSessions(row.cohort_id);
  const newEnd = currentEndDate(
    cohort.startDate,
    cohort.weeks,
    cohort.sessions,
    after.map((s) => ({ date: s.session_date, start: s.start_time, status: s.status }))
  );

  const emails = await memberEmails(row.cohort_id);
  for (const to of emails) {
    await sendSessionCancelledEmail({
      to,
      group: emailGroup(cohort),
      dateLabel: fmtDateLong(row.session_date),
      reasonLine: REASON_LINES[reason] ?? REASON_LINES.other,
      makeup: makeupDate
        ? { dateLabel: fmtDateLong(makeupDate), newEndDateLabel: fmtDateLong(newEnd) }
        : null,
      makeupMaxWeeks: blockMakeupWeeks(cohort),
    }).catch((err) =>
      console.error("Cancellation email failed (non-blocking):", emailFailureForLog(err))
    );
  }

  return { ok: true, makeupDate, overCap: !plan.ok };
}

// ─── Admin CRUD ───────────────────────────────────────────────────────────────

/**
 * Undo "Cancel cohort" (audit M30). The status a cancelled cohort returns to
 * is read from what it holds, so nothing has to remember it and no email goes
 * out: confirmed when its paid seats already meet the minimum (sessions are
 * generated if missing; members were emailed when it first confirmed), open
 * when anyone was invited or any seat is held or paid, else draft. The seats
 * are the Back-to-draft guard's records (cohortSeatRecords, backlog #96): a
 * card payment with no invitation leaves an enrollment row and no invite, and
 * a draft would hide the cohort from the player who paid. Records that can't
 * be read refuse the reopen and write nothing. The rules and their order live
 * in src/lib/cohortOpening.ts (runReopen); these are the reads and the write.
 * A cohort whose start date has passed comes back the same way; the coach
 * marks it running after.
 */
export async function reopenCohort(cohortId: string): Promise<ReopenResult> {
  return runReopen(
    {
      readCohort: getCohortById,
      readSeatRecords: cohortSeatRecords,
      // Paid seats, invited or not (backlog #87), as the minimum-to-run counts them.
      paidSeats: paidSeatsIn,
      setStatusIf: setCohortStatusIf,
      ensureSessions: ensureCohortSessions,
      revalidate: revalidateCohortPages,
    },
    cohortId
  );
}

/**
 * A live card payment has settled onto this cohort: if it is a draft, open
 * it again (backlog #110). A card payment can land after its hold ran out
 * (the checkout closes at 31 minutes, the hold at 35, and a webhook whose
 * first delivery failed is sent again later), and Back to draft can go
 * through in that gap, since a pending row and a lapsed hold count as no
 * seat. The paid seat then sat on a hidden draft, which the confirmation
 * could flip straight to confirmed. A cohort with a paid seat is never a
 * draft, the rule the admin guards keep (src/lib/cohortOpening.ts), so the
 * draft goes back to open by a compare-and-set from draft: `reopened` for
 * the one caller that moved it. A cancelled cohort is never reopened here:
 * `cancelled`. Any other status, or no such cohort: null. When the write
 * moves nothing (the cohort changed after it was read), the status is read
 * again: cancelled answers `cancelled`, open answers null, and a cohort
 * that is still a draft throws.
 *
 * A read that fails throws, as a failed write does, so the webhook's
 * delivery is sent again (fix round 110b). Before, the cohort was read with
 * getCohortById, which answers a failed read as "no cohort": this returned
 * null, the webhook answered 200 and Stripe never sent the delivery again,
 * so the coach was told nothing and the confirmation could still flip the
 * draft straight to confirmed. Only a site with no database at all (local
 * development) still answers null without a read.
 * Nobody is emailed here; the webhook tells the coach.
 */
export async function reopenDraftForPayment(cohortId: string): Promise<"reopened" | "cancelled" | null> {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  const cohort = await readCohortOrThrow(cohortId);
  if (!cohort?.dbStatus) return null;
  if (cohort.dbStatus === "cancelled") return "cancelled";
  if (cohort.dbStatus !== "draft") return null;
  const flip = await setCohortStatusIf(cohortId, "draft", "inviting");
  if (flip.error) throw new Error(`Reopening a draft with a paid seat failed: ${flip.error}`);
  if (!flip.moved) {
    // Something moved the cohort between the read above and this write, so
    // it is read again (fix round 110b). Before, this answered null whatever
    // had happened: a Cancel that landed in that instant left a paid spot on
    // a cancelled cohort and the coach was told nothing.
    const now = await readCohortOrThrow(cohortId);
    // Cancelled: reported as any cancelled cohort is.
    if (now?.dbStatus === "cancelled") return "cancelled";
    // A draft again (cancelled and reopened in between, say): nothing is
    // settled, so the delivery is sent again and the next one opens it.
    if (now?.dbStatus === "draft") throw new Error("Reopening a draft with a paid seat did not move it, and it is still a draft");
    // Open: whoever opened it is the coach, or another delivery of this
    // payment, which tells the coach.
    return null;
  }
  revalidateCohortPages();
  return "reopened";
}

/** Compare-and-set: the cohort moves from `from` to `to` only while it still reads `from`. */
async function setCohortStatusIf(
  id: string,
  from: string,
  to: string
): Promise<{ moved: boolean; error?: string }> {
  const supabase = createServiceClient();
  const { data: flipped, error } = await supabase
    .from("cohorts")
    .update({ status: to })
    .eq("id", id)
    .eq("status", from)
    .select("id")
    .maybeSingle();
  if (error) return { moved: false, error: error.message };
  return { moved: Boolean(flipped) };
}

/**
 * Mark running, Mark completed and Cancel cohort (the admin API's
 * set_status; fix round 96b): only from a status the cohort page offers the
 * change on, written as a compare-and-set on the status it was read at. The
 * rules live in src/lib/cohortOpening.ts (runDirectStatus); these are the
 * read and the write. Nobody is emailed.
 */
export async function setCohortStatus(cohortId: string, status: string): Promise<DirectStatusResult> {
  return runDirectStatus(
    { readCohort: getCohortById, setStatusIf: setCohortStatusIf, revalidate: revalidateCohortPages },
    { cohortId, status }
  );
}

/**
 * Open a draft cohort to the public, or take an open one back to draft
 * (backlog #95). The rules and the order of the reads and the one write live
 * in src/lib/cohortOpening.ts (runOpeningMove); these are the reads and the
 * write. The update is a compare-and-set on the status the rules allowed the
 * move from, then the public pages refresh. Nobody is emailed.
 */
export async function moveCohortOpening(cohortId: string, move: string): Promise<OpeningResult> {
  return runOpeningMove(
    {
      readCohort: getCohortById,
      readSeatRecords: cohortSeatRecords,
      setStatusIf: async (id, from, to) => {
        const supabase = createServiceClient();
        const { data: flipped, error } = await supabase
          .from("cohorts")
          .update({ status: to })
          .eq("id", id)
          .eq("status", from)
          .select("id")
          .maybeSingle();
        if (error) return { moved: false, error: error.message };
        return { moved: Boolean(flipped) };
      },
      revalidate: revalidateCohortPages,
    },
    { cohortId, move }
  );
}

/**
 * Every seat record the enrollment path writes for one cohort (SeatRecords,
 * src/lib/cohortOpening.ts): the statuses of its invites and of its
 * enrollment rows, its paid rows on the Sheet, and its live seat holds (a
 * family paying right now, invited or not: fix round 96b). Null when one of
 * them could not be read, so the guard refuses instead of guessing. A Sheet
 * that isn't set up (local development) counts no rows, and a database with
 * no seat_holds table counts no holds, as the sign-up page's seat count does.
 */
async function cohortSeatRecords(cohort: Cohort): Promise<SeatRecords | null> {
  const supabase = createServiceClient();
  const [invites, enrollments] = await Promise.all([
    supabase.from("cohort_invites").select("status").eq("cohort_id", cohort.id),
    supabase.from("enrollments").select("status").eq("cohort_id", cohort.id),
  ]);
  if (invites.error || enrollments.error) {
    console.error("Seat records read failed:", invites.error ?? enrollments.error);
    return null;
  }
  const sheet = await readEnrollmentSheet();
  if (sheet.status === "error") return null;
  const sheetPaidRows = sheet.status === "ok" ? paidSeatRows(sheet.snapshot, cohort.id) : null;
  if (sheet.status === "ok" && sheetPaidRows === null) return null;
  const liveHolds = await countLiveSeatHolds(cohort.id);
  if (liveHolds === null) return null;
  const statuses = (rows: unknown) => ((rows ?? []) as { status: string | null }[]).map((r) => r.status);
  return {
    inviteStatuses: statuses(invites.data),
    enrollmentStatuses: statuses(enrollments.data),
    sheetPaidRows,
    liveHolds,
  };
}

export type CohortInput = {
  id?: string;
  programId: string;
  label: string;
  levelMin: number | null;
  levelMax: number | null;
  locationLabel: string | null;
  startDate: string;
  weeks: number;
  sessions: { day: string; start: string; end: string }[];
  priceCents: number;
  capacityMin: number;
  capacityMax: number;
  visibility: "public" | "private";
  inviteHoldHours: number;
  makeupMaxWeeks: number;
  paymentMode?: CohortPaymentMode; // default card
};

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export async function createCohort(
  input: CohortInput
): Promise<{ ok: boolean; id?: string; error?: string }> {
  const supabase = createServiceClient();
  const id =
    input.id?.trim() ||
    `${slugify(input.programId)}-${slugify(input.label)}-${input.startDate}`;

  const { error } = await supabase.from("cohorts").insert({
    id,
    program_id: input.programId,
    label: input.label,
    level_min: input.levelMin,
    level_max: input.levelMax,
    location_label: input.locationLabel,
    start_date: input.startDate,
    weeks: input.weeks,
    sessions: input.sessions,
    price_cents: input.priceCents,
    capacity_min: input.capacityMin,
    capacity_max: input.capacityMax,
    visibility: input.visibility,
    status: "draft",
    invite_hold_hours: input.inviteHoldHours,
    makeup_max_weeks: input.makeupMaxWeeks,
    // Only sent when non-default so creating cohorts keeps working before
    // migration 0006 adds the column.
    ...(input.paymentMode === "etransfer" ? { payment_mode: "etransfer" } : {}),
  });
  if (error) return { ok: false, error: error.message };
  revalidateCohortPages();
  return { ok: true, id };
}

export async function updateCohort(
  id: string,
  input: Partial<CohortInput> & { status?: string }
): Promise<{ ok: boolean; error?: string }> {
  // While a seat is held or paid, the cohort's visibility, dates and class
  // days and times don't change under the player (backlog #96). Checked
  // before anything is written, and only when the request sends one of them:
  // a field sent with its stored value is no change, and every other field
  // saves whatever the seats are (editRefusal, src/lib/cohortOpening.ts).
  // The seats are read once, here, live holds among them. A family that
  // reaches payment in the instant between this read and the write below
  // keeps the edit as saved: that one instant is accepted (fix round 96b),
  // where Back to draft and the payment routes each look a second time.
  if (LOCKED_FIELDS.some((field) => input[field] != null)) {
    const refused = await editRefusal({
      cohort: await getCohortById(id),
      edit: input,
      readSeatRecords: cohortSeatRecords,
    });
    if (refused) return { ok: false, error: refused };
  }
  const supabase = createServiceClient();
  const patch: Record<string, unknown> = {};
  if (input.programId != null) patch.program_id = input.programId;
  if (input.label != null) patch.label = input.label;
  if (input.levelMin !== undefined) patch.level_min = input.levelMin;
  if (input.levelMax !== undefined) patch.level_max = input.levelMax;
  if (input.locationLabel !== undefined) patch.location_label = input.locationLabel;
  // Stored trimmed, as the guard above compared them (fix round 96b): what
  // it read as no change is saved as the value already there.
  if (input.startDate != null) patch.start_date = storedStartDate(input.startDate);
  if (input.weeks != null) patch.weeks = input.weeks;
  if (input.sessions != null) patch.sessions = storedSlots(input.sessions);
  if (input.priceCents != null) patch.price_cents = input.priceCents;
  if (input.capacityMin != null) patch.capacity_min = input.capacityMin;
  if (input.capacityMax != null) patch.capacity_max = input.capacityMax;
  if (input.visibility != null) patch.visibility = input.visibility;
  if (input.inviteHoldHours != null) patch.invite_hold_hours = input.inviteHoldHours;
  if (input.makeupMaxWeeks != null) patch.makeup_max_weeks = input.makeupMaxWeeks;
  if (input.paymentMode != null) patch.payment_mode = input.paymentMode;
  if (input.status != null) patch.status = input.status;


  const { error } = await supabase.from("cohorts").update(patch).eq("id", id);
  if (error) return { ok: false, error: error.message };
  // Status, visibility, dates and price all show on the public pages (audit M39).
  revalidateCohortPages();
  return { ok: true };
}
