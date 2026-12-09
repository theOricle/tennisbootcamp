import "server-only";

// The error log's one sender (backlog #117).
//
// Switched on by one setting, SENTRY_DSN: the key Sentry gives a project
// (https://<public key>@<host>/<project id>), set in Vercel for Production
// only. Until it is set, nothing here sends anything: no request leaves the
// site.
//
// The event is built here, field by field, from an allowlist, and every
// string in it has passed src/lib/errorScrub.ts first. Only these leave:
//   - the error's type name ("TypeError")
//   - its code and its status, only when each is a short string or a number
//   - its message, scrubbed
//   - its stack frames (file, line, column, function), scrubbed
//   - on the server, the route pattern ("/enroll/[cohortId]"), never the path
//   - from the browser, the page path, scrubbed, never its query or fragment
//   - Next.js's digest (digits only)
//   - the release (VERCEL_GIT_COMMIT_SHA) and environment (VERCEL_ENV)
//   - a fixed source tag (server, console or browser), and from the browser
//     which error screen showed (page or site)
// plus what every Sentry event carries: a random event id, the time, and the
// fixed values platform "node" and level "error". Nothing else: no request
// body, headers, cookies, IP address, user or account id, query string, or
// console.error text.
//
// Three ways in, one gate:
//   - reportRequestError: Next.js's onRequestError (src/instrumentation.ts)
//   - installConsoleReporter: every Error object passed to console.error on
//     the server (src/instrumentation.ts)
//   - handleBrowserReport: the error screens' report (/api/error-report),
//     at most 10 a minute from one address
// The same type, message and top frame is sent once in 10 minutes, and at
// most 20 events a minute leave one server instance. A send that fails is
// dropped: it never throws and never logs the event.

import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { scrubFrameFile, scrubPath, scrubRoutePattern, scrubText, scrubTypeName } from "@/lib/errorScrub";
import { clientAddress } from "@/lib/submissionLimits";

export type ReportSource = "server" | "console" | "browser";
export type ErrorScreen = "page" | "site";

export type SentryFrame = { filename: string; lineno?: number; colno?: number; function?: string };

export type SentryEvent = {
  event_id: string;
  timestamp: number;
  platform: "node";
  level: "error";
  release?: string;
  environment?: string;
  transaction?: string;
  tags: { source: ReportSource; screen?: ErrorScreen; digest?: string; code?: string; status?: string };
  exception: { values: [{ type: string; value: string; stacktrace?: { frames: SentryFrame[] } }] };
};

/** What one event says about an error, every string already scrubbed. Frames run newest first. */
export type ErrorFacts = {
  type: string;
  message: string;
  frames: SentryFrame[];
  code?: string;
  status?: string;
  digest?: string;
};

/** Where an event came from, and the route pattern or page path it names. */
export type ReportPlace = { source: ReportSource; transaction?: string; screen?: ErrorScreen };

export const DEDUPE_MS = 10 * 60 * 1000;
export const EVENTS_PER_MINUTE = 20;
export const BROWSER_REPORTS_PER_MINUTE = 10;
export const BROWSER_BODY_LIMIT = 2048;
const MINUTE_MS = 60 * 1000;
const SEND_TIMEOUT_MS = 3000;
const MAX_FRAMES = 50;
const MAX_FRAME_LINE = 1000;
const MAX_ADDRESSES = 5000;
const CLIENT_NAME = "error-report/1.0";

/** The clock the gate reads; npm test moves it. */
export const reportClock = { now: (): number => Date.now() };

// ─── The key ──────────────────────────────────────────────────────────────────

export type SentryTarget = { endpoint: string; publicKey: string };

/** Where SENTRY_DSN says events go, or null when it is unset or not a Sentry key. */
export function sentryTarget(dsn: string | undefined = process.env.SENTRY_DSN): SentryTarget | null {
  if (!dsn || !dsn.trim()) return null;
  let url: URL;
  try {
    url = new URL(dsn.trim());
  } catch {
    return null;
  }
  const publicKey = url.username;
  const path = url.pathname.split("/").filter(Boolean);
  const projectId = path.pop();
  if (url.protocol !== "https:" || !/^[A-Za-z0-9]{8,64}$/.test(publicKey) || !projectId || !/^\d{1,20}$/.test(projectId)) return null;
  const prefix = path.length > 0 ? `/${path.join("/")}` : "";
  return { endpoint: `https://${url.host}${prefix}/api/${projectId}/envelope/`, publicKey };
}

// ─── One instance's state ─────────────────────────────────────────────────────

type ReportState = {
  sent: Map<string, number>;
  recent: number[];
  claimed: WeakSet<object>;
  addresses: Map<string, { start: number; count: number }>;
  secret: Buffer;
  inFlight: Set<Promise<void>>;
};

// On globalThis, so the instrumentation bundle and the route's bundle share
// one gate in one server instance.
const STATE = Symbol.for("tennisbootcamp.errorReport.state");

function state(): ReportState {
  const holder = globalThis as typeof globalThis & { [STATE]?: ReportState };
  holder[STATE] ??= {
    sent: new Map(),
    recent: [],
    claimed: new WeakSet(),
    addresses: new Map(),
    secret: randomBytes(32),
    inFlight: new Set(),
  };
  return holder[STATE];
}

/** For npm test: forget every sent event, limit and claim. */
export function resetErrorReportState(): void {
  delete (globalThis as typeof globalThis & { [STATE]?: ReportState })[STATE];
}

/** For npm test: wait for every report still on its way, deferred ones included. */
export async function settleErrorReports(): Promise<void> {
  const { inFlight } = state();
  while (inFlight.size > 0) await Promise.all([...inFlight]);
}

// ─── Facts from an error ──────────────────────────────────────────────────────

/** A code or status, when it is a short string or a number; otherwise undefined. */
function shortValue(value: unknown): string | undefined {
  if (typeof value === "number") return Number.isInteger(value) && Math.abs(value) < 100_000 ? String(value) : undefined;
  if (typeof value === "string") return /^[A-Za-z0-9_.:-]{1,40}$/.test(value) && scrubText(value) === value ? value : undefined;
  return undefined;
}

/** Next.js's digest is a number it computes from the error; anything else is dropped. */
function digestOf(value: unknown): string | undefined {
  return typeof value === "string" && /^\d{1,10}$/.test(value) ? value : undefined;
}

function frameFrom(line: string): SentryFrame | null {
  const at = /^\s*at\s+(.+)$/.exec(line);
  if (!at) return null;
  let place = (at[1] ?? "").trim();
  let fn = "";
  const open = place.indexOf(" (");
  if (open !== -1 && place.endsWith(")")) {
    fn = place.slice(0, open);
    place = place.slice(open + 2, -1);
  }
  const position = /^(.*):(\d+):(\d+)$/.exec(place);
  const frame: SentryFrame = { filename: scrubFrameFile(position ? position[1] : place) || "?" };
  const lineno = Number(position?.[2]);
  const colno = Number(position?.[3]);
  if (Number.isSafeInteger(lineno) && lineno >= 0) frame.lineno = lineno;
  if (Number.isSafeInteger(colno) && colno >= 0) frame.colno = colno;
  const name = scrubText(fn, 200);
  if (name) frame.function = name;
  return frame;
}

/** The stack's frames, newest first. Its first lines ("Name: message") are skipped, so no line of the message is read as a frame. */
function framesFrom(stack: unknown, message: string): SentryFrame[] {
  if (typeof stack !== "string" || !stack) return [];
  const frames: SentryFrame[] = [];
  for (const line of stack.split("\n").slice(message.split("\n").length)) {
    if (frames.length >= MAX_FRAMES) break;
    const frame = frameFrom(line.slice(0, MAX_FRAME_LINE));
    if (frame) frames.push(frame);
  }
  return frames;
}

/** The facts about anything thrown or logged, from the allowlist only. */
export function factsFromError(error: unknown): ErrorFacts {
  if (typeof error === "string") return { type: "Error", message: scrubText(error), frames: [] };
  if (typeof error !== "object" || error === null) return { type: "Error", message: "", frames: [] };
  const fields = error as { name?: unknown; message?: unknown; stack?: unknown; code?: unknown; status?: unknown; statusCode?: unknown; digest?: unknown };
  const message = typeof fields.message === "string" ? fields.message : "";
  const facts: ErrorFacts = {
    type: scrubTypeName(fields.name) ?? scrubTypeName(error.constructor?.name) ?? "Error",
    message: scrubText(message),
    frames: framesFrom(fields.stack, message),
  };
  const code = shortValue(fields.code);
  const status = shortValue(fields.status ?? fields.statusCode);
  const digest = digestOf(fields.digest);
  if (code) facts.code = code;
  if (status) facts.status = status;
  if (digest) facts.digest = digest;
  return facts;
}

// ─── The event ────────────────────────────────────────────────────────────────

/** The event, from the allowlist only, with the release and environment Vercel names. */
export function buildEvent(facts: ErrorFacts, place: ReportPlace): SentryEvent {
  const event: SentryEvent = {
    event_id: randomUUID().replace(/-/g, ""),
    timestamp: reportClock.now() / 1000,
    platform: "node",
    level: "error",
    tags: { source: place.source },
    exception: { values: [{ type: facts.type, value: facts.message }] },
  };
  const release = process.env.VERCEL_GIT_COMMIT_SHA;
  const environment = process.env.VERCEL_ENV;
  if (release && /^[0-9a-f]{7,40}$/.test(release)) event.release = release;
  if (environment && /^[a-z]{1,20}$/.test(environment)) event.environment = environment;
  if (place.transaction) event.transaction = place.transaction;
  if (place.screen) event.tags.screen = place.screen;
  if (facts.digest) event.tags.digest = facts.digest;
  if (facts.code) event.tags.code = facts.code;
  if (facts.status) event.tags.status = facts.status;
  if (facts.frames.length > 0) event.exception.values[0].stacktrace = { frames: [...facts.frames].reverse() };
  return event;
}

/** Sentry's envelope: a header line, an item header line, then the event. */
export function envelopeOf(event: SentryEvent, sentAt: Date): string {
  const payload = JSON.stringify(event);
  const header = JSON.stringify({ event_id: event.event_id, sent_at: sentAt.toISOString() });
  const item = JSON.stringify({ type: "event", length: Buffer.byteLength(payload, "utf8") });
  return `${header}\n${item}\n${payload}\n`;
}

// ─── The gate ─────────────────────────────────────────────────────────────────

/** Same type, message and top frame (from the browser, with no frames: the digest, else the path). */
function dedupeKey(facts: ErrorFacts, place: ReportPlace): string {
  const top = facts.frames[0];
  const where = top ? `${top.filename}:${top.lineno ?? ""}:${top.colno ?? ""}:${top.function ?? ""}` : (facts.digest ?? place.transaction ?? "");
  return [facts.type, facts.message, where].join("\u0000");
}

/** True when 20 events left this minute: nothing more is read until the minute moves on. */
function gateFull(now: number): boolean {
  const current = state();
  current.recent = current.recent.filter((at) => now - at < MINUTE_MS);
  return current.recent.length >= EVENTS_PER_MINUTE;
}

/** True when this event may leave now: not sent in the last 10 minutes, and under 20 this minute. */
function passesGate(key: string, now: number): boolean {
  const current = state();
  const last = current.sent.get(key);
  if (last !== undefined && now - last < DEDUPE_MS) return false;
  current.recent = current.recent.filter((at) => now - at < MINUTE_MS);
  if (current.recent.length >= EVENTS_PER_MINUTE) return false;
  current.recent.push(now);
  current.sent.delete(key);
  current.sent.set(key, now);
  for (const [oldKey, at] of current.sent) {
    if (now - at < DEDUPE_MS) break;
    current.sent.delete(oldKey);
  }
  return true;
}

// ─── The send ─────────────────────────────────────────────────────────────────

/** The fetch underneath Next.js's own, so a report never touches a page's data cache. */
function plainFetch(): typeof fetch {
  const current = globalThis.fetch as typeof fetch & { _nextOriginalFetch?: typeof fetch };
  return current._nextOriginalFetch ?? current;
}

async function send(target: SentryTarget, event: SentryEvent): Promise<void> {
  try {
    const response = await plainFetch()(target.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${target.publicKey}, sentry_client=${CLIENT_NAME}`,
      },
      body: envelopeOf(event, new Date(reportClock.now())),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      redirect: "error",
    });
    await response.body?.cancel();
  } catch {
    // Dropped: a failed send never throws and never logs the event.
  }
}

/** The facts are read only once the gate has room, so a burst of errors costs little. */
async function deliver(factsOf: () => ErrorFacts, place: ReportPlace): Promise<void> {
  const target = sentryTarget();
  if (!target || gateFull(reportClock.now())) return;
  const facts = factsOf();
  if (!passesGate(dedupeKey(facts, place), reportClock.now())) return;
  await send(target, buildEvent(facts, place));
}

type RequestContext = { waitUntil?: (promise: Promise<unknown>) => void };

/**
 * Keeps a report going after the response: Vercel's waitUntil, when a request
 * is under way, holds the function open until the send ends.
 */
function keepAlive(work: Promise<void>): void {
  const { inFlight } = state();
  const flight = work.catch(() => undefined);
  inFlight.add(flight);
  void flight.finally(() => inFlight.delete(flight));
  for (const name of ["@next/request-context", "@vercel/request-context"]) {
    try {
      const holder = (globalThis as Record<symbol, { get?: () => RequestContext | undefined } | undefined>)[Symbol.for(name)];
      const context = holder?.get?.();
      if (typeof context?.waitUntil === "function") {
        context.waitUntil(flight);
        return;
      }
    } catch {
      // No request context: the send still runs.
    }
  }
}

// ─── Way in 1: onRequestError ─────────────────────────────────────────────────

/**
 * Reports an error a request threw, with its route pattern. Returns at once:
 * the send runs after the response. Never throws.
 */
export function reportRequestError(error: unknown, routePath: unknown): void {
  try {
    if (typeof error === "object" && error !== null) state().claimed.add(error);
    if (!sentryTarget()) return;
    keepAlive(deliver(() => factsFromError(error), { source: "server", transaction: scrubRoutePattern(routePath) || undefined }));
  } catch {
    // The error log never adds an error of its own.
  }
}

// ─── Way in 2: console.error ──────────────────────────────────────────────────

const WRAPPED = Symbol.for("tennisbootcamp.errorReport.consoleError");

type ErrorLog = { error: (...args: unknown[]) => void };

function isErrorObject(value: unknown): value is object {
  return value instanceof Error || (typeof value === "object" && value !== null && Object.prototype.toString.call(value) === "[object Error]");
}

/**
 * The report for an Error object console.error was given, a moment later: if
 * Next.js passes the same error to onRequestError meanwhile, that report (with
 * its route) is the one sent.
 */
function reportLater(error: object): void {
  const { claimed } = state();
  if (claimed.has(error) || !sentryTarget()) return;
  keepAlive(
    new Promise<void>((resolve) => {
      setTimeout(() => {
        try {
          if (claimed.has(error)) return resolve();
          claimed.add(error);
          deliver(() => factsFromError(error), { source: "console" }).then(resolve, () => resolve());
        } catch {
          resolve();
        }
      }, 0);
    })
  );
}

/**
 * Wraps console.error (once): the original runs first, with the same
 * arguments; then each Error object among them is reported. Strings and
 * other values are never sent.
 */
export function installConsoleReporter(target: ErrorLog = console): void {
  const original = target.error as ErrorLog["error"] & { [WRAPPED]?: true };
  if (original[WRAPPED]) return;
  const reporting = function (this: unknown, ...args: unknown[]): void {
    original.apply(this === undefined ? target : this, args);
    try {
      for (const arg of args) if (isErrorObject(arg)) reportLater(arg);
    } catch {
      // Reporting never changes what console.error does.
    }
  };
  Object.defineProperty(reporting, WRAPPED, { value: true });
  target.error = reporting;
}

// ─── Way in 3: the error screens (/api/error-report) ─────────────────────────

type BrowserReport = { screen: ErrorScreen; digest?: string; path?: string; name?: string; message?: string };

const BROWSER_TEXT_FIELDS = ["digest", "path", "name", "message"] as const;

/** The report's known fields, or null when the body is not one. Unknown fields are dropped. */
export function browserReportFrom(raw: string): BrowserReport | null {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const fields = body as Record<string, unknown>;
  if (fields.screen !== "page" && fields.screen !== "site") return null;
  const report: BrowserReport = { screen: fields.screen };
  for (const field of BROWSER_TEXT_FIELDS) {
    const value = fields[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") return null;
    report[field] = value;
  }
  return report;
}

/** The body, or null when it is over `limit` bytes. */
async function readUpTo(request: Request, limit: number): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return "";
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** True while this address (hashed, in memory only) is under 10 reports this minute. */
function addressAllowed(address: string, now: number): boolean {
  const current = state();
  const key = createHmac("sha256", current.secret).update(address).digest("base64url");
  const entry = current.addresses.get(key);
  if (entry && now - entry.start < MINUTE_MS) {
    if (entry.count >= BROWSER_REPORTS_PER_MINUTE) return false;
    entry.count += 1;
    return true;
  }
  current.addresses.delete(key);
  current.addresses.set(key, { start: now, count: 1 });
  for (const [oldKey, old] of current.addresses) {
    if (now - old.start < MINUTE_MS && current.addresses.size <= MAX_ADDRESSES) break;
    current.addresses.delete(oldKey);
  }
  return true;
}

function answer(status: number): Response {
  return new Response(null, { status });
}

/** Anything but POST. */
export function methodNotAllowed(): Response {
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}

/**
 * POST /api/error-report. With no key: 204, nothing read, nothing sent.
 * Over 2 KB: 413. Not a report: 400. Otherwise 204, the report forwarded in
 * the background, unless its address is over its limit (still 204).
 */
export async function handleBrowserReport(request: Request): Promise<Response> {
  if (!sentryTarget()) return answer(204);
  const declared = Number(request.headers.get("content-length") ?? "");
  if (declared > BROWSER_BODY_LIMIT) return answer(413);
  const raw = await readUpTo(request, BROWSER_BODY_LIMIT);
  if (raw === null) return answer(413);
  const report = browserReportFrom(raw);
  if (!report) return answer(400);
  if (addressAllowed(clientAddress(request.headers), reportClock.now())) {
    const factsOf = (): ErrorFacts => {
      const facts: ErrorFacts = { type: scrubTypeName(report.name) ?? "Error", message: scrubText(report.message), frames: [] };
      const digest = digestOf(report.digest);
      if (digest) facts.digest = digest;
      return facts;
    };
    keepAlive(deliver(factsOf, { source: "browser", transaction: scrubPath(report.path) || undefined, screen: report.screen }));
  }
  return answer(204);
}
