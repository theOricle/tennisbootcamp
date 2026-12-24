import "server-only";
import { createServiceClient } from "@/lib/supabase/service";
import { normalizeEmail } from "@/lib/supabase/adminUsers";
import { ilikePattern } from "@/lib/enrollmentLink";
import {
  CANCELLED_NOTICE_KIND,
  doublePaymentDetail,
  doublePaymentRef,
  doublePayments,
  type DoublePayment,
  type PaidInviteRecord,
  type PaymentFlag,
  type PaymentFlagKind,
} from "@/lib/paymentFlags";

// The reads and writes behind src/lib/paymentFlags.ts (backlog #108), on the
// service-role client. While migration 0015 has not run every one of them
// answers "not set up" (null, or an empty list) and none of them throws: a
// flag that cannot be written never stops a payment from settling.

function configured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

type DbError = { code?: string | null; message?: string | null } | null;

/** The table is not there yet (migration 0015), as Postgres or the API says it. */
function tableMissing(error: DbError): boolean {
  if (!error) return false;
  if (["42P01", "PGRST205", "PGRST204", "42703"].includes(error.code ?? "")) return true;
  return /payment_flags/i.test(error.message ?? "") && /not (exist|find)|schema cache/i.test(error.message ?? "");
}

/**
 * Write one flag, once. True: this call wrote it (the caller may tell the
 * coach). False: it was already there (a redelivery). Null: flags are not set
 * up, or the write failed; the caller falls back to what it did before.
 */
export async function recordPaymentFlag(flag: {
  kind: PaymentFlagKind;
  ref: string;
  cohortId?: string | null;
  email?: string | null;
  playerName?: string | null;
  detail?: string | null;
  stripeSessionId?: string | null;
}): Promise<boolean | null> {
  if (!configured()) return null;
  try {
    const { error } = await createServiceClient().from("payment_flags").insert({
      kind: flag.kind,
      ref: flag.ref.slice(0, 300),
      cohort_id: flag.cohortId ?? null,
      email: normalizeEmail(flag.email ?? "") || null,
      player_name: (flag.playerName ?? "").trim().slice(0, 200) || null,
      detail: flag.detail ?? null,
      stripe_session_id: flag.stripeSessionId ?? null,
    });
    if (!error) return true;
    if (error.code === "23505") return false;
    if (!tableMissing(error)) console.error("Payment flag not written (non-blocking):", error.code ?? "unknown");
    return null;
  } catch (err) {
    console.error("Payment flag not written (non-blocking):", err instanceof Error ? err.name : typeof err);
    return null;
  }
}

/**
 * The once-only record behind the coach's email about a live card payment
 * that landed on a cancelled cohort (fix round 110b). A cancelled cohort
 * changes nothing on any delivery, so nothing else can say whether the email
 * has gone. Before, only the delivery that made the payment's claim sent it,
 * and a delivery that failed after its claim lost the email for good.
 *
 * One row per checkout session (kind and ref are unique, migration 0015),
 * written already closed, so it is never listed under "Needs a look". True:
 * this call wrote it, and its delivery sends the email. False: an earlier
 * delivery wrote it. Null: flags are not set up (no database, or migration
 * 0015 not run); the caller then falls back to the claiming delivery, as
 * before. Any other failed write throws, so the delivery is sent again and
 * the email is not lost.
 */
export async function claimCancelledCohortNotice(input: {
  sessionId: string;
  cohortId: string;
  email?: string | null;
}): Promise<boolean | null> {
  if (!configured() || !input.sessionId) return null;
  const { error } = await createServiceClient().from("payment_flags").insert({
    kind: CANCELLED_NOTICE_KIND,
    ref: input.sessionId.slice(0, 300),
    cohort_id: input.cohortId || null,
    email: normalizeEmail(input.email ?? "") || null,
    player_name: null,
    detail: null,
    stripe_session_id: input.sessionId,
    resolved_at: new Date().toISOString(),
  });
  if (!error) return true;
  if (error.code === "23505") return false;
  if (tableMissing(error)) return null;
  throw new Error(`Cancelled-cohort notice not recorded: ${error.code ?? "unknown"}`);
}

/** The open flags of one group, oldest first. Empty when flags are not set up. */
export async function listOpenPaymentFlags(cohortId: string): Promise<PaymentFlag[]> {
  if (!configured() || !cohortId) return [];
  try {
    const { data, error } = await createServiceClient()
      .from("payment_flags")
      .select("id, kind, ref, cohort_id, email, player_name, detail, stripe_session_id, created_at, resolved_at")
      .eq("cohort_id", cohortId)
      .is("resolved_at", null)
      .order("created_at", { ascending: true });
    if (error) {
      if (!tableMissing(error)) console.error("Payment flags read failed (non-blocking):", error.code ?? "unknown");
      return [];
    }
    return (data as PaymentFlag[] | null) ?? [];
  } catch (err) {
    console.error("Payment flags read failed (non-blocking):", err instanceof Error ? err.name : typeof err);
    return [];
  }
}

/**
 * The booking whose $20 an invite's open flag says was not recorded (the
 * flag's ref), or null: no such flag, flags not set up, or a failed read.
 * Never throws.
 */
export async function openCreditFlagBooking(inviteId: string): Promise<string | null> {
  if (!configured() || !inviteId) return null;
  try {
    const { data, error } = await createServiceClient()
      .from("payment_flags")
      .select("ref, kind, detail, resolved_at, created_at")
      .eq("kind", "credit_not_recorded")
      .eq("detail", `invite:${inviteId}`)
      .is("resolved_at", null)
      .order("created_at", { ascending: true })
      .limit(1);
    if (error) {
      if (!tableMissing(error)) console.error("Payment flag read failed (non-blocking):", error.code ?? "unknown");
      return null;
    }
    return ((data as { ref: string | null }[] | null) ?? [])[0]?.ref ?? null;
  } catch (err) {
    console.error("Payment flag read failed (non-blocking):", err instanceof Error ? err.name : typeof err);
    return null;
  }
}

/**
 * The lines of these kinds whose once-only name matches a pattern, open or
 * closed, oldest first: every line of one $20 (`booking|%`), or every line
 * of one seat (`%|invitation`). The ids are uuids, so neither half holds a
 * character the pattern reads as a wildcard. Empty when flags are not set
 * up or the read fails. Never throws.
 */
export async function listPaymentFlagsByRef(kinds: readonly PaymentFlagKind[], pattern: string): Promise<PaymentFlag[]> {
  if (!configured() || kinds.length === 0 || !pattern) return [];
  try {
    const { data, error } = await createServiceClient()
      .from("payment_flags")
      .select("id, kind, ref, cohort_id, email, player_name, detail, stripe_session_id, created_at, resolved_at")
      .in("kind", [...kinds])
      .like("ref", pattern)
      .order("created_at", { ascending: true });
    if (error) {
      if (!tableMissing(error)) console.error("Payment flags read failed (non-blocking):", error.code ?? "unknown");
      return [];
    }
    return (data as PaymentFlag[] | null) ?? [];
  } catch (err) {
    console.error("Payment flags read failed (non-blocking):", err instanceof Error ? err.name : typeof err);
    return [];
  }
}

/**
 * Open or close one flag by its id, or change the fact kept with it. A line
 * is never deleted: one that no longer holds is closed, and opened again if
 * it holds again. Never throws.
 *
 * `expect` is what the caller read before it decided (fix round 132c): the
 * write lands only while the line is still so. Two presses at the same
 * moment each read a line and then write it. Before, the later write went in
 * whatever the line had become: a line just set aside had its mark written
 * over, and then read as one the coach had checked, closed for good.
 */
export async function patchPaymentFlag(
  flagId: string,
  patch: { open?: boolean; detail?: string | null },
  expect?: { open?: boolean; detail?: string | null }
): Promise<void> {
  if (!configured() || !flagId) return;
  const write: { resolved_at?: string | null; detail?: string | null } = {};
  if (patch.open !== undefined) write.resolved_at = patch.open ? null : new Date().toISOString();
  if (patch.detail !== undefined) write.detail = patch.detail;
  if (Object.keys(write).length === 0) return;
  try {
    let q = createServiceClient().from("payment_flags").update(write).eq("id", flagId);
    if (expect?.open === true) q = q.is("resolved_at", null);
    if (expect?.open === false) q = q.not("resolved_at", "is", null);
    if (expect && "detail" in expect) q = expect.detail == null ? q.is("detail", null) : q.eq("detail", expect.detail);
    const { error } = await q;
    if (error && !tableMissing(error)) console.error("Payment flag not changed (non-blocking):", error.code ?? "unknown");
  } catch (err) {
    console.error("Payment flag not changed (non-blocking):", err instanceof Error ? err.name : typeof err);
  }
}

/** Close flags: a payment's own (its refund or dispute arrived), or one by its kind and ref. Never throws. */
export async function resolvePaymentFlags(
  match: { stripeSessionId: string } | { kind: PaymentFlagKind; ref: string } | { kind: PaymentFlagKind; detail: string }
): Promise<void> {
  if (!configured()) return;
  try {
    let q = createServiceClient()
      .from("payment_flags")
      .update({ resolved_at: new Date().toISOString() })
      .is("resolved_at", null);
    if ("stripeSessionId" in match) {
      if (!match.stripeSessionId) return;
      q = q.eq("stripe_session_id", match.stripeSessionId).eq("kind", "double_payment");
    } else if ("ref" in match) {
      q = q.eq("kind", match.kind).eq("ref", match.ref);
    } else {
      if (!match.detail) return;
      q = q.eq("kind", match.kind).eq("detail", match.detail);
    }
    const { error } = await q;
    if (error && !tableMissing(error)) console.error("Payment flag not closed (non-blocking):", error.code ?? "unknown");
  } catch (err) {
    console.error("Payment flag not closed (non-blocking):", err instanceof Error ? err.name : typeof err);
  }
}

type InviteRecord = {
  id: string;
  email: string;
  participant_id: string | null;
  player_name?: string | null;
  payment_method: string | null;
  payment_note: string | null;
};

/**
 * The players a live card payment paid for a second time, read from the
 * group's records (doublePayments, src/lib/paymentFlags.ts). A read that
 * fails finds none: the payment still settles. Never throws.
 */
export async function findDoublePayments(input: {
  cohortId: string;
  contactEmail: string;
  sessionId: string;
  /** This payment's own sign-up rows. */
  enrollmentIds: readonly string[];
  /** Invitations the settlement found already paid by something else. */
  duplicateInviteIds?: readonly string[];
}): Promise<DoublePayment[]> {
  const email = normalizeEmail(input.contactEmail);
  if (!configured() || !input.cohortId || !email) return [];
  try {
    const supabase = createServiceClient();
    const ownIds = [...new Set(input.enrollmentIds.filter(Boolean))];
    const duplicateIds = [...new Set((input.duplicateInviteIds ?? []).filter(Boolean))];
    const [own, paidRows, byEmail, byId] = await Promise.all([
      ownIds.length > 0
        ? supabase.from("enrollments").select("id, participant_name").in("id", ownIds)
        : Promise.resolve({ data: [], error: null }),
      supabase
        .from("enrollments")
        .select("id, contact_email, participant_name")
        .eq("cohort_id", input.cohortId)
        .eq("status", "paid")
        .ilike("contact_email", ilikePattern(email)),
      supabase.from("cohort_invites").select("*").eq("cohort_id", input.cohortId).eq("email", email).eq("status", "paid"),
      duplicateIds.length > 0
        ? supabase.from("cohort_invites").select("*").eq("cohort_id", input.cohortId).in("id", duplicateIds).eq("status", "paid")
        : Promise.resolve({ data: [], error: null }),
    ]);
    const ownRows = ((own.data ?? []) as { id: string; participant_name: string | null }[]).sort(
      (a, b) => ownIds.indexOf(a.id) - ownIds.indexOf(b.id)
    );
    // The address is matched exactly: the API reads `*` in an ilike as `%`.
    const others = ((paidRows.data ?? []) as { id: string; contact_email: string | null; participant_name: string | null }[])
      .filter((r) => normalizeEmail(r.contact_email ?? "") === email && !ownIds.includes(r.id));
    const invites = new Map<string, InviteRecord>();
    for (const row of [...((byEmail.data ?? []) as InviteRecord[]), ...((byId.data ?? []) as InviteRecord[])]) {
      invites.set(row.id, row);
    }
    const playerIds = [...new Set([...invites.values()].map((i) => i.participant_id).filter((id): id is string => Boolean(id)))];
    const names = new Map<string, string>();
    if (playerIds.length > 0) {
      const { data } = await supabase.from("participants").select("id, full_name").in("id", playerIds);
      for (const p of (data as { id: string; full_name: string | null }[] | null) ?? []) {
        if (p.full_name) names.set(p.id, p.full_name);
      }
    }
    const paidInvites: PaidInviteRecord[] = [...invites.values()].map((i) => ({
      id: i.id,
      // The account's player, else the name kept on the seat (0014). Never
      // the note: once an invite is paid it may hold the coach's words (108b).
      seatName: names.get(i.participant_id ?? "") ?? ((i.player_name ?? "").trim() || null),
      payment_method: i.payment_method,
      payment_note: i.payment_note,
    }));
    return doublePayments({
      sessionId: input.sessionId,
      // A checkout that saved no row still has one player: the payer's.
      playerNames: ownRows.length > 0 ? ownRows.map((r) => r.participant_name) : [null],
      paidInvites,
      duplicateInviteIds: duplicateIds,
      otherPaidRowNames: others.map((r) => r.participant_name),
    });
  } catch (err) {
    console.error("Second-payment check failed (non-blocking):", err instanceof Error ? err.name : typeof err);
    return [];
  }
}

/**
 * Record each second payment, and say which of them this call recorded for
 * the first time: those are the ones the coach is emailed about, once.
 * `noteInvite` writes the line on the paid invitation (it answers whether it
 * wrote it); before migration 0015 that line is the only record, and its
 * first write is what "first time" means.
 */
export async function recordDoublePayments(input: {
  cohortId: string;
  contactEmail: string;
  sessionId: string;
  found: readonly DoublePayment[];
  noteInvite(inviteId: string): Promise<boolean>;
}): Promise<DoublePayment[]> {
  const fresh: DoublePayment[] = [];
  for (const hit of input.found) {
    // The invitation's own note first: a refund of this payment must leave
    // the invitation paid, and that rule reads the note.
    const noted = hit.inviteId ? await input.noteInvite(hit.inviteId).catch(() => false) : false;
    const written = await recordPaymentFlag({
      kind: "double_payment",
      ref: doublePaymentRef(input.sessionId, hit.playerName),
      cohortId: input.cohortId,
      email: input.contactEmail,
      playerName: hit.playerName,
      detail: doublePaymentDetail(hit.first),
      stripeSessionId: input.sessionId,
    });
    if (written === true || (written === null && noted)) fresh.push(hit);
  }
  return fresh;
}

/** The coach has looked at one flag: it leaves the group's page. Guarded on the group. */
export async function closePaymentFlag(cohortId: string, flagId: string): Promise<boolean> {
  if (!configured() || !cohortId || !flagId) return false;
  try {
    const { data, error } = await createServiceClient()
      .from("payment_flags")
      .update({ resolved_at: new Date().toISOString() })
      .eq("id", flagId)
      .eq("cohort_id", cohortId)
      .is("resolved_at", null)
      .select("id");
    if (error) {
      if (!tableMissing(error)) console.error("Payment flag not closed:", error.code ?? "unknown");
      return false;
    }
    return ((data as { id: string }[] | null) ?? []).length > 0;
  } catch (err) {
    console.error("Payment flag not closed:", err instanceof Error ? err.name : typeof err);
    return false;
  }
}

/**
 * The settlement's step for a seat that was already paid: find the players
 * this card payment paid a second time, record each once, and tell the coach
 * about the ones recorded for the first time. Safe on every delivery of the
 * payment's event. Never throws; resolves to what it found and what was new.
 */
export async function noteDoublePayments(input: {
  cohortId: string;
  contactEmail: string;
  sessionId: string;
  enrollmentIds: readonly string[];
  duplicateInviteIds?: readonly string[];
  noteInvite(inviteId: string): Promise<boolean>;
  tellCoach(fresh: readonly DoublePayment[]): Promise<void>;
}): Promise<{ found: DoublePayment[]; fresh: DoublePayment[] }> {
  const found = await findDoublePayments(input);
  if (found.length === 0) return { found, fresh: [] };
  const fresh = await recordDoublePayments({ ...input, found });
  if (fresh.length > 0) {
    await input.tellCoach(fresh).catch((err) =>
      console.error("Second-payment notice failed (non-blocking):", err instanceof Error ? err.name : typeof err)
    );
  }
  return { found, fresh };
}
