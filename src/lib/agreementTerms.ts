// The written agreement's terms, read from the block itself (backlog #2b).
//
// Ontario's Consumer Protection Act, 2002 asks for a written agreement,
// delivered before any payment is taken, and O. Reg. 17/05 s. 28 says what it
// holds. The email that carries it is built in src/lib/emailBodies.ts
// (buildEnrollmentAgreementEmail) from the terms below, and every term is
// read from the block the coach opened, the policies' own settings or the
// sign-up itself: nothing is typed here that the site states elsewhere, and
// no term is invented. What does not apply is left out (the assessment
// credit when none comes off, the club membership when the block's place is
// no club that asks for one).
//
// Pure: no database, no request, no mail. src/lib/agreementSend.ts decides
// when the email goes; src/scripts/test-agreement-email.ts pins the terms.

import type { Cohort } from "@/types/cohort";
import type { EmailGroup } from "@/lib/emailBodies";
import { CONTACT_EMAIL, OWNER_NAME } from "@/content/business";
import { CLASS_IDEA } from "@/content/bootcamp";
import { locationForCohort } from "@/content/locations";
import { COOLING_OFF_DAYS } from "@/content/policies";
import { todayIso } from "@/lib/cohortVisibility";
import { emailGroup } from "@/lib/groupForEmail";
import { perClassFigure } from "@/lib/groupBlocks";
import { cohortWhereLine } from "@/lib/locationCatalog";
import { blockMakeupWeeks, generateSessionDates, makeupWindowEnd } from "@/lib/makeup";
import { membershipAskFor } from "@/lib/membership";
import { normalizeParticipantName } from "@/lib/participantInput";
import { amountDueCents } from "@/lib/paymentTransitions";
import { formatClassHours } from "@/lib/programCatalog";
import { SITE_URL } from "@/lib/siteUrl";

/** The notice O. Reg. 17/05 s. 28 (2) asks for at the top of the agreement. It stays first. */
export const CPA_RIGHTS_NOTICE =
  "Your rights under the Consumer Protection Act, 2002 are set out in section 5 of this agreement.";

/** Section 5's heading, as the regulation gives it. */
export const CPA_RIGHTS_HEADING = "Your Rights under the Consumer Protection Act, 2002";

/**
 * Section 5: the statement from O. Reg. 17/05 s. 28 (3), word for word, one
 * entry per paragraph. It is the regulation's text. Never edit, shorten or
 * reword it (npm test compares it character by character).
 */
export const CPA_RIGHTS_STATEMENT: readonly string[] = [
  "You may cancel this agreement at any time during the period that ends ten (10) days after the later of the day you receive a written copy of the agreement and the day all the services are available. You do not need to give the supplier a reason for cancelling during this 10-day period.",
  "In addition, there are grounds that allow you to cancel this agreement. You may also have other rights, duties and remedies at law. For more information, you may contact the Ministry of Consumer and Business Services.",
  "To cancel this agreement, you must give notice of cancellation to the supplier, at the address set out in the agreement, by any means that allows you to prove the date on which you gave notice. If no address is set out in the agreement, use any address of the supplier that is on record with the Government of Ontario or the Government of Canada or is known by you.",
  "If you cancel this agreement, the supplier has fifteen (15) days to refund any payment you have made and return to you all goods delivered under a trade-in arrangement (or refund an amount equal to the trade-in allowance).",
];

/** How the family pays, as it chose on the sign-up page. */
export type AgreementPayment = "etransfer" | "card";

/** Everything the agreement states. Plain values; typed ones are escaped where they enter the HTML. */
export type AgreementTerms = {
  /** The group as its card names it, with its class days and dates. */
  group: EmailGroup;
  supplier: {
    /** The supplier by name: the person who runs Tennis Bootcamp. */
    name: string;
    /** From the server settings (BUSINESS_MAILING_ADDRESS, BUSINESS_PHONE); never typed in code. */
    address: string;
    phone: string;
    email: string;
  };
  /** Every player the sign-up covers, as typed or as on the account. */
  players: string[];
  holder: { name: string; email: string };
  /** The parent or guardian, when the sign-up needs one and it is not the holder's own name. */
  guardianName: string | null;
  /** The day the family agreed: today in Toronto, "December 8, 2026". */
  agreementDate: string;
  /** The name the family typed to sign on the sign-up page. */
  signedName: string;
  /** What the classes are, in the site's own words. */
  classIdea: string;
  /** Every class: "Saturday, January 16, 2027, 12–1pm". */
  classLines: string[];
  /** The first and last class, as dates. Null for a block with no dated class. */
  firstClass: string | null;
  lastClass: string | null;
  /** The place as the site shows it: the club, the coach's note, or that it is to be announced. */
  where: string;
  /** The most players the group takes, and the fewest it runs with. */
  groupMax: number;
  groupMin: number;
  price: {
    /** One player's price, the block's own. */
    seatCents: number;
    seats: number;
    /** How many classes the price buys; null for a block with no dated class. */
    classes: number | null;
    subtotalCents: number;
    /** The $20s that come off, in all; 0 when none applies. */
    creditCents: number;
    totalCents: number;
    /** Half the total, for the two-payment option; null when the total does not halve to the cent. */
    halfCents: number | null;
  };
  payment: {
    method: AgreementPayment;
    /** Where an e-transfer goes. */
    recipientEmail: string;
    /** An e-transfer group whose sign-up page also offers card payment. */
    cardAlso: boolean;
  };
  cancelling: {
    coolingOffDays: number;
    /** Make-up weeks after the last class; 0 means no window. */
    makeupWeeks: number;
    /** The last day a make-up can land on, as a date. Null with no window or no dated class. */
    makeupUntil: string | null;
    /** What a cancelled session the window cannot hold becomes: one class's share of the price. */
    sessionCredit: string | null;
  };
  /** The club's membership ask, only for a block at a club that asks for one. */
  membershipLine: string | null;
  links: { policies: string; waiver: string };
};

/** "Saturday, January 16, 2027" from "2027-01-16". */
export function longDate(iso: string, weekday = true): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (![y, m, d].every(Number.isFinite)) return iso;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "UTC",
    ...(weekday ? { weekday: "long" as const } : {}),
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

const tidy = (v: string | null | undefined) => (v ?? "").trim().replace(/\s+/g, " ");

/**
 * The agreement for one sign-up: the block's own dates, place, size and
 * price, the policies' cancellation rules with this block's numbers, and who
 * agreed to it. `creditCents` is the assessment credit the payment takes off
 * in all, as the route worked it out; it never exceeds the price.
 */
export function agreementTerms(input: {
  cohort: Cohort;
  players: readonly (string | null | undefined)[];
  holderName: string | null | undefined;
  holderEmail: string;
  guardianName?: string | null;
  signedName: string | null | undefined;
  creditCents: number;
  method: AgreementPayment;
  recipientEmail: string;
  /** Card payments are live and the block is an e-transfer one. */
  cardAlso?: boolean;
  supplier: { address: string; phone: string };
  now?: Date;
}): AgreementTerms {
  const { cohort } = input;
  const players = input.players.map(tidy).filter(Boolean);
  const seats = Math.max(1, players.length);
  const dated = generateSessionDates(cohort.startDate, cohort.weeks, cohort.sessions);
  const figure = perClassFigure(cohort);
  const subtotalCents = cohort.priceCents * seats;
  const creditCents = Math.max(0, Math.min(Math.round(input.creditCents), subtotalCents));
  const totalCents = amountDueCents(subtotalCents, creditCents);
  const makeupWeeks = blockMakeupWeeks(cohort);
  const signedName = tidy(input.signedName);
  const holderName = tidy(input.holderName) || signedName;
  const guardianName = tidy(input.guardianName);

  return {
    group: emailGroup(cohort),
    supplier: {
      name: OWNER_NAME,
      address: tidy(input.supplier.address),
      phone: tidy(input.supplier.phone),
      email: CONTACT_EMAIL,
    },
    players,
    holder: { name: holderName, email: input.holderEmail.trim() },
    guardianName: guardianName && guardianName.toLowerCase() !== holderName.toLowerCase() ? guardianName : null,
    agreementDate: longDate(todayIso(input.now ?? new Date()), false),
    signedName,
    classIdea: CLASS_IDEA,
    classLines: dated.map((s) => `${longDate(s.date)}, ${formatClassHours(s.start, s.end)}`),
    firstClass: dated.length > 0 ? longDate(dated[0].date) : null,
    lastClass: dated.length > 0 ? longDate(dated[dated.length - 1].date) : null,
    where: cohortWhereLine(cohort),
    groupMax: cohort.capacityMax,
    groupMin: cohort.capacityMin,
    price: {
      seatCents: cohort.priceCents,
      seats,
      classes: figure ? figure.classes : null,
      subtotalCents,
      creditCents,
      totalCents,
      halfCents: totalCents > 0 && totalCents % 2 === 0 ? totalCents / 2 : null,
    },
    payment: {
      method: input.method,
      recipientEmail: input.recipientEmail,
      cardAlso: input.method === "etransfer" && input.cardAlso === true,
    },
    cancelling: {
      coolingOffDays: COOLING_OFF_DAYS,
      makeupWeeks,
      makeupUntil:
        makeupWeeks > 0 && dated.length > 0
          ? longDate(
              makeupWindowEnd({
                startDate: cohort.startDate,
                weeks: cohort.weeks,
                slots: cohort.sessions,
                makeupMaxWeeks: makeupWeeks,
              })
            )
          : null,
      sessionCredit: figure ? figure.amount : null,
    },
    membershipLine: membershipAskFor(locationForCohort(cohort)),
    links: { policies: `${SITE_URL}/legal/refund-policy`, waiver: `${SITE_URL}/legal/waiver` },
  };
}

/**
 * What makes a sign-up the same sign-up (agreementSend.ts sends one
 * agreement for each): the block, the account holder's address, the players
 * and the terms the agreement states. The same family signing the same
 * players up on the same terms is one sign-up, however often the page is
 * sent; a change of dates, price or total is a new agreement, because the
 * first one would no longer be true. How the family pays is left out: an
 * e-transfer group that also takes cards says so in the one agreement.
 */
export function agreementSignupKey(cohort: Cohort, terms: AgreementTerms): string {
  return JSON.stringify([
    cohort.id,
    terms.holder.email.toLowerCase(),
    // The names the agreement states: a family that corrects the holder's
    // name, the guardian's or the signature gets a new agreement that is true.
    normalizeParticipantName(terms.holder.name),
    normalizeParticipantName(terms.guardianName ?? ""),
    normalizeParticipantName(terms.signedName),
    terms.players.map((p) => normalizeParticipantName(p)).sort(),
    terms.classLines,
    terms.where,
    terms.groupMin,
    terms.groupMax,
    terms.price.seatCents,
    terms.price.creditCents,
    terms.price.totalCents,
    terms.cancelling.makeupWeeks,
  ]);
}
