import "server-only";
import { google, type sheets_v4 } from "googleapis";
import { enrollmentRowsToFlip, paymentRowsToMove } from "@/lib/enrollGate";

// Additive write to the enrollments tab: the `assessment_credit` column (Q,
// col 17) appended after the frozen 16-column layout that ends at `status` (P).
// Never reorders or renames — same additive rule as every Sheets extension.

const TAB = "enrollments";
const CREDIT_COL = "Q";
const CREDIT_HEADER = "assessment_credit";

function getSheets(): sheets_v4.Sheets | null {
  const spreadsheetId = process.env.GOOGLE_SHEETS_SPREADSHEET_ID;
  const clientEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const rawKey = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;
  if (!spreadsheetId || !clientEmail || !rawKey) return null;

  const privateKey = rawKey.replace(/\\n/g, "\n").replace(/\r/g, "").trim();
  if (!privateKey.includes("-----BEGIN")) return null;

  const auth = new google.auth.JWT({
    email: clientEmail,
    key: privateKey,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
  return google.sheets({ version: "v4", auth });
}

/**
 * Record the applied assessment credit ("20.00") on an enrollment row.
 * Writes the Q-column header once if missing. Best-effort — never throws.
 */
export async function setEnrollmentCredit(
  rowNumber: number,
  amount: string
): Promise<void> {
  try {
    const sheets = getSheets();
    const spreadsheetId = process.env.GOOGLE_SHEETS_SPREADSHEET_ID;
    if (!sheets || !spreadsheetId || !rowNumber) return;

    const headerRes = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${TAB}!${CREDIT_COL}1`,
    });
    if (headerRes.data.values?.[0]?.[0] !== CREDIT_HEADER) {
      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: `${TAB}!${CREDIT_COL}1`,
        valueInputOption: "RAW",
        requestBody: { values: [[CREDIT_HEADER]] },
      });
    }

    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${TAB}!${CREDIT_COL}${rowNumber}`,
      valueInputOption: "RAW",
      requestBody: { values: [[amount]] },
    });
  } catch (err) {
    console.error("setEnrollmentCredit failed (non-blocking):", err);
  }
}

// ─── Status column helpers (e-transfer rail, backlog #12) ─────────────────────
// The `status` column is P (col 16) in the frozen layout. Card payments move
// it through flipPaymentRows: the row numbers carried in Stripe metadata came
// from the browser, so each is re-read and moved only when it carries the
// payment's own cohort and contact email. The e-transfer path resolves rows
// by cohort + contact email — never by a client-supplied row number.

const STATUS_COL = "P";
// A:U — the frozen columns plus the household block, whose `participant_id`
// (col 21) scopes a flip to one player when the invite names one (#38).
const READ_RANGE = "A:U";

/** What a payment event did to its Sheet rows. */
export type PaymentRowsMoved = {
  /** The rows whose status this call moved. */
  moved: number[];
  /** The remembered rows that are this payment's own, whatever their status. */
  own: number[];
  /** Remembered rows that are not this payment's own and were left alone. */
  unresolved: number[];
  /** With `guardReversed`: a refund or dispute got to the rows first, and nothing was moved. */
  reversed?: boolean;
};

/**
 * Move a payment's own rows (column P) out of one of `from` into `to`
 * (backlog #84, safety review). The row numbers came from the browser at
 * checkout, so each one is read back first and moved only when it still
 * carries the payment's cohort and contact email and a status the move
 * expects (paymentRowsToMove, src/lib/enrollGate.ts): a redelivered event, a
 * refund that already landed, or a number that names another family's row
 * moves nothing. `relocate` lets a reversal find its row by cohort and email
 * when the Sheet was re-sorted since. Null when Sheets is not configured
 * (nothing could be checked). Errors propagate on purpose: the webhook then
 * answers 500 and Stripe retries, which is safe because every move is guarded.
 */
export async function flipPaymentRows(params: {
  rowNumbers: readonly number[];
  cohortId: string;
  email: string | null | undefined;
  from: readonly string[];
  to: string;
  relocate?: boolean;
  /**
   * Move nothing when one of the payment's own rows reads neither a status
   * in `from` nor `to` (backlog #108): a completed payment delivered again
   * after its refund must not settle anything.
   */
  guardReversed?: boolean;
}): Promise<PaymentRowsMoved | null> {
  const sheets = getSheets();
  const spreadsheetId = process.env.GOOGLE_SHEETS_SPREADSHEET_ID;
  if (!sheets || !spreadsheetId) return null;
  if (params.rowNumbers.length === 0) return { moved: [], own: [], unresolved: [] };

  // A:P holds the three columns the check reads: cohort_id, contact_email, status.
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${TAB}!A:P`,
  });
  const all = (res.data.values ?? []) as string[][];
  const plan = paymentRowsToMove(
    { header: all[0] ?? [], rows: all.slice(1) },
    { ...params, ...(params.guardReversed ? { reversedUnless: params.to } : {}) }
  );
  if (plan.reversed) return { moved: [], own: plan.own, unresolved: plan.unresolved, reversed: true };
  if (plan.rows.length > 0) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: {
        valueInputOption: "RAW",
        data: plan.rows.map((n) => ({ range: `${TAB}!${STATUS_COL}${n}`, values: [[params.to]] })),
      },
    });
  }
  return { moved: plan.rows, own: plan.own, unresolved: plan.unresolved };
}

/**
 * Flip every enrollment row for (cohort_id, contact_email) whose status is in
 * `from` to `to`. Returns the row numbers changed so the caller can also
 * record the assessment credit on them. Best-effort — never throws.
 */
export async function setEnrollmentStatusByEmail(params: {
  cohortId: string;
  email: string;
  from: string[];
  to: string;
  /**
   * This player's rows first (the `participant_id` column), so marking one
   * sibling's invite paid does not flip the whole household; when no row
   * carries that id the flip falls back to every row for the email
   * (enrollmentRowsToFlip, src/lib/enrollGate.ts).
   */
  participantId?: string | null;
  /** Only this player's rows (backlog #87), when no row carries the participant id. */
  playerName?: string | null;
  /** At most this many of that player's rows, the earliest first (backlog #108). */
  limit?: number;
  /** A flip that never falls back to the whole household (enrollmentRowsToFlip). */
  only?: "participant" | "single";
  /** The name is an account's player's name on file: the same child typed another way moves too (enrollmentRowsToFlip). */
  sameChild?: { except: readonly string[] };
}): Promise<number[]> {
  try {
    const sheets = getSheets();
    const spreadsheetId = process.env.GOOGLE_SHEETS_SPREADSHEET_ID;
    if (!sheets || !spreadsheetId) return [];

    const res = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${TAB}!${READ_RANGE}`,
    });
    const all = (res.data.values ?? []) as string[][];
    if (all.length < 2) return [];
    const changed = enrollmentRowsToFlip(
      { header: all[0], rows: all.slice(1) },
      {
        cohortId: params.cohortId,
        email: params.email,
        from: params.from,
        participantId: params.participantId,
        playerName: params.playerName,
        limit: params.limit,
        only: params.only,
        sameChild: params.sameChild,
      }
    );
    if (changed.length === 0) return [];

    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: {
        valueInputOption: "RAW",
        data: changed.map((rowNumber) => ({
          range: `${TAB}!${STATUS_COL}${rowNumber}`,
          values: [[params.to]],
        })),
      },
    });
    return changed;
  } catch (err) {
    console.error("setEnrollmentStatusByEmail failed (non-blocking):", err);
    return [];
  }
}
