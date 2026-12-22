import "server-only";
import { createServiceClient } from "@/lib/supabase/service";
import { todayIso } from "@/lib/cohortVisibility";
import { groupPlaceOpen, placeList, timePlaceOpen, type StoredPlace } from "@/lib/placeChoices";

// The places the admin Location field lists (backlog #72), read from where
// they already are: the text on each group and on each assessment time.
// Nothing new is stored for them.
//
// Only from a group or a time whose place can still be changed (backlog
// #125): a group that is not cancelled or completed, a time whose day has not
// passed in Toronto (groupPlaceOpen, timePlaceOpen). Each of those shows
// "Change location", so a mistyped place can be put right where it is stored,
// and it leaves the list once no such group or time carries it.
//
// Each table is read on its own, newest first, and a read that fails adds
// nothing: the clubs (src/content/locations.ts) are always in the answer, so
// the field and the page around it keep working. Never throws.
//
// Call it only once getAdminUser() has let the request in: drafts and
// private groups are among the rows.

/** The slice of the Supabase client this read uses; a test hands in a stand-in. */
export type PlacesClient = { from: (table: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any

type PlaceRow = {
  location_label: string | null;
  created_at: string | null;
  status?: string | null;
  block_date?: string | null;
};

/** A table, the columns its rule reads, and whether a row's place can still be changed. */
type PlaceRead = { table: string; columns: string; open: (row: PlaceRow, today: string) => boolean };

const READS: readonly PlaceRead[] = [
  { table: "cohorts", columns: "location_label, created_at, status", open: (row) => groupPlaceOpen(row.status) },
  { table: "assessment_blocks", columns: "location_label, created_at, block_date", open: (row, today) => timePlaceOpen(row.block_date, today) },
];

function configured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

async function storedIn(db: PlacesClient, read: PlaceRead, today: string): Promise<StoredPlace[]> {
  try {
    const { data, error } = await db
      .from(read.table)
      .select(read.columns)
      .not("location_label", "is", null)
      .order("created_at", { ascending: false });
    if (error) {
      console.error(`Locations not read from ${read.table}:`, error.code ?? "unknown");
      return [];
    }
    return ((data as PlaceRow[] | null) ?? [])
      .filter((row) => read.open(row, today))
      .map((row) => ({ label: row.location_label, madeAt: row.created_at }));
  } catch (err) {
    console.error(`Locations not read from ${read.table}:`, err instanceof Error ? err.name : typeof err);
    return [];
  }
}

/**
 * The clubs, then every other place on a group or an assessment time whose
 * place can still be changed (placeList). `today` is Toronto's date; left
 * out, it is today.
 */
export async function listPlaces(client?: PlacesClient, today: string = todayIso()): Promise<string[]> {
  if (!client && !configured()) return placeList([]);
  try {
    const db = client ?? createServiceClient();
    const stored = await Promise.all(READS.map((read) => storedIn(db, read, today)));
    return placeList(stored.flat());
  } catch (err) {
    console.error("Locations not read:", err instanceof Error ? err.name : typeof err);
    return placeList([]);
  }
}
