// The names a request types that reach the written agreement (backlog #2b):
// each player's, the account holder's, the guardian's, and the name the
// family signed with. The agreement is our own email, so none of them rides
// in it as typed: each goes through the cleaning and the cap every other
// name on the site goes through (cleanParticipantName, PARTICIPANT_NAME_MAX),
// and a request with a name of the wrong type, an empty one where the page
// asks for one, or one over the cap is refused with the page's own line
// before any email. Pure: the payment routes read it, and npm test runs it.

import { FIELD_MESSAGES } from "@/lib/formValidation";
import { PARTICIPANT_NAME_MAX, cleanParticipantName } from "@/lib/participantInput";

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
/** A field a request may leave out, but may not send as anything but text. */
const wrongType = (v: unknown) => v !== undefined && v !== null && typeof v !== "string";
const tooLong = (v: unknown) => typeof v === "string" && v.trim().length > PARTICIPANT_NAME_MAX;
/** One name, cleaned, with its inner spaces folded as the agreement prints it. */
const clean = (v: unknown) => cleanParticipantName(typeof v === "string" ? v.replace(/\s+/g, " ") : v);

/**
 * A request whose names are not text (a number, a list, an object): refused
 * first, before anything reads them, so a wrong type is a 400 and never a
 * 500. Null when every name sent is text or left out.
 */
export function nameTypeRefusal(
  meta:
    | {
        participantName?: unknown;
        accountName?: unknown;
        guardianName?: unknown;
        consentSignedName?: unknown;
        participants?: unknown;
      }
    | null
    | undefined
): { error: string; status: 400 } | null {
  if (!meta || typeof meta !== "object") return null;
  if (wrongType(meta.consentSignedName)) return { error: FIELD_MESSAGES.signatureMissing, status: 400 };
  if (wrongType(meta.accountName) || wrongType(meta.guardianName)) return { error: FIELD_MESSAGES.nameMissing, status: 400 };
  const players = Array.isArray(meta.participants) ? meta.participants : [];
  if (wrongType(meta.participantName) || players.some((p) => p && typeof p === "object" && wrongType((p as { name?: unknown }).name))) {
    return { error: FIELD_MESSAGES.playerNameMissing, status: 400 };
  }
  return null;
}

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
  // A field of the wrong type is refused before anything reads it.
  if (input.players.some(wrongType)) return refuse(FIELD_MESSAGES.playerNameMissing);
  if (wrongType(input.signedName)) return refuse(FIELD_MESSAGES.signatureMissing);
  if (wrongType(input.accountName) || wrongType(input.guardianName)) return refuse(FIELD_MESSAGES.nameMissing);

  const players = input.players.map(clean);
  if (input.players.length === 0 || players.some((name) => !name) || input.players.some(tooLong)) {
    return refuse(FIELD_MESSAGES.playerNameMissing);
  }
  const signedName = clean(input.signedName);
  if (!signedName || tooLong(input.signedName)) return refuse(FIELD_MESSAGES.signatureMissing);
  if (tooLong(input.accountName) || tooLong(input.guardianName)) return refuse(FIELD_MESSAGES.nameMissing);

  return {
    ok: true,
    names: { players, accountName: clean(input.accountName), guardianName: clean(input.guardianName), signedName },
  };
}
