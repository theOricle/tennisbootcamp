import { NextRequest, NextResponse } from "next/server";
import { getAdminUser } from "@/lib/adminAuth";
import { getCohortById } from "@/lib/cohortsDb";
import { readCohortForAdmin } from "@/lib/adminCohortRead";
import {
  listInvites,
  listSessions,
  createInvites,
  createInvitesForParticipants,
  cancelSession,
  updateCohort,
  setCohortStatus,
  reopenCohort,
  moveCohortOpening,
  ensureCohortSessions,
  cohortMembers,
  cohortPayments,
  adminMarkInvitePaid,
  adminMarkInviteUnpaid,
  adminRecordInviteCredit,
  adminReleaseHold,
  adminMatchSignup,
  unmatchedSignups,
  inviteAmountDueCents,
  type CohortInput,
} from "@/lib/cohortActions";
import { resendAccountEmail } from "@/lib/supabase/enrollmentActions";
import { ACCOUNT_EMAIL_NOT_OFFERED, accountEmailOffered } from "@/lib/enrollPlayers";
import { directStatusRefusal } from "@/lib/cohortOpening";
import { emailGroup } from "@/lib/groupForEmail";
import { closePaymentFlag, listOpenPaymentFlags } from "@/lib/paymentFlagsDb";
import { inviteSeatName } from "@/lib/paidSeats";
import { adminId, cohortActionRefusal, cohortUpdatePatch, cohortUpdateRefusal } from "@/lib/adminInput";
import { listPlaces } from "@/lib/placesDb";
import { groupPlaceRefusal } from "@/lib/placeChoices";

// Admin cohort detail: invites, sessions, and the state-changing actions —
// invite (by email, or by player: audit M28), cancel_session (→ make-up
// append), update, set_status, reopen (undo a cancelled cohort, audit M30),
// open / back_to_draft (backlog #95), and the e-transfer rail's mark_paid /
// mark_unpaid (backlog #12).

type RouteParams = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: RouteParams) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { id } = await params;
  // An address that carries no id reads nothing (backlog #83).
  if (adminId(id) === null) {
    return NextResponse.json({ error: "We couldn't find this cohort." }, { status: 404 });
  }
  // This page's own read (backlog #104): a read that failed is a 500 the
  // page can retry, and only a cohort that does not exist is a 404.
  const found = await readCohortForAdmin(id);
  if (found.status === "failed") {
    return NextResponse.json({ error: "Couldn't load this cohort." }, { status: 500 });
  }
  const cohort = found.status === "found" ? found.cohort : null;
  if (!cohort || !cohort.dbStatus) {
    return NextResponse.json(
      { error: "We couldn't find this cohort." },
      { status: 404 }
    );
  }

  // Seeded cohorts arrive already confirmed — generate their session rows on
  // first open so the cancellation flow has real rows to work on.
  if (["confirmed", "running"].includes(cohort.dbStatus)) {
    await ensureCohortSessions(id);
  }

  const [rawInvites, sessions, members, payments, flags, places] = await Promise.all([
    listInvites(id),
    listSessions(id),
    cohortMembers(id),
    cohortPayments(id),
    // Payments that need the coach's look (backlog #108): a seat paid twice.
    // Empty until migration 0015 runs.
    listOpenPaymentFlags(id),
    // The places "Change location" lists (backlog #72); the clubs alone when
    // that read fails.
    listPlaces(),
  ]);

  // A paid seat whose sign-up row was typed another way (backlog #108): the
  // waiting rows the coach may match to it by hand.
  const unmatched = await unmatchedSignups(id, rawInvites);

  // Amount still owed per unpaid invite (price − assessment credit) so the
  // coach can match an e-transfer against it. Paid rows show their record.
  const invites = await Promise.all(
    rawInvites.map(async (i) => ({
      ...i,
      payment_method: i.payment_method ?? null,
      payment_note: i.payment_note ?? null,
      paid_at: i.paid_at ?? null,
      amountDueCents:
        // null when the records behind it cannot be read (backlog #127):
        // the page then shows no amount for the row, never a guessed one.
        i.status === "paid" ? null : await inviteAmountDueCents(i, cohort).catch(() => null),
      unmatchedRows: unmatched.get(i.id) ?? [],
      // The seat's player as the server names it (108b): what a hand match
      // will write, and never the email shown for an invite that names nobody.
      seat_name: inviteSeatName(i),
    }))
  );

  return NextResponse.json({
    cohort,
    invites,
    sessions,
    memberCount: new Set(members.map((m) => m.email)).size,
    // Who has paid, by name, for the Cancel cohort confirmation (audit M30).
    paidPlayers: members.map((m) => m.participantName || m.email),
    // Every paid seat, invited or not (backlog #87): the members above are
    // one entry per paid seat, the list the minimum-to-run counts.
    paidCount: members.length,
    // Card payments by their state (backlog #84): a test payment is labelled
    // a test and holds no seat.
    payments,
    flags,
    places,
  });
}

const STATUSES = ["draft", "inviting", "confirmed", "running", "completed", "cancelled"];
const REASONS = ["weather", "court", "coach", "other"] as const;

export async function POST(req: NextRequest, { params }: RouteParams) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { id } = await params;
  // An address that carries no id reads and writes nothing (backlog #83).
  if (adminId(id) === null) {
    return NextResponse.json({ error: "Cohort not found." }, { status: 404 });
  }
  try {
    const body = await req.json();
    // Every action's fields, checked on the server before the action runs
    // (backlog #83): type, length and allowed values.
    const unreadable = cohortActionRefusal(body);
    if (unreadable) {
      return NextResponse.json({ error: unreadable }, { status: 400 });
    }
    const action = String(body.action ?? "");

    if (action === "invite") {
      // Players first (audit M28): ticked names carry participant ids, so the
      // spot and the $20 credit are that player's. Emails stay as the fallback.
      const participantIds: string[] = Array.isArray(body.participantIds)
        ? body.participantIds.map((x: unknown) => String(x)).filter(Boolean)
        : [];
      const emails: string[] = Array.isArray(body.emails)
        ? body.emails.map((e: unknown) => String(e))
        : [];
      if (participantIds.length === 0 && emails.length === 0) {
        return NextResponse.json({ error: "Tick a player or add an email." }, { status: 400 });
      }
      const result =
        participantIds.length > 0
          ? await createInvitesForParticipants(id, participantIds)
          : await createInvites(id, emails);
      if (result.sent === 0 && result.errors.length > 0) {
        return NextResponse.json({ error: result.errors.join(" ") }, { status: 400 });
      }
      // `emailed` can be lower than `sent` — a held spot whose email the
      // provider refused. The admin screen reports both.
      return NextResponse.json({
        ok: true,
        sent: result.sent,
        emailed: result.emailed,
        errors: result.errors,
      });
    }

    if (action === "cancel_session") {
      const sessionId = String(body.sessionId ?? "").trim();
      const reason = String(body.reason ?? "other") as (typeof REASONS)[number];
      if (!sessionId || !REASONS.includes(reason)) {
        return NextResponse.json(
          { error: "Pick the session and a reason." },
          { status: 400 }
        );
      }
      const result = await cancelSession(sessionId, reason);
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: 400 });
      }
      return NextResponse.json({
        ok: true,
        makeupDate: result.makeupDate,
        overCap: result.overCap,
      });
    }

    if (action === "set_status") {
      const status = String(body.status ?? "");
      if (!STATUSES.includes(status)) {
        return NextResponse.json({ error: "Unknown status." }, { status: 400 });
      }
      // Running, completed and cancelled only, as before (backlog #95): a
      // draft opens and an open cohort goes back to draft through the two
      // guarded actions below, and a cohort confirms when its paid players
      // reach the minimum.
      const refused = directStatusRefusal(status);
      if (refused) {
        return NextResponse.json({ error: refused }, { status: 400 });
      }
      // Only from a status the cohort page offers the change on (fix round
      // 96b): Mark running from confirmed, Mark completed from confirmed or
      // running, Cancel from any status but cancelled and completed. Written
      // as a compare-and-set on the status it was read at, so a cohort that
      // moved in between is refused with the line that says to refresh.
      const result = await setCohortStatus(id, status);
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: 400 });
      }
      if (["confirmed", "running"].includes(status)) {
        await ensureCohortSessions(id);
      }
      return NextResponse.json({ ok: true });
    }

    if (action === "reopen") {
      const result = await reopenCohort(id);
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: 400 });
      }
      return NextResponse.json({ ok: true, status: result.status });
    }

    // Open a public draft whose first class is still ahead, or take an open
    // cohort with no seat held or paid back to draft (backlog #95). Every
    // other request through these two is refused, and nothing is written.
    if (action === "open" || action === "back_to_draft") {
      const result = await moveCohortOpening(id, action);
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: 400 });
      }
      return NextResponse.json({ ok: true, status: result.status });
    }

    if (action === "mark_paid") {
      const inviteId = String(body.inviteId ?? "").trim();
      if (!inviteId) {
        return NextResponse.json({ error: "Pick the invite." }, { status: 400 });
      }
      const note = body.note == null ? null : String(body.note);
      const result = await adminMarkInvitePaid(id, inviteId, note);
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: 400 });
      }
      // The payment is recorded either way; the receipt outcome rides along so
      // the admin sees whether the player was emailed (backlog #15).
      // `creditNotRecorded`: the seat is marked, but the write that marks
      // the player's $20 as used failed (backlog #108). The page says so.
      return NextResponse.json({
        ok: true,
        receipt: result.receipt ?? null,
        creditNotRecorded: result.creditNotRecorded === true,
      });
    }

    // "Record the $20" (backlog #108): the credit write of a mark-paid,
    // again. Guarded on unused, so a second click records nothing twice.
    if (action === "record_credit") {
      const inviteId = String(body.inviteId ?? "").trim();
      if (!inviteId) {
        return NextResponse.json({ error: "Pick the invite." }, { status: 400 });
      }
      const result = await adminRecordInviteCredit(id, inviteId);
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: 400 });
      }
      return NextResponse.json({
        ok: true,
        recorded: result.recorded === true,
        // No unused $20 was left: nothing was written, and the page says so.
        nothingLeft: result.nothingLeft === true,
        // Another open payment has that $20 reserved: nothing was written,
        // the line stays, and the page says why (backlog #110).
        heldByPayment: result.heldByPayment === true,
        // The $20 was used by another payment too: one $20 off two prices,
        // and the page says where (fix round 110b).
        usedOn: result.usedOn ?? null,
      });
    }

    // The coach matches a waiting sign-up row to a paid seat by hand
    // (backlog #108), after the page's confirm step.
    if (action === "match_signup") {
      const inviteId = String(body.inviteId ?? "").trim();
      const enrollmentId = String(body.enrollmentId ?? "").trim();
      if (!inviteId || !enrollmentId) {
        return NextResponse.json({ error: "Pick the invite and the sign-up." }, { status: 400 });
      }
      const result = await adminMatchSignup(id, inviteId, enrollmentId);
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: 400 });
      }
      return NextResponse.json({ ok: true });
    }

    // Release an e-transfer spot before its hold runs out (backlog #108):
    // the page asks the coach to confirm first. Nobody is emailed.
    if (action === "release_hold") {
      const inviteId = String(body.inviteId ?? "").trim();
      if (!inviteId) {
        return NextResponse.json({ error: "Pick the invite." }, { status: 400 });
      }
      const result = await adminReleaseHold(id, inviteId);
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: 400 });
      }
      return NextResponse.json({ ok: true });
    }

    // The coach has looked at a flagged payment (backlog #108): its line
    // leaves the page. Nothing else changes: no payment, seat or note.
    if (action === "close_flag") {
      const flagId = String(body.flagId ?? "").trim();
      if (!flagId) return NextResponse.json({ error: "Pick the line." }, { status: 400 });
      const closed = await closePaymentFlag(id, flagId);
      if (!closed) {
        return NextResponse.json({ error: "That line was already cleared. Refresh the page." }, { status: 400 });
      }
      return NextResponse.json({ ok: true });
    }

    if (action === "mark_unpaid") {
      const inviteId = String(body.inviteId ?? "").trim();
      if (!inviteId) {
        return NextResponse.json({ error: "Pick the invite." }, { status: 400 });
      }
      const result = await adminMarkInviteUnpaid(id, inviteId);
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: 400 });
      }
      return NextResponse.json({ ok: true });
    }

    // The account email again (owner, 2026-10-12): a guest enrollment's
    // set-up email that never arrived, or the "you're enrolled" note. Sent
    // to the invite's own address, deliberately, whatever was sent before —
    // but only for an invite someone enrolled on (paid, or an e-transfer on
    // its way): for a bare or expired invitation both messages would be
    // false, and the send would mint an account for an address that never
    // enrolled (fix round 1).
    if (action === "account_link") {
      const inviteId = String(body.inviteId ?? "").trim();
      if (!inviteId) {
        return NextResponse.json({ error: "Pick the invite." }, { status: 400 });
      }
      const cohort = await getCohortById(id);
      if (!cohort) return NextResponse.json({ error: "Cohort not found." }, { status: 404 });
      const invite = (await listInvites(id)).find((i) => i.id === inviteId);
      if (!invite) return NextResponse.json({ error: "Invite not found." }, { status: 404 });
      if (!accountEmailOffered(invite)) {
        return NextResponse.json({ error: ACCOUNT_EMAIL_NOT_OFFERED }, { status: 400 });
      }
      const outcome = await resendAccountEmail({
        email: invite.email,
        cohortId: id,
        group: emailGroup(cohort),
        playerNames: invite.participant_name ? [invite.participant_name] : [],
        paid: invite.status === "paid",
      });
      return NextResponse.json({ ok: true, accountEmail: outcome });
    }

    if (action === "update") {
      // Each field sent, and the pairs it belongs to (a minimum never above
      // the capacity, a card block never under the card minimum), weighed
      // against the cohort as stored (backlog #83).
      const stored = await getCohortById(id);
      if (!stored) return NextResponse.json({ error: "Cohort not found." }, { status: 404 });
      const refusedEdit = cohortUpdateRefusal(body, stored);
      if (refusedEdit) {
        return NextResponse.json({ error: refusedEdit }, { status: 400 });
      }
      // A place only until the group is cancelled or completed, the rule
      // its page shows "Change location" by (backlog #130).
      const placeClosed = body.locationLabel !== undefined ? groupPlaceRefusal(stored.dbStatus) : null;
      if (placeClosed) {
        return NextResponse.json({ error: placeClosed }, { status: 400 });
      }
      // The values the check weighed, trimmed and numbered the same way,
      // are the ones written: never the raw ones.
      const patch = cohortUpdatePatch(body);

      const result = await updateCohort(id, patch as Partial<CohortInput>);
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: 400 });
      }
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (err) {
    console.error("Admin cohort action error:", err);
    return NextResponse.json({ error: "Action failed." }, { status: 500 });
  }
}
