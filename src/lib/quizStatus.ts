// Has this person taken the 2-minute quiz? (owner, 2026-10-12: "once someone
// has taken the quiz, the site stops prompting them to take it").
//
// One rule, one source:
//   • Signed in: the account's own data, read through src/lib/players.ts —
//     any player on the account with a quiz answer on file (a self-estimate
//     or an age band from migration 0009), a week of availability the quiz
//     wrote, or a coach level (they were placed, so they are past the quiz).
//     Before 0009 runs the answer columns are null and the other two still
//     decide. A shared family device signed in as someone else reads that
//     account, never the device.
//   • Signed out: every visitor reads as new (owner, 2026-11-18). A browser
//     cannot tell who is at it, so a browser that once sent the quiz is never
//     greeted as a quiz-taker.
//
// The device flag is retired (backlog #73). The site once left a `tb_quiz`
// cookie and a localStorage value of the same name after a quiz; nothing
// writes either any more: not /api/intake, not the quiz page. The name stays
// here for one job only: clearRetiredQuizFlag below expires the cookie and
// removes the stored value in any browser that still holds them, called once
// per page load by src/lib/useQuizStatus.ts. Nothing reads the flag's value.
//
// Pure and client-safe: the hook (src/lib/useQuizStatus.ts), the route
// (src/app/api/quiz-status/route.ts) and src/scripts/test-quiz-state.ts all
// read this one file. Nothing here touches React, Next or Supabase, and the
// browser is only ever handed in.

import { hasAnyAvailability } from "@/lib/availability";
import { hasLevel } from "@/lib/tiers";

/**
 * The retired device flag's cookie name, also its localStorage key. Never
 * set; kept so the hook can expire it in browsers that hold it (#73).
 */
export const RETIRED_QUIZ_FLAG = "tb_quiz";

/** The slice of the browser the clean-up touches; handed in so `npm test` can stand in for it. */
export type QuizFlagBrowser = {
  document: { cookie: string };
  window: { location: { protocol: string }; localStorage: { removeItem(key: string): void } };
};

/**
 * Clears the retired device flag from a browser that still holds it: expires
 * the cookie (same name and Path as it was set with, Max-Age=0; it was never
 * HttpOnly, so the page can see and expire it) and removes the localStorage
 * value of the same name. Writes no cookie when none is held, and never
 * throws: a browser that blocks cookies or storage has nothing of ours to
 * clear.
 */
export function clearRetiredQuizFlag(browser: QuizFlagBrowser): void {
  try {
    if (browser.document.cookie.includes(`${RETIRED_QUIZ_FLAG}=`)) {
      const secure = browser.window.location.protocol === "https:" ? "; Secure" : "";
      browser.document.cookie = `${RETIRED_QUIZ_FLAG}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
    }
  } catch {
    // Cookies blocked: nothing to expire.
  }
  try {
    browser.window.localStorage.removeItem(RETIRED_QUIZ_FLAG);
  } catch {
    // Storage blocked: nothing to remove.
  }
}

/** The labels every quiz-taker surface shares (voice.md rule 7: one name per thing). */
export const OPEN_DASHBOARD_LABEL = "Open your dashboard";
export const RETAKE_QUIZ_LABEL = "Retake the quiz";

/**
 * The link under "Retake the quiz": the quiz with `?retake=1`, which skips
 * the already-taken panel, so a taker opens the first step at once instead
 * of being told they took it and pressing Retake a second time. Keeps any
 * query the surface passes (`/intake?program=bootcamps`); idempotent.
 */
export function retakeQuizHref(href: string = "/intake"): string {
  if (/[?&]retake=/.test(href)) return href;
  return `${href}${href.includes("?") ? "&" : "?"}retake=1`;
}
export const ADD_PLAYER_LABEL = "Add another player";

// ─── Signed in: the account's own data ───────────────────────────────────────

/** The slice of a player row the account rule reads (src/lib/players.ts PlayerRecord). */
export type QuizEvidencePlayer = {
  level?: number | string | null;
  self_level?: string | null;
  age_band?: string | null;
  availability?: unknown;
  availability_source?: string | null;
};

/**
 * True when this player has been through the quiz, or past it: a quiz answer
 * on file (self-estimate or age band, migration 0009), availability the quiz
 * wrote, or a coach level (placed players are never asked again). A
 * self-estimate of "" ("Prefer not to say") is still an answer; null means
 * never asked.
 */
export function playerTookQuiz(p: QuizEvidencePlayer): boolean {
  if (hasLevel(p.level)) return true;
  if (p.self_level !== null && p.self_level !== undefined) return true;
  if (p.age_band) return true;
  if (p.availability_source === "intake" && hasAnyAvailability(p.availability)) return true;
  return false;
}

export type QuizStatus = {
  taken: boolean;
  /** Players the account knows about. */
  playerCount: number;
};

/**
 * The quiz status of a signed-in account: taken if the holder or any
 * participant has been through the quiz (a quiz taken for a child only still
 * counts for the household).
 */
export function accountQuizStatus(players: readonly QuizEvidencePlayer[]): QuizStatus {
  return { taken: players.some(playerTookQuiz), playerCount: players.length };
}

// ─── Where a quiz-taker goes next ────────────────────────────────────────────

export type QuizNextStep = { href: string; label: string };

/**
 * The next step that replaces a quiz prompt: the dashboard. Only a signed-in
 * account is ever a quiz-taker (quizView), so there is no signed-out step.
 */
export function quizNextStep(): QuizNextStep {
  return { href: "/dashboard", label: OPEN_DASHBOARD_LABEL };
}

/** The quiz-taker's state as the chrome needs it. Only a signed-in account is ever "taken". */
export type QuizView =
  | { state: "unknown"; signedIn: boolean }
  | { state: "new"; signedIn: boolean }
  | ({ state: "taken"; signedIn: boolean; next: QuizNextStep } & QuizStatus);

/**
 * The one view. Signed in, the account answers: "unknown" while its read is
 * in flight, then "taken" (with the dashboard as the next step) or "new".
 * Signed out, every visitor is "new" (owner, 2026-11-18), on the server and
 * in the browser alike, so a static page renders the new visitor's words and
 * nothing flashes; no cookie or stored value is consulted.
 */
export function quizView(input: {
  signedIn: boolean;
  /** The account's status, null while the read is in flight or when signed out. */
  account: QuizStatus | null;
}): QuizView {
  const { signedIn } = input;
  if (!signedIn) return { state: "new", signedIn };
  if (!input.account) return { state: "unknown", signedIn };
  return input.account.taken
    ? { state: "taken", signedIn, ...input.account, next: quizNextStep() }
    : { state: "new", signedIn };
}
