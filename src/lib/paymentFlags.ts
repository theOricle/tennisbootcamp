// A payment that needs the coach's look (backlog #108): what counts as one,
// and the line the group's admin page shows for it.
//
// Before, a card payment for a seat that was already paid left no trace. The
// usual way there: a family opens the card checkout, then pays by e-transfer
// instead; the coach marks the e-transfer paid, which marks the family's
// sign-up rows paid; the checkout tab is still open and the card payment goes
// through. The webhook found every row already paid, moved nothing and wrote
// no note. Now it is recorded (public.payment_flags, migration 0015), shown
// on the group's admin page and emailed to the coach. Nothing is refunded by
// the site: the coach decides in Stripe.
//
// Pure and client-safe: no Supabase, Next or React import. The reads and
// writes are src/lib/paymentFlagsDb.ts.

import { normalizeParticipantName } from "@/lib/participantInput";
import { paidInviteHit } from "@/lib/stripeOutcome";

export type PaymentFlagKind =
  | "double_payment"
  | "credit_not_recorded"
  | typeof CREDIT_QUOTED_TWICE_KIND
  | typeof CREDIT_WITHDRAWN_KIND
  | typeof CANCELLED_NOTICE_KIND;

/**
 * One $20 that came off two paid agreements (backlog #132). Every receipt
 * reads the amount its own written agreement states. When two agreements
 * took the same $20 off (the same child's two sign-ups, or a brother's or
 * sister's) and both are paid, the family has had $20 off twice for one
 * assessment. The line tells the coach, who decides; "Mark checked" clears
 * it.
 */
export const CREDIT_QUOTED_TWICE_KIND = "credit_quoted_twice";

/**
 * A seat paid at its agreement's amount after the $20 that agreement took
 * off was withdrawn: its assessment was marked unpaid or refunded (fix round
 * 132b). The family was told the amount in writing, so the receipt states
 * it. No $20 is marked used. The line tells the coach, who decides.
 */
export const CREDIT_WITHDRAWN_KIND = "credit_withdrawn";

/**
 * Not a line for the coach: the record that the coach was emailed about a
 * card payment that landed on a cancelled cohort, one row per checkout
 * session (fix round 110b). It is written already closed, so it never shows
 * under "Needs a look": the email says everything there is to say, and it
 * has no step the page could offer.
 */
export const CANCELLED_NOTICE_KIND = "cancelled_cohort_notice";

/** A row of public.payment_flags, as the admin page reads it. */
export type PaymentFlag = {
  id: string;
  kind: PaymentFlagKind | string;
  ref: string;
  cohort_id: string | null;
  email: string | null;
  player_name: string | null;
  detail: string | null;
  stripe_session_id: string | null;
  created_at: string;
  resolved_at?: string | null;
};

/** How the seat was first paid, as far as the records say. */
export type FirstPayment = "etransfer" | "card";

/** One player a card payment paid for a second time. */
export type DoublePayment = {
  /** The player's name as the sign-up has it, or null when the row names nobody. */
  playerName: string | null;
  first: FirstPayment;
  /** The paid invitation the first payment is on, when there is one. */
  inviteId: string | null;
};

/** The slice of a paid invitation the check reads. */
export type PaidInviteRecord = {
  id: string;
  /** Its player: the account's player, else the name kept on the seat. */
  seatName: string | null;
  payment_method: string | null;
  payment_note: string | null;
};

/**
 * Which of a card payment's players were already paid for by something else.
 *
 * A player is paid twice when, for the same group and contact email, either
 *   - a paid invitation names them (or is one the payment itself was sent
 *     through) and this payment is not the one that settled it; or
 *   - a paid sign-up row in their name exists that is not one of this
 *     payment's own rows.
 *
 * It is read from the records, so it gives the same answer on every delivery
 * of the payment's event: the payment that settled an invitation is "own" by
 * the session its note names, and a payment's own rows are left out by id.
 * A row or an invitation in another player's name is never counted, so a
 * sibling's payment is never called a second payment for this player.
 *
 * Two different children with the same name under one email read as one
 * player here. The line the coach sees says "check", not "refund".
 */
export function doublePayments(input: {
  sessionId: string;
  /** The names on this payment's own sign-up rows, one per player. */
  playerNames: readonly (string | null)[];
  /** Paid invitations for the same group and contact email. */
  paidInvites: readonly PaidInviteRecord[];
  /** Invitations the settlement already found paid by something else, by id. */
  duplicateInviteIds?: readonly string[];
  /** Paid sign-up rows for the same group and email that are not this payment's own. */
  otherPaidRowNames: readonly (string | null)[];
}): DoublePayment[] {
  const other = input.paidInvites.filter((i) => paidInviteHit(i.payment_note, input.sessionId) !== "own");
  const byId = new Set(input.duplicateInviteIds ?? []);
  const rowNames = new Set(input.otherPaidRowNames.map((n) => normalizeParticipantName(n)));
  const out: DoublePayment[] = [];
  const seen = new Set<string>();
  const used = new Set<string>();
  const first = (invite: PaidInviteRecord): FirstPayment => (invite.payment_method === "etransfer" ? "etransfer" : "card");

  input.playerNames.forEach((raw, index) => {
    const name = (raw ?? "").trim() || null;
    const key = normalizeParticipantName(name);
    if (seen.has(key)) return;
    // The invitation that names this player; for the first player, also the
    // one the payment was sent through, whatever name it carries.
    const invite =
      other.find((i) => !used.has(i.id) && key !== "" && normalizeParticipantName(i.seatName) === key) ??
      (index === 0 ? other.find((i) => !used.has(i.id) && byId.has(i.id)) : undefined);
    if (invite) {
      used.add(invite.id);
      seen.add(key);
      out.push({ playerName: name, first: first(invite), inviteId: invite.id });
      return;
    }
    if (rowNames.has(key)) {
      seen.add(key);
      out.push({ playerName: name, first: "card", inviteId: null });
    }
  });
  return out;
}

/** The once-only name of a second payment: the Stripe session and the player. */
export function doublePaymentRef(sessionId: string, playerName: string | null): string {
  return `${sessionId}|${normalizeParticipantName(playerName)}`;
}

/** The fact kept with the flag: how the seat was paid the first time. */
export function doublePaymentDetail(first: FirstPayment): string {
  return first === "etransfer" ? "etransfer_then_card" : "card_then_card";
}

const whoOf = (flag: Pick<PaymentFlag, "player_name" | "email">) =>
  (flag.player_name ?? "").trim() || (flag.email ?? "").trim() || "A player";

// ─── A $20 whose "used" write failed when the coach marked a seat paid ────────

/** The button that records the $20 as used, on the invite's row and on the flag's line. */
export const RECORD_CREDIT_BUTTON = "Record the $20";

/** Under the invite, right after "Mark paid": the seat is marked, the $20 is not recorded. */
export const CREDIT_NOT_RECORDED_LINE = `The spot is marked paid, but the $20 assessment credit was not recorded as used. Choose ${RECORD_CREDIT_BUTTON} so it can't come off a second price.`;

/** Once the button's write landed. */
export const CREDIT_RECORDED_LINE = "The $20 assessment credit is recorded as used.";

/** When no unused $20 is left for the seat: nothing was written, and that is the truth. */
export const CREDIT_NOTHING_LEFT_LINE =
  "No unused $20 is left for this spot, so there was nothing to record. It was already used.";

/**
 * Where else a seat's $20 came off a price (fix round 110b): the other paid
 * seat whose own record names the same assessment booking. `cohort` is that
 * cohort's label and `player` that seat's player, each null when the records
 * do not hold it; `sameCohort` when it is another seat of this cohort.
 */
export type CreditOtherUse = { cohort: string | null; sameCohort?: boolean; player: string | null };

/**
 * When no unused $20 is left for the seat because another payment used it:
 * the family had one $20 off two prices, and the coach is told so, with the
 * other cohort and player when the records name them, and the step that is
 * theirs. Before, this case read "It was already used" and nothing said the
 * $20 had come off twice.
 */
export function creditUsedTwiceLine(use: CreditOtherUse): string {
  const player = (use.player ?? "").trim();
  const cohort = (use.cohort ?? "").trim();
  const where = use.sameCohort ? "in this cohort" : cohort ? `in ${cohort}` : "";
  const other = player
    ? ["this spot and the one for", player, where].filter(Boolean).join(" ")
    : where
      ? `this spot and ${use.sameCohort ? "another" : "one"} ${where}`
      : "";
  const lead = other
    ? `This family had the $20 off two prices: ${other}.`
    : "This family had the $20 off two prices.";
  return `${lead} The $20 is recorded as used on the other one, so nothing was recorded here. Settle the extra $20 with the family.`;
}

/**
 * When another open payment (a card checkout, or an e-transfer on its way)
 * has that $20 reserved (backlog #110): nothing can be recorded yet, and the
 * line stays. It read "It was already used" and the line left, while the $20
 * still read unused and could come off a price again if that payment was
 * never finished. Shortened in fix round 110b (it ran to 36 words): the
 * line and its button are still on the page, so it no longer says it stays.
 */
export const CREDIT_HELD_BY_PAYMENT_LINE = `An open payment is holding this $20, so nothing was recorded. Choose ${RECORD_CREDIT_BUTTON} again once that payment finishes or its hold runs out.`;

/** When the button's write failed too. */
export const CREDIT_STILL_NOT_RECORDED_LINE =
  "Still not recorded. Try again in a minute, or email info@tennisbootcamp.ca.";

/** The invite a credit flag belongs to (kept in its detail), or null. */
export function flagInviteId(flag: Pick<PaymentFlag, "kind" | "detail">): string | null {
  if (flag.kind !== "credit_not_recorded") return null;
  const match = /^invite:([\w-]{1,64})$/.exec(flag.detail ?? "");
  return match ? match[1] : null;
}

// ─── One $20 that came off two paid agreements (backlog #132) ────────────────

/**
 * The once-only name of the line: the $20, and the paid seat it came off
 * again for (the invitation's id). One line for each paid seat after the
 * first. Before, the name was the $20 and how many paid seats had it off
 * already: two seats marked in the same moment read the same count and
 * shared one line, and a seat marked after another's mark was taken back
 * read a count whose line was already there, and got none.
 */
export function creditQuotedTwiceRef(bookingId: string, inviteId: string): string {
  return `${bookingId}|${inviteId}`;
}

/** The $20 and the seat a line is named by, or null when it is not such a name. */
export function creditLineOf(ref: string | null | undefined): { bookingId: string; inviteId: string } | null {
  const [bookingId, inviteId, ...rest] = (ref ?? "").split("|");
  return bookingId && inviteId && rest.length === 0 ? { bookingId, inviteId } : null;
}

/**
 * The other paid seat that had the same $20 off: its cohort's label when it
 * is another cohort and the records name it, and its player when it is
 * another child.
 */
export type CreditTwiceOther = { cohort: string | null; sameCohort?: boolean; player: string | null };

/**
 * The fact kept with the flag: the other seat, or null when nothing names
 * it. `setAside` marks a line that was closed because its seat is no longer
 * a paid seat after the first (its mark was taken back, or the seat paid
 * before it was). Such a line opens again if the seat becomes one again; a
 * line the coach closed with "Mark checked" carries no such mark and stays
 * closed for as long as its seat stays where it is.
 */
export function creditQuotedTwiceDetail(other: CreditTwiceOther, setAside = false): string | null {
  const cohort = (other.cohort ?? "").trim().slice(0, 200);
  const player = (other.player ?? "").trim().slice(0, 200);
  if (!cohort && !player && !other.sameCohort && !setAside) return null;
  return JSON.stringify({
    ...(cohort ? { cohort } : {}),
    ...(other.sameCohort ? { sameCohort: true } : {}),
    ...(player ? { player } : {}),
    ...(setAside ? { setAside: true } : {}),
  });
}

/** Whether a line's detail says it was set aside (creditQuotedTwiceDetail). */
export function creditLineSetAside(detail: string | null | undefined): boolean {
  try {
    const kept = JSON.parse(detail ?? "") as Record<string, unknown> | null;
    return Boolean(kept && typeof kept === "object" && kept.setAside === true);
  } catch {
    return false;
  }
}

/** A line of this kind, as the plan below reads it. */
export type CreditTwiceLine = Pick<PaymentFlag, "id" | "ref" | "detail" | "resolved_at">;

/**
 * What the lines of one $20 should become, given the paid seats after the
 * first (honouredSeats, src/lib/agreementCredit.ts) and the lines on record,
 * open or closed. Worked out whole on every mark and every mark taken back,
 * so it does not depend on what any earlier mark saw:
 *
 *   write     a paid seat after the first with no line: it gets one;
 *   reopen    one whose line was set aside: the line opens again;
 *   refresh   one whose line is open: what it says of the seat paid first
 *             is brought up to date;
 *   setAside  a line whose seat is no longer one of them: it is closed, and
 *             marked so that it opens again if the seat becomes one again.
 *
 * A line the coach closed while its seat stayed a paid seat after the first
 * is left closed. Nothing is deleted.
 *
 * A line already set aside is left alone only while it is closed (fix round
 * 132d). One that carries the mark and reads open is closed again: before,
 * it was passed over on every count, and stayed open on a seat that was not
 * paid.
 */
export function planCreditTwiceLines(input: {
  bookingId: string;
  /** The invitation ids of the paid seats after the first. */
  extraSeats: readonly string[];
  lines: readonly CreditTwiceLine[];
}): {
  write: string[];
  reopen: { id: string; inviteId: string; detail: string | null }[];
  refresh: { id: string; inviteId: string; detail: string | null }[];
  setAside: { id: string; open: boolean; detail: string | null }[];
} {
  const extra = new Set(input.extraSeats);
  const bySeat = new Map<string, CreditTwiceLine>();
  for (const line of input.lines) {
    const name = creditLineOf(line.ref);
    if (name && name.bookingId === input.bookingId && !bySeat.has(name.inviteId)) bySeat.set(name.inviteId, line);
  }
  const plan: ReturnType<typeof planCreditTwiceLines> = { write: [], reopen: [], refresh: [], setAside: [] };
  for (const inviteId of extra) {
    const line = bySeat.get(inviteId);
    if (!line) plan.write.push(inviteId);
    else if (creditLineSetAside(line.detail)) plan.reopen.push({ id: line.id, inviteId, detail: line.detail ?? null });
    else if (!line.resolved_at) plan.refresh.push({ id: line.id, inviteId, detail: line.detail ?? null });
  }
  for (const [inviteId, line] of bySeat) {
    if (extra.has(inviteId) || (creditLineSetAside(line.detail) && line.resolved_at)) continue;
    plan.setAside.push({ id: line.id, open: !line.resolved_at, detail: line.detail ?? null });
  }
  return plan;
}

/** A line's detail with the set-aside mark added, the rest kept. */
export function creditLineDetailSetAside(detail: string | null | undefined): string {
  return creditQuotedTwiceDetail(creditTwiceOther(detail), true) as string;
}

function creditTwiceOther(detail: string | null | undefined): CreditTwiceOther {
  try {
    const kept = JSON.parse(detail ?? "") as Record<string, unknown> | null;
    const text = (value: unknown) => (typeof value === "string" ? value.trim() : "") || null;
    if (kept && typeof kept === "object") {
      return { cohort: text(kept.cohort), sameCohort: kept.sameCohort === true, player: text(kept.player) };
    }
  } catch {
    // Not a detail this kind wrote: the line says what it can without it.
  }
  return { cohort: null, player: null };
}

/**
 * The words for one $20 that came off two agreements: the child, the two
 * spots, and the coach's two choices. No amount is worked out here.
 */
function creditTwiceBody(who: string, other: CreditTwiceOther): string {
  const where = other.sameCohort ? "in this cohort" : other.cohort ? `in ${other.cohort}` : "in another cohort";
  const what = other.player
    ? `One $20 assessment credit came off two agreements: ${who}'s spot here and ${other.player}'s spot ${where}.`
    : `One $20 assessment credit came off two of ${who}'s agreements: this spot and the one ${where}.`;
  return `${what} The family paid the amount each agreement stated, so the $20 has come off twice. You can honour both, or ask the family for the second $20. Nothing has been charged or refunded.`;
}

// ─── A $20 withdrawn after an agreement took it off (fix round 132b) ─────────

/** The once-only name of the line: the $20 and the seat, as above. */
export function creditWithdrawnRef(bookingId: string, inviteId: string): string {
  return `${bookingId}|${inviteId}`;
}

/**
 * Why the site itself closed a withdrawn-$20 line, kept in the line's
 * detail (fix round 132c). A line the coach closed with "Mark checked"
 * carries neither.
 *
 *   setAside  its seat's mark was taken back: the seat is no paid seat;
 *   stands    the assessment is paid for again: the line's words are no
 *             longer true, and the seat now counts among that $20's paid
 *             seats.
 */
export type WithdrawnLineMark = "setAside" | "stands";

export function creditWithdrawnDetail(mark: WithdrawnLineMark): string {
  return JSON.stringify({ [mark]: true });
}

/** The mark a withdrawn-$20 line's detail carries, or null. */
export function creditWithdrawnMark(detail: string | null | undefined): WithdrawnLineMark | null {
  try {
    const kept = JSON.parse(detail ?? "") as Record<string, unknown> | null;
    if (kept && typeof kept === "object") {
      if (kept.setAside === true) return "setAside";
      if (kept.stands === true) return "stands";
    }
  } catch {
    // No mark.
  }
  return null;
}

/**
 * What the withdrawn-$20 lines of one $20 mean for its count of paid seats,
 * and what they should become (fix round 132c). A seat marked paid at its
 * agreement's amount while the $20 was withdrawn names no $20 on its row;
 * its line is the record that its amount took that $20 off.
 *
 *   counted  while the assessment stands again: the paid seats with such a
 *            line. Each did have this $20 off, so each counts among its
 *            paid seats (honouredSeats), and the next seat is not the first;
 *   close    their lines that are still open: the assessment is no longer
 *            unpaid or refunded, so the line's words are not true;
 *   reopen   once the assessment is marked unpaid or refunded again: the
 *            lines closed that way, which are true again. Their seats are
 *            no longer counted.
 *
 * A line set aside (its seat's mark was taken back) says nothing while it
 * is: a seat marked again on a $20 that stands names it on its own row. A
 * line the coach closed stays closed either way.
 */
export function planWithdrawnLines(input: {
  bookingId: string;
  /** The assessment is completed and paid for now. */
  stands: boolean;
  lines: readonly CreditTwiceLine[];
  /** The invitation ids, among the lines' seats, that read paid. */
  paidSeats: readonly string[];
}): { counted: string[]; close: { id: string; detail: string | null }[]; reopen: { id: string; detail: string | null }[] } {
  const paid = new Set(input.paidSeats);
  const plan: ReturnType<typeof planWithdrawnLines> = { counted: [], close: [], reopen: [] };
  const seen = new Set<string>();
  for (const line of input.lines) {
    const name = creditLineOf(line.ref);
    if (!name || name.bookingId !== input.bookingId || seen.has(name.inviteId)) continue;
    seen.add(name.inviteId);
    const mark = creditWithdrawnMark(line.detail);
    if (mark === "setAside" || !paid.has(name.inviteId)) continue;
    if (input.stands) {
      plan.counted.push(name.inviteId);
      if (!line.resolved_at) plan.close.push({ id: line.id, detail: line.detail ?? null });
    } else if (mark === "stands") {
      plan.reopen.push({ id: line.id, detail: line.detail ?? null });
    }
  }
  return plan;
}

/** The heading over the flags on the group's admin page. */
export const PAYMENT_FLAGS_HEADING = "Needs a look";

/**
 * The line the coach reads for one flag: who, what happened, and the step
 * that is theirs. Plain facts; the Stripe session sits on a line of its own.
 */
export function paymentFlagLine(flag: Pick<PaymentFlag, "kind" | "player_name" | "email" | "detail">): {
  title: string;
  body: string;
} {
  const who = whoOf(flag);
  if (flag.kind === "double_payment") {
    const how =
      flag.detail === "etransfer_then_card"
        ? "The e-transfer was marked paid, and then a card payment came in for the same spot."
        : "Two card payments came in for the same spot.";
    return {
      title: `${who} may be paid twice`,
      body: `${how} Check both, and refund one in Stripe if it was a mistake. Nothing has been refunded.`,
    };
  }
  if (flag.kind === "credit_not_recorded") {
    return {
      title: `${who}: the $20 assessment credit was not recorded as used`,
      body: `The spot is marked paid with the $20 off, but the credit still reads unused, so it could come off a second price. Choose ${RECORD_CREDIT_BUTTON}.`,
    };
  }
  if (flag.kind === CREDIT_QUOTED_TWICE_KIND) {
    return {
      title: `${who}: the $20 came off two agreements`,
      body: creditTwiceBody(who, creditTwiceOther(flag.detail)),
    };
  }
  if (flag.kind === CREDIT_WITHDRAWN_KIND) {
    return {
      title: `${who}: the $20 came from an assessment now unpaid or refunded`,
      body: `${who}'s agreement for this spot took $20 off, and the assessment that $20 came from is now marked unpaid or refunded. The family paid the amount the agreement stated. You can keep the agreement's amount, or ask the family for the $20. Nothing has been charged or refunded.`,
    };
  }
  return { title: `${who}: a payment needs a look`, body: flag.detail ?? "" };
}
