import { google } from "googleapis";
import type { EnrollmentSheetSnapshot } from "@/lib/enrollGate";
import { seatsLeft, seatsTaken, type HeldSeats } from "@/lib/seatHolds";

const TAB = "enrollments";
const PAID_STATUSES = new Set(["paid"]);

export type EnrollmentSheetRead =
  | { status: "ok"; snapshot: EnrollmentSheetSnapshot }
  /** Sheets env vars unset (local dev): nothing to count or verify against. */
  | { status: "unconfigured" }
  | { status: "error" };

/**
 * One read of the enrollments tab (A:P — the frozen columns). The seat count
 * and the payment routes' row-ownership check (backlog #38) both come from
 * this so a checkout costs one Sheets read, not two.
 */
export async function readEnrollmentSheet(): Promise<EnrollmentSheetRead> {
  const spreadsheetId = process.env.GOOGLE_SHEETS_SPREADSHEET_ID;
  const clientEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const rawKey = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;
  if (!spreadsheetId || !clientEmail || !rawKey) return { status: "unconfigured" };

  try {
    const privateKey = rawKey.replace(/\\n/g, "\n").replace(/\r/g, "").trim();
    const auth = new google.auth.JWT({
      email: clientEmail,
      key: privateKey,
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    });
    const sheets = google.sheets({ version: "v4", auth });

    const res = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${TAB}!A:P`,
    });
    const all = (res.data.values ?? []) as string[][];
    return {
      status: "ok",
      snapshot: { header: all[0] ?? [], rows: all.slice(1) },
    };
  } catch (err) {
    console.error("readEnrollmentSheet error:", err);
    return { status: "error" };
  }
}

/**
 * This cohort's paid rows in a snapshot, the seats it has taken: 0 on an
 * empty tab, null when the columns can't be found. The seat count below and
 * the admin's back-to-draft guard (backlog #95) both count with it.
 */
export function paidSeatRows(snapshot: EnrollmentSheetSnapshot, cohortId: string): number | null {
  if (snapshot.rows.length === 0) return 0;
  const cohortIdCol = snapshot.header.indexOf("cohort_id");
  const statusCol = snapshot.header.indexOf("status");
  if (cohortIdCol === -1 || statusCol === -1) return null;
  return snapshot.rows.filter(
    (row) => row[cohortIdCol] === cohortId && PAID_STATUSES.has(row[statusCol])
  ).length;
}

/**
 * Seats left from a snapshot: capacity minus this cohort's paid seats, minus
 * the seats held while someone pays or for an invited player (backlog #87;
 * `held` is what readHeldDetail read, src/lib/seatHoldsDb.ts, and nothing
 * while holds are not set up). The group cards, the sign-up page, the
 * dashboard and the payment routes all count with it (seatsTaken).
 */
export function seatsFromSnapshot(
  snapshot: EnrollmentSheetSnapshot,
  cohortId: string,
  capacityMax: number,
  held: HeldSeats | number | null = 0
): number | null {
  const paidRows = paidSeatRows(snapshot, cohortId);
  if (paidRows === null) return null;
  const taken = seatsTaken({ capacityMax, paidRows, held });
  return seatsLeft({ capacityMax, paidSeats: taken.paid, heldSeats: taken.paying + taken.invited });
}

/**
 * The cohorts a player may still be pitched (audit M33): every one with a
 * seat left in the snapshot. A count that cannot be read (missing columns)
 * keeps the cohort — the enroll page makes the final call.
 */
export function cohortsWithSeats<T extends { id: string; capacityMax: number }>(
  cohorts: T[],
  snapshot: EnrollmentSheetSnapshot,
  /** Held seats by cohort (null: holds are not set up, the paid rows alone count). */
  held: Record<string, HeldSeats> | null = null
): T[] {
  return cohorts.filter((c) => {
    const left = seatsFromSnapshot(snapshot, c.id, c.capacityMax, held?.[c.id] ?? 0);
    return left === null || left > 0;
  });
}

/**
 * Seats left in one cohort, for its sign-up page. `held` is the seats other
 * people hold while they pay (the page reads them, leaving out the visitor's
 * own); left out, the count is the paid rows alone.
 */
export async function getSeatsRemaining(
  cohortId: string,
  capacityMax: number,
  held: HeldSeats | number | null = 0
): Promise<number | null> {
  const read = await readEnrollmentSheet();
  if (read.status !== "ok") return null;
  return seatsFromSnapshot(read.snapshot, cohortId, capacityMax, held);
}
