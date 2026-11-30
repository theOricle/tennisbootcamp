// Who holds a paid seat in a group (backlog #87).
//
// Before, the minimum-to-run counted paid invites only. A person who walked in
// from a group card and paid by card has a paid enrollment row and no invite,
// so the coach read "0/3 paid to run", the group never confirmed and its class
// dates were never made. Now every paid seat counts, invited or not, and the
// minimum, the coach's "x/y paid to run", the reopen rule, the confirmation
// email and the Cancel cohort list all read this one list.
//
// A seat can leave two records: the invite it settled onto, and the
// enrollment row the sign-up saved. They are the same seat, so they are
// matched per contact email, by the player's name:
//   - a paid row is a seat (one per player's name, so a sign-up sent twice is
//     not two seats);
//   - a paid invite that names a player with a paid row is that same seat;
//   - a paid invite that names a player with no paid row is a seat of its
//     own (the coach marked it paid and no sign-up row was saved), also when
//     a sibling has a paid row;
//   - a paid invite that names nobody is taken to be one of the paid rows
//     that no named invite accounts for, and a seat of its own only when
//     there are not enough of those.
// A test payment (test_paid) is never a seat.
//
// Pure: no Supabase import. src/scripts/test-seats-and-counting.ts drives it.

import { normalizeParticipantName } from "@/lib/participantInput";

export type PaidInvite = { email: string | null; status: string; playerName?: string | null };
export type PaidEnrollment = { contact_email: string | null; participant_name: string | null; status: string };

/** One paid seat: whose inbox, and the player's name when a record gives one. */
export type PaidSeat = { email: string; participantName: string | null };

const PAID = "paid";

/** Every paid seat in one group, one entry per seat. */
export function paidSeatList(invites: readonly PaidInvite[], enrollments: readonly PaidEnrollment[]): PaidSeat[] {
  type Bucket = { invites: (string | null)[]; rows: Map<string, string | null> };
  const byEmail = new Map<string, Bucket>();
  const bucket = (raw: string | null | undefined): Bucket | null => {
    const email = (raw ?? "").trim().toLowerCase();
    if (!email) return null;
    let b = byEmail.get(email);
    if (!b) {
      b = { invites: [], rows: new Map() };
      byEmail.set(email, b);
    }
    return b;
  };

  for (const invite of invites) {
    if (invite.status !== PAID) continue;
    bucket(invite.email)?.invites.push(invite.playerName?.trim() || null);
  }
  for (const row of enrollments) {
    if (row.status !== PAID) continue;
    const name = row.participant_name?.trim() || null;
    const b = bucket(row.contact_email);
    const key = normalizeParticipantName(name);
    // One row per player: a sign-up saved twice for one player is one seat.
    if (b && !b.rows.has(key)) b.rows.set(key, name);
  }

  const seats: PaidSeat[] = [];
  for (const [email, b] of byEmail) {
    // The paid rows first, in the names the family typed.
    const names: (string | null)[] = [...b.rows.values()];
    const have = new Set(b.rows.keys());
    // Then each invited player no paid row names, once.
    let nameless = 0;
    for (const name of b.invites) {
      const key = normalizeParticipantName(name);
      if (!key) {
        nameless += 1;
        continue;
      }
      if (have.has(key)) continue;
      have.add(key);
      names.push(name);
    }
    // Then the invites that name nobody, beyond the rows no named invite
    // accounts for.
    const named = new Set(b.invites.map((n) => normalizeParticipantName(n)).filter(Boolean));
    const unclaimedRows = [...b.rows.keys()].filter((key) => !named.has(key)).length;
    for (let i = unclaimedRows; i < nameless; i++) names.push(null);
    for (const name of names) seats.push({ email, participantName: name });
  }
  return seats;
}

// ─── Which sign-up rows one invite's payment moves ───────────────────────────

/** Which of an email's sign-up rows a paid mark on one invite moves. */
export type InviteRowPlan = {
  /** The enrollment rows to move. */
  ids: string[];
  /**
   * The same on the Sheet: every row for the email (`all`, as before the
   * player's name was kept), the rows in one player's name, or none.
   */
  sheet: "all" | "none" | { name: string };
};

/**
 * The coach marks one invite paid (or takes the mark back): only that
 * invite's player's sign-up rows move. Before, every pending row for the
 * email moved, so with two children on separate invites and one marked paid
 * both read paid, both counted, and a block could confirm a seat early.
 *
 *   - The invite names its player: the rows in that name, and no others.
 *   - It names nobody (an invitation sent to the email alone), or no row is
 *     in its player's name (the family typed the name another way than the
 *     account has it): the one row that no other invite for the email names,
 *     when there is exactly one; otherwise none, and the seat still counts
 *     through the paid invite.
 *   - The Sheet is told the name as that row has it, so the database and the
 *     Sheet move the same row and the cards and the seat claim agree.
 *   - `namesStored` false is the database before migration 0014, with no
 *     name on the invite to go by: every row for the email, as before.
 */
export function inviteRowPlan(input: {
  namesStored: boolean;
  /** The invite's player: the account's player, else the name kept on the seat. */
  seatName: string | null | undefined;
  /** The email's rows in the status being moved. */
  rows: readonly { id: string; participant_name: string | null }[];
  /** The players the email's other invites in this cohort name. */
  otherNames: readonly (string | null | undefined)[];
}): InviteRowPlan {
  if (!input.namesStored) return { ids: input.rows.map((r) => r.id), sheet: "all" };
  const wanted = normalizeParticipantName(input.seatName);
  if (wanted) {
    const own = input.rows.filter((r) => normalizeParticipantName(r.participant_name) === wanted);
    if (own.length > 0) return { ids: own.map((r) => r.id), sheet: { name: (own[0].participant_name ?? "").trim() } };
  }
  const taken = new Set(input.otherNames.map((n) => normalizeParticipantName(n)).filter(Boolean));
  const free = input.rows.filter((r) => !taken.has(normalizeParticipantName(r.participant_name)));
  if (free.length !== 1) return { ids: [], sheet: "none" };
  const name = (free[0].participant_name ?? "").trim();
  return { ids: [free[0].id], sheet: name ? { name } : input.rows.length === 1 ? "all" : "none" };
}

/** How many paid seats a group has: what the minimum-to-run is weighed against. */
export function paidSeatCount(invites: readonly PaidInvite[], enrollments: readonly PaidEnrollment[]): number {
  return paidSeatList(invites, enrollments).length;
}

/** Paid seats by group, from rows that carry their group's id. */
export function paidSeatCounts(
  invites: readonly (PaidInvite & { cohort_id: string })[],
  enrollments: readonly (PaidEnrollment & { cohort_id: string | null })[]
): Map<string, number> {
  const ids = new Set<string>();
  for (const i of invites) ids.add(i.cohort_id);
  for (const e of enrollments) if (e.cohort_id) ids.add(e.cohort_id);
  const out = new Map<string, number>();
  for (const id of ids) {
    out.set(
      id,
      paidSeatCount(
        invites.filter((i) => i.cohort_id === id),
        enrollments.filter((e) => e.cohort_id === id)
      )
    );
  }
  return out;
}
