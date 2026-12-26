import { describe, expect, it } from 'vitest';

import { GearSwaps } from '../GearSwaps';
import { MarkBook } from '../MarkBook';
import type { Block } from '../../../shared/blocks';
import type { GearSet } from '../../../shared/gear';
import { habitKey, purposeOf, type GearHabits } from '../../../shared/gearSwaps';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import type { TerminalMark } from '../../../shared/types';
import { readLine } from '../../parse/lineActs';
import { Classifier } from '../../parse/Classifier';

const { gearSwapQuietMs, gearSwapReasonMs, gearHabitSightings, gearHabitShare } =
  DEFAULT_INTERNAL.tuning.session;

/** The habits as the store keeps them, without the disk. */
function habitsInMemory(): GearHabits {
  const seen = new Map<string, { resting: number; fighting: number }>();
  const settled = (key: string) => purposeOf(seen.get(key), gearHabitSightings, gearHabitShare);
  return {
    purpose: (player, worn) => settled(habitKey(player, worn)),
    saw: (player, worn, purpose) => {
      const key = habitKey(player, worn);
      const was = settled(key);
      const counts = seen.get(key) ?? { resting: 0, fighting: 0 };
      counts[purpose] += 1;
      seen.set(key, counts);
      const now = settled(key);
      return was === now ? null : { purpose: now };
    }
  };
}

/** Reads printed lines through the real classifier, as a session does. */
function harness(sets: Record<string, GearSet[]> = {}) {
  const marks = new Map<string, TerminalMark | null>();
  const recorded: Array<string | undefined> = [];
  const book = new MarkBook({
    lines: 100,
    changed: (changes) => changes.forEach(({ id, mark }) => marks.set(id, mark))
  });
  let on = true;
  const swaps = new GearSwaps({
    on: () => on,
    setsOf: (player) => sets[player] ?? [],
    habits: habitsInMemory(),
    book,
    notice: (_message, decision) => recorded.push(decision)
  });
  const classifier = new Classifier();
  let now = 1_000_000;
  let seq = 0;
  /** What the console paints of each line: itself, or nothing for one left out. */
  const print = (...lines: string[]): Array<{ id: string | undefined; painted: boolean }> =>
    lines.map((plain) => {
      now += 4;
      seq += 1;
      const line = { seq, at: now, text: plain, plain, terminator: 'newline' as const };
      const block: Block = readLine(classifier, line).block;
      const id = swaps.markFor(block);
      if (id !== undefined) book.painted([id]);
      return { id, painted: !swaps.folded(block) };
    });
  return {
    swaps,
    print,
    marks,
    recorded,
    pass: (ms: number) => (now += ms),
    turn: (state: boolean) => (on = state)
  };
}

const setOf = (mark: TerminalMark | null | undefined) => mark?.gear?.set;
const RESTING = { kind: 'purpose', purpose: 'resting' };
const FIGHTING = { kind: 'purpose', purpose: 'fighting' };

const ON_REST = [
  'Zooper removes reading glasses!',
  'Zooper wears mask of the farseer!',
  'Zooper removes runed cape!',
  'Zooper wears faded shawl!'
];
const ON_FIGHT = [
  'Zooper removes mask of the farseer!',
  'Zooper wears reading glasses!',
  'Zooper removes faded shawl!',
  'Zooper wears runed cape!'
];

describe("another player's gear swap", () => {
  it('paints the first line, leaves out the rest, and says who changed what on the first', () => {
    const { print, marks } = harness();
    const [first, ...rest] = print(...ON_REST);
    expect(first).toEqual({ id: expect.any(String) as string, painted: true });
    expect(rest).toEqual(rest.map(() => ({ id: undefined, painted: false })));
    expect(marks.get(first!.id!)?.gear).toEqual({
      player: 'Zooper',
      set: null,
      pieces: [
        { off: 'reading glasses', on: 'mask of the farseer' },
        { off: 'runed cape', on: 'faded shawl' }
      ]
    });
  });

  it('leaves one piece as printed, and a lit torch out of it', () => {
    const { print, marks } = harness();
    const [first] = print('Yang removes brass lamp!');
    const [lit] = print('Yang lights his torch!');
    expect(first!.painted && lit!.painted).toBe(true);
    expect(lit!.id).toBeUndefined();
    expect(marks.size).toBe(0);
  });

  it('is named by the line after it, or the line just before', () => {
    const { print, marks } = harness();
    const [zooper] = print(...ON_REST);
    expect(setOf(marks.get(zooper!.id!))).toBeNull();
    print('Zooper kneels to meditate.');
    expect(setOf(marks.get(zooper!.id!))).toEqual(RESTING);

    // Cretin kneels first (OCI capture 2026-12-26 16:46:33).
    print('Cretin kneels to meditate.');
    const [cretin] = print('Cretin removes crimson earrings!', 'Cretin wears diamond earrings!');
    expect(setOf(marks.get(cretin!.id!))).toEqual(RESTING);
  });

  it("is not named by somebody else's line, nor by one too late to explain it", () => {
    const { print, marks, pass } = harness();
    const [first] = print(...ON_REST);
    print('Zimmer kneels to meditate.');
    expect(setOf(marks.get(first!.id!))).toBeNull();
    pass(gearSwapReasonMs + 1);
    print('Zooper kneels to meditate.');
    expect(setOf(marks.get(first!.id!))).toBeNull();
  });

  it('starts another row for a piece going back, and after a second of quiet', () => {
    const { print, pass } = harness();
    const there = print(...ON_REST);
    const back = print(...ON_FIGHT);
    expect([there, back].map((row) => row.filter((line) => line.painted).length)).toEqual([1, 1]);
    pass(gearSwapQuietMs + 1);
    expect(print('Zooper wears storm crown!')[0]!.painted).toBe(true);
  });

  it('keeps two players changing at once on a row each', () => {
    const { print, marks } = harness();
    const [zooper, cretin] = print(
      'Zooper removes reading glasses!',
      'Cretin removes crimson earrings!',
      'Zooper wears mask of the farseer!',
      'Cretin wears diamond earrings!'
    );
    expect(marks.get(zooper!.id!)?.gear?.player).toBe('Zooper');
    expect(marks.get(cretin!.id!)?.gear?.player).toBe('Cretin');
  });

  it('learns a set after three sightings, records it, and then names it with nothing to go on', () => {
    const { print, marks, pass, recorded } = harness();
    for (let lap = 0; lap < 3; lap += 1) {
      print(...ON_REST, 'Zooper kneels to meditate.');
      pass(20_000);
      print(...ON_FIGHT, 'Zooper moves to attack giant skeleton.');
      pass(20_000);
    }
    const [rest] = print(...ON_REST);
    expect(setOf(marks.get(rest!.id!))).toEqual(RESTING);
    const [fight] = print(...ON_FIGHT);
    expect(setOf(marks.get(fight!.id!))).toEqual(FIGHTING);
    expect(recorded.filter((kind) => kind === 'gear-habit')).toHaveLength(2);
    // One record a swap that is over, the last one still open.
    expect(recorded.filter((kind) => kind === 'gear-swap-row')).toHaveLength(7);
  });

  it("says a set of one of the player's own characters by the name in their profile", () => {
    const { print, marks } = harness({
      Cretin: [
        { name: 'Resting for Mana', when: 'resting-mana', mob: '', wear: ['diamond earrings'] }
      ]
    });
    const [first] = print('Cretin removes crimson earrings!', 'Cretin wears diamond earrings!');
    expect(setOf(marks.get(first!.id!))).toEqual({ kind: 'named', name: 'Resting for Mana' });
  });

  it('goes by what the player did after it where that differs from before', () => {
    const { print, marks } = harness();
    print('Cretin kneels to meditate.');
    const [first] = print('Cretin removes diamond earrings!', 'Cretin wears crimson earrings!');
    expect(setOf(marks.get(first!.id!))).toEqual(RESTING);
    print('Cretin moves to attack cockatrice.');
    expect(setOf(marks.get(first!.id!))).toEqual(FIGHTING);
  });

  it('keeps two rings of one name in one swap', () => {
    const { print } = harness();
    const lines = print('Zimmer removes gold ring!', 'Zimmer removes gold ring!');
    expect(lines.map((line) => line.painted)).toEqual([true, false]);
  });

  it('starts a row again where the first line was never painted', () => {
    const { print, swaps } = harness();
    const [first] = print('Zooper removes reading glasses!');
    swaps.forget(first!.id!);
    expect(print('Zooper wears mask of the farseer!')[0]!.painted).toBe(true);
  });

  it('leaves every line as printed while it is off', () => {
    const { print, marks, turn } = harness();
    turn(false);
    expect(print(...ON_REST).every((line) => line.painted && line.id === undefined)).toBe(true);
    expect(marks.size).toBe(0);
  });
});
