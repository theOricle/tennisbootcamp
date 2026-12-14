// The names a request types that reach the written agreement (backlog #2b):
// each player's, the account holder's, the guardian's, and the name the
// family signed with. The agreement is our own email, so none of them rides
// in it as typed: each goes through the cleaning and the cap every other
// name on the site goes through (cleanParticipantName, PARTICIPANT_NAME_MAX),
// and a request with no player name or no signature is refused with the
// page's own line before any email. What a name may be (text, no longer than
// a name may be, no web address) is one rule for every form, nameRefusal in
// src/lib/formValidation.ts: each payment route runs it on the names as they
// were sent, before this reads them. Pure: the payment routes read it, and
// npm test runs it.

import { FIELD_MESSAGES } from "@/lib/formValidation";
import { cleanParticipantName } from "@/lib/participantInput";

/** The names as the agreement may state them. */
export type AgreementNames = {
  /** One per player, in the order sent. */
  players: string[];
  /** The account holder's name as the page asked it; "" when the page did not ask. */
  accountName: string;
  /** The guardian's name; "" when none was typed. */
  guardianName: string;
  /** The typed signature. */
  signedName: string;
};

export type AgreementNamesResult =
  | { ok: true; names: AgreementNames }
  | { ok: false; error: string; status: 400 };

const refuse = (error: string): AgreementNamesResult => ({ ok: false, error, status: 400 });
/** One name, cleaned, with its inner spaces folded as the agreement prints it. */
const clean = (v: unknown) => cleanParticipantName(typeof v === "string" ? v.replace(/\s+/g, " ") : v);

/**
 * Read the typed names of one sign-up. `players` are the names in seat order
 * (a player on file is named by the page from the account's own list).
 */
export function agreementNames(input: {
  players: readonly unknown[];
  accountName: unknown;
  guardianName: unknown;
  signedName: unknown;
}): AgreementNamesResult {
  const players = input.players.map(clean);
  if (input.players.length === 0 || players.some((name) => !name)) {
    return refuse(FIELD_MESSAGES.playerNameMissing);
  }
  const signedName = clean(input.signedName);
  if (!signedName) return refuse(FIELD_MESSAGES.signatureMissing);

  return {
    ok: true,
    names: { players, accountName: clean(input.accountName), guardianName: clean(input.guardianName), signedName },
  };
}
