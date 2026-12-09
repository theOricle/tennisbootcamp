// The error log's one scrubber (backlog #117).
//
// Every string that can reach Sentry passes through here, on our server: an
// error's type and message, each stack frame's file and function, the route
// pattern, and the page path the browser sends. Each rule below replaces what
// it finds with a fixed placeholder, and the result is capped at 500
// characters. A name cannot be found in free text, which is why the message
// is the only free text the error log sends at all.
//
// No "server-only" import, so npm test loads it directly
// (src/scripts/test-error-report.ts pins every rule). Nothing in a visitor's
// browser imports it: the error screens send their raw values to our own
// route, and the route scrubs them here.
//
// The rules, in the order they run:
//   1. a URL that carries a token, code, key, secret, signature, session,
//      password, auth, OTP or JWT in its path, query or fragment, or a user
//      and password before its host; and any #access_token fragment  → [url]
//      Any other URL keeps its address and path, and loses its query and
//      fragment.
//   2. values a library echoes back: Postgres's Key (email)=(…) and
//      Failing row contains (…), and a quoted value after a colon (a
//      Postgres input error, a Stripe "No such customer", a Google Sheets
//      string_value)                                                  → [value]
//   3. email addresses (%40 for @ included), with a display name in
//      front of one in angle brackets                                 → [email]
//   4. JWT-like, Stripe-like and UUID tokens, and any other run of 20
//      or more letters and digits that mixes both                     → [token]
//   5. dates: 2010-05-04 (with a time), 2010/05/04, 05/04/2010,
//      4.5.2010, May 4, 2010, Tue May 04 2010, 4 May 2010, May 2010    → [date]
//   6. phone numbers: 416-555-0100, (416) 555-0100, +1 416 555 0100,
//      +44 20 7946 0958, 0044 20 7946 0958, 020 7946 0958             → [phone]
//   7. any run of 6 or more digits, and a grouped number too long to be
//      a phone number (4242 4242 4242 4242)                           → [number]

/** The longest string that leaves, placeholders included. */
export const SCRUB_LIMIT = 500;

export const PLACEHOLDER = {
  url: "[url]",
  value: "[value]",
  email: "[email]",
  token: "[token]",
  date: "[date]",
  phone: "[phone]",
  number: "[number]",
} as const;

/**
 * How far into a string the rules read. A longer string is cut there, back
 * to the last break between values, so no value is read in half.
 */
const READ_LIMIT = 4_000;
const VALUE_BREAK = /[\s,;"'`<>()[\]{}|]/;

// ─── 1. URLs ──────────────────────────────────────────────────────────────────

const URL_WITH_SCHEME = /\b[A-Za-z][A-Za-z0-9+.-]{1,20}:\/\/[^\s"'`<>()[\]{}\\|^]+/g;
/** A site path with a query or a fragment, such as /auth/callback?code=…, when it starts a path. */
const PATH_WITH_QUERY = /(?<![\w.~%:@/[\]-])\/[\w.~%:@/[\]-]*[?#][^\s"'`<>()\\{}|^]*/g;
const ACCESS_TOKEN_FRAGMENT = /#access_token=[^\s"'`<>]*/gi;
const SECRET_MARKER = /token|code|key|secret|signature|sig=|session|passw|auth|otp|jwt/i;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;

/** A URL with a secret marker (or a user and password) becomes [url]; any other loses its query and fragment. */
function scrubUrl(match: string, hasScheme: boolean): string {
  const tail = TRAILING_PUNCTUATION.exec(match)?.[0] ?? "";
  const url = tail ? match.slice(0, -tail.length) : match;
  let afterHost = url;
  if (hasScheme) {
    const rest = url.slice(url.indexOf("//") + 2);
    const authority = rest.split(/[/?#]/, 1)[0] ?? "";
    if (authority.includes("@")) return PLACEHOLDER.url + tail;
    afterHost = rest.slice(authority.length);
  }
  if (SECRET_MARKER.test(afterHost)) return PLACEHOLDER.url + tail;
  return url.replace(/[?#][\s\S]*$/, "") + tail;
}

// ─── 2. Values a library echoes back ──────────────────────────────────────────

/** Postgres's detail for a unique, foreign-key or exclusion violation: Key (email)=( … ). */
const PG_KEY_START = /\bkey \((?:[^()\n]|\([^()\n]*\))*\)=\(/gi;
/** Where its value ends: the ")" before Postgres's own words, else the ")" that ends the line. */
const PG_KEY_END = /\)(?=[ \t]+(?:already exists|is not present|is still referenced|conflicts with)|\.?[ \t]*(?:\n|$))/;
/** Postgres's detail for a not-null or check violation: the whole row, to the end. */
const PG_FAILING_ROW = /(\bFailing row contains \()[\s\S]*/g;
/** A quoted value after a colon, closed or not: invalid input syntax for type uuid: "…", string_value: "…". */
const QUOTED_AFTER_COLON = /(:[ \t]*)(["'])(?:(?:(?!\2)[^\n\\]|\\[\s\S]){0,300}\2|[^\n]*)/g;

function scrubKeyValues(text: string): string {
  let out = "";
  let last = 0;
  PG_KEY_START.lastIndex = 0;
  for (let found = PG_KEY_START.exec(text); found; found = PG_KEY_START.exec(text)) {
    const start = found.index + found[0].length;
    const rest = text.slice(start);
    const end = rest.search(PG_KEY_END);
    const stop = start + (end === -1 ? rest.search(/\n|$/) : end);
    out += text.slice(last, start) + PLACEHOLDER.value;
    last = stop;
    PG_KEY_START.lastIndex = Math.max(stop, start + 1);
  }
  return out + text.slice(last);
}

// ─── 3. Email addresses ───────────────────────────────────────────────────────

const EMAIL_CORE = String.raw`[A-Za-z0-9._%+!#$*~-]{1,64}(?:@|%40)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?){0,8}`;
/** "Jane Doe" <jane@example.com>, or up to three capitalised words in front of <jane@example.com>. */
const EMAIL_WITH_NAME = new RegExp(
  String.raw`(?:"[^"\n]{0,100}"[ \t]*|(?:[A-Z][\w'’.-]{0,40}[ \t]+){1,3})<[ \t]*${EMAIL_CORE}[ \t]*>`,
  "g"
);
const EMAIL = new RegExp(EMAIL_CORE, "g");

// ─── 4. Tokens ────────────────────────────────────────────────────────────────

const JWT_LIKE = /\beyJ[A-Za-z0-9_-]{5,}(?:\.[A-Za-z0-9_-]*){0,4}/g;
/** sk_live_…, cs_test_…, pi_…, cus_…, whsec_…: a short prefix, then 14 or more letters and digits. */
const STRIPE_LIKE = /\b[a-z]{2,10}_(?:(?:test|live)_)?[A-Za-z0-9]{14,}/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
/** Any other long token: 20 or more of these characters, letters and digits mixed. */
const LONG_RUN = /[A-Za-z0-9_+-]{20,}={0,2}/g;

// ─── 5. Dates ─────────────────────────────────────────────────────────────────

const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;
const WEEKDAY = String.raw`(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]{0,6}\.?,?[ \t]+)?`;
const DAY = String.raw`\d{1,2}(?:st|nd|rd|th)?`;
const DATE_RULES: RegExp[] = [
  /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?(?!\w)/g,
  /\b\d{4}\/\d{1,2}\/\d{1,2}\b/g,
  // Not right after + or a separator, so +55-12-3456-7890 stays whole for the phone rules.
  /(?<![+\-/.])\b\d{1,2}[/-]\d{1,2}[/-](?:\d{4}|\d{2})\b/g,
  /(?<![+\-/.])\b\d{1,2}\.\d{1,2}\.\d{4}\b/g,
  new RegExp(String.raw`\b${WEEKDAY}${MONTH}\.?[ \t]+${DAY}(?:,?[ \t]+\d{4})?\b`, "gi"),
  new RegExp(String.raw`\b${WEEKDAY}${DAY}[ \t]+(?:of[ \t]+)?${MONTH}\.?(?:,?[ \t]+\d{4})?\b`, "gi"),
  new RegExp(String.raw`\b${MONTH}\.?,?[ \t]+\d{4}\b`, "gi"),
];

// ─── 6. Phone numbers ─────────────────────────────────────────────────────────

/** North American: 416-555-0100, (416) 555-0100, 416.555.0100, 4165550100, +1 416 555 0100. */
const PHONE_NORTH_AMERICAN = /(?<![\w+])(?:\+?1[ \t.-]?)?(?:\(\d{3}\)|\d{3})[ \t.-]?\d{3}[ \t.-]?\d{4}(?!\w)/g;
/** International, with + or 00 in front: +44 20 7946 0958, 0033 1 23 45 67 89 (8 to 15 digits). */
const PHONE_INTERNATIONAL = /(?<![\w+])(?:\+|00)\d[\d \t().-]{5,22}\d(?!\w)/g;
/** A national form in groups: 020 7946 0958, 06 12 34 56 78 (9 to 15 digits; more is a [number]). */
const PHONE_GROUPED = /(?<![\w.+-])\(?\d{2,5}\)?(?:[ \t.-]\(?\d{2,5}\)?){2,5}(?!\w)/g;

function digitCount(text: string): number {
  return text.replace(/\D/g, "").length;
}

// ─── 7. Long numbers ──────────────────────────────────────────────────────────

const DIGIT_RUN = /\d{6,}/g;

// ─── The scrubber ─────────────────────────────────────────────────────────────

/**
 * The string up to READ_LIMIT, cut back to a break between values. A run
 * with no break in it at all is dropped whole rather than cut.
 */
function readable(text: string): string {
  if (text.length <= READ_LIMIT) return text;
  let end = READ_LIMIT;
  while (end > 0 && !VALUE_BREAK.test(text.charAt(end))) end -= 1;
  return end > 0 ? `${text.slice(0, end)} …` : "…";
}

function capped(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

/**
 * Free text with every rule above applied, at most `limit` characters long.
 * Anything that is not a string reads as "".
 */
export function scrubText(input: unknown, limit = SCRUB_LIMIT): string {
  if (typeof input !== "string" || input.length === 0) return "";
  let text = readable(input);
  text = text.replace(URL_WITH_SCHEME, (match) => scrubUrl(match, true));
  text = text.replace(PATH_WITH_QUERY, (match) => scrubUrl(match, false));
  text = text.replace(ACCESS_TOKEN_FRAGMENT, PLACEHOLDER.url);
  text = scrubKeyValues(text);
  text = text.replace(PG_FAILING_ROW, `$1${PLACEHOLDER.value})`);
  text = text.replace(QUOTED_AFTER_COLON, `$1$2${PLACEHOLDER.value}$2`);
  text = text.replace(EMAIL_WITH_NAME, PLACEHOLDER.email);
  text = text.replace(EMAIL, PLACEHOLDER.email);
  text = text.replace(JWT_LIKE, PLACEHOLDER.token);
  text = text.replace(STRIPE_LIKE, PLACEHOLDER.token);
  text = text.replace(UUID, PLACEHOLDER.token);
  text = text.replace(LONG_RUN, (match) => (/[A-Za-z]/.test(match) && /\d/.test(match) ? PLACEHOLDER.token : match));
  for (const rule of DATE_RULES) text = text.replace(rule, PLACEHOLDER.date);
  text = text.replace(PHONE_NORTH_AMERICAN, PLACEHOLDER.phone);
  text = text.replace(PHONE_INTERNATIONAL, (match) => {
    const digits = digitCount(match);
    return digits >= 8 && digits <= 15 ? PLACEHOLDER.phone : match;
  });
  text = text.replace(PHONE_GROUPED, (match) => {
    const digits = digitCount(match);
    if (digits > 15) return PLACEHOLDER.number;
    return digits >= 9 ? PLACEHOLDER.phone : match;
  });
  text = text.replace(DIGIT_RUN, PLACEHOLDER.number);
  return capped(text, limit);
}

/**
 * A page path from the browser: everything from the first ? or # is dropped
 * before the rules run, so no query or fragment ever leaves. Anything that is
 * not a site path ("/…") reads as "".
 */
export function scrubPath(path: unknown): string {
  if (typeof path !== "string") return "";
  const bare = path.split(/[?#]/, 1)[0] ?? "";
  return bare.startsWith("/") ? scrubText(bare) : "";
}

/**
 * The route pattern Next.js reports for a server error ("/enroll/[cohortId]"),
 * without a trailing /page or /route. Anything that does not look like a
 * route pattern reads as "".
 */
export function scrubRoutePattern(route: unknown): string {
  if (typeof route !== "string") return "";
  const pattern = route.trim().replace(/\/(?:page|route)$/, "") || "/";
  if (!/^\/[\w\-[\]/.()@]{0,200}$/.test(pattern)) return "";
  return scrubText(pattern);
}

/** Where a file path is cut: from the build output, a package, or our source. */
const PATH_ANCHORS = ["/.next/", "/node_modules/", "/src/"];

/**
 * A stack frame's file, from the build output, the package or our source
 * folder on: never the folders above it, which on a computer can carry a
 * person's name (C:/Users/<name>/…). Any other absolute path keeps its file
 * name only.
 */
export function scrubFrameFile(file: unknown): string {
  if (typeof file !== "string") return "";
  let path = file.trim().replace(/\\/g, "/").replace(/^file:\/\//i, "");
  const anchors = PATH_ANCHORS.map((anchor) => path.indexOf(anchor)).filter((at) => at !== -1);
  if (anchors.length > 0) path = path.slice(Math.min(...anchors) + 1);
  else if (/^(?:[A-Za-z]:)?\//.test(path)) path = path.slice(path.lastIndexOf("/") + 1);
  return scrubText(path, 200);
}

/**
 * An error's type name ("TypeError", "PostgrestError"), when it is a plain
 * identifier the rules leave alone; otherwise undefined.
 */
export function scrubTypeName(name: unknown): string | undefined {
  if (typeof name !== "string") return undefined;
  const type = name.trim();
  if (!/^[A-Za-z_$][\w$.]{0,63}$/.test(type)) return undefined;
  return scrubText(type, 64) === type ? type : undefined;
}
