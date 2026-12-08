import { Heading } from "@/components/ui/Heading";
import { CONTACT_EMAIL } from "@/content/programs";

/** The line that closes the page of a program booked by arrangement. */
export const LESSONS_CLOSING_HEADING = "Tell us what you want to work on.";

/**
 * The closing of a program booked by arrangement, private lessons (backlog
 * #115): the page ends on its own ask, never on group bootcamps. The ask's
 * one button, "Ask about lessons", is in the panel at the top of the page,
 * so the closing carries no second button to the same email: the line, then
 * the address as plain text, to copy into any mail app. Shown to everyone,
 * a signed-in holder too, whose panel has no "Ask about lessons". Laid out
 * as JoinClosing is: side by side from md, no box and no fill. Sets no
 * horizontal padding or max-width: the page's Container does (audit H2).
 */
export function LessonsClosing({ className = "" }: { className?: string }) {
  return (
    <section
      aria-labelledby="lessons-closing-title"
      className={`grid items-center gap-[18px] md:grid-cols-[minmax(0,1fr)_auto] md:gap-8 ${className}`.trim()}
    >
      <Heading id="lessons-closing-title">{LESSONS_CLOSING_HEADING}</Heading>
      <p className="text-base text-white/70">
        Email <span className="select-all font-semibold text-white">{CONTACT_EMAIL}</span>
      </p>
    </section>
  );
}
