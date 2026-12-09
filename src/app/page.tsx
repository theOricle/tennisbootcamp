import type { Metadata } from "next";
import { JsonLd } from "@/components/JsonLd";
import { organizationJsonLd } from "@/lib/structuredData";
import { Hero } from "@/components/sections/Hero";
import { BootcampPoints } from "@/components/sections/BootcampPoints";
import { ProgramsGrid } from "@/components/sections/ProgramsGrid";
import { HowJoiningWorks } from "@/components/sections/HowJoiningWorks";
import { WhereAndWho } from "@/components/sections/WhereAndWho";
import { EventsList } from "@/components/sections/EventsList";
import { JoinClosing } from "@/components/sections/JoinClosing";
import { Container } from "@/components/layout/Container";

import { listedPrograms, programGroups } from "@/content/programs";
import { events } from "@/content/events";
import { SITE_DESCRIPTION } from "@/content/site";
import { getPublicCohorts } from "@/lib/cohortsDb";
import { readBlockSeats } from "@/lib/groupSeats";
import { anyBlockOpenToJoin, groupCards } from "@/lib/groupBlocks";

// Incremental static regeneration (audit M39), at the catalog's cadence: the
// admin's cohort actions revalidate this page with /programs
// (src/lib/cohortRevalidate.ts), so the closing's line, which reads whether
// a block is open, follows a change within the minute, or at once.
export const revalidate = 60;

export const metadata: Metadata = {
  title: { absolute: "Tennis Bootcamp — Where Athletes Evolve!" },
  description: SITE_DESCRIPTION,
  alternates: { canonical: "/" },
};

export default async function HomePage() {
  // No section for events that don't exist yet (audit M6): it returns with
  // the first real entry in src/content/events.ts.
  const hasRealEvents = events.some((e) => !e.placeholder);
  // Whether any group has a block open to join, read as /programs reads it
  // (backlog #115): the blocks, then their seats, so a full block does not
  // count. The closing says "Groups are open to join." only then. One read
  // of each on the server per rebuild, and no seat read while no block is
  // open; nothing is fetched in the browser.
  const publicCohorts = await getPublicCohorts();
  const seats = await readBlockSeats(publicCohorts);
  const open = anyBlockOpenToJoin(groupCards(programGroups, publicCohorts, seats));

  return (
    <main className="min-h-screen bg-[#061427] text-white">
      <JsonLd data={organizationJsonLd()} />
      <Hero />

      {/* What a bootcamp is, in three points, straight under the hero
          (owner, 2026-11-17; the words, owner 2026-11-19): Tennis and what
          it trains, Fitness and what it trains, the levels to climb. A thin
          full-bleed band; it carries its own Container. The Tennis and
          Fitness graphic that stood here is on About. */}
      <BootcampPoints />

      {/* One Container, one rhythm (audit H2). The three programs as compact
          photo cards with the five levels as a strip under them (owner,
          2026-10-13: "people want to see the programs first"); how joining
          works, three steps; where we train and who coaches, two plain
          columns; then the closing, on the main action (audit M13). The
          newsletter is the line at the top of the footer, on every page.
          No price anywhere on this page (owner, 2026-11-17): a bootcamp's
          price is on its group card and its program page. */}
      <Container className="space-y-10 pb-24 pt-10 md:space-y-[72px] md:pb-20 md:pt-14">
        <ProgramsGrid programs={listedPrograms} />
        <HowJoiningWorks />
        <WhereAndWho />
        {hasRealEvents && <EventsList events={events} title="Upcoming Events" />}
        <JoinClosing source="home-closing" open={open} />
      </Container>
    </main>
  );
}
