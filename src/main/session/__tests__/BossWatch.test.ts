import { describe, expect, it } from 'vitest';

import { t } from '../../app/i18n';
import { BossWatch } from '../BossWatch';
import type { BossWarning } from '../../../shared/bossDue';
import type { MobEntity } from '../../../shared/entities';
import { HOUR_MS } from '../../../shared/values';
import type { WorldRoom } from '../../../shared/world';

/*
 * The user, 2026-12-14: a boss this character killed is warned about about 1%
 * of its regen time before it is back, once per kill.
 */

const queen = { name: 'dark-elf queen', regenHours: 17 } as unknown as MobEntity;
const rooms: WorldRoom[] = [{ map: 1, room: 343, name: 'Royal Throne Room', exits: [], npcId: 1 }];
const world = {
  everyRoom: () => rooms.values(),
  residentEntities: () => [queen],
  mob: () => undefined,
  mobById: () => undefined,
  mobNames: () => []
};

const KILLED = 1_000_000;
const DUE = KILLED + 17 * HOUR_MS;
const WARN = KILLED + 17 * HOUR_MS * 0.99;

function watch(
  kills: Map<string, number>,
  options: { read?: Promise<void>; publish?: (warning: BossWarning) => void } = {}
) {
  let now = KILLED;
  const pushed: [string, BossWarning][] = [];
  const records: string[] = [];
  const asked: string[][] = [];
  const faults: string[] = [];
  const clock = new BossWatch({
    sessions: () => ['rayzor'],
    world: () => world,
    kills: () => async (names) => {
      asked.push([...names]);
      await options.read;
      return kills;
    },
    publish: (id, warning) => {
      options.publish?.(warning);
      pushed.push([id, warning]);
    },
    record: (id, text) => records.push(`${id}: ${text}`),
    fault: (id, message) => faults.push(`${id}: ${message}`),
    now: () => now
  });
  return {
    clock,
    pushed,
    records,
    asked,
    faults,
    at: (ms: number) => {
      now = ms;
    }
  };
}

describe('the boss clock', () => {
  it('warns once as the clock passes 99%, recorded before the push', async () => {
    const w = watch(new Map([['dark-elf queen', KILLED]]));
    w.at(WARN - 1);
    await w.clock.check();
    // The kills were read, so the quiet below is the clock's answer, not a pass that never ran.
    expect(w.asked).toEqual([['dark-elf queen']]);
    expect(w.pushed).toEqual([]);

    w.at(WARN);
    await w.clock.check();
    expect(w.pushed).toEqual([
      ['rayzor', { name: 'dark-elf queen', rooms: ['1/343'], killed: KILLED, due: DUE, at: WARN }]
    ]);
    expect(w.records).toHaveLength(1);
    expect(w.records[0]).toContain('boss due: dark-elf queen');
    expect(w.clock.last('rayzor')).toEqual(w.pushed[0]?.[1]);

    w.at(WARN + 60_000);
    await w.clock.check();
    expect(w.asked).toHaveLength(3);
    expect(w.pushed).toHaveLength(1);
  });

  it('warns on the first pass for a warning missed while closed, but not once the boss is back', async () => {
    const missed = watch(new Map([['dark-elf queen', KILLED]]));
    missed.at(DUE - 60_000);
    await missed.clock.check();
    expect(missed.pushed).toHaveLength(1);

    const late = watch(new Map([['dark-elf queen', KILLED]]));
    late.at(DUE);
    await late.clock.check();
    expect(late.asked).toHaveLength(1);
    expect(late.pushed).toEqual([]);
  });

  it('says nothing about a boss with no kill on record', async () => {
    const w = watch(new Map());
    w.at(WARN);
    await w.clock.check();
    expect(w.asked).toHaveLength(1);
    expect(w.pushed).toEqual([]);
  });

  it('warns again for the next kill, and forgets a closed character', async () => {
    const kills = new Map([['dark-elf queen', KILLED]]);
    const w = watch(kills);
    w.at(WARN);
    await w.clock.check();
    const next = KILLED + 20 * HOUR_MS;
    kills.set('dark-elf queen', next);
    w.at(next + 17 * HOUR_MS * 0.995);
    await w.clock.check();
    expect(w.pushed.map(([, warning]) => warning.killed)).toEqual([KILLED, next]);
    w.clock.forget('rayzor');
    expect(w.clock.last('rayzor')).toBeNull();
  });

  it('raises nothing from a pass whose kills arrive after the clock stopped', async () => {
    let answer = (): void => undefined;
    const read = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const w = watch(new Map([['dark-elf queen', KILLED]]), { read });
    w.at(WARN);
    const pass = w.clock.check();
    await Promise.resolve();
    // The read is under way, so the quiet below is the stop's doing.
    expect(w.asked).toEqual([['dark-elf queen']]);
    w.clock.dispose();
    answer();
    await pass;
    expect(w.pushed).toEqual([]);
    expect(w.records).toEqual([]);
  });

  it('says a push that failed for one boss, and the pass never rejects', async () => {
    const w = watch(new Map([['dark-elf queen', KILLED]]), {
      publish: () => {
        throw new Error('window gone');
      }
    });
    w.at(WARN);
    await expect(w.clock.check()).resolves.toBeUndefined();
    expect(w.records).toHaveLength(1);
    expect(w.faults).toEqual([
      `rayzor: ${t('notices.bossClock.failed', { name: 'dark-elf queen', error: 'window gone' })}`
    ]);
  });

  it('reads once when a pass is asked for while one is running', async () => {
    const w = watch(new Map([['dark-elf queen', KILLED]]));
    w.at(WARN);
    await Promise.all([w.clock.check(), w.clock.check()]);
    expect(w.asked).toHaveLength(1);
    expect(w.pushed).toHaveLength(1);
  });
});
