// Run from project root: npx tsx src/scripts/test-error-report.ts
//
// Pins backlog #117, the error log, off until SENTRY_DSN is set, and #124:
//  1. The scrubber (src/lib/errorScrub.ts) on sample values: emails in any
//     script and the names in front of them, a URL's query, short secrets
//     (pwd=, pin= and invite= too, and secret: with no quotes), quoted text,
//     phone numbers (555-0142 too), dates (in French too), postal codes,
//     header values, tokens, the values Postgres, Resend, Stripe and Google
//     Sheets echo in their messages; the 500 character cap; what it must
//     leave alone; and each rule on 200,000 characters of its worst input.
//  2. The event (src/lib/errorReport.ts) carries only allowlisted keys, the
//     exact set asserted, and none of an error's other fields; a code only in
//     the shapes a code has; Node's "fetch failed" with its cause's code,
//     one level down, and nothing else of the cause.
//  3. With no key, nothing is sent, whatever comes in.
//  4. With a key: the envelope endpoint, the public key in X-Sentry-Auth, a
//     3-second timeout; a failed send throws nothing and logs nothing.
//  5. The route (/api/error-report): our own pages only, 405, 413, 400 and
//     204, unknown fields and links dropped, 10 a minute from one address,
//     the address kept only as a keyed hash.
//  6. What console.error reports: Error objects and database errors only,
//     the same error once an hour; the route's report wins over
//     console.error's for one error.
//  7. Two budgets: 20 a minute and 150 a day for the server, 5 and 40 for the
//     browser, never shared; a malformed request is one event; one fault
//     that keeps happening sends 24 a day and leaves the rest of the 150.
//  8. What the site's own log prints, key or no key: in production an error
//     or any other object only as its scrubbed facts, Next.js's digest
//     included, on the Google client's
//     own failed writes, in the routes' own log calls and on objects that
//     cannot be read; text, numbers and ids as they are; in development
//     everything as it is.
//  9. src/instrumentation.ts: the wrapper on every production start, nothing
//     sent without the key, nothing at all outside Node.js; onRequestError
//     sends the route pattern, never the path or headers.
// 10. The error screens' report: one body under 2 KB, by beacon else fetch.
//
// Sample values only (example.com, 416-555-0100). Nothing leaves: fetch is a
// stand-in from the first line, the Google client writes to a server this
// script starts on this computer, and Node's own fetch is called once, on a
// port of this computer that nobody listens on. Exits non-zero on any failure.

// First: errorReport.ts imports "server-only".
import "./stub-server-only";
import { createHash, createHmac } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { format } from "node:util";
import { runInNewContext } from "node:vm";
import { npmTestRuns } from "./run-tests.mjs";
import { google } from "googleapis";
import { NextRequest } from "next/server";
import ts from "typescript";
import {
  PLACEHOLDER,
  SCRUB_LIMIT,
  SCRUB_RULES,
  scrubBrowserText,
  scrubFrameFile,
  scrubLinks,
  scrubPath,
  scrubRoutePattern,
  scrubText,
  scrubTypeName,
} from "../lib/errorScrub";
import {
  BROWSER_BODY_LIMIT,
  DEDUPE_MS,
  EVENT_LIMITS,
  REPORTS_PER_ADDRESS,
  browserReportFrom,
  buildEvent,
  factsFromError,
  installConsoleWrapper,
  reportClock,
  reportRequestError,
  resetErrorReportState,
  sentryTarget,
  settleErrorReports,
  type SentryEvent,
} from "../lib/errorReport";
import * as route from "../app/api/error-report/route";
import { POST as intakePost } from "../app/api/intake/route";
import { POST as newsletterPost } from "../app/api/newsletter/route";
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

/** Node's own fetch, kept for one check: what it throws for a port on this computer nobody listens on. */
const nodeFetch = globalThis.fetch;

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

/** Runs `fn` with NODE_ENV set to this, then puts back what was there. */
async function withNodeEnv(value: "production" | "development", fn: () => void | Promise<void>): Promise<void> {
  const env = process.env as Record<string, string | undefined>;
  const before = env.NODE_ENV;
  env.NODE_ENV = value;
  try {
    await fn();
  } finally {
    if (before === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = before;
  }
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

const OWN_HOST = "tennisbootcamp.example";
const OWN_ORIGIN = `https://${OWN_HOST}`;

/** A POST to the route with these headers and no others. */
function postWith(body: BodyInit, headers: Record<string, string>): Request {
  return new Request(`${OWN_ORIGIN}/api/error-report`, { method: "POST", body, headers, duplex: "half" } as RequestInit);
}

/** The same as a browser's beacon sends it from one of our own pages. */
function post(body: BodyInit, headers: Record<string, string> = {}): Request {
  return postWith(body, { host: OWN_HOST, origin: OWN_ORIGIN, "sec-fetch-site": "same-origin", ...headers });
}

/** What the error log holds in memory. */
type Held = { addresses: Map<string, unknown>; secret: Buffer; ledgers: unknown };
const held = () => (globalThis as Record<symbol, unknown>)[Symbol.for("tennisbootcamp.errorReport.state")] as Held;

// ─── 1. The scrubber ──────────────────────────────────────────────────────────

function scrubberChecks() {
  console.log("The scrubber (src/lib/errorScrub.ts)");
  const samples: [string, string, string][] = [
    // [what, before, after]
    ["an email", "jane.doe@example.com", PLACEHOLDER.email],
    ["an email with its name", '"Jane Doe" <jane@example.com>', PLACEHOLDER.email],
    ["an email with a bare name", "Jane Doe <jane@example.com>", PLACEHOLDER.email],
    ["an email in a URL's encoding", "jane%40example.com", PLACEHOLDER.email],
    ["an email with an apostrophe", "sean.o'neil@example.com", PLACEHOLDER.email],
    ["an email with an accent before the @", "andré.tremblay@example.com", PLACEHOLDER.email],
    ["an email with an accent right before the @", "andré@example.com", PLACEHOLDER.email],
    ["an email with an accent after the @", "jane@exämple.com", PLACEHOLDER.email],
    ["the same in a URL's encoding", "andré%40exämple.com", PLACEHOLDER.email],
    ["an email with a quoted part", '"jane doe"@example.com', PLACEHOLDER.email],
    ["an email with brackets in it", "jane(kids)@example.com", PLACEHOLDER.email],
    ["an email in another script", "джейн@пример.рф", PLACEHOLDER.email],
    ["an email in quotes, and one that ends a sentence", "'jane@example.com' or sean.o'neil@example.com.", "'[email]' or [email]."],
    ["a lower-case name in front of an email", "jane doe <jane@example.com>", PLACEHOLDER.email],
    ["a name of five words with accents in front of an email", "Élodie van der Berg Roy <elodie@example.com>", PLACEHOLDER.email],
    ["a name of six words in front of an email, and not the word before it", "for Ana Maria van der Berg Roy <ana@example.com>", "for [email]"],
    ["two named emails after a word and a colon", 'To: jane doe <jane@example.com>, "Bob Roy" <bob@example.com>', "To: [email], [email]"],
    ["a quoted name of more than six words in front of an email", '"Ana Maria van der Berg Roy Doe Smith" <ana@example.com>', PLACEHOLDER.email],
    ["a name in front of a mailto: link", "Jane Doe <mailto:jane@example.com>", PLACEHOLDER.email],
    ["two emails joined by a bar", "jane@a.example|joe@b.example", PLACEHOLDER.email],
    ["an email at an address in numbers", "jane@[192.0.2.1] · jane@192.0.2.1", "[email] · [email]"],
    ["a package's path", "node_modules/@supabase/auth-js@2.1.0/dist/x.js", "node_modules/@supabase/auth-js@2.1.0/dist/x.js"],
    ["a package's version", "next@16.5.0", "next@16.5.0"],
    ["…as a canary, and as one number", "next@16.5.0-canary.3 needs react@19", "next@16.5.0-canary.3 needs react@19"],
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
    ["a URL whose query has square brackets", "https://api.example.com/v1/people?filter[name]=Jane%20Doe&token=ab12cd34", PLACEHOLDER.url],
    [
      "a URL whose query has round brackets and an asterisk",
      "https://x.supabase.example/rest/v1/participants?or=(full_name.ilike.*Jane*,id.eq.4)",
      "https://x.supabase.example/rest/v1/participants",
    ],
    ["a host and path with no scheme", "tennisbootcamp.ca/auth/callback?code=ab12cd&name=Jane+Doe", PLACEHOLDER.url],
    ["the same with no secret in it", "open tennisbootcamp.ca/programs?name=O'Neil&dob=2010-05-04 now", "open tennisbootcamp.ca/programs now"],
    ["a site path with brackets in its fragment", "(/programs#name={Jane}[Doe](x), twice)", "(/programs, twice)"],
    ["a query in a URL's encoding", "/enroll/abc%3Fname%3DJane", "/enroll/abc"],
    ["a URL that holds a password with a bracket in it", "postgres://user:pa(ss@db.example.com/x", PLACEHOLDER.url],
    ...["token", "code", "key", "secret", "signature", "sig", "session", "password", "passwd", "auth", "otp", "jwt", "api_key", "sb-access-token"].flatMap((name): [string, string, string][] => [
      ["a short secret", `${name}=ab12`, `${name}=[value]`],
      ["the same in a URL's query", `https://example.com/x?${name}=ab12`, PLACEHOLDER.url],
    ]),
    ["a short secret in a URL's encoding", "token%3Dab12", "token%3D[value]"],
    ["a short secret in quotes", "token = 'ab 12', next", "token = '[value]', next"],
    ["a comparison is no secret", "code === 5 and (key) => value", "code === 5 and (key) => value"],
    ["what follows Cookie:", "Cookie: sb-access-token=ab12; theme=dark", "Cookie: [value]"],
    ["what follows Set-Cookie:", "Set-Cookie: sid=ab12; Path=/", "Set-Cookie: [value]"],
    ["what follows Authorization:, to the line's end", "Authorization: Basic ab12\nnext line", "Authorization: [value]\nnext line"],
    ["what follows Bearer", "sent Bearer ab12 to it", "sent Bearer [value] to it"],
    ["the same in a URL's encoding", "Bearer%20ab12", "Bearer%20[value]"],
    [
      "a JWT-shaped string",
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      PLACEHOLDER.token,
    ],
    ["Stripe-like ids", "payment pi_3MtwBwLkdIwHu7ix28a3tqPa failed for cus_NffrFeUfNV2Hib", `payment ${PLACEHOLDER.token} failed for ${PLACEHOLDER.token}`],
    ["an account id (UUID)", "no account 0b8c2f1e-1111-4222-8333-944455556666", `no account ${PLACEHOLDER.token}`],
    ["an account id with no letter in it", "11111111-1111-4111-8111-111111111111", PLACEHOLDER.token],
    ["any other long token, letters and digits mixed", "session a1b2c3d4e5f6g7h8i9j0k1l2 expired", `session ${PLACEHOLDER.token} expired`],
    // Postgres (through Supabase)
    [
      "Postgres's unique-violation detail",
      'duplicate key value violates unique constraint "participants_email_key": Key (email)=(jane@example.com) already exists.',
      'duplicate key value violates unique constraint "participants_email_key": Key (email)=([value]) already exists.',
    ],
    ["…with a name in a two-column key", "Key (holder_id, full_name)=(0b8c2f1e-1111-4222-8333-944455556666, Jane (Jay) Doe) already exists.", "Key (holder_id, full_name)=([value]) already exists."],
    ["…with a value whose bracket never closes", "Key (full_name)=(Jane Doe\nnext line", "Key (full_name)=([value]\nnext line"],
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
    // Resend, in its own words
    [
      "Resend's refusal",
      "You can only send testing emails to your own email address (owner@example.com). jane@example.com is not yours.",
      "You can only send testing emails to your own email address ([email]). [email] is not yours.",
    ],
    // Stripe
    ["Stripe's missing customer", "No such customer: 'cus_NffrFeUfNV2Hib'", "No such customer: '[value]'"],
    ["Stripe's missing session", "No such checkout.session: cs_test_a1B2c3D4e5F6g7H8i9J0kLmNoPq", `No such checkout.session: ${PLACEHOLDER.token}`],
    ["Stripe's invalid email", "Invalid email address: jane@example", "Invalid email address: [email]"],
    // Google Sheets
    ["a Sheets string value", 'Invalid values[2][1]: string_value: "Jane Doe"', 'Invalid values[2][1]: string_value: "[value]"'],
    [
      "a Sheets value in quotes",
      "Invalid value at 'data.values[0]' (type.googleapis.com/google.protobuf.ListValue), \"Jane Doe\"",
      "Invalid value at 'data.values[0]' (type.googleapis.com/google.protobuf.ListValue), \"[value]\"",
    ],
    ["a Sheets unknown name", 'Invalid JSON payload received. Unknown name "Jane Doe" at \'data\'', 'Invalid JSON payload received. Unknown name "[value]" at \'data\''],
    // Quoted text
    ["what JSON.parse could not read", "Unexpected token 'u', \"fullName=Ja\"... is not valid JSON", "Unexpected token 'u', \"[value]\"... is not valid JSON"],
    ["the same with quotes of its own", 'Unexpected token \'J\', ..."ullName": Jane Doe, "... is not valid JSON', "Unexpected token 'J', ...\"[value]\"... is not valid JSON"],
    ["quoted text with quotes in it, and one that never closes", 'got "Jane "JJ" Doe", then "Amy Roy', 'got "[value]", then "[value]"'],
    ["a quoted value with an apostrophe in it", "No such customer: 'Sean O'Neil'", "No such customer: '[value]'"],
    ["a quoted value with quotes of its own after a backslash", 'string_value: "Jane \\"JJ\\" Doe"', 'string_value: "[value]"'],
    ["curly quotes", "player “Jane Doe” is missing", 'player "[value]" is missing'],
    ["a table's name", 'relation "participants" does not exist', 'relation "participants" does not exist'],
    [
      "a column's, a table's and a constraint's",
      'null value in column "age_band" of relation "participants" violates check constraint "participants_age_band_check"',
      'null value in column "age_band" of relation "participants" violates check constraint "participants_age_band_check"',
    ],
    ["a constraint's", 'violates unique constraint "enrollments_active_key"', 'violates unique constraint "enrollments_active_key"'],
    ["…but not two words after one of those", 'relation "jane roy" is missing', 'relation "[value]" is missing'],
    ["…nor one plain word after any other word", 'player "jane" is not in group "novice_a"', 'player "[value]" is not in group "[value]"'],
    // Supabase Auth
    ["Supabase Auth's invalid email", 'Email address "jane@example" is invalid', 'Email address "[email]" is invalid'],
    // Dates and numbers
    ["a date of birth", "born 2010-05-04", "born [date]"],
    ["a date and time", "at 2010-05-04T10:00:00.000Z", "at [date]"],
    ["written dates", "May 4, 2010 · 4 May 2010 · 04/05/2010 · 4.5.2010 · May 2010", "[date] · [date] · [date] · [date] · [date]"],
    ["a JavaScript date", "Tue May 04 2010 00:00:00 GMT-0400", "[date] 00:00:00 GMT-0400"],
    ["a run of 6 or more digits", "order 12345678", "order [number]"],
    ["a grouped number too long to be a phone", "card 4242 4242 4242 4242", "card [number]"],
    ["a date with one-digit parts", "2010-5-4", PLACEHOLDER.date],
    ["a date with dots, the year first", "2010.05.04", PLACEHOLDER.date],
    ["a date with the month's name and dashes", "04-May-2010", PLACEHOLDER.date],
    ["dates written in other ways", "2010/5/4 · 1899/12/30 · 2010 May 4 · May 4 · 4 May · 4 of May · 2010–05–04", "[date] · [date] · [date] · [date] · [date] · [date] · [date]"],
    ["a phone number in groups with no 0 in front, and not a short list of numbers", "612 345 678 · 10 20 30 40", "[phone] · 10 20 30 40"],
    ["phone numbers split by a no-break space", "416\u00a0555\u00a00100 · +44\u00a020\u00a07946\u00a00958", "[phone] · [phone]"],
    ["…by a non-breaking hyphen, an en dash and an em dash", "416\u2011555\u20110100 · 416\u2013555\u20130100 · 416\u2014555\u20140100", "[phone] · [phone] · [phone]"],
    ["…by a slash", "416/555/0100 · 416/555-0100 · 020/7946/0958", "[phone] · [phone] · [phone]"],
    ["Canadian postal codes", "M2N 1A1 · m2n1a1 · M2N-1A1", "[postal code] · [postal code] · [postal code]"],
    // Backlog #124: what got out before
    ["a local phone number, with no area code", "call 555-0142 · 555 0142 · 555.0142 · 555‑-‑0142", "call [phone] · [phone] · [phone] · [phone]"],
    ["…and the same inside a longer number stays for its own rules", "1-555-0142-99 · 12555-01420", "1-555-0142-99 · 12555-01420"],
    ...["pwd", "pin", "invite", "PIN", "user_pin", "data.invite", "x-pin", "userpwd"].map((name): [string, string, string] => ["a short secret by a short name", `${name}=ab12`, `${name}=[value]`]),
    ["…and in a URL, whose query goes whole, as before", "https://example.com/x?pwd=ab12&pin=1234 · /enroll/abc?invite=ab12cd", "https://example.com/x · /enroll/abc"],
    ["…but not a word that only holds one", "spinner=3 · pinned=true · invites=2 · opinion=ok", "spinner=3 · pinned=true · invites=2 · opinion=ok"],
    [
      "a secret after a colon, with no quotes",
      "secret: hunter2 · Password:hunter2 · client_secret: ab12 · pwd: ab12 · pin: 1234 · otp: 42 · api_key: ab12 · refresh_token: ab12",
      "secret: [value] · Password:[value] · client_secret: [value] · pwd: [value] · pin: [value] · otp: [value] · api_key: [value] · refresh_token: [value]",
    ],
    ["…and one in quotes, as before", "secret: 'hunter 2', next", "secret: '[value]', next"],
    [
      "…but not what a colon follows in a sentence",
      "Invalid Refresh Token: Refresh Token Not Found · error code: 23505 · Error: fetch failed · std::move",
      "Invalid Refresh Token: Refresh Token Not Found · error code: 23505 · Error: fetch failed · std::move",
    ],
    [
      "dates written in French",
      "12 mars 2014 · 1er janvier 2015 · lundi 3 février 2014 · 15 août 2013 · 2 déc. 2014 · 3 FÉVRIER 2014 · 1er mai · mars 2014",
      "[date] · [date] · [date] · [date] · [date] · [date] · [date] · [date]",
    ],
    ["…with the accents left out, or a no-break space", "3 fevrier 2014 · 15 aout 2013 · 12 mars 2014", "[date] · [date] · [date]"],
    [
      "type names, codes, route patterns, file names and code words still pass",
      "PostgrestError at /enroll/[cohortId] (PGRST116, 42P01, ECONNREFUSED, UND_ERR_CONNECT_TIMEOUT) in route.ts, page.tsx and layout.tsx: Array.from, Object.keys, JSON.parse",
      "PostgrestError at /enroll/[cohortId] (PGRST116, 42P01, ECONNREFUSED, UND_ERR_CONNECT_TIMEOUT) in route.ts, page.tsx and layout.tsx: Array.from, Object.keys, JSON.parse",
    ],
    // Left alone
    ["version numbers", "16.5.0 · 2.106.2 · v24.19.0 · 131.0.6778.264 · 1.2.3456", "16.5.0 · 2.106.2 · v24.19.0 · 131.0.6778.264 · 1.2.3456"],
    ["line and column numbers", "page.js:10:5 · chunk.js:1:23456 · (line 1 column 26) · line 100, column 2000", "page.js:10:5 · chunk.js:1:23456 · (line 1 column 26) · line 100, column 2000"],
    ["short codes", "42P01 · PGRST116 · 404/405 · 401/403/404 · A1B2 · D2F 3G4 · XM2N1A1 · ES2017 · HTTP/1.1", "42P01 · PGRST116 · 404/405 · 401/403/404 · A1B2 · D2F 3G4 · XM2N1A1 · ES2017 · HTTP/1.1"],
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
  check("any string is capped at 500 characters", SCRUB_LIMIT === 500 && long.length === SCRUB_LIMIT && longer.length === SCRUB_LIMIT && longer.endsWith("…"), `got ${long.length}, ${longer.length}`);
  check(
    "a value is never read in half where a long string is cut: the cut goes back to a break, and a run with no break is dropped whole",
    !/\d/.test(scrubText(`${"a ".repeat(1999)}x416-555-0100`)) && scrubText(`${"x".repeat(3990)}/416-555-0100`) === "…",
    scrubText(`${"a ".repeat(1999)}x416-555-0100`).slice(-40),
  );
  const cuts = Array.from({ length: 12 }, (_, i) => scrubText(`${"a".repeat(490 + i)}${"😀".repeat(20)}`));
  check(
    "the cut never leaves half of a two-part character, wherever it falls",
    cuts.every((cut) => cut.length <= SCRUB_LIMIT && cut.length >= SCRUB_LIMIT - 1 && !/\p{Cs}/u.test(cut)) && !/\p{Cs}/u.test(scrubText("Unexpected token '\ud83d'")),
    cuts.map((cut) => `${cut.length}${/\p{Cs}/u.test(cut) ? " (half)" : ""}`).join(", "),
  );
  check("anything that is not a string reads as nothing", scrubText(undefined) === "" && scrubText(42) === "" && scrubText({ email: "jane@example.com" }) === "");
  check(
    "a page path loses its query and fragment before the rules run",
    scrubPath("/enroll/0b8c2f1e-1111-4222-8333-944455556666?email=jane@example.com#top") === "/enroll/[token]" &&
      scrubPath('/enroll?name=Jane Doe "JJ"') === "/enroll" &&
      scrubPath("/enroll#Jane Doe") === "/enroll" &&
      scrubPath("https://example.com/x") === "",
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
  const bundled = ".next/server/chunks/node_modules_@supabase_supabase-js_dist_index_mjs_087pi7gvho4jt._.js";
  check("a bundled package's file keeps its scope and its hash: neither is an email or a token", scrubFrameFile(`/var/task/${bundled}`) === bundled, scrubFrameFile(`/var/task/${bundled}`));
  check(
    "a type name is kept only when it is a plain name the rules leave alone",
    scrubTypeName("PostgrestError") === "PostgrestError" && scrubTypeName("jane@example.com") === undefined && scrubTypeName("Error 416-555-0100") === undefined && scrubTypeName("evil.com") === undefined,
  );
  check("the scrubber imports nothing (no server-only), so this test loads it as it is", !/^import\b/m.test(read("src/lib/errorScrub.ts")));
}

/** Each rule's own slowest inputs, repeated to 200,000 characters. */
const WORST: Record<string, string[]> = {
  "JSON.parse errors": ['"a" is not valid JSON', '"'],
  "Postgres details": ["key (a)=(\n", "key (a)=("],
  headers: ["bearer ", "cookie "],
  addresses: ["://a", "/?!"],
  "quotes after a colon": [":'", ':"a'],
  emails: ["a@b", '"@bb'],
  "other double quotes": ['"', 'relation "a_'],
  "short secrets": ["=a:a", "token='secret:'"],
  tokens: ["aaaaaaaaaaaaaaaaaaa ", "eyJaaaaa."],
  dates: ["1/1/", "mon may lundi 1er mai "],
  "phone numbers": ["11 ", "+1 "],
  "postal codes": ["m2n1", "m2n "],
  "long numbers": ["1", "11111a"],
  links: ["a.a/", "aa:"],
};

/** Long runs of one character, which every rule reads: what a pattern that starts over from each one takes minutes on. */
const LONG_RUNS = ["a", "1", " ", '"', "/"];

function speedChecks() {
  const LENGTH = 200_000;
  const long = (piece: string) => piece.repeat(Math.ceil(LENGTH / piece.length)).slice(0, LENGTH);
  const rules = [...SCRUB_RULES, { name: "links", apply: scrubLinks }];
  check("every rule has its worst inputs below", rules.every((rule) => WORST[rule.name]?.length === 2) && Object.keys(WORST).length === rules.length, rules.map((rule) => rule.name).filter((name) => !WORST[name]).join(", "));
  // The best of three runs, so a busy machine does not fail it.
  const timed = (what: string, piecesFor: (name: string) => string[]) => {
    const inputs = rules.map((rule) => piecesFor(rule.name).map(long));
    let best = Infinity;
    let slowest = "";
    for (let run = 0; run < 3 && best >= 1000; run++) {
      const times = rules.map((rule, at) => {
        const from = performance.now();
        for (const input of inputs[at] ?? []) rule.apply(input);
        return { name: rule.name, ms: performance.now() - from };
      });
      const total = times.reduce((sum, { ms }) => sum + ms, 0);
      if (total < best) {
        best = total;
        slowest = [...times].sort((a, b) => b.ms - a.ms).slice(0, 3).map(({ name, ms }) => `${name} ${Math.round(ms)} ms`).join(", ");
      }
    }
    check(`all the rules together read 200,000 characters of ${what} in under a second (${Math.round(best)} ms)`, best < 1000, `${Math.round(best)} ms: ${slowest}`);
  };
  timed("their worst inputs, two each,", (name) => WORST[name] ?? []);
  timed("a letter, a digit, a space, a quote and a slash, each repeated,", () => LONG_RUNS);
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

  const tagOf = (code: unknown) => factsFromError(Object.assign(new Error("x"), { code })).code;
  const allowed = [403, "403", "23505", "42P01", "0A000", "P0001", "HV000", "XX000", "F0000", "PGRST116", "ECONNRESET", "ERR_INVALID_URL", "INVALID_ARGUMENT", "resource_missing"];
  const dropped = ["INVITE-ab12cd34", "jane", "Jane", "JANE-DOE", "ab12cd34", "AB12CD34", "123456", 123456, -5, 4.5, "", "jane@example.com", "416-555-0100", "jane_2010", "PGRST-1", "23505 ", "X".repeat(41), { email: "jane@example.com" }, null];
  const wrong = [...allowed.filter((code) => tagOf(code) !== String(code)), ...dropped.filter((code) => tagOf(code) !== undefined)];
  check(
    "a code leaves only in the shapes a code has: up to five digits, Postgres's five characters, PGRST and digits, an upper-case constant, lower-case words joined by underscores",
    wrong.length === 0,
    wrong.map((code) => JSON.stringify(code)).join(", "),
  );
  const odd = Object.assign(new Error("x"), { statusCode: 402, digest: "NEXT_REDIRECT;replace;/x?email=jane@example.com;307;" });
  const oddFacts = factsFromError(odd);
  check(
    "a status follows the same rule (a Stripe statusCode counts); a digest leaves only when digits",
    oddFacts.status === "402" && oddFacts.digest === undefined && factsFromError(Object.assign(new Error("x"), { status: "INVITE-ab12cd34" })).status === undefined,
  );
  const named = factsFromError({ name: "Jane", message: "for jane@example.com", stack: "Jane\n    at Jane Doe (5 Main St:1:2)" });
  check("a plain object's own name and stack are never read", named.type === "Object" && named.message === "for [email]" && named.frames.length === 0, JSON.stringify(named));
  const elsewhere = factsFromError(runInNewContext('new TypeError("for jane@example.com")'));
  check("an Error made in another JavaScript realm is still read as one", elsewhere.type === "TypeError" && elsewhere.message === "for [email]" && elsewhere.frames.length > 0, JSON.stringify(elsewhere));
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
  const reworded = new Error("line one\n    at Jane Doe's house\n    at 5 Main St (Toronto)");
  reworded.message = "line one";
  const rewordedFrames = factsFromError(reworded).frames;
  check(
    "nor when the message was changed after the stack was written: only V8's own lines are frames",
    rewordedFrames.length > 0 && rewordedFrames.every((frame) => frame.lineno !== undefined || /^(?:<anonymous>|native|index \d+)$/.test(frame.filename)) && !/Jane|Main|Toronto/.test(JSON.stringify(rewordedFrames)),
    JSON.stringify(rewordedFrames.slice(0, 2)),
  );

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

// ─── 2b. Node's "fetch failed" (#124) ─────────────────────────────────────────

/** What Node's fetch throws for a request that never got an answer: the real failure is its cause. */
const fetchFailed = (cause: unknown) => new TypeError("fetch failed", { cause });

/** A network error as Node's net, DNS and undici modules write one: the code beside a message naming the host and its address. */
const networkError = (code: string, message: string, more: Record<string, unknown> = {}) => Object.assign(new Error(message), { code, ...more });

async function fetchCauseChecks() {
  console.log("Node's \"fetch failed\": its cause's code, and nothing else of the cause");
  const causes: [string, unknown][] = [
    ["ECONNREFUSED", networkError("ECONNREFUSED", "connect ECONNREFUSED 10.1.2.3:443", { errno: -111, syscall: "connect", address: "10.1.2.3", port: 443 })],
    ["ENOTFOUND", networkError("ENOTFOUND", "getaddrinfo ENOTFOUND jane-doe.example.com", { errno: -3008, syscall: "getaddrinfo", hostname: "jane-doe.example.com" })],
    ["ETIMEDOUT", networkError("ETIMEDOUT", "connect ETIMEDOUT 10.1.2.3:443", { errno: -110, syscall: "connect", address: "10.1.2.3", port: 443 })],
    ["ECONNRESET", networkError("ECONNRESET", "read ECONNRESET", { errno: -104, syscall: "read" })],
    ["UND_ERR_CONNECT_TIMEOUT", Object.assign(networkError("UND_ERR_CONNECT_TIMEOUT", "Connect Timeout Error (attempted address: jane-doe.example.com:443, timeout: 10000ms)"), { name: "ConnectTimeoutError" })],
    ["UND_ERR_SOCKET", Object.assign(networkError("UND_ERR_SOCKET", "other side closed", { socket: { localAddress: "10.0.0.2", remoteAddress: "10.1.2.3", remotePort: 443 } }), { name: "SocketError" })],
    // Since Node 20, a host with two addresses (localhost: ::1, then 127.0.0.1) is tried at each, and the failures come gathered, their code on the whole.
    [
      "ECONNREFUSED",
      Object.assign(new AggregateError([networkError("ECONNREFUSED", "connect ECONNREFUSED ::1:443"), networkError("ECONNREFUSED", "connect ECONNREFUSED 10.1.2.3:443")], ""), { code: "ECONNREFUSED" }),
    ],
  ];
  const events = causes.map(([, cause]) => buildEvent(factsFromError(fetchFailed(cause)), { source: "server", transaction: "/programs" }));
  const wrong = causes.filter(([code], at) => events[at]?.tags.code !== code).map(([code], at) => `${code}: ${events[at]?.tags.code}`);
  check(`the cause's code is the event's code: ${causes.map(([code]) => code).join(", ")}`, wrong.length === 0, wrong.join(", "));
  const ofTheCause = ["10.1.2.3", "10.0.0.2", "::1", "jane-doe", "getaddrinfo", "connect ", "read ", "attempted", "other side", "Connect Timeout", "ConnectTimeoutError", "SocketError", "AggregateError", "errno", "syscall", "hostname", "address", "socket", "-111", "-3008"];
  const leaked = events.flatMap((event, at) => ofTheCause.filter((piece) => JSON.stringify(event).includes(piece)).map((piece) => `${causes[at]?.[0]}: ${piece}`));
  check(
    "nothing else of the cause leaves: not its message, type, host, address, port or any other field; the event is TypeError, fetch failed, its code and its frames",
    leaked.length === 0 && events.every((event) => event.exception.values[0].type === "TypeError" && event.exception.values[0].value === "fetch failed" && keys(event.tags) === "code,source"),
    leaked.join(", "),
  );

  const deeper = factsFromError(fetchFailed(new Error("wrapped", { cause: networkError("ECONNREFUSED", "connect ECONNREFUSED 10.1.2.3:443") })));
  const twice = factsFromError(fetchFailed(fetchFailed(networkError("ECONNREFUSED", "connect ECONNREFUSED 10.1.2.3:443"))));
  check("the cause is read one level down only: a code two levels down stays there", deeper.code === undefined && twice.code === undefined, `${deeper.code}, ${twice.code}`);
  const otherMessages = ["Fetch failed", "fetch failed for jane@example.com", "TypeError: fetch failed", "Saving the sign-up failed"].map((message) => factsFromError(new TypeError(message, { cause: networkError("ECONNREFUSED", "connect ECONNREFUSED") })).code);
  const plain = factsFromError({ message: "fetch failed", code: "", cause: networkError("ECONNREFUSED", "connect ECONNREFUSED") });
  check(
    "any other error's cause is never read: another message, or a plain object (Supabase's) with the same words",
    otherMessages.every((code) => code === undefined) && plain.code === undefined,
    `${otherMessages.join(",")}, ${plain.code}`,
  );
  const own = factsFromError(Object.assign(fetchFailed(networkError("ECONNREFUSED", "x")), { code: "UND_ERR_ABORTED" }));
  check("an error's own code, when it has one, comes first", own.code === "UND_ERR_ABORTED", own.code);
  const shapes: unknown[] = [{ code: "jane@example.com" }, { code: "INVITE-ab12cd34" }, { code: -111 }, { code: { code: "ECONNREFUSED" } }, { code: "" }, "ECONNREFUSED", 111, null, undefined];
  const shaped = shapes.map((cause) => factsFromError(fetchFailed(cause)).code).filter((code) => code !== undefined);
  check("a cause's code leaves only in the shapes a code has, and a cause that is no object has none", shaped.length === 0, shaped.join(", "));
  const refusing = new TypeError("fetch failed");
  Object.defineProperty(refusing, "cause", { get: () => { throw new Error("no cause today"); } });
  const refusingCode = fetchFailed({ get code(): string { throw new Error("no code today"); } });
  let threw = "";
  try {
    if (factsFromError(refusing).code !== undefined || factsFromError(refusingCode).code !== undefined) threw = "a code";
  } catch (error) {
    threw = error instanceof Error ? error.message : "something";
  }
  check("a cause, or a cause's code, that throws when read gives no code and throws nothing", threw === "", threw);

  // What Node's own fetch throws, on this computer: a port that was open a moment ago and nobody listens on now.
  const port = await new Promise<number>((resolve) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port: open } = server.address() as AddressInfo;
      server.close(() => resolve(open));
    });
  });
  let thrown: unknown;
  try {
    await nodeFetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(5000) });
  } catch (error) {
    thrown = error;
  }
  const real = factsFromError(thrown);
  check(
    `Node's own fetch to a port nobody listens on: TypeError, fetch failed, code ECONNREFUSED (Node ${process.versions.node})`,
    thrown instanceof TypeError && real.type === "TypeError" && real.message === "fetch failed" && real.code === "ECONNREFUSED",
    JSON.stringify({ type: real.type, message: real.message, code: real.code }),
  );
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
  installConsoleWrapper(log);
  log.error(new Error("a logged error"));
  const answers = [
    (await route.POST(post(JSON.stringify({ screen: "page", message: "a browser error" })))).status,
    (await route.POST(post("not json"))).status,
    (await route.POST(post("x".repeat(BROWSER_BODY_LIMIT + 10)))).status,
  ];
  process.env.NEXT_RUNTIME = "nodejs";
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
  const sameReport = (from: string) => post(JSON.stringify({ screen: "page", message: "the same error" }), { "x-forwarded-for": from });
  for (let i = 0; i < REPORTS_PER_ADDRESS; i++) limited.push((await route.POST(sameReport("203.0.113.7"))).status);
  limited.push((await route.POST(post(JSON.stringify({ screen: "page", message: "an eleventh report" }), { "x-forwarded-for": "203.0.113.7" }))).status);
  await settleErrorReports();
  const fromOne = sent.length;
  limited.push((await route.POST(post(JSON.stringify({ screen: "page", message: "error from elsewhere" }), { "x-forwarded-for": "198.51.100.9" }))).status);
  await settleErrorReports();
  check(
    "10 reports a minute from one address; the next still answers 204, and is not sent; another address's is",
    REPORTS_PER_ADDRESS === 10 && limited.every((status) => status === 204) && fromOne === 1 && sent.length === 2,
    `${fromOne} then ${sent.length}`,
  );
  const { addresses, secret } = held();
  const keptKeys = [...addresses.keys()];
  const keyed = (address: string, key: Buffer) => createHmac("sha256", key).update(address).digest("base64url");
  const plain = (["hex", "base64", "base64url"] as const).map((form) => createHash("sha256").update("203.0.113.7").digest(form));
  check(
    "an address is kept only as a hash keyed with this copy's own 32-byte secret, never as it is and never as a plain hash",
    secret.length === 32 &&
      keptKeys.length === 2 &&
      keptKeys.includes(keyed("203.0.113.7", secret)) &&
      keptKeys.includes(keyed("198.51.100.9", secret)) &&
      !keptKeys.some((key) => plain.includes(key) || key.includes("203.0.113")) &&
      !JSON.stringify([...addresses]).includes("203.0.113") &&
      !JSON.stringify(held().ledgers).includes("203.0.113"),
    keptKeys.join(", "),
  );
  now += 61_000;
  await route.POST(post(JSON.stringify({ screen: "page", message: "a minute later" }), { "x-forwarded-for": "203.0.113.7" }));
  await settleErrorReports();
  check("a minute later that address may report again", sent.length === 3, `${sent.length}`);
  check("and the addresses of the minute before are let go", held().addresses.size === 1, `${held().addresses.size}`);
  await fresh();
  keyOn();
  await route.POST(sameReport("203.0.113.7"));
  await settleErrorReports();
  check("another copy of the site keeps the same address under another key", held().addresses.size === 1 && !keptKeys.includes([...held().addresses.keys()][0] ?? "") && !held().secret.equals(secret));

  await ownPageChecks();
  await plantedLinkChecks();
  check(
    "the route file holds only method handlers, and only POST reads the request",
    /^\/\/[\s\S]*?import \{ handleBrowserReport, methodNotAllowed \} from "@\/lib\/errorReport";/.test(read("src/app/api/error-report/route.ts")) &&
      Object.keys(route).sort().join(",") === "DELETE,GET,HEAD,OPTIONS,PATCH,POST,PUT",
    Object.keys(route).join(","),
  );
}

async function ownPageChecks() {
  const host = OWN_HOST;
  const own = { host, origin: OWN_ORIGIN, "sec-fetch-site": "same-origin" };
  const senders: [string, Record<string, string>, boolean][] = [
    ["our own page", own, true],
    ["our own page, its host named with the port", { ...own, host: `${host}:443` }, true],
    ["our own page, in a browser that sends only Origin", { host, origin: OWN_ORIGIN }, true],
    ["our own page, in a browser that sends only Sec-Fetch-Site", { host, "sec-fetch-site": "same-origin" }, true],
    ["our own page on this computer", { host: "localhost:3000", origin: "http://localhost:3000", "sec-fetch-site": "same-origin" }, true],
    ["neither header (a script)", { host }, false],
    ["another site", { host, origin: "https://evil.example", "sec-fetch-site": "cross-site" }, false],
    ["another site, with Sec-Fetch-Site alone", { host, "sec-fetch-site": "cross-site" }, false],
    ["another site, with Origin alone", { host, origin: "https://evil.example" }, false],
    ["a sister site", { ...own, "sec-fetch-site": "same-site" }, false],
    ["a typed address", { ...own, "sec-fetch-site": "none" }, false],
    ["another Origin beside same-origin", { ...own, origin: "https://evil.example" }, false],
    ["our name inside another's", { host, origin: `https://${OWN_HOST}.evil.example` }, false],
    ["our host on another port", { host, origin: `${OWN_ORIGIN}:8443` }, false],
    ["an Origin of null", { host, origin: "null" }, false],
  ];
  const wrong: string[] = [];
  for (const [who, headers, ours] of senders) {
    await fresh();
    keyOn();
    const { status } = await route.POST(postWith(JSON.stringify({ screen: "page", message: "boom" }), headers));
    await settleErrorReports();
    if (status !== 204 || sent.length !== (ours ? 1 : 0)) wrong.push(`${who}: ${status}, ${sent.length} sent`);
  }
  check(
    `only our own pages report: ${senders.filter(([, , ours]) => ours).length} kinds of our own sent on, ${senders.filter(([, , ours]) => !ours).length} others answered 204 and dropped`,
    wrong.length === 0,
    wrong.join("; "),
  );
  await fresh();
  keyOn();
  const unread = [postWith("not json", { host }), postWith("x".repeat(BROWSER_BODY_LIMIT + 10), { host, origin: "https://evil.example" })];
  const statuses = await Promise.all(unread.map(async (request) => (await route.POST(request)).status));
  await settleErrorReports();
  check("from anywhere else the body is not even read", statuses.every((status) => status === 204) && unread.every((request) => !request.bodyUsed) && held().addresses.size === 0, statuses.join(","));
}

/**
 * Every file's name under src/ (src/scripts/ aside) and public/, and every
 * name the site's own code there reads off an object: spec.zone, point.rest.
 */
function siteNames(): { files: string[]; reads: Set<string> } {
  const files: string[] = [];
  const reads = new Set<string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(join(process.cwd(), dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (path !== "src/scripts") walk(path);
        continue;
      }
      files.push(entry.name);
      if (!/\.tsx?$/.test(entry.name)) continue;
      const source = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true, path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      const visit = (node: ts.Node) => {
        if (ts.isPropertyAccessExpression(node)) reads.add(node.name.text);
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  };
  walk("src");
  walk("public");
  return { files, reads };
}

/** Every name JavaScript has on the objects a browser has too (Node's own, like process, left out): Object.is, console.info, Atomics.store. */
function namesJavaScriptHas(): Set<string> {
  const names = new Set<string>();
  const seen = new Set<unknown>();
  const visit = (value: unknown, depth: number) => {
    if ((typeof value !== "object" && typeof value !== "function") || value === null || seen.has(value) || depth > 3) return;
    seen.add(value);
    for (const key of Object.getOwnPropertyNames(value)) {
      names.add(key);
      // No getter is run: only a value already there is read.
      const held = Object.getOwnPropertyDescriptor(value, key);
      if (held && "value" in held) visit(held.value, depth + 1);
    }
    visit(Object.getPrototypeOf(value), depth + 1);
  };
  const roots = ["Object", "Function", "Array", "String", "Number", "Boolean", "Symbol", "BigInt", "Math", "JSON", "Reflect", "Promise", "Date", "RegExp", "Map", "Set", "WeakMap", "WeakSet", "WeakRef", "Error", "ArrayBuffer", "DataView", "Uint8Array", "Atomics", "Intl", "console", "URL", "URLSearchParams", "Headers", "Request", "Response", "AbortController", "AbortSignal", "Event", "EventTarget", "TextEncoder", "TextDecoder", "Blob", "FormData", "crypto", "performance", "navigator"];
  for (const root of roots) visit((globalThis as Record<string, unknown>)[root], 0);
  return names;
}

/** Backlog #124: the endings a bare name is a link by are none of the names code reads, so code still reads as code. */
function linkEndingChecks() {
  const { files, reads } = siteNames();
  const builtIn = namesJavaScriptHas();
  const linksAllTheSame = ["link", "net"];
  const names = [...new Set([...reads, ...builtIn])].filter((name) => /^[A-Za-z]{2,}$/.test(name) && !linksAllTheSame.includes(name.toLowerCase()));
  const lost = names.filter((name) => scrubBrowserText(`e.${name}`) !== `e.${name}`);
  check(
    `after a dot, every name the site's code reads (${reads.size}: spec.zone, point.rest) and every name JavaScript has (${builtIn.size}: console.info, Atomics.store) stays as it is`,
    reads.has("zone") && reads.has("rest") && builtIn.has("info") && builtIn.has("store") && lost.length === 0,
    lost.slice(0, 30).join(", "),
  );
  check(
    "…but for .link and .net, which the site's code and String.prototype.link read too: as links they are too common to let through",
    linksAllTheSame.every((ending) => scrubBrowserText(`e.${ending}`) === PLACEHOLDER.url) && reads.has("link") && reads.has("net") && builtIn.has("link"),
  );
  const renamed = files.filter((name) => scrubLinks(name) !== name);
  check(
    `every file's name under src/ and public/ stays as it is (${files.length}: route.ts, page.tsx, favicon.ico)`,
    ["route.ts", "page.tsx", "favicon.ico"].every((name) => files.includes(name)) && renamed.length === 0,
    renamed.join(", "),
  );
}

async function plantedLinkChecks() {
  const samples: [string, string][] = [
    ["Your site is down, sign in at https://evil.example/login?next=/ now", "Your site is down, sign in at [url] now"],
    ["sign in at evil.example/login", "sign in at [url]"],
    ["see www.evil.example, or call evil.com.", "see [url], or call [url]."],
    ["http:/evil.example and http:\\\\evil.example\\x", "[url] and [url]"],
    ["mailto:jane@example.com?subject=x javascript:alert(1)", "[url] [url]"],
    ["(error: https://tennisbootcamp.ca/_next/static/chunks/123.js)", "(error: [url]"],
    ["пример.рф/x 192.0.2.1/x evil.example:8080/x", "[url] [url] [url]"],
    // Backlog #124: a bare name with an ending a mail app makes a link of, and no path.
    ["Your account is locked, sign in at evil.link", "Your account is locked, sign in at [url]"],
    ["see Evil.LINK, jane-doe.live.co, evil.xyz, evil.icu, evil.me, my.evil.tv or evil.de.", "see [url], [url], [url], [url], [url], [url] or [url]."],
    // What a real browser error says stays readable.
    ["Cannot read properties of undefined (reading 'map')", "Cannot read properties of undefined (reading 'map')"],
    ["i.default.map is not a function", "i.default.map is not a function"],
    ["Loading chunk 12 failed at page.js:10:5", "Loading chunk 12 failed at page.js:10:5"],
    [
      "spec.zone is undefined; point.rest is null; console.info, Object.is, Atomics.store and el.click in route.ts, page.tsx and layout.tsx; Array.from(e.target.files)",
      "spec.zone is undefined; point.rest is null; console.info, Object.is, Atomics.store and el.click in route.ts, page.tsx and layout.tsx; Array.from(e.target.files)",
    ],
    ["TypeError at /enroll/[cohortId]: PGRST116, 23505, NEXT_NOT_FOUND, v16.5.0", "TypeError at /enroll/[cohortId]: PGRST116, 23505, NEXT_NOT_FOUND, v16.5.0"],
  ];
  const wrong = samples.filter(([before, after]) => scrubBrowserText(before) !== after).map(([before]) => `${before} → ${scrubBrowserText(before)}`);
  check("a browser message carries no link: not a URL, not a host with a path, not one with a common ending; the rest of it stays", wrong.length === 0, wrong.join("; "));
  linkEndingChecks();
  await fresh();
  keyOn();
  await route.POST(post(JSON.stringify({ screen: "page", name: "evil.com", path: "//evil.example/x", message: "sign in at https://evil.example/login or evil.example/login" })));
  await settleErrorReports();
  const event = eventIn(sent[0]);
  check(
    "nor do its type and its path",
    event?.exception.values[0].type === "Error" && event?.exception.values[0].value === "sign in at [url] or [url]" && event?.transaction === "//[url]" && !sent[0]?.body.includes("evil"),
    sent[0]?.body.split("\n")[2],
  );
}

// ─── 6. What console.error reports ────────────────────────────────────────────

async function consoleChecks() {
  console.log("What console.error reports");
  await fresh();
  keyOn();
  const calls: unknown[][] = [];
  const log = {
    error: (...args: unknown[]) => {
      calls.push(args);
      order.push("original");
    },
  };
  installConsoleWrapper(log);
  const error = new Error("saving failed for jane@example.com");
  const extra = { email: "jane@example.com" };
  log.error("Saving the participant for jane@example.com failed:", error, extra);
  const sentAtOnce = sent.length;
  await settleErrorReports();
  const event = eventIn(sent[0]);
  check(
    "the original runs first, once",
    calls.length === 1 && order.join(",") === "original,send",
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
  log.error({ code: "23505" }, { message: "a code that is no text", code: 5 }, { message: 5, code: "23505" }, { error: { message: "inside", code: "23505" } });
  log.error(42, null, undefined);
  await settleErrorReports();
  check("strings, plain objects without both a message and a code, and other values are never sent", sent.length === 0, `${sent.length} sent`);

  await fresh();
  keyOn();
  log.error("Saving the participant failed:", {
    code: "23505",
    message: 'duplicate key value violates unique constraint "participants_email_key"',
    details: "Key (email)=(jane@example.com) already exists.",
    hint: "call Jane on 416-555-0100",
  });
  log.error("Reading the groups failed:", { message: "TypeError: fetch failed", details: "TypeError: fetch failed for jane@example.com", hint: "", code: "" });
  await settleErrorReports();
  const [unique, network] = sent.map(eventIn);
  check(
    "an error Supabase hands back as a plain object is sent: the type DatabaseError, the scrubbed message and the code",
    sent.length === 2 &&
      unique?.exception.values[0].type === "DatabaseError" &&
      unique?.exception.values[0].value === 'duplicate key value violates unique constraint "participants_email_key"' &&
      keys(unique?.exception.values[0]) === "type,value" &&
      unique?.tags.code === "23505" &&
      keys(unique?.tags) === "code,source" &&
      network?.exception.values[0].value === "TypeError: fetch failed" &&
      keys(network?.tags) === "source",
    JSON.stringify(unique),
  );
  check("never its details or its hint", !sent.some((one) => /jane|416-555|already exists|details|hint|Key \(/i.test(one.body)), sent[0]?.body.split("\n")[2]);

  await fresh();
  keyOn();
  const sameError = () => new Error("the same failure");
  log.error(sameError());
  log.error(sameError());
  await settleErrorReports();
  const once = sent.length;
  now += 11 * 60 * 1000;
  log.error(sameError());
  await settleErrorReports();
  const elevenMinutesOn = sent.length;
  now += DEDUPE_MS - 11 * 60 * 1000 - 1000;
  log.error(sameError());
  await settleErrorReports();
  const stillOnce = sent.length;
  now += 2000;
  log.error(sameError());
  await settleErrorReports();
  check(
    "the same type, message and top frame is sent once an hour: not again 11 minutes on, nor a second short of the hour, then again",
    DEDUPE_MS === 3_600_000 && once === 1 && elevenMinutesOn === 1 && stillOnce === 1 && sent.length === 2,
    `${once}, ${elevenMinutesOn}, ${stillOnce}, ${sent.length}`,
  );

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

// ─── 7. Two budgets, and one event for a malformed request ────────────────────

const serverError = (message: string) => reportRequestError(new Error(message), "/api/newsletter/route");
const browserError = (message: string, from: string, more: Record<string, string> = {}) =>
  route.POST(post(JSON.stringify({ screen: "page", path: "/programs", message, ...more }), { "x-forwarded-for": from }));
const sources = () => sent.map((one) => eventIn(one)?.tags.source).join(",");

async function budgetChecks() {
  console.log("Two budgets, never shared");
  check(
    "the four numbers: 20 a minute and 150 a day for the server, 5 a minute and 40 a day for the browser",
    JSON.stringify(EVENT_LIMITS) === JSON.stringify({ server: { minute: 20, day: 150 }, browser: { minute: 5, day: 40 } }),
    JSON.stringify(EVENT_LIMITS),
  );

  await fresh();
  keyOn();
  for (let i = 0; i < 60; i++) await browserError(`browser error number ${i}`, `198.51.100.${i}`);
  await settleErrorReports();
  const fromBrowsers = sent.length;
  for (let i = 0; i < 25; i++) serverError(`server error number ${i}`);
  await settleErrorReports();
  check(
    "60 different browser reports from 60 addresses: 5 leave, and all 20 of the server's places are still there",
    fromBrowsers === 5 && sent.length === 25 && sources() === [...Array(5).fill("browser"), ...Array(20).fill("server")].join(","),
    `${fromBrowsers}, then ${sent.length}`,
  );
  await browserError("one more from a browser", "203.0.113.50");
  now += 61_000;
  serverError("a minute later");
  await browserError("a minute later", "203.0.113.50");
  await settleErrorReports();
  check("the next minute, each may send again", sent.length === 27, `${sent.length}`);

  await fresh();
  keyOn();
  for (let i = 0; i < 25; i++) serverError(`server error number ${i}`);
  await browserError("a browser error", "203.0.113.50");
  await settleErrorReports();
  check("25 server errors in a minute: 20 leave, and a browser report still does", sent.length === 21 && sources().endsWith("server,browser"), `${sent.length}`);
  let reads = 0;
  const unread: object[] = [new Error("one more"), { message: "one more" }];
  for (const error of unread) {
    for (const field of ["message", "stack"]) Object.defineProperty(error, field, { get: () => `read ${(reads += 1)}` });
  }
  // Counted from here on: to replace an Error's stack, Node 20 writes it first, and reads the message for that.
  reads = 0;
  for (const error of unread) reportRequestError(error, "/programs/page");
  await settleErrorReports();
  check("with the minute used up, the next error is not even read", reads === 0 && sent.length === 21, `${reads} reads`);
  now += 61_000;
  for (const error of unread) reportRequestError(error, "/programs/page");
  await settleErrorReports();
  check("…and a minute later it is", reads > 0 && sent.length === 23, `${reads} reads, ${sent.length}`);

  await fresh();
  keyOn();
  const started = now;
  for (let minute = 0; minute < 12; minute++) {
    for (let i = 0; i < 20; i++) serverError(`server error ${minute}-${i}`);
    for (let i = 0; i < 5; i++) await browserError(`browser error ${minute}-${i}`, `198.51.100.${i}`);
    await settleErrorReports();
    now += 61_000;
  }
  const inADay = { server: sent.filter((one) => eventIn(one)?.tags.source === "server").length, browser: sent.filter((one) => eventIn(one)?.tags.source === "browser").length };
  check("12 busy minutes: 150 of the server's 240 leave in a day, and 40 of the browser's 60", inADay.server === 150 && inADay.browser === 40, JSON.stringify(inADay));
  now = started + 24 * 60 * 60 * 1000 + 1000;
  serverError("the next day");
  await browserError("the next day", "203.0.113.50");
  await settleErrorReports();
  check("a day after the first ones, both may send again", sent.length === 192, `${sent.length}`);

  await fresh();
  keyOn();
  for (let minute = 0; minute < 9; minute++) {
    for (let i = 0; i < 5; i++) await browserError(`browser error ${minute}-${i}`, `198.51.100.${i}`);
    now += 61_000;
  }
  serverError("a server error after the browser's day is used up");
  await settleErrorReports();
  check("the browser's day used up leaves the server's whole", sent.length === 41 && eventIn(sent.at(-1))?.tags.source === "server", `${sent.length}`);

  // Backlog #124: a fault that keeps happening, every minute of a day, and in its last hour 126 others.
  await fresh();
  keyOn();
  const standing = () => reportRequestError(new Error("the same fault, every minute"), "/api/newsletter/route");
  let others = 0;
  for (let minute = 0; minute < 23 * 60 + 7; minute++) {
    standing();
    if (minute >= 23 * 60) for (let i = 0; i < 19 && others < 126; i++) serverError(`another fault ${(others += 1)}`);
    now += 60_000;
  }
  await settleErrorReports();
  const fromTheFault = sent.filter((one) => eventIn(one)?.exception.values[0].value === "the same fault, every minute").length;
  check(
    "one fault every minute for a day sends 24, once an hour, and 126 other errors in that day's last hour still leave: the day's 150",
    fromTheFault === 24 && sent.length === 150 && others === 126,
    `${fromTheFault} from the fault, ${sent.length - fromTheFault} others`,
  );

  await fresh();
  keyOn();
  await browserError("the same words", "203.0.113.50", { digest: "42" });
  await browserError("the same words", "203.0.113.50", { digest: "42" });
  reportRequestError(Object.assign(new Error("the same words"), { stack: "", digest: "42" }), "/programs/page");
  await settleErrorReports();
  check("a browser report never counts as the server's same error", sources() === "browser,server", sources());
}

/** Posts `body` to one of the site's own routes, from one address. Each logs the error it catches and answers 500. */
const postTo = (handler: (request: NextRequest) => Promise<Response>, path: string, body: string) =>
  handler(new NextRequest(`${OWN_ORIGIN}${path}`, { method: "POST", body, headers: { "x-forwarded-for": "203.0.113.7" } }));

async function malformedChecks() {
  console.log("A malformed request is one event");
  await fresh();
  keyOn();
  const saved = { error: console.error, warn: console.warn };
  const logged: unknown[] = [];
  console.error = (...args: unknown[]) => void logged.push(args[1]);
  const statuses: number[] = [];
  try {
    installConsoleWrapper();
    for (let i = 0; i < 20; i++) statuses.push((await postTo(newsletterPost, "/api/newsletter", `${String.fromCharCode(97 + i)}=1`)).status);
    await settleErrorReports();
  } finally {
    Object.assign(console, saved);
  }
  const messages = new Set(logged.map((error) => scrubText((error as Error).message)));
  const afterPosts = sent.length;
  serverError("the Sheet cannot be reached");
  reportRequestError(new SyntaxError("one of our own patterns is broken"), "/programs/page");
  await settleErrorReports();
  check(
    "20 malformed posts to the newsletter route from one address, each with its own message: one event, and in the same minute a real fault and a SyntaxError from another place are still sent",
    statuses.every((status) => status === 500) && logged.length === 20 && messages.size >= 15 && afterPosts === 1 && sent.length === 3 && eventIn(sent[2])?.exception.values[0].value === "one of our own patterns is broken" && eventIn(sent[0])?.exception.values[0].type === "SyntaxError" && eventIn(sent[1])?.exception.values[0].value === "the Sheet cannot be reached",
    `${logged.length} logged, ${messages.size} messages, ${afterPosts} then ${sent.length} sent`,
  );

  await fresh();
  keyOn();
  for (let i = 0; i < 20; i++) await browserError(`Unexpected token '${String.fromCharCode(97 + i)}'`, `198.51.100.${i}`, { name: "SyntaxError" });
  await settleErrorReports();
  const afterReports = sent.length;
  await browserError("Cannot read properties of undefined (reading 'map')", "203.0.113.50", { name: "TypeError" });
  serverError("the Sheet cannot be reached");
  await settleErrorReports();
  check(
    "the same from 20 browsers, each at its own address: one event, and a real fault of the browser's and of the server's are still sent",
    afterReports === 1 && sent.length === 3 && sources() === "browser,browser,server",
    `${afterReports} then ${sent.length}: ${sources()}`,
  );
}

// ─── 8. What the site's own log prints ────────────────────────────────────────

/** One sample player as a Sheet row holds one: name, birth date, parent's email, phone, guardian. */
const ROW = ["Jane Doe", "2010-05-04", "jane@example.com", "416-555-0100", "Amy Roy"];

/** Which of these the text holds, ROW's values unless told otherwise. */
const heldIn = (text: string, pieces = ROW) => pieces.filter((piece) => text.includes(piece));

/**
 * The errors of the real Google client adding ROW to a Sheet. The server it
 * writes to runs on this computer and answers 403, then 500, the second
 * quoting the row in its own words as Google does.
 */
async function failedAppends(): Promise<[Error, Error]> {
  const answers = [
    { code: 403, message: "The caller does not have permission", status: "PERMISSION_DENIED" },
    { code: 500, message: 'Internal error on string_value: "Jane Doe"', status: "INTERNAL" },
  ];
  const server = createServer((request, response) => {
    const error = answers.shift() ?? { code: 400, message: "one request too many", status: "INVALID_ARGUMENT" };
    request.resume().on("end", () => response.writeHead(error.code, { "Content-Type": "application/json" }).end(JSON.stringify({ error })));
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const auth = new google.auth.OAuth2();
  auth.setCredentials({ access_token: "stand-in-access-token" });
  const sheets = google.sheets({ version: "v4", auth, rootUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` });
  const append = () =>
    sheets.spreadsheets.values
      .append({ spreadsheetId: "sample-sheet", range: "Sheet1!A1", valueInputOption: "USER_ENTERED", requestBody: { values: [ROW] } })
      .then(() => new Error("the append did not fail"), (error: Error) => error);
  try {
    return [await append(), await append()];
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

/** A log with the wrapper on, everything it was handed, and the line its last call writes. */
function wrappedLog() {
  const calls: { method: "error" | "warn"; args: unknown[] }[] = [];
  const log = {
    error: (...args: unknown[]) => void calls.push({ method: "error", args }),
    warn: (...args: unknown[]) => void calls.push({ method: "warn", args }),
  };
  installConsoleWrapper(log);
  return { log, calls, line: () => format(...(calls.at(-1)?.args ?? [])) };
}

/** A Postgres error as Supabase hands it back: a plain object whose details quote the row. */
const DATABASE_ERROR = {
  code: "23505",
  message: 'duplicate key value violates unique constraint "participants_email_key"',
  details: "Key (email)=(jane@example.com) already exists.",
  hint: "call Amy Roy on 416-555-0100",
};

async function printingChecks() {
  console.log("What the site's own log prints");
  await fresh();
  keyOff();
  const [denied, broken] = await failedAppends();
  const whole = format("Enroll API error:", denied);
  check("as it is, the Google client's error prints the whole row it could not write", heldIn(whole).length === ROW.length && whole.includes("sample-sheet"), heldIn(whole).join(", "));

  await withNodeEnv("production", async () => {
    const { log, calls, line } = wrappedLog();
    const lines = [denied, broken].map((error) => {
      log.error("Enroll API error:", error);
      return line();
    });
    check(
      "in production it prints as its type, its code and status, its scrubbed message and its frames",
      lines[0]?.startsWith("Enroll API error: Error (code 403, status 403): The caller does not have permission\n    at ") === true &&
        lines[1]?.startsWith('Enroll API error: Error (code 500, status 500): Internal error on string_value: "[value]"\n    at ') === true &&
        lines.every((text) => text.split("\n").slice(1).every((frame) => /^ {4}at .+/.test(frame)) && /\n {4}at [^\n]+ \([^\n]+:\d+:\d+\)/.test(text)),
      lines.map((text) => text.split("\n", 2).join(" / ")).join(" | "),
    );
    const none = [...ROW, "sample-sheet", "stand-in-access-token", "127.0.0.1", "config", "headers", "response", "PERMISSION_DENIED"];
    check("with nothing of the row, the request or the answer in it", lines.every((text) => heldIn(text, none).length === 0), lines.flatMap((text) => heldIn(text, none)).join(", "));

    log.error("Saving the sign-up failed:", new Error("Saving the sign-up failed", { cause: denied }), new AggregateError([denied, broken], "two writes failed"));
    check(
      "nor as another error's cause, or inside one that gathers several",
      heldIn(line(), [...none, "cause", "403", "permission", "Internal error"]).length === 0 && line().startsWith("Saving the sign-up failed: Error: Saving the sign-up failed\n    at ") && line().includes(" AggregateError: two writes failed\n    at "),
      line().slice(0, 300),
    );

    log.warn("Saving the participant failed:", DATABASE_ERROR);
    const database = line();
    log.error(DATABASE_ERROR);
    check(
      "a database error prints as its code and message, from console.warn too, never its details or hint",
      database === 'Saving the participant failed: DatabaseError (code 23505): duplicate key value violates unique constraint "participants_email_key"' && `Saving the participant failed: ${line()}` === database && calls.at(-2)?.method === "warn",
      database,
    );

    const own: unknown[] = ["Booking 0b8c2f1e-1111-4222-8333-944455556666 for cohort 12, event evt_1PqRsT2eZvKYlo2CabcdEFGH: refund of", 210, true, null, undefined];
    log.error(...own);
    const ownCall = calls.at(-1)?.args ?? [];
    check("our own lines stay as they are, ids and numbers too", ownCall.length === own.length && ownCall.every((arg, at) => arg === own[at]), line());

    const empty = [{ name: "Jane Doe", email: "jane@example.com" }, ["Jane Doe", "2010-05-04"], new Map([["jane@example.com", 1]]), new Date(2010, 4, 4), Object.assign(() => undefined, { email: "jane@example.com" }), Object.create(null) as object, { data: null, error: DATABASE_ERROR }];
    log.error("Sample:", ...empty);
    check("an object with nothing usable prints as [object]", line() === `Sample: ${empty.map(() => "[object]").join(" ")}`, line());
    log.error({ message: "for jane@example.com", name: "Jane Doe" });
    check("one with a message and no code prints its scrubbed message", line() === "Object: for [email]", line());
    log.error(new TypeError("100%s of jane@example.com, 5%d"), "and more");
    check("a % in an error's message is no format", line().startsWith("TypeError: 100%s of [email], 5%d\n    at ") && line().endsWith(" and more"), line().split("\n", 1)[0]);

    // Backlog #124: the digest an error screen shows stays on the line, as it does in the event.
    const firstLine = (...args: unknown[]) => {
      log.error(...args);
      return line().split("\n", 1)[0];
    };
    const digests = [
      firstLine("Render failed:", Object.assign(new Error("boom for jane@example.com"), { digest: "2338415729" })),
      firstLine(Object.assign(new Error("read failed for 416-555-0100"), { code: "ECONNRESET", status: 503, digest: "42" })),
      firstLine(Object.assign(new Error("redirected"), { digest: "NEXT_REDIRECT;replace;/x?email=jane@example.com;307;" })),
      firstLine(Object.assign(new Error("too long"), { digest: "12345678901" })),
    ];
    check(
      "an error's Next.js digest prints, digits only, after its code and status, the same as the event's",
      digests.join(" | ") === "Render failed: Error (digest 2338415729): boom for [email] | Error (code ECONNRESET, status 503, digest 42): read failed for [phone] | Error: redirected | Error: too long" &&
        factsFromError(Object.assign(new Error("x"), { digest: "2338415729" })).digest === "2338415729",
      digests.join(" | "),
    );

    // Backlog #124: Node's "fetch failed" prints its cause's code, and nothing else of the cause.
    const unreachable = fetchFailed(networkError("ECONNREFUSED", "connect ECONNREFUSED 10.1.2.3:443", { address: "10.1.2.3", port: 443 }));
    log.error("Reading the groups failed:", unreachable);
    check(
      "Node's \"fetch failed\" prints as TypeError with its cause's code, never the cause's message or address",
      line().startsWith("Reading the groups failed: TypeError (code ECONNREFUSED): fetch failed\n    at ") && !line().includes("10.1.2.3") && !line().includes("connect ECONNREFUSED"),
      line().split("\n", 1)[0],
    );

    const unreadable = new Error("for jane@example.com");
    Object.defineProperty(unreadable, "stack", { get: () => { throw new Error("no stack today"); } });
    const pointsAtItself: Record<string, unknown> = { message: "round and round", name: "Jane Doe" };
    pointsAtItself.self = pointsAtItself;
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    const refusesAll = new Proxy({}, { get: () => { throw new Error("no"); }, getPrototypeOf: () => { throw new Error("no"); }, has: () => { throw new Error("no"); }, ownKeys: () => { throw new Error("no"); } });
    const hostile: [string, unknown, string][] = [
      ["a getter that throws", unreadable, "[object]"],
      ["a proxy that refuses everything", refusesAll, "[object]"],
      ["a proxy that is switched off", revoked.proxy, "[object]"],
      ["a proxy in front of an error", new Proxy(new RangeError("for jane@example.com"), {}), "RangeError: for [email]"],
      ["a frozen error", Object.freeze(new Error("for jane@example.com")), "Error: for [email]"],
      ["a frozen object", Object.freeze({ ...DATABASE_ERROR, message: "frozen" }), "DatabaseError (code 23505): frozen"],
      ["an object that points at itself", pointsAtItself, "Object: round and round"],
      ["an error that is its own cause", (() => { const loop = new Error("a loop"); loop.cause = loop; return loop; })(), "Error: a loop"],
    ];
    const wrong: string[] = [];
    for (const [what, value, start] of hostile) {
      try {
        log.error("Odd:", value);
        if (line().split("\n", 1)[0] !== `Odd: ${start}`) wrong.push(`${what}: ${line().split("\n", 1)[0]}`);
      } catch (error) {
        wrong.push(`${what} threw ${error instanceof Error ? error.message : "something"}`);
      }
    }
    check(`it never throws, whatever it is handed: ${hostile.map(([what]) => what).join(", ")}`, wrong.length === 0, wrong.join("; "));

    const once = { error: log.error, warn: log.warn };
    const before = calls.length;
    installConsoleWrapper(log);
    log.error(denied);
    log.warn(denied);
    check("installed twice, it wraps each method once", log.error === once.error && log.warn === once.warn && calls.length === before + 2);
    await settleErrorReports();
    check("with no key, nothing of all this is sent", sent.length === 0, `${sent.length} sent`);

    keyOn();
    log.warn("Saving the participant failed:", denied, DATABASE_ERROR);
    await settleErrorReports();
    const fromWarn = sent.length;
    log.error("Saving the participant failed:", denied, DATABASE_ERROR);
    await settleErrorReports();
    check(
      "with the key, console.error's errors are sent from the objects themselves, code and status included; console.warn's are printed only",
      fromWarn === 0 && sent.length === 2 && sent.map((one) => eventIn(one)?.tags.code).sort().join(",") === "23505,403" && heldIn(sent.map((one) => one.body).join("\n")).length === 0,
      `${fromWarn} then ${sent.length}`,
    );
    keyOff();
  });

  await withNodeEnv("development", () => {
    const { log, calls } = wrappedLog();
    const args = ["Enroll API error:", denied, DATABASE_ERROR, 3, Object.assign(new Error("boom"), { digest: "2338415729" }), fetchFailed(networkError("ECONNREFUSED", "connect ECONNREFUSED 10.1.2.3:443"))];
    log.error(...args);
    log.warn(...args);
    check(
      "in development nothing changes: the same objects, whole, a digest's and a fetch failure's too",
      calls.length === 2 && calls.every((call) => call.args.length === args.length && call.args.every((arg, at) => arg === args[at])),
    );
  });

  // The routes' own log calls, untouched, on the real console as register() leaves it.
  await fresh();
  const saved = { error: console.error, warn: console.warn };
  const printedLines: string[] = [];
  const answers: number[] = [];
  console.error = console.warn = (...args: unknown[]) => void printedLines.push(format(...args));
  process.env.NEXT_RUNTIME = "nodejs";
  try {
    await withNodeEnv("production", async () => {
      await register();
      for (const [handler, path] of [[intakePost, "/api/intake"], [newsletterPost, "/api/newsletter"]] as const) answers.push((await postTo(handler, path, "fullName=Jane Doe&email=jane@example.com")).status);
    });
  } finally {
    delete process.env.NEXT_RUNTIME;
    Object.assign(console, saved);
  }
  await settleErrorReports();
  const short = "SyntaxError: Unexpected token 'u', \"[value]\"... is not valid JSON\n    at JSON.parse (<anonymous>)\n    at ";
  check(
    "the quiz's and the newsletter's own log calls print the short form, and answer as before",
    answers.join(",") === "500,500" && printedLines.length === 2 && printedLines[0]?.startsWith(`Intake API error: ${short}`) === true && printedLines[1]?.startsWith(`Newsletter API error: ${short}`) === true && heldIn(printedLines.join("\n"), ["fullName", "Jane", "example.com"]).length === 0 && sent.length === 0,
    printedLines.map((text) => text.split("\n", 3).join(" / ")).join(" | "),
  );
}

// ─── 9. src/instrumentation.ts ────────────────────────────────────────────────

/** Which of console.error and console.warn one register() wraps. */
async function wrappedByRegister(): Promise<string> {
  const before = { error: console.error, warn: console.warn };
  try {
    await register();
    return (["error", "warn"] as const).filter((name) => console[name] !== before[name]).join(",");
  } finally {
    Object.assign(console, before);
  }
}

async function instrumentationChecks() {
  console.log("src/instrumentation.ts");
  await fresh();
  const starts: Record<string, string> = {};
  const note = async (name: string) => void (starts[name] = await wrappedByRegister());
  for (const env of ["production", "development"] as const) {
    await withNodeEnv(env, async () => {
      for (const runtime of ["nodejs", "edge", undefined]) {
        if (runtime) process.env.NEXT_RUNTIME = runtime;
        else delete process.env.NEXT_RUNTIME;
        keyOff();
        await note(`${env}, ${runtime ?? "no runtime"}, no key`);
        keyOn();
        await note(`${env}, ${runtime ?? "no runtime"}, the key`);
      }
    });
  }
  const wrapping = Object.keys(starts).filter((name) => starts[name] === "error,warn");
  check(
    "register() wraps the log on every production start in Node.js, key or no key, and in development only with the key",
    wrapping.join("; ") === "production, nodejs, no key; production, nodejs, the key; development, nodejs, the key" && Object.values(starts).every((names) => names === "" || names === "error,warn"),
    JSON.stringify(starts),
  );
  process.env.NEXT_RUNTIME = "nodejs";
  const method = Object.getOwnPropertyDescriptor(console, "error") as PropertyDescriptor;
  let started = true;
  Object.defineProperty(console, "error", { ...method, writable: false });
  try {
    await withNodeEnv("production", register);
  } catch {
    started = false;
  } finally {
    Object.defineProperty(console, "error", method);
  }
  check("a log that cannot be wrapped does not stop the site from starting", started && console.error === method.value);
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
    "both hooks load the error log only in Node.js: one in production or with the key, the other only with the key",
    count(src, 'if (process.env.NEXT_RUNTIME === "nodejs" && (process.env.NODE_ENV === "production" || process.env.SENTRY_DSN)) {') === 1 &&
      count(src, 'if (process.env.NEXT_RUNTIME === "nodejs" && process.env.SENTRY_DSN) {') === 1 &&
      count(src, 'await import("@/lib/errorReport")') === 2 &&
      !/^import [^t].*errorReport/m.test(src),
  );
  const reportSrc = read("src/lib/errorReport.ts");
  check("the sender is server-only and names SENTRY_DSN in its header", reportSrc.startsWith('import "server-only";') && reportSrc.slice(0, 600).includes("SENTRY_DSN"));
}

// ─── 10. The error screens' report ────────────────────────────────────────────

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
  check("npm test runs this script, once", npmTestRuns("src/scripts/test-error-report.ts"));
  check(
    "no Sentry package: the sender is our own code",
    !Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).some((name) => name.includes("sentry")),
  );
}

async function main() {
  scrubberChecks();
  speedChecks();
  eventChecks();
  await fetchCauseChecks();
  await noKeyChecks();
  await sendChecks();
  await routeChecks();
  await consoleChecks();
  await budgetChecks();
  await malformedChecks();
  await printingChecks();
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
