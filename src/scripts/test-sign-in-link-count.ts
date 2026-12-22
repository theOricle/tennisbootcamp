// Run from project root: npx tsx src/scripts/test-sign-in-link-count.ts
//
// Pins backlog #128, point 9: what the sign-in link's count keeps when its
// table fails. The privacy page says the site keeps a scrambled code in
// place of each account, with the time, and deletes each one once it is a
// day old. The route (src/app/api/auth/sign-in-link/route.ts) runs whole
// here, against a database held in memory (./stub-seat-db) and a mail
// service that keeps what it is handed (./stub-route-run):
//
//   the table works    the link goes out, counted in the table as a keyed
//                      hash; a second ask inside the minute sends nothing;
//   the table fails    (it refuses the row, it is missing, a write fails, a
//                      read fails) the link still goes out, the sends are
//                      still limited to one a minute and five a day, and
//                      nothing is written to the account or to the table;
//   what is kept       a keyed hash and times, in the server's memory, each
//                      dropped once a day old, whether or not the table has
//                      answered since;
//   after an outage    a read that failed leaves no row behind, so the link
//                      goes again as soon as the table answers.
//
// Nothing leaves this process; sample people only (example.com).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import "./stub-server-only";
import { authUserOf, rowsOf, setAuthUsers, setReadFailure, setTables, setWriteFailure } from "./stub-seat-db";
import { NextRequest, mail, setSignedIn } from "./stub-route-run";
import { limitKeyHash } from "../lib/submissionLimits";
import { signInLinksHeldInMemory } from "../lib/submissionLimitsDb";
import {
  SIGN_IN_LINK_COOLDOWN_MS,
  SIGN_IN_LINK_DAILY_CAP,
  SIGN_IN_LINK_SCOPE,
  SIGN_IN_LINK_SUBJECT,
} from "../lib/signInLink";

process.env.RESEND_API_KEY = "stand-in";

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

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const SECRET = String(process.env.SUPABASE_SERVICE_ROLE_KEY);
const DAY_MS = 24 * 60 * 60 * 1000;

type Account = { id: string; email: string; user_metadata: Record<string, unknown> };
/** One account per case: the server's memory outlives a case, as it outlives a request. */
const account = (n: number): Account => ({
  id: `00000000-0000-4000-a000-00000000000${n}`,
  email: `family${n}@example.com`,
  user_metadata: { full_name: "Dana Reyes" },
});
const ACCOUNTS = [1, 2, 3, 4, 5, 6, 7].map(account);

/** A paid assessment booked under the account's address while nobody was signed in: its $20 waits. */
const waitingCredit = (a: Account, n: number) => ({
  id: `00000000-0000-4000-9000-00000000000${n}`,
  user_id: null,
  participant_id: null,
  email: a.email,
  name: "Dana Reyes",
  status: "completed",
  paid: true,
  credit_status: "unused",
  created_at: "2026-11-10T00:00:00.000Z",
});

function reset(a: Account, over: { credit?: boolean } = {}) {
  setTables({
    participants: [],
    profiles: [],
    assessment_bookings: over.credit === false ? [] : [waitingCredit(a, 1)],
    submission_limits: [],
  });
  setAuthUsers(ACCOUNTS);
  setSignedIn({ id: a.id, email: a.email });
  setWriteFailure(null);
  setReadFailure(null);
  mail.sent = [];
  mail.refuse = null;
  mail.onSend = null;
}

const realNow = Date.now;
/** Run with the server's clock at `at`. */
async function at<T>(when: number, run: () => Promise<T>): Promise<T> {
  Date.now = () => when;
  try {
    return await run();
  } finally {
    Date.now = realNow;
  }
}

async function main() {
  const { POST } = await import("../app/api/auth/sign-in-link/route");
  const ask = async () => {
    const res = await quiet(() =>
      POST(
        new NextRequest("http://localhost/api/auth/sign-in-link", {
          method: "POST",
          body: JSON.stringify({ next: "/dashboard" }),
          headers: { "content-type": "application/json" },
        })
      )
    );
    return { status: res.status, json: (await res.json()) as { ok?: boolean; error?: string } };
  };
  const linksTo = (a: Account) =>
    mail.sent.filter((m) => [m.to].flat().includes(a.email) && m.subject === SIGN_IN_LINK_SUBJECT && m.text.includes("/auth/callback?token_hash="));
  const counted = (a: Account) => rowsOf("submission_limits").filter((r) => r.key_hash === limitKeyHash(SECRET, "account", a.id));
  /** What the auth service holds for the account: the route must leave it as it was. */
  const untouched = (a: Account) => JSON.stringify(authUserOf(a.id)) === JSON.stringify(a);

  console.log("1. The table works: the link goes out, counted in the table");
  {
    const a = ACCOUNTS[0];
    reset(a);
    const first = await ask();
    check("the link goes to the account's own address", first.status === 200 && first.json.ok === true && linksTo(a).length === 1, { first, sent: mail.sent.length });
    check("it is counted once, as a keyed hash of the account", counted(a).length === 1 && counted(a)[0].scope === SIGN_IN_LINK_SCOPE && rowsOf("submission_limits").length === 1, rowsOf("submission_limits"));
    check("no counted row holds the account's id or address", !JSON.stringify(rowsOf("submission_limits")).includes(a.id) && !JSON.stringify(rowsOf("submission_limits")).includes(a.email));
    const second = await ask();
    check("a second ask inside the minute answers the same and sends nothing", second.status === 200 && second.json.ok === true && linksTo(a).length === 1 && counted(a).length === 1);
    check("nothing is written to the account", untouched(a));

    reset(ACCOUNTS[0], { credit: false });
    const none = await ask();
    check("with no credit waiting nothing is sent and nothing is counted", none.status === 200 && mail.sent.length === 0 && rowsOf("submission_limits").length === 0);
  }

  console.log("2. The table fails: the link still goes out, and the sends are still limited");
  const failures: { name: string; account: Account; fail: () => void }[] = [
    {
      name: "the table refuses the row (migration 0015 has not run)",
      account: ACCOUNTS[1],
      fail: () => setWriteFailure((table) => (table === "submission_limits" ? { code: "23514", message: "stand-in: check" } : null)),
    },
    {
      name: "the table is missing (migration 0011 has not run)",
      account: ACCOUNTS[2],
      fail: () => setWriteFailure((table) => (table === "submission_limits" ? { code: "42P01", message: "stand-in: no table" } : null)),
    },
    {
      name: "the write fails",
      account: ACCOUNTS[3],
      fail: () => setWriteFailure((table) => (table === "submission_limits" ? { code: "57014", message: "stand-in: timeout" } : null)),
    },
    {
      name: "the read fails",
      account: ACCOUNTS[4],
      fail: () => setReadFailure((table) => (table === "submission_limits" ? { code: "57014", message: "stand-in: timeout" } : null)),
    },
  ];
  for (const f of failures) {
    reset(f.account);
    f.fail();
    const first = await ask();
    check(`${f.name}: the link still goes out`, first.status === 200 && first.json.ok === true && linksTo(f.account).length === 1, { first, sent: mail.sent.length });
    const second = await ask();
    check("…a second ask inside the minute sends nothing", second.status === 200 && second.json.ok === true && linksTo(f.account).length === 1, { second, sent: mail.sent.length });
    check("…and nothing is written to the account", untouched(f.account), authUserOf(f.account.id));
  }

  console.log("3. While the table fails the count is the same rule: one a minute, five in a day");
  {
    const a = ACCOUNTS[5];
    reset(a);
    setWriteFailure((table) => (table === "submission_limits" ? { code: "23514", message: "stand-in: check" } : null));
    const T0 = realNow();
    const sentAt = async (when: number) => {
      const before = linksTo(a).length;
      const res = await at(when, ask);
      return res.status === 200 && linksTo(a).length === before + 1;
    };
    check("the first goes", await sentAt(T0));
    check("not another inside the minute", !(await sentAt(T0 + SIGN_IN_LINK_COOLDOWN_MS - 1)));
    check("the next goes once the minute is up", await sentAt(T0 + SIGN_IN_LINK_COOLDOWN_MS));
    for (let i = 2; i < SIGN_IN_LINK_DAILY_CAP; i++) await sentAt(T0 + i * 2 * SIGN_IN_LINK_COOLDOWN_MS);
    check(`${SIGN_IN_LINK_DAILY_CAP} go out in a day`, linksTo(a).length === SIGN_IN_LINK_DAILY_CAP, linksTo(a).length);
    check("the next does not, however long after the last", !(await sentAt(T0 + 6 * 60 * 60 * 1000)) && !(await sentAt(T0 + DAY_MS - 1)));
    check("a day after the first, one more goes: the count a day old is gone", await sentAt(T0 + DAY_MS));
    check("nothing was written to the account or to the table all along", untouched(a) && rowsOf("submission_limits").length === 0);
    reset(a);
    check("the table answering again, the link goes and is counted in the table", (await at(T0 + DAY_MS + 1, ask)).status === 200 && linksTo(a).length === 1 && counted(a).length === 1);
  }

  console.log("4. An outage leaves nothing behind that counts against the family, or that outlives a day");
  {
    const a = ACCOUNTS[6];
    reset(a);
    setReadFailure((table) => (table === "submission_limits" ? { code: "57014", message: "stand-in: timeout" } : null));
    for (let i = 0; i < 6; i++) await ask();
    check("six asks while the table cannot be read: one link, as inside any minute", linksTo(a).length === 1, linksTo(a).length);
    check("…and no row is left in the table (each ask left one, and they spent the day's five)", rowsOf("submission_limits").length === 0, rowsOf("submission_limits").length);
    setReadFailure(null);
    const later = await at(realNow() + 2 * 60 * 60 * 1000, ask);
    check("two hours on, the table answering again, the link goes", later.status === 200 && linksTo(a).length === 2 && counted(a).length === 1, { later, sent: linksTo(a).length });

    // The memory still holds what the outages above left. The table answers from here on.
    check("the memory holds the outages' sends, as codes and times", signInLinksHeldInMemory() > 0, signInLinksHeldInMemory());
    reset(ACCOUNTS[0]);
    const dayOn = await at(realNow() + 3 * DAY_MS, ask);
    check("a day on, an ask the table counts still drops them: none is kept past a day", dayOn.status === 200 && linksTo(ACCOUNTS[0]).length === 1 && signInLinksHeldInMemory() === 0, signInLinksHeldInMemory());
  }

  console.log("5. What is kept is what the privacy page says");
  {
    const page = read("src/app/legal/privacy/page.tsx").replace(/\s+/g, " ");
    check(
      "the page says the count is a scrambled code with the time, deleted once a day old",
      page.includes("how many sign-in links go to one account") &&
        page.includes("a scrambled code in place of each address or account, with the form and the time") &&
        page.includes("Each one is deleted once it is a day old")
    );
    const route = read("src/app/api/auth/sign-in-link/route.ts");
    check("the route reads and writes nothing on the account: no metadata, no account update", !/user_metadata|updateUserById|app_metadata/.test(route));
    check("its one count is the server's, asked before the link is made", route.split("checkSignInLinkLimit(").length === 2 && route.indexOf("checkSignInLinkLimit(user.id)") < route.indexOf("generateLink("));
    const db = read("src/lib/submissionLimitsDb.ts");
    const fn = db.slice(db.indexOf("export async function checkSignInLinkLimit"), db.indexOf("export async function checkSubmissionLimit"));
    check("the memory is handed the keyed hash, never the account's id", fn.includes('const accountKey = limitKeyHash(secret, "account", accountId);') && fn.includes("takeSignInLinkTicketInMemory(signInLinkMemory, { accountKey, now })") && !/takeSignInLinkTicketInMemory\([^)]*accountId/.test(fn));
    check("day-old memory is dropped before the table is asked, so on every call", fn.includes("dropDayOldSignInLinks(signInLinkMemory, now);") && fn.indexOf("dropDayOldSignInLinks(signInLinkMemory, now);") < fn.indexOf("await takeSignInLinkTicket("));
    check("a failing table is never answered with a refusal", !/catch[^}]*return false/.test(fn) && !fn.includes('"missing";'));
    const lib = read("src/lib/signInLink.ts");
    check("no count is kept under the account's own data any more", !/user_metadata|tb_signin_links|SIGN_IN_LINK_META_KEY/.test(lib.replace(/^\s*\/\/.*$/gm, "")));
  }

  if (failed > 0) {
    console.error(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll sign-in link count checks passed.");
}

main().catch((err) => {
  Object.assign(console, loud);
  console.error(err);
  process.exit(1);
});
