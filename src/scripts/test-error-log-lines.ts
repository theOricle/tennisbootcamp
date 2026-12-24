// Run from project root: npx tsx src/scripts/test-error-log-lines.ts
//
// Pins backlog #124, point 4: every database failure reaches the error log.
// The console wrapper (src/lib/errorReport.ts) reports what console.error is
// handed when it is an Error or a database error, once SENTRY_DSN is set. A
// line handed only the error's text prints that text, and nothing is
// reported. So in every .ts and .tsx file under src/, src/scripts/ aside, a
// console.error passes the error itself, after its own words, and never:
//   - the error's message or stack: error.message, err?.message,
//     err instanceof Error ? err.message : err, (err as Error).stack
//   - the error made into text: String(err), err.toString(),
//     JSON.stringify(err), "failed: " + err, a template with ${err} or
//     ${error.message} in it
//   - a name that holds one of those: const detail = err.message, then
//     console.error("…", detail)
// A call over several lines counts as one. The detector is tried first on
// lines written to trip it and on lines that must pass, then run on the
// site's code. console.warn is not read: it prints and never reports, and it
// logs failures the site recovers from (a page refresh skipped, a mirror
// copy not written).

import ts from "typescript";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { npmTestRuns } from "./run-tests.mjs";

const ROOT = process.cwd();

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ""}`);
  }
}

// ─── The detector ─────────────────────────────────────────────────────────────

/** A name an error goes by: err, error, e, cause, updateError, mirrorErr, invites.error. */
const ERROR_NAME = /^(?:e|err|error|ex|exc|exception|cause|caught)$|(?:Error|Err|error|err)$/;
/** The parts of an error that are its text. */
const TEXT_FIELDS = new Set(["message", "stack"]);

/** The expression under brackets, `as`, `!` and `<T>`. */
function bare(node: ts.Expression): ts.Expression {
  let at = node;
  while (ts.isParenthesizedExpression(at) || ts.isAsExpression(at) || ts.isNonNullExpression(at) || ts.isTypeAssertionExpression(at) || ts.isSatisfiesExpression(at)) at = at.expression;
  return at;
}

/** True when the expression is an error by its name: err, error, updateError, invites.error. */
function isError(node: ts.Expression): boolean {
  const at = bare(node);
  if (ts.isIdentifier(at)) return ERROR_NAME.test(at.text);
  if (ts.isPropertyAccessExpression(at)) return ERROR_NAME.test(at.name.text);
  return false;
}

/**
 * What a name was set to, when a const or let before `at`, in a block around
 * it, sets it: the nearest such block first, then the ones around that.
 */
function initializerOf(name: string, at: ts.Node): ts.Expression | undefined {
  for (let scope: ts.Node | undefined = at.parent; scope; scope = scope.parent) {
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope) && !ts.isCaseClause(scope) && !ts.isDefaultClause(scope)) continue;
    for (const statement of scope.statements) {
      if (statement.pos >= at.pos) break;
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.name.text === name && declaration.initializer) return declaration.initializer;
      }
    }
  }
  return undefined;
}

/** True when the expression is, or holds, an error's text. A function written inside it is not read. */
function holdsErrorText(node: ts.Node, seen: Set<string> = new Set()): boolean {
  if (ts.isFunctionLike(node)) return false;
  if (ts.isPropertyAccessExpression(node)) return TEXT_FIELDS.has(node.name.text) || holdsErrorText(node.expression, seen);
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && TEXT_FIELDS.has(node.argumentExpression.text)) return true;
  if (ts.isCallExpression(node)) {
    const callee = bare(node.expression);
    const first = node.arguments[0];
    if (ts.isIdentifier(callee) && callee.text === "String" && first && isError(first)) return true;
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === "toString" && isError(callee.expression)) return true;
    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "JSON" && callee.name.text === "stringify" && first && isError(first)) return true;
  }
  if (ts.isTemplateSpan(node) && isError(node.expression)) return true;
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken && (isError(node.left) || isError(node.right))) return true;
  if (ts.isIdentifier(node)) {
    if (seen.has(node.text)) return false;
    seen.add(node.text);
    const set = initializerOf(node.text, node);
    return set !== undefined && holdsErrorText(set, seen);
  }
  return ts.forEachChild(node, (child) => (holdsErrorText(child, seen) ? true : undefined)) ?? false;
}

/** console.error(…), however it is spread over lines. */
function isConsoleError(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node)) return false;
  const callee = bare(node.expression);
  return ts.isPropertyAccessExpression(callee) && callee.name.text === "error" && ts.isIdentifier(callee.expression) && callee.expression.text === "console";
}

/** Each console.error in this code handed an error's text: its line, and the call on one line. */
function errorTextLines(fileName: string, code: string): { line: number; call: string }[] {
  const source = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: { line: number; call: string }[] = [];
  const visit = (node: ts.Node) => {
    if (isConsoleError(node) && node.arguments.some((arg) => holdsErrorText(arg))) {
      found.push({ line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, call: node.getText(source).replace(/\s+/g, " ") });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

// ─── 1. The detector, on lines written to trip it ─────────────────────────────

console.log("The detector finds every way a line hands over an error's text");
{
  const tripped: [string, string][] = [
    ["its message", 'if (error) console.error("Paid enrollments read failed (non-blocking):", error.message);'],
    ["its message, read with ?.", 'console.error("Enrollment link skipped:", ownerError?.message ?? "no user");'],
    ["two errors' messages", 'console.error("Seat records read failed:", invites.error?.message ?? enrollments.error?.message);'],
    ["its message when it is an Error", 'try { x(); } catch (err) { console.error("Signed-out account step failed:", err instanceof Error ? err.message : err); }'],
    ["over several lines", 'try { x(); } catch (err) {\n  console.error(\n    "Participant ownership lookup failed:",\n    err instanceof Error ? err.message : err\n  );\n}'],
    ["its message after `as`", 'try { x(); } catch (e) { console.error("x failed:", (e as Error).message); }'],
    ["its stack", 'try { x(); } catch (err) { console.error("x failed:", err.stack); }'],
    ["its message by name in brackets", 'try { x(); } catch (err) { console.error("x failed:", err["message"]); }'],
    ["String(err)", 'try { x(); } catch (err) { console.error("x failed: " , String(err)); }'],
    ["err.toString()", 'try { x(); } catch (err) { console.error("x failed:", err.toString()); }'],
    ["JSON.stringify(error)", 'if (error) console.error("x failed:", JSON.stringify(error));'],
    ["text + err", 'try { x(); } catch (err) { console.error("x failed: " + err); }'],
    ["a template with ${err}", "try { x(); } catch (err) { console.error(`x failed: ${err}`); }"],
    ["a template with ${error.message}", "if (error) console.error(`Booking ${id} not recorded: ${error.message}`);"],
    [
      "a template with the message inside a condition",
      'try { x(); } catch (err) {\n  console.error(\n    `E-transfer marked paid, but booking ${id} was not marked used (${\n      err instanceof Error ? err.message : "unknown"\n    }): its $20 still reads unused.`\n  );\n}',
    ],
    ["a name that holds its message", 'try { x(); } catch (err) {\n  const detail = err instanceof Error ? err.message : "unknown error";\n  console.error("Account email resend failed:", detail);\n  return detail;\n}'],
  ];
  const missed = tripped.filter(([, code]) => errorTextLines("sample.ts", code).length !== 1).map(([what]) => what);
  check(`each of ${tripped.length} lines that hand over the text is found, once: ${tripped.map(([what]) => what).join("; ")}`, missed.length === 0, `missed: ${missed.join("; ")}`);

  const passing: [string, string][] = [
    ["the error itself", 'if (error) console.error("Paid enrollments read failed (non-blocking):", error);'],
    ["the error after a template of its own words", "if (error) console.error(`[assessment] Late payment for booking ${bookingId} not recorded:`, error);"],
    ["one of two errors", 'console.error("Seat records read failed:", invites.error ?? enrollments.error);'],
    ["the error or words for none", 'console.error("Enrollment link skipped:", ownerError ?? "no user");'],
    ["its code only, by design", 'if (error) console.error("Cohort read failed:", error.code ?? "unknown");'],
    ["its type's name only, by design", 'try { x(); } catch (err) { console.error("x failed:", err instanceof Error ? err.name : typeof err); }'],
    ["what a helper says of it (an email failure names no address, #83)", 'try { x(); } catch (err) { console.error("Email failed:", emailFailureForLog(err)); }'],
    ["a message that is no error's", 'console.error("Back to draft: cohort could not be put back:", flip.error);'],
    ["console.warn, which only prints", 'try { x(); } catch (err) { console.warn("[cohorts] page revalidation skipped:", err instanceof Error ? err.message : err); }'],
    ["a message read inside a function written in the call", 'console.error("Failed:", errors.map((e) => e.message).length, error);'],
    ["a name that is set to the error itself", 'try { x(); } catch (err) {\n  const failure = err;\n  console.error("x failed:", failure);\n}'],
  ];
  const tripping = passing.filter(([, code]) => errorTextLines("sample.ts", code).length !== 0).map(([what]) => what);
  check(`each of ${passing.length} lines that pass the error itself, or by design no text of it, passes: ${passing.map(([what]) => what).join("; ")}`, tripping.length === 0, `tripped: ${tripping.join("; ")}`);
  check(
    "a .tsx file is read as one",
    errorTextLines("sample.tsx", 'export function A() { try { x(); } catch (err) { console.error("x failed:", String(err)); } return <div />; }').length === 1,
  );
}

// ─── 2. The site's code ───────────────────────────────────────────────────────

/** Every .ts and .tsx file under src/, src/scripts/ aside, from the repository root. */
function siteFiles(dir = "src"): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (path !== "src/scripts") files.push(...siteFiles(path));
    } else if (/\.tsx?$/.test(entry.name)) {
      files.push(path);
    }
  }
  return files.sort();
}

console.log("Every console.error in the site's code passes the error itself");
{
  const files = siteFiles();
  const named = ["src/lib/cohortActions.ts", "src/lib/supabase/enrollmentActions.ts", "src/lib/players.ts", "src/lib/assessments.ts", "src/lib/household.ts", "src/middleware.ts", "src/app/legal/privacy/page.tsx"];
  check(
    `the scan reads ${files.length} files, every .ts and .tsx under src/ but src/scripts/ (the files #124 names among them)`,
    files.length > 100 && named.every((file) => files.includes(file)) && !files.some((file) => file.startsWith("src/scripts/")),
    named.filter((file) => !files.includes(file)).join(", "),
  );
  const lines = files.flatMap((file) => errorTextLines(file, readFileSync(join(ROOT, file), "utf8")).map(({ line, call }) => `${file}:${line}  ${call.length > 160 ? `${call.slice(0, 157)}…` : call}`));
  check(
    "no console.error is handed an error's text: each passes the error itself, after its own words",
    lines.length === 0,
    `${lines.length} line(s) to change:\n      ${lines.join("\n      ")}`,
  );
}

console.log("Wiring");
check("npm test runs this script, once", npmTestRuns("src/scripts/test-error-log-lines.ts"));

if (failed > 0) {
  console.log(`\n${failed} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll error-log-line checks passed.");
