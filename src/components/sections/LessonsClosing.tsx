import { Heading } from "@/components/ui/Heading";
import { SIDE_LINE_LINK } from "@/components/ui/MainAction";
import { TrackedLink } from "@/components/ui/TrackedButton";
import { ASK_ABOUT_LESSONS_HREF, CONTACT_EMAIL } from "@/content/programs";

/** The line that closes the page of a program booked by arrangement. */
export const LESSONS_CLOSING_HEADING = "Tell us what you want to work on.";

/**
 * The closing of a program booked by arrangement, private lessons (backlog
 * #115): the page ends on its own ask, never on group bootcamps. The ask's
 * one button, "Ask about lessons", is in the panel at the top of the page,
 * so the closing carries no second button to the same email: the line, then
 * the address as a lime text link, the quiz side line's look, opening the
 * same email with its subject filled in. Shown to everyone: a signed-in
 * holder's panel has no "Ask about lessons", so this link is their way to
 * ask. The address sits under the line at every width, so the ask stays
 * with the words it answers (across a computer screen, a lone link at the
 * far right reads as a footnote). No box and no fill. Sets no horizontal
 * padding or max-width: the page's Container does (design-system.md, the
 * one Container rule).
 */
export function LessonsClosing({ className = "" }: { className?: string }) {
  return (
    <section aria-labelledby="lessons-closing-title" className={`grid gap-[18px] ${className}`.trim()}>
      <Heading id="lessons-closing-title" className="text-balance">
        {LESSONS_CLOSING_HEADING}
      </Heading>
      <p className="text-base text-white/70">
        Email{" "}
        <TrackedLink href={ASK_ABOUT_LESSONS_HREF} track="lessons" source="program-closing" className={SIDE_LINE_LINK}>
          {CONTACT_EMAIL}
        </TrackedLink>
      </p>
    </section>
  );
}
