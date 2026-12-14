// Run from project root: npx tsx src/scripts/test-small-finish.ts
//
// Pins backlog #80, the small finish on the first forms a family meets:
//  1. /login: an empty password field looks empty, and a link that ends a
//     sentence sits on the sentence's own line, still a 44px tap.
//  2. /auth/forgot-password: the card opens on "Email", with no gap in front
//     of it, and a failed send reads like the sign-in page's failure.
//  3. The header and the phone menu: "Sign in" shows the current page on
//     /login the way Programs and About do on theirs.
//
// Pages render where a render can show it; a rule that only a browser can
// draw is held by the class that makes it. Exits non-zero on any failure.

// First: the pages import server-only modules.
import "./stub-server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import ForgotPasswordPage from "../app/auth/forgot-password/page";
import LoginPage from "../app/login/page";
import { Navbar } from "../components/layout/Navbar";
import { SIDE_LINE_LINK } from "../components/ui/MainAction";
import { LOGIN_ERROR_COPY } from "../lib/authFlow";
import { HONEYPOT_FIELD } from "../lib/botCheck";

let failed = 0;
function check(name: string, test: () => boolean, detail: () => string = () => "") {
  let ok = false;
  let note = "";
  try {
    ok = test();
    if (!ok) note = detail();
  } catch (err) {
    note = err instanceof Error ? err.message : String(err);
  }
  if (ok) {
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${note ? ` — ${note}` : ""}`);
  }
}

const ROOT = process.cwd();
/** A source file, its line endings normalised. */
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
const count = (hay: string, needle: string) => hay.split(needle).length - 1;
const unescape = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
/** The words a piece of markup shows, one space apart. */
const words = (html: string) =>
  unescape(html.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

// A page reads its address and its router from Next; here they are given.
const ROUTER = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
function renderAt(pathname: string, el: ReactElement): string {
  return renderToStaticMarkup(
    createElement(
      AppRouterContext.Provider,
      { value: ROUTER as never },
      createElement(
        PathnameContext.Provider,
        { value: pathname },
        createElement(SearchParamsContext.Provider, { value: new URLSearchParams() }, el)
      )
    )
  );
}

type Tag = { open: string; classes: string[]; text: string; inner: string };
/** Every element of one kind in a piece of markup: its opening tag, its class tokens and its words. */
function tags(html: string, name: string): Tag[] {
  return [...html.matchAll(new RegExp(`(<${name}\\b[^>]*>)([\\s\\S]*?)</${name}>`, "g"))].map(([, open, inner]) => ({
    open,
    classes: unescape(/\bclass="([^"]*)"/.exec(open)?.[1] ?? "").split(/\s+/).filter(Boolean),
    text: words(inner),
    inner,
  }));
}
/** The opening tag of the element with this id. */
const byId = (html: string, id: string) => new RegExp(`<[a-z]+\\b[^>]*\\bid="${id}"[^>]*>`).exec(html)?.[0] ?? "";
const tokens = (classes: string) => classes.split(/\s+/).filter(Boolean);

// ─── 1. The sign-in page ─────────────────────────────────────────────────────
console.log("1. /login: nothing looks filled in, and a link reads as part of its sentence");
{
  const login = renderAt("/login", createElement(LoginPage));
  const links = tags(login, "a");
  const link = (text: string) => links.find((a) => a.text === text);
  check("the empty password field has no placeholder, so no dots", () => {
    const field = byId(login, "login-password");
    return field.includes('type="password"') && !field.includes("placeholder=") && !login.includes("•");
  }, () => byId(login, "login-password"));
  check("the email field keeps its example", () => byId(login, "login-email").includes('placeholder="you@example.com"'));
  for (const [text, sentence] of [
    ["Take the 2-minute quiz →", "New here? Take the 2-minute quiz →"],
    ["Send yourself a link →", "Took the quiz already? An account was created for your email. Never set a password? Send yourself a link →"],
  ]) {
    check(`"${text}" ends its sentence, and wears the sentence link: inline, never broken, 44px by padding`, () => {
      const a = link(text);
      return (
        a !== undefined &&
        tokens(SIDE_LINE_LINK).every((c) => a.classes.includes(c)) &&
        a.classes.includes("whitespace-nowrap") &&
        a.classes.includes("py-[13px]") &&
        !a.classes.some((c) => /^(?:block|flex|inline-flex|inline-block|grid)$|^min-h-/.test(c)) &&
        tags(login, "p").some((p) => p.text === sentence)
      );
    }, () => link(text)?.open ?? "no such link");
  }
  check('"Forgot password?" stands on its own beside the label, so it keeps its 44px box', () =>
    link("Forgot password?")?.classes.includes("min-h-[44px]") === true);
}

// ─── 2. The reset page ───────────────────────────────────────────────────────
console.log("2. /auth/forgot-password: the card opens on Email, and a failed send says what didn't happen");
{
  const forgot = renderAt("/auth/forgot-password", createElement(ForgotPasswordPage));
  const form = /<form\b[^>]*>([\s\S]*)<\/form>/.exec(forgot)?.[1] ?? "";
  check("the first thing in the form is the email field's block, so nothing pushes it down", () =>
    /^<div class="grid gap-1\.5"><label for="fp-email"/.test(form), () => form.slice(0, 160));
  check("the hidden bot field is still in the form, once, after everything seen", () =>
    count(form, `name="${HONEYPOT_FIELD}"`) === 1 && form.indexOf(`name="${HONEYPOT_FIELD}"`) > form.indexOf("Back to sign in"));
  const WAY_OUT = "Try again, or email info@tennisbootcamp.ca.";
  const failure = /setError\("([^"]+)"\)/.exec(read("src/app/auth/forgot-password/page.tsx"))?.[1] ?? "";
  check("a failed send names what didn't happen, then the one way out, as the sign-in page's line does", () =>
    failure === `Couldn't send your reset link. ${WAY_OUT}` && LOGIN_ERROR_COPY.generic === `Couldn't sign you in. ${WAY_OUT}`, () => failure);
}

// ─── 3. The header and the phone menu ────────────────────────────────────────
console.log('3. "Sign in" shows the current page as Programs and About do');
{
  const at = (pathname: string) => {
    const html = renderAt(pathname, createElement(Navbar));
    const menu = html.indexOf('id="mobile-menu"');
    return { header: tags(html.slice(0, menu), "a"), menu: tags(html.slice(menu), "a") };
  };
  const PAGES = [
    ["/programs", "Programs"],
    ["/about", "About"],
    ["/login", "Sign in"],
  ] as const;
  const LOOK = ["text-white", "underline", "decoration-[#B4E655]", "decoration-2", "underline-offset-[10px]"];
  const marked = (a: Tag | undefined) => a?.open.includes('aria-current="page"') === true;
  for (const [pathname, label] of PAGES) {
    const { header, menu } = at(pathname);
    check(`${pathname}: "${label}" is the current page in the header: marked, white, the lime line under it`, () => {
      const a = header.find((x) => x.text === label);
      return marked(a) && LOOK.every((c) => a!.classes.includes(c)) && !a!.classes.includes("text-white/70") && header.filter(marked).length === 1;
    }, () => header.find((x) => x.text === label)?.open ?? "no such link");
    check(`${pathname}: and in the phone menu: marked, white, the lime bar in front`, () => {
      const a = menu.find((x) => x.text === label);
      return marked(a) && a!.classes.includes("text-white") && !a!.classes.includes("text-white/80") && /^<span class="[^"]*bg-\[#B4E655\][^"]*" aria-hidden="true"><\/span>/.test(a!.inner) && menu.filter(marked).length === 1;
    }, () => menu.find((x) => x.text === label)?.open ?? "no such link");
  }
  check('anywhere else "Sign in" is a quiet link, in both', () => {
    const { header, menu } = at("/about");
    const a = header.find((x) => x.text === "Sign in");
    const b = menu.find((x) => x.text === "Sign in");
    return Boolean(a && b) && !a!.open.includes("aria-current") && !b!.open.includes("aria-current") && a!.classes.includes("text-white/70") && b!.classes.includes("text-white/80") && !a!.classes.includes("underline") && !b!.inner.includes("<span");
  });
}

// ─── Wiring ──────────────────────────────────────────────────────────────────
console.log("Wiring");
{
  const pkg = JSON.parse(read("package.json")) as { scripts: { test: string } };
  check("npm test runs this script, once", () => count(pkg.scripts.test, "npx tsx src/scripts/test-small-finish.ts") === 1);
}

console.log(failed === 0 ? "\nAll small-finish checks passed." : `\n${failed} check(s) failed.`);
process.exit(failed === 0 ? 0 : 1);
