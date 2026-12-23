// Whether two names are the same child, typed two ways (backlog #129).
//
// The seat rules (src/lib/seatHolds.ts), the paid-seat rules
// (src/lib/paidSeats.ts) and the sign-up gate (src/lib/enrollGate.ts) all
// read the one rule. Migration 0019's public.same_child_name() is the same
// rule in SQL.
//
// One definition for both (backlog #133). What is part of a name, and which
// small letter a capital is, come from src/lib/childNameTable.ts, which 0019
// carries too: neither side asks its own engine what a letter is or which
// small letter a capital has. Each side does still ask its engine to take a
// name apart and put Hangul back together (normalize(): NFKD, NFC), so a
// character newer than an engine's Unicode is left whole there. A letter
// is one character (a code point), on both sides. Hangul is put back
// together, so a Korean name is compared syllable by syllable: two names one
// jamo apart ("지민", "지빈") are two children.
// src/scripts/test-child-name-one-rule.ts runs the two on the same names.

import { nameCharRanges, nameLowerLetters, nameSmallLetters } from "./childNameTable";

const SMALL = nameSmallLetters();
const LOWER = nameLowerLetters();

/**
 * A name in small letters, for its exact key (normalizeParticipantName).
 * Letter by letter from the one table, so the site and the database
 * (public.name_small_letters(), migration 0019) give a name the same key:
 * toLowerCase() and a database's lower() part ways on the dotted capital I,
 * on the Greek final sigma and on letters one of them is too old to know.
 * It is toLowerCase() for every name but one with a sigma at the end of a
 * word, which reads as the sigma inside a word. Nothing is taken apart and
 * no accent comes off: "José" and "Jose" are two keys, as before.
 */
export function nameInSmallLetters(name: string): string {
  return Array.from(name, (letter) => (letter === "\u0130" ? "i\u0307" : LOWER.get(letter) ?? letter)).join("");
}
const NOT_NAME = new RegExp(
  `[^${nameCharRanges()
    .map(([first, last]) => `\\u{${first.toString(16)}}-\\u{${last.toString(16)}}`)
    .join("")}]+`,
  "gu"
);
/**
 * A Hangul syllable or a Han character: a whole part of a name, and never an
 * initial. Han is the ideograph blocks, U+3400-4DBF, U+4E00-9FFF,
 * U+F900-FAFF and U+20000-3FFFF. 0019 has the same ranges.
 */
function neverAnInitial(letter: string): boolean {
  const c = letter.codePointAt(0) ?? 0;
  return (
    (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0x3400 && c <= 0x4dbf) ||
    (c >= 0x4e00 && c <= 0x9fff) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0x20000 && c <= 0x3ffff)
  );
}

/** A name as its words, each word as its letters: accents, case and punctuation aside. */
function nameWords(name: string | null | undefined): string[][] {
  const plain = Array.from(
    (name ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, ""),
    (letter) => SMALL.get(letter) ?? letter
  ).join("");
  return (
    plain
      // Marks stay: in many scripts a vowel is a combining mark, and two names
      // that differ by one are two children. (Latin accents went above.)
      .replace(NOT_NAME, " ")
      // Hangul back into syllables: taken apart, a syllable is two or three
      // jamo, and a name one jamo apart would pass for a letter put right.
      .replace(/[\u1100-\u11ff]+/g, (jamo) => jamo.normalize("NFC"))
      .trim()
      .split(" ")
      .filter(Boolean)
      .map((word) => Array.from(word))
  );
}

const sameWord = (a: string[], b: string[]) => a.length === b.length && a.every((letter, i) => letter === b[i]);

/** Whether a word is the other's initial: one letter, the other's first. */
const initialOf = (a: string[], b: string[]) => a.length === 1 && b[0] === a[0] && !neverAnInitial(a[0]);

/** Two words one letter apart: one changed, added or dropped. */
function oneLetterApart(a: string[], b: string[]): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return sameWord(a.slice(i + 1), b.slice(i + 1));
  return a.length > b.length ? sameWord(a.slice(i + 1), b.slice(i)) : sameWord(a.slice(i), b.slice(i + 1));
}

/**
 * Whether a typed name is the name on file with its spelling edited (backlog
 * #129): the same child, typed another way. Signed out, the sign-up page
 * starts on the invited child's name and the family may change it: a middle
 * name or an initial added or dropped, an accent, a hyphen, a surname put
 * right by a letter.
 *
 * The first name must be the same word, and every other word of the shorter
 * name must be in the longer one: the same word, its initial, or (four
 * letters and up) one letter apart. A different first name is another
 * child, however alike the rest: a sibling is never taken for the invited
 * child. A first name alone is never enough when the name on file has more.
 * A Hangul syllable is a whole letter and never an initial: "준" is not
 * "준서" cut short. Nor is a Han character: "王 明" and "王 明华" are two
 * children.
 */
export function sameChildName(onFile: string | null | undefined, typed: string | null | undefined): boolean {
  const a = nameWords(onFile);
  const b = nameWords(typed);
  if (a.length === 0 || b.length === 0) return false;
  if (!sameWord(a[0], b[0])) return false;
  const [short, long] = a.length <= b.length ? [a.slice(1), b.slice(1)] : [b.slice(1), a.slice(1)];
  if (short.length === 0) return long.length === 0;
  const left = [...long];
  return short.every((word) => {
    const at = left.findIndex(
      (other) =>
        sameWord(other, word) ||
        initialOf(word, other) ||
        initialOf(other, word) ||
        (word.length >= 4 && other.length >= 4 && oneLetterApart(word, other))
    );
    if (at < 0) return false;
    left.splice(at, 1);
    return true;
  });
}
