// The table behind the name rule (backlog #133), and its two spellings.
//
// src/lib/childNameTable.ts holds the one definition both sides read: which
// characters are part of a name, and which small letter each capital is.
// The site builds its rule from it (src/lib/childName.ts). Migration 0019's
// public.same_child_name() carries the same table as three lines of SQL,
// and test-child-name-one-rule.ts fails when either differs from this file.
//
// Not a test: the test imports it. To move the table to a newer Unicode,
// run this file with a Node that has it:
//   npx tsx src/scripts/child-name-rule.ts
// then paste what it prints into src/lib/childNameTable.ts and 0019's three
// lines, in one pull request.

import { NAME_CHARS, NAME_SMALL, nameCharRanges, nameSmallLetters } from "../lib/childNameTable";

const hex = (n: number) => n.toString(16);
const isSurrogate = (c: number) => c >= 0xd800 && c <= 0xdfff;

/** Letters, marks and numbers as this Node's Unicode has them: "first-last" in hex. */
export function nameCharsFromUnicode(): string {
  const part = /[\p{L}\p{N}\p{M}]/u;
  const out: string[] = [];
  let first = -1;
  for (let c = 0; c <= 0x110000; c++) {
    const yes = c < 0x110000 && !isSurrogate(c) && part.test(String.fromCodePoint(c));
    if (yes && first < 0) first = c;
    if (!yes && first >= 0) {
      out.push(first === c - 1 ? hex(first) : `${hex(first)}-${hex(c - 1)}`);
      first = -1;
    }
  }
  return out.join(" ");
}

/**
 * Each capital that can be left in a name once it is taken apart (NFKD), with
 * its small letter, as this Node's Unicode has them; and the Greek final
 * sigma, which is the same letter as the sigma inside a word. Runs of
 * capitals the same distance from their small letters are written once:
 * "first-last:small" (every one), "first-last/2:small" (every second one).
 */
export function nameSmallFromUnicode(): string {
  const part = /[\p{L}\p{N}\p{M}]/u;
  const pairs: [number, number][] = [];
  for (let c = 0; c < 0x110000; c++) {
    if (isSurrogate(c)) continue;
    const s = String.fromCodePoint(c);
    if (!part.test(s) || s.normalize("NFKD") !== s) continue;
    const small = c === 0x3c2 ? "\u03c3" : s.toLowerCase();
    if (small === s) continue;
    const to = Array.from(small);
    if (to.length !== 1) throw new Error(`U+${hex(c)} has no one small letter`);
    pairs.push([c, to[0].codePointAt(0)!]);
  }
  type Run = { first: number; last: number; step: number; to: number };
  const runs: Run[] = [];
  for (const [c, to] of pairs) {
    const run = runs[runs.length - 1];
    const fits = run && to - c === run.to - run.first;
    if (fits && run.first === run.last && (c === run.last + 1 || c === run.last + 2)) {
      run.step = c - run.last;
      run.last = c;
    } else if (fits && run.first !== run.last && c === run.last + run.step) {
      run.last = c;
    } else {
      runs.push({ first: c, last: c, step: 1, to });
    }
  }
  return runs
    .map((r) => `${hex(r.first)}${r.last > r.first ? `-${hex(r.last)}` : ""}${r.step === 2 ? "/2" : ""}:${hex(r.to)}`)
    .join(" ");
}

/** A character inside a Postgres regular expression. */
const inRegex = (c: number) => (c > 0xffff ? `\\U${hex(c).padStart(8, "0")}` : `\\u${hex(c).padStart(4, "0")}`);
/** A character inside a Postgres E'' string: the same two spellings. */
const inString = inRegex;

/** 0019's v_not_name: everything that is no part of a name, as a Postgres regular expression. */
export function sqlNotName(): string {
  const cls = nameCharRanges()
    .map(([a, b]) => (a === b ? inRegex(a) : `${inRegex(a)}-${inRegex(b)}`))
    .join("");
  return `[^${cls}]+`;
}

/** 0019's v_capital and v_small: translate()'s two lists, letter for letter. */
export function sqlSmallLetters(): { capital: string; small: string } {
  const pairs = [...nameSmallLetters()].map(([from, to]) => [from.codePointAt(0)!, to.codePointAt(0)!]);
  return { capital: pairs.map(([c]) => inString(c)).join(""), small: pairs.map(([, s]) => inString(s)).join("") };
}

/** The three lines of 0019 that carry the table, exactly as the file has them. */
export function sqlTableLines(): string[] {
  const { capital, small } = sqlSmallLetters();
  return [
    `  v_capital  constant text := E'${capital}';`,
    `  v_small    constant text := E'${small}';`,
    `  v_not_name constant text := '${sqlNotName()}';`,
  ];
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("src/scripts/child-name-rule.ts")) {
  const chars = nameCharsFromUnicode();
  const small = nameSmallFromUnicode();
  console.log(`Unicode ${process.versions.unicode}`);
  console.log(chars === NAME_CHARS && small === NAME_SMALL ? "src/lib/childNameTable.ts is this Unicode's table." : "src/lib/childNameTable.ts differs:");
  console.log(`\nNAME_CHARS\n${chars}\n\nNAME_SMALL\n${small}\n\n0019\n${sqlTableLines().join("\n")}`);
}
