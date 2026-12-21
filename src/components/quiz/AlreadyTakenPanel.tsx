"use client";

import { useRef } from "react";
import { useFocusOnMount } from "@/lib/useFocusOnChange";
import { ADD_PLAYER_LABEL, RETAKE_QUIZ_LABEL } from "@/lib/quizStatus";
import { accountOpenCards, cardTakesEnrollment, type AgePlayer, type GroupCard } from "@/lib/groupBlocks";
import { NEWSLETTER_ANCHOR } from "@/content/site";
import { buttonClass } from "@/components/ui/Button";
import { TextLink } from "@/components/ui/TextLink";
import { TrackedButton } from "@/components/ui/TrackedButton";
import { OPEN_GROUPS_HEADING, OpenGroupsList } from "@/components/sections/OpenGroups";

// The quiz-taker's panel (owner, 2026-10-12): a signed-in account that
// already took the quiz is told so instead of being asked again, with its
// next step, "Add another player" (the wizard opens on a child's block) and
// "Retake the quiz" (the wizard as it is; a retake still writes an ordinary
// Sheet row, the /api/intake contract unchanged). Signed out, nobody sees it
// (owner, 2026-11-18). The links `?add=1` and `?retake=1` skip it.
//
// No dead end (owner, 2026-11-19: "when I am already signed in it just tell
// me I already submitted request"). When a listed group takes enrollment (its
// card's button reads "Enroll": cardTakesEnrollment, the rule the dashboard's
// next step reads), one line states the two paths, the open blocks follow as
// the same group cards, each with its own button ("Enroll" to its sign-up
// page, "Notify me" on a full one), and the dashboard button steps back to an
// outline beside them. The cards sit on the page, never inside a card of
// their own. With none listed, or every listed block full (a Full card alone
// is nothing to pick, backlog #118), the panel keeps its card and one line
// says which is true: no group has dates yet, or none with dates is open to
// them; the dashboard button is then its one lime action.
// The blocks come from the quiz's server layout (src/app/intake/layout.tsx);
// the panel lists the ones whose ages take one of the household's players,
// as the dashboard does (accountOpenCards), and never a by-approval block: a
// quiz-taker has asked already.

/** The wizard card's chrome, as the quiz's result screens draw it: flat on phones (audit L10). */
const PANEL_CARD = "md:rounded-3xl md:border md:border-white/10 md:bg-white/5 md:p-8";

/** Where a full group's "Notify me" goes: no newsletter line shows under the quiz (backlog #80), so the one on /programs. */
const NOTIFY_HREF = `/programs#${NEWSLETTER_ANCHOR}`;

/** The two paths, when a listed group takes enrollment: pick one and enroll now (its card's button), or let our coaches place the player from the quiz. */
export function twoPathsLine(whom: string): string {
  return `Pick a group with dates and enroll now, or let our coaches place ${whom} from your quiz answers.`;
}

export function AlreadyTakenPanel({
  playerCount,
  cards,
  players = [],
  onAdd,
  onRetake,
}: {
  playerCount: number;
  /** Every open block's card (openBlockCards), listed or not. */
  cards: readonly GroupCard[];
  /** The household's players, for their ages (ages only, never the level); none lists every open block. */
  players?: readonly AgePlayer[];
  onAdd: () => void;
  onRetake: () => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useFocusOnMount(headingRef);
  const open = accountOpenCards(cards, { enrolledCohortIds: [], players });
  // The line, the width and the button style follow whether a listed card
  // takes enrollment, never whether one is listed: with every listed block
  // full, the screen reads as it does with none listed.
  const anyEnrollable = open.some(cardTakesEnrollment);
  const blocksOpen = cards.some((c) => c.block !== null);
  // A household reads by its count.
  const whom = playerCount > 1 ? `your ${playerCount} players` : "you";

  const heading = (
    <>
      <p className="text-xs font-semibold uppercase tracking-wide text-[#B4E655]">The 2-minute quiz</p>
      <h1 ref={headingRef} tabIndex={-1} className="mt-2 text-2xl font-semibold focus:outline-none md:text-3xl">
        You&apos;ve already taken the quiz.
      </h1>
    </>
  );
  const actions = (
    <>
      <div className="mt-6 flex flex-wrap gap-3">
        {/* Reads "Open your dashboard": only a signed-in taker sees the
            panel. An outline while a listed card's "Enroll" leads; the
            lime otherwise. */}
        <TrackedButton variant={anyEnrollable ? "secondary" : "primary"} href="/intake" track="quiz" source="intake-taken">
          Take the 2-minute quiz
        </TrackedButton>
        <button type="button" onClick={onAdd} className={buttonClass("secondary")}>
          {ADD_PLAYER_LABEL}
        </button>
        <button type="button" onClick={onRetake} className={buttonClass("secondary")}>
          {RETAKE_QUIZ_LABEL}
        </button>
      </div>
      <p className="mt-4 text-xs text-white/60">
        Adding a player or retaking the quiz sends us a fresh set of answers; the ones on file stay as they are
        until our coaches read the new ones.
      </p>
    </>
  );

  return (
    <main className="min-h-screen bg-[#061427] text-white">
      {/* Wider while it lists open blocks, so two cards sit side by side at
          the width they have on /programs; the quiz's own width otherwise. */}
      <div className={`mx-auto ${anyEnrollable ? "max-w-4xl" : "max-w-2xl"} px-6 pb-12 pt-6 md:py-14`}>
        <div className="mb-4 flex items-center justify-between md:mb-8">
          <TextLink href="/">← Home</TextLink>
        </div>
        {anyEnrollable ? (
          <>
            {heading}
            <p className="mt-3 max-w-2xl text-sm leading-relaxed text-white/70">{twoPathsLine(whom)}</p>
            <section aria-labelledby="open-groups" className="mt-8">
              <h2 id="open-groups" className="text-lg font-semibold tracking-tight text-white">
                {OPEN_GROUPS_HEADING}
              </h2>
              <OpenGroupsList cards={open} className="mt-3" notifyHref={NOTIFY_HREF} />
            </section>
            {actions}
          </>
        ) : (
          <div className={PANEL_CARD}>
            {heading}
            <p className="mt-3 text-sm leading-relaxed text-white/70">
              Your answers are in, and our coaches place {whom} by level and schedule from them. There is nothing
              else you need to do unless something changed.
            </p>
            {/* Nothing here to enroll in: the list draws only its line, so a
                full block's card never sits inside the panel's own card. */}
            <OpenGroupsList
              cards={[]}
              blocksOpen={blocksOpen}
              whom={playerCount > 1 ? "your players" : "you"}
              empty="line"
              className="mt-4"
            />
            {actions}
          </div>
        )}
      </div>
    </main>
  );
}
