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
//   6. 0019's verify block: the names it puts to the live database, each
//      with the site's answer, written from one list.
//   7. A name's exact key is in the same small letters on both sides
//      (normalizeParticipantName, public.name_small_letters()): the dotted
//      capital I, the sharp s, the Greek final sigma.
//   8. ...and in the same spaces (public.name_plain_spaces()): each of the
//      25 characters JavaScript calls a space is one on both sides, and no
//      other character is.
//   9. The sign-up page's forms carry the small letters alone, not the
//      whole table.
//
//   npx tsx src/scripts/test-child-name-one-rule.ts

import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sameChildName } from "../lib/childName";
import { nameInSmallLetters } from "../lib/nameSmallLetters";
import { NAME_CHARS, NAME_LOWER, NAME_SMALL, NAME_UNICODE, nameCharRanges, nameLowerLetters, nameSmallLetters } from "../lib/childNameTable";
import { normalizeParticipantName } from "../lib/participantInput";
import {
  NAME_SPACES,
  nameCharsFromUnicode,
  nameLowerFromUnicode,
  nameSmallFromUnicode,
  nameSpaceCodes,
  sqlLowerLine,
  sqlSpacesLine,
  sqlTableLines,
  sqlText,
  sqlVerifyLines,
  VERIFY_KEYS,
  VERIFY_NAMES,
  VERIFY_SPACES,
} from "./child-name-rule";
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
/** 0019's small letters for a name's exact key: it reads no table either. */
const KEY_START = "create or replace function public.name_small_letters(";
const keySql = migration.slice(migration.indexOf(KEY_START), migration.indexOf("$$;", migration.indexOf(KEY_START)) + 3);
/** 0019's spaces for a name's exact key: it reads no table either. */
const SPACES_START = "create or replace function public.name_plain_spaces(";
const spacesSql = migration.slice(migration.indexOf(SPACES_START), migration.indexOf("$$;", migration.indexOf(SPACES_START)) + 3);
/** 0019's claim function, and its verify block. */
const CLAIM_START = "create or replace function public.claim_seat_holds(";
const claimSql = migration.slice(migration.indexOf(CLAIM_START), migration.indexOf("$$;", migration.indexOf(CLAIM_START)) + 3);
const verifySql = migration.slice(migration.indexOf("-- verify:"));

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
    const header = migration.slice(0, migration.indexOf(START)).replace(/\n-- /g, " ");
    check(
      "0019 says what it does ask its engine: normalize(), and to run its regular expressions",
      ruleSql.includes("normalize(v_text, NFKD)") && header.includes("Two things each side does still ask its own engine. normalize()") && header.includes("regular expressions below") && !/neither side asks/i.test(header)
    );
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
      check("…and so are the small letters of an exact key", nameLowerFromUnicode() === NAME_LOWER);
    } else {
      // The three checks above run where Node's Unicode is the table's own
      // version (NAME_UNICODE). On any other Node, older or newer, they are
      // skipped, and the line below is printed to say so: that Node knows
      // other characters. Everywhere, the checks around this one hold the
      // site and 0019 to the table as written.
      console.log(`  - skipped: 3 checks of the table against Unicode. This Node has Unicode ${process.versions.unicode}; the table is ${NAME_UNICODE}'s, and they run only where Node's Unicode is ${NAME_UNICODE}`);
      check("the table still holds the plain letters and digits", ["a", "z", "A", "Z", "0", "9", "é", "я", "ω", "민", "田"].every(inTable) && ![" ", "-", "'", ".", "・"].some(inTable));
    }
    await db.exec(ruleSql);
    await db.exec(ruleSql);
    await db.exec(keySql);
    await db.exec(keySql);
    await db.exec(spacesSql);
    await db.exec(spacesSql);
    const [{ n }] = (await db.query<{ n: number }>("select count(*)::int as n from pg_proc where proname = 'same_child_name'")).rows;
    check("the rule runs, and runs again: one function", Number(n) === 1, n);
  }

  /** The database's small letters for each name, in order. */
  async function smallInDatabase(list: readonly (string | null)[]): Promise<(string | null)[]> {
    const out: (string | null)[] = [];
    for (let i = 0; i < list.length; i += 2000) {
      const { rows } = await db.query<{ small: string | null }>(
        `select '|' || public.name_small_letters(p.name->>0) as small
           from jsonb_array_elements($1::jsonb) with ordinality as p(name, at) order by p.at`,
        [JSON.stringify(list.slice(i, i + 2000).map((name) => [name]))]
      );
      // Behind a bar: the driver drops a U+FEFF that starts an answer.
      out.push(...rows.map((r) => (r.small === null ? null : r.small.slice(1))));
    }
    return out;
  }

  /** The database's whole exact key for each name, in order: its spaces made plain, then its small letters, as the claim builds it. */
  async function keyInDatabase(list: readonly (string | null)[]): Promise<(string | null)[]> {
    const out: (string | null)[] = [];
    for (let i = 0; i < list.length; i += 2000) {
      const { rows } = await db.query<{ key: string | null }>(
        `select '|' || public.name_small_letters(public.name_plain_spaces(p.name->>0)) as key
           from jsonb_array_elements($1::jsonb) with ordinality as p(name, at) order by p.at`,
        [JSON.stringify(list.slice(i, i + 2000).map((name) => [name]))]
      );
      // Behind a bar: the driver drops a U+FEFF that starts an answer.
      out.push(...rows.map((r) => (r.key === null ? null : r.key.slice(1))));
    }
    return out;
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
    // A Han character is a whole part of a name too.
    both("a Han character is never an initial: a one-character name is not a longer one cut short", "王 明", "王 明华", false);
    both("…with a word between", "王 小 明", "王 小 明华", false);
    both("…a Han character above U+FFFF neither", "王 \u{20bb7}", "王 \u{20bb7}\u{20000}", false);
    both("…nor one in the first extension", "王 \u3400", "王 \u3400\u3401", false);
    both("…the same name is still the same child", "王 明华", "王　明华", true);
    both("…with a middle name added too", "王 明", "王 小 明", true);
    both("…and kana still cuts short to its first letter, as Latin does", "たなか は", "たなか はな", true);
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

  console.log("\n6. 0019's verify block: known names, put to the live database");
  {
    const lines = sqlVerifyLines();
    check(
      "same_child_rule is the list, pair for pair, each with the site's answer",
      VERIFY_NAMES.length >= 28 && verifySql.includes(`  case when s.oid is null then false else\n${lines.rule.join("\n")}\n  end `),
      lines.rule.filter((line) => !verifySql.includes(line))
    );
    check(
      "exact_name_key is the list, name for name, each with the site's key",
      VERIFY_KEYS.length >= 4 && verifySql.includes(`  case when k.oid is null then false else\n${lines.keys.join("\n")}\n  end `),
      lines.keys.filter((line) => !verifySql.includes(line))
    );
    check(
      "exact_name_spaces is the list, name for name, each with the site's key",
      VERIFY_SPACES.length >= 4 && verifySql.includes(`  case when w.oid is null or k.oid is null then false else\n${lines.spaces.join("\n")}\n  end `),
      lines.spaces.filter((line) => !verifySql.includes(line))
    );
    const got = await inDatabase(VERIFY_NAMES.map(([a, b]) => [a, b] as const));
    VERIFY_NAMES.forEach(([a, b, same], i) =>
      check(
        `${show(a)} and ${show(b)}: ${same ? "one child" : "two children"}, on the site and in the database`,
        sameChildName(a, b) === same && got[i] === same,
        { site: sameChildName(a, b), database: got[i] }
      )
    );
    check(
      "the list holds both answers, and names only the live database can show: jamo, a far mark, letters above U+FFFF",
      VERIFY_NAMES.filter(([, , same]) => same).length >= 8 &&
        VERIFY_NAMES.filter(([, , same]) => !same).length >= 6 &&
        VERIFY_NAMES.some(([a, b]) => /[\u1100-\u11ff]/.test(a + b)) &&
        VERIFY_NAMES.some(([a, b]) => (a + b).includes("\u20d7")) &&
        VERIFY_NAMES.filter(([a, b]) => /[\u{10000}-\u{10ffff}]/u.test(a + b)).length >= 3
    );
    const has = (a: string, b: string, same: boolean) => VERIFY_NAMES.some(([x, y, z]) => x === a && y === b && z === same);
    check(
      "…and the pairs added with the spaces: a no-break space and an ideographic space (one child), one accent (one child), each mark U+302A to U+302F (two children), the Hebrew geresh (one child), the iteration mark (two children)",
      has("Ava\u00a0Reyes", "Ava Reyes", true) &&
        VERIFY_NAMES.some(([a, b, same]) => same && !a.includes("\u3000") && b.includes("\u3000") && a === b.replace("\u3000", " ")) &&
        has("Jos\u00e9", "Jose", true) &&
        [0x302a, 0x302b, 0x302c, 0x302d, 0x302e, 0x302f].every((c) => has("Ava Lee", `Ava Lee${String.fromCodePoint(c)}`, false)) &&
        VERIFY_NAMES.some(([a, b, same]) => same && a.includes("\u05f3") && b === a.replace("\u05f3", " ")) &&
        VERIFY_NAMES.some(([a, b, same]) => !same && a.includes("\u3005") && b === a.replace("\u3005", " "))
    );
    const small = await smallInDatabase(VERIFY_KEYS.map(([name]) => name));
    VERIFY_KEYS.forEach(([name, key], i) =>
      check(`${show(name)} has the key ${show(key)}, on the site and in the database`, normalizeParticipantName(name) === key && small[i] === key, {
        site: show(normalizeParticipantName(name)),
        database: small[i] === null ? null : show(small[i]!),
      })
    );
    const spaced = await keyInDatabase(VERIFY_SPACES.map(([name]) => name));
    VERIFY_SPACES.forEach(([name, key], i) =>
      check(`${show(name)} has the key ${show(key)}, on the site and in the database`, normalizeParticipantName(name) === key && spaced[i] === key, {
        site: show(normalizeParticipantName(name)),
        database: spaced[i] === null ? null : show(spaced[i]!),
      })
    );
    check(
      "the spaces list holds a no-break space inside a name, an ideographic space, every space on the list, and characters off it",
      VERIFY_SPACES.some(([name]) => /^\S+\u00a0\S+$/.test(name)) &&
        VERIFY_SPACES.some(([name]) => name.includes("\u3000")) &&
        VERIFY_SPACES.some(([name]) => nameSpaceCodes().every((c) => name.includes(String.fromCodePoint(c)))) &&
        VERIFY_SPACES.some(([name, key]) => ["\u0085", "\u180e", "\u200b", "\u2060"].every((c) => name.includes(c) && key.includes(c)))
    );
    const [{ rule, keys, spaces }] = (
      await db.query<{ rule: boolean; keys: boolean; spaces: boolean }>(
        `select (${lines.rule.join("\n")}) as rule, (${lines.keys.join("\n")}) as keys, (${lines.spaces.join("\n")}) as spaces`
      )
    ).rows;
    check("the three as the file writes them: all true here", rule === true && keys === true && spaces === true, { rule, keys, spaces });
    check("the verify block asks no engine its Unicode version: unicode_version() is absent before PostgreSQL 17", !/unicode_version/i.test(migration));
  }

  console.log("\n7. A name's exact key: the same small letters on both sides");
  {
    check("the key's small letters are in 0019, once, as the table has them", keySql.split("\n").filter((l) => l === sqlLowerLine()).length === 1 && !/\blower\s*\(/i.test(keySql));
    const lower = nameLowerLetters();
    check(
      "each capital has one small letter that is no capital, and the dotted capital I is spelled out on both sides",
      lower.size > 1400 && [...lower].every(([from, to]) => Array.from(from).length === 1 && Array.from(to).length === 1 && !lower.has(to)) && !lower.has("\u0130") && nameInSmallLetters("\u0130") === "i\u0307" && keySql.includes("replace(p_name, E'\\u0130', E'i\\u0307')"),
      lower.size
    );
    check(
      "the claim builds a name's key with them, three times, and never with the database's own lower()",
      claimSql.split("public.name_small_letters(public.name_plain_spaces(coalesce(").length === 4 &&
        !/\blower\s*\(\s*(regexp_replace|public\.name_plain_spaces)/i.test(claimSql) &&
        (claimSql.match(/\blower\s*\(/gi) ?? []).length === (claimSql.match(/\blower\s*\(\s*trim\s*\(\s*(i\.email|en\.contact_email)\s*\)/gi) ?? []).length,
      null
    );
    // The same name typed two ways is one key; the site said so before, and
    // the database's own lower() did not always.
    const oneKey: [string, string, string][] = [
      ["the Turkish dotted capital I", "İPEK IŞIK", "İpek Işik"],
      ["…as an i and a dot above", "İpek", "i\u0307pek"],
      ["the German capital sharp s", "STRAẞE", "straße"],
      ["the Greek final sigma, in capitals and in small letters", "ΝΙΚΟΣ ΠΑΠΠΑΣ", "Νικος Παππας"],
      ["…and typed as the sigma inside a word", "Νικος", "νικοσ"],
      ["a capital with its accent on", "ÉMILE ROUX", "Émile Roux"],
      ["a Cyrillic name", "ИВАН ПЕТРОВ", "иван петров"],
      ["a name in capitals above U+FFFF", "\u{1e900}\u{1e901}", "\u{1e922}\u{1e923}"],
    ];
    const twoKeys: [string, string, string][] = [
      ["the dotless i is not an i", "ipek ışık", "ipek isik"],
      ["…and the dotted capital I is not a plain I", "İpek", "Ipek"],
      ["a sharp s is not two s", "Straße", "STRASSE"],
      ["an accent is part of an exact name", "José", "Jose"],
    ];
    const dbKeys = await smallInDatabase([...oneKey, ...twoKeys].flatMap(([, a, b]) => [a, b]));
    [...oneKey, ...twoKeys].forEach(([why, a, b], i) => {
      const same = i < oneKey.length;
      const site = [normalizeParticipantName(a), normalizeParticipantName(b)];
      const database = [dbKeys[2 * i], dbKeys[2 * i + 1]];
      check(
        `${why}: ${same ? "one key" : "two keys"}, and the same on the site and in the database`,
        (site[0] === site[1]) === same && site[0] === database[0] && site[1] === database[1],
        { a: show(a), b: show(b), site: site.map(show), database: database.map((k) => (k === null ? null : show(k))) }
      );
    });
    // Generated names in every script, any character mixed in.
    const names: string[] = [];
    for (const script of Object.keys(SCRIPTS)) for (const p of [...pairs(script, 400), ...pairs(script, 100, true)]) names.push(p.a, p.b);
    names.push(...[0x130, 0x131, 0xdf, 0x1e9e, 0x3a3, 0x3c2, 0x3c3, 0x1c4, 0x1c5, 0x1c6, 0x212a, 0x2126, 0x212b, 0x10400, 0x1e900].map((c) => `a${String.fromCodePoint(c)} ${String.fromCodePoint(c)}b${String.fromCodePoint(c)}`));
    const got = await smallInDatabase(names);
    const differ = names.map((n, i) => ({ n, site: nameInSmallLetters(n), database: got[i] })).filter((x) => x.site !== x.database);
    check(
      `${names.length} generated names: the site and the database write each in the same small letters`,
      names.length >= 10000 && got.length === names.length && differ.length === 0 && names.filter((n) => nameInSmallLetters(n) !== n).length > 3000,
      { differ: differ.length, first: differ.slice(0, 5).map((x) => ({ name: show(x.n), site: show(x.site), database: x.database === null ? null : show(x.database) })) }
    );
    // As on main: the key is toLowerCase(), but for a sigma at a word's end.
    const latin = names.filter((n) => /^[\u0000-\u024f\u0300-\u036f\u1e00-\u1eff\u2000-\u206f]*$/.test(n));
    check(
      `a Latin name's key is what toLowerCase() made it before (${latin.length} of them)`,
      latin.length > 300 && latin.every((n) => nameInSmallLetters(n) === n.toLowerCase()) && ["İpek Işık", "STRAẞE", "Ǆ ǅ", "ÅSE Ø", "K Å Ω"].every((n) => nameInSmallLetters(n) === n.toLowerCase()),
      latin.filter((n) => nameInSmallLetters(n) !== n.toLowerCase()).slice(0, 5).map(show)
    );
    if (process.versions.unicode === NAME_UNICODE) {
      const off: string[] = [];
      for (let c = 0; c < 0x110000; c++) {
        if (c >= 0xd800 && c <= 0xdfff) continue;
        const s = String.fromCodePoint(c);
        if (nameInSmallLetters(s) !== (c === 0x3c2 ? "σ" : s.toLowerCase())) off.push(c.toString(16));
      }
      check("…and every character's, the final sigma aside", off.length === 0, off.slice(0, 10));
    } else {
      // The same rule as in section 1: this check runs where Node's Unicode
      // is the table's own version, and is skipped, with this line, elsewhere.
      console.log(`  - skipped: 1 check of every character's small letter against toLowerCase(). This Node has Unicode ${process.versions.unicode}; it runs only where Node's Unicode is ${NAME_UNICODE}`);
    }
    const [none] = await smallInDatabase([null]);
    check("no name has no key: null in the database, as lower() gave, and empty on the site", none === null && normalizeParticipantName(null) === "" && normalizeParticipantName("  ") === "");
    check("spaces are as before: trimmed, and runs of them one", normalizeParticipantName("  Maya \t Chen ") === "maya chen");
    check("the names are written for 0019 in plain ASCII", sqlText("Ava") === "'Ava'" && sqlText("É'\\\u{1e900}") === "E'\\u00c9\\u0027\\u005c\\U0001e900'");
  }

  console.log("\n8. A name's exact key: the same spaces on both sides");
  {
    const listed = new Set(nameSpaceCodes());
    const ch = (c: number) => String.fromCodePoint(c);
    const u = (c: number) => `U+${c.toString(16).toUpperCase().padStart(4, "0")}`;
    check(
      "the list is the 25 the site's key is built with: U+0009 to U+000D, U+0020, U+00A0, U+1680, U+2000 to U+200A, U+2028, U+2029, U+202F, U+205F, U+3000, U+FEFF",
      listed.size === 25 &&
        JSON.stringify(NAME_SPACES) === JSON.stringify([[0x9, 0xd], [0x20, 0x20], [0xa0, 0xa0], [0x1680, 0x1680], [0x2000, 0x200a], [0x2028, 0x2028], [0x2029, 0x2029], [0x202f, 0x202f], [0x205f, 0x205f], [0x3000, 0x3000], [0xfeff, 0xfeff]]),
      [...listed].map(u)
    );
    // Every character there is, on this Node: \s and trim() read the list
    // and nothing else. A Node with another list fails here, by name.
    const offList: string[] = [];
    for (let c = 0; c < 0x110000; c++) {
      if (c >= 0xd800 && c <= 0xdfff) continue;
      const s = ch(c);
      if (/\s/.test(s) !== listed.has(c) || (`${s}a${s}`.trim() === "a") !== listed.has(c)) offList.push(u(c));
    }
    check("JavaScript's \\s and trim() are that list, character for character, and no other", offList.length === 0, offList.slice(0, 20));
    check(
      "0019 carries the list, once, as written here, and asks its engine nothing: no \\s, no character class by name, no trim() of its own",
      spacesSql.split("\n").filter((l) => l === sqlSpacesLine()).length === 1 &&
        !/\\[sSwWdD]|\[\[:[a-z]+:\]\]|\[:[a-z]+:\]/.test(spacesSql) &&
        (spacesSql.match(/\b(l|r|b)?trim\s*\(/gi) ?? []).length === 1 &&
        spacesSql.includes("select btrim(regexp_replace(p_name, '[\\U00000009-\\U0000000d\\u0020\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]+', ' ', 'g'), E'")
    );
    // GitHub's command line prints "\u000c" and "\u0085" in a pull request's
    // text as "^L" and "^E", and 0019 is read and compared there. The file
    // spells every control character with eight digits, which is left alone.
    check(
      "0019 spells no control character with four digits, so its text reads the same wherever it is printed",
      !/\\u00(0[0-9a-f]|1[0-9a-f]|7f|[89][0-9a-f])/.test(migration.replace(/^--.*$/gm, "")) && sqlText("\f\u0085\t") === "E'\\U0000000c\\U00000085\\U00000009'" && migration.includes("\\U0000000c") && migration.includes("\\U00000085")
    );
    check(
      "the claim reads a name's spaces by it, four times, and never by the database's own: no \\s, no regexp_replace, and trim() on emails alone",
      claimSql.split("public.name_plain_spaces(coalesce(").length === 5 &&
        !/\\s/.test(claimSql) &&
        !/regexp_replace/i.test(claimSql) &&
        (claimSql.match(/\btrim\s*\(/gi) ?? []).length === (claimSql.match(/\btrim\s*\(\s*(i\.email|en\.contact_email)\s*\)/gi) ?? []).length,
      null
    );
    // Each one, on both sides: inside a name, a run of it, at the start and
    // at the end, and beside a plain space.
    const shapes = (s: string): [string, string][] => [
      [`Ava${s}Reyes`, "ava reyes"],
      [`Ava${s}${s}${s}Reyes`, "ava reyes"],
      [`${s}Ava Reyes`, "ava reyes"],
      [`Ava Reyes${s}`, "ava reyes"],
      [`${s}${s}Ava ${s} Reyes${s}${s}`, "ava reyes"],
      [`${s}`, ""],
    ];
    const eachListed = [...listed].flatMap((c) => shapes(ch(c)).map(([name, key]) => ({ c, name, key })));
    const eachKeys = await keyInDatabase(eachListed.map((x) => x.name));
    for (const c of listed) {
      const mine = eachListed.map((x, i) => ({ ...x, database: eachKeys[i], site: normalizeParticipantName(x.name) })).filter((x) => x.c === c);
      const wrong = mine.filter((x) => x.site !== x.key || x.database !== x.key);
      check(
        `${u(c)} is a space on the site and in the database: one space inside a name, nothing at its ends`,
        mine.length === 6 && wrong.length === 0,
        wrong.map((x) => ({ name: show(x.name), site: show(x.site), database: x.database === null ? null : show(x.database) }))
      );
    }
    // Every other character: no space on either side. All of the first
    // 65,536, and above them every separator, control and format character.
    const others: number[] = [];
    for (let c = 1; c < 0x110000; c++) {
      if ((c >= 0xd800 && c <= 0xdfff) || listed.has(c)) continue;
      if (c <= 0xffff || /[\p{Z}\p{Cc}\p{Cf}]/u.test(ch(c))) others.push(c);
    }
    const otherNames = others.map((c) => `${ch(c)}Ava${ch(c)}Reyes${ch(c)}`);
    const otherKeys = await keyInDatabase(otherNames);
    const otherWrong = others.filter((c, i) => {
      const site = normalizeParticipantName(otherNames[i]);
      return site !== otherKeys[i] || Array.from(site).length !== Array.from(nameInSmallLetters(otherNames[i])).length;
    });
    check(
      `no other character is a space on either side: ${others.length} of them, each kept at the start, inside and at the end of a name`,
      others.length > 63000 && [0x85, 0x1c, 0x1f, 0x180e, 0x200b, 0x200c, 0x200d, 0x2060, 0xad, 0xe0020].every((c) => others.includes(c)) && otherWrong.length === 0,
      otherWrong.slice(0, 20).map(u)
    );
    // Generated names in every script, odd separators and any character mixed in.
    const names: string[] = [];
    for (const script of Object.keys(SCRIPTS)) for (const p of [...pairs(script, 400), ...pairs(script, 100, true)]) names.push(p.a, p.b);
    for (const c of listed) for (const p of pairs("latin", 8)) names.push(p.a.split(" ").join(ch(c)), ` ${p.b}`.split(" ").join(ch(c)));
    const got = await keyInDatabase(names);
    const differ = names.map((n, i) => ({ n, site: normalizeParticipantName(n), database: got[i] })).filter((x) => x.site !== x.database);
    check(
      `${names.length} generated names: the site and the database give each the same exact key`,
      names.length >= 10000 && got.length === names.length && differ.length === 0 && names.filter((n) => /[^\S ]/.test(n)).length > 500,
      { differ: differ.length, first: differ.slice(0, 5).map((x) => ({ name: show(x.n), site: show(x.site), database: x.database === null ? null : show(x.database) })) }
    );
    const [none, empty, blank] = await keyInDatabase([null, "", " \u00a0\u3000\ufeff\t"]);
    check("no name has no key: null in the database, as before, and a name of spaces alone is empty on both sides", none === null && empty === "" && blank === "" && normalizeParticipantName(" \u00a0\u3000\ufeff\t") === "");
    check(
      "a Latin name with plain spaces has the key it had: trimmed, runs of spaces one, tabs and line ends too",
      normalizeParticipantName("  Maya \t Chen \r\n") === "maya chen" && (await keyInDatabase(["  Maya \t Chen \r\n"]))[0] === "maya chen"
    );
  }

  console.log("\n9. The sign-up page's forms carry the small letters alone");
  {
    const source = (file: string) => readFileSync(join(process.cwd(), "src/lib", file), "utf8").replace(/\r\n/g, "\n");
    const importsOf = (text: string) => [...text.matchAll(/^import\s+(?:type\s+)?([^;]+?)\s+from\s+["']([^"']+)["'];?$/gm)].map((m) => `${m[1].replace(/\s+/g, " ")} from ${m[2]}`);
    const smallModule = source("nameSmallLetters.ts");
    check(
      "src/lib/nameSmallLetters.ts imports NAME_LOWER, from the file that holds it alone, and nothing else at all",
      JSON.stringify(importsOf(smallModule)) === JSON.stringify(["{ NAME_LOWER } from ./childNameLower"]) && !/\brequire\s*\(|\bimport\s*\(/.test(smallModule),
      importsOf(smallModule)
    );
    const lowerFile = source("childNameLower.ts");
    check(
      "src/lib/childNameLower.ts holds that one list and reads no other file: the table's other lists do not come with it",
      importsOf(lowerFile).length === 0 &&
        !/\brequire\s*\(|\bimport\b|\bexport\s+\*|from\s+["']/.test(lowerFile.replace(/^\s*(\/\/|\*|\/\*).*$/gm, "")) &&
        JSON.stringify(lowerFile.match(/^export\s+\w+\s+\w+/gm)) === JSON.stringify(["export const NAME_LOWER"]) &&
        !lowerFile.includes(NAME_CHARS.slice(0, 40)) &&
        !lowerFile.includes(NAME_SMALL.slice(0, 40)) &&
        lowerFile.length < NAME_LOWER.length + 2000,
      { imports: importsOf(lowerFile), length: lowerFile.length, list: NAME_LOWER.length }
    );
    const tableFile = source("childNameTable.ts");
    check(
      "…and the table passes the same list on, with no copy of its own",
      importsOf(tableFile).join() === "{ NAME_LOWER } from ./childNameLower" && tableFile.includes("export { NAME_LOWER };") && !tableFile.includes("export const NAME_LOWER") && !tableFile.includes(NAME_LOWER.slice(0, 40)),
      importsOf(tableFile)
    );
    const input = source("participantInput.ts");
    check(
      "src/lib/participantInput.ts, which the sign-up page's forms read, takes the small letters from it and never reads src/lib/childName.ts or the table",
      importsOf(input).includes("{ nameInSmallLetters } from @/lib/nameSmallLetters") && !importsOf(input).some((line) => /childName(Table)?$/.test(line)),
      importsOf(input)
    );
    check("src/lib/childName.ts no longer has a second copy of it", !/nameInSmallLetters\s*\(|nameLowerLetters/.test(source("childName.ts")));
    // The module reads NAME_LOWER itself: held to the table's own reading.
    const lower = nameLowerLetters();
    const off: string[] = [];
    for (let c = 0; c < 0x110000; c++) {
      if (c >= 0xd800 && c <= 0xdfff) continue;
      const s = String.fromCodePoint(c);
      if (nameInSmallLetters(s) !== (c === 0x130 ? "i\u0307" : lower.get(s) ?? s)) off.push(c.toString(16));
    }
    check("…and writes every character in the small letter the table gives it", off.length === 0 && lower.size > 1400, off.slice(0, 10));
  }

  console.log("\nWiring");
  {
    check("npm test runs this file", npmTestRuns("src/scripts/test-child-name-one-rule.ts"));
    // The checks against Unicode run where Node's Unicode is the table's,
    // and each place that skips them prints a line saying so. The file
    // states that rule alone: which Node a build server runs is not written
    // here, where it goes out of date.
    const self = readFileSync(join(process.cwd(), "src/scripts/test-child-name-one-rule.ts"), "utf8").replace(/\r\n/g, "\n");
    // Each needle is put together here, so this check does not count itself.
    const gates = self.split(["if (process.versions.unicode", "=== NAME_UNICODE) {"].join(" ")).length - 1;
    const skips = self.split(["console.log(`  -", "skipped: "].join(" ")).length - 1;
    const namesAServer = new RegExp(["CI", "runs"].join(" ") + "|" + ["Node", "\\d"].join(" ") + "|" + ["has", "Unicode", "\\d"].join(" "));
    check("each check that needs the table's own Unicode prints a line when it is skipped, and no build server's Node is named", gates === 2 && skips === gates && !namesAServer.test(self), { gates, skips });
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
