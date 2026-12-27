import { SLOT_WORDS } from '@shared/items';
import type { WorldNames } from '@shared/world';
import { tuning } from './tuning';

export type NameKind =
  'item' | 'mob' | 'spell' | 'player' | 'gang' | 'race' | 'class' | 'room' | 'slot';

/** A recognised name in a row of console text, by character column. */
export interface NameHit {
  name: string;
  kind: NameKind;
  /** Zero-based column of the first character. */
  start: number;
  /** Zero-based column one past the last. */
  end: number;
}

/** A place in a run of console rows: which row, and the column within it. */
export interface Cell {
  /** Index into the rows handed to `findAcross`. */
  line: number;
  /** Zero-based column. */
  col: number;
}

/**
 * One console row as handed to `findAcross`.
 *
 * `continues` is xterm's `isWrapped`: this row is the rest of the row above,
 * broken by the pane at a cell rather than by the server at a word, so the
 * two join with nothing between them and the text of the row above must keep
 * its trailing spaces — the space at the fold is a real cell there.
 */
export interface Row {
  text: string;
  continues: boolean;
}

/**
 * A recognised name that may begin on one row and end on the next.
 *
 * `end.col` is one past the last character, as in `NameHit`. `text` is what
 * was printed, in its own casing, with a fold collapsed to the space the
 * name has there — the string a lookup is asked for.
 */
export interface SpanHit {
  name: string;
  kind: NameKind;
  text: string;
  start: Cell;
  end: Cell;
}

/** A sentence cut into what is a name and what is around it, in order. */
export type NamedRun = { text: string; hit: null } | { text: string; hit: NameHit };

/**
 * A row of text as runs, so a card can draw the names in it as controls and
 * the rest as text. Pure over `find`, which already refuses part of a word
 * and prefers the longest name at a position; this only fills the gaps.
 */
export function runsOf(text: string, hits: readonly NameHit[]): NamedRun[] {
  const runs: NamedRun[] = [];
  let at = 0;
  for (const hit of hits) {
    if (hit.start > at) runs.push({ text: text.slice(at, hit.start), hit: null });
    runs.push({ text: text.slice(hit.start, hit.end), hit });
    at = hit.end;
  }
  if (at < text.length) runs.push({ text: text.slice(at), hit: null });
  return runs;
}

/** What a hard line break becomes when rows are joined: not a word character, so no word crosses it. */
const FOLD = '\n';

/**
 * Every name the realm knows, indexed for finding in a line of text.
 *
 * Built once per session from `WorldNames` and asked about the row under the
 * pointer, so a hover costs a few map lookups and no round trip. Names are
 * matched whole — `rat` is not `giant rat`, and `giant rat` is preferred over
 * `rat` when both would match — which is the least-stripping rule
 * `classifyOccupant` follows for the same reason: the longer name is the
 * more specific claim.
 */
export class NameIndex {
  /** The realm's names by kind: one table per `WorldNames`, read by every index built on it. */
  private readonly kinds: ReadonlyMap<string, NameKind>;
  /**
   * The people this character knows — the registry and the roster — kept
   * apart from the realm's names because they change while the realm's do
   * not, and because they **outrank** them: the shipped realm has a monster
   * called `nathaniel` and Nathaniel is a character on the test realm, and
   * the rule everywhere else is that a name the roster gave is a player, full
   * stop. Lower-cased, like every key here.
   */
  private players = new Set<string>();
  /** The people in the realm now — the ones that outrank a realm name. */
  private present = new Set<string>();
  /** The people in the realm now whose names are too short for `present`, spelled as the server does. */
  private presentShort = new Set<string>();
  /**
   * The gangs this character has heard of.
   *
   * A gang is an entity like a person or an item, and it is printed in the one
   * listing that establishes it — a `who` row's gang column — where it was the
   * only recognisable thing on the line that could not be clicked.
   *
   * Ranked **below a player and above the realm's own names**, which is the
   * tier a gang belongs in for the reason each neighbour is where it is. A
   * person standing in the realm is the most specific claim anything can make
   * about a word. A gang is a name somebody typed once when they founded it, so
   * it can collide with an item or a monster exactly as a player name can; but
   * unlike a player it is not *present*, so it must not take the realm's word
   * away wherever it happens to be printed... except that a gang the roster is
   * naming right now is as live as the people in it. The compromise the
   * evidence supports: a gang outranks the realm only where the realm has no
   * name for the word, which is the same tier a merely-*known* player sits in.
   */
  private gangs = new Set<string>();
  /** Bumped when the people change, so a memo over a search can key on it. */
  private revision = 0;

  constructor(names: WorldNames) {
    this.kinds = realmKinds(names);
  }

  get size(): number {
    return this.kinds.size;
  }

  /**
   * Replaces the people the console recognises, case-insensitively.
   *
   * A name under the realm's length floor is matched only as the server
   * spells it, and only while its owner is in the realm: `Bob` in `Also here:`
   * is a link, a character called `Rat` does not take every `rat` in the
   * prose, and the `Ice`, `Air` and `Lot` the registry holds do not turn a
   * sentence's first word into a link while they are away.
   *
   * **Only somebody in the realm now outranks a realm name.** `present` is
   * the online half of `known`; a name that is only known — offline, or seen
   * once by another character months ago, since the registry is the realm's
   * whole record — yields to the realm's word and links as a person only
   * where the realm has none. Without that tier a player once called `Lynx`
   * would take the realm's lynx away in every console on the realm, for good.
   */
  setPlayers(known: readonly string[], present: readonly string[] = known): void {
    const keys = (names: readonly string[]): Set<string> =>
      new Set(names.map((name) => name.trim().toLowerCase()).filter((key) => worthLinking(key)));
    this.players = keys(known);
    this.present = keys(present);
    this.presentShort = new Set(
      present
        .map((name) => name.trim())
        .filter((name) => name.length > 0 && !worthLinking(name.toLowerCase()))
    );
    this.revision += 1;
  }

  /**
   * Replaces the gangs the console recognises.
   *
   * Under the same floor as everything else: a gang called `Bo` would turn
   * every `bo` the server prints into a link, and the floor costs a very short
   * name its link exactly as it does for `net` and `sign`.
   */
  setGangs(gangs: readonly string[]): void {
    this.gangs = new Set(
      gangs.map((name) => name.trim().toLowerCase()).filter((key) => worthLinking(key))
    );
    this.revision += 1;
  }

  /** Which people and gangs this index knows, as a number that moves when they do. */
  get version(): number {
    return this.revision;
  }

  /** What a run of text names: `printed` in the server's casing, `candidate` the same lower-cased. */
  private kindOf(printed: string, candidate: string): NameKind | undefined {
    if (this.present.has(candidate) || this.presentShort.has(printed)) return 'player';
    const realm = this.kinds.get(candidate);
    if (realm !== undefined) return realm;
    if (this.players.has(candidate)) return 'player';
    return this.gangs.has(candidate) ? 'gang' : undefined;
  }

  /**
   * Every recognised name in a row, left to right, non-overlapping, longest
   * first at each position.
   */
  find(row: string): NameHit[] {
    const hits: NameHit[] = [];
    const words = tokenize(row);
    // Read once per row: this runs per word of every line the console prints.
    const maxWords = tuning().maxNameWords;
    let at = 0;
    while (at < words.length) {
      let taken = 0;
      for (let span = Math.min(maxWords, words.length - at); span >= 1; span -= 1) {
        const first = words[at]!;
        const last = words[at + span - 1]!;
        const printed = row.slice(first.start, last.end);
        const candidate = printed.toLowerCase();
        const kind =
          slotAt(row, first.start, last.end, candidate) ?? this.kindOf(printed, candidate);
        if (kind === undefined) continue;
        hits.push({ name: candidate, kind, start: first.start, end: last.end });
        taken = span;
        break;
      }
      at += Math.max(1, taken);
    }
    return hits;
  }

  /**
   * The same search over consecutive rows, plus any name broken across a
   * row boundary.
   *
   * Two things fold a line. The server folds some of its listings at a word
   * boundary and sends a hard break — the carried listing seen live on
   * 2026-08-28 arrived as `silk` at the end of one row and `trousers` at the
   * start of the next (docs/game-behaviour.md records that room text is
   * *not* folded, so this is per listing, not a width to assume). A pane
   * narrower than a line wraps the rest client-side, at the cell, with no
   * space at all. Read one row at a time, neither half is a name, and the
   * item that folded was the one item that could not be clicked.
   *
   * Each row is read on its own first, and a name that straddles a boundary
   * is added only where it takes no *part* of one of those hits — otherwise
   * `small` ending one row and `shield of light` opening the next would be
   * read as `small shield`, taking away a name that was clickable before. A
   * straddle that **contains** a within-row hit whole replaces it, because the
   * longer name is the more specific claim — the least-stripping rule `find`
   * already applies within a row: `glowing` ending one row and `pearl`
   * opening the next is the `glowing pearl` the listing named, and the bare
   * `pearl` the second row read on its own is a different item with a
   * different price (seen live 2026-09-04: the folded pearl linked to the
   * gem, and `glowing` linked to nothing). A hard break is joined as a space
   * and only that marker is collapsed, so a candidate within a row is still
   * compared verbatim and column padding never bridges two words. A straddle
   * is accepted only when the two halves are adjacent bare words: `silk.`
   * above `trousers` stays two words, as it should.
   */
  findAcross(rows: Row[]): SpanHit[] {
    const starts: number[] = [];
    let joined = '';
    rows.forEach((row, line) => {
      if (line > 0) joined += row.continues ? '' : FOLD;
      starts.push(joined.length);
      joined += row.text;
    });
    const locate = (at: number): Cell => {
      let line = 0;
      while (line + 1 < starts.length && starts[line + 1]! <= at) line += 1;
      return { line, col: at - starts[line]! };
    };
    const hitAt = (from: number, to: number): SpanHit | undefined => {
      const printed = joined.slice(from, to).replace(FOLD, ' ');
      const kind = this.kindOf(printed, printed.toLowerCase());
      if (kind === undefined) return undefined;
      return {
        name: printed.toLowerCase(),
        kind,
        text: printed,
        start: locate(from),
        end: locate(to)
      };
    };

    // What each row said on its own, with offsets into `joined` so a straddle
    // can be checked against them.
    const within: Array<Word & { hit: SpanHit }> = [];
    rows.forEach((row, line) => {
      for (const hit of this.find(row.text)) {
        const from = starts[line]! + hit.start;
        within.push({
          start: from,
          end: starts[line]! + hit.end,
          hit: {
            ...hit,
            text: row.text.slice(hit.start, hit.end),
            start: locate(from),
            end: locate(from + hit.end - hit.start)
          }
        });
      }
    });

    const straddles: SpanHit[] = [];
    // A within-row hit a straddle swallowed whole; it is no longer offered.
    const swallowed = new Set<Word>();
    const words = tokenize(joined);
    for (let line = 1; line < rows.length; line += 1) {
      const boundary = starts[line]!;
      let best: SpanHit | undefined;
      let bestWords = 0;
      let bestEats: Word[] = [];
      // Read once per row, as above.
      const maxWords = tuning().maxNameWords;
      for (let at = 0; at < words.length && words[at]!.start < boundary; at += 1) {
        for (let span = Math.min(maxWords, words.length - at); span > bestWords; span -= 1) {
          const first = words[at]!;
          const last = words[at + span - 1]!;
          if (last.end <= boundary) break;
          const touched = within.filter((w) => w.start < last.end && first.start < w.end);
          // Taking part of a name already found is refused; taking all of it is
          // the longer claim winning.
          if (touched.some((w) => w.start < first.start || w.end > last.end)) continue;
          const hit = hitAt(first.start, last.end);
          if (hit === undefined) continue;
          best = hit;
          bestWords = span;
          bestEats = touched;
          break;
        }
      }
      if (best !== undefined) {
        straddles.push(best);
        for (const eaten of bestEats) swallowed.add(eaten);
      }
    }

    const hits = within.filter((w) => !swallowed.has(w)).map((w) => w.hit);
    hits.push(...straddles);
    return hits.sort((a, b) => a.start.line - b.start.line || a.start.col - b.start.col);
  }
}

/**
 * Each realm's table, kept by the list it was folded from: seven characters on
 * one realm hold one list (`useNameIndexes`), and folding its thousands of
 * names once per character was seven times the work for the same table.
 */
const tables = new WeakMap<WorldNames, ReadonlyMap<string, NameKind>>();

function realmKinds(names: WorldNames): ReadonlyMap<string, NameKind> {
  const held = tables.get(names);
  if (held !== undefined) return held;
  const kinds = new Map<string, NameKind>();
  const add = (name: string, kind: NameKind): void => {
    const key = name.trim().toLowerCase();
    // One-word names that are also ordinary words — `sign`, `net`, `fist` —
    // would turn prose into a field of links. A name has to be at least this
    // long or more than one word to be worth underlining on sight.
    if (!worthLinking(key)) return;
    /*
     * A room has to be **more than one word**, whatever its length. The four-
     * character floor above is about names that are *short*; a room's problem
     * is names that are ordinary — 66 of the realm's 3,779 are a single common
     * noun (`street`, `bridge`, `alley`, `stairs`, `kitchen`), and `street`
     * alone appears 289 times in the capture corpus, nearly always inside a
     * longer name. Linked as a bare word it would underline prose and split
     * `Silver Street` across two hits. The realm's own `rooms` list is already
     * filtered this way; this keeps the rule true whatever feeds the index.
     */
    if (kind === 'room' && !key.includes(' ')) return;
    kinds.set(key, kind);
  };
  /*
   * Rooms first, so everything else outranks them. A room's name is the one
   * kind assembled out of ordinary words — `Silver Street`, `Guild Hall`,
   * `The Crimson Cave` — and where one collides with a monster or an item
   * the thing standing in front of you is the better answer. It is also the
   * largest table by far, and being overwritten is cheaper than being
   * checked for.
   */
  for (const name of names.rooms) add(name, 'room');
  // Items before monsters before spells, so a name in two tables keeps the
  // kind a card would answer with first — the same order `lookup` ranks.
  for (const name of names.spells) add(name, 'spell');
  for (const name of names.mobs) add(name, 'mob');
  for (const name of names.items) add(name, 'item');
  /*
   * Races and classes last, so they outrank all three: they are two closed
   * vocabularies of thirteen and fifteen words, and where one collides with
   * an item or a monster the realm's own character sheet is the better
   * answer. `Ranger`, `Druid` and `Mystic` are classes before they are
   * anything else on this realm, and `Human` is a race before it is a
   * monster called one.
   */
  for (const name of names.races) add(name, 'race');
  for (const name of names.classes) add(name, 'class');
  tables.set(names, kinds);
  return kinds;
}

interface Word {
  start: number;
  end: number;
}

/**
 * A run of letters, digits, apostrophes and hyphens. Compiled once — this
 * runs per word of every row the console is asked about — and global, so it
 * carries `lastIndex` between calls: `tokenize` resets it before each loop
 * rather than trusting the last one to have run off the end.
 */
const WORD = /[A-Za-z0-9][A-Za-z0-9'\-]*/g;

/** Runs of letters, digits, apostrophes and hyphens, by column. */
function tokenize(row: string): Word[] {
  const words: Word[] = [];
  WORD.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WORD.exec(row)) !== null) {
    words.push({ start: match.index, end: match.index + match[0].length });
  }
  return words;
}

/**
 * A slot word where the listing prints one: in the parenthesis after a worn
 * item, `(Head)`, or before a count of charges, `(Readied/79)`. `Head`, `Back`
 * and `Worn` are ordinary words anywhere else, so nowhere else is a slot.
 */
function slotAt(row: string, start: number, end: number, candidate: string): 'slot' | undefined {
  if (row[start - 1] !== '(' || !SLOT_WORDS.has(candidate)) return undefined;
  return row[end] === ')' || row[end] === '/' ? 'slot' : undefined;
}

/**
 * Whether a name is worth underlining on sight. One-word names that are also
 * ordinary words — `sign`, `net`, `fist` — would turn prose into a field of
 * links, so a name has to be at least four characters or more than one word.
 * Stated once, for the realm's names and the people's alike; `setPlayers` says
 * where a shorter name is still a person.
 */
function worthLinking(key: string): boolean {
  return key.length > 0 && (key.length >= 4 || key.includes(' '));
}
