// Run: npx tsx src/scripts/test-agreement-email.ts   (also part of `npm test`)
//
// Backlog #2b, first half: the written agreement is emailed before any
// payment. Pinned here:
//
//   the email     section 5 is the statement of O. Reg. 17/05 s. 28 (3),
//                 character for character; the rights notice comes first;
//                 every item of s. 28 (2) the agreement covers is there for
//                 a sample block; typed names are escaped;
//   the terms     read from the block: its dates, place, size, price, its
//                 own make-up window (the date planMakeup uses) and its own
//                 per-class credit; club membership only for a club group
//                 that asks for it;
//   the gate      no e-transfer details and no checkout before an accepted
//                 send; one send per sign-up; a refused send, or a missing
//                 address or phone, holds the payment step;
//   the tick      a request that records no consent is refused (400) on all
//                 three routes before any row, hold, email or Stripe call.
//
// The real functions run: the builder, the terms, and the send-once record
// against the in-memory stand-in for the database (stub-seat-db.ts), with
// the mail call handed in as a stand-in. Nothing leaves this process; sample
// people only (example.com).

import "./stub-server-only";
import { rowsOf, setFlagsMigrated, setTables } from "./stub-seat-db";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Cohort } from "../types/cohort";
import {
  CPA_RIGHTS_HEADING,
  CPA_RIGHTS_NOTICE,
  CPA_RIGHTS_STATEMENT,
  agreementSignupKey,
  agreementTerms,
  type AgreementTerms,
} from "../lib/agreementTerms";
import {
  AGREEMENT_BEFORE_PAYMENT_LINE,
  AGREEMENT_BUSY_LINE,
  AGREEMENT_EMAILED_LINE,
  AGREEMENT_HELD_LEAD,
  AGREEMENT_HELD_LINE,
  AGREEMENT_RETRY_LABEL,
} from "../lib/agreementLines";
import {
  AGREEMENT_CLAIM_STALE_MS,
  AGREEMENT_SEND_TIMEOUT_MS,
  AGREEMENT_SENT_KIND,
  agreementHeldResponse,
  agreementRef,
  agreementSettingsMissing,
  claimAgreementSend,
  ensureEnrollmentAgreement,
  settleAgreementSend,
  type AgreementDeps,
} from "../lib/agreementSend";
import { sendEnrollmentAgreementEmail } from "../lib/email";
import { commercialFooterText, senderLine, unsubscribeLine } from "../lib/casl";
import { AGREEMENT_TITLE, buildEnrollmentAgreementEmail } from "../lib/emailBodies";
import { blockMakeupWeeks, makeupWindowEnd, planMakeup } from "../lib/makeup";
import { consentKept } from "../lib/enrollServerFacts";
import { FIELD_MESSAGES } from "../lib/formValidation";
import { parseEtransferDetails } from "../lib/etransferHandoff";
import { listOpenPaymentFlags } from "../lib/paymentFlagsDb";
import { MAKEUP_WEEKS_DEFAULT, COOLING_OFF_DAYS } from "../content/policies";
import { SESSION_PRICE } from "../content/programs";
import { businessPhone, mailingAddress } from "../content/business";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) failed++;
}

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
/** The words a reader sees in an HTML part: tags out, entities back, spaces folded. */
const visible = (html: string) =>
  html
    .replace(/<head>[\s\S]*?<\/head>/, "")
    .replace(/<br\s*\/?>/g, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&middot;/g, "·")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

const loud = { log: console.log, warn: console.warn, error: console.error };
async function quiet<T>(run: () => Promise<T>): Promise<T> {
  console.log = console.warn = console.error = () => {};
  try {
    return await run();
  } finally {
    Object.assign(console, loud);
  }
}

// ─── The sample block: two players, the $20 credit, an e-transfer group ──────

const BLOCK: Cohort = {
  id: "sample-block",
  programId: "youth-programs",
  locationId: "",
  label: "Winter block A",
  startDate: "2027-01-16",
  endDate: "2027-02-20",
  weeks: 6,
  sessions: [{ day: "Sat", start: "12:00", end: "13:00" }],
  capacityMin: 3,
  capacityMax: 6,
  priceCents: 21000,
  currency: "CAD",
  status: "open",
  levelMin: 1,
  levelMax: 1.5,
  visibility: "public",
  dbStatus: "inviting",
  paymentMode: "etransfer",
};
const SUPPLIER = { address: "100 Sample Street, Toronto, ON M0M 0M0", phone: "416-555-0100" };
const NOW = new Date("2026-12-08T15:00:00Z");
/** The block's own price, as the email writes it. */
const SEAT = `$${BLOCK.priceCents / 100}`;

function sampleTerms(over: Partial<Parameters<typeof agreementTerms>[0]> = {}): AgreementTerms {
  return agreementTerms({
    cohort: BLOCK,
    players: ["Maya Reyes", "Leo Reyes"],
    holderName: "Dana Reyes",
    holderEmail: "dana@example.com",
    guardianName: "Dana Reyes",
    signedName: "Dana Reyes",
    creditCents: 2000,
    method: "etransfer",
    recipientEmail: "pay@example.com",
    supplier: SUPPLIER,
    now: NOW,
    ...over,
  });
}

// The statement of O. Reg. 17/05 s. 28 (3), kept here a second time on
// purpose: the email must carry these characters and no others.
const STATEMENT = [
  "You may cancel this agreement at any time during the period that ends ten (10) days after the later of the day you receive a written copy of the agreement and the day all the services are available. You do not need to give the supplier a reason for cancelling during this 10-day period.",
  "In addition, there are grounds that allow you to cancel this agreement. You may also have other rights, duties and remedies at law. For more information, you may contact the Ministry of Consumer and Business Services.",
  "To cancel this agreement, you must give notice of cancellation to the supplier, at the address set out in the agreement, by any means that allows you to prove the date on which you gave notice. If no address is set out in the agreement, use any address of the supplier that is on record with the Government of Ontario or the Government of Canada or is known by you.",
  "If you cancel this agreement, the supplier has fifteen (15) days to refund any payment you have made and return to you all goods delivered under a trade-in arrangement (or refund an amount equal to the trade-in allowance).",
];
const NOTICE = "Your rights under the Consumer Protection Act, 2002 are set out in section 5 of this agreement.";
const HEADING = "Your Rights under the Consumer Protection Act, 2002";

async function main() {
  const email = buildEnrollmentAgreementEmail(sampleTerms());
  const text = email.text;
  const html = email.html;
  const seen = visible(html);

  console.log("Section 5 is the regulation's statement, character for character");
  {
    check("the statement in code equals the regulation's four paragraphs", JSON.stringify(CPA_RIGHTS_STATEMENT) === JSON.stringify(STATEMENT));
    check("its heading is the regulation's", CPA_RIGHTS_HEADING === HEADING);
    const from = text.indexOf(`5. ${HEADING}`);
    const to = text.indexOf("6. How this agreement is made");
    check("plain text: section 5 is the heading, then the statement, and nothing else", text.slice(from, to) === `5. ${HEADING}\n\n${STATEMENT.join("\n\n")}\n\n`, text.slice(from, to).slice(0, 120));
    const hFrom = html.indexOf(`5. ${HEADING}`);
    const hTo = html.indexOf("6. How this agreement is made");
    const section = html.slice(hFrom, hTo);
    const paragraphs = [...section.matchAll(/<p style="([^"]*)">([^<]*)<\/p>/g)];
    check("HTML: section 5 holds the four paragraphs, each unbroken and unchanged", JSON.stringify(paragraphs.map((m) => m[2])) === JSON.stringify(STATEMENT), paragraphs.length);
    check("HTML: the statement's text is 14px, above the 10 point asked for", paragraphs.length === 4 && paragraphs.every((m) => /font-size:14px/.test(m[1])));
    const headingTag = html.slice(html.lastIndexOf("<p", hFrom), hFrom);
    check("HTML: the heading is bold at 16px (12 point)", /font-size:16px/.test(headingTag) && /font-weight:700/.test(headingTag), headingTag);
    check("the statement is in the email once", text.split(STATEMENT[0]).length === 2 && html.split(STATEMENT[0]).length === 2);
  }

  console.log("The rights notice comes first");
  {
    check("the notice is the regulation's line", CPA_RIGHTS_NOTICE === NOTICE);
    check("plain text: the email opens with it", text.startsWith(`${NOTICE}\n\n`));
    check("HTML: it is the first thing a reader sees, before the brand line and the greeting", seen.startsWith(NOTICE), seen.slice(0, 80));
    const at = html.indexOf(NOTICE);
    const tag = html.slice(html.lastIndexOf("<p", at), at);
    check("HTML: bold, at 16px (12 point)", /font-size:16px/.test(tag) && /font-weight:700/.test(tag), tag);
    check("it points at a section 5 that exists", text.includes(`\n\n5. ${HEADING}\n\n`));
  }

  console.log("Every item the agreement covers is there for the sample block");
  {
    // Each entry: what s. 28 (2) asks for, and the words that carry it.
    const items: [string, string[]][] = [
      ["the consumer's name", ["Account holder, who pays: Dana Reyes, dana@example.com."]],
      ["the players", ["Players: Maya Reyes and Leo Reyes."]],
      ["the supplier's name, and the name the programs run under", ["Supplier: Sina Kassaian,", "Tennis Bootcamp is the name of Sina Kassaian's coaching programs and website."]],
      ["the supplier's phone, address and email", [SUPPLIER.phone, SUPPLIER.address, "info@tennisbootcamp.ca"]],
      ["who offered and concluded it", ["offered and concluded through the Tennis Bootcamp website for the supplier, Sina Kassaian."]],
      ["the date it was entered into", ["Agreement date: December 8, 2026."]],
      ["what is supplied", ["Beginner Junior Bootcamp: 6 group classes, with tennis and fitness in every class."]],
      [
        "every class date, with its day and time",
        [
          "Saturday, January 16, 2027, 12–1pm",
          "Saturday, January 23, 2027, 12–1pm",
          "Saturday, January 30, 2027, 12–1pm",
          "Saturday, February 6, 2027, 12–1pm",
          "Saturday, February 13, 2027, 12–1pm",
          "Saturday, February 20, 2027, 12–1pm",
        ],
      ],
      ["when it starts and ends", ["The agreement starts on Saturday, January 16, 2027 and ends on Saturday, February 20, 2027."]],
      ["where, as the site shows it", ["Where: To be announced. We'll confirm it before your first class."]],
      ["the group's size", ["Group size: up to 6 players."]],
      ["the itemized price", [`Program price: ${SEAT} a player for 6 classes. 2 players: $420.`, "Assessment credit: −$20."]],
      ["the total, and the currency", ["Total you pay us: $400.", "3. Price and payment (Canadian dollars)"]],
      ["how it is paid", ["How you pay: by Interac e-transfer to pay@example.com."]],
      ["the two-payment option and its cost", ["two equal monthly payments of $200 at no extra cost", "The total is the same either way."]],
      ["the 10-day cancellation", ["First 10 days, no reason needed: you can cancel for any reason and get a full refund, with no fee of any kind.", "the later of two dates: the day you receive this agreement, and the day of your cohort's first session."]],
      ["the minimum to run", ["it runs once at least 3 players have paid.", "a full refund, or your payment moved to another cohort."]],
      ["the make-up window, with its end date", ["the 2 weeks after its last class, up to Saturday, March 6, 2027."]],
      ["what a session that is not available becomes", ["Each cancelled session the window can't hold becomes a $35 credit on your account."]],
      ["no renewal", ["this agreement doesn't renew or extend."]],
      ["the signatures", ["you ticked the box and typed your name, Dana Reyes, as your signature.", "Signed for the supplier: Sina Kassaian, December 8, 2026."]],
      ["the policies and the waiver, by link", ["/legal/refund-policy", "/legal/waiver"]],
      ["keep this email", ["Keep this email. It is your written copy of the agreement."]],
    ];
    for (const [what, needles] of items) {
      check(`plain text and HTML: ${what}`, needles.every((n) => text.includes(n) && seen.includes(n.replace(/\s+/g, " "))), needles.find((n) => !text.includes(n) || !seen.includes(n)));
    }
    check("the sections come in the agreement's order", inOrder(text, NOTICE, "Hi Dana,", AGREEMENT_TITLE.toUpperCase(), "1. Who this is between", "2. What you're buying", "3. Price and payment", "4. Cancelling", `5. ${HEADING}`, "6. How this agreement is made", "See you on the court,"));
    check("the subject states the fact: the group and its dates", email.subject === "Your Tennis Bootcamp agreement: Beginner Junior Bootcamp, Jan 16 – Feb 20", email.subject);
    check("the policies link opens the policies page", /<a href="[^"]+\/legal\/refund-policy"/.test(html) && /<a href="[^"]+\/legal\/waiver"/.test(html));
    check("the supplier is named without a title", !/Program Coordinator|High Performance Coach/.test(text + html) && !("title" in sampleTerms().supplier));
    check("the sender and unsubscribe lines every player email carries, in the text and the HTML", text.endsWith(commercialFooterText("general")) && seen.includes(senderLine()) && seen.includes(unsubscribeLine("general")), text.slice(-260));
    check("the price states how many classes, and carries no per-class amount", sampleTerms().price.classes === 6 && !("perClass" in sampleTerms().price) && !/\beach\b/.test(text));
    const cardBlock = buildEnrollmentAgreementEmail(sampleTerms({ method: "card" })).text;
    check("pay in two, on an e-transfer block: email before you pay", /To pay in two, email info@tennisbootcamp\.ca before you pay\./.test(text));
    check("pay in two, on a card block: the policies page's words, tell us when you enroll", /To pay in two, tell us at info@tennisbootcamp\.ca when you enroll\./.test(cardBlock) && !/before you pay/.test(cardBlock) && /Tell us at <EmailLink \/> when you\s+enroll/.test(read("src/app/legal/refund-policy/page.tsx")));
    check("the coach's block label is never shown", !(text + html).includes(BLOCK.label));
  }

  console.log("What does not apply is left out, and nothing is typed in code");
  {
    const one = buildEnrollmentAgreementEmail(sampleTerms({ players: ["Ana Reyes"], holderName: "Ana Reyes", guardianName: null, signedName: "Ana Reyes", creditCents: 0, method: "card" }));
    check("no credit, no credit line", !one.text.includes("Assessment credit") && one.text.includes(`Program price: ${SEAT} for 6 classes.`) && one.text.includes(`Total you pay us: ${SEAT}.`));
    check("one player reads \"Player\"", one.text.includes("Player: Ana Reyes.") && !one.text.includes("Players:"));
    check("a card group says card, and names no e-transfer", one.text.includes("How you pay: by card, in the checkout that opens from the sign-up page.") && !/e-transfer/i.test(one.text));
    check("no guardian line when the guardian is the account holder", !text.includes("Parent or guardian:"));
    const other = buildEnrollmentAgreementEmail(sampleTerms({ holderName: "Sam Reyes", guardianName: "Dana Reyes" }));
    check("a guardian who is someone else is named", other.text.includes("Account holder, who pays: Sam Reyes, dana@example.com.") && other.text.includes("Parent or guardian: Dana Reyes."));
    check("no club membership for a block with no club", !/membership/i.test(text));

    const savedFlag = process.env.NEXT_PUBLIC_CLUB_GUEST_OK;
    const atClub = { ...BLOCK, locationId: "Newtonbrook Tennis Club" };
    delete process.env.NEXT_PUBLIC_CLUB_GUEST_OK;
    check("a club group while the club asks nothing: no membership term", sampleTerms({ cohort: atClub }).membershipLine === null);
    process.env.NEXT_PUBLIC_CLUB_GUEST_OK = "false";
    const club = buildEnrollmentAgreementEmail(sampleTerms({ cohort: atClub }));
    check("a club group whose club asks for it: the club's own line, paid to the club", club.text.includes("Club membership: The club hosting us asks that every player on court holds a season membership") && club.text.includes("It is not part of our price and is never paid through us."));
    check("…and its place is the club", club.text.includes("Where: Newtonbrook Tennis Club, North York, Toronto."));
    check("…and a block somewhere else still has none", sampleTerms({ cohort: { ...BLOCK, locationId: "Maple Court Dome" } }).membershipLine === null);
    if (savedFlag === undefined) delete process.env.NEXT_PUBLIC_CLUB_GUEST_OK;
    else process.env.NEXT_PUBLIC_CLUB_GUEST_OK = savedFlag;

    const business = code("src/content/business.ts");
    check("the phone is a server setting, read at call time", /process\.env\.BUSINESS_PHONE/.test(business) && !/\d{3}[-.\s]\d{3}[-.\s]\d{4}/.test(read("src/content/business.ts")));
    const sources = ["src/lib/agreementTerms.ts", "src/lib/agreementSend.ts", "src/lib/emailBodies.ts", "src/lib/email.ts"].map(read).join("\n");
    check("no address or phone number is typed into the agreement's code", !/\d{3}[-.\s]\d{3}[-.\s]\d{4}/.test(sources) && !/\b[A-Z]\d[A-Z] ?\d[A-Z]\d\b/.test(sources));
    const saved = { a: process.env.BUSINESS_MAILING_ADDRESS, p: process.env.BUSINESS_PHONE };
    process.env.BUSINESS_MAILING_ADDRESS = "  1 Test Road  ";
    process.env.BUSINESS_PHONE = " 555-0100 ";
    check("both settings are read trimmed", mailingAddress() === "1 Test Road" && businessPhone() === "555-0100");
    if (saved.a === undefined) delete process.env.BUSINESS_MAILING_ADDRESS; else process.env.BUSINESS_MAILING_ADDRESS = saved.a;
    if (saved.p === undefined) delete process.env.BUSINESS_PHONE; else process.env.BUSINESS_PHONE = saved.p;
  }

  console.log("The block's own numbers: make-up window and per-class credit");
  {
    const slots = BLOCK.sessions;
    const end = makeupWindowEnd({ startDate: BLOCK.startDate, weeks: BLOCK.weeks, slots, makeupMaxWeeks: MAKEUP_WEEKS_DEFAULT });
    check("with no cap of its own, the policies' default", blockMakeupWeeks(BLOCK) === MAKEUP_WEEKS_DEFAULT && blockMakeupWeeks({ makeupMaxWeeks: null }) === MAKEUP_WEEKS_DEFAULT);
    check("the window ends that many weeks after the last class", end === "2027-03-06", end);
    // The same date planMakeup turns a cancellation into a credit past.
    const plan = (cancelledDate: string, sessions: { date: string; start: string; status: string }[]) =>
      planMakeup({ cancelledDate, cancelledStart: "12:00", cancelledEnd: "13:00", startDate: BLOCK.startDate, weeks: BLOCK.weeks, makeupMaxWeeks: MAKEUP_WEEKS_DEFAULT, slots, sessions });
    const lastDay = plan("2027-02-27", [{ date: "2027-02-27", start: "12:00", status: "cancelled" }]);
    const past = plan("2027-03-06", [{ date: "2027-03-06", start: "12:00", status: "cancelled" }]);
    check("a make-up may land on the date the agreement states", lastDay.ok === true && lastDay.date === end, lastDay);
    check("…and one past it becomes a credit, at the same date", past.ok === false && past.capDate === end, past);
    check("the two cancellation paths read the block's weeks through the same helper", (code("src/lib/cohortActions.ts").match(/makeupMaxWeeks: blockMakeupWeeks\(cohort\)/g) ?? []).length === 2 && !/makeupMaxWeeks \?\? 2/.test(code("src/lib/cohortActions.ts")));

    const capped = sampleTerms({ cohort: { ...BLOCK, makeupMaxWeeks: 1 } });
    check("a block with its own cap states its own window", capped.cancelling.makeupWeeks === 1 && buildEnrollmentAgreementEmail(capped).text.includes("the 1 week after its last class, up to Saturday, February 27, 2027."));
    const none = buildEnrollmentAgreementEmail(sampleTerms({ cohort: { ...BLOCK, makeupMaxWeeks: 0 } }));
    check("a block with no window says so plainly", none.text.includes("This cohort has no make-up window, so each session we cancel becomes a $35 credit on your account."));

    // A block priced differently from the planned groups: its own figure.
    const own = buildEnrollmentAgreementEmail(sampleTerms({ cohort: { ...BLOCK, priceCents: 32000, weeks: 8 }, creditCents: 0 }));
    check("the credit for a cancelled session is the block's own per-class price", own.text.includes("becomes a $40 credit on your account") && own.text.includes("for 8 classes.") && !/\beach\b/.test(own.text));
    check("…never the planned groups' session price when the block's differs", SESSION_PRICE !== 40 && !own.text.includes(`$${SESSION_PRICE} credit`));
    check("the agreement's code names no session price or cohort length", !/SESSION_PRICE|COHORT_WEEKS|COHORT_TOTAL/.test(code("src/lib/agreementTerms.ts")));
    check("the credit is never more than the price", sampleTerms({ players: ["Ana Reyes"], creditCents: 99999 }).price.totalCents === 0 && sampleTerms({ players: ["Ana Reyes"], creditCents: 99999 }).price.creditCents === 21000);
    check("the 10 days are the policies' setting", sampleTerms().cancelling.coolingOffDays === COOLING_OFF_DAYS);
  }

  console.log("Typed names are escaped, as in every email");
  {
    const evil = '<img src=x onerror="alert(1)">';
    const risky = buildEnrollmentAgreementEmail(
      sampleTerms({
        cohort: { ...BLOCK, locationId: `Dome ${evil}` },
        players: [`Maya ${evil}`, "Leo & Co <b>"],
        holderName: `Dana ${evil}`,
        holderEmail: 'dana"@example.com',
        guardianName: `Guardian ${evil}`,
        signedName: `Signed ${evil}`,
        supplier: { address: `1 Road ${evil}`, phone: `555 ${evil}` },
      })
    );
    check("no typed tag reaches the HTML", !risky.html.includes("<img") && !risky.html.includes("<b>") && !risky.html.includes('onerror="'));
    check("each typed value shows as text", (risky.html.match(/&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/g) ?? []).length >= 6 && risky.html.includes("Leo &amp; Co &lt;b&gt;"));
    check("the plain text keeps them as typed", risky.text.includes(`Maya ${evil}`) && risky.text.includes(`typed your name, Signed ${evil}`));
    const broken = buildEnrollmentAgreementEmail(sampleTerms({ cohort: { ...BLOCK, programId: "bootcamps" }, holderName: "Dana\r\nBcc: x@example.com" }));
    check("the subject is one line", !/[\r\n]/.test(broken.subject));
    check("the greeting uses the holder's first name only", risky.text.includes("Hi Dana,"));
  }

  console.log("One send per sign-up, recorded once");
  const calls: { to: string; terms: AgreementTerms }[] = [];
  let refuse = false;
  let configured = true;
  const deps: AgreementDeps = {
    emailConfigured: () => configured,
    send: async (params) => {
      calls.push(params);
      if (!configured) return "skipped";
      if (refuse) throw new Error("refused by the stand-in");
      return "sent";
    },
    claim: claimAgreementSend,
    settle: settleAgreementSend,
  };
  const ensure = (terms: AgreementTerms = sampleTerms()) => quiet(() => ensureEnrollmentAgreement({ cohort: BLOCK, to: "dana@example.com", terms }, deps));
  const records = () => rowsOf("payment_flags").filter((r) => r.kind === AGREEMENT_SENT_KIND);
  {
    setTables({ payment_flags: [] });
    setFlagsMigrated(true);
    const first = await ensure();
    check("the first sign-up sends it", first.status === "sent" && calls.length === 1 && calls[0].to === "dana@example.com");
    check("the accepted send is recorded once, by kind and ref", records().length === 1 && records()[0].detail === "accepted" && records()[0].ref === agreementRef(BLOCK, sampleTerms()));
    check("the record is closed and names no cohort, so it never shows under \"Needs a look\"", records()[0].resolved_at != null && records()[0].cohort_id == null && (await listOpenPaymentFlags(BLOCK.id)).length === 0);
    check("the record keeps no name and no term in the clear", records()[0].player_name == null && !/Reyes|Maya|Leo/.test(String(records()[0].ref)));
    const again = await ensure();
    const third = await ensure();
    check("the same sign-up again sends nothing", again.status === "already" && third.status === "already" && calls.length === 1);
    check("…whatever the order the players are sent in, or the case of the address", (await ensure(sampleTerms({ players: ["Leo Reyes", "Maya  Reyes"], holderEmail: "Dana@Example.com" }))).status === "already" && calls.length === 1);
    check("…and whichever way the family pays", (await ensure(sampleTerms({ method: "card" }))).status === "already" && calls.length === 1);
    check("a corrected signature is a new agreement", agreementSignupKey(BLOCK, sampleTerms({ signedName: "Dana A. Reyes" })) !== agreementSignupKey(BLOCK, sampleTerms()));
    check("so is a corrected account holder's name", agreementSignupKey(BLOCK, sampleTerms({ holderName: "Dan Reyes" })) !== agreementSignupKey(BLOCK, sampleTerms()));
    check("…but not its case or spacing", agreementSignupKey(BLOCK, sampleTerms({ signedName: "dana  reyes", holderName: " DANA REYES " })) === agreementSignupKey(BLOCK, sampleTerms()));
    check("…on a later day too", agreementSignupKey(BLOCK, sampleTerms({ now: new Date("2026-12-20T15:00:00Z") })) === agreementSignupKey(BLOCK, sampleTerms()));

    const sibling = await ensure(sampleTerms({ players: ["Ana Reyes"], creditCents: 0 }));
    check("another player is another sign-up: its own agreement", sibling.status === "sent" && calls.length === 2 && records().length === 2);
    const moved = await ensure(sampleTerms({ cohort: { ...BLOCK, startDate: "2027-01-23" } }));
    check("changed dates are a new agreement: the first would no longer be true", moved.status === "sent" && calls.length === 3);
    const dearer = await ensure(sampleTerms({ creditCents: 0 }));
    check("so is a changed total", dearer.status === "sent" && calls.length === 4);
  }

  console.log("A refused send holds the payment step, and \"Try again\" can send");
  {
    setTables({ payment_flags: [] });
    calls.length = 0;
    refuse = true;
    const held = await ensure();
    check("refused: held, with nothing recorded as accepted", held.status === "held" && held.reason === "refused" && calls.length === 1 && records().every((r) => r.detail !== "accepted"));
    const heldAgain = await ensure();
    check("refused again: held again, and tried again", heldAgain.status === "held" && calls.length === 2);
    refuse = false;
    const sent = await ensure();
    check("accepted on the next try: sent, and recorded", sent.status === "sent" && calls.length === 3 && records().length === 1 && records()[0].detail === "accepted");
    check("…and never again after that", (await ensure()).status === "already" && calls.length === 3);

    // Two requests at the same moment: one sends, the other waits.
    setTables({ payment_flags: [] });
    calls.length = 0;
    const ref = agreementRef(BLOCK, sampleTerms());
    check("the first request takes the claim", (await claimAgreementSend({ ref, email: "dana@example.com" })) === "mine");
    const second = await ensure();
    check("a second request meanwhile sends nothing and holds", second.status === "held" && second.reason === "busy" && calls.length === 0);
    await settleAgreementSend(ref, "accepted");
    check("once the first is accepted the second goes on without sending", (await ensure()).status === "already" && calls.length === 0);

    // A request that died mid-send leaves "sending": taken over after two minutes.
    setTables({ payment_flags: [] });
    const then = new Date("2026-12-08T15:00:00Z");
    await claimAgreementSend({ ref, email: "dana@example.com", now: then });
    rowsOf("payment_flags")[0].created_at = then.toISOString();
    check("inside two minutes it still waits", (await claimAgreementSend({ ref, email: "dana@example.com", now: new Date(then.getTime() + AGREEMENT_CLAIM_STALE_MS - 1000) })) === "busy");
    check("after two minutes the next request takes it over", (await claimAgreementSend({ ref, email: "dana@example.com", now: new Date(then.getTime() + AGREEMENT_CLAIM_STALE_MS + 1000) })) === "mine");
    check("…and only one request does", (await claimAgreementSend({ ref, email: "dana@example.com", now: new Date(then.getTime() + AGREEMENT_CLAIM_STALE_MS + 2000) })) === "busy" && records().length === 1);

    // A send that never answers: given up after the time allowed, as refused.
    setTables({ payment_flags: [] });
    const started = Date.now();
    const stuck = await quiet(() =>
      ensureEnrollmentAgreement(
        { cohort: BLOCK, to: "dana@example.com", terms: sampleTerms() },
        { ...deps, send: () => new Promise<"sent">(() => {}), timeoutMs: 40 }
      )
    );
    check("a send that never answers is given up and counts as refused", stuck.status === "held" && stuck.reason === "refused" && Date.now() - started < 5000, stuck);
    check("…its claim released, so \"Try again\" can send", records().every((r) => r.detail !== "accepted" && r.detail !== "sending") && (await ensure()).status === "sent");
    check("the time allowed is 10 seconds, in the agreement's own module", AGREEMENT_SEND_TIMEOUT_MS === 10_000 && code("src/lib/agreementSend.ts").includes("deps.timeoutMs ?? AGREEMENT_SEND_TIMEOUT_MS") && !/setTimeout|AbortSignal|timeout/i.test(code("src/lib/email.ts").slice(code("src/lib/email.ts").indexOf("async function deliver("), code("src/lib/email.ts").indexOf("async function deliver(") + 900)));
    // An email the day's budget has no room for is not sent.
    setTables({ payment_flags: [] });
    calls.length = 0;
    const over = await ensureEnrollmentAgreement({ cohort: BLOCK, to: "dana@example.com", terms: sampleTerms(), countSend: async () => false }, deps);
    check("over the day's email budget: held, nothing sent, the claim released", over.status === "held" && over.reason === "limit" && calls.length === 0 && records().every((r) => r.detail === "released"), records());
    let counted = 0;
    const within = await ensureEnrollmentAgreement({ cohort: BLOCK, to: "dana@example.com", terms: sampleTerms(), countSend: async () => (counted++, true) }, deps);
    const repeat = await ensureEnrollmentAgreement({ cohort: BLOCK, to: "dana@example.com", terms: sampleTerms(), countSend: async () => (counted++, true) }, deps);
    check("an email is counted only when one goes", within.status === "sent" && repeat.status === "already" && counted === 1);

    // Before migration 0015 nothing can be recorded: sent rather than never.
    setTables({});
    setFlagsMigrated(false);
    calls.length = 0;
    const unrecorded = await ensure();
    check("with no flags table the agreement still goes before payment", unrecorded.status === "sent" && calls.length === 1);
    setFlagsMigrated(true);
  }

  console.log("A missing address or phone holds the payment step");
  {
    setTables({ payment_flags: [] });
    calls.length = 0;
    const noAddress = await ensure(sampleTerms({ supplier: { address: "", phone: SUPPLIER.phone } }));
    const noPhone = await ensure(sampleTerms({ supplier: { address: SUPPLIER.address, phone: "  " } }));
    check("no address: held, nothing sent, nothing recorded", noAddress.status === "held" && noAddress.reason === "settings" && calls.length === 0 && records().length === 0);
    check("no phone: held, nothing sent, nothing recorded", noPhone.status === "held" && noPhone.reason === "settings" && calls.length === 0);
    check("no address to send to: held", (await quiet(() => ensureEnrollmentAgreement({ cohort: BLOCK, to: " ", terms: sampleTerms() }, deps))).status === "held" && calls.length === 0);

    const saved = { a: process.env.BUSINESS_MAILING_ADDRESS, p: process.env.BUSINESS_PHONE };
    const on = { emailConfigured: () => true };
    delete process.env.BUSINESS_MAILING_ADDRESS;
    delete process.env.BUSINESS_PHONE;
    check("the routes' early look: both unset, held", agreementSettingsMissing(on));
    process.env.BUSINESS_MAILING_ADDRESS = "1 Test Road";
    check("…the phone alone unset, held", agreementSettingsMissing(on));
    process.env.BUSINESS_PHONE = "555-0100";
    check("…both set, not held", !agreementSettingsMissing(on));
    delete process.env.BUSINESS_MAILING_ADDRESS;
    check("…the address alone unset, held", agreementSettingsMissing(on));
    check("with no email key the settings hold nothing (local)", !agreementSettingsMissing({ emailConfigured: () => false }));
    if (saved.a === undefined) delete process.env.BUSINESS_MAILING_ADDRESS; else process.env.BUSINESS_MAILING_ADDRESS = saved.a;
    if (saved.p === undefined) delete process.env.BUSINESS_PHONE; else process.env.BUSINESS_PHONE = saved.p;

    const res = agreementHeldResponse();
    const body = (await res.json()) as { error?: string; agreementHeld?: boolean };
    check("the held answer: 503, the plain line, and the flag the page reads", res.status === 503 && body.error === AGREEMENT_HELD_LINE && body.agreementHeld === true);
    check("the line says what happened and the way out, with the human fallback", AGREEMENT_HELD_LINE === "Your agreement email didn't go through, and it has to reach you before you pay. Try again in a minute, or email info@tennisbootcamp.ca.");
    check("the button reads \"Try again\"", AGREEMENT_RETRY_LABEL === "Try again");
    const busyRes = agreementHeldResponse("busy");
    const busy = (await busyRes.json()) as { error?: string; agreementHeld?: boolean; agreementBusy?: boolean };
    check("while another request is sending it, the answer says the email is on its way", busyRes.status === 503 && busy.agreementHeld === true && busy.agreementBusy === true && busy.error === AGREEMENT_BUSY_LINE && AGREEMENT_BUSY_LINE === "Your agreement email is on its way. Try again in a minute, or email info@tennisbootcamp.ca.");
    check("where nothing is held, the step's lead line says so", AGREEMENT_HELD_LEAD === "Your spot isn't held yet. Payment opens once your agreement email reaches you.");
  }

  console.log("With no email key (local) the email is skipped and the flow goes on");
  {
    setTables({ payment_flags: [] });
    calls.length = 0;
    configured = false;
    const skipped = await ensure(sampleTerms({ supplier: { address: "", phone: "" } }));
    check("skipped, not held, and nothing recorded", skipped.status === "skipped" && records().length === 0);
    configured = true;
    // The real send, with no key (stub-seat-db.ts removed it): it logs and answers "skipped".
    const logged: string[] = [];
    console.log = (...args: unknown[]) => void logged.push(args.join(" "));
    const answer = await sendEnrollmentAgreementEmail({ to: "dana@example.com", terms: sampleTerms() });
    console.log = loud.log;
    check("the send itself logs that the agreement email was skipped, as a fixed label", answer === "skipped" && logged.length === 1 && logged[0] === "[STUB EMAIL — set RESEND_API_KEY] An agreement email was skipped.");
    check("…with no address, link, name or subject in it", !/@|https?:|Dana|Reyes|Bootcamp agreement/.test(logged[0]));
    const logLines = [...code("src/lib/agreementSend.ts").matchAll(/console\.(log|warn|error)\((.*)\);$/gm), ...code("src/lib/agreementNames.ts").matchAll(/console\.(log|warn|error)\((.*)\);$/gm)].map((m) => m[2]);
    check("every log line of the agreement's own modules carries an error's name or code only", logLines.length >= 5 && logLines.every((l) => /^"[^"]*"$/.test(l.trim()) || /^"[^"]*", (err instanceof Error \? err\.name : typeof err|error\.code \?\? "unknown"|failure)$/.test(l.trim())) && code("src/lib/agreementSend.ts").includes('return error ? (error.code ?? "unknown") : null;') && code("src/lib/agreementSend.ts").includes("return err instanceof Error ? err.name : typeof err;") && (code("src/lib/agreementSend.ts").match(/failure = /g) ?? []).length === 2 && code("src/lib/agreementSend.ts").includes("let failure = await close(detail);") && code("src/lib/agreementSend.ts").includes("failure = await close(outcome);"), logLines);
    check("a refused send throws, so it can never read as accepted", /const message = \{ to: params\.to, \.\.\.email, replyTo: CONTACT_EMAIL \};\s*await deliver\(message, \{ idempotencyKey: agreementIdempotencyKey\(message\) \}\);\s*return \{ status: "sent", subject: message\.subject, text: message\.text \};/.test(code("src/lib/email.ts")));
  }

  console.log("No payment details or checkout before an accepted send");
  {
    const ET = code("src/app/api/enroll/etransfer/route.ts");
    const CO = code("src/app/api/checkout/route.ts");
    const EN = code("src/app/api/enroll/route.ts");
    const held = 'if (agreement.status === "held")';

    check(
      "e-transfer: the agreement step runs before the hold, any invite row, any email, the Sheet and the answer with the details",
      inOrder(ET, "const quoted = await quoteAll();", "const agreement = await agreementFor(quoted);", held, "return agreementHeldResponse(agreement.reason);", "holdSeatsForPayment(", "prepareEtransferSeat({", "await recordEtransferIntent({", "saveEnrollmentToSupabase(", "setEnrollmentStatusByEmail(", "recipientEmail:")
    );
    check("e-transfer: held gives the try back and has held or written nothing", inOrder(ET, held, "await ticket.release();", "return agreementHeldResponse(agreement.reason);", "if (agreementOnly)", "readOwnLiveHolds("));
    const stage = ET.slice(ET.indexOf("if (agreementOnly)"), ET.indexOf("readOwnLiveHolds("));
    check("e-transfer: the page's first call answers that the agreement went, and nothing about paying", stage.includes("agreement: agreement.status,") && stage.includes("paidPlayers: quoted.tally.paidPlayers,") && stage.includes("dueCents: quoted.tally.dueCents,") && !/recipientEmail|memo|amountCents/.test(stage));
    // The order itself is run, request by request, in test-agreement-route.ts.
    check("e-transfer: an amount that differs from the agreement's sends a corrected one before any row, hold link or email", inOrder(ET, "holdSeatsForPayment(", "const settledQuote = await quoteAll();", "settledQuote.stated !== quoted.stated", "await agreementFor(settledQuote)", 'if (corrected.status === "held") {', "await undoBeforeRecording();", "return agreementHeldResponse(corrected.reason);", "prepareEtransferSeat({", "await recordEtransferIntent({", "linkSeatHold(holdId", "setEnrollmentStatusByEmail("));
    check("e-transfer: the agreement's amount is the one function the record uses", !ET.includes("etransferAgreementCreditCents") && !code("src/lib/agreementSend.ts").includes("creditsForSeats") && inOrder(code("src/lib/cohortActions.ts"), "export async function quoteEtransferIntent(", "await etransferSeatCredit(seat, params", "export async function prepareEtransferSeat(", "etransferSeatCredit(found.seat, params)"));
    check("e-transfer: the agreement step counts one agreement and no try of the form's", ET.includes("? await checkAgreementLimit(req, String(enrollmentMeta.contactEmail))") && ET.includes(': await checkSubmissionLimit(req, "etransfer", String(enrollmentMeta.contactEmail), sent.length);'));
    check("e-transfer: the email goes to the account holder's address, with the block's terms", /to: String\(enrollmentMeta\.contactEmail\)\.trim\(\)/.test(ET) && /routeAgreementTerms\(\{\s*cohort,/.test(ET));

    check(
      "card: the agreement step runs after the $20s are final and before any row or the checkout",
      inOrder(CO, "holdSeatsForPayment(", "const credits = decided.flatMap(", "await ensureEnrollmentAgreement({", held, "return agreementHeldResponse(agreement.reason);", "saveEnrollmentToSupabase(", "createCheckoutSession(", "sessionUrl:")
    );
    const coHeld = CO.slice(CO.indexOf(held), CO.indexOf("enrollReturnUrls("));
    check("card: held gives the seats and the try back, as any failure before payment does", inOrder(coHeld, "heldSeatIds = [];", "await giveBackSeatHolds(taken, priorHolds, tiedInviteIds);", "await ticket.release();", "return agreementHeldResponse(agreement.reason);"));
    check("card: the one name rule runs first, then the names the agreement states are cleaned", inOrder(CO, "const nameRefused = namesRefusal(signupTypedNames(enrollmentMeta));", "checkSubmissionLimit(", "const named = agreementNames({", "if (!named.ok) {", "await ticket.release();", "holdSeatsForPayment(", "players: names.players,", "signedName: names.signedName,"));
    check("card: the total in the agreement is the price less this checkout's own $20s", /creditCents: credits\.reduce\(\(sum, c\) => sum \+ Math\.min\(c\.cents, seatCents\), 0\)/.test(CO));

    for (const [name, src, work] of [
      ["e-transfer", ET, ["readEnrollmentSheet(", "holdSeatsForPayment(", "recordEtransferIntent("]],
      ["card", CO, ["rowsWithoutProof(", "readEnrollmentSheet(", "holdSeatsForPayment(", "createCheckoutSession("]],
    ] as const) {
      check(`${name}: a missing address or phone holds the step before any hold or row`, inOrder(src, "if (agreementSettingsMissing()) {", "await ticket.release();", 'return agreementHeldResponse("settings");', ...work));
    }

    console.log("No agreement without the family's tick");
    const refusal = "if (!consent.consentAgreedAt) {";
    const answer400 = "return NextResponse.json({ error: FIELD_MESSAGES.consentMissing }, { status: 400 });";
    for (const [name, src, work] of [
      ["/api/enroll", EN, ["new google.auth.JWT(", "values.append(", "settleGuestSubmission("]],
      ["/api/checkout", CO, ["readEnrollmentSheet(", "holdSeatsForPayment(", "ensureEnrollmentAgreement(", "saveEnrollmentToSupabase(", "createCheckoutSession("]],
      ["/api/enroll/etransfer", ET, ["readEnrollmentSheet(", "agreementFor(quoted)", "holdSeatsForPayment(", "await recordEtransferIntent({", "saveEnrollmentToSupabase("]],
    ] as const) {
      check(`${name}: no consent is a 400 with the page's line, the try given back, before any row, hold, email or Stripe call`, inOrder(src, "consentKept(", refusal, "await ticket.release();", answer400, ...work));
    }
    check("the line is the page's own", FIELD_MESSAGES.consentMissing === "Tick the box to agree before you continue." && read("src/app/enroll/[cohortId]/EnrollWizard.tsx").includes("FIELD_MESSAGES.consentMissing"));
    check("no tick records no consent", consentKept({}).consentAgreedAt === undefined && consentKept({ consentAgreed: false }).consentAgreedAt === undefined && consentKept(null).consentAgreedAt === undefined && consentKept({ consentAgreed: "true" }).consentAgreedAt === undefined);
    check("the page's tick does", typeof consentKept({ consentAgreed: true }).consentAgreedAt === "string");
    const wizard = code("src/app/enroll/[cohortId]/EnrollWizard.tsx");
    check("the page always sends the tick it checked on its agreement step", (wizard.match(/consentAgreed: form\.consentChecked/g) ?? []).length === 2 && wizard.includes("if (!form.consentChecked) out.push({ id: FIELD_IDS.consent, message: FIELD_MESSAGES.consentMissing })"));
  }

  console.log("The sign-up page: the details wait for the agreement");
  {
    const wizard = code("src/app/enroll/[cohortId]/EnrollWizard.tsx");
    check("the e-transfer step shows its details only once the agreement was accepted for this sign-up", /\{step === 4 && etransfer && agreementReady && \(\s*<EtransferStep/.test(wizard) && (wizard.match(/<EtransferStep\b/g) ?? []).length === 1);
    check("accepted means the route answered for the sign-up as it stands, and nothing has held it since", wizard.includes("const agreementReady = agreement?.key === signupKey && !agreementHold;"));
    check("the page asks the route for the agreement before it shows the step's details", inOrder(wizard, "async function continueToEtransfer()", "await saveEnrollment();", "await emailAgreement()") && /stage: "agreement"/.test(wizard));
    const asking = wizard.slice(wizard.indexOf("async function emailAgreement()"), wizard.indexOf("async function sendEtransfer()"));
    const continuing = wizard.slice(wizard.indexOf("async function continueToEtransfer()"), wizard.indexOf("async function emailAgreement()"));
    check("an agreement call that fails holds the step: it never reads as an e-transfer that could not be recorded", asking.includes('if (!res.ok) throw new Error("agreement-held");') && !asking.includes('new Error("etransfer")') && continuing.includes('throw msg.startsWith("refused:") || msg.startsWith("agreement-") ? err : new Error("agreement-held");'));
    check("held, the step's lead line is the true one; the subtitle stays everywhere else", wizard.includes("{nothingDue ? null : etransferStepSubtitle({ step, agreementReady, subtitles: STEP_SUBTITLES })}"));
    check("a second tab's answer shows that the email is on its way, with \"Try again\"", inOrder(wizard, "body?.agreementHeld === true", 'body.agreementBusy === true ? "agreement-busy" : "agreement-held"') && wizard.includes('setAgreementBusy(msg === "agreement-busy");') && wizard.includes("{agreementHold && <FormAlert>{agreementBusy ? AGREEMENT_BUSY_LINE : AGREEMENT_HELD_LINE}</FormAlert>}"));
    check("the amount the step shows is the agreement's own", wizard.includes("settled?.key === signupKey ? settled.answer : agreement?.key === signupKey ? agreement.due : null;") && wizard.includes("due: amountFromAnswer(answer, players.length),") && wizard.includes("if (msg.slice(\"refused:\".length) === ETRANSFER_AMOUNT_CHANGED_ERROR) setAgreement(null);"));
    check("a held answer shows the line with \"Try again\", and the next try asks again", inOrder(wizard, "body?.agreementHeld === true", '"agreement-held"') && inOrder(wizard, 'msg === "agreement-held" || msg === "agreement-busy"', "setAgreementHold(true);", "setAgreement(null);") && wizard.includes("AGREEMENT_HELD_LINE}</FormAlert>}") && wizard.includes("ctaLabel = AGREEMENT_RETRY_LABEL;"));
    check("held on the e-transfer step, the button sends the agreement again, never \"I've sent it\"", inOrder(wizard, "else if (step === ETRANSFER_STEPS - 1 && !agreementReady) void continueToEtransfer();", "else if (step === ETRANSFER_STEPS - 1) void sendEtransfer();"));
    check("the step says the agreement was emailed only when one was", wizard.includes("agreementLine={agreement?.emailed ? AGREEMENT_EMAILED_LINE : null}") && wizard.includes('answer?.agreement === "sent" || answer?.agreement === "already"'));
    check("a card group's last step says what the button does first", wizard.includes("{!etransfer && <>{AGREEMENT_BEFORE_PAYMENT_LINE} </>}"));
    check("the new lines", AGREEMENT_EMAILED_LINE === `We emailed your written agreement. Your ${COOLING_OFF_DAYS} days to cancel run from the day you got it, or from your first class if that comes later.` && AGREEMENT_BEFORE_PAYMENT_LINE === "We email your written agreement before payment opens.");
    check("the page after shows the line with the details the step carried", read("src/components/enroll/EtransferDetails.tsx").includes("{details.agreementEmailed && <p") && wizard.includes("agreement?.emailed ? { ...due, agreementEmailed: true } : due"));
    const carried = { amount: "$400", breakdown: null, recipientEmail: "pay@example.com", memo: "Maya + Leo" };
    check("the carried flag is read strictly", parseEtransferDetails(JSON.stringify({ ...carried, agreementEmailed: true }))?.agreementEmailed === true && parseEtransferDetails(JSON.stringify({ ...carried, agreementEmailed: "yes" }))?.agreementEmailed === undefined && parseEtransferDetails(JSON.stringify(carried))?.agreementEmailed === undefined);
  }

  if (failed > 0) {
    console.error(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll agreement email checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
