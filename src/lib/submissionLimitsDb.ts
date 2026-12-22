import "server-only";
import { createServiceClient } from "@/lib/supabase/service";
import {
  DAY_MS,
  clientAddress,
  isMissingTable,
  limitKeyHash,
  takeAgreementTicket,
  takeTicket,
  type LimitScope,
  type LimitStore,
  type StoredHit,
  type SubmissionTicket,
} from "@/lib/submissionLimits";
import {
  dropDayOldSignInLinks,
  takeSignInLinkTicket,
  takeSignInLinkTicketInMemory,
  type SignInLinkMemory,
  type SignInLinkStore,
} from "@/lib/signInLink";

// The table behind the submission limits (backlog #84, part 6; migration
// 0011). One row per counted try per key: the form, a keyed hash of the
// network address or of the email, and the time. Never the address or the
// email itself: takeTicket hashes them with the service-role key, a secret
// the server already holds and nothing else sees, and this store writes
// exactly the rows it is handed. Rows older than a day are deleted as the
// limits are checked.
//
// The count is takeTicket's (src/lib/submissionLimits.ts): record the try,
// then count, then take it back when it is over — atomic without a lock.
//
// This never blocks a form on its own trouble: before migration 0011 runs it
// logs one warning and lets everything through, as the routes always did; a
// read or write that fails lets the request through too.

/** The ticket of a form the limits do not apply to (off, or the table's trouble). */
const OPEN_TICKET: SubmissionTicket = { allowed: true, release: async () => {} };
/** At most one clean-up of day-old rows per server instance per ten minutes. */
const PURGE_EVERY_MS = 10 * 60 * 1000;

let warnedMissing = false;
let lastPurge = 0;

class LimitStoreError extends Error {
  constructor(code: string | null | undefined) {
    super(`submission_limits: ${code ?? "unknown"}`);
    this.name = "LimitStoreError";
  }
}

/** The table as a store: it writes exactly the rows it is handed. */
function limitStore(supabase: ReturnType<typeof createServiceClient>): LimitStore & SignInLinkStore {
  return {
    async insert(rows: { scope: string; key_hash: string }[]) {
      const { data, error } = await supabase.from("submission_limits").insert(rows).select("id");
      if (error) {
        // No table yet (0011), or a kind of row the table does not take yet
        // (its check, widened by 0015): not set up, never an error.
        if (isMissingTable(error) || error.code === "23514") return "missing";
        throw new LimitStoreError(error.code);
      }
      return ((data ?? []) as { id: string }[]).map((r) => r.id);
    },
    async readWindow(keys, since) {
      const { data, error } = await supabase
        .from("submission_limits")
        .select("id, key_hash, scope, created_at")
        .in("key_hash", keys)
        .gt("created_at", since)
        .limit(5000);
      if (error) throw new LimitStoreError(error.code);
      return (data ?? []) as StoredHit[];
    },
    async remove(ids) {
      if (ids.length === 0) return;
      const { error } = await supabase.from("submission_limits").delete().in("id", ids);
      if (error) console.error("[submission limits] take-back failed:", error.code ?? "unknown");
    },
  };
}

/** The sign-in links counted in this server's memory while the table fails: keyed hashes and times only. */
const signInLinkMemory: SignInLinkMemory = new Map();

/** How many accounts' sends the memory holds now: a number only, for `npm test` to see that day-old ones go. */
export function signInLinksHeldInMemory(): number {
  return signInLinkMemory.size;
}

/**
 * Count one sign-in link for this account, and say whether it may go: once a
 * minute and five a day (backlog #108; takeSignInLinkTicket). The count is in
 * the table. When the table cannot take it (migration 0015 has not run) or
 * could not be reached, it is counted in this server's memory instead
 * (backlog #128; takeSignInLinkTicketInMemory), so the link still goes out,
 * the sends stay limited, and nothing is kept on the account. Either way the
 * account is counted only as a keyed hash, with the time, and no count
 * outlives a day: what the memory holds a day on is dropped on every call,
 * whichever of the two counts this one.
 */
export async function checkSignInLinkLimit(accountId: string): Promise<boolean> {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  // Not set up: the route sends nothing then, so there is nothing to count.
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !secret || !accountId) return true;
  const accountKey = limitKeyHash(secret, "account", accountId);
  const now = Date.now();
  dropDayOldSignInLinks(signInLinkMemory, now);
  try {
    const ticket = await takeSignInLinkTicket(limitStore(createServiceClient()), { accountKey, now });
    if (ticket !== "missing") return ticket.allowed;
  } catch (err) {
    console.error("[sign-in-link] count failed:", err instanceof Error ? err.name : typeof err);
  }
  return takeSignInLinkTicketInMemory(signInLinkMemory, { accountKey, now });
}

/**
 * Count this try against its network address and its email, and say whether
 * it may go ahead. A refused try is not counted. The caller answers a refusal
 * with SUBMISSION_LIMIT_ERROR and a 429 before any work, and calls
 * `release()` when it then refuses the try for a reason of its own. `weight`
 * is how many hits it counts as: one, except an e-transfer, which counts once
 * for each player it covers.
 */
export async function checkSubmissionLimit(
  req: { headers: { get(name: string): string | null } },
  scope: LimitScope,
  email: string | null | undefined,
  weight = 1
): Promise<SubmissionTicket> {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !secret) return OPEN_TICKET;
  try {
    const supabase = createServiceClient();
    const store: LimitStore = limitStore(supabase);

    const now = Date.now();
    const ticket = await takeTicket(store, {
      secret,
      scope,
      address: clientAddress(req.headers),
      email,
      now,
      weight,
    });
    if (ticket === "missing") {
      if (!warnedMissing) {
        warnedMissing = true;
        console.warn("[submission limits] table not found: run migration 0011. Forms are not limited until then.");
      }
      return OPEN_TICKET;
    }
    if (!ticket.allowed) console.warn(`[submission limits] ${scope}: refused`);

    // Day-old rows go: nothing older is ever read, and none is kept.
    if (now - lastPurge > PURGE_EVERY_MS) {
      lastPurge = now;
      const { error: purgeError } = await supabase
        .from("submission_limits")
        .delete()
        .lt("created_at", new Date(now - DAY_MS).toISOString());
      if (purgeError) console.error("[submission limits] clean-up failed:", purgeError.code ?? "unknown");
    }
    return ticket;
  } catch (err) {
    console.error(
      "[submission limits] check failed; this request is not limited:",
      err instanceof Error ? err.name : typeof err
    );
    return OPEN_TICKET;
  }
}

/**
 * Count one written agreement against its own day's budget (backlog #2b;
 * takeAgreementTicket), and say whether it may go. A refused one is not
 * counted. `release()` gives it back when the email then did not go. With
 * no table, or one that cannot be reached, it is let through uncounted, as
 * the forms are.
 */
export async function checkAgreementLimit(
  req: { headers: { get(name: string): string | null } },
  email: string | null | undefined
): Promise<SubmissionTicket> {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !secret) return OPEN_TICKET;
  try {
    const ticket = await takeAgreementTicket(limitStore(createServiceClient()), {
      secret,
      address: clientAddress(req.headers),
      email,
      now: Date.now(),
    });
    if (ticket === "missing") return OPEN_TICKET;
    if (!ticket.allowed) console.warn("[submission limits] agreement: refused");
    return ticket;
  } catch (err) {
    console.error(
      "[submission limits] agreement count failed; this request is not limited:",
      err instanceof Error ? err.name : typeof err
    );
    return OPEN_TICKET;
  }
}
