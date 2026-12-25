// Backlog #38: the enroll page's gate, re-checked server-side at payment.
//
// /enroll/[cohortId] decides who may enroll: the cohort must be renderable
// (src/lib/cohortVisibility.ts), and a private cohort admits a valid invite
// token for that cohort or, when the cohort is tier-gated, a signed-in holder
// whose players' coach-assigned levels sit inside [level_min, level_max]
// (audit M27: the level of each player being enrolled, read through
// src/lib/players.ts, never only the holder's own profile). Before this
// module /api/checkout and /api/enroll/etransfer trusted whatever the browser
// posted — cohortId, inviteToken, contactEmail — so the gate could be walked
// around with one fetch. Both routes now run the same decision as the page,
// through `resolveEnrollGate`, before a Stripe session or e-transfer row
// exists.
//
// `decideEnrollGate` and `inviteSettlement` are pure (pinned by
// src/scripts/test-checkout-gate.ts); `resolveEnrollGate` does the I/O.

import type { Cohort } from "@/types/cohort";
import type { ProgramGroup } from "@/types/program";
import { programGroups } from "@/content/programs";
import { isCohortRenderable } from "@/lib/cohortVisibility";
import { blockHasPrice, groupForBlock } from "@/lib/groupBlocks";
import { cohortAdmitsLevel } from "@/lib/tiers";
import { DECLINED_INVITE_ERROR } from "@/lib/checkoutInvite";
import { emailBelongsToAccount } from "@/lib/enrollmentLink";
import { normalizeEmail } from "@/lib/supabase/adminUsers";
import { sameChildName } from "@/lib/childName";

/** What getInviteByToken reported, as far as the gate cares. */
export type GateInviteLookup =
  | {
      state: "valid";
      invite: {
        id: string;
        email?: string;
        cohort_id?: string;
        /** The player the invitation names (migration 0007), when it names one. */
        participant_id?: string | null;
        /** The typed player the seat names (migration 0014), when it names one. */
        player_name?: string | null;
        /** The account the invitation was made for, when it has one. */
        user_id?: string | null;
        /** The row's status: getInviteByToken answers "valid" for a paid one too. */
        status?: string;
      };
    }
  | { state: "expired" | "invalid" };

export type EnrollGateDecision =
  | { allowed: true; via: "public" | "invite" | "level" }
  | { allowed: false; status: 404 }
  | { allowed: false; status: 403; expired: boolean };

/** The invite row a valid token lookup found. */
export type ClaimedInvite = Extract<GateInviteLookup, { state: "valid" }>["invite"];

/**
 * The invitation the request actually carries: the token was sent, looked
 * up and found live in this cohort. The decision's `via` is not that: a
 * public cohort answers "public" even when a valid token came with the
 * request (resolveEnrollGate looks tokens up on public cohorts too, so a
 * payment links to its invite row), and public cohorts are the ones that
 * render on program pages and receive the quiz's invitations. The page
 * reads this to know who the invitation names and which invite is being
 * claimed, whatever the cohort's visibility.
 */
export function claimedInvite(lookup: GateInviteLookup | null | undefined): ClaimedInvite | null {
  return lookup?.state === "valid" ? lookup.invite : null;
}

/**
 * Whether the by-approval gate (High Performance, joining flow 2026-10-12)
 * stands between this visitor and the wizard: a public cohort in a
 * by-approval group, reached with no live invitation. A player holding the
 * invitation link walks through; a private cohort's own gate has already
 * decided (an invite or a level admitted them).
 */
export function approvalGateApplies(input: {
  group: Pick<ProgramGroup, "joining"> | null | undefined;
  decision: EnrollGateDecision;
  claimed: { id: string } | null | undefined;
}): boolean {
  return (
    input.group?.joining === "approval" &&
    input.decision.allowed &&
    input.decision.via === "public" &&
    !input.claimed
  );
}

/**
 * The approval step's last line, "Invited already? …" (safety review, #85):
 * signed out, "Sign in" back to this page; signed in, straight to the
 * dashboard, where the invitation is. It used to send a signed-in invitee
 * to the login form, which sent them back here.
 */
export function invitedAlreadyLink(
  signedIn: boolean,
  signInHref: string
): { href: string; label: string; rest: string } {
  return signedIn
    ? { href: "/dashboard", label: "Open your dashboard", rest: " and your invitation is there." }
    : { href: signInHref, label: "Sign in", rest: " and your invitation is on your dashboard." };
}

/**
 * The gate rule itself, shared by the page and both payment routes.
 *
 * `payable` is the payment routes' one extension: an invite whose hold lapsed
 * between page load and paying (`lookup.state === "expired"`, which
 * getInviteByToken only reports for a row in this cohort) is still admitted,
 * because PAYABLE_STATUSES includes `expired` and the payment settles onto
 * that row (backlog #30/#34). The page keeps refusing an expired token.
 */
export function decideEnrollGate(input: {
  cohort: Cohort | null | undefined;
  /** Whether the request carried a token at all (drives the gate's copy). */
  tokenSent: boolean;
  /** getInviteByToken(cohort.id, token), or null when no token was sent. */
  lookup: GateInviteLookup | null;
  /** The signed-in player's coach-assigned level, if any (one player). */
  playerLevel?: number | string | null;
  /**
   * The coach-assigned level of every player this request enrolls (audit
   * M27), null for a player with none or one the account doesn't own. The
   * level path admits only when every one is inside the band; it wins over
   * `playerLevel` when given.
   */
  playerLevels?: readonly (number | string | null | undefined)[];
  payable?: boolean;
  today?: string;
}): EnrollGateDecision {
  const { cohort, tokenSent, lookup, playerLevel, playerLevels } = input;
  // Until its first class has started, in Toronto time (`today` is a moment,
  // or a bare date read by the day; left out, it is now).
  if (!cohort || !isCohortRenderable(cohort, input.today)) {
    return { allowed: false, status: 404 };
  }
  if (cohort.visibility !== "private") return { allowed: true, via: "public" };

  if (lookup?.state === "valid") {
    // getInviteByToken already pins the cohort; this guards a caller that
    // looked the token up elsewhere.
    const sameCohort = !lookup.invite.cohort_id || lookup.invite.cohort_id === cohort.id;
    if (sameCohort) return { allowed: true, via: "invite" };
  }
  if (input.payable && lookup?.state === "expired") {
    return { allowed: true, via: "invite" };
  }
  const levels = playerLevels ?? (playerLevel !== undefined ? [playerLevel] : []);
  if (
    levels.length > 0 &&
    levels.every((level) => cohortAdmitsLevel(level, cohort.levelMin, cohort.levelMax))
  ) {
    return { allowed: true, via: "level" };
  }
  return { allowed: false, status: 403, expired: tokenSent };
}

/**
 * How a payment finds the invite it settles onto (webhook and mock checkout).
 *
 *   1. The invite row id from session metadata (backlog #30), for the player
 *      the invitation is for: the first, or the one the session names
 *      (backlog #122).
 *   2. A named participant: that player's own invite in the cohort, never the
 *      email.
 *   3. The email fallback, only for a session that names neither an invite nor
 *      a participant (pre-household sessions), and never on a cohort that
 *      requires an invite — the email in metadata is the one the payer typed.
 *
 * A session never carries the invite's token (backlog #30), and the old read
 * of one from metadata is gone (backlog #39): no session that old can still
 * be delivered.
 *
 * Returns the lookup fields for markInvitePaidAndMaybeConfirm, or null when
 * there is nothing safe to settle by.
 */
export function inviteSettlement(params: {
  inviteId?: string;
  participantId?: string;
  contactEmail?: string;
  /** cohort.visibility === "private" (or the cohort could not be read). */
  requiresInvite: boolean;
  /**
   * This is the player the invite row is for: the first, unless the session
   * names another (backlog #122). The row is that player's only.
   */
  isFirstPlayer: boolean;
  /**
   * An earlier player in this same session settled onto an invite row in
   * this cohort by its id. The payer has then proved they hold an invite
   * here, so a later signed-out player with no participant may still settle
   * by the email fallback on a private cohort (a parent paying for two
   * children off one invite link).
   */
  priorInviteProof?: boolean;
}): { inviteId?: string; participantId?: string; email?: string } | null {
  const { inviteId, participantId, contactEmail, requiresInvite } = params;
  const email = (contactEmail ?? "").trim() || undefined;
  if (params.isFirstPlayer && inviteId) return { inviteId };
  if (participantId) return { participantId };
  if ((!requiresInvite || params.priorInviteProof) && email) return { email };
  return null;
}

/**
 * Whether a payment on this cohort may settle by email at all. A cohort that
 * could not be read fails closed: no email fallback.
 */
export function cohortRequiresInvite(cohort: Cohort | null | undefined): boolean {
  if (!cohort) return true;
  return cohort.visibility === "private";
}

/** Did a settlement by invite id land on a row in this cohort? */
export function settledByInvite(
  by: { inviteId?: string } | null,
  matched: boolean
): boolean {
  return Boolean(by && by.inviteId && matched);
}

// ─── Participant ownership ────────────────────────────────────────────────────

/**
 * Only the signed-in account's own people may be named on a payment (the
 * household rule, src/lib/household.ts: `participant.account_id` must equal
 * the session's account). `owned` is that account's participant ids; null
 * means nobody is signed in, and then every id is dropped — a signed-out
 * caller cannot name a participant, so it cannot spend another household's
 * $20 credit or settle onto their invite.
 */
export function scrubParticipantIds<T extends { participantId?: string | null }>(
  players: T[],
  owned: ReadonlySet<string> | null
): T[] {
  return players.map((p) => {
    const id = (p.participantId ?? "").trim();
    const keep = Boolean(id) && owned !== null && owned.has(id);
    return keep ? { ...p, participantId: id } : { ...p, participantId: null };
  });
}

// ─── Enrollment Sheet checks (seats and row ownership) ────────────────────────

/** Sent back with a 409 when the cohort has no seat left for this payment. */
export const COHORT_FULL_ERROR =
  "This cohort is full. Email info@tennisbootcamp.ca and we'll find you the next one.";

/** Sent back with a 400 when a row number does not belong to this cohort. */
export const ROW_MISMATCH_ERROR =
  "That enrollment doesn't match this cohort — reload the page and try again, or email info@tennisbootcamp.ca.";

/** Sent back with a 503 when the Sheet could not be read to verify the rows. */
export const RECORDS_UNAVAILABLE_ERROR =
  "Couldn't reach the enrollment records — please try again in a minute or email info@tennisbootcamp.ca.";

/** Sent back with a 400 when a signed-in caller's contact email is not the account's own. */
export const CONTACT_EMAIL_MISMATCH_ERROR =
  "That email isn't the one on your account. Reload the page and try again, or email info@tennisbootcamp.ca.";

/**
 * The refusal for a signed-in request whose contact email is not the
 * session's own address (audit H5 review). The wizard sends the account's
 * address whenever the player is signed in, so a different one is a crafted
 * body — and the rows it saved would be owned by the session while the
 * link step attached that other address's history to it. A signed-out
 * request, or one that names no contact email (so saves nothing), passes.
 */
export function contactEmailRefusal(
  signedIn: { email: string } | null,
  contactEmail: string | null | undefined
): { error: string; status: 400 } | null {
  if (!signedIn || !contactEmail) return null;
  return emailBelongsToAccount(signedIn.email, contactEmail)
    ? null
    : { error: CONTACT_EMAIL_MISMATCH_ERROR, status: 400 };
}

export type EnrollmentSheetSnapshot = { header: string[]; rows: string[][] };

/**
 * Which enrollment rows a status flip touches (1-based sheet row numbers):
 * this cohort, this contact email, status in `from`. With a `participantId`
 * the pass is first scoped to rows whose `participant_id` column matches,
 * so marking one sibling paid moves only their rows. If that scoped pass
 * matches nothing — the column is missing, blank (a signed-out household
 * writes ""), or holds a different id (the invite resolved to the holder's
 * self participant while the row names a child) — it falls back to every
 * row for the email, the pre-#38 behaviour, so a paid invite never leaves a
 * row stuck on pending.
 */
export function enrollmentRowsToFlip(
  snapshot: EnrollmentSheetSnapshot,
  params: {
    cohortId: string;
    email: string;
    from: string[];
    participantId?: string | null;
    /**
     * The one player whose rows may move (backlog #87): when no row carries
     * the participant id, only rows in this name move, and never the whole
     * household's. Left out, the pass falls back to every row, as before.
     */
    playerName?: string | null;
    /**
     * At most this many of the rows in that name, the earliest first
     * (backlog #108): two children with one name are marked one at a time.
     */
    limit?: number;
    /**
     * A flip that never falls back (backlog #108), for a paid mark whose
     * sign-up row was not found by name:
     *   participant  only rows that carry the participant id, else none;
     *   single       the email's one row in `from`, and only when there is
     *                exactly one; else none.
     */
    only?: "participant" | "single";
    /**
     * `playerName` is an account's player's name on file (backlog #129):
     * when no row is in that exact name, the rows in the same child's name
     * typed another way move (sameChildName), as the database's rows do
     * (inviteRowPlan). Never a row in one of the `except` names: that is
     * another invite's player.
     */
    sameChild?: { except: readonly string[] };
  }
): number[] {
  const cohortCol = snapshot.header.indexOf("cohort_id");
  const emailCol = snapshot.header.indexOf("contact_email");
  const statusCol = snapshot.header.indexOf("status");
  if (cohortCol === -1 || emailCol === -1 || statusCol === -1) return [];
  const participantCol = snapshot.header.indexOf("participant_id");
  const target = params.email.trim().toLowerCase();
  const fromSet = new Set(params.from);

  const pass = (scopeTo: string | null): number[] => {
    const hit: number[] = [];
    snapshot.rows.forEach((row, i) => {
      if (
        row[cohortCol] === params.cohortId &&
        String(row[emailCol] ?? "").trim().toLowerCase() === target &&
        fromSet.has(String(row[statusCol] ?? "")) &&
        (scopeTo === null || String(row[participantCol] ?? "").trim() === scopeTo)
      ) {
        hit.push(i + 2); // header is row 1
      }
    });
    return hit;
  };

  const scopeTo =
    params.participantId && participantCol !== -1 ? params.participantId.trim() : null;
  if (params.only === "participant") return scopeTo ? pass(scopeTo) : [];
  if (params.only === "single") {
    const all = pass(null);
    return all.length === 1 ? all : [];
  }
  if (scopeTo) {
    const scoped = pass(scopeTo);
    if (scoped.length > 0) return scoped;
  }
  const wanted = seatName(params.playerName);
  if (wanted) {
    const nameCol = snapshot.header.indexOf("participant_name");
    if (nameCol === -1) return [];
    const nameAt = (n: number) => snapshot.rows[n - 2]?.[nameCol];
    let named = pass(null).filter((n) => seatName(nameAt(n)) === wanted);
    if (named.length === 0 && params.sameChild) {
      const theirs = new Set(params.sameChild.except.map((name) => seatName(name)).filter(Boolean));
      named = pass(null).filter((n) => !theirs.has(seatName(nameAt(n))) && sameChildName(params.playerName, nameAt(n)));
    }
    return typeof params.limit === "number" ? named.slice(0, Math.max(0, Math.floor(params.limit))) : named;
  }
  return pass(null);
}

/** The page's seat rule, for a payment covering `playerCount` seats. */
export function seatsRefuse(seatsRemaining: number | null, playerCount: number): boolean {
  if (seatsRemaining === null) return false;
  return seatsRemaining <= 0 || seatsRemaining < Math.max(1, playerCount);
}

/**
 * Which of the client-supplied enrollment row numbers are NOT rows of this
 * cohort on the enrollments tab. The Sheet is the record a paid status is
 * written onto, so a row number is only trusted once the Sheet says it sits
 * under this cohort_id. Header row is 1; data rows are 2-based.
 */
export function foreignRows(
  snapshot: EnrollmentSheetSnapshot,
  cohortId: string,
  rowNumbers: number[]
): number[] {
  const cohortCol = snapshot.header.indexOf("cohort_id");
  if (cohortCol === -1) return rowNumbers.slice();
  return rowNumbers.filter((n) => {
    if (!Number.isInteger(n) || n < 2) return true;
    const row = snapshot.rows[n - 2];
    return !row || String(row[cohortCol] ?? "") !== cohortId;
  });
}

/** The status /api/enroll writes, and the only one a card checkout may pay for. */
export const CHECKOUT_ROW_STATUS = "pending";

/**
 * Which of the row numbers a checkout names are NOT the payer's own to pay
 * for (backlog #84, safety review). A row number arrives from the browser, so
 * sitting under the right cohort is not enough: a stranger could name another
 * family's row and have a payment event move it. A row passes only when the
 * Sheet says all three: it sits under this cohort, its contact email is the
 * one this checkout carries (trimmed, case aside), and it is still pending,
 * the state /api/enroll left it in. A row already waiting on an e-transfer,
 * paid, refunded or disputed is nobody's to pay for by card. No email on the
 * checkout means no row can be its own.
 */
export function rowsNotPayable(
  snapshot: EnrollmentSheetSnapshot,
  params: { cohortId: string; email: string | null | undefined; rowNumbers: readonly number[] }
): number[] {
  const cohortCol = snapshot.header.indexOf("cohort_id");
  const emailCol = snapshot.header.indexOf("contact_email");
  const statusCol = snapshot.header.indexOf("status");
  const payer = normalizeEmail(params.email ?? "");
  if (cohortCol === -1 || emailCol === -1 || statusCol === -1 || !payer) {
    return params.rowNumbers.slice();
  }
  return params.rowNumbers.filter((n) => {
    if (!Number.isInteger(n) || n < 2) return true;
    const row = snapshot.rows[n - 2];
    return (
      !row ||
      String(row[cohortCol] ?? "") !== params.cohortId ||
      normalizeEmail(String(row[emailCol] ?? "")) !== payer ||
      String(row[statusCol] ?? "").trim() !== CHECKOUT_ROW_STATUS
    );
  });
}

/** What a payment event may do to the Sheet rows its session remembers. */
export type PaymentRowPlan = {
  /** The rows to move: this payment's own, in a status the move expects. */
  rows: number[];
  /** The remembered rows that are this payment's own, whatever their status. */
  own: number[];
  /** Remembered rows that are not this payment's and could not be found again. */
  unresolved: number[];
  /**
   * Asked to guard (`reversedUnless`), and one of the payment's own rows
   * reads something other than a status the move expects or the one it
   * settles to: a refund or a dispute got there first. Nothing is moved.
   */
  reversed?: boolean;
};

/**
 * The rows a payment event moves (backlog #84, safety review): a settled
 * payment, a refund or a dispute. The session remembers row numbers, and a
 * number alone proves nothing: it came from the browser, and weeks later
 * another family's row may sit there. A remembered row is moved only when it
 * still carries the payment's own cohort and contact email and its status is
 * one the move expects (`from`).
 *
 * `relocate` is for a reversal, which can arrive long after the payment: when
 * a remembered position no longer holds this payment's row, the row is looked
 * for by the payment's cohort and email among rows already settled (never a
 * row still pending, which an unfinished sign-up leaves behind). It is taken
 * only when exactly as many are found as went missing; otherwise nothing is
 * guessed and the position is reported for the coach.
 */
export function paymentRowsToMove(
  snapshot: EnrollmentSheetSnapshot,
  params: {
    rowNumbers: readonly number[];
    cohortId: string;
    email: string | null | undefined;
    from: readonly string[];
    relocate?: boolean;
    /**
     * The status this move settles to (backlog #108). Given, the move is
     * guarded as a payment with database rows is: when any of its own rows
     * reads neither a status in `from` nor this one, the payment was
     * reversed first, and nothing is moved.
     */
    reversedUnless?: string;
  }
): PaymentRowPlan {
  const remembered = [...new Set(params.rowNumbers.filter((n) => Number.isInteger(n) && n >= 2))];
  const cohortCol = snapshot.header.indexOf("cohort_id");
  const emailCol = snapshot.header.indexOf("contact_email");
  const statusCol = snapshot.header.indexOf("status");
  const payer = normalizeEmail(params.email ?? "");
  if (cohortCol === -1 || emailCol === -1 || statusCol === -1 || !payer || !params.cohortId) {
    return { rows: [], own: [], unresolved: remembered };
  }
  const isOwn = (row: string[] | undefined) =>
    Boolean(row) &&
    String(row?.[cohortCol] ?? "") === params.cohortId &&
    normalizeEmail(String(row?.[emailCol] ?? "")) === payer;
  const statusOf = (row: string[] | undefined) => String(row?.[statusCol] ?? "").trim();

  const rows: number[] = [];
  const own: number[] = [];
  const strays: number[] = [];
  for (const n of remembered) {
    const row = snapshot.rows[n - 2];
    if (!isOwn(row)) {
      strays.push(n);
      continue;
    }
    own.push(n);
    if (params.from.includes(statusOf(row))) rows.push(n);
  }
  if (
    params.reversedUnless !== undefined &&
    own.some((n) => {
      const status = statusOf(snapshot.rows[n - 2]);
      return status !== params.reversedUnless && !params.from.includes(status);
    })
  ) {
    const asc = (a: number, b: number) => a - b;
    return { rows: [], own: own.sort(asc), unresolved: strays.sort(asc), reversed: true };
  }

  let unresolved = strays;
  if (strays.length > 0 && params.relocate) {
    const found: number[] = [];
    snapshot.rows.forEach((row, i) => {
      const n = i + 2;
      const status = statusOf(row);
      if (isOwn(row) && !own.includes(n) && status !== CHECKOUT_ROW_STATUS && params.from.includes(status)) {
        found.push(n);
      }
    });
    if (found.length === strays.length) {
      rows.push(...found);
      own.push(...found);
      unresolved = [];
    }
  }
  const asc = (a: number, b: number) => a - b;
  return { rows: rows.sort(asc), own: own.sort(asc), unresolved: unresolved.sort(asc) };
}

export type ResolvedEnrollGate = {
  decision: EnrollGateDecision;
  /**
   * Admitted by level: the account's players whose level is inside the band,
   * the only people the enroll wizard offers (audit M27). Empty otherwise.
   */
  eligibleParticipantIds: string[];
  /** The token's lookup in this cohort, for the invite id and email. */
  lookup: GateInviteLookup | null;
  /** The invited account holder's email when admitted by a valid token. */
  inviteEmail: string | null;
  /** The token names a declined invite in this cohort (refused with #75's copy). */
  declined: boolean;
};

/** Sent back with a 403 when a private cohort has no admitting invite. */
export const INVITE_ONLY_ERROR =
  "This cohort is invite-only — email info@tennisbootcamp.ca for an invite.";

/**
 * Sent back with a 403 when a public cohort in a by-approval group (High
 * Performance) is posted to with no live invitation: the same words as the
 * page's ApprovalGate, one line.
 */
export const APPROVAL_ONLY_ERROR =
  "This group is by approval — take the 2-minute quiz and our coaches approve each spot. Already approved? Open the link in your invitation email.";

/**
 * The by-approval gate, as the payment routes run it (fix round 2). The page
 * sends a walk-in on a public High Performance cohort to ApprovalGate; a
 * direct POST to /api/checkout or /api/enroll/etransfer must meet the same
 * wall, else a Stripe session or an e-transfer row exists for a spot the
 * coaches never approved. Reads the cohort's group the way the page does
 * (`groupForBlock`) and the request's invitation the way the page does
 * (`claimedInvite`), so an invitee holding the link on a public cohort still
 * pays. Null when nothing stands in the way, or the cohort trains in no group.
 *
 * Only a live invitation walks through (safety review): one still inside its
 * hold and not yet paid for. A token whose hold ran out
 * (`lookup.state === "expired"`) no longer passes on a direct request: the
 * spot it held went back to the coaches, so the approval it stood for is
 * spent, as the page already says by sending an expired token to
 * ApprovalGate. A token whose invite is already paid does not pass either:
 * getInviteByToken answers "valid" for it so the payer can revisit their
 * confirmation, but it was approval for one spot, and that spot is taken.
 * (A private by-approval cohort is decided by its own invite gate, above.)
 */
export function approvalRefusal(
  cohort: Pick<Cohort, "programId" | "sessions" | "levelMin" | "levelMax"> | null | undefined,
  gate: Pick<ResolvedEnrollGate, "decision" | "lookup">,
  groups: readonly ProgramGroup[] = programGroups
): { error: string; status: 403 } | null {
  if (!cohort) return null;
  const group = groupForBlock(cohort, groups);
  if (!group) return null;
  const claimed = claimedInvite(gate.lookup);
  const live = claimed && claimed.status !== "paid" ? claimed : null;
  return approvalGateApplies({ group, decision: gate.decision, claimed: live })
    ? { error: APPROVAL_ONLY_ERROR, status: 403 }
    : null;
}

/** Sent back with a 409 when the cohort has no price to charge. */
export const PRICE_NOT_SET_ERROR =
  "This cohort's price isn't set yet, so we can't take payment for it. Email info@tennisbootcamp.ca and our coaches will finish your enrollment with you.";

/**
 * A cohort whose price is zero or missing takes no payment (safety review):
 * both payment routes refuse before anything is created. Card checkout used
 * to send Stripe a one-dollar placeholder in its place, and the e-transfer
 * route would have asked the player for "$0".
 */
export function priceRefusal(
  cohort: Pick<Cohort, "priceCents"> | null | undefined
): { error: string; status: 409 } | null {
  return cohort && blockHasPrice(cohort) ? null : { error: PRICE_NOT_SET_ERROR, status: 409 };
}

/** The least a card payment can be, in cents: Stripe opens no Checkout session in CAD for less. */
export const CARD_MINIMUM_CENTS = 50;

/** Sent back with a 409 when the $20 from an assessment leaves a seat with nothing to pay by card. */
export const NOTHING_TO_PAY_ERROR =
  "After the $20 from the assessment comes off, there is nothing left to pay for a spot in this group, so we didn't start a card payment and nothing was charged. Email info@tennisbootcamp.ca and our coaches will finish your enrollment with you.";

/**
 * A seat whose price the $20 covers in full takes no card payment (backlog
 * #83). Stripe cannot charge $0, and a made-up amount in its place (it was
 * once $1) is money nobody owes; a $0 Checkout session would also complete
 * with nothing paid, so the webhook, which settles only paid money, would
 * mark no seat. So the card route refuses before any hold, row or Stripe
 * session, exactly as both routes refuse a block with no price
 * (priceRefusal): nothing is charged, and the coach finishes the enrollment.
 * That is where the e-transfer path already ends for the same seat: the
 * spot is the coach's to mark paid, with no money sent, and the seat counts
 * from that mark. `creditCents`: what each seat takes off, in the order of
 * the seats (0 for none).
 */
export function nothingToPayRefusal(
  seatCents: number,
  creditCents: readonly number[]
): { error: string; status: 409 } | null {
  if (creditCents.some((credit) => credit > 0 && seatCents - credit <= 0)) {
    return { error: NOTHING_TO_PAY_ERROR, status: 409 };
  }
  // The card minimum: a total under 50 cents is one Stripe will not open a
  // payment for, so it is refused here like $0, before a hold or a row, and
  // no pending row is left behind by Stripe's own error. With a $20 off it is
  // the same line; with none, the block's price is the problem.
  const credited = creditCents.filter((credit) => credit > 0);
  const totalCents = seatCents * creditCents.length - credited.reduce((sum, credit) => sum + credit, 0);
  if (creditCents.length > 0 && totalCents < CARD_MINIMUM_CENTS) {
    return { error: credited.length > 0 ? NOTHING_TO_PAY_ERROR : PRICE_NOT_SET_ERROR, status: 409 };
  }
  return null;
}

/** What card checkout answers on an e-transfer block while card payments are not live. */
export const ETRANSFER_ONLY_ERROR =
  "This group is paid by e-transfer, so we didn't start a card payment and nothing was charged. Send your e-transfer with the amount, address and message shown on the e-transfer step.";

/**
 * A block set to e-transfer takes a card only while card payments are live
 * (backlog #102). In test mode a card checkout on it books nothing and sends
 * nothing, and the page no longer offers one (#101), so the route refuses
 * the request itself: a crafted one, or a tab opened before the offer went.
 * Both inputs are the server's own, the block as stored and the payment
 * settings' answer (cardPaymentIsLive, src/lib/payments.ts); nothing the
 * browser sends is read. A card-mode block is never refused here, in test
 * mode or live, and an e-transfer block takes a card once cards are live.
 */
export function cardRailRefusal(
  cohort: Pick<Cohort, "paymentMode"> | null | undefined,
  cardLive: boolean
): { error: string; status: 409 } | null {
  if ((cohort?.paymentMode ?? "card") !== "etransfer") return null;
  return cardLive ? null : { error: ETRANSFER_ONLY_ERROR, status: 409 };
}

/**
 * The JSON a payment route (or /api/enroll) answers a refused gate with. A
 * declined token gets #75's own copy and status, not the generic line.
 */
export function gateRefusal(
  gate: Pick<ResolvedEnrollGate, "decision" | "declined">
): { error: string; status: 403 | 404 | 409 } | null {
  const { decision } = gate;
  if (decision.allowed) return null;
  if (decision.status === 404) return { error: "Cohort not found.", status: 404 };
  if (gate.declined) return { error: DECLINED_INVITE_ERROR, status: 409 };
  return { error: INVITE_ONLY_ERROR, status: 403 };
}

/**
 * The payment routes' second look at the cohort, right after their seat
 * claim returns held (fix round 96b). The gate above read the cohort before
 * the claim; the coach's Back to draft may have landed in between, and its
 * own read of the seats came before this hold existed. So the cohort is read
 * again: if it is no longer one the gate admits (a draft, cancelled, running,
 * its first class started, or gone), the holds just taken are given back,
 * the try is given back, and the route answers as the gate answers a closed
 * cohort, before any row, coupon or Stripe session exists. Null when the
 * cohort still takes the payment.
 *
 * A read that fails is not a closed cohort (backlog #110): `readCohort`
 * throws, the holds and the try go back the same way, and the answer is the
 * records-unavailable line with a 503, so the family tries again. Before, it
 * read "Cohort not found." for a cohort that was open all along.
 *
 * Back to draft does the mirror of this after its write (runOpeningMove,
 * src/lib/cohortOpening.ts): whichever of the two goes second sees the other.
 */
export async function closedSinceHold(input: {
  cohortId: string;
  /** The cohort as it reads now; null or undefined when there is none. Throws when the read fails. */
  readCohort: (id: string) => Promise<Cohort | null | undefined>;
  /** Release the holds this request just took (a renewed one goes back as it stood). */
  giveBack: () => Promise<void>;
  /** Give the submission try back. */
  releaseTicket: () => Promise<void>;
  /** The moment in Toronto; left out, it is now. */
  when?: string;
}): Promise<{ error: string; status: 404 | 503 } | null> {
  let fresh: Cohort | null | undefined;
  let readFailed = false;
  try {
    fresh = await input.readCohort(input.cohortId);
  } catch {
    readFailed = true;
  }
  if (!readFailed && fresh && isCohortRenderable(fresh, input.when)) return null;
  await input.giveBack();
  await input.releaseTicket();
  if (readFailed) return { error: RECORDS_UNAVAILABLE_ERROR, status: 503 };
  return { error: "Cohort not found.", status: 404 };
}

/**
 * Whether a player that settled onto no invite is worth the coach's inbox.
 * The console line is always written; the email only when the cohort runs
 * on invites (a public cohort with no invite is the ordinary case) and the
 * invite is not simply already paid (a Stripe retry of a settled session).
 */
export function unmatchedSignal(params: {
  matched: boolean;
  alreadyPaid: boolean;
  requiresInvite: boolean;
  /** The player was looked up by their own participant id. */
  byParticipant?: boolean;
  /** How many players the session covered. */
  playerCount?: number;
}): { warn: boolean; email: boolean } {
  const { matched, alreadyPaid, requiresInvite } = params;
  if (matched) return { warn: false, email: false };
  // `alreadyPaid` found by email is only trusted when it cannot be a sibling's
  // paid invite: the lookup was by participant, or the session had one player.
  const trusted =
    alreadyPaid && (Boolean(params.byParticipant) || (params.playerCount ?? 1) === 1);
  return { warn: true, email: requiresInvite && !trusted };
}

/**
 * The $20 assessment credit applies to at most one player on a payment.
 * `findUnusedCredit` by email returns the same booking for every player who
 * names no participant, so a booking already claimed on this request counts
 * as no credit for the next player — the same dedupe /api/checkout does.
 */
export function claimCredit<T extends { bookingId: string }>(
  found: T | null,
  claimed: Iterable<string>
): T | null {
  if (!found) return null;
  for (const id of claimed) if (id === found.bookingId) return null;
  return found;
}

/**
 * Whose $20 assessment credit a card checkout may look up, one entry per
 * player (backlog #84, owner 2026-11-14): only a signed-in account's own
 * players, by participant id. Signed out, nobody — a typed email is never a
 * way to find a credit, so naming another family's address (or `%`) finds
 * nothing. The players have already been through scrubParticipantIds, so
 * every id still here belongs to the session's account. A player with no id
 * gets no lookup, and never a sibling's credit.
 */
export function checkoutCreditParticipants(
  signedIn: boolean,
  players: readonly { participantId?: string | null }[]
): (string | null)[] {
  return players.map((p) => {
    if (!signedIn) return null;
    const id = (p.participantId ?? "").trim();
    return id || null;
  });
}

// ─── E-transfer rail: which invite row a player's transfer lands on ───────────

export type EtransferRowPlan = "token" | "participant" | "email" | "reuse" | "create";

/**
 * recordEtransferIntent resolves one invite row per player. The token names
 * the first player's row; a participant names their own; the newest live
 * invite for the email serves the FIRST player only — for a later player it
 * would be player one's row, so they first reuse a live e-transfer row for
 * this email that names no participant and that no earlier player on this
 * request claimed (a retry adds no rows), and only then get a row of their
 * own (backlog #38). Mirrors how the rail already creates a row for a
 * level-admitted player with no invite.
 */
export function etransferRowPlan(params: {
  hasToken: boolean;
  participantId: string | null | undefined;
  playerIndex: number;
}): EtransferRowPlan[] {
  const steps: EtransferRowPlan[] = [];
  if (params.hasToken) steps.push("token");
  if (params.participantId) steps.push("participant");
  else if (params.playerIndex === 0) steps.push("email");
  else steps.push("reuse");
  steps.push("create");
  return steps;
}

/**
 * The "pay by card instead" link in the e-transfer instructions email, or
 * null while card payments are not live (backlog #101). It carries an
 * invitation's token only when the token the request sent matched an
 * invitation for this block and for the address the email goes to (backlog
 * #83), and then the token is the row's own, never the request's text.
 * Before, whatever the request sent as its token was written into the link,
 * matched or not, so a request made by hand could put text of its choosing
 * into an email the site sends. Anything else gets the block's plain sign-up
 * address.
 */
export function etransferCardUrl(params: {
  cardLive: boolean;
  siteUrl: string;
  cohortId: string;
  /** The address the email goes to. */
  email: string;
  /** The invitation the request's token matched, as stored; null when it matched none. */
  tokenInvite: { token: string; cohortId: string; email: string } | null;
}): string | null {
  if (!params.cardLive) return null;
  const base = `${params.siteUrl}/enroll/${params.cohortId}`;
  const invite = params.tokenInvite;
  const own =
    invite !== null &&
    Boolean(invite.token) &&
    invite.cohortId === params.cohortId &&
    normalizeEmail(invite.email) !== "" &&
    normalizeEmail(invite.email) === normalizeEmail(params.email);
  return own ? `${base}?invite=${encodeURIComponent(invite.token)}` : base;
}

/** The slice of an invite row the e-transfer match reads. */
export type EtransferSeatRow = {
  id: string;
  status: string;
  participant_id?: string | null;
  /** The player the seat is for (migration 0014). */
  player_name?: string | null;
  /** The coach's note, or, on a row from before 0014, the player's name. */
  payment_note?: string | null;
  invited_at?: string;
};

/**
 * Whether these rows carry the player's name apart from the note (migration
 * 0014 has run). Until then the e-transfer step matches as it did before.
 */
export function seatNamesStored(rows: readonly object[]): boolean {
  return rows.some((row) => Object.prototype.hasOwnProperty.call(row, "player_name"));
}

/**
 * Which seat a typed player's e-transfer lands on (backlog #87), among the
 * rows for the payer's email that name no account's player: each player is
 * matched to their own seat, every player on the request and not the first
 * only.
 *
 *   1. The seat that names this player (the name, spaces and case aside):
 *      a paid one first, so the same child sent again is "already paid" and
 *      never billed twice, even after the coach's "Mark paid" note; else
 *      their own unpaid one, so a second tap adds no row.
 *   2. Else an unpaid seat that names nobody, such as an invitation the
 *      coach sent to the email alone.
 *   3. Else none: the caller makes the player a seat of their own.
 *
 * A seat that names another player is never taken: a different child is never
 * told "already paid", and an unmatched child never lands on a sibling's
 * unpaid seat. `claimed` are rows earlier players on this request landed on.
 */
export function pickEtransferSeat<T extends EtransferSeatRow>(input: {
  rows: readonly T[];
  playerName: string | null | undefined;
  claimed?: readonly string[];
}): T | null {
  const wanted = seatName(input.playerName);
  const claimed = input.claimed ?? [];
  const open = [...input.rows]
    .filter((r) => !claimed.includes(r.id) && !(r.participant_id ?? "").trim())
    .filter((r) => r.status === "invited" || r.status === "paid")
    .sort((a, b) => (b.invited_at ?? "").localeCompare(a.invited_at ?? ""));
  // A row from before 0014 kept the name in its note until the coach wrote one.
  const nameOf = (r: T) => seatName(r.player_name) || (r.player_name == null ? seatName(r.payment_note) : "");
  if (wanted) {
    const own = open.filter((r) => nameOf(r) === wanted);
    const mine = own.find((r) => r.status === "paid") ?? own[0];
    if (mine) return mine;
  }
  return open.find((r) => r.status === "invited" && !seatName(r.player_name) && !seatName(r.payment_note)) ?? null;
}

function seatName(name: string | null | undefined): string {
  return (name ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

/** The slice of an invite row a card payment's lookup by email reads. */
export type CardSeatRow = EtransferSeatRow & { payment_method?: string | null };

/**
 * Which seat a card payment found by its email settles onto (backlog #122),
 * among the rows for that email that name no account's player, newest
 * first: the one that names this payment's own player, else one that names
 * nobody (an invitation the coach sent to the email alone), else none.
 *
 * Never a row that names another player. Before, the newest row for the
 * email was taken whoever it named: a card payment for one child settled
 * onto the row a brother's or sister's e-transfer was waiting on, which then
 * read "paid by card" with no transfer received. `playerName` empty (the
 * payment's own record of the name could not be read): only a row that
 * names nobody.
 *
 * A row names the player in `player_name` (migration 0014). One from before
 * that kept an e-transfer sign-up's name in its note, so a note counts as a
 * name only on a row waiting on an e-transfer that has no `player_name` at
 * all: a coach's note, or a refund's, on any other row names nobody.
 */
export function pickCardSeat<T extends CardSeatRow>(input: {
  rows: readonly T[];
  playerName: string | null | undefined;
}): T | null {
  const wanted = seatName(input.playerName);
  const nameOf = (r: T) =>
    seatName(r.player_name) ||
    (r.player_name == null && r.payment_method === "etransfer" ? seatName(r.payment_note) : "");
  const open = [...input.rows]
    .filter((r) => !(r.participant_id ?? "").trim())
    .sort((a, b) => (b.invited_at ?? "").localeCompare(a.invited_at ?? ""));
  if (wanted) {
    // The same name, spaces and capitals aside, as the e-transfer step
    // matches (pickEtransferSeat): a name typed another way is not taken
    // for a brother's or sister's with the same initial.
    const own = open.find((r) => nameOf(r) === wanted);
    if (own) return own;
  }
  return open.find((r) => nameOf(r) === "") ?? null;
}

/**
 * Whether the row a card payment names by its id has since come to wait on
 * another player's e-transfer (fix round 122a). The checkout hands Stripe
 * the invitation's id for the player it serves at that moment. While the
 * checkout sits open, a brother's or sister's "I've sent it" can land on
 * that row (one sent to the email alone names nobody until then). Paid
 * from the old tab, the card payment used to settle onto it: the other
 * child's row read "paid by card" with no transfer received, and their hold
 * read paid.
 *
 * True only when all of this is known: the row waits on an e-transfer
 * (marked as one, and invited or expired), it names a player, and that
 * player is not this payment's. An account's player is told by id, or for
 * a typed player by the name on file (`nameOnFile`); a typed name by the
 * name itself, spaces and capitals aside, as inviteServesPlayer reads it.
 * A payment whose player's name is unknown (a session from before players
 * were told apart, or a record that could not be read), or a name on file
 * that could not be read, is false: the row settles as it did.
 */
export function rowWaitsOnAnotherPlayer(input: {
  row: CardSeatRow;
  /** The name on file of the account's player the row names, when read. */
  nameOnFile?: string | null;
  player: { participantId?: string | null; playerName?: string | null };
}): boolean {
  const { row } = input;
  if (row.payment_method !== "etransfer" || (row.status !== "invited" && row.status !== "expired")) return false;
  const named = (row.participant_id ?? "").trim();
  const seat = seatName(row.player_name) || (row.player_name == null ? seatName(row.payment_note) : "");
  if (!named && !seat) return false;
  const own = (input.player.participantId ?? "").trim();
  if (named && own) return own !== named;
  const typed = seatName(input.player.playerName);
  if (!typed) return false;
  if (named) {
    const onFile = seatName(input.nameOnFile);
    return onFile !== "" && onFile !== typed && !sameChildName(input.nameOnFile, input.player.playerName);
  }
  return seat !== typed;
}

// The same child, typed another way (backlog #129): the rule lives in
// src/lib/childName.ts, where the seat rules read it too.
export { sameChildName };

/**
 * Whether an invitation may be used for this player (backlog #121): one
 * that names a player is only ever used for that player.
 *
 *   - It names an account's player (`participant_id`): for that player, by
 *     id; or, for a typed player (signed out, the sign-up page starts on the
 *     invited player's name), by that player's name on file (`nameOnFile`,
 *     spaces and case aside, or its spelling edited: sameChildName, backlog
 *     #129. Before, an edit to the invited child's name made a second row at
 *     the full price beside the invited one). A name that could not be read
 *     matches nobody.
 *   - It names a typed player (`player_name`): for the player of that name.
 *   - It names nobody (sent to the email alone): for the first player on
 *     the request, as before.
 *
 * Before, the invitation whose link the family held, and the newest open
 * one for their email, were taken for the first player whoever they named.
 * A family signing up a second child first then put two children on one
 * row: one seat and one payment recorded for two.
 */
export function inviteServesPlayer(input: {
  invite: { participant_id?: string | null; player_name?: string | null };
  /** The name on file of the account's player the invitation names, when read. */
  nameOnFile?: string | null;
  player: { participantId?: string | null; name?: string | null };
  /** 0-based position of the player on the request. */
  playerIndex: number;
}): boolean {
  const named = (input.invite.participant_id ?? "").trim();
  const typed = seatName(input.player.name);
  if (named) {
    const own = (input.player.participantId ?? "").trim();
    if (own) return own === named;
    const onFile = seatName(input.nameOnFile);
    return onFile !== "" && (onFile === typed || sameChildName(input.nameOnFile, input.player.name));
  }
  const seat = seatName(input.invite.player_name);
  if (seat) return seat === typed;
  return input.playerIndex === 0;
}

/**
 * Whether "I've sent it" was already recorded and answered for this seat
 * (backlog #121): the player's own e-transfer hold was live before this
 * request, tied to this same row and to the same $20, and the row is marked
 * as an e-transfer. The instructions and the coach's notice went with that
 * first press, at this amount, so a second press sends neither again. A
 * hold that ran out, a different row or a different $20 is a new record,
 * and is told.
 */
export function etransferAlreadyTold(input: {
  /** The player's own hold as it stood before this request renewed it; null for none. */
  priorHold: { kind: string; invite_id: string | null; credit_booking_id: string | null } | null | undefined;
  invite: { id: string; payment_method?: string | null };
  /** The assessment booking this press's amount takes its $20 from, if any. */
  creditBookingId: string | null;
}): boolean {
  const prior = input.priorHold;
  if (!prior || prior.kind !== "etransfer") return false;
  if (input.invite.payment_method !== "etransfer") return false;
  return prior.invite_id === input.invite.id && (prior.credit_booking_id ?? null) === (input.creditBookingId ?? null);
}

/** A player the level path can read: an id and a coach level. */
export type GatePlayer = { id: string; relationship: string; level: number | string | null };

/**
 * Which levels the level path weighs, and who on the account it may admit
 * (audit M27). Pure, pinned by test-checkout-gate.ts.
 *
 *   • The page (`requested` undefined): the holder may open the wizard when
 *     any of their players is inside the band; those players are the ones
 *     the wizard offers.
 *   • A payment route (`requested` an array, one entry per player on the
 *     request): every player must be one of the account's own, with a level
 *     inside the band. A typed player (null id) or an id from another account
 *     has no level here, so the request is refused. A legacy body that names
 *     no players at all is the holder alone, as before households.
 */
export function levelGatePlan(
  cohort: Pick<Cohort, "levelMin" | "levelMax">,
  players: readonly GatePlayer[],
  requested?: readonly (string | null | undefined)[] | null
): { levels: (number | string | null)[]; eligibleIds: string[] } {
  const eligible = players.filter((p) => cohortAdmitsLevel(p.level, cohort.levelMin, cohort.levelMax));
  const eligibleIds = eligible.map((p) => p.id);
  if (requested === undefined || requested === null) {
    return { levels: eligible.length > 0 ? [eligible[0].level] : [], eligibleIds };
  }
  if (requested.length === 0) {
    const self = players.find((p) => p.relationship === "self") ?? null;
    return { levels: self ? [self.level] : [], eligibleIds };
  }
  const byId = new Map(players.map((p) => [p.id, p]));
  return {
    levels: requested.map((id) => {
      const key = (id ?? "").trim();
      return key ? byId.get(key)?.level ?? null : null;
    }),
    eligibleIds,
  };
}

/**
 * The participant id of each player a request names, in order: what the
 * payment routes hand the gate. An empty list means a legacy body that names
 * no players (the holder alone).
 */
export function requestedParticipantIds(players: unknown): (string | null)[] {
  if (!Array.isArray(players)) return [];
  return players.map((p) => {
    const id = (p as { participantId?: unknown } | null)?.participantId;
    return typeof id === "string" && id.trim() ? id.trim() : null;
  });
}

/**
 * Run the gate for a cohort and the token the request carried (query, cookie
 * or JSON body). The signed-in holder's players are only read when a
 * tier-gated private cohort has no admitting token, exactly as the page did.
 * `participantIds` is what a payment route enrolls (one entry per player,
 * null for a typed one); the page leaves it out.
 */
export async function resolveEnrollGate(
  cohort: Cohort | null | undefined,
  token: string | null | undefined,
  opts: { payable?: boolean; participantIds?: readonly (string | null | undefined)[] | null } = {}
): Promise<ResolvedEnrollGate> {
  const tokenParam = (token ?? "").trim() || null;
  const tokenSent = Boolean(tokenParam);
  const first = decideEnrollGate({ cohort, tokenSent, lookup: null, payable: opts.payable });
  if (!first.allowed && first.status === 404) {
    return { decision: first, eligibleParticipantIds: [], lookup: null, inviteEmail: null, declined: false };
  }

  // The token is looked up whenever one was sent (a public cohort's checkout
  // still links the payment to its invite row); the levels only when a
  // tier-gated private cohort has nothing else admitting the player.
  const c = cohort as Cohort;
  let lookup: GateInviteLookup | null = null;
  if (tokenParam) {
    const { getInviteByToken } = await import("@/lib/cohortActions");
    lookup = await getInviteByToken(c.id, tokenParam);
  }
  let decision = decideEnrollGate({ cohort: c, tokenSent, lookup, payable: opts.payable });
  let eligibleParticipantIds: string[] = [];
  if (!decision.allowed && (c.levelMin != null || c.levelMax != null)) {
    const plan = levelGatePlan(c, await signedInPlayers(), opts.participantIds);
    decision = decideEnrollGate({
      cohort: c,
      tokenSent,
      lookup,
      playerLevels: plan.levels,
      payable: opts.payable,
    });
    if (decision.allowed) eligibleParticipantIds = plan.eligibleIds;
  }
  const inviteEmail =
    decision.allowed && decision.via === "invite" && lookup?.state === "valid"
      ? lookup.invite.email ?? null
      : null;
  // getInviteByToken folds a declined row into "invalid"; the refusal copy
  // tells a declined player what to do (#75), so look once more when refused.
  let declined = false;
  if (!decision.allowed && tokenParam && lookup?.state === "invalid") {
    const { findInviteRefByToken } = await import("@/lib/cohortActions");
    const row = await findInviteRefByToken(c.id, tokenParam).catch(() => null);
    declined = row?.status === "declined";
  }
  return { decision, eligibleParticipantIds, lookup, inviteEmail, declined };
}

/**
 * The signed-in holder's players with their coach levels, read through
 * src/lib/players.ts under the holder's session (RLS), or [] when nobody is
 * signed in. Before migration 0007 the holder's profile is the one player.
 */
async function signedInPlayers(): Promise<GatePlayer[]> {
  try {
    const { createClient } = await import("@/lib/supabase/server");
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return [];
    const { listParticipantsForAccount } = await import("@/lib/players");
    const players = await listParticipantsForAccount(user.id, supabase);
    return players.map((p) => ({ id: p.id, relationship: p.relationship, level: p.level }));
  } catch {
    return [];
  }
}
