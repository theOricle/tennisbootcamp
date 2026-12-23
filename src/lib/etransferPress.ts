// One "I've sent it" at a time for a seat, and the account email's retry
// (backlog #129).
//
// Two presses at the same instant each read that nothing was recorded yet,
// so each made the child's row and each sent the instructions and the
// coach's notice. The seat hold could not tell them apart: the claim renews
// the same hold for both.
//
// Here a press takes the seat's turn before it records anything: one row in
// public.payment_flags, unique by (kind, ref), named by the seat's hold. The
// row is open (resolved_at null) while a press has the turn and closed when
// the press ends, whichever way it ends. The press that has it records and
// tells. A press that finds it taken waits for the other to finish and then
// reads what that press left: the child's row and its hold, so it makes no
// second row and sends nothing.
//
// The row stays once the turn is given back, and it keeps one fact: whether
// a press that had the turn recorded the seat (detail "recorded"). The next
// press to take the turn is handed that, so a press that read the seat's
// hold just before the other finished knows its read is out of date.
//
// The account email that failed is the second record here: a press whose
// account email the mail service refused leaves one open row naming the
// seat's hold, and a later press takes that row (one press only can) and
// sends the email again. An email that went leaves no open row, so it is
// never sent twice.
//
// Both use the table migration 0015 made, and need no migration of their
// own. That migration grants the server select, insert and update on the
// table and nothing else, so nothing here deletes a row: a turn is taken,
// taken over and given back, and a failure is noted and taken, each by one
// guarded write, so of two presses only one gets it. The rows name no
// group, so they never show under "Needs a look" (that list is read by
// group); they carry a hold's id and nothing about a person. Where the
// table is missing or cannot be reached, every function answers "off" and
// the route goes on as it did before: nothing here ever refuses a sign-up.

import "server-only";
import { createServiceClient } from "@/lib/supabase/service";

/** A press is recording this seat (ref: the seat hold's id). */
export const ETRANSFER_PRESS_KIND = "etransfer_press";
/** The account email for this seat's sign-up was refused (ref: the seat hold's id). */
export const ACCOUNT_EMAIL_FAILED_KIND = "account_email_failed";

/** A turn older than this was left by a press that never ended: it is taken over. */
export const PRESS_STALE_MS = 60_000;
/** How long a press waits for another to finish before going on as it did before. */
export const PRESS_WAIT_MS = 8_000;
const PRESS_STEP_MS = 120;
/** What a turn's row keeps once a press that had it recorded the seat. */
const RECORDED = "recorded";

function configured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

const refsOf = (holdIds: readonly string[]) => [...new Set(holdIds.filter(Boolean))];

export type PressTurn =
  /** The table is missing or unreachable: no turn is kept, as before. */
  | { status: "off" }
  /**
   * Every seat's turn is this press's. `recorded`: the seats, of these, that
   * a press which had the turn before has recorded.
   */
  | { status: "mine"; holdIds: string[]; recorded: string[] }
  /** Another press has one of the seats: this press has taken none. */
  | { status: "theirs"; holdIds: string[] };

type TurnRow = { ref: string; detail: string | null };

/**
 * Take the turn for these seats, all or none. A seat another press holds
 * answers "theirs" (and any turn taken on the way is given back, so two
 * presses listing the same children in a different order never wait on each
 * other). A turn that was given back is taken again at once. One left open
 * by a press that never ended is taken over once it is stale. Each of those
 * is one guarded write, so of two presses only one gets the turn. Never
 * throws.
 */
export async function takeEtransferPress(holdIds: readonly string[], now: Date = new Date()): Promise<PressTurn> {
  const refs = refsOf(holdIds);
  if (!configured() || refs.length === 0) return { status: "off" };
  const taken: string[] = [];
  const recorded: string[] = [];
  try {
    const supabase = createServiceClient();
    for (const ref of refs) {
      const { error } = await supabase.from("payment_flags").insert({
        kind: ETRANSFER_PRESS_KIND,
        ref,
        cohort_id: null,
        email: null,
        player_name: null,
        detail: null,
        stripe_session_id: null,
        created_at: now.toISOString(),
        resolved_at: null,
      });
      if (!error) {
        taken.push(ref);
        continue;
      }
      if (error.code !== "23505") {
        await giveBackEtransferPress(taken);
        return { status: "off" };
      }
      // The seat has had a turn before. Given back: it is taken again.
      const again = await supabase
        .from("payment_flags")
        .update({ resolved_at: null, created_at: now.toISOString() })
        .eq("kind", ETRANSFER_PRESS_KIND)
        .eq("ref", ref)
        .not("resolved_at", "is", null)
        .select("ref, detail");
      let mine = !again.error ? ((again.data as TurnRow[] | null) ?? []) : [];
      if (!again.error && mine.length === 0) {
        // Still open. Left by a press that never ended: taken over.
        const stale = new Date(now.getTime() - PRESS_STALE_MS).toISOString();
        const over = await supabase
          .from("payment_flags")
          .update({ created_at: now.toISOString() })
          .eq("kind", ETRANSFER_PRESS_KIND)
          .eq("ref", ref)
          .is("resolved_at", null)
          .lt("created_at", stale)
          .select("ref, detail");
        if (over.error) {
          await giveBackEtransferPress(taken);
          return { status: "off" };
        }
        mine = (over.data as TurnRow[] | null) ?? [];
      } else if (again.error) {
        await giveBackEtransferPress(taken);
        return { status: "off" };
      }
      if (mine.length === 0) {
        await giveBackEtransferPress(taken);
        return { status: "theirs", holdIds: [ref] };
      }
      taken.push(ref);
      if (mine[0].detail === RECORDED) recorded.push(ref);
    }
    return { status: "mine", holdIds: taken, recorded };
  } catch {
    await giveBackEtransferPress(taken);
    return { status: "off" };
  }
}

/**
 * The press has ended: its seats' turns are free. `recorded` are the seats,
 * of these, the press recorded: their rows say so from now on. Never throws.
 */
export async function giveBackEtransferPress(holdIds: readonly string[], recorded: readonly string[] = []): Promise<void> {
  const refs = refsOf(holdIds);
  if (!configured() || refs.length === 0) return;
  const done = refsOf(recorded).filter((ref) => refs.includes(ref));
  const rest = refs.filter((ref) => !done.includes(ref));
  const close = async (list: string[], patch: Record<string, unknown>) => {
    if (list.length === 0) return;
    const { error } = await createServiceClient()
      .from("payment_flags")
      .update(patch)
      .eq("kind", ETRANSFER_PRESS_KIND)
      .in("ref", list)
      .is("resolved_at", null);
    if (error) console.error("E-transfer press turn not given back (non-blocking):", error.code ?? "unknown");
  };
  try {
    const now = new Date().toISOString();
    await close(done, { resolved_at: now, detail: RECORDED });
    await close(rest, { resolved_at: now });
  } catch (err) {
    console.error("E-transfer press turn not given back (non-blocking):", err instanceof Error ? err.name : typeof err);
  }
}

/**
 * Wait until the other press's turn on these seats has ended. True once it
 * has; false when the wait ran out or the table could not be read (the
 * caller then goes on as it did before). Never throws.
 */
export async function etransferPressEnded(
  holdIds: readonly string[],
  opts: { waitMs?: number; stepMs?: number } = {}
): Promise<boolean> {
  const refs = refsOf(holdIds);
  if (!configured() || refs.length === 0) return true;
  const until = Date.now() + (opts.waitMs ?? PRESS_WAIT_MS);
  const step = opts.stepMs ?? PRESS_STEP_MS;
  try {
    const supabase = createServiceClient();
    for (;;) {
      const stale = new Date(Date.now() - PRESS_STALE_MS).toISOString();
      const { data, error } = await supabase
        .from("payment_flags")
        .select("ref, created_at, resolved_at")
        .eq("kind", ETRANSFER_PRESS_KIND)
        .in("ref", refs)
        .is("resolved_at", null);
      if (error) return false;
      const open = ((data as { ref: string; created_at: string | null }[] | null) ?? []).filter(
        (row) => !row.created_at || row.created_at >= stale
      );
      if (open.length === 0) return true;
      if (Date.now() >= until) return false;
      await new Promise((resolve) => setTimeout(resolve, step));
    }
  } catch {
    return false;
  }
}

/**
 * The account email for these seats' sign-up was refused: kept, so a later
 * press sends it again. One open row a seat; a second note of the same seat
 * changes nothing, and a seat whose earlier failure was taken is noted
 * again. Never throws.
 */
export async function noteAccountEmailFailed(holdIds: readonly string[]): Promise<void> {
  const refs = refsOf(holdIds);
  if (!configured() || refs.length === 0) return;
  try {
    const supabase = createServiceClient();
    const now = new Date().toISOString();
    for (const ref of refs) {
      const { error } = await supabase.from("payment_flags").insert({
        kind: ACCOUNT_EMAIL_FAILED_KIND,
        ref,
        cohort_id: null,
        email: null,
        player_name: null,
        detail: null,
        stripe_session_id: null,
        created_at: now,
        resolved_at: null,
      });
      if (!error) continue;
      if (error.code !== "23505") return;
      const reopened = await supabase
        .from("payment_flags")
        .update({ resolved_at: null, created_at: now })
        .eq("kind", ACCOUNT_EMAIL_FAILED_KIND)
        .eq("ref", ref)
        .not("resolved_at", "is", null);
      if (reopened.error) return;
    }
  } catch {
    // Not kept: the button then does not retry, as before.
  }
}

/**
 * The seats, of these, whose account email was refused and is still owed:
 * taken by this call in one guarded write, so of two presses only one sends
 * it again. Empty when none is owed or the table cannot be reached. Never
 * throws.
 */
export async function takeFailedAccountEmails(holdIds: readonly string[]): Promise<string[]> {
  const refs = refsOf(holdIds);
  if (!configured() || refs.length === 0) return [];
  try {
    const { data, error } = await createServiceClient()
      .from("payment_flags")
      .update({ resolved_at: new Date().toISOString() })
      .eq("kind", ACCOUNT_EMAIL_FAILED_KIND)
      .in("ref", refs)
      .is("resolved_at", null)
      .select("ref");
    if (error) return [];
    return ((data as { ref: string }[] | null) ?? []).map((row) => String(row.ref));
  } catch {
    return [];
  }
}

/** The account email for these seats went: nothing is owed for them. Never throws. */
export async function clearAccountEmailFailed(holdIds: readonly string[]): Promise<void> {
  await takeFailedAccountEmails(holdIds);
}
