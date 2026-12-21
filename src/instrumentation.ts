// Next.js runs register() once when a server starts, before its first
// request, and onRequestError() for each error a request throws on the
// server. Both use the error log in src/lib/errorReport.ts (backlog #117).
// On every production start, console.error and console.warn print an error as
// its scrubbed facts, never the object itself, so the site's own log names
// nobody. Nothing is sent to Sentry until SENTRY_DSN is set. Node.js runtime
// only: on the Edge runtime (the middleware) neither hook does anything, and
// the error log is never loaded.

import type { Instrumentation } from "next";

let errorReport: typeof import("@/lib/errorReport") | undefined;

/**
 * In production, key or no key: console.error and console.warn print an error
 * as its scrubbed facts. With the key set: console.error also reports each
 * Error object and each database error it is given.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs" && (process.env.NODE_ENV === "production" || process.env.SENTRY_DSN)) {
    try {
      errorReport = await import("@/lib/errorReport");
      errorReport.installConsoleWrapper();
    } catch {
      // The site starts whatever happens to the error log.
    }
  }
}

/** With the key set: the thrown error, with its route pattern ("/enroll/[cohortId]"). */
export const onRequestError: Instrumentation.onRequestError = async (error, _request, context) => {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.SENTRY_DSN) {
    try {
      // Loaded by register() already, so the report claims the error at once,
      // before console.error's report of the same error goes out.
      errorReport ??= await import("@/lib/errorReport");
      errorReport.reportRequestError(error, context.routePath);
    } catch {
      // The error log never adds an error of its own.
    }
  }
};
