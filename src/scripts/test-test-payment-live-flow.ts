// Run from project root: npx tsx src/scripts/test-test-payment-live-flow.ts
//
// Pins backlog #136 (owner 2026-12-24): a test card payment on an enrollment
// shows the family what a real one will, and still counts for nothing.
//
//   1. settlementPlan: a test payment sends the account email, and nothing
//      else in any plan moved.
//   2. settleEnrollmentPayment on a test outcome: the delivery that claims the
//      rows calls notifyAccount once with { rowStatus: "test_paid", notify:
//      true }; a redelivery sends nothing; the holds are released; no credit,
//      no invite, no confirmation, no coach email.
//   3. The page after paying: on Stripe, test keys included, it is the live
//      page, signed in and signed out; mock mode keeps the test page; the
//      e-transfer page is as it was.
//   4. The dashboard: test_paid reads enrolled, a cancelled cohort wins, and
//      no family-facing reader says "Test enrollment" or "no money was taken".
//   5. The coach's admin still says "Test payment".
//   6. What must not move: seats count paid only, the test rows a refund may
//      reverse, the assessment's test booking and its page, mock mode.
//
// Pure: it calls pure functions and reads source files. No network, no
// database, no env. Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cardPaymentIsLive, cardPaymentIsTest, enrollPaymentPageIsTest } from "../lib/payments";
import {
  TEST_PAYMENT_ENROLL_LINE,
  TEST_PAYMENT_HEADING,
  WAY_BACK_NEW_LINK,
  WAY_BACK_SIGN_IN,
  bookedConfirmation,
  enrollConfirmation,
} from "../lib/paymentConfirmation";
import {
  REVERSE_FROM_TEST,
  bookingPaid,
  bookingPaymentPlan,
  reversalReleasesInvite,
  reverseFrom,
  settleFrom,
  settlementPlan,
} from "../lib/stripeOutcome";
import {
  settleEnrollmentPayment,
  type SettlementDeps,
  type SettlementInput,
} from "../lib/paymentSettlement";
import {
  ENROLLMENT_CHIP,
  enrollmentIsActive,
  enrollmentNote,
  enrollmentState,
} from "../lib/dashboardState";
import { PAYMENT_STATUS_LABELS, statusLabel } from "../lib/adminLabels";
import { seatsFromSnapshot } from "../lib/seatCount";

let failures = 0;
function check(name: string, actual: unknown, expected: unknown = true) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    console.log(`  ✓ ${name}`);
  } else {
    failures++;
    console.error(`  ✗ ${name}
      expected ${e}
      got      ${a}`);
  }
}

const ROOT = process.cwd();
// Either line ending: this repo is checked out with CRLF on Windows.
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");

async function main() {
  // ─── 1. The plan ────────────────────────────────────────────────────────────

  console.log("1. settlementPlan: a test payment sends the account email, and nothing else moved");
  {
    check("paid: rows paid, credits spent, invites settled, account told", settlementPlan("paid"), {
      rowStatus: "paid",
      applyCredits: true,
      settleInvites: true,
      notifyAccount: true,
    });
    check("test: test rows, no credit, no invite, and the account email", settlementPlan("test"), {
      rowStatus: "test_paid",
      applyCredits: false,
      settleInvites: false,
      notifyAccount: true,
    });
    check("unpaid: nothing at all", settlementPlan("unpaid"), {
      rowStatus: null,
      applyCredits: false,
      settleInvites: false,
      notifyAccount: false,
    });
  }

  // ─── 2. One delivery, then the same one again ───────────────────────────────

  console.log("2. settleEnrollmentPayment on a test payment");
  {
    type World = {
      rows: Map<string, string>;
      sheet: Map<number, string>;
      notified: { rowStatus: string; notify: boolean }[];
      holds: { ids: string[]; paid: boolean }[];
      calls: string[];
    };
    const world = (rowStatus = "pending"): World => ({
      rows: new Map([["e1", rowStatus], ["e2", rowStatus]]),
      sheet: new Map([[5, rowStatus], [6, rowStatus]]),
      notified: [],
      holds: [],
      calls: [],
    });
    const deps = (w: World): SettlementDeps => ({
      readEnrollmentStatuses: async (ids) => ids.map((id) => w.rows.get(id) ?? ""),
      flipSheetRows: async ({ rowNumbers, from, to }) => {
        const moved = rowNumbers.filter((n) => from.includes(w.sheet.get(n) ?? ""));
        moved.forEach((n) => w.sheet.set(n, to));
        return { moved: [...moved], own: [...rowNumbers], unresolved: [] };
      },
      settleHolds: async (ids, paid) => void w.holds.push({ ids: [...ids], paid }),
      applyCredit: async () => void w.calls.push("applyCredit"),
      recordSheetCredit: async () => void w.calls.push("recordSheetCredit"),
      requiresInvite: async () => {
        w.calls.push("requiresInvite");
        return true;
      },
      settleInvite: async () => {
        w.calls.push("settleInvite");
        return { matched: true };
      },
      flagDuplicate: async () => void w.calls.push("flagDuplicate"),
      noteDoublePayments: async () => void w.calls.push("noteDoublePayments"),
      moveEnrollments: async (ids, from, to) => {
        const moved = ids.filter((id) => from.includes(w.rows.get(id) ?? ""));
        moved.forEach((id) => w.rows.set(id, to));
        return moved;
      },
      emailUnmatched: async () => void w.calls.push("emailUnmatched"),
      notifyAccount: async (params) => void w.notified.push({ ...params }),
      reopenIfDraft: async () => {
        w.calls.push("reopenIfDraft");
        return null;
      },
      claimCancelledNotice: async () => {
        w.calls.push("claimCancelledNotice");
        return null;
      },
      emailClosedCohort: async () => void w.calls.push("emailClosedCohort"),
      confirmCohort: async () => void w.calls.push("confirmCohort"),
      log: () => {},
      warn: () => {},
    });
    const input = (outcome: "paid" | "test"): SettlementInput => ({
      sessionId: "cs_test_136",
      outcome,
      cohortId: "coh_1",
      contactEmail: "dana@example.com",
      sheetRows: [5, 6],
      enrollmentIds: ["e1", "e2"],
      creditBookingIds: ["bk_1"],
      perCreditCents: 2000,
      inviteId: "inv_1",
      participantIds: ["p1", "p2"],
      holdIds: ["h1", "h2"],
    });

    const w = world();
    const first = await settleEnrollmentPayment(deps(w), input("test"));
    check("the claiming delivery settles and speaks", first, { stage: "settled", spoke: true });
    check("…its rows read test_paid, in the database and the Sheet", [[...w.rows.values()], [...w.sheet.values()]], [["test_paid", "test_paid"], ["test_paid", "test_paid"]]);
    check("…the account email is asked for once, for a test row, to be sent", w.notified, [{ rowStatus: "test_paid", notify: true }]);
    check("…its holds are released, never marked paid", w.holds.length > 0 && w.holds.every((h) => h.paid === false && h.ids.join() === "h1,h2"));
    check("…no credit, no invite, no confirmation, no coach email, no cohort read", w.calls, []);

    const again = await settleEnrollmentPayment(deps(w), input("test"));
    check("the same event delivered again is a redelivery", again, { stage: "redelivery", spoke: false });
    check("…and sends nothing: still one account email", w.notified, [{ rowStatus: "test_paid", notify: true }]);
    check("…still nothing spent, settled, confirmed or sent to the coach", w.calls, []);
    check("…and the rows stay test rows", [...w.rows.values()], ["test_paid", "test_paid"]);

    for (const status of ["paid", "pending_etransfer", "refunded"]) {
      const other = world(status);
      const result = await settleEnrollmentPayment(deps(other), input("test"));
      check(`a test payment on rows that read ${status}: nothing moved, no email, its holds released`, [result.spoke, [...other.rows.values()], other.notified, other.holds.every((h) => !h.paid) && other.holds.length > 0, other.calls], [false, [status, status], [], true, []]);
    }

    const live = world();
    await settleEnrollmentPayment(deps(live), input("paid"));
    check("a live payment is as it was: paid rows, the account told once, its credit and invite settled, its holds paid", [
      [...live.rows.values()],
      live.notified,
      live.calls.includes("applyCredit") && live.calls.includes("settleInvite") && live.calls.includes("confirmCohort"),
      live.holds.every((h) => h.paid === true) && live.holds.length > 0,
    ], [["paid", "paid"], [{ rowStatus: "paid", notify: true }], true, true]);

    const hook = read("src/app/api/webhooks/stripe/route.ts");
    const notifyBlock = hook.slice(hook.indexOf("notifyAccount: async ({ rowStatus, notify }) => {"), hook.indexOf("reopenIfDraft: () =>"));
    check("the webhook sends the account email only on the plan's word", notifyBlock.includes("if (newId && notify) {") && notifyBlock.includes("} else if (supabaseEnrollmentId && contactEmail && notify) {"));
    check("…and a row it has to save takes the payment's own status, test_paid for a test", notifyBlock.includes("status: rowStatus,"));
    const settle = read("src/lib/paymentSettlement.ts");
    check("the account email goes from the claiming delivery only", /if \(speaks\) \{[\s\S]*?await deps\.notifyAccount\(\{ rowStatus: to, notify: plan\.notifyAccount \}\);\s*\} else \{/.test(settle));
    check("the credits and the invites are still live money only", settle.includes("if (plan.applyCredits) {") && settle.includes("plan.settleInvites"));
  }

  // ─── 3. The page after paying ───────────────────────────────────────────────

  console.log("3. The page after an enrollment's card payment");
  {
    type Env = { stripeKey?: string; vercelEnv?: string };
    const TEST_KEYS: Env = { stripeKey: "sk_test_abc", vercelEnv: "production" };
    const LIVE_KEYS: Env = { stripeKey: "sk_live_abc", vercelEnv: "production" };
    const MOCK: Env = { stripeKey: undefined, vercelEnv: "preview" };
    const LOCAL: Env = { stripeKey: "", vercelEnv: undefined };
    // The page's own expression, pinned against its source below.
    const page = (env: Env, opts: { viaEtransfer?: boolean; signedIn: boolean; firstName?: string | null }) =>
      enrollConfirmation({
        viaEtransfer: opts.viaEtransfer === true,
        testPayment: !opts.viaEtransfer && enrollPaymentPageIsTest(env),
        signedIn: opts.signedIn,
        firstName: opts.firstName ?? null,
      });

    check("Stripe test keys: not the test page", enrollPaymentPageIsTest(TEST_KEYS), false);
    check("a restricted test key, with spaces: not the test page", enrollPaymentPageIsTest({ stripeKey: " rk_test_abc ", vercelEnv: "preview" }), false);
    check("Stripe live keys: not the test page", enrollPaymentPageIsTest(LIVE_KEYS), false);
    check("mock mode on a preview: the test page", enrollPaymentPageIsTest(MOCK), true);
    check("mock mode in local development: the test page", enrollPaymentPageIsTest(LOCAL), true);
    check("no key in production: no card payment is taken, so no test page", enrollPaymentPageIsTest({ stripeKey: "", vercelEnv: "production" }), false);

    for (const signedIn of [false, true]) {
      const who = signedIn ? "signed in" : "signed out";
      const onTest = page(TEST_KEYS, { signedIn, firstName: signedIn ? "Sam" : null });
      const onLive = page(LIVE_KEYS, { signedIn, firstName: signedIn ? "Sam" : null });
      check(`test keys, ${who}: word for word the page a live payment shows`, onTest, onLive);
      check(`…${who}: "Payment Received", enrolled, with next steps`, [onTest.badge, onTest.icon, onTest.heading, onTest.nextSteps.length > 0], ["Payment Received", "check", signedIn ? "Sam, you're enrolled." : "You're enrolled.", true]);
      check(`…${who}: nothing of the test page`, /test payment|test mode|no money was taken|Nothing was booked/i.test(JSON.stringify(onTest)), false);
      check(`…${who}: the tab reads Enrollment Confirmed`, onTest.title, "Enrollment Confirmed");
    }
    const guest = page(TEST_KEYS, { signedIn: false });
    check("test keys, signed out: the steps send the family to the account email the webhook now sends", guest.nextSteps[0].startsWith("Check your email for the link to set up your account"));
    check("…with the two ways back in", guest.links, [WAY_BACK_SIGN_IN, WAY_BACK_NEW_LINK]);
    const member = page(TEST_KEYS, { signedIn: true });
    check("test keys, signed in: the first step is the dashboard, and no link is added", [member.nextSteps[0].startsWith("This enrollment is on your dashboard"), member.links], [true, []]);

    for (const signedIn of [false, true]) {
      const mock = page(MOCK, { signedIn, firstName: "Sam" });
      check(`mock mode, ${signedIn ? "signed in" : "signed out"}: the test page, as before`, [mock.title, mock.badge, mock.icon, mock.heading, mock.lead, mock.nextSteps, mock.links], ["Test payment", "Test payment", "info", TEST_PAYMENT_HEADING, TEST_PAYMENT_ENROLL_LINE, [], []]);
    }

    for (const env of [TEST_KEYS, LIVE_KEYS, MOCK]) {
      for (const signedIn of [false, true]) {
        const transfer = page(env, { viaEtransfer: true, signedIn, firstName: "Sam" });
        check(`e-transfer (${env.stripeKey ?? "no key"}, ${signedIn ? "signed in" : "signed out"}): Spot Held, never a test page`, [transfer.badge, transfer.heading], ["Spot Held", "Sam, your spot is held."]);
      }
    }

    const confirmed = read("src/app/enroll/[cohortId]/confirmed/page.tsx");
    check("the page decides it as above", confirmed.includes("testPayment: !viaEtransfer && enrollPaymentPageIsTest(),"));
    check("…and its tab title the same way", confirmed.includes('testPayment: sp.etransfer !== "1" && enrollPaymentPageIsTest(),'));
    check("…it no longer reads the test-key rule", confirmed.includes("cardPaymentIsTest"), false);
    check("…and writes no payment words of its own", /Check your email|Payment Received|Enrollment Confirmed|test_paid|isMock/.test(confirmed), false);

    check("the test-key rule itself is as it was: a test key is a test payment", [cardPaymentIsTest(TEST_KEYS), cardPaymentIsTest(MOCK), cardPaymentIsTest(LIVE_KEYS)], [true, true, false]);
    check("'pay by card instead' is still offered on live keys only", [cardPaymentIsLive(TEST_KEYS), cardPaymentIsLive(MOCK), cardPaymentIsLive(LIVE_KEYS)], [false, false, true]);
  }

  // ─── 4. The family's dashboard ──────────────────────────────────────────────

  console.log("4. The dashboard and /profile");
  {
    const row = (status: string) => ({ status });
    const etransfer = { dbStatus: "inviting", paymentMode: "etransfer" } as const;
    const card = { dbStatus: "confirmed", paymentMode: "card" } as const;
    const cancelled = { dbStatus: "cancelled", paymentMode: "card" } as const;
    check("test_paid reads enrolled, on a card block", enrollmentState(row("test_paid"), card as never), "enrolled");
    check("…and on an e-transfer block", enrollmentState(row("test_paid"), etransfer as never), "enrolled");
    check("…with no cohort read", enrollmentState(row("test_paid"), null), "enrolled");
    check("a cancelled cohort wins over a test payment", enrollmentState(row("test_paid"), cancelled as never), "cancelled");
    check("…as it wins over a paid one", enrollmentState(row("paid"), cancelled as never), "cancelled");
    const state = enrollmentState(row("test_paid"), card as never);
    check("its chip reads Enrolled, in lime, as a paid row's", [ENROLLMENT_CHIP[state], ENROLLMENT_CHIP[enrollmentState(row("paid"), card as never)]], [{ label: "Enrolled", tone: "lime" }, { label: "Enrolled", tone: "lime" }]);
    check("…with no line under it", enrollmentNote(state), null);
    check("…and its classes are the player's own", enrollmentIsActive(state), true);
    check("the test state is gone", Object.keys(ENROLLMENT_CHIP).includes("test"), false);
    check("the other rows read as before", ["pending", "pending_etransfer", "refunded", "disputed", "other"].map((s) => enrollmentState(row(s), card as never)), ["payment-pending", "payment-pending", "refunded", "disputed", "on-file"]);

    const familyFacing = [
      "src/lib/dashboardState.ts",
      "src/lib/dashboardCalm.ts",
      "src/app/dashboard/DashboardView.tsx",
      "src/app/dashboard/page.tsx",
      "src/app/profile/ProfileView.tsx",
      "src/app/profile/page.tsx",
    ].map((path) => [path, read(path)] as const);
    for (const [path, source] of familyFacing) {
      check(`${path}: no "Test enrollment", no "no money was taken"`, /Test enrollment|test enrollment|no money was taken/.test(source), false);
    }
    const chips = Object.values(ENROLLMENT_CHIP).map((c) => c.label);
    check("no chip says test", chips.some((label) => /test/i.test(label)), false);
  }

  // ─── 5. The coach's admin ───────────────────────────────────────────────────

  console.log("5. The admin tells the truth");
  {
    check("test_paid is still Test payment", statusLabel(PAYMENT_STATUS_LABELS, "test_paid"), "Test payment");
    check("paid is still Paid", statusLabel(PAYMENT_STATUS_LABELS, "paid"), "Paid");
    const admin = read("src/app/admin/cohorts/[id]/AdminCohortDetailClient.tsx");
    check("…in its own grey, never a paid row's colour", admin.includes('test_paid: "bg-white/10 text-white/70",'));
  }

  // ─── 6. What must not move ──────────────────────────────────────────────────

  console.log("6. A test payment still counts for nothing");
  {
    const rows = (status: string) => ({
      header: ["timestamp", "cohort_id", "status"],
      rows: [["t", "coh_1", "paid"], ["t", "coh_1", status]],
    });
    check("a test row takes no seat", seatsFromSnapshot(rows("test_paid"), "coh_1", 8), 7);
    check("a paid row takes one", seatsFromSnapshot(rows("paid"), "coh_1", 8), 6);
    check("a test payment still settles a pending row only", [...settleFrom("test")], ["pending"]);
    check("a test refund or dispute still reverses test rows only", [[...reverseFrom(false)], [...REVERSE_FROM_TEST]], [["pending", "test_paid"], ["pending", "test_paid"]]);
    check("a test reversal still gives back no invite", reversalReleasesInvite(null, "cs_test_136", false), false);

    check("an assessment's test payment is still a test booking", bookingPaid("test"), "test");
    check("…which holds no slot, earns no $20 and sends nothing", bookingPaymentPlan("test"), { status: "test", paid: false, holdsSlot: false, sendEmails: false });
    check("…and its page is still the test page", bookedConfirmation({ testPayment: true }).heading, TEST_PAYMENT_HEADING);
    const booked = read("src/app/assessment/booked/page.tsx");
    check("…decided on test keys too, as before", booked.includes("testPayment: assessmentPriceCents() > 0 && cardPaymentIsTest()"));

    const checkout = read("src/app/api/checkout/route.ts");
    check("mock mode still writes test rows and gives its hold back", checkout.includes('status: rail === "mock" ? "test_paid" : "pending",') && /from: settleFrom\("test"\),\s*to: "test_paid",\s*\}\);[\s\S]{0,200}await releaseSeatHolds\(heldSeatIds\);/.test(checkout));
    const paidSeats = read("src/lib/paidSeats.ts");
    check("the seat rule still says a test payment is never a seat", paidSeats.includes("A test payment (test_paid) is never a seat."));
  }

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll test-payment live-flow checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
