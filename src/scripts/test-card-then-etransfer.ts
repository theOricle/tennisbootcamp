// Run: npx tsx src/scripts/test-card-then-etransfer.ts   (also part of `npm test`)
//
// Backlog #122: card payments behave once the live card keys go in. The card
// checkout, the e-transfer step and the Stripe webhook answer real requests
// here, on the path a live card payment takes (a key shaped like a live one,
// events with livemode true), against the in-memory stand-in for the
// database (stub-seat-db.ts), a mail service that keeps what it is handed
// (stub-route-run.ts) and a stand-in for the `stripe` package
// (stub-stripe.ts). Nothing here talks to Stripe. Pinned:
//
//   the rules       which hold is a card checkout the family left
//                   unfinished (ownUnfinishedCardHold), which row a card
//                   payment found by its email settles onto (pickCardSeat),
//                   and how a session says which player is which
//                   (playerSlotsFromMetadata);
//   left unfinished a family opens a card checkout from an invitation's
//                   link, leaves it, and signs up by e-transfer with the
//                   children in another order, with one more child, with
//                   one fewer, or the same way without the link: "I've sent
//                   it" goes through, each child has their own row and hold,
//                   and one $20 comes off once;
//   a refusal       a sign-up refused after its seats were claimed leaves
//                   every hold as it stood (a card hold is a card hold
//                   again, for its own 35 minutes, tied to what it was tied
//                   to), and no row holding a spot; the same for a card
//                   checkout refused after an e-transfer;
//   (a) the link    the checkout tells Stripe which player the invitation
//                   is for, by place and by the row's id, never the token,
//                   and the payment settles the invitation onto that player;
//   (b) its own     a card payment found by its email never settles onto
//       player      the row a brother's or sister's e-transfer waits on: it
//                   settles onto no row, and the coach is told;
//   (c) the $20     a card-paid seat's row names the $20 its price took
//                   off, and the coach's count of a $20 that came off more
//                   than one paid seat runs after a card payment settles;
//   its own time    a card checkout never shortens an e-transfer's hold: a
//                   checkout the family leaves keeps the seats their
//                   transfers wait on, so no other family is let in and the
//                   group never has more paid seats than places;
//   an old tab      a card payment never settles onto a row that has since
//                   come to wait on another player's e-transfer: it settles
//                   onto its own player's row, or onto none and the coach is
//                   told.
//
// Sample people only (example.com).

import "./stub-server-only";
import {
  rowsOf,
  setAfterQuery,
  setAuthUsers,
  setMigrated,
  setSeatClaimRule,
  setTables,
  setWriteFailure,
} from "./stub-seat-db";
import { NextRequest, mail, runAfter, setSignedIn } from "./stub-route-run";
import { completedEvent, stripe, withLiveCard } from "./stub-stripe";
import { npmTestRuns } from "./run-tests.mjs";
import { FILL_TIME_FIELD } from "../lib/botCheck";
import { issueRowToken } from "../lib/enrollRowToken";
import { pickCardSeat, rowWaitsOnAnotherPlayer } from "../lib/enrollGate";
import { ownUnfinishedCardHold } from "../lib/seatHolds";
import { forgetSeatClaimRule } from "../lib/seatHoldsDb";
import { enrollmentSessionParams, playerSlotsFromMetadata } from "../lib/payments";
import { settleEnrollmentPayment, type InviteLookupBy, type SettlementDeps } from "../lib/paymentSettlement";

process.env.RESEND_API_KEY = "stand-in";
process.env.BUSINESS_MAILING_ADDRESS = "1 Sample Street, Toronto, ON M0M 0M0";
process.env.BUSINESS_PHONE = "416-555-0100";
process.env.ETRANSFER_EMAIL = "pay@example.com";
process.env.ADMIN_EMAIL = "coach@example.com";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) failed++;
}

const loud = { log: console.log, warn: console.warn, error: console.error };
/** What the code under test wrote to the log while it ran quietly. */
let logged: string[] = [];
async function quiet<T>(run: () => Promise<T>): Promise<T> {
  const keep = (...parts: unknown[]) => void logged.push(parts.map(String).join(" "));
  console.log = console.warn = console.error = keep;
  try {
    return await run();
  } finally {
    Object.assign(console, loud);
  }
}

const PRICE = 21000;
const CREDIT = 2000;
type Row = Record<string, unknown>;
const inHours = (h: number) => new Date(Date.now() + h * 3600 * 1000).toISOString();
function cohortRow(id: string, over: Row = {}): Row {
  return {
    id,
    program_id: "bootcamps",
    label: id === "et" ? "Winter A" : "Winter B",
    level_min: null,
    level_max: null,
    location_label: null,
    start_date: "2027-01-10",
    weeks: 6,
    sessions: [{ day: "Sun", start: "16:00", end: "17:00" }],
    price_cents: PRICE,
    currency: "CAD",
    capacity_min: 3,
    capacity_max: 40,
    visibility: "public",
    status: "inviting",
    invite_hold_hours: 48,
    makeup_max_weeks: 2,
    credit_followup: false,
    payment_mode: "etransfer",
    created_at: "2026-11-01T00:00:00.000Z",
    ...over,
  };
}
const HOLDER = { id: "u1", email: "holder@example.com" };
const AVA_ID = "p-ava";
const avaOnFile: Row = {
  id: AVA_ID,
  account_id: HOLDER.id,
  full_name: "Ava Reyes",
  relationship: "child",
  is_minor: false,
  age_band: "adult",
  created_at: "2026-10-01T00:00:00.000Z",
};
const CREDIT_A = "00000000-0000-4000-9000-00000000000a";
const CREDIT_B = "00000000-0000-4000-9000-00000000000b";
/** A $20 that names Ava, and one that names nobody on the account. */
const avaCredit = (): Row => ({
  id: CREDIT_A,
  user_id: HOLDER.id,
  participant_id: AVA_ID,
  email: HOLDER.email,
  name: "Ava Reyes",
  status: "completed",
  paid: true,
  credit_status: "unused",
  created_at: "2026-11-10T00:00:00.000Z",
});
const accountCredit = (): Row => ({ ...avaCredit(), id: CREDIT_B, participant_id: null, name: "Dana Reyes" });
const invitation = (id: string, over: Row = {}): Row => ({
  id,
  cohort_id: "et",
  email: HOLDER.email,
  status: "invited",
  token: `token-${id}`,
  expires_at: inHours(6),
  invited_at: "2026-11-20T10:00:00.000Z",
  payment_method: null,
  payment_note: null,
  paid_at: null,
  participant_id: null,
  player_name: null,
  user_id: HOLDER.id,
  ...over,
});

function tables(over: Record<string, Row[]> = {}) {
  setMigrated(true);
  setTables({
    cohorts: [cohortRow("et")],
    cohort_invites: [],
    enrollments: [],
    participants: [],
    assessment_bookings: [],
    cohort_sessions: [],
    seat_holds: [],
    payment_flags: [],
    submission_limits: [],
    ...over,
  });
  mail.sent = [];
  mail.refuse = null;
  mail.onSend = null;
  setAfterQuery(null);
  setWriteFailure(null);
  setAuthUsers([]);
  stripe.created = [];
  stripe.refuseNext = false;
  logged = [];
}

type Player = { name: string; participantId?: string };
const BEN: Player = { name: "Ben Reyes" };
const CAL: Player = { name: "Cal Reyes" };
const DEE: Player = { name: "Dee Reyes" };
const AVA_TYPED: Player = { name: "Ava Reyes" };
const AVA: Player = { name: "Ava Reyes", participantId: AVA_ID };
const signup = (email: string, players: Player[], holder = "Dana Reyes") => ({
  contactEmail: email,
  contactPhone: "416-555-0199",
  accountName: holder,
  participantName: players[0].name,
  participantDob: "1990-05-01",
  consentSignedName: holder,
  consentAgreed: true,
  participants: players.map((p) => ({ ...p, dob: "1990-05-01" })),
});

/** A family hold, as it reads: who, what kind, tied to what, which $20, and how long it has left. */
const holdLine = (h: Row) =>
  `${h.seat_key}|${h.kind}|${h.status}|row=${h.invite_id ?? "-"}|$20=${h.credit_booking_id ? String(h.credit_booking_id).slice(-1) : "-"}|${Math.round(
    (new Date(String(h.expires_at)).getTime() - Date.now()) / 60000
  )}m`;
const familyHolds = (email: string) =>
  rowsOf("seat_holds")
    .filter((h) => h.email === email && h.status !== "released")
    .map(holdLine)
    .sort();
const liveFamilyHolds = (email: string) =>
  rowsOf("seat_holds").filter((h) => h.email === email && h.status === "held" && new Date(String(h.expires_at)).getTime() > Date.now());
const invites = () => rowsOf("cohort_invites") as Row[];
const invite = (id: string) => invites().find((i) => i.id === id) as Row;
const rowOf = (name: string) => invites().find((i) => i.player_name === name);
const holdOf = (email: string, key: string) => liveFamilyHolds(email).find((h) => h.seat_key === key);
const subjects = () => mail.sent.map((m) => String(m.subject));

/** Run with the clock this many minutes on: every `new Date()` and `Date.now()` reads later. */
async function minutesOn<T>(minutes: number, run: () => Promise<T>): Promise<T> {
  const Real = Date;
  const ms = minutes * 60 * 1000;
  class Later extends Real {
    constructor(...args: unknown[]) {
      super(...((args.length === 0 ? [Real.now() + ms] : args) as [number]));
    }
    static now() {
      return Real.now() + ms;
    }
  }
  globalThis.Date = Later as unknown as DateConstructor;
  try {
    return await run();
  } finally {
    globalThis.Date = Real;
  }
}

async function main() {
  check("npm test runs this file", npmTestRuns("src/scripts/test-card-then-etransfer.ts"));

  // ── The rules ─────────────────────────────────────────────────────────────
  console.log("\nThe rules");
  {
    const own = { cohortId: "et", email: " Holder@Example.com ", cardHoldIds: ["h-renewed"] };
    const hold = (over: Row = {}) =>
      ({ id: "h1", cohort_id: "et", email: HOLDER.email, kind: "card", status: "held", ...over }) as Parameters<typeof ownUnfinishedCardHold>[0];
    check("a held card hold under the family's own block and email is their unfinished checkout", ownUnfinishedCardHold(hold(), own));
    check("so is a hold this request's claim renewed from one, whatever kind it reads now", ownUnfinishedCardHold(hold({ id: "h-renewed", kind: "etransfer" }), own));
    check("an e-transfer hold the request did not renew from a card hold is not", !ownUnfinishedCardHold(hold({ kind: "etransfer" }), own));
    check("nor a card hold that was paid", !ownUnfinishedCardHold(hold({ status: "paid" }), own));
    check("nor another family's, nor another block's", !ownUnfinishedCardHold(hold({ email: "other@example.com" }), own) && !ownUnfinishedCardHold(hold({ cohort_id: "et2" }), own));

    const rows = [
      { id: "ben", status: "invited", participant_id: null, player_name: "Ben Reyes", payment_method: "etransfer", payment_note: "Ben Reyes", invited_at: "2026-12-03T00:00:00.000Z" },
      { id: "open", status: "invited", participant_id: null, player_name: null, payment_method: null, payment_note: null, invited_at: "2026-12-01T00:00:00.000Z" },
      { id: "ava-own", status: "invited", participant_id: "p-ava", player_name: null, payment_method: null, payment_note: null, invited_at: "2026-12-04T00:00:00.000Z" },
    ];
    check("a card payment by email settles onto the row that names its own player", pickCardSeat({ rows, playerName: " ben  REYES " })?.id === "ben");
    check("another child's payment takes the row that names nobody, never the brother's", pickCardSeat({ rows, playerName: "Ava Reyes" })?.id === "open");
    check("with no row that names nobody it takes none", pickCardSeat({ rows: rows.slice(0, 1), playerName: "Ava Reyes" }) === null);
    check("a payment whose player's name is unknown takes only a row that names nobody", pickCardSeat({ rows, playerName: null })?.id === "open" && pickCardSeat({ rows: rows.slice(0, 1), playerName: "" }) === null);
    check("never a row that names an account's player", pickCardSeat({ rows: rows.slice(2), playerName: "Ava Reyes" }) === null);
    const old = { id: "old", status: "invited", participant_id: null, player_name: null, payment_method: "etransfer", payment_note: "Ben Reyes", invited_at: "2026-12-01T00:00:00.000Z" };
    check("a row from before names were kept apart names its e-transfer's player in its note", pickCardSeat({ rows: [old], playerName: "Ava Reyes" }) === null && pickCardSeat({ rows: [old], playerName: "Ben Reyes" })?.id === "old");
    const refunded = { ...old, id: "refunded", payment_method: null, payment_note: "Refunded on Dec 2 (was: Paid by card)" };
    check("a note on a row that waits on no e-transfer is no name", pickCardSeat({ rows: [refunded], playerName: "Ava Reyes" })?.id === "refunded");

    // A row found by its id that has since come to wait on another player's e-transfer.
    const bens = { id: "r", status: "invited", participant_id: null, player_name: "Ben Reyes", payment_method: "etransfer", payment_note: "Ben Reyes" };
    const avas = { ...bens, participant_id: "p-ava", player_name: null, payment_note: null };
    check("a row that waits on a brother's e-transfer is not this player's", rowWaitsOnAnotherPlayer({ row: bens, player: { playerName: "Cal Reyes" } }));
    check("nor is it once its hold time has run out", rowWaitsOnAnotherPlayer({ row: { ...bens, status: "expired" }, player: { playerName: "Cal Reyes" } }));
    check("a row that names this player settles as it did", !rowWaitsOnAnotherPlayer({ row: bens, player: { playerName: " ben  REYES " } }));
    check("so does a row that names nobody", !rowWaitsOnAnotherPlayer({ row: { ...bens, player_name: null, payment_note: null }, player: { playerName: "Cal Reyes" } }));
    check("and a payment that carries no player name", !rowWaitsOnAnotherPlayer({ row: bens, player: { playerName: null } }) && !rowWaitsOnAnotherPlayer({ row: bens, player: { playerName: "" } }));
    check("a row that names another player and waits on no e-transfer settles as it did", !rowWaitsOnAnotherPlayer({ row: { ...bens, payment_method: null }, player: { playerName: "Cal Reyes" } }) && !rowWaitsOnAnotherPlayer({ row: { ...bens, status: "paid" }, player: { playerName: "Cal Reyes" } }));
    check("an account's player is told by id", rowWaitsOnAnotherPlayer({ row: avas, player: { participantId: "p-cal", playerName: "Ava Reyes" } }) && !rowWaitsOnAnotherPlayer({ row: avas, player: { participantId: "p-ava", playerName: null } }));
    check(
      "or, for a typed player, by the name on file; one that could not be read settles as it did",
      rowWaitsOnAnotherPlayer({ row: avas, nameOnFile: "Ava Reyes", player: { playerName: "Cal Reyes" } }) &&
        !rowWaitsOnAnotherPlayer({ row: avas, nameOnFile: "Ava Reyes", player: { playerName: "ava reyes" } }) &&
        !rowWaitsOnAnotherPlayer({ row: avas, nameOnFile: null, player: { playerName: "Cal Reyes" } })
    );
    check("a row from before names were kept apart names its e-transfer's player in its note", rowWaitsOnAnotherPlayer({ row: { ...bens, player_name: null }, player: { playerName: "Cal Reyes" } }));

    const meta = enrollmentSessionParams({
      cohortId: "et",
      programTitle: "Adult Bootcamp",
      priceCents: PRICE,
      quantity: 3,
      enrollmentRowNumber: 2,
      successUrl: "https://example.com/ok",
      cancelUrl: "https://example.com/back",
      inviteId: "row-1",
      invitePlayer: 2,
      playerParticipantIds: [null, "p-1", null],
      playerCreditBookingIds: ["b-1", null, null],
    }).metadata as Record<string, string>;
    check("a session says which player the invitation is for by place", meta.inviteId === "row-1" && meta.invitePlayer === "2", meta);
    check(
      "and each player's own id and $20 by place, a typed player or a full-price seat as an empty place",
      JSON.stringify(playerSlotsFromMetadata(meta.playerParticipantIds)) === JSON.stringify([null, "p-1", null]) &&
        JSON.stringify(playerSlotsFromMetadata(meta.playerCreditBookingIds)) === JSON.stringify(["b-1", null, null]),
      meta
    );
    const none = enrollmentSessionParams({ cohortId: "et", programTitle: "Adult Bootcamp", priceCents: PRICE, enrollmentRowNumber: 2, successUrl: "https://example.com/ok", cancelUrl: "https://example.com/back" }).metadata as Record<string, string>;
    check("a session with no invitation names no player for one", none.invitePlayer === "" && playerSlotsFromMetadata(none.playerParticipantIds) === null && playerSlotsFromMetadata(undefined) === null, none);

    // The settlement, with every write stood in: who is looked up how.
    const settle = async (input: Partial<Parameters<typeof settleEnrollmentPayment>[1]>, rows: Record<string, { inviteId: string; settledByPayment: boolean }> = {}) => {
      const lookups: { by: InviteLookupBy; place: number }[] = [];
      const counted: { bookingId: string; inviteId: string | null }[][] = [];
      const deps: SettlementDeps = {
        readEnrollmentStatuses: async (ids) => ids.map(() => "pending"),
        flipSheetRows: async () => null,
        applyCredit: async () => undefined,
        recordSheetCredit: async () => undefined,
        requiresInvite: async () => true,
        settleInvite: async (by, player) => {
          lookups.push({ by, place: player.playerIndex });
          const hit = rows[by.inviteId ?? by.participantId ?? by.email ?? ""];
          return hit ? { matched: true, ...hit } : { matched: false };
        },
        countSeatCredits: async (uses) => void counted.push([...uses]),
        flagDuplicate: async () => undefined,
        moveEnrollments: async (ids) => [...ids],
        emailUnmatched: async () => undefined,
        notifyAccount: async () => undefined,
        confirmCohort: async () => undefined,
        log: () => undefined,
        warn: () => undefined,
      };
      await settleEnrollmentPayment(deps, {
        sessionId: "cs_1",
        outcome: "paid",
        cohortId: "et",
        contactEmail: "pat@example.com",
        sheetRows: [],
        enrollmentIds: ["e1", "e2"],
        creditBookingIds: [],
        perCreditCents: CREDIT,
        participantIds: [],
        ...input,
      });
      return { lookups, counted };
    };
    const second = await settle({ inviteId: "row-ava", invitePlayerIndex: 1, playerParticipantIds: [null, null] }, { "row-ava": { inviteId: "row-ava", settledByPayment: true } });
    check(
      "the invitation settles onto the player the session names, and only that one; the other is looked up by the email",
      JSON.stringify(second.lookups) === JSON.stringify([{ by: { inviteId: "row-ava" }, place: 1 }, { by: { email: "pat@example.com" }, place: 0 }]),
      second.lookups
    );
    const legacy = await settle({ inviteId: "row-ava", participantIds: ["p-1", "p-2"] });
    check(
      "a session from before, which names no player for it, settles the invitation onto the first, as it did",
      JSON.stringify(legacy.lookups) === JSON.stringify([{ by: { inviteId: "row-ava" }, place: 0 }, { by: { participantId: "p-2" }, place: 1 }]),
      legacy.lookups
    );
    const mixed = await settle({ playerParticipantIds: [null, "p-2"], participantIds: ["p-2"] });
    check(
      "each player is looked up by their own id, by place: a typed player listed first is never looked up by a sister's",
      JSON.stringify(mixed.lookups) === JSON.stringify([{ by: null, place: 0 }, { by: { participantId: "p-2" }, place: 1 }].filter((l) => l.by)),
      mixed.lookups
    );
    const uses = await settle(
      { creditBookingIds: ["b-2"], playerParticipantIds: [null, "p-2"], playerCreditBookingIds: [null, "b-2"], participantIds: ["p-2"] },
      { "p-2": { inviteId: "row-2", settledByPayment: true } }
    );
    check("each $20 is counted with the row its own seat's payment settled", JSON.stringify(uses.counted) === JSON.stringify([[{ bookingId: "b-2", inviteId: "row-2" }]]), uses.counted);
    const notOurs = await settle(
      { creditBookingIds: ["b-2"], playerParticipantIds: ["p-2"], playerCreditBookingIds: ["b-2"], participantIds: ["p-2"], enrollmentIds: ["e1"] },
      { "p-2": { inviteId: "row-2", settledByPayment: false } }
    );
    check("a row something else had paid for is not named for this payment's $20; the $20 is still counted", JSON.stringify(notOurs.counted) === JSON.stringify([[{ bookingId: "b-2", inviteId: null }]]), notOurs.counted);
    const before = await settle({ creditBookingIds: ["b-2"], participantIds: ["p-2"], enrollmentIds: ["e1"] }, { "p-2": { inviteId: "row-2", settledByPayment: true } });
    check("a session from before, which does not say whose $20 it is, names no row and still counts it", JSON.stringify(before.counted) === JSON.stringify([[{ bookingId: "b-2", inviteId: null }]]), before.counted);
    const test = await settle({ outcome: "test", creditBookingIds: ["b-2"], playerCreditBookingIds: ["b-2"], enrollmentIds: ["e1"] });
    check("a test payment settles no invitation and counts no $20", test.lookups.length === 0 && test.counted.length === 0, test);
  }

  const etransfer = (await import("../app/api/enroll/etransfer/route")).POST;
  const checkout = (await import("../app/api/checkout/route")).POST;
  const webhook = (await import("../app/api/webhooks/stripe/route")).POST;
  const { adminMarkInvitePaid, paidSeatsIn } = await import("../lib/cohortActions");
  let caller = 0;
  /** One request, on the live card path, from an address of its own. */
  const post = async (handler: typeof etransfer, path: string, body: Row) => {
    const res = await quiet(() =>
      withLiveCard(() =>
        handler(
          new NextRequest(`http://localhost${path}`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-forwarded-for": `203.0.${Math.floor(caller / 200) % 250}.${(caller++ % 200) + 1}` },
            body: JSON.stringify({ ...body, [FILL_TIME_FIELD]: 60000 }),
          })
        )
      )
    );
    const json = (await res.json().catch(() => ({}))) as Row;
    await quiet(() => runAfter());
    return { status: res.status, json };
  };
  type Signup = ReturnType<typeof signup>;
  const agreementStep = (meta: Signup, inviteToken?: string) => post(etransfer, "/api/enroll/etransfer", { stage: "agreement", cohortId: "et", enrollmentMeta: meta, inviteToken });
  const sentIt = (meta: Signup, inviteToken?: string) => post(etransfer, "/api/enroll/etransfer", { cohortId: "et", enrollmentMeta: meta, inviteToken });
  /** Both steps of the e-transfer sign-up, as the page takes them. */
  const byEtransfer = async (meta: Signup, inviteToken?: string) => {
    const agreed = await agreementStep(meta, inviteToken);
    const sent = await sentIt(meta, inviteToken);
    return { agreed, sent };
  };
  const byCard = (meta: Signup, inviteToken?: string) =>
    post(checkout, "/api/checkout", {
      cohortId: "et",
      enrollmentRowNumber: 2,
      enrollmentMeta: meta,
      inviteToken,
      rowToken: issueRowToken({ secret: process.env.SUPABASE_SERVICE_ROLE_KEY, cohortId: "et", email: String(meta.contactEmail), rowNumbers: [2], now: Date.now() }),
    });
  /** Stripe's word that the session was paid, live. */
  const deliver = async (n = stripe.created.length - 1) => {
    const event = completedEvent(stripe.created[n]);
    const res = await quiet(() =>
      withLiveCard(() => webhook(new NextRequest("http://localhost/api/webhooks/stripe", { method: "POST", headers: event.headers, body: event.body })))
    );
    await quiet(() => runAfter());
    return res.status;
  };
  const metadata = (n = stripe.created.length - 1) => (stripe.created[n]?.params.metadata ?? {}) as Record<string, string>;
  const lineItems = (n = stripe.created.length - 1) =>
    ((stripe.created[n]?.params.line_items ?? []) as { quantity: number; price_data: { unit_amount: number } }[]).map((l) => `${l.quantity}x${l.price_data.unit_amount}`).sort();

  for (const rule of ["0016", "0019"] as const) {
    setSeatClaimRule(rule);
    forgetSeatClaimRule();
    const on = `(seat rule ${rule})`;

    // ── A card checkout left unfinished, then the e-transfer ────────────────
    // The family's account has a $20 that names no child, and the coach sent
    // an invitation to their email. They open the card checkout from its
    // link and leave it: the first child's hold is tied to the invitation
    // and reserves the $20, for 35 minutes.
    console.log(`\nA card checkout left unfinished, then the e-transfer ${on}`);
    const family = () => {
      setSignedIn(HOLDER);
      tables({ participants: [avaOnFile], assessment_bookings: [accountCredit()], cohort_invites: [invitation("i-open")] });
    };
    const link = "token-i-open";
    /** Every child has a row marked as an e-transfer and a live e-transfer hold tied to that row, and no row has two. */
    const eachOwnSeat = (players: Player[]) => {
      const tied = liveFamilyHolds(HOLDER.email).filter((h) => h.kind === "etransfer");
      const rowIds = tied.map((h) => String(h.invite_id));
      return (
        tied.length === players.length &&
        new Set(rowIds).size === players.length &&
        rowIds.every((id) => invite(id)?.payment_method === "etransfer" && invite(id)?.status === "invited")
      );
    };
    /** The $20 is reserved by one live hold of the family's, and the sign-up's amount has it off, or not. */
    const creditOnce = (sent: { json: Row }, players: number, off: boolean) =>
      sent.json.dueCents === players * PRICE - (off ? CREDIT : 0) && liveFamilyHolds(HOLDER.email).filter((h) => h.credit_booking_id === CREDIT_B).length === 1;

    // "One child fewer": the child left out is the one whose card hold has
    // the $20 reserved. It stays reserved there while that checkout can
    // still be paid, as any open payment's $20 does, so the sign-up is at
    // the full price; what matters here is that it is not refused.
    for (const [what, first, second, secondLink, off] of [
      ["the children in another order", [CAL, BEN], [BEN, CAL], undefined, true],
      ["the children in another order, from the link again", [CAL, BEN], [BEN, CAL], link, true],
      ["one child added", [CAL], [BEN, CAL, DEE], undefined, true],
      ["one child added, an account's own player", [CAL, BEN], [AVA, BEN, CAL], undefined, true],
      ["the same child, without the link", [BEN], [BEN], undefined, true],
      ["one child fewer", [CAL, BEN], [BEN], undefined, false],
    ] as const) {
      family();
      const card = await byCard(signup(HOLDER.email, [...first]), link);
      const cardHolds = familyHolds(HOLDER.email);
      check(
        `${what}: the card checkout holds each seat for 35 minutes, the first tied to the invitation with the $20`,
        card.status === 200 && cardHolds.length === first.length && cardHolds.every((h) => h.includes("|card|held|") && h.endsWith("|35m")) && cardHolds.filter((h) => h.includes("row=i-open|$20=b")).length === 1,
        { card, cardHolds }
      );
      const { agreed, sent } = await byEtransfer(signup(HOLDER.email, [...second]), secondLink);
      check(`${what}: the agreement step and "I've sent it" both go through`, agreed.status === 200 && sent.status === 200, { agreed, sent });
      const onRequest = liveFamilyHolds(HOLDER.email).filter((h) => h.kind === "etransfer");
      check(`${what}: each child has their own row and their own held seat`, eachOwnSeat([...second]), { holds: familyHolds(HOLDER.email), rows: invites() });
      check(
        `${what}: the $20 ${off ? "comes off once" : "stays with the seat left out"}, and the agreement states the amount that was recorded`,
        creditOnce(sent, second.length, off) && agreed.json.dueCents === sent.json.dueCents,
        { agreed: agreed.json, sent: sent.json, holds: familyHolds(HOLDER.email) }
      );
      check(
        `${what}: each child is told once, and the coach once for each`,
        subjects().filter((s) => s.includes("send your e-transfer")).length === second.length && subjects().filter((s) => s.startsWith("E-transfer pending")).length === second.length,
        subjects()
      );
      const left = liveFamilyHolds(HOLDER.email).filter((h) => h.kind === "card");
      check(
        `${what}: a seat the sign-up left out keeps its card hold, tied to no row now`,
        left.length === first.length - onRequest.filter((h) => first.some((p) => `n:${p.name.toLowerCase()}` === h.seat_key)).length && left.every((h) => h.invite_id === null),
        familyHolds(HOLDER.email)
      );
    }

    // ── A refusal gives every seat back ─────────────────────────────────────
    console.log(`\nA refusal gives every seat back ${on}`);
    {
      // Refused at the reservation of the $20: another payment took it in
      // the same moment (the database's own refusal, planted).
      family();
      await byCard(signup(HOLDER.email, [CAL, BEN]), link);
      const before = familyHolds(HOLDER.email);
      await agreementStep(signup(HOLDER.email, [BEN, CAL]));
      setWriteFailure((table, op, payload) =>
        table === "seat_holds" && op === "update" && Boolean((payload as Row | null)?.credit_booking_id) && !("kind" in ((payload as Row | null) ?? {}))
          ? { code: "23505", message: 'duplicate key value violates unique constraint "seat_holds_one_live_credit"' }
          : null
      );
      const refused = await sentIt(signup(HOLDER.email, [BEN, CAL]));
      setWriteFailure(null);
      check("the $20 goes to another payment as the seat is prepared: the sign-up is refused, and says the amount changed", refused.status === 409 && /amount/i.test(String(refused.json.error)), refused);
      check("every hold is the card checkout's again: a card hold, its own 35 minutes, tied to what it was tied to", JSON.stringify(familyHolds(HOLDER.email)) === JSON.stringify(before), { before, after: familyHolds(HOLDER.email) });
      check("and no row is left holding a spot: only the coach's invitation is open, untouched", invites().filter((i) => i.status === "invited").length === 1 && invite("i-open").payment_method === null, invites());
      check("nothing was sent about it", !subjects().some((s) => s.includes("send your e-transfer") || s.startsWith("E-transfer pending")), subjects());
      const again = await byEtransfer(signup(HOLDER.email, [BEN, CAL]));
      check("the family tries again and it goes through", again.sent.status === 200 && eachOwnSeat([BEN, CAL]), { again, holds: familyHolds(HOLDER.email) });
    }
    {
      // The card checkout was opened without the link; the sign-up comes
      // from the link, so its claim ties the child's renewed hold to the
      // invitation before anything is prepared.
      family();
      await byCard(signup(HOLDER.email, [BEN]));
      const before = familyHolds(HOLDER.email);
      check("a card checkout opened without the link holds the seat tied to no row", before.length === 1 && before[0].includes("|card|held|row=-|$20=b|35m"), before);
      await agreementStep(signup(HOLDER.email, [BEN]), link);
      setWriteFailure((table, op, payload) =>
        table === "seat_holds" && op === "update" && Boolean((payload as Row | null)?.credit_booking_id) && !("kind" in ((payload as Row | null) ?? {}))
          ? { code: "23505", message: 'duplicate key value violates unique constraint "seat_holds_one_live_credit"' }
          : null
      );
      const refused = await sentIt(signup(HOLDER.email, [BEN]), link);
      setWriteFailure(null);
      check("refused after the claim tied the hold to the link's invitation: the hold is the card's again, 35 minutes, tied to no row", refused.status === 409 && JSON.stringify(familyHolds(HOLDER.email)) === JSON.stringify(before), { refused, before, after: familyHolds(HOLDER.email) });
    }
    {
      // The same, with no $20 in play, refused at the second look: the coach
      // puts the block back to draft in the moment after the claim.
      setSignedIn(HOLDER);
      tables({ participants: [avaOnFile], cohort_invites: [invitation("i-open")] });
      await byCard(signup(HOLDER.email, [BEN]));
      const before = familyHolds(HOLDER.email);
      await agreementStep(signup(HOLDER.email, [BEN]), link);
      let ownHoldsRead = false;
      setAfterQuery(async (table, op) => {
        if (table !== "seat_holds" || op !== "select" || ownHoldsRead) return;
        ownHoldsRead = true;
        rowsOf("cohorts")[0].status = "draft";
      });
      const refused = await sentIt(signup(HOLDER.email, [BEN]), link);
      setAfterQuery(null);
      check(
        "the block closes right after the claim tied the hold to the link's invitation: refused, and the hold is the card's again, 35 minutes, tied to no row",
        ownHoldsRead && refused.status !== 200 && before.length === 1 && before[0] === "n:ben reyes|card|held|row=-|$20=-|35m" && JSON.stringify(familyHolds(HOLDER.email)) === JSON.stringify(before),
        { refused, before, after: familyHolds(HOLDER.email) }
      );
    }
    {
      // A row cannot be made for the added child (the write fails).
      family();
      await byCard(signup(HOLDER.email, [CAL, BEN]), link);
      const before = familyHolds(HOLDER.email);
      await agreementStep(signup(HOLDER.email, [BEN, CAL, DEE]));
      setWriteFailure((table, op) => (table === "cohort_invites" && op === "insert" ? { code: "XX000", message: "planted" } : null));
      const refused = await sentIt(signup(HOLDER.email, [BEN, CAL, DEE]));
      setWriteFailure(null);
      check(
        "a child's row cannot be made: refused, the two card holds are as they stood and the added child's new hold is released",
        refused.status === 500 && JSON.stringify(familyHolds(HOLDER.email)) === JSON.stringify(before),
        { refused, before, after: familyHolds(HOLDER.email) }
      );
    }
    {
      // The second child's row is made, and the write that marks it as an
      // e-transfer fails: the first child is recorded, the second refused.
      family();
      await byCard(signup(HOLDER.email, [CAL, BEN]), link);
      await agreementStep(signup(HOLDER.email, [BEN, CAL]));
      let marks = 0;
      setWriteFailure((table, op, payload) =>
        table === "cohort_invites" && op === "update" && (payload as Row | null)?.payment_method === "etransfer" && ++marks === 2 ? { code: "XX000", message: "planted" } : null
      );
      const refused = await sentIt(signup(HOLDER.email, [BEN, CAL]));
      setWriteFailure(null);
      const holds = familyHolds(HOLDER.email);
      check(
        "the second child's record is refused: the first child's seat is recorded on the invitation, and the second's hold is the card's again, tied to no row",
        refused.status === 500 && holds.length === 2 && holds.some((h) => h.startsWith("n:ben reyes|etransfer|held|row=i-open|")) && holds.some((h) => h === "n:cal reyes|card|held|row=-|$20=b|35m"),
        { refused, holds }
      );
      check(
        "and the row made for the refused child is closed: it holds no spot",
        invites().filter((i) => i.status === "invited").length === 1 && rowOf("Cal Reyes")?.status === "expired",
        invites()
      );
    }

    // ── The same in reverse: the e-transfer first, then a card checkout ─────
    console.log(`\nThe e-transfer first, then a card checkout ${on}`);
    {
      // Signed out. Ava has the coach's invitation, which names her on the
      // family's account. They sign her up by e-transfer under her typed
      // name (a row of her own), then open the card checkout from her link.
      const start = async () => {
        setSignedIn(null);
        tables({ participants: [avaOnFile], cohort_invites: [invitation("i-ava", { participant_id: AVA_ID })] });
        return byEtransfer(signup(HOLDER.email, [AVA_TYPED]));
      };
      const first = await start();
      const before = familyHolds(HOLDER.email);
      const row = String(rowOf("Ava Reyes")?.id);
      check("the e-transfer sign-up holds her seat on its own row for the block's hold time", first.sent.status === 200 && before.length === 1 && before[0].startsWith(`n:ava reyes|etransfer|held|row=${row}|`), { first, before });
      stripe.refuseNext = true;
      const refused = await byCard(signup(HOLDER.email, [AVA_TYPED]), "token-i-ava");
      check(
        "a card checkout that fails after its claim (Stripe cannot be reached) leaves her e-transfer hold as it stood: its row, its time",
        refused.status === 500 && JSON.stringify(familyHolds(HOLDER.email)) === JSON.stringify(before),
        { refused, before, after: familyHolds(HOLDER.email) }
      );

      await start();
      const other = await byCard(signup(HOLDER.email, [BEN, AVA_TYPED]));
      check("a card checkout for her and a brother, the other way round, is not refused by her own e-transfer hold", other.status === 200 && liveFamilyHolds(HOLDER.email).length === 2, { other, holds: familyHolds(HOLDER.email) });
      check("and charges two seats at the price", JSON.stringify(lineItems()) === JSON.stringify([`2x${PRICE}`]), lineItems());
    }

    // ── (a) The invitation names its player ─────────────────────────────────
    console.log(`\n(a) The invitation names its player ${on}`);
    {
      // Signed out: the family pays for Ben, then Ava, from Ava's link.
      const start = () => {
        setSignedIn(null);
        tables({ participants: [avaOnFile], cohort_invites: [invitation("i-ava", { participant_id: AVA_ID })] });
      };
      start();
      const card = await byCard(signup(HOLDER.email, [BEN, AVA_TYPED]), "token-i-ava");
      const meta = metadata();
      check("the checkout opens", card.status === 200, card);
      check("Stripe is told the invitation's row and that it is the second player's", meta.inviteId === "i-ava" && meta.invitePlayer === "1", meta);
      check("never the token, and no name", !Object.values(meta).some((v) => v.includes("token-i-ava") || /reyes/i.test(v)), meta);
      check("Ava's hold is tied to her invitation, and Ben's to nothing", holdOf(HOLDER.email, "n:ava reyes")?.invite_id === "i-ava" && holdOf(HOLDER.email, "n:ben reyes")?.invite_id === null, familyHolds(HOLDER.email));
      check("two seats at the price: no amount changed", JSON.stringify(lineItems()) === JSON.stringify([`2x${PRICE}`]), lineItems());
      const status = await deliver();
      check(
        "the payment settles Ava's invitation: no invitation is left open beside her paid seat",
        status === 200 && invite("i-ava").status === "paid" && invite("i-ava").payment_method === "card" && String(invite("i-ava").payment_note).includes(stripe.created[0].id) && !invites().some((i) => i.status === "invited"),
        invites()
      );
      check("both holds are paid seats, and both sign-up records read paid", rowsOf("seat_holds").every((h) => h.status === "paid") && rowsOf("enrollments").length === 2 && rowsOf("enrollments").every((e) => e.status === "paid"), { holds: familyHolds(HOLDER.email), rows: rowsOf("enrollments") });
      check("delivered again, nothing changes", (await deliver()) === 200 && invite("i-ava").status === "paid" && invites().length === 1, invites());

      start();
      await byCard(signup(HOLDER.email, [AVA_TYPED, BEN]), "token-i-ava");
      check("listed first, she is the first player, as before", metadata().inviteId === "i-ava" && metadata().invitePlayer === "0" && holdOf(HOLDER.email, "n:ava reyes")?.invite_id === "i-ava", metadata());

      start();
      await byCard(signup(HOLDER.email, [BEN, CAL]), "token-i-ava");
      check(
        "an invitation that names nobody on the payment is not handed to Stripe and is tied to no hold",
        metadata().inviteId === "" && metadata().invitePlayer === "" && liveFamilyHolds(HOLDER.email).every((h) => h.invite_id === null),
        { meta: metadata(), holds: familyHolds(HOLDER.email) }
      );
      check("so the payment leaves it open, for Ava", (await deliver()) === 200 && invite("i-ava").status === "invited", invites());
    }

    // ── (b) A card payment settles onto its own player ──────────────────────
    console.log(`\n(b) A card payment settles onto its own player ${on}`);
    {
      // Signed out. Ben's e-transfer is on its way: a row that names him by
      // his typed name. Then the family pays for Ava by card.
      setSignedIn(null);
      tables();
      await byEtransfer(signup("pat@example.com", [BEN]));
      const benRow = () => rowOf("Ben Reyes") as Row;
      const benBefore = JSON.stringify(benRow());
      await byCard(signup("pat@example.com", [AVA_TYPED]));
      logged = [];
      const status = await deliver();
      check(
        "Ava's card payment leaves Ben's row as it was: waiting on his e-transfer, not paid by card",
        status === 200 && JSON.stringify(benRow()) === benBefore && benRow().status === "invited" && benRow().payment_method === "etransfer",
        benRow()
      );
      check("and his hold still waits on his transfer", holdOf("pat@example.com", "n:ben reyes")?.kind === "etransfer", familyHolds("pat@example.com"));
      check("Ava's seat is paid: her hold and her sign-up record", rowsOf("seat_holds").some((h) => h.seat_key === "n:ava reyes" && h.status === "paid") && rowsOf("enrollments").some((e) => e.participant_name === "Ava Reyes" && e.status === "paid"), familyHolds("pat@example.com"));
      check("the payment is logged as settled onto no invitation", logged.some((line) => line.includes("Payment settled to no invite")), logged);

      // Ben's own card payment settles onto his own row.
      await byCard(signup("pat@example.com", [BEN]));
      await deliver();
      check("Ben's own card payment settles onto the row that names him", benRow().status === "paid" && benRow().payment_method === "card", benRow());
    }
    {
      // A private block: the email is only read once the payer has shown an
      // invitation, so Cal pays from his link and Ava with him. Ben's
      // e-transfer row is waiting.
      setSignedIn(null);
      tables({
        cohorts: [cohortRow("et", { visibility: "private" })],
        cohort_invites: [
          invitation("i-cal", { user_id: null }),
          invitation("r-ben", { user_id: null, token: "token-r-ben", payment_method: "etransfer", player_name: "Ben Reyes", payment_note: "Ben Reyes", invited_at: "2026-12-01T10:00:00.000Z", expires_at: inHours(40) }),
        ],
        seat_holds: [
          { id: "00000000-0000-4000-7000-0000000000b1", cohort_id: "et", email: HOLDER.email, seat_key: "n:ben reyes", kind: "etransfer", status: "held", expires_at: inHours(40), paid_at: null, credit_booking_id: null, invite_id: "r-ben" },
        ],
      });
      const card = await byCard(signup(HOLDER.email, [CAL, AVA_TYPED]), "token-i-cal");
      const status = await deliver();
      check("Cal's invitation is settled by its id", card.status === 200 && status === 200 && invite("i-cal").status === "paid", { card, rows: invites() });
      check("Ava's payment does not settle onto Ben's row, which still waits on his e-transfer", invite("r-ben").status === "invited" && invite("r-ben").payment_method === "etransfer" && holdOf(HOLDER.email, "n:ben reyes")?.status === "held", { row: invite("r-ben"), holds: familyHolds(HOLDER.email) });
      const told = mail.sent.filter((m) => /matched no invite|no invite/i.test(String(m.subject)));
      check("and the coach is told, once, that her payment settled onto no invitation", told.length === 1, subjects());
      await deliver();
      check("a second delivery tells nobody again", mail.sent.filter((m) => /matched no invite|no invite/i.test(String(m.subject))).length === 1, subjects());
    }

    // ── A card checkout never shortens an e-transfer's hold ─────────────────
    console.log(`\nA card checkout never shortens an e-transfer's hold ${on}`);
    {
      // A group of two places. Signed out, a family records an e-transfer
      // for two typed children, then opens a card checkout for both and
      // leaves it.
      const PAT = "pat@example.com";
      const start = async (players: Player[] = [BEN, CAL]) => {
        setSignedIn(null);
        tables({ cohorts: [cohortRow("et", { capacity_min: 2, capacity_max: 2 })] });
        return byEtransfer(signup(PAT, players));
      };
      const first = await start();
      const before = familyHolds(PAT);
      check(
        "the e-transfer holds both children's seats, each on its own row, for the block's hold time",
        first.sent.status === 200 && before.length === 2 && before.every((h) => h.includes("|etransfer|held|row=") && !h.includes("row=-") && h.endsWith("|2880m")),
        { first, before }
      );
      const card = await byCard(signup(PAT, [BEN, CAL]));
      check("the family opens a card checkout for both", card.status === 200 && metadata().seatHoldIds.split(",").length === 2, { card, meta: metadata() });
      check("their holds are the e-transfer's still: its kind, its rows, its own time, not the card's 35 minutes", JSON.stringify(familyHolds(PAT)) === JSON.stringify(before), { before, after: familyHolds(PAT) });
      await minutesOn(36, async () => {
        check("past the card's 35 minutes both seats are still held", liveFamilyHolds(PAT).length === 2, familyHolds(PAT));
        const other = await byCard(signup("other@example.com", [DEE], "Lee Okafor"));
        check("another family is refused: the group is full", other.status === 409, other);
        // As the case went before: the other family pays, then the coach
        // marks the first family's transfers paid.
        if (other.status === 200) await deliver();
        const marks = [];
        for (const name of ["Ben Reyes", "Cal Reyes"]) marks.push(await quiet(() => adminMarkInvitePaid("et", String(rowOf(name)?.id))));
        const paid = await paidSeatsIn("et");
        check("the coach marks both transfers paid: the group never reads more paid than its two places", marks.every((m) => m.ok) && paid === 2, { marks, paid });
      });

      // A card payment that completes still settles its seats.
      await start([BEN]);
      await byCard(signup(PAT, [BEN, CAL]));
      check("a card checkout for him and a brother: his hold is the e-transfer's, the brother's the card's for 35 minutes", familyHolds(PAT).some((h) => h.startsWith("n:ben reyes|etransfer|held|") && h.endsWith("|2880m")) && familyHolds(PAT).includes("n:cal reyes|card|held|row=-|$20=-|35m"), familyHolds(PAT));
      check(
        "paid, both holds are paid seats",
        (await deliver()) === 200 && rowsOf("seat_holds").filter((h) => h.email === PAT).length === 2 && rowsOf("seat_holds").every((h) => h.status === "paid"),
        familyHolds(PAT)
      );

      // A test payment releases nothing that belongs to the e-transfer.
      await start([BEN]);
      const benHold = familyHolds(PAT);
      await byCard(signup(PAT, [BEN, CAL]));
      const event = completedEvent(stripe.created[0], { livemode: false });
      const res = await quiet(() => withLiveCard(() => webhook(new NextRequest("http://localhost/api/webhooks/stripe", { method: "POST", headers: event.headers, body: event.body }))));
      check(
        "a test payment gives back the card's seat and leaves the e-transfer's hold as it stood",
        res.status === 200 && JSON.stringify(familyHolds(PAT)) === JSON.stringify(benHold) && rowOf("Ben Reyes")?.status === "invited" && rowOf("Ben Reyes")?.payment_method === "etransfer",
        { benHold, after: familyHolds(PAT), row: rowOf("Ben Reyes") }
      );

      // With no card key at all (a local test run) the checkout is a test
      // payment too. The block is set to card since: a block set to
      // e-transfer offers no card without a live key.
      await start([BEN]);
      rowsOf("cohorts")[0].payment_mode = "card";
      const standing = familyHolds(PAT);
      const mock = await quiet(() =>
        checkout(
          new NextRequest("http://localhost/api/checkout", {
            method: "POST",
            headers: { "content-type": "application/json", "x-forwarded-for": `203.0.250.${(caller++ % 200) + 1}` },
            body: JSON.stringify({
              cohortId: "et",
              enrollmentRowNumber: 2,
              enrollmentMeta: signup(PAT, [BEN, CAL]),
              rowToken: issueRowToken({ secret: process.env.SUPABASE_SERVICE_ROLE_KEY, cohortId: "et", email: PAT, rowNumbers: [2], now: Date.now() }),
              [FILL_TIME_FIELD]: 60000,
            }),
          })
        )
      );
      await quiet(() => runAfter());
      check("a checkout with no card key gives back its own seat and leaves the e-transfer's hold as it stood", mock.status === 200 && standing.length === 1 && JSON.stringify(familyHolds(PAT)) === JSON.stringify(standing), { status: mock.status, standing, after: familyHolds(PAT) });
    }

    // ── A card payment from an old tab ──────────────────────────────────────
    console.log(`\nA card payment from an old tab never settles onto a row that waits on another player's e-transfer ${on}`);
    {
      // A private block, signed out. The coach sent an invitation to the
      // family's email alone. A card checkout for Cal is opened from its
      // link and left open; then Ben's "I've sent it" lands on that row.
      const told = () => mail.sent.filter((m) => /matched no invite|no invite/i.test(String(m.subject)));
      const start = async (cardFor: Player[], transferFor: Player[]) => {
        setSignedIn(null);
        tables({ cohorts: [cohortRow("et", { visibility: "private" })], cohort_invites: [invitation("i-open", { user_id: null })] });
        const card = await byCard(signup(HOLDER.email, cardFor), link);
        const sent = (await byEtransfer(signup(HOLDER.email, transferFor), link)).sent;
        mail.sent = [];
        return { card, sent };
      };
      const state = () => JSON.stringify({ rows: invites(), holds: rowsOf("seat_holds"), records: rowsOf("enrollments"), flags: rowsOf("payment_flags") });

      const opened = await start([CAL], [BEN]);
      check("the checkout for Cal names the invitation's row", opened.card.status === 200 && metadata(0).inviteId === "i-open" && metadata(0).invitePlayer === "0", { opened, meta: metadata(0) });
      check(
        "Ben's \"I've sent it\" lands on that row: it names him and waits on his e-transfer",
        opened.sent.status === 200 && invites().length === 1 && invite("i-open").player_name === "Ben Reyes" && invite("i-open").payment_method === "etransfer" && holdOf(HOLDER.email, "n:ben reyes")?.invite_id === "i-open",
        { opened, rows: invites(), holds: familyHolds(HOLDER.email) }
      );
      const benBefore = JSON.stringify(invite("i-open"));
      const benHold = JSON.stringify(holdOf(HOLDER.email, "n:ben reyes"));
      // Cal is paid for in the old tab.
      const status = await deliver(0);
      check("Cal's payment leaves Ben's row as it was: waiting on his e-transfer, unpaid, not paid by card", status === 200 && JSON.stringify(invite("i-open")) === benBefore && invite("i-open").status === "invited", invite("i-open"));
      check("and Ben's hold still waits on his transfer", JSON.stringify(holdOf(HOLDER.email, "n:ben reyes")) === benHold && holdOf(HOLDER.email, "n:ben reyes")?.kind === "etransfer", familyHolds(HOLDER.email));
      check(
        "Cal's payment lands on no row: his seat is paid on his own hold and sign-up record",
        invites().length === 1 && rowsOf("seat_holds").some((h) => h.seat_key === "n:cal reyes" && h.status === "paid") && rowsOf("enrollments").some((e) => e.participant_name === "Cal Reyes" && e.status === "paid"),
        { rows: invites(), holds: familyHolds(HOLDER.email) }
      );
      check("the coach is told, once, that his payment settled onto no invitation", told().length === 1, subjects());
      const after = state();
      const again = await deliver(0);
      check("delivered again, nothing changes and nobody is told again", again === 200 && state() === after && told().length === 1, subjects());
      const marked = await quiet(() => adminMarkInvitePaid("et", "i-open"));
      check("Ben's transfer arrives and the coach marks it: his row reads paid by e-transfer", marked.ok && invite("i-open").status === "paid" && invite("i-open").payment_method === "etransfer", { marked, row: invite("i-open") });

      // The children in another order: the checkout is for both, and the
      // e-transfer sign-up then gives Ben the invitation and Cal a row of
      // his own. Each card-paid seat lands on its own child's row.
      const both = await start([CAL, BEN], [BEN, CAL]);
      const calRow = () => rowOf("Cal Reyes") as Row;
      check(
        "both children sign up by e-transfer after a card checkout for both: Ben has the invitation's row, Cal one of his own",
        both.card.status === 200 && both.sent.status === 200 && invite("i-open").player_name === "Ben Reyes" && Boolean(calRow()) && calRow().id !== "i-open" && calRow().payment_method === "etransfer",
        { both, rows: invites() }
      );
      const paidBoth = await deliver(0);
      const session = stripe.created[0].id;
      check(
        "paid from the old tab, Cal's seat settles onto Cal's own row and Ben's onto Ben's",
        paidBoth === 200 && [calRow(), invite("i-open")].every((r) => r.status === "paid" && r.payment_method === "card" && String(r.payment_note).includes(session)) && invites().length === 2,
        invites()
      );
      check("every seat is counted once, and the coach is told of no unmatched payment", (await paidSeatsIn("et")) === 2 && told().length === 0, subjects());
      const settled = state();
      check("delivered again, nothing changes", (await deliver(0)) === 200 && state() === settled && told().length === 0, subjects());

      // A session made before this change names no player by place: it
      // settles onto the row its id names, as it did.
      await start([CAL], [BEN]);
      const old = stripe.created[0].params.metadata as Record<string, string>;
      delete old.playerParticipantIds;
      delete old.playerCreditBookingIds;
      delete old.invitePlayer;
      check("a session made before this change settles onto the row it names, as it did", (await deliver(0)) === 200 && invite("i-open").status === "paid" && invite("i-open").payment_method === "card", invite("i-open"));
    }

    // ── (c) A $20 used by card is counted ───────────────────────────────────
    console.log(`\n(c) A $20 used by card is counted ${on}`);
    const twiceLines = () => (rowsOf("payment_flags") as Row[]).filter((f) => f.kind === "credit_quoted_twice" && !f.resolved_at);
    /** Ava's seat in another block, whose written agreement took the same $20 off. */
    const otherBlock = (over: Row = {}) => ({
      cohorts: [cohortRow("et"), cohortRow("et2")],
      cohort_invites: [
        invitation("i-ava", { participant_id: AVA_ID }),
        invitation("r-two", { cohort_id: "et2", participant_id: AVA_ID, payment_method: "etransfer", invited_at: "2026-11-01T10:00:00.000Z", expires_at: inHours(-24), status: "expired", ...over }),
      ],
      seat_holds: [
        { id: "00000000-0000-4000-7000-0000000000c1", cohort_id: "et2", email: HOLDER.email, seat_key: `p:${AVA_ID}`, kind: "etransfer", status: "held", expires_at: inHours(-24), paid_at: null, credit_booking_id: CREDIT_A, invite_id: "r-two", created_at: "2026-11-01T10:00:00.000Z" },
      ],
    });
    {
      // The $20 is first used by card.
      setSignedIn(HOLDER);
      tables({ participants: [avaOnFile], assessment_bookings: [avaCredit()], ...otherBlock() });
      const card = await byCard(signup(HOLDER.email, [AVA]));
      check("the card is charged the price with her $20 off: no amount changed", card.status === 200 && JSON.stringify(lineItems()) === JSON.stringify([`1x${PRICE - CREDIT}`]), { card, lines: lineItems() });
      check("the session says which seat's $20 it is, by place", metadata().playerCreditBookingIds === CREDIT_A && metadata().playerParticipantIds === AVA_ID, metadata());
      const status = await deliver();
      check("the payment settles her seat and marks the $20 used", status === 200 && invite("i-ava").status === "paid" && rowsOf("assessment_bookings")[0].credit_status === "applied", { row: invite("i-ava"), bookings: rowsOf("assessment_bookings") });
      check("and her row names the $20 its price took off", invite("i-ava").credit_booking_id === CREDIT_A, invite("i-ava"));
      check("one paid seat on that $20: the coach has no line", twiceLines().length === 0, twiceLines());
      await deliver();
      check("delivered again: the same name, still no line", invite("i-ava").credit_booking_id === CREDIT_A && twiceLines().length === 0, twiceLines());
      // Her late e-transfer for the other block arrives, at the amount its
      // agreement states: the same $20 off a second paid seat.
      const marked = await quiet(() => adminMarkInvitePaid("et2", "r-two"));
      check(
        "the same $20 then comes off a second paid seat: the card-paid seat is counted, and the coach has one line, on the second",
        marked.ok && twiceLines().length === 1 && twiceLines()[0].ref === `${CREDIT_A}|r-two` && twiceLines()[0].cohort_id === "et2",
        { marked, lines: rowsOf("payment_flags") }
      );
    }
    {
      // The count runs after a card payment settles. The checkout is opened
      // with the $20 off; before the money lands, the e-transfer seat in
      // the other block is marked paid on the same $20.
      setSignedIn(HOLDER);
      tables({ participants: [avaOnFile], assessment_bookings: [avaCredit()], cohorts: [cohortRow("et"), cohortRow("et2")], cohort_invites: [invitation("i-ava", { participant_id: AVA_ID })] });
      await byCard(signup(HOLDER.email, [AVA]));
      const now = [...rowsOf("cohort_invites"), ...(otherBlock({ status: "paid", paid_at: "2026-12-01T10:00:00.000Z", credit_booking_id: CREDIT_A }).cohort_invites.slice(1) as Row[])];
      setTables({
        cohorts: rowsOf("cohorts"),
        cohort_invites: now,
        enrollments: rowsOf("enrollments"),
        participants: rowsOf("participants"),
        assessment_bookings: rowsOf("assessment_bookings").map((b) => ({ ...b, credit_status: "applied" })),
        cohort_sessions: [],
        seat_holds: rowsOf("seat_holds"),
        payment_flags: rowsOf("payment_flags"),
        submission_limits: rowsOf("submission_limits"),
      });
      check("before the card payment lands there is one paid seat on the $20, and no line", twiceLines().length === 0, twiceLines());
      const status = await deliver();
      check(
        "the card payment settles, its row names the $20, and the count runs: one line, on the seat paid second",
        status === 200 && invite("i-ava").status === "paid" && invite("i-ava").credit_booking_id === CREDIT_A && twiceLines().length === 1 && twiceLines()[0].ref === `${CREDIT_A}|i-ava` && twiceLines()[0].cohort_id === "et",
        { row: invite("i-ava"), lines: rowsOf("payment_flags") }
      );
      await deliver();
      check("delivered again: still one line", twiceLines().length === 1 && rowsOf("payment_flags").filter((f) => f.kind === "credit_quoted_twice").length === 1, rowsOf("payment_flags"));
    }
    {
      // A test payment (test keys) names and counts nothing.
      setSignedIn(HOLDER);
      tables({ participants: [avaOnFile], assessment_bookings: [avaCredit()], cohort_invites: [invitation("i-ava", { participant_id: AVA_ID })] });
      await byCard(signup(HOLDER.email, [AVA]));
      const event = completedEvent(stripe.created[0], { livemode: false });
      const res = await quiet(() => withLiveCard(() => webhook(new NextRequest("http://localhost/api/webhooks/stripe", { method: "POST", headers: event.headers, body: event.body }))));
      check("a test payment settles no seat, uses no $20 and names none", res.status === 200 && invite("i-ava").status === "invited" && !invite("i-ava").credit_booking_id && rowsOf("assessment_bookings")[0].credit_status === "unused", { row: invite("i-ava"), bookings: rowsOf("assessment_bookings") });
    }
  }
  setSeatClaimRule("0016");
  forgetSeatClaimRule();
  setSignedIn(null);

  if (failed > 0) {
    console.error(`\n${failed} card-then-e-transfer check(s) FAILED.`);
    process.exit(1);
  }
  console.log("\nAll card-then-e-transfer checks passed.");
}

main().catch((err) => {
  Object.assign(console, loud);
  console.error(err);
  process.exit(1);
});
