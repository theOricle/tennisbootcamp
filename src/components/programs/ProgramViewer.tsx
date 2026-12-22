"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { INLINE_LIME_LINK } from "@/components/ui/MainAction";
import { TierLine } from "@/components/tiers";
import { trainingRoster } from "@/lib/householdView";
import { panelLine, panelRail, type PanelFit, type PanelPart } from "@/lib/panelFit";
import { playerTookQuiz } from "@/lib/quizStatus";
import { levelNumber } from "@/lib/tiers";

// The signed-in state of a program page (audit M32). The page itself is
// static (ISR, audit M39), so who is looking is read in the browser from
// /api/participants, the same session-gated list the forms use. A guest —
// and everyone while the read is in flight — sees the page as it is. A
// signed-in holder is already on Sina's list: instead of "Take the 2-minute
// quiz" (which would write a second quiz row), they see whether this
// program has a group for each player's level and age, and where one is if
// not (backlog #123, src/lib/panelFit.ts), and the one thing worth doing —
// keeping their availability current.

type ViewerPlayer = {
  id: string;
  name: string | null;
  relationship: string;
  level: number | null;
  /** Under 18 by the sign-up routes' rule (playerIsMinor); the age band, when there is one, decides. */
  isMinor?: boolean;
  /** The quiz answers on file, null when never asked ("" is "Prefer not to say"). */
  ageBand: string | null;
  selfLevel: string | null;
};

type Viewer = { state: "loading" | "guest" } | { state: "member"; players: ViewerPlayer[] };

let viewerRequest: Promise<Viewer> | null = null;

/** One read per page, shared by every island on it. */
function loadViewer(): Promise<Viewer> {
  viewerRequest ??= fetch("/api/participants", { credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : null))
    .then((d): Viewer => {
      if (!d?.signedIn) return { state: "guest" };
      const players = Array.isArray(d.participants) ? (d.participants as ViewerPlayer[]) : [];
      return { state: "member", players };
    })
    .catch((): Viewer => ({ state: "guest" }));
  return viewerRequest;
}

function useViewer(): Viewer {
  const [viewer, setViewer] = useState<Viewer>({ state: "loading" });
  useEffect(() => {
    let live = true;
    loadViewer().then((v) => {
      if (live) setViewer(v);
    });
    return () => {
      live = false;
    };
  }, []);
  return viewer;
}

/**
 * `guest` for visitors (and while loading), `member` for a signed-in holder.
 * A signed-out visitor is always a guest, whatever their browser once sent
 * (owner, 2026-11-18): a browser cannot tell who is at it.
 */
export function ViewerSwap({
  guest,
  member,
}: {
  guest: ReactNode;
  member: ReactNode;
}) {
  const viewer = useViewer();
  if (viewer.state === "member") return <>{member}</>;
  return <>{guest}</>;
}

function firstName(full: string | null): string {
  return (full ?? "").trim().split(/\s+/)[0] || "";
}

/** The players as the site's roster rule reads them, each keeping its row from the request. */
function rosterRows(players: readonly ViewerPlayer[]) {
  return players.map((p) => ({
    id: p.id,
    relationship: p.relationship,
    full_name: p.name,
    level: p.level,
    age_band: p.ageBand,
    self_level: p.selfLevel,
    player: p,
  }));
}

/**
 * Whether every player on the account is placed or has taken the quiz: only
 * then is there "nothing else" for the family to do (backlog #76), and never
 * while the page still offers them the quiz. Who trains and who took it are
 * the site's own two rules (src/lib/householdView.ts, src/lib/quizStatus.ts),
 * so a parent whose own row holds nothing is not counted beside their
 * children.
 */
export function everyPlayerPastQuiz(players: readonly ViewerPlayer[]): boolean {
  const roster = trainingRoster(rosterRows(players));
  return roster.length > 0 && roster.every((p) => playerTookQuiz(p));
}

/** The players who train, holder first when they do, by the dashboard's rule. */
function playersWhoTrain(players: readonly ViewerPlayer[]): ViewerPlayer[] {
  return trainingRoster(rosterRows(players)).map((row) => row.player);
}

/**
 * The timetable card's call to action for a signed-in holder (HolderPanel):
 * whether this program has a group for each player's level and age, and
 * where one is if not; the rail with the first placed player's marker; and
 * "Update my availability". Guests get `children` — the quiz and the
 * optional assessment, unchanged.
 *
 * A program page with group cards draws it twice, in the price box from md
 * and under the cards on a phone (backlog #76), each hidden with
 * `display: none` where the other shows, so a screen reader meets one at any
 * width. Both read the one request.
 */
export function ProgramViewerPanel({
  fit,
  ruled = true,
  children = null,
}: {
  /** The groups this program's page shows, and the other listed programs' (src/lib/panelFit.ts). */
  fit: PanelFit;
  /** The hairline that parts it from the price lines over it; false where nothing is over it. */
  ruled?: boolean;
  children?: ReactNode;
}) {
  const viewer = useViewer();
  if (viewer.state !== "member") return <>{children}</>;
  return <HolderPanel viewer={viewer} fit={fit} ruled={ruled} />;
}

/**
 * A group's name as a lime link may wrap: "High Performance Youth Bootcamp"
 * is wider than the panel on a 320px phone. It keeps the lime link's look,
 * and its focus ring is drawn round each line it takes. A program's name
 * ("Private Lessons") stays whole, as a lime link in a sentence does.
 */
const GROUP_NAME_LINK = [...INLINE_LIME_LINK.split(/\s+/).filter((c) => c !== "whitespace-nowrap"), "box-decoration-clone"].join(" ");

/** A run of a player's line: words, or a group or program as a lime link to it. */
function LinePart({ part }: { part: PanelPart }) {
  if (typeof part === "string") return <>{part}</>;
  return (
    <Link href={part.href} className={part.kind === "group" ? GROUP_NAME_LINK : INLINE_LIME_LINK}>
      {part.text}
    </Link>
  );
}

/**
 * What a signed-in holder sees, from the players the page's one request
 * lists: a line for each player who trains (backlog #123): a placed player's
 * tier and level, then the group here that trains at that level and takes
 * their age ("Maya: Intermediate · 3.0. The Intermediate Adult Bootcamp
 * trains at that level."), or why none does and where one is ("Leo:
 * Intermediate · 3.0. No group here trains at that level. Private Lessons
 * are for any age and level."); a player with no level, only when no group
 * here takes their age. The rail lights the levels of the groups here whose
 * ages take the first placed player, with their marker, and is left out
 * when none does.
 */
export function HolderPanel({
  viewer,
  fit,
  ruled = true,
}: {
  viewer: { players: readonly ViewerPlayer[] };
  fit: PanelFit;
  ruled?: boolean;
}) {
  const roster = playersWhoTrain(viewer.players);
  const lines = roster.flatMap((p) => {
    const parts = panelLine(p, fit);
    return parts ? [{ player: p, parts }] : [];
  });
  const several = viewer.players.length > 1;
  const first = roster.find((p) => levelNumber(p.level) !== null);
  const firstLevel = levelNumber(first?.level);
  const rail = first ? panelRail(first, fit.here) : null;
  const label = (p: ViewerPlayer) => (p.relationship === "self" ? "You" : firstName(p.name) || "Your player");

  return (
    // Marked, so a program photo's crop can follow the taller price box
    // (ProgramPhoto.crop, src/types/program.ts).
    <div data-viewer-panel className={ruled ? "mt-4 border-t border-[#B4E655]/20 pt-4" : undefined}>
      <p className="text-base font-semibold text-white md:text-sm">
        {several
          ? "Your players are on our list — keep their availability current."
          : "You're on our list — keep your availability current."}
      </p>
      <p className="mt-1 text-pretty text-base text-white/70 md:text-sm">
        Our coaches place every player by level and schedule.
        {everyPlayerPastQuiz(viewer.players) && " There is nothing else you need to do."}
      </p>
      {lines.length > 0 && (
        <ul className="mt-3 space-y-1 text-pretty text-base text-white/85 md:text-sm">
          {lines.map(({ player, parts }) => (
            <li key={player.id}>
              <span className="font-semibold text-white">{label(player)}</span>:{" "}
              {parts.map((part, i) => (
                <LinePart key={i} part={part} />
              ))}
            </li>
          ))}
        </ul>
      )}
      {rail && first && firstLevel !== null && (
        <TierLine
          variant="rail"
          size="sm"
          {...rail}
          marker={{ level: firstLevel, label: label(first) }}
          labels="ends"
          className="mt-3"
        />
      )}
      <Button variant="primary" href="/dashboard#availability" className="mt-4 w-full">
        {several ? "Update availability" : "Update my availability"}
      </Button>
      <Button variant="secondary" href="/dashboard" className="mt-3 w-full">
        Open your dashboard
      </Button>
    </div>
  );
}
