// Run from project root: npx tsx src/scripts/test-privacy-processors.ts
//
// Pins backlog #120: /legal/privacy names, under "Who processes it for us",
// every service the site sends personal information to, each tied below to
// the module that sends it there. It fails when:
//  1. the page's PROCESSORS list stops naming one of these services, or
//     names one with nothing said about it; an entry that is commented out
//     names nothing, on a line of its own or after code on the same line
//     (#128);
//  2. a tied module no longer shows its service: move the row with the code,
//     so the table never vouches for a module that has stopped sending;
//  3. the site takes on a new service the table does not know: a runtime
//     package that is not one of these services' own, a credential
//     (a *_KEY, *_SECRET, *_TOKEN, *_DSN or *_PASSWORD read in src/) that
//     belongs to none of them, or a host the Content-Security-Policy in
//     next.config.ts allows that belongs to no service the page names
//     (#128: a service loaded with only a public ID, such as a pixel, reads
//     no key, but a page can load it only from a host the policy allows).
//     The policy is read two ways: as it is built in every combination of
//     its settings, each on or off (#128: a source added only while a
//     setting is off, a host with no scheme or wss: say, is read as surely
//     as one added while it is on), and as next.config.ts is written, every
//     https:// or wss:// address in the file, so a host behind a setting
//     this test cannot switch on, or one added to the header after the
//     policy is built, is read too. A scheme alone (https:, wss:) allows
//     every host, so it belongs to no service. And the built policy is the
//     whole policy: the function that builds it reads no setting of its own
//     (process.env is read once, where the four settings are handed to it),
//     and the header carries what it built with nothing added, so no source
//     of any kind, a scheme, a bare host or *, gets in a way this test does
//     not switch on. Of the header rules next.config.ts sends, only those
//     that carry a policy are read (#128): a rule for another header passes,
//     and a second policy fails, since this test reads only the one;
//  4. the page stops saying a name can still be in a report to Sentry while
//     the scrubber (src/lib/errorScrub.ts) still says it cannot find a name
//     in free text (backlog #124: said so, it is true with the key set or
//     not).
// A new service is a new row here and a new line on the page, in one change.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import nextConfig, {
  CONTENT_SECURITY_POLICY,
  SECURITY_HEADERS,
  contentSecurityPolicy,
  contentSecurityPolicyDirectives,
  type CspInput,
} from "../../next.config";

const ROOT = process.cwd();
const PAGE = "src/app/legal/privacy/page.tsx";

let failures = 0;

function check(name: string, ok: boolean, fix = "") {
  if (ok) {
    console.log(`  ✓ ${name}`);
  } else {
    failures++;
    console.error(`  ✗ ${name}${fix ? `\n      ${fix}` : ""}`);
  }
}

function read(path: string): string {
  return readFileSync(join(ROOT, path), "utf8");
}

/**
 * Code with its comments taken out: whatever sits in a block comment, and
 * whatever follows // to the end of its line, whether the line starts there
 * or code comes first. A // or a slash and star inside a string is the
 * string's own, so a web address in one stays whole. Read one character at a
 * time, since a pattern cannot tell a string's // from a comment's. It knows
 * strings and comments only, which is all the list it reads holds.
 */
function withoutComments(src: string): string {
  let out = "";
  let quote: string | null = null;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const next = src[i + 1];
    if (quote) {
      out += c;
      if (c === "\\" && next !== undefined) {
        out += next;
        i++;
      } else if (c === quote || (c === "\n" && quote !== "`")) {
        // Closed, or a line ended inside it: only a template runs over lines.
        quote = null;
      }
    } else if (c === '"' || c === "'" || c === "`") {
      quote = c;
      out += c;
    } else if (c === "/" && next === "/") {
      while (i + 1 < src.length && src[i + 1] !== "\n") i++;
    } else if (c === "/" && next === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end === -1 ? src.length : end + 1;
    } else {
      out += c;
    }
  }
  return out;
}

/** The services a PROCESSORS list names, each with what it says of it. An entry that is commented out names nothing. */
function namedEntries(listSrc: string): { name: string; use: string }[] {
  return [...withoutComments(listSrc).matchAll(/name:\s*"([^"]+)",\s*use:\s*"([^"]*)"/g)].map((m) => ({ name: m[1], use: m[2] }));
}

/**
 * The sources of a policy that let a page reach somewhere else: every source
 * but the keywords ('self', 'none', …) and the three schemes that name no
 * host and reach none outside the page or the dev machine (data:, blob:, and
 * ws:, the dev server's reload socket). https: and wss: alone stay in: each
 * allows every host there is, so neither belongs to a service.
 */
function hostSources(sources: string[]): string[] {
  return sources.filter((source) => !source.startsWith("'") && !["data:", "blob:", "ws:"].includes(source));
}

/**
 * Where a config file reads the build's settings (`process`, however it is
 * reached), outside the one statement that hands the four settings to the
 * policy: the lines, numbered. A setting read anywhere else, inside the
 * function that builds the policy say, can switch on a source none of this
 * test's COMBINATIONS does. The statement is blanked line for line, so the
 * numbers stay the file's own.
 */
function settingsReadElsewhere(src: string): string[] {
  const handOver =
    /export const CONTENT_SECURITY_POLICY = contentSecurityPolicy\(\{\s*supabaseUrl: process\.env\.NEXT_PUBLIC_SUPABASE_URL,\s*gaId: process\.env\.NEXT_PUBLIC_GA_ID,\s*dev: process\.env\.NODE_ENV === "development",\s*vercelPreview: process\.env\.VERCEL_ENV === "preview",\s*\}\);/;
  return src
    .replace(handOver, (statement) => statement.replace(/[^\n]/g, ""))
    .split("\n")
    .map((line, i) => (/\bprocess\b|\benv\b|\bglobalThis\b/.test(line) ? `${i + 1}: ${line.trim()}` : ""))
    .filter(Boolean);
}

/**
 * Every https:// or wss:// address written in a file, wherever it sits: in a
 * list behind a setting, in a line added to the header after the policy is
 * built, or in a comment. The text is read as it is: with comments taken out
 * by pattern, "https://*." reads as the start of one.
 */
function writtenAddresses(src: string): string[] {
  return [...new Set([...src.matchAll(/\b(?:https|wss):\/\/[^\s"'`;,]*/g)].map((m) => m[0]))];
}

type Service = {
  /** As the page's PROCESSORS list names it. */
  name: string;
  /** What the site sends it. */
  sends: string;
  /** The modules that send it personal information. */
  modules: string[];
  /** What in each of those modules shows it uses the service. */
  signature: RegExp;
  /** Runtime packages in package.json that talk to it. */
  packages: string[];
  /** Credentials the code reads for it. */
  keys: string[];
};

const SERVICES: Service[] = [
  {
    name: "Supabase",
    sends: "accounts, players, bookings, enrollments, the agreement record and the form counts",
    modules: ["src/lib/supabase/service.ts", "src/lib/supabase/server.ts", "src/lib/supabase/browser.ts"],
    signature: /from\s+["']@supabase\/(?:supabase-js|ssr)["']/,
    packages: ["@supabase/supabase-js", "@supabase/ssr"],
    keys: ["NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"],
  },
  {
    name: "Vercel",
    sends: "every request, form and cookie: it hosts the site",
    modules: ["src/lib/siteUrl.ts"],
    signature: /process\.env\.VERCEL_(?:URL|BRANCH_URL|ENV)\b/,
    packages: [],
    keys: [],
  },
  {
    name: "Resend",
    sends: "every email the site sends, the written agreement included",
    modules: ["src/lib/email.ts"],
    signature: /from\s+["']resend["']/,
    packages: ["resend"],
    keys: ["RESEND_API_KEY"],
  },
  {
    name: "MailerLite",
    sends: "the email of anyone who opts in to the newsletter",
    modules: ["src/lib/mailerlite.ts"],
    signature: /https:\/\/connect\.mailerlite\.com\//,
    packages: [],
    keys: ["MAILERLITE_API_KEY"],
  },
  {
    name: "Google Sheets",
    sends: "quiz answers, sign-ups, assessment bookings and results, and enrollments",
    modules: [
      "src/app/api/intake/route.ts",
      "src/app/api/newsletter/route.ts",
      "src/app/api/program-interest/route.ts",
      "src/lib/assessmentSheet.ts",
      "src/lib/enrollmentSheet.ts",
    ],
    signature: /google\.sheets\(/,
    packages: ["googleapis"],
    keys: ["GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY"],
  },
  {
    name: "Google Analytics",
    sends: "pages visited and steps completed",
    modules: ["src/app/layout.tsx"],
    signature: /https:\/\/www\.googletagmanager\.com\/gtag\/js/,
    packages: [],
    keys: [],
  },
  {
    name: "Stripe",
    sends: "card payments and the payer's email",
    modules: ["src/lib/payments.ts"],
    signature: /from\s+["']stripe["']/,
    packages: ["stripe"],
    keys: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"],
  },
  {
    name: "Sentry",
    sends: "error reports, once SENTRY_DSN is set",
    modules: ["src/lib/errorReport.ts"],
    signature: /process\.env\.SENTRY_DSN\b/,
    packages: [],
    keys: ["SENTRY_DSN"],
  },
];

/** Runtime packages that send nothing to an outside service. */
const NOT_A_SERVICE = ["next", "react", "react-dom", "three"];

/**
 * The Supabase project's own origin, which the policy reads from
 * NEXT_PUBLIC_SUPABASE_URL: a stand-in here, and the one next.config.ts gives
 * as its example of an origin, since every address written there is read.
 */
const SUPABASE_ORIGIN = "https://abc.supabase.co";

/**
 * Each host the Content-Security-Policy (next.config.ts) allows, and the
 * service it belongs to. A service the site loads with only a public ID, such
 * as a pixel, reads no key and needs no package, but a page can load it only
 * from a host the policy allows.
 */
const POLICY_HOSTS: Record<string, string> = {
  [SUPABASE_ORIGIN]: "Supabase",
  "https://www.googletagmanager.com": "Google Analytics",
  "https://*.googletagmanager.com": "Google Analytics",
  "https://*.google-analytics.com": "Google Analytics",
  "https://*.analytics.google.com": "Google Analytics",
  // Vercel's comments toolbar, on a preview deployment only, and the socket it talks over.
  "https://vercel.live": "Vercel",
  "https://vercel.com": "Vercel",
  "https://assets.vercel.com": "Vercel",
  "wss://ws-us3.pusher.com": "Vercel",
};

/**
 * Every setting the policy is built from, switched on: each setting's "on" in
 * COMBINATIONS below. Typed Required<CspInput>: a new setting fails the type
 * check until it is switched on here.
 */
const EVERY_SETTING: Required<CspInput> = {
  supabaseUrl: SUPABASE_ORIGIN,
  gaId: "G-TEST",
  dev: true,
  vercelPreview: true,
};

/**
 * Each setting switched off, in each way the build can hand it over where the
 * four are handed to the policy: a value not set or set empty, and false.
 * Typed by CspInput's keys, as EVERY_SETTING is: a new setting fails the type
 * check until it is switched off here too.
 */
const SETTING_OFF: { [K in keyof CspInput]-?: CspInput[K][] } = {
  supabaseUrl: [undefined, ""],
  gaId: [undefined, ""],
  dev: [false],
  vercelPreview: [false],
};

/**
 * Every combination of the settings, each on (as EVERY_SETTING holds it) or
 * off (each way SETTING_OFF lists), so a source the policy adds only while a
 * setting is off is read as surely as one it adds while a setting is on.
 */
function everyCombination(): CspInput[] {
  let inputs: CspInput[] = [{}];
  for (const key of Object.keys(EVERY_SETTING) as (keyof CspInput)[]) {
    const values: unknown[] = [EVERY_SETTING[key], ...SETTING_OFF[key]];
    inputs = inputs.flatMap((input) => values.map((value) => ({ ...input, [key]: value }) as CspInput));
  }
  return inputs;
}
const COMBINATIONS = everyCombination();

/** A combination as each setting on or off: `supabaseUrl on, gaId off (""), dev off (false), vercelPreview on`. */
function said(input: CspInput): string {
  return (Object.keys(EVERY_SETTING) as (keyof CspInput)[])
    .map((key) => (input[key] === EVERY_SETTING[key] ? `${key} on` : `${key} off (${JSON.stringify(input[key]) ?? "not set"})`))
    .join(", ");
}

/**
 * The sources a policy lets a page reach (hostSources), built in every one of
 * COMBINATIONS, each with the first combination that allows it.
 */
function hostsInEveryCombination(build: (input: CspInput) => Record<string, string[]>): Map<string, CspInput> {
  const hosts = new Map<string, CspInput>();
  for (const input of COMBINATIONS) {
    for (const host of hostSources(Object.values(build(input)).flat())) {
      if (!hosts.has(host)) hosts.set(host, input);
    }
  }
  return hosts;
}

/** A header rule as next.config.ts returns it: a path, and the headers sent there. */
type HeaderRule = { source: string; headers: readonly { key: string; value: string }[] };
/** A Content-Security-Policy header, or its report-only twin. */
const isPolicyHeader = (key: string) => /^content-security-policy/i.test(key);

/**
 * What is wrong with a config's header rules, as far as the policy goes.
 * Only the rules that carry a policy are read, so a rule that sends only
 * other headers passes. Of those there must be one, for every path, carrying
 * the one policy this test reads, once, enforced: a second policy, on
 * another rule or beside the first, is one this test does not read.
 */
function policyRuleProblems(rules: readonly HeaderRule[], policy: string): string[] {
  const carrying = rules.filter((rule) => rule.headers.some((h) => isPolicyHeader(h.key)));
  if (carrying.length !== 1) {
    return [`${carrying.length} header rules carry a policy${carrying.length ? `: ${carrying.map((r) => r.source).join(", ")}` : ""}`];
  }
  const [rule] = carrying;
  const sent = rule.headers.filter((h) => isPolicyHeader(h.key));
  const problems: string[] = [];
  if (rule.source !== "/:path*") problems.push(`the policy is sent on ${rule.source}, not on every path`);
  if (sent.length !== 1) problems.push(`the rule for ${rule.source} carries ${sent.length} policies`);
  else if (sent[0].key !== "Content-Security-Policy") problems.push(`the rule for ${rule.source} sends ${sent[0].key}, not Content-Security-Policy`);
  else if (sent[0].value !== policy) problems.push(`the rule for ${rule.source} sends a policy this test did not build`);
  return problems;
}

/** Every source file under src/, the tests and their stubs aside. */
function sourceFiles(dir = "src"): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (path !== "src/scripts") out.push(...sourceFiles(path));
    } else if (/\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name)) {
      out.push(path);
    }
  }
  return out;
}

const page = read(PAGE);
const list = page.match(/const PROCESSORS\b[^=]*=\s*\[([\s\S]*?)\n\];/);
const entries = list ? namedEntries(list[1]) : [];
const named = (name: string) => entries.some((e) => e.name === name);

console.log("The test reads a list, a policy and a file as they are");
{
  const names = (listSrc: string) => namedEntries(listSrc).map((e) => e.name);
  check(
    "an entry commented out names nothing: on its own line, in a block, or after code on the same line",
    names(
      [
        '  { name: "Kept", use: "a" },',
        '  // { name: "Own line", use: "b" },',
        '  /* { name: "Block", use: "c" }, */',
        '  { name: "Before", use: "d" }, // { name: "After code", use: "e" },',
        '  { name: "Last", use: "f" }, /* { name: "After code, in a block", use: "g" }, */',
      ].join("\n")
    ).join("|") === "Kept|Before|Last"
  );
  check(
    "a // inside a string is not a comment, so an entry after one on the same line is still read",
    names('  { name: "First", use: "See https://example.com/a" }, { name: "Second", use: "It\'s // here" },').join("|") === "First|Second"
  );
  check(
    "a scheme alone is a source that allows every host: only data:, blob: and ws: are let by",
    hostSources(["'self'", "'unsafe-inline'", "data:", "blob:", "ws:", "https:", "wss:", "http:", "https://a.example"]).join(" ") ===
      "https: wss: http: https://a.example"
  );
  check(
    "an address is read wherever it is written: behind a setting, added to the built policy, or beside a wildcard",
    writtenAddresses(
      [
        '...(process.env.NEXT_PUBLIC_PIXEL_ID ? ["https://pixel.example"] : []),',
        'export const POLICY = build() + "; img-src https://late.example; connect-src wss://socket.example";',
        '["https://*.wild.example", "https://pixel.example"] // "https://*.also.example"',
      ].join("\n")
    ).join(" ") === "https://pixel.example https://late.example wss://socket.example https://*.wild.example https://*.also.example"
  );
  const handOver = [
    "export const CONTENT_SECURITY_POLICY = contentSecurityPolicy({",
    "  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,",
    "  gaId: process.env.NEXT_PUBLIC_GA_ID,",
    '  dev: process.env.NODE_ENV === "development",',
    '  vercelPreview: process.env.VERCEL_ENV === "preview",',
    "});",
  ];
  check(
    "a setting read anywhere but where the four are handed to the policy is found, by line",
    settingsReadElsewhere(handOver.join("\n")).length === 0 &&
      settingsReadElsewhere(['...(process.env.NEXT_PUBLIC_PIXEL_ID ? ["https:"] : []),', ...handOver, "const { env } = process;", 'const open = env.OPEN ? ["*"] : [];'].join("\n"))
        .map((line) => line.split(":")[0])
        .join(" ") === "1 8 9" &&
      settingsReadElsewhere([...handOver.slice(0, 4), "  pixel: process.env.NEXT_PUBLIC_PIXEL_ID,", ...handOver.slice(4)].join("\n")).length === 5 &&
      settingsReadElsewhere(handOver.join("\n").replace("});", '}) + "; img-src *";')).length === 4
  );
  // A policy that adds wss: and two hosts with no scheme only while a setting
  // is off (one only while a setting is set empty): built with every setting
  // on, it shows none of them.
  const offOnly = (input: CspInput): Record<string, string[]> => ({
    "default-src": ["'self'"],
    "connect-src": ["'self'", ...(input.dev ? ["ws:"] : ["wss:"])],
    "img-src": ["'self'", ...(input.gaId ? [] : ["pixel.example"])],
    "font-src": ["'self'", ...(input.vercelPreview || input.supabaseUrl !== "" ? [] : ["fonts.example"])],
  });
  const allOn = hostSources(Object.values(offOnly(EVERY_SETTING)).flat());
  const inEach = hostsInEveryCombination(offOnly);
  check(
    `a source added only while a setting is off is read: the policy is built in all ${COMBINATIONS.length} combinations of its settings, each on or off`,
    allOn.length === 0 &&
      ["wss:", "pixel.example", "fonts.example"].every((host) => inEach.has(host)) &&
      inEach.get("wss:")?.dev === false &&
      inEach.get("fonts.example")?.supabaseUrl === "" &&
      new Set(COMBINATIONS.map(said)).size === Object.values(SETTING_OFF).reduce((n, off) => n * (1 + off.length), 1),
    [...inEach].map(([host, input]) => `${host}: ${said(input)}`).join("; ")
  );
  const POLICY = "default-src 'self'";
  const allPaths: HeaderRule = { source: "/:path*", headers: [{ key: "X-Frame-Options", value: "DENY" }, { key: "Content-Security-Policy", value: POLICY }] };
  const cache: HeaderRule = { source: "/tier-emblem/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=86400" }] };
  check(
    "only the header rules that carry a policy are read: a rule for another header passes, before or after the policy's",
    policyRuleProblems([allPaths], POLICY).length === 0 &&
      policyRuleProblems([allPaths, cache], POLICY).length === 0 &&
      policyRuleProblems([cache, allPaths], POLICY).length === 0
  );
  const second = (rules: HeaderRule[]) => policyRuleProblems(rules, POLICY).length > 0;
  check(
    "…and a second policy is still caught: on a rule of its own, report-only, beside the first, or in its place; so is none, or one on some paths only",
    second([allPaths, { source: "/admin/:path*", headers: [{ key: "Content-Security-Policy", value: "default-src *" }] }]) &&
      second([allPaths, { source: "/:path*", headers: [{ key: "Content-Security-Policy-Report-Only", value: POLICY }] }]) &&
      second([{ ...allPaths, headers: [...allPaths.headers, { key: "content-security-policy", value: "img-src *" }] }]) &&
      second([{ ...allPaths, headers: [{ key: "Content-Security-Policy", value: "default-src *" }] }]) &&
      second([{ ...allPaths, headers: [{ key: "Content-Security-Policy-Report-Only", value: POLICY }] }]) &&
      second([cache]) &&
      second([{ ...allPaths, source: "/programs/:path*" }])
  );
}

console.log("The privacy page lists who processes your information");
check(
  "the PROCESSORS list is found and shown under its heading",
  Boolean(list) && page.includes("Who processes it for us") && page.includes("PROCESSORS.map(")
);
check("every service on it says what it does for us", entries.length > 0 && entries.every((e) => e.use.trim().length > 0));

console.log("Each service the site sends personal information to is named, tied to its module");
for (const s of SERVICES) {
  check(`${s.name} is named (it gets ${s.sends})`, named(s.name), `add { name: "${s.name}", use: "…" } to PROCESSORS in ${PAGE}`);
  for (const m of s.modules) {
    check(
      `${m} still sends to ${s.name}`,
      existsSync(join(ROOT, m)) && s.signature.test(read(m)),
      `${s.signature} is no longer in ${m}: move this row of SERVICES with the code`
    );
  }
}

console.log("The site takes on no service this table does not know");
const pkg = JSON.parse(read("package.json")) as { dependencies?: Record<string, string> };
for (const dep of Object.keys(pkg.dependencies ?? {})) {
  const owner = SERVICES.find((s) => s.packages.includes(dep));
  check(
    owner ? `package ${dep} belongs to ${owner.name}, which the page names` : `package ${dep} sends nothing out`,
    owner ? named(owner.name) : NOT_A_SERVICE.includes(dep),
    `if ${dep} sends personal information to a service, name the service on ${PAGE} and give it a row here; if not, add it to NOT_A_SERVICE`
  );
}
const files = sourceFiles();
check("the source tree is read", files.length > 100);
const credentials = new Set<string>();
for (const f of files) {
  for (const m of read(f).matchAll(/process\.env\.([A-Z0-9_]+)/g)) {
    if (/(?:_KEY|_SECRET|_TOKEN|_DSN|_PASSWORD)$/.test(m[1])) credentials.add(m[1]);
  }
}
check("the credentials the site reads are found", credentials.size >= 8);
for (const key of [...credentials].sort()) {
  const owner = SERVICES.find((s) => s.keys.includes(key));
  check(
    owner ? `${key} belongs to ${owner.name}, which the page names` : `${key} belongs to a known service`,
    Boolean(owner && named(owner.name)),
    `name the service ${key} is for on ${PAGE} and add the key to its row here`
  );
}

console.log("Every host the security policy allows belongs to a service the page names");
// Built in every combination of its settings, each on or off, so a source it
// adds only while a setting is off is read too.
const builtHosts = hostsInEveryCombination(contentSecurityPolicyDirectives);
check(
  `the policy is read in all ${COMBINATIONS.length} combinations of its settings, each on or off: the Supabase project, analytics and Vercel's preview toolbar`,
  builtHosts.has(SUPABASE_ORIGIN) && builtHosts.has("https://www.googletagmanager.com") && builtHosts.has("https://vercel.live")
);
// As the file is written, too: a host behind a setting no combination here
// switches (one read from process.env inside the function, say), or one added
// to CONTENT_SECURITY_POLICY after it is built, is in no built policy here.
const writtenHosts = new Set(writtenAddresses(read("next.config.ts")));
check(
  "…and as next.config.ts is written: every https:// and wss:// address in the file",
  [...builtHosts.keys()].filter((host) => host !== SUPABASE_ORIGIN && /^(?:https|wss):\/\//.test(host)).every((host) => writtenHosts.has(host)) &&
    writtenHosts.has("wss://ws-us3.pusher.com") &&
    writtenHosts.has("https://*.google-analytics.com")
);
// The built policy is the whole policy. A scheme alone, a host with no scheme
// or * is no address the reading above can find, so nothing may reach the
// header but what contentSecurityPolicyDirectives returns for the four
// settings, which COMBINATIONS switches on and off.
const elsewhere = settingsReadElsewhere(read("next.config.ts"));
check(
  "next.config.ts reads the build's settings in one place only: where the four are handed to the policy",
  elsewhere.length === 0,
  `read elsewhere at next.config.ts line ${elsewhere.join("; line ")}. Make it a setting of CspInput, handed over with the other four, so COMBINATIONS switches it on and off here`
);
const builtLine = (input: CspInput) =>
  Object.entries(contentSecurityPolicyDirectives(input))
    .map(([directive, sources]) => `${directive} ${sources.join(" ")}`)
    .join("; ");
const thisBuild: CspInput = {
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
  gaId: process.env.NEXT_PUBLIC_GA_ID,
  dev: process.env.NODE_ENV === "development",
  vercelPreview: process.env.VERCEL_ENV === "preview",
};
const lineAdds = [...COMBINATIONS, {}].filter((input) => contentSecurityPolicy(input) !== builtLine(input));
check(
  "the policy's one line is its directives and nothing more, in every combination of its settings and with none given",
  lineAdds.length === 0,
  `contentSecurityPolicy adds to what contentSecurityPolicyDirectives returns (with ${lineAdds.map(said).join("; with ")}): put the source in a directive there`
);
check(
  "the policy this build sends is that line for its own settings, with nothing added after it is built",
  CONTENT_SECURITY_POLICY === builtLine(thisBuild),
  "CONTENT_SECURITY_POLICY is not contentSecurityPolicy(…) alone: put the source in a directive, behind a CspInput setting"
);
const sentPolicies = SECURITY_HEADERS.filter((h) => /^content-security-policy/i.test(h.key));
check(
  "the header carries exactly that policy, once, and no report-only twin",
  sentPolicies.length === 1 && sentPolicies[0].key === "Content-Security-Policy" && sentPolicies[0].value === CONTENT_SECURITY_POLICY
);
// The rules are read through a promise: the rest of the test waits for them.
void (async () => {
const routeHeaders = (await nextConfig.headers?.()) ?? [];
const ruleProblems = policyRuleProblems(routeHeaders, CONTENT_SECURITY_POLICY);
check(
  "…and the site's routes are sent no other: of the header rules, the one that carries a policy is for every path and carries that same header",
  ruleProblems.length === 0,
  `${ruleProblems.join("; ")}. This test reads only the policy SECURITY_HEADERS carries`
);
for (const host of [...new Set([...builtHosts.keys(), ...writtenHosts])].sort()) {
  const service = POLICY_HOSTS[host];
  const everyHost = /^[a-z][a-z0-9+.-]*:$/i.test(host);
  const allowedWith = builtHosts.get(host);
  check(
    service ? `policy host ${host} belongs to ${service}, which the page names` : `policy host ${host} belongs to a known service`,
    Boolean(service && named(service)),
    (everyHost
      ? `${host} alone allows every host, so the page could not name who gets what: list the hosts in next.config.ts`
      : `name the service ${host} is for on ${PAGE} and add the host to POLICY_HOSTS here`) +
      (allowedWith ? ` (the policy allows it with ${said(allowedWith)})` : "")
  );
}
const unnamedServices = [...new Set(Object.values(POLICY_HOSTS))].filter((service) => !named(service));
check(
  "every service POLICY_HOSTS gives a host to is named on the page",
  unnamedServices.length === 0,
  `not named: ${unnamedServices.join(", ")}. Name it on ${PAGE}, or take its hosts out of the policy and out of POLICY_HOSTS`
);

console.log("The Sentry line promises no more than the scrubber keeps");
{
  const text = page.replace(/\s+/g, " ");
  const scrubNotes = read("src/lib/errorScrub.ts").replace(/\s*\n\s*\/\/\s?/g, " ");
  check("the scrubber still cannot find a name in free text", scrubNotes.includes("A name cannot be found in free text"), "the scrubber changed: re-read the Sentry lines on the privacy page");
  check("so the page says a name can still be in a report to Sentry", /\bname\b[^.]*\bcan still be in a report to Sentry\b/.test(text));
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll privacy-processor checks passed.");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
