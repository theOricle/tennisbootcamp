import "server-only";
import { createServiceClient } from "@/lib/supabase/service";
import { placeList, type StoredPlace } from "@/lib/placeChoices";

// The places the admin Location field lists (backlog #72), read from where
// they already are: the text on each group and on each assessment time.
// Nothing new is stored for them.
//
// Each table is read on its own, newest first, and a read that fails adds
// nothing: the clubs (src/content/locations.ts) are always in the answer, so
// the field and the page around it keep working. Never throws.
//
// Call it only once getAdminUser() has let the request in: drafts and
// private groups are among the rows.

/** The slice of the Supabase client this read uses; a test hands in a stand-in. */
export type PlacesClient = { from: (table: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any

const TABLES = ["cohorts", "assessment_blocks"] as const;

type PlaceRow = { location_label: string | null; created_at: string | null };

function configured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

async function storedIn(db: PlacesClient, table: (typeof TABLES)[number]): Promise<StoredPlace[]> {
  try {
    const { data, error } = await db
      .from(table)
      .select("location_label, created_at")
      .not("location_label", "is", null)
      .order("created_at", { ascending: false });
    if (error) {
      console.error(`Locations not read from ${table}:`, error.code ?? "unknown");
      return [];
    }
    return ((data as PlaceRow[] | null) ?? []).map((row) => ({ label: row.location_label, madeAt: row.created_at }));
  } catch (err) {
    console.error(`Locations not read from ${table}:`, err instanceof Error ? err.name : typeof err);
    return [];
  }
}

/** The clubs, then every other place on a group or an assessment time (placeList). */
export async function listPlaces(client?: PlacesClient): Promise<string[]> {
  if (!client && !configured()) return placeList([]);
  try {
    const db = client ?? createServiceClient();
    const stored = await Promise.all(TABLES.map((table) => storedIn(db, table)));
    return placeList(stored.flat());
  } catch (err) {
    console.error("Locations not read:", err instanceof Error ? err.name : typeof err);
    return placeList([]);
  }
}
