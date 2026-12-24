// The table behind the name rule (backlog #133), and its two spellings.
//
// src/lib/childNameTable.ts holds the one definition both sides read: which
// characters are part of a name, and which small letter each capital is.
// The site builds its rule from it (src/lib/childName.ts). Migration 0019's
// public.same_child_name() carries the same table as three lines of SQL,
// and public.name_small_letters() carries its small letters as one, and
// test-child-name-one-rule.ts fails when either differs from this file.
// What a name's exact key counts as a space is here too (NAME_SPACES):
// public.name_plain_spaces() carries it as one line.
//
// Not a test: the test imports it. To move the table to a newer Unicode,
// run this file with a Node that has it:
//   npx tsx src/scripts/child-name-rule.ts
// then paste what it prints into src/lib/childNameTable.ts (NAME_LOWER into
// src/lib/childNameLower.ts) and 0019's five lines, in one pull request.

import { NAME_CHARS, NAME_LOWER, NAME_SMALL, nameCharRanges, nameLowerLetters, nameSmallLetters } from "../lib/childNameTable";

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
  return inRuns(pairs);
}

/**
 * Every capital with its one small letter, as this Node's Unicode has them,
 * taken apart or not ("É" is here, and is not in nameSmallFromUnicode); and
 * the Greek final sigma, read as the sigma inside a word. It is what
 * toLowerCase() does to each character on its own. One capital has a small
 * letter of two characters, the dotted capital I (U+0130): it is not in the
 * list, and both sides spell it out. Any other is an error here.
 */
export function nameLowerFromUnicode(): string {
  const pairs: [number, number][] = [];
  for (let c = 0; c < 0x110000; c++) {
    if (isSurrogate(c)) continue;
    const s = String.fromCodePoint(c);
    const small = c === 0x3c2 ? "\u03c3" : s.toLowerCase();
    if (small === s) continue;
    const to = Array.from(small);
    if (to.length !== 1) {
      if (c === 0x130 && small === "i\u0307") continue;
      throw new Error(`U+${hex(c)} has no one small letter`);
    }
    pairs.push([c, to[0].codePointAt(0)!]);
  }
  return inRuns(pairs);
}

/** Pairs as runs: "first-last:small" (every one), "first-last/2:small" (every second one). */
function inRuns(pairs: [number, number][]): string {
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

/**
 * A character inside a Postgres regular expression: four hex digits, or
 * eight above U+FFFF. A control character (below U+0020, or U+007F to
 * U+009F) is written with eight too: GitHub's command line shows the
 * four-digit spelling of some of them (a form feed, U+0085) as "^L" and "^E"
 * when it prints a pull request, and the SQL there must read as this file.
 */
const isControl = (c: number) => c < 0x20 || (c >= 0x7f && c <= 0x9f);
const inRegex = (c: number) => (c > 0xffff || isControl(c) ? `\\U${hex(c).padStart(8, "0")}` : `\\u${hex(c).padStart(4, "0")}`);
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

/**
 * The line of 0019's public.name_small_letters() that carries the small
 * letters, exactly as the file has it: the dotted capital I spelled out, then
 * each capital to its small letter.
 */
export function sqlLowerLine(): string {
  const pairs = [...nameLowerLetters()].map(([from, to]) => [from.codePointAt(0)!, to.codePointAt(0)!]);
  const capital = pairs.map(([c]) => inString(c)).join("");
  const small = pairs.map(([, s]) => inString(s)).join("");
  return `  select translate(replace(p_name, E'\\u0130', E'i\\u0307'), E'${capital}', E'${small}');`;
}

/**
 * What a name's exact key counts as a space, first to last: the list
 * JavaScript's trim() and \s read, which the site's key is built with
 * (normalizeParticipantName). A tab to a carriage return, a space, a
 * no-break space, the Ogham space, the en quad to the hair space, the line
 * and paragraph separators, the narrow no-break space, the medium
 * mathematical space, the ideographic space and U+FEFF. 0019 spells the
 * list out and never asks its engine what a space is: a database's own \s
 * and trim() know a shorter list, and a name with one of the others in it
 * got two keys.
 */
export const NAME_SPACES: readonly (readonly [first: number, last: number])[] = [
  [0x9, 0xd],
  [0x20, 0x20],
  [0xa0, 0xa0],
  [0x1680, 0x1680],
  [0x2000, 0x200a],
  [0x2028, 0x2028],
  [0x2029, 0x2029],
  [0x202f, 0x202f],
  [0x205f, 0x205f],
  [0x3000, 0x3000],
  [0xfeff, 0xfeff],
];

/** NAME_SPACES, one by one. */
export function nameSpaceCodes(): number[] {
  return NAME_SPACES.flatMap(([first, last]) => Array.from({ length: last - first + 1 }, (_, i) => first + i));
}

/**
 * The line of 0019's public.name_plain_spaces() that carries the list,
 * exactly as the file has it: every run of them to one space, then the ends
 * trimmed of them.
 */
export function sqlSpacesLine(): string {
  const cls = NAME_SPACES.map(([a, b]) => (a === b ? inRegex(a) : `${inRegex(a)}-${inRegex(b)}`)).join("");
  return `  select btrim(regexp_replace(p_name, '[${cls}]+', ' ', 'g'), E'${nameSpaceCodes().map(inString).join("")}');`;
}

/** A text as 0019 writes one: plain ASCII, every other character by its number. */
export function sqlText(text: string): string {
  let escaped = false;
  const body = Array.from(text, (letter) => {
    const c = letter.codePointAt(0)!;
    if (c >= 0x20 && c < 0x7f && letter !== "'" && letter !== "\\") return letter;
    escaped = true;
    return inString(c);
  }).join("");
  return `${escaped ? "E" : ""}'${body}'`;
}

/**
 * The names 0019's verify block puts to public.same_child_name(), each with
 * the answer the site gives. The database the file is run on shows there
 * that it reads these as the site does: its own normalize() and its own
 * regular expressions are the two things no test here can run.
 */
export const VERIFY_NAMES: readonly (readonly [onFile: string, typed: string, same: boolean])[] = [
  ["Ava Reyes", "ava m. reyes-smith", true],
  ["Ava Reyes", "Ben Reyes", false],
  ["\u039d\u0399\u039a\u039f\u03a3 \u0418\u0412\u0410\u041d\u041e\u0412", "\u03bd\u03b9\u03ba\u03bf\u03c2 \u0438\u0432\u0430\u043d\u043e\u0432", true],
  ["\uc774 \uc9c0\ubbfc", "\uc774  \uc9c0\ubbfc", true],
  ["\uc774 \uc9c0\ubbfc", "\uc774 \uc9c0\ube48", false],
  // Hangul typed as jamo; the Hebrew maqaf, the katakana middle dot, the
  // Tibetan tsheg and U+FEFF part two words; capitals with no accent to take
  // off, and capitals above U+FFFF (Adlam).
  ["\uc774 \uc9c0\ubbfc", "\u110b\u1175 \u110c\u1175\u1106\u1175\u11ab", true],
  ["\u05d1\u05df\u05be\u05d3\u05d5\u05d3", "\u05d1\u05df \u05d3\u05d5\u05d3", true],
  ["\u30bf\u30ca\u30ab\u30fb\u30cf\u30ca", "\u30bf\u30ca\u30ab \u30cf\u30ca", true],
  ["\u0f56\u0f66\u0f9f\u0f53\u0f0b\u0f60\u0f5b\u0f72\u0f53", "\u0f56\u0f66\u0f9f\u0f53 \u0f60\u0f5b\u0f72\u0f53", true],
  ["Ava\ufeffReyes", "Ava Reyes", true],
  ["\u00d8YVIND", "\u00f8yvind", true],
  ["\u{1e900}\u{1e901}", "\u{1e922}\u{1e923}", true],
  // A syllable is never an initial; marks outside the Latin accents, one
  // above U+FFFF too, are part of the name; so is a Han letter above U+FFFF.
  ["\uc774 \uc900", "\uc774 \uc900\uc11c", false],
  ["Ava Lee", "Ava Lee\u20d7", false],
  ["Ava Lee", "Ava Lee\u{1e8d0}", false],
  ["\u{20bb7}\u7530 \u82b1\u5b50", "\u7530 \u82b1\u5b50", false],
  // A Han character is never an initial.
  ["\u738b \u660e", "\u738b \u660e\u534e", false],
  // A no-break space and an ideographic space part two words, as a space does.
  ["Ava\u00a0Reyes", "Ava Reyes", true],
  ["\u4f50\u3005\u6728 \u82b1\u5b50", "\u4f50\u3005\u6728\u3000\u82b1\u5b50", true],
  // One accent typed or left off is the same child.
  ["Jos\u00e9", "Jose", true],
  // The six marks U+302A to U+302F are each part of the name.
  ["Ava Lee", "Ava Lee\u302a", false],
  ["Ava Lee", "Ava Lee\u302b", false],
  ["Ava Lee", "Ava Lee\u302c", false],
  ["Ava Lee", "Ava Lee\u302d", false],
  ["Ava Lee", "Ava Lee\u302e", false],
  ["Ava Lee", "Ava Lee\u302f", false],
  // The Hebrew geresh is no letter: it parts two words.
  ["\u05e8\u05d5\u05ea \u05d2\u05f3\u05d5\u05e8\u05d2", "\u05e8\u05d5\u05ea \u05d2 \u05d5\u05e8\u05d2", true],
  // The iteration mark is a letter: it parts no word.
  ["\u4f50\u3005\u6728 \u82b1\u5b50", "\u4f50 \u6728 \u82b1\u5b50", false],
];

/**
 * The names 0019's verify block puts to public.name_small_letters(), each
 * with the key the site gives: the dotted capital I, the dotless i, the
 * German sharp s and its capital, the Greek final sigma, an accent kept.
 */
export const VERIFY_KEYS: readonly (readonly [name: string, small: string])[] = [
  ["\u0130PEK I\u015eIK", "i\u0307pek i\u015fik"],
  ["ipek \u0131\u015f\u0131k", "ipek \u0131\u015f\u0131k"],
  ["STRA\u1e9eE Gro\u00df", "stra\u00dfe gro\u00df"],
  ["\u039d\u0399\u039a\u039f\u03a3 \u039d\u03af\u03ba\u03bf\u03c2", "\u03bd\u03b9\u03ba\u03bf\u03c3 \u03bd\u03af\u03ba\u03bf\u03c3"],
  ["\u00c9MILE", "\u00e9mile"],
];

/**
 * The names 0019's verify block puts to public.name_plain_spaces() and
 * public.name_small_letters() together, each with the key the site gives: a
 * no-break space inside a name; ideographic spaces around and inside one;
 * every space on the list, each as a space; and four characters off the
 * list (U+0085, U+180E, U+200B, U+2060), each left where it is.
 */
export const VERIFY_SPACES: readonly (readonly [name: string, key: string])[] = [
  ["Ava\u00a0Reyes", "ava reyes"],
  ["\u3000Hana\u3000\u3000TANAKA\u3000", "hana tanaka"],
  [`${String.fromCodePoint(...nameSpaceCodes())}Ava${String.fromCodePoint(...nameSpaceCodes())}Reyes${String.fromCodePoint(...nameSpaceCodes())}`, "ava reyes"],
  ["Ava\u0085Re\u180eyes\u200b Lee\u2060", "ava\u0085re\u180eyes\u200b lee\u2060"],
];

/** 0019's verify block: what same_child_rule, exact_name_key and exact_name_spaces are made of, line for line. */
export function sqlVerifyLines(): { rule: string[]; keys: string[]; spaces: string[] } {
  return {
    spaces: VERIFY_SPACES.map(
      ([name, key], i) => `    ${i ? "and " : ""}coalesce(public.name_small_letters(public.name_plain_spaces(${sqlText(name)})) = ${sqlText(key)}, false)`
    ),
    rule: VERIFY_NAMES.map(([onFile, typed, same], i) =>
      `    ${i ? "and " : ""}${same ? "" : "not "}coalesce(public.same_child_name(${sqlText(onFile)}, ${sqlText(typed)}), ${same ? "false" : "true"})`
    ),
    keys: VERIFY_KEYS.map(([name, small], i) => `    ${i ? "and " : ""}coalesce(public.name_small_letters(${sqlText(name)}) = ${sqlText(small)}, false)`),
  };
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
  const lower = nameLowerFromUnicode();
  console.log(`Unicode ${process.versions.unicode}`);
  console.log(chars === NAME_CHARS && small === NAME_SMALL && lower === NAME_LOWER ? "src/lib/childNameTable.ts is this Unicode's table." : "src/lib/childNameTable.ts differs:");
  console.log(`\nNAME_CHARS\n${chars}\n\nNAME_SMALL\n${small}\n\nNAME_LOWER\n${lower}\n\n0019\n${sqlTableLines().join("\n")}\n${sqlLowerLine()}\n${sqlSpacesLine()}\n${sqlVerifyLines().rule.join("\n")}\n${sqlVerifyLines().keys.join("\n")}\n${sqlVerifyLines().spaces.join("\n")}`);
}
