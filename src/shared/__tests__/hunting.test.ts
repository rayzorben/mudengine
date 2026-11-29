import { describe, expect, it } from 'vitest';

import {
  atSpeed,
  type MeasuredRate,
  withMeasured,
  loopExpected,
  spotRate,
  cashFloor,
  huntLoop,
  lapClock,
  refillsOnEntry,
  compareSpots,
  moveDelayMs,
  orderRing,
  respawnSeconds,
  type HuntingConstants,
  type HuntingRoom,
  type HuntingSpot
} from '../hunting';
import { DEFAULT_INTERNAL } from '../internal';

const C: HuntingConstants = atSpeed(DEFAULT_INTERNAL.tuning.hunting, 1);

/*
 * `Room.GetDelayInSeconds`: minutes, except an Arena room and a negative
 * figure are seconds. Then GreaterMUD's regen adds thirty seconds to the
 * elapsed time before comparing (`RegenSlot.cs:33`), so its lairs come back
 * sooner than the column says — measured 18–20s in a `Delay=1` lair.
 */
describe('the respawn clock', () => {
  it('reads minutes on MajorMUD, and thirty seconds sooner on GreaterMUD', () => {
    expect(respawnSeconds(2, 'majormud', C)).toBe(120);
    expect(respawnSeconds(2, 'greatermud', C)).toBe(90);
    expect(respawnSeconds(1, 'greatermud', C)).toBe(30);
  });

  it('reads a negative figure and an arena as seconds', () => {
    expect(respawnSeconds(-45, 'majormud', C)).toBe(45);
    expect(respawnSeconds(45, 'majormud', C, true)).toBe(45);
    expect(respawnSeconds(-10, 'greatermud', C)).toBe(0);
  });

  /* `GameSpeed`: a realm at 5 runs every clock five times as fast, a stated `Delay` with them. */
  it('reads a stated delay at the realm’s speed', () => {
    const fast = atSpeed(DEFAULT_INTERNAL.tuning.hunting, 5);
    expect(fast).toMatchObject({ roundSeconds: 1, restTickSeconds: 3, roomRegenSeconds: 121 / 5 });
    expect(respawnSeconds(2, 'majormud', fast)).toBe(24);
    expect(respawnSeconds(2, 'greatermud', fast)).toBe(18);
  });

  it('states no clock for a room that states none', () => {
    expect(respawnSeconds(null, 'greatermud', C)).toBeNull();
    expect(respawnSeconds(0, 'majormud', C)).toBeNull();
  });

  /*
   * GreaterMUD refills a room with `Delay` 0 at its next regen: the pass for a
   * room stood in (`RegenTickTime`, 121s) and every entry (`Player.cs:782`).
   */
  it('reads a GreaterMUD delay of 0 as the regen pass', () => {
    expect(respawnSeconds(0, 'greatermud', C)).toBe(C.roomRegenSeconds);
  });

  it('puts no clock on a refilling stop, so the lap walks it every time', () => {
    const room = (name: string, number: number, respawnSeconds?: number) => ({
      id: `1/${number}`,
      map: 1,
      room: number,
      name,
      steps: 1,
      ...(respawnSeconds === undefined ? {} : { respawnSeconds })
    });
    const spot = {
      key: 'lair:1:80:',
      mobs: [{ name: 'cave bear' }],
      respawnSeconds: C.roomRegenSeconds,
      walk: [room('Small Cavern', 2156, 0), room('Dungeon, Entrance', 2152, 0)]
    } as unknown as HuntingSpot;
    const loop = huntLoop(spot, (key) => key);
    expect(loop.stops.map((stop) => stop.every)).toEqual([undefined, undefined]);
  });

  it('refills on entry only for a GreaterMUD delay of 0, and only on a lap of two stops or more', () => {
    expect(refillsOnEntry(0, 'greatermud')).toBe(true);
    expect(refillsOnEntry(1, 'greatermud')).toBe(false);
    expect(refillsOnEntry(0, 'majormud')).toBe(false);
    expect(lapClock(121, true, 1)).toBe(121);
    expect(lapClock(121, true, 2)).toBe(0);
    expect(lapClock(121, false, 2)).toBe(121);
  });
});

/*
 * `MoveCommand.cs:40`: `1100 + (Encum / MaxEnc)² × 2000`, floored at 1,000.
 * The two figures are the status line's `Encum:` pair; any other family, or
 * a pack nobody has weighed, prices the measured round rather than a formula
 * the client has not read off that server.
 */
describe('one step of a walk', () => {
  it('is the server’s own movement delay from the pack’s weight on GreaterMUD', () => {
    expect(moveDelayMs(0, 1000, 'greatermud', 1250)).toBe(1100);
    expect(moveDelayMs(500, 1000, 'greatermud', 1250)).toBe(1600);
    expect(moveDelayMs(1000, 1000, 'greatermud', 1250)).toBe(3100);
  });

  it('prices the measured round where the pack or the family is unknown', () => {
    expect(moveDelayMs(null, 1000, 'greatermud', 1250)).toBe(1250);
    expect(moveDelayMs(500, null, 'greatermud', 1250)).toBe(1250);
    expect(moveDelayMs(500, 1000, 'majormud', 1250)).toBe(1250);
    expect(moveDelayMs(500, 1000, null, 1250)).toBe(1250);
  });
});

describe('the ring', () => {
  const room = (id: string, steps: number): HuntingRoom => ({
    id,
    map: 1,
    room: Number(id.split('/')[1]),
    name: id,
    steps
  });
  const rooms = [room('1/1', 5), room('1/2', 6), room('1/3', 9), room('1/4', 7)];
  const measured: Record<string, number> = {
    '1/1|1/2': 1,
    '1/2|1/4': 1,
    '1/4|1/3': 2,
    '1/3|1/1': 4,
    '1/1|1/4': 2,
    '1/2|1/3': 3
  };
  const distance = (a: string, b: string): number | null =>
    measured[`${a}|${b}`] ?? measured[`${b}|${a}`] ?? null;

  it('walks nearest neighbour from the first room and closes on it', () => {
    const { order, ringSteps } = orderRing(rooms, distance);
    expect(order.map((r) => r.id)).toEqual(['1/1', '1/2', '1/4', '1/3']);
    expect(ringSteps(1)).toBe(0);
    expect(ringSteps(2)).toBe(2);
    expect(ringSteps(4)).toBe(1 + 1 + 2 + 4);
  });

  it('prices an unmeasured pair from the two rooms’ distances from the character', () => {
    const { ringSteps } = orderRing([room('1/1', 5), room('1/9', 12)], () => null);
    // Out to the farther and back: |12 − 5| + 2, both ways.
    expect(ringSteps(2)).toBe(18);
  });
});

/** A spot with only its rate set, for the ranking. */
const spot = (key: string, rate: number | null, steps = 3): HuntingSpot => {
  const here: HuntingRoom = { id: '1/1', map: 1, room: 1, name: 'Here', steps };
  return {
    key,
    via: 'lair',
    mobs: [],
    respawnSeconds: 30,
    rooms: [here],
    walk: [here],
    roomCount: 1,
    estimate: {
      expPerHour: rate,
      copperPerHour: null,
      cycleSeconds: null,
      combatSeconds: null,
      restSeconds: null,
      waitSeconds: null,
      roundsPerKill: null,
      trivial: false
    }
  };
};

describe('the order the reader wants', () => {
  it('puts a known rate first, highest first, and an unknown one after, nearest first', () => {
    const ordered = [
      spot('unknown-far', null, 211),
      spot('known-low', 20_000),
      spot('known-high', 100_000),
      spot('unknown-near', null, 6)
    ].sort(compareSpots);
    expect(ordered.map((s) => s.key)).toEqual([
      'known-high',
      'known-low',
      'unknown-near',
      'unknown-far'
    ]);
  });

  /*
   * Todo 64: under a cash floor a spot paying it comes first, then the rest by
   * copper. Soul, level 2: the cave bear pays no coin.
   */
  it('ranks a spot paying the cash floor above more exp', () => {
    const paying = (key: string, exp: number, copper: number): HuntingSpot => {
      const s = spot(key, exp);
      return { ...s, estimate: { ...s.estimate, copperPerHour: copper } };
    };
    const spots = [
      paying('cave bear', 15_000, 0),
      paying('kobold', 5_000, 300),
      paying('rats', 8_000, 40)
    ];
    const floor = cashFloor(spots, 200, 0);
    expect([...spots].sort((a, b) => compareSpots(a, b, floor)).map((s) => s.key)).toEqual([
      'kobold',
      'rats',
      'cave bear'
    ]);
    expect([...spots].sort(compareSpots).map((s) => s.key)).toEqual([
      'cave bear',
      'rats',
      'kobold'
    ]);
  });

  /*
   * Todo 71: a floor nothing paid (14,225 copper an hour, the best ground 5,944)
   * ranked the realm by copper alone, and the cave bear earning 56k an hour
   * fell out of the measured list. Copper counts only within half the best exp.
   */
  it('never trades more than half the best exp for copper', () => {
    const paying = (key: string, exp: number, copper: number): HuntingSpot => {
      const s = spot(key, exp);
      return { ...s, estimate: { ...s.estimate, copperPerHour: copper } };
    };
    const spots = [
      paying('thug', 4_353, 5_944),
      paying('cave bear', 8_935, 1_907),
      paying('azure slime', 7_500, 2_417)
    ];
    const floor = cashFloor(spots, 14_225, 0.5);
    expect(floor.expAtLeast).toBeCloseTo(4_467.5);
    expect([...spots].sort((a, b) => compareSpots(a, b, floor)).map((s) => s.key)).toEqual([
      'azure slime',
      'cave bear',
      'thug'
    ]);
  });
});

describe('what hunting measured', () => {
  const use = {
    level: 5,
    share: 1,
    now: 1_000_000,
    forgetMs: 600_000,
    minutesLeast: 10,
    paceLeast: 0.2,
    paceMost: 10,
    levelsAcross: 3
  };
  const rate = (perHour: number, over: Partial<MeasuredRate> = {}): MeasuredRate => ({
    perHour,
    minutes: 60,
    level: 5,
    at: 900_000,
    ...over
  });

  it('marks a hunted spot with what it paid, and paces the rest by the gap', () => {
    const { spots, pace } = withMeasured(
      [spot('bear', 8_000), spot('thug', 4_000)],
      new Map([['bear', rate(48_000)]]),
      use
    );
    expect(pace).toBe(6);
    expect(spots[0]!.estimate.measured).toEqual({ perHour: 48_000, minutes: 60, at: 900_000 });
    expect(spotRate(spots[0]!)).toBe(48_000);
    expect(spots[1]!.estimate.expPerHour).toBe(24_000);
    expect(spots[1]!.estimate.measured).toBeUndefined();
  });

  // Todo 127: what a run's expected rate rests on.
  it('says an expected rate is measured, paced, or the formula', () => {
    const { spots } = withMeasured(
      [spot('bear', 8_000), spot('thug', 4_000)],
      new Map([['bear', rate(48_000)]]),
      use
    );
    expect(loopExpected(spots[0]!)).toMatchObject({ perHour: 48_000, from: 'measured' });
    expect(loopExpected(spots[1]!)).toMatchObject({ perHour: 24_000, from: 'paced' });
    expect(loopExpected(spot('wolf', 3_000))).toMatchObject({
      perHour: 3_000,
      from: 'formula',
      mob: null
    });
    expect(loopExpected(spot('none', null))).toBeNull();
  });

  it('ignores a measurement at another level, too short, or too old', () => {
    for (const stale of [
      rate(48_000, { level: 4 }),
      rate(48_000, { minutes: 3 }),
      rate(48_000, { at: 0 })
    ]) {
      const { spots, pace } = withMeasured([spot('bear', 8_000)], new Map([['bear', stale]]), use);
      expect(pace).toBeNull();
      expect(spotRate(spots[0]!)).toBe(8_000);
    }
  });

  /* 2026-10-05: Straw-Floored Passage paid 3.3 times its estimate at levels 10, 12 and 14, and was priced bare at each new level. */
  it('carries what a spot paid over its estimate to a level near the one it was measured at', () => {
    const { spots, pace } = withMeasured(
      [spot('passage', 9_000), spot('plateau', 20_000)],
      new Map([
        ['passage', rate(30_000, { level: 4, estimated: 10_000 })],
        ['plateau', rate(13_000, { level: 4, estimated: 20_000 })]
      ]),
      use
    );
    expect(spots[0]!.estimate.expPerHour).toBe(27_000);
    expect(spots[1]!.estimate.expPerHour).toBe(13_000);
    expect(spots[0]!.estimate.measured).toBeUndefined();
    expect(spots[0]!.estimate.modelPerHour).toBe(9_000);
    // Its own rate a level away, which the run's expectation says (todo 127).
    expect(loopExpected(spots[0]!)?.from).toBe('nearby');
    // Nothing measured at level 5: the pace is the levels beside it.
    expect(pace).toBeCloseTo((3 + 0.65) / 2);
  });

  it('carries nothing from a level too far away, or from a rate kept without its estimate', () => {
    for (const far of [rate(30_000, { level: 1, estimated: 10_000 }), rate(30_000, { level: 4 })]) {
      const { spots, pace } = withMeasured(
        [spot('passage', 9_000)],
        new Map([['passage', far]]),
        use
      );
      expect(pace).toBeNull();
      expect(spotRate(spots[0]!)).toBe(9_000);
    }
  });

  it('bounds the pace one strange ground puts on the realm', () => {
    const { pace } = withMeasured([spot('bear', 1_000)], new Map([['bear', rate(1_000_000)]]), use);
    expect(pace).toBe(10);
  });

  /* Todo 48: `Mob.Killed` splits a kill among the party, so an hour measured alone pays a party of two half. */
  it('sets a rate measured at one party size against the party as it is', () => {
    const solo = withMeasured(
      [spot('bear', 8_000)],
      new Map([['bear', rate(48_000, { share: 1 })]]),
      use
    );
    expect(spotRate(solo.spots[0]!)).toBe(48_000);
    const paired = withMeasured(
      [spot('bear', 4_000)],
      new Map([['bear', rate(48_000, { share: 1 })]]),
      { ...use, share: 2 }
    );
    expect(spotRate(paired.spots[0]!)).toBe(24_000);
    expect(paired.pace).toBe(6);
    const measuredInParty = withMeasured(
      [spot('bear', 8_000)],
      new Map([['bear', rate(24_000, { share: 2 })]]),
      use
    );
    expect(spotRate(measuredInParty.spots[0]!)).toBe(48_000);
  });

  it('ranks a hunted spot on what it paid', () => {
    const { spots } = withMeasured(
      [spot('thug', 9_000), spot('bear', 8_000)],
      new Map([
        ['bear', rate(48_000)],
        ['thug', rate(4_000)]
      ]),
      use
    );
    expect([...spots].sort((a, b) => compareSpots(a, b)).map((s) => s.key)).toEqual([
      'bear',
      'thug'
    ]);
  });
});

/*
 * Todo 24, 2026-10-10: the survey priced the Foul Den at 13 damage a room and
 * left out the warrior the sentry calls in. A spawn's joiners are fought
 * after it, at the chance the fight odds roll the call.
 */
