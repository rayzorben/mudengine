import { describe, expect, it } from 'vitest';

import {
  arrivalLeft,
  estimateArrival,
  type ArrivalFigures,
  type RoomMonster,
  type RoomOnTheWay,
  type StretchKind
} from '../arrival';

const SHARES = {
  roundsLikely: 1,
  roundsLow: 0.5,
  unknownRounds: { low: 2, likely: 4, high: 8 },
  arrivalRounds: 0,
  joinSteps: 3
};

const figures = (over: Partial<ArrivalFigures> = {}): ArrivalFigures => ({
  stepMs: 1000,
  roundSeconds: 5,
  fights: true,
  fightMs: new Map(),
  health: null,
  shares: SHARES,
  ...over
});

const road = (id: string, name: string): RoomOnTheWay => ({ room: id, name, monsters: [] });

const monster = (name: string, over: Partial<RoomMonster> = {}): RoomMonster => ({
  name,
  count: { low: 1, likely: 1, high: 1 },
  rounds: 2,
  cost: 10,
  ...over
});

const lair = (id: string, name: string, monsters: RoomMonster[]): RoomOnTheWay => ({
  room: id,
  name,
  monsters
});

/** The seconds of every stretch of one kind. */
const secondsOf = (estimate: ReturnType<typeof estimateArrival>, kind: StretchKind): number =>
  estimate.stretches
    .filter((stretch) => stretch.kind === kind)
    .reduce((sum, stretch) => sum + stretch.seconds, 0);

describe('estimateArrival', () => {
  it('times a quiet road by its steps alone', () => {
    const rooms = ['1/1', '1/2', '1/3'].map((id) => road(id, 'Main Street'));
    const estimate = estimateArrival(rooms, null, figures());
    expect(estimate.seconds).toBe(3);
    expect(estimate.stretches).toHaveLength(1);
    expect(estimate.stretches[0]).toMatchObject({ kind: 'run', name: 'Main Street', steps: 3 });
  });

  it('counts a lair by its rounds, and splits the road where the kind or the area changes', () => {
    const rooms = [
      road('1/1', 'Darkwood Forest, Main Road'),
      lair('1/2', 'Darkwood Forest, Deep', [monster('orc rogue')]),
      lair('1/3', 'Darkwood Forest, Deep', [monster('orc rogue')]),
      ...['1/4', '1/5', '1/6'].map((id) => road(id, 'Miner’s Road'))
    ];
    const estimate = estimateArrival(rooms, null, figures());
    // 6 steps, and two kills of 2 rounds at 5 s.
    expect(estimate.seconds).toBe(6 + 20);
    // The quiet step before the first fight keeps its own stretch.
    expect(estimate.stretches.map((stretch) => stretch.kind)).toEqual(['run', 'fight', 'run']);
    expect(estimate.stretches[1]).toMatchObject({
      name: 'Darkwood Forest',
      lairs: 2,
      steps: 2,
      rounds: 4,
      monsters: [{ name: 'orc rogue', count: 2 }]
    });
  });

  it('keeps a long quiet run its own stretch, and folds a short one between fights in', () => {
    const rooms = [
      ...['1/1', '1/2', '1/3'].map((id) => road(id, 'Darkwood Forest, Main Road')),
      lair('1/4', 'Darkwood Forest, Deep', [monster('orc rogue')]),
      road('1/5', 'Darkwood Forest, Deep'),
      lair('1/6', 'Darkwood Forest, Glade', [monster('grey wolf')])
    ];
    const estimate = estimateArrival(rooms, null, figures());
    expect(estimate.stretches.map((stretch) => [stretch.kind, stretch.steps])).toEqual([
      ['run', 3],
      ['fight', 3]
    ]);
  });

  it('gives a corner room the area of the road before it', () => {
    const rooms = [
      road('1/1', 'Silver Street'),
      road('1/2', 'Intersection of Silver St. & Brass St.'),
      road('1/3', 'Silver Street')
    ];
    const estimate = estimateArrival(rooms, null, figures());
    expect(estimate.stretches).toHaveLength(1);
  });

  it('takes the fight record before the rounds', () => {
    const rooms = [lair('1/2', 'Den', [monster('orc rogue')])];
    const timed = figures({ fightMs: new Map([['orc rogue', 30_000]]) });
    const estimate = estimateArrival(rooms, null, timed);
    expect(estimate.seconds).toBe(31);
    expect(estimate.low).toBe(31);
    expect(estimate.high).toBe(31);
  });

  it('counts a monster nothing can time at the unknown rounds, and says so', () => {
    const rooms = [lair('1/2', 'Den', [monster('cave lurker', { rounds: null })])];
    const estimate = estimateArrival(rooms, null, figures());
    expect(estimate.seconds).toBe(1 + 20);
    expect(estimate.low).toBe(1 + 10);
    expect(estimate.high).toBe(1 + 40);
    expect(estimate.stretches[0]?.unweighed).toBe(1);
  });

  it('runs past every lair with combat off', () => {
    const rooms = [lair('1/2', 'Den', [monster('orc rogue')])];
    const estimate = estimateArrival(rooms, null, figures({ fights: false }));
    expect(estimate.seconds).toBe(1);
    expect(estimate.stretches[0]?.kind).toBe('run');
  });

  it('rests where the fights take the health under the floor, up to the rest-to share', () => {
    const rooms = [lair('1/2', 'Den', [monster('orc rogue', { cost: 50 })]), road('1/3', 'Den')];
    const health = { hp: 100, hpMax: 100, restBelow: 0.6, restTo: 0.9, perSecond: 2 };
    const estimate = estimateArrival(rooms, null, figures({ health }));
    const rest = estimate.stretches.find((stretch) => stretch.kind === 'rest');
    expect(rest?.health).toEqual({ from: 0.5, to: 0.9 });
    expect(secondsOf(estimate, 'rest')).toBe(20);
  });

  it('sits a walk that sets out under the floor down first', () => {
    const health = { hp: 30, hpMax: 100, restBelow: 0.5, restTo: 0.5, perSecond: 1 };
    const estimate = estimateArrival([road('1/1', 'Den')], null, figures({ health }));
    expect(estimate.stretches[0]).toMatchObject({ kind: 'rest', seconds: 20 });
  });

  it('counts no rest where the regeneration is unknown', () => {
    const rooms = [lair('1/2', 'Den', [monster('orc rogue', { cost: 90 })])];
    const health = { hp: 100, hpMax: 100, restBelow: 0.6, restTo: 0.9, perSecond: null };
    expect(secondsOf(estimateArrival(rooms, null, figures({ health })), 'rest')).toBe(0);
  });

  it('counts the fight the walk stands in, with no step', () => {
    const here = lair('1/1', 'Den', [monster('orc rogue')]);
    const estimate = estimateArrival([], here, figures());
    expect(estimate.seconds).toBe(10);
    expect(estimate.stretches[0]).toMatchObject({ kind: 'fight', steps: 0 });
  });
});

describe('arrivalLeft', () => {
  it('takes the time gone off the totals and the stretch being walked, never below nothing', () => {
    const rooms = [road('1/1', 'A'), lair('1/2', 'B', [monster('rat')])];
    const estimate = { madeAt: 1_000, ...estimateArrival(rooms, null, figures()) };
    const left = arrivalLeft(estimate, 3_000);
    expect(left.seconds).toBe(estimate.seconds - 2);
    expect(left.stretches[0]?.seconds).toBe(0);
    expect(left.stretches[1]?.seconds).toBe(estimate.stretches[1]?.seconds);
  });
});
