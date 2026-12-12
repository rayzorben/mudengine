import { describe, expect, it } from 'vitest';

import { areaWord } from '@shared/areas';
import {
  areasBetween,
  areasOf,
  factsOf,
  healthAlong,
  openingWay,
  runDeathAlong,
  sameOpening,
  waysOf,
  wayRoute
} from '../routeViews';
import { lairGrade } from '../route';
import type { Route, RouteStep } from '@shared/world';

let room = 0;
const step = (name: string, over: Partial<RouteStep> = {}): RouteStep => {
  room += 1;
  return {
    from: `1/${room}`,
    to: `1/${room + 1}`,
    direction: 'e',
    command: 'e',
    name,
    requirement: null,
    dark: false,
    ...over
  };
};
const route = (steps: RouteStep[], over: Partial<Route> = {}): Route => ({
  steps,
  cost: steps.length,
  blocked: false,
  ...over
});

describe('a room name says where it is', () => {
  it('reads the part before the comma, and leaves a corner to its street', () => {
    expect(areaWord('Darkwood Forest, Main Road')).toBe('Darkwood Forest');
    expect(areaWord('Silver Street')).toBe('Silver Street');
    expect(areaWord('Intersection of Silver St. & Brass St.')).toBeNull();
  });
});

/*
 * Temple Healer to the Refuse Pit on Paradigm, in the shape its names take: a
 * square between two streets, a gate, a forest, a cave.
 */
describe('a way split into legs by area', () => {
  const names = [
    'Sovereign Street, Northern End',
    'Town Square',
    'Silver Street',
    'Intersection of Silver St. & Brass St.',
    'Silver Street',
    'Silver Street',
    'Silver Street, Eastern End',
    'Town Gates',
    'Main Road, Silvermere Gates',
    'Main Road',
    'Main Road',
    'Main Road, Forest Entry',
    'Darkwood Forest, Main Road',
    'Darkwood Forest',
    'Darkwood Forest',
    'Huge Cave, Entrance',
    'Huge Cave, Tunnel',
    'Huge Cave, Refuse Pit'
  ];
  const legs = areasOf(names.map((name) => step(name)));

  it('makes a leg of each area, a square and a gate joining the street beside them', () => {
    expect(legs.map((leg) => leg.name)).toEqual([
      'Silver Street',
      'Main Road',
      'Darkwood Forest',
      'Huge Cave'
    ]);
  });

  it('covers every step once, in order', () => {
    expect(legs[0]!.from).toBe(0);
    legs.slice(1).forEach((leg, index) => expect(leg.from).toBe(legs[index]!.to + 1));
    expect(legs.at(-1)!.to).toBe(names.length - 1);
  });

  it('ends a leg wherever the way stops for something, and still covers every step', () => {
    const steps = names.map((name) => step(name));
    // Ten steps in, mid Main Road: no leg runs across it, and the two rooms
    // of road left either side join the leg beside them, as a short run does.
    const cut = areasBetween(steps, [10, 10, 0, names.length]);
    expect(cut.map((leg) => [leg.name, leg.from, leg.to])).toEqual([
      ['Silver Street', 0, 9],
      ['Darkwood Forest', 10, 14],
      ['Huge Cave', 15, 17]
    ]);
    expect(areasBetween(steps, [])).toEqual(legs);
  });
});

describe('the way a plan opens on', () => {
  const keyed = route([step('Dock'), step('River')], { needs: [{ id: 690, name: 'log raft' }] });
  const refused = (over: Partial<Route> = {}): Route => route([], { blocked: true, ...over });

  it('is the way that fetches first where the plan is refused for its items', () => {
    expect(openingWay(refused({ unlocks: keyed }))).toBe('keyed');
  });

  it('is the plan where it walks, where nothing opens it, and before there is one', () => {
    expect(openingWay(route([step('Dock')], { unlocks: keyed }))).toBe('plan');
    expect(openingWay(refused())).toBe('plan');
    expect(openingWay(refused({ unlocks: refused() }))).toBe('plan');
    expect(openingWay(null)).toBe('plan');
  });

  /* The user, 2026-12-10: the fewest moves is shown first, and the priced ways are alternatives. */
  describe('where main planned a most direct way', () => {
    const direct = route([step('Gate')], { fewest: true });
    const long = [step('Road'), step('Road'), step('Road')];

    it('is that way, beside a plan that walks and beside one that is refused', () => {
      expect(openingWay(route(long, { direct }))).toBe('direct');
      expect(openingWay(refused({ unlocks: keyed, direct }))).toBe('direct');
    });

    it('is that way where it fetches a key first', () => {
      const fetching = route([step('Shop'), step('Gate')], {
        fewest: true,
        needs: [{ id: 1, name: 'bone key' }]
      });
      expect(openingWay(route(long, { direct: fetching }))).toBe('direct');
    });

    it('is that way where it crosses something kept out of that the plan does not', () => {
      const through = route([step('Vortex', { keptOut: 'vortex' })], { fewest: true });
      expect(openingWay(route(long, { direct: through }))).toBe('direct');
    });

    it('is that way while the way through and the way round are still to choose between', () => {
      const choice = { words: ['vortex'], round: route(long) };
      expect(openingWay(route(long, { direct, keptOut: choice }))).toBe('direct');
    });

    it('is not a refused or empty way', () => {
      expect(openingWay(route(long, { direct: refused() }))).toBe('plan');
      expect(openingWay(route(long, { direct: route([]) }))).toBe('plan');
    });
  });
});

/* The user, 2026-12-11: the way round is one of the ways, and nothing is asked. */
describe('the way round what the plan crosses', () => {
  const long = [step('Road'), step('Road'), step('Road')];
  const keyed = route(long);

  it('is one of the ways where it walks, fetching first where it must', () => {
    const round = route(long);
    const plan = route(long, { keptOut: { words: ['vortex'], round } });
    expect(waysOf(plan).map(({ way }) => way)).toEqual(['plan', 'keptOut']);
    expect(wayRoute(plan, 'keptOut')).toBe(round);
    const locked = route([], { blocked: true, unlocks: keyed });
    expect(
      wayRoute(route(long, { keptOut: { words: ['vortex'], round: locked } }), 'keptOut')
    ).toBe(keyed);
  });

  it('is not one where it is refused', () => {
    const refused = route([], { blocked: true });
    const plan = route(long, { keptOut: { words: ['vortex'], round: refused } });
    expect(waysOf(plan).map(({ way }) => way)).toEqual(['plan']);
  });
});

describe('what a leg holds', () => {
  it('counts the lairs and names the worst, the room spells and each gate', () => {
    const facts = factsOf([
      step('Main Road', { lair: true, danger: 0.08 }),
      step('Main Road', { lair: true, danger: 0.49 }),
      step('Main Road', { hazard: 0.02 }),
      step('Main Road', {
        requirement: { kind: 'toll', raw: 'Toll: 5' } as RouteStep['requirement'],
        obstacle: { label: 'toll 5 gold' } as RouteStep['obstacle']
      }),
      step('Main Road', { direction: 'se', command: 'se' })
    ]);
    expect(facts).toMatchObject({
      lairs: 2,
      worst: 0.49,
      deadly: false,
      spells: 1,
      gates: ['toll 5 gold'],
      heading: 'e'
    });
  });
});

describe('the ways the panel can show', () => {
  it('lists the plan first and every walkable way once', () => {
    const direct = route([step('Direct')]);
    const blocked = route([step('Shut')], { blocked: true });
    const plan = route([step('Plan')], { direct, otherWay: blocked });
    expect(waysOf(plan).map(({ way }) => way)).toEqual(['plan', 'direct']);
    expect(wayRoute(plan, 'direct')).toBe(direct);
    expect(wayRoute(plan, 'another')).toBe(plan);
  });
});

describe('the health a way is expected to leave', () => {
  const steps = [
    step('Darkwood Forest', { hazard: 0.02 }),
    step('Crystal Lake', { lair: true, danger: 0.6, runDeath: 0.1 }),
    step('Crystal Lake', { lair: true, danger: 0.6, runDeath: 0.1 }),
    step('Crystal Lake', { lair: true, danger: 1.7, runDeath: 0.2 })
  ];

  it('walking, takes each lair and rests to full under half', () => {
    const walking = healthAlong(steps, false);
    expect(walking.map((point) => Math.round(point.share * 100))).toEqual([98, 38, 40, -70]);
    expect(walking.map((point) => point.rested)).toEqual([false, false, true, true]);
  });

  it('running, takes only the room spells, and adds up the chance of dying', () => {
    expect(healthAlong(steps, true).map((point) => Math.round(point.share * 100))).toEqual([
      98, 98, 98, 98
    ]);
    const dying = runDeathAlong(steps);
    expect(Math.round(dying.chance * 1000)).toBe(352);
    expect(dying.unweighed).toBe(0);
  });

  it('counts a lair with no run figure as not weighed, never as a safe pass', () => {
    const dying = runDeathAlong([...steps, step('Huge Cave', { lair: true })]);
    expect(Math.round(dying.chance * 1000)).toBe(352);
    expect(dying.unweighed).toBe(1);
  });
});

describe('how a lair is graded', () => {
  it('is deadly only where main said so, and unknown where nothing was weighed', () => {
    expect(lairGrade(step('Crystal Lake', { lair: true, danger: 1.7 }))).toBe('heavy');
    expect(lairGrade(step('Crystal Lake', { lair: true, danger: 1.7, deadly: true }))).toBe(
      'deadly'
    );
    expect(lairGrade(step('Main Road', { lair: true, danger: 0.08 }))).toBe('light');
    expect(lairGrade(step('Huge Cave', { lair: true, lairUnweighed: true }))).toBeNull();
  });

  it('keeps a lair nobody weighed out of the worst and in its own count', () => {
    const facts = factsOf([
      step('Huge Cave', { lair: true, lairUnweighed: true }),
      // Priced for the run past it, with no figure for the fight.
      step('Huge Cave', { lair: true, runDeath: 0.1 })
    ]);
    expect(facts).toMatchObject({ lairs: 0, unweighed: 2, worst: null });
  });

  it('counts rooms of wanderers nobody fought beside the run chance', () => {
    expect(runDeathAlong([step('Road', { wanderersUnweighed: true })])).toEqual({
      chance: 0,
      unweighed: 0,
      wanderers: 1
    });
  });
});

describe('two reads of one plan', () => {
  const way = (...names: string[]): Route => ({
    steps: names.map((name) => step(name)),
    cost: names.length,
    blocked: false
  });

  it('open the same where the plan and the most direct way walk the same steps', () => {
    const plan = way('Pier', 'Shore Road');
    const direct = way('Black Wasteland');
    const first: Route = { ...plan, direct };
    // The whole read carries more ways and the same two.
    const whole: Route = { ...plan, direct, another: way('Low Road'), keysWeighed: true };
    expect(sameOpening(first, whole)).toBe(true);
    expect(sameOpening(plan, { ...plan })).toBe(true);
  });

  it('differ where either way moved, or the plan was refused since', () => {
    const plan = way('Pier', 'Shore Road');
    const direct = way('Black Wasteland');
    const first: Route = { ...plan, direct };
    expect(sameOpening(first, { ...way('Pier', 'Low Road'), direct })).toBe(false);
    expect(sameOpening(first, { ...plan, direct: way('Hazy Swamp') })).toBe(false);
    expect(sameOpening(first, plan)).toBe(false);
    expect(sameOpening(first, { ...first, blocked: true })).toBe(false);
    // The way round what is kept out of, and a refused plan's way through fetched items.
    const kept = (round: Route): Route =>
      ({ ...first, keptOut: { words: ['vortex'], round } }) as unknown as Route;
    expect(sameOpening(kept(way('Shore Road')), kept(way('Low Road')))).toBe(false);
    const refused = (unlocks: Route): Route => ({ ...plan, blocked: true, unlocks });
    expect(sameOpening(refused(direct), refused(way('Hazy Swamp')))).toBe(false);
    expect(sameOpening(refused(direct), refused(direct))).toBe(true);
    // A walkable plan gains its way through keys on the whole read, and opens the same.
    expect(sameOpening(first, { ...first, unlocks: way('Vault') })).toBe(true);
  });
});
