// The site and the database compare children's names the same way (backlog #133).
//
// sameChildName (src/lib/childName.ts) and public.same_child_name()
// (migration 0019) are run on the same names, the SQL in an in-process
// Postgres (PGlite), as test-seat-claim-by-child-sql.ts runs the claim.
//
//   1. The one definition: src/lib/childNameTable.ts is Unicode's letters,
//      marks and numbers, and 0019 carries the same table, letter for letter.
//   2. The characters the two disagreed on, each with the answer both must
//      give: combining marks outside the Latin accents, the Hebrew maqaf and
//      geresh, the katakana middle dot, the Tibetan tsheg, U+FEFF, the
//      iteration mark, letters above U+FFFF, and capitals outside ASCII.
//   3. Hangul by syllable: two siblings one jamo apart are two children.
//   4. More than 10,000 generated pairs across scripts: the same answer on
//      every one.
//   5. Latin names answer exactly as they did before #133.
//
//   npx tsx src/scripts/test-child-name-one-rule.ts

import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sameChildName } from "../lib/childName";
import { NAME_CHARS, NAME_SMALL, NAME_UNICODE, nameCharRanges, nameSmallLetters } from "../lib/childNameTable";
import { nameCharsFromUnicode, nameSmallFromUnicode, sqlTableLines } from "./child-name-rule";
import { npmTestRuns } from "./run-tests.mjs";

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) console.log(`  ✓ ${name}`);
  else {
    failed++;
    console.error(`  ✗ ${name}`, detail === undefined ? "" : JSON.stringify(detail));
  }
}

const FILE = "0019_seat_held_for_its_child.sql";
const migration = readFileSync(join(process.cwd(), "supabase/migrations", FILE), "utf8").replace(/\r\n/g, "\n");
/** 0019's name rule alone: it reads no table, so it runs on an empty database. */
const START = "create or replace function public.same_child_name(";
const ruleSql = migration.slice(migration.indexOf(START), migration.indexOf("$$;", migration.indexOf(START)) + 3);

/** A name as its code points, for a failure anyone can read. */
const show = (name: string) => `${name} [${Array.from(name, (c) => c.codePointAt(0)!.toString(16)).join(" ")}]`;

// ---------------------------------------------------------------------------
// The rule as the site had it before #133 (src/lib/childName.ts at 9c78462),
// kept here to hold Latin names to the answers they had.
// ---------------------------------------------------------------------------
function wordsBefore(name: string | null | undefined): string[] {
  return (name ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}
function oneApartBefore(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}
function sameBefore(onFile: string, typed: string): boolean {
  const a = wordsBefore(onFile);
  const b = wordsBefore(typed);
  if (a.length === 0 || b.length === 0) return false;
  if (a[0] !== b[0]) return false;
  const [short, long] = a.length <= b.length ? [a.slice(1), b.slice(1)] : [b.slice(1), a.slice(1)];
  if (short.length === 0) return long.length === 0;
  const left = [...long];
  return short.every((word) => {
    const at = left.findIndex(
      (other) =>
        other === word ||
        (word.length === 1 && other.startsWith(word)) ||
        (other.length === 1 && word.startsWith(other)) ||
        (word.length >= 4 && other.length >= 4 && oneApartBefore(word, other))
    );
    if (at < 0) return false;
    left.splice(at, 1);
    return true;
  });
}

// ---------------------------------------------------------------------------
// Generated names. Seeded, so a failure repeats.
// ---------------------------------------------------------------------------
let seed = 133;
function random(): number {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const upTo = (n: number) => Math.floor(random() * n);
const pick = <T,>(from: readonly T[]): T => from[upTo(from.length)];
const chance = (p: number) => random() < p;
/** Every character from one code point to another. */
const span = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, i) => String.fromCodePoint(first + i));
const chars = (...codes: number[]) => codes.map((c) => String.fromCodePoint(c));

type Script = { letters: string[]; marks?: string[]; gaps?: string[] };
const PLAIN_GAPS = [" ", " ", " ", " ", "  ", "-", "'", "’", ".", ". ", ",", " ", "_", "\t", "–"];
/** Marks outside the Latin accents, the BMP's and those above U+FFFF. */
const FAR_MARKS = [...span(0x20d0, 0x20f0), ...span(0x302a, 0x302f), ...span(0xfe00, 0xfe0f), ...span(0xfe20, 0xfe2f), ...span(0x1d165, 0x1d169), ...span(0x1e8d0, 0x1e8d6), ...span(0xe0100, 0xe0110)];
/** Characters that part words in one script or another, or that nobody sees. */
const ODD_GAPS = chars(0x5be, 0x5f3, 0x5f4, 0x30fb, 0xff65, 0xf0b, 0xf0c, 0xfeff, 0x200b, 0x200c, 0x200d, 0x200e, 0x2060, 0x3000, 0x3001, 0xb7, 0x2027, 0x2e31, 0x60c, 0x61c, 0x1f3be, 0xe000, 0xfffd, 0xad);
const SCRIPTS: Record<string, Script> = {
  latin: {
    letters: [...span(0x61, 0x7a), ...span(0x61, 0x7a), ...span(0x41, 0x5a), ...span(0xc0, 0xff), ...span(0x100, 0x17f), ...span(0x180, 0x24f), ...span(0x1e00, 0x1eff), ...span(0xff21, 0xff3a), ...span(0xff41, 0xff5a), ...chars(0xfb01, 0x2126, 0x212a, 0x212b, 0x1c5, 0x130, 0x131, 0xdf, 0x1e9e), ...span(0x30, 0x39)],
    marks: span(0x300, 0x36f),
  },
  greek: { letters: [...span(0x386, 0x3ce), ...span(0x391, 0x3a9), ...chars(0x3c2, 0x3c2, 0x3a3, 0x3c3), ...span(0x1f00, 0x1f15), ...span(0x1f80, 0x1faf), ...span(0x3d0, 0x3ff)], marks: span(0x300, 0x345) },
  cyrillic: { letters: [...span(0x400, 0x45f), ...span(0x48a, 0x52f), ...span(0x1c80, 0x1c8a), ...span(0xa640, 0xa66d)], marks: [...span(0x300, 0x308), ...span(0x483, 0x489)] },
  caucasus: { letters: [...span(0x531, 0x556), ...span(0x561, 0x587), ...span(0x10a0, 0x10c5), ...span(0x10d0, 0x10fa), ...span(0x1c90, 0x1cba), ...span(0x2d00, 0x2d25)] },
  hebrew: { letters: span(0x5d0, 0x5ea), marks: [...span(0x591, 0x5bd), ...chars(0x5bf, 0x5c1, 0x5c2, 0x5c4, 0x5c5, 0x5c7)], gaps: chars(0x20, 0x20, 0x5be, 0x5f3, 0x5f4, 0x5c0, 0x5c3) },
  arabic: { letters: [...span(0x621, 0x64a), ...span(0x671, 0x6d3), ...span(0x660, 0x669), ...span(0xfb50, 0xfb80), ...span(0xfe70, 0xfefc)], marks: [...span(0x64b, 0x65f), ...chars(0x670)], gaps: chars(0x20, 0x20, 0x200c, 0x60c, 0x61c, 0x640, 0x66b) },
  indic: { letters: [...span(0x904, 0x939), ...span(0x958, 0x961), ...span(0x985, 0x9b9), ...span(0xb85, 0xbb9), ...span(0x966, 0x96f)], marks: [...span(0x900, 0x903), ...span(0x93a, 0x94f), ...span(0x9bc, 0x9cd), ...span(0xbbe, 0xbcd)], gaps: chars(0x20, 0x20, 0x964, 0x965, 0x970, 0x200d) },
  thai: { letters: [...span(0xe01, 0xe30), ...span(0xe40, 0xe46), ...span(0xe81, 0xeb0)], marks: [...span(0xe31, 0xe3a), ...span(0xe47, 0xe4e)], gaps: chars(0x20, 0x20, 0xe2f, 0xe4f, 0xe5a) },
  tibetan: { letters: [...span(0xf40, 0xf6c), ...span(0xf20, 0xf29)], marks: [...span(0xf71, 0xf84), ...span(0xf90, 0xfbc)], gaps: chars(0x20, 0xf0b, 0xf0b, 0xf0c, 0xf0d, 0xf14) },
  kana: { letters: [...span(0x3041, 0x3096), ...span(0x30a1, 0x30fa), ...span(0xff66, 0xff9f), ...chars(0x30fc, 0x309d, 0x309e, 0x30fd, 0x30fe, 0x3005)], marks: chars(0x3099, 0x309a, 0x3099), gaps: chars(0x20, 0x20, 0x3000, 0x30fb, 0xff65, 0x30a0, 0x3001) },
  han: { letters: [...span(0x4e00, 0x4e50), ...chars(0x3005, 0x3005, 0x3006, 0x3007, 0x303b), ...span(0x3021, 0x3029), ...span(0x20000, 0x20030), ...span(0xf900, 0xf920), ...span(0x2f800, 0x2f810), ...span(0x3400, 0x3410)], marks: [...span(0x302a, 0x302f), ...span(0xfe00, 0xfe02), ...span(0xe0100, 0xe0102)], gaps: chars(0x20, 0x20, 0x3000, 0x30fb, 0x3001, 0x3003, 0x3030) },
  hangul: {
    letters: [...span(0xac00, 0xac40), ...Array.from({ length: 300 }, () => String.fromCodePoint(0xac00 + upTo(11172))), ...Array.from("이김박최정강조윤장임지민빈준서연우현수영하은"), ...span(0x3131, 0x3163), ...span(0x1100, 0x1112), ...span(0x1161, 0x1175), ...span(0x11a8, 0x11c2), ...span(0x1113, 0x1120), ...span(0x11c3, 0x11d0), ...span(0xa960, 0xa970), ...span(0xd7b0, 0xd7c6), ...span(0xd7cb, 0xd7d8), ...span(0xffa1, 0xffbe), ...span(0xffc2, 0xffc7)],
    marks: chars(0x302e, 0x302f),
    gaps: chars(0x20, 0x20, 0x20, 0x3000, 0x30fb, 0xb7, 0x115f, 0x1160, 0x3164),
  },
  cased: { letters: [...span(0x1e900, 0x1e943), ...span(0x10400, 0x1044f), ...span(0x104b0, 0x104d3), ...span(0x104d8, 0x104fb), ...span(0x13a0, 0x13f5), ...span(0x13f8, 0x13fd), ...span(0xab70, 0xabbf), ...span(0x10c80, 0x10cb2), ...span(0x10cc0, 0x10cf2), ...span(0x118a0, 0x118df), ...span(0x16e40, 0x16e7f), ...span(0x2c00, 0x2c5f), ...span(0x2c80, 0x2cb1), ...span(0x1d400, 0x1d433)], marks: span(0x1e944, 0x1e94a) },
};
/** Any character at all, bar the two a database's text cannot hold (U+0000 and half a surrogate pair). */
function anyChar(): string {
  for (;;) {
    const c = chance(0.6) ? 1 + upTo(0xffff) : 0x10000 + upTo(chance(0.7) ? 0x24000 : 0x100000);
    if (c < 0xd800 || c > 0xdfff) return String.fromCodePoint(c);
  }
}

function word(script: Script, wild: boolean): string {
  let out = "";
  const length = chance(0.15) ? 1 : 2 + upTo(6);
  for (let i = 0; i < length; i++) {
    out += wild && chance(0.5) ? anyChar() : pick(script.letters);
    if (script.marks && chance(0.2)) out += pick(script.marks);
    if (chance(0.02)) out += pick(FAR_MARKS);
  }
  return out;
}
function gap(script: Script): string {
  return chance(0.08) ? pick(ODD_GAPS) : chance(0.7) ? " " : pick(script.gaps ?? PLAIN_GAPS);
}
function name(script: Script, wild: boolean): string {
  let out = word(script, wild);
  for (let i = upTo(4); i > 0; i--) out += gap(script) + word(script, wild);
  return out;
}
/** A name typed another way, or one a letter or a word away from it. */
function edited(from: string, script: Script, wild: boolean): string {
  let out = from;
  for (let edits = 1 + upTo(3); edits > 0; edits--) {
    const letters = Array.from(out);
    const at = upTo(letters.length + 1);
    const words = out.split(" ");
    switch (upTo(18)) {
      case 0: out = out.toUpperCase(); break;
      case 1: out = out.toLowerCase(); break;
      case 2: out = out.normalize(pick(["NFC", "NFD", "NFKC", "NFKD"] as const)); break;
      case 3: letters.splice(at, 1); out = letters.join(""); break;
      case 4: letters.splice(at, 0, wild && chance(0.5) ? anyChar() : pick(script.letters)); out = letters.join(""); break;
      case 5: letters.splice(at, 1, wild && chance(0.5) ? anyChar() : pick(script.letters)); out = letters.join(""); break;
      case 6: letters.splice(at, 0, pick(script.marks ?? FAR_MARKS)); out = letters.join(""); break;
      case 7: letters.splice(at, 0, pick(FAR_MARKS)); out = letters.join(""); break;
      case 8: letters.splice(at, 0, pick(ODD_GAPS)); out = letters.join(""); break;
      case 9: letters.splice(at, 0, gap(script)); out = letters.join(""); break;
      case 10: out = words.filter((_, i) => i !== upTo(words.length) || words.length === 1).join(" "); break;
      case 11: words.splice(1 + upTo(words.length), 0, word(script, wild)); out = words.join(" "); break;
      case 12: { const i = upTo(words.length); words[i] = Array.from(words[i])[0] ?? ""; out = words.join(chance(0.5) ? ". " : " "); break; }
      case 13: { const i = upTo(words.length); const j = upTo(words.length); [words[i], words[j]] = [words[j], words[i]]; out = words.join(" "); break; }
      case 14: out = out.split(" ").join(gap(script)); break;
      case 15: out = letters.filter((c) => !/\p{M}/u.test(c)).join(""); break;
      case 16: out = `  ${out} `; break;
      default: break; // typed the same again
    }
  }
  return out;
}

type Pair = { script: string; a: string; b: string };
function pairs(scriptName: string, n: number, wild = false): Pair[] {
  const script = SCRIPTS[scriptName] ?? SCRIPTS.latin;
  const out: Pair[] = [];
  let last = name(script, wild);
  for (let i = 0; i < n; i++) {
    const a = chance(0.3) ? last : name(script, wild);
    const b = chance(0.12) ? name(script, wild) : edited(a, script, wild);
    out.push({ script: scriptName, a, b });
    last = chance(0.5) ? a : b;
  }
  return out;
}

async function main() {
  const db = new PGlite();
  /** The database's answer for each pair, in order. */
  async function inDatabase(list: readonly (readonly [string | null, string | null])[]): Promise<(boolean | null)[]> {
    const out: (boolean | null)[] = [];
    for (let i = 0; i < list.length; i += 2000) {
      const { rows } = await db.query<{ same: boolean | null }>(
        `select public.same_child_name(p.pair->>0, p.pair->>1) as same
           from jsonb_array_elements($1::jsonb) with ordinality as p(pair, at) order by p.at`,
        [JSON.stringify(list.slice(i, i + 2000))]
      );
      out.push(...rows.map((r) => r.same));
    }
    return out;
  }

  console.log("\n1. One definition, read by both");
  {
    check("the name rule is in 0019", ruleSql.startsWith(START) && ruleSql.endsWith("$$;") && ruleSql.length > 1000, ruleSql.length);
    const lines = sqlTableLines();
    check(
      "0019 carries the site's table, letter for letter: each capital, its small letter, and what is no part of a name",
      lines.length === 3 && lines.every((line) => ruleSql.split("\n").filter((l) => l === line).length === 1),
      lines.map((line) => ruleSql.split("\n").filter((l) => l === line).length)
    );
    check(
      "…and reads a name by it alone: no lower() and no letter list of its own",
      !/\blower\s*\(/i.test(ruleSql) &&
        !/\bupper\s*\(/i.test(ruleSql) &&
        ruleSql.includes("translate(v_text, v_capital, v_small), v_not_name, ' ', 'g')") &&
        !ruleSql.includes("a-z0-9") &&
        !/\[\[:[a-z]+:\]\]|\\[wWdDsS]/.test(ruleSql),
      null
    );
    check("0019 is plain ASCII: nothing in it changes when it is pasted", !/[^\x00-\x7f]/.test(migration));
    const ranges = nameCharRanges();
    check(
      "the table's ranges are in order and never touch",
      ranges.length > 500 && ranges.every(([a, b], i) => a <= b && (i === 0 || a > ranges[i - 1][1] + 1)),
      ranges.length
    );
    const small = nameSmallLetters();
    const inTable = (c: string) => ranges.some(([a, b]) => c.codePointAt(0)! >= a && c.codePointAt(0)! <= b);
    check(
      "each capital is one character of a name with one small letter, itself a character of a name and no capital",
      small.size > 900 && [...small].every(([from, to]) => Array.from(from).length === 1 && Array.from(to).length === 1 && inTable(from) && inTable(to) && !small.has(to)),
      small.size
    );
    if (process.versions.unicode === NAME_UNICODE) {
      check(`the table is Unicode ${NAME_UNICODE}'s letters, marks and numbers`, nameCharsFromUnicode() === NAME_CHARS);
      check("…and its small letters are that Unicode's, with the Greek final sigma read as sigma", nameSmallFromUnicode() === NAME_SMALL && small.get("ς") === "σ" && small.get("Σ") === "σ");
    } else {
      // A newer Node knows newer characters. The table stays as written, on
      // both sides, until src/scripts/child-name-rule.ts moves it.
      console.log(`  - this Node has Unicode ${process.versions.unicode}; the table is ${NAME_UNICODE}'s and is checked against that version only`);
      check("the table still holds the plain letters and digits", ["a", "z", "A", "Z", "0", "9", "é", "я", "ω", "민", "田"].every(inTable) && ![" ", "-", "'", ".", "・"].some(inTable));
    }
    await db.exec(ruleSql);
    await db.exec(ruleSql);
    const [{ n }] = (await db.query<{ n: number }>("select count(*)::int as n from pg_proc where proname = 'same_child_name'")).rows;
    check("the rule runs, and runs again: one function", Number(n) === 1, n);
  }

  /** One pair, put to both; `same` is the answer both must give. */
  const answers: { section: number; why: string; a: string; b: string; same: boolean }[] = [];
  let section = 2;
  const both = (why: string, a: string, b: string, same: boolean) => answers.push({ section, why, a, b, same });

  {
    // Combining marks outside U+0300-036F are part of the name on both sides.
    both("a mark in U+20D0-20FF is part of the name (the database dropped it)", "Ava Lee", "Ava Lee⃗", false);
    both("…and two names with the same one are one child", "Ava Lee⃗", "ava lee⃗", true);
    both("a mark in U+302A-302F is part of the name (the database dropped it)", "Ava Lee", "Ava Lee〪", false);
    both("…in Han too", "田中 花子", "田中 花子〫", false);
    both("a mark above U+FFFF is part of the name (the database parted the word on it)", "Ava Lee", "Ava Lee\u{1e8d0}", false);
    both("…a variation selector above U+FFFF too", "葛城 花", "葛\u{e0100}城 花", false);
    both("…and it does not part a word", "Ava Le\u{1e8d0}e", "Ava Le e", false);
    // Punctuation and unseen characters part words on both sides.
    both("the Hebrew maqaf parts two words, as a hyphen does (the database took it for a letter)", "רות בן־דוד", "רות בן דוד", true);
    both("the Hebrew geresh is no letter (the database took it for one)", "רות ג׳ורג", "רות ג ורג", true);
    both("the katakana middle dot parts two words (the database took it for a letter)", "タナカ・ハナ", "タナカ ハナ", true);
    both("…the halfwidth one too", "タナカ･ハナ", "タナカ ハナ", true);
    both("the Tibetan tsheg parts two words (the database took it for a letter)", "བསྟན་འཛིན", "བསྟན འཛིན", true);
    both("U+FEFF parts two words (the database took it for a letter)", "Ava﻿Reyes", "Ava Reyes", true);
    both("…and at the start of a name it is nothing", "﻿Ava Reyes", "Ava Reyes", true);
    // Letters the database parted words on.
    both("the iteration mark is a letter (the database parted the word on it)", "佐々木 花子", "佐 木 花子", false);
    both("…and a name with it is itself", "佐々木 花子", "佐々木　花子", true);
    both("a Han letter above U+FFFF is a letter (the database parted the word on it)", "\u{20bb7}田 花子", "田 花子", false);
    both("…and two of them are two first names", "\u{20bb7} 花子", "\u{20b9f} 花子", false);
    both("a name in letters above U+FFFF is read (the database read no name at all)", "\u{1e900}\u{1e901}\u{1e902} \u{1e903}\u{1e904}", "\u{1e900}\u{1e901}\u{1e902} \u{1e903}\u{1e904}", true);
    both("…each a whole letter: two letters are not four, so one apart is another child (the site counted each one twice)", "\u{10428}\u{10429} \u{1042a}\u{1042b}", "\u{10428}\u{10429} \u{1042a}\u{1042c}", false);
    both("…and its capitals are its small letters", "\u{1e900}\u{1e901} \u{1e902}\u{1e903}", "\u{1e922}\u{1e923} \u{1e924}\u{1e925}", true);
    // Capitals: the table's on both sides, not each engine's own.
    both("Greek capitals are their small letters, the final sigma too", "ΝΙΚΟΣ ΠΑΠΠΑΣ", "Νίκος Παππάς", true);
    both("Cyrillic capitals are their small letters", "ИВАН ПЕТРОВ", "иван петров", true);
    both("a capital with no accent to take off is its small letter", "ØYVIND ŁUKASZ", "øyvind łukasz", true);
    both("Georgian capitals are their small letters", "ᲐᲑᲒ ᲓᲔ", "აბგ დე", true);
  }

  section = 3;
  {
    both("two siblings one jamo apart are two children (both sides took them for one)", "이 지민", "이 지빈", false);
    both("…with a longer surname too", "남궁 지민", "남궁 지빈", false);
    both("…and with a word between", "이 지민 마리", "이 지빈 마리", false);
    both("…the pair the older test holds", "김 민준", "김 민춘", false);
    both("the same name is the same child", "이 지민", "이  지민", true);
    both("…typed as jamo, as some keyboards send it", "이 지민", "이 지민".normalize("NFD"), true);
    both("…and the siblings stay two when one is typed as jamo", "이 지민".normalize("NFD"), "이 지빈", false);
    both("a middle name added is still the same child", "이 지민", "이 마리 지민", true);
    both("a syllable is never an initial: a one-syllable name is not a longer one cut short", "이 준", "이 준서", false);
    both("…nor is a lone jamo", "이 지민", "이 ㅈ", false);
    both("…while a Latin initial still is one", "Lee Ji-min", "Lee J. Min", true);
    both("four syllables and up, one syllable apart, is one put right, as four letters are", "이 지민서연", "이 지민서현", true);
    both("…and three are not", "이 지민서", "이 지민수", false);
    both("another surname is another child", "이 지민", "김 지민", false);
  }

  {
    const got = await inDatabase(answers.map((p) => [p.a, p.b] as const));
    const back = await inDatabase(answers.map((p) => [p.b, p.a] as const));
    answers.forEach((p, i) => {
      if (i === 0) console.log("\n2. The characters the two disagreed on");
      else if (p.section !== answers[i - 1].section) console.log("\n3. Hangul, syllable by syllable");
      const site = sameChildName(p.a, p.b);
      check(
        `${p.why}: ${p.same ? "one child" : "two children"}, on the site and in the database, either way round`,
        site === p.same && got[i] === p.same && sameChildName(p.b, p.a) === p.same && back[i] === p.same,
        { a: show(p.a), b: show(p.b), site, database: got[i], siteBack: sameChildName(p.b, p.a), databaseBack: back[i] }
      );
    });
    const nobody = await inDatabase([[null, "이 지민"], ["이 지민", null], [null, null], ["", ""], ["﻿", "﻿"], ["・", "・"]]);
    check(
      "no name is nobody's, on both sides",
      nobody.every((same) => same === false) && !sameChildName(null, "이 지민") && !sameChildName("이 지민", null) && !sameChildName("", "") && !sameChildName("﻿", "﻿") && !sameChildName("・", "・"),
      nobody
    );
  }

  console.log("\n4. Generated pairs, across scripts");
  {
    const list: Pair[] = [];
    for (const script of Object.keys(SCRIPTS)) list.push(...pairs(script, 1500));
    // Any character at all, known to Unicode or not, mixed into each script.
    for (const script of Object.keys(SCRIPTS)) list.push(...pairs(script, 250, true));
    // Scripts side by side in one name.
    const all = Object.values(SCRIPTS);
    for (let i = 0; i < 1500; i++) {
      const a = `${name(pick(all), false)} ${name(pick(all), false)}`;
      list.push({ script: "mixed", a, b: chance(0.1) ? name(pick(all), false) : edited(a, pick(all), false) });
    }
    const got = await inDatabase(list.map((p) => [p.a, p.b] as const));
    const differ = list
      .map((p, i) => ({ ...p, site: sameChildName(p.a, p.b), database: got[i] }))
      .filter((p) => p.site !== p.database);
    check(
      `${list.length} pairs of names in ${Object.keys(SCRIPTS).length} scripts: the site and the database give the same answer on every one`,
      list.length >= 10000 && got.length === list.length && differ.length === 0,
      { differ: differ.length, first: differ.slice(0, 5).map((p) => ({ script: p.script, a: show(p.a), b: show(p.b), site: p.site, database: p.database })) }
    );
    const thin = [...Object.keys(SCRIPTS), "mixed"].filter((script) => {
      const mine = list.map((p, i) => ({ p, same: got[i] })).filter((x) => x.p.script === script);
      return mine.filter((x) => x.same === true && x.p.a !== x.p.b).length < 40 || mine.filter((x) => x.same === false).length < 200;
    });
    check("…and every script saw both answers often", thin.length === 0, thin);
    const astral = list.filter((p) => /[\u{10000}-\u{10ffff}]/u.test(p.a + p.b)).length;
    const marked = list.filter((p) => FAR_MARKS.some((m) => (p.a + p.b).includes(m))).length;
    const odd = list.filter((p) => ODD_GAPS.some((g) => (p.a + p.b).includes(g))).length;
    const jamo = list.filter((p) => /[ᄀ-ᇿ]/.test(p.a + p.b)).length;
    check("…with characters above U+FFFF, far marks, odd separators and bare jamo in hundreds of them each", astral > 500 && marked > 500 && odd > 500 && jamo > 300, { astral, marked, odd, jamo });
  }

  console.log("\n5. Latin names answer as they did");
  {
    const latinOnly: Script = { letters: SCRIPTS.latin.letters, marks: SCRIPTS.latin.marks };
    const list: Pair[] = [];
    let last = name(latinOnly, false);
    const plain = (text: string) => Array.from(text).filter((c) => !FAR_MARKS.includes(c) && !ODD_GAPS.includes(c)).join("");
    for (let i = 0; i < 12000; i++) {
      const a = plain(chance(0.3) ? last : name(latinOnly, false));
      const b = plain(chance(0.12) ? name(latinOnly, false) : edited(a, latinOnly, false));
      list.push({ script: "latin", a, b });
      last = chance(0.5) ? a : b;
    }
    const kept = [
      "Ava Reyes", "ava reyes", "  Ava   Reyes ", "AVA REYES", "Ava M. Reyes", "Ava Marie Reyes", "Ava Reyes-Smith", "ava reyes smith", "Ava Reyess", "Ava Reyez",
      "Ava R", "Ava", "A Reyes", "Eva Reyes", "Ben Reyes", "Ava Smith", "Ava Lee", "Ava Leo", "Zoë Reyes", "Zoe Reyes", "José María Núñez", "Jose M. Nunez",
      "Seán O'Brien", "Sean O’Brien", "Sean OBrien", "Anne-Marie Côté", "Anne Cote", "Mary Jane Van Der Berg", "Mary J. V. Berg", "Nguyễn Văn An", "Nguyen Van An",
      "Ava Reyes Jr.", "Ava_Reyes", "Ava (Avie) Reyes", "Ava\tReyes", "Ava Reyes", "Ava·Reyes", "Øyvind Åse", "ØYVIND ÅSE", "Łukasz Żak", "ŁUKASZ ŻAK",
      "Straße Groß", "STRASSE GROSS", "İpek Işık", "IPEK ISIK", "ipek ışık", "Ａｖａ　Ｒｅｙｅｓ", "Ava Reyes™", "Ava ½ Reyes", "",
    ];
    for (const a of kept) for (const b of kept) list.push({ script: "latin", a, b });
    const differ = list.filter((p) => sameChildName(p.a, p.b) !== sameBefore(p.a, p.b));
    const yes = list.filter((p) => p.a !== p.b && sameBefore(p.a, p.b)).length;
    check(
      `${list.length} pairs of Latin names: every one answers as it did before #133`,
      list.length >= 10000 && differ.length === 0 && yes > 500,
      { differ: differ.length, yes, first: differ.slice(0, 5).map((p) => ({ a: show(p.a), b: show(p.b), before: sameBefore(p.a, p.b) })) }
    );
    const got = await inDatabase(list.map((p) => [p.a, p.b] as const));
    const apart = list.filter((p, i) => got[i] !== sameChildName(p.a, p.b));
    check("…and the database gives each the same answer", apart.length === 0, apart.slice(0, 5).map((p) => [show(p.a), show(p.b)]));
  }

  console.log("\nWiring");
  {
    check("npm test runs this file", npmTestRuns("src/scripts/test-child-name-one-rule.ts"));
  }

  await db.close();
  if (failed > 0) {
    console.error(`\n${failed} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll one-name-rule checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
