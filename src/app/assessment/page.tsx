import { ASSESSMENT_CREDIT_MONTHS } from "@/content/policies";
import { TierLine } from "@/components/tiers";
import { TIER_COUNT_WORD, TIER_LADDER_SPAN, TIER_RERATE_LINE } from "@/lib/tiers";
import { TrackedButton, TrackedLink } from "@/components/ui/TrackedButton";
import { QuizSwap } from "@/components/quiz/QuizSwap";

const LEAVE_WITH = [
  "Your level, assigned by the coach",
  "A short written read on your game",
  "A group recommendation matched to your level and your weekly availability",
];

const FAQ: { q: string; a: string }[] = [
  {
    q: "What should I bring?",
    a: "A racquet if you have one, water, and court shoes. That's it — come ready to move.",
  },
  {
    q: "What if it rains?",
    a: "If weather cancels your slot, you rebook free — your $20 stays with your booking.",
  },
  {
    q: "Can my kid do this?",
    a: "Yes. For players under 18, a parent or guardian books and attends the assessment.",
  },
  {
    q: "How do groups form after?",
    a: "The coach assigns your level on court. We then group players at the same level who share free times, and invite you to a private group that fits both.",
  },
];

function CheckIcon() {
  return (
    <svg
      className="mt-0.5 h-5 w-5 shrink-0 text-[#B4E655]"
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
    >
      <path
        fillRule="evenodd"
        d="M16.7 5.3a1 1 0 0 1 0 1.4l-7.5 7.5a1 1 0 0 1-1.4 0l-3.5-3.5a1 1 0 1 1 1.4-1.4l2.8 2.79 6.8-6.79a1 1 0 0 1 1.4 0Z"
        clipRule="evenodd"
      />
    </svg>
  );
}

export default function AssessmentLandingPage() {
  return (
    <main className="min-h-screen bg-[#061427] text-white">
      <div className="mx-auto max-w-3xl px-6 py-16 sm:py-24">
        {/* Hero */}
        <section>
          <span className="text-xs font-semibold uppercase tracking-[0.2em] text-[#B4E655]">
            The Player Assessment
          </span>
          <h1 className="mt-4 text-3xl font-semibold leading-tight text-white sm:text-4xl md:text-5xl">
            Want your level confirmed on court first?
          </h1>
          {/* The quiz gives a likely level; our coaches set the level on
              court, at the assessment or in week one (backlog #75). The first
              sentence is About's and the program pages' own. text-pretty keeps
              the longer paragraph from ending on one word on a computer. */}
          <p className="mt-6 text-pretty text-base leading-relaxed text-white/70 sm:text-lg">
            Every group trains at one level, and your coach confirms yours on court
            in week one. The assessment is
            optional: 20&nbsp;minutes hitting with the coach — a short rally,
            groundstrokes under a little pressure, a few serves. You leave with
            your level, a written note on your game, and a group recommendation
            that matches both your level and your schedule.
          </p>
          <p className="mt-4 text-sm text-white/60">
            {/* A quiz-taker is not sent back to the quiz (owner, 2026-10-12). */}
            <QuizSwap
              guest={
                <>
                  Not sure you need it?{" "}
                  <TrackedLink
                    track="quiz"
                    source="assessment-page"
                    href="/intake"
                    className="font-semibold text-[#B4E655] underline-offset-2 transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B4E655]/50 focus-visible:ring-offset-2 focus-visible:ring-offset-[#061427] rounded"
                  >
                    Take the 2-minute quiz
                  </TrackedLink>{" "}
                  and our coaches place you from your answers.
                </>
              }
              taken={
                <>
                  You&apos;ve taken the quiz, so our coaches place you from your answers either
                  way.{" "}
                  <TrackedLink
                    track="quiz"
                    source="assessment-page"
                    href="/intake"
                    className="font-semibold text-[#B4E655] underline-offset-2 transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B4E655]/50 focus-visible:ring-offset-2 focus-visible:ring-offset-[#061427] rounded"
                  >
                    Take the 2-minute quiz
                  </TrackedLink>
                </>
              }
            />
          </p>
        </section>

        {/* Price block */}
        <section className="mt-10 rounded-2xl border border-[#B4E655]/25 bg-[#B4E655]/[0.06] p-6 sm:p-8">
          <p className="text-2xl font-bold text-white sm:text-3xl">
            $20 <span className="text-[#B4E655]">— comes off the price when you enroll</span>
          </p>
          <p className="mt-2 text-sm text-white/60 sm:text-base">
            The assessment is $20. If you enroll in a program in the{" "}
            {ASSESSMENT_CREDIT_MONTHS} months after it, that $20 comes off the
            price.
          </p>
          {/* The optional assessment is the outline secondary, never the lime
              quiz style (QA 2026-10-10; design-system.md, brand.md). */}
          <TrackedButton
            variant="secondary"
            href="/assessment/book"
            track="assessment"
            source="assessment-price"
            className="mt-6"
          >
            Book Your Assessment
          </TrackedButton>
        </section>

        {/* What you leave with */}
        <section className="mt-14">
          <h2 className="text-xl font-semibold text-white sm:text-2xl">
            What you leave with
          </h2>
          <ul className="mt-6 space-y-4">
            {LEAVE_WITH.map((item) => (
              <li key={item} className="flex items-start gap-3">
                <CheckIcon />
                <span className="text-base text-white/80">{item}</span>
              </li>
            ))}
          </ul>
        </section>

        {/* The ladder (audit H6, M36, L28): all five tiers with their
            blurbs, vertical on phones so nothing hides, horizontal from md.
            The home band and the About page link here. */}
        <section id="ladder" className="mt-14 scroll-mt-24">
          <h2 className="text-xl font-semibold text-white sm:text-2xl">
            The ladder you&apos;re climbing
          </h2>
          {/* Levels, never rungs, and the count and span from tiers.ts
              (backlog #75): the quiz gives a likely level, and our coaches
              set it on court. How and when a level moves is not said until
              the owner gives the line (TIER_RERATE_LINE, below). */}
          <p className="mt-3 text-sm leading-relaxed text-white/65 sm:text-base">
            Your level is one of {TIER_COUNT_WORD}, {TIER_LADDER_SPAN}.
            The 2-minute quiz gives a likely level, and our coaches set yours
            on court, at the assessment or in week one. The top level, High
            Performance, runs from 5.0 to 7.0, so the climb carries on inside it.
          </p>
          <div className="mt-6 md:mt-8">
            <TierLine variant="ladder" orientation="responsive" showBlurbs />
          </div>
          {TIER_RERATE_LINE && (
            <p className="mt-6 text-sm leading-relaxed text-white/65">{TIER_RERATE_LINE}</p>
          )}
        </section>

        {/* FAQ */}
        <section className="mt-14">
          <h2 className="text-xl font-semibold text-white sm:text-2xl">
            Good to know
          </h2>
          <dl className="mt-6 divide-y divide-white/10">
            {FAQ.map(({ q, a }) => (
              <div key={q} className="py-5">
                <dt className="text-base font-semibold text-white">{q}</dt>
                <dd className="mt-2 text-sm leading-relaxed text-white/65">{a}</dd>
              </div>
            ))}
          </dl>
          {/* No club-membership line here: it names one club's season, and
              an assessment's place is its slot's own (owner, 2026-11-30).
              The booking email shows it for a slot at that club. */}
        </section>

        {/* Closing CTA */}
        <section className="mt-14 border-t border-white/10 pt-10 text-center">
          <p className="text-lg font-medium text-white">
            Twenty minutes decides the next season of your game.
          </p>
          <TrackedButton
            variant="secondary"
            href="/assessment/book"
            track="assessment"
            source="assessment-closing"
            className="mt-6"
          >
            Book Your Assessment
          </TrackedButton>
        </section>
      </div>
    </main>
  );
}
