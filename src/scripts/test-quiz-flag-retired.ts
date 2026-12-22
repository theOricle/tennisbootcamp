// Run from project root: npx tsx src/scripts/test-quiz-flag-retired.ts
//
// Pins backlog #73 and #57:
//   1. the device flag is retired: no file under src/ sets `tb_quiz`; the
//      only code that names it expires the cookie and removes the stored
//      value (clearRetiredQuizFlag, src/lib/quizStatus.ts);
//   2. /api/intake sets no cookie, and its Sheet row and response are as
//      they were;
//   3. the hook every page loads clears the flag once per page load and
//      never throws, and rememberQuizTaken writes nothing;
//   4. the quiz's contact step says when we email (#57);
//   5. the privacy page's cookie section describes no quiz cookie and
//      carries its new effective date.
// Pure rules are driven with a stand-in browser; the surfaces are source
// checks. Exits non-zero on any failure.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import * as quizStatus from "../lib/quizStatus";
import { RETIRED_QUIZ_FLAG, clearRetiredQuizFlag, quizNextStep, type QuizFlagBrowser } from "../lib/quizStatus";

let failures = 0;
function check(name: string, ok: boolean) {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}`);
  if (!ok) failures++;
}
const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), "utf8").replace(/\r\n/g, "\n");
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(join(root, dir))) {
    const rel = `${dir}/${name}`;
    if (statSync(join(root, rel)).isDirectory()) walk(rel, out);
    else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(name)) out.push(rel);
  }
  return out;
}

/** A browser stand-in: a cookie jar that records every write, and a storage. */
function fakeBrowser(opts: { cookies?: Record<string, string>; stored?: Record<string, string>; protocol?: string } = {}) {
  const jar = new Map(Object.entries(opts.cookies ?? {}));
  const stored = new Map(Object.entries(opts.stored ?? {}));
  const writes: string[] = [];
  const browser: QuizFlagBrowser = {
    document: {
      get cookie() {
        return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
      },
      set cookie(value: string) {
        writes.push(value);
        const [pair, ...attrs] = value.split(";").map((x) => x.trim());
        const [name, ...rest] = pair.split("=");
        if (attrs.some((a) => /^max-age=0$/i.test(a))) jar.delete(name);
        else jar.set(name, rest.join("="));
      },
    },
    window: {
      location: { protocol: opts.protocol ?? "https:" },
      localStorage: { removeItem: (key: string) => void stored.delete(key) },
    },
  };
  return { browser, jar, stored, writes };
}

console.log("No file under src/ sets tb_quiz");
{
  const files = walk("src").filter((f) => !f.startsWith("src/scripts/"));
  const naming = files.filter((f) => /tb_quiz|RETIRED_QUIZ_FLAG|QUIZ_FLAG_COOKIE/.test(read(f)));
  check("only src/lib/quizStatus.ts names the flag", naming.join() === "src/lib/quizStatus.ts");
  const lib = code(read("src/lib/quizStatus.ts"));
  const cookieWrites = lib.match(/\.cookie = `[^`]*`/g) ?? [];
  check("its one cookie write is the expiry: same name, Path=/, Max-Age=0, no value", cookieWrites.length === 1 && cookieWrites[0].includes("${RETIRED_QUIZ_FLAG}=; Path=/; Max-Age=0"));
  check("it stores nothing: no setItem, only removeItem", !lib.includes("setItem") && lib.includes("localStorage.removeItem(RETIRED_QUIZ_FLAG)"));
  check("the flag's name is unchanged, so the expiry matches what browsers hold", RETIRED_QUIZ_FLAG === "tb_quiz");
  const gone = ["QUIZ_FLAG_COOKIE", "QUIZ_FLAG_MAX_AGE_SECONDS", "SEE_GROUPS_LABEL", "encodeQuizFlag", "decodeQuizFlag", "quizFlagFor", "quizFlagCookie", "readQuizFlagFromCookies", "matchedGroupsHref"];
  check("the flag's helpers are gone from the module", gone.every((name) => !(name in quizStatus)));
  check("…and from every file the site is built from", files.every((f) => !new RegExp(`\\b(${gone.join("|")})\\b`).test(code(read(f)))));
  check("no status carries a matched link", !files.some((f) => /\bmatchedHref\b/.test(read(f))));
  check("the next step is the dashboard, with no signed-out branch", quizNextStep().href === "/dashboard" && quizNextStep.length === 0);
}

console.log("/api/intake sets no quiz cookie");
{
  const route = read("src/app/api/intake/route.ts");
  check("the route sets no cookie of any kind", !/cookies\.set|Set-Cookie|quizFlag|tb_quiz|quizStatus/.test(route));
  check("a guest still gets { ok: true }, a signed-in holder their participant ids", route.includes(": NextResponse.json({ ok: true });") && route.includes("participantIds: Array.from("));
  check("the row, the account work and the result email are where they were", route.includes("buildIntakeRow(") && route.includes("provisionGuestIntake(") && route.includes("provisionSessionIntake(") && route.includes("sendRecommendationEmail("));
}

console.log("A browser that holds the flag loses it");
{
  const held = fakeBrowser({ cookies: { "sb-x-auth-token": "1", tb_quiz: "v1.1.adult.beginner", tb_seats: "a" }, stored: { tb_quiz: "v1.1.adult.beginner", tb_first_touch: "{}" } });
  clearRetiredQuizFlag(held.browser);
  check("the cookie is expired and the stored value removed", !held.jar.has("tb_quiz") && !held.stored.has("tb_quiz"));
  check("with the attributes it was set with on the live site", held.writes.join("|") === "tb_quiz=; Path=/; Max-Age=0; SameSite=Lax; Secure");
  check("nothing else is touched: sign-in, seat hold and lead source stay", held.jar.has("sb-x-auth-token") && held.jar.has("tb_seats") && held.stored.has("tb_first_touch"));
  const http = fakeBrowser({ cookies: { tb_quiz: "v1.2.." }, protocol: "http:" });
  clearRetiredQuizFlag(http.browser);
  check("on http (local) the expiry carries no Secure", http.writes.join("|") === "tb_quiz=; Path=/; Max-Age=0; SameSite=Lax" && !http.jar.has("tb_quiz"));
  const clean = fakeBrowser({ cookies: { "sb-x-auth-token": "1" } });
  clearRetiredQuizFlag(clean.browser);
  check("a browser without the cookie gets no cookie write", clean.writes.length === 0);
  const mirrorOnly = fakeBrowser({ stored: { tb_quiz: "v1.1.." } });
  clearRetiredQuizFlag(mirrorOnly.browser);
  check("a stored value with no cookie is removed too", !mirrorOnly.stored.has("tb_quiz") && mirrorOnly.writes.length === 0);
  const blocked: QuizFlagBrowser = {
    document: {
      get cookie(): string {
        throw new Error("cookies blocked");
      },
      set cookie(_v: string) {
        throw new Error("cookies blocked");
      },
    },
    window: {
      location: { protocol: "https:" },
      get localStorage(): { removeItem(key: string): void } {
        throw new Error("storage blocked");
      },
    },
  };
  let threw = false;
  try {
    clearRetiredQuizFlag(blocked);
  } catch {
    threw = true;
  }
  check("blocked cookies and storage never throw", !threw);
  const cookiesBlocked = fakeBrowser({ stored: { tb_quiz: "v1.1.." } });
  Object.defineProperty(cookiesBlocked.browser.document, "cookie", { get() { throw new Error("blocked"); } });
  clearRetiredQuizFlag(cookiesBlocked.browser);
  check("blocked cookies still let the stored value go", !cookiesBlocked.stored.has("tb_quiz"));
}

console.log("The hook clears it once per page load and writes nothing");
{
  const hook = read("src/lib/useQuizStatus.ts");
  const body = code(hook);
  const forget = body.slice(body.indexOf("export function forgetQuizFlag"), body.indexOf("export function useQuizStatus"));
  check("forgetQuizFlag runs the clean-up once per page load, in the browser only", forget.includes("if (flagForgotten) return;") && forget.includes("flagForgotten = true;") && forget.includes('typeof document === "undefined"') && forget.includes("clearRetiredQuizFlag({ document, window });"));
  const use = body.slice(body.indexOf("export function useQuizStatus"), body.indexOf("export function rememberQuizTaken"));
  check("every island's hook calls it on mount, inside an effect (never during render)", /useEffect\(\(\) => \{\s*forgetQuizFlag\(\);/.test(use));
  check("the hook itself touches no cookie and no storage", !/document\.cookie|localStorage|sessionStorage|setItem/.test(body));
  const remember = body.slice(body.indexOf("export function rememberQuizTaken"));
  check("rememberQuizTaken takes no flag, wakes the islands and writes nothing", remember.includes("export function rememberQuizTaken(): void") && remember.includes("resetAccountStatus();") && remember.includes("notify();"));
  const chrome = ["src/components/ui/TrackedButton.tsx", "src/components/quiz/QuizSwap.tsx"].map(read);
  check("the site chrome's quiz-aware buttons mount the hook", chrome.every((src) => src.includes("useQuizStatus()")));
  // The legal pages draw no header or footer, so no quiz-aware button mounts there.
  const island = read("src/components/layout/FirstTouchCapture.tsx");
  check("the root layout's own island runs it too, so a page with no quiz button clears the flag", /useEffect\(\(\) => \{\s*captureFirstTouch\(\);\s*forgetQuizFlag\(\);/.test(island) && /<body[\s\S]*<FirstTouchCapture \/>/.test(read("src/app/layout.tsx")));
}

console.log("The contact step says when we email (#57)");
{
  const page = read("src/app/intake/page.tsx");
  const line =
    "As soon as you submit, we email your quiz result, with the program that fits your answers. The first time you use an email address with us, we send it a link to set a password. After that, our coaches email you an invitation when they have a spot for you in a group that fits your level and schedule.";
  check("the new line, whole", page.includes(`"${line}"`));
  check("it is the contact step's subtitle", /id: "contact",\s*title: "Where can we reach you\?",\s*subtitle: QUIZ_CONTACT_LINE,/.test(page));
  check("the false sentence is gone", !page.includes("We only reach out") && !/\bonly\b/.test(line));
  check("the set-password sentence is kept word for word, as the result email says it", line.includes("The first time you use an email address with us, we send it a link to set a password.") && read("src/lib/emailBodies.ts").includes('"The first time you use an email address with us, we send it a link to set a password."'));
  check("what it promises exists: the result email on submit, and the coaches' invitation", read("src/app/api/intake/route.ts").includes("sendRecommendationEmail(") && read("src/lib/cohortActions.ts").includes("sendCohortInviteEmail("));
  check("voice: no exclamation mark, no dash", !/[!—–]/.test(line));
}

console.log("The privacy page describes what the site sets today");
{
  const page = read("src/app/legal/privacy/page.tsx");
  const section = page.slice(page.indexOf("Cookies the site sets itself"), page.indexOf("Changes to this policy")).replace(/\s+/g, " ");
  check("the cookie section is found", section.length > 200);
  check("no quiz cookie is described", !/quiz, the site sets|first-party cookie|stops asking|kept for a year|holds no name or email|likely level you chose/.test(section));
  check("it names sign-in, the held spot and the invitation cookie", section.includes("Signing in sets the cookies that keep you signed in.") && section.includes("marks the spot it is holding for you") && section.includes("keeps your invitation open for up to 24 hours"));
  check("it names what sits in the browser's storage", section.includes("how you first found the site") && section.includes("Quiz answers you have not sent yet") && section.includes("e-transfer instructions") && section.includes("assessment booking was counted"));
  check("and how to clear them", section.includes("Clearing your browser&apos;s cookies and site data removes all of these."));
  check("the facts behind it still hold: 24 hours, 90 days, the sign-up page's path", read("src/lib/checkoutInvite.ts").includes("INVITE_RESUME_MAX_AGE_SECONDS = 24 * 60 * 60") && read("src/lib/leadSource.ts").includes("FIRST_TOUCH_TTL_DAYS = 90") && (read("src/lib/seatHolds.ts").match(/path: `\/enroll\/\$\{cohortId\}`/g) ?? []).length === 1 && read("src/lib/checkoutInvite.ts").includes("path: `/enroll/${cohortId}`"));
  check("the effective date is the day the text changed", page.includes('const EFFECTIVE_DATE = "December 21, 2026";'));
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll quiz-flag-retired checks passed.");
