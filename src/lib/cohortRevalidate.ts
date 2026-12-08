import "server-only";
import { revalidatePath } from "next/cache";

/**
 * The public pages that list cohorts (audit M39): home and /programs show each
 * program's next cohort, every /programs/[slug] page lists its open cohorts
 * with seats, /locations lists each group's open blocks as /programs does
 * (backlog #99, #100), the quiz's layout reads the open blocks and their
 * seats for its already-taken screen (backlog #106), and About's closing,
 * like home's, says "Groups are open to join." only while a block is open
 * (backlog #115). All of them are rebuilt at most once a minute on their own
 * (`revalidate = 60`); a cohort change from the admin or the payment flow
 * rebuilds them at once.
 *
 * The quiz goes by its path, as the others do: /intake is the one page under
 * its layout, and a page is rebuilt with its layouts. The layout form would
 * also rebuild the quiz's share image, which reads no block.
 */
export const COHORT_PAGES = ["/", "/programs", "/locations", "/intake", "/about"] as const;
export const COHORT_DETAIL_ROUTE = "/programs/[slug]";

/**
 * Mark the cohort pages stale. Never throws: outside a request (a script, a
 * test) Next has nowhere to record it, and a missed refresh only waits for
 * the next minute's rebuild.
 */
export function revalidateCohortPages(): void {
  try {
    for (const path of COHORT_PAGES) revalidatePath(path);
    revalidatePath(COHORT_DETAIL_ROUTE, "page");
  } catch (err) {
    console.warn(
      "[cohorts] page revalidation skipped:",
      err instanceof Error ? err.message : err
    );
  }
}
