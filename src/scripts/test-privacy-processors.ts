// Run from project root: npx tsx src/scripts/test-privacy-processors.ts
//
// Pins backlog #120: /legal/privacy names, under "Who processes it for us",
// every service the site sends personal information to, each tied below to
// the module that sends it there. It fails when:
//  1. the page's PROCESSORS list stops naming one of these services, or
//     names one with nothing said about it;
//  2. a tied module no longer shows its service: move the row with the code,
//     so the table never vouches for a module that has stopped sending;
//  3. the site takes on a new service the table does not know: a runtime
//     package that is not one of these services' own, or a credential
//     (a *_KEY, *_SECRET, *_TOKEN, *_DSN or *_PASSWORD read in src/) that
//     belongs to none of them;
//  4. the page stops saying a name can still reach Sentry while the scrubber
//     (src/lib/errorScrub.ts) still says it cannot find a name in free text.
// A new service is a new row here and a new line on the page, in one change.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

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
const entries = list
  ? [...list[1].matchAll(/name:\s*"([^"]+)",\s*use:\s*"([^"]*)"/g)].map((m) => ({ name: m[1], use: m[2] }))
  : [];
const named = (name: string) => entries.some((e) => e.name === name);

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

console.log("The Sentry line promises no more than the scrubber keeps");
{
  const text = page.replace(/\s+/g, " ");
  const scrubNotes = read("src/lib/errorScrub.ts").replace(/\s*\n\s*\/\/\s?/g, " ");
  check("the scrubber still cannot find a name in free text", scrubNotes.includes("A name cannot be found in free text"), "the scrubber changed: re-read the Sentry lines on the privacy page");
  check("so the page says a name can still reach Sentry", /\bname\b[^.]*\bcan still reach Sentry\b/.test(text));
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll privacy-processor checks passed.");
