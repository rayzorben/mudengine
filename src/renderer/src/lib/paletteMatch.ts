/**
 * Which palette rows a typed line finds, the best match first. Every typed
 * word has to be in the label or the keywords, in any order, so `report bug`
 * finds *Save a bug report*. How well one word fits is the room search's
 * (`shared/nameMatch.ts`).
 */
import { INSIDE, nameWords, readNameQuery, weakestWord, type NameQuery } from '@shared/nameMatch';

/** What is searched of a row: what it is called, and what else it is found by. */
export interface Matchable {
  label: string;
  keywords?: string[];
}

/** Words typed around the ones that name a command. Dropped unless they are all there is. */
const FILLER = new Set(['a', 'an', 'the', 'my', 'i', 'is', 'to', 'of', 'do', 'please']);

/** Above every fit: the label typed in full. */
const LABEL_IN_FULL = 2;

export interface Matched<Row> {
  matched: Row[];
  /** No row holds what was typed, so these are read as a typo or an abbreviation. */
  guessed: boolean;
}

function withoutFiller(query: NameQuery): NameQuery {
  const words = query.words.filter((word) => !FILLER.has(word));
  return words.length === 0 ? query : { words };
}

/**
 * Rows that match alike keep the order they came in, which is the list's own
 * claim about importance. A guess is offered only where nothing holds the
 * typed words: `bug` is also `building` with letters left out.
 */
export function matchCommands<Row extends Matchable>(
  rows: readonly Row[],
  typed: string
): Matched<Row> {
  const needle = typed.trim().toLowerCase();
  if (needle.length === 0) return { matched: [...rows], guessed: false };

  const read = readNameQuery(needle);
  // No letter or digit in it: `?` is a keyword of Help.
  if (read === null) {
    const holds = (text: string): boolean => text.toLowerCase().includes(needle);
    return {
      matched: rows.filter((row) => holds(row.label) || (row.keywords ?? []).some(holds)),
      guessed: false
    };
  }

  const query = withoutFiller(read);
  const inFull = read.words.join(' ');
  const scored = rows
    .map((row) => {
      const label = nameWords(row.label);
      const fit =
        label.join(' ') === inFull
          ? LABEL_IN_FULL
          : weakestWord(query, [...label, ...(row.keywords ?? []).flatMap(nameWords)]);
      return { row, fit };
    })
    .filter(({ fit }) => fit > 0)
    .sort((a, b) => b.fit - a.fit);
  const held = scored.filter(({ fit }) => fit >= INSIDE);
  const guessed = held.length === 0 && scored.length > 0;
  return { matched: (guessed ? scored : held).map(({ row }) => row), guessed };
}

/** A label cut where the typed words stand in it, so the letters that matched can be marked. */
export function markTyped(label: string, typed: string): { text: string; typed: boolean }[] {
  const read = readNameQuery(typed);
  const words = read === null ? [] : withoutFiller(read).words;
  const lower = label.toLowerCase();
  const parts: { text: string; typed: boolean }[] = [];
  let from = 0;
  while (from < label.length) {
    // The first typed word from here on, and of two starting together the longer.
    let at = label.length;
    let length = 0;
    for (const word of words) {
      const found = lower.indexOf(word, from);
      if (found < 0 || found > at || (found === at && word.length <= length)) continue;
      at = found;
      length = word.length;
    }
    if (at > from) parts.push({ text: label.slice(from, at), typed: false });
    if (length > 0) parts.push({ text: label.slice(at, at + length), typed: true });
    from = at + length;
  }
  return parts;
}
