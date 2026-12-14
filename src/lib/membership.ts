// Club-membership copy, gated behind NEXT_PUBLIC_CLUB_GUEST_OK.
//
// The club is a government-owned non-profit community club. Whether a 20-minute
// assessment can run under the club's guest provisions is pending Sina's answer,
// so until the flag is set we ship the neutral line only.
//
//   unset / ""   → neutral line (default — ships now)
//   "true"       → Variant A (guests allowed for assessments)
//   "false"      → Variant B (members only, even for assessments)
//
// The lines are about one club, Newtonbrook Tennis Club (owner, 2026-10-12;
// src/content/locations.ts), and its season membership ("$100 a season").
// Since the owner's word of 2026-11-30 no group trains there by default: a
// place comes only from a block the coach opens. So the lines show only for
// a block (or an assessment slot) whose place is that club, and nowhere else
// (membershipNoteFor). What stays here is the club-membership line only,
// neutral until the owner decides whether every player must hold the club's
// membership (D19). The strings are locked (ops/briefs/voice.md).

import type { TrainingLocation } from "@/types/location";

/** The club these lines describe: its id in src/content/locations.ts. */
export const MEMBERSHIP_CLUB_ID = "newtonbrook";

const NEUTRAL =
  "Court details and any club requirements are confirmed in your booking email.";

const VARIANT_A =
  "No membership needed for your assessment. When you join a program, the club asks for a season membership — $100 a season, paid directly to the club — which also gives you court access all season.";

const VARIANT_B =
  "The club hosting us asks that every player on court holds a season membership — $100 a season, paid directly to the club. It covers your assessment, your program, and open court access all season.";

/** The line the flag chooses. Read only through membershipNoteFor, so it never shows without its club. */
function flagLine(): string {
  const flag = process.env.NEXT_PUBLIC_CLUB_GUEST_OK;
  if (flag === undefined || flag === "") return NEUTRAL;
  return flag === "true" ? VARIANT_A : VARIANT_B;
}

/**
 * The club-membership line for a place: the flag's line when the place is
 * the club the lines describe, and null anywhere else, a place typed in a
 * note, no place yet, or another club (owner, 2026-11-30).
 */
export function membershipNoteFor(location: Pick<TrainingLocation, "id"> | null | undefined): string | null {
  return location?.id === MEMBERSHIP_CLUB_ID ? flagLine() : null;
}

/**
 * The club's ask, for the written agreement: the line only when the place is
 * that club and the flag says the club asks players for its membership
 * (either variant). The neutral line asks for nothing, so it is no term of
 * an agreement: null then, and null anywhere else.
 */
export function membershipAskFor(location: Pick<TrainingLocation, "id"> | null | undefined): string | null {
  if (location?.id !== MEMBERSHIP_CLUB_ID) return null;
  const flag = process.env.NEXT_PUBLIC_CLUB_GUEST_OK;
  if (flag === undefined || flag === "") return null;
  return flagLine();
}
