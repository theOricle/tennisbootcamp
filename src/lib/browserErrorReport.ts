// The error screens' one report to the error log (backlog #117).
//
// src/app/error.tsx and src/app/global-error.tsx each send one when they
// show, to /api/error-report on this same site: never to a third party, and
// no third-party code in the browser. It carries only Next.js's digest, the
// page's path (no query, no fragment), the error's name and message, and
// which screen showed. The route scrubs it and forwards it only when
// SENTRY_DSN is set. What the screens show does not change.

import { useEffect, useRef } from "react";

export const ERROR_REPORT_PATH = "/api/error-report";

/** The route refuses a body over 2 KB; this stays under it. */
const BODY_LIMIT = 2000;
const PATH_LIMIT = 300;

export type ErrorScreenName = "page" | "site";

type ShownError = { name?: unknown; message?: unknown; digest?: unknown } | null | undefined;

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** The path up to PATH_LIMIT, cut back to a "/". */
function clippedPath(pathname: string): string {
  const bare = pathname.split(/[?#]/, 1)[0] ?? "";
  if (bare.length <= PATH_LIMIT) return bare;
  const cut = bare.lastIndexOf("/", PATH_LIMIT);
  return cut > 0 ? bare.slice(0, cut) : "/";
}

/** A shorter message, cut back to a space where there is one. */
function shorter(message: string): string {
  const cut = message.slice(0, Math.floor(message.length * 0.7));
  const space = cut.lastIndexOf(" ");
  return `${(space > cut.length / 2 ? cut.slice(0, space) : cut).trimEnd()} …`;
}

/** The report's body: the five fields, under 2 KB, the message shortened if it must be. */
export function errorReportBody(error: ShownError, screen: ErrorScreenName, pathname: string): string {
  const report: Record<string, string> = { screen };
  const path = clippedPath(pathname);
  if (path) report.path = path;
  if (typeof error?.name === "string" && error.name) report.name = error.name.slice(0, 64);
  if (typeof error?.digest === "string" && error.digest) report.digest = error.digest.slice(0, 32);
  let message = typeof error?.message === "string" ? error.message : "";
  for (;;) {
    const body = JSON.stringify(message ? { ...report, message } : report);
    if (!message || byteLength(body) <= BODY_LIMIT) return body;
    message = message.length > 40 ? shorter(message) : "";
  }
}

/** Sends the report once, by beacon, else by a fetch that outlives the page. Never throws. */
export function sendErrorReport(error: ShownError, screen: ErrorScreenName): void {
  try {
    const body = errorReportBody(error, screen, window.location.pathname);
    if (typeof navigator.sendBeacon === "function" && navigator.sendBeacon(ERROR_REPORT_PATH, body)) return;
    void fetch(ERROR_REPORT_PATH, {
      method: "POST",
      body,
      keepalive: true,
      credentials: "same-origin",
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
    }).catch(() => undefined);
  } catch {
    // A report that cannot go is dropped; the screen shows as before.
  }
}

/** One report each time an error screen shows (once per mount, StrictMode's second run included). */
export function useErrorReport(error: ShownError, screen: ErrorScreenName): void {
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    sendErrorReport(error, screen);
  }, [error, screen]);
}
