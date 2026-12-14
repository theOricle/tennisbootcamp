import { Heading } from "@/components/ui/Heading";
import { MainAction } from "@/components/ui/MainAction";

/** The closing's heading while a block is open to join. */
export const CLOSING_OPEN_HEADING = "Groups are open to join.";

/**
 * The closing's heading while no block is open to join: either none is open,
 * and every group card reads "Dates coming soon" with "Notify me", or every
 * open block is full, and its card reads "Full" with "Notify me". Either way
 * the heading says what is true, as the /programs lead does ("Dates for the
 * next cohort are coming.", PROGRAMS_NO_DATES_LINE in src/content/site.ts)
 * and the footer's "Be first to know when a new cohort opens." It promises
 * no moment and no email, and never "next cohort" or "coming soon": About
 * shows this closing, and its test reads the first as a move-up promise, the
 * second as placeholder text (src/scripts/test-truth-lines.ts).
 */
export const CLOSING_NO_DATES_HEADING = "Dates for new cohorts are coming.";

/**
 * The closing (audit M13; owner-approved design, 2026-11-17): a page ends on
 * the main action, never on a dead end. One line, then the lime button and
 * the quiz side line; side by side from md. The line is "Groups are open to
 * join." only while a block is open to join, one not full (backlog #115);
 * with none open, or every open block full, it is the dates-are-coming line
 * above. The page reads that where it reads its groups and their seats, on
 * the server, and passes it in, so the closing never fetches. The line wraps
 * balanced, so a phone never leaves one word alone on its second line. No
 * box and no fill: the words and the one lime button are enough. Sets no
 * horizontal padding or max-width: the page's Container does (audit H2).
 */
export function JoinClosing({
  source,
  open,
  quizHref,
  href,
  className = "",
}: {
  /** Analytics source for the quiz link, e.g. "home-closing". */
  source: string;
  /**
   * Whether a block is open to join, one not full: on a program page, one
   * of its own groups' (the button scrolls to them); elsewhere, any
   * group's, as the /programs lead reads it (anyBlockOpenToJoin,
   * src/lib/groupBlocks.ts).
   */
  open: boolean;
  /** The quiz link; a program page passes `/intake?program={slug}`. */
  quizHref?: string;
  /** Where the button goes; a page with its own group list passes that list's anchor. */
  href?: string;
  className?: string;
}) {
  return (
    <section
      aria-labelledby="join-closing-title"
      className={`grid items-center gap-[18px] md:grid-cols-[minmax(0,1fr)_auto] md:gap-8 ${className}`.trim()}
    >
      <Heading id="join-closing-title" className="text-balance">{open ? CLOSING_OPEN_HEADING : CLOSING_NO_DATES_HEADING}</Heading>
      <MainAction source={source} quizHref={quizHref} href={href} />
    </section>
  );
}
