// What a Stripe event means for our records (backlog #84, audit follow-up,
// owner 2026-11-14). Pure: the webhook (src/app/api/webhooks/stripe/route.ts)
// does the writes, these rules decide them, and src/scripts/test-paid-only.ts
// pins every one without Stripe or a database.

/**
 * The money behind a completed Checkout session:
 *   paid    Stripe reports the payment paid, with live keys.
 *   test    Stripe reports it paid, with test keys (livemode false): the
 *           joining path can be tried with a test card while the site runs in
 *           test mode, and nothing it records counts as money. The family
 *           is still shown what a real payment shows (backlog #136).
 *   unpaid  anything else. Checkout is card only, so no payment arrives
 *           after the session completes; a $0 session ("no_payment_required")
 *           is no money either.
 */
export type PaymentOutcome = "paid" | "test" | "unpaid";

export function paymentOutcome(input: {
  livemode: boolean | null | undefined;
  paymentStatus: string | null | undefined;
}): PaymentOutcome {
  if (input.paymentStatus !== "paid") return "unpaid";
  // Only an explicit `true` is live: a missing flag is never taken for money.
  return input.livemode === true ? "paid" : "test";
}

/** What a completed enrollment session may touch, by outcome. */
export type SettlementPlan = {
  /** The status the session's enrollment rows (Sheet and Supabase) take; null leaves them. */
  rowStatus: "paid" | "test_paid" | null;
  /** Mark the $20 assessment credits the session used as applied. */
  applyCredits: boolean;
  /**
   * Flip the session's invites to paid and run the minimum-to-run check — the
   * only path to a cohort's confirmation and its "confirmed" email.
   */
  settleInvites: boolean;
  /** Send the account email (the set-up email, or "You're enrolled"). */
  notifyAccount: boolean;
};

/**
 * A live payment counts as it always has. A test payment records test rows
 * (the seat count only ever counts "paid"): no credit spent, no invite paid,
 * so no minimum met and no "confirmed" email. It does send the account email
 * a live payment sends (owner 2026-12-24, backlog #136; before, it sent
 * none), so a test card shows the whole flow a family will get: the set-up
 * email for a new address, "You're enrolled" for an account that exists.
 * An unpaid session touches nothing.
 */
export function settlementPlan(outcome: PaymentOutcome): SettlementPlan {
  switch (outcome) {
    case "paid":
      return { rowStatus: "paid", applyCredits: true, settleInvites: true, notifyAccount: true };
    case "test":
      return { rowStatus: "test_paid", applyCredits: false, settleInvites: false, notifyAccount: true };
    default:
      return { rowStatus: null, applyCredits: false, settleInvites: false, notifyAccount: false };
  }
}

/**
 * What an assessment booking's payment becomes: paid on live money; booked
 * but unpaid on a test payment (it never earns the $20 credit, which needs a
 * paid assessment), marked "test" in the assessments tab; null for a session
 * that completed unpaid — the hold is not confirmed.
 */
export function bookingPaid(outcome: PaymentOutcome): true | "test" | null {
  if (outcome === "paid") return true;
  if (outcome === "test") return "test";
  return null;
}

// ─── Refunds, disputes, redelivery (part 3) ───────────────────────────────────

/** How a reversed payment reads on our records and in admin. */
export type ReversalKind = "refunded" | "disputed";

/**
 * A charge.refunded event reverses a payment only when the refund is full —
 * Stripe's `refunded` flag, or the refunded amount reaching the charge. A
 * partial refund changes nothing: the seat (or the booking) stays paid.
 */
export function refundReversal(charge: {
  amount?: number | null;
  amount_refunded?: number | null;
  refunded?: boolean | null;
}): ReversalKind | null {
  if (charge.refunded === true) return "refunded";
  const amount = charge.amount ?? 0;
  const refunded = charge.amount_refunded ?? 0;
  return amount > 0 && refunded >= amount ? "refunded" : null;
}

/**
 * The enrollment statuses a completed payment moves a row out of. Never a
 * refunded or disputed row: a late or redelivered event cannot bring a
 * reversed seat back, and a row already paid is not paid twice.
 */
export const SETTLE_FROM = ["pending", "pending_etransfer"] as const;

/**
 * What a test-mode payment may settle (safety review): only a row still
 * pending, the state its own checkout left it in. A test payment never moves
 * a row that waits on a real e-transfer.
 */
export const SETTLE_FROM_TEST = ["pending"] as const;

/** The statuses a completed payment moves a row out of, by outcome. */
export function settleFrom(outcome: PaymentOutcome): readonly string[] {
  return outcome === "paid" ? SETTLE_FROM : SETTLE_FROM_TEST;
}

/**
 * The enrollment statuses a reversal moves one of this session's rows out
 * of: paid, a test payment, or still pending (a refund that outran its own
 * completed event — that event then finds nothing to settle). A row already
 * refunded or disputed is left as it is, so a redelivery changes nothing.
 */
export const REVERSE_FROM = ["pending", "paid", "test_paid"] as const;

/**
 * What a test-mode refund or dispute may reverse (safety review): a test
 * payment's own rows, never a paid one. No test event moves a row that real
 * money paid for.
 */
export const REVERSE_FROM_TEST = ["pending", "test_paid"] as const;

/** The statuses a reversal moves a row out of: live money, or a test event. */
export function reverseFrom(livemode: boolean | null | undefined): readonly string[] {
  // Only an explicit `true` is live, as in paymentOutcome.
  return livemode === true ? REVERSE_FROM : REVERSE_FROM_TEST;
}

/**
 * Whether this delivery of a completed payment is the one that makes the
 * claim — the only one that sends the account email and the coach's notes.
 * (Credits, invites and the confirmation are guarded steps every delivery
 * walks: src/lib/paymentSettlement.ts.) When the session carries Supabase
 * enrollment rows, their move
 * decides: it is one guarded update, so of two deliveries at the same moment
 * exactly one moves them (the Sheet's read-then-write flip cannot tell them
 * apart). With no Supabase rows, the Sheet's flip decides; with nothing to
 * check at all (local development), the delivery counts as the first.
 */
export function isFirstDelivery(input: {
  /** How many Supabase enrollment rows the session carries. */
  dbRows: number;
  /** How many of them this delivery moved. */
  dbMoved: number;
  /** How many Sheet rows the session carries. */
  sheetRows: number;
  /** How many of them this delivery moved; null when Sheets is not configured. */
  sheetMoved: number | null;
}): boolean {
  if (input.dbRows > 0) return input.dbMoved > 0;
  if (input.sheetMoved !== null && input.sheetRows > 0) return input.sheetMoved > 0;
  return true;
}

/** The row numbers whose status (as read) is in `from`; rows not read are left alone. */
export function rowsInStatus(
  statusByRow: ReadonlyMap<number, string>,
  from: readonly string[]
): number[] {
  const out: number[] = [];
  for (const [row, status] of statusByRow) {
    if (from.includes(status)) out.push(row);
  }
  return out.sort((a, b) => a - b);
}

// ─── Assessment bookings ──────────────────────────────────────────────────────

/**
 * The statuses a booking takes for its payment's states (migration 0012
 * widens the table's check to allow them): a test-mode payment, a full
 * refund, a dispute. None holds a slot, and the admin list names each.
 */
export const BOOKING_PAYMENT_STATUSES = ["test", "refunded", "disputed"] as const;
export type BookingPaymentStatus = (typeof BOOKING_PAYMENT_STATUSES)[number];

/** The statuses that hold a slot: the database's one-active-hold index. */
export const SLOT_HOLDING_STATUSES = ["pending", "booked"] as const;

/**
 * What a payment does to an assessment booking (part 2's rule, review fix
 * 2): live money books it, paid; a free ($0) assessment books it, unpaid;
 * a test-mode payment (Stripe test keys, or mock mode) makes it a test
 * booking, which holds no slot and sends nothing — no confirmation, no
 * account email — and earns no $20 credit.
 */
export function bookingPaymentPlan(paid: boolean | "test"): {
  status: "booked" | "test";
  paid: boolean;
  holdsSlot: boolean;
  sendEmails: boolean;
} {
  if (paid === "test") return { status: "test", paid: false, holdsSlot: false, sendEmails: false };
  return { status: "booked", paid: paid === true, holdsSlot: true, sendEmails: true };
}

/**
 * What a booking's status becomes while migration 0012 has not run: the
 * table's check still refuses the three payment states, and "cancelled" —
 * which also holds no slot — stands in. Null for any other status.
 */
export function bookingStatusFallback(status: string): "cancelled" | null {
  return (BOOKING_PAYMENT_STATUSES as readonly string[]).includes(status) ? "cancelled" : null;
}

/** A write the table's check constraint refused (Postgres 23514). */
export function isCheckViolation(error: { code?: string | null } | null | undefined): boolean {
  return error?.code === "23514";
}

/** What one write of a booking answers, as Supabase does. */
export type BookingWriteResult<R> = { data: R | null; error: { code?: string | null } | null };

/**
 * Writes a booking's new state. While migration 0012 has not run, the table
 * refuses the three payment states (a check violation), and "cancelled",
 * which also holds no slot, is written in their place. Without that second
 * write, a refund or a dispute before 0012 would leave the booking booked and
 * paid, and a test payment's hold would stay pending until it lapsed. Any
 * other error is returned as it is. The write is injected, so
 * src/scripts/test-refunds.ts runs this against a table that still refuses.
 */
export async function writeBookingState<R>(
  write: (patch: Record<string, unknown>) => PromiseLike<BookingWriteResult<R>>,
  patch: Record<string, unknown> & { status?: string }
): Promise<BookingWriteResult<R>> {
  const first = await write(patch);
  if (!isCheckViolation(first.error) || !patch.status) return first;
  const fallback = bookingStatusFallback(patch.status);
  return fallback ? write({ ...patch, status: fallback }) : first;
}

/**
 * What an assessment booking becomes once its payment is reversed: a hold or
 * a booking still ahead — or one that kept the money with no slot — reads
 * refunded or disputed, which frees any slot it held (only pending and booked
 * rows hold one); a completed assessment keeps its result and loses `paid`.
 * Every reversed booking loses `paid`, so no $20 credit stands on money that
 * went back. Null when there is nothing left to undo: already reversed (a
 * redelivery), or a test booking, which held no slot and no money.
 */
export function bookingReversalPatch(
  booking: { status: string; paid: boolean },
  kind: ReversalKind
): { status?: ReversalKind; paid: false } | null {
  if (booking.status === "pending" || booking.status === "booked") {
    return { status: kind, paid: false };
  }
  if (booking.status === "cancelled" && booking.paid) return { status: kind, paid: false };
  if (booking.status === "completed" && booking.paid) return { paid: false };
  return null;
}

/**
 * A paid assessment session landing on a booking that is no longer pending:
 *   restore  the hold was swept to expired before the money arrived: book it
 *            again if the slot is still free, else mark it cancelled with the
 *            money kept and log it plainly for the coach;
 *   nothing  already booked (a redelivery), completed, or cancelled (logged
 *            already, or the coach's own call);
 *   missing  no such booking: logged plainly, never dropped silently.
 */
export function latePaymentPlan(status: string | null): "restore" | "nothing" | "missing" {
  if (status === null) return "missing";
  return status === "expired" ? "restore" : "nothing";
}

/**
 * A booking that kept its payment and holds no time (backlog #108): the
 * payment landed after the hold had run out and the time was taken. The
 * admin list says so on the booking, with the coach's step. A refund or a
 * dispute takes `paid` away, and a test booking never had it.
 */
export function paidWithoutSlot(booking: { status: string; paid: boolean }): boolean {
  return booking.status === "cancelled" && booking.paid === true;
}

/** The one line the admin's booking card shows for such a booking. */
export const SLOT_TAKEN_ADMIN_LINE =
  "Paid, but the time was taken before the payment landed. Move this booking to another time or refund the payment in Stripe. The family has been told to expect one or the other.";

/**
 * A reversal's database write that failed must not pass for done (safety
 * review): logged only, the row stayed paid and Stripe was told all was well.
 * Throwing answers the webhook's delivery with a 500, so Stripe sends it
 * again, as the settle path already does; every move is guarded, so the retry
 * finishes the job without doing any of it twice. The message carries the
 * error's code, never its text (Supabase echoes values).
 */
export function throwOnFailedWrite(
  error: { code?: string | null } | null | undefined,
  what: string
): void {
  if (!error) return;
  throw new Error(`${what} failed: ${error.code ?? "unknown"}`);
}

// ─── Which payment an invite belongs to ───────────────────────────────────────
// An invite has no column for the Stripe session that paid for it, so the
// payment note, the admin's own place for such lines, carries it: the fact
// first, the Stripe session beside it, then whatever the note already said.
// A card payment marks the invite it settles; a second card payment through
// an invite that is already paid is marked as that, for the coach; and a
// refund or dispute gives back only an invite its own payment settled
// (safety review).

const STRIPE_SESSION = "cs_[A-Za-z0-9_]+";
const SETTLED_MARK = new RegExp(`Paid by card \\(Stripe (${STRIPE_SESSION})\\)`);
const NOTE_SEPARATOR = " · ";

// The lines this module writes into a note, each built in one place: the
// writers below put them there, and noteWithoutMarks takes exactly these out.
const settledLine = (sessionId: string) => `Paid by card (Stripe ${sessionId})`;
const duplicateMark = (sessionId: string) => `Second card payment on this invite (Stripe ${sessionId})`;
const duplicateLine = (sessionId: string) => `${duplicateMark(sessionId)}: refund it in Stripe if it was a mistake`;
const duplicateReversedLine = (kind: ReversalKind, sessionId: string) =>
  `Second card payment ${kind} in Stripe (${sessionId})`;
const reversalLine = (kind: ReversalKind) =>
  kind === "refunded" ? "Card payment refunded in Stripe" : "Card payment disputed in Stripe";

/** A payment note is kept to about this many characters. */
const NOTE_CAP = 500;

/**
 * Join a note's entries, newest first, inside the cap, without ever cutting
 * into one (backlog #108). Before, the note was sliced at 500 characters, so
 * after about six payment lines the slice landed inside the last entry: the
 * player's name the family typed, or the coach's words, read "Maya Ch".
 *
 * When the entries do not fit, whole payment lines go, oldest first. Never
 * the newest line, never anything a person wrote (a name, the coach's note),
 * and never the line that says which payment settled the invite: a refund
 * reads it to know whose invite to give back. Only when what is left is
 * still over the cap, which takes several hundred characters of typed text
 * (a player's name is nowhere near it), is the end shortened, and then it
 * ends in an ellipsis so it reads as shortened.
 */
function fitNote(entries: readonly string[]): string {
  const kept = entries.map((part) => part.trim()).filter(Boolean);
  const length = () => kept.join(NOTE_SEPARATOR).length;
  while (length() > NOTE_CAP) {
    const settledAt = kept.findIndex((part) => SETTLED_MARK.test(part));
    let drop = -1;
    for (let i = kept.length - 1; i >= 1; i--) {
      if (i !== settledAt && isMarkLine(kept[i])) {
        drop = i;
        break;
      }
    }
    if (drop === -1) break;
    kept.splice(drop, 1);
  }
  const note = kept.join(NOTE_SEPARATOR);
  return note.length > NOTE_CAP ? `${note.slice(0, NOTE_CAP - 1).trimEnd()}…` : note;
}

function noteWith(line: string, existing: string | null | undefined): string {
  return fitNote([line, ...(existing ?? "").split(NOTE_SEPARATOR)]);
}

/** The note a card payment writes with the flip that settles an invite. */
export function cardPaidNote(sessionId: string, existing: string | null | undefined): string {
  return noteWith(settledLine(sessionId), existing);
}

/** The Stripe session that last settled this invite by card, or null when its note names none. */
export function noteSettledBy(note: string | null | undefined): string | null {
  // The newest mark is the leftmost: every mark is written in front.
  return SETTLED_MARK.exec(note ?? "")?.[1] ?? null;
}

/** The note that tells the coach a second card payment came through a paid invite. */
export function duplicatePaymentNote(sessionId: string, existing: string | null | undefined): string {
  return noteWith(duplicateLine(sessionId), existing);
}

/** Whether the note already names this session as a second payment. */
export function noteNamesDuplicate(note: string | null | undefined, sessionId: string): boolean {
  return Boolean(sessionId) && (note ?? "").includes(duplicateMark(sessionId));
}

/**
 * What a card payment is to an invite that is already paid:
 *   own        the payment that settled it, delivered again;
 *   flagged    a second payment the note already names;
 *   duplicate  a second payment nobody has been told about yet. That covers
 *              an invite paid by e-transfer, or settled before the notes
 *              carried a session: either way the money came twice.
 */
export function paidInviteHit(
  note: string | null | undefined,
  sessionId: string
): "own" | "flagged" | "duplicate" {
  if (noteSettledBy(note) === sessionId) return "own";
  return noteNamesDuplicate(note, sessionId) ? "flagged" : "duplicate";
}

/**
 * Whether a refund or dispute of this session gives the invite back. Only
 * live money: a test payment settles no invite. Never a second payment: the
 * first one stands. When the note names the session that settled the invite,
 * only that session; an invite settled before the notes carried one is given
 * back as before.
 */
export function reversalReleasesInvite(
  note: string | null | undefined,
  sessionId: string,
  livemode: boolean
): boolean {
  if (!livemode) return false;
  if (noteNamesDuplicate(note, sessionId)) return false;
  const settledBy = noteSettledBy(note);
  return settledBy === null || settledBy === sessionId;
}

/** The note once a second payment went back: the coach reads that it is dealt with. */
export function duplicateReversedNote(
  kind: ReversalKind,
  sessionId: string,
  existing: string | null | undefined
): string {
  const line = duplicateReversedLine(kind, sessionId);
  const note = existing ?? "";
  const start = note.indexOf(duplicateMark(sessionId));
  if (start === -1) return noteWith(line, note);
  // Replace that payment's own line, up to the next one.
  const next = note.indexOf(NOTE_SEPARATOR, start);
  return fitNote(`${note.slice(0, start)}${line}${next === -1 ? "" : note.slice(next)}`.split(NOTE_SEPARATOR));
}

/**
 * The line a released card invite carries in admin (its payment note): the
 * fact first, then whatever note it already had (the player's name, the
 * coach's words), so nothing is lost. Capped like every payment note.
 */
export function reversalNote(kind: ReversalKind, existing: string | null | undefined): string {
  return noteWith(reversalLine(kind), existing);
}

/** A stand-in for the Stripe session while a line is turned into its pattern. */
const SESSION_SLOT = "@@session@@";
const REVERSAL_KINDS: readonly ReversalKind[] = ["refunded", "disputed"];

/** Every line the writers above put into a note, each as a whole-line pattern. */
const MARK_LINES: readonly RegExp[] = [
  settledLine(SESSION_SLOT),
  duplicateLine(SESSION_SLOT),
  ...REVERSAL_KINDS.flatMap((kind) => [duplicateReversedLine(kind, SESSION_SLOT), reversalLine(kind)]),
].map((line) => {
  const literal = line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${literal.replace(SESSION_SLOT, STRIPE_SESSION)}$`);
});

/** Whether one entry of a note is a line the writers above put there. */
function isMarkLine(part: string): boolean {
  return MARK_LINES.some((mark) => mark.test(part.trim()));
}

/**
 * A payment note with the lines above taken out: what the family or the
 * coach wrote there (the player's name from an e-transfer intent, the coach's
 * words), or null when the note holds nothing else. A reader that takes the
 * note for a name reads it through here (fix round 2): a note that is only a
 * payment mark names nobody, so "Paid by card (Stripe cs_…)" is never shown
 * as a player or put in an e-transfer memo. Only whole lines this module
 * writes are removed; anything else is kept as it is.
 */
export function noteWithoutMarks(note: string | null | undefined): string | null {
  const kept = (note ?? "")
    .split(NOTE_SEPARATOR)
    .map((part) => part.trim())
    .filter((part) => part && !isMarkLine(part));
  return kept.length > 0 ? kept.join(NOTE_SEPARATOR) : null;
}
