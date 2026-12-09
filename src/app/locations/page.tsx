import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";
import {
  LOCATIONS_LEAD,
  PLACE_GROUPS_LABEL,
  PLACE_TO_BE_ANNOUNCED,
  UNSET_PLACE_GROUPS_LABEL,
  WHERE_WE_TRAIN_CITY,
  placeKey,
  type BlockPlace,
} from "@/content/locations";
import { programGroups } from "@/content/programs";
import { getPublicCohorts } from "@/lib/cohortsDb";
import { readBlockSeats } from "@/lib/groupSeats";
import { anyBlockOpenToJoin, groupCards } from "@/lib/groupBlocks";
import { catalogHref, EMPTY_QUERY } from "@/lib/programFilters";
import { cardWhen, cardsByPlace } from "@/lib/locationCatalog";
import { membershipNoteFor } from "@/lib/membership";
import { Container } from "@/components/layout/Container";
import { PageStack } from "@/components/layout/PageStack";
import { Heading } from "@/components/ui/Heading";
import { Button } from "@/components/ui/Button";
import { PADDED_INLINE_LINK } from "@/components/ui/MainAction";
import { JoinClosing } from "@/components/sections/JoinClosing";
import { MapLink, PinIcon } from "@/components/locations/LocationLine";
import { TEXT_LINK_LIME } from "@/components/ui/TextLink";

// Our locations (owner, 2026-10-12; the place only from a block the coach
// opens, owner 2026-11-30): one card per place, from the same group cards
// /programs shows (backlog #99; src/lib/groupBlocks.ts). A club an open
// block names: its name and area, the map link (a Google Maps search, since
// no street address is published) and its club-membership line; a place
// typed in a block's note, as typed; and "Location to be announced", the
// city under it, for every group with no place yet (every planned group,
// and a block whose coach left no note). Each card lists its groups, group
// by group, under "What runs here" at a place, and under "Groups with no
// location yet" on the card with none: an open block's class days, times
// and dates, and a planned group with none in its card's own words. The
// page closes on the main action (audit M13).

// Incremental static regeneration, as /programs: the open blocks and their
// seats are read the way that page reads them, at most once a minute, so a
// row follows its group's card. A change to a block in admin or payment
// rebuilds it at once with /programs (COHORT_PAGES, src/lib/cohortRevalidate.ts;
// backlog #100). A read that fails lists every planned group as its card
// reads with no open block, never an error.
export const revalidate = 60;

/**
 * The search-result line: geography, then how a group's place is set (at
 * most 155 characters, audit M10). No weekday (backlog #99) and no club
 * (owner, 2026-11-30): a group's place comes only from a block the coach
 * opens, so the line stays true whatever the blocks say.
 */
const LOCATIONS_META_DESCRIPTION =
  "Where Tennis Bootcamp groups train in Toronto. Our coaches choose a location for each group, and this page lists the groups by location.";

/** The card's heading for a place: the club's name, the note as typed, or "Location to be announced". */
function placeTitle(place: BlockPlace): string {
  if (place.kind === "club") return place.location.name;
  return place.kind === "note" ? place.text : PLACE_TO_BE_ANNOUNCED;
}

/** A stable id for a place's heading: the club's id, the note's order on the page, or "unset". */
function placeHeadingId(place: BlockPlace, index: number): string {
  if (place.kind === "club") return `location-${place.location.id}`;
  return place.kind === "note" ? `location-note-${index}` : "location-unset";
}

export const metadata: Metadata = {
  title: "Locations",
  description: LOCATIONS_META_DESCRIPTION,
  alternates: { canonical: "/locations" },
};

/**
 * A program's title, a link on its own line: a 44px target on a phone
 * (design system; backlog #115) by inline padding, as the program titles on
 * /programs, so the line and its look stay as they were at every width.
 */
const PROGRAM_LINK = `underline-offset-4 hover:underline ${PADDED_INLINE_LINK}`;

/** A part that ends with a class's time: "12–1pm", "11am–12pm", "6:30–7:30pm" (formatClassHours). */
const ENDS_WITH_TIME = /\d(?:am|pm)?–\d\S*$/;

/**
 * "Saturdays 12–1pm, Wednesdays 6–7pm" with each day kept with its time
 * (backlog #100). Each part, one per time, is a box of its own
 * (inline-block), so the line breaks between parts, at a comma, and keeps a
 * part whole wherever it fits. A part wider than the row ("Wednesdays and
 * Saturdays 11:30am–12:30pm" on a small phone) wraps between its words, its
 * last day kept with the time and the time never broken, so no line of class
 * days pushes the page sideways. The words are the card's own
 * (formatClassDays).
 */
function ClassDaysKeptWhole({ text }: { text: string }) {
  // One part per time: a day with no time of its own ("Mondays" in "Mondays,
  // Wednesdays and Fridays 6–7pm") joins the part whose time it shares.
  const parts: string[] = [];
  let pending = "";
  for (const piece of text.split(", ")) {
    pending = pending ? `${pending}, ${piece}` : piece;
    if (ENDS_WITH_TIME.test(piece)) {
      parts.push(pending);
      pending = "";
    }
  }
  if (pending) parts.push(pending);
  return (
    <>
      {parts.map((part, i) => {
        const words = (i < parts.length - 1 ? `${part},` : part).split(" ");
        // The last day and its time stay together; the words before them may wrap.
        const kept = ENDS_WITH_TIME.test(part) ? Math.min(2, words.length) : words.length;
        const lead = words.slice(0, words.length - kept).join(" ");
        return (
          <Fragment key={`${i}-${part}`}>
            {i > 0 && " "}
            <span className="inline-block">
              {lead && `${lead} `}
              <span className="whitespace-nowrap">{words.slice(words.length - kept).join(" ")}</span>
            </span>
          </Fragment>
        );
      })}
    </>
  );
}

/**
 * The dates on one line: a block's "Dec 5, 2026 – Jan 13, 2027" never breaks
 * inside a date or at its dash (backlog #100), and "Dates coming soon" stays
 * whole too.
 */
function DatesKeptWhole({ text }: { text: string }) {
  return <span className="whitespace-nowrap">{text}</span>;
}

export default async function LocationsPage() {
  const publicCohorts = await getPublicCohorts();
  const seats = await readBlockSeats(publicCohorts);
  // One card per open block, and one per planned group with none, as on
  // /programs. No row shows a seat count; the seats keep the cards the same.
  const cards = groupCards(programGroups, publicCohorts, seats);
  // Each place the cards train at, the groups with none yet last.
  const places = cardsByPlace(cards);
  // The closing says "Groups are open to join." only while a card shows a
  // block open to join, one not full, as /programs reads it (backlog #115).
  const open = anyBlockOpenToJoin(cards);
  return (
    <main className="min-h-screen bg-[#061427] text-white">
      <div className="tb-gradient">
        <Container className="py-14 md:py-16">
          <Heading as="h1">Our Locations</Heading>
          <p className="mt-3 max-w-2xl text-pretty text-base text-white/75">{LOCATIONS_LEAD}</p>
        </Container>
      </div>

      <PageStack>
        <div>
          <ul role="list" className="space-y-6">
            {places.map(({ place, programs: here }, index) => {
              const headingId = placeHeadingId(place, index);
              // The club-membership line names one club's season, so it
              // shows only on that club's card (owner, 2026-11-30).
              const membership = place.kind === "club" ? membershipNoteFor(place.location) : null;
              return (
                <li key={placeKey(place) || "unset"}>
                  <section
                    aria-labelledby={headingId}
                    className="rounded-2xl border border-white/10 bg-white/[0.03] p-6 md:grid md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:grid-rows-[auto_1fr] md:gap-x-12 md:p-8"
                  >
                    {/* The place: a club's name, area and map; a typed
                        note as typed; or to be announced, with the city.
                        What runs there is the list beside it, so no summary
                        line repeats it. */}
                    <div className="min-w-0 md:col-start-1 md:row-start-1">
                      <span
                        aria-hidden="true"
                        className="flex h-11 w-11 items-center justify-center rounded-full border border-[#B4E655]/25 bg-[#B4E655]/10 text-[#B4E655]"
                      >
                        <PinIcon className="h-5 w-5" />
                      </span>
                      <h2 id={headingId} className="mt-4 break-words text-2xl font-semibold tracking-tight text-white">
                        {placeTitle(place)}
                      </h2>
                      {place.kind === "club" && (
                        <>
                          <p className="mt-1 text-base text-white/70">{place.location.area}</p>
                          <p className="mt-1">
                            <MapLink location={place.location} className={TEXT_LINK_LIME} />
                          </p>
                          {membership && (
                            <p className="mt-2 text-sm leading-relaxed text-white/60">{membership}</p>
                          )}
                        </>
                      )}
                      {place.kind === "unset" && (
                        <p className="mt-1 text-base text-white/70">{WHERE_WE_TRAIN_CITY}</p>
                      )}
                    </div>

                    {/* What runs here, program by program, each group on its own
                        line, as its card on /programs says when it runs: beside
                        the club from md, under it on a phone. The card with no
                        place names its list for what it is: the groups with no
                        location yet. */}
                    <div className="mt-8 min-w-0 border-t border-white/10 pt-6 md:col-start-2 md:row-span-2 md:row-start-1 md:mt-0 md:border-l md:border-t-0 md:pl-12 md:pt-0">
                      <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-[#B4E655]">
                        {place.kind === "unset" ? UNSET_PLACE_GROUPS_LABEL : PLACE_GROUPS_LABEL}
                      </h3>
                      <ul role="list" className="mt-4 space-y-6">
                        {here.map(({ program, cards: programCards }) => (
                          <li key={program.slug}>
                            <p className="text-base font-semibold tracking-tight text-white">
                              <Link href={`/programs/${program.slug}`} className={PROGRAM_LINK}>
                                {program.title} <span aria-hidden="true">→</span>
                              </Link>
                            </p>
                            {/* Each row: the group's name, then its class days
                                and times over its dates, at the row's right
                                edge. A line of class days breaks only at a
                                comma and the dates never break, so when they
                                do not fit beside a name at least 7rem wide (a
                                block twice a week, dates across a new year, on
                                a phone) they take a line of their own under
                                the name, still at the right edge, and never
                                squeeze it (backlog #100). */}
                            <ul role="list" className="mt-2 divide-y divide-white/10 border-y border-white/10">
                              {programCards.map((card) => {
                                const when = cardWhen(card);
                                return (
                                  <li
                                    key={card.group.id}
                                    className="flex flex-wrap items-start gap-x-4 gap-y-0.5 py-2.5 text-sm"
                                  >
                                    <span className="min-w-0 grow basis-28 text-white/90">{card.group.name}</span>
                                    <span className="ml-auto text-right tabular-nums text-white/70">
                                      <span className="block">
                                        <ClassDaysKeptWhole text={when.classDays} />
                                      </span>
                                      {when.dates && (
                                        <span className="block">
                                          <DatesKeptWhole text={when.dates} />
                                        </span>
                                      )}
                                    </span>
                                  </li>
                                );
                              })}
                            </ul>
                          </li>
                        ))}
                      </ul>
                    </div>

                    {/* The catalog at this club (every group, for a place
                        the dropdown cannot choose): under the place from md,
                        after the list on a phone. */}
                    <div className="mt-8 md:col-start-1 md:row-start-2 md:mt-6 md:self-start">
                      <Button
                        variant="secondary"
                        href={catalogHref(place.kind === "club" ? { ...EMPTY_QUERY, location: place.location } : EMPTY_QUERY)}
                        className="w-full sm:w-auto"
                      >
                        Browse Programs
                      </Button>
                    </div>
                  </section>
                </li>
              );
            })}
          </ul>
        </div>

        <JoinClosing source="locations-closing" open={open} />
      </PageStack>
    </main>
  );
}
