import { NextRequest, NextResponse, after } from "next/server";
import { ETRANSFER_AMOUNT_CHANGED_ERROR } from "@/lib/agreementLines";
import {
  PAID_BY_CARD_ERROR,
  discardPreparedEtransferSeat,
  inviteIsForPlayer,
  prepareEtransferSeat,
  quoteEtransferIntent,
  recordEtransferIntent,
  type PreparedEtransferSeat,
} from "@/lib/cohortActions";
import { getCohortById, readCohortOrThrow } from "@/lib/cohortsDb";
import {
  COHORT_FULL_ERROR,
  RECORDS_UNAVAILABLE_ERROR,
  approvalRefusal,
  claimedInvite,
  closedSinceHold,
  contactEmailRefusal,
  etransferAlreadyTold,
  gateRefusal,
  priceRefusal,
  requestedParticipantIds,
  resolveEnrollGate,
  scrubParticipantIds,
  seatsRefuse,
} from "@/lib/enrollGate";
import { paidSeatRows, readEnrollmentSheet, seatsFromSnapshot } from "@/lib/seatCount";
import { seatHeldError, holdSeatsForPayment, seatHoldCookie, seatKeys } from "@/lib/seatHolds";
import {
  etransferCreditReserver,
  untieUnfinishedCardHolds,
  giveBackSeatHolds,
  linkSeatHold,
  readInviteEnds,
  readOwnLiveHolds,
  readOwnLiveHoldsOrNull,
  type PriorHold,
  readReservedCredits,
  releaseSeatHolds,
  restoredHoldEnd,
  seatHoldStore,
} from "@/lib/seatHoldsDb";
import {
  clearAccountEmailFailed,
  etransferPressEnded,
  giveBackEtransferPress,
  noteAccountEmailFailed,
  takeEtransferPress,
  takeFailedAccountEmails,
} from "@/lib/etransferPress";
import { revalidateCohortPages } from "@/lib/cohortRevalidate";
import { etransferMemo } from "@/lib/paymentTransitions";
import { currentUser } from "@/lib/household";
import { listParticipantsForAccount, playerIsMinor } from "@/lib/players";
import {
  blockLocationFor,
  consentKept,
  guardianKept,
  programTitleFor,
  signupFacts,
} from "@/lib/enrollServerFacts";
import {
  saveEnrollmentToSupabase,
  notifyEnrollmentAccount,
} from "@/lib/supabase/enrollmentActions";
import { setEnrollmentStatusByEmail } from "@/lib/enrollmentSheet";
import { emailGroup } from "@/lib/groupForEmail";
import {
  BOT_REFUSAL_ERROR,
  INVALID_EMAIL_ERROR,
  REQUEST_TOO_LARGE,
  bodyTooLarge,
  checkBot,
  isValidEmail,
  logBotDrop,
} from "@/lib/botCheck";
import { tooManyPlayers, unreadablePlayers } from "@/lib/participantInput";
import { FIELD_MESSAGES, namesRefusal, signupTypedNames } from "@/lib/formValidation";
import { enrollmentOwner } from "@/lib/enrollmentLink";
import { SUBMISSION_LIMIT_ERROR } from "@/lib/submissionLimits";
import { checkAgreementLimit, checkSubmissionLimit } from "@/lib/submissionLimitsDb";
import type { SubmissionTicket } from "@/lib/submissionLimits";
import { etransferTally, type EtransferPlayerOutcome } from "@/lib/etransferHandoff";
import {
  agreementHeldResponse,
  agreementSettingsMissing,
  ensureEnrollmentAgreement,
  routeAgreementTerms,
  type AgreementOutcome,
} from "@/lib/agreementSend";
import { agreementNames } from "@/lib/agreementNames";
import { enrollHolderName } from "@/lib/guestAccount";

// "I've sent it" on an e-transfer cohort (backlog #12). Mirrors what the card
// path does at checkout — Supabase enrollment row + activation link — but no
// money moves here: the invite is flagged payment_method = 'etransfer' and
// stays awaiting the coach's mark-paid in /admin/cohorts/[id]. The Sheet row
// written by /api/enroll flips to "pending_etransfer" (seat counts only ever
// count "paid"). The row is resolved server-side by cohort + contact email —
// a client-supplied row number is never trusted to address the Sheet.
// /api/checkout is untouched; card stays available.
//
// The written agreement comes first (backlog #2b). The sign-up page shows
// the amount, the address and the message only after this route has answered
// a request with `stage: "agreement"`: that stage runs every check below up
// to the seat count, sends the agreement email to the account holder (once
// per sign-up) and records nothing else, no hold, no invite row, no Sheet
// write. "I've sent it" (no stage) runs the same step before its hold, so a
// request sent past the page is never told the details, or emailed them,
// without an accepted agreement either.
//
// One amount. The agreement's total is quoteEtransferIntent's: the seat each
// player's transfer lands on and the $20 it takes off, read by the very
// steps that record it. "I've sent it" reads it again once the seats are
// held; if it differs from the agreement already sent, a corrected agreement
// is sent and must be accepted before any invite row, hold link, Sheet
// write, instructions email or coach notice. Then every player's seat is
// prepared (the row, the $20 reserved) against that amount, and only when
// all agree is anything recorded or emailed. A refusal anywhere before that
// puts the holds back as they stood and gives the try back.
//
// The limits (src/lib/submissionLimits.ts). The agreement step is one email
// against the day's email budget, whatever the household's size, and no try
// against this form's own limits. "I've sent it" counts as before: one try,
// and once for each player against the email budget; an agreement it has to
// send itself is counted as one more email before it goes.

// Neither type carries an under-18 flag, and the body's program title is
// not read (backlog #83): both come from the server's own records.
type EnrollParticipant = {
  name?: string;
  participantId?: string | null;
  dob?: string;
};

type EnrollmentMeta = {
  contactEmail: string;
  participantName?: string;
  participantDob?: string;
  contactPhone?: string;
  guardianName?: string;
  guardianEmail?: string;
  guardianPhone?: string;
  consentSignedName?: string;
  /** The account holder's name as the page asked it; the agreement email greets and names them by it. */
  accountName?: string;
  /** Whether the family ticked the agreement: the one consent fact a request decides. */
  consentAgreed?: boolean;
  /** Sent by an older page; read only as a tick, never as the time. */
  consentAgreedAt?: string;
  /** Every player this transfer covers (backlog #11) — one invite each. */
  participants?: EnrollParticipant[];
};

export async function POST(req: NextRequest) {
  // The seats this request holds and has not yet tied to a recorded transfer
  // (backlog #87): given back if the request fails before they are.
  let unrecordedHoldIds: string[] = [];
  // The family's own holds as they stood before this request renewed them
  // (108b): a request that fails part-way puts those back, and releases
  // only the holds it took new.
  let priorHolds: PriorHold[] = [];
  // The seats this request prepared and has not begun to record (backlog
  // #2b): an invite row it made for one of them is closed if the request
  // stops before that seat's record begins.
  let unrecordedSeats: PreparedEtransferSeat[] = [];
  // The invite rows this request tied a hold to: a hold it only renewed is
  // put back while it still stands at its old invitation or at one of these.
  const tiedInviteIds: string[] = [];
  // The seats whose turn this press has taken (backlog #129): given back
  // when the request ends, whichever way it ends.
  let pressHoldIds: string[] = [];
  // The seats this press recorded: their turn's row says so once the turn
  // is given back, so a press whose read of the holds was out of date
  // knows it.
  const recordedHoldIds: string[] = [];
  const closeUnrecordedSeats = async () => {
    const seats = unrecordedSeats;
    unrecordedSeats = [];
    for (const seat of seats) await discardPreparedEtransferSeat(seat);
  };
  try {
    // The size cap the other public forms have (safety review).
    const raw = await req.text();
    if (bodyTooLarge(raw, req.headers.get("content-length"))) {
      return NextResponse.json({ error: REQUEST_TOO_LARGE }, { status: 400 });
    }
    const body = JSON.parse(raw);
    // Bot protection (backlog #84, the same check as the other public forms).
    // A tripped check records nothing and answers a plain refusal the wizard
    // shows (safety review): the success-shaped answer it used to give sent a
    // real person, wrongly flagged, to "Your spot is held" with no invite, no
    // email and nothing for the coach to mark paid.
    const verdict = checkBot(body);
    if (verdict.bot) {
      logBotDrop("enroll/etransfer", verdict.reason);
      return NextResponse.json({ error: BOT_REFUSAL_ERROR }, { status: 400 });
    }
    const {
      cohortId,
      inviteToken,
      enrollmentMeta,
    }: {
      cohortId: string;
      inviteToken?: string;
      enrollmentMeta?: EnrollmentMeta;
    } = body;
    // The page's first call: email the agreement, record nothing else.
    const agreementOnly = body.stage === "agreement";

    if (!cohortId || !enrollmentMeta?.contactEmail) {
      return NextResponse.json({ error: "Missing required fields." }, { status: 400 });
    }
    // No more players than one household holds, the most the wizard can send:
    // every player here is an invite row and two emails.
    if (tooManyPlayers(enrollmentMeta.participants)) {
      return NextResponse.json({ error: REQUEST_TOO_LARGE }, { status: 400 });
    }
    // A players list with an entry that is no player (`[null]`): a plain 400
    // here, before anything reads it.
    if (unreadablePlayers(enrollmentMeta.participants)) {
      return NextResponse.json({ error: FIELD_MESSAGES.playerNameMissing }, { status: 400 });
    }
    // A web address typed as a name (backlog #83): refused before any row.
    const nameRefused = namesRefusal(signupTypedNames(enrollmentMeta));
    if (nameRefused) {
      return NextResponse.json({ error: nameRefused }, { status: 400 });
    }
    // The same format check as every other form (backlog #84), before any
    // invite row or Sheet write.
    if (!isValidEmail(String(enrollmentMeta.contactEmail).trim())) {
      return NextResponse.json({ error: INVALID_EMAIL_ERROR }, { status: 400 });
    }

    // Backlog #38: the enroll page's gate, run again here before any invite
    // row or Sheet write. Same rule as /api/checkout.
    const cohort = await getCohortById(cohortId);
    // Audit M27: the level of each player on the transfer, not the holder's.
    const gate = await resolveEnrollGate(cohort, inviteToken, {
      payable: true,
      participantIds: requestedParticipantIds(enrollmentMeta?.participants),
    });
    const refused = gateRefusal(gate);
    if (refused) {
      return NextResponse.json({ error: refused.error }, { status: refused.status });
    }
    // A public by-approval cohort (High Performance) takes no walk-in here
    // either: the same wall as the page and /api/checkout, before any invite
    // row or Sheet write. An invitee holding the link walks through.
    const byApproval = approvalRefusal(cohort, gate);
    if (byApproval) {
      return NextResponse.json({ error: byApproval.error }, { status: byApproval.status });
    }
    // A cohort whose price is zero or missing takes no payment (safety
    // review): refused before any invite row, Sheet write or email asks the
    // player for "$0".
    const noPrice = priceRefusal(cohort);
    if (noPrice) {
      return NextResponse.json({ error: noPrice.error }, { status: noPrice.status });
    }
    // A block paid by card has no e-transfer step (backlog #2b): refused
    // here, for the agreement step and "I've sent it" alike, before any
    // email, hold or row.
    if (cohort && (cohort.paymentMode ?? "card") !== "etransfer") {
      return NextResponse.json({ error: PAID_BY_CARD_ERROR }, { status: 400 });
    }

    // One player per invite: a parent sending one transfer for two children
    // still ends up with two invites the coach marks paid, and the amounts
    // add up across them. A $20 assessment credit applies to at most one
    // player — the same dedupe by booking id as /api/checkout.
    const sent: EnrollParticipant[] =
      enrollmentMeta.participants && enrollmentMeta.participants.length > 0
        ? enrollmentMeta.participants
        : [
            {
              name: enrollmentMeta.participantName,
              dob: enrollmentMeta.participantDob,
            },
          ];
    // Backlog #38: participant ids only for the signed-in account's own
    // people; a signed-out caller names nobody. Same as /api/checkout.
    const signedIn = await currentUser();
    // Audit H5: a signed-in caller enrolls under the account's own address.
    // The rows save with the session as owner, so a body naming another
    // address would hand that address's history to this account — 400,
    // before any row or Sheet write. Same as /api/checkout.
    const mismatch = contactEmailRefusal(signedIn, enrollmentMeta.contactEmail);
    if (mismatch) {
      return NextResponse.json({ error: mismatch.error }, { status: mismatch.status });
    }
    // Repeated submissions (backlog #84): counted once the fields, the gate
    // and the contact check pass, before the records are read or any invite
    // row, Sheet write or email. A refusal of the route's own below gives
    // the try back. Against this form's own limits it is one try, whatever
    // the household's size (backlog #108); against the day's email budget it
    // counts once for each player, since each one is two emails. The
    // agreement step (backlog #2b) is one written agreement and no try of
    // this form's: it counts once against the agreement's own day's budget,
    // whatever the household's size, and against nothing else, so the
    // sign-up that follows it counts as it always did.
    //
    // Once the day's agreements are spent, the agreement step still answers
    // for an agreement the family already accepted (backlog #127): it goes
    // on, counted as nothing and allowed to send nothing, so a family can
    // reload the page and see what they agreed to. If an agreement would
    // have to be sent, it is refused then, with the limits' own line.
    const ticket = agreementOnly
      ? await checkAgreementLimit(req, String(enrollmentMeta.contactEmail))
      : await checkSubmissionLimit(req, "etransfer", String(enrollmentMeta.contactEmail), sent.length);
    const agreementsSpent = agreementOnly && !ticket.allowed;
    if (!ticket.allowed && !agreementsSpent) {
      return NextResponse.json({ error: SUBMISSION_LIMIT_ERROR }, { status: 429 });
    }
    const onFile = signedIn
      ? new Map(
          (
            await listParticipantsForAccount(signedIn.id).catch((err) => {
              console.error(
                "Participant ownership lookup failed; participant ids dropped (non-blocking):",
                err instanceof Error ? err.message : err
              );
              return [];
            })
          ).map((p) => [p.id, p])
        )
      : null;
    const owned = onFile ? new Set(onFile.keys()) : null;
    const players = scrubParticipantIds(sent, owned);
    // Backlog #83, #16: the server's own reading of who the transfer is for,
    // before any hold, invite row, email or Sheet write. Under 18 is the
    // player's age band on file and the date of birth, never a flag in the
    // request; and the sign-up page's age check runs again here (the same
    // function), so a request sent past the page is stopped with the line
    // the page shows. That refusal gives the try back. Same as /api/checkout.
    const facts = signupFacts({
      cohort,
      signedIn: Boolean(signedIn),
      players: players.map((p) => {
        const record = p.participantId ? onFile?.get(p.participantId) : undefined;
        return {
          name: p.name ?? enrollmentMeta.participantName,
          dob: p.dob ?? enrollmentMeta.participantDob,
          onFile: record ? { ageBand: record.age_band ?? null, isMinor: playerIsMinor(record) } : null,
        };
      }),
      guardianName: enrollmentMeta.guardianName,
    });
    if (facts.refusal) {
      await ticket.release();
      return NextResponse.json({ error: facts.refusal.error }, { status: facts.refusal.status });
    }
    // The guardian's details are kept only when the sign-up needs a guardian.
    const guardian = guardianKept(facts.needsGuardian, enrollmentMeta);
    // The names the agreement states (backlog #2b), cleaned and capped as
    // every other name on the site is: an empty or too-long one is refused
    // with the page's own line, before any email.
    const named = agreementNames({
      players: players.map((p) => p.name ?? enrollmentMeta.participantName),
      accountName: enrollmentMeta.accountName,
      guardianName: guardian.guardianName,
      signedName: enrollmentMeta.consentSignedName,
    });
    if (!named.ok) {
      await ticket.release();
      return NextResponse.json({ error: named.error }, { status: named.status });
    }
    const names = named.names;
    // The rest of the row is the server's own too (consentKept): only
    // whether the family ticked the box is read from the request.
    const consent = consentKept(enrollmentMeta);
    // No agreement without the family's tick (backlog #2b): a request that
    // records no consent is refused with the page's own line, before any
    // hold, invite row, email or Sheet write. The page always sends the
    // tick, so it is never refused here. The try is given back.
    if (!consent.consentAgreedAt) {
      await ticket.release();
      return NextResponse.json({ error: FIELD_MESSAGES.consentMissing }, { status: 400 });
    }
    // The agreement names the supplier by address and phone. While either
    // setting is missing no agreement can go, so payment waits here, before
    // any hold or row: the page shows the line with "Try again".
    if (agreementSettingsMissing()) {
      await ticket.release();
      return agreementHeldResponse("settings");
    }
    // Audit H5, backlog #84: the account every row this request saves belongs
    // to — the signed-in user, else nobody. A typed email never makes a row
    // (or the invite below) the property of the account that exists for it.
    const ownerId = enrollmentOwner(signedIn?.id);

    // Backlog #38: the page's seat rule, for every player on this transfer.
    const sheet = await readEnrollmentSheet();
    if (sheet.status === "error") {
      await ticket.release();
      return NextResponse.json({ error: RECORDS_UNAVAILABLE_ERROR }, { status: 503 });
    }
    if (sheet.status === "ok" && cohort) {
      const seatsRemaining = seatsFromSnapshot(sheet.snapshot, cohort.id, cohort.capacityMax);
      if (seatsRefuse(seatsRemaining, players.length)) {
        await ticket.release();
        return NextResponse.json({ error: COHORT_FULL_ERROR }, { status: 409 });
      }
    }

    // The seat hold (backlog #87): "I've sent the e-transfer" holds each
    // player's seat from this moment, for as long as an invitation is held
    // (the cohort's hold hours), so the count on the cards, the sign-up page
    // and the next person's payment all see it. Taken for every player under
    // one lock: of two families at the last seat, the second is told here,
    // before any invite row, email or Sheet write. Until migration 0014 runs
    // there is nothing to claim (`off`) and the route goes on as it did. A
    // claim that errors any other way (`failed`, backlog #110) refuses here:
    // the records could not be reached, so try again.
    const playerSeatKeys = seatKeys(players);
    // The invitation whose link the family holds is the spot of the player
    // it names, wherever that player is on the request (backlog #129): it
    // is tied to that player's hold and left out of the count for them.
    // Before, it was looked for on the first player only (backlog #121), so
    // a relative sending a brother and then the invited child, for the last
    // two seats, had the child's own held spot counted against them and was
    // told the group was full. One that names nobody on the request is
    // nobody's here: it stays held, and counted.
    const linkInvite = claimedInvite(gate.lookup);
    let linkPlayer = -1;
    if (linkInvite) {
      for (const [k, player] of players.entries()) {
        const serves = await inviteIsForPlayer(
          linkInvite,
          { participantId: player.participantId, name: player.name ?? enrollmentMeta.participantName },
          k
        );
        if (serves) {
          linkPlayer = k;
          break;
        }
      }
    }
    const claimedInviteId = linkInvite && linkPlayer >= 0 ? linkInvite.id : null;
    // The claim ties that invitation to the invited player's hold, so a
    // hold it only renewed may stand at it when this request is refused
    // (backlog #122). Before, only the rows of seats already prepared were
    // counted, and a refusal before that (the cohort closed, the amount
    // changed) left a renewed hold as the claim had made it: an e-transfer
    // hold, for the cohort's whole hold time.
    if (claimedInviteId) tiedInviteIds.push(claimedInviteId);
    // The claim ties the link's invitation to the first seat it is asked
    // for, so that seat is the invited player's.
    const claimOrder = [...players.keys()].sort((a, b) => Number(b === linkPlayer) - Number(a === linkPlayer));

    const ownSeats = { cohortId, email: String(enrollmentMeta.contactEmail), seatKeys: playerSeatKeys };
    // Each player's hold when this request took it new (not one it renewed).
    const newHoldIdByPlayer: (string | null)[] = players.map(() => null);
    // What "I've sent it" is asked with for one player, for the quote, the
    // prepared seat and the record alike.
    const intentFor = (i: number) => ({
      cohortId,
      contactEmail: enrollmentMeta.contactEmail,
      participantName: players[i].name ?? enrollmentMeta.participantName ?? "",
      participantId: players[i].participantId ?? null,
      // The link's invitation is used once, for the player it names, or
      // for the first player when it names nobody (backlog #121,
      // inviteServesPlayer): every player is asked with it, and only that
      // one lands on it.
      inviteToken: inviteToken || null,
      // A later player with no token and no participant reuses a free
      // e-transfer row for this email, else gets one of their own — never
      // player one's (backlog #38).
      playerIndex: i,
      // The invite's owner, and whose invites the email fallback may land
      // on: the session's, or (signed out) only ones nobody owns (#84).
      accountId: ownerId,
      // This player's own seat: a hold the family already has for it (a
      // card checkout they left unfinished) hides no $20 from this player.
      // A hold for a sibling's seat on the same request stays that
      // sibling's (backlog #127): before, a new sibling listed first was
      // quoted the $20 a pending player's hold names, and the request was
      // refused with "amount changed" every time.
      // Nor does a card checkout the family left unfinished, whichever of
      // these seats it was for (backlog #122): the holds this request's
      // claim renewed from one are named, since the claim wrote its own
      // kind over the card's.
      ownSeats: {
        ...ownSeats,
        seatKeys: [playerSeatKeys[i]],
        cardHoldIds: priorHolds.filter((prior) => prior.kind === "card").map((prior) => prior.id),
      },
      // A hold this request took new for the seat says nothing yet about
      // what the player agreed to.
      ...(newHoldIdByPlayer[i] ? { pendingHoldId: newHoldIdByPlayer[i] } : {}),
    });
    // The amount, read and not written (backlog #2b): each player's $20 by
    // the steps that record it, in seat order. A player already paid owes
    // nothing and takes no $20; `tally` is who is paid and what the others
    // owe, in the fields the route answers with.
    const quoteAll = async () => {
      const claimedInvites: string[] = [];
      const claimedCredits = await readReservedCredits({ exceptSeats: ownSeats });
      const seats: EtransferPlayerOutcome[] = [];
      for (const i of players.keys()) {
        const quote = await quoteEtransferIntent({
          ...intentFor(i),
          claimedInviteIds: claimedInvites,
          claimedCreditBookingIds: claimedCredits,
        });
        if (!quote.ok) return quote;
        if (quote.inviteId) claimedInvites.push(quote.inviteId);
        if (quote.creditBookingId) claimedCredits.push(quote.creditBookingId);
        seats.push({
          alreadyPaid: quote.alreadyPaid,
          amountCents: quote.amountCents,
          creditCents: quote.creditCents,
          paidNamesPlayer: quote.paidNamesPlayer,
        });
      }
      const tally = etransferTally(seats);
      return {
        ok: true as const,
        credits: seats.map((seat) => seat.creditCents),
        tally,
        // What the agreement states of it: who still owes, and the $20s
        // their total takes off. Two quotes that differ here need two
        // agreements.
        stated: JSON.stringify([tally.paidPlayers, tally.dueCreditCents]),
      };
    };
    type Quoted = Extract<Awaited<ReturnType<typeof quoteAll>>, { ok: true }>;

    // The written agreement, before anything about paying is shown, emailed
    // or recorded (backlog #2b): one per sign-up, to the account holder,
    // with the block's own terms and the total the route will record. Only
    // when the mail service accepted it (now, or for this sign-up before)
    // does the route go on. Refused, nothing has been held or written: the
    // try is given back and the page holds the payment step with "Try again".
    // The agreement names, counts and totals only the players who still
    // owe: one already paid is not in it. With every player paid there is
    // nothing to agree to, and none is sent ("none").
    // An agreement "I've sent it" has to send itself is counted against the
    // agreement's day's budget before it goes (the agreement step's own
    // ticket already is that count). A counted agreement that then did not
    // go, because the mail service refused it or took too long, is given
    // back, so a family is never out a try for an email they never got.
    // So is the count of a request that needed no email at all.
    const agreementFor = async (quote: Quoted): Promise<AgreementOutcome | { status: "none" }> => {
      if (!cohort) return { status: "skipped" };
      if (quote.tally.alreadyPaid) {
        // No agreement goes: the agreement step's count is given back.
        if (agreementOnly) await ticket.release();
        return { status: "none" };
      }
      const counted: { ticket: SubmissionTicket | null } = { ticket: null };
      const outcome = await ensureEnrollmentAgreement({
        cohort,
        to: String(enrollmentMeta.contactEmail).trim(),
        terms: routeAgreementTerms({
          cohort,
          players: names.players.filter((_, i) => !quote.tally.paidPlayers[i]),
          holderName: enrollHolderName({ accountName: names.accountName, guardianName: names.guardianName }),
          holderEmail: String(enrollmentMeta.contactEmail).trim(),
          guardianName: names.guardianName,
          signedName: names.signedName,
          creditCents: quote.tally.dueCreditCents,
        }),
        ...(agreementOnly
          ? // The day's agreements are spent: one already accepted is
            // answered, and no new one is sent.
            agreementsSpent
            ? { countSend: async () => false }
            : {}
          : {
              countSend: async () => {
                counted.ticket = await checkAgreementLimit(req, String(enrollmentMeta.contactEmail));
                return counted.ticket.allowed;
              },
            }),
      });
      if (outcome.status === "held") await (agreementOnly ? ticket : counted.ticket)?.release();
      // A repeat of the agreement step that sent no email (the agreement for
      // this sign-up was accepted before, or email is off) is given back
      // too: reloading the page never uses up a family's day. Only an
      // agreement that went stays counted.
      else if (agreementOnly && outcome.status !== "sent") await ticket.release();
      return outcome;
    };
    const quoted = await quoteAll();
    if (!quoted.ok) {
      await ticket.release();
      return NextResponse.json({ error: quoted.error }, { status: quoted.status });
    }
    const agreement = await agreementFor(quoted);
    if (agreement.status === "held") {
      await ticket.release();
      if (agreement.reason === "limit") {
        return NextResponse.json({ error: SUBMISSION_LIMIT_ERROR }, { status: 429 });
      }
      return agreementHeldResponse(agreement.reason);
    }
    if (agreementOnly) {
      // The page may now show the e-transfer details. `agreement` says
      // whether an email went ("sent", "already"), was skipped (no email
      // key, local) or was not needed ("none": every player is paid): the
      // page says "We emailed your written agreement" only when one did.
      // The rest is what "I've sent it" answers, in the same fields: who is
      // already paid, and what the others owe. That amount is the
      // agreement's own, and the page shows it from the start.
      return NextResponse.json({
        ok: true,
        agreement: agreement.status,
        alreadyPaid: quoted.tally.alreadyPaid,
        paidPlayers: quoted.tally.paidPlayers,
        paidNamed: quoted.tally.paidNamed,
        dueCents: quoted.tally.dueCents,
        dueCreditCents: quoted.tally.dueCreditCents,
      });
    }
    const holdSeconds = (cohort?.inviteHoldHours ?? 48) * 3600;
    const holdExpiresAt = new Date(Date.now() + holdSeconds * 1000);
    const holdIdByPlayer: (string | null)[] = players.map(() => null);
    if (cohort) {
      const paidSeats = sheet.status === "ok" ? paidSeatRows(sheet.snapshot, cohort.id) ?? 0 : 0;
      // Read, claim, then take the seats' turn (backlog #129). A press that
      // finds another press recording the same seat waits for it to end and
      // starts again from the read: by then the other press's row and hold
      // are there to be read, and this one is an ordinary second press. It
      // makes no second row and sends nothing. Before, two presses at the
      // same instant each read "nothing recorded yet", each made a row and
      // each sent the instructions and the coach's notice.
      const claimSeats = async () => {
        priorHolds = await readOwnLiveHolds({
          cohortId: cohort.id,
          email: String(enrollmentMeta.contactEmail),
          seatKeys: playerSeatKeys,
        });
        return holdSeatsForPayment(seatHoldStore, {
          cohortId: cohort.id,
          email: String(enrollmentMeta.contactEmail),
          kind: "etransfer",
          seatKeys: claimOrder.map((i) => playerSeatKeys[i]),
          capacityMax: cohort.capacityMax,
          paidSeats,
          expiresAt: holdExpiresAt,
          // The invitation whose link the family holds is theirs, whatever
          // email they typed: it never counts against them.
          inviteIds: claimedInviteId ? [claimedInviteId] : [],
        });
      };
      let hold = await claimSeats();
      for (let attempt = 0; hold.status === "held"; attempt++) {
        hold.seats.forEach((seat, n) => {
          const byKey = playerSeatKeys.indexOf(seat.key);
          const i = byKey >= 0 ? byKey : claimOrder[n];
          holdIdByPlayer[i] = seat.id;
          newHoldIdByPlayer[i] = priorHolds.some((prior) => prior.id === seat.id) ? null : seat.id;
        });
        unrecordedHoldIds = hold.seats.map((seat) => seat.id);
        // Every seat takes its turn (fix round 129c), one whose hold was
        // live and tied to a row before this press too. That tie does not
        // say the transfer is on record: a claim by the link ties the hold
        // to the link's invitation before anything is recorded, and so does
        // the claim of a press from another door (the family's link in one
        // tab, their dashboard in another), which this press cannot tell
        // from its own. So a second press waits for one that is recording,
        // and the turn's row then says whether the seat is recorded.
        const unrecorded = hold.seats.map((seat) => seat.id);
        const turn = await takeEtransferPress(unrecorded);
        if (turn.status === "mine") {
          pressHoldIds = turn.holdIds;
          if (turn.recorded.length > 0) {
            // The holds were read before the claim, and another press
            // recorded one of these seats after that read and gave its turn
            // back before this press asked for it. The read is out of date:
            // it says nothing was recorded, and on it this press would send
            // the instructions and the coach's notice a second time. The
            // holds are read again now the turn is this press's (nothing
            // else can record these seats while it is), and each seat the
            // other press recorded is taken as that press left it: a hold
            // that was the family's before this request, as on any second
            // press. An ordinary second press, long after the first, comes
            // through here too: its read already had the seat as recorded.
            const readAgain = await readOwnLiveHoldsOrNull({
              cohortId: cohort.id,
              email: String(enrollmentMeta.contactEmail),
              seatKeys: playerSeatKeys,
            });
            // When this second read fails (fix round 129e), what this press
            // read before its claim is kept for each of these seats, bounded
            // by its invitation's end as below. That first read may have come
            // between the other press's claim and its link, before the hold
            // had its $20: so the $20 is not taken from it, and a put-back
            // leaves the reservation the hold has. Before, the failed read
            // answered "none", and the hold went back with the claim's full
            // time and its $20 dropped.
            const tiedNow = (readAgain ?? priorHolds.map((prior) => ({ ...prior, creditAsItStands: true }))).filter(
              (now) => turn.recorded.includes(now.id) && now.kind === "etransfer" && now.invite_id
            );
            // This press's own claim has renewed each of these holds, so
            // the time read now is the renewed one. If this press fails
            // before it records, the hold goes back to the time it had
            // (fix round 129c) and never past its invitation's own end
            // (129d). The time this press read before its claim is not
            // enough: that read can be missing (it came before the other
            // press's claim, or it failed) or out of date (it came between
            // the other press's claim and its link, when the hold still had
            // the claim's full time), and the hold was then left held long
            // after its invitation ran out. So the invitation's own time is
            // read, and the earlier of the two is kept. The renewed time
            // stays only when neither is known.
            //
            // An invitation's end that has passed bounds nothing (129e), as
            // in linkSeatHold: the press that recorded the seat kept its
            // hold's own time then, and a put-back to that passed end left
            // a family who had just been told their seat was held with no
            // seat held.
            const inviteEnds = await readInviteEnds(tiedNow.map((now) => now.invite_id));
            const endStillAhead = (inviteId: string | null) => {
              const end = inviteId ? inviteEnds.get(inviteId) : null;
              return end && new Date(end).getTime() > Date.now() ? end : null;
            };
            const recordedSince = tiedNow.map((now) => ({
              ...now,
              expires_at:
                restoredHoldEnd(priorHolds.find((prior) => prior.id === now.id)?.expires_at, endStillAhead(now.invite_id)) ??
                now.expires_at,
            }));
            priorHolds = [...priorHolds.filter((prior) => !recordedSince.some((now) => now.id === prior.id)), ...recordedSince];
            for (const [i, id] of holdIdByPlayer.entries()) {
              if (id && recordedSince.some((now) => now.id === id)) newHoldIdByPlayer[i] = null;
            }
          }
        }
        // No turn to wait for, or waited twice already: on as before.
        if (turn.status !== "theirs" || attempt >= 2) break;
        if (!(await etransferPressEnded(turn.holdIds))) break;
        hold = await claimSeats();
      }
      if (hold.status === "failed") {
        await ticket.release();
        return NextResponse.json({ error: RECORDS_UNAVAILABLE_ERROR }, { status: 503 });
      }
      if (hold.status === "taken") {
        await ticket.release();
        return NextResponse.json({ error: seatHeldError(cohort, hold.by) }, { status: 409 });
      }
      if (hold.status === "held") {
        // The cohort, read again now the seats are held (fix round 96b), as
        // /api/checkout does: a Back to draft that landed since the gate
        // read it is seen here, and one that lands after this sees the hold.
        // Closed: the holds go back (one this request only renewed, as it
        // stood) with the try, before any invite row, email or Sheet write.
        const closed = await closedSinceHold({
          cohortId: cohort.id,
          // Tells a failed read from a cohort that is gone (backlog #110).
          readCohort: readCohortOrThrow,
          giveBack: async () => {
            const taken = unrecordedHoldIds;
            unrecordedHoldIds = [];
            await giveBackSeatHolds(taken, priorHolds, tiedInviteIds);
          },
          releaseTicket: () => ticket.release(),
        });
        if (closed) {
          return NextResponse.json({ error: closed.error }, { status: closed.status });
        }
      }
    }
    // Nothing is recorded yet. From here to the first recorded seat, a
    // refusal puts the holds back as they stood before this request (one it
    // took new is released, one it only renewed is as it was) and gives the
    // try back.
    const undoBeforeRecording = async () => {
      const taken = unrecordedHoldIds;
      unrecordedHoldIds = [];
      await giveBackSeatHolds(taken, priorHolds, tiedInviteIds);
      await closeUnrecordedSeats();
      await ticket.release();
    };
    // The amount again, now the seats are held (backlog #2b). If it is not
    // the one the agreement states (another payment used a $20 in between,
    // or a player was marked paid), a corrected agreement is sent and must
    // be accepted before any invite row, hold link, Sheet write,
    // instructions email or coach notice.
    const settledQuote = await quoteAll();
    if (!settledQuote.ok) {
      await undoBeforeRecording();
      return NextResponse.json({ error: settledQuote.error }, { status: settledQuote.status });
    }
    let agreementTold: string = agreement.status;
    if (settledQuote.stated !== quoted.stated) {
      const corrected = await agreementFor(settledQuote);
      agreementTold = corrected.status;
      if (corrected.status === "held") {
        await undoBeforeRecording();
        if (corrected.reason === "limit") {
          return NextResponse.json({ error: SUBMISSION_LIMIT_ERROR }, { status: 429 });
        }
        return agreementHeldResponse(corrected.reason);
      }
    }
    // Every player's seat is prepared against that amount before any is
    // recorded: the invite row (made when there is none) and the $20,
    // reserved by the player's hold before the amount is told or emailed
    // (backlog #108). A seat whose amount is no longer the agreement's stops
    // the request here: the rows it made are closed, the holds go back, the
    // try is given back, and no instructions email or coach notice has gone.
    const preparedSeats: PreparedEtransferSeat[] = [];
    {
      const preparedInviteIds: string[] = [];
      const preparedCredits = await readReservedCredits({ exceptSeats: ownSeats });
      for (const i of players.keys()) {
        const prepared = await prepareEtransferSeat({
          ...intentFor(i),
          claimedInviteIds: preparedInviteIds,
          claimedCreditBookingIds: preparedCredits,
          quotedCreditCents: settledQuote.credits[i],
          // The reservation ties the hold to the seat's row before it
          // answers, so the row is counted as one this request tied a hold
          // to from that moment (backlog #122). Before, it was counted only
          // once the seat was prepared: a seat refused at this very step
          // (its $20 went to another payment) left a renewed hold tied to
          // the new row for the cohort's whole hold time.
          ...(holdIdByPlayer[i]
            ? {
                reserveCredit: (bookingId: string, row: { id: string; expiresAt: string | null }) => {
                  tiedInviteIds.push(row.id);
                  return etransferCreditReserver(holdIdByPlayer[i] as string)(bookingId, row);
                },
              }
            : {}),
        });
        if (!prepared.ok) {
          await undoBeforeRecording();
          return NextResponse.json(
            { error: prepared.changed ? ETRANSFER_AMOUNT_CHANGED_ERROR : prepared.error },
            { status: prepared.status }
          );
        }
        preparedSeats.push(prepared.seat);
        unrecordedSeats.push(prepared.seat);
        tiedInviteIds.push(prepared.seat.invite.id);
        preparedInviteIds.push(prepared.seat.invite.id);
        if (prepared.seat.credit) preparedCredits.push(prepared.seat.credit.bookingId);
      }
    }
    const keptHoldIds: string[] = [];

    let first: Awaited<ReturnType<typeof recordEtransferIntent>> | null = null;
    let amountCents = 0;
    let creditCents = 0;
    // Each player's own outcome (backlog #102): what is still due is read
    // from these, player by player, never all-or-nothing.
    const outcomes: EtransferPlayerOutcome[] = [];
    // The account email goes once, with the first player who is not yet
    // paid (backlog #102): the page after tells a guest to check their email
    // whenever a player still owes, so it must go even when the first
    // player on the request is already paid.
    let accountNoticeSent = false;
    // Whether a player who still owes is hearing of it for the first time
    // on this request (backlog #121). A second press while every hold lasts
    // leaves this false, and the account email, like the instructions and
    // the coach's notice, is not sent again.
    let owingPlayerNotYetTold = false;
    // The account email, filled in as the players are recorded: it names
    // the players newly told on this request, and nobody else (backlog
    // #127). Before, it named the first player who still owed, so a later
    // press that added a sibling sent "…spot is on your account" about the
    // child the family had been told of already.
    const notice = {
      email: enrollmentMeta.contactEmail,
      enrollmentId: null as string | null,
      ownerId,
      cohortId,
      enrolled: {
        group: emailGroup(cohort),
        participantName: null as string | null,
        playerNames: [] as string[],
        paid: false,
      },
    };
    // The pending records this request has used, one for each player.
    const pendingRecordIds: string[] = [];
    // The players told on an earlier press, and the seats newly told on
    // this one: who an account email that failed is sent again for.
    const toldBefore: { holdId: string; name: string; enrollmentId: string | null }[] = [];
    const newlyToldHoldIds: string[] = [];
    const claimedInviteIds: string[] = [];
    // A $20 another open payment has reserved is not this transfer's to use;
    // this transfer's own earlier holds do not count against it.
    const claimedCreditBookingIds: string[] = await readReservedCredits({ exceptSeats: ownSeats });
    // The players who still owe, by name: the transfer's message names them.
    const dueNames: string[] = [];

    for (const [i, player] of players.entries()) {
      // This seat's record begins: from here its row is the sign-up's own.
      unrecordedSeats = unrecordedSeats.filter((seat) => seat !== preparedSeats[i]);
      // A second press while this player's hold lasts (backlog #121): the
      // instructions and the coach's notice went with the first.
      const alreadyTold = etransferAlreadyTold({
        priorHold: priorHolds.find((h) => h.id === holdIdByPlayer[i]) ?? null,
        invite: preparedSeats[i].invite,
        creditBookingId: preparedSeats[i].credit?.bookingId ?? null,
      });
      const result = await recordEtransferIntent({
        ...intentFor(i),
        claimedInviteIds,
        claimedCreditBookingIds,
        // The seat prepared above: its row, its amount (the agreement's) and
        // its $20, already reserved by this player's hold (backlog #108), so
        // a card checkout opened at the same instant cannot take it too.
        prepared: preparedSeats[i],
        // The hold's own end, so the email names when the spot stops being
        // held (backlog #108).
        ...(holdIdByPlayer[i] ? { holdExpiresAt: holdExpiresAt.toISOString() } : {}),
        alreadyTold,
      });
      // Refused before anything was recorded for this transfer: the try is
      // given back. A later player's refusal keeps it counted, since the
      // first player's invite and emails already went.
      if (!result.ok) {
        if (i === 0) await ticket.release();
        // The seats of the players nothing was recorded for go back: a hold
        // this request took is released, and one it only renewed (a second
        // "I've sent it") is left as it stood, with its $20. An invite row
        // this request made for a player it never began to record is closed.
        await giveBackSeatHolds(unrecordedHoldIds, priorHolds, tiedInviteIds);
        await closeUnrecordedSeats();
        // So is the row made for this player, whose record was refused
        // (backlog #122): nothing marked it as an e-transfer, so it was left
        // as an open invitation, holding a spot for the cohort's whole hold
        // time for a sign-up the family was told had failed.
        await discardPreparedEtransferSeat(preparedSeats[i]);
        return NextResponse.json({ error: result.error }, { status: result.status });
      }
      // This player's hold: given back when their seat is already paid, else
      // tied to the invite their transfer lands on, with that invite's own
      // hold time. The $20 the amount used was reserved above, before it
      // was quoted; writing it again here changes nothing.
      const holdId = holdIdByPlayer[i];
      if (holdId) {
        unrecordedHoldIds = unrecordedHoldIds.filter((id) => id !== holdId);
        if (result.alreadyPaid) {
          await releaseSeatHolds([holdId]);
        } else {
          keptHoldIds.push(holdId);
          recordedHoldIds.push(holdId);
          await linkSeatHold(holdId, {
            inviteId: result.inviteId,
            expiresAt: result.inviteExpiresAt,
            creditBookingId: result.creditBookingId,
          });
          // The row is this sign-up's now. A card checkout the family left
          // unfinished may have tied another child's hold to it (opened
          // from the same link, with that child first): that hold is tied
          // to nothing from here (backlog #122), so the row has one hold,
          // and a later refusal on this request puts that child's hold back
          // as the card checkout's own, tied to nothing.
          const cardHoldIds = priorHolds.filter((prior) => prior.kind === "card").map((prior) => prior.id);
          await untieUnfinishedCardHolds({
            cohortId,
            email: String(enrollmentMeta.contactEmail),
            inviteId: result.inviteId,
            exceptHoldId: holdId,
            cardHoldIds,
          });
          priorHolds = priorHolds.map((prior) =>
            prior.kind === "card" && prior.id !== holdId && prior.invite_id === result.inviteId
              ? { ...prior, invite_id: null }
              : prior
          );
        }
      }
      if (!result.alreadyPaid) {
        dueNames.push((player.name ?? enrollmentMeta.participantName ?? "").trim());
      }
      claimedInviteIds.push(result.inviteId);
      if (result.creditBookingId) claimedCreditBookingIds.push(result.creditBookingId);
      if (!first) first = result;
      amountCents += result.amountCents;
      creditCents += result.creditCents;
      outcomes.push({
        alreadyPaid: result.alreadyPaid,
        amountCents: result.amountCents,
        creditCents: result.creditCents,
        paidNamesPlayer: result.paidNamesPlayer,
      });

      if (!result.alreadyPaid) {
        const enrollmentId = await saveEnrollmentToSupabase({
          cohortId,
          // The block's own program, from its row (backlog #83): the
          // request's `programTitle` is never read.
          program: programTitleFor(cohort),
          location: blockLocationFor(cohort),
          participantName: player.name ?? enrollmentMeta.participantName,
          participantDob: player.dob ?? enrollmentMeta.participantDob,
          // The server's own flag (signupFacts above), never the request's.
          isMinor: facts.minors[i] === true,
          contactEmail: enrollmentMeta.contactEmail,
          contactPhone: enrollmentMeta.contactPhone,
          guardianName: guardian.guardianName,
          guardianEmail: guardian.guardianEmail,
          guardianPhone: guardian.guardianPhone,
          consentSignedName: enrollmentMeta.consentSignedName,
          consentAgreedAt: consent.consentAgreedAt,
          waiverVersion: consent.waiverVersion,
          status: "pending",
          userId: ownerId,
          // One pending record for each child and block (backlog #129): a
          // press that finds this child's is the same sign-up, and saves no
          // second. Before, every press saved one more.
          onePerChild: { except: pendingRecordIds },
        });
        if (enrollmentId) pendingRecordIds.push(enrollmentId);
        const name = (player.name ?? enrollmentMeta.participantName ?? "").trim();
        if (alreadyTold && holdId) toldBefore.push({ holdId, name, enrollmentId });
        if (!alreadyTold) {
          if (holdId) newlyToldHoldIds.push(holdId);
          if (!owingPlayerNotYetTold) {
            notice.enrollmentId = enrollmentId;
            notice.enrolled.participantName = name || null;
          }
          if (name) notice.enrolled.playerNames.push(name);
          owingPlayerNotYetTold = true;
        }
        if (!accountNoticeSent) {
          accountNoticeSent = true;
          // A new email gets the set-up email (owner, 2026-10-12); an
          // existing, activated account gets "Your spot is on your account"
          // with the dashboard link (H5). The e-transfer instructions
          // themselves went out in recordEtransferIntent. One account email
          // per cohort, whatever is retried. After the response (#84), so
          // its timing never says whether the email has an account. By then
          // every player on the request has been recorded, so it reads who
          // is newly told: a second press for the same players sends nothing
          // (backlog #121), and one that adds a player names that player.
          // An account email the mail service refused is sent again by a
          // later press (backlog #129): the refusal is kept against the
          // seats it was for, and the press that takes it sends it, naming
          // those players. Before, the button never sent it again while the
          // hold lasted. One that went leaves nothing to take, so it is
          // never sent twice.
          //
          // The taking and the sending are one piece of work. Next starts
          // every `after` callback at the same time, so as two callbacks the
          // second read "nobody newly told" before the first had taken the
          // refusal: the refusal was taken and nothing was sent, for good.
          after(async () => {
            const owed = await takeFailedAccountEmails(toldBefore.map((told) => told.holdId));
            const again = toldBefore.filter((told) => owed.includes(told.holdId));
            if (again.length > 0) {
              if (!owingPlayerNotYetTold) {
                notice.enrollmentId = again[0].enrollmentId;
                notice.enrolled.participantName = again[0].name || null;
              }
              for (const told of again) {
                if (told.name && !notice.enrolled.playerNames.includes(told.name)) notice.enrolled.playerNames.push(told.name);
              }
            }
            // Nobody newly told, and no account email owed: nothing goes.
            if (!owingPlayerNotYetTold && again.length === 0) return;
            // If it is refused it is kept, against the seats newly told and
            // the seats it was owed for.
            const againSeats = again.map((told) => told.holdId);
            await notifyEnrollmentAccount(notice).then(
              () => clearAccountEmailFailed(newlyToldHoldIds),
              async (err) => {
                console.error("Activation link after e-transfer intent failed (non-blocking):", err);
                await noteAccountEmailFailed([...newlyToldHoldIds, ...againSeats]);
              }
            );
          });
        }
      }
    }

    // Per player (backlog #102): who is already paid, and what the others
    // still owe. `alreadyPaid` stays "every player is paid".
    const tally = etransferTally(outcomes);
    const alreadyPaid = tally.alreadyPaid;
    if (!alreadyPaid) {
      // Flips every pending row for this cohort + email, so all the players
      // on one transfer move together.
      await setEnrollmentStatusByEmail({
        cohortId,
        email: enrollmentMeta.contactEmail,
        from: ["pending"],
        to: "pending_etransfer",
      });
    }

    // The message names the players still due (backlog #87): it used to be
    // the first player's, who may be the one already paid.
    const dueMemo =
      dueNames.filter(Boolean).length > 0 && cohort
        ? etransferMemo(dueNames.filter(Boolean).join(" + "), cohort.label)
        : null;

    const res = NextResponse.json({
      ok: true,
      // Whether the agreement email went, was skipped with no email key, or
      // was not needed ("none": every player is paid).
      agreement: agreementTold,
      alreadyPaid,
      amountCents,
      creditCents,
      // One entry per player, in the order sent, and what the players not
      // yet paid still owe: the page after shows only that.
      paidPlayers: tally.paidPlayers,
      paidNamed: tally.paidNamed,
      dueCents: tally.dueCents,
      dueCreditCents: tally.dueCreditCents,
      recipientEmail: first?.ok ? first.recipientEmail : "",
      memo: dueMemo ?? (first?.ok ? first.memo : ""),
    });
    if (keptHoldIds.length > 0) {
      // The group cards show the seats as taken now; and this browser's own
      // sign-up page does not count the family's held spots against them.
      revalidateCohortPages();
      res.cookies.set(
        seatHoldCookie(cohortId, keptHoldIds, {
          secure: process.env.NODE_ENV === "production",
          maxAgeSeconds: holdSeconds,
        })
      );
    }
    return res;
  } catch (err) {
    await giveBackSeatHolds(unrecordedHoldIds, priorHolds, tiedInviteIds);
    // An invite row this request made and never began to record is closed.
    await closeUnrecordedSeats();
    console.error("E-transfer enroll API error:", err);
    return NextResponse.json({ error: "Couldn't record your e-transfer." }, { status: 500 });
  } finally {
    await giveBackEtransferPress(pressHoldIds, recordedHoldIds);
  }
}
