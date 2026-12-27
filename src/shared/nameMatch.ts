/**
 * How well a typed line matches a name, from 0 (no match) to 1 (the name
 * itself), so a search lists the best match first (the user, 2026-12-11).
 * Every typed word has to be found in some word of the name: as that word,
 * as its start, inside it, within a typo or two of its start, or as an
 * abbreviation (`bnk` for `bank`). The words may come in any order.
 *
 * The typed words' average is most of the score. The rest goes to a name
 * the first typed word starts, to words typed in the name's order and to
 * how much of the name was typed, so `bank` lists `Bank` above `Bank of
 * Godfrey` above `River Bank`. Those shares are small enough that one typed
 * word found whole scores above any start, and a start above anything looser.
 * Dependency-free.
 */

/** The score of a name typed in full, which nothing scores above. */
export const WHOLE_NAME = 1;

/** A typed word that is a word of the name. */
const WHOLE = 1;
/** A typed word that starts a word of the name. */
const START = 0.87;
/** A typed word found inside a word of the name. Under this it is a guess: a typo or an abbreviation. */
export const INSIDE = 0.7;
/** A typed word one edit from the start of a word of the name, and what a second edit costs. */
const TYPO = 0.6;
const SECOND_TYPO_COST = 0.15;
/** An abbreviation scores from `SHORTENED_LEAST`, rising by `SHORTENED_SPAN` as it nears the whole word. */
const SHORTENED_LEAST = 0.3;
const SHORTENED_SPAN = 0.2;

/** The shortest typed word read as mistyped, as mistyped twice, and as an abbreviation. */
const TYPO_FROM = 4;
const TWO_TYPOS_FROM = 8;
const SHORTENED_FROM = 3;

/** What a name starting with the first typed word, typed in order, and typed in full each add. */
const LEADING_SHARE = 0.04;
const ORDER_SHARE = 0.04;
const COVER_SHARE = 0.06;
const WORDS_SHARE = 1 - LEADING_SHARE - ORDER_SHARE - COVER_SHARE;

/** A typed line as its words, lower-cased. */
export interface NameQuery {
  readonly words: readonly string[];
}

/** The words of a name or a typed line: letters and digits, lower-cased, an apostrophe dropped. */
export function nameWords(text: string): string[] {
  const words: string[] = [];
  for (const word of text
    .toLowerCase()
    .replaceAll("'", '')
    .split(/[^a-z0-9]+/)) {
    if (word.length > 0) words.push(word);
  }
  return words;
}

/** Whether every typed word starts a word of `name`. */
export function startsWords(typed: readonly string[], name: string): boolean {
  const words = nameWords(name);
  return typed.every((each) => words.some((word) => word.startsWith(each)));
}

/** The typed line as a query, or null where it holds no word to match. */
export function readNameQuery(text: string): NameQuery | null {
  const words = nameWords(text);
  return words.length === 0 ? null : { words };
}

/** Rows of the edit table, kept between calls: a search scores tens of thousands of words. */
let before = new Uint8Array(32);
let above = new Uint8Array(32);
let row = new Uint8Array(32);

/**
 * The fewest edits (a letter added, dropped, changed, or two swapped) that
 * turn `typed` into some start of `word`, or `most + 1` where it takes more.
 * Against a start, so a word still being typed counts its typos alone.
 */
function editsToStart(typed: string, word: string, most: number): number {
  const width = Math.min(word.length, typed.length + most);
  if (width < typed.length - most) return most + 1;
  if (row.length <= width) {
    before = new Uint8Array(width + 1);
    above = new Uint8Array(width + 1);
    row = new Uint8Array(width + 1);
  }
  for (let j = 0; j <= width; j += 1) above[j] = j;
  for (let i = 1; i <= typed.length; i += 1) {
    row[0] = i;
    let least = i;
    const letter = typed.charCodeAt(i - 1);
    for (let j = 1; j <= width; j += 1) {
      const other = word.charCodeAt(j - 1);
      let edits = Math.min(
        above[j]! + 1,
        row[j - 1]! + 1,
        above[j - 1]! + (letter === other ? 0 : 1)
      );
      if (
        i > 1 &&
        j > 1 &&
        letter === word.charCodeAt(j - 2) &&
        typed.charCodeAt(i - 2) === other &&
        before[j - 2]! + 1 < edits
      ) {
        edits = before[j - 2]! + 1;
      }
      row[j] = edits;
      if (edits < least) least = edits;
    }
    // Every later row is at least this row's least: the word is already too far.
    if (least > most) return most + 1;
    const spare = before;
    before = above;
    above = row;
    row = spare;
  }
  let fewest = most + 1;
  for (let j = 0; j <= width; j += 1) if (above[j]! < fewest) fewest = above[j]!;
  return fewest;
}

/** Whether `typed` is `word` with letters left out, the first letter kept. */
function shortens(typed: string, word: string): boolean {
  if (typed.length >= word.length || typed.charCodeAt(0) !== word.charCodeAt(0)) return false;
  let at = 1;
  for (let j = 1; j < word.length && at < typed.length; j += 1) {
    if (word.charCodeAt(j) === typed.charCodeAt(at)) at += 1;
  }
  return at === typed.length;
}

/** How well one typed word matches one word of a name, 0 where it does not. */
function wordScore(typed: string, word: string): number {
  if (typed === word) return WHOLE;
  if (word.startsWith(typed)) return START;
  if (word.includes(typed)) return INSIDE;
  if (typed.length >= TYPO_FROM) {
    const most = typed.length >= TWO_TYPOS_FROM ? 2 : 1;
    const edits = editsToStart(typed, word, most);
    if (edits <= most) return TYPO - (edits - 1) * SECOND_TYPO_COST;
  }
  if (typed.length >= SHORTENED_FROM && shortens(typed, word)) {
    return SHORTENED_LEAST + (SHORTENED_SPAN * typed.length) / word.length;
  }
  return 0;
}

/** How well `query`'s worst-matching word fits these words, 0 where one is in none of them. */
export function weakestWord(query: NameQuery, words: readonly string[]): number {
  let weakest = WHOLE;
  for (const typed of query.words) {
    let best = 0;
    for (const word of words) best = Math.max(best, wordScore(typed, word));
    if (best < weakest) weakest = best;
  }
  return weakest;
}

/** How well `query` matches the name whose words are `words` (`nameWords`): 0 for no match, 1 for the name itself. */
export function nameScore(query: NameQuery, words: readonly string[]): number {
  let sum = 0;
  let last = -1;
  let ordered = true;
  let leading = false;
  let covered = 0;
  for (let t = 0; t < query.words.length; t += 1) {
    const typed = query.words[t]!;
    let best = 0;
    let at = -1;
    for (let w = 0; w < words.length && best < WHOLE; w += 1) {
      const score = wordScore(typed, words[w]!);
      if (score > best) {
        best = score;
        at = w;
      }
    }
    if (at < 0) return 0;
    sum += best;
    if (t === 0) leading = at === 0;
    if (at <= last) ordered = false;
    last = at;
    covered += Math.min(typed.length, words[at]!.length);
  }
  let letters = 0;
  for (const word of words) letters += word.length;
  return Math.min(
    WHOLE_NAME,
    WORDS_SHARE * (sum / query.words.length) +
      (leading ? LEADING_SHARE : 0) +
      (ordered ? ORDER_SHARE : 0) +
      COVER_SHARE * Math.min(1, covered / letters)
  );
}
