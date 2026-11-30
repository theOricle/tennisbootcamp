// Run from project root: npx tsx src/scripts/test-payment-records.ts
//
// Pins backlog #108, join and pay part 3: payment records and guards. One
// section per point, numbered as the points are.
//
// The real functions run against a database held in memory (./stub-seat-db):
// no network, no Supabase, no Stripe, no inbox. Exits non-zero on any failure.

import "./stub-server-only";
import "./stub-seat-db";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROW_PROOF_ERROR, ROW_TOKEN_MINUTES, issueRowToken, rowsWithoutProof } from "../lib/enrollRowToken";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail !== "" ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) failed++;
}

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
/** A SQL file with its comments taken out: what the database would run. */
const statements = (sql: string) => sql.replace(/--.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");

async function main() {
  console.log("1. Migration 0008 run again links nobody's row");
  {
    const sql = read("supabase/migrations/0008_link_enrollments_to_accounts.sql");
    const runs = statements(sql);
    check("it writes nothing: no update, insert, delete or alter", !/\b(update|insert|delete|alter|create|drop|grant|revoke)\b/i.test(runs), runs.trim().slice(0, 80));
    check("it never reads auth.users, so no row is matched to an account by a typed email", !/auth\.users/i.test(runs));
    check("its header says it was retired, and why", /RETIRED/.test(sql) && /typed/.test(sql));
    check("it keeps a verify block that only reads", /-- verify:/.test(sql) && /^\s*select\b/im.test(runs));
  }

  console.log("\n2. Signed out, a row attaches to a card checkout only from the browser that saved it");
  {
    const secret = "stand-in-secret";
    const now = Date.parse("2026-12-01T15:00:00Z");
    const base = { secret, cohortId: "c-winter", email: "Parent@Example.com", now };
    const token = issueRowToken({ ...base, rowNumbers: [14, 15] });
    check("the enroll step issues a token for the rows it saved", typeof token === "string" && token.length > 40);
    check("the token carries no email and no cohort", !/example|winter/i.test(token ?? ""));
    const asked = (over: Partial<Parameters<typeof rowsWithoutProof>[0]>) =>
      rowsWithoutProof({ signedIn: false, production: true, token, rowNumbers: [14, 15], ...base, ...over });
    check("the browser that saved the rows pays for them", asked({}).length === 0);
    check("the email matches with case and spaces aside", asked({ email: " parent@example.com " }).length === 0);
    check("a typed email and a row number alone attach nothing", asked({ token: null }).join() === "14,15");
    check("a token for other rows does not cover a family's row", asked({ rowNumbers: [14, 99] }).join() === "99");
    check("another family's email with this token attaches nothing", asked({ email: "other@example.com" }).length === 2);
    check("the token is good for its own cohort only", asked({ cohortId: "c-spring" }).length === 2);
    check("it runs out", asked({ now: now + ROW_TOKEN_MINUTES * 60 * 1000 + 1 }).length === 2);
    check("it still stands a minute before that", asked({ now: now + (ROW_TOKEN_MINUTES - 1) * 60 * 1000 }).length === 0);
    const [v, exp, rows, mac] = (token ?? "").split(".");
    check("row numbers added to a token are refused", asked({ token: `${v}.${exp}.${rows}-99.${mac}`, rowNumbers: [99] }).length === 1);
    check("a later expiry written into a token is refused", asked({ token: `${v}.${Number(exp) + 1}.${rows}.${mac}` }).length === 2);
    check("a token signed with another secret is refused", asked({ token: issueRowToken({ ...base, secret: "other", rowNumbers: [14, 15] }) }).length === 2);
    check("garbage is refused, never thrown on", asked({ token: "v1.x.y.z" }).length === 2 && asked({ token: "a".repeat(5000) }).length === 2);
    check("signed in, the account's own email is the proof and no token is asked", asked({ signedIn: true, token: null }).length === 0);
    check("no secret in production refuses every row", asked({ secret: undefined }).length === 2);
    check("no secret outside production asks nothing (local development)", asked({ secret: undefined, production: false }).length === 0);
    check("no token is issued without an email or a row", issueRowToken({ ...base, email: "", rowNumbers: [14] }) === null && issueRowToken({ ...base, rowNumbers: [] }) === null);
    check("the refusal says what to do and where to write", ROW_PROOF_ERROR.includes("info@tennisbootcamp.ca"));

    const checkout = read("src/app/api/checkout/route.ts");
    check("the checkout asks for the proof before it reads the records or creates anything",
      checkout.indexOf("rowsWithoutProof(") > 0 && checkout.indexOf("rowsWithoutProof(") < checkout.indexOf("readEnrollmentSheet()"));
    check("the enroll step answers with the token", read("src/app/api/enroll/route.ts").includes("rowToken: issueRowToken("));
    check("the wizard hands it to the checkout", read("src/app/enroll/[cohortId]/EnrollWizard.tsx").includes("rowToken: row.rowToken"));
  }

  console.log("\nWiring");
  {
    const pkg = read("package.json");
    check("npm test runs this file", pkg.includes("npx tsx src/scripts/test-payment-records.ts"));
  }

  if (failed > 0) {
    console.log(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll payment records and guards checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
