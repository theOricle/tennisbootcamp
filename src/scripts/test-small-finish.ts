// Run from project root: npx tsx src/scripts/test-small-finish.ts
//
// Pins backlog #80, the small finish on the first forms a family meets:
//  1. /login: an empty password field looks empty, and a link that ends a
//     sentence sits on the sentence's own line, still a 44px tap.
//  2. /auth/forgot-password: the card opens on "Email", with no gap in front
//     of it, and a failed send reads like the sign-in page's failure.
//  3. The header and the phone menu: "Sign in" shows the current page on
//     /login the way Programs and About do on theirs.
//  4. /assessment/book, asking for a time: "When can you play?" to the person
//     filling it in, "they" for anyone else; two lines in plain words.
//  5. The quiz and the booking form: no field is called invalid before it is
//     touched. The forms check themselves, so a field is aria-required.
//  6. The quiz's step 1 fits its first screen: nothing empty above the fields.
//  9. One dropdown on the public pages, in the text field's own box.
//
// Pages render where a render can show it; a rule that only a browser can
// draw is held by the class that makes it. Exits non-zero on any failure.

// First: the pages import server-only modules.
import "./stub-server-only";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import ForgotPasswordPage from "../app/auth/forgot-password/page";
import LoginPage from "../app/login/page";
import { Navbar } from "../components/layout/Navbar";
import {
  EMPTY_HOUSEHOLD,
  WhoIsThisFor,
  emptyGuest,
  householdFieldIds,
  householdIssues,
  type Household,
  type HouseholdValue,
} from "../components/participants/WhoIsThisFor";
import { ProgramCatalogView } from "../components/sections/ProgramCatalog";
import { INPUT_CLASS } from "../components/ui/Input";
import { SIDE_LINE_LINK } from "../components/ui/MainAction";
import { SELECT_CLASS } from "../components/ui/Select";
import { listedPrograms, programGroups } from "../content/programs";
import { LOGIN_ERROR_COPY } from "../lib/authFlow";
import { HONEYPOT_FIELD } from "../lib/botCheck";
import { issuesById } from "../lib/formValidation";
import { EMPTY_QUERY } from "../lib/programFilters";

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

// ─── 4. Asking for an assessment time ────────────────────────────────────────
// The page's first paint is "Loading open times", so its form is read here as
// written; which heading shows for whom is checked in a browser.
console.log("4. /assessment/book: the heading asks the player, and the lines are a coach's");
{
  const booking = read("src/app/assessment/book/page.tsx");
  check('"When can you play?" for the person filling it in, "they" for anyone else', () =>
    booking.includes('2 · {forSelf ? "When can you play?" : "When can they play?"}') && count(booking, "When can they play?") === 1);
  check("who that is: the chosen player, by relationship; nobody chosen yet is the holder", () =>
    /const forSelf = household\.signedIn\s*\? who\.selectedIds\.length === 0 \|\| chosen\?\.relationship === "self"\s*: selfBooking;/.test(booking) &&
    booking.includes('const selfBooking = !household.signedIn && slotGuest?.relationship === "self";'));
  check("signed out, the line says what comes next and whose account it goes under", () =>
    booking.includes('"One assessment, one player. Your contact details come next, and the booking goes under your account."') && !booking.includes("they stay the account"));
  check("signed in, booking for two reads plainly", () =>
    booking.includes('"One assessment, one player. Booking for two players? Book the first, then come back for the next."') && !booking.includes("your people"));
}

// ─── 5. No field is invalid before it is touched ─────────────────────────────
console.log("5. The quiz and the booking form: a field is required, and invalid only once a problem shows");
const HOLDER = { id: "p-self", name: "Sam Example", relationship: "self", isMinor: false, level: null, ageBand: "adult", selfLevel: null } as const;
const household = (signedIn: boolean): Household => ({
  loading: false,
  signedIn,
  accountEmail: signedIn ? "sam@example.com" : "",
  participants: signedIn ? [HOLDER] : [],
  reload: () => undefined,
});
const chooser = (signedIn: boolean, value: HouseholdValue, quiz: boolean, errors?: Record<string, string>) =>
  renderAt(quiz ? "/intake" : "/assessment/book", createElement(WhoIsThisFor, {
    household: household(signedIn),
    value,
    onChange: () => undefined,
    multiple: quiz,
    collectProfile: quiz,
    addInline: quiz,
    errors,
  }));
const guest = { ...emptyGuest("self"), key: "solo" };
const signedOut: HouseholdValue = { ...EMPTY_HOUSEHOLD, guests: [guest] };
const NAME = householdFieldIds.guestName("solo");
const LEVEL = householdFieldIds.guestLevel("solo");
/** The fields a form draws, as their opening tags. */
const fields = (html: string) => html.match(/<(?:input|select|textarea)\b[^>]*>/g) ?? [];
const native = (tag: string) => / required=""/.test(tag);
{
  const quiz = chooser(false, signedOut, true);
  check("the quiz, untouched: name and level are required, nothing is invalid", () => {
    const required = fields(quiz).filter((f) => f.includes('aria-required="true"'));
    return required.length === 2 && required.some((f) => f.includes(`id="${NAME}"`)) && required.some((f) => f.includes(`id="${LEVEL}"`)) && !quiz.includes("aria-invalid") && !fields(quiz).some(native);
  }, () => fields(quiz).join("\n"));
  check("the quiz, after Next with nothing filled in: those two, and only those, are invalid, each with its reason", () => {
    const pressed = chooser(false, signedOut, true, issuesById(householdIssues(signedOut, false, [], { requireProfile: true })));
    const invalid = fields(pressed).filter((f) => f.includes('aria-invalid="true"'));
    return invalid.length === 2 && invalid.every((f) => f.includes(NAME) || f.includes(LEVEL)) && pressed.includes(`id="${NAME}-error"`) && pressed.includes(`id="${LEVEL}-error"`);
  });
  check("the booking form, untouched: the name is required, the level optional, nothing is invalid", () => {
    const form = chooser(false, signedOut, false);
    const required = fields(form).filter((f) => f.includes('aria-required="true"'));
    return required.length === 1 && required[0].includes(`id="${NAME}"`) && form.includes("(optional)") && !form.includes("aria-invalid") && !fields(form).some(native);
  });
  check("signed in, the quiz's level question for a chosen player is required too, and not invalid", () => {
    const mine = chooser(true, { selectedIds: [HOLDER.id], guests: [], profiles: {} }, true);
    const level = fields(mine).find((f) => f.includes(`id="${householdFieldIds.participantLevel(HOLDER.id)}"`)) ?? "";
    return level.includes('aria-required="true"') && !level.includes("aria-invalid") && !native(level);
  });
  const pages = ["src/app/intake/page.tsx", "src/app/assessment/book/page.tsx"].map(read);
  /** Every field a source file writes, from its tag's name to the tag's end. */
  const written = (source: string) =>
    source.split(/<(?=(?:input|select|Select|textarea)\b)/).slice(1).map((s) => s.split(/\/>|<\/Select>/)[0]);
  check("no field in either page or in the chooser carries the browser's own required", () => {
    const all = [...pages, read("src/components/participants/WhoIsThisFor.tsx")].flatMap(written);
    return all.length >= 12 && all.every((field) => !/^\s*required(?:=|\s*$)/m.test(field));
  });
  check("the quiz's contact step and the booking form's own fields say they are required", () =>
    count(pages[0], 'aria-required="true"') === 3 && /id=\{IDS\.name\}[\s\S]{0,400}?aria-required="true"/.test(pages[1]) && /id=\{IDS\.email\}[\s\S]{0,400}?aria-required="true"/.test(pages[1]));
  check("the forms still check themselves", () => pages.every((page) => page.includes("noValidate")));
}

// ─── 6. The quiz's first screen ──────────────────────────────────────────────
// What fits is measured in a browser (390×844, 375×667, 1440×900); these are
// the three gaps that push step 1 down, and the room above the card.
console.log("6. The quiz's step 1 starts close under the header, with no empty gaps");
{
  const quiz = read("src/app/intake/page.tsx");
  const html = chooser(false, signedOut, true);
  check("the room above the card is small: 8px on phones, 24px from md, and 16px under the top line", () =>
    quiz.includes('<div className="mx-auto max-w-2xl px-6 pt-2 md:pb-14 md:pt-6">') && quiz.includes('<div className="mb-4 flex items-center justify-between">'));
  check("a player's card opens on its heading: the hidden legend leaves no gap", () =>
    /^<div class="space-y-3"><fieldset class="grid gap-3 [^"]*"><legend class="sr-only">Player<\/legend>/.test(html), () => html.slice(0, 200));
  check("the line that names a likely level takes no room until it has words, and is never hidden from a screen reader", () =>
    /<div aria-live="polite" class="min-w-0 empty:absolute"><\/div>/.test(html));
}

// ─── 9. One dropdown ─────────────────────────────────────────────────────────
console.log("9. One dropdown on the public pages: the text field's box, with a drawn arrow");
{
  const catalog = renderAt("/programs", createElement(ProgramCatalogView, {
    programs: listedPrograms.map((p) => ({ slug: p.slug, title: p.title })),
    cards: programGroups.map((group) => ({ group, block: null })),
    header: createElement("h1", null, "Our Programs"),
    query: EMPTY_QUERY,
    onChange: () => undefined,
  }));
  const selects = (html: string) => tags(html, "select");
  const drawn = [...selects(chooser(false, signedOut, true)), ...selects(chooser(false, signedOut, false)), ...selects(catalog)];
  check("it is a text field's box: every class of the field, then the arrow's room", () =>
    SELECT_CLASS.startsWith(INPUT_CLASS) && ["min-h-[44px]", "appearance-none", "truncate", "pr-10"].every((c) => tokens(SELECT_CLASS).includes(c)));
  check("the quiz, the booking form and /programs all draw it, eight dropdowns in all", () =>
    drawn.length === 8 && drawn.every((s) => tokens(SELECT_CLASS).every((c) => s.classes.includes(c))), () => drawn.map((s) => s.open).join("\n"));
  check("each has its drawn arrow, which a tap goes through and a screen reader skips", () => {
    const html = chooser(false, signedOut, true) + chooser(false, signedOut, false) + catalog;
    return (html.match(/<\/select><svg aria-hidden="true" [^>]*class="pointer-events-none absolute [^"]*"/g) ?? []).length === 8;
  });
  const outside = ["src/app", "src/components"]
    .flatMap((dir) => readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" }).map((f) => `${dir}/${f.replace(/\\/g, "/")}`))
    .filter((f) => f.endsWith(".tsx") && /<select\b/.test(read(f)) && !f.startsWith("src/app/admin/"))
    .sort();
  check("no public page draws one of its own (the account's player editor and the coach's pages keep theirs)", () =>
    outside.join() === "src/app/profile/PlayerEditor.tsx,src/components/ui/Select.tsx", () => outside.join(", "));
}

// ─── Wiring ──────────────────────────────────────────────────────────────────
console.log("Wiring");
{
  const pkg = JSON.parse(read("package.json")) as { scripts: { test: string } };
  check("npm test runs this script, once", () => count(pkg.scripts.test, "npx tsx src/scripts/test-small-finish.ts") === 1);
}

console.log(failed === 0 ? "\nAll small-finish checks passed." : `\n${failed} check(s) failed.`);
process.exit(failed === 0 ? 0 : 1);
