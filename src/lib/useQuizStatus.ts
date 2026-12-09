"use client";

import { useEffect, useState } from "react";
import { useAuthState } from "@/lib/useAuthState";
import { clearRetiredQuizFlag, quizView, type QuizStatus, type QuizView } from "@/lib/quizStatus";

/**
 * The quiz-taker's state for the site chrome and every quiz CTA (owner,
 * 2026-10-12). The rule lives in src/lib/quizStatus.ts; this hook only wires
 * its one source to React: the account, through /api/quiz-status, read once
 * per page and shared by every island on it, only when the session cookie
 * says someone is signed in (the SDK stays off the critical path, audit M40).
 *
 * Signed out, every visitor reads as new (owner, 2026-11-18): a browser
 * cannot tell who is at it. The server render and the first client render
 * are the new visitor's, so a static or ISR page never flashes the wrong
 * words.
 *
 * The device flag is retired (backlog #73): nothing writes it, and the first
 * island to mount on a page clears what an older visit left (forgetQuizFlag).
 */

const listeners = new Set<() => void>();

function notify() {
  for (const fn of listeners) fn();
}

// One read per page for the account's status, shared by every island.
let accountRequest: Promise<QuizStatus | null> | null = null;

function loadAccountStatus(): Promise<QuizStatus | null> {
  accountRequest ??= fetch("/api/quiz-status", { credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : null))
    .then((d): QuizStatus | null => {
      if (!d || !d.signedIn) return null;
      return {
        taken: Boolean(d.taken),
        playerCount: typeof d.playerCount === "number" ? d.playerCount : 0,
      };
    })
    .catch((): QuizStatus | null => null);
  return accountRequest;
}

/** Forget the shared account read (after the quiz is sent while signed in). */
function resetAccountStatus() {
  accountRequest = null;
}

// Once per page load, whichever island mounts first.
let flagForgotten = false;

/**
 * Clears the retired device flag (clearRetiredQuizFlag, src/lib/quizStatus.ts)
 * once per page load: the first island to mount does it, the rest return at
 * the guard.
 */
export function forgetQuizFlag(): void {
  if (flagForgotten) return;
  flagForgotten = true;
  if (typeof document === "undefined" || typeof window === "undefined") return;
  clearRetiredQuizFlag({ document, window });
}

export function useQuizStatus(): QuizView {
  const { signedIn } = useAuthState();
  const [account, setAccount] = useState<QuizStatus | null>(null);
  // Bumped by rememberQuizTaken so a signed-in quiz-taker's islands re-read.
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    forgetQuizFlag();
    const bump = () => setGeneration((g) => g + 1);
    listeners.add(bump);
    return () => {
      listeners.delete(bump);
    };
  }, []);

  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    loadAccountStatus().then((status) => {
      if (live) setAccount(status);
    });
    return () => {
      live = false;
    };
  }, [signedIn, generation]);

  return quizView({ signedIn, account: signedIn ? account : null });
}

/**
 * Called by the quiz once /api/intake has answered ok: wakes every island on
 * the page, so a signed-in quiz-taker's account is read again and the chrome
 * shows their next step. Writes nothing: no cookie, no stored value (the
 * device flag is retired, backlog #73).
 */
export function rememberQuizTaken(): void {
  resetAccountStatus();
  notify();
}
