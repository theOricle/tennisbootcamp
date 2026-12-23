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
//   - a paid row is a seat. Two paid rows in one name that no paid invite
//     names are two seats (backlog #110): each was paid for by card, so they
//     are two children with one name (twins signed up together, or one
//     after the other). Before, they counted as one, a full group read one
//     seat free and a group could miss its minimum by one. The same child
//     paid for twice also reads two until the coach refunds one: the second
//     payment is flagged for the coach as it lands (payment_flags);
//   - a paid invite that names a player with a paid row is that same seat,
//     however many rows are in that name: the coach's Mark paid moves every
//     row in the name, so a sign-up saved twice for one invited child stays
//     one seat;
//   - a paid invite that names a player with no paid row is a seat of its
//     own (the coach marked it paid and no sign-up row was saved), also when
//     a sibling has a paid row;
//   - two paid invites that name the same player are two seats (backlog
//     #108): two children with one name under one email each have a seat of
//     their own, and each invite is one payment. Before, the second was
//     taken for the first and a group could miss its minimum by one;
//   - a paid invite that names nobody is taken to be one of the paid rows
//     that no named invite accounts for (each row once), and a seat of its
//     own only when there are not enough of those;
//   - except one the coach marked paid by e-transfer once names are kept
//     apart (`ownSeat`; backlog #108): its mark moved no row, so it is a
//     seat of its own. Before, an invitation sent to an email alone and
//     marked paid with no sign-up, beside a sibling's card-paid row, counted
//     1 where 2 seats were paid.
// A test payment (test_paid) is never a seat.
//
// Pure: no Supabase import. src/scripts/test-seats-and-counting.ts drives it.

import { normalizeParticipantName } from "@/lib/participantInput";
import { sameChildName } from "@/lib/childName";

export type PaidInvite = {
  email: string | null;
  status: string;
  playerName?: string | null;
  /**
   * A seat of its own although it names nobody (backlog #108): the coach
   * marked it paid by e-transfer on a database that keeps the player's name
   * apart from the note (migration 0014). There, a mark on an invite that
   * names nobody moves no sign-up row, so no paid row can be this seat's,
   * and a sibling's paid row beside it is another seat. Set by paidInviteOf.
   */
  ownSeat?: boolean;
};

/**
 * One invite as the seat count reads it. `row` is the invite as stored;
 * `playerName` its player (the account's player, else the name on the seat).
 */
export function paidInviteOf(
  row: { email: string | null; status: string; payment_method?: string | null },
  playerName: string | null | undefined
): PaidInvite {
  const named = Boolean((playerName ?? "").trim());
  // The name column is there once 0014 has run: only then does a mark on a
  // nameless invite move no row.
  const namesStored = Object.prototype.hasOwnProperty.call(row, "player_name");
  return {
    email: row.email,
    status: row.status,
    playerName: playerName ?? null,
    ownSeat: namesStored && !named && row.payment_method === "etransfer",
  };
}
export type PaidEnrollment = { contact_email: string | null; participant_name: string | null; status: string };

/** One paid seat: whose inbox, and the player's name when a record gives one. */
export type PaidSeat = { email: string; participantName: string | null };

const PAID = "paid";

/** Every paid seat in one group, one entry per seat. */
export function paidSeatList(invites: readonly PaidInvite[], enrollments: readonly PaidEnrollment[]): PaidSeat[] {
  type Bucket = { invites: (string | null)[]; own: number; rows: Map<string, { name: string | null; count: number }> };
  const keyOf = (name: string | null | undefined) => normalizeParticipantName(name);
  const byEmail = new Map<string, Bucket>();
  const bucket = (raw: string | null | undefined): Bucket | null => {
    const email = (raw ?? "").trim().toLowerCase();
    if (!email) return null;
    let b = byEmail.get(email);
    if (!b) {
      b = { invites: [], own: 0, rows: new Map() };
      byEmail.set(email, b);
    }
    return b;
  };

  for (const invite of invites) {
    if (invite.status !== PAID) continue;
    const b = bucket(invite.email);
    if (!b) continue;
    const name = invite.playerName?.trim() || null;
    if (!name && invite.ownSeat) b.own += 1;
    else b.invites.push(name);
  }
  for (const row of enrollments) {
    if (row.status !== PAID) continue;
    const name = row.participant_name?.trim() || null;
    const b = bucket(row.contact_email);
    const key = normalizeParticipantName(name);
    if (!b) continue;
    // Every paid row is kept, in the name the family typed first: how many
    // seats the rows in one name are is settled below.
    const seen = b.rows.get(key);
    if (seen) seen.count += 1;
    else b.rows.set(key, { name, count: 1 });
  }

  const seats: PaidSeat[] = [];
  for (const [email, b] of byEmail) {
    // How many paid invites name each player: each is a payment, so two
    // that name one player are two seats (two children with one name).
    const invited = new Map<string, { name: string | null; count: number }>();
    let nameless = 0;
    for (const name of b.invites) {
      const key = keyOf(name);
      if (!key) {
        nameless += 1;
        continue;
      }
      const seen = invited.get(key);
      if (seen) seen.count += 1;
      else invited.set(key, { name, count: 1 });
    }
    // The paid rows first, in the names the family typed. Rows a paid
    // invite names: as many seats as those invites. Rows no paid invite
    // names: one seat each, so two children with one name who each paid by
    // card are two seats.
    const names: (string | null)[] = [];
    let unclaimedRows = 0;
    for (const [key, row] of b.rows) {
      const byInvite = invited.get(key)?.count ?? 0;
      const seats = byInvite > 0 ? byInvite : row.count;
      if (byInvite === 0) unclaimedRows += row.count;
      for (let i = 0; i < seats; i++) names.push(row.name);
    }
    // Then each invited player no paid row names.
    for (const [key, seen] of invited) {
      if (b.rows.has(key)) continue;
      for (let i = 0; i < seen.count; i++) names.push(seen.name);
    }
    // Then the invites that name nobody, beyond the rows no named invite
    // accounts for.
    for (let i = unclaimedRows; i < nameless; i++) names.push(null);
    // And each nameless invite whose mark moved no row: a seat of its own.
    for (let i = 0; i < b.own; i++) names.push(null);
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
   * player's name was kept), the rows in one player's name (at most `limit`
   * of them, oldest first, when another invite names the same player), or
   * none. `sameChild`: the seat names an account's player, and where the
   * Sheet has no row in the exact name its rows are found as the
   * database's were: the same child typed another way (sameChildName),
   * never a row in one of the `except` names (another invite's player).
   */
  sheet: "all" | "none" | { name: string; limit?: number; sameChild?: { except: string[] } };
  /**
   * The name the rows moved take (backlog #129): set when they were found
   * as the same child typed another way. The row and the seat then read one
   * name, so they are one seat and are counted once, as when the coach
   * matches a sign-up to a paid seat by hand.
   */
  takeName?: string;
};

/**
 * The coach marks one invite paid (or takes the mark back): only that
 * invite's player's sign-up rows move. Before, every pending row for the
 * email moved, so with two children on separate invites and one marked paid
 * both read paid, both counted, and a block could confirm a seat early.
 *
 *   - The invite names its player: the rows in that name, and no others.
 *   - No row is in its player's name (the family typed the name another
 *     way, or no sign-up row was saved), or the invite names nobody: no row
 *     moves. A row left over under the email can be a sibling's, a walk-in
 *     no invite names, so it is never taken for this invite's. The seat
 *     still counts, once, through the paid invite.
 *   - The Sheet is told the name as the row has it, so the database and the
 *     Sheet move the same rows.
 *   - Another invite for the same email names the same player and is still
 *     to be settled the same way (`sameNameOthers`; backlog #108): two
 *     children with one name. Each mark then moves one child's rows and
 *     leaves a row for each of the others, oldest first. Before, the first
 *     mark moved both children's rows, so the second child read paid before
 *     their transfer arrived. With no such invite every row in the name
 *     moves, so a sign-up saved twice for one child never leaves a row
 *     behind.
 *   - `namesStored` false is the database before migration 0014, with no
 *     name on the invite to go by: every row for the email, as before.
 *   - The invite names an account's player (`nameOnFile`) and no row is in
 *     that exact name (backlog #129): the rows in the same child's name
 *     typed another way move (sameChildName: the same first name, a middle
 *     name, an initial, a hyphen, an accent or a letter of the surname
 *     aside), and take the name on file (`takeName`). Signed out, the
 *     sign-up page starts on the invited child's name and the family may
 *     edit it: before, that child's sign-up record and Sheet row stayed
 *     pending after the coach marked the seat paid. A row in another
 *     invite's player's exact name (`otherSeatNames`) is that player's and
 *     never moves. A seat that names a typed player is still that exact
 *     name's.
 */
export function inviteRowPlan(input: {
  namesStored: boolean;
  /** The invite's player: the account's player, else the name kept on the seat. */
  seatName: string | null | undefined;
  /** The email's rows in the status being moved. */
  rows: readonly { id: string; participant_name: string | null; created_at?: string | null }[];
  /**
   * How many other invites for the same email name the same player and are
   * still in the status this mark moves out of. Left out, none.
   */
  sameNameOthers?: number;
  /** The seat's name is an account's player's name on file (the invite names that player). */
  nameOnFile?: boolean;
  /** The players the email's other invites in the group name: a row in one of those exact names is theirs. */
  otherSeatNames?: readonly (string | null | undefined)[];
}): InviteRowPlan {
  if (!input.namesStored) return { ids: input.rows.map((r) => r.id), sheet: "all" };
  const wanted = normalizeParticipantName(input.seatName);
  if (wanted) {
    const oldestFirst = (a: { created_at?: string | null }, b: { created_at?: string | null }) =>
      (a.created_at ?? "").localeCompare(b.created_at ?? "");
    const sameChild = input.nameOnFile === true;
    const exact = input.rows.filter((r) => normalizeParticipantName(r.participant_name) === wanted).sort(oldestFirst);
    // The same child typed another way, only when no row is in the exact name.
    const theirs = new Set((input.otherSeatNames ?? []).map((n) => normalizeParticipantName(n)).filter(Boolean));
    const edited =
      exact.length === 0 && sameChild
        ? input.rows
            .filter(
              (r) =>
                !theirs.has(normalizeParticipantName(r.participant_name)) && sameChildName(input.seatName, r.participant_name)
            )
            .sort(oldestFirst)
        : [];
    const own = exact.length > 0 ? exact : edited;
    if (own.length > 0) {
      const onFile = (input.seatName ?? "").trim();
      // The Sheet is told the name as the row has it. Rows found as the
      // same child typed another way take the name on file, so the Sheet is
      // told that name and finds its own rows the way these were found.
      const name = exact.length > 0 ? (own[0].participant_name ?? "").trim() : onFile;
      const extra = sameChild ? { sameChild: { except: [...theirs] } } : {};
      const takeName = exact.length === 0 ? { takeName: onFile } : {};
      const others = Math.max(0, Math.floor(input.sameNameOthers ?? 0));
      if (others === 0) return { ids: own.map((r) => r.id), sheet: { name, ...extra }, ...takeName };
      // One row at least, and one left for each other child of that name.
      const take = Math.max(1, own.length - others);
      return { ids: own.slice(0, take).map((r) => r.id), sheet: { name, limit: take, ...extra }, ...takeName };
    }
  }
  return { ids: [], sheet: "none" };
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

// ─── What a family sees when the seat is paid and the sign-up row is not ─────

/** The slice of a sign-up row the dashboard reads. */
export type AccountRow = { id: string; cohort_id: string; participant_name: string | null; status: string };
/** One of the account's invites: its group, its status, and its player's name when it has one. */
export type AccountSeat = { id: string; cohort_id: string; status: string; seatName: string | null; paid_at?: string | null };

const WAITING = ["pending", "pending_etransfer"];

/**
 * Who one of the account's invites is for, as its dashboard reads it: the
 * account's own player, else the name kept on the seat (migration 0014),
 * else nobody. Never the payment note (108b): the coach's "Mark paid" note
 * replaces it, and it was shown to the family as a player.
 */
export function accountSeatName(
  invite: { participant_id?: string | null; player_name?: string | null },
  playerNames: ReadonlyMap<string, string | null>
): string | null {
  const player = (playerNames.get(invite.participant_id ?? "") ?? "").trim();
  return player || (invite.player_name ?? "").trim() || null;
}

/**
 * The account's sign-up rows as its dashboard shows them (backlog #108).
 *
 * The coach marks a seat paid on its invite. The sign-up row moves with it
 * only when it is in the invite's player's name, so a row typed another way
 * (or no row at all, when the family never chose "I've sent the e-transfer")
 * left the family reading "Payment pending", or nothing, for a seat that is
 * paid and counted. Here, for each group:
 *
 *   - a paid invite no paid row answers to is an unmatched paid seat;
 *   - a waiting row that names no invite of the account's in that group,
 *     and none of the account's own players, is an unmatched row (a row in
 *     a sibling's name is that sibling's, and is never one);
 *   - when every unmatched row can be covered by an unmatched paid seat,
 *     those rows read paid; and a paid seat still left with no row at all is
 *     shown as a paid row of its own, in the invite's player's name, when it
 *     names one (a seat that names nobody adds no row).
 *   - with more unmatched rows than paid seats there is no telling whose is
 *     whose, so nothing changes: the coach matches the row by hand.
 *
 * Display only. Nothing is written, no row is moved, and the seat count
 * (paidSeatList) never reads this.
 */
export function accountRowsWithPaidSeats<T extends AccountRow>(
  rows: readonly T[],
  seats: readonly AccountSeat[],
  makeRow: (seat: AccountSeat) => T,
  /** The names of the account's own players. A waiting row in one of them is that player's. */
  householdNames: readonly (string | null | undefined)[] = []
): T[] {
  const key = (name: string | null | undefined) => normalizeParticipantName(name);
  const household = new Set(householdNames.map((n) => key(n)).filter(Boolean));
  const out = rows.map((row) => ({ ...row }));
  const extra: T[] = [];
  for (const cohortId of new Set(seats.filter((s) => s.status === PAID).map((s) => s.cohort_id))) {
    const mine = seats.filter((s) => s.cohort_id === cohortId);
    const here = out.filter((r) => r.cohort_id === cohortId);
    const paidRows = new Set(here.filter((r) => r.status === PAID).map((r) => key(r.participant_name)));
    const paidSeats = mine.filter((s) => s.status === PAID);
    const named = paidSeats.filter((s) => key(s.seatName));
    const withoutRow = named.filter((s) => !paidRows.has(key(s.seatName)));
    const namedKeys = new Set(named.map((s) => key(s.seatName)));
    const freeRows = [...paidRows].filter((k) => !namedKeys.has(k)).length;
    const nameless = paidSeats.filter((s) => !key(s.seatName));
    const unmatched = [...withoutRow, ...nameless.slice(Math.min(freeRows, nameless.length))];
    if (unmatched.length === 0) continue;
    const seatKeys = new Set(mine.map((s) => key(s.seatName)).filter(Boolean));
    // A row in another household player's name is that player's own sign-up
    // (108b): a sibling's abandoned card checkout beside a paid invite with
    // no row read "Paid", and the child who had paid was not shown at all.
    const waiting = here.filter(
      (r) => WAITING.includes(r.status) && !seatKeys.has(key(r.participant_name)) && !household.has(key(r.participant_name))
    );
    if (waiting.length > unmatched.length) continue;
    for (const row of waiting) row.status = PAID;
    // Any other waiting or paid row in the group is someone's sign-up
    // already on show; a paid seat is added only when the group shows the
    // account no row for it at all.
    for (const seat of unmatched.slice(waiting.length)) {
      // A seat that names nobody has nobody to show (108b): no row is made.
      if (!key(seat.seatName)) continue;
      if (here.some((r) => key(r.participant_name) === key(seat.seatName))) continue;
      extra.push(makeRow(seat));
    }
  }
  return [...out, ...extra];
}

// ─── The coach matches a sign-up to a paid seat by hand (backlog #108) ───────

/** Over the waiting rows offered under a paid invite. */
export const MATCH_SIGNUP_LEAD = "No sign-up is marked paid for this spot. Still waiting under this email:";

/** The button beside one waiting row: opens the confirm step. */
export function matchSignupButton(rowName: string | null): string {
  return `Mark ${(rowName ?? "").trim() || "this sign-up"} paid…`;
}

/**
 * The confirm step: what the server will write, and the one condition.
 * `seatName` is the seat's player as the server names it (the account's
 * player, or the name stored on the seat), or null for a seat that names
 * nobody. Never the invite's email (108b: the line read "…and take the
 * name p@example.com").
 *
 *   - the seat names a player: the sign-up takes that name;
 *   - the seat names nobody: the spot takes the sign-up's name.
 */
export function matchSignupLine(rowName: string | null, seatName: string | null): string {
  const typed = (rowName ?? "").trim();
  const seat = (seatName ?? "").trim();
  const lead = typed ? `${typed}'s sign-up will read paid for this spot` : "This sign-up will read paid for this spot";
  const names = seat
    ? seat.toLowerCase() === typed.toLowerCase()
      ? ""
      : ` and take the name ${seat}`
    : typed
      ? `, and the spot will take the name ${typed}`
      : "";
  return `${lead}${names}. Do this only if it is the same player. No other sign-up changes.`;
}

/** The seat's player as the server names it, for the admin page: never the email. */
export function inviteSeatName(invite: {
  participant_id?: string | null;
  participant_name?: string | null;
  player_name?: string | null;
  email?: string | null;
}): string | null {
  const player = invite.participant_id ? (invite.participant_name ?? "").trim() : "";
  const name = player || (invite.player_name ?? "").trim();
  return name && name.toLowerCase() !== (invite.email ?? "").trim().toLowerCase() ? name : null;
}

export const MATCH_SIGNUP_CONFIRM = "Mark sign-up paid";
