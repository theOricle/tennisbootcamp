// npm test runs this file. It runs every src/scripts/test-*.ts, sorted by name,
// each in its own tsx process from the repository root, as the hand-kept line
// of `npx tsx src/scripts/test-….ts &&` entries did. A new test is a new file
// with that name: no branch edits a shared line to add one.
//
// It runs every script, even after one fails, so one run shows every failure.
// Then it names each script that failed and exits 1; it exits 0 only when
// every script passed.
//
// First, a guard checks the runner, and stops the run if
//   - a script named like a test (test-…, with any TypeScript or JavaScript
//     extension: .ts, .tsx, .mts, .cts, .js, .jsx, .mjs or .cjs) anywhere in
//     the repository would not be run (node_modules, dot folders and links
//     aside). It checks that search too, on a throwaway folder holding one
//     of each, or
//   - the runner would pass a run in which a script fails: it runs itself on a
//     throwaway folder holding two failing scripts and a passing one, then on
//     the passing one alone.
//
//   node src/scripts/run-tests.mjs                 the guard, then every test script
//   node src/scripts/run-tests.mjs --list          the scripts it runs, in order; runs nothing
//   node src/scripts/run-tests.mjs --dir <folder>  the test-*.ts scripts in another folder, no guard
//
// Plain Node: tsx, already installed, runs each script. A test file checks
// that npm test runs it with npmTestRuns() below.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(import.meta.url);
/** The repository root: npm test runs from it, and so does every script. */
const ROOT = resolve(HERE, "..", "..", "..");

/** package.json's test script: this runner, and nothing else. */
export const NPM_TEST = "node src/scripts/run-tests.mjs";
/** Where the test scripts are, from the repository root. */
export const TEST_DIR = "src/scripts";
/** A test script's file name. */
export const TEST_PATTERN = /^test-.+\.ts$/;
/**
 * A script named like a test: test-, a name, then a TypeScript or JavaScript
 * extension of any module kind, with or without JSX, in any case. Wider than
 * TEST_PATTERN on purpose: the guard stops the run on each one the runner
 * would leave out.
 */
const NAMED_LIKE_A_TEST = /^test-.+\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;

/**
 * The test scripts in a folder, sorted by name: every file there whose name
 * matches TEST_PATTERN. Paths are from the repository root, with forward
 * slashes ("src/scripts/test-tiers.ts"); a folder given as an absolute path
 * stays absolute.
 * @param {string} [dir]
 * @returns {string[]}
 */
export function testScripts(dir = TEST_DIR) {
  return readdirSync(resolve(ROOT, dir))
    .filter((name) => TEST_PATTERN.test(name))
    .sort()
    .map((name) => (isAbsolute(dir) ? join(dir, name) : `${dir}/${name}`));
}

/**
 * Whether npm test runs this script, once: package.json's test script is this
 * runner, and the runner lists the file. Each test file checks itself with it.
 * @param {string} script  from the repository root: "src/scripts/test-….ts"
 * @returns {boolean}
 */
export function npmTestRuns(script) {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  return pkg.scripts?.test === NPM_TEST && testScripts().filter((listed) => listed === script).length === 1;
}

/**
 * Every script under `root` named like a test (NAMED_LIKE_A_TEST), found by
 * its name alone, without TEST_DIR or TEST_PATTERN. node_modules, dot folders
 * (.git, .next) and links are left out. Paths are from `root`, with forward
 * slashes.
 * @param {string} root  the repository root, or the throwaway folder the guard checks this search on
 * @param {string} [dir]  a folder from `root`; "" is `root` itself
 * @returns {string[]}
 */
function filesNamedLikeTests(root, dir = "") {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      return entry.name === "node_modules" || entry.name.startsWith(".") ? [] : filesNamedLikeTests(root, path);
    }
    return NAMED_LIKE_A_TEST.test(entry.name) ? [path] : [];
  });
}

/**
 * The scripts under `root` named like a test that npm test would not run
 * there: every one but the files testScripts lists in its TEST_DIR. Paths are
 * from `root`, with forward slashes.
 * @param {string} [root]
 * @returns {string[]}
 */
function testsNotRun(root = ROOT) {
  const run = new Set(testScripts(join(root, TEST_DIR)).map((script) => `${TEST_DIR}/${basename(script)}`));
  return filesNamedLikeTests(root).filter((file) => !run.has(file));
}

/**
 * Why a finished script failed, or "" when it passed.
 * @param {import("node:child_process").SpawnSyncReturns<unknown>} run
 * @returns {string}
 */
function whyFailed(run) {
  if (run.error) return `did not start: ${run.error.message}`;
  if (run.signal) return `stopped by ${run.signal}`;
  if (run.status !== 0) return `exit code ${run.status}`;
  return "";
}

/**
 * Runs each script in its own tsx process from the repository root, one after
 * another, its output going straight to this one's. Returns each that failed,
 * with why.
 * @param {string[]} scripts
 * @returns {string[]}
 */
function runEach(scripts) {
  const tsx = createRequire(HERE).resolve("tsx/cli");
  const failed = [];
  scripts.forEach((script, i) => {
    console.log(`\n[${i + 1}/${scripts.length}] ${script}`);
    const why = whyFailed(spawnSync(process.execPath, [tsx, script], { cwd: ROOT, stdio: "inherit" }));
    if (why) {
      failed.push(`${script} (${why})`);
      console.log(`FAILED ${script} (${why})`);
    }
  });
  return failed;
}

/**
 * Runs this file on a folder of test scripts, keeping its output.
 * @param {string} dir
 */
function runSelfOn(dir) {
  const run = spawnSync(process.execPath, [HERE, "--dir", dir], { cwd: ROOT, encoding: "utf8" });
  return { status: run.status, stdout: run.stdout ?? "" };
}

/**
 * The guard: what would let npm test pass while a test did not run, or while
 * a test failed. Returns what is wrong; nothing when all is well.
 * @returns {string[]}
 */
function guard() {
  const problems = [];

  for (const file of testsNotRun()) {
    problems.push(`${file} is named like a test, but npm test runs only ${TEST_DIR}/test-*.ts, so it would never run. Make it one of those, or rename it.`);
  }

  // The search above, on a throwaway folder laid out as a repository: it
  // reports each script named like a test that would not run, and nothing else.
  const repo = mkdtempSync(join(tmpdir(), "run-tests-names-"));
  try {
    /** @type {Record<string, boolean>} each file, and whether the search reports it */
    const layout = {
      [`${TEST_DIR}/test-runs.ts`]: false,
      [`${TEST_DIR}/test-jsx.tsx`]: true,
      [`${TEST_DIR}/test-esm.mts`]: true,
      [`${TEST_DIR}/test-commonjs.cts`]: true,
      [`${TEST_DIR}/test-plain.js`]: true,
      [`${TEST_DIR}/test-react.jsx`]: true,
      [`${TEST_DIR}/test-module.mjs`]: true,
      [`${TEST_DIR}/test-required.cjs`]: true,
      [`${TEST_DIR}/Test-capital.ts`]: true,
      [`${TEST_DIR}/test-upper.TS`]: true,
      [`${TEST_DIR}/deeper/test-nested.ts`]: true,
      ["src/lib/test-elsewhere.ts"]: true,
      [`${TEST_DIR}/test-notes.md`]: false,
      [`${TEST_DIR}/check-helper.ts`]: false,
      ["node_modules/some-package/test-dependency.js"]: false,
      [".next/test-built.js"]: false,
    };
    for (const path of Object.keys(layout)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), "");
    }
    const found = testsNotRun(repo);
    const missed = Object.keys(layout).filter((path) => layout[path] && !found.includes(path));
    const wrong = found.filter((path) => !layout[path]);
    if (missed.length > 0 || wrong.length > 0) {
      problems.push(
        `The search for scripts named like a test that npm test would not run is wrong: on a throwaway folder it missed ${missed.join(", ") || "nothing"}, and reported ${wrong.join(", ") || "nothing"} that it should not.`
      );
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }

  const dir = mkdtempSync(join(tmpdir(), "run-tests-guard-"));
  try {
    writeFileSync(join(dir, "test-a-fails.ts"), "process.exit(1);\n");
    writeFileSync(join(dir, "test-b-passes.ts"), 'console.log("test-b-passes.ts ran.");\n');
    writeFileSync(join(dir, "test-c-throws.ts"), 'throw new Error("test-c-throws.ts failed on purpose.");\n');
    const mixed = runSelfOn(dir);
    const named = mixed.stdout.slice(mixed.stdout.lastIndexOf("test scripts failed:"));
    if (mixed.status !== 1) {
      problems.push(`A run in which two of three scripts failed exited ${mixed.status}, not 1.`);
    }
    if (!mixed.stdout.includes("test-b-passes.ts ran.")) {
      problems.push("A run in which a script failed did not go on to run every script.");
    }
    if (!named.includes("test-a-fails.ts") || !named.includes("test-c-throws.ts") || named.includes("test-b-passes.ts")) {
      problems.push("A run in which scripts failed did not name each one that failed, and only those.");
    }
    rmSync(join(dir, "test-a-fails.ts"));
    rmSync(join(dir, "test-c-throws.ts"));
    const passing = runSelfOn(dir);
    if (passing.status !== 0) {
      problems.push(`A run in which every script passed exited ${passing.status}, not 0.`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return problems;
}

/**
 * @param {string[]} args
 * @returns {number} the exit code
 */
function main(args) {
  if (args.length === 1 && args[0] === "--list") {
    console.log(testScripts().join("\n"));
    return 0;
  }
  let scripts;
  if (args.length === 2 && args[0] === "--dir") {
    scripts = testScripts(args[1]);
  } else if (args.length === 0) {
    const problems = guard();
    if (problems.length > 0) {
      console.error(`npm test stopped before the tests: the runner's guard failed.\n${problems.map((p) => `  - ${p}`).join("\n")}`);
      // Set here as well as returned, so the guard still fails the run if the
      // line at the bottom that sets the exit code breaks.
      process.exitCode = 1;
      return 1;
    }
    console.log("Guard passed: every script named like a test is run, and a failing script fails the run.");
    scripts = testScripts();
  } else {
    console.error(`Unknown arguments: ${args.join(" ")}\nUsage: node ${TEST_DIR}/run-tests.mjs [--list | --dir <folder>]`);
    return 1;
  }
  if (scripts.length === 0) {
    console.error("No test-*.ts scripts to run.");
    return 1;
  }
  const failed = runEach(scripts);
  if (failed.length > 0) {
    console.log(`\n${failed.length} of ${scripts.length} test scripts failed:\n${failed.map((f) => `  ${f}`).join("\n")}`);
    return 1;
  }
  console.log(`\nAll ${scripts.length} test scripts passed.`);
  return 0;
}

/** Whether node was started on this file, rather than a test importing it. */
function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(HERE);
  } catch {
    return false;
  }
}

if (invokedDirectly()) process.exitCode = main(process.argv.slice(2));
