// Import this file, after ./stub-server-only and ./stub-seat-db, before a
// route handler a test runs whole (test-agreement-route.ts runs
// src/app/api/enroll/etransfer/route.ts).
//
// A route handler reaches four things `npm test` does not have: a request's
// cookies (who is signed in), Next's `after` and page revalidation, and the
// mail service. This points each at a stand-in:
//
//   src/lib/supabase/server.ts   who is signed in (setSignedIn; nobody by
//                                default), with the stand-in database's reads;
//   next/server                  the real NextRequest and NextResponse, and
//                                an `after` that keeps its work for the test
//                                to run (runAfter), all of it started at
//                                once, as Next starts it;
//   next/cache                   revalidation that does nothing;
//   resend                       a mail service that keeps every message it
//                                is handed (mail.sent), can refuse one
//                                (mail.refuse), and can run a step at the
//                                moment of a send (mail.onSend), so a test
//                                reads what the database held just then.
//
// Nothing here leaves this process, and it sets stand-in settings only
// (never a real key). Test-only: nothing under src/app or src/components
// imports it.

import Module, { createRequire } from "node:module";
import { join } from "node:path";
import { createServiceClient } from "./stub-seat-db";

type Resolve = (this: unknown, request: string, ...rest: unknown[]) => string;

const realRequire = createRequire(join(process.cwd(), "package.json"));
const realServer = realRequire("next/server") as typeof import("next/server");

export const NextRequest = realServer.NextRequest;
export const NextResponse = realServer.NextResponse;

// ── next/server: after ──
let queued: (() => unknown)[] = [];
export function after(work: (() => unknown) | Promise<unknown>): void {
  if (typeof work === "function") queued.push(work);
}
/**
 * Run what the route left for after its answer, as Next does: every
 * callback is started before any is waited for (its queue has no limit on
 * how many run at once, next/dist/server/after/after-context.js). Work that
 * is split over two callbacks, the second reading what the first wrote
 * after a wait, therefore fails here as it does in production. Run one
 * after the other, as this did, that work passed its tests and lost an
 * email on the live site.
 */
export async function runAfter(): Promise<void> {
  const work = queued;
  queued = [];
  const started = work.map((step) => {
    try {
      return Promise.resolve(step());
    } catch (err) {
      return Promise.reject(err);
    }
  });
  const ended = await Promise.allSettled(started);
  const failed = ended.find((end) => end.status === "rejected");
  if (failed && failed.status === "rejected") throw failed.reason;
}

// ── next/cache ──
export function revalidatePath(): void {}
export function revalidateTag(): void {}
export function unstable_cache<T extends (...args: never[]) => unknown>(fn: T): T {
  return fn;
}

// ── src/lib/supabase/server.ts ──
let user: { id: string; email: string } | null = null;
/** Who the next requests are signed in as; null for nobody. */
export function setSignedIn(next: { id: string; email: string } | null): void {
  user = next;
}
export async function createClient() {
  return { ...createServiceClient(), auth: { getUser: () => Promise.resolve({ data: { user }, error: null }) } };
}

// ── resend ──
export type SentMail = {
  to: string | string[];
  subject: string;
  html: string;
  text: string;
  /** The idempotency key the message was handed over with, if any. */
  idempotencyKey?: string;
};
export const mail: {
  /** Every message the stand-in accepted, in order. */
  sent: SentMail[];
  /** True for a message the mail service refuses. */
  refuse: ((message: SentMail) => boolean) | null;
  /** Runs as a message arrives, accepted or not. */
  onSend: ((message: SentMail) => void | Promise<void>) | null;
} = { sent: [], refuse: null, onSend: null };

export class Resend {
  emails = {
    send: async (payload: SentMail, options?: { idempotencyKey?: string }) => {
      const message: SentMail = options?.idempotencyKey ? { ...payload, idempotencyKey: options.idempotencyKey } : payload;
      await mail.onSend?.(message);
      if (mail.refuse?.(message)) {
        return { data: null, error: { name: "application_error", message: "stand-in: refused" } };
      }
      mail.sent.push(message);
      return { data: { id: `mail-${mail.sent.length}` }, error: null };
    },
  };
}

const loader = Module as unknown as { _resolveFilename: Resolve };
const original = loader._resolveFilename;
const SERVER = /[\\/]src[\\/]lib[\\/]supabase[\\/]server\.ts$/;

loader._resolveFilename = function (this: unknown, request: string, ...rest: unknown[]) {
  if (request === "next/server" || request === "next/cache" || request === "resend") return __filename;
  const resolved = original.call(this, request, ...rest);
  return SERVER.test(resolved) ? __filename : resolved;
};
