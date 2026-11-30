import { redirect } from "next/navigation";
import { Suspense } from "react";
import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import { programGroups, programs, listedPrograms } from "@/content/programs";
import {
  getAllCohorts,
  getOpenCohortsForPlayers,
  getSessionsForCohorts,
  type CohortSessionRow,
} from "@/lib/cohortsDb";
import { isCohortPublic, todayIso } from "@/lib/cohortVisibility";
import {
  accountOpenCards,
  cardTakesEnrollment,
  groupCards,
  openBlockCards,
  privateTierMatches,
  suggestionsBesideCards,
} from "@/lib/groupBlocks";
import { readBlockSeats } from "@/lib/groupSeats";
import {
  listParticipantsForAccount,
  ensureSelfParticipant,
  type PlayerRecord,
} from "@/lib/players";
import { listInvitesForAccount, type AccountInvite } from "@/lib/cohortActions";
import { listUpcomingBookingsForAccount, type AccountBooking } from "@/lib/assessments";
import { accountCreditView } from "@/lib/assessmentCredit";
import { etransferRecipient } from "@/lib/paymentTransitions";
import { programTakesPlayerAge, suggestProgramsFor } from "@/lib/programCatalog";
import { hasLevel, placedSpanFor, type PlacedSpan } from "@/lib/tiers";
import { rosterVoice, trainingRoster } from "@/lib/householdView";
import { creditLine, heldCohortIds, nextStepFor, nothingOnFile, welcomeHeading } from "@/lib/dashboardState";
import { accountQuizStatus } from "@/lib/quizStatus";
import { accountRowsWithPaidSeats, accountSeatName } from "@/lib/paidSeats";
import { DashboardView, type DashboardEnrollment } from "./DashboardView";
import { DashboardErrorState, DashboardSkeleton } from "./DashboardStates";

export const metadata: Metadata = {
  title: "Dashboard",
  description: "Your Tennis Bootcamp training dashboard — enrollments and upcoming programs.",
  robots: { index: false, follow: false },
};

// ─── Data component ───────────────────────────────────────────────────────────

async function DashboardContent({
  userId,
  userEmail,
}: {
  userId: string;
  userEmail: string;
}) {
  const supabase = await createClient();

  // Everyone on this account, read with the holder's session (RLS) through the
  // shared players helper. A brand-new account gets its 'self' participant on
  // first load, so the page is never empty.
  await ensureSelfParticipant(userId).catch(() => null);

  const [playersResult, { data: enrollments, error: enrollError }, cohorts] = await Promise.all([
    listParticipantsForAccount(userId, supabase).then(
      (p) => ({ players: p, error: null as string | null }),
      (err: unknown) => ({
        players: [] as PlayerRecord[],
        error: err instanceof Error ? err.message : "player read failed",
      })
    ),
    supabase
      .from("enrollments")
      .select("id, cohort_id, program, participant_name, status, created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false }),
    getAllCohorts(),
  ]);
  const players = playersResult.players;
  const self = players.find((p) => p.relationship === "self") ?? players[0] ?? null;

  if (playersResult.error || enrollError) {
    return <DashboardErrorState />;
  }

  const firstName = self?.full_name?.trim().split(/\s+/)[0] || userEmail || "";
  const ownRows = (enrollments ?? []) as DashboardEnrollment[];
  const today = todayIso();
  const now = new Date().toISOString();
  const participantIds = players.map((p) => p.id);

  // The states fall-2026 players are in (audit M25): an invite on hold, an
  // e-transfer waiting on Sina, a booked assessment, an unused $20. Read with
  // the service client, scoped to this account's id, email and players.
  const [invites, bookings, creditView] = await Promise.all([
    listInvitesForAccount({ accountId: userId, email: userEmail, participantIds, cohorts }).catch(
      () => [] as AccountInvite[]
    ),
    listUpcomingBookingsForAccount({ accountId: userId, email: userEmail, participantIds, today }).catch(
      () => [] as AccountBooking[]
    ),
    // The one credit rule (src/lib/creditRules.ts): `ready` is what an
    // enrollment by this account takes off, and the only thing the line
    // below promises; `waiting` was booked under this address while signed
    // out and is named with the way to link it, never promised.
    accountCreditView({ accountId: userId, email: userEmail, participantIds }).catch(() => ({
      ready: [],
      waiting: [],
    })),
  ]);
  const credits = creditView.ready;

  // A seat the coach marked paid reads paid here too (backlog #108), also
  // when its sign-up row was typed another way than the account's player's
  // name, or no row was saved at all: the row follows the paid invite on
  // this page only (accountRowsWithPaidSeats). Nothing is written.
  const nameById = new Map(players.map((p) => [p.id, p.full_name]));
  const rows = accountRowsWithPaidSeats<DashboardEnrollment>(
    ownRows,
    invites.map((i) => ({
      id: i.id,
      cohort_id: i.cohort_id,
      status: i.status,
      paid_at: i.paid_at ?? null,
      // The account's player, else the name kept on the seat. Never the
      // payment note, which may hold the coach's words (108b).
      seatName: accountSeatName(i, nameById),
    })),
    (seat) => ({
      id: `seat-${seat.id}`,
      cohort_id: seat.cohort_id,
      program: null,
      participant_name: seat.seatName,
      status: "paid",
      created_at: seat.paid_at ?? now,
    }),
    // A row in one of the account's own players' names is that player's.
    players.map((p) => p.full_name)
  );

  // Who trains (audit M26): a holder who only registered a child is the
  // account, not a player — no unranked card, no availability card, no
  // "our coaches are placing you".
  const evidence = {
    participantIds: [
      ...invites.map((i) => i.participant_id ?? null),
      ...bookings.map((b) => b.participantId),
      ...credits.map((c) => c.participantId),
    ],
    enrollmentNames: rows.map((r) => r.participant_name),
  };
  const roster = trainingRoster(players, evidence);
  const voice = rosterVoice(roster, self?.id);

  const enrolledCohortIds = [...new Set(rows.map((e) => e.cohort_id).filter(Boolean))];
  // The open blocks (public, inviting or confirmed, not yet started), shown
  // as the same group cards as /programs, each with "Enroll" (owner,
  // 2026-11-19): not a block the account is already in, not a by-approval
  // one, and only those whose ages take one of its players (ages only, never
  // the level). Their seats are one sheet read, none while no block is open.
  // Until its first class has started, in Toronto time (the rule's own clock).
  const publicBlocks = cohorts.filter((c) => isCohortPublic(c));
  const [cohortSessions, tierMatches, blockSeats] = await Promise.all([
    getSessionsForCohorts(enrolledCohortIds),
    // Per player (audit M27): one numeric rule, the same one /enroll admits by.
    getOpenCohortsForPlayers(roster),
    readBlockSeats(publicBlocks),
  ]);
  const allOpenGroups = openBlockCards(groupCards(programGroups, publicBlocks, blockSeats));
  const openGroups = accountOpenCards(allOpenGroups, {
    enrolledCohortIds,
    // A spot held for the account, an open hold or a waiting e-transfer, is
    // the next step's, never also "Enroll" here (backlog #98).
    heldCohortIds: heldCohortIds(invites, now),
    players: roster.length > 0 ? roster : players,
  });
  const sessionsByCohort: Record<string, CohortSessionRow[]> = {};
  for (const s of cohortSessions) {
    (sessionsByCohort[s.cohort_id] ??= []).push(s);
  }
  // A cohort the account is already enrolled in isn't an "open for your tier"
  // pitch, and a cohort only lists the players its program's ages take (a
  // child is never offered an adult group on level alone). Private blocks
  // only: a public one is a card under "Groups with dates" already.
  const openForTier = privateTierMatches(tierMatches)
    .filter((m) => !enrolledCohortIds.includes(m.cohort.id))
    .map((m) => {
      const program = programs.find((p) => p.id === m.cohort.programId);
      return {
        cohort: m.cohort,
        players: program ? m.players.filter((p) => programTakesPlayerAge(program, p)) : m.players,
      };
    })
    .filter((m) => m.players.length > 0);

  const enrolledProgramIds = new Set(
    rows.map((e) => {
      const cohort = cohorts.find((c) => c.id === e.cohort_id);
      return cohort?.programId ?? e.program ?? "";
    })
  );
  // Suggestions come from the public catalog only, filtered by each player's
  // age band and level (audit M31) — the players who train, not the holder
  // of a child-only account; `programs` (above) still resolves retired ids
  // so old enrollment rows keep their title. A program whose groups with
  // dates are listed above them is left out: those cards carry its block.
  const suggestions = suggestionsBesideCards(
    suggestProgramsFor(roster, listedPrograms, enrolledProgramIds),
    openGroups
  );

  // The Placed state (audit L17, owner D6-B): a player with no level who is
  // enrolled in a tier-banded cohort shows that band instead of "Unranked".
  // Enrollment rows name the player, so a household matches rows by name; an
  // account with one player claims every row on it.
  const placedSpans: Record<string, PlacedSpan | null> = {};
  // A cancelled cohort places nobody (audit M30).
  const liveCohorts = cohorts.filter((c) => c.dbStatus !== "cancelled");
  for (const player of roster) {
    placedSpans[player.id] = placedSpanFor(player, rows, liveCohorts, {
      soloAccount: players.length === 1,
    });
  }

  const nextStep = nextStepFor({
    selfId: self?.id ?? null,
    roster,
    voice,
    enrollments: rows,
    cohorts,
    sessionsByCohort,
    programs,
    invites,
    bookings,
    recipientEmail: etransferRecipient(),
    today,
    now,
    // "Or pick a group with dates below." only when the list below shows one
    // a player can enroll in: a Full card alone is nothing to pick.
    groupsBelow: openGroups.some(cardTakesEnrollment),
    // "Or pick a group open at your level below." while "Open at your level"
    // lists a group, each with its own "Enroll" (backlog #88).
    levelGroupsBelow: openForTier.length > 0,
    // No quiz answers, times or level, and nothing booked, held, enrolled or
    // credited: the next step is the quiz (backlog #98).
    nothingOnFile: nothingOnFile({ players, enrollments: rows, invites, bookings, credits }),
  });
  const returning =
    rows.length > 0 || invites.length > 0 || bookings.length > 0 || roster.some((p) => hasLevel(p.level));

  return (
    <DashboardView
      heading={welcomeHeading(firstName, returning)}
      self={self}
      players={players}
      roster={roster}
      voice={voice}
      nextStep={nextStep}
      // Less any $20 a waiting e-transfer already took: its step says it once.
      creditLine={creditLine(credits, roster, self?.id ?? null, { invites, cohorts, today })}
      creditWaiting={creditView.waiting.length > 0}
      enrollments={rows}
      cohorts={cohorts}
      sessionsByCohort={sessionsByCohort}
      // "Coming up": every dated item the next step does not show.
      bookings={bookings}
      invites={invites}
      now={now}
      openForTier={openForTier}
      openGroups={openGroups}
      anyGroupOpen={allOpenGroups.length > 0}
      suggestions={suggestions}
      programs={programs}
      placedSpans={placedSpans}
      today={today}
      // The same rule the site chrome reads through /api/quiz-status (owner,
      // 2026-10-12): any player with a quiz answer, quiz availability or a level.
      quizTaken={accountQuizStatus(players).taken}
    />
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default async function DashboardPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/login");

  return (
    <main className="min-h-screen bg-[#061427] text-white">
      <div className="mx-auto max-w-6xl px-6 py-12">
        <Suspense fallback={<DashboardSkeleton />}>
          <DashboardContent userId={user.id} userEmail={user.email ?? ""} />
        </Suspense>
      </div>
    </main>
  );
}
