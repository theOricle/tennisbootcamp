// Import this file, after ./stub-server-only and ./stub-seat-db, before an
// admin route a test runs whole (test-location-dropdown.ts runs the cohorts
// list, one cohort and the assessment blocks).
//
// Those routes reach three things `npm test` does not have: a request's
// cookies (who is signed in, and how far), Next's page refreshing, and the
// mail service. This points each at a stand-in:
//
//   src/lib/supabase/server.ts    who is signed in (setSignedIn; nobody by
//                                 default). The real gate, getAdminUser,
//                                 reads it as it reads a real session;
//   src/lib/supabase/service.ts   stub-seat-db's tables in memory, with the
//                                 one query step it lacks (gte, which the
//                                 blocks list asks for; it filters nothing
//                                 here), every table asked for noted
//                                 (tablesRead), and the read of the stored
//                                 places alone made to fail (failPlaces);
//   next/cache                    the pages asked to refresh (refreshed);
//   resend                        a mail service that counts what it is
//                                 handed (mail.sent) and sends nothing.
//
// Nothing here leaves this process, and it sets no key. Test-only: nothing
// under src/app or src/components imports it.

import Module from "node:module";
import { createServiceClient as seatDb } from "./stub-seat-db";

type Resolve = (this: unknown, request: string, ...rest: unknown[]) => string;
type Account = { id: string; email: string; aal: "aal1" | "aal2" };

/** Every table the service client was asked for, in order. */
export const tablesRead: string[] = [];

let placesFailure: "error" | "throw" | null = null;
/** Make the read of the stored places fail, as an error in its answer or as a throw, while every other read works; null to mend it. */
export function failPlaces(how: "error" | "throw" | null): void {
  placesFailure = how;
}

type FailingRead = {
  not: () => FailingRead;
  order: () => Promise<{ data: null; error: { code: string; message: string } }>;
};
const failingRead: FailingRead = {
  not: () => failingRead,
  order: () =>
    placesFailure === "throw"
      ? Promise.reject(new Error("stand-in: the connection dropped"))
      : Promise.resolve({ data: null, error: { code: "57014", message: "stand-in: statement timeout" } }),
};

/** The stand-in for src/lib/supabase/service.ts. */
export function createServiceClient() {
  const db = seatDb();
  return {
    ...db,
    from(table: string) {
      tablesRead.push(table);
      const query = db.from(table);
      const { select } = query;
      return Object.assign(query, {
        gte: () => query,
        select: (columns?: string, opts?: { count?: string; head?: boolean }) =>
          placesFailure && columns?.startsWith("location_label") ? failingRead : select(columns, opts),
      });
    },
  };
}

// ── src/lib/supabase/server.ts ──
let account: Account | null = null;
/** Who the next requests are signed in as, and the level their session has reached; null for nobody. */
export function setSignedIn(next: Account | null): void {
  account = next;
}
export async function createClient() {
  const user = account && {
    id: account.id,
    email: account.email,
    factors: [{ id: "factor-1", factor_type: "totp", status: "verified" }],
  };
  return {
    ...createServiceClient(),
    auth: {
      getUser: () => Promise.resolve({ data: { user }, error: null }),
      getClaims: () =>
        Promise.resolve({ data: account ? { claims: { sub: account.id, aal: account.aal } } : null, error: null }),
    },
  };
}

// ── next/cache ──
/** Every page asked to refresh, in order. */
export const refreshed: string[] = [];
export function revalidatePath(path: string): void {
  refreshed.push(path);
}
export function revalidateTag(): void {}
export function unstable_cache<T extends (...args: never[]) => unknown>(fn: T): T {
  return fn;
}

// ── resend ──
export const mail = { sent: 0 };
export class Resend {
  emails = {
    send: () => {
      mail.sent += 1;
      return Promise.resolve({ data: { id: "stand-in" }, error: null });
    },
  };
}

const loader = Module as unknown as { _resolveFilename: Resolve };
const original = loader._resolveFilename;
const STAND_INS = /(^next\/cache$|^resend$|(^|[\\/])supabase[\\/](server|service)$)/;

loader._resolveFilename = function (this: unknown, request: string, ...rest: unknown[]) {
  return STAND_INS.test(request) ? __filename : original.call(this, request, ...rest);
};
