"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { OPEN_DASHBOARD_LABEL } from "@/lib/quizStatus";
import type { Cohort } from "@/types/cohort";
import type { Program, ProgramGroup } from "@/types/program";
import type { AgeBand } from "@/lib/ageBand";
import { formatCohortPrice } from "@/lib/cohorts";
import { blockFacts, perClassFigure, perClassLine } from "@/lib/groupBlocks";
import { agesChipLabel } from "@/lib/programCatalog";
import { UNSET_PLACE_NEXT_STEP, UNSET_PLACE_VALUE, placeForCohort } from "@/content/locations";
import { membershipNoteFor } from "@/lib/membership";
import { COOLING_OFF_DAYS } from "@/content/policies";
import { RIGHT_GROUP_PROMISE_SHORT } from "@/content/programs";
import { trackEvent, trackEnrollStart } from "@/lib/analytics";
import { TierRangeBadges } from "@/components/tiers";
import { ProgramPlate } from "@/components/plates/ProgramPlate";
import { artFocusForCohort } from "@/lib/plates/variant";
import { amountDueCents, etransferMemo } from "@/lib/paymentTransitions";
import { chosenCreditCents, type ReadyCredit } from "@/lib/creditRules";
import {
  WhoIsThisFor,
  useHousehold,
  householdIssues,
  signupStart,
  signupValue,
  type HouseholdValue,
  type ParticipantOption,
  type SignupWho,
} from "@/components/participants/WhoIsThisFor";
import {
  GUARDIAN_OTHER_LABEL,
  HOLDER_NAME_HINT,
  HOLDER_NAME_LABEL,
  ageBandBlock,
  asksHolderName,
  computeAge,
  dobAgeError,
  dobIssue,
  GUARDIAN_NAME_MISSING,
  signupNeedsGuardian,
  dobIsMinor,
  groupAgesLabel,
  guardianContact,
  guardianHint,
  invitedLockReasons,
  isYouthGroup,
  levelNote,
  pickedButBlockedIssue,
  postedHolderName,
  rightGroupHref,
  seatCapIssue,
  youthPreselectIds,
  type BlockedPlayer,
} from "@/lib/enrollPlayers";
import {
  saveEtransferDetails,
  amountFromAnswer,
  shouldSaveEtransferDetails,
  tabStorage,
  type EtransferDetails,
  type EtransferSettled,
} from "@/lib/etransferHandoff";
import { ETRANSFER_ALL_PAID_LINE,
  ETRANSFER_ALL_PAID_STEP_TITLE, otherPlayerLine } from "@/lib/paymentConfirmation";
import {
  AGREEMENT_BEFORE_PAYMENT_LINE,
  AGREEMENT_BUSY_LINE,
  AGREEMENT_EMAILED_LINE,
  AGREEMENT_HELD_LEAD,
  AGREEMENT_HELD_LINE,
  ETRANSFER_AMOUNT_CHANGED_ERROR,
  AGREEMENT_RETRY_LABEL,
  AGREEMENT_SENDING_STATUS,
} from "@/lib/agreementLines";
import {
  ETRANSFER_EMAILED_NOTE,
  ETRANSFER_MEMO_NOTE,
  EtransferDetailsBox,
} from "@/components/enroll/EtransferDetails";
import {
  FIELD_MESSAGES,
  emailError,
  firstIssueId,
  issuesById,
  phoneError,
  requiredError,
  withHumanFallback,
  type FieldIssue,
} from "@/lib/formValidation";
import { useFocusOnChange } from "@/lib/useFocusOnChange";
import { useBotCheck } from "@/lib/useBotCheck";
import {
  FieldError,
  FormAlert,
  HINT_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  LiveStatus,
  errorIdFor,
  fieldA11y,
  hintIdFor,
} from "@/components/ui/Input";
import { FOCUS_RING } from "@/components/ui/focus";
import { buttonClass } from "@/components/ui/Button";
import { TEXT_LINK_LIME, TEXT_LINK_MUTED, TextLink } from "@/components/ui/TextLink";
import { CreditWaitingNote } from "@/components/account/CreditWaitingNote";
import { MapLink } from "@/components/locations/LocationLine";

// ─── Constants ────────────────────────────────────────────────────────────────

const COOLING_OFF_COPY = `Cancel for any reason within ${COOLING_OFF_DAYS} days for a full refund. The ${COOLING_OFF_DAYS} days run from the later of receiving your written agreement and your first session.`;
// 0: summary  1: who is this for  2: registrant  3: consent
// (4: e-transfer instructions — only on cohorts whose payment_mode is
// 'etransfer'; card cohorts go straight to Stripe Checkout after consent,
// exactly as before.)
const CARD_STEPS = 4;
const ETRANSFER_STEPS = 5;

/** Server-derived facts for the e-transfer step (null on card cohorts). */
export type EtransferInfo = {
  recipientEmail: string;
  /** The credit the invitation reaches: fixed, since the invitation names its player. */
  creditCents: number;
  /**
   * A signed-in account's own unused credits, each with the player it is for
   * (null: whoever enrolls next). When set, the amount waits for the players
   * chosen (chosenCreditCents) and `creditCents` is not read.
   */
  ready?: ReadyCredit[] | null;
  /**
   * Card payments are live, as the server read its own payment settings
   * (cardPaymentIsLive, backlog #101). Only then does the step offer "Pay by
   * card instead": in test mode a card checkout takes no real card and books
   * nothing. Never read from anything the browser sends.
   */
  cardOffer?: boolean;
};

/**
 * The player an invitation names (migration 0007). On the signed-in
 * account that owns them the chooser locks to them; signed out, the typed
 * block starts on them and the sign-in line brings their account back.
 */
export type InvitedPlayer = {
  id: string;
  name: string | null;
  relationship: string;
  isMinor: boolean;
  ageBand: AgeBand | null;
  /** True when the signed-in account owns this player. */
  onAccount: boolean;
};

function moneyCAD(cents: number): string {
  return `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}

// ─── Utilities ────────────────────────────────────────────────────────────────

function cn(...classes: Array<string | false | undefined | null>) {
  return classes.filter(Boolean).join(" ");
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function ProgressBar({ step, total }: { step: number; total: number }) {
  const value = Math.round((step / total) * 100);
  return (
    <div
      role="progressbar"
      aria-label="Enrollment progress"
      aria-valuemin={1}
      aria-valuemax={total}
      aria-valuenow={step}
      aria-valuetext={`Step ${step} of ${total}`}
      className="h-2 w-full overflow-hidden rounded-full bg-white/10"
    >
      <div
        className="h-full rounded-full bg-[#B4E655] motion-safe:transition-all"
        style={{ width: `${Math.max(0, Math.min(100, value))}%` }}
      />
    </div>
  );
}

/** One labelled field with its problem underneath (audit M19). */
function FieldGroup({
  id,
  label,
  error,
  hint,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className={LABEL_CLASS}>
        {label}
      </label>
      {children}
      {hint && (
        <p id={hintIdFor(id)} className={HINT_CLASS}>
          {hint}
        </p>
      )}
      <FieldError fieldId={id} message={error} />
    </div>
  );
}

function TextInput({
  id,
  value,
  onChange,
  placeholder,
  type = "text",
  required,
  autoComplete,
  inputMode,
  error,
  hint = false,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  required?: boolean;
  autoComplete?: string;
  inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"];
  error?: string;
  hint?: boolean;
}) {
  return (
    <input
      id={id}
      type={type}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      required={required}
      autoComplete={autoComplete}
      inputMode={inputMode}
      className={INPUT_CLASS}
      {...fieldA11y(id, { error, hint })}
    />
  );
}

/** Field ids, so a press of Continue can focus the first problem. */
const FIELD_IDS = {
  who: "enroll-who",
  player: (key: string) => `enroll-player-${key}`,
  dob: (key: string) => `enroll-dob-${key}`,
  email: "enroll-email",
  phone: "enroll-phone",
  guardianName: "enroll-guardian-name",
  guardianEmail: "enroll-guardian-email",
  guardianPhone: "enroll-guardian-phone",
  guardianOther: "enroll-guardian-other",
  holderName: "enroll-holder-name",
  consent: "enroll-consent",
  signature: "enroll-signature",
} as const;

// ─── Form state ───────────────────────────────────────────────────────────────

/** One seat: a player, their date of birth, and where the row came from. */
export type EnrollPlayer = {
  key: string;
  name: string;
  dob: string;
  participantId: string | null;
  relationship: string;
  isMinor: boolean;
};

export type FormState = {
  participantName: string;
  participantDob: string;
  contactEmail: string;
  contactPhone: string;
  guardianName: string;
  guardianEmail: string;
  guardianPhone: string;
  /** Youth groups: "The parent or guardian is someone else" (backlog #101). */
  guardianIsOther: boolean;
  /**
   * The account holder's own name (backlog #102), asked only once the
   * guardian is someone else: until then the guardian is the holder.
   */
  holderName: string;
  consentChecked: boolean;
  consentSignedName: string;
};

const EMPTY_FORM: FormState = {
  participantName: "",
  participantDob: "",
  contactEmail: "",
  contactPhone: "",
  guardianName: "",
  guardianEmail: "",
  guardianPhone: "",
  guardianIsOther: false,
  holderName: "",
  consentChecked: false,
  consentSignedName: "",
};

/**
 * What stops step 1, one issue per field, in screen order: the chooser's own
 * (a block with no name, or nobody chosen), a chosen player who carries a
 * reason not to take a seat, then the seats left. Signed out it asks no age
 * (backlog #97): a typed player is held to the group's ages by the date of
 * birth on step 2, so the band a block's relationship assumes stops no one.
 */
export function whoStepIssues({
  value,
  signedIn,
  participants,
  disabledReasons,
  seatsRemaining,
  players,
}: {
  /** The chooser's value as it shows it: signed out, read through signupValue. */
  value: HouseholdValue;
  signedIn: boolean;
  participants: ParticipantOption[];
  disabledReasons: Record<string, string>;
  seatsRemaining: number | null;
  players: readonly EnrollPlayer[];
}): FieldIssue[] {
  const out = householdIssues(value, signedIn, participants);
  // A chosen player who carries a reason not to take a seat — a player
  // added a moment ago whose age band is outside the group, once the
  // account reloaded — stops the step here, with the reason. The
  // chooser never picks a disabled row itself; this closes the gap.
  if (signedIn) {
    for (const id of value.selectedIds) {
      const reason = disabledReasons[id];
      if (!reason) continue;
      const p = participants.find((x) => x.id === id);
      out.push({ id: FIELD_IDS.who, message: pickedButBlockedIssue(p?.name, reason) });
    }
  }
  const seats = seatCapIssue(seatsRemaining, players.length);
  if (seats) out.push({ id: FIELD_IDS.who, message: seats });
  return out;
}

// ─── Step renderers ───────────────────────────────────────────────────────────

function OrderSummary({
  cohort,
  program,
  group,
  seatsRemaining,
  creditAfterSignIn,
  creditWaitingNext,
}: {
  cohort: Cohort;
  program: Program | undefined;
  /** The group this cohort trains in: its ages are the ones its card shows. */
  group: ProgramGroup | null;
  seatsRemaining: number | null;
  /**
   * Signed out, with no credit already on the invitation (backlog #84): the
   * $20 comes off only for a signed-in account's own players.
   */
  creditAfterSignIn: boolean;
  /**
   * Signed in, with a paid assessment booked under this address while signed
   * out (safety review): it is not on the account yet, so the price says so
   * and sends the sign-in link that links it, landing back here. Null when
   * no such credit waits.
   */
  creditWaitingNext: string | null;
}) {
  const price = formatCohortPrice(cohort);
  // The block's own place (owner, 2026-11-30): the club its location note
  // names, the note as typed, or none yet. Never a default club.
  const place = placeForCohort(cohort);
  // The club-membership line names one club's season: only for a block there.
  const membership = place.kind === "club" ? membershipNoteFor(place.location) : null;
  // The dates, the class days and the ages read as the block's card reads
  // them (safety review, #85): the first class to the last, each class day
  // with its own time, and the group's own ages.
  const facts = blockFacts(cohort);
  const ages = group ? agesChipLabel([group]) : program?.ageGroup;
  // The per-class figure (backlog #86): the block's own price over its
  // classes, on the full price, before any $20 assessment credit.
  const perClass = perClassFigure(cohort);
  return (
    <div className="space-y-5">
      {/* Where, first (owner, 2026-10-12: enrollment shows the location
          first). It is the block's own (owner, 2026-11-30): a club its
          note names, with its area and map link; a place typed in the
          note, as typed; or to be announced, with when we confirm it. The
          neutral club-membership line sits under a club it describes, so a
          player sees the hint about club requirements before paying (D19,
          locked). */}
      <div>
        <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-white/60">Location</p>
          {place.kind === "club" ? (
            <div className="flex flex-wrap items-center justify-between gap-x-4">
              <div className="min-w-0 py-1">
                <p className="text-base font-semibold text-white">{place.location.name}</p>
                <p className="text-xs text-white/60">{place.location.area}</p>
              </div>
              <MapLink location={place.location} className={TEXT_LINK_LIME} />
            </div>
          ) : (
            <div className="min-w-0 py-1">
              <p className="break-words text-base font-semibold text-white">
                {place.kind === "note" ? place.text : UNSET_PLACE_VALUE}
              </p>
              {place.kind === "unset" && <p className="text-xs text-white/60">{UNSET_PLACE_NEXT_STEP}</p>}
            </div>
          )}
        </div>
        {membership && <p className="mt-2 text-xs text-white/60">{membership}</p>}
      </div>

      {/* The program's Court Plate (design specs §4.8): the strip frame,
          profiled by the cohort's band and side-picked by its id. Visual
          only; nothing below reads it. */}
      {program && (
        <div className="aspect-[3/1] w-full overflow-hidden rounded-xl border border-white/10 bg-[#061427]">
          <ProgramPlate
            plate={program.plate}
            frame="strip"
            density="compact"
            comingSoon={program.comingSoon}
            levelMin={cohort.levelMin}
            levelMax={cohort.levelMax}
            seed={cohort.id}
            focusSlot={artFocusForCohort(program, cohort)}
          />
        </div>
      )}

      {/* The group, by the name on its card ("Beginner Adult Bootcamp"),
          never the program's (backlog #88); the program's own title only
          for a block whose program runs no group cards. */}
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-[#B4E655]">
          {program?.type ?? "Program"}
        </p>
        <p className="mt-0.5 text-xl font-semibold text-white">
          {group?.name ?? program?.title ?? cohort.programId}
        </p>
        {ages && <p className="mt-0.5 text-sm text-white/60">{ages}</p>}
        <TierRangeBadges
          levelMin={cohort.levelMin}
          levelMax={cohort.levelMax}
          className="mt-2"
        />
      </div>

      <div className="border-t border-white/10" />

      {/* Schedule */}
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-3">
          <p className="text-xs text-white/60 uppercase tracking-wide font-semibold">Dates</p>
          <p className="mt-1 text-sm text-[#B4E655]">{facts.dates}</p>
          <p className="mt-0.5 text-xs text-white/60">{cohort.weeks} weeks</p>
        </div>
        <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-3">
          <p className="text-xs text-white/60 uppercase tracking-wide font-semibold">Classes</p>
          <p className="mt-1 text-sm text-[#B4E655]">{facts.days}</p>
          <p className="mt-0.5 text-xs text-white/60">
            {cohort.capacityMin}–{cohort.capacityMax} players
          </p>
        </div>
      </div>

      {/* Price + availability */}
      <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-3">
        <div className="flex items-center justify-between">
          <p className="text-sm text-white/70">Total</p>
          <p className="text-base font-semibold text-white">{price}</p>
        </div>
        {/* Under the whole price, once, small and muted, the one public
            place it shows (owner, 2026-11-17 and 2026-11-22). Tight to the
            total, with room before the note under it. No figure, no line. */}
        {perClass && (
          <p className="mb-2 mt-0.5 text-right text-xs text-white/60">{perClassLine(perClass)}</p>
        )}
        {/* A block with no price never reaches this summary: the page
            refuses it first (PriceGate, priceRefusal). */}
        {cohort.priceCents > 0 && creditWaitingNext === null && (
          <p className="mt-1 text-xs text-white/60">
            {creditAfterSignIn
              ? "Completed your $20 assessment? Sign in first, and that $20 comes off this price at payment."
              : "Completed your $20 assessment? It comes off this price automatically at payment."}
          </p>
        )}
        {cohort.priceCents > 0 && creditWaitingNext !== null && (
          <CreditWaitingNote
            page="enroll"
            next={creditWaitingNext}
            className="mt-3 border-t border-white/10 pt-3"
          />
        )}
        {seatsRemaining !== null && seatsRemaining <= 3 && (
          <p className="mt-2 text-xs font-medium text-yellow-200">
            Only {seatsRemaining} spot{seatsRemaining === 1 ? "" : "s"} left
          </p>
        )}
      </div>

      {/* Refund reassurance */}
      <p className="text-xs text-white/60">
        {COOLING_OFF_COPY}{" "}
        <Link
          href="/legal/refund-policy"
          target="_blank"
          rel="noopener noreferrer"
          className="text-[#B4E655] underline-offset-2 hover:underline"
        >
          Program Policies
        </Link>
      </p>
    </div>
  );
}

export function RegistrantStep({
  form,
  setForm,
  players,
  setPlayers,
  isMinor,
  guardianOnce,
  signedIn,
  accountEmail,
  cohortId,
  onEnterSubmit,
  errors,
  group,
  holderNameOnFile = "",
}: {
  form: FormState;
  setForm: React.Dispatch<React.SetStateAction<FormState>>;
  players: EnrollPlayer[];
  setPlayers: (next: EnrollPlayer[]) => void;
  isMinor: boolean;
  /**
   * A youth group (backlog #101): the email and phone are asked once, under
   * Account holder, and serve as the guardian's unless "The parent or
   * guardian is someone else" opens the guardian's own.
   */
  guardianOnce: boolean;
  signedIn: boolean;
  accountEmail: string;
  cohortId: string;
  onEnterSubmit: () => void;
  errors: Record<string, string>;
  group: ProgramGroup | null;
  /** Signed in: the holder's name on the account, so the field starts filled. */
  holderNameOnFile?: string;
}) {
  return (
    // An explicit action keeps the invite token out of GA's form_destination
    // (an action-less form reports the full URL); onSubmit still prevents submission.
    <form
      noValidate
      action={`/enroll/${cohortId}`}
      onSubmit={(e) => {
        e.preventDefault();
        onEnterSubmit();
      }}
      className="space-y-5"
    >
      {/* One block per player — a seat each, each its own fieldset (audit M19). */}
      <div className="space-y-4">
        <p className="text-sm font-semibold text-white">
          {players.length > 1 ? "Players" : "Player"}
        </p>
        {players.map((player) => (
          <fieldset
            key={player.key}
            // A chosen player with no name on file is flagged on the block
            // itself, which takes focus when Continue is pressed.
            id={FIELD_IDS.player(player.key)}
            tabIndex={-1}
            aria-describedby={
              errors[FIELD_IDS.player(player.key)]
                ? errorIdFor(FIELD_IDS.player(player.key))
                : undefined
            }
            className={cn(
              "space-y-3 rounded-2xl border bg-white/5 p-4",
              errors[FIELD_IDS.player(player.key)] ? "border-red-400" : "border-white/10",
              FOCUS_RING
            )}
          >
            <legend className="sr-only">{player.name || "This player"}</legend>
            <p aria-hidden="true" className="text-sm font-semibold text-[#B4E655]">
              {player.name || "This player"}
            </p>
            <FieldError
              fieldId={FIELD_IDS.player(player.key)}
              message={errors[FIELD_IDS.player(player.key)]}
            />
            <FieldGroup
              id={FIELD_IDS.dob(player.key)}
              label="Date of birth"
              error={errors[FIELD_IDS.dob(player.key)]}
              hint={group && groupAgesLabel(group) ? `This group takes ages ${groupAgesLabel(group)}.` : undefined}
            >
              <TextInput
                id={FIELD_IDS.dob(player.key)}
                type="date"
                value={player.dob}
                onChange={(v) =>
                  setPlayers(
                    players.map((p) =>
                      p.key === player.key ? { ...p, dob: v } : p
                    )
                  )
                }
                required
                error={errors[FIELD_IDS.dob(player.key)]}
                hint={Boolean(group && groupAgesLabel(group))}
              />
            </FieldGroup>
            {/* The right groups are a link away only when the problem IS the
                age: a missing or malformed date gets no detour. */}
            {errors[FIELD_IDS.dob(player.key)] &&
              group &&
              dobAgeError(group, computeAge(player.dob)) && (
                <Link href={rightGroupHref(null)} className={TEXT_LINK_LIME}>
                  See the groups for their age
                </Link>
              )}
          </fieldset>
        ))}
      </div>

      {/* Account holder — the payer, and the guardian for anyone under 18. */}
      <fieldset>
        <legend className="mb-3 text-sm font-semibold text-white">Account holder</legend>
        <div className="space-y-3">
          {/* The holder's own name (backlog #102), first in this block and
              only once "The parent or guardian is someone else" is ticked:
              the account goes in this name, and the guardian stays the
              guardian. */}
          {asksHolderName({ askOnce: guardianOnce, isMinor, other: form.guardianIsOther }) && (
            <FieldGroup
              id={FIELD_IDS.holderName}
              label={HOLDER_NAME_LABEL}
              hint={HOLDER_NAME_HINT}
              error={errors[FIELD_IDS.holderName]}
            >
              <TextInput
                id={FIELD_IDS.holderName}
                autoComplete="name"
                value={form.holderName}
                onChange={(v) => setForm((s) => ({ ...s, holderName: v }))}
                placeholder="Your full name"
                required
                error={errors[FIELD_IDS.holderName]}
                hint
              />
            </FieldGroup>
          )}
          {signedIn ? (
            <p className="rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-white/70">
              Enrolling on your account —{" "}
              <span className="font-semibold text-white">{accountEmail}</span>.
            </p>
          ) : (
            <FieldGroup id={FIELD_IDS.email} label="Email" error={errors[FIELD_IDS.email]}>
              <TextInput
                id={FIELD_IDS.email}
                type="email"
                inputMode="email"
                autoComplete="email"
                value={form.contactEmail}
                onChange={(v) => setForm((s) => ({ ...s, contactEmail: v }))}
                placeholder="email@example.com"
                required
                error={errors[FIELD_IDS.email]}
              />
            </FieldGroup>
          )}
          <FieldGroup id={FIELD_IDS.phone} label="Phone" error={errors[FIELD_IDS.phone]}>
            <TextInput
              id={FIELD_IDS.phone}
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={form.contactPhone}
              onChange={(v) => setForm((s) => ({ ...s, contactPhone: v }))}
              placeholder="(647) 555-1234"
              required
              error={errors[FIELD_IDS.phone]}
            />
          </FieldGroup>
        </div>
      </fieldset>

      {/* Guardian section — shown when any player is under 18 */}
      {isMinor && (
        <fieldset className="rounded-2xl border border-[#B4E655]/20 bg-[#B4E655]/5 px-5 py-4">
          <legend className="sr-only">Parent or guardian</legend>
          <p aria-hidden="true" className="mb-1 text-sm font-semibold text-[#B4E655]">Parent / Guardian</p>
          <p className="mb-3 text-xs text-white/70">
            {guardianOnce
              ? guardianHint(form.guardianIsOther)
              : "The guardian is the account holder and will sign the waiver for every player under 18."}
          </p>
          <div className="space-y-3">
            <FieldGroup id={FIELD_IDS.guardianName} label="Full name" error={errors[FIELD_IDS.guardianName]}>
              <TextInput
                id={FIELD_IDS.guardianName}
                autoComplete="name"
                value={form.guardianName}
                onChange={(v) => setForm((s) => ({ ...s, guardianName: v }))}
                placeholder="Guardian's full name"
                required
                error={errors[FIELD_IDS.guardianName]}
              />
            </FieldGroup>
            {/* One plain choice (backlog #101). Unticked, the email and phone
                above are the guardian's and nothing is asked twice. A native
                checkbox in a 44px card, as the waiver's is. */}
            {guardianOnce && (
              <label
                className={cn(
                  "flex min-h-[44px] cursor-pointer items-center gap-3 rounded-2xl border px-4 py-3 transition",
                  form.guardianIsOther
                    ? "border-[#B4E655]/40 bg-[#B4E655]/5"
                    : "border-white/35 bg-white/5 hover:border-white/50"
                )}
              >
                <input
                  id={FIELD_IDS.guardianOther}
                  type="checkbox"
                  checked={form.guardianIsOther}
                  onChange={(e) => {
                    const other = e.target.checked;
                    // Ticked on a signed-in account, the holder's name
                    // field above starts on the name the account has.
                    setForm((s) => ({
                      ...s,
                      guardianIsOther: other,
                      holderName: s.holderName || (other ? holderNameOnFile : ""),
                    }));
                  }}
                  className={`h-4 w-4 shrink-0 accent-[#B4E655] ${FOCUS_RING}`}
                />
                <span className="text-sm text-white/80">{GUARDIAN_OTHER_LABEL}</span>
              </label>
            )}
            {(!guardianOnce || form.guardianIsOther) && (
              <>
            <FieldGroup id={FIELD_IDS.guardianEmail} label="Email" error={errors[FIELD_IDS.guardianEmail]}>
              <TextInput
                id={FIELD_IDS.guardianEmail}
                type="email"
                inputMode="email"
                autoComplete="email"
                value={form.guardianEmail}
                onChange={(v) => setForm((s) => ({ ...s, guardianEmail: v }))}
                placeholder="guardian@example.com"
                required
                error={errors[FIELD_IDS.guardianEmail]}
              />
            </FieldGroup>
            <FieldGroup id={FIELD_IDS.guardianPhone} label="Phone" error={errors[FIELD_IDS.guardianPhone]}>
              <TextInput
                id={FIELD_IDS.guardianPhone}
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                value={form.guardianPhone}
                onChange={(v) => setForm((s) => ({ ...s, guardianPhone: v }))}
                placeholder="(647) 555-1234"
                required
                error={errors[FIELD_IDS.guardianPhone]}
              />
            </FieldGroup>
              </>
            )}
          </div>
        </fieldset>
      )}

      {/* No password is asked for here (fix round 2): a guest enrolls, and the
          set-up email after the enrollment opens their account. */}
      {/* Enables Enter-to-advance from any field; the visible CTA lives in the footer */}
      <button type="submit" className="sr-only" tabIndex={-1} aria-hidden="true">
        Continue
      </button>
    </form>
  );
}

function ConsentStep({
  form,
  setForm,
  isMinor,
  errors,
}: {
  form: FormState;
  setForm: React.Dispatch<React.SetStateAction<FormState>>;
  isMinor: boolean;
  errors: Record<string, string>;
}) {
  const signerLabel = isMinor ? "guardian" : "participant";

  return (
    <div className="space-y-6">
      <div>
        <p className="text-sm text-white/70 leading-relaxed">
          Before we can process payment, {isMinor ? "the guardian" : "you"} must read and
          agree to the Terms &amp; Liability Waiver and Program Policies.
        </p>
        <p className="mt-2 text-xs text-white/60">
          How we handle your information:{" "}
          <Link
            href="/legal/privacy"
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#B4E655] underline-offset-2 hover:underline"
          >
            Privacy Policy
          </Link>
        </p>
      </div>

      {/* Checkbox */}
      <div className="grid gap-1.5">
        <label
          className={cn(
            "flex cursor-pointer items-start gap-3 rounded-2xl border p-4 transition",
            form.consentChecked
              ? "border-[#B4E655]/40 bg-[#B4E655]/5"
              : errors[FIELD_IDS.consent]
                ? "border-red-400 bg-white/5"
                : "border-white/35 bg-white/5"
          )}
        >
          <input
            id={FIELD_IDS.consent}
            type="checkbox"
            required
            checked={form.consentChecked}
            onChange={(e) => setForm((s) => ({ ...s, consentChecked: e.target.checked }))}
            className={`mt-0.5 h-4 w-4 shrink-0 accent-[#B4E655] ${FOCUS_RING}`}
            {...fieldA11y(FIELD_IDS.consent, { error: errors[FIELD_IDS.consent] })}
          />
          <span className="text-sm text-white/80">
            I have read and agree to the{" "}
            <Link
              href="/legal/waiver"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[#B4E655] underline-offset-2 hover:underline"
            >
              Terms &amp; Liability Waiver
            </Link>{" "}
            and{" "}
            <Link
              href="/legal/refund-policy"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[#B4E655] underline-offset-2 hover:underline"
            >
              Program Policies
            </Link>
            {isMinor && (
              <span className="ml-1 text-white/70">
                (guardian agrees on behalf of the minor participant)
              </span>
            )}
          </span>
        </label>
        <FieldError fieldId={FIELD_IDS.consent} message={errors[FIELD_IDS.consent]} />
      </div>

      {/* Typed-name signature */}
      <FieldGroup
        id={FIELD_IDS.signature}
        label={`Type your full name to sign (${signerLabel})`}
        hint="By typing your name above you are providing an electronic signature."
        error={errors[FIELD_IDS.signature]}
      >
        <TextInput
          id={FIELD_IDS.signature}
          autoComplete="name"
          value={form.consentSignedName}
          onChange={(v) => setForm((s) => ({ ...s, consentSignedName: v }))}
          placeholder={`${isMinor ? "Guardian's" : "Your"} full name`}
          required
          error={errors[FIELD_IDS.signature]}
          hint
        />
      </FieldGroup>
    </div>
  );
}

/**
 * What makes the sign-up on the page the one an agreement was accepted for
 * (backlog #2b): everything the agreement names. The address, each player,
 * the account holder, the parent or guardian and the signature. A change to
 * any of them is a different agreement, so the step asks the route again
 * before it shows anything to pay with.
 */
export function agreementPageKey(input: {
  email: string;
  players: readonly { participantId?: string | null; name: string }[];
  holderName: string;
  guardianName: string;
  signedName: string;
}): string {
  const tidy = (s: string) => s.trim().replace(/\s+/g, " ");
  return JSON.stringify([
    input.email.trim().toLowerCase(),
    input.players.map((p) => [p.participantId ?? null, tidy(p.name)]),
    tidy(input.holderName),
    tidy(input.guardianName),
    tidy(input.signedName),
  ]);
}

/**
 * The line under a step's title. The payment step says the spot is held only
 * while it shows the payment details (`agreementReady`); until then, and
 * again after the amount changed, it says the true thing: nothing is held yet.
 */
/**
 * True on the payment step when nobody on the sign-up owes anything: the
 * route answered that every player is already paid, so the step has no
 * details to show. The step then offers no "I've sent the e-transfer".
 */
export function nothingLeftToPay(input: {
  etransfer: boolean;
  isLastStep: boolean;
  agreementReady: boolean;
  details: unknown | null;
}): boolean {
  return input.etransfer && input.isLastStep && input.agreementReady && input.details === null;
}

export function etransferStepSubtitle(input: {
  step: number;
  agreementReady: boolean;
  subtitles: readonly string[];
}): string {
  return input.step === ETRANSFER_STEPS - 1 && !input.agreementReady ? AGREEMENT_HELD_LEAD : input.subtitles[input.step];
}

/** The e-transfer step's amount, address and message, in the words it shows. */
export function etransferStepDetails(input: {
  /** The block: its price is one seat's. */
  cohort: Pick<Cohort, "priceCents">;
  /** How many players this transfer covers, one seat each. */
  seats: number;
  /** The assessment credit that comes off this transfer, for the players chosen. */
  creditCents: number;
  recipientEmail: string;
  memo: string;
  /**
   * Players the route answered are already paid, by name (backlog #102).
   * `seats`, `creditCents` and `memo` are then the others' alone, and the
   * line under the amount says who is paid, so the family sees why the
   * amount is smaller than the price times everyone.
   */
  paidNames?: readonly string[];
  /** Players already paid whom no paid seat names: counted, never named. */
  paidUnnamed?: number;
  /**
   * The amount still due as the route answered it. When given it is the
   * amount shown, as it stands: the page does not work it out again.
   */
  dueCents?: number;
}): EtransferDetails {
  const { cohort, seats, creditCents } = input;
  const priceCents = cohort.priceCents;
  const total = cohort.priceCents * seats;
  const due = amountDueCents(total, creditCents);
  const working =
    seats > 1 || creditCents > 0
      ? `${seats > 1 ? `${moneyCAD(priceCents)} × ${seats} players` : moneyCAD(priceCents)}${
          creditCents > 0 ? ` − ${moneyCAD(creditCents)} assessment credit` : ""
        }`
      : null;
  const paid = alreadyPaidNote(input.paidNames ?? [], input.paidUnnamed ?? 0);
  const breakdown = working && paid ? `${working}. ${paid}` : (working ?? paid);
  return {
    // The route's own figure when it gave one (backlog #102), as it stands.
    amount: `${moneyCAD(input.dueCents ?? due)} CAD`,
    breakdown,
    recipientEmail: input.recipientEmail,
    memo: input.memo,
    // Someone is already paid (backlog #88): the step and the page after add
    // the line for a family enrolling another player, signed out.
    ...(paid ? { somePaid: true as const } : {}),
  };
}

/**
 * Under the amount: whose seat is already paid for. "Already paid for Maya
 * Chen." names a player only when a paid seat names them; any other paid
 * player is counted ("Already paid for one player."). Null with nobody paid.
 */
export function alreadyPaidNote(names: readonly string[], unnamed = 0): string | null {
  const list = names.map((n) => n.trim()).filter(Boolean);
  const rest = Math.max(0, Math.floor(unnamed));
  if (rest > 0) {
    const other = list.length > 0 ? " other" : "";
    list.push(rest === 1 ? `one${other} player` : `${rest}${other} players`);
  }
  if (list.length === 0) return null;
  const who = list.length === 1 ? list[0] : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
  return `Already paid for ${who}.`;
}

/**
 * The step's details once the route has answered that some players are
 * already paid (backlog #102). The amount is the route's own figure
 * (`dueCents`), never worked out again here; its working and the message
 * cover only the players who still owe. A paid player is named only on a
 * signed-in account, where the paid seat is that account's own player;
 * signed out the page counts them and names nobody ("Already paid for one
 * player."), since a typed name is never matched to a paid seat. Null when
 * every player is paid: nothing is due, and nothing is shown or carried to
 * the page after.
 */
export function etransferDetailsStillDue(input: {
  cohort: Pick<Cohort, "priceCents" | "label">;
  /** Every player on the step, in the order the route was sent them. */
  playerNames: readonly string[];
  settled: EtransferSettled;
  recipientEmail: string;
  /** A signed-in account: only then may a paid player be named. */
  signedIn: boolean;
}): EtransferDetails | null {
  const { cohort, playerNames, settled } = input;
  const namedAt = (i: number) => input.signedIn && settled.named[i] === true;
  const owing = playerNames.filter((_, i) => settled.paid[i] !== true);
  if (owing.length === 0) return null;
  return etransferStepDetails({
    cohort,
    seats: owing.length,
    creditCents: Math.min(settled.dueCreditCents, cohort.priceCents * owing.length),
    recipientEmail: input.recipientEmail,
    memo: etransferMemo(owing.join(" + "), cohort.label),
    paidNames: playerNames.filter((_, i) => settled.paid[i] === true && namedAt(i)),
    paidUnnamed: settled.paid.filter((p, i) => p === true && !namedAt(i)).length,
    dueCents: settled.dueCents,
  });
}

export function EtransferStep({
  details,
  cardOffer,
  submitting,
  onPayByCard,
  otherLine = null,
  holdLine = null,
  agreementLine = null,
}: {
  /**
   * The line that says the written agreement was emailed (backlog #2b);
   * null when no email went (no email key, local).
   */
  agreementLine?: string | null;
  /**
   * How long the spot is held (signupHoldLine, backlog #87). Null while
   * seat holds are not set up: the step then reads as it did.
   */
  holdLine?: string | null;
  /**
   * The amount, the address and the message (etransferStepDetails). Null once
   * the route has answered that every player is already paid (backlog #102):
   * the step then says so and shows nothing to send.
   */
  details: EtransferDetails | null;
  /** Card payments are live (EtransferInfo.cardOffer): offer "Pay by card instead". */
  cardOffer: boolean;
  submitting: boolean;
  onPayByCard: () => void;
  /**
   * Signed out, the line for a family enrolling another player
   * (otherPlayerLine, backlog #88): shown while the details say some players
   * are already paid. Null signed in.
   */
  otherLine?: string | null;
}) {
  if (!details) {
    return (
      <p className="rounded-xl border border-[#B4E655]/20 bg-[#B4E655]/5 px-4 py-3 text-sm leading-relaxed text-white/80">
        {ETRANSFER_ALL_PAID_LINE}
      </p>
    );
  }
  return (
    <div className="space-y-5">
      {holdLine ? (
        <p className="text-sm leading-relaxed text-white/70">
          Send an Interac e-transfer with the details below. {holdLine} Once the
          coach confirms the transfer arrived, you&apos;re in, and the
          confirmation email follows.
        </p>
      ) : (
        <p className="text-sm leading-relaxed text-white/70">
          Send an Interac e-transfer with the details below. Your spot stays held
          until the coach confirms the transfer arrived. Once it does, you&apos;re
          in, and the confirmation email follows.
        </p>
      )}

      <EtransferDetailsBox details={details} />

      <p className="text-xs text-white/70">
        {ETRANSFER_MEMO_NOTE} {ETRANSFER_EMAILED_NOTE}
      </p>

      {agreementLine && <p className="text-xs text-white/70">{agreementLine}</p>}

      {details.somePaid && otherLine && <p className="text-sm leading-relaxed text-white/70">{otherLine}</p>}

      {/* Only while card payments are live (backlog #101): in test mode the
          checkout behind it takes no real card and books nothing. */}
      {cardOffer && (
        <button
          type="button"
          onClick={onPayByCard}
          disabled={submitting}
          className={`${TEXT_LINK_MUTED} underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:text-white/30`}
        >
          Prefer to pay by card? Pay by card instead
        </button>
      )}
    </div>
  );
}

// ─── Main wizard ──────────────────────────────────────────────────────────────

const STEP_TITLES = [
  "Review your enrollment",
  "Who is this for?",
  "Registrant details",
  "Terms & waiver",
  "Send your e-transfer",
];

const STEP_SUBTITLES = [
  "Confirm what you're signing up for before we collect your details.",
  "One seat per player. Enrolling two people takes two seats and one payment.",
  "A date of birth for each player, and where to reach you. Anyone under 18 needs a parent or guardian.",
  "Read and agree to the waiver, then sign with your full name.",
  "Your spot is held while the coach confirms the transfer arrived.",
];

export function EnrollWizard({
  cohort,
  program,
  group = null,
  seatsRemaining,
  inviteToken = null,
  initialEmail = null,
  signedIn = false,
  etransfer = null,
  eligibleParticipantIds = null,
  blocked = [],
  invited = null,
  signInHref,
  creditWaiting = false,
  signInLinkNext = "/dashboard",
  holdLine = null,
}: {
  /**
   * How long a spot is held once the visitor starts paying, as the server
   * worded it (signupHoldLine, backlog #87): under "Continue to Payment" on a
   * card group, on the e-transfer step of an e-transfer group. Null while
   * seat holds are not set up.
   */
  holdLine?: string | null;
  cohort: Cohort;
  program: Program | undefined;
  /** The group this cohort trains in (its ages), or null when none matches. */
  group?: ProgramGroup | null;
  seatsRemaining: number | null;
  inviteToken?: string | null;
  initialEmail?: string | null;
  /**
   * Signed in, as the server read it (backlog #84). Card checkout takes the
   * $20 credit off only for a signed-in account's own players, so a visitor
   * who is signed out is told it comes off once they sign in.
   */
  signedIn?: boolean;
  etransfer?: EtransferInfo | null;
  /**
   * Set when the page admitted the holder by level (audit M27): the players
   * on the account whose level is inside this cohort's band. Nobody else can
   * be picked; null means everyone on the account may be.
   */
  eligibleParticipantIds?: string[] | null;
  /** Players on the account already in this cohort, with the reason (owner, 2026-10-12). */
  blocked?: BlockedPlayer[];
  /** The player the invitation names, when it names one. */
  invited?: InvitedPlayer | null;
  /** Where "Sign in to choose your player" goes: back here, token kept. */
  signInHref: string;
  /**
   * The signed-in account has a paid assessment booked under its address
   * while signed out, not on the account yet (safety review).
   */
  creditWaiting?: boolean;
  /** Where the emailed sign-in link lands: this page, token kept. */
  signInLinkNext?: string;
}) {
  const totalSteps = etransfer ? ETRANSFER_STEPS : CARD_STEPS;
  const [step, setStep] = useState(0);
  const [form, setForm] = useState<FormState>({
    ...EMPTY_FORM,
    contactEmail: initialEmail ?? "",
  });

  // The bot check every public form runs (backlog #84): the honeypot below
  // and the fill time go with each of the three posts.
  const bot = useBotCheck();

  // Who is this for? (backlog #11) One seat per player, one payment. Signed
  // out, the typed block starts on the player an invitation names, if any.
  const household = useHousehold();
  const [start] = useState(() =>
    signupStart(invited && !invited.onAccount ? { name: invited.name, relationship: invited.relationship } : null)
  );
  const [who, setWho] = useState<HouseholdValue>(start.value);
  // Signed out, each block offers the choices its group does (backlog #97):
  // on a youth group "My child" and "Someone else", and it starts on "My
  // child". What a block shows is what the page checks and posts. Signed in,
  // the chooser lists the account's players and reads `who` as it always has.
  const youthGroup = isYouthGroup(group);
  const signup: SignupWho = { youth: youthGroup, selfKey: start.selfKey };
  const chooserValue = household.signedIn ? who : signupValue(signup, who);
  const [dobs, setDobs] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Field ids whose problems are on screen, added when Continue is pressed
  // (audit M19); the list under the button follows the same press.
  const [shown, setShown] = useState<Set<string>>(() => new Set());
  const [pressedWithGaps, setPressedWithGaps] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Continue and Back land on the new step's heading (audit M19).
  useFocusOnChange(headingRef, step);
  // The Sheet row written by /api/enroll, kept so the e-transfer step can
  // offer card checkout (or re-send) without appending a second row.
  const [saved, setSaved] = useState<{
    rowNumber: number | null;
    /** The enroll step's proof that this browser saved the rows (backlog #108). */
    rowToken: string | null;
  } | null>(null);
  // Sheet row per player, so the e-transfer step and the credit write can
  // address each seat without appending a second set of rows.
  const [savedRows, setSavedRows] = useState<Record<string, number>>({});
  // The e-transfer route's answer to "I've sent it" on who is already paid
  // and what is still due (backlog #102), for the sign-up it answered (`key`).
  const [settled, setSettled] = useState<{ key: string; answer: EtransferSettled } | null>(null);
  // The written agreement comes before payment (backlog #2b). `agreement` is
  // the sign-up the e-transfer route accepted the email for, and whether an
  // email went (false with no email key, local). `agreementHold` is on while
  // a route says the email did not go: the payment step then shows the line
  // with "Try again" and nothing to pay with.
  // `due` is the route's own answer with it: who is already paid, and what
  // the others owe, which is the agreement's total. The step shows that
  // amount from the start, for as long as the sign-up on the page is the one
  // the route answered for.
  const [agreement, setAgreement] = useState<{ key: string; emailed: boolean; due: EtransferSettled | null } | null>(null);
  const [agreementHold, setAgreementHold] = useState(false);
  // The hold's reason is another request sending the same agreement (a
  // second tab): the line then says the email is on its way.
  const [agreementBusy, setAgreementBusy] = useState(false);

  useEffect(() => {
    trackEnrollStart(cohort.id, program?.title ?? cohort.programId);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The seats this enrollment covers, derived from the chooser. Signed in
  // that's the picked participants; signed out it's the typed blocks.
  const players: EnrollPlayer[] = household.signedIn
    ? who.selectedIds.map((id) => {
        const p = household.participants.find((x) => x.id === id);
        return {
          key: id,
          name: p?.name?.trim() ?? "",
          dob: dobs[id] ?? "",
          participantId: id,
          relationship: p?.relationship ?? "self",
          isMinor: p?.isMinor === true,
        };
      })
    : chooserValue.guests
        .filter((g) => g.name.trim())
        .map((g) => ({
          key: g.key,
          name: g.name.trim(),
          dob: dobs[g.key] ?? "",
          participantId: null,
          relationship: g.relationship,
          // The blocks ask no age (backlog #97): under 18 is the typed date
          // of birth's alone, never the band a relationship assumes.
          isMinor: dobIsMinor(dobs[g.key] ?? ""),
        }));

  function setPlayers(next: EnrollPlayer[]) {
    setDobs((prev) => {
      const out = { ...prev };
      for (const p of next) out[p.key] = p.dob;
      return out;
    });
  }

  // Anyone under 18 puts the guardian block on screen and the guardian's
  // signature on the waiver. Signed out on a youth group it is there from
  // the start of step 2 (backlog #97): the group takes no one 18 or over,
  // and step 2's date-of-birth check holds every player to its ages.
  // One rule with the routes (signupNeedsGuardian, backlog #83): they keep
  // or drop the guardian's details by it, whatever a request says.
  const isMinor = signupNeedsGuardian({
    signedIn: household.signedIn,
    group,
    minors: players.map((p) => p.isMinor || ((a) => a !== null && a < 18)(computeAge(p.dob))),
  });

  // Who on the account cannot take a seat here, and why (owner, 2026-10-12):
  // already in this cohort, outside the group's ages, or not the player the
  // invitation names. The level band is the chooser's own rule (eligibleIds).
  const lockedIds = invited?.onAccount ? [invited.id] : undefined;
  const disabledReasons: Record<string, string> = {
    ...invitedLockReasons(household.participants, invited?.onAccount ? invited.id : null),
  };
  for (const b of blocked) disabledReasons[b.id] = b.reason;
  if (group) {
    for (const p of household.participants) {
      const band: AgeBand | null = p.ageBand ?? null;
      const reason = ageBandBlock(group, band);
      if (reason && !disabledReasons[p.id]) disabledReasons[p.id] = reason;
    }
  }
  // The bands the chooser's disabled rows point at, for "See the groups for their age".
  const blockedBands = group
    ? household.participants
        .filter((p) => p.ageBand && ageBandBlock(group, p.ageBand))
        .map((p) => p.ageBand as AgeBand)
    : [];

  /** Where each chosen player stands against the cohort's band, when there is something to say. */
  const levelNotes = household.signedIn
    ? who.selectedIds
        .map((id) => household.participants.find((p) => p.id === id))
        .filter((p): p is ParticipantOption => Boolean(p))
        .map((p) =>
          levelNote(
            { name: p.name?.trim() || "This player", level: p.level, selfLevel: p.selfLevel ?? null },
            { min: cohort.levelMin, max: cohort.levelMax }
          )
        )
        .filter((n): n is string => Boolean(n))
    : [];

  const contactEmail = household.signedIn
    ? household.accountEmail || form.contactEmail
    : form.contactEmail;

  // The guardian's email and phone (backlog #101): on a youth group the
  // account holder's, asked once, unless the guardian is someone else.
  const guardian = guardianContact({
    askOnce: youthGroup,
    other: form.guardianIsOther,
    holderEmail: contactEmail,
    holderPhone: form.contactPhone,
    guardianEmail: form.guardianEmail,
    guardianPhone: form.guardianPhone,
  });

  /** What stops the current step, one issue per field, in screen order. */
  function stepIssues(): FieldIssue[] {
    if (step === 1) {
      return whoStepIssues({
        value: chooserValue,
        signedIn: household.signedIn,
        participants: household.participants,
        disabledReasons,
        seatsRemaining,
        players,
      });
    }
    if (step === 2) {
      const out: FieldIssue[] = [];
      for (const p of players) {
        // A signed-in participant can have no stored name ("Unnamed player"
        // on the dashboard); /api/enroll must never get a blank name.
        if (!p.name.trim()) {
          out.push({ id: FIELD_IDS.player(p.key), message: FIELD_MESSAGES.playerNameMissing });
        }
        // None typed, not a date, or an exact age outside the group's range
        // (owner, 2026-10-12): one rule with the sign-up routes, which run
        // it again on what they are sent (dobIssue, backlog #16).
        const dob = dobIssue(group, p.dob);
        if (dob) out.push({ id: FIELD_IDS.dob(p.key), message: dob });
      }
      // The holder's own name, once the guardian is someone else (#102):
      // first in the Account holder block, so first of its problems.
      if (asksHolderName({ askOnce: youthGroup, isMinor, other: form.guardianIsOther })) {
        const hn = requiredError(form.holderName);
        if (hn) out.push({ id: FIELD_IDS.holderName, message: hn });
      }
      if (!household.signedIn) {
        const e = emailError(form.contactEmail);
        if (e) out.push({ id: FIELD_IDS.email, message: e });
      }
      const ph = phoneError(form.contactPhone);
      if (ph) out.push({ id: FIELD_IDS.phone, message: ph });
      if (isMinor) {
        const gn = requiredError(form.guardianName, GUARDIAN_NAME_MISSING);
        if (gn) out.push({ id: FIELD_IDS.guardianName, message: gn });
        // Taken from the holder's, they were checked above, where they show.
        if (!guardian.fromHolder) {
          const ge = form.guardianEmail.trim()
            ? emailError(form.guardianEmail)
            : "Add the guardian's email address.";
          if (ge) out.push({ id: FIELD_IDS.guardianEmail, message: ge });
          const gp = phoneError(form.guardianPhone);
          if (gp) out.push({ id: FIELD_IDS.guardianPhone, message: gp });
        }
      }
      return out;
    }
    if (step === 3) {
      const out: FieldIssue[] = [];
      if (!form.consentChecked) out.push({ id: FIELD_IDS.consent, message: FIELD_MESSAGES.consentMissing });
      const sn = requiredError(form.consentSignedName, FIELD_MESSAGES.signatureMissing);
      if (sn) out.push({ id: FIELD_IDS.signature, message: sn });
      return out;
    }
    return [];
  }

  const visibleIssues = stepIssues().filter((i) => shown.has(i.id));
  const errors = issuesById(visibleIssues);

  /**
   * The holder's own name: the one step 2 asked when the guardian is someone
   * else (backlog #102), else the guardian, else the first player (themselves).
   */
  const holderName = postedHolderName({
    askOnce: youthGroup,
    isMinor,
    other: form.guardianIsOther,
    holderName: form.holderName,
    guardianName: form.guardianName,
    firstPlayerName: players[0]?.name ?? "",
  });

  // Only what the server reads (backlog #83): the title, the price, each
  // under-18 flag, the place, the agreement's version and its time are the
  // server's own, so none of them is sent. `consentAgreed` is the tick.
  function enrollmentMeta() {
    const first = players[0];
    return {
      contactEmail,
      // Kept for anything still reading a single participant.
      participantName: first?.name ?? form.participantName,
      participantDob: first?.dob ?? form.participantDob,
      contactPhone: form.contactPhone,
      guardianName: isMinor ? form.guardianName : undefined,
      guardianEmail: isMinor ? guardian.email : undefined,
      guardianPhone: isMinor ? guardian.phone : undefined,
      consentSignedName: form.consentSignedName,
      // The account holder's name: the agreement email greets and names them by it.
      accountName: holderName,
      consentAgreed: form.consentChecked,
      participants: players.map((p) => ({
        name: p.name,
        participantId: p.participantId,
        dob: p.dob,
        rowNumber: savedRows[p.key] ?? null,
      })),
    };
  }

  // The sign-up the agreement email was accepted for (backlog #2b):
  // everything the agreement names. The address, the players, the account
  // holder, the parent or guardian and the signature. The e-transfer details
  // show only while this matches what is on the page; change any of them
  // and the agreement step runs again.
  const signupKey = agreementPageKey({
    email: contactEmail,
    players: players.map((p) => ({ participantId: p.participantId, name: p.name })),
    holderName,
    guardianName: isMinor ? form.guardianName : "",
    signedName: form.consentSignedName,
  });

  // Step 1 of payment: save the enrollment to Google Sheets (once).
  async function saveEnrollment(): Promise<{ rowNumber: number | null; rowToken: string | null }> {
    if (saved) return saved;
    const enrollRes = await fetch("/api/enroll", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cohortId: cohort.id,
        inviteToken: inviteToken ?? undefined,
        // One row per player.
        participants: players.map((p) => ({
          name: p.name,
          dob: p.dob,
          participantId: p.participantId,
          relationship: p.relationship,
        })),
        participantName: players[0]?.name ?? form.participantName,
        participantDob: players[0]?.dob ?? form.participantDob,
        accountName: holderName,
        contactEmail,
        contactPhone: form.contactPhone,
        guardianName: isMinor ? form.guardianName : "",
        guardianEmail: isMinor ? guardian.email : "",
        guardianPhone: isMinor ? guardian.phone : "",
        consentSignedName: form.consentSignedName,
        consentAgreed: form.consentChecked,
        ...bot.payload(),
      }),
    });
    await throwIfRefused(enrollRes);
    if (!enrollRes.ok) throw new Error("enrollment");
    const enrollData = await enrollRes.json();
    const rows: Record<string, number> = {};
    const returned: { rowNumber: number | null }[] = enrollData.participants ?? [];
    players.forEach((p, i) => {
      const n = returned[i]?.rowNumber;
      if (typeof n === "number") rows[p.key] = n;
    });
    setSavedRows(rows);
    const result = {
      rowNumber: enrollData.rowNumber ?? null,
      rowToken: typeof enrollData.rowToken === "string" ? enrollData.rowToken : null,
    };
    setSaved(result);
    return result;
  }

  // Step 2 of payment (card): create the checkout session and redirect.
  async function goToCheckout(row: { rowNumber: number | null; rowToken: string | null }) {
    const checkoutRes = await fetch("/api/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cohortId: cohort.id,
        inviteToken: inviteToken ?? undefined,
        enrollmentRowNumber: row.rowNumber,
        rowToken: row.rowToken ?? undefined,
        enrollmentMeta: enrollmentMeta(),
        ...bot.payload(),
      }),
    });
    await throwIfRefused(checkoutRes);
    if (!checkoutRes.ok) throw new Error("checkout");
    const { sessionUrl } = await checkoutRes.json();
    // Redirect to Stripe Checkout or confirmed page (mock)
    // eslint-disable-next-line react-hooks/immutability -- runs from the form's submit, never during render
    window.location.href = sessionUrl;
  }

  /**
   * A route that refused before anything was created (declined invite #34;
   * the invite gate, a full cohort or a mismatched row #38; card payment
   * unavailable, the records unreachable, or too many tries, #84) says why
   * in its JSON. Show that instead of the generic "couldn't reach payment".
   */
  async function throwIfRefused(res: Response) {
    if (res.status !== 400 && res.status !== 403 && res.status !== 409 && res.status !== 429 && res.status !== 503) return;
    const body = (await res.json().catch(() => null)) as {
      error?: string;
      agreementHeld?: unknown;
      agreementBusy?: unknown;
    } | null;
    // The agreement email did not go (backlog #2b): the payment step waits.
    // `agreementBusy`: another request is sending it right now.
    if (body?.agreementHeld === true) throw new Error(body.agreementBusy === true ? "agreement-busy" : "agreement-held");
    if (body?.error) throw new Error(`refused:${body.error}`);
  }

  function reportError(err: unknown) {
    const msg = err instanceof Error ? err.message : "";
    if (msg === "agreement-held" || msg === "agreement-busy") {
      // Its own notice with "Try again", in place of anything to pay with;
      // the next try asks the route for the agreement email again.
      setAgreementBusy(msg === "agreement-busy");
      setAgreementHold(true);
      setAgreement(null);
    } else if (msg.startsWith("refused:")) {
      // The route's own words, then the info@ fallback (voice.md, errors).
      setSubmitError(withHumanFallback(msg.slice("refused:".length)));
      // The amount changed under the agreement: the next try asks for the
      // agreement again, and the step shows the new amount only after it.
      if (msg.slice("refused:".length) === ETRANSFER_AMOUNT_CHANGED_ERROR) setAgreement(null);
    } else if (msg === "checkout") {
      setSubmitError(
        "Couldn't reach payment — please try again or email info@tennisbootcamp.ca"
      );
    } else if (msg === "etransfer") {
      setSubmitError(
        "Couldn't record your e-transfer — please try again or email info@tennisbootcamp.ca"
      );
    } else {
      setSubmitError(
        "Something went wrong — please try again or email us at info@tennisbootcamp.ca"
      );
    }
  }

  /** Card path — unchanged behaviour: save, then straight to checkout. */
  async function submit() {
    setSubmitting(true);
    setSubmitError(null);
    setAgreementHold(false);
    trackEvent("enroll_continue_to_payment", {
      cohort_id: cohort.id,
      program: program?.title ?? cohort.programId,
    });
    try {
      const row = await saveEnrollment();
      await goToCheckout(row);
    } catch (err) {
      reportError(err);
      setSubmitting(false);
    }
  }

  /** E-transfer path: save the enrollment, then show the instructions step. */
  async function continueToEtransfer() {
    setSubmitting(true);
    setSubmitError(null);
    trackEvent("enroll_continue_to_payment", {
      cohort_id: cohort.id,
      program: program?.title ?? cohort.programId,
      payment_method: "etransfer",
    });
    setAgreementHold(false);
    try {
      await saveEnrollment();
      // The payment step opens either way; it shows the details only once
      // the agreement email was accepted, and the line with "Try again"
      // while it was not.
      setStep(ETRANSFER_STEPS - 1);
      // A call that never reached the route (no connection) holds the step
      // the same way; a refusal in the route's own words is shown as said.
      await emailAgreement().catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : "";
        throw msg.startsWith("refused:") || msg.startsWith("agreement-") ? err : new Error("agreement-held");
      });
    } catch (err) {
      reportError(err);
    } finally {
      setSubmitting(false);
    }
  }

  /**
   * Ask the e-transfer route to email the written agreement (backlog #2b),
   * once for this sign-up: it records nothing else. Until it answers that
   * the email was accepted, the step shows no amount, address or message.
   */
  async function emailAgreement() {
    if (agreement?.key === signupKey) return;
    const res = await fetch("/api/enroll/etransfer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        stage: "agreement",
        cohortId: cohort.id,
        inviteToken: inviteToken ?? undefined,
        enrollmentMeta: enrollmentMeta(),
        ...bot.payload(),
      }),
    });
    await throwIfRefused(res);
    // Any other failure of this call is the agreement email not going:
    // nothing was recorded, so the step holds with "Try again". It never
    // reads as an e-transfer that could not be recorded.
    if (!res.ok) throw new Error("agreement-held");
    const answer = (await res.json().catch(() => null)) as { agreement?: unknown } | null;
    setAgreement({
      key: signupKey,
      emailed: answer?.agreement === "sent" || answer?.agreement === "already",
      // Who is already paid and what the others owe, as the route answered.
      due: amountFromAnswer(answer, players.length),
    });
  }

  /** "I've sent it": flag the invite, email the details, land on the held page. */
  async function sendEtransfer() {
    setSubmitting(true);
    setSubmitError(null);
    setAgreementHold(false);
    try {
      const row = await saveEnrollment();
      const res = await fetch("/api/enroll/etransfer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cohortId: cohort.id,
          inviteToken: inviteToken ?? undefined,
          enrollmentMeta: enrollmentMeta(),
          ...bot.payload(),
        }),
      });
      await throwIfRefused(res);
      if (!res.ok) throw new Error("etransfer");

      trackEvent("enroll_etransfer_sent", {
        cohort_id: cohort.id,
        program: program?.title ?? cohort.programId,
      });
      // The page after shows the amount, the address and the message again
      // (backlog #101), carried in this tab and never in the address below:
      // the message names the players. Signed out only, and never for a
      // seat the route says is already paid: there is nothing left to send.
      const sent = (await res.json().catch(() => null)) as { alreadyPaid?: unknown } | null;
      // Per player (backlog #102): with some players already paid, the step
      // and the page after show only what the others still owe; with every
      // player paid nothing is carried, and the page says so. The amount is
      // the answer's own (backlog #2b), so one the route corrected while
      // recording is the one carried to the page after.
      const answered = amountFromAnswer(sent, players.length);
      const allPaid = sent?.alreadyPaid === true || (answered !== null && answered.paid.every(Boolean));
      const due = allPaid ? null : answered ? detailsAfter(answered) : stepDetails;
      if (answered) setSettled({ key: signupKey, answer: answered });
      // With the flag, the page after says the agreement was emailed too.
      if (due && shouldSaveEtransferDetails({ signedIn: household.signedIn, alreadyPaid: allPaid })) {
        saveEtransferDetails(tabStorage(), cohort.id, agreement?.emailed ? { ...due, agreementEmailed: true } : due);
      }
      const params = new URLSearchParams({ etransfer: "1" });
      // A flag, never a name or an amount: the page after says nothing is
      // due and names no inbox, since no email went.
      if (allPaid) params.set("paid", "1");
      if (row.rowNumber != null) params.set("row", String(row.rowNumber));
      if (inviteToken) params.set("invite", "1");
      // eslint-disable-next-line react-hooks/immutability -- runs from the form's submit, never during render
      window.location.href = `/enroll/${cohort.id}/confirmed?${params.toString()}`;
    } catch (err) {
      reportError(err);
      setSubmitting(false);
    }
  }

  // Continue is always enabled (audit M19): pressing it with gaps shows each
  // problem by its field, lists them under the button and focuses the first.
  async function next() {
    if (submitting) return;
    const found = stepIssues();
    if (found.length > 0) {
      setShown((s) => {
        const out = new Set(s);
        for (const i of found) out.add(i.id);
        return out;
      });
      setPressedWithGaps(true);
      const id = firstIssueId(found);
      if (id) requestAnimationFrame(() => document.getElementById(id)?.focus());
      return;
    }
    setPressedWithGaps(false);
    if (etransfer) {
      if (step === CARD_STEPS - 1) void continueToEtransfer();
      // The agreement email has not been accepted yet: "Try again" asks for
      // it again, and the details stay off the page until it is.
      else if (step === ETRANSFER_STEPS - 1 && !agreementReady) void continueToEtransfer();
      else if (step === ETRANSFER_STEPS - 1 && nothingDue) return;
      else if (step === ETRANSFER_STEPS - 1) void sendEtransfer();
      else setStep((s) => s + 1);
      return;
    }
    if (step < CARD_STEPS - 1) {
      setStep((s) => s + 1);
    } else {
      void submit();
    }
  }

  const seatCount = Math.max(1, players.length);
  // The $20 that comes off an e-transfer (safety review): an account's own
  // credit waits for the players chosen and follows the payment routes' rule;
  // an invitation's is the one it reaches.
  const etransferCreditCents = !etransfer
    ? 0
    : etransfer.ready
      ? chosenCreditCents({
          ready: etransfer.ready,
          seats: players.map((p) => p.participantId),
          priceCents: cohort.priceCents,
        })
      : etransfer.creditCents;

  function back() {
    setPressedWithGaps(false);
    setAgreementHold(false);
    setStep((s) => Math.max(s - 1, 0));
  }

  // The e-transfer details may show: the agreement email was accepted for
  // the sign-up as it stands on the page, and no route has since said it
  // did not go.
  const agreementReady = agreement?.key === signupKey && !agreementHold;

  const isLastStep = step === totalSteps - 1;
  const isConsentStep = step === CARD_STEPS - 1;
  const memo = etransferMemo(
    players.map((p) => p.name).filter(Boolean).join(" + ") || form.participantName,
    cohort.label
  );

  const etransferDetails = etransferStepDetails({
    cohort,
    seats: seatCount,
    creditCents: etransferCreditCents,
    recipientEmail: etransfer?.recipientEmail ?? "",
    memo,
  });
  /** What is still due once the route answered who is already paid; null when nobody owes. */
  function detailsAfter(answer: EtransferSettled): EtransferDetails | null {
    return etransferDetailsStillDue({
      cohort,
      playerNames: players.map((p) => p.name),
      settled: answer,
      recipientEmail: etransfer?.recipientEmail ?? "",
      signedIn: household.signedIn,
    });
  }
  // The step follows the route's answer for the sign-up on the page: the one
  // "I've sent it" gave, else the agreement step's (the total the emailed
  // agreement states, less anyone already paid). Change the household and
  // neither answer is for this sign-up any more: the step is back to its own
  // working until the route answers again.
  const routeAnswer =
    settled?.key === signupKey ? settled.answer : agreement?.key === signupKey ? agreement.due : null;
  const stepDetails = routeAnswer ? detailsAfter(routeAnswer) : etransferDetails;
  // Every player on the sign-up is already paid: the step says so, shows no
  // amount, and ends with the link to the dashboard. There is nothing to
  // send, so no "I've sent the e-transfer".
  const nothingDue = nothingLeftToPay({ etransfer: Boolean(etransfer), isLastStep, agreementReady, details: stepDetails });

  // No arrow after a button's words (backlog #88), as on the dashboard since
  // #105: "I've sent the e-transfer" fits one line on a phone.
  let ctaLabel: string;
  if (submitting) {
    ctaLabel = etransfer && isLastStep ? "Sending…" : etransfer && isConsentStep ? "Saving…" : "Redirecting…";
  } else if (agreementHold || (etransfer && isLastStep && !agreementReady)) {
    ctaLabel = AGREEMENT_RETRY_LABEL;
  } else if (etransfer && isLastStep) {
    ctaLabel = "I've sent the e-transfer";
  } else if (isConsentStep) {
    ctaLabel = "Continue to Payment";
  } else {
    ctaLabel = "Continue";
  }

  const whoIntro = invited?.onAccount
    ? `This invitation is for ${invited.name?.trim() || "one player"}. Their seat is picked for you.`
    : invited && !household.signedIn
      ? `This invitation is for ${invited.name?.trim() || "one player"}. Have an account? Sign in below to choose from your players.`
      : eligibleParticipantIds
        ? "This group is for players inside its level band. Every player takes their own seat."
        : "Every player takes their own seat. Add everyone now and pay once.";

  return (
    <main className="min-h-screen bg-[#061427] text-white">
      <div className="mx-auto max-w-2xl px-6 py-10 md:py-14">
        {/* Top bar */}
        <div className="mb-8 flex items-center justify-between">
          <TextLink href={`/programs/${program?.slug ?? cohort.programId}`}>
            ← Back to program
          </TextLink>
          <p className="text-sm text-white/70" aria-hidden="true">
            Step {step + 1} of {totalSteps}
          </p>
        </div>

        <div className="rounded-3xl border border-white/10 bg-white/5 p-6 md:p-8">
          {/* Header: the group by its card's name on every step (backlog
              #88), never the coach's block label. */}
          <div className="mb-4">
            <div className="text-xs font-semibold uppercase tracking-wide text-[#B4E655]">
              {group?.name ?? program?.title ?? cohort.programId}
            </div>
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="mt-2 text-2xl font-semibold focus:outline-none md:text-3xl"
            >
              <span className="sr-only">
                Step {step + 1} of {totalSteps}:{" "}
              </span>
              {nothingDue ? ETRANSFER_ALL_PAID_STEP_TITLE : STEP_TITLES[step]}
            </h1>
            <p className="mt-2 text-sm text-white/70">
              {/* The spot is held only while the step shows the payment
                  details. While it waits on the agreement email (held, or
                  asked again after the amount changed) nothing is held, so
                  the step's own subtitle would not be true. */}
              {nothingDue ? null : etransferStepSubtitle({ step, agreementReady, subtitles: STEP_SUBTITLES })}
            </p>
          </div>

          {/* Progress */}
          <div className="mb-6">
            <ProgressBar step={step + 1} total={totalSteps} />
          </div>

          {/* Step content */}
          {step === 0 && (
            <OrderSummary
              cohort={cohort}
              program={program}
              group={group}
              seatsRemaining={seatsRemaining}
              creditAfterSignIn={!signedIn && !(etransfer && etransfer.creditCents > 0)}
              creditWaitingNext={signedIn && creditWaiting ? signInLinkNext : null}
            />
          )}
          {step === 1 && (
            // The block takes focus when the seat rule stops the step.
            <div
              id={FIELD_IDS.who}
              tabIndex={-1}
              aria-describedby={errors[FIELD_IDS.who] ? errorIdFor(FIELD_IDS.who) : undefined}
              className={`space-y-4 rounded-2xl ${FOCUS_RING}`}
            >
              <WhoIsThisFor
                household={household}
                value={chooserValue}
                onChange={setWho}
                multiple={!invited?.onAccount}
                intro={whoIntro}
                eligibleIds={eligibleParticipantIds}
                disabledReasons={disabledReasons}
                lockedIds={lockedIds}
                signInHref={signInHref}
                signup={signup}
                youthPreselectIds={youthPreselectIds(group, household.participants)}
                errors={errors}
              />
              <FieldError fieldId={FIELD_IDS.who} message={errors[FIELD_IDS.who]} />
              {/* Where a chosen player stands against the group's band; the
                  coach confirms every level on court in week one (joining
                  flow, owner 2026-10-12). Never a block. */}
              {levelNotes.length > 0 && (
                <ul role="list" className="space-y-1 rounded-2xl border border-white/10 bg-white/[0.03] p-4 text-xs leading-relaxed text-white/70">
                  {levelNotes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              )}
              {group && groupAgesLabel(group) && (
                <p className="text-xs text-white/60">
                  This group takes ages {groupAgesLabel(group)}. {RIGHT_GROUP_PROMISE_SHORT}
                  {(blockedBands.length > 0 || Object.values(errors).some((m) => m.includes("outside this group's ages"))) && (
                    <>
                      {" "}
                      <Link
                        href={rightGroupHref(blockedBands[0] ?? null)}
                        className="rounded font-semibold text-[#B4E655] underline-offset-2 hover:underline"
                      >
                        See the groups for their age
                      </Link>
                    </>
                  )}
                </p>
              )}
            </div>
          )}
          {step === 2 && (
            <RegistrantStep
              form={form}
              setForm={setForm}
              players={players}
              setPlayers={setPlayers}
              isMinor={isMinor}
              guardianOnce={youthGroup}
              signedIn={household.signedIn}
              accountEmail={household.accountEmail}
              cohortId={cohort.id}
              onEnterSubmit={() => void next()}
              errors={errors}
              group={group}
              holderNameOnFile={
                household.participants.find((p) => p.relationship === "self")?.name?.trim() ?? ""
              }
            />
          )}
          {step === 3 && (
            <ConsentStep form={form} setForm={setForm} isMinor={isMinor} errors={errors} />
          )}
          {/* The amount, the address and the message show only once the
              agreement email was accepted (backlog #2b). Until then the step
              holds: nothing to pay with, and "Try again" once a try failed. */}
          {step === 4 && etransfer && !agreementReady && !agreementHold && (
            <p className="text-sm leading-relaxed text-white/70">{AGREEMENT_BEFORE_PAYMENT_LINE}</p>
          )}
          {step === 4 && etransfer && agreementReady && (
            <EtransferStep
              details={stepDetails}
              agreementLine={agreement?.emailed ? AGREEMENT_EMAILED_LINE : null}
              cardOffer={etransfer.cardOffer === true}
              submitting={submitting}
              onPayByCard={() => void submit()}
              otherLine={household.signedIn ? null : otherPlayerLine(youthGroup)}
              holdLine={holdLine}
            />
          )}

          {/* The honeypot (backlog #84): off-screen, out of the tab order and
              hidden from assistive tech; a person never fills it. */}
          {bot.field}

          {/* Navigation */}
          <div className="mt-6 flex flex-col gap-2">
            {pressedWithGaps && visibleIssues.length > 1 && (
              <div id="enroll-missing" className="text-sm text-red-400">
                <p className="font-semibold">To continue:</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5">
                  {visibleIssues.map((i) => (
                    <li key={i.id}>{i.message}</li>
                  ))}
                </ul>
              </div>
            )}
            <div className="flex items-center justify-between gap-3">
              {step > 0 && (
                <button
                  type="button"
                  onClick={back}
                  disabled={submitting}
                  // The design system's outline secondary (backlog #110): it was a filled grey pill.
                  className={buttonClass("secondary", "compact")}
                >
                  Back
                </button>
              )}
              {nothingDue ? (
                <Link
                  href="/dashboard"
                  className={cn(
                    "ml-auto inline-flex min-h-[44px] items-center gap-2 rounded-full bg-[#B4E655] px-6 py-3 text-sm font-semibold text-[#061427] transition hover:brightness-110",
                    FOCUS_RING
                  )}
                >
                  {OPEN_DASHBOARD_LABEL}
                </Link>
              ) : (
              <button
                type="button"
                onClick={() => void next()}
                aria-disabled={submitting || undefined}
                aria-describedby={
                  pressedWithGaps && visibleIssues.length > 1 ? "enroll-missing" : undefined
                }
                className={cn(
                  "ml-auto inline-flex min-h-[44px] items-center gap-2 rounded-full bg-[#B4E655] px-6 py-3 text-sm font-semibold text-[#061427] transition",
                  FOCUS_RING,
                  submitting ? "cursor-wait" : "hover:brightness-110"
                )}
              >
                {submitting && (
                  <svg className="h-4 w-4 motion-safe:animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                )}
                {ctaLabel}
              </button>
              )}
            </div>
            {/* A card group: how long the spot is held once payment starts
                (backlog #87). An e-transfer group says it on its last step. */}
            {isConsentStep && !etransfer && holdLine && (
              <p className="text-right text-xs font-medium text-white/80">{holdLine}</p>
            )}
            {isConsentStep && (
              <p className="text-right text-xs text-white/60">
                {/* A card group's last step: what the button does first (backlog #2b). */}
                {!etransfer && <>{AGREEMENT_BEFORE_PAYMENT_LINE} </>}
                {COOLING_OFF_COPY}{" "}
                <Link
                  href="/legal/refund-policy"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#B4E655] underline-offset-2 hover:underline"
                >
                  Program Policies
                </Link>
              </p>
            )}
            {agreementHold && <FormAlert>{agreementBusy ? AGREEMENT_BUSY_LINE : AGREEMENT_HELD_LINE}</FormAlert>}
            {submitError && <FormAlert>{submitError}</FormAlert>}
            <LiveStatus
              message={
                submitting
                  ? etransfer && isLastStep && !agreementReady
                    ? AGREEMENT_SENDING_STATUS
                    : etransfer && isLastStep
                    ? "Recording your e-transfer…"
                    : "Saving your enrollment…"
                  : ""
              }
            />
          </div>
        </div>
      </div>
    </main>
  );
}
