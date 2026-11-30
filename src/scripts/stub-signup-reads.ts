// Import this file, after ./stub-server-only, before a page that reads one
// block and who is signed in: the enrollment's confirmation page
// (src/app/enroll/[cohortId]/confirmed/page.tsx), which test-signup-leftovers.ts
// renders.
//
// That page reads the block through createServiceClient
// (src/lib/supabase/service.ts), only when the project's URL and service key
// are set, and the signed-in user and their latest enrollment through
// createClient (src/lib/supabase/server.ts), whose cookies exist only inside
// a request. `npm test` has neither a database nor a request, so this sets
// the settings to stand-in values (never a real key) and points both modules
// at the stand-in clients below. They answer from the rows a test hands over
// (setSignupReads), with the few query steps the page uses, and never leave
// this process. Test-only: nothing under src/app or src/components imports it.

import Module from "node:module";

type Resolve = (this: unknown, request: string, ...rest: unknown[]) => string;
type Row = Record<string, unknown>;
type Answer = { data: unknown; error: { message: string } | null };

let tables: Record<string, Row[]> = {};
let user: { id: string; email: string } | null = null;

/** The rows the next reads answer from, by table, and who is signed in (null: nobody). */
export function setSignupReads(next: { tables?: Record<string, Row[]>; user?: { id: string; email: string } | null }): void {
  tables = Object.fromEntries(Object.entries(next.tables ?? {}).map(([name, rows]) => [name, [...rows]]));
  user = next.user ?? null;
}

/** One query on a table: select, eq, order, limit, then single, maybeSingle or await. */
function query(table: string) {
  let rows = [...(tables[table] ?? [])];
  const q = {
    select: () => q,
    eq: (column: string, value: unknown) => {
      rows = rows.filter((r) => r[column] === value);
      return q;
    },
    order: () => q,
    limit: (n: number) => {
      rows = rows.slice(0, n);
      return q;
    },
    single: (): Promise<Answer> =>
      Promise.resolve(rows.length === 1 ? { data: rows[0], error: null } : { data: null, error: { message: "stand-in: not one row" } }),
    maybeSingle: (): Promise<Answer> => Promise.resolve({ data: rows[0] ?? null, error: null }),
    then: (resolve: (answer: Answer) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve),
  };
  return q;
}

/** The stand-in for src/lib/supabase/service.ts. */
export function createServiceClient() {
  return { from: query };
}

/** The stand-in for src/lib/supabase/server.ts: the signed-in user, and the same reads. */
export async function createClient() {
  return {
    auth: { getUser: () => Promise.resolve({ data: { user }, error: null }) },
    from: query,
  };
}

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "stand-in";
process.env.SUPABASE_SERVICE_ROLE_KEY = "stand-in";

const loader = Module as unknown as { _resolveFilename: Resolve };
const original = loader._resolveFilename;
const CLIENTS = /[\\/]src[\\/]lib[\\/]supabase[\\/](service|server)\.ts$/;

loader._resolveFilename = function (this: unknown, request: string, ...rest: unknown[]) {
  const resolved = original.call(this, request, ...rest);
  return CLIENTS.test(resolved) ? __filename : resolved;
};
