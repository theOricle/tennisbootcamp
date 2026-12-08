// Run from project root: npx tsx src/scripts/test-quiz-refresh.ts
//
// Pins backlog #106: a group the coach opens or changes in admin shows in the
// quiz at once, as it does on /programs and /locations.
//   1. The quiz is one of COHORT_PAGES, so every admin and payment action that
//      rebuilds /programs (revalidateCohortPages) rebuilds the quiz too, and
//      nothing else about what refreshes changes.
//   2. The quiz's route, as that relies on it: its layout
//      (src/app/intake/layout.tsx) reads the open blocks and their seats, and
//      /intake is the one page under it.
//   3. The path is the form that rebuilds it, by Next's own rules: what
//      revalidateCohortPages marks reaches the quiz's cached page, which is
//      rendered with that layout, and misses the quiz's share image, which
//      reads no block (marking the layout would have reached it too).
// Nothing here reads a database. Every check catches its own error, so each
// reports on its own. Exits non-zero on any failure.

// First: Next's own set-up, which a Next server loads before anything else.
// It puts Node's AsyncLocalStorage where next/cache looks for the store an
// admin action runs in. Then the server-only stub, since cohortRevalidate
// imports "server-only".
import "next/dist/server/node-environment-baseline";
import "./stub-server-only";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, sep } from "node:path";
import { NEXT_CACHE_IMPLICIT_TAG_ID } from "next/dist/lib/constants";
import { workAsyncStorage, type WorkStore } from "next/dist/server/app-render/work-async-storage.external";
import { getImplicitTags } from "next/dist/server/lib/implicit-tags";
import { COHORT_DETAIL_ROUTE, COHORT_PAGES, revalidateCohortPages } from "../lib/cohortRevalidate";

let failed = 0;
function check(name: string, test: () => boolean, detail?: () => string) {
  let ok = false;
  let why = "";
  try {
    ok = test();
    if (!ok && detail) why = detail();
  } catch (err) {
    why = `threw: ${err instanceof Error ? err.message : String(err)}`;
  }
  if (ok) {
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${why ? ` — ${why}` : ""}`);
  }
}

const ROOT = process.cwd();
const nodeRequire = createRequire(join(ROOT, "package.json"));
/** A source file, its line endings normalised. */
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
const json = (v: unknown) => JSON.stringify(v);
/** The cache tag Next gives a path ("_N_T_/intake"). */
const tag = (path: string) => `${NEXT_CACHE_IMPLICIT_TAG_ID}${path}`;

/** Every file under a folder, relative to it, with forward slashes, sorted. */
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const name of readdirSync(at)) {
      const path = join(at, name);
      if (statSync(path).isDirectory()) walk(path);
      else out.push(relative(dir, path).split(sep).join("/"));
    }
  };
  walk(dir);
  return out.sort();
}

async function main() {
  // ── 1. The quiz is rebuilt with /programs ───────────────────────────────
  console.log("A change in admin shows in the quiz at once, as on /programs and /locations");
  check("COHORT_PAGES includes the quiz, /intake", () => (COHORT_PAGES as readonly string[]).includes("/intake"), () => json(COHORT_PAGES));
  // Re-pinned for backlog #115: About joins them after the quiz, its closing reading whether a block is open (test-live-check-fixes.ts).
  check(
    "…after the pages it already held, and nothing else: /, /programs, /locations and /intake, then /about (backlog #115); the program pages' route unchanged",
    () => json(COHORT_PAGES) === json(["/", "/programs", "/locations", "/intake", "/about"]) && COHORT_DETAIL_ROUTE === "/programs/[slug]",
    () => `${json(COHORT_PAGES)} ${COHORT_DETAIL_ROUTE}`
  );
  {
    // Every admin and payment action rebuilds the public pages through
    // revalidateCohortPages (src/lib/cohortActions.ts). Watch what it marks.
    type Revalidate = (path: string, type?: "page" | "layout") => void;
    const cache = nodeRequire("next/cache") as { revalidatePath: Revalidate };
    const real = cache.revalidatePath;
    const marked: string[] = [];
    cache.revalidatePath = (path, type) => void marked.push(type ? `${path} (${type})` : path);
    try {
      revalidateCohortPages();
    } finally {
      cache.revalidatePath = real;
    }
    check(
      "revalidateCohortPages marks the quiz by its path (no page or layout form) with /programs and /locations, and no page it did not mark before but About (backlog #115)",
      () => json(marked) === json(["/", "/programs", "/locations", "/intake", "/about", "/programs/[slug] (page)"]),
      () => json(marked)
    );
  }

  // ── 2. The quiz's route ─────────────────────────────────────────────────
  console.log("The quiz's route: one page, under the layout that reads the blocks");
  const route = filesUnder(join(ROOT, "src/app/intake"));
  check(
    "src/app/intake holds one page, its own (page.tsx), and none below it, so /intake is every page its layout wraps",
    () => json(route.filter((file) => /(?:^|\/)page\.(?:[jt]sx?|mdx?)$/.test(file))) === json(["page.tsx"]),
    () => json(route)
  );
  const layout = read("src/app/intake/layout.tsx");
  check(
    "the layout reads the open blocks and their seats (getPublicCohorts, readBlockSeats), and on its own still rebuilds at most once a minute",
    () => layout.includes("await getPublicCohorts()") && layout.includes("await readBlockSeats(publicCohorts)") && layout.includes("export const revalidate = 60;")
  );
  check(
    "the quiz's share image reads no block",
    () => !/cohortsDb|groupSeats|groupBlocks|getPublicCohorts/.test(read("src/app/intake/opengraph-image.tsx"))
  );

  // ── 3. By Next's own rules, the path reaches the quiz ───────────────────
  console.log("By Next's own rules, the path rebuilds the quiz and not its share image");
  {
    // An admin action runs revalidateCohortPages inside its request's store,
    // where Next's revalidatePath records each path as a cache tag. A cached
    // page or file carrying one of those tags is rebuilt; a page is rebuilt
    // with its layouts.
    const store = { route: "/admin/cohorts", page: "/admin/cohorts/page", incrementalCache: {} } as unknown as WorkStore;
    workAsyncStorage.run(store, () => revalidateCohortPages());
    const marked = (store.pendingRevalidatedTags ?? []).map((t) => t.tag);
    // The tags Next gives the quiz's cached page and its share image when it
    // builds them.
    const quiz = (await getImplicitTags("/intake/page", { pathname: "/intake" }, null)).tags;
    const share = (await getImplicitTags("/intake/opengraph-image/route", { pathname: "/intake/opengraph-image" }, null)).tags;
    const reached = (tags: string[]) => marked.filter((t) => tags.includes(t));
    check(
      "in an admin action's store, revalidateCohortPages marks its pages for Next",
      () => marked.length > 0,
      () => "nothing marked: Next found no store to record the paths in"
    );
    check(
      "what it marks reaches the quiz's cached page, built with the layout that reads the blocks, through the quiz's own path",
      () => json(reached(quiz)) === json([tag("/intake")]),
      () => `marked ${json(marked)}; the quiz carries ${json(quiz)}`
    );
    check(
      "…and misses the quiz's share image, which carries the layout's tag: marking the layout would have rebuilt it too",
      () => reached(share).length === 0 && share.includes(tag("/intake/layout")),
      () => `marked ${json(marked)}; the share image carries ${json(share)}`
    );
  }

  // ── Wiring ──────────────────────────────────────────────────────────────
  console.log("Wiring");
  const pkg = JSON.parse(read("package.json")) as { scripts: { test: string } };
  check("npm test runs this file", () => pkg.scripts.test.includes("npx tsx src/scripts/test-quiz-refresh.ts"));

  if (failed > 0) {
    console.log(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll quiz refresh checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
