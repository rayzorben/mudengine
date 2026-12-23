import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ArrivalReads, type ArrivalParts } from '../ArrivalReads';
import { WalkPace } from '../WalkPace';
import { WalkPush } from '../WalkPush';
import { setTuning } from '../../app/tuning';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import type { RoomOnTheWay } from '../../../shared/arrival';
import { IDLE_WALK, type WalkerProgress, type WalkProgress } from '../../../shared/walk';
import type { ArrivalReading } from '../../world/arrivalRead';

const READING: ArrivalReading = {
  family: null,
  weighing: [] as unknown as ArrivalReading['weighing'],
  roundSeconds: 5,
  stepMs: 1000,
  fights: true,
  health: null
};

const walking = (done: number, path: string[], over: Partial<WalkProgress> = {}): WalkProgress => ({
  ...IDLE_WALK,
  status: 'walking',
  done,
  total: done + path.length - 1,
  path,
  ...over
});

const quiet = (rooms: readonly string[]): RoomOnTheWay[] =>
  rooms.map((room) => ({ room, name: 'Main Street', monsters: [] }));

/** A weighing held until the test lets it go. */
function held(): {
  parts: ArrivalParts;
  answer(rooms: RoomOnTheWay[] | string): Promise<void>;
  asked: string[][];
  changed: ReturnType<typeof vi.fn>;
  records: string[];
} {
  const asked: string[][] = [];
  const records: string[] = [];
  let release: ((rooms: RoomOnTheWay[] | string) => void) | null = null;
  const changed = vi.fn();
  return {
    asked,
    changed,
    records,
    parts: {
      weigh: (rooms) => {
        asked.push(rooms);
        return new Promise((resolve) => (release = resolve));
      },
      fightMs: () => Promise.resolve(new Map()),
      reading: () => READING,
      changed,
      record: (message) => records.push(message),
      now: () => 10_000
    },
    answer: async (rooms) => {
      release?.(rooms);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
}

beforeEach(() => setTuning(DEFAULT_INTERNAL.tuning));

describe('ArrivalReads', () => {
  it('weighs the rooms ahead once and counts them down from there', async () => {
    const fake = held();
    const reads = new ArrivalReads(fake.parts);
    expect(reads.estimateFor(walking(0, ['1/1', '1/2', '1/3']))).toBeNull();
    reads.estimateFor(walking(0, ['1/1', '1/2', '1/3']));
    expect(fake.asked).toEqual([['1/2', '1/3']]);
    await fake.answer(quiet(['1/2', '1/3']));
    expect(fake.changed).toHaveBeenCalledTimes(1);
    expect(reads.estimateFor(walking(0, ['1/1', '1/2', '1/3']))).toMatchObject({
      madeAt: 10_000,
      seconds: 2
    });
    // The next step needs no weighing, and with no gap timed between them the realm's step is used.
    expect(reads.estimateFor(walking(1, ['1/2', '1/3']))?.seconds).toBe(1);
    expect(fake.asked).toHaveLength(1);
    // Asked about a step it already answered, nothing is pushed from here.
    expect(fake.changed).toHaveBeenCalledTimes(1);
  });

  it('drops an answer for a walk that has ended', async () => {
    const fake = held();
    const reads = new ArrivalReads(fake.parts);
    reads.estimateFor(walking(0, ['1/1', '1/2']));
    reads.estimateFor(IDLE_WALK);
    await fake.answer(quiet(['1/2']));
    expect(fake.changed).not.toHaveBeenCalled();
    expect(reads.estimateFor(IDLE_WALK)).toBeNull();
  });

  it('asks no more on a walk nothing could weigh, and records why once', async () => {
    const fake = held();
    const reads = new ArrivalReads(fake.parts);
    reads.estimateFor(walking(0, ['1/1', '1/2', '1/3']));
    await fake.answer('no route worker');
    expect(reads.estimateFor(walking(1, ['1/2', '1/3']))).toBeNull();
    expect(fake.asked).toHaveLength(1);
    expect(fake.records).toEqual(['no time to the destination: no route worker']);
  });

  it('has no estimate once the walk stops', async () => {
    const fake = held();
    const reads = new ArrivalReads(fake.parts);
    reads.estimateFor(walking(0, ['1/1', '1/2']));
    await fake.answer(quiet(['1/2']));
    expect(reads.estimateFor(walking(0, ['1/1', '1/2']))).not.toBeNull();
    expect(reads.estimateFor({ ...IDLE_WALK, status: 'stopped' })).toBeNull();
  });

  it('is pushed with the step it is for, once a step', async () => {
    const fake = held();
    const reads = new ArrivalReads(fake.parts);
    let walker: WalkerProgress = walking(0, ['1/1', '1/2', '1/3']);
    const pushed: WalkProgress[] = [];
    const push = new WalkPush(
      () => walker,
      () => ({ pickUpOwed: false, routeBehind: false, partyShort: null }),
      { walk: (progress) => pushed.push(progress) }
    );
    push.estimateFrom((walk) => reads.estimateFor(walk));
    fake.parts.changed = () => push.estimated();
    push.walked();
    await fake.answer(quiet(['1/2', '1/3']));
    expect(pushed.at(-1)?.estimate?.seconds).toBe(2);
    const before = pushed.length;
    walker = walking(1, ['1/2', '1/3']);
    push.walked();
    expect(pushed).toHaveLength(before + 1);
    expect(pushed.at(-1)?.done).toBe(1);
    expect(pushed.at(-1)?.estimate?.seconds).toBe(1);
  });
});

describe('WalkPace', () => {
  it('is the median of the steps with no hold between them', () => {
    const pace = new WalkPace();
    pace.observe(0, null, 0);
    pace.observe(1, null, 1_000);
    pace.observe(2, null, 2_200);
    // A fight between steps 2 and 3 is left out.
    pace.observe(2, 'fight', 3_000);
    pace.observe(3, null, 30_000);
    pace.observe(4, null, 31_400);
    expect(pace.stepMs).toBe(1_200);
  });

  it('is unknown before two steps', () => {
    const pace = new WalkPace();
    pace.observe(0, null, 0);
    expect(pace.stepMs).toBeNull();
  });
});
