// Run: npx tsx src/scripts/test-name-refusals.ts   (also part of `npm test`)
//
// Backlog #83: a typed name is refused when it is not text, is over 120
// characters, or carries a web address. Each route that takes a typed name
// answers real requests here, at every place it takes one: the quiz, the
// three sign-up routes, the booking form, the account's players and the
// profile. So a route that checks one value and keeps another is caught
// whatever its code looks like. A name sent as a list is the case that got
// through once: the check passed over it, and the route made text of it.
//
// Nothing leaves this process. Stand-ins answer for Supabase and note each
// write instead of keeping it, the keys of every outside service are cleared
// first, and a network call or a write for a refused name fails the test.
// Sample names only.

import "./stub-server-only";
import { setSignupReads, signupWrites } from "./stub-signup-reads";
import { NextRequest } from "next/server";
import { FILL_TIME_FIELD, HONEYPOT_FIELD, MIN_FILL_TIME_MS } from "../lib/botCheck";
import { FIELD_MESSAGES } from "../lib/formValidation";
import { PARTICIPANT_NAME_MAX } from "../lib/participantInput";

for (const key of Object.keys(process.env)) {
  if (/^(GOOGLE_|RESEND_|MAILERLITE_|STRIPE_|ETRANSFER_)/.test(key)) delete process.env[key];
}
const calls: string[] = [];
globalThis.fetch = (async (input: unknown) => {
  calls.push(String(input));
  throw new Error("stand-in: no network in this test");
}) as typeof fetch;

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) failed++;
}

const loud = { log: console.log, warn: console.warn, error: console.error };
async function quiet<T>(run: () => Promise<T>): Promise<T> {
  console.log = console.warn = console.error = () => {};
  try {
    return await run();
  } finally {
    Object.assign(console, loud);
  }
}

type Answer = { status: number; error: unknown };
type Handler = (req: NextRequest) => Promise<Response>;
type Body = Record<string, unknown>;

const protection = { [HONEYPOT_FIELD]: "", [FILL_TIME_FIELD]: MIN_FILL_TIME_MS + 4000 };

async function ask(handler: Handler, method: "POST" | "PATCH", body: Body): Promise<Answer> {
  const res = await quiet(() =>
    handler(
      new NextRequest("http://localhost/api/test", {
        method,
        headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.5" },
        body: JSON.stringify(body),
      })
    )
  );
  const json = (await res.json().catch(() => ({}))) as { error?: unknown };
  return { status: res.status, error: json.error };
}

const quiz: Body = {
  ...protection,
  name: "Maya Chen",
  email: "maya@example.com",
  phone: "(416) 555-0199",
  who: "adult",
  level: "intermediate",
  ageBand: "adult",
  goals: [],
  programs: ["bootcamp"],
  availability: { days: { mon: ["eve"] }, v: 1 },
  participants: [],
  participantProfiles: {},
};

/** What the sign-up page types, for one adult; `over` replaces any of it. */
const signup = (over: Body): Body => ({
  contactEmail: "maya@example.com",
  contactPhone: "(416) 555-0199",
  accountName: "Maya Chen",
  participantName: "Maya Chen",
  participantDob: "1990-05-01",
  consentSignedName: "Maya Chen",
  consentAgreed: true,
  ...over,
});
/** Every place a sign-up takes a name. */
const SIGNUP_PLACES: { where: string; put: (name: unknown) => Body; listed?: boolean }[] = [
  { where: "the player's name, sent on its own", put: (name) => ({ participantName: name }) },
  { where: "the account holder's name", put: (name) => ({ accountName: name }) },
  { where: "the guardian's name", put: (name) => ({ guardianName: name }) },
  { where: "the signature", put: (name) => ({ consentSignedName: name }) },
  { where: "a listed player's name", put: (name) => ({ participants: [{ name, dob: "1990-05-01" }] }), listed: true },
];

async function main() {
  const intake = (await import("../app/api/intake/route")).POST as Handler;
  const enroll = (await import("../app/api/enroll/route")).POST as Handler;
  const checkout = (await import("../app/api/checkout/route")).POST as Handler;
  const etransfer = (await import("../app/api/enroll/etransfer/route")).POST as Handler;
  const book = (await import("../app/api/assessment/book/route")).POST as Handler;
  const players = await import("../app/api/participants/route");
  const profile = (await import("../app/api/profile/route")).POST as Handler;

  // `notText` is the line for a name that is not text: the sign-up routes
  // refuse a players list they cannot read before they weigh any name in it.
  const doors: { route: string; where: string; send: (name: unknown) => Promise<Answer>; notText: string; signedIn?: boolean }[] = [
    { route: "/api/intake", where: "the holder's name", send: (name) => ask(intake, "POST", { ...quiz, name }), notText: FIELD_MESSAGES.nameMissing },
    { route: "/api/intake", where: "an added player's name", send: (name) => ask(intake, "POST", { ...quiz, participants: [{ name, relationship: "child", ageBand: "junior" }] }), notText: FIELD_MESSAGES.nameMissing },
    { route: "/api/intake", where: "a name in a player's profile", send: (name) => ask(intake, "POST", { ...quiz, participantProfiles: { p1: { name } } }), notText: FIELD_MESSAGES.nameMissing },
    ...SIGNUP_PLACES.flatMap((place) => {
      const notText = place.listed ? FIELD_MESSAGES.playerNameMissing : FIELD_MESSAGES.nameMissing;
      return [
        { route: "/api/enroll", where: place.where, send: (name: unknown) => ask(enroll, "POST", { ...protection, cohortId: "c1", ...signup(place.put(name)) }), notText },
        { route: "/api/checkout", where: place.where, send: (name: unknown) => ask(checkout, "POST", { ...protection, cohortId: "c1", enrollmentRowNumber: 2, enrollmentMeta: signup(place.put(name)) }), notText },
        { route: "/api/enroll/etransfer", where: place.where, send: (name: unknown) => ask(etransfer, "POST", { ...protection, cohortId: "c1", enrollmentMeta: signup(place.put(name)) }), notText },
        // The page's first call, which emails the written agreement: the same rule, before any email.
        { route: "/api/enroll/etransfer, the agreement step", where: place.where, send: (name: unknown) => ask(etransfer, "POST", { ...protection, stage: "agreement", cohortId: "c1", enrollmentMeta: signup(place.put(name)) }), notText },
      ];
    }),
    { route: "/api/assessment/book", where: "the booker's name", send: (name) => ask(book, "POST", { ...protection, mode: "request", name, email: "maya@example.com" }), notText: FIELD_MESSAGES.nameMissing },
    { route: "/api/assessment/book", where: "the player's name", send: (name) => ask(book, "POST", { ...protection, mode: "request", name: "Maya Chen", email: "maya@example.com", participant: { name, relationship: "child" } }), notText: FIELD_MESSAGES.nameMissing },
    { route: "/api/participants", where: "a new player's name", send: (name) => ask(players.POST as Handler, "POST", { fullName: name, relationship: "child" }), notText: FIELD_MESSAGES.nameMissing, signedIn: true },
    { route: "/api/participants", where: "a player's new name", send: (name) => ask(players.PATCH as Handler, "PATCH", { id: "p1", fullName: name }), notText: FIELD_MESSAGES.nameMissing, signedIn: true },
    { route: "/api/profile", where: "the holder's name", send: (name) => ask(profile, "POST", { fullName: name }), notText: FIELD_MESSAGES.nameMissing, signedIn: true },
  ];

  const NOT_TEXT: unknown[] = [["www.example.com"], ["Maya Chen"], ["N".repeat(500)], [], 5, true, { name: "Maya Chen" }];
  const nameLines: unknown[] = [FIELD_MESSAGES.nameMissing, FIELD_MESSAGES.nameTooLong, FIELD_MESSAGES.nameWebAddress, FIELD_MESSAGES.playerNameMissing];

  for (const route of new Set(doors.map((d) => d.route))) {
    console.log(`\n${route}`);
    for (const door of doors.filter((d) => d.route === route)) {
      setSignupReads({ user: door.signedIn ? { id: "u1", email: "maya@example.com" } : null });
      const before = calls.length;
      const wrong: { sent: string; got: Answer }[] = [];
      const expect = async (sent: unknown, line: string) => {
        const got = await door.send(sent);
        if (got.status !== 400 || got.error !== line) wrong.push({ sent: String(JSON.stringify(sent)).slice(0, 40), got });
      };
      for (const sent of NOT_TEXT) await expect(sent, door.notText);
      await expect("Sam www.example.com", FIELD_MESSAGES.nameWebAddress);
      await expect("N".repeat(PARTICIPANT_NAME_MAX + 1), FIELD_MESSAGES.nameTooLong);
      check(`${door.where}: refused when it is not text, carries a web address or is too long, before any write or outside call`, wrong.length === 0 && calls.length === before && signupWrites.length === 0, { wrong, calls: calls.slice(before), writes: signupWrites.length });

      // The same request with a real name gets past the name check (it stops
      // later: there is no group, Sheet or database behind this test).
      const fine: Answer[] = [];
      for (const sent of ["J.R. O'Neil", "N".repeat(PARTICIPANT_NAME_MAX), undefined, null]) fine.push(await door.send(sent));
      check("…and a real name, the longest one, or none at all is not refused by it", fine.every((a) => !nameLines.includes(a.error)), fine);
    }
  }

  console.log("\nA kept name is saved whole, and a save that fails is never taken for a refused name");
  {
    const holder = { id: "u1", email: "maya@example.com" };
    const leo = { id: "p1", account_id: "u1", relationship: "child", full_name: "Leo Chen" };
    const longName = "N".repeat(118);
    setSignupReads({ user: holder, tables: { participants: [leo] } });
    const renamed = await ask(players.PATCH as Handler, "PATCH", { id: "p1", fullName: `${" ".repeat(8)}${longName}` });
    const kept = signupWrites.find((w) => w.table === "participants")?.values.full_name;
    check("the spaces around a player's new name are not counted as part of it", renamed.status === 200 && kept === longName, { renamed, kept: String(kept).length });
    // The set-password page stops on a 400 (a refused name, shown under the
    // field) and goes on to set the password on anything else.
    setSignupReads({ user: holder, writeError: { message: "stand-in: the database refused the save" } });
    const unsaved = await ask(profile, "POST", { fullName: "Maya Chen" });
    check("a name the database could not save is answered 500, so the set-password page still sets the password", unsaved.status === 500 && signupWrites.length === 1, unsaved);
  }

  console.log(failed === 0 ? "\nAll name-refusal checks passed." : `\n${failed} check(s) failed.`);
  process.exit(failed === 0 ? 0 : 1);
}

void main();
