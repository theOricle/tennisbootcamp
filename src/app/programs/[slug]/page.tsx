import { notFound, permanentRedirect } from "next/navigation";
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import {
  ASK_ABOUT_LESSONS_HREF,
  CONTACT_EMAIL,
  groupsForProgram,
  listedPrograms,
  priceLineFor,
  programGroups,
  programs,
} from "@/content/programs";
import { EmailCapture } from "@/components/sections/EmailCapture";
import { GoodToKnow } from "@/components/sections/GoodToKnow";
import { JoinClosing } from "@/components/sections/JoinClosing";
import { LessonsClosing } from "@/components/sections/LessonsClosing";
import { ProgramGroupCard, TimesKeptWhole } from "@/components/sections/ProgramGroupCard";
import { CHIP_NEUTRAL } from "@/components/sections/ProgramCard";
import { Container } from "@/components/layout/Container";
import { Heading } from "@/components/ui/Heading";
import { Button } from "@/components/ui/Button";
import { QuizSideLine, QuizSideText } from "@/components/ui/MainAction";
import { TrackedButton } from "@/components/ui/TrackedButton";
import { formatStartDate } from "@/lib/cohorts";
import { getPublicCohorts } from "@/lib/cohortsDb";
import { readSeatSnapshot } from "@/lib/groupSeats";
import {
  cardPlace,
  cardsHeading,
  cardsLevelTags,
  cardsNextStart,
  cardsPlaces,
  cardsPrice,
  cardsScheduleLine,
  anyBlockOpenToJoin,
  groupCards,
} from "@/lib/groupBlocks";
import { seatsFromSnapshot } from "@/lib/seatCount";
import { readHeldDetail } from "@/lib/seatHoldsDb";
import { GROUPS_ANCHOR, JOIN_CTA_LABEL } from "@/lib/mainAction";
import { placeKey } from "@/content/locations";
import { PlaceLine } from "@/components/locations/LocationLine";
import {
  agesChipLabel,
  groupAgeLabel,
  isArrangedGroup,
  programLevelRange,
  programLevelTags,
} from "@/lib/programCatalog";
import { panelFit } from "@/lib/panelFit";
import { TIER_COUNT_WORD, TIER_LADDER_SPAN, tierById } from "@/lib/tiers";
import { LevelTag, TierLine } from "@/components/tiers";
import { TEXT_LINK_LIME } from "@/components/ui/TextLink";
import { JsonLd } from "@/components/JsonLd";
import { courseJsonLd } from "@/lib/structuredData";
import { ProgramViewerPanel, ViewerSwap } from "@/components/programs/ProgramViewer";

/**
 * The box a program's price, its schedule and its main button sit in, and on
 * a phone a signed-in holder's panel under the cards (backlog #76).
 */
const PRICE_BOX = "rounded-2xl border border-[#B4E655]/20 bg-[#B4E655]/5 p-5";

// Incremental static regeneration (audit M39): the page is served from the
// edge and rebuilt at most once a minute, so a cohort that has started drops
// off within a minute even with no admin change. The admin cohort actions
// also revalidate it at once (src/lib/cohortRevalidate.ts).
export const revalidate = 60;

/** Every listed program is built ahead; a retired slug still redirects on demand. */
export function generateStaticParams() {
  return programs.filter((p) => !p.unlisted).map((p) => ({ slug: p.slug }));
}

type PageProps = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const program = programs.find((p) => p.slug === slug);
  if (!program) return {};
  return {
    title: program.title,
    // Hand-written per program (audit M10); a slice cut words in half.
    description: program.metaDescription ?? program.description,
    alternates: { canonical: `/programs/${program.slug}` },
  };
}

export default async function ProgramDetailPage({ params }: PageProps) {
  const { slug } = await params;
  const program = programs.find((p) => p.slug === slug);
  if (!program) notFound();
  // Retired programs keep their id for old rows but have no public page
  // (next.config.ts redirects the known ones before the page is reached).
  if (program.unlisted) permanentRedirect("/programs");

  // Supabase only (backlog #1): public, inviting/confirmed, not yet started.
  // Draft, cancelled and past cohorts never reach this page.
  const publicCohorts = await getPublicCohorts();
  const openCohorts = publicCohorts.filter((c) => c.programId === program.id);

  // Live seat counts, from one read of the enrollment sheet per render (none
  // while the program has no public cohort; null = credentials not set or
  // the read failed). The cohort cards and the group cards share it, by the
  // block's id.
  // Seats held while someone pays count too (backlog #87), as on every card.
  const seatSnapshot = openCohorts.length > 0 ? await readSeatSnapshot() : null;
  const heldSeats = seatSnapshot ? await readHeldDetail(openCohorts.map((c) => c.id)) : null;
  const seatCounts: Record<string, number | null> = Object.fromEntries(
    openCohorts.map(
      (c) =>
        [c.id, seatSnapshot ? seatsFromSnapshot(seatSnapshot, c.id, c.capacityMax, heldSeats?.[c.id] ?? 0) : null] as const
    )
  );

  const hasOpenCohorts = openCohorts.length > 0;
  // Each open block's own card carries Join, to its sign-up page (owner,
  // 2026-11-19); the panel's main button scrolls to the cards.
  const quizHref = `/intake?program=${program.slug}`;
  const groups = groupsForProgram(program.slug);
  // One card per open block of this program, with its dates, class days,
  // place, price and seats left, and one per planned group with none ("Dates
  // coming soon"; owner, 2026-11-19 and 2026-11-20; src/lib/groupBlocks.ts).
  // Every heading, count, day list, place and "next starts" line on the page
  // reads these cards, never the planned lineup alone (fix round, #85),
  // which sets no place, day or time (owner, 2026-11-30).
  const cards = groupCards(groups, openCohorts, seatCounts).filter((c) => !isArrangedGroup(c.group));
  // Whether one of these cards shows a block open to join, one not full:
  // the closing's button scrolls to them, so it says "Groups are open to
  // join." only then (backlog #115), and that dates are coming while none
  // does.
  const open = anyBlockOpenToJoin(cards);
  // Where the program's groups train: each place its open blocks name, once.
  // The Course markup lists the clubs among them. The top of the page shows
  // them only when every card has a place, as the schedule line names days
  // only when every card has them: while one group's is still to be
  // announced, a club up there would read as the whole program's (backlog
  // #76). Each card says its own either way.
  const places = cardsPlaces(cards).filter((place) => place.kind !== "unset");
  const topPlaces = cards.every((card) => cardPlace(card).kind !== "unset") ? places : [];
  // How to pick, over the cards: the age only where the groups' ages differ
  // (backlog #76). Every adult group is 16 and up, so there the level picks.
  const agesDiffer = new Set(cards.map((card) => groupAgeLabel(card.group))).size > 1;
  // The schedule line in the panel: the cards' days and starts; a program
  // with no fixed class keeps its own line ("By arrangement").
  const scheduleLine = cards.length > 0 ? cardsScheduleLine(cards) : program.schedule;
  // Null for a program with no stated price: no Course markup. It names a
  // club only where an open block of the program trains at one, and its
  // search description is the schedule line above, so it names the class
  // days and times once the blocks set them.
  const courseLd = courseJsonLd(
    program,
    places.flatMap((place) => (place.kind === "club" ? [place.location] : [])),
    scheduleLine
  );
  // The first class of the earliest open block the cards show.
  const nextStart = cardsNextStart(cards);
  // The panel's price sentence: the cards' price (one, or "From" the lowest,
  // with its class count), then the $20 mechanic in full; the program's own
  // line with no fixed class.
  const cardsPriceText = cards.length > 0 && program.priceSummary ? cardsPrice(cards, program.priceSummary) : null;
  const priceLine = cardsPriceText
    ? priceLineFor(`${cardsPriceText.charAt(0).toUpperCase()}${cardsPriceText.slice(1)}`)
    : program.priceLine;
  // The numeric span the program's groups together cover (the levels
  // section's ladder, where a group takes every level) and the level tags the
  // cards carry (owner, 2026-10-13): one per group, and one more for a block
  // at a level the lineup has none for.
  const range = programLevelRange(program);
  // What a signed-in holder's panel compares each player with (backlog
  // #123): the level tag and the ages of every group this page shows, open
  // blocks included, and of every other listed program's, so a player with
  // no group here is told where one is. Never the span above: Youth
  // Bootcamps runs from Beginner to High Performance with no Intermediate
  // group, and the Adult groups are for 16 and up.
  const fit = panelFit(program, groupCards(programGroups, publicCohorts), listedPrograms);
  const tags = cards.length > 0 ? cardsLevelTags(cards) : groups.length > 0 ? programLevelTags(groups) : [];
  const tagNames =
    tags === null
      ? "every level"
      : tags.map((id) => tierById(id).name).reduce((line, name, i, all) =>
          i === 0 ? name : i === all.length - 1 ? `${line} and ${name}` : `${line}, ${name}`, "");
  // A program with fixed classes lists them as group cards (owner,
  // 2026-10-12); one with no fixed class (private lessons) states its terms
  // in the panel instead, so the page never shows the same card twice.
  const scheduledGroups = groups.filter((g) => !isArrangedGroup(g));
  // The page's own group list, which the main button scrolls to.
  const groupListHref = scheduledGroups.length > 0 ? `#${GROUPS_ANCHOR}` : undefined;
  const arranged = scheduledGroups.length === 0 && !program.comingSoon;
  // "Three groups on Saturdays": counted from the cards shown, on the days
  // their classes run; "Three groups" while any card's days are not set.
  const groupsHeading = cards.length > 0 ? cardsHeading(cards) : "Groups";
  // On a phone the groups follow the title block (backlog #76), and what
  // their cards and "Good to know" say again keeps off the screen above them:
  // the paragraph and the price box show from md. A program with no cards
  // (private lessons) keeps both at every width: nothing under them says it
  // again, and the box holds that page's one ask.
  const fromMd = cards.length > 0 ? "hidden md:block" : "";

  return (
    <main className="min-h-screen bg-[#061427] text-white">
      {courseLd && <JsonLd data={courseLd} />}

      {/* Breadcrumb: on the header's left edge (one Container, audit H2),
          with landmark and current-page semantics (audit L6). */}
      <div className="border-b border-white/10">
        <Container as="nav" aria-label="Breadcrumb" className="py-1">
          <ol role="list" className="flex flex-wrap items-center gap-x-2 text-sm text-white/60">
            <li>
              <Link
                href="/programs"
                className="inline-flex min-h-[44px] items-center rounded transition-colors hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#B4E655]/50 focus-visible:ring-offset-2 focus-visible:ring-offset-[#061427]"
              >
                Our Programs
              </Link>
            </li>
            <li aria-hidden="true" className="text-white/60">›</li>
            <li>
              <span aria-current="page" className="text-white">{program.title}</span>
            </li>
          </ol>
        </Container>
      </div>

      {/* Hero: the program's photograph left, content right (owner 2026-10-12:
          people, not court diagrams). On a phone the photo is a shallow band
          (2:1) above the title, so the first group is on the first screen
          (backlog #76). From md the photo has no height of its own: it fills
          the rows beside it, so it always ends level with the text and no
          empty block sits under it. From lg those are the title block and
          the price box; on a tablet the title block alone, with the box
          across under both, since a photo as tall as both would be too
          narrow there to hold the player whole. Each photo says where its
          crop holds (Program.photo.crop), and one with two people in it gets
          a wider column from lg (Program.photo.pair). Photo, title, price:
          the order in the markup is the order seen, at every width. */}
      <Container className="pb-10 pt-6 md:py-14">
        <div
          className={`group/hero grid gap-y-5 md:grid-cols-[38%_minmax(0,1fr)] md:gap-x-12 md:gap-y-6 ${
            program.photo?.pair ? "lg:grid-cols-[46%_minmax(0,1fr)]" : ""
          }`.trim()}
        >
          {program.photo && (
            <figure className="relative aspect-[2/1] overflow-hidden rounded-2xl border border-white/10 bg-[#061427] md:aspect-auto lg:row-span-2">
              <Image
                src={program.photo.src}
                alt={program.photo.alt}
                width={program.photo.width}
                height={program.photo.height}
                sizes="(min-width: 1024px) 900px, (min-width: 768px) 560px, 100vw"
                priority
                className={`absolute inset-0 h-full w-full object-cover ${program.photo.crop}`}
              />
            </figure>
          )}

          {/* The title block */}
          <div>
            {/* Type, and the Coming Soon chip. Age and level are the chip
                row under the description (audit L8). */}
            <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              <span className="font-semibold text-[#B4E655]">{program.type}</span>
              {program.comingSoon && (
                // The neutral Coming Soon chip: 12px, dashed, no warning yellow (audit L3).
                <span className="ml-1 inline-flex min-h-6 items-center rounded-full border border-dashed border-white/25 bg-[#061427] px-2.5 py-1 text-xs font-medium text-white/85">
                  Coming Soon
                </span>
              )}
            </div>

            <Heading as="h1">{program.title}</Heading>
            <p className="mt-2 text-base text-white/60">{program.description}</p>

            {/* Who it is for and the levels it is built for, as chips: the
                ages from the groups in neutral white, then one level tag per
                group level (owner, 2026-10-13; audit L8, M37). */}
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <span className={CHIP_NEUTRAL}>{agesChipLabel(groups)}</span>
              {tags === null && <LevelTag level={null} />}
              {tags?.map((id) => (
                <LevelTag key={id} level={id} />
              ))}
            </div>

            {/* Where it trains (owner, 2026-10-12): each place its cards
                name, a club with its map link, once every card has one.
                Until then there is no line (backlog #76): the cards say it. */}
            {topPlaces.map((place) => (
              <PlaceLine key={placeKey(place)} place={place} mapLink className="mt-4" />
            ))}

            {/* At most about 65 characters a line; text-pretty, here and on
                the page's other body text, keeps a last line from holding
                one word (backlog #76). */}
            <p className={`mt-5 max-w-md text-pretty text-base leading-relaxed text-white/75 ${fromMd}`.trim()}>
              {program.longDescription}
            </p>
          </div>

          {/* ── Price, next cohort, quiz ──────────────────────────────────── */}
          <div className={`${PRICE_BOX} md:col-span-2 lg:col-span-1 ${fromMd}`.trim()}>
            {scheduleLine && (
              <p className="text-xs text-white/60">
                <TimesKeptWhole text={scheduleLine} />
              </p>
            )}
            {priceLine && (
              // Balanced, so a computer never leaves the Private Lessons
              // line's last two words on a line of their own.
              <p className="mt-3 text-balance text-base text-white md:text-sm">{priceLine}</p>
            )}
            {nextStart && (
              <p className="mt-3 text-sm font-semibold text-[#B4E655]">
                Next cohort starts {formatStartDate(nextStart)}
              </p>
            )}
            {/* The main button (owner, 2026-11-16; "Join a bootcamp"), to this
                page's own group list, with the quiz as a side line under
                it, for this program. A program booked by arrangement has
                no group to join: its lime button asks about lessons by
                email, the subject filled in (backlog #103; it opened the
                quiz until then, whose steps are about groups), and the
                address is under it as plain text, for a visitor with no
                mail app: the one button to that email (backlog #115), as
                on the program's row on /programs. Then the
                optional assessment as an outline pill at 44px, not 12px
                grey text (audit M12), for a scheduled program. A signed-in
                holder is already on our list: the panel shows them whether
                this program has a group for each player's level and age
                instead (M32, backlog #123). */}
            <ProgramViewerPanel fit={fit}>
              {groupListHref ? (
                <>
                  <Button variant="primary" href={groupListHref} className="mt-4 w-full" data-main-cta>
                    {JOIN_CTA_LABEL}
                  </Button>
                  <QuizSideLine source="program-detail" quizHref={quizHref} className="mt-3 text-center" />
                </>
              ) : (
                <>
                  <TrackedButton
                    variant="primary"
                    href={ASK_ABOUT_LESSONS_HREF}
                    track="lessons"
                    source="program-detail"
                    className="mt-4 w-full"
                    data-main-cta
                  >
                    Ask about lessons
                  </TrackedButton>
                  <p className="mt-2 select-all text-center text-[13px] text-white/60">{CONTACT_EMAIL}</p>
                </>
              )}
              {!arranged && (
                <>
                  <TrackedButton
                    variant="secondary"
                    href="/assessment/book"
                    track="assessment"
                    source="program-detail"
                    className="mt-3 w-full"
                  >
                    Book Your Assessment
                  </TrackedButton>
                  {/* Optional, never a step (joining flow, owner 2026-10-12);
                      the $20 mechanic is the price line above. */}
                  <p className="mt-2 text-center text-xs text-white/60">
                    Optional, if you want your level confirmed before you enroll.
                  </p>
                </>
              )}
            </ProgramViewerPanel>
          </div>
        </div>

        {/* The groups (owner, 2026-10-12; the short card, 2026-11-17): each
            its own card with its one level tag, the ages, the time, the
            club, the price and one button (level-led titles, 2026-10-13).
            The heading is the anchor the main button scrolls to, and the
            High Performance card is the anchor /programs/high-performance
            redirects to. The line over the cards says how to pick, then on a
            phone offers the quiz, whose other link is in the price box that
            shows from md (backlog #76). Then what is good to know, said once:
            week one on court, High Performance by approval where that group
            trains, the optional assessment, the policies. A program with no
            fixed class (private lessons) has no group to pick or move
            between, so neither section. */}
        {cards.length > 0 && (
          <>
            <section aria-labelledby={GROUPS_ANCHOR} className="mt-8 md:mt-12">
              <h2 id={GROUPS_ANCHOR} className="scroll-mt-24 text-xl font-semibold text-white">{groupsHeading}</h2>
              <p className="mt-2 max-w-2xl text-base text-white/70 md:text-sm">
                {agesDiffer ? "Pick a group by age and level." : "Pick a group by level."}{" "}
                <span className="md:hidden">
                  <QuizSideText source="program-detail" quizHref={quizHref} />
                </span>
              </p>
              <ul role="list" className="mt-5 grid gap-3 md:mt-6 md:grid-cols-3 md:gap-4">
                {cards.map(({ group: g, block }) => (
                  <li key={g.id} className="flex [&>*]:w-full">
                    <ProgramGroupCard
                      group={g}
                      block={block}
                      // With no public cohort the page carries its own
                      // newsletter form (and the footer hides its line), so
                      // "Notify me" points at that one.
                      notifyHref={hasOpenCohorts ? undefined : "#cohorts"}
                    />
                  </li>
                ))}
              </ul>
              {/* A signed-in holder's panel on a phone: under the cards, so
                  it never pushes them down as it loads (backlog #76). From
                  md it is in the price box; each copy is out of the page for
                  a screen reader where the other shows. */}
              <ViewerSwap
                guest={null}
                member={
                  <div className={`mt-6 ${PRICE_BOX} md:hidden`}>
                    <ProgramViewerPanel fit={fit} ruled={false} />
                  </div>
                }
              />
            </section>
            <GoodToKnow
              className="mt-12"
              headingSize="sub"
              source="program-good-to-know"
              approvalGroup={scheduledGroups.find((g) => g.joining === "approval")?.name}
            />
          </>
        )}

        {/* What's included */}
        {program.includes && program.includes.length > 0 && (
          <>
            <div className="mt-12 border-t border-white/10" />
            <div className="mt-10">
              <h2 className="text-xl font-semibold text-white">What&apos;s included</h2>
              <ul className="mt-4 grid gap-2 sm:grid-cols-2">
                {program.includes.map((item) => (
                  <li key={item} className="flex items-start gap-2.5 text-pretty text-base text-white/80 md:text-sm">
                    <svg
                      className="mt-1 h-4 w-4 shrink-0 text-[#B4E655] md:mt-0.5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2.5}
                      viewBox="0 0 24 24"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          </>
        )}

        {/* Levels in this program (audit M36, design specs §5.7; one level
            per group, owner 2026-10-13): the groups' level tags in words, the
            program's own plain line, and the ladder lit at those tiers, High
            Performance on top. Only when the groups carry tags. */}
        {range && (tags === null || tags.length > 0) && (
          <>
            <div className="mt-12 border-t border-white/10" />
            <section aria-labelledby="levels" className="mt-10 md:grid md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:gap-12">
              <div>
                <h2 id="levels" className="text-xl font-semibold text-white">Levels in this program</h2>
                <p className="mt-2 text-base font-semibold text-white">
                  {tags === null ? "All levels" : tagNames}
                  <span className="sr-only">
                    , on the {TIER_COUNT_WORD}-tier ladder from {TIER_LADDER_SPAN}
                  </span>
                </p>
                {program.levelNote && (
                  <p className="mt-2 text-pretty text-base leading-relaxed text-white/70 md:text-sm md:leading-relaxed">{program.levelNote}.</p>
                )}
                {!program.comingSoon && (
                  <p className="mt-2 text-pretty text-base leading-relaxed text-white/70 md:text-sm md:leading-relaxed">
                    {arranged
                      ? "Our coaches place every player on the ladder, from the quiz or on court."
                      : "Every group trains at one level, and your coach confirms yours on court in week one."}
                  </p>
                )}
                <Link href="/assessment#ladder" className={`mt-2 ${TEXT_LINK_LIME}`}>
                  How levels work →
                </Link>
              </div>
              <div className="mt-6 min-w-0 md:mt-0">
                {tags === null ? (
                  <TierLine variant="ladder" orientation="vertical" density="compact" span={range} />
                ) : (
                  <TierLine variant="ladder" orientation="vertical" density="compact" tiers={tags} />
                )}
              </div>
            </section>
          </>
        )}

        {/* With no open block, the program's own newsletter form, where the
            cards' "Notify me" lands. Each card says its dates are coming and
            so does the closing under the form, so for a visitor the form
            stands alone (backlog #76); a signed-in holder, who reads no
            closing, keeps their own line over it. With open blocks the cards
            above carry every date, time, price and seat, so nothing repeats
            them here (fix round, #85: the list of cohort cards that stood
            here told a by-approval group's seats as open). */}
        {!arranged && !hasOpenCohorts && (
          <>
            <div className="mt-12 border-t border-white/10" />
            {/* The anchor wraps the form, so a card's "Notify me" finds the
                email field under it (NotifyLink). */}
            <div id="cohorts" className="mt-10 scroll-mt-24">
              <ViewerSwap
                guest={null}
                member={
                  <p className="mb-6 max-w-lg text-pretty text-base leading-relaxed text-white/60 md:text-sm md:leading-relaxed">
                    You&apos;re on our list: our coaches place you in a group by level
                    and schedule, and your group, dates and price land on your dashboard.
                  </p>
                }
              />
              <EmailCapture source={`program_${program.slug}_email_capture`} />
            </div>
          </>
        )}

        {program.related && (
          <p className="mt-10 text-base leading-relaxed text-white/70 md:text-sm md:leading-relaxed">
            {program.related.text}{" "}
            <Link
              href={program.related.href}
              className="font-semibold text-[#B4E655] hover:underline"
            >
              {program.related.label} →
            </Link>
          </p>
        )}

        {/* The page closes on the main action, not a newsletter box (audit
            M13) — for a visitor: the button goes to this page's group list
            where it has one, and the side line to this program's quiz, 16px
            on a phone as every sentence on this page is (backlog #76); its
            line says groups are open only while one of them is (backlog
            #115). A signed-in holder is on our list already (audit M32);
            their next step sits in the panel. A program booked by
            arrangement closes on its own ask instead, for everyone, never
            on group bootcamps (backlog #115): its address links to the same
            email, so a signed-in holder, whose panel has no Ask about
            lessons, still has a way to ask. */}
        {arranged ? (
          <LessonsClosing className="mt-12" />
        ) : (
          <ViewerSwap
            guest={
              <JoinClosing
                className="mt-12 max-md:[&_p]:text-base"
                source="program-closing"
                open={open}
                quizHref={quizHref}
                href={groupListHref}
              />
            }
            member={null}
          />
        )}

        <div className="mt-6">
          <Link
            href="/programs"
            className="inline-flex min-h-[44px] items-center rounded text-sm text-white/60 transition-colors hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#B4E655]/50 focus-visible:ring-offset-2 focus-visible:ring-offset-[#061427]"
          >
            ← Back to all programs
          </Link>
        </div>
      </Container>
    </main>
  );
}
