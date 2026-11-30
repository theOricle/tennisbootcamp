// Proof that a card checkout comes from the browser that saved its sign-up
// rows (backlog #108).
//
// /api/enroll appends one Sheet row per player and answers with their row
// numbers. /api/checkout is then handed those numbers back, and a payment
// event marks them paid. Signed in, the contact email is the account's own,
// so the rows are checked against a proven address. Signed out, the email is
// only typed: someone who knew a family's email and row number could attach
// that family's pending row to a checkout of their own.
//
// So the enroll step also answers with a token: an HMAC, under a secret only
// the server holds, over the cohort, the contact email, the row numbers and
// an expiry. Signed out, the checkout takes a row only when the token names
// it, for the same cohort and email, and has not run out. A typed email and
// a row number alone attach nothing.
//
// The token is not a session: it names row numbers, opens nothing, and is
// useless for any other cohort, email or row.
//
// Pure: no Next, Supabase or Sheets import. src/scripts/test-payment-records.ts
// drives it.

import { createHmac, timingSafeEqual } from "node:crypto";

/** How long the browser that saved the rows has to start paying by card. */
export const ROW_TOKEN_MINUTES = 120;

const VERSION = "v1";
const MAX_ROWS = 24;

function clean(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

function rowList(rowNumbers: readonly (number | null | undefined)[]): number[] {
  return [...new Set(rowNumbers.filter((n): n is number => Number.isInteger(n) && (n as number) >= 2))]
    .sort((a, b) => a - b)
    .slice(0, MAX_ROWS);
}

function sign(secret: string, cohortId: string, email: string, expires: number, rows: readonly number[]): string {
  return createHmac("sha256", secret)
    .update(`tb-enroll-rows:${VERSION}:${cohortId}\n${email}\n${expires}\n${rows.join(",")}`)
    .digest("hex");
}

/**
 * The token for the rows one enroll request saved. Null when there is no
 * secret, no email or no row: nothing can be proven then.
 */
export function issueRowToken(input: {
  secret: string | null | undefined;
  cohortId: string;
  email: string | null | undefined;
  rowNumbers: readonly (number | null | undefined)[];
  now: number;
}): string | null {
  const email = clean(input.email);
  const rows = rowList(input.rowNumbers);
  if (!input.secret || !input.cohortId || !email || rows.length === 0) return null;
  const expires = input.now + ROW_TOKEN_MINUTES * 60 * 1000;
  return `${VERSION}.${expires}.${rows.join("-")}.${sign(input.secret, input.cohortId, email, expires, rows)}`;
}

/**
 * The row numbers a token proves for this cohort and email, or none: a token
 * that is malformed, signed with another secret, issued for another cohort or
 * email, or past its time proves nothing.
 */
export function rowsProvenByToken(input: {
  secret: string | null | undefined;
  token: string | null | undefined;
  cohortId: string;
  email: string | null | undefined;
  now: number;
}): number[] {
  const email = clean(input.email);
  if (!input.secret || !email || typeof input.token !== "string" || input.token.length > 400) return [];
  const parts = input.token.split(".");
  if (parts.length !== 4 || parts[0] !== VERSION) return [];
  const expires = Number(parts[1]);
  if (!Number.isSafeInteger(expires) || expires <= input.now) return [];
  if (!/^\d+(-\d+)*$/.test(parts[2])) return [];
  const rows = parts[2].split("-").map(Number);
  if (rows.length > MAX_ROWS || rowList(rows).join("-") !== parts[2]) return [];
  const expected = Buffer.from(sign(input.secret, input.cohortId, email, expires, rows), "hex");
  const given = /^[0-9a-f]{64}$/.test(parts[3]) ? Buffer.from(parts[3], "hex") : Buffer.alloc(0);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return [];
  return rows;
}

/** Sent back with a 400 when a signed-out checkout cannot show it saved its rows. */
export const ROW_PROOF_ERROR =
  "We couldn't match this payment to your sign-up. Reload the page and enter your details again, or email info@tennisbootcamp.ca.";

/**
 * Which of the rows a checkout names it has NOT shown to be its own.
 *
 *   - Signed in: none. The contact email is the account's own (the route
 *     refuses any other), and the rows are checked against it on the Sheet.
 *   - Signed out: every row the token does not prove.
 *   - No secret on the server: outside production nothing is asked (local
 *     development has no key to sign with); in production every row is
 *     refused, so a missing setting can never switch the check off.
 */
export function rowsWithoutProof(input: {
  signedIn: boolean;
  secret: string | null | undefined;
  production: boolean;
  token: string | null | undefined;
  cohortId: string;
  email: string | null | undefined;
  rowNumbers: readonly number[];
  now: number;
}): number[] {
  if (input.signedIn) return [];
  if (!input.secret) return input.production ? [...input.rowNumbers] : [];
  const proven = rowsProvenByToken(input);
  return input.rowNumbers.filter((n) => !proven.includes(n));
}
