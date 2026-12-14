"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { TierLine } from "@/components/tiers";
import { trainingRoster } from "@/lib/householdView";
import { playerTookQuiz } from "@/lib/quizStatus";
import { cohortAdmitsLevel, formatTierLevel, formatTierSpan, levelNumber } from "@/lib/tiers";

// The signed-in state of a program page (audit M32). The page itself is
// static (ISR, audit M39), so who is looking is read in the browser from
// /api/participants, the same session-gated list the forms use. A guest —
// and everyone while the read is in flight — sees the page as it is. A
// signed-in holder is already on Sina's list: instead of "Take the 2-minute
// quiz" (which would write a second quiz row), they see where their players'
// tiers sit against this program's span and the one thing worth doing —
// keeping their availability current.

type ViewerPlayer = {
  id: string;
  name: string | null;
  relationship: string;
  level: number | null;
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

/**
 * Whether every player on the account is placed or has taken the quiz: only
 * then is there "nothing else" for the family to do (backlog #76), and never
 * while the page still offers them the quiz. Who trains and who took it are
 * the site's own two rules (src/lib/householdView.ts, src/lib/quizStatus.ts),
 * so a parent whose own row holds nothing is not counted beside their
 * children.
 */
export function everyPlayerPastQuiz(players: readonly ViewerPlayer[]): boolean {
  const roster = trainingRoster(
    players.map((p) => ({
      id: p.id,
      relationship: p.relationship,
      full_name: p.name,
      level: p.level,
      age_band: p.ageBand,
      self_level: p.selfLevel,
    }))
  );
  return roster.length > 0 && roster.every((p) => playerTookQuiz(p));
}

/**
 * The timetable card's call to action for a signed-in holder: each ranked
 * player's tier against the program's span ("Maya: Intermediate · 3.0, inside this
 * program's levels"), the span rail with the first ranked player's marker,
 * and "Update my availability". Guests get `children` — the quiz and the
 * optional assessment, unchanged.
 *
 * A program page with group cards draws it twice, in the price box from md
 * and under the cards on a phone (backlog #76), each hidden with
 * `display: none` where the other shows, so a screen reader meets one at any
 * width. Both read the one request.
 */
export function ProgramViewerPanel({
  span,
  ruled = true,
  children = null,
}: {
  /** The program's level span (owner D2), or null when unset. */
  span: { min: number; max: number } | null;
  /** The hairline that parts it from the price lines over it; false where nothing is over it. */
  ruled?: boolean;
  children?: ReactNode;
}) {
  const viewer = useViewer();
  if (viewer.state !== "member") return <>{children}</>;

  const ranked = viewer.players.filter((p) => levelNumber(p.level) !== null);
  const several = viewer.players.length > 1;
  const first = ranked[0];
  const firstLevel = levelNumber(first?.level);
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
      {span && ranked.length > 0 && (
        <>
          <ul className="mt-3 space-y-1 text-pretty text-base text-white/85 md:text-sm">
            {ranked.map((p) => {
              const inside = cohortAdmitsLevel(p.level, span.min, span.max);
              return (
                <li key={p.id}>
                  <span className="font-semibold text-white">{label(p)}</span>: {formatTierLevel(p.level)},{" "}
                  {inside
                    ? "inside this program's levels"
                    : `outside this program's levels (${formatTierSpan(span.min, span.max)})`}
                  .
                </li>
              );
            })}
          </ul>
          <TierLine
            variant="rail"
            size="sm"
            span={span}
            marker={firstLevel !== null && first ? { level: firstLevel, label: label(first) } : null}
            labels="ends"
            className="mt-3"
          />
        </>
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
