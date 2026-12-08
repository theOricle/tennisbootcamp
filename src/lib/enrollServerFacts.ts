// What the sign-up and payment routes decide for themselves (backlog #83).
//
// /api/enroll, /api/checkout and /api/enroll/etransfer used to take four
// things from the request as the page had worked them out: the program's
// title, each player's under-18 flag, the guardian's details that follow
// from it, and the page's word that every player fits the group's ages. A
// request written by hand could say anything. Now each comes from the
// server's own records:
//
//   the title        the block's row in the database, then the catalog;
//   under 18         the player's age band on file (playerIsMinor,
//                    src/lib/players.ts) for a player on the signed-in
//                    account, and the date of birth for everyone, as the
//                    page reads it; never the request's `isMinor`;
//   the guardian     kept only when the sign-up needs one, and then the
//                    guardian's name is required, as on the page;
//   the ages         the page's own check, run again (playerAgeRefusal,
//                    src/lib/enrollPlayers.ts; backlog #16).
//
// Pure: no database, no request. The routes hand in what they read, and
// src/scripts/test-server-own-data.ts pins each rule.

import { programs } from "@/content/programs";
import type { AgeBand } from "@/lib/ageBand";
import {
  GUARDIAN_NAME_MISSING,
  dobIsMinor,
  playerAgeRefusal,
  signupNeedsGuardian,
} from "@/lib/enrollPlayers";
import { groupForBlock } from "@/lib/groupBlocks";
import type { Cohort } from "@/types/cohort";

/** What a payment is called when its block could not be read. */
export const UNREAD_PROGRAM_TITLE = "Tennis Bootcamp";

/**
 * The program a block belongs to, by its title: the row's own program, read
 * from the catalog, else the row's program id (a program that has left the
 * catalog). It is what the sign-up page shows and used to post; the routes
 * now work it out from the row and never read the request's.
 */
export function programTitleFor(cohort: Pick<Cohort, "programId"> | null | undefined): string {
  if (!cohort) return UNREAD_PROGRAM_TITLE;
  return programs.find((p) => p.id === cohort.programId)?.title ?? cohort.programId;
}

/** A player as a route knows them: what was typed, and what is on file. */
export type SignupPlayer = {
  name?: string | null;
  /** The typed date of birth ("2014-03-09"). */
  dob?: string | null;
  /**
   * The player's own record on the signed-in account, when the request named
   * one of that account's players; null for a typed player.
   */
  onFile?: { ageBand: AgeBand | null; isMinor: boolean } | null;
};

export type SignupFacts = {
  /** Why the sign-up stops, in the page's words; null when it may go on. */
  refusal: { error: string; status: 400 } | null;
  /** Each player, in the order sent: under 18 or not. */
  minors: boolean[];
  /** Whether the sign-up needs a parent or guardian (the page's rule). */
  needsGuardian: boolean;
};

/**
 * The server's own reading of a sign-up: who is under 18, whether a guardian
 * is needed, and whether anything stops it. The first player outside the
 * group's ages stops it with the line the page shows; then a sign-up that
 * needs a guardian and names none. Nothing here reads a flag from the
 * request: `isMinor` in a body changes nothing.
 */
export function signupFacts(input: {
  cohort: Pick<Cohort, "programId" | "levelMin" | "levelMax"> | null | undefined;
  signedIn: boolean;
  players: readonly SignupPlayer[];
  guardianName?: unknown;
  today?: Date;
}): SignupFacts {
  const today = input.today ?? new Date();
  const group = input.cohort ? groupForBlock(input.cohort) : null;
  const minors = input.players.map(
    (p) => p.onFile?.isMinor === true || dobIsMinor(typeof p.dob === "string" ? p.dob.trim() : "", today)
  );
  const needsGuardian = signupNeedsGuardian({ signedIn: input.signedIn, group, minors });
  let error: string | null = null;
  for (const p of input.players) {
    error = playerAgeRefusal(group, { name: p.name, ageBand: p.onFile?.ageBand ?? null, dob: p.dob }, today);
    if (error) break;
  }
  if (!error && needsGuardian && !(typeof input.guardianName === "string" && input.guardianName.trim())) {
    error = GUARDIAN_NAME_MISSING;
  }
  return { refusal: error ? { error, status: 400 } : null, minors, needsGuardian };
}

/** The guardian's details a route keeps: the request's when one is needed, else none. */
export function guardianKept<T extends { guardianName?: unknown; guardianEmail?: unknown; guardianPhone?: unknown }>(
  needsGuardian: boolean,
  typed: T | null | undefined
): { guardianName: string | undefined; guardianEmail: string | undefined; guardianPhone: string | undefined } {
  const text = (v: unknown) => (needsGuardian && typeof v === "string" && v.trim() ? v : undefined);
  return {
    guardianName: text(typed?.guardianName),
    guardianEmail: text(typed?.guardianEmail),
    guardianPhone: text(typed?.guardianPhone),
  };
}
