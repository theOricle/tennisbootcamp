// What one delivery of a completed enrollment payment does, in order
// (backlog #84, safety review). The Stripe webhook hands it the session and
// the writes; src/scripts/test-safety-round.ts stops it after every step and
// delivers again.
//
// Before, the enrollment rows moved first and that move decided "first
// delivery": a function that stopped right after it left the credit unused,
// the invite unpaid and the cohort unconfirmed for good, because the retry
// found the rows paid and answered "already settled".
//
// Now every delivery walks the same steps, and each is safe to walk again:
//
//   1. The Sheet rows                guarded on cohort, email and status
//      then the seat holds           paid on live money, released on a test
//                                    (a test's also when it stops early)
//   2. The $20 credits               guarded on unused
//   3. The invites                   guarded on invited or expired
//      then each $20's seat          named on its row, and counted (#122)
//      then a seat paid twice        recorded once, the coach told once (#108)
//   4. The enrollment rows (claim)   one guarded statement
//   5. The one-time emails           only the delivery whose claim moved rows
//                                    (the account email on a test payment
//                                    too, backlog #136; never the coach's)
//      then a cohort that is not open  a draft goes back to open, guarded on
//                                    draft; the coach is told (#110), once
//                                    per payment for a cancelled one too
//   6. The cohort's confirmation     guarded on draft or inviting
//
// Step 4 is also the record that the emails went: of two deliveries at the
// same moment exactly one moves the rows, and only that one sends the account
// email, tells the coach about a payment that matched no invite and notes a
// second payment on an invite that was already paid. A retry
// after the claim repeats steps 1–3 and 6, which change nothing twice, and
// sends nothing. So a stop anywhere before the claim is finished by the
// retry, email included; a stop between the claim and the send loses that
// email and never sends it twice.
//
// A payment whose rows were refunded or disputed before its own event
// arrived is left alone: nothing here brings a reversed seat back or spends
// a credit on it.
//
// Pure orchestration: no Stripe, Supabase, Sheets or email import.

import { inviteSettlement, settledByInvite, unmatchedSignal } from "@/lib/enrollGate";
import {
  isFirstDelivery,
  settleFrom,
  settlementPlan,
  type PaymentOutcome,
} from "@/lib/stripeOutcome";

export type SettlementInput = {
  sessionId: string;
  outcome: Exclude<PaymentOutcome, "unpaid">;
  cohortId: string;
  /** The contact email the checkout carried. */
  contactEmail: string;
  /** The Sheet rows the session remembers, one per player. */
  sheetRows: readonly number[];
  /** Every player's Supabase enrollment row. */
  enrollmentIds: readonly string[];
  /** The assessment bookings whose $20 this payment used. */
  creditBookingIds: readonly string[];
  /** What each of them took off, in cents. */
  perCreditCents: number;
  inviteId?: string;
  participantIds: readonly string[];
  /** The seat holds the checkout took for this payment (backlog #87), if any. */
  holdIds?: readonly string[];
  /**
   * Which player the invitation (`inviteId`) is for: their 0-based place
   * among the payment's players (backlog #122). Left out by a session made
   * before that: the first player.
   */
  invitePlayerIndex?: number;
  /**
   * Every player's own participant id, by place; null for a typed player
   * (backlog #122). Left out by a session made before that: `participantIds`
   * is read by place, as it was.
   */
  playerParticipantIds?: readonly (string | null)[];
  /**
   * The assessment booking whose $20 each player's seat took off, by place
   * (backlog #122). Left out by a session made before that: no row is named,
   * and each $20 is still counted.
   */
  playerCreditBookingIds?: readonly (string | null)[];
};

/** How one player's invite is looked up (inviteSettlement's answer). */
export type InviteLookupBy = {
  inviteId?: string;
  participantId?: string;
  email?: string;
};

export type SettlementDeps = {
  /** The session's enrollment rows' statuses as they read now; throws on a failed read. */
  readEnrollmentStatuses(ids: readonly string[]): Promise<string[]>;
  /** The guarded Sheet flip; null when Sheets is not configured. */
  flipSheetRows(params: {
    rowNumbers: readonly number[];
    cohortId: string;
    email: string;
    from: readonly string[];
    to: string;
    /** Move nothing, and answer `reversed`, when a refund or dispute got to the rows first. */
    guardReversed?: boolean;
  }): Promise<{ moved: number[]; own: number[]; unresolved: number[]; reversed?: boolean } | null>;
  /**
   * What becomes of the payment's seat holds (backlog #87): paid seats on
   * live money (the paid rows carry the count from here), free again on a
   * test payment, which holds no seat. Guarded and never throws. Left out,
   * nothing is done: a checkout from before holds has none.
   */
  settleHolds?(ids: readonly string[], paid: boolean): Promise<void>;
  /** Mark one booking's $20 used; guarded on unused. A write that fails throws, so the delivery is sent again. */
  applyCredit(bookingId: string): Promise<void>;
  /** Write the credit beside a Sheet row. */
  recordSheetCredit(rowNumber: number, amount: string): Promise<void>;
  /** The cohort runs on invites (private), or could not be read. */
  requiresInvite(): Promise<boolean>;
  /**
   * Mark one player's invite paid; guarded. The confirmation is step 6.
   * `duplicateInviteId`: the invite was already paid by something else, so
   * this payment is a second one through it.
   */
  settleInvite(
    by: InviteLookupBy,
    /** Which of the payment's players this is, so a lookup by email can keep to that player's own row (backlog #122). */
    player: { playerIndex: number; playerCount: number }
  ): Promise<{
    matched?: boolean;
    alreadyPaid?: boolean;
    duplicateInviteId?: string;
    /** The row the lookup landed on. */
    inviteId?: string;
    /** That row is paid by this very payment: marked now, or by an earlier delivery of it. */
    settledByPayment?: boolean;
  } | null>;
  /**
   * The $20s this payment's price took off, each with the row the payment
   * settled for its seat, or null (backlog #122): the row is given the
   * $20's name, and the coach's count of a $20 that came off more than one
   * paid seat is run. Called on every delivery of a live payment, after the
   * invites; writes nothing twice. Never throws. Left out, nothing is done.
   */
  countSeatCredits?(uses: readonly { bookingId: string; inviteId: string | null }[]): Promise<void>;
  /** Note a second payment on an invite for the coach; guarded. Never throws. */
  flagDuplicate(inviteId: string): Promise<void>;
  /**
   * Record a card payment for a seat that was already paid, and tell the
   * coach once (backlog #108). Called on every delivery of a live payment,
   * after the invites: it reads the group's records, so it gives the same
   * answer each time, and writes each record once. `duplicateInviteIds` are
   * the invites step 3 found already paid by something else. Never throws.
   * When it is given, it also writes the invite's note, and `flagDuplicate`
   * is not called.
   */
  noteDoublePayments?(duplicateInviteIds: readonly string[]): Promise<void>;
  /** The claim: the rows this call moved out of `from`. */
  moveEnrollments(ids: readonly string[], from: readonly string[], to: string): Promise<string[]>;
  /** Tell the coach one player's payment settled onto no invite. Never throws. */
  emailUnmatched(params: { playerIndex: number; playerCount: number }): Promise<void>;
  /**
   * The account email (and the row a checkout without Supabase never saved).
   * `notify` is true for a live payment and for a test one (backlog #136),
   * whose `rowStatus` reads test_paid. Never throws.
   */
  notifyAccount(params: { rowStatus: string; notify: boolean }): Promise<void>;
  /**
   * A live payment has settled; is its cohort still open? (Backlog #110.)
   * A card payment can land after its hold ran out, and the coach can take
   * the cohort back to draft, or cancel it, in that gap. A draft goes back
   * to open here, by a compare-and-set from draft, because a cohort with a
   * paid seat is never a draft: `reopened` when this call moved it. A
   * cancelled cohort is left as it is: `cancelled`. Anything else, or no
   * such cohort: null. Throws on a failed read or write, so the delivery is
   * sent again. Called on every delivery of a live payment, never for a
   * test payment. Left out, nothing is done.
   */
  reopenIfDraft?(): Promise<"reopened" | "cancelled" | null>;
  /**
   * The once-only record of the cancelled-cohort email (fix round 110b),
   * asked for on every delivery that finds the cohort cancelled. True: this
   * delivery wrote it, so it sends the email. False: an earlier delivery
   * did. Null: no record can be kept (not set up); the email is then the
   * claiming delivery's, as when this is left out. Throws on a failed
   * write, so the delivery is sent again.
   */
  claimCancelledNotice?(): Promise<boolean | null>;
  /** Tell the coach a payment landed on a cohort that was not open. Never throws. */
  emailClosedCohort?(params: { reopened: boolean }): Promise<void>;
  /** Confirm the cohort when its paid invites reach the minimum; guarded. */
  confirmCohort(): Promise<void>;
  log(line: string): void;
  warn(line: string): void;
};

/**
 * Where the payment stands before this delivery touches anything, from its
 * enrollment rows: `settle` while every row is still waiting on it or already
 * reads what it settles to (a retry finishing the job); `reversed` once any
 * row reads something else, which is a refund or dispute that got there
 * first. No rows to read (a checkout that saved none) is `settle`: the Sheet
 * decides then.
 */
export function settlementStage(input: {
  statuses: readonly string[];
  from: readonly string[];
  to: string;
}): "settle" | "reversed" {
  return input.statuses.every((s) => s === input.to || input.from.includes(s)) ? "settle" : "reversed";
}

export type SettlementResult = {
  /** settled: this delivery made the claim. redelivery: an earlier one had. reversed: left alone. */
  stage: "settled" | "redelivery" | "reversed";
  /** Whether this delivery sent the one-time emails. */
  spoke: boolean;
};

export async function settleEnrollmentPayment(
  deps: SettlementDeps,
  input: SettlementInput
): Promise<SettlementResult> {
  const plan = settlementPlan(input.outcome);
  // A test payment's rows read test_paid; a live one's read paid. Both send
  // the account email from the delivery that claims the rows (backlog #136).
  const to = plan.rowStatus ?? "paid";
  const from = settleFrom(input.outcome);
  const { cohortId, sessionId } = input;

  // A test payment holds no seat, so its holds go back on every way out of
  // here (backlog #110), also when the delivery stops below because its rows
  // read something a test payment never moves: a row waiting on an
  // e-transfer, or one already paid. Before, that early return kept the
  // hold, and the seat read taken until the hold ran out on its own. A live
  // payment's holds are left to the step after the Sheet rows, and to the
  // refund's or dispute's own event.
  const releaseTestHolds = async (): Promise<void> => {
    if (plan.settleInvites) return;
    if (deps.settleHolds && input.holdIds && input.holdIds.length > 0) {
      await deps.settleHolds(input.holdIds, false);
    }
  };

  const statuses =
    input.enrollmentIds.length > 0 ? await deps.readEnrollmentStatuses(input.enrollmentIds) : [];
  if (settlementStage({ statuses, from, to }) === "reversed") {
    await releaseTestHolds();
    deps.log(`[stripe webhook] session ${sessionId}: its rows were reversed before this event, nothing settled`);
    return { stage: "reversed", spoke: false };
  }

  // 1. The Sheet rows: they carry the seat count. Each is moved only when it
  // still carries this payment's cohort and contact email and a status the
  // payment expects; a test payment expects pending only.
  // A checkout that saved no enrollment rows has only the Sheet to go by.
  const sheetIsClaim = input.enrollmentIds.length === 0;
  const sheet = await deps.flipSheetRows({
    rowNumbers: input.sheetRows,
    cohortId,
    email: input.contactEmail,
    from,
    to,
    // A payment with no database rows has only its Sheet rows to say it was
    // reversed (108b): the guard above read none. When a refund or dispute
    // reached those rows first, nothing is moved and nothing below runs,
    // exactly as for a payment whose database rows were reversed. A first
    // delivery and its retries read pending or paid there, and go on.
    guardReversed: sheetIsClaim,
  });
  if (sheet?.reversed) {
    await releaseTestHolds();
    deps.log(`[stripe webhook] session ${sessionId}: its Sheet rows were reversed before this event, nothing settled`);
    return { stage: "reversed", spoke: false };
  }
  if (sheet && sheet.unresolved.length > 0) {
    deps.warn(
      `[stripe webhook] session ${sessionId}: ${sheet.unresolved.length} Sheet row(s) do not carry this payment's cohort and email, so they were not moved`
    );
  }
  // The seat holds, after the rows: a seat is counted by its paid row or by
  // its hold at every moment in between, never by neither. A redelivery
  // repeats this and changes nothing.
  if (deps.settleHolds && input.holdIds && input.holdIds.length > 0) {
    await deps.settleHolds(input.holdIds, plan.settleInvites);
  }
  const sheetMoved = sheet === null ? null : sheet.moved.length;
  // A checkout that saved no enrollment rows has only the Sheet to go by, so
  // the Sheet move above is its claim (backlog #108). Before, a delivery
  // that moved nothing there returned at this point, taking it for a retry
  // of one already handled. But the first delivery may have moved the Sheet
  // rows and then failed on the credit write: the retry then skipped the
  // credit, the invites, the account email and the confirmation for good.
  // Now every delivery walks the guarded steps below, as a payment with
  // rows does. And because the claim has already been made by the time
  // those steps run, a step that throws must not take the one-time emails
  // with it: its error is kept, the delivery finishes, and the error is
  // thrown at the end, so Stripe delivers again and the retry repeats the
  // guarded steps and sends nothing twice.
  const deferred: { error: unknown }[] = [];
  const step = async (run: () => Promise<void>): Promise<void> => {
    if (!sheetIsClaim) return run();
    try {
      await run();
    } catch (error) {
      deferred.push({ error });
      deps.warn(
        `[stripe webhook] session ${sessionId}: a step failed after its rows were marked, the rest still ran and the event will be delivered again`
      );
    }
  };

  // 2. The $20 credits, live money only: a test payment spends none. One per
  // player, in the order the rows were appended, and written beside a Sheet
  // row only when step 1 found that row to be this payment's own.
  if (plan.applyCredits) {
    await step(async () => {
      for (const [i, bookingId] of input.creditBookingIds.entries()) {
        await deps.applyCredit(bookingId);
        const target = input.sheetRows[i] ?? input.sheetRows[0];
        if (target && (sheet === null || sheet.own.includes(target))) {
          await deps.recordSheetCredit(target, (input.perCreditCents / 100).toFixed(2));
        }
      }
    });
  }

  // 3. The invites, live money only: a test payment settles none, so it can
  // never meet a minimum. Backlog #38: the email fallback only serves a
  // legacy session that names neither an invite nor a participant, and never
  // a private cohort. Once the first player has settled onto an invite row
  // by its id, later players on the same session may use it.
  const unmatched: { playerIndex: number; playerCount: number }[] = [];
  // Invites this payment found already paid by something else: a second
  // payment, which the coach is told about once, in the invite's note.
  const duplicates: string[] = [];
  // The row this payment settled for each player, by place (backlog #122).
  const settledRows = new Map<number, string>();
  if (plan.settleInvites && cohortId) await step(async () => {
    const requiresInvite = await deps.requiresInvite();
    const byPlace = input.playerParticipantIds;
    const playerCount = Math.max(1, input.participantIds.length, input.sheetRows.length, byPlace?.length ?? 0);
    // The invitation is one player's only (backlog #122): the one the
    // session names by place, or the first for a session that names none.
    // Before, it was always the first player's, so the checkout handed it
    // over only when the invited child was listed first, and a signed-out
    // family paying for a brother and then the invited child left the
    // child's invitation open beside their paid seat.
    const named = Math.trunc(input.invitePlayerIndex ?? 0);
    const invitePlayer = named >= 0 && named < playerCount ? named : 0;
    // That player first: once the invitation has settled by its id, the
    // payer has shown they hold one here (priorInviteProof).
    const order = [invitePlayer, ...Array.from({ length: playerCount }, (_, i) => i).filter((i) => i !== invitePlayer)];
    let priorInviteProof = false;
    for (const i of order) {
      const by = inviteSettlement({
        inviteId: input.inviteId,
        participantId: byPlace ? (byPlace[i] ?? undefined) : input.participantIds[i],
        contactEmail: input.contactEmail,
        requiresInvite,
        // The invite row belongs to that one player only.
        isFirstPlayer: i === invitePlayer,
        priorInviteProof,
      });
      const result = by ? await deps.settleInvite(by, { playerIndex: i, playerCount }) : null;
      const matched = Boolean(result?.matched);
      if (matched && result?.inviteId && result.settledByPayment) settledRows.set(i, result.inviteId);
      if (settledByInvite(by, matched)) priorInviteProof = true;
      if (result?.duplicateInviteId && !duplicates.includes(result.duplicateInviteId)) {
        duplicates.push(result.duplicateInviteId);
      }
      // The money is banked and the Sheet row is paid; only the invite needs
      // the coach's hand. PII-light here, the address in the inbox, and only
      // for a cohort that runs on invites, never for an invite already paid.
      const signal = unmatchedSignal({
        matched,
        alreadyPaid: Boolean(result?.alreadyPaid),
        requiresInvite,
        byParticipant: Boolean(by?.participantId),
        playerCount,
      });
      if (signal.warn) {
        deps.warn(
          `Payment settled to no invite: session=${sessionId} cohort=${cohortId} player=${i + 1}/${playerCount}`
        );
      }
      if (signal.email) unmatched.push({ playerIndex: i + 1, playerCount });
    }
  });

  // Each $20 this payment took off (backlog #122): named on the row the
  // payment settled for its seat, when there is one, and counted for the
  // coach among the paid seats it has come off. Live money only, like the
  // credits themselves. A session from before #122 does not say which seat
  // took which $20: no row is named then, and the count still runs.
  const countSeatCredits = deps.countSeatCredits;
  if (plan.settleInvites && plan.applyCredits && cohortId && countSeatCredits && input.creditBookingIds.length > 0) {
    await step(() =>
      countSeatCredits(
        [...new Set(input.creditBookingIds)].map((bookingId) => {
          const place = (input.playerCreditBookingIds ?? []).indexOf(bookingId);
          return { bookingId, inviteId: place >= 0 ? (settledRows.get(place) ?? null) : null };
        })
      )
    );
  }

  // A seat that was already paid before this payment (backlog #108): the
  // coach marked its e-transfer, or another card payment settled it. This
  // payment's rows may all read paid already, so the claim below moves
  // nothing and this delivery "speaks" for nothing. The record is therefore
  // written here, on every delivery, from the group's own records: once per
  // payment and player, whichever delivery gets there first.
  const noteDoublePayments = deps.noteDoublePayments;
  if (plan.settleInvites && cohortId && noteDoublePayments) {
    await step(() => noteDoublePayments(duplicates));
  }

  // 4. The claim: every player's enrollment row, in one guarded statement
  // (audit M25). It throws on a failed write, so the webhook answers 500 and
  // Stripe retries; nothing above is done twice by that retry.
  const dbMoved = await deps.moveEnrollments(input.enrollmentIds, from, to);
  const speaks = isFirstDelivery({
    dbRows: input.enrollmentIds.length,
    dbMoved: dbMoved.length,
    sheetRows: input.sheetRows.length,
    sheetMoved,
  });

  // 5. What must not repeat, from the delivery that made the claim only.
  if (speaks) {
    if (!deps.noteDoublePayments) for (const inviteId of duplicates) await deps.flagDuplicate(inviteId);
    for (const player of unmatched) await deps.emailUnmatched(player);
    await deps.notifyAccount({ rowStatus: to, notify: plan.notifyAccount });
  } else {
    deps.log(
      `[stripe webhook] session ${sessionId} already settled: redelivery, every guarded step checked, nothing sent`
    );
  }

  // A live payment that landed on a cohort that is not open (backlog #110).
  // After the claim, so the paid rows are in place before the cohort shows
  // again, and before the confirmation, which then runs as usual on the
  // reopened cohort. The coach is emailed by the delivery whose
  // compare-and-set moved the draft (one caller wins, so once; a delivery
  // that stopped between the claim and here is finished by the retry, email
  // included). A cancelled cohort changes nothing on any delivery, so there
  // the email goes from the delivery that wrote its once-only record
  // (`claimCancelledNotice`), whichever delivery that is: one that failed
  // after its claim is finished by the retry, email included (fix round
  // 110b). Only with no record to keep is it the claiming delivery's.
  const reopenIfDraft = deps.reopenIfDraft;
  // True while the cohort may still be a draft with this paid seat on it:
  // the status check or the reopen threw. The confirmation then waits for
  // the next delivery, so it never flips that draft straight to confirmed.
  let draftUnsettled = false;
  if (plan.settleInvites && cohortId && reopenIfDraft) {
    await step(async () => {
      draftUnsettled = true;
      const found = await reopenIfDraft();
      draftUnsettled = false;
      let tell = found === "reopened";
      if (found === "cancelled") {
        const first = deps.claimCancelledNotice ? await deps.claimCancelledNotice() : null;
        tell = first ?? speaks;
      }
      if (found && tell) await deps.emailClosedCohort?.({ reopened: found === "reopened" });
      if (found) {
        deps.warn(`[stripe webhook] session ${sessionId}: paid onto a cohort that was ${found === "reopened" ? "a draft (opened again)" : "cancelled (left cancelled)"}: cohort=${cohortId}`);
      }
    });
  }

  // 6. The cohort's confirmation, after the rows read paid so its email
  // reaches every player on this payment. Guarded: one caller confirms.
  if (plan.settleInvites && cohortId && !draftUnsettled) await step(() => deps.confirmCohort());

  // A step failed after the claim was already made (see `step`): everything
  // else is done, and the failure goes back to Stripe so it delivers again.
  if (deferred.length > 0) throw deferred[0].error;

  return { stage: speaks ? "settled" : "redelivery", spoke: speaks };
}
