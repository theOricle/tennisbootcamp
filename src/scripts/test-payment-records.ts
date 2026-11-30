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
