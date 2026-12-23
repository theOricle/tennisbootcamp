// Whether two names are the same child, typed two ways (backlog #129).
//
// Pure: no imports, so the seat rules (src/lib/seatHolds.ts), the paid-seat
// rules (src/lib/paidSeats.ts) and the sign-up gate (src/lib/enrollGate.ts)
// all read the one rule. Migration 0019's public.same_child_name() is the
// same rule in SQL, and src/scripts/test-seat-claim-by-child-sql.ts holds
// the two to the same answers on the same names.

/** A name as its words: accents, case and punctuation aside. */
function nameWords(name: string | null | undefined): string[] {
  return (name ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    // Marks stay: in many scripts a vowel is a combining mark, and two names
    // that differ by one are two children. (Latin accents went above.)
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

/** Two words one letter apart: one changed, added or dropped. */
function oneLetterApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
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
 */
export function sameChildName(onFile: string | null | undefined, typed: string | null | undefined): boolean {
  const a = nameWords(onFile);
  const b = nameWords(typed);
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
        (word.length >= 4 && other.length >= 4 && oneLetterApart(word, other))
    );
    if (at < 0) return false;
    left.splice(at, 1);
    return true;
  });
}
