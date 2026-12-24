// Import this file, after ./stub-seat-db, before a module that writes the
// Google Sheet: src/lib/enrollmentSheet.ts (through src/lib/cohortActions.ts).
//
// `npm test` has no Sheet, and ./stub-seat-db switches the Sheet off, so no
// test saw what the coach's "Mark paid" writes there. This stands in for the
// Sheets client: one tab held in memory as rows of cells, and the three
// calls the writers make (values.get, values.update, values.batchUpdate),
// each kept in `sheet.writes` in the order it was made. A test switches the
// Sheet on for the steps it wants to see (withSheet) and reads the cells
// back (cellOf).
//
// Nothing here leaves this process: there is no Google client behind it, and
// the settings it sets are stand-ins (never a real key). Test-only: nothing
// under src/app or src/components imports it.

import Module from "node:module";

type Resolve = (this: unknown, request: string, ...rest: unknown[]) => string;

export const sheet: {
  /** The tab's rows, the header first. A cell never written is missing. */
  rows: string[][];
  /** Every cell written, in order: its A1 range and the value. */
  writes: { range: string; value: string }[];
} = { rows: [], writes: [] };

/** Replace the tab with these rows (the header first) and forget the writes. */
export function setSheet(rows: readonly (readonly string[])[]): void {
  sheet.rows = rows.map((row) => [...row]);
  sheet.writes = [];
}

const columnOf = (letters: string) => [...letters].reduce((n, c) => n * 26 + (c.charCodeAt(0) - 64), 0) - 1;

/** One cell as it stands, by its column letter and row number ("Q", 2), or "" when nothing was written there. */
export function cellOf(column: string, rowNumber: number): string {
  return sheet.rows[rowNumber - 1]?.[columnOf(column)] ?? "";
}

function write(range: string, value: string): void {
  const cell = /!([A-Z]+)(\d+)$/.exec(range);
  if (!cell) throw new Error(`stand-in Sheet: not one cell: ${range}`);
  const row = Number(cell[2]) - 1;
  const column = columnOf(cell[1]);
  while (sheet.rows.length <= row) sheet.rows.push([]);
  while (sheet.rows[row].length <= column) sheet.rows[row].push("");
  sheet.rows[row][column] = value;
  sheet.writes.push({ range, value });
}

const values = {
  get: async ({ range }: { range: string }) => {
    const cell = /!([A-Z]+)(\d+)$/.exec(range);
    if (cell) {
      const value = cellOf(cell[1], Number(cell[2]));
      return { data: value === "" ? {} : { values: [[value]] } };
    }
    const span = /!([A-Z]+):([A-Z]+)$/.exec(range);
    if (!span) throw new Error(`stand-in Sheet: range not understood: ${range}`);
    const last = columnOf(span[2]);
    return { data: { values: sheet.rows.map((row) => row.slice(columnOf(span[1]), last + 1)) } };
  },
  update: async ({ range, requestBody }: { range: string; requestBody: { values: string[][] } }) => {
    write(range, String(requestBody.values[0][0]));
    return { data: {} };
  },
  batchUpdate: async ({ requestBody }: { requestBody: { data: { range: string; values: string[][] }[] } }) => {
    for (const entry of requestBody.data) write(entry.range, String(entry.values[0][0]));
    return { data: {} };
  },
};

/** The stand-in for googleapis' `google`: a key that signs nothing, and the one tab. */
export const google = {
  auth: {
    JWT: class {},
  },
  sheets: () => ({ spreadsheets: { values } }),
};

const SETTINGS = {
  GOOGLE_SHEETS_SPREADSHEET_ID: "stand-in-sheet",
  GOOGLE_SERVICE_ACCOUNT_EMAIL: "stand-in@example.com",
  // Not a key: the writers only look for this marker before they build a client.
  GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: "-----BEGIN stand-in, not a key-----",
};

/** Run something with the Sheet switched on, and switch it off again after. */
export async function withSheet<T>(run: () => Promise<T>): Promise<T> {
  Object.assign(process.env, SETTINGS);
  try {
    return await run();
  } finally {
    for (const name of Object.keys(SETTINGS)) delete process.env[name];
  }
}

const loader = Module as unknown as { _resolveFilename: Resolve };
const original = loader._resolveFilename;

loader._resolveFilename = function (this: unknown, request: string, ...rest: unknown[]) {
  if (request === "googleapis") return __filename;
  return original.call(this, request, ...rest);
};
