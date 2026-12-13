// Run from project root: npx tsx src/scripts/test-intake-guard.ts
// Pins the /api/intake order of operations (src/lib/intakeGuard.ts, backlog
// #25): the bot check decides first, then validation, and only an accepted
// body reaches the Sheet / account / email code. Also pins that the accepted
// body builds a byte-identical Sheet row — the column contract is untouched.
// Exits non-zero on any failure.

import {
  HONEYPOT_FIELD,
  FILL_TIME_FIELD,
  MIN_FILL_TIME_MS,
  TEXT_LIMITS,
} from "../lib/botCheck";
import {
  decideIntake,
  sanitizeIntakeBody,
  INTAKE_INVALID_EMAIL,
} from "../lib/intakeGuard";
import { buildIntakeRow, INTAKE_ALL_HEADERS } from "../lib/intakeRow";
import { FIELD_MESSAGES } from "../lib/formValidation";
import { PARTICIPANT_NAME_MAX } from "../lib/participantInput";

let failures = 0;

function check(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    console.log(`  ✓ ${name}`);
  } else {
    failures++;
    console.error(`  ✗ ${name}\n      expected ${e}\n      got      ${a}`);
  }
}

// What src/app/intake/page.tsx sends today, plus the two protection fields.
const wizard = {
  household: { selectedIds: [], profiles: {}, guests: [] },
  goals: [],
  programs: ["bootcamp"],
  preferredLocationIds: [],
  availability: { days: { mon: ["eve"], wed: ["mor", "eve"] }, v: 1 },
  newsletter: true,
  name: "Maya Chen",
  phone: "(647) 555-1234",
  email: "maya@example.com",
  who: "adult",
  level: "intermediate",
  ageBand: "adult",
  notes: "",
  area: "",
  recommendedProgram: "adult-bootcamps",
  participantIds: [],
  participantProfiles: {},
  participants: [
    { name: "Sam Chen", relationship: "child", isMinor: true, ageBand: "junior", selfLevel: "new" },
  ],
};
const protection = { [HONEYPOT_FIELD]: "", [FILL_TIME_FIELD]: MIN_FILL_TIME_MS + 4000 };
const human = { ...wizard, ...protection };

// ─── Order of operations ─────────────────────────────────────────────────────

console.log("order of operations");

check(
  "a real submission is accepted",
  decideIntake(human).action,
  "accept"
);
check(
  "honeypot filled → drop",
  decideIntake({ ...human, [HONEYPOT_FIELD]: "http://x", website: "legacy key is just data" }),
  { action: "drop", reason: "honeypot" }
);
check(
  "too fast → drop",
  decideIntake({ ...human, [FILL_TIME_FIELD]: 300 }),
  { action: "drop", reason: "too_fast" }
);
check(
  "no fill time (raw script) → drop",
  decideIntake(wizard),
  { action: "drop", reason: "no_fill_time" }
);
check(
  "a bot with an invalid email is dropped, not rejected (bot check runs first)",
  decideIntake({ ...human, email: "nope", [HONEYPOT_FIELD]: "x" }),
  { action: "drop", reason: "honeypot" }
);
check(
  "a drop carries no personal data",
  Object.keys(decideIntake({ ...human, [HONEYPOT_FIELD]: "x" })).sort(),
  ["action", "reason"]
);
check(
  "invalid email → 400 with the message",
  decideIntake({ ...human, email: "maya@example" }),
  { action: "reject", status: 400, error: INTAKE_INVALID_EMAIL }
);
check(
  "missing email → 400",
  decideIntake({ ...human, email: undefined }).action,
  "reject"
);
check(
  "a non-object body with the bot fields is still rejected, never accepted",
  decideIntake("just a string").action,
  "drop"
);

// ─── The accepted body ───────────────────────────────────────────────────────

console.log("accepted body");

const accepted = decideIntake(human);
if (accepted.action !== "accept") throw new Error("expected accept");

check(
  "bot fields are gone",
  HONEYPOT_FIELD in accepted.body || FILL_TIME_FIELD in accepted.body,
  false
);
check(
  "every wizard field survives with the same name",
  Object.keys(accepted.body).sort(),
  Object.keys(wizard).sort()
);
check(
  "a clean wizard body is unchanged value for value",
  accepted.body,
  wizard
);

const ts = "2026-10-07T12:00:00.000Z";
check(
  "the Sheet row built from the accepted body is byte-identical to the raw one",
  buildIntakeRow(accepted.body, ts),
  buildIntakeRow(wizard, ts)
);
check(
  "the row still has the frozen 17 cells (no protection column crept in)",
  buildIntakeRow(accepted.body, ts).length,
  17
);
check(
  "the full header row has 29 columns (22 pre-#26 plus the lead-source block)",
  INTAKE_ALL_HEADERS.length,
  29
);
check(
  "no header mentions the protection fields",
  (INTAKE_ALL_HEADERS as readonly string[]).some(
    (h) => h === HONEYPOT_FIELD || h === FILL_TIME_FIELD
  ),
  false
);

// ─── Lead source (backlog #26) ───────────────────────────────────────────────

console.log("lead source");

const tagged = decideIntake({
  ...human,
  leadSource: {
    utm_source: " instagram ",
    utm_medium: "social",
    utm_campaign: "test",
    landing_path: "/",
    first_seen: "2026-10-08",
    invite: "tok123",
    gclid: 42,
    email: "leak@example.com",
  },
});
if (tagged.action !== "accept") throw new Error("expected accept");
check(
  "the record is kept with strings only, trimmed, unknown keys dropped (invite above all)",
  tagged.body.leadSource,
  { utm_source: "instagram", utm_medium: "social", utm_campaign: "test", landing_path: "/", first_seen: "2026-10-08" }
);
check(
  "each lead-source value is capped at 200 characters",
  (decideIntake({ ...human, leadSource: { utm_campaign: "c".repeat(500) } }) as { body: { leadSource?: { utm_campaign?: string } } })
    .body.leadSource?.utm_campaign?.length,
  200
);
check(
  "a malformed record is dropped from the body",
  "leadSource" in (decideIntake({ ...human, leadSource: "instagram" }) as { body: object }).body,
  false
);
check(
  "a record with nothing valid is dropped from the body",
  "leadSource" in (decideIntake({ ...human, leadSource: { invite: "tok123" } }) as { body: object }).body,
  false
);
check(
  "no record sent → no key added",
  "leadSource" in accepted.body,
  false
);
check(
  "the lead record never changes cells 1–22",
  buildIntakeRow(tagged.body, ts, {}, tagged.body.leadSource ?? null).slice(0, 22),
  buildIntakeRow(wizard, ts, {})
);

// ─── Input limits ─────────────────────────────────────────────────────────────

console.log("input limits");

const messy = decideIntake({
  ...human,
  name: "  " + "N".repeat(PARTICIPANT_NAME_MAX) + "  ",
  email: "  maya@example.com  ",
  phone: "1".repeat(100),
  notes: "n".repeat(5000),
  area: "a".repeat(1000),
  goals: Array.from({ length: 100 }, () => "g".repeat(200)),
  participants: Array.from({ length: 20 }, () => ({
    name: " " + "p".repeat(PARTICIPANT_NAME_MAX),
    relationship: "child",
    isMinor: true,
    ageBand: "junior",
    selfLevel: "r".repeat(300),
  })),
});
if (messy.action !== "accept") throw new Error("expected accept");
const m = messy.body as Record<string, unknown>;
check("a name of the longest length is trimmed and kept whole", m.name, "N".repeat(PARTICIPANT_NAME_MAX));
check("email trimmed", m.email, "maya@example.com");
check("phone capped", (m.phone as string).length, TEXT_LIMITS.phone);
check("notes capped", (m.notes as string).length, TEXT_LIMITS.note);
check("area capped", (m.area as string).length, TEXT_LIMITS.area);
check("goals list capped to 50 items", (m.goals as string[]).length, 50);
check("each goal capped", (m.goals as string[])[0].length, TEXT_LIMITS.short);
check("participants capped to 10", (m.participants as unknown[]).length, 10);
check(
  "a participant's name of the longest length is trimmed and kept whole",
  (m.participants as { name: string }[])[0].name,
  "p".repeat(PARTICIPANT_NAME_MAX)
);
check(
  "participant non-text fields untouched",
  (m.participants as { isMinor: boolean; relationship: string }[])[0].isMinor,
  true
);

check(
  "sanitize keeps non-string values exactly (newsletter flag, availability grid)",
  (() => {
    const s = sanitizeIntakeBody({ newsletter: true, availability: { days: {}, v: 1 }, level: null });
    return [s.newsletter, s.availability, s.level];
  })(),
  [true, { days: {}, v: 1 }, null]
);
check(
  "sanitize never adds keys",
  Object.keys(sanitizeIntakeBody({ email: "a@b.co" })),
  ["email"]
);

// ─── Names past their longest length ─────────────────────────────────────────

console.log("names past their longest length");

// Refused with the line the quiz shows under the field, never cut (#83).
const longName = "N".repeat(PARTICIPANT_NAME_MAX + 1);
const refusedForLength = { action: "reject", status: 400, error: FIELD_MESSAGES.nameTooLong };
check(
  "the holder's name over 120 characters → 400 with the line",
  decideIntake({ ...human, name: longName }),
  refusedForLength
);
check(
  "a player's name over 120 characters → 400",
  decideIntake({ ...human, participants: [{ ...wizard.participants[0], name: longName }] }),
  refusedForLength
);
check(
  "a name over 120 characters in a player's profile → 400",
  decideIntake({ ...human, participantProfiles: { p1: { name: longName } } }),
  refusedForLength
);
check(
  "a bot with a long name is still dropped, not rejected",
  decideIntake({ ...human, name: longName, [HONEYPOT_FIELD]: "x" }),
  { action: "drop", reason: "honeypot" }
);

// ─── Names that are not text ─────────────────────────────────────────────────

console.log("names that are not text");

// A list, a number or an object is refused, never read as "no name" (#83).
const refusedForType = { action: "reject", status: 400, error: FIELD_MESSAGES.nameMissing };
check(
  "the holder's name sent as a list, a number or an object → 400",
  [["www.example.com"], ["Maya Chen"], [], 5, true, { name: "Maya Chen" }].map((name) => decideIntake({ ...human, name })),
  Array(6).fill(refusedForType)
);
check(
  "a player's name sent as a list → 400",
  decideIntake({ ...human, participants: [{ ...wizard.participants[0], name: ["www.example.com"] }] }),
  refusedForType
);
check(
  "a name sent as a list in a player's profile → 400",
  decideIntake({ ...human, participantProfiles: { p1: { name: ["www.example.com"] } } }),
  refusedForType
);
check(
  "a name left out is accepted as before",
  [undefined, null, ""].map((name) => decideIntake({ ...human, name }).action),
  ["accept", "accept", "accept"]
);

// ─── Done ─────────────────────────────────────────────────────────────────────

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nAll intake-guard tests passed.");
