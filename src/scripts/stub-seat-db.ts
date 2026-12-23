// Import this file, after ./stub-server-only, before a module that reads or
// writes seats through the service-role client: src/lib/cohortActions.ts,
// src/lib/seatHoldsDb.ts, src/lib/assessmentCredit.ts. test-seats-and-counting.ts
// runs the real functions (the minimum-to-run check, the e-transfer match, the
// seat claim) against it.
//
// `npm test` has no database, so this stands in for one: tables held in
// memory, the query steps those modules use (select, insert, update, upsert,
// the filters, order, limit, single, a count), and the one database function,
// claim_seat_holds, answered by its TypeScript twin (planSeatClaim,
// src/lib/seatHolds.ts; test-seat-holds-sql.ts runs the function itself on
// a real Postgres and holds the two to the same answers). `setMigrated(false)` is the database before
// migration 0014: no seat_holds table, no claim function, no player_name
// column. Nothing here leaves this process, and it sets stand-in settings
// only (never a real key). Test-only: nothing under src/app or
// src/components imports it.

import Module from "node:module";
import { planSeatClaim, type OpenInvitation, type SeatHold } from "../lib/seatHolds";
import { paidInviteOf, paidSeatCount } from "../lib/paidSeats";
import { sameChildName } from "../lib/childName";

type Resolve = (this: unknown, request: string, ...rest: unknown[]) => string;
type Row = Record<string, unknown>;
type DbError = { code: string; message: string };
type Answer = { data: unknown; error: DbError | null; count?: number | null };

let tables: Record<string, Row[]> = {};
let migrated = true;
// New rows are stamped an hour back, a second apart, so "invited earlier" and
// "newest" are well defined and every stamp is in the past.
let clock = Date.now() - 60 * 60 * 1000;
let serial = 0;

/** Replace every table with these rows. */
export function setTables(next: Record<string, Row[]>): void {
  tables = Object.fromEntries(Object.entries(next).map(([name, rows]) => [name, rows.map((r) => ({ ...r }))]));
}

/** The rows of one table, as they stand. */
export function rowsOf(table: string): Row[] {
  return tables[table] ?? [];
}

/** false: the database as it is before migration 0014 runs. */
export function setMigrated(on: boolean): void {
  migrated = on;
}

// Migration 0015 (backlog #108): the payment_flags table. Off, it is missing.
let flagsMigrated = true;
export function setFlagsMigrated(on: boolean): void {
  flagsMigrated = on;
}

/**
 * Make chosen writes fail, as a database in trouble would: the test hands
 * back an error for the write it wants refused, or null to let it through.
 * `setWriteFailure(null)` clears it.
 */
type WriteFailure = (table: string, op: "insert" | "update" | "upsert", payload: Row | Row[] | null) => DbError | null;
let writeFailure: WriteFailure | null = null;
export function setWriteFailure(next: WriteFailure | null): void {
  writeFailure = next;
}

/**
 * Make chosen reads fail, as a database in trouble would (backlog #96): the
 * test hands back an error for the table whose rows can't be read, or null
 * to let the read through. `setReadFailure(null)` clears it.
 */
type ReadFailure = (table: string) => DbError | null;
let readFailure: ReadFailure | null = null;
export function setReadFailure(next: ReadFailure | null): void {
  readFailure = next;
}

/**
 * Run something right after a query is answered and before its caller reads
 * the answer (fix round 96b): a test places another request's steps exactly
 * between two steps of the function under test, as two requests at the same
 * moment would fall. The hook may run real reads and writes of its own; the
 * test guards against its own queries setting it off again.
 * `setAfterQuery(null)` clears it.
 */
type AfterQuery = (table: string, op: "select" | "insert" | "update" | "upsert" | "delete", payload: Row | Row[] | null) => Promise<void> | void;
/** Make the database function answer with an error (backlog #110), until cleared. */
type RpcFailure = (name: string) => DbError | "throw" | "empty" | null;
let rpcFailure: RpcFailure | null = null;
export function setRpcFailure(next: RpcFailure | null): void {
  rpcFailure = next;
}

/**
 * Which claim_seat_holds the database has: 0016's (the default, as on the
 * live database until migration 0019 runs there), or the one 0019 leaves.
 * A test of the new rule asks for it by name. With 0019 the database also
 * has its public.same_child_name().
 */
let claimRule: "0019" | "0016" = "0016";
export function setSeatClaimRule(rule: "0019" | "0016"): void {
  claimRule = rule;
}

/**
 * Called as the claim function is entered, before it reads a row: a test
 * holds one press there while another runs (two presses at the same
 * instant). The function itself still runs whole, as under its lock.
 */
type RpcGate = (name: string, args: Record<string, unknown>) => Promise<void> | void;
let rpcGate: RpcGate | null = null;
export function setRpcGate(next: RpcGate | null): void {
  rpcGate = next;
}

let afterQuery: AfterQuery | null = null;
export function setAfterQuery(next: AfterQuery | null): void {
  afterQuery = next;
}

const UNIQUE = (name: string): DbError => ({
  code: "23505",
  message: `duplicate key value violates unique constraint "${name}"`,
});

/** The unique indexes the code under test relies on, checked as the database would. */
function uniqueRefusal(table: string, incoming: Row, self?: Row): DbError | null {
  const rows = (tables[table] ?? []).filter((r) => r !== self);
  if (table === "payment_flags") {
    return rows.some((r) => r.kind === incoming.kind && r.ref === incoming.ref) ? UNIQUE("payment_flags_once") : null;
  }
  if (table === "seat_holds" && incoming.status === "held" && incoming.credit_booking_id) {
    // One live hold per $20 (seat_holds_live_credit).
    return rows.some((r) => r.status === "held" && r.credit_booking_id === incoming.credit_booking_id)
      ? UNIQUE("seat_holds_live_credit")
      : null;
  }
  return null;
}

export function newId(): string {
  serial += 1;
  return `00000000-0000-4000-8000-${String(serial).padStart(12, "0")}`;
}

const MISSING_TABLE = (table: string): DbError => ({
  code: "42P01",
  message: `relation "public.${table}" does not exist`,
});
const MISSING_COLUMN = (table: string, column: string): DbError => ({
  code: "PGRST204",
  message: `Could not find the '${column}' column of '${table}' in the schema cache`,
});

/** What 0014 adds: absent while `migrated` is false. */
function refusal(table: string, payload?: Row | Row[]): DbError | null {
  if (table === "payment_flags" && !flagsMigrated) return MISSING_TABLE(table);
  if (migrated) return null;
  if (table === "seat_holds") return MISSING_TABLE(table);
  const rows = payload ? (Array.isArray(payload) ? payload : [payload]) : [];
  if (table === "cohort_invites" && rows.some((r) => "player_name" in r)) return MISSING_COLUMN(table, "player_name");
  return null;
}

function defaults(table: string, row: Row): Row {
  clock += 1000; // each new row a second after the last, so "newest" is well defined
  const stamp = new Date(clock).toISOString();
  const out: Row = { id: newId(), created_at: stamp, ...row };
  // A counted try is stamped now: the limits read the last hour and day.
  if (table === "submission_limits" && !row.created_at) out.created_at = new Date().toISOString();
  if (table === "cohort_invites") {
    out.invited_at ??= stamp;
    out.user_id ??= null;
    out.participant_id ??= null;
    out.payment_method ??= null;
    out.payment_note ??= null;
    out.paid_at ??= null;
    if (migrated) out.player_name ??= null;
  }
  return out;
}

/** The columns that are uuids in the database, in every table the tests use. */
const UUID_COLUMNS = new Set(["id", "invite_id", "user_id", "participant_id", "account_id", "credit_booking_id", "cohort_id", "enrollment_id", "booking_id"]);

function query(table: string) {
  const filters: ((r: Row) => boolean)[] = [];
  const orders: { column: string; ascending: boolean }[] = [];
  let op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
  let payload: Row | Row[] | null = null;
  let conflict: string[] = [];
  let limit: number | null = null;
  let countOnly = false;

  const matching = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
  // A uuid column compared with a value that is no uuid: Postgres refuses
  // the whole statement (22P02), whatever else it asks. The tests' rows use
  // short ids ("i-ana") where the database has uuids, so the stand-in
  // refuses what neither can be: anything but letters, digits and hyphens.
  let badId: DbError | null = null;
  const notAnId = (column: string, values: readonly unknown[]) => {
    if (!UUID_COLUMNS.has(column)) return;
    const bad = values.find((v) => typeof v === "string" && !/^[0-9a-zA-Z-]+$/.test(v));
    if (bad !== undefined) badId = { code: "22P02", message: `invalid input syntax for type uuid: "${String(bad)}"` };
  };

  function run(): Answer {
    const refused = refusal(table, payload ?? undefined);
    if (refused) return { data: null, error: refused, count: null };
    if (badId) return { data: null, error: badId, count: null };
    tables[table] ??= [];
    if (op === "select" && readFailure) {
      const failed = readFailure(table);
      if (failed) return { data: null, error: failed, count: null };
    }
    // Migration 0015 grants the server select, insert and update on
    // payment_flags, and no delete: one is refused, as the database would.
    if (op === "delete" && table === "payment_flags") {
      return { data: null, error: { code: "42501", message: "permission denied for table payment_flags" }, count: null };
    }
    if (op === "delete") {
      const gone = new Set(matching());
      tables[table] = tables[table].filter((r) => !gone.has(r));
      return { data: [...gone], error: null };
    }
    if (op !== "select" && writeFailure) {
      const failed = writeFailure(table, op, payload);
      if (failed) return { data: null, error: failed, count: null };
    }
    if (op === "insert" || op === "upsert") {
      const incoming = (Array.isArray(payload) ? payload : [payload as Row]).map((r) => ({ ...r }));
      const written: Row[] = [];
      for (const row of incoming) {
        const clash = op === "insert" ? uniqueRefusal(table, row) : null;
        if (clash) return { data: null, error: clash, count: null };
        const twin =
          op === "upsert" && conflict.length > 0
            ? tables[table].find((r) => conflict.every((c) => r[c] === row[c]))
            : undefined;
        if (twin) continue; // ignoreDuplicates
        const full = defaults(table, row);
        tables[table].push(full);
        written.push(full);
      }
      return { data: written, error: null };
    }
    if (op === "update") {
      const hit = matching();
      for (const row of hit) {
        const clash = uniqueRefusal(table, { ...row, ...(payload as Row) }, row);
        if (clash) return { data: null, error: clash, count: null };
      }
      for (const row of hit) Object.assign(row, payload as Row);
      return { data: hit, error: null };
    }
    let rows = matching();
    for (const { column, ascending } of [...orders].reverse()) {
      rows = [...rows].sort((a, b) => {
        const x = String(a[column] ?? "");
        const y = String(b[column] ?? "");
        return ascending ? x.localeCompare(y) : y.localeCompare(x);
      });
    }
    const count = rows.length;
    if (limit !== null) rows = rows.slice(0, limit);
    return { data: countOnly ? null : rows.map((r) => ({ ...r })), error: null, count };
  }

  /** The answer, once the test's after-query step (if any) has run. */
  const settled = async (answer: Answer): Promise<Answer> => {
    if (afterQuery) await afterQuery(table, op, payload);
    return answer;
  };

  const one = (strict: boolean): Promise<Answer> => {
    const answer = run();
    if (answer.error) return settled(answer);
    const rows = (answer.data as Row[]) ?? [];
    if (strict && rows.length !== 1) {
      return settled({ data: null, error: { code: "PGRST116", message: "stand-in: not one row" } });
    }
    return settled({ data: rows[0] ?? null, error: null });
  };

  const q = {
    select: (_columns?: string, opts?: { count?: string; head?: boolean }) => {
      if (opts?.head) countOnly = true;
      return q;
    },
    insert: (rows: Row | Row[]) => {
      op = "insert";
      payload = rows;
      return q;
    },
    update: (patch: Row) => {
      op = "update";
      payload = patch;
      return q;
    },
    upsert: (rows: Row | Row[], opts?: { onConflict?: string }) => {
      op = "upsert";
      payload = rows;
      conflict = (opts?.onConflict ?? "").split(",").map((c) => c.trim()).filter(Boolean);
      return q;
    },
    // The submission limits take a counted try back (test-agreement-route.ts).
    delete: () => {
      op = "delete";
      return q;
    },
    eq: (column: string, value: unknown) => {
      notAnId(column, [value]);
      filters.push((r) => r[column] === value);
      return q;
    },
    neq: (column: string, value: unknown) => {
      notAnId(column, [value]);
      filters.push((r) => r[column] !== value);
      return q;
    },
    in: (column: string, values: readonly unknown[]) => {
      notAnId(column, values);
      filters.push((r) => values.includes(r[column]));
      return q;
    },
    is: (column: string, value: null) => {
      filters.push((r) => (r[column] ?? null) === value);
      return q;
    },
    not: (column: string, _op: string, value: null) => {
      filters.push((r) => (r[column] ?? null) !== value);
      return q;
    },
    gt: (column: string, value: string) => {
      filters.push((r) => String(r[column] ?? "") > value);
      return q;
    },
    lt: (column: string, value: string) => {
      filters.push((r) => String(r[column] ?? "") < value);
      return q;
    },
    ilike: (column: string, pattern: string) => {
      const wanted = pattern.replace(/\\/g, "").toLowerCase();
      filters.push((r) => String(r[column] ?? "").toLowerCase() === wanted);
      return q;
    },
    // As Postgres reads it: % for any run of characters, the rest as typed.
    like: (column: string, pattern: string) => {
      const wanted = new RegExp(`^${pattern.split("%").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
      filters.push((r) => wanted.test(String(r[column] ?? "")));
      return q;
    },
    order: (column: string, opts?: { ascending?: boolean }) => {
      orders.push({ column, ascending: opts?.ascending !== false });
      return q;
    },
    limit: (n: number) => {
      limit = n;
      return q;
    },
    single: () => one(true),
    maybeSingle: () => one(false),
    then: (resolve: (answer: Answer) => unknown, reject?: (err: unknown) => unknown) =>
      settled(run()).then(resolve, reject),
  };
  return q;
}

/** claim_seat_holds, by its TypeScript twin, on the rows in memory. */
async function rpc(name: string, args: Record<string, unknown>): Promise<Answer> {
  if (rpcGate && name === "claim_seat_holds") await rpcGate(name, args);
  return claimRpc(name, args);
}

function claimRpc(name: string, args: Record<string, unknown>): Promise<Answer> {
  const failed = rpcFailure?.(name) ?? null;
  if (failed === "throw") return Promise.reject(new Error("fetch failed"));
  if (failed === "empty") return Promise.resolve({ data: null, error: null });
  if (failed) return Promise.resolve({ data: null, error: failed });
  // Migration 0019's own helper: there once 0019 has run, and not before.
  if (name === "same_child_name" && migrated && claimRule === "0019") {
    return Promise.resolve({ data: sameChildName(String(args.p_on_file ?? ""), String(args.p_typed ?? "")), error: null });
  }
  if (name !== "claim_seat_holds" || !migrated) {
    return Promise.resolve({
      data: null,
      error: { code: "PGRST202", message: `Could not find the function public.${name} in the schema cache` },
    });
  }
  // As the function does inside its lock: the paid seats from the database's
  // own records (the larger of that and the caller's count), and the
  // group's invitations.
  const cohortId = String(args.p_cohort_id);
  const invites = (tables.cohort_invites ?? []).filter((r) => r.cohort_id === cohortId);
  const dbPaid = paidSeatCount(
    invites.map((r) =>
      paidInviteOf(
        r as { email: string | null; status: string; payment_method?: string | null },
        ((tables.participants ?? []).find((p) => p.id === r.participant_id)?.full_name as string | undefined) ??
          (r.player_name as string | null | undefined) ??
          null
      )
    ),
    (tables.enrollments ?? [])
      .filter((r) => r.cohort_id === cohortId)
      .map((r) => ({
        contact_email: (r.contact_email as string | null) ?? null,
        participant_name: (r.participant_name as string | null) ?? null,
        status: String(r.status ?? ""),
      }))
  );
  const plan = planSeatClaim(
    (tables.seat_holds ?? []) as SeatHold[],
    {
      cohortId,
      email: String(args.p_email),
      kind: args.p_kind as "card" | "etransfer",
      seatKeys: args.p_seat_keys as string[],
      creditBookingIds: args.p_credit_ids as (string | null)[],
      capacityMax: Number(args.p_capacity),
      paidSeats: Math.max(Number(args.p_paid), dbPaid),
      expiresAt: new Date(String(args.p_expires_at)),
      inviteIds: (args.p_invite_ids as string[] | null) ?? [],
    },
    new Date(),
    newId,
    // With the name on file of the account's player each names, as the
    // function joins it (0019).
    invites.map((r) => ({
      ...r,
      participant_name:
        ((tables.participants ?? []).find((p) => p.id === r.participant_id)?.full_name as string | undefined) ?? null,
    })) as unknown as OpenInvitation[],
    claimRule
  );
  tables.seat_holds = plan.holds;
  return Promise.resolve({
    data: plan.held
      ? { held: true, seats: plan.seats.map((s) => ({ key: s.key, id: s.id, credit: s.creditBookingId })) }
      : { held: false, by: plan.by },
    error: null,
  });
}

type AuthUser = { id: string; email: string } & Row;
let authUsers: AuthUser[] = [];
/**
 * The accounts the auth service knows, for a test that needs one (an
 * activated family, say). None by default, and then the auth stand-in is
 * as it always was: an email looked up finds nobody, and nothing more.
 */
export function setAuthUsers(next: AuthUser[]): void {
  authUsers = next.map((u) => ({ ...u }));
}

/** One account as the auth service holds it now, so a test can see whether anything was written to it. */
export function authUserOf(id: string): AuthUser | null {
  return authUsers.find((u) => u.id === id) ?? null;
}

/** The stand-in for src/lib/supabase/service.ts. */
export function createServiceClient() {
  // No accounts: an email looked up among the auth users finds nobody.
  if (authUsers.length === 0) {
    const auth = { admin: { listUsers: () => Promise.resolve({ data: { users: [], total: 0 }, error: null }) } };
    return { from: query, rpc, auth };
  }
  const auth = {
    admin: {
      listUsers: () => Promise.resolve({ data: { users: authUsers, total: authUsers.length }, error: null }),
      getUserById: (id: string) =>
        Promise.resolve({ data: { user: authUsers.find((u) => u.id === id) ?? null }, error: null }),
      // A write to an account: kept, so a test can see it (authUserOf).
      updateUserById: (id: string, patch: Row) => {
        const found = authUsers.find((u) => u.id === id);
        if (found) Object.assign(found, patch);
        return Promise.resolve({ data: { user: found ?? null }, error: found ? null : { status: 404, message: "stand-in: no such account" } });
      },
      // A sign-in link for an account it knows: a stand-in token, never a real one.
      generateLink: (params: { type: string; email: string }) =>
        Promise.resolve(
          authUsers.some((u) => u.email === params.email)
            ? { data: { properties: { hashed_token: "stand-in-token" } }, error: null }
            : { data: { properties: null }, error: { status: 404, message: "stand-in: no such account" } }
        ),
    },
  };
  return { from: query, rpc, auth };
}

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "stand-in";
process.env.SUPABASE_SERVICE_ROLE_KEY = "stand-in";
delete process.env.GOOGLE_SHEETS_SPREADSHEET_ID;
delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
delete process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;
delete process.env.RESEND_API_KEY;
delete process.env.STRIPE_SECRET_KEY;

const loader = Module as unknown as { _resolveFilename: Resolve };
const original = loader._resolveFilename;
const SERVICE = /[\\/]src[\\/]lib[\\/]supabase[\\/]service\.ts$/;

loader._resolveFilename = function (this: unknown, request: string, ...rest: unknown[]) {
  const resolved = original.call(this, request, ...rest);
  return SERVICE.test(resolved) ? __filename : resolved;
};
