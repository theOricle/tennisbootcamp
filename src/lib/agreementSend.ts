import "server-only";
import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import type { Cohort } from "@/types/cohort";
import { businessPhone, mailingAddress } from "@/content/business";
import { AGREEMENT_HELD_LINE } from "@/lib/agreementLines";
import { agreementSignupKey, agreementTerms, type AgreementPayment, type AgreementTerms } from "@/lib/agreementTerms";
import { creditsForSeats } from "@/lib/assessmentCredit";
import { emailConfigured, sendEnrollmentAgreementEmail } from "@/lib/email";
import { etransferRecipient } from "@/lib/paymentTransitions";
import { cardPaymentIsLive } from "@/lib/payments";
import { readReservedCredits } from "@/lib/seatHoldsDb";
import { createServiceClient } from "@/lib/supabase/service";
import { normalizeEmail } from "@/lib/supabase/adminUsers";

// When the written agreement goes, and what waits on it (backlog #2b).
//
// The rule: the site shows the e-transfer details, or opens the card
// checkout, only once the mail service has accepted the agreement email for
// that sign-up. A refused send, or a supplier address or phone that is not
// set, holds the payment step: the route answers 503 with
// `agreementHeld: true` and the page shows the line with "Try again". With
// no email key at all (local) the send is logged as skipped and the flow
// goes on, as every other email does.
//
// At most one agreement per sign-up. The accepted send is recorded once in
// public.payment_flags (migration 0015; kind "agreement_sent", unique by
// kind and ref, so no migration): the ref names the block, the account
// holder's address, the players and the terms (agreementSignupKey), and a
// sign-up whose record reads "accepted" is never sent again. The row is
// written closed (resolved_at set) and with no cohort, so it never shows
// under "Needs a look" on the coach's page. The claim comes before the send:
// of two requests at the same moment one sends and the other waits ("busy",
// the same held answer), and a send that was refused releases its claim so
// "Try again" can send. A claim left "sending" by a request that died is
// taken over after two minutes. While the flags table is not there (no
// database, or migration 0015 not run) nothing can be recorded, and the
// agreement is sent each time rather than never.

/** The record's kind in public.payment_flags. */
export const AGREEMENT_SENT_KIND = "agreement_sent";

/** How long a claim may read "sending" before another request may take it over. */
export const AGREEMENT_CLAIM_STALE_MS = 2 * 60 * 1000;

/** The once-only name of a sign-up's agreement: the block, then a digest of who and on what terms. */
export function agreementRef(cohort: Cohort, terms: AgreementTerms): string {
  const digest = createHash("sha256").update(agreementSignupKey(cohort, terms)).digest("hex").slice(0, 40);
  return `${cohort.id.slice(0, 200)}|${digest}`;
}

/**
 * mine      this request holds the claim and sends;
 * accepted  the agreement for this sign-up was already accepted: nothing to send;
 * busy      another request is sending it right now;
 * off       nothing can be recorded (no database, or no flags table).
 */
export type AgreementClaim = "mine" | "accepted" | "busy" | "off";

function configured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

export async function claimAgreementSend(input: { ref: string; email: string; now?: Date }): Promise<AgreementClaim> {
  if (!configured()) return "off";
  const now = input.now ?? new Date();
  try {
    const supabase = createServiceClient();
    const { error } = await supabase.from("payment_flags").insert({
      kind: AGREEMENT_SENT_KIND,
      ref: input.ref,
      cohort_id: null,
      email: normalizeEmail(input.email) || null,
      player_name: null,
      detail: "sending",
      stripe_session_id: null,
      created_at: now.toISOString(),
      resolved_at: now.toISOString(),
    });
    if (!error) return "mine";
    if (error.code !== "23505") {
      console.error("Agreement record not written; the agreement is sent without one:", error.code ?? "unknown");
      return "off";
    }
    const { data } = await supabase
      .from("payment_flags")
      .select("detail, created_at")
      .eq("kind", AGREEMENT_SENT_KIND)
      .eq("ref", input.ref)
      .maybeSingle();
    if ((data as { detail?: string | null } | null)?.detail === "accepted") return "accepted";
    // A send that was refused released its claim; one whose request died
    // left it "sending". Either is taken over by a guarded write, so of two
    // requests only one gets it.
    const stamp = { detail: "sending", created_at: now.toISOString() };
    const released = await supabase
      .from("payment_flags")
      .update(stamp)
      .eq("kind", AGREEMENT_SENT_KIND)
      .eq("ref", input.ref)
      .eq("detail", "released")
      .select("id");
    if (((released.data as unknown[] | null) ?? []).length > 0) return "mine";
    const stale = await supabase
      .from("payment_flags")
      .update(stamp)
      .eq("kind", AGREEMENT_SENT_KIND)
      .eq("ref", input.ref)
      .eq("detail", "sending")
      .lt("created_at", new Date(now.getTime() - AGREEMENT_CLAIM_STALE_MS).toISOString())
      .select("id");
    if (((stale.data as unknown[] | null) ?? []).length > 0) return "mine";
    return "busy";
  } catch (err) {
    console.error("Agreement record not read; the agreement is sent without one:", err instanceof Error ? err.name : typeof err);
    return "off";
  }
}

/** Close a claim this request holds: the send was accepted, or it was refused and may be tried again. */
export async function settleAgreementSend(ref: string, outcome: "accepted" | "released"): Promise<void> {
  if (!configured()) return;
  try {
    const { error } = await createServiceClient()
      .from("payment_flags")
      .update({ detail: outcome })
      .eq("kind", AGREEMENT_SENT_KIND)
      .eq("ref", ref)
      .eq("detail", "sending");
    if (error) console.error("Agreement record not closed:", error.code ?? "unknown");
  } catch (err) {
    console.error("Agreement record not closed:", err instanceof Error ? err.name : typeof err);
  }
}

/** What the routes read: go on (sent, already sent, or skipped locally), or hold the payment step. */
export type AgreementOutcome =
  | { status: "sent" | "already" | "skipped" }
  | { status: "held"; reason: "settings" | "refused" | "busy" | "no_address" };

/** The steps ensureEnrollmentAgreement takes outside this process; npm test hands in stand-ins. */
export type AgreementDeps = {
  emailConfigured: () => boolean;
  send: (params: { to: string; terms: AgreementTerms }) => Promise<"sent" | "skipped">;
  claim: (input: { ref: string; email: string }) => Promise<AgreementClaim>;
  settle: (ref: string, outcome: "accepted" | "released") => Promise<void>;
};

const LIVE: AgreementDeps = {
  emailConfigured,
  send: sendEnrollmentAgreementEmail,
  claim: claimAgreementSend,
  settle: settleAgreementSend,
};

/** The supplier's address or phone is not set while email is: no agreement can go, so payment waits. */
export function agreementSettingsMissing(deps: Pick<AgreementDeps, "emailConfigured"> = LIVE): boolean {
  return deps.emailConfigured() && (!mailingAddress() || !businessPhone());
}

/**
 * Send the agreement for this sign-up unless it was already accepted, and
 * say whether payment may go on. Never throws.
 */
export async function ensureEnrollmentAgreement(
  input: { cohort: Cohort; to: string; terms: AgreementTerms },
  deps: AgreementDeps = LIVE
): Promise<AgreementOutcome> {
  const to = input.to.trim();
  if (!deps.emailConfigured()) {
    // Local: the send itself logs that the email was skipped.
    await deps.send({ to, terms: input.terms }).catch(() => "skipped" as const);
    return { status: "skipped" };
  }
  if (!to) return { status: "held", reason: "no_address" };
  if (!input.terms.supplier.address || !input.terms.supplier.phone) {
    console.error("Agreement email held: BUSINESS_MAILING_ADDRESS or BUSINESS_PHONE is not set.");
    return { status: "held", reason: "settings" };
  }
  const ref = agreementRef(input.cohort, input.terms);
  const claim = await deps.claim({ ref, email: to }).catch(() => "off" as const);
  if (claim === "accepted") return { status: "already" };
  if (claim === "busy") return { status: "held", reason: "busy" };
  try {
    const sent = await deps.send({ to, terms: input.terms });
    if (sent !== "sent") throw new Error("not sent");
  } catch (err) {
    console.error("Agreement email refused; the payment step is held:", err instanceof Error ? err.name : typeof err);
    if (claim === "mine") await deps.settle(ref, "released");
    return { status: "held", reason: "refused" };
  }
  if (claim === "mine") await deps.settle(ref, "accepted");
  return { status: "sent" };
}

/** The routes' answer while the payment step waits: the page shows the line with "Try again". */
export function agreementHeldResponse(): NextResponse {
  return NextResponse.json({ error: AGREEMENT_HELD_LINE, agreementHeld: true }, { status: 503 });
}

/** How the agreement says the family pays: the block's own way, and whether its page offers a card too. */
export function agreementPaymentFor(cohort: Pick<Cohort, "paymentMode">): { method: AgreementPayment; cardAlso: boolean } {
  const etransfer = (cohort.paymentMode ?? "card") === "etransfer";
  return { method: etransfer ? "etransfer" : "card", cardAlso: etransfer && cardPaymentIsLive() };
}

/** The agreement's terms for a sign-up a route has checked: the block's, with the server's own settings. */
export function routeAgreementTerms(input: {
  cohort: Cohort;
  players: readonly (string | null | undefined)[];
  holderName: string | null | undefined;
  holderEmail: string;
  guardianName?: string | null;
  signedName: string | null | undefined;
  creditCents: number;
}): AgreementTerms {
  return agreementTerms({
    ...input,
    ...agreementPaymentFor(input.cohort),
    recipientEmail: etransferRecipient(),
    supplier: { address: mailingAddress(), phone: businessPhone() },
  });
}

/**
 * The assessment credit an e-transfer sign-up takes off, in all, before any
 * invite row exists: the rule the sign-up page shows its amount by. A
 * signed-in account's own players, by the one rule every price reads
 * (creditsForSeats), less any $20 another open payment has reserved; signed
 * out, only the credit the invitation the family holds reaches, for its one
 * player. The e-transfer step works the amount out again from the invite
 * rows it records, and sends a corrected agreement if the two ever differ.
 */
export async function etransferAgreementCreditCents(input: {
  cohort: Pick<Cohort, "id" | "priceCents">;
  email: string;
  signedInId: string | null;
  players: readonly { participantId?: string | null }[];
  seatKeys: readonly string[];
  invite: { user_id?: string | null; participant_id?: string | null } | null;
}): Promise<number> {
  const price = Math.max(0, input.cohort.priceCents);
  try {
    const reserved = await readReservedCredits({
      exceptSeats: { cohortId: input.cohort.id, email: input.email, seatKeys: input.seatKeys },
    });
    let seats: (string | null)[];
    let accountId: string | null;
    if (input.signedInId) {
      accountId = input.signedInId;
      seats = input.players.map((p) => (p.participantId ?? "").trim() || null);
      if (seats[0] === null && input.invite?.participant_id) seats[0] = input.invite.participant_id;
    } else if (input.invite && (input.invite.participant_id || input.invite.user_id)) {
      accountId = input.invite.user_id ?? null;
      seats = [input.invite.participant_id ?? null];
    } else {
      return 0;
    }
    const credits = await creditsForSeats({ accountId, seats, claimed: reserved });
    return credits.reduce((sum, c) => sum + Math.min(c?.creditCents ?? 0, price), 0);
  } catch (err) {
    console.error("Agreement credit read failed; the agreement states no credit:", err instanceof Error ? err.name : typeof err);
    return 0;
  }
}
