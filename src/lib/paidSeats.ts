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
// counted per contact email: the larger of that email's paid invites and its
// paid enrollment rows (one per player's name, so a sign-up sent twice is not
// two seats). A test payment (test_paid) is never a seat.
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
    const count = Math.max(b.invites.length, b.rows.size);
    // Names from the enrollment rows first (the family typed them), then the
    // invites' players who are not among them, then seats with no name.
    const names: (string | null)[] = [...b.rows.values()].filter((n): n is string => Boolean(n));
    const have = new Set(names.map((n) => normalizeParticipantName(n)));
    for (const name of b.invites) {
      if (names.length >= count) break;
      if (!name || have.has(normalizeParticipantName(name))) continue;
      names.push(name);
      have.add(normalizeParticipantName(name));
    }
    while (names.length < count) names.push(null);
    for (const name of names.slice(0, count)) seats.push({ email, participantName: name });
  }
  return seats;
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
