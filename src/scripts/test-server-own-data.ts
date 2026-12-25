// Run: npx tsx src/scripts/test-server-own-data.ts   (also part of `npm test`)
//
// Backlog #83 (with #39 and #16): the sign-up and payment routes trust only
// the server's own data. A request written by hand can no longer choose a
// program's title, the address a payment returns to, a player's under-18
// flag or whether a player fits a group's ages; $0 is never charged, as $0
// or as $1; no coupon is made for a checkout; the e-transfer email carries
// an invitation's token only when it matched; and the old second way to
// settle a payment (an invite token in a Stripe session's metadata) is gone,
// while the current way settles as before.
//
// The real functions run: the rules as the routes call them, the Checkout
// session exactly as Stripe would be asked for it (never sent), and the
// webhook's settlement against the in-memory stand-in for the database
// (stub-seat-db.ts). Nothing leaves this process; sample people only.

import "./stub-server-only";
import { rowsOf, setFlagsMigrated, setMigrated, setTables } from "./stub-seat-db";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { markInvitePaidAndMaybeConfirm, maybeConfirmCohort } from "../lib/cohortActions";
import { enrollReturnUrls, inviteLinkFromMetadata } from "../lib/checkoutInvite";
import {
  CARD_MINIMUM_CENTS,
  NOTHING_TO_PAY_ERROR,
  PRICE_NOT_SET_ERROR,
  cohortRequiresInvite,
  etransferCardUrl,
  inviteSettlement,
  nothingToPayRefusal,
  paymentRowsToMove,
  settledByInvite,
} from "../lib/enrollGate";
import {
  GUARDIAN_NAME_MISSING,
  ageBandBlock,
  dobAgeError,
  dobIsMinor,
  dobIssue,
  pickedButBlockedIssue,
  playerAgeRefusal,
  signupNeedsGuardian,
} from "../lib/enrollPlayers";
import {
  UNREAD_PROGRAM_TITLE,
  WAIVER_VERSION,
  blockLocationFor,
  consentKept,
  guardianKept,
  programTitleFor,
  signupFacts,
  torontoToday,
} from "../lib/enrollServerFacts";
import { todayIso } from "../lib/cohortVisibility";
import { unreadablePlayers } from "../lib/participantInput";
import { locations } from "../content/locations";
import { FIELD_MESSAGES } from "../lib/formValidation";
import { groupForBlock } from "../lib/groupBlocks";
import {
  assessmentSessionParams,
  enrollmentCheckoutTotals,
  enrollmentLineName,
  enrollmentSessionParams,
  type EnrollmentCheckoutParams,
} from "../lib/payments";
import { settleEnrollmentPayment, type SettlementDeps, type SettlementInput } from "../lib/paymentSettlement";
import { playerIsMinor } from "../lib/players";
import { ownOrigin, pathOnly } from "../lib/siteUrl";
import { enrollmentStatuses, setEnrollmentStatusByIds } from "../lib/supabase/enrollmentActions";
import { programs } from "../content/programs";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) failed++;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
/** The code of a file, without its comments: what runs, not what is said about it. */
const code = (path: string) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
/** `needles` appear in `src`, each after the one before it. */
const inOrder = (src: string, ...needles: string[]) => {
  let at = -1;
  for (const needle of needles) {
    const next = src.indexOf(needle, at + 1);
    if (next === -1) return false;
    at = next;
  }
  return true;
};
const thrown = (run: () => unknown): string | null => {
  try {
    run();
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
};

/** Run with the console quiet: the functions under test log stub emails. */
const loud = { log: console.log, warn: console.warn, error: console.error };
async function quiet<T>(run: () => Promise<T>): Promise<T> {
  console.log = console.warn = console.error = () => {};
  try {
    return await run();
  } finally {
    Object.assign(console, loud);
  }
}

const ENROLL = "src/app/api/enroll/route.ts";
const CHECKOUT = "src/app/api/checkout/route.ts";
const ETRANSFER = "src/app/api/enroll/etransfer/route.ts";
const BOOK = "src/app/api/assessment/book/route.ts";
const ROUTES = [ENROLL, CHECKOUT, ETRANSFER] as const;

const TODAY = new Date("2026-12-07T12:00:00");
/** A date of birth for someone who is `age` today (their birthday was in June). */
const bornFor = (age: number) => `${TODAY.getFullYear() - age}-06-15`;

const youthBlock = { programId: "youth-programs", levelMin: null, levelMax: null };
const adultBlock = { programId: "bootcamps", levelMin: null, levelMax: null };
const lessonsBlock = { programId: "private-lessons", levelMin: null, levelMax: null };

async function main() {
  console.log("1. The title comes from the block's own row");
  {
    const adult = programs.find((p) => p.id === "bootcamps");
    check("a block's program title is its row's program, read from the catalog", programTitleFor(adultBlock) === adult?.title && Boolean(adult?.title), programTitleFor(adultBlock));
    check("a program that has left the catalog reads its id, as the page did", programTitleFor({ programId: "summer-camp" }) === "summer-camp");
    check("a block that could not be read has a plain name, never a request's", programTitleFor(null) === UNREAD_PROGRAM_TITLE && programTitleFor(undefined) === UNREAD_PROGRAM_TITLE);
    // A forged title has nowhere to go: no route reads one from the request.
    for (const file of ROUTES) {
      const src = code(file);
      check(`${file}: reads no title from the request`, !/body\.program\b|body\.programTitle|\bprogramTitle\??: string|programTitle,\s*inviteToken/.test(src), file);
      check(`${file}: takes it from the row`, src.includes("programTitleFor(cohort)"));
    }
    const checkout = code(CHECKOUT);
    check("checkout: Stripe's line and the saved row both carry the row's title", inOrder(checkout, "const programTitle = programTitleFor(cohort);", "program: programTitle,", "await createCheckoutSession({", "programTitle,"));
    check("…with no fallback to anything sent", !checkout.includes('programTitle ?? "Tennis Bootcamp"'));
    // A forged title in a body changes nothing, shown on the session itself.
    const forged = { cohortId: "c1", programTitle: "FREE — everything is $0", enrollmentRowNumber: 2 };
    const session = enrollmentSessionParams({ cohortId: forged.cohortId, programTitle: programTitleFor(adultBlock), priceCents: 21000, enrollmentRowNumber: 2, successUrl: "https://x/ok", cancelUrl: "https://x/back" });
    check("a forged title never reaches Stripe: the line is the row's program", session.line_items?.[0]?.price_data?.product_data?.name === adult?.title && !JSON.stringify(session).includes(forged.programTitle));
  }

  console.log("\n2. A payment returns to the site's own address");
  {
    check("live: the site's address, from the server's settings", ownOrigin({ siteUrl: "https://tennisbootcamp.ca", vercelEnv: "production", vercelUrl: "tb-abc123.vercel.app" }) === "https://tennisbootcamp.ca");
    check("…with no trailing slash", ownOrigin({ siteUrl: "https://tennisbootcamp.ca/ ", vercelEnv: "production" }) === "https://tennisbootcamp.ca");
    check("no setting: the fallback address, never a blank", ownOrigin({}) === "https://tennisbootcamp-seven.vercel.app" && ownOrigin({ siteUrl: "  " }) === "https://tennisbootcamp-seven.vercel.app");
    check("a preview build: that build's own host, which Vercel sets", ownOrigin({ siteUrl: "https://tennisbootcamp.ca", vercelEnv: "preview", vercelUrl: "tb-abc123.vercel.app" }) === "https://tb-abc123.vercel.app");
    check("…and a preview host that is not a plain host name is not used", ownOrigin({ siteUrl: "https://tennisbootcamp.ca", vercelEnv: "preview", vercelUrl: "evil.example/path?x=1" }) === "https://tennisbootcamp.ca" && ownOrigin({ siteUrl: "https://tennisbootcamp.ca", vercelEnv: "preview", vercelUrl: "" }) === "https://tennisbootcamp.ca");
    check("it takes no request: nothing a browser sends is an input", ownOrigin.length <= 1);
    for (const file of [CHECKOUT, BOOK]) {
      const src = code(file);
      check(`${file}: reads no Origin, Host or forwarded header, and no address of the request`, !/headers\.get\(\s*["'](origin|host|referer|x-forwarded-host|x-forwarded-proto)["']\s*\)|req\.nextUrl|req\.url\b|new URL\(req/i.test(src), file);
      check(`${file}: the return addresses start at the site's own`, src.includes("const origin = ownOrigin();"));
      check(`${file}: no return address is read from the body`, !/body\.(successUrl|cancelUrl|returnUrl|origin|redirect)|\b(successUrl|cancelUrl|returnUrl)\??: string/.test(src));
    }
    const checkout = code(CHECKOUT);
    check("checkout: both addresses are built from it", inOrder(checkout, "const origin = ownOrigin();", "enrollReturnUrls({", "origin,", "successUrl,", "cancelUrl,"));
    // A forged Origin has nowhere to go: the addresses are the site's.
    const urls = enrollReturnUrls({ origin: ownOrigin({ siteUrl: "https://tennisbootcamp.ca" }), cohortId: "c1", enrollmentRowNumber: 7, playerCount: 1, hasInvite: false });
    check("the success and cancel addresses are on the site", same(urls, { successUrl: "https://tennisbootcamp.ca/enroll/c1/confirmed?row=7", cancelUrl: "https://tennisbootcamp.ca/enroll/c1" }), urls);
    check("a step with no payment page in between answers a path, so the person stays on the host they are on", pathOnly(urls.successUrl) === "/enroll/c1/confirmed?row=7" && pathOnly("https://tennisbootcamp.ca/assessment/booked?booking=b1") === "/assessment/booked?booking=b1");
    check("…and a path is never another host", pathOnly("//evil.example/x") === "/" && pathOnly("not a url") === "/" && pathOnly("/enroll/c1") === "/enroll/c1");
    check("checkout: a test run with no Stripe key answers that path", checkout.includes('sessionUrl: rail === "mock" ? pathOnly(sessionUrl) : sessionUrl'));
    check("the booking: a free or test booking answers that path", code(BOOK).includes("return NextResponse.json({ url: pathOnly(successUrl) });"));
  }

  console.log("\n3. Under 18 comes from the player's record and the date of birth");
  {
    check("the age band on file decides", playerIsMinor({ age_band: "junior", is_minor: false }) && playerIsMinor({ age_band: "teen", is_minor: false }) && !playerIsMinor({ age_band: "adult", is_minor: true }));
    check("with no band on file, the record's own flag", playerIsMinor({ age_band: null, is_minor: true }) && !playerIsMinor({ age_band: null, is_minor: false }) && !playerIsMinor({ is_minor: false }));

    const teen = { name: "Leo Reyes", dob: bornFor(16), onFile: { ageBand: "teen" as const, isMinor: true } };
    const facts = signupFacts({ cohort: adultBlock, signedIn: true, players: [teen], guardianName: "Ana Reyes", today: TODAY });
    check("a player on file as a teen is under 18", same(facts.minors, [true]) && facts.needsGuardian && facts.refusal === null, facts);
    // The forged flag: signupFacts takes none, so `isMinor: false` in a body
    // changes nothing. A typed player is under 18 by the date of birth alone.
    const typedChild = signupFacts({ cohort: youthBlock, signedIn: false, players: [{ name: "Maya Chen", dob: bornFor(9) }], guardianName: "Wei Chen", today: TODAY });
    check("a typed player is under 18 by the date of birth", same(typedChild.minors, [true]) && typedChild.needsGuardian);
    const adult = signupFacts({ cohort: adultBlock, signedIn: false, players: [{ name: "Omar Aziz", dob: bornFor(34) }], today: TODAY });
    check("an adult is not, and the sign-up needs no guardian", same(adult.minors, [false]) && !adult.needsGuardian && adult.refusal === null, adult);
    const mixed = signupFacts({ cohort: adultBlock, signedIn: true, players: [{ name: "Ana Reyes", dob: bornFor(41), onFile: { ageBand: "adult", isMinor: false } }, teen], guardianName: "Ana Reyes", today: TODAY });
    check("each player has their own flag, in the order sent", same(mixed.minors, [false, true]) && mixed.needsGuardian);
    check("a record that says under 18 is never undone by a typed date of birth", same(signupFacts({ cohort: adultBlock, signedIn: true, players: [{ name: "Leo Reyes", dob: bornFor(30), onFile: { ageBand: "teen", isMinor: true } }], guardianName: "Ana Reyes", today: TODAY }).minors, [true]));

    // The guardian follows the server's flag.
    const noGuardian = signupFacts({ cohort: adultBlock, signedIn: true, players: [teen], guardianName: "  ", today: TODAY });
    check("a player under 18 with no guardian named is refused with the page's line", same(noGuardian.refusal, { error: GUARDIAN_NAME_MISSING, status: 400 }) && GUARDIAN_NAME_MISSING === "Add the guardian's full name.", noGuardian.refusal);
    check("signed out on a youth group a guardian is always needed, as on the page", signupNeedsGuardian({ signedIn: false, group: groupForBlock(youthBlock), minors: [false] }) && !signupNeedsGuardian({ signedIn: true, group: groupForBlock(youthBlock), minors: [false] }) && !signupNeedsGuardian({ signedIn: false, group: groupForBlock(adultBlock), minors: [false] }));
    const sentGuardian = { guardianName: "Ana Reyes", guardianEmail: "ana@example.com", guardianPhone: "416-555-0100" };
    check("the guardian's details are kept when one is needed", same(guardianKept(true, sentGuardian), sentGuardian));
    check("…and dropped when none is, whatever the request carries", same(guardianKept(false, sentGuardian), { guardianName: undefined, guardianEmail: undefined, guardianPhone: undefined }) && same(guardianKept(true, { guardianName: 7 }), { guardianName: undefined, guardianEmail: undefined, guardianPhone: undefined }));

    for (const file of ROUTES) {
      const src = code(file);
      check(`${file}: reads no under-18 flag from the request`, !/body\.isMinor|enrollmentMeta\??\.isMinor|\bp\.isMinor|player\.isMinor|isMinor\?: (boolean|unknown)/.test(src), file);
      check(`${file}: the flag is the server's own`, src.includes("facts.minors[i] === true") && src.includes("playerIsMinor(record)") && src.includes("listParticipantsForAccount(signedIn.id)"));
      check(`${file}: the guardian's details follow it, and the request's are read once, to be checked`, src.includes("guardianKept(facts.needsGuardian,") && /guardianName: guardian\.guardianName,\s*guardianEmail: guardian\.guardianEmail,\s*guardianPhone: guardian\.guardianPhone,/.test(src) && (src.match(/(body|enrollmentMeta)\??\.guardian(Name|Email|Phone)/g) ?? []).length === 1);
    }
    const enroll = code(ENROLL);
    check("enroll: the Sheet row's is_minor and a new account's player both carry it", inOrder(enroll, "const isMinor = facts.minors[i] === true;", "enrollmentSheetRow({", "isMinor,") && enroll.includes("isMinor: facts.minors[i] === true } as ParticipantInput"));
    const wizard = read("src/app/enroll/[cohortId]/EnrollWizard.tsx");
    check("the page asks for the guardian by the same rule", wizard.includes("const isMinor = signupNeedsGuardian({") && wizard.includes("requiredError(form.guardianName, GUARDIAN_NAME_MISSING)"));
  }

  console.log("\n4. The routes repeat the sign-up page's age check");
  {
    const youth = groupForBlock(youthBlock);
    const adults = groupForBlock(adultBlock);
    if (!youth || !adults || youth.ageMin === null || youth.ageMax === null || adults.ageMin === null) {
      check("the youth and adult groups have ages to check", false, { youth, adults });
    } else {
      const tooOld = youth.ageMax + 3;
      const tooYoung = adults.ageMin - 4;
      // The page's own lines, built the way the page builds them.
      const pageDobLine = (group: typeof youth, age: number) => dobAgeError(group, age);
      check("the page's line for an age outside the group", pageDobLine(youth, tooOld) === `This group takes ages ${youth.ageMin}–${youth.ageMax}, so a player who is ${tooOld} needs a different group. See the groups for their age below.`, pageDobLine(youth, tooOld));

      check("an out-of-range age is refused with that line (too old for a youth group)", playerAgeRefusal(youth, { name: "Omar Aziz", dob: bornFor(tooOld) }, TODAY) === pageDobLine(youth, tooOld));
      check("…and too young for an adult group", playerAgeRefusal(adults, { name: "Maya Chen", dob: bornFor(tooYoung) }, TODAY) === pageDobLine(adults, tooYoung) && pageDobLine(adults, tooYoung) !== null);
      check("the edges of the range are in, one year past is out", [youth.ageMin, youth.ageMax].every((age) => playerAgeRefusal(youth, { dob: bornFor(age) }, TODAY) === null) && playerAgeRefusal(youth, { dob: bornFor(youth.ageMax + 1) }, TODAY) !== null && playerAgeRefusal(youth, { dob: bornFor(youth.ageMin - 1) }, TODAY) !== null && playerAgeRefusal(adults, { dob: bornFor(adults.ageMin) }, TODAY) === null);
      check("no date of birth, or one that is not a date, is refused with the field's own lines", playerAgeRefusal(youth, { dob: "" }, TODAY) === FIELD_MESSAGES.dobMissing && playerAgeRefusal(youth, {}, TODAY) === FIELD_MESSAGES.dobMissing && playerAgeRefusal(youth, { dob: "not-a-date" }, TODAY) === FIELD_MESSAGES.dobInvalid);
      // A player on the account whose band sits outside the group: the
      // chooser's block, in the words the page stops the step with.
      const bandLine = pickedButBlockedIssue("Ana Reyes", ageBandBlock(youth, "adult") ?? "");
      check("a player on file in a band outside the group is refused with the page's line, whatever date is typed", ageBandBlock(youth, "adult") !== null && playerAgeRefusal(youth, { name: "Ana Reyes", ageBand: "adult", dob: bornFor(youth.ageMin + 1) }, TODAY) === bandLine, bandLine);
      // The page's exceptions, and no others.
      check("exception: a band that is not on file blocks nobody; the date of birth settles it", playerAgeRefusal(youth, { name: "Maya Chen", ageBand: null, dob: bornFor(youth.ageMin + 1) }, TODAY) === null && ageBandBlock(youth, null) === null);
      check("exception: a block with no group has no ages, and still asks the date of birth", groupForBlock(lessonsBlock) === null && playerAgeRefusal(null, { dob: bornFor(4) }, TODAY) === null && playerAgeRefusal(null, { dob: "" }, TODAY) === FIELD_MESSAGES.dobMissing);
      check("the field's rule is one function: missing, not a date, outside, fine", same([dobIssue(youth, "", TODAY), dobIssue(youth, "x", TODAY), dobIssue(youth, bornFor(tooOld), TODAY), dobIssue(youth, bornFor(youth.ageMin), TODAY)], [FIELD_MESSAGES.dobMissing, FIELD_MESSAGES.dobInvalid, pageDobLine(youth, tooOld), null]));

      // Through the routes' own function: the first player outside stops the sign-up.
      const forged = signupFacts({ cohort: youthBlock, signedIn: false, players: [{ name: "Maya Chen", dob: bornFor(youth.ageMin + 1) }, { name: "Omar Aziz", dob: bornFor(tooOld) }], guardianName: "Wei Chen", today: TODAY });
      check("a request with a player outside the group's ages is refused, 400, with the page's line", same(forged.refusal, { error: pageDobLine(youth, tooOld), status: 400 }), forged.refusal);
      check("a request whose players all fit goes on", signupFacts({ cohort: youthBlock, signedIn: false, players: [{ name: "Maya Chen", dob: bornFor(youth.ageMin + 1) }], guardianName: "Wei Chen", today: TODAY }).refusal === null);
      check("the group is the block's own, by the card's rule", inOrder(code("src/lib/enrollServerFacts.ts"), "groupForBlock(input.cohort)", "playerAgeRefusal(group,"));
    }

    // One shared function, both sides.
    const wizard = read("src/app/enroll/[cohortId]/EnrollWizard.tsx");
    const players = code("src/lib/enrollPlayers.ts");
    check("the page's step 2 reads the field's rule from the shared function", /const dob = dobIssue\(group, p\.dob\);\s*if \(dob\) out\.push\(\{ id: FIELD_IDS\.dob\(p\.key\), message: dob \}\);/.test(wizard));
    check("the page's chooser reads the band's rule from the shared function", wizard.includes("const reason = ageBandBlock(group, band);"));
    check("the routes' check is made of those two and nothing else", inOrder(players.slice(players.indexOf("export function playerAgeRefusal(")), "ageBandBlock(group, player.ageBand)", "pickedButBlockedIssue(player.name, band)", "return dobIssue(group, player.dob, today);"));
    // Each route runs it before anything is created, and gives the try back.
    const created: Record<string, string[]> = {
      [ENROLL]: ["sheets.spreadsheets.values.append(", "settleGuestSubmission("],
      [CHECKOUT]: ["creditsForSeats(", "holdSeatsForPayment(", "saveEnrollmentToSupabase(", "createCheckoutSession("],
      [ETRANSFER]: ["holdSeatsForPayment(", "recordEtransferIntent(", "saveEnrollmentToSupabase(", "setEnrollmentStatusByEmail("],
    };
    for (const file of ROUTES) {
      const src = code(file);
      const at = src.indexOf("const facts = signupFacts({");
      check(`${file}: runs the check after the gate`, at !== -1 && src.indexOf("gateRefusal(gate)") !== -1 && src.indexOf("gateRefusal(gate)") < at);
      check(`${file}: …before anything is created or sent`, created[file].every((needle) => src.indexOf(needle) !== -1 && at < src.indexOf(needle)), created[file].map((needle) => src.indexOf(needle)));
      check(`${file}: …answers the page's line, and gives the try back`, /if \(facts\.refusal\) \{\s*await ticket\.release\(\);\s*return NextResponse\.json\(\{ error: facts\.refusal\.error \}, \{ status: facts\.refusal\.status \}\);/.test(src));
    }
    check("the page shows a 400's own line", wizard.includes("res.status !== 400"));
  }

  console.log("\n5. $0 is never charged, as $0 or as $1");
  {
    const base: EnrollmentCheckoutParams = { cohortId: "c1", programTitle: "Adult Bootcamps", priceCents: 21000, enrollmentRowNumber: 2, successUrl: "https://x/ok", cancelUrl: "https://x/back" };
    check("a seat with something left to pay goes on", nothingToPayRefusal(21000, [2000]) === null && nothingToPayRefusal(21000, [0, 0]) === null && nothingToPayRefusal(2050, [2000]) === null);
    const refused = { error: NOTHING_TO_PAY_ERROR, status: 409 };
    check("a seat the $20 covers in full is refused: nothing is charged", same(nothingToPayRefusal(2000, [2000]), refused) && same(nothingToPayRefusal(1500, [2000]), refused));
    check("…also when another player on the payment still owes", same(nothingToPayRefusal(2000, [0, 2000]), refused));
    check("a seat with no $20 goes on when its price is over the card minimum, and a $0 seat is refused with the price-not-set line", nothingToPayRefusal(2000, [0]) === null && nothingToPayRefusal(0, [0])?.error === PRICE_NOT_SET_ERROR);
    check("the line says what happened, that nothing was charged, and who finishes it", NOTHING_TO_PAY_ERROR.includes("nothing left to pay") && NOTHING_TO_PAY_ERROR.includes("nothing was charged") && NOTHING_TO_PAY_ERROR.includes("info@tennisbootcamp.ca") && NOTHING_TO_PAY_ERROR.includes("our coaches") && !/[—–!]| - /.test(NOTHING_TO_PAY_ERROR) && !/credited/i.test(NOTHING_TO_PAY_ERROR), NOTHING_TO_PAY_ERROR);

    const checkout = code(CHECKOUT);
    const at = checkout.indexOf("const covered = nothingToPayRefusal(seatCents, decided.map((seat) => seat?.creditCents ?? 0));");
    check("checkout asks once the $20s are known", at !== -1 && checkout.indexOf("creditsForSeats(") < at);
    check("…and refuses before any hold, row or Stripe session", ["holdSeatsForPayment(", "saveEnrollmentToSupabase(", "createCheckoutSession("].every((needle) => at < checkout.indexOf(needle)));
    check("…with its own status, and the try given back", /if \(covered\) \{\s*await ticket\.release\(\);\s*return NextResponse\.json\(\{ error: covered\.error \}, \{ status: covered\.status \}\);/.test(checkout));
    check("the $20s can only be dropped after that, never added", inOrder(checkout, "const covered = nothingToPayRefusal(", "seat && hold.seats[i]?.creditBookingId === seat.bookingId ? seat : null"));

    // The last line: no session is ever built for $0, in a live run or a test run.
    check("no session is built for a seat with nothing left to pay", thrown(() => enrollmentSessionParams({ ...base, priceCents: 2000, seatCreditCents: [2000] })) === "Enrollment checkout refused: a seat has nothing left to pay" && thrown(() => enrollmentSessionParams({ ...base, priceCents: 1500, quantity: 2, seatCreditCents: [2000] })) === "Enrollment checkout refused: a seat has nothing left to pay");
    check("…nor for a block with no price", thrown(() => enrollmentSessionParams({ ...base, priceCents: 0 })) === "Enrollment checkout refused: the cohort has no price");
    const amounts = (params: EnrollmentCheckoutParams) => (enrollmentSessionParams(params).line_items ?? []).map((line) => line.price_data?.unit_amount);
    const every: EnrollmentCheckoutParams[] = [base, { ...base, seatCreditCents: [2000] }, { ...base, quantity: 3, seatCreditCents: [2000, 2000] }, { ...base, priceCents: 2050, seatCreditCents: [2000] }];
    check("every line Stripe is asked for is more than $0, and none is the old $1 stand-in", every.every((params) => amounts(params).every((cents) => typeof cents === "number" && cents > 0)) && same(amounts({ ...base, priceCents: 2050, seatCreditCents: [2000] }), [50]) === true && !every.slice(0, 3).some((params) => amounts(params).includes(100)), every.map(amounts));
    const payments = code("src/lib/payments.ts");
    check("a test run refuses what a live one would: the session is built before the test branch", payments.includes('const session = enrollmentSessionParams(params);\n  if (assertNotRefused() === "mock")'));

    // The assessment: a free one takes no payment and is never sent as $1.
    const booking = { bookingId: "b1", successUrl: "https://x/ok", cancelUrl: "https://x/back" };
    check("a free assessment is never sent to Stripe: it was sent as $1", thrown(() => assessmentSessionParams({ ...booking, priceCents: 0 })) === "Assessment checkout refused: a free assessment takes no payment" && thrown(() => assessmentSessionParams({ ...booking, priceCents: Number.NaN })) !== null);
    check("a priced assessment is asked for its own price", assessmentSessionParams({ ...booking, priceCents: 2000 }).line_items?.[0]?.price_data?.unit_amount === 2000);
    check("no stand-in amount is left in the payment code", !/:\s*100\b/.test(payments), payments.match(/:\s*100\b/g));
    check("a test run refuses a free assessment too", payments.includes('assertAssessmentPriced(params.priceCents);\n  if (assertNotRefused() === "mock")'));
    const book = code(BOOK);
    check("the booking route books a free assessment itself, before any Stripe session", inOrder(book, 'if (priceCents === 0 || rail === "mock") {', "const paid = priceCents === 0 ? false : \"test\";", "return NextResponse.json({ url: pathOnly(successUrl) });", "await createAssessmentCheckoutSession({"));
    // The e-transfer path is where the same seat already ends: with the coach.
    const etransfer = code(ETRANSFER);
    check("the e-transfer path is unchanged: it asks no card for anything, and the coach marks the spot", !etransfer.includes("nothingToPayRefusal") && !etransfer.includes("createCheckoutSession") && etransfer.includes("recordEtransferIntent("));
  }

  console.log("\n6. No coupon is made for a checkout");
  {
    const base: EnrollmentCheckoutParams = { cohortId: "c1", programTitle: "Adult Bootcamps", priceCents: 21000, enrollmentRowNumber: 2, successUrl: "https://x/ok", cancelUrl: "https://x/back" };
    const payments = code("src/lib/payments.ts");
    check("the payment code makes no coupon and sends no discount", !/coupons?\b/i.test(payments) && !/\bdiscounts\b/.test(payments), payments.match(/coupons?\b|\bdiscounts\b/gi));
    const create = payments.slice(payments.indexOf("export async function createCheckoutSession("), payments.indexOf("export type AssessmentCheckoutParams"));
    check("a checkout is one call to Stripe: the session, and nothing made first", (create.match(/getStripe\(\)\./g) ?? []).length === 1 && create.includes("getStripe().checkout.sessions.create(session)"), create.match(/getStripe\(\)\.[a-zA-Z.]+/g));
    check("no route makes one either", [CHECKOUT, ETRANSFER, ENROLL, BOOK].every((file) => !/coupons\.|discounts:/.test(code(file))));

    // One player, their own $20: one line at the lower price.
    const one = enrollmentSessionParams({ ...base, seatCreditCents: [2000] });
    check("one player with a $20: one line, at the price less $20", same((one.line_items ?? []).map((l) => [l.price_data?.product_data?.name, l.price_data?.unit_amount, l.quantity]), [["Adult Bootcamps, $20 off for the assessment", 19000, 1]]), one.line_items);
    check("…with no coupon on the session", !("discounts" in one) && !JSON.stringify(one).toLowerCase().includes("coupon"));
    // Three players, two with a $20: the seat without one is at the full price.
    const three = enrollmentSessionParams({ ...base, quantity: 3, seatCreditCents: [2000, 2000] });
    check("three players, two with a $20: the full-price seat, then the two at the lower price", same((three.line_items ?? []).map((l) => [l.price_data?.product_data?.name, l.price_data?.unit_amount, l.quantity]), [["Adult Bootcamps", 21000, 1], ["Adult Bootcamps, $20 off for the assessment", 19000, 2]]), three.line_items);
    const charged = (params: EnrollmentCheckoutParams) => (enrollmentSessionParams(params).line_items ?? []).reduce((sum, l) => sum + (l.price_data?.unit_amount ?? 0) * (l.quantity ?? 0), 0);
    check("the card is charged the price for every seat, less each $20, to the cent", charged({ ...base, quantity: 3, seatCreditCents: [2000, 2000] }) === 3 * 21000 - 4000 && charged({ ...base, seatCreditCents: [2000] }) === 19000 && charged({ ...base, quantity: 2 }) === 42000);
    const totals = enrollmentCheckoutTotals({ ...base, quantity: 3, seatCreditCents: [2000, 2000] });
    check("…which is the total the code reports", totals.totalCents === charged({ ...base, quantity: 3, seatCreditCents: [2000, 2000] }) && totals.discountCents === 4000 && totals.quantity === 3);
    check("no $20 is counted for a seat that is not there", enrollmentCheckoutTotals({ ...base, quantity: 1, seatCreditCents: [2000, 2000] }).discountCents === 2000 && enrollmentCheckoutTotals({ ...base, seatCreditCents: [0, -5] }).discountCents === 0);
    check("no $20: the one line, as before", same((enrollmentSessionParams({ ...base, quantity: 2 }).line_items ?? []).map((l) => [l.price_data?.product_data?.name, l.price_data?.unit_amount, l.quantity]), [["Adult Bootcamps", 21000, 2]]));
    check("the line's name says what came off, in plain words", enrollmentLineName("Adult Bootcamps", 2000) === "Adult Bootcamps, $20 off for the assessment" && enrollmentLineName("Adult Bootcamps", 0) === "Adult Bootcamps" && !/credit/i.test(enrollmentLineName("Adult Bootcamps", 2000)));
    // What the webhook settles from is unchanged: the metadata.
    check("the webhook's facts are unchanged: the $20s and their bookings in metadata", three.metadata?.assessmentCreditCents === "4000" && enrollmentSessionParams({ ...base, seatCreditCents: [2000], assessmentBookingId: "bk1", assessmentBookingIds: ["bk1"] }).metadata?.assessmentBookingIds === "bk1" && enrollmentSessionParams(base).metadata?.assessmentCreditCents === "");
    check("checkout hands over each credited seat's $20, after the holds have had their say", inOrder(code(CHECKOUT), "seat && hold.seats[i]?.creditBookingId === seat.bookingId ? seat : null", "const credits = decided.flatMap(", "seatCreditCents: credits.map((c) => c.cents),"));
  }

  console.log("\n7. The e-transfer email carries a token only when it matched an invitation for that block and email");
  {
    const SITE = "https://tennisbootcamp.ca";
    const invite = { token: "9f2c41aa07b3", cohortId: "c1", email: "Parent@Example.com" };
    const url = (over: Partial<Parameters<typeof etransferCardUrl>[0]> = {}) => etransferCardUrl({ cardLive: true, siteUrl: SITE, cohortId: "c1", email: "parent@example.com", tokenInvite: invite, ...over });
    check("a token that matched this block's invitation for this address rides in the link", url() === `${SITE}/enroll/c1?invite=9f2c41aa07b3`, url());
    check("a token that matched nothing does not: the plain sign-up address", url({ tokenInvite: null }) === `${SITE}/enroll/c1`);
    check("an invitation for another address does not", url({ email: "someone.else@example.com" }) === `${SITE}/enroll/c1`);
    check("an invitation of another block does not", url({ tokenInvite: { ...invite, cohortId: "c2" } }) === `${SITE}/enroll/c1`);
    check("an invitation with no address or no token does not", url({ tokenInvite: { ...invite, email: "" }, email: "" }) === `${SITE}/enroll/c1` && url({ tokenInvite: { ...invite, token: "" } }) === `${SITE}/enroll/c1`);
    check("no card link at all while card payments are not live", url({ cardLive: false }) === null);
    check("the link is built from the stored row, never from what was sent", etransferCardUrl.length === 1 && !Object.keys({ cardLive: true, siteUrl: SITE, cohortId: "c1", email: "", tokenInvite: null } satisfies Parameters<typeof etransferCardUrl>[0]).includes("inviteToken"));
    const actions = code("src/lib/cohortActions.ts");
    const intent = actions.slice(actions.indexOf("export async function recordEtransferIntent("), actions.indexOf("export async function maybeConfirmCohort("));
    check("recordEtransferIntent keeps the invitation its token matched, in this block", inOrder(intent, '.eq("token", inviteToken)', '.eq("cohort_id", cohortId)', "tokenInvite = invite;"));
    check("…and the email's link reads that row", inOrder(intent, "const cardUrl = etransferCardUrl({", "cardLive: cardPaymentIsLive(),", "email,", "tokenInvite: tokenInvite", "await sendEtransferInstructionsEmail({", "cardUrl,"));
    check("…never the request's own text", !/\?invite=\$\{inviteToken\}/.test(intent));
  }

  console.log("\n8. The old way to settle a payment is gone (backlog #39)");
  {
    check("a token in a session's metadata links to nothing", same(inviteLinkFromMetadata({ inviteToken: "9f2c41aa07b3" }), {}) && same(inviteLinkFromMetadata({ inviteToken: "9f2c41aa07b3", inviteId: "" }), {}));
    check("the invite id links as before", same(inviteLinkFromMetadata({ inviteId: " i-1 ", inviteToken: "9f2c41aa07b3" }), { inviteId: "i-1" }) && same(inviteLinkFromMetadata(null), {}));
    check("a token is no way to find an invite to settle", inviteSettlement({ legacyInviteToken: "9f2c41aa07b3", requiresInvite: true, isFirstPlayer: true } as Parameters<typeof inviteSettlement>[0]) === null && !settledByInvite({ inviteToken: "9f2c41aa07b3" } as { inviteId?: string }, true));
    const hook = code("src/app/api/webhooks/stripe/route.ts");
    const settlement = code("src/lib/paymentSettlement.ts");
    const gate = code("src/lib/enrollGate.ts");
    const link = code("src/lib/checkoutInvite.ts");
    const actions = code("src/lib/cohortActions.ts");
    check("the webhook reads the invite id and nothing else", hook.includes("const { inviteId } = inviteLinkFromMetadata(session.metadata);") && !/legacyInviteToken|metadata\??\.inviteToken/.test(hook));
    check("no part of the settlement names a token", [settlement, link].every((src) => !/legacyInviteToken|inviteToken/.test(src)) && !/legacyInviteToken/.test(gate) && !/inviteToken\?: string; participantId/.test(gate));
    const mark = actions.slice(actions.indexOf("export async function markInvitePaidAndMaybeConfirm("), actions.indexOf("export async function adminMarkInvitePaid("));
    check("marking an invite paid no longer looks one up by its token", mark.length > 0 && !/inviteToken|\.eq\("token"/.test(mark), mark.length);
    check("the session Stripe is asked for carries no token, as before", !("inviteToken" in (enrollmentSessionParams({ cohortId: "c1", programTitle: "Adult Bootcamps", priceCents: 21000, enrollmentRowNumber: 2, successUrl: "https://x/ok", cancelUrl: "https://x/back", inviteId: "i-1" }).metadata ?? {})));
  }

  console.log("\n9. The current way settles as before: a constructed event, through the handler's own steps");
  {
    const EMAIL = "parent@example.com";
    const cohortRow = (over: Record<string, unknown> = {}) => ({
      id: "c1", program_id: "bootcamps", label: "Winter A", level_min: null, level_max: null, location_label: null, start_date: "2027-01-10", weeks: 6,
      sessions: [{ day: "Sun", start: "16:00", end: "17:00" }], price_cents: 21000, currency: "CAD", capacity_min: 3, capacity_max: 6, visibility: "private", status: "inviting",
      invite_hold_hours: 48, makeup_max_weeks: 2, credit_followup: false, payment_mode: "card", created_at: "2026-11-01T00:00:00.000Z", ...over,
    });
    const fixture = () => {
      setMigrated(true);
      setFlagsMigrated(true);
      setTables({
        cohorts: [cohortRow()],
        cohort_invites: [{ id: "i-1", cohort_id: "c1", email: EMAIL, status: "invited", token: "9f2c41aa07b3", expires_at: new Date(Date.now() + 86400000).toISOString(), invited_at: "2026-11-20T10:00:00.000Z", payment_method: null, payment_note: null, paid_at: null, participant_id: null, user_id: null, player_name: null }],
        participants: [],
        enrollments: [{ id: "e-1", cohort_id: "c1", contact_email: EMAIL, participant_name: "Leo Reyes", status: "pending", created_at: "2026-11-20T10:00:00.000Z" }],
        cohort_sessions: [], seat_holds: [], assessment_bookings: [], payment_flags: [],
      });
    };
    /**
     * One delivery of checkout.session.completed for this session, settled
     * by the handler's own steps (settleEnrollmentPayment) with the writes
     * wired as src/app/api/webhooks/stripe/route.ts wires them: the real
     * status read, the real invite flip, the real claim, the real
     * confirmation. The Sheet is a snapshot in memory; emails are counted,
     * never sent. `metadata` is read the way the handler reads it.
     */
    const deliver = async (metadata: Record<string, string>, outcome: "paid" | "test") => {
      const snapshot = { header: ["cohort_id", "contact_email", "status"], rows: [["c1", EMAIL, "pending"]] };
      const said = { account: 0, unmatched: 0 };
      const csv = (v: string | undefined) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
      const { inviteId } = inviteLinkFromMetadata(metadata);
      const cohortId = metadata.cohortId ?? "";
      const deps: SettlementDeps = {
        readEnrollmentStatuses: enrollmentStatuses,
        flipSheetRows: async (params) => {
          const plan = paymentRowsToMove(snapshot, { ...params, ...(params.guardReversed ? { reversedUnless: params.to } : {}) });
          if (plan.reversed) return { moved: [], own: plan.own, unresolved: plan.unresolved, reversed: true };
          for (const n of plan.rows) snapshot.rows[n - 2][2] = params.to;
          return { moved: plan.rows, own: plan.own, unresolved: plan.unresolved };
        },
        settleHolds: async () => {},
        applyCredit: async () => {},
        recordSheetCredit: async () => {},
        requiresInvite: async () => cohortRequiresInvite({ visibility: rowsOf("cohorts")[0].visibility } as Parameters<typeof cohortRequiresInvite>[0]),
        settleInvite: (by) => markInvitePaidAndMaybeConfirm({ cohortId, ...by, confirm: false, cardSessionId: "cs_test_1" }).catch(() => null),
        flagDuplicate: async () => {},
        moveEnrollments: setEnrollmentStatusByIds,
        emailUnmatched: async () => void (said.unmatched += 1),
        // As the handler's own: the email goes only when the plan says so.
        notifyAccount: async ({ notify }) => void (said.account += notify ? 1 : 0),
        confirmCohort: () => maybeConfirmCohort(cohortId),
        log: () => {},
        warn: () => {},
      };
      const input: SettlementInput = {
        sessionId: "cs_test_1",
        outcome,
        cohortId,
        contactEmail: metadata.contactEmail ?? "",
        sheetRows: csv(metadata.enrollmentRowNumbers).map(Number),
        enrollmentIds: csv(metadata.supabaseEnrollmentIds),
        creditBookingIds: csv(metadata.assessmentBookingIds),
        perCreditCents: 2000,
        inviteId,
        participantIds: csv(metadata.participantIds),
        holdIds: csv(metadata.seatHoldIds),
      };
      const result = await quiet(() => settleEnrollmentPayment(deps, input));
      return { result, said, sheet: snapshot.rows[0][2] };
    };
    const invite = () => rowsOf("cohort_invites")[0];
    const enrollment = () => String(rowsOf("enrollments")[0].status);
    /** The session as the checkout builds it today, for the invited player. */
    const sessionMetadata = () =>
      enrollmentSessionParams({ cohortId: "c1", programTitle: "Adult Bootcamps", priceCents: 21000, enrollmentRowNumber: 2, enrollmentRowNumbers: [2], successUrl: "https://x/ok", cancelUrl: "https://x/back", contactEmail: EMAIL, supabaseEnrollmentId: "e-1", supabaseEnrollmentIds: ["e-1"], inviteId: "i-1" }).metadata as Record<string, string>;

    // Live money, the current path: by the invite's id.
    fixture();
    const first = await deliver(sessionMetadata(), "paid");
    check("a live payment settles its invite by id: the invite reads paid, by card", invite().status === "paid" && invite().payment_method === "card", invite());
    check("…its rows read paid, in the database and on the Sheet", enrollment() === "paid" && first.sheet === "paid");
    check("…and the account hears once, with nobody told it matched nothing", first.result.stage === "settled" && first.said.account === 1 && first.said.unmatched === 0, first);
    const again = await deliver(sessionMetadata(), "paid");
    check("the same event delivered again changes nothing and sends nothing", again.result.stage === "redelivery" && again.said.account === 0 && invite().status === "paid" && enrollment() === "paid", again);

    // A test payment: rows read test_paid, the invite is not touched.
    fixture();
    const test = await deliver(sessionMetadata(), "test");
    // Re-pinned for backlog #136: the account hears once, as after a live payment.
    check("a test payment settles as a test: test rows, the invite left as it was, the account told once", enrollment() === "test_paid" && test.sheet === "test_paid" && invite().status === "invited" && test.said.account === 1, { enrollment: enrollment(), invite: invite().status });

    // The old path: a session that carries only the invite's token.
    fixture();
    const old = { ...sessionMetadata(), inviteId: "", inviteToken: "9f2c41aa07b3" };
    const legacy = await deliver(old, "paid");
    check("a session carrying only an invite's token no longer settles that invite", invite().status === "invited" && invite().payment_method == null, invite());
    check("…the money is still recorded: its rows read paid", enrollment() === "paid" && legacy.sheet === "paid");
    check("…and the coach is told the payment matched no invitation, as for any such payment", legacy.said.unmatched === 1 && legacy.said.account === 1, legacy.said);
  }

  console.log("\n10. Ages are counted on Toronto's date");
  {
    // 11 pm in Toronto on March 9, 2027: already March 10 on a server's UTC clock.
    const night = new Date("2027-03-10T04:00:00Z");
    const bornTomorrow18 = "2009-03-10";
    check("11 pm in Toronto the night before: the date is still the 9th, though UTC reads the 10th", todayIso(night) === "2027-03-09" && night.toISOString().slice(0, 10) === "2027-03-10");
    check("the night before an 18th birthday the player is still under 18, as on the page", dobIsMinor(bornTomorrow18, torontoToday(night)) && !dobIsMinor(bornTomorrow18, torontoToday(new Date("2027-03-10T17:00:00Z"))));
    const facts = signupFacts({ cohort: adultBlock, signedIn: false, players: [{ name: "Leo Reyes", dob: bornTomorrow18 }], guardianName: "", today: torontoToday(night) });
    check("…so the sign-up still asks for a guardian that night", same(facts.minors, [true]) && facts.needsGuardian && facts.refusal?.error === GUARDIAN_NAME_MISSING, facts);
    const youth = groupForBlock(youthBlock);
    const top = youth?.ageMax ?? 17;
    const lastNight = `${2027 - (top + 1)}-03-10`;
    check("…and a player one day short of the group's top age plus one still fits it", dobIssue(youth, lastNight, torontoToday(night)) === null && dobIssue(youth, lastNight, torontoToday(new Date("2027-03-10T17:00:00Z"))) !== null);
    check("noon on Toronto's date: the same day whatever zone the server reads it in", torontoToday(night).getDate() === 9 && torontoToday(night).getMonth() === 2 && torontoToday(night).getHours() === 12);
    check("the routes' reading uses it when no date is handed in", code("src/lib/enrollServerFacts.ts").includes("const today = input.today ?? torontoToday();") && !ROUTES.some((file) => /signupFacts\(\{[^}]*\btoday\b/.test(code(file))));
  }

  console.log("\n11. The sign-up page reads under 18 as the routes do");
  {
    const page = code("src/app/enroll/[cohortId]/page.tsx");
    check("an invited player on the account, and one named by an invitation: the age band first", page.includes("isMinor: playerIsMinor(own),") && page.includes("isMinor: playerIsMinor(row),") && !/isMinor: \w+\.is_minor/.test(page));
    check("a teen band with the old flag off shows the guardian field the server will ask for", playerIsMinor({ age_band: "teen", is_minor: false }));
  }

  console.log("\n12. A total under the card minimum is refused like $0");
  {
    const base: EnrollmentCheckoutParams = { cohortId: "c1", programTitle: "Adult Bootcamps", priceCents: 2030, enrollmentRowNumber: 2, successUrl: "https://x/ok", cancelUrl: "https://x/back" };
    const refused = { error: NOTHING_TO_PAY_ERROR, status: 409 };
    check("the minimum is 50 cents", CARD_MINIMUM_CENTS === 50);
    check("30 cents left after the $20: refused with the same line, before anything is held", same(nothingToPayRefusal(2030, [2000]), refused) && same(nothingToPayRefusal(2049, [2000]), refused));
    check("50 cents left goes on", nothingToPayRefusal(2050, [2000]) === null);
    check("it is the total that counts: a second player at full price carries it over", nothingToPayRefusal(2030, [2000, 0]) === null);
    check("a block priced under the minimum, with no $20: its price is the problem", same(nothingToPayRefusal(40, [0]), { error: PRICE_NOT_SET_ERROR, status: 409 }) && nothingToPayRefusal(40, [0, 0]) === null);
    check("no session is built under the minimum, in a live run or a test run", thrown(() => enrollmentSessionParams({ ...base, seatCreditCents: [2000] })) === "Enrollment checkout refused: the total is under the card minimum" && thrown(() => enrollmentSessionParams({ ...base, priceCents: 49 })) === "Enrollment checkout refused: the total is under the card minimum" && thrown(() => enrollmentSessionParams({ ...base, priceCents: 2050, seatCreditCents: [2000] })) === null);
    const checkout = code(CHECKOUT);
    const at = checkout.indexOf("const covered = nothingToPayRefusal(");
    check("the route asks before any hold, row or Stripe session", at !== -1 && ["holdSeatsForPayment(", "saveEnrollmentToSupabase(", "createCheckoutSession("].every((needle) => at < checkout.indexOf(needle)));
  }

  console.log("\n13. The place, the agreement's version and its time are the server's own");
  {
    const club = locations[0];
    check("a block's place is the one the site shows: the club its note names", blockLocationFor({ locationId: club.id }) === club.name);
    check("…else the note as the coach typed it, else to be announced", blockLocationFor({ locationId: "Court 4, Riverside Dome" }) === "Court 4, Riverside Dome" && blockLocationFor({ locationId: "" }) === "Location to be announced" && blockLocationFor(null) === "");
    const now = new Date("2026-12-08T15:30:00Z");
    const forged = consentKept({ consentAgreed: true, consentAgreedAt: "1999-01-01T00:00:00.000Z", waiverVersion: "v99" } as { consentAgreed: unknown; consentAgreedAt: unknown }, now);
    check("a ticked agreement is recorded at the server's time, under the server's version", same(forged, { consentAgreedAt: "2026-12-08T15:30:00.000Z", waiverVersion: WAIVER_VERSION }), forged);
    check("an older page that still sends a time: the time is read as the tick only", same(consentKept({ consentAgreedAt: "1999-01-01T00:00:00.000Z" }, now), { consentAgreedAt: "2026-12-08T15:30:00.000Z", waiverVersion: WAIVER_VERSION }));
    check("no tick, nothing recorded", same(consentKept({}, now), { consentAgreedAt: undefined, waiverVersion: undefined }) && same(consentKept({ consentAgreed: "true", consentAgreedAt: "  " }, now), { consentAgreedAt: undefined, waiverVersion: undefined }) && same(consentKept(null, now), { consentAgreedAt: undefined, waiverVersion: undefined }));
    check("the version on file is the one the waiver page shows", read("src/content/legal/waiver.md").includes(`Version: ${WAIVER_VERSION}`));
    for (const file of ROUTES) {
      const src = code(file);
      check(`${file}: the row's place, version and time come from the server`, src.includes("location: blockLocationFor(cohort),") && src.includes("consentAgreedAt: consent.consentAgreedAt,") && src.includes("waiverVersion: consent.waiverVersion,") && /const consent = consentKept\((body|enrollmentMeta)\);/.test(src));
      check(`${file}: none of the three is read from the request`, !/(body|enrollmentMeta)\??\.(location|waiverVersion|consentAgreedAt)\b/.test(src), file);
      check(`${file}: a request that still sends them is not refused`, !/(location|waiverVersion|programTitle|priceCents|isMinor)["']? in (body|enrollmentMeta)/.test(src));
    }
    const wizard = code("src/app/enroll/[cohortId]/EnrollWizard.tsx");
    const sends = wizard.slice(wizard.indexOf("function enrollmentMeta()"), wizard.indexOf("await throwIfRefused(enrollRes);"));
    const cardBody = wizard.slice(wizard.indexOf('fetch("/api/checkout"'), wizard.indexOf("await throwIfRefused(checkoutRes);"));
    const transferBody = wizard.slice(wizard.indexOf('fetch("/api/enroll/etransfer"'), wizard.indexOf('if (!res.ok) throw new Error("etransfer");'));
    check("the page found its three requests", sends.length > 0 && cardBody.length > 0 && transferBody.length > 0);
    check("the page no longer posts the title, the price, an under-18 flag, the place, the version or the time", [sends, cardBody, transferBody].every((sent) => !/\b(programTitle|program|priceCents|location|waiverVersion|consentAgreedAt)\s*:/.test(sent) && !/\bisMinor\s*[,:]/.test(sent)), [sends, cardBody, transferBody].map((sent) => sent.match(/\b(programTitle|program|priceCents|location|waiverVersion|consentAgreedAt|isMinor)\s*[,:]/g)));
    check("…it posts the tick itself, on the enrollment and on each payment", (sends.match(/consentAgreed: form\.consentChecked,/g) ?? []).length === 2 && !wizard.includes("WAIVER_VERSION"));
  }

  console.log("\n14. A players list with an entry that is no player answers 400");
  {
    check("null, text, a number or a list in place of a player is unreadable", [[null], ["x"], [7], [[]], [{ name: "Maya Chen" }, null], "x", 5].every(unreadablePlayers));
    check("no list, an empty list and a list of players are fine", [undefined, null, [], [{}], [{ name: "Maya Chen" }]].every((players) => !unreadablePlayers(players)));
    for (const file of ROUTES) {
      const src = code(file);
      const at = src.search(/if \(unreadablePlayers\([^)]*participants\)\) \{\s*return NextResponse\.json\(\{ error: FIELD_MESSAGES\.playerNameMissing \}, \{ status: 400 \}\);/);
      check(`${file}: refused with a 400 and a plain line, before the list is read`, at !== -1 && at < src.indexOf("requestedParticipantIds(") && at < src.indexOf("resolveEnrollGate(") && at < src.indexOf("checkSubmissionLimit("), at);
    }
    check("the line is one the page already shows, with the way out", FIELD_MESSAGES.playerNameMissing.includes("info@tennisbootcamp.ca"));
  }

  console.log("\n15. On a preview, a card payment returns to the branch's address");
  {
    const preview = { siteUrl: "https://tennisbootcamp.ca", vercelEnv: "preview", vercelUrl: "tb-abc123.vercel.app", vercelBranchUrl: "tb-git-some-branch.vercel.app" };
    check("a preview: the branch's address, where the tester's cookies are", ownOrigin(preview) === "https://tb-git-some-branch.vercel.app");
    check("…with none set, or one that is not a plain host name, that build's own host", ownOrigin({ ...preview, vercelBranchUrl: undefined }) === "https://tb-abc123.vercel.app" && ownOrigin({ ...preview, vercelBranchUrl: "evil.example/path?x=1" }) === "https://tb-abc123.vercel.app");
    check("live is unchanged: the site's address, whatever branch address is set", ownOrigin({ ...preview, vercelEnv: "production" }) === "https://tennisbootcamp.ca");
    check("local is unchanged", ownOrigin({ siteUrl: "http://localhost:3000", vercelBranchUrl: "tb-git-some-branch.vercel.app" }) === "http://localhost:3000");
    const siteUrl = code("src/lib/siteUrl.ts");
    const canonical = siteUrl.slice(siteUrl.indexOf("export const SITE_URL"), siteUrl.indexOf("export function ownOrigin"));
    check("the site's canonical address reads no preview setting", canonical.includes("process.env.NEXT_PUBLIC_SITE_URL") && !/VERCEL/.test(canonical));
  }

  console.log(failed === 0 ? "\nAll server-own-data checks passed." : `\n${failed} check(s) failed.`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
