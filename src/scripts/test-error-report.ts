// Run from project root: npx tsx src/scripts/test-error-report.ts
//
// Pins backlog #117, the error log, off until SENTRY_DSN is set:
//  1. The scrubber (src/lib/errorScrub.ts) on sample values: emails, phone
//     numbers, sign-in links, tokens, the values Postgres, Resend, Stripe and
//     Google Sheets echo in their messages, dates, long numbers; the 500
//     character cap; and what it must leave alone.
//  2. The event (src/lib/errorReport.ts) carries only allowlisted keys, the
//     exact set asserted, and none of an error's other fields.
//  3. With no key, nothing is sent, whatever comes in.
//  4. With a key: the envelope endpoint, the public key in X-Sentry-Auth, a
//     3-second timeout; a failed send throws nothing and logs nothing.
//  5. The route (/api/error-report): 405, 413, 400 and 204, unknown fields
//     dropped, 10 a minute from one address.
//  6. The console.error wrapper: the original first and unchanged, Error
//     objects only, the same error once in 10 minutes, 20 a minute; the
//     route's report wins over console.error's for one error.
//  7. src/instrumentation.ts: off without the key and outside Node.js; with
//     it, onRequestError sends the route pattern, never the path or headers.
//  8. The error screens' report: one body under 2 KB, by beacon else fetch.
//
// Sample values only (example.com, 416-555-0100). Nothing leaves: fetch is a
// stand-in from the first line. Exits non-zero on any failure.

// First: errorReport.ts imports "server-only".
import "./stub-server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PLACEHOLDER, SCRUB_LIMIT, scrubFrameFile, scrubPath, scrubRoutePattern, scrubText, scrubTypeName } from "../lib/errorScrub";
import {
  BROWSER_BODY_LIMIT,
  BROWSER_REPORTS_PER_MINUTE,
  DEDUPE_MS,
  EVENTS_PER_MINUTE,
  browserReportFrom,
  buildEvent,
  factsFromError,
  installConsoleReporter,
  reportClock,
  reportRequestError,
  resetErrorReportState,
  sentryTarget,
  settleErrorReports,
  type SentryEvent,
} from "../lib/errorReport";
import * as route from "../app/api/error-report/route";
import { onRequestError, register } from "../instrumentation";
import { ERROR_REPORT_PATH, errorReportBody, sendErrorReport } from "../lib/browserErrorReport";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const count = (text: string, piece: string) => text.split(piece).length - 1;
const keys = (value: object | undefined) => (value ? Object.keys(value).sort().join(",") : "");

// ─── Stand-ins: fetch, the key, the clock ─────────────────────────────────────

const SAMPLE_DSN = "https://0123456789abcdef0123456789abcdef@o123.ingest.example.com/4567";
const SAMPLE_ENDPOINT = "https://o123.ingest.example.com/api/4567/envelope/";

type Sent = { url: string; init: RequestInit; body: string };
const sent: Sent[] = [];
const order: string[] = [];
let fetchFails = false;
const timeouts: number[] = [];

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  sent.push({ url: String(input), init: init ?? {}, body: String(init?.body ?? "") });
  order.push("send");
  if (fetchFails) throw new Error("the stand-in network is down");
  return new Response(null, { status: 200 });
}) as typeof fetch;

const realTimeout = AbortSignal.timeout.bind(AbortSignal);
AbortSignal.timeout = (ms: number) => {
  timeouts.push(ms);
  return realTimeout(ms);
};

for (const name of ["SENTRY_DSN", "VERCEL_GIT_COMMIT_SHA", "VERCEL_ENV", "NEXT_RUNTIME"]) delete process.env[name];

let now = Date.UTC(2026, 11, 9, 15, 0, 0);
reportClock.now = () => now;

function keyOn() {
  process.env.SENTRY_DSN = SAMPLE_DSN;
}
function keyOff() {
  delete process.env.SENTRY_DSN;
}

/** Waits for every report on its way, then starts the next part from nothing sent. */
async function fresh() {
  await settleErrorReports();
  resetErrorReportState();
  sent.length = 0;
  order.length = 0;
  fetchFails = false;
}

/** The event inside a sent envelope, after checking the envelope's shape. */
function eventIn(one: Sent | undefined): SentryEvent | null {
  if (!one) return null;
  const lines = one.body.split("\n");
  try {
    const header = JSON.parse(lines[0] ?? "") as { event_id?: string };
    const item = JSON.parse(lines[1] ?? "") as { type?: string; length?: number };
    const event = JSON.parse(lines[2] ?? "") as SentryEvent;
    if (item.type !== "event" || item.length !== Buffer.byteLength(lines[2] ?? "", "utf8") || header.event_id !== event.event_id) return null;
    return event;
  } catch {
    return null;
  }
}

function post(body: BodyInit, headers: Record<string, string> = {}): Request {
  return new Request("https://tennisbootcamp.example/api/error-report", { method: "POST", body, headers, duplex: "half" } as RequestInit);
}

// ─── 1. The scrubber ──────────────────────────────────────────────────────────

function scrubberChecks() {
  console.log("The scrubber (src/lib/errorScrub.ts)");
  const samples: [string, string, string][] = [
    // [what, before, after]
    ["an email", "jane.doe@example.com", PLACEHOLDER.email],
    ["an email with its name", '"Jane Doe" <jane@example.com>', PLACEHOLDER.email],
    ["an email with a bare name", "Jane Doe <jane@example.com>", PLACEHOLDER.email],
    ["an email in a URL's encoding", "jane%40example.com", PLACEHOLDER.email],
    ["a phone number", "416-555-0100", PLACEHOLDER.phone],
    ["a phone number with brackets", "(416) 555-0100", PLACEHOLDER.phone],
    ["a phone number with +1", "+1 416 555 0100", PLACEHOLDER.phone],
    ["a phone number without separators", "4165550100", PLACEHOLDER.phone],
    ["an international phone number", "+44 20 7946 0958", PLACEHOLDER.phone],
    ["an international phone number with 00", "0044 20 7946 0958", PLACEHOLDER.phone],
    ["a national phone number in groups", "020 7946 0958", PLACEHOLDER.phone],
    [
      "a sign-in link with a token",
      "https://abc.supabase.co/auth/v1/verify?token=pkce_abc123&type=magiclink&redirect_to=https://tennisbootcamp.ca/auth/callback",
      PLACEHOLDER.url,
    ],
    ["a sign-in return with an #access_token", "https://tennisbootcamp.ca/auth/callback#access_token=abc.def.ghi&type=magiclink", PLACEHOLDER.url],
    ["a site path with a code", "redirect to /auth/callback?code=abc123 failed", `redirect to ${PLACEHOLDER.url} failed`],
    ["a bare #access_token fragment", "#access_token=abc.def&type=recovery", PLACEHOLDER.url],
    ["a URL with a user and password", "https://user:pass@db.example.com/x", PLACEHOLDER.url],
    ["any other URL loses its query and fragment", "fetch failed for https://tennisbootcamp.ca/programs?utm_source=x#top.", "fetch failed for https://tennisbootcamp.ca/programs."],
    [
      "a JWT-shaped string",
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      PLACEHOLDER.token,
    ],
    ["Stripe-like ids", "payment pi_3MtwBwLkdIwHu7ix28a3tqPa failed for cus_NffrFeUfNV2Hib", `payment ${PLACEHOLDER.token} failed for ${PLACEHOLDER.token}`],
    ["an account id (UUID)", "no account 0b8c2f1e-1111-4222-8333-944455556666", `no account ${PLACEHOLDER.token}`],
    ["any other long token, letters and digits mixed", "session a1b2c3d4e5f6g7h8i9j0k1l2 expired", `session ${PLACEHOLDER.token} expired`],
    // Postgres (through Supabase)
    [
      "Postgres's unique-violation detail",
      'duplicate key value violates unique constraint "participants_email_key": Key (email)=(jane@example.com) already exists.',
      'duplicate key value violates unique constraint "participants_email_key": Key (email)=([value]) already exists.',
    ],
    ["…with a name in a two-column key", "Key (holder_id, full_name)=(0b8c2f1e-1111-4222-8333-944455556666, Jane (Jay) Doe) already exists.", "Key (holder_id, full_name)=([value]) already exists."],
    [
      "Postgres's foreign-key detail",
      'Key (cohort_id)=(abc) is not present in table "cohorts".',
      'Key (cohort_id)=([value]) is not present in table "cohorts".',
    ],
    [
      "Postgres's failing row",
      'null value in column "age_band" violates not-null constraint. Failing row contains (Jane, Doe, 2010-05-04, null).',
      'null value in column "age_band" violates not-null constraint. Failing row contains ([value])',
    ],
    ["Postgres's input error", 'invalid input syntax for type uuid: "jane"', 'invalid input syntax for type uuid: "[value]"'],
    // Resend (the message src/lib/email.ts throws)
    [
      "Resend's refusal",
      "Resend refused the message to jane@example.com: You can only send testing emails to your own email address (owner@example.com).",
      "Resend refused the message to [email]: You can only send testing emails to your own email address ([email]).",
    ],
    // Stripe
    ["Stripe's missing customer", "No such customer: 'cus_NffrFeUfNV2Hib'", "No such customer: '[value]'"],
    ["Stripe's missing session", "No such checkout.session: cs_test_a1B2c3D4e5F6g7H8i9J0kLmNoPq", `No such checkout.session: ${PLACEHOLDER.token}`],
    ["Stripe's invalid email", "Invalid email address: jane@example", "Invalid email address: [email]"],
    // Google Sheets
    ["a Sheets string value", 'Invalid values[2][1]: string_value: "Jane Doe"', 'Invalid values[2][1]: string_value: "[value]"'],
    [
      "a Sheets value in quotes",
      "Invalid value at 'data.values[0]' (type.googleapis.com/google.protobuf.ListValue), \"416-555-0100\"",
      "Invalid value at 'data.values[0]' (type.googleapis.com/google.protobuf.ListValue), \"[phone]\"",
    ],
    // Supabase Auth
    ["Supabase Auth's invalid email", 'Email address "jane@example" is invalid', 'Email address "[email]" is invalid'],
    // Dates and numbers
    ["a date of birth", "born 2010-05-04", "born [date]"],
    ["a date and time", "at 2010-05-04T10:00:00.000Z", "at [date]"],
    ["written dates", "May 4, 2010 · 4 May 2010 · 04/05/2010 · 4.5.2010 · May 2010", "[date] · [date] · [date] · [date] · [date]"],
    ["a JavaScript date", "Tue May 04 2010 00:00:00 GMT-0400", "[date] 00:00:00 GMT-0400"],
    ["a run of 6 or more digits", "order 12345678", "order [number]"],
    ["a grouped number too long to be a phone", "card 4242 4242 4242 4242", "card [number]"],
    // Left alone
    ["a plain message", "Cannot read properties of undefined (reading 'map')", "Cannot read properties of undefined (reading 'map')"],
    ["a network error", "fetch failed", "fetch failed"],
    ["a route pattern", "/enroll/[cohortId]", "/enroll/[cohortId]"],
    ["a Postgres code", "23505", "23505"],
  ];
  for (const [what, before, after] of samples) {
    const got = scrubText(before);
    check(`${what}: ${JSON.stringify(before.length > 70 ? `${before.slice(0, 67)}…` : before)} → ${JSON.stringify(after.length > 70 ? `${after.slice(0, 67)}…` : after)}`, got === after, `got ${JSON.stringify(got)}`);
  }

  const long = scrubText(`${"word ".repeat(400)}jane@example.com`);
  const longer = scrubText("word ".repeat(2000));
  check(`any string is capped at ${SCRUB_LIMIT} characters`, long.length === SCRUB_LIMIT && longer.length === SCRUB_LIMIT && longer.endsWith("…"), `got ${long.length}, ${longer.length}`);
  check(
    "a value is never read in half where a long string is cut: the cut goes back to a break, and a run with no break is dropped whole",
    !/\d/.test(scrubText(`${"a ".repeat(1999)}x416-555-0100`)) && scrubText(`${"x".repeat(3990)}/416-555-0100`) === "…",
    scrubText(`${"a ".repeat(1999)}x416-555-0100`).slice(-40),
  );
  check("anything that is not a string reads as nothing", scrubText(undefined) === "" && scrubText(42) === "" && scrubText({ email: "jane@example.com" }) === "");
  check(
    "a page path loses its query and fragment before the rules run",
    scrubPath("/enroll/0b8c2f1e-1111-4222-8333-944455556666?email=jane@example.com#top") === "/enroll/[token]" && scrubPath("https://example.com/x") === "",
    scrubPath("/enroll/0b8c2f1e-1111-4222-8333-944455556666?email=jane@example.com#top"),
  );
  check(
    "a route pattern keeps its brackets and loses /page or /route; anything else reads as nothing",
    scrubRoutePattern("/enroll/[cohortId]/page") === "/enroll/[cohortId]" &&
      scrubRoutePattern("/api/stripe/webhook/route") === "/api/stripe/webhook" &&
      scrubRoutePattern("/enroll/abc?email=jane@example.com") === "" &&
      scrubRoutePattern(undefined) === "",
  );
  check(
    "a frame's file keeps the part from .next/, node_modules/ or src/ on, never the folders above it",
    scrubFrameFile(String.raw`C:\Users\jane\app\.next\server\chunks\ssr\page.js`) === ".next/server/chunks/ssr/page.js" &&
      scrubFrameFile("file:///var/task/node_modules/next/dist/server/base-server.js") === "node_modules/next/dist/server/base-server.js" &&
      scrubFrameFile("/home/jane/app/server.js") === "server.js" &&
      scrubFrameFile("node:internal/process/task_queues") === "node:internal/process/task_queues",
  );
  check(
    "a type name is kept only when it is a plain name the rules leave alone",
    scrubTypeName("PostgrestError") === "PostgrestError" && scrubTypeName("jane@example.com") === undefined && scrubTypeName("Error 416-555-0100") === undefined,
  );
  check("the scrubber imports nothing (no server-only), so this test loads it as it is", !/^import\b/m.test(read("src/lib/errorScrub.ts")));
}

// ─── 2. The event ─────────────────────────────────────────────────────────────

const SHA = "0123456789abcdef0123456789abcdef01234567";

function eventChecks() {
  console.log("The event: only allowlisted keys (src/lib/errorReport.ts)");
  process.env.VERCEL_GIT_COMMIT_SHA = SHA;
  process.env.VERCEL_ENV = "production";
  const error = Object.assign(new Error('duplicate key value violates unique constraint "participants_email_key"'), {
    name: "PostgrestError",
    code: "23505",
    status: 409,
    digest: "1234567890",
    details: "Key (email)=(jane@example.com) already exists.",
    hint: "call 416-555-0100",
    email: "jane@example.com",
    config: { headers: { Authorization: "Bearer stand-in-bearer-value", Cookie: "sb-access-token=stand-in" } },
    request: { body: "full_name=Jane Doe&birth_date=2010-05-04" },
    user: { id: "0b8c2f1e-1111-4222-8333-944455556666" },
  });
  const event = buildEvent(factsFromError(error), { source: "server", transaction: scrubRoutePattern("/enroll/[cohortId]/page") });
  const json = JSON.stringify(event);
  const value = event.exception.values[0];
  const frames = value.stacktrace?.frames ?? [];
  check(
    "the event's keys, exactly: environment, event_id, exception, level, platform, release, tags, timestamp, transaction",
    keys(event) === "environment,event_id,exception,level,platform,release,tags,timestamp,transaction",
    keys(event),
  );
  check("its tags, exactly: code, digest, source, status", keys(event.tags) === "code,digest,source,status", keys(event.tags));
  check(
    "its exception: one value with type, value and stacktrace; the stacktrace only frames",
    keys(event.exception) === "values" && event.exception.values.length === 1 && keys(value) === "stacktrace,type,value" && keys(value.stacktrace) === "frames",
    keys(value),
  );
  check(
    "each frame only file, line, column and function",
    frames.length > 0 && frames.every((frame) => keys(frame).split(",").every((key) => ["colno", "filename", "function", "lineno"].includes(key))),
    frames.map((frame) => keys(frame)).join(" | "),
  );
  check(
    "the values: the type, the scrubbed message, the code, the status, the digest, the route pattern, the release and the environment",
    value.type === "PostgrestError" &&
      value.value === 'duplicate key value violates unique constraint "participants_email_key"' &&
      event.tags.code === "23505" &&
      event.tags.status === "409" &&
      event.tags.digest === "1234567890" &&
      event.tags.source === "server" &&
      event.transaction === "/enroll/[cohortId]" &&
      event.release === SHA &&
      event.environment === "production" &&
      event.platform === "node" &&
      event.level === "error" &&
      /^[0-9a-f]{32}$/.test(event.event_id),
    json.slice(0, 300),
  );
  const leaked = ["jane@example.com", "416-555-0100", "Bearer", "stand-in", "Cookie", "full_name", "Jane Doe", "2010-05-04", "0b8c2f1e", "details", "hint", "Authorization"].filter((piece) =>
    json.includes(piece)
  );
  check("none of the error's other fields leaves: details, hint, config, request, user, headers, cookies", leaked.length === 0, leaked.join(", "));
  check(
    "frames run oldest first, and no frame names a folder above the project (no drive, no home folder)",
    frames.every((frame) => !/^(?:[A-Za-z]:)?\//.test(frame.filename) && !frame.filename.includes("Users/")) &&
      frames[frames.length - 1]?.filename.includes("src/scripts/test-error-report.ts") === true,
    frames.map((frame) => frame.filename).join(" | "),
  );

  const odd = Object.assign(new Error("x"), { code: { email: "jane@example.com" }, statusCode: 402, digest: "NEXT_REDIRECT;replace;/x?email=jane@example.com;307;" });
  const oddFacts = factsFromError(odd);
  check(
    "code and status leave only when short strings or numbers (a Stripe statusCode counts); a digest only when digits",
    oddFacts.code === undefined && oddFacts.status === "402" && oddFacts.digest === undefined && factsFromError(Object.assign(new Error("x"), { code: "x".repeat(41) })).code === undefined,
  );
  check(
    "a message is scrubbed and capped; a thrown string is a message; anything else is an Error with no message",
    factsFromError(new Error(`for jane@example.com ${"x ".repeat(600)}`)).message.startsWith("for [email] ") &&
      factsFromError(new Error("x ".repeat(600))).message.length === SCRUB_LIMIT &&
      factsFromError("thrown for 416-555-0100").message === "thrown for [phone]" &&
      factsFromError(42).type === "Error" &&
      factsFromError(42).message === "",
  );
  const messageFrames = factsFromError(new Error("line one\n    at jane@example.com (C:/Users/jane/secret.js:1:1)")).frames;
  check("no line of a message is read as a stack frame", messageFrames.every((frame) => !frame.filename.includes("secret") && frame.function !== PLACEHOLDER.email));

  delete process.env.VERCEL_GIT_COMMIT_SHA;
  process.env.VERCEL_ENV = "Production; drop";
  const bare = buildEvent(factsFromError(new Error("x")), { source: "console" });
  check(
    "with no release or a malformed environment, neither key is there; a console event names no route",
    keys(bare) === "event_id,exception,level,platform,tags,timestamp" && keys(bare.tags) === "source" && bare.tags.source === "console",
    keys(bare),
  );
  delete process.env.VERCEL_ENV;
}

// ─── 3. No key, nothing sent ──────────────────────────────────────────────────

async function noKeyChecks() {
  console.log("With no SENTRY_DSN, nothing is sent");
  await fresh();
  keyOff();
  check(
    "no key, or one that is not a Sentry https key, means no target",
    sentryTarget() === null &&
      sentryTarget("") === null &&
      sentryTarget("not a url") === null &&
      sentryTarget("http://0123456789abcdef0123456789abcdef@o123.ingest.example.com/4567") === null &&
      sentryTarget("https://0123456789abcdef0123456789abcdef@o123.ingest.example.com/not-a-project") === null &&
      sentryTarget("https://o123.ingest.example.com/4567") === null,
  );
  reportRequestError(new Error("a server error"), "/enroll/[cohortId]/page");
  const log: { error: (...args: unknown[]) => void } = { error: () => undefined };
  installConsoleReporter(log);
  log.error(new Error("a logged error"));
  const answers = [
    (await route.POST(post(JSON.stringify({ screen: "page", message: "a browser error" })))).status,
    (await route.POST(post("not json"))).status,
    (await route.POST(post("x".repeat(BROWSER_BODY_LIMIT + 10)))).status,
  ];
  const consoleBefore = console.error;
  process.env.NEXT_RUNTIME = "nodejs";
  await register();
  const wrappedWithoutKey = console.error !== consoleBefore;
  await onRequestError(new Error("a render error"), { path: "/enroll/abc", method: "GET", headers: {} }, {
    routerKind: "App Router",
    routePath: "/enroll/[cohortId]",
    routeType: "render",
    revalidateReason: undefined,
  });
  delete process.env.NEXT_RUNTIME;
  await settleErrorReports();
  check("onRequestError, console.error and the route send nothing at all (fetch never called)", sent.length === 0, `${sent.length} sent`);
  check("the route answers 204 to anything, and reads nothing", answers.every((status) => status === 204), answers.join(","));
  check("register() leaves console.error as it is", !wrappedWithoutKey);
}

// ─── 4. The send ──────────────────────────────────────────────────────────────

async function sendChecks() {
  console.log("With the key: what is sent, where, and how a failure ends");
  await fresh();
  keyOn();
  check("the key names the envelope endpoint and the public key", sentryTarget()?.endpoint === SAMPLE_ENDPOINT && sentryTarget()?.publicKey === "0123456789abcdef0123456789abcdef");
  reportRequestError(new Error("render failed for jane@example.com"), "/enroll/[cohortId]/page");
  await settleErrorReports();
  const one = sent[0];
  const headers = (one?.init.headers ?? {}) as Record<string, string>;
  const event = eventIn(one);
  check("one POST to the envelope endpoint", sent.length === 1 && one?.url === SAMPLE_ENDPOINT && one?.init.method === "POST", one?.url ?? "nothing sent");
  check(
    "two headers only: the envelope type, and X-Sentry-Auth with the public key",
    keys(headers) === "Content-Type,X-Sentry-Auth" &&
      headers["Content-Type"] === "application/x-sentry-envelope" &&
      headers["X-Sentry-Auth"] === "Sentry sentry_version=7, sentry_key=0123456789abcdef0123456789abcdef, sentry_client=error-report/1.0",
    JSON.stringify(headers),
  );
  check("a 3-second timeout, and no redirect followed", one?.init.signal instanceof AbortSignal && timeouts.includes(3000) && one?.init.redirect === "error", timeouts.join(","));
  check("the body is an envelope whose event is the scrubbed error, with its route pattern", event?.exception.values[0].value === "render failed for [email]" && event?.transaction === "/enroll/[cohortId]" && event?.tags.source === "server");
  check("the sample email is nowhere in what was sent", !one?.body.includes("jane@example.com"));

  fetchFails = true;
  const printed: string[] = [];
  const saved = { error: console.error, warn: console.warn, log: console.log, info: console.info };
  console.error = console.warn = console.log = console.info = (...args: unknown[]) => void printed.push(args.map(String).join(" "));
  let threw = false;
  try {
    reportRequestError(new Error("a second error"), "/programs/page");
    await settleErrorReports();
  } catch {
    threw = true;
  } finally {
    Object.assign(console, saved);
  }
  check("a failed send throws nothing and logs nothing", !threw && sent.length === 2 && printed.length === 0, printed.join(" | "));
}

// ─── 5. The route ─────────────────────────────────────────────────────────────

async function routeChecks() {
  console.log("The route: /api/error-report");
  await fresh();
  keyOn();
  const others = [route.GET(), route.HEAD(), route.PUT(), route.PATCH(), route.DELETE(), route.OPTIONS()];
  check("anything but POST answers 405, Allow: POST", others.every((answer) => answer.status === 405 && answer.headers.get("allow") === "POST"));
  const big = JSON.stringify({ screen: "page", message: "x".repeat(BROWSER_BODY_LIMIT) });
  const streamed = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < 3; i++) controller.enqueue(new TextEncoder().encode("x".repeat(1000)));
      controller.close();
    },
  });
  const tooLarge = [(await route.POST(post(big))).status, (await route.POST(post(streamed))).status, (await route.POST(post("{}", { "content-length": "5000" }))).status];
  check("a body over 2 KB answers 413, whether it says so or not", tooLarge.every((status) => status === 413), tooLarge.join(","));
  const malformed = await Promise.all(
    ["not json", "[]", "null", "{}", JSON.stringify({ screen: "other" }), JSON.stringify({ screen: "page", message: 5 }), JSON.stringify({ screen: "site", digest: ["1"] })].map(
      async (body) => (await route.POST(post(body))).status
    )
  );
  check("a malformed body answers 400 (not an object, no screen, a field that is not text)", malformed.every((status) => status === 400), malformed.join(","));
  check("nothing malformed or too large was sent", (await settleErrorReports(), sent.length === 0), `${sent.length} sent`);

  const good = await route.POST(
    post(
      JSON.stringify({
        screen: "page",
        digest: "2338490231",
        path: "/enroll/0b8c2f1e-1111-4222-8333-944455556666?email=jane@example.com#top",
        name: "TypeError",
        message: "Cannot read properties of undefined (reading 'email') for jane@example.com",
        email: "jane@example.com",
        cookie: "sb-access-token=stand-in",
        userId: "0b8c2f1e-1111-4222-8333-944455556666",
      }),
      { "x-forwarded-for": "203.0.113.7" }
    )
  );
  await settleErrorReports();
  const event = eventIn(sent[0]);
  check("a well-formed report answers 204 and is forwarded once", good.status === 204 && sent.length === 1 && event !== null, `${good.status}, ${sent.length} sent`);
  check(
    "it carries the screen, the digest, the scrubbed path and message, and the type; tags exactly digest, screen, source",
    event?.tags.screen === "page" &&
      event?.tags.digest === "2338490231" &&
      event?.tags.source === "browser" &&
      keys(event?.tags) === "digest,screen,source" &&
      event?.transaction === "/enroll/[token]" &&
      event?.exception.values[0].type === "TypeError" &&
      event?.exception.values[0].value === "Cannot read properties of undefined (reading 'email') for [email]" &&
      event?.exception.values[0].stacktrace === undefined,
    JSON.stringify(event).slice(0, 400),
  );
  const leaked = ["jane@example.com", "sb-access-token", "0b8c2f1e", "userId", "cookie", "203.0.113.7", "?", "#top"].filter((piece) => (sent[0]?.body ?? "").split("\n")[2]?.includes(piece));
  check("unknown fields are dropped: no email, cookie, user id or address, no query or fragment", leaked.length === 0, leaked.join(", "));
  check(
    "the reader keeps only the five fields",
    keys(browserReportFrom(JSON.stringify({ screen: "site", message: "m", extra: "x", __proto__: { polluted: true } })) ?? undefined) === "message,screen",
  );

  await fresh();
  keyOn();
  const limited: number[] = [];
  for (let i = 0; i <= BROWSER_REPORTS_PER_MINUTE; i++) {
    limited.push((await route.POST(post(JSON.stringify({ screen: "page", message: `error number ${i}` }), { "x-forwarded-for": "203.0.113.7" }))).status);
  }
  await settleErrorReports();
  const fromOne = sent.length;
  limited.push((await route.POST(post(JSON.stringify({ screen: "page", message: "error from elsewhere" }), { "x-forwarded-for": "198.51.100.9" }))).status);
  await settleErrorReports();
  check(
    `${BROWSER_REPORTS_PER_MINUTE} reports a minute from one address; the next still answers 204, and is not sent; another address is`,
    limited.every((status) => status === 204) && fromOne === BROWSER_REPORTS_PER_MINUTE && sent.length === BROWSER_REPORTS_PER_MINUTE + 1,
    `${fromOne} then ${sent.length}`,
  );
  now += 61_000;
  await route.POST(post(JSON.stringify({ screen: "page", message: "a minute later" }), { "x-forwarded-for": "203.0.113.7" }));
  await settleErrorReports();
  check("a minute later that address may report again", sent.length === BROWSER_REPORTS_PER_MINUTE + 2, `${sent.length}`);
  check(
    "the route file holds only method handlers, and only POST reads the request",
    /^\/\/[\s\S]*?import \{ handleBrowserReport, methodNotAllowed \} from "@\/lib\/errorReport";/.test(read("src/app/api/error-report/route.ts")) &&
      Object.keys(route).sort().join(",") === "DELETE,GET,HEAD,OPTIONS,PATCH,POST,PUT",
    Object.keys(route).join(","),
  );
}

// ─── 6. The console.error wrapper ─────────────────────────────────────────────

async function consoleChecks() {
  console.log("The console.error wrapper");
  await fresh();
  keyOn();
  const calls: unknown[][] = [];
  const log = {
    error: (...args: unknown[]) => {
      calls.push(args);
      order.push("original");
    },
  };
  installConsoleReporter(log);
  installConsoleReporter(log);
  const error = new Error("saving failed for jane@example.com");
  const extra = { email: "jane@example.com" };
  log.error("Saving the participant for jane@example.com failed:", error, extra);
  const sentAtOnce = sent.length;
  await settleErrorReports();
  const event = eventIn(sent[0]);
  check(
    "the original runs first, once, with the same arguments, the same objects",
    calls.length === 1 && calls[0]?.[0] === "Saving the participant for jane@example.com failed:" && calls[0]?.[1] === error && calls[0]?.[2] === extra && order.join(",") === "original,send",
    order.join(","),
  );
  check("nothing is sent while console.error runs; the report follows", sentAtOnce === 0 && sent.length === 1);
  check(
    "only the Error object is sent, scrubbed, with source console; the text argument never",
    event?.exception.values[0].value === "saving failed for [email]" && event?.tags.source === "console" && !sent[0]?.body.includes("Saving the participant") && !sent[0]?.body.includes("jane@example.com"),
  );

  await fresh();
  keyOn();
  log.error("just text for jane@example.com");
  log.error({ message: "an object, not an Error", stack: "Error: x\n    at y (z.js:1:1)" });
  log.error(42, null, undefined);
  await settleErrorReports();
  check("strings, plain objects and other values are never sent", sent.length === 0, `${sent.length} sent`);

  await fresh();
  keyOn();
  const sameError = () => new Error("the same failure");
  log.error(sameError());
  log.error(sameError());
  await settleErrorReports();
  const once = sent.length;
  now += DEDUPE_MS - 1000;
  log.error(sameError());
  await settleErrorReports();
  const stillOnce = sent.length;
  now += 2000;
  log.error(sameError());
  await settleErrorReports();
  check("the same type, message and top frame is sent once in 10 minutes, then again", once === 1 && stillOnce === 1 && sent.length === 2, `${once}, ${stillOnce}, ${sent.length}`);

  await fresh();
  keyOn();
  for (let i = 0; i < EVENTS_PER_MINUTE + 5; i++) log.error(new Error(`failure number ${i}`));
  await settleErrorReports();
  const capped = sent.length;
  now += 61_000;
  log.error(new Error("a minute later"));
  await settleErrorReports();
  check(`at most ${EVENTS_PER_MINUTE} events a minute leave; the next minute more may`, capped === EVENTS_PER_MINUTE && sent.length === EVENTS_PER_MINUTE + 1, `${capped}, then ${sent.length}`);

  await fresh();
  keyOn();
  const rendered = new Error("render failed");
  log.error(rendered);
  reportRequestError(rendered, "/enroll/[cohortId]/page");
  const logged = new Error("logged after the report");
  reportRequestError(logged, "/programs/page");
  log.error(logged);
  await settleErrorReports();
  const events = sent.map(eventIn);
  check(
    "an error Next.js logs and passes to onRequestError is sent once, from onRequestError, with its route",
    sent.length === 2 && events.every((one) => one?.tags.source === "server") && events.map((one) => one?.transaction).sort().join(",") === "/enroll/[cohortId],/programs",
    events.map((one) => `${one?.tags.source} ${one?.transaction}`).join(" | "),
  );

  const hostile = new Error("hostile");
  Object.defineProperty(hostile, "stack", {
    get() {
      throw new Error("no stack today");
    },
  });
  let threw = false;
  try {
    log.error(hostile);
    await settleErrorReports();
  } catch {
    threw = true;
  }
  check("an error the reporter cannot read changes nothing: console.error still runs and throws nothing", !threw && calls.at(-1)?.[0] === hostile);
}

// ─── 7. src/instrumentation.ts ────────────────────────────────────────────────

async function instrumentationChecks() {
  console.log("src/instrumentation.ts");
  await fresh();
  keyOn();
  const before = console.error;
  await register();
  check("outside the Node.js runtime, register() does nothing, even with the key", console.error === before);
  process.env.NEXT_RUNTIME = "nodejs";
  try {
    await register();
    check("in Node.js with the key, register() wraps console.error", console.error !== before);
  } finally {
    console.error = before;
  }
  await onRequestError(
    new Error("render failed for jane@example.com"),
    { path: "/enroll/abc?email=jane@example.com", method: "GET", headers: { cookie: "sb-access-token=stand-in", "x-forwarded-for": "203.0.113.7" } },
    { routerKind: "App Router", routePath: "/enroll/[cohortId]", routeType: "render", revalidateReason: undefined }
  );
  await settleErrorReports();
  const body = sent[0]?.body ?? "";
  check(
    "onRequestError sends the route pattern, never the path, its query or the headers",
    sent.length === 1 && eventIn(sent[0])?.transaction === "/enroll/[cohortId]" && !["/enroll/abc", "jane@example.com", "sb-access-token", "203.0.113.7", "cookie"].some((piece) => body.includes(piece)),
    body.slice(0, 300),
  );
  delete process.env.NEXT_RUNTIME;
  const src = read("src/instrumentation.ts");
  check(
    "both hooks load the error log only behind NEXT_RUNTIME === \"nodejs\" and SENTRY_DSN",
    count(src, 'if (process.env.NEXT_RUNTIME === "nodejs" && process.env.SENTRY_DSN) {') === 2 && count(src, 'await import("@/lib/errorReport")') === 2 && !/^import [^t].*errorReport/m.test(src),
  );
  const reportSrc = read("src/lib/errorReport.ts");
  check("the sender is server-only and names SENTRY_DSN in its header", reportSrc.startsWith('import "server-only";') && reportSrc.slice(0, 600).includes("SENTRY_DSN"));
}

// ─── 8. The error screens' report ─────────────────────────────────────────────

/** Runs `fn` with stand-in window, navigator and fetch, then puts back what was there. */
function withBrowser(stand: { beacon?: (url: string, body: string) => boolean; pathname: string }, fn: () => void): { beacons: [string, string][]; fetches: [string, RequestInit][] } {
  const beacons: [string, string][] = [];
  const fetches: [string, RequestInit][] = [];
  const g = globalThis as Record<string, unknown>;
  const saved = { window: Object.getOwnPropertyDescriptor(g, "window"), navigator: Object.getOwnPropertyDescriptor(g, "navigator"), fetch: g.fetch };
  Object.defineProperty(g, "window", { value: { location: { pathname: stand.pathname } }, configurable: true, writable: true });
  Object.defineProperty(g, "navigator", {
    value: stand.beacon
      ? {
          sendBeacon: (url: string, body: string) => {
            beacons.push([url, body]);
            return stand.beacon?.(url, body) ?? false;
          },
        }
      : {},
    configurable: true,
    writable: true,
  });
  g.fetch = async (url: string, init: RequestInit) => {
    fetches.push([url, init]);
    return new Response(null, { status: 204 });
  };
  try {
    fn();
  } finally {
    for (const name of ["window", "navigator"] as const) {
      const descriptor = saved[name];
      if (descriptor) Object.defineProperty(g, name, descriptor);
      else delete g[name];
    }
    g.fetch = saved.fetch;
  }
  return { beacons, fetches };
}

function screenChecks() {
  console.log("The error screens' report (src/lib/browserErrorReport.ts)");
  const shown = Object.assign(new Error(`Something broke ${"word ".repeat(1000)}`), { digest: "2338490231" });
  const body = errorReportBody(shown, "page", "/enroll/abc?email=jane@example.com#top");
  const parsed = JSON.parse(body) as Record<string, string>;
  check(
    "the body: the five fields only, the path without its query or fragment, under 2 KB, readable by the route",
    keys(parsed) === "digest,message,name,path,screen" && parsed.path === "/enroll/abc" && Buffer.byteLength(body) <= 2000 && browserReportFrom(body) !== null,
    `${keys(parsed)}, ${Buffer.byteLength(body)} bytes`,
  );
  const byBeacon = withBrowser({ beacon: () => true, pathname: "/programs" }, () => sendErrorReport(new Error("boom"), "site"));
  check(
    "sent once, by beacon, to this site's own /api/error-report; no fetch",
    byBeacon.beacons.length === 1 && byBeacon.beacons[0]?.[0] === ERROR_REPORT_PATH && ERROR_REPORT_PATH === "/api/error-report" && byBeacon.fetches.length === 0 && JSON.parse(byBeacon.beacons[0]?.[1] ?? "{}").screen === "site",
  );
  const byFetch = withBrowser({ beacon: () => false, pathname: "/programs" }, () => sendErrorReport(new Error("boom"), "page"));
  const noBeacon = withBrowser({ pathname: "/programs" }, () => sendErrorReport(new Error("boom"), "page"));
  check(
    "where a beacon is refused or missing, one POST with keepalive to the same path",
    [byFetch, noBeacon].every((run) => run.fetches.length === 1 && run.fetches[0]?.[0] === ERROR_REPORT_PATH && run.fetches[0]?.[1].method === "POST" && run.fetches[0]?.[1].keepalive === true),
  );
  let threw = false;
  try {
    sendErrorReport(new Error("no window here"), "page");
  } catch {
    threw = true;
  }
  check("with no browser around it, sending throws nothing", !threw);

  const errorSrc = read("src/app/error.tsx");
  const globalSrc = read("src/app/global-error.tsx");
  const helperSrc = read("src/lib/browserErrorReport.ts");
  check(
    "error.tsx reports with screen \"page\", global-error.tsx with \"site\", once each",
    count(errorSrc, 'useErrorReport(error, "page");') === 1 && count(globalSrc, 'useErrorReport(error, "site");') === 1,
  );
  check(
    "the browser side imports only React: no Sentry or other third-party code, no server module",
    (helperSrc.match(/^import .*$/gm) ?? []).join("\n") === 'import { useEffect, useRef } from "react";' &&
      ![errorSrc, globalSrc, helperSrc].some((src) => /sentry|@\/lib\/errorReport["']|@\/lib\/errorScrub["']/i.test(src.replace(/\/\/.*$/gm, ""))),
  );
}

// ─── Wiring ───────────────────────────────────────────────────────────────────

function wiringChecks() {
  console.log("Wiring");
  const pkg = JSON.parse(read("package.json")) as { scripts: { test: string }; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  check("npm test runs this script, once", pkg.scripts.test.includes("npx tsx src/scripts/test-error-report.ts") && count(pkg.scripts.test, "test-error-report.ts") === 1);
  check(
    "no Sentry package: the sender is our own code",
    !Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).some((name) => name.includes("sentry")),
  );
}

async function main() {
  scrubberChecks();
  eventChecks();
  await noKeyChecks();
  await sendChecks();
  await routeChecks();
  await consoleChecks();
  await instrumentationChecks();
  screenChecks();
  wiringChecks();
}

main()
  .catch((err) => check("the error log's checks run", false, err instanceof Error ? (err.stack ?? err.message) : String(err)))
  .then(() => {
    keyOff();
    if (failed > 0) {
      console.log(`\n${failed} check(s) failed.`);
      process.exit(1);
    }
    console.log("\nAll error-report checks passed.");
  });
