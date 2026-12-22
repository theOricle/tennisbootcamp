// The sign-in link a signed-in account asks for when an assessment booked
// under its address is not on the account yet (backlog #84, safety review).
//
// A booking made signed out links to its account only when the address owner
// signs in through an emailed link, which proves the mailbox. A password
// session does not, so the dashboard and the sign-up page name the waiting
// $20 and offer this link; opening it links the booking, and the credit then
// applies whatever name was typed on the booking.
//
// The link goes to the account's own address and to nothing typed. It is sent
// only while a credit waits, at most once a minute and five times a day.
//
// Where the sends are counted (backlog #108): in the server's own table of
// counted submissions (migrations 0011 and 0015), one keyed hash of the
// account per send, checked and counted in one step (takeSignInLinkTicket).
// Before, the count sat in the account's user_metadata, which the account's
// own session can rewrite, and it was read and then written, so two requests
// at once both passed.
//
// When the table cannot take or give the count (migration 0015 has not run,
// or the database is in trouble), the send is counted in this server's own
// memory instead (takeSignInLinkTicketInMemory): the same keyed hash and the
// time of each send, dropped once a day old, and nothing written anywhere.
// The link still goes out, and nothing is kept on the account (backlog #128).
//
// The words the note shows, and the send rules. The route is
// src/app/api/auth/sign-in-link/route.ts.

/** Why the $20 is not on the account yet. */
export const CREDIT_WAITING_LEAD =
  "Your $20 assessment was booked under your email address while you were signed out, so it isn't on your account yet.";

/** What to do about it, by page: the dashboard, and the sign-up page's price. */
export const CREDIT_WAITING_STEP = {
  dashboard:
    "Open the sign-in link we email you, and that $20 comes off the price when you enroll in a program.",
  enroll: "Open the sign-in link we email you, and that $20 comes off this price at payment.",
} as const;

export type CreditWaitingPage = keyof typeof CREDIT_WAITING_STEP;

/** The button that sends the link. */
export const SIGN_IN_LINK_BUTTON = "Email me the sign-in link";

/** What the note says once the link is on its way. */
export const SIGN_IN_LINK_SENT = "Link sent. Open it from your inbox.";

/** What the note says when the send failed. */
export const SIGN_IN_LINK_FAILED =
  "Couldn't send the link. Try again, or email info@tennisbootcamp.ca.";

/** The email's subject; its body is the plain link email, with "sign in". */
export const SIGN_IN_LINK_SUBJECT = "Your Tennis Bootcamp sign-in link";

/** At most one link a minute. */
export const SIGN_IN_LINK_COOLDOWN_MS = 60_000;

/** At most this many links in a rolling day. */
export const SIGN_IN_LINK_DAILY_CAP = 5;

// ─── The count, in the server's own table ─────────────────────────────────────

/** The kind of row a counted sign-in link is (migration 0015 lets the table take it). */
export const SIGN_IN_LINK_SCOPE = "sign_in_link";

/** One counted send, as the table gives it back. */
export type SignInLinkHit = { id: string; key_hash: string; scope: string; created_at: string };

/** Where the sends are counted: the table, or rows in memory in `npm test`. */
export type SignInLinkStore = {
  /** Record one send; its ids, or "missing" when the table cannot take it yet. */
  insert(hits: { scope: typeof SIGN_IN_LINK_SCOPE; key_hash: string }[]): Promise<string[] | "missing">;
  /** Every hit for these keys newer than `since` (ISO), the caller's own included. */
  readWindow(keys: string[], since: string): Promise<SignInLinkHit[]>;
  /** Take these hits back. */
  remove(ids: string[]): Promise<void>;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Count one send for this account and say whether it may go, in one step: the
 * send is recorded first and the last day is read after, so of two requests
 * at the same moment each sees the other and at most one link goes out. A
 * send inside the minute, or past the day's five, takes its own record back
 * and is refused, so asking again while refused never pushes the wait out.
 * A read that fails takes the record back too, before the failure is passed
 * on: the caller then counts in memory, and a record nobody weighed never
 * stays to count against the account once the table answers again.
 *
 * The count is a rolling day, and nothing the account's own session can
 * write is read. `accountKey` is a keyed hash of the account's id, never the
 * id itself. "missing": the table cannot take the row yet (migration 0015 has
 * not run); the caller counts in memory (takeSignInLinkTicketInMemory).
 */
export async function takeSignInLinkTicket(
  store: SignInLinkStore,
  input: { accountKey: string; now: number }
): Promise<{ allowed: boolean } | "missing"> {
  const key = input.accountKey;
  const ids = await store.insert([{ scope: SIGN_IN_LINK_SCOPE, key_hash: key }]);
  if (ids === "missing") return "missing";
  const own = new Set(ids);
  let window: SignInLinkHit[];
  try {
    window = await store.readWindow([key], new Date(input.now - DAY_MS).toISOString());
  } catch (err) {
    await store.remove(ids).catch(() => {});
    throw err;
  }
  const earlier = window
    .filter((hit) => !own.has(hit.id) && hit.scope === SIGN_IN_LINK_SCOPE && hit.key_hash === key)
    .map((hit) => Date.parse(hit.created_at))
    .filter((at) => !Number.isNaN(at) && at > input.now - DAY_MS);
  // A stamp ahead of `now` (clock skew) counts as inside the minute.
  const insideMinute = earlier.some((at) => input.now - at < SIGN_IN_LINK_COOLDOWN_MS);
  if (insideMinute || earlier.length >= SIGN_IN_LINK_DAILY_CAP) {
    await store.remove(ids);
    return { allowed: false };
  }
  return { allowed: true };
}

// ─── The count, when the table fails ──────────────────────────────────────────

/** The sends counted in memory: the account's keyed hash → the time of each send. */
export type SignInLinkMemory = Map<string, number[]>;

/**
 * Drop every send a day old from the memory, and every account left with
 * none. Run on every ask for a link, whether the table or the memory counts
 * it, so what an outage left in memory is gone a day on even if the table
 * has answered ever since.
 */
export function dropDayOldSignInLinks(memory: SignInLinkMemory, now: number): void {
  for (const [key, sends] of memory) {
    const kept = sends.filter((at) => at > now - DAY_MS);
    if (kept.length === 0) memory.delete(key);
    else if (kept.length !== sends.length) memory.set(key, kept);
  }
}

/**
 * Count one send for this account in memory and say whether it may go: the
 * same rule as the table's, once a minute and five in a rolling day, and a
 * refused ask is not counted. For when the table fails, so a family is never
 * locked out of signing in by the table's trouble and the sends are still
 * limited.
 *
 * It keeps what the table keeps and no more: `accountKey`, a keyed hash of
 * the account's id (never the id), and the time of each send. Every send a
 * day old is dropped on each ask, whoever asks (dropDayOldSignInLinks), and
 * an account with none left is dropped whole. Nothing is written anywhere: the memory is this server
 * instance's own and goes when it does. Each instance counts on its own, so
 * across instances the limit is looser than the table's.
 */
export function takeSignInLinkTicketInMemory(
  memory: SignInLinkMemory,
  input: { accountKey: string; now: number }
): boolean {
  dropDayOldSignInLinks(memory, input.now);
  const earlier = memory.get(input.accountKey) ?? [];
  // A stamp ahead of `now` (clock skew) counts as inside the minute.
  const insideMinute = earlier.some((at) => input.now - at < SIGN_IN_LINK_COOLDOWN_MS);
  if (insideMinute || earlier.length >= SIGN_IN_LINK_DAILY_CAP) return false;
  memory.set(input.accountKey, [...earlier, input.now]);
  return true;
}
