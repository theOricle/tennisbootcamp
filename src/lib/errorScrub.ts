// The error log's one scrubber (backlog #117).
//
// Every string that can reach Sentry, and everything production prints of an
// error in the site's own log, passes through here, on our server: an error's
// type and message, each stack frame's file and function, the route pattern,
// and the page path the browser sends. Each rule below replaces what it finds
// with a fixed placeholder, and the result is capped at 500 characters. A
// name cannot be found in free text, which is why the message is the only
// free text of an error that is sent or printed at all.
//
// No "server-only" import, so npm test loads it directly
// (src/scripts/test-error-report.ts pins every rule). Nothing in a visitor's
// browser imports it: the error screens send their raw values to our own
// route, and the route scrubs them here.
//
// The rules, in the order they run (SCRUB_RULES). Where a rule cannot tell
// how far a value goes, it takes too much, never too little.
//   1. the text JSON.parse quotes when it cannot read it               → [value]
//   2. Postgres's Key (email)=(…) and Failing row contains (…)         → [value]
//   3. what follows Cookie:, Set-Cookie:, Authorization: and Bearer    → [value]
//   4. addresses: a URL, a site path or a bare host with a path loses its
//      query and fragment, read to the next space or quote whatever
//      brackets are in it. One that carries a token, code, key, secret,
//      signature, session, password, auth, OTP or JWT, or a user and
//      password before its host                                        → [url]
//   5. a quoted value after a colon (a Postgres input error, a Stripe
//      "No such customer", a Google Sheets string_value)               → [value]
//   6. email addresses in any script (%40 for @ included), with the
//      display name in front of one in angle brackets                  → [email]
//   7. any other double-quoted text, unless it is one plain name right
//      after relation, table, column, constraint and the like          → [value]
//   8. a short secret: token=…, code=…, key=…, pwd=…, pin=…, invite=…
//      keep their name, and so do secret: …, password: …, pin: … when no
//      quote follows the colon                                         → [value]
//   9. JWT-like, Stripe-like and UUID tokens, and any other run of 20
//      or more letters and digits that mixes both                      → [token]
//  10. dates: 2010-05-04 (with a time), 2010-5-4, 2010.05.04,
//      2010/05/04, 05/04/2010, 4.5.2010, 04-May-2010, May 4, 2010,
//      Tue May 04 2010, May 2010, and in French 12 mars 2014,
//      1er janvier 2015, mars 2014                                     → [date]
//  11. phone numbers: 416-555-0100, (416) 555-0100, +1 416 555 0100,
//      +44 20 7946 0958, 0044 20 7946 0958, 020 7946 0958, split by a
//      space, a dot, a slash or any dash, and 555-0142 without its
//      area code                                                       → [phone]
//  12. Canadian postal codes: M2N 1A1, m2n1a1                    → [postal code]
//  13. any run of 6 or more digits, and a grouped number too long to be
//      a phone number (4242 4242 4242 4242)                            → [number]
// A message from a visitor's browser loses every link first
// (scrubBrowserText), so nobody can plant one in the coach's alert: a URL,
// a host with a path, and a bare name with an ending a mail app makes a
// link of (evil.link).
//
// Every rule reads the text from left to right once, whatever is in it: no
// pattern here starts over from each character, so none can be made slow.

/** The longest string that leaves, placeholders included. */
export const SCRUB_LIMIT = 500;

export const PLACEHOLDER = {
  url: "[url]",
  value: "[value]",
  email: "[email]",
  token: "[token]",
  date: "[date]",
  phone: "[phone]",
  postal: "[postal code]",
  number: "[number]",
} as const;

const ONE_PLACEHOLDER = /^\[(?:url|value|email|token|date|phone|postal code|number)\]$/;

/**
 * How far into a string the rules read. A longer string is cut there, back
 * to the last break between values, so no value is read in half.
 */
const READ_LIMIT = 4_000;
const VALUE_BREAK = /[\s,;"'`<>()[\]{}|]/;

// ─── Reading from left to right ───────────────────────────────────────────────

/** A letter, an accent, a digit, or half of a character kept in two parts, in any script. */
const WORD = /[\p{L}\p{M}\p{N}\p{Cs}]/u;
/** Any space but a line break. */
const BLANK = /[^\S\n\r]/;
/** Text with no space and no double quote in it. An apostrophe can be part of a value (O'Neil), so it ends nothing here. */
const RUN = /[^\s"`“”„‟«»]+/g;
const RUN_HERE = new RegExp(RUN.source, "y");

/** A search that only moves forward, so no part of a text is read twice. Nothing found reads as the text's end. */
function forward(text: string, find: (from: number) => number): (from: number) => number {
  let at = -1;
  return (from) => {
    if (at < from) {
      const found = find(from);
      at = found === -1 ? text.length : found;
    }
    return at;
  };
}

/** What can close a sentence or a quotation right after a value. */
const CLOSING = ".,;:!?'’";

/** Where the characters in `marks` that close a run start: "…/programs'," → before "',". */
function beforeClosing(run: string, marks: string): number {
  let end = run.length;
  while (end > 0 && marks.includes(run.charAt(end - 1))) end -= 1;
  return end;
}

/**
 * Where the quoted value that opens at `open` closes, or -1. A quote inside
 * it counts as a pair of its own ("Jane "JJ" Doe"); an apostrophe inside a
 * word and a quote after a backslash are part of the value.
 */
function closingQuote(text: string, open: number, limit: number): number {
  const quote = text.charAt(open);
  let depth = 1;
  for (let at = open + 1; at < limit; at += 1) {
    const char = text.charAt(at);
    if (char === "\\") at += 1;
    if (char !== quote) continue;
    const before = text.charAt(at - 1);
    const after = text.charAt(at + 1);
    if (WORD.test(before) && WORD.test(after)) continue;
    if (/[\s([{,:=]/.test(before) && /[^\s"'`.,;:!?)\]}>]/.test(after)) depth += 1;
    else depth -= 1;
    if (depth === 0) return at;
  }
  return -1;
}

// ─── 1. What JSON.parse quotes ────────────────────────────────────────────────

const JSON_ERROR_END = " is not valid JSON";

/**
 * Unexpected token 'J', ..."ullName": Jane Doe, "... is not valid JSON: the
 * text it quotes holds raw quotes and line breaks of its own, so all of it,
 * from the first quote to the last, is one value.
 */
function scrubJsonErrors(text: string): string {
  let out = "";
  let last = 0;
  for (let end = text.indexOf(JSON_ERROR_END); end !== -1; end = text.indexOf(JSON_ERROR_END, last)) {
    const part = text.slice(last, end);
    const open = part.indexOf('"');
    const close = part.lastIndexOf('"');
    out += open < close ? `${part.slice(0, open)}"${PLACEHOLDER.value}"${part.slice(close + 1)}` : part;
    out += JSON_ERROR_END;
    last = end + JSON_ERROR_END.length;
  }
  return out + text.slice(last);
}

// ─── 2. Postgres's details ────────────────────────────────────────────────────

/** Postgres's detail for a unique, foreign-key or exclusion violation: Key (email)=( … ). */
const PG_KEY_START = /\bkey \((?:[^()\n]|\([^()\n]*\))*\)=\(/gi;
/** Where its value ends: the ")" before Postgres's own words, else the ")" that ends a line. */
const PG_KEY_END = /\)(?=[ \t]+(?:already exists|is not present|is still referenced|conflicts with)|\.?[ \t]*(?:\n|$))/g;
/** Postgres's detail for a not-null or check violation: the whole row, to the end. */
const PG_FAILING_ROW = /(\bFailing row contains \()[\s\S]*/;

function scrubPostgresValues(text: string): string {
  const nextEnd = forward(text, (from) => {
    PG_KEY_END.lastIndex = from;
    return PG_KEY_END.exec(text)?.index ?? -1;
  });
  let out = "";
  let last = 0;
  PG_KEY_START.lastIndex = 0;
  for (let found = PG_KEY_START.exec(text); found; found = PG_KEY_START.exec(text)) {
    const start = found.index + found[0].length;
    let stop = nextEnd(start);
    if (stop === text.length) {
      const line = text.indexOf("\n", start);
      if (line !== -1) stop = line;
    }
    out += text.slice(last, start) + PLACEHOLDER.value;
    last = stop;
    PG_KEY_START.lastIndex = stop;
  }
  return (out + text.slice(last)).replace(PG_FAILING_ROW, `$1${PLACEHOLDER.value})`);
}

// ─── 3. Headers ───────────────────────────────────────────────────────────────

/** Cookie: …, Set-Cookie: … and Authorization: …, to the end of the line. */
const HEADER_VALUE = /\b((?:set-)?cookies?|authorization)([ \t]*:[ \t]*)[^\s][^\n]*/gi;
const BEARER = /\b(bearer)([ \t]+|%20|\+)[^\s"'`]+/gi;

function scrubHeaders(text: string): string {
  return text.replace(HEADER_VALUE, `$1$2${PLACEHOLDER.value}`).replace(BEARER, `$1$2${PLACEHOLDER.value}`);
}

// ─── 4. Addresses ─────────────────────────────────────────────────────────────

const SECRET_MARKER = /token|code|key|secret|signature|sig=|session|passw|auth|otp|jwt/i;
const QUERY_MARK = /[?#]|%3f|%23/gi;
const SCHEME_CHAR = /[A-Za-z0-9+.-]/;
/** A host that is more than a name and a port: most likely it holds a user and a password. */
const ODD_HOST = /:\/\/(?!(?:[\p{L}\p{M}\p{N}._~%-]*|\[[0-9a-f:.]+\])(?::\d{1,5})?(?:[/\\,;|'’)\]}>]|$))/iu;

/** Where the query or fragment starts: the first ? or # after a slash, or before a name and an equals sign; else -1. */
function queryStart(run: string, end: number): number {
  QUERY_MARK.lastIndex = 0;
  let mark = QUERY_MARK.exec(run);
  const slash = run.indexOf("/");
  if (mark && (slash === -1 || mark.index < slash) && !run.includes("=", mark.index)) {
    if (slash === -1) return -1;
    QUERY_MARK.lastIndex = slash;
    mark = QUERY_MARK.exec(run);
  }
  return mark && mark.index < end ? mark.index : -1;
}

/** Where the scheme in front of "://" starts. */
function schemeStart(run: string, mark: number): number {
  let start = mark;
  while (start > 0 && mark - start < 20 && SCHEME_CHAR.test(run.charAt(start - 1))) start -= 1;
  return start;
}

/** A run without its query. Where it holds a secret, all of it from the address's start to the run's end is [url]. */
function scrubRun(run: string): string {
  const end = beforeClosing(run, CLOSING);
  const query = queryStart(run, end);
  const mark = run.indexOf("://");
  if (query === -1 && mark === -1) return run;
  const hasScheme = mark !== -1 && (query === -1 || mark < query);
  const stop = query === -1 ? end : query;
  // Without a scheme the address starts after the last bracket, comma, quote or equals sign before its query.
  const start = hasScheme ? schemeStart(run, mark) : Math.max(...[..."([{<=,;|'"].map((char) => run.lastIndexOf(char, stop - 1))) + 1;
  const address = run.slice(start, stop);
  const slash = hasScheme ? run.indexOf("/", mark + 3) : start;
  const afterHost = run.slice(slash === -1 ? stop : Math.min(slash, stop), end);
  const secret = address === "" || SECRET_MARKER.test(afterHost) || (hasScheme && (/@|%40/.test(address) || ODD_HOST.test(address)));
  return run.slice(0, start) + (secret ? PLACEHOLDER.url : address) + run.slice(end);
}

// ─── 5. Quoted values after a colon ───────────────────────────────────────────

const COLON_BEFORE_QUOTE = /:[ \t]*(?=["'])/g;

/** invalid input syntax for type uuid: "…", string_value: "…", No such customer: '…'; one that never closes goes to the end. */
function scrubQuotesAfterColon(text: string): string {
  const lineEnd = forward(text, (from) => text.indexOf("\n", from));
  let out = "";
  let last = 0;
  COLON_BEFORE_QUOTE.lastIndex = 0;
  for (let found = COLON_BEFORE_QUOTE.exec(text); found; found = COLON_BEFORE_QUOTE.exec(text)) {
    const open = found.index + found[0].length;
    const quote = text.charAt(open);
    const limit = quote === '"' ? text.length : lineEnd(open);
    const close = closingQuote(text, open, limit);
    out += text.slice(last, open) + quote + PLACEHOLDER.value + quote;
    last = close === -1 ? limit : close + 1;
    COLON_BEFORE_QUOTE.lastIndex = last;
  }
  return out + text.slice(last);
}

// ─── 6. Email addresses ───────────────────────────────────────────────────────

const AT_SIGN = /@|%40/g;
const APOSTROPHE = /['’]/;
/** What ends either side of an address: a space, @, a quote, a bracket, a comma, a colon, a semicolon or a slash. */
const ADDRESS_END = /[\s\p{Cc}@"'`‘’“”„‟«»<>()[\]{},;:/\\]/u;
/** jane@[192.0.2.1], or the same address without its brackets. */
const DOMAIN_LITERAL = /\[(?:IPv6:)?[0-9a-f:.]{3,45}\]/iy;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
/** A part between two dots with two letters in it, which every domain has and 2.1.0 has not. */
const TWO_LETTERS = /\p{L}[^.]*\p{L}/u;
/** What follows the @ in next@16.5.0 and next@16.5.0-canary.3: a version, not a domain. */
const VERSION = /^[~^v=]?\d+\.\d+(?:\.\d+)?(?:[-+_][\w.+-]*)?$/;
const NAME_WORDS = 6;
const NAME_END = /[\s<>:;]/;

/** True when the character at `at` belongs to an address: anything ADDRESS_END does not list, and an apostrophe inside a word. */
function inAddress(text: string, at: number): boolean {
  const char = text.charAt(at);
  return APOSTROPHE.test(char) ? at > 0 && WORD.test(text.charAt(at - 1)) : !ADDRESS_END.test(char);
}

/** Where the domain after an at sign ends, or -1 when what follows is no domain: a version, a path, nothing. */
function domainEnd(text: string, from: number): number {
  DOMAIN_LITERAL.lastIndex = from;
  if (DOMAIN_LITERAL.test(text)) return DOMAIN_LITERAL.lastIndex;
  let end = from;
  while (end < text.length && inAddress(text, end) && !text.startsWith("%40", end)) end += 1;
  while (end > from && !WORD.test(text.charAt(end - 1))) end -= 1;
  if (end === from) return -1;
  const domain = text.slice(from, end);
  if (!TWO_LETTERS.test(domain)) return IPV4.test(domain) ? end : -1;
  return VERSION.test(domain) && !/\.\p{L}{2,}$/u.test(domain) ? -1 : end;
}

/**
 * Where the part before the at sign starts: a run of address characters, or
 * a quoted one ("jane doe"@example.com). Where a bracket closes right before
 * the at sign (jane(kids)@example.com), it is all of that word.
 */
function localStart(text: string, at: number, floor: number): number {
  let start = at;
  if (start > floor && text.charAt(start - 1) === '"') {
    const open = text.lastIndexOf('"', start - 2);
    if (open >= floor && open < start - 1 && !text.slice(open, start).includes("\n")) return open;
    start -= 1;
  }
  const bracketed = /[)\]}]/.test(text.charAt(start - 1));
  while (start > floor && (bracketed ? /[^\s"@]/.test(text.charAt(start - 1)) : inAddress(text, start - 1))) start -= 1;
  return start;
}

/** Where the display name in front of "<" starts: a quoted name, or up to six words in any script. */
function nameStart(text: string, open: number, floor: number): number {
  let at = open;
  while (at > floor && BLANK.test(text.charAt(at - 1))) at -= 1;
  if (at - 1 > floor && text.charAt(at - 1) === '"') {
    const quote = text.lastIndexOf('"', at - 2);
    if (quote >= floor && /\s/.test(text.slice(quote, at))) return quote;
  }
  let start = open;
  for (let words = 0; words < NAME_WORDS && at > floor; words += 1) {
    const wordEnd = at;
    while (at > floor && !NAME_END.test(text.charAt(at - 1))) at -= 1;
    if (at === wordEnd || /^[,|]$/.test(text.slice(at, wordEnd))) break;
    start = at;
    while (at > floor && BLANK.test(text.charAt(at - 1))) at -= 1;
    if (at === start) break;
  }
  return start;
}

/** The address from `start` to `end`, widened to its angle brackets when a display name stands in front of them. */
function withDisplayName(text: string, start: number, end: number, floor: number): [number, number] {
  let open = start;
  if (open - 7 >= floor && text.slice(open - 7, open).toLowerCase() === "mailto:") open -= 7;
  while (open > floor && BLANK.test(text.charAt(open - 1))) open -= 1;
  if (open === floor || text.charAt(open - 1) !== "<") return [start, end];
  open -= 1;
  const from = nameStart(text, open, floor);
  if (from === open) return [start, end];
  let close = end;
  while (BLANK.test(text.charAt(close))) close += 1;
  return [from, text.charAt(close) === ">" ? close + 1 : end];
}

function scrubEmails(text: string): string {
  let out = "";
  let last = 0;
  let addressEnd = -1;
  AT_SIGN.lastIndex = 0;
  for (let at = AT_SIGN.exec(text); at; at = AT_SIGN.exec(text)) {
    const end = domainEnd(text, at.index + at[0].length);
    if (end === -1) continue;
    const start = localStart(text, at.index, last);
    if (start < at.index) {
      const [from, to] = withDisplayName(text, start, end, last);
      out += text.slice(last, from) + PLACEHOLDER.email;
      last = to;
    } else if (addressEnd === at.index) {
      last = end; // jane@a.example|joe@b.example: the second address starts inside the first
    } else {
      continue;
    }
    addressEnd = last;
    AT_SIGN.lastIndex = last;
  }
  return out + text.slice(last);
}

// ─── 7. Other double quotes ───────────────────────────────────────────────────

/** The words a name in quotes may follow: relation "participants", constraint "enrollments_active_key". */
const NAMES_CODE = /(?:^|[^\p{L}\p{N}_])(?:relation|table|view|column|constraint|index|sequence|function|type|enum|policy|role|schema|database|extension|key|trigger)[ \t]+$/iu;
/** One plain name, as our tables and columns are written, with or without Postgres's public. or auth. in front. */
const PLAIN_NAME = /"(?:(?:public|auth)\.)?_?[A-Za-z]+\d{0,4}(?:_(?:[A-Za-z]+\d{0,4}|\d{1,4}))*"/y;
const PLAIN_NAME_LIMIT = 72;
const CURLY_QUOTED = /[“„‟«][^”“»\n]*[”“»]?/g;

function scrubDoubleQuotes(text: string): string {
  let out = "";
  let last = 0;
  for (let open = text.indexOf('"'); open !== -1; open = text.indexOf('"', last)) {
    PLAIN_NAME.lastIndex = open;
    let end = NAMES_CODE.test(text.slice(Math.max(0, open - 24), open)) && PLAIN_NAME.test(text) ? PLAIN_NAME.lastIndex : -1;
    if (end !== -1 && end - open <= PLAIN_NAME_LIMIT) {
      out += text.slice(last, end);
    } else {
      const close = closingQuote(text, open, text.length);
      end = close === -1 ? text.length : close + 1;
      const inside = text.slice(open + 1, close === -1 ? end : close);
      out += `${text.slice(last, open)}"${ONE_PLACEHOLDER.test(inside) ? inside : PLACEHOLDER.value}"`;
    }
    last = end;
  }
  return (out + text.slice(last)).replace(CURLY_QUOTED, `"${PLACEHOLDER.value}"`);
}

// ─── 8. Short secrets ─────────────────────────────────────────────────────────

const EQUALS = /=|%3d/gi;
const COLON = /:/g;
/** A name a secret goes by. pin and invite only as a whole name or its last part (user_pin), never inside a word (spinner). */
const SECRET_NAME = /token|code|key|secret|signature|^sig$|session|passw|pwd|auth|otp|jwt|(?:^|[^a-z0-9])(?:pin|invite)$/i;
/**
 * The names a value follows after a colon (secret: hunter2). Fewer than
 * after an equals sign: in a sentence a colon follows a word that names no
 * value ("Invalid Refresh Token: Refresh Token Not Found", "error code: …").
 */
const COLON_SECRET_NAME = /secret|passw|pwd|passphrase|api[_-]?key|[_-](?:token|key)$|(?:^|[^a-z0-9])(?:pin|otp)$/i;
const SECRET_NAME_LIMIT = 64;
const NAME_CHAR = /[\w.$[\]%-]/;
const PLACEHOLDER_HERE = /\[(?:url|value|email|token|date|phone|postal code|number)\]/y;

/** What goes between a secret's name and its value, the names it takes, and the marks that are no such sign. */
type SecretSign = { sign: RegExp; names: RegExp; noSign: (text: string, at: number, after: number) => boolean };

const SECRET_SIGNS: readonly SecretSign[] = [
  // A comparison (code === 5, key => …, a != b) is no secret.
  { sign: EQUALS, names: SECRET_NAME, noSign: (text, at, after) => /[=>]/.test(text.charAt(after)) || /[=!<>]/.test(text.charAt(at - 1)) },
  // Nor is a :: between two names.
  { sign: COLON, names: COLON_SECRET_NAME, noSign: (text, at, after) => text.charAt(after) === ":" || text.charAt(at - 1) === ":" },
];

/**
 * token=ab12 → token=[value] and secret: ab12 → secret: [value], to the
 * next space or quote; first after each equals sign, then after each colon.
 */
function scrubShortSecrets(text: string): string {
  return SECRET_SIGNS.reduce((done, sign) => scrubSecretsAfter(done, sign), text);
}

function scrubSecretsAfter(text: string, { sign, names, noSign }: SecretSign): string {
  const lineEnd = forward(text, (from) => text.indexOf("\n", from));
  let out = "";
  let last = 0;
  let floor = 0;
  sign.lastIndex = 0;
  for (let found = sign.exec(text); found; found = sign.exec(text)) {
    const nameFloor = Math.max(last, floor);
    let value = (floor = found.index + found[0].length);
    if (noSign(text, found.index, value)) continue;
    let nameEnd = found.index;
    while (nameEnd > nameFloor && BLANK.test(text.charAt(nameEnd - 1))) nameEnd -= 1;
    let name = nameEnd;
    while (name > nameFloor && nameEnd - name < SECRET_NAME_LIMIT && NAME_CHAR.test(text.charAt(name - 1))) name -= 1;
    if (!names.test(text.slice(name, nameEnd))) continue;
    while (BLANK.test(text.charAt(value))) value += 1;
    PLACEHOLDER_HERE.lastIndex = value;
    if (PLACEHOLDER_HERE.test(text)) continue;
    const quote = text.charAt(value);
    let end: number;
    if (quote === '"' || quote === "'") {
      const limit = lineEnd(value);
      const close = closingQuote(text, value, limit);
      out += text.slice(last, value) + quote + PLACEHOLDER.value + quote;
      end = close === -1 ? limit : close + 1;
    } else {
      RUN_HERE.lastIndex = value;
      end = value + beforeClosing(RUN_HERE.exec(text)?.[0] ?? "", `)]}>${CLOSING}`);
      if (end === value) continue;
      out += text.slice(last, value) + PLACEHOLDER.value;
    }
    last = end;
    sign.lastIndex = end;
  }
  return out + text.slice(last);
}

// ─── 9. Tokens ────────────────────────────────────────────────────────────────

const JWT_LIKE = /\beyJ[A-Za-z0-9_-]{5,}(?:\.[A-Za-z0-9_-]*){0,4}/g;
/** sk_live_…, cs_test_…, pi_…, cus_…, whsec_…: a short prefix, then 14 or more letters and digits. */
const STRIPE_LIKE = /\b[a-z]{2,10}_(?:(?:test|live)_)?[A-Za-z0-9]{14,}/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
/** Any other long token: 20 or more of these characters, letters and digits mixed. */
const LONG_RUN = /[A-Za-z0-9_+-]{20,}={0,2}/g;

function scrubTokens(text: string): string {
  return text
    .replace(JWT_LIKE, PLACEHOLDER.token)
    .replace(STRIPE_LIKE, PLACEHOLDER.token)
    .replace(UUID, PLACEHOLDER.token)
    .replace(LONG_RUN, (match) => (/[A-Za-z]/.test(match) && /\d/.test(match) ? PLACEHOLDER.token : match));
}

// ─── 10. Dates ────────────────────────────────────────────────────────────────

const DASH = String.raw`\p{Pd}\u2212`;
const YEAR = String.raw`(?:19|20)\d{2}`;
const MONTH_NUMBER = String.raw`(?:0?[1-9]|1[0-2])`;
const DAY_NUMBER = String.raw`(?:0?[1-9]|[12]\d|3[01])`;
const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;
const WEEKDAY = String.raw`(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]{0,6}\.?,?[ \t]+)?`;
const DAY = String.raw`\d{1,2}(?:st|nd|rd|th)?`;
/** Between the parts of a written date: spaces, a dot, a comma, a slash or a dash. */
const GAP = String.raw`[\t\p{Zs}.,/${DASH}]{1,9}`;
/** The French months, written out or cut short, with or without their accents: janvier, févr., mars, août. */
const MONTH_FR = String.raw`(?:janv(?:ier|\.)?|f[ée]vr(?:ier|\.)?|mars|avr(?:il|\.)?|mai|juin|juil(?:let|\.)?|ao[uû]t|sept(?:embre|\.)?|oct(?:obre|\.)?|nov(?:embre|\.)?|d[ée]c(?:embre|\.)?)`;
const WEEKDAY_FR = String.raw`(?:(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)[ \t]+)?`;
/** The day in a French date: 12, or 1er for the first. */
const DAY_FR = String.raw`(?:1er|\d{1,2})`;
const DATE_RULES: RegExp[] = [
  /(?<!\d)\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?(?!\d)/g,
  // The year first, with any one separator. A version (16.5.0, 2.106.2) has no such year.
  new RegExp(String.raw`(?<!\d)${YEAR}([./${DASH}])${MONTH_NUMBER}\1${DAY_NUMBER}(?!\d)`, "gu"),
  /\b\d{4}\/\d{1,2}\/\d{1,2}\b/g,
  // Not right after + or a separator, so +55-12-3456-7890 stays whole for the phone rules.
  new RegExp(String.raw`(?<![\d+./${DASH}])\d{1,2}[/${DASH}]\d{1,2}[/${DASH}](?:\d{4}|\d{2})(?!\d)`, "gu"),
  new RegExp(String.raw`(?<![\d+./${DASH}])${DAY_NUMBER}\.${DAY_NUMBER}\.${YEAR}(?!\d)`, "gu"),
  // With the month's name: the full dates first, then those without a year or a day.
  new RegExp(String.raw`\b${WEEKDAY}${DAY}(?:${GAP})?(?:of[ \t]+)?${MONTH}(?:${GAP})?${YEAR}\b`, "giu"),
  new RegExp(String.raw`\b${WEEKDAY}${MONTH}${GAP}${DAY}${GAP}${YEAR}\b`, "giu"),
  new RegExp(String.raw`\b${YEAR}${GAP}${MONTH}(?:${GAP}${DAY})?\b`, "giu"),
  new RegExp(String.raw`\b${WEEKDAY}${MONTH}${GAP}${DAY}\b`, "giu"),
  new RegExp(String.raw`\b${WEEKDAY}${DAY}[\t\p{Zs}./${DASH}]{1,9}(?:of[ \t]+)?${MONTH}\b`, "giu"),
  new RegExp(String.raw`\b${MONTH}${GAP}${YEAR}\b`, "giu"),
  // In French: 12 mars 2014, 1er janvier 2015, lundi 12 mars 2014 and 12 mars, then mars 2014.
  new RegExp(String.raw`\b${WEEKDAY_FR}${DAY_FR}${GAP}${MONTH_FR}(?:${GAP}${YEAR})?\b`, "giu"),
  new RegExp(String.raw`\b${MONTH_FR}${GAP}${YEAR}\b`, "giu"),
];

function scrubDates(text: string): string {
  return DATE_RULES.reduce((done, rule) => done.replace(rule, PLACEHOLDER.date), text);
}

// ─── 11. Phone numbers ────────────────────────────────────────────────────────

/** Between a phone number's groups: any space or dash, a dot, or an invisible mark copied along with the number. */
const SPLIT = String.raw`\t\p{Zs}\p{Cf}.${DASH}`;
const NOT_AFTER = String.raw`(?<![\p{L}\p{N}_+])`;
const NOT_BEFORE = String.raw`(?![\p{L}\p{N}_])`;
/** North American: 416-555-0100, (416) 555-0100, 416.555.0100, 416/555/0100, 4165550100, +1 416 555 0100. */
const PHONE_NORTH_AMERICAN = new RegExp(
  String.raw`${NOT_AFTER}(?:\+?1[${SPLIT}/]{0,3})?(?:\(\d{3}\)|\d{3})[${SPLIT}/]{0,3}\d{3}[${SPLIT}/]{0,3}\d{4}${NOT_BEFORE}`,
  "gu"
);
/** International, with + or 00 in front: +44 20 7946 0958, 0033 1 23 45 67 89 (8 to 15 digits). */
const PHONE_INTERNATIONAL = new RegExp(String.raw`${NOT_AFTER}(?:\+|00)\d[\d()${SPLIT}/]{5,22}\d${NOT_BEFORE}`, "gu");
/** A national form in groups: 020 7946 0958, 06 12 34 56 78 (9 to 15 digits; more is a [number]). */
const PHONE_GROUPED = new RegExp(String.raw`(?<![\p{L}\p{N}_+./${DASH}])\(?\d{2,5}\)?(?:[${SPLIT}]{1,3}\(?\d{2,5}\)?){2,5}${NOT_BEFORE}`, "gu");
/** The same split by slashes, only with the 0 such a number starts with, so a list of codes (401/403/404) stays. */
const PHONE_SLASHED = new RegExp(String.raw`(?<![\p{L}\p{N}_+./${DASH}])\(?0\d{1,4}\)?(?:[${SPLIT}/]{1,3}\d{2,8}){1,5}${NOT_BEFORE}`, "gu");
/** A local number without its area code, in two groups: 555-0142, 555 0142, 555.0142; never a part of a longer number. */
const PHONE_LOCAL = new RegExp(String.raw`(?<![\p{L}\p{N}_+./${DASH}])\d{3}[${SPLIT}]{1,3}\d{4}(?![\p{L}\p{N}_]|[./${DASH}]\d)`, "gu");

/** [phone] for a number with this many digits or more, up to 15; [number] over 15; as it is under. */
function phoneFrom(digits: number): (match: string) => string {
  return (match) => {
    const count = match.replace(/\D/g, "").length;
    if (count < digits) return match;
    return count > 15 ? PLACEHOLDER.number : PLACEHOLDER.phone;
  };
}

function scrubPhones(text: string): string {
  return text
    .replace(PHONE_NORTH_AMERICAN, PLACEHOLDER.phone)
    .replace(PHONE_INTERNATIONAL, phoneFrom(8))
    .replace(PHONE_GROUPED, phoneFrom(9))
    .replace(PHONE_SLASHED, phoneFrom(8))
    .replace(PHONE_LOCAL, PLACEHOLDER.phone);
}

// ─── 12. Postal codes ─────────────────────────────────────────────────────────

/** Canada's: a letter, a digit, a letter, then a digit, a letter, a digit, from the letters Canada Post uses. */
const POSTAL_CODE = new RegExp(
  String.raw`(?<![\p{L}\p{N}])[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z](?:[\t\p{Zs}+${DASH}]|%20){0,2}\d[ABCEGHJ-NPRSTV-Z]\d(?![\p{L}\p{N}])`,
  "giu"
);

// ─── The scrubber ─────────────────────────────────────────────────────────────

/** One rule: a name for the test, and the text with everything it finds replaced. */
export type ScrubRule = { name: string; apply: (text: string) => string };

export const SCRUB_RULES: readonly ScrubRule[] = [
  { name: "JSON.parse errors", apply: scrubJsonErrors },
  { name: "Postgres details", apply: scrubPostgresValues },
  { name: "headers", apply: scrubHeaders },
  { name: "addresses", apply: (text) => text.replace(RUN, scrubRun) },
  { name: "quotes after a colon", apply: scrubQuotesAfterColon },
  { name: "emails", apply: scrubEmails },
  { name: "other double quotes", apply: scrubDoubleQuotes },
  { name: "short secrets", apply: scrubShortSecrets },
  { name: "tokens", apply: scrubTokens },
  { name: "dates", apply: scrubDates },
  { name: "phone numbers", apply: scrubPhones },
  { name: "postal codes", apply: (text) => text.replace(POSTAL_CODE, PLACEHOLDER.postal) },
  { name: "long numbers", apply: (text) => text.replace(/\d{6,}/g, PLACEHOLDER.number) },
];

/** For a file of ours or a package's: every rule but the tokens one. */
const FILE_RULES = SCRUB_RULES.filter((rule) => rule.name !== "tokens");

function scrubWith(rules: readonly ScrubRule[], text: string): string {
  return rules.reduce((done, rule) => rule.apply(done), readable(text));
}

/** Half of a character kept in two parts, left alone by a cut (or by JSON.parse, which names one half). */
const LONE_HALF = /\p{Cs}/gu;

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

/** At most `limit` characters, and never half of one. */
function capped(text: string, limit: number): string {
  const cut = text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
  return cut.replace(LONE_HALF, "");
}

/**
 * Free text with every rule above applied, at most `limit` characters long.
 * Anything that is not a string reads as "".
 */
export function scrubText(input: unknown, limit = SCRUB_LIMIT): string {
  if (typeof input !== "string" || input.length === 0) return "";
  return capped(scrubWith(SCRUB_RULES, input), limit);
}

// ─── From a visitor's browser: no links ───────────────────────────────────────

/** A scheme with a slash after it (https://, and http:/ or http:\\, which browsers take too), or one that needs none. */
const LINK_SCHEME = /(?<![a-z0-9+.-])[a-z0-9+.-]+:[\\/]|\b(?:https?|ftp|file|blob|data|javascript|mailto|tel|sms):(?=[^\s])/i;
/** A name with a dot in it: evil.example, i.default.map. The last two dots are the ones other scripts write. */
const HOST_LIKE = /(?<![\p{L}\p{M}\p{N}_-])[\p{L}\p{M}\p{N}_-]+(?:[.\u3002\uFF0E\uFF61][\p{L}\p{M}\p{N}_-]+)+/gu;
/**
 * Endings a mail app turns into a link even with no path after them
 * (evil.link): the common ones, those most used for spam, and the country
 * ones. None is a file's ending (page.tsx, route.ts), a name JavaScript has
 * (Object.is, console.info, Atomics.store, el.click, location.host, a media
 * query's .media) or a name the site's own code reads (spec.zone,
 * point.rest), so code still reads as code: .id, .at, .is, .to, .ga, .in,
 * .by, .lt, .bg, .name, .top, .info, .live, .zone, .rest, .today, .store,
 * .media, .email, .host, .click, .adult, .stream, .network and .support are
 * left out. Two stay all the same, too common in links to leave out: .net
 * (the plates read one) and .link (so do the Good to know rows, and
 * String.prototype.link is one). npm test reads every such name against
 * this list (src/scripts/test-error-report.ts).
 */
const LINK_ENDINGS = new Set(
  [
    "com net org ca co io ai dev app site online shop club xyz biz uk eu ru cn",
    "link life tech space website work world news blog cloud press digital agency services center company",
    "guru wiki fyi lol icu vip buzz cyou sbs cfd bond monster bar fun win bid loan party review racing science",
    "trade webcam faith men cam mobi pro asia tel travel xxx casino bet poker porn sex gov edu mil int",
    "us de fr nl au jp br it es se ch be pl nz za mx kr tv me cc ws tk ml cf gq pw su ly gl fm gg ie dk no fi pt gr",
    "cz hu ro il tr ar cl pe vn th my sg hk tw ph pk bd ng ke eg sa ae ir ua kz lv ee sk si hr",
  ]
    .join(" ")
    .split(" ")
);

/** Where the first thing a mail app could turn into a link starts in a run, or -1. */
function linkStart(run: string): number {
  const scheme = LINK_SCHEME.exec(run)?.index ?? run.length;
  HOST_LIKE.lastIndex = 0;
  for (let found = HOST_LIKE.exec(run); found && found.index < scheme; found = HOST_LIKE.exec(run)) {
    // After an at sign it is an email address, which its own rule replaces whole.
    if (/(?:@|%40)$/.test(run.slice(Math.max(0, found.index - 3), found.index))) continue;
    const parts = found[0].toLowerCase().split(/[.\u3002\uFF0E\uFF61]/);
    const ending = parts[parts.length - 1] ?? "";
    const path = /^(?::\d{1,5})?[\\/?#]/.test(run.slice(found.index + found[0].length, found.index + found[0].length + 7));
    if (parts[0] === "www" || LINK_ENDINGS.has(ending) || (path && (TWO_LETTERS.test(ending) || IPV4.test(found[0])))) return found.index;
  }
  return scheme < run.length ? scheme : -1;
}

/** Every URL and every host with a path as [url], to the next space or quote. */
export function scrubLinks(text: string): string {
  return text.replace(RUN, (run) => {
    const start = linkStart(run);
    return start === -1 ? run : run.slice(0, start) + PLACEHOLDER.url + run.slice(Math.max(start, beforeClosing(run, CLOSING)));
  });
}

/** A browser message: no link of any kind, then every rule above. */
export function scrubBrowserText(input: unknown): string {
  return typeof input === "string" ? scrubText(scrubLinks(readable(input))) : "";
}

/**
 * A page path from the browser: everything from the first ? or # is dropped
 * before the rules run, so no query or fragment ever leaves, and so is any
 * link in it (//evil.example/x). Anything that is not a site path ("/…")
 * reads as "".
 */
export function scrubPath(path: unknown): string {
  if (typeof path !== "string") return "";
  const bare = path.split(/[?#]/, 1)[0] ?? "";
  return bare.startsWith("/") ? scrubBrowserText(bare) : "";
}

// ─── Code: routes, files, type names ──────────────────────────────────────────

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
  const path = file.trim().replace(/\\/g, "/").replace(/^file:\/\//i, "");
  const anchors = PATH_ANCHORS.map((anchor) => `/${path}`.indexOf(anchor)).filter((at) => at !== -1);
  if (anchors.length > 0) {
    // Code, not a person's: the @ of a package's scope is no email address, and the hash in a bundled file's name
    // (node_modules_@supabase_supabase-js_dist_index_mjs_087pi7gvho4jt._.js) is no token. The other rules still run.
    const parts = path.slice(Math.min(...anchors)).split(/(?<=[/_])@/);
    return capped(parts.map((part) => scrubWith(FILE_RULES, part)).join("@"), 200);
  }
  return scrubText(/^(?:[A-Za-z]:)?\//.test(path) ? path.slice(path.lastIndexOf("/") + 1) : path, 200);
}

/**
 * An error's type name ("TypeError", "PostgrestError"), when it is one plain
 * name, with no dot a link could hide in, that the rules leave alone;
 * otherwise undefined.
 */
export function scrubTypeName(name: unknown): string | undefined {
  if (typeof name !== "string") return undefined;
  const type = name.trim();
  if (!/^[A-Za-z_$][\w$]{0,63}$/.test(type)) return undefined;
  return scrubText(type, 64) === type ? type : undefined;
}
