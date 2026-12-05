import Link from "next/link";
import { buttonClass } from "@/components/ui/Button";
import { MainAction } from "@/components/ui/MainAction";
import { SEAT_HELD_HEADING } from "@/lib/seatHolds";

// The sign-up page's panels that stand in for the wizard, and the one for a
// group with no open spot. Kept apart from page.tsx so `npm test` can draw
// the panel (src/scripts/test-payment-records.ts).

export const primaryButton =
  "inline-flex min-h-[44px] items-center rounded-full bg-[#B4E655] px-6 text-sm font-semibold text-[#061427] transition hover:brightness-110";
// The second button of a panel is the design system's outline secondary
// (backlog #110), the one "Browse Programs" wears everywhere else. It was a
// filled grey pill here and on every other panel of the sign-up pages.
export const secondaryButton = buttonClass("secondary");

/**
 * Under "This group is full" (108b). Signed out, the page knows nothing of
 * the visitor and has no address to write to, so it says only what is true
 * and what they can do next: other groups may have room, and a group is
 * picked by age and level, as the first joining step says. It promised an
 * email before 108b, and until backlog #110 its first sentence said the
 * heading over again ("Every spot in this group is taken.").
 * Signed in, our coaches place the account's players and write to its
 * address, so that line stays, as two plain sentences.
 */
export const FULL_LINE_SIGNED_OUT = "Other groups may have room. Pick one that fits your age and level.";
export const FULL_LINE_SIGNED_IN =
  "Our coaches will place you in the next group that fits your level and schedule. You'll hear by email.";

export function GateShell({ eyebrow, children }: { eyebrow: string; children: React.ReactNode }) {
  return (
    <main className="min-h-screen bg-[#061427] text-white">
      <div className="mx-auto max-w-xl px-6 py-20">
        <div className="rounded-3xl border border-white/10 bg-white/5 p-8 text-center">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#B4E655]">
            {eyebrow}
          </p>
          {children}
        </div>
      </div>
    </main>
  );
}

// Every seat is taken (audit M33). Before this the page answered a full
// cohort with a 404, which read as a broken link to a player holding a live
// invitation; the dashboard list no longer offers full groups either. The
// eyebrow names the group as its card does (backlog #88), never the coach's
// block label.
//
// The panel's actions follow the design system (backlog #108). Signed out,
// the lime button is the site's main one, "Join a bootcamp", to the groups,
// and the quiz is its side line, "Not sure which group? Take the 2-minute
// quiz": the quiz is never a lime button, and it was one here. The outline
// "Browse Programs" went from the signed-out panel, since the main button
// already leads to the same list, and so did "Not on our list yet? The
// 2-minute quiz puts you on it.", which the side line now says in the
// site's one wording. Signed in, the dashboard is the next step, with
// "Browse Programs" as the outline beside it (an outline in fact since
// backlog #110).
export function FullGate({
  eyebrow,
  signedIn,
  heldLine = null,
}: {
  eyebrow: string;
  signedIn: boolean;
  /**
   * Every open spot is held while someone pays, and none of them is paid for
   * yet (backlog #87): the page says so, and when a spot can come back,
   * instead of "This group is full".
   */
  heldLine?: string | null;
}) {
  return (
    <GateShell eyebrow={eyebrow}>
      <h1 className="mt-3 text-2xl font-semibold">{heldLine ? SEAT_HELD_HEADING : "This group is full"}</h1>
      <p className="mt-3 text-sm leading-relaxed text-white/65">
        {heldLine ?? (signedIn ? FULL_LINE_SIGNED_IN : FULL_LINE_SIGNED_OUT)}
      </p>
      {signedIn ? (
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link href="/dashboard" className={primaryButton}>
            Open your dashboard
          </Link>
          <Link href="/programs" className={secondaryButton}>
            Browse Programs
          </Link>
        </div>
      ) : (
        <MainAction source="enroll-full" className="mt-6 justify-center" />
      )}
    </GateShell>
  );
}
