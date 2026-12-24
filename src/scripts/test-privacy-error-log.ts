// Run from project root: npx tsx src/scripts/test-privacy-error-log.ts
//
// Pins backlog #128, point 1 (built with #124): the privacy page's Sentry
// line tells the truth whether the error log is on or not.
//   - With no valid key (SENTRY_DSN unset, empty, or not a Sentry key) the
//     line says "once we turn it on", and the error log sends nothing.
//   - With a valid key it says what Sentry does, without those words, and the
//     error log sends.
//   - Both follow one check: errorLogOn(), which is sentryTarget(), the check
//     every send makes. The page reads that and nothing else of the key: it
//     never prints the key or any part of it, and hands the browser nothing.
//   - The page's other Sentry sentences read the same, and hold, either way;
//     nothing else on the page changes; its effective date is December 24,
//     2026.
// Sample keys only (example.com hosts). Nothing leaves: fetch is a stand-in.

// First: errorReport.ts imports "server-only".
import "./stub-server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import PrivacyPolicyPage from "../app/legal/privacy/page";
import { errorLogOn, reportRequestError, resetErrorReportState, sentryTarget, settleErrorReports } from "../lib/errorReport";
import { npmTestRuns } from "./run-tests.mjs";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ""}`);
  }
}

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

// ─── Stand-ins ────────────────────────────────────────────────────────────────

const sent: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL) => {
  sent.push(String(input));
  return new Response(null, { status: 200 });
}) as typeof fetch;

/** A valid key, with parts the page must never show: its public key, its host, its project id. */
const PUBLIC_KEY = "5ample0f0ur0wn0nly5ample0f0ur0wn";
const HOST = "o5550142.ingest.sentry-sample.example.com";
const PROJECT = "9182736455";
const VALID = `https://${PUBLIC_KEY}@${HOST}/${PROJECT}`;

const OFF_LINE = "Sentry — Tells us when something on the site breaks, once we turn it on.";
const ON_LINE = "Sentry — Tells us when something on the site breaks.";

/** The page's other sentences about Sentry, which must read the same, and hold, either way. */
const SENTRY_SENTENCES = [
  "A report to Sentry holds the error message, where in our code it happened, the page it was on and the time.",
  "It never holds your IP address or your cookies.",
  "Before a report goes, we take out any email address, phone number, date or postal code we find in the message.",
  "We can't always spot a name, so a name in the message can still be in a report to Sentry.",
];

/** The page as a visitor reads it: tags out, entities read, spaces joined. */
function textOf(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .replace(/ ([.,])/g, "$1")
    .trim();
}

type State = { what: string; dsn: string | undefined };

/** The page, the check and the sender, with SENTRY_DSN set so (or unset). */
async function withKey({ dsn }: State) {
  if (dsn === undefined) delete process.env.SENTRY_DSN;
  else process.env.SENTRY_DSN = dsn;
  try {
    const html = renderToStaticMarkup(createElement(PrivacyPolicyPage));
    resetErrorReportState();
    sent.length = 0;
    reportRequestError(new Error("a sample failure"), "/programs/page");
    await settleErrorReports();
    return { html, text: textOf(html), on: errorLogOn(), target: sentryTarget() !== null, sends: sent.length };
  } finally {
    delete process.env.SENTRY_DSN;
  }
}

async function main() {
  console.log("With no valid key: the line says once we turn it on, and nothing is sent");
  const offStates: State[] = [
    { what: "unset", dsn: undefined },
    { what: "empty", dsn: "" },
    { what: "spaces", dsn: "   " },
    { what: "not a URL", dsn: "not a key" },
    { what: "http, not https", dsn: `http://${PUBLIC_KEY}@${HOST}/${PROJECT}` },
    { what: "no public key", dsn: `https://${HOST}/${PROJECT}` },
    { what: "a public key too short", dsn: `https://abc@${HOST}/${PROJECT}` },
    { what: "a project id that is no number", dsn: `https://${PUBLIC_KEY}@${HOST}/project` },
  ];
  const offs = [];
  for (const state of offStates) offs.push({ state, ...(await withKey(state)) });
  const offWrong = offs
    .filter(({ text, on, target, sends }) => on || target || sends !== 0 || !text.includes(OFF_LINE))
    .map(({ state, on, sends }) => `${state.what}: on ${on}, ${sends} sent`);
  check(
    `the page says "${OFF_LINE}", errorLogOn() is false and nothing is sent: SENTRY_DSN ${offStates.map(({ what }) => what).join(", ")}`,
    offWrong.length === 0,
    offWrong.join("; "),
  );
  const [unset] = offs;

  console.log("With a valid key: the line says what Sentry does, without those words, and the error log sends");
  const onStates: State[] = [
    { what: "a valid key", dsn: VALID },
    { what: "a valid key with spaces around it", dsn: `  ${VALID}  ` },
    { what: "a valid key with a path in front of its project id", dsn: `https://${PUBLIC_KEY}@${HOST}/sentry/${PROJECT}` },
  ];
  const ons = [];
  for (const state of onStates) ons.push({ state, ...(await withKey(state)) });
  const onWrong = ons
    .filter(({ text, on, target, sends }) => !on || !target || sends !== 1 || !text.includes(ON_LINE) || text.includes("once we turn it on"))
    .map(({ state, on, sends }) => `${state.what}: on ${on}, ${sends} sent`);
  check(
    `the page says "${ON_LINE}", never "once we turn it on", errorLogOn() is true and the report is sent: ${onStates.map(({ what }) => what).join(", ")}`,
    onWrong.length === 0,
    onWrong.join("; "),
  );
  const [valid] = ons;

  console.log("One check for both, and nothing of the key on the page");
  check(
    "in every state, the page's words and the sender follow the same check: errorLogOn() is sentryTarget() !== null",
    [...offs, ...ons].every(({ on, target, sends, text }) => on === target && (sends === 1) === on && text.includes(on ? ON_LINE : OFF_LINE)),
  );
  const shown = ons.flatMap(({ state, html }) => [PUBLIC_KEY, HOST, PROJECT, "sentry-sample", "ingest", "SENTRY_DSN"].filter((part) => html.includes(part)).map((part) => `${state.what}: ${part}`));
  check("the page never shows the key, nor its public key, host or project id", shown.length === 0, shown.join(", "));
  const page = read("src/app/legal/privacy/page.tsx");
  const code = page.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  check(
    "the page reads errorLogOn() and nothing else of the key: no process.env, no SENTRY_DSN, no sentryTarget",
    /import \{ errorLogOn \} from "@\/lib\/errorReport";/.test(code) && (code.match(/errorLogOn\(\)/g) ?? []).length === 1 && !/process\.env|SENTRY_DSN|sentryTarget/.test(code),
  );
  check(
    "the browser is handed nothing of it: the page's one browser part, the back button, takes no props",
    (code.match(/<PrivacyBackButton\b[^>]*>/g) ?? []).every((tag) => tag === "<PrivacyBackButton />") && /<PrivacyBackButton \/>/.test(code) && read("src/app/legal/privacy/PrivacyBackButton.tsx").includes("export function PrivacyBackButton() {"),
  );

  console.log("Everything else on the page reads the same either way");
  const missing = [unset, valid].flatMap((state) => SENTRY_SENTENCES.filter((sentence) => !state?.text.includes(sentence)).map((sentence) => `${state?.state.what}: ${sentence}`));
  check(`its other Sentry sentences, in both states: ${SENTRY_SENTENCES.join(" ")}`, missing.length === 0, missing.join("; "));
  check(
    "apart from the Sentry line, the page is the same with and without the key",
    unset !== undefined && valid !== undefined && unset.html.replace(OFF_LINE.slice("Sentry — ".length), "") === valid.html.replace(ON_LINE.slice("Sentry — ".length), "") && unset.html !== valid.html,
  );
  check(
    "no sentence about Sentry says it is on, or off, but its line: a name can still be in a report, never \"can still reach Sentry\"",
    [unset, valid].every((state) => !/reach(?:es)? Sentry|Sentry is (?:on|off)|turned on/.test(state?.text ?? "")),
  );
  check("the effective date is December 24, 2026", unset?.text.includes("Effective December 24, 2026") === true && valid?.text.includes("Effective December 24, 2026") === true);

  console.log("Wiring");
  check("npm test runs this script, once", npmTestRuns("src/scripts/test-privacy-error-log.ts"));
}

main()
  .catch((err) => check("the privacy page's checks run", false, err instanceof Error ? (err.stack ?? err.message) : String(err)))
  .then(() => {
    if (failed > 0) {
      console.log(`\n${failed} check(s) failed.`);
      process.exit(1);
    }
    console.log("\nAll privacy error-log checks passed.");
  });
