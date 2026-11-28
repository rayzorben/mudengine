import { describe, expect, it } from 'vitest';

import { GearChecks, type GearAsks, type GearCheck, type GearJob } from '../huntGearChecks';
import type { HuntGear } from '@shared/huntCharacter';

const job = (lair: string): GearJob => ({ key: `lair:${lair}`, spot: { lair }, seeds: [lair] });

/** Main, with each search held until the test lets it answer. */
function main() {
  const waiting: Array<{ lair: string; quick: boolean; answer(gear: HuntGear | null): void }> = [];
  let running = 0;
  let most = 0;
  const asks: GearAsks = {
    search: (lair, _gear, quick) =>
      new Promise((resolve) => {
        running += 1;
        most = Math.max(most, running);
        waiting.push({
          lair,
          quick,
          answer: (gear) => {
            running -= 1;
            resolve(gear);
          }
        });
      }),
    score: (_spot, gears) =>
      Promise.resolve(
        gears.map((gear) => ({
          exp: gear.head === 11 ? 2000 : 1000,
          reason: '' as const,
          at: null
        }))
      )
  };
  return { asks, waiting, most: () => most };
}

/** Lets every promise that is ready run. */
const settle = async (): Promise<void> => {
  for (let n = 0; n < 20; n += 1) await Promise.resolve();
};

function checks() {
  const realm = main();
  let known: ReadonlyMap<string, GearCheck> = new Map();
  const queue = new GearChecks(realm.asks, (next) => {
    known = next;
  });
  return { ...realm, queue, known: () => known };
}

describe('the gear checks behind the hunting card rows', () => {
  it('works on one spot at a time, since main runs only the newest search', async () => {
    const { queue, waiting, most, known } = checks();
    queue.reset({ head: 10 });
    queue.want([job('a'), job('b'), job('c')]);
    await settle();
    expect(waiting.map((one) => one.lair)).toEqual(['a']);
    expect(known().get('lair:b')).toMatchObject({ checking: true, needs: null });
    waiting[0]?.answer({ head: 11 });
    await settle();
    expect(known().get('lair:a')).toMatchObject({ checking: false, full: false });
    expect(known().get('lair:a')?.needs?.changes).toEqual([{ slots: ['head'], worth: 1000 }]);
    expect(waiting.map((one) => one.lair)).toEqual(['a', 'b']);
    expect(most()).toBe(1);
  });

  it('checks only the rows on screen, and not a row twice', async () => {
    const { queue, waiting, known } = checks();
    queue.reset({});
    queue.want([job('a'), job('b'), job('c')]);
    await settle();
    // The list was filtered before b and c had their turn.
    queue.want([job('a'), job('d')]);
    expect(known().has('lair:b')).toBe(false);
    waiting[0]?.answer(null);
    await settle();
    expect(waiting.map((one) => one.lair)).toEqual(['a', 'd']);
    waiting[1]?.answer(null);
    await settle();
    queue.want([job('a'), job('d')]);
    await settle();
    expect(waiting).toHaveLength(2);
  });

  it('puts the selected spot first, with a full search', async () => {
    const { queue, waiting, known } = checks();
    queue.reset({});
    queue.want([job('a'), job('b'), job('c')]);
    await settle();
    queue.open(job('c'));
    expect(known().get('lair:c')).toMatchObject({ checking: true, full: true });
    waiting[0]?.answer(null);
    await settle();
    expect(waiting[1]).toMatchObject({ lair: 'c', quick: false });
    waiting[1]?.answer(null);
    await settle();
    expect(known().get('lair:c')).toMatchObject({ checking: false, full: true });
    // Open again: the full answer is held, so nothing is asked.
    queue.open(job('c'));
    await settle();
    expect(waiting.map((one) => one.lair)).toEqual(['a', 'c', 'b']);
  });

  it('drops every check when the rated character or its gear changes', async () => {
    const { queue, waiting, known } = checks();
    queue.reset({ head: 10 });
    queue.want([job('a'), job('b')]);
    await settle();
    queue.reset({ head: 11 });
    expect(known().size).toBe(0);
    // The search for the old gear answers late: it is nobody's.
    waiting[0]?.answer({ head: 11 });
    await settle();
    expect(known().size).toBe(0);
    // And the queue still works: the positive control for the line above.
    queue.want([job('a')]);
    await settle();
    expect(waiting.map((one) => one.lair)).toEqual(['a', 'a']);
    waiting[1]?.answer(null);
    await settle();
    expect(known().get('lair:a')).toMatchObject({ checking: false, failed: false });
  });

  it('says a check failed, and goes on to the next', async () => {
    const realm = main();
    let known: ReadonlyMap<string, GearCheck> = new Map();
    const queue = new GearChecks(
      { search: realm.asks.search, score: () => Promise.resolve(null) },
      (next) => {
        known = next;
      }
    );
    queue.reset({});
    queue.want([job('a'), job('b')]);
    await settle();
    realm.waiting[0]?.answer(null);
    await settle();
    expect(known.get('lair:a')).toMatchObject({ failed: true, checking: false });
    expect(realm.waiting.map((one) => one.lair)).toEqual(['a', 'b']);
  });
});
