// Saving a group's place from its admin page (backlog #72): the request, and
// what the coach reads after it. Pure and client-safe; `fetchImpl` is the
// browser's fetch on the page and a stand-in in the tests.

import type { Cohort } from "@/types/cohort";
import { PLACE_TO_BE_ANNOUNCED } from "@/content/locations";
import { isCohortPublic, isCohortRenderable } from "@/lib/cohortVisibility";
import { blockHasPrice, isBootcampBlock } from "@/lib/groupBlocks";

type Post = (
  url: string,
  init: { method: "POST"; headers: Record<string, string>; body: string }
) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

/**
 * Store a group's place, or null for none decided, through the group page's
 * own `update` action. The place is all it sends, so no seat held or paid
 * stands in its way (it is no locked field: LOCKED_FIELDS,
 * src/lib/cohortOpening.ts). A refusal comes back in the server's words.
 */
export async function savePlace(
  cohortId: string,
  label: string | null,
  fetchImpl: Post = fetch
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetchImpl(`/api/admin/cohorts/${cohortId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "update", locationLabel: label }),
    });
    if (res.ok) return { ok: true };
    const { error } = ((await res.json().catch(() => null)) ?? {}) as { error?: unknown };
    return { ok: false, error: typeof error === "string" ? error : "That didn't save. Try again." };
  } catch {
    return { ok: false, error: "Network error. Try again." };
  }
}

/** Said to a screen reader once a save lands; on screen the new place shows. */
export const LOCATION_SAVED = "Location saved.";

/**
 * Where a place that was just saved shows now, for a group someone holds or
 * has paid a spot in, and that telling them is the coach's to do. Each page
 * is named only while it shows the group:
 *   - the card, while the site lists the group (isCohortPublic) and the
 *     group makes a card (groupCards: a bootcamp with a class and a price).
 *     Saving refreshes those pages (revalidateCohortPages);
 *   - the sign-up page, until the first class starts (isCohortRenderable).
 *     It reads the group afresh on every visit;
 *   - the dashboard of every family signed up for the group, in any status,
 *     read afresh too.
 * The update that saves the place sends no email.
 */
export function placeSavedLine(cohort: Cohort, label: string | null, when?: string): string {
  const card = isCohortPublic(cohort, when) && isBootcampBlock(cohort) && blockHasPrice(cohort);
  const pages = card
    ? "The group's card, its sign-up page and signed-up families' dashboards"
    : isCohortRenderable(cohort, when)
      ? "The group's sign-up page and signed-up families' dashboards"
      : "Signed-up families' dashboards";
  const shows = label ? "the new location" : `"${PLACE_TO_BE_ANNOUNCED}"`;
  return `${pages} now show ${shows}. Nobody is emailed about it, so tell them yourself.`;
}
