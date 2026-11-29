import { describe, expect, it } from 'vitest';

import { REFILL_CREDIT_MINUTES, type HuntMonster } from '../../../shared/huntData';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import type { BuiltHuntLair } from '../../world/huntIndex';
import { NO_HUNT_EXTRA } from '../../world/huntLoops';
import { huntExtraOf, LearnedExtra, timedDelayMinutes, type HuntLearned } from '../huntExtra';

const lair = (g: string, rs: string[], via?: 'resident'): BuiltHuntLair =>
  ({ g, rs, n: rs.length, delay: 3, ...(via ? { via } : {}) }) as unknown as BuiltHuntLair;

const TABLES = {
  rules: 'gmud' as const,
  monsters: [
    { n: 7, name: 'lashworm' },
    { n: 9, name: 'Cave Bear' }
  ] as HuntMonster[],
  lairs: [
    lair('1-1-2', ['1/1', '1/2']),
    lair('1-5-5', ['1/5']),
    lair('npc-1-1', ['1/1'], 'resident')
  ]
};

const learned = (over: Partial<HuntLearned> = {}): HuntLearned => ({
  key: 'k',
  speed: 1,
  seen: () => [],
  timed: () => new Map(),
  ...over
});

describe('a refill timed on the wire, as the delay the simulator reads', () => {
  /*
   * `huntLair.ts` counts on a GreaterMUD room `delay − REFILL_CREDIT_MINUTES`
   * after it is cleared. A room timed refilling 21 s after its kill at speed 5
   * is 105 s of the server's clock, so the delay handed over is that plus the
   * credit, and the refill counted on is the one timed.
   */
  it('adds back the credit GreaterMUD rules take off, at the server’s clock', () => {
    const delay = timedDelayMinutes(21, 5, 'gmud');
    expect((delay - REFILL_CREDIT_MINUTES) * 60).toBeCloseTo(105);
    expect(timedDelayMinutes(21, 5, undefined)).toBe(delay);
  });

  it('is the timing alone on stock rules, which take no credit', () => {
    expect(timedDelayMinutes(90, 1, 'mmud')).toBe(1.5);
  });
});

describe('what a session learned, for the simulator', () => {
  it('is nothing where nothing was timed', () => {
    expect(huntExtraOf(TABLES, learned())).toBe(NO_HUNT_EXTRA);
  });

  it('gives a lair place the shortest refill timed in its rooms, and a room’s own monster none', () => {
    const extra = huntExtraOf(
      TABLES,
      learned({
        speed: 5,
        timed: () =>
          new Map([
            ['1/1', 30],
            ['1/2', 21]
          ])
      })
    );
    expect(extra.delays).toEqual({ '1-1-2': timedDelayMinutes(21, 5, 'gmud') });
  });

  it('makes a one-room row of a room timed refilling, from the monsters the tables name', () => {
    const arena = { map: 1, room: 2150, name: 'Newhaven, Arena' };
    const extra = huntExtraOf(
      TABLES,
      learned({
        seen: () => [
          { room: arena, names: ['cave bear', 'ghost of nobody'], seconds: 12, delay: 5 },
          // Nothing the tables name came here: no row.
          { room: { ...arena, room: 9 }, names: ['ghost of nobody'], seconds: 12, delay: 5 },
          // An arena not timed often enough yet runs on its stated seconds.
          { room: { ...arena, room: 10 }, names: ['lashworm'], seconds: null, delay: 5 },
          // Neither timed nor stated: no clock to price it on.
          { room: { ...arena, room: 11 }, names: ['lashworm'], seconds: null, delay: null }
        ]
      })
    );
    expect(extra.lairs.map((one) => [one.g, one.via, one.mobs, one.delay])).toEqual([
      ['seen-1-2150', 'seen', [9], timedDelayMinutes(12, 1, 'gmud')],
      ['seen-1-10', 'seen', [7], timedDelayMinutes(5, 1, 'gmud')]
    ]);
  });

  it('answers with the same object until what was learned moves', () => {
    const kept = new LearnedExtra();
    let reads = 0;
    const timed = (): Map<string, number> => {
      reads += 1;
      return new Map([['1/5', 40]]);
    };
    const first = kept.of(TABLES, learned({ timed }));
    expect(kept.of(TABLES, learned({ timed }))).toBe(first);
    expect(reads).toBe(1);
    expect(kept.of(TABLES, learned({ key: 'k2', timed }))).not.toBe(first);
    expect(reads).toBe(2);
  });

  /*
   * A clock is the median of a few gaps, so a new gap moves it by a fraction
   * of a second nearly every time. The shelf is priced again only for content
   * that changed (`HuntPlans.takeUp` compares the extra's content), so a
   * place stays on the delay in use until the timed one has moved by more
   * than `refillMovedShare` of it.
   */
  it('keeps a place on the delay in use while the timed one has only jittered', () => {
    const share = DEFAULT_INTERNAL.tuning.hunting.refillMovedShare;
    const kept = new LearnedExtra();
    const at = (key: string, lair: number, room: number) =>
      kept.of(
        TABLES,
        learned({
          key,
          timed: () => new Map([['1/5', lair]]),
          seen: () => [
            {
              room: { map: 1, room: 10, name: 'Arena' },
              names: ['lashworm'],
              seconds: room,
              delay: null
            }
          ]
        })
      );
    const first = at('a', 120, 60);
    // Positive control: the new timings are read, and are other figures than the first.
    const jitter = 1 + share / 2;
    expect(timedDelayMinutes(120 * jitter, 1, 'gmud')).not.toBe(first.delays['1-5-5']);
    const second = at('b', 120 * jitter, 60 / jitter);
    expect(second).not.toBe(first);
    expect(second).toEqual(first);
    // Still measured from the delay in use, not from the last timing: two small moves one way are one real one.
    const moved = at('c', 120 * (1 + share * 1.5), 60);
    expect(moved.delays['1-5-5']).toBe(timedDelayMinutes(120 * (1 + share * 1.5), 1, 'gmud'));
    expect(moved.lairs).toEqual(first.lairs);
    const room = at('d', 120 * (1 + share * 1.5), 60 * (1 + share * 2));
    expect(room.delays).toEqual(moved.delays);
    expect(room.lairs).not.toEqual(first.lairs);
  });
});
