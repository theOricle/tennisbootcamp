// A name in small letters, for its exact key (backlog #133).
//
// Its own module, apart from src/lib/childName.ts: the sign-up page's forms
// build a name's key in the browser (normalizeParticipantName,
// src/lib/participantInput.ts), and this way they carry one list,
// NAME_LOWER, and not the whole table of what a name is made of. The one
// import below is that list, from the file that holds it alone; keep it the
// only one. Read from src/lib/childNameTable.ts instead, the whole table
// goes to the browser with it: the build keeps every list of a file it reads.

import { NAME_LOWER } from "./childNameLower";

/**
 * NAME_LOWER as a map from each capital to its small letter. The list is
 * runs, "first-last:small" (every one) or "first-last/2:small" (every second
 * one), in hex. src/scripts/test-child-name-one-rule.ts holds this reading
 * to the table's own (nameLowerLetters), character by character.
 */
function lowerLetters(): Map<string, string> {
  const map = new Map<string, string>();
  for (const run of NAME_LOWER.split(" ")) {
    const [from, to] = run.split(":");
    const [span, step = "1"] = from.split("/");
    const [first, last = first] = span.split("-");
    const start = parseInt(first, 16);
    const shift = parseInt(to, 16) - start;
    for (let c = start; c <= parseInt(last, 16); c += Number(step)) {
      map.set(String.fromCodePoint(c), String.fromCodePoint(c + shift));
    }
  }
  return map;
}

const LOWER = lowerLetters();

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
