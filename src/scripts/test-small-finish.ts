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
//     filling it in, "they" for anyone else, and the line under it to match;
//     two lines in plain words, and true.
//  5. The quiz and the booking form: no field is called invalid before it is
//     touched. The forms check themselves, so a field is aria-required.
//  6. The quiz's step 1 fits its first screen: nothing empty above the fields.
//  7. No second email box under a form: the footer's newsletter line does not
//     show under the quiz or the booking form.
//  8. A control reached by tabbing backwards stops below the sticky header,
//     and every in-page link still lands 96px from the top.
//  9. One dropdown on the public pages, in the text field's own box, its list
//     navy, its choice passed on.
// 10. Selected text is lime with navy letters.
// 11. A heading's lines are balanced, and "2-minute" never breaks in a button.
//
// Pages render where a render can show it; a rule that only a browser can
// draw is held by the class that makes it. Exits non-zero on any failure.

// First: the pages import server-only modules.
import "./stub-server-only";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Children, createElement, isValidElement, type ChangeEvent, type ComponentProps, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import ForgotPasswordPage from "../app/auth/forgot-password/page";
import LoginPage from "../app/login/page";
import { FooterNewsletter } from "../components/layout/FooterNewsletter";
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
import { AlreadyTakenPanel } from "../components/quiz/AlreadyTakenPanel";
import { ProgramCatalogView } from "../components/sections/ProgramCatalog";
import { INPUT_CLASS } from "../components/ui/Input";
import { SIDE_LINE_LINK } from "../components/ui/MainAction";
import { SELECT_CLASS, Select } from "../components/ui/Select";
import { TrackedButton } from "../components/ui/TrackedButton";
import { listedPrograms, programGroups } from "../content/programs";
import { NEWSLETTER_ANCHOR } from "../content/site";
import { LOGIN_ERROR_COPY } from "../lib/authFlow";
import { HONEYPOT_FIELD } from "../lib/botCheck";
import { issuesById } from "../lib/formValidation";
import { groupCards, openBlockCards } from "../lib/groupBlocks";
import { QUIZ_CTA_LABEL, isEmailFormPath, isPrivateAreaPath } from "../lib/mainAction";
import { EMPTY_QUERY } from "../lib/programFilters";
import type { Cohort } from "../types/cohort";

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
/** Every page and component of the site, as repo paths. */
const SITE_FILES = ["src/app", "src/components"]
  .flatMap((dir) => readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" }).map((f) => `${dir}/${f.replace(/\\/g, "/")}`))
  .filter((f) => f.endsWith(".tsx"))
  .sort();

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
  check('the line under it matches: "usually works for you", "for them" when it is anyone else', () =>
    booking.includes('Tap every time of week that usually works for {forSelf ? "you" : "them"}.') && count(booking, "usually works for") === 1);
  check("who that is: the chosen player, by relationship; nobody chosen yet is the holder", () =>
    /const forSelf = household\.signedIn\s*\? who\.selectedIds\.length === 0 \|\| chosen\?\.relationship === "self"\s*: selfBooking;/.test(booking) &&
    booking.includes('const selfBooking = !household.signedIn && slotGuest?.relationship === "self";'));
  // Signed out, a booking keeps the typed email and never joins an account
  // that email already has (attachGuestBooking), so the line names no account.
  check("signed out, the line says what comes last, and that the booking goes under the email address", () =>
    booking.includes('"One assessment, one player. Your contact details come last, and the booking goes under your email address."') && !/under your account|they stay the account/.test(booking));
  check("and they do come last: who it is for, the time, then the contact details, in both forms", () => {
    const forms = booking.split("<form noValidate").slice(1);
    return forms.length === 2 && booking.includes("3 · Your details") && forms.every((form) => {
      const [who, time, contact] = ["{whoSection}", "2 · ", "{contactSection}"].map((part) => form.indexOf(part));
      return who !== -1 && who < time && time < contact;
    });
  });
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

// ─── 7. One email box on a form page ─────────────────────────────────────────
console.log("7. The footer's newsletter line does not show under the quiz or the booking form");
{
  const line = (pathname: string | null) =>
    renderToStaticMarkup(
      createElement(PathnameContext.Provider, { value: pathname }, createElement(FooterNewsletter, { id: NEWSLETTER_ANCHOR, className: "line" }))
    );
  const FORMS = ["/intake", "/intake/", "/intake?add=1", "/assessment/book", "/assessment/book/", "/assessment/book?slot=abc"];
  const OTHERS = ["/", "/programs", "/programs/bootcamps", "/assessment", "/assessment/booked", "/assessment/bookings", "/intake-guide", "/about", "/login", "/auth/forgot-password"];
  check("the two forms: no line, no email box, no empty band", () => FORMS.every((p) => isEmailFormPath(p) && line(p) === ""), () => FORMS.filter((p) => line(p) !== "").join());
  check("every other public page keeps it, the page after a booking and a look-alike included", () =>
    OTHERS.every((p) => !isEmailFormPath(p) && count(line(p), 'type="email"') === 1), () => OTHERS.filter((p) => !line(p).includes('type="email"')).join());
  check("an unknown path keeps it: the rule hides the line only where it knows the form", () => !isEmailFormPath(null) && !isEmailFormPath("") && line(null).includes('type="email"'));
  check("the two are public all the same: no private area", () => FORMS.every((p) => !isPrivateAreaPath(p)));
  // The quiz-taker's screen is at /intake too, and a full group's card on it
  // reads "Notify me": with no line there, it opens the one on /programs.
  const cohort = (id: string, level: number): Cohort => ({
    id, programId: "bootcamps", locationId: "", label: id, startDate: "2027-01-10", endDate: "", weeks: 6,
    sessions: [{ day: "Sun", start: "16:00", end: "17:00" }], capacityMin: 3, capacityMax: 8, priceCents: 21000, currency: "CAD",
    status: "open", levelMin: level, levelMax: level + 0.5, visibility: "public", dbStatus: "inviting",
  });
  const taken = renderAt("/intake", createElement(AlreadyTakenPanel, {
    playerCount: 1,
    cards: openBlockCards(groupCards(programGroups, [cohort("full", 1), cohort("open", 3)], { full: 0, open: 5 })),
    onAdd: () => undefined,
    onRetake: () => undefined,
  }));
  check("on the quiz-taker's screen a full group's Notify me opens the line on /programs", () => {
    const notify = tags(taken, "a").filter((a) => a.text.startsWith("Notify me"));
    return notify.length === 1 && notify[0].open.includes(`href="/programs#${NEWSLETTER_ANCHOR}"`) && line("/programs").startsWith(`<div id="${NEWSLETTER_ANCHOR}"`);
  }, () => tags(taken, "a").map((a) => a.open).join("\n"));
}

// ─── 8. The page root ────────────────────────────────────────────────────────
const layout = read("src/app/layout.tsx");
const htmlClass = tokens(/<html lang="en" className=\{`([^`]*)`\}>/.exec(layout)?.[1] ?? "");
const bodyClass = tokens(/<body className="([^"]*)">/.exec(layout)?.[1] ?? "");

// Where each one lands, and what focus does, is measured in a browser; here
// is the sum: 80px kept clear, the header 73px at its tallest, and 80 + 16 =
// the 96px every anchor asks for.
console.log("8. The sticky header never covers what the keyboard reaches, and in-page links land where they did");
{
  check("the page root keeps 80px clear at the top, as a Tailwind utility on <html>", () => htmlClass.includes("scroll-pt-20"), () => htmlClass.join(" "));
  check("an anchor's scroll-mt-24 counts as the 16px left over, so it still lands at 96px", () => htmlClass.includes("[&_.scroll-mt-24]:scroll-mt-4"));
  check("every anchor on the site asks for that one margin, so the sum holds for all of them", () => {
    const margins = SITE_FILES.filter((f) => f !== "src/app/layout.tsx").flatMap((f) => read(f).match(/(?<![\w-])scroll-m[ty]?-[\w[\].-]+/g) ?? []);
    return margins.length > 0 && margins.every((m) => m === "scroll-mt-24");
  });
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
    return (html.match(/<\/select><svg aria-hidden="true" [^>]*class="pointer-events-none absolute [^"]*"><path [^>]*d="M/g) ?? []).length === 8;
  });
  // The open list is the browser's to paint, from the rows' own colour: left
  // without one, some paint white rows under the white words.
  check("the list's rows are navy in every one of them, an option group's name included", () =>
    drawn.every((s) => s.classes.includes("[&_option]:bg-[#061427]") && s.classes.includes("[&_optgroup]:bg-[#061427]")), () => drawn.map((s) => s.open).join("\n"));
  // A choice is made here on the <select> the component returns, with the
  // event a browser hands it.
  check("it shows the choice it is given, and passes a new one on to the form that drew it", () => {
    const picked: string[] = [];
    const props: ComponentProps<typeof Select> = {
      id: "level",
      value: "novice",
      onChange: (e) => picked.push(e.target.value),
      children: ["beginner", "novice", "advanced"].map((v) => createElement("option", { key: v, value: v }, v)),
    };
    const shown = renderToStaticMarkup(createElement(Select, props));
    const box = Children.toArray(Select(props).props.children).find((el) => isValidElement<ComponentProps<"select">>(el) && el.type === "select") as ReactElement<ComponentProps<"select">>;
    box.props.onChange?.({ target: { value: "advanced" } } as ChangeEvent<HTMLSelectElement, HTMLSelectElement>);
    return /<select id="level"/.test(shown) && count(shown, "<option ") === 3 && count(shown, 'selected=""') === 1 && shown.includes('<option value="novice" selected="">') && picked.join() === "advanced";
  });
  // The coach's pages keep the browser's own arrow, and of the components only
  // the coach's Location field does (backlog #125): any other component that
  // draws one, a later public one included, is caught here.
  const outside = SITE_FILES.filter((f) => /<select\b/.test(read(f)) && !f.startsWith("src/app/admin/") && f !== "src/components/admin/LocationField.tsx");
  check("no public page draws one of its own (the account's player editor, the coach's pages and the coach's Location field keep theirs)", () =>
    outside.join() === "src/app/profile/PlayerEditor.tsx,src/components/ui/Select.tsx", () => outside.join(", "));
  // …and the coach's components are drawn on the coach's pages alone, so the
  // field's own dropdown never reaches a public page through one of them.
  const coachOnly = SITE_FILES.filter((f) => /from "@\/components\/admin\//.test(read(f)) && !f.startsWith("src/app/admin/") && !f.startsWith("src/components/admin/"));
  check("…and only the coach's pages draw the coach's components, that field among them", () => coachOnly.length === 0, () => coachOnly.join(", "));
}

// ─── 10, 11. The page root again ─────────────────────────────────────────────
console.log("10. Selected text is lime with navy letters");
check("a Tailwind selection utility on the body", () => bodyClass.includes("selection:bg-[#B4E655]") && bodyClass.includes("selection:text-[#061427]"), () => bodyClass.join(" "));

console.log('11. Headings wrap balanced, and "2-minute" never breaks in a button');
{
  // Written out in full: Tailwind reads this file for class names too, and a
  // class built from parts here would reach the site's stylesheet broken.
  const BALANCED = ["[&_h1]:text-balance", "[&_h2]:text-balance", "[&_h3]:text-balance"];
  check("every h1, h2 and h3 is balanced, from the body", () => BALANCED.every((c) => bodyClass.includes(c)), () => bodyClass.join(" "));
  const headings = SITE_FILES.flatMap((f) => [...read(f).matchAll(/<(h[1-3]|Heading)\b(?:[^>"{]|"[^"]*"|\{[^}]*\})*>([\s\S]*?)<\/\1>/g)].map(([tag, , inner]) => ({ f, tag: tag.slice(0, tag.length - inner.length), inner })));
  check("no heading asks to stay on one line: balancing would turn its wrapping back on", () => headings.length > 20 && headings.every((h) => !/truncate|whitespace-nowrap|text-nowrap/.test(h.tag)), () => headings.filter((h) => /truncate|nowrap/.test(h.tag)).map((h) => h.f).join());
  check('no heading says "2-minute", so none can break it', () => headings.every((h) => !h.inner.includes("2-minute") && !h.inner.includes("QUIZ_CTA_LABEL")), () => headings.filter((h) => h.inner.includes("2-minute")).map((h) => h.f).join());
  check('a heading that names a length ("Book your 20-minute assessment") keeps it whole: balancing would split it at the hyphen', () => {
    const timed = headings.filter((h) => /\d-minute/.test(h.inner));
    return timed.length > 0 && timed.every((h) => count(h.inner, "-minute") === count(h.inner, '<span className="whitespace-nowrap">20-minute</span>'));
  }, () => headings.filter((h) => /\d-minute/.test(h.inner)).map((h) => `${h.f}: ${h.inner}`).join("\n"));
  const button = (track: "quiz" | "assessment", className?: string) =>
    tags(renderAt("/", createElement(TrackedButton, { track, source: "test", href: "/intake", className }, track === "quiz" ? QUIZ_CTA_LABEL : "Book Your Assessment")), "a")[0];
  check("a quiz button keeps its words on one line, and the classes it was given", () => {
    const a = button("quiz", "mt-4");
    return a.text === "Take the 2-minute quiz" && a.classes.includes("whitespace-nowrap") && a.classes.includes("mt-4") && a.classes.includes("min-h-[44px]");
  });
  check("no other button changes", () => !button("assessment").classes.includes("whitespace-nowrap"));
  check('every button that says "2-minute" is one of those, or the side line\'s link, which never breaks either', () => {
    const said = SITE_FILES.flatMap((f) => [...read(f).matchAll(/<(TrackedButton|Button|button)\b(?:[^>"{]|"[^"]*"|\{(?:[^{}]|\{[^}]*\})*\})*>([\s\S]*?)<\/\1>/g)].filter(([, , inner]) => inner.includes("2-minute")).map((m) => ({ f, name: m[1], tag: m[0] })));
    return said.length > 0 && said.every((b) => b.name === "TrackedButton" && b.tag.includes('track="quiz"')) && SIDE_LINE_LINK.includes("whitespace-nowrap");
  }, () => SITE_FILES.filter((f) => read(f).includes("2-minute quiz")).join());
}

// ─── Wiring ──────────────────────────────────────────────────────────────────
console.log("Wiring");
{
  const pkg = JSON.parse(read("package.json")) as { scripts: { test: string } };
  check("npm test runs this script, once", () => count(pkg.scripts.test, "npx tsx src/scripts/test-small-finish.ts") === 1);
}

console.log(failed === 0 ? "\nAll small-finish checks passed." : `\n${failed} check(s) failed.`);
process.exit(failed === 0 ? 0 : 1);
