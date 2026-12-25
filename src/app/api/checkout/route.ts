import { NextRequest, NextResponse } from "next/server";
import { CARD_PAYMENT_UNAVAILABLE, cardPaymentIsLive, createCheckoutSession, paymentRail } from "@/lib/payments";
import { saveEnrollmentToSupabase } from "@/lib/supabase/enrollmentActions";
import { getCohortById, readCohortOrThrow } from "@/lib/cohortsDb";
import { creditsForSeats } from "@/lib/assessmentCredit";
import { findInviteRefByToken, inviteIsForPlayer } from "@/lib/cohortActions";
import {
  COHORT_FULL_ERROR,
  RECORDS_UNAVAILABLE_ERROR,
  ROW_MISMATCH_ERROR,
  approvalRefusal,
  cardRailRefusal,
  checkoutCreditParticipants,
  closedSinceHold,
  contactEmailRefusal,
  gateRefusal,
  nothingToPayRefusal,
  priceRefusal,
  requestedParticipantIds,
  resolveEnrollGate,
  rowsNotPayable,
  scrubParticipantIds,
  seatsRefuse,
} from "@/lib/enrollGate";
import { paidSeatRows, readEnrollmentSheet, seatsFromSnapshot } from "@/lib/seatCount";
import {
  CARD_HOLD_ROW_MINUTES,
  CARD_SESSION_MINUTES,
  seatHeldError,
  holdSeatsForPayment,
  seatHoldCookie,
  seatKeys,
} from "@/lib/seatHolds";
import {
  giveBackSeatHolds,
  keepEtransferHolds,
  readOwnLiveHolds,
  readReservedCredits,
  releaseCardSeatHolds,
  seatHoldStore,
  type PriorHold,
} from "@/lib/seatHoldsDb";
import { revalidateCohortPages } from "@/lib/cohortRevalidate";
import { currentUser } from "@/lib/household";
import { listParticipantsForAccount, playerIsMinor } from "@/lib/players";
import {
  blockLocationFor,
  consentKept,
  guardianKept,
  programTitleFor,
  signupFacts,
} from "@/lib/enrollServerFacts";
import { ownOrigin, pathOnly } from "@/lib/siteUrl";
import {
  checkoutInviteLink,
  enrollReturnUrls,
  inviteResumeCookie,
} from "@/lib/checkoutInvite";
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
import { SUBMISSION_LIMIT_ERROR, type SubmissionTicket } from "@/lib/submissionLimits";
import { checkAgreementLimit, checkSubmissionLimit } from "@/lib/submissionLimitsDb";
import { flipPaymentRows } from "@/lib/enrollmentSheet";
import { settleFrom } from "@/lib/stripeOutcome";
import { ROW_PROOF_ERROR, rowsWithoutProof } from "@/lib/enrollRowToken";
import {
  agreementHeldResponse,
  agreementSettingsMissing,
  ensureEnrollmentAgreement,
  routeAgreementTerms,
} from "@/lib/agreementSend";
import { agreementNames } from "@/lib/agreementNames";
import { enrollHolderName } from "@/lib/guestAccount";

// Neither type carries an under-18 flag, and the body's program title is
// not read (backlog #83): both come from the server's own records.
type CheckoutParticipant = {
  name?: string;
  participantId?: string | null;
  rowNumber?: number | null;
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
  /** Every player this payment covers (backlog #11). One payer, many seats. */
  participants?: CheckoutParticipant[];
};

export async function POST(req: NextRequest) {
  // The seats this request holds while the person pays (backlog #87): given
  // back if anything below fails before the person is sent to pay.
  let heldSeatIds: string[] = [];
  // The family's own live holds for these seats as they stood before this
  // request's claim renewed them (backlog #110): a first checkout still open
  // in another tab, or an e-transfer on its way. A request that fails gives
  // those back as they were, with their time, invitation and $20, and
  // releases only the holds it took new. Before, every failure released
  // them all, so a second try that failed cost the family the spot their
  // first one held.
  let priorHolds: PriorHold[] = [];
  // The invitation this request's claim tied a hold to, if any: a hold it
  // only renewed is put back while it still stands there (backlog #122).
  let tiedInviteIds: string[] = [];
  try {
    // The size cap the other public forms have (safety review).
    const raw = await req.text();
    if (bodyTooLarge(raw, req.headers.get("content-length"))) {
      return NextResponse.json({ error: REQUEST_TOO_LARGE }, { status: 400 });
    }
    const body = JSON.parse(raw);
    // Bot protection (backlog #84, the same check as the other public forms).
    // A tripped check creates nothing and answers a plain refusal the wizard
    // shows (safety review), never a success-shaped answer.
    const verdict = checkBot(body);
    if (verdict.bot) {
      logBotDrop("checkout", verdict.reason);
      return NextResponse.json({ error: BOT_REFUSAL_ERROR }, { status: 400 });
    }
    const {
      cohortId,
      inviteToken,
      enrollmentRowNumber,
      rowToken,
      enrollmentMeta,
    }: {
      cohortId: string;
      inviteToken?: string;
      enrollmentRowNumber: number;
      /** The enroll step's proof that this browser saved the rows (backlog #108). */
      rowToken?: string;
      enrollmentMeta?: EnrollmentMeta;
    } = body;

    if (!cohortId || enrollmentRowNumber == null) {
      return NextResponse.json(
        { error: "Missing required fields." },
        { status: 400 }
      );
    }
    // No more players than one household holds, the most the wizard can send.
    if (tooManyPlayers(enrollmentMeta?.participants)) {
      return NextResponse.json({ error: REQUEST_TOO_LARGE }, { status: 400 });
    }
    // A players list with an entry that is no player (`[null]`): a plain 400
    // here, before anything reads it.
    if (unreadablePlayers(enrollmentMeta?.participants)) {
      return NextResponse.json({ error: FIELD_MESSAGES.playerNameMissing }, { status: 400 });
    }
    // A web address typed as a name (backlog #83): refused before any row.
    const nameRefused = namesRefusal(signupTypedNames(enrollmentMeta));
    if (nameRefused) {
      return NextResponse.json({ error: nameRefused }, { status: 400 });
    }
    // The same format check as every other form (backlog #84), before any
    // row, credit or Stripe session. A body with no contact email saves no
    // enrollment row; it also owns no Sheet row, so it is refused below once
    // the Sheet is read (rowsNotPayable).
    const typedEmail = String(enrollmentMeta?.contactEmail ?? "").trim();
    if (typedEmail && !isValidEmail(typedEmail)) {
      return NextResponse.json({ error: INVALID_EMAIL_ERROR }, { status: 400 });
    }

    // Backlog #84: in production, no Stripe key means no checkout — a plain
    // line and a 503 before any row, credit or session exists. Mock mode
    // (no key) runs only outside production, and its rows are test rows.
    const rail = paymentRail();
    if (rail === "refuse") {
      return NextResponse.json({ error: CARD_PAYMENT_UNAVAILABLE }, { status: 503 });
    }

    // The server's price is the only one: whatever the browser sent is never
    // read, and a cohort with no price is refused below (priceRefusal).
    const cohort = await getCohortById(cohortId);
    const seatCents = cohort?.priceCents ?? 0;

    // Backlog #38: the enroll page's gate, run again here before anything is
    // created. A cohort the page would not render is a 404; a private cohort
    // needs an invite in this cohort that can still be paid (or, tier-gated,
    // a signed-in player inside its level band) — else 403, no Stripe session.
    // Audit M27: a tier-gated private cohort admits by the level of each
    // player this payment covers, not the holder's own.
    const gate = await resolveEnrollGate(cohort, inviteToken, {
      payable: true,
      participantIds: requestedParticipantIds(enrollmentMeta?.participants),
    });
    const refused = gateRefusal(gate);
    if (refused) {
      return NextResponse.json({ error: refused.error }, { status: refused.status });
    }
    // A public cohort in a by-approval group (High Performance) takes no
    // walk-in: the page shows ApprovalGate, and this route refuses the same
    // request before a Stripe session exists. An invitee holding the link
    // walks through, exactly as on the page.
    const byApproval = approvalRefusal(cohort, gate);
    if (byApproval) {
      return NextResponse.json({ error: byApproval.error }, { status: byApproval.status });
    }
    // A cohort whose price is zero or missing takes no payment (safety
    // review): refused before any row, credit, coupon or Stripe session.
    const noPrice = priceRefusal(cohort);
    if (noPrice) {
      return NextResponse.json({ error: noPrice.error }, { status: noPrice.status });
    }
    // An e-transfer block takes no card while card payments are not live
    // (backlog #102): refused before any row, credit, coupon or Stripe
    // session, from the block as stored and the server's own payment
    // settings. Nothing in the request can switch it off.
    const etransferOnly = cardRailRefusal(cohort, cardPaymentIsLive());
    if (etransferOnly) {
      return NextResponse.json({ error: etransferOnly.error }, { status: etransferOnly.status });
    }

    // Every player this payment covers. A body without the household field is
    // a single-player enrollment — one seat, exactly as before.
    const sent: CheckoutParticipant[] =
      enrollmentMeta?.participants && enrollmentMeta.participants.length > 0
        ? enrollmentMeta.participants
        : [
            {
              name: enrollmentMeta?.participantName,
              dob: enrollmentMeta?.participantDob,
              rowNumber: enrollmentRowNumber,
            },
          ];
    // Backlog #38: a participant id is only kept when it belongs to the
    // signed-in account (the household rule); a signed-out caller names
    // nobody. Runs before the credit lookup and before Stripe metadata.
    const signedIn = await currentUser();
    // Audit H5: a signed-in caller enrolls under the account's own address.
    // The rows save with the session as owner, so a body naming another
    // address would hand that address's history to this account — 400,
    // before any row, credit or Stripe session. A body with no contact
    // email has nothing to compare here; the row check below refuses it.
    const mismatch = contactEmailRefusal(signedIn, enrollmentMeta?.contactEmail);
    if (mismatch) {
      return NextResponse.json({ error: mismatch.error }, { status: mismatch.status });
    }
    // Repeated submissions (backlog #84): counted once the fields, the gate
    // and the contact check pass, before the records are read or any row,
    // credit, coupon or Stripe session exists. A refusal of the route's own
    // below (records unreachable, a full cohort, a declined invite) gives the
    // try back. A row number that is not the payer's own does not: that try
    // stays counted, so a script holding a family's email cannot walk the
    // row numbers for free.
    const ticket = await checkSubmissionLimit(req, "checkout", typedEmail);
    if (!ticket.allowed) {
      return NextResponse.json({ error: SUBMISSION_LIMIT_ERROR }, { status: 429 });
    }
    const onFile = signedIn
      ? new Map(
          (
            await listParticipantsForAccount(signedIn.id).catch((err) => {
              console.error(
                "Participant ownership lookup failed; participant ids dropped (non-blocking):",
                err
              );
              return [];
            })
          ).map((p) => [p.id, p])
        )
      : null;
    const owned = onFile ? new Set(onFile.keys()) : null;
    const players = scrubParticipantIds(sent, owned);
    // Backlog #83, #16: the server's own reading of who is paying for whom,
    // before any row, credit, hold or Stripe session. Under 18 is the
    // player's age band on file and the date of birth, never a flag in the
    // request; and the sign-up page's age check runs again here (the same
    // function), so a request sent past the page is stopped with the line
    // the page shows. That refusal gives the try back.
    const facts = signupFacts({
      cohort,
      signedIn: Boolean(signedIn),
      players: players.map((p) => {
        const record = p.participantId ? onFile?.get(p.participantId) : undefined;
        return {
          name: p.name ?? enrollmentMeta?.participantName,
          dob: p.dob ?? enrollmentMeta?.participantDob,
          onFile: record ? { ageBand: record.age_band ?? null, isMinor: playerIsMinor(record) } : null,
        };
      }),
      guardianName: enrollmentMeta?.guardianName,
    });
    if (facts.refusal) {
      await ticket.release();
      return NextResponse.json({ error: facts.refusal.error }, { status: facts.refusal.status });
    }
    // The guardian's details are kept only when the sign-up needs a guardian.
    const guardian = guardianKept(facts.needsGuardian, enrollmentMeta);
    // The names the agreement states (backlog #2b), cleaned and capped as
    // every other name on the site is: an empty or too-long one is refused
    // with the page's own line, before any email, hold or row.
    const named = agreementNames({
      players: players.map((p) => p.name ?? enrollmentMeta?.participantName),
      accountName: enrollmentMeta?.accountName,
      guardianName: guardian.guardianName,
      signedName: enrollmentMeta?.consentSignedName,
    });
    if (!named.ok) {
      await ticket.release();
      return NextResponse.json({ error: named.error }, { status: named.status });
    }
    const names = named.names;
    // The rest of the row is the server's own too: where the block trains,
    // the agreement's version and the time it was agreed to. Only whether
    // the family ticked the box is read from the request (consentKept).
    const consent = consentKept(enrollmentMeta);
    // No agreement without the family's tick (backlog #2b): a request that
    // records no consent is refused with the page's own line, before any
    // row, hold, email or Stripe session. The page always sends the tick, so
    // it is never refused here. The try is given back.
    if (!consent.consentAgreedAt) {
      await ticket.release();
      return NextResponse.json({ error: FIELD_MESSAGES.consentMissing }, { status: 400 });
    }
    // The written agreement goes before the checkout opens (backlog #2b),
    // and it names the supplier by address and phone. While either setting
    // is missing no agreement can go, so payment waits here, before any
    // hold or row: the page shows the line with "Try again".
    if (agreementSettingsMissing()) {
      await ticket.release();
      return agreementHeldResponse("settings");
    }
    // Audit H5, backlog #84: the account every row this request saves belongs
    // to — the signed-in user, else nobody. A typed email never makes a row
    // the property of the account that exists for it; the row links when the
    // address owner signs in through their own emailed link.
    const ownerId = enrollmentOwner(signedIn?.id);
    const rowNumbers = players
      .map((p) => p.rowNumber ?? null)
      .filter((n): n is number => typeof n === "number" && n > 0);

    // Backlog #108: signed out, the contact email is only typed, so the rows
    // this payment would mark paid must be shown to be this browser's own:
    // the enroll step's signed, short-lived token names them. A typed email
    // and a row number alone attach nothing. Signed in, the email is the
    // account's own and the Sheet check below is the proof. The try stays
    // counted, as for a row that is not the payer's.
    const unproven = rowsWithoutProof({
      signedIn: Boolean(signedIn),
      secret: process.env.SUPABASE_SERVICE_ROLE_KEY,
      production: process.env.NODE_ENV === "production",
      token: typeof rowToken === "string" ? rowToken : null,
      cohortId,
      email: typedEmail,
      rowNumbers: Array.from(new Set([enrollmentRowNumber, ...rowNumbers])),
      now: Date.now(),
    });
    if (unproven.length > 0) {
      return NextResponse.json({ error: ROW_PROOF_ERROR }, { status: 400 });
    }

    // Backlog #38: one read of the enrollments tab answers two questions
    // before any money moves — is there a seat for every player (the page's
    // own seat rule), and are the row numbers the browser sent the payer's
    // own (they are what the webhook marks paid): under this cohort, under
    // this checkout's contact email, and still pending (safety review: the
    // cohort alone let a stranger name another family's row). Sheets
    // unconfigured (local dev) skips both, exactly as the page skips its
    // seat check.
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
      const toVerify = Array.from(new Set([enrollmentRowNumber, ...rowNumbers]));
      const notOwn = rowsNotPayable(sheet.snapshot, {
        cohortId: cohort.id,
        email: typedEmail,
        rowNumbers: toVerify,
      });
      if (notOwn.length > 0) {
        // The try stays counted (see above): no ticket.release() here.
        return NextResponse.json({ error: ROW_MISMATCH_ERROR }, { status: 400 });
      }
    }

    // The $20 assessment credit is per player: two children assessed under one
    // parent's account bring $40 off between them. Only a signed-in account's
    // own players, by participant id (backlog #84): signed out, no credit is
    // looked up — a typed email never finds one — and the sign-up page says
    // it applies once they sign in. Which booking each seat takes is the one
    // rule every price reads (creditsForSeats, src/lib/creditRules.ts): a
    // player's own, then one linked to this account but to no player, once.
    // A $20 another open payment has reserved is not offered to this one
    // (backlog #87): two checkouts opened before either is paid used to take
    // the same $20 off. This payment's own earlier hold does not count.
    const creditFor = checkoutCreditParticipants(Boolean(signedIn), players);
    const playerSeatKeys = seatKeys(players);
    const reserved = signedIn
      ? await readReservedCredits({
          exceptSeats: { cohortId, email: typedEmail, seatKeys: playerSeatKeys },
        })
      : [];
    let decided = signedIn
      ? await creditsForSeats({ accountId: signedIn.id, seats: creditFor, claimed: reserved })
      : creditFor.map(() => null);

    // A seat the $20 covers in full takes no card payment (backlog #83),
    // and neither does a total under the card minimum of 50 cents:
    // refused here, before any hold, row or Stripe session, so Stripe is
    // never asked for $0, for a made-up amount in its place, or for a total
    // it would refuse after a pending row was saved. The holds
    // below can only drop a $20, never add one, so this is the last look
    // that is needed.
    const covered = nothingToPayRefusal(seatCents, decided.map((seat) => seat?.creditCents ?? 0));
    if (covered) {
      await ticket.release();
      return NextResponse.json({ error: covered.error }, { status: covered.status });
    }

    // Where Stripe sends the person back: this site's own address, from the
    // server's settings (backlog #83). The request's Origin and Host headers
    // and its body are never read for it.
    const origin = ownOrigin();

    // Backlog #30: Stripe gets the invite's row id, never the token, so a
    // hold that lapsed since the page loaded still settles onto its own row;
    // the cancel-return cookie only when the gate would still admit the
    // token. A declined invite is refused here (#34), before the enrollment
    // rows, the Stripe session and the mock-mode tail: no money is taken and
    // nothing can settle onto a sibling's invite through the email fallback.
    let inviteId: string | undefined;
    // The place, among the players, of the one the invitation is for.
    let invitePlayer = 0;
    let setResumeCookie = false;
    if (inviteToken && gate.lookup) {
      const lookup = gate.lookup;
      const rowByToken =
        lookup.state === "valid"
          ? null
          : await findInviteRefByToken(cohortId, inviteToken);
      const decision = checkoutInviteLink({ lookup, rowByToken });
      if (decision.kind === "refuse") {
        await ticket.release();
        return NextResponse.json(
          { error: decision.error },
          { status: decision.status }
        );
      }
      ({ inviteId, setResumeCookie } = decision);
      // The invitation is the spot of the player it names, wherever that
      // player is on the payment, or the first player's when it names
      // nobody (backlog #121, #122; the e-transfer step reads it the same
      // way). Stripe is told which player that is, by their place, and the
      // webhook settles the invitation onto that player only. One that
      // names nobody on this payment is not handed to Stripe and is tied to
      // no hold. Before #121, a second child paid for first was settled
      // onto the invited child's invitation, one seat and one payment for
      // two. Before #122, the invitation was handed to Stripe only when it
      // was the first player's: a family paying for a brother and then the
      // invited child, signed out, left the child's invitation open beside
      // their paid seat until it ran out.
      const linked = lookup.state === "valid" ? lookup.invite : rowByToken;
      if (inviteId && linked) {
        let serves = -1;
        for (const [k, player] of players.entries()) {
          if (
            await inviteIsForPlayer(
              linked,
              { participantId: player.participantId, name: player.name ?? enrollmentMeta?.participantName },
              k
            )
          ) {
            serves = k;
            break;
          }
        }
        if (serves < 0) inviteId = undefined;
        else invitePlayer = serves;
      }
    }
    // The claim ties the invitation to the hold of the first seat it is
    // asked for, so the invited player's seat is asked for first. A hold the
    // claim only renewed may stand at that invitation when this request is
    // refused (backlog #122): it is then put back as it stood.
    const claimOrder = [...players.keys()].sort(
      (a, b) => Number(Boolean(inviteId) && b === invitePlayer) - Number(Boolean(inviteId) && a === invitePlayer)
    );
    if (inviteId) tiedInviteIds = [inviteId];

    // The seat hold (backlog #87), the last check before anything is created:
    // each player's seat is held for this payment, under one lock for the
    // group, so of two people at the last seat one gets the hold and the
    // other is told here, before any money moves. The hold also reserves the
    // $20 each seat takes off; one that another payment reserved at the same
    // moment is dropped from this one. Until migration 0014 runs there is
    // nothing to claim (`off`), and the route goes on as it did. A claim
    // that errors any other way (`failed`, backlog #110) refuses the payment
    // here: the records could not be reached, so try again.
    let sessionExpiresAt: number | undefined;
    if (cohort && typedEmail) {
      const paidSeats = sheet.status === "ok" ? paidSeatRows(sheet.snapshot, cohort.id) ?? 0 : 0;
      priorHolds = await readOwnLiveHolds({
        cohortId: cohort.id,
        email: typedEmail,
        seatKeys: playerSeatKeys,
      });
      const cardUntil = new Date(Date.now() + CARD_HOLD_ROW_MINUTES * 60 * 1000);
      const hold = await holdSeatsForPayment(seatHoldStore, {
        cohortId: cohort.id,
        email: typedEmail,
        kind: "card",
        seatKeys: claimOrder.map((i) => playerSeatKeys[i]),
        creditBookingIds: claimOrder.map((i) => decided[i]?.bookingId ?? null),
        capacityMax: cohort.capacityMax,
        paidSeats,
        expiresAt: cardUntil,
        // The invitation whose link the payer holds is theirs, whatever
        // email they typed: it never counts against them, and the claim
        // ties the invited player's hold to it (the first seat asked for).
        inviteIds: inviteId ? [inviteId] : [],
      });
      if (hold.status === "failed") {
        await ticket.release();
        return NextResponse.json({ error: RECORDS_UNAVAILABLE_ERROR }, { status: 503 });
      }
      if (hold.status === "taken") {
        await ticket.release();
        return NextResponse.json({ error: seatHeldError(cohort, hold.by) }, { status: 409 });
      }
      if (hold.status === "held") {
        heldSeatIds = hold.seats.map((seat) => seat.id);
        // The cohort, read again now the seat is held (fix round 96b): a
        // Back to draft that landed since the gate read it is seen here, and
        // one that lands after this sees the hold. Closed: the holds (one
        // this request only renewed, as it stood) and the try go back, and
        // the answer is the gate's own for a closed cohort, before any row,
        // coupon or Stripe session exists.
        const closed = await closedSinceHold({
          cohortId: cohort.id,
          // Tells a failed read from a cohort that is gone (backlog #110).
          readCohort: readCohortOrThrow,
          giveBack: async () => {
            const taken = heldSeatIds;
            heldSeatIds = [];
            await giveBackSeatHolds(taken, priorHolds, tiedInviteIds);
          },
          releaseTicket: () => ticket.release(),
        });
        if (closed) {
          return NextResponse.json({ error: closed.error }, { status: closed.status });
        }
        // A hold the claim renewed from the family's e-transfer is the
        // e-transfer's still (fix round 122a): it goes back to its own kind
        // and its own, later time, so a checkout the family leaves never
        // lets the seat their transfer waits on run out after 35 minutes.
        // A refusal below still puts every renewed hold back as it stood.
        await keepEtransferHolds(heldSeatIds, priorHolds, cardUntil);
        // The invited player's hold stands for the invitation from this
        // moment: the claim itself ties the two (backlog #108), so the spot
        // is counted once while they pay, with no second write to wait on
        // or to fail.
        // Each player's own seat, by its key, else by the place it was
        // asked for in.
        const seatOf = (i: number) =>
          hold.seats.find((seat) => seat.key === playerSeatKeys[i]) ?? hold.seats[claimOrder.indexOf(i)];
        decided = decided.map((seat, i) =>
          seat && seatOf(i)?.creditBookingId === seat.bookingId ? seat : null
        );
        // Stripe closes the checkout a minute after the stated time, before
        // the hold itself runs out.
        if (rail === "stripe") sessionExpiresAt = Math.floor(Date.now() / 1000) + CARD_SESSION_MINUTES * 60;
      }
    }
    const credits = decided.flatMap((seat, i) =>
      seat
        ? [{ rowNumber: players[i].rowNumber ?? null, bookingId: seat.bookingId, cents: seat.creditCents }]
        : []
    );
    const credit = credits[0] ?? null;
    // The block's own program, from its row (backlog #83): the request's
    // `programTitle` is never read.
    const programTitle = programTitleFor(cohort);

    // The written agreement, before the family is sent to pay (backlog #2b):
    // one per sign-up, to the account holder, with the block's own terms and
    // the total as this checkout will charge it (the $20s are final once the
    // seats are held). Only when the mail service accepted it (or it was
    // accepted for this sign-up before) does the route go on to the rows and
    // the checkout. Refused, the seats go back as on any failure here (one
    // this request only renewed, as it stood), the try is given back, and
    // the page holds the payment step with "Try again".
    // An agreement that is about to go is counted against the agreement's
    // own day's budget, the one the e-transfer route counts in, so the two
    // ways to pay share one bound on the emails an address can cause. One
    // that then did not go is given back; a sign-up whose agreement was
    // accepted before sends nothing and counts nothing.
    if (cohort) {
      const counted: { ticket: SubmissionTicket | null } = { ticket: null };
      const agreement = await ensureEnrollmentAgreement({
        cohort,
        to: typedEmail,
        terms: routeAgreementTerms({
          cohort,
          players: names.players,
          holderName: enrollHolderName({ accountName: names.accountName, guardianName: names.guardianName }),
          holderEmail: typedEmail,
          guardianName: names.guardianName,
          signedName: names.signedName,
          creditCents: credits.reduce((sum, c) => sum + Math.min(c.cents, seatCents), 0),
        }),
        countSend: async () => {
          counted.ticket = await checkAgreementLimit(req, typedEmail);
          return counted.ticket.allowed;
        },
      });
      if (agreement.status === "held") {
        await counted.ticket?.release();
        const taken = heldSeatIds;
        heldSeatIds = [];
        await giveBackSeatHolds(taken, priorHolds, tiedInviteIds);
        // Over the agreement's day's budget this is the limits' own line (429).
        await ticket.release();
        return agreementHeldResponse(agreement.reason);
      }
    }

    const { successUrl, cancelUrl } = enrollReturnUrls({
      origin,
      cohortId,
      enrollmentRowNumber,
      playerCount: players.length,
      // The success flag means "this payment settles onto an invite row", so
      // it follows the id Stripe is given, not the token the body sent (#34):
      // a token that matched nothing, or a declined invite, no longer reports
      // itself as an invited enrollment.
      hasInvite: Boolean(inviteId),
    });

    // Save to Supabase — one enrollment row per player (fire-and-forget on
    // error so it never breaks checkout).
    let supabaseEnrollmentId: string | null = null;
    const supabaseEnrollmentIds: string[] = [];
    if (enrollmentMeta?.contactEmail) {
      for (const [i, p] of players.entries()) {
        const id = await saveEnrollmentToSupabase({
          cohortId,
          program: programTitle,
          location: blockLocationFor(cohort),
          participantName: p.name ?? enrollmentMeta.participantName,
          participantDob: p.dob ?? enrollmentMeta.participantDob,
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
          status: rail === "mock" ? "test_paid" : "pending",
          userId: ownerId,
        });
        if (!supabaseEnrollmentId) supabaseEnrollmentId = id;
        if (id) supabaseEnrollmentIds.push(id);
      }
    }

    const { sessionUrl } = await createCheckoutSession({
      cohortId,
      programTitle,
      priceCents: seatCents,
      quantity: players.length,
      enrollmentRowNumber,
      enrollmentRowNumbers: rowNumbers,
      successUrl,
      cancelUrl,
      contactEmail: enrollmentMeta?.contactEmail,
      supabaseEnrollmentId: supabaseEnrollmentId ?? undefined,
      // Every player's row, so the webhook marks each one paid (audit M25).
      supabaseEnrollmentIds,
      // The $20 each credited seat takes off: that seat's own line carries
      // the lower price, so no coupon is made (src/lib/payments.ts).
      seatCreditCents: credits.map((c) => c.cents),
      assessmentBookingId: credit?.bookingId,
      assessmentBookingIds: credits.map((c) => c.bookingId),
      participantIds: players
        .map((p) => p.participantId ?? "")
        .filter((id): id is string => Boolean(id)),
      inviteId,
      invitePlayer,
      playerParticipantIds: players.map((p) => (p.participantId ?? "").trim() || null),
      playerCreditBookingIds: decided.map((seat) => seat?.bookingId ?? null),
      seatHoldIds: heldSeatIds,
      expiresAt: sessionExpiresAt,
    });

    if (rail === "mock") {
      // Mock mode (no Stripe key, never in production; backlog #84): no money
      // moved, so every row it writes is a test row. A test payment never
      // counts toward the seats (they count "paid" rows only), the minimum or
      // the confirmation, spends no credit (nothing is settled onto an
      // invite) and sends no account email. The rows move through the same
      // guarded flip a test payment's webhook uses (safety review): only this
      // checkout's own rows, under its cohort and contact email, and only out
      // of pending — never a row that is paid or waits on an e-transfer.
      await flipPaymentRows({
        rowNumbers: rowNumbers.length > 0 ? rowNumbers : [enrollmentRowNumber],
        cohortId,
        email: typedEmail,
        from: settleFrom("test"),
        to: "test_paid",
      });
      // A test payment holds no seat (backlog #87): the hold is given back.
      // One renewed from the family's e-transfer is the e-transfer's, and
      // stays (fix round 122a).
      await releaseCardSeatHolds(heldSeatIds);
      heldSeatIds = [];
    }

    // A test run with no Stripe key goes straight on to the page after, with
    // no payment page in between: the answer is that page's path, so the
    // person stays on the host they are on.
    const res = NextResponse.json({ sessionUrl: rail === "mock" ? pathOnly(sessionUrl) : sessionUrl });
    if (heldSeatIds.length > 0) {
      // The group cards show the seat as taken now; and this browser's own
      // sign-up page, should the person come back, does not count their own
      // held spot against them.
      revalidateCohortPages();
      res.cookies.set(
        seatHoldCookie(cohortId, heldSeatIds, {
          secure: process.env.NODE_ENV === "production",
          maxAgeSeconds: CARD_HOLD_ROW_MINUTES * 60,
        })
      );
    }
    // A cancelled Stripe checkout returns to /enroll/<cohort> with no token in
    // the URL; this httpOnly cookie lets that page re-admit the invited player.
    if (inviteToken && setResumeCookie) {
      res.cookies.set(
        inviteResumeCookie(cohortId, inviteToken, {
          secure: process.env.NODE_ENV === "production",
        })
      );
    }
    return res;
  } catch (err) {
    // Nobody was sent to pay: the seats go back, and a hold this request
    // only renewed goes back as it stood.
    await giveBackSeatHolds(heldSeatIds, priorHolds, tiedInviteIds);
    console.error("Checkout API error:", err);
    return NextResponse.json({ error: "Checkout failed." }, { status: 500 });
  }
}
