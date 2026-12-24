import "server-only";

// The error log (backlog #117), in two parts: the one sender to Sentry, and
// what the site's own log prints of an error.
//
// Sending waits for one setting, SENTRY_DSN: the key Sentry gives a project
// (https://<public key>@<host>/<project id>), set in Vercel for Production
// only. Until it is set, nothing here sends anything: no request leaves the
// site.
//
// Printing does not wait. From every production start, console.error and
// console.warn print an error, or any other object, as text made from the
// same facts (its type, code, status and Next.js digest, its scrubbed
// message, its frames), never the object itself: a failed Google Sheets
// write carries its request, with the player's whole row in it. Text and
// numbers print as the code wrote them, ids included, and in development
// nothing changes.
//
// The event is built here, field by field, from an allowlist, and every
// string in it has passed src/lib/errorScrub.ts first. Only these leave:
//   - the error's type name ("TypeError")
//   - its code and its status, only in the shapes a code has (403, 23505,
//     PGRST116, ECONNRESET, resource_missing); for Node's "fetch failed",
//     which has none, its cause's code, one level down (ECONNREFUSED,
//     ENOTFOUND), and nothing else of the cause
//   - its message, scrubbed; from the browser, with no link in it at all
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
// Three ways in:
//   - reportRequestError: Next.js's onRequestError (src/instrumentation.ts)
//   - installConsoleWrapper: every Error object passed to console.error on
//     the server, and every error Supabase hands back as a plain object, with
//     its message and code and never its details or hint
//     (src/instrumentation.ts)
//   - handleBrowserReport: the error screens' report (/api/error-report),
//     from our own pages only, at most 10 a minute from one address
// The first two share one budget and the browser has its own (EVENT_LIMITS),
// so no number of browser reports takes a server error's place. Within each,
// the same type, message and top frame is sent once an hour, so one fault
// that keeps happening sends 24 a day and never spends the day's budget. A
// send that fails is dropped: it never throws and never logs the event.

import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { scrubBrowserText, scrubFrameFile, scrubPath, scrubRoutePattern, scrubText, scrubTypeName } from "@/lib/errorScrub";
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

/** How many events may leave one running copy of the site. The server's and the browser's are never shared. */
export const EVENT_LIMITS = {
  server: { minute: 20, day: 150 },
  browser: { minute: 5, day: 40 },
} as const;
export const DEDUPE_MS = 60 * 60 * 1000;
export const REPORTS_PER_ADDRESS = 10;
export const BROWSER_BODY_LIMIT = 2048;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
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

/**
 * Whether the error log can send: SENTRY_DSN holds a valid key, by the check
 * every send makes (sentryTarget). The privacy page reads this, and nothing
 * else of the key, so its Sentry line says "once we turn it on" exactly while
 * nothing can be sent.
 */
export function errorLogOn(): boolean {
  return sentryTarget() !== null;
}

// ─── One instance's state ─────────────────────────────────────────────────────

type Budget = keyof typeof EVENT_LIMITS;

/** What one budget has sent: each event's key for an hour, and when each event left, for a day. */
type Ledger = { sent: Map<string, number>; times: number[] };

type ReportState = {
  ledgers: Record<Budget, Ledger>;
  claimed: WeakSet<object>;
  addresses: Map<string, { start: number; count: number }>;
  secret: Buffer;
  inFlight: Set<Promise<void>>;
};

// On globalThis, so the instrumentation bundle and the route's bundle share
// one state in one server instance.
const STATE = Symbol.for("tennisbootcamp.errorReport.state");

function state(): ReportState {
  const holder = globalThis as typeof globalThis & { [STATE]?: ReportState };
  holder[STATE] ??= {
    ledgers: { server: { sent: new Map(), times: [] }, browser: { sent: new Map(), times: [] } },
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

/** The shapes a code or a status has. Anything else may be a person's: an invitation's code, a name. */
const CODE_SHAPES = [
  /^\d{1,5}$/, // 403, 23505
  /^(?:\d[0-9A-Z]|F0|HV|P0|XX)[0-9A-Z]{3}$/, // Postgres's five characters: 42P01, P0001
  /^PGRST\d{1,4}$/, // PostgREST: PGRST116
  /^[A-Z]{1,40}(?:_[A-Z]{1,40}){0,9}$/, // ECONNRESET, ERR_INVALID_URL, INVALID_ARGUMENT
  /^[a-z]{1,40}(?:_[a-z]{1,40}){1,9}$/, // Stripe: resource_missing
];

/** A code or status in one of those shapes; otherwise undefined. */
function shortValue(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const code = String(value);
  return CODE_SHAPES.some((shape) => shape.test(code)) ? code : undefined;
}

/** Next.js's digest is a number it computes from the error; anything else is dropped. */
function digestOf(value: unknown): string | undefined {
  return typeof value === "string" && /^\d{1,10}$/.test(value) ? value : undefined;
}

/** What Node's fetch says of every failed request; what failed is in its cause. */
const FETCH_FAILED = "fetch failed";

/**
 * The code of an error's cause, one level down, in a code's shape: Node's
 * "fetch failed" carries the real one there (ECONNREFUSED, ENOTFOUND,
 * UND_ERR_CONNECT_TIMEOUT). Nothing else of the cause is read: its message
 * names the host and the address.
 */
function causeCode(error: object): string | undefined {
  try {
    const cause: unknown = (error as { cause?: unknown }).cause;
    return typeof cause === "object" && cause !== null ? shortValue((cause as { code?: unknown }).code) : undefined;
  } catch {
    return undefined;
  }
}

/** What V8 writes for a frame with no file: Array.map (<anonymous>), Promise.all (index 0). */
const NO_FILE = /^(?:<anonymous>|native|index \d{1,9})$/;

/** One frame, or null for a line that is not one of V8's. */
function frameFrom(line: string): SentryFrame | null {
  const at = /^\s*at\s+(.+)$/.exec(line);
  if (!at) return null;
  let place = (at[1] ?? "").trim();
  let fn = "";
  const open = place.indexOf(" (");
  if (open !== -1 && place.endsWith(")")) {
    fn = place.slice(0, open);
    place = place.slice(open + 2, -1);
  } else {
    place = place.replace(/^async /, "");
  }
  const position = /^(.*):(\d+):(\d+)$/.exec(place);
  if (!position && !NO_FILE.test(place)) return null;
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

function isErrorObject(value: unknown): value is object {
  return value instanceof Error || (typeof value === "object" && value !== null && Object.prototype.toString.call(value) === "[object Error]");
}

/** An error as Supabase hands it back: a plain object whose message and code are both text. */
function isDatabaseError(value: unknown): value is object {
  if (typeof value !== "object" || value === null) return false;
  const { message, code } = value as { message?: unknown; code?: unknown };
  return typeof message === "string" && typeof code === "string";
}

/** The facts about anything thrown or logged, from the allowlist only. */
export function factsFromError(error: unknown): ErrorFacts {
  if (typeof error === "string") return { type: "Error", message: scrubText(error), frames: [] };
  if (typeof error !== "object" || error === null) return { type: "Error", message: "", frames: [] };
  const fields = error as { name?: unknown; message?: unknown; stack?: unknown; code?: unknown; status?: unknown; statusCode?: unknown; digest?: unknown };
  const message = typeof fields.message === "string" ? fields.message : "";
  // Only an Error's name is a type and only its stack is V8's: a plain object's name may be a person's.
  const facts: ErrorFacts = isErrorObject(error)
    ? {
        type: scrubTypeName(fields.name) ?? scrubTypeName(error.constructor?.name) ?? "Error",
        message: scrubText(message),
        frames: framesFrom(fields.stack, message),
      }
    : { type: isDatabaseError(error) ? "DatabaseError" : "Object", message: scrubText(message), frames: [] };
  const code = shortValue(fields.code) ?? (isErrorObject(error) && message === FETCH_FAILED ? causeCode(error) : undefined);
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

/**
 * Same type, message and top frame (from the browser, with no frames: the
 * digest, else the path). A SyntaxError's message quotes the text that could
 * not be read, so it is left out: malformed posts that differ by a character
 * are one error.
 */
function dedupeKey(facts: ErrorFacts, place: ReportPlace): string {
  const top = facts.frames[0];
  const where = top ? `${top.filename}:${top.lineno ?? ""}:${top.colno ?? ""}:${top.function ?? ""}` : (facts.digest ?? place.transaction ?? "");
  return [facts.type, facts.type === "SyntaxError" ? "" : facts.message, where].join("\u0000");
}

/** True when this budget's events for the minute, or for the day, have all left. */
function gateFull(budget: Budget, now: number): boolean {
  const ledger = state().ledgers[budget];
  const { minute, day } = EVENT_LIMITS[budget];
  ledger.times = ledger.times.filter((at) => now - at < DAY_MS);
  return ledger.times.length >= day || ledger.times.filter((at) => now - at < MINUTE_MS).length >= minute;
}

/** True when this event may leave now: not sent in the last hour, and its budget has room. */
function passesGate(budget: Budget, key: string, now: number): boolean {
  const { sent, times } = state().ledgers[budget];
  const last = sent.get(key);
  if (last !== undefined && now - last < DEDUPE_MS) return false;
  times.push(now);
  sent.delete(key);
  sent.set(key, now);
  for (const [oldKey, at] of sent) {
    if (now - at < DEDUPE_MS) break;
    sent.delete(oldKey);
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

/** The facts are read only once the budget has room, so a burst of errors costs little. */
async function deliver(factsOf: () => ErrorFacts, place: ReportPlace): Promise<void> {
  const target = sentryTarget();
  const budget: Budget = place.source === "browser" ? "browser" : "server";
  const now = reportClock.now();
  if (!target || gateFull(budget, now)) return;
  const facts = factsOf();
  if (!passesGate(budget, dedupeKey(facts, place), now)) return;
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

// ─── What production prints ───────────────────────────────────────────────────

const NOTHING_USABLE = "[object]";

/** One frame as V8 writes it: at saveRow (src/lib/sheets.ts:12:3). */
function frameLine({ filename, lineno, colno, function: fn }: SentryFrame): string {
  const place = [filename, lineno, colno].filter((part) => part !== undefined).join(":");
  return fn ? `    at ${fn} (${place})` : `    at ${place}`;
}

/**
 * What is printed in an object's place: its type, its code, status and
 * Next.js digest (the number an error page shows, so a visitor's report finds
 * its line), its scrubbed message, then its frames. No other field is
 * printed, and an object that cannot be read (a getter that throws) is
 * [object].
 */
function printed(value: unknown): string {
  try {
    if (typeof value === "function") return NOTHING_USABLE;
    const { type, code, status, digest, message, frames } = factsFromError(value);
    const numbers = [code && `code ${code}`, status && `status ${status}`, digest && `digest ${digest}`].filter(Boolean).join(", ");
    if (type === "Object" && !numbers && !message) return NOTHING_USABLE;
    const first = `${type}${numbers && ` (${numbers})`}${message && `: ${message}`}`;
    return [first, ...frames.map(frameLine)].join("\n");
  } catch {
    return NOTHING_USABLE;
  }
}

const isObject = (value: unknown): boolean => (typeof value === "object" && value !== null) || typeof value === "function";

/** A log line's arguments as production prints them: every object as its facts, the rest untouched. Elsewhere, as they are. */
function forPrinting(args: unknown[]): unknown[] {
  if (process.env.NODE_ENV !== "production" || !args.some(isObject)) return args;
  const texts = args.map((arg) => (isObject(arg) ? printed(arg) : arg));
  // With an object's text first, "%s" keeps a % in its message from being read as a format.
  return isObject(args[0]) ? ["%s", ...texts] : texts;
}

// ─── Way in 2: console.error ──────────────────────────────────────────────────

const WRAPPED = Symbol.for("tennisbootcamp.errorReport.console");

type LogMethod = (...args: unknown[]) => void;
/** The console, or npm test's stand-in for it. */
type Log = { error: LogMethod; warn?: LogMethod };

/**
 * The report for an error console.error was given, a moment later: if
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

/** Wraps one method, once: the original runs first, with what it may print; then `afterwards` reads the arguments. */
function wrapMethod(target: Log, name: "error" | "warn", afterwards?: (arg: unknown) => void): void {
  const original = target[name] as (LogMethod & { [WRAPPED]?: true }) | undefined;
  if (!original || original[WRAPPED]) return;
  const wrapper = function (this: unknown, ...args: unknown[]): void {
    original.apply(this === undefined ? target : this, forPrinting(args));
    if (afterwards) args.forEach(afterwards);
  };
  Object.defineProperty(wrapper, WRAPPED, { value: true });
  target[name] = wrapper;
}

/**
 * Wraps console.error and console.warn (once). Both print what forPrinting
 * allows. With the key set, each Error object and each database error given to
 * console.error is also reported; text and other values are never sent.
 */
export function installConsoleWrapper(target: Log = console): void {
  wrapMethod(target, "error", (arg) => {
    try {
      if (isErrorObject(arg) || isDatabaseError(arg)) reportLater(arg);
    } catch {
      // Reporting never changes what console.error does.
    }
  });
  wrapMethod(target, "warn");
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

/**
 * True when one of our own pages sent this. A browser says so itself, in two
 * headers no page can write: Sec-Fetch-Site is same-origin, and Origin names
 * this host. With neither there, no browser's beacon sent it.
 */
function fromOwnPage(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  const origin = request.headers.get("origin");
  if (site === null && origin === null) return false;
  if (site !== null && site !== "same-origin") return false;
  if (origin === null) return true;
  try {
    const from = new URL(origin);
    const host = request.headers.get("host") ?? new URL(request.url).host;
    return from.host === new URL(`${from.protocol}//${host}`).host;
  } catch {
    return false;
  }
}

/** True while this address (hashed, in memory only) is under 10 reports this minute. */
function addressAllowed(address: string, now: number): boolean {
  const current = state();
  const key = createHmac("sha256", current.secret).update(address).digest("base64url");
  const entry = current.addresses.get(key);
  if (entry && now - entry.start < MINUTE_MS) {
    if (entry.count >= REPORTS_PER_ADDRESS) return false;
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
 * POST /api/error-report. With no key, or from anywhere but our own pages:
 * 204, nothing read, nothing sent. Over 2 KB: 413. Not a report: 400.
 * Otherwise 204, the report forwarded in the background, unless its address
 * is over its limit (still 204).
 */
export async function handleBrowserReport(request: Request): Promise<Response> {
  if (!sentryTarget() || !fromOwnPage(request)) return answer(204);
  const declared = Number(request.headers.get("content-length") ?? "");
  if (declared > BROWSER_BODY_LIMIT) return answer(413);
  const raw = await readUpTo(request, BROWSER_BODY_LIMIT);
  if (raw === null) return answer(413);
  const report = browserReportFrom(raw);
  if (!report) return answer(400);
  if (addressAllowed(clientAddress(request.headers), reportClock.now())) {
    const factsOf = (): ErrorFacts => {
      const facts: ErrorFacts = { type: scrubTypeName(report.name) ?? "Error", message: scrubBrowserText(report.message), frames: [] };
      const digest = digestOf(report.digest);
      if (digest) facts.digest = digest;
      return facts;
    };
    keepAlive(deliver(factsOf, { source: "browser", transaction: scrubPath(report.path) || undefined, screen: report.screen }));
  }
  return answer(204);
}
