import { describe, expect, it } from 'vitest';

import { worldOf } from './realmFile';
import { DEFAULT_MOVEMENT_CHOICES } from '../../../shared/walkChoices';
import type { NavigationOracle } from '../../../shared/navigation';
import type { Route, WorldRoom } from '../../../shared/world';
import { leg } from '../navigation/plan';
import { planRealmOf } from '../navigation/realm';
import type { RouteOptions, Traveller } from '../Router';
import { WorldGraph } from '../WorldGraph';

/*
 * Todo 145: from inside the Black Wasteland, whose every way in and out is a
 * `go vortex`, a route to the Hazy Swamp planned the token of Silvermere
 * instead of the vortex two rooms away.
 */
describe('a place every way into is a vortex', () => {
  const vortex = (to: string): Record<string, unknown> => ({ say: ['go vortex'], to });
  /** The wasteland (3/1–3/3), the town and swamp outside it, the Pier the token lands on 30 rooms from the swamp, an isle a vortex or a token reaches, and a cellar only a token reaches. */
  const world = () =>
    worldOf(
      [
        { m: 1, r: 1, n: 'Town Square', x: { e: { m: 1, r: 2 } }, cmd: [vortex('3/1')] },
        {
          m: 1,
          r: 2,
          n: 'Road',
          x: { w: { m: 1, r: 1 }, e: { m: 7, r: 1 } },
          cmd: [{ say: ['enter vortex'], to: '5/1' }]
        },
        {
          m: 7,
          r: 1,
          n: 'Hazy Swamp',
          x: { w: { m: 1, r: 2 }, s: { m: 1, r: 79 } },
          cmd: [vortex('3/3')]
        },
        { m: 3, r: 1, n: 'Black Wasteland', x: { e: { m: 3, r: 2 } }, cmd: [vortex('1/1')] },
        { m: 3, r: 2, n: 'Black Wasteland', x: { w: { m: 3, r: 1 }, e: { m: 3, r: 3 } } },
        { m: 3, r: 3, n: 'Black Wasteland', x: { w: { m: 3, r: 2 } }, cmd: [vortex('7/1')] },
        ...Array.from({ length: 30 }, (_, i) => ({
          m: 1,
          r: 50 + i,
          n: i === 0 ? 'Pier' : 'Shore Road',
          x: {
            ...(i > 0 ? { w: { m: 1, r: 49 + i } } : {}),
            e: i === 29 ? { m: 7, r: 1 } : { m: 1, r: 51 + i }
          }
        })),
        { m: 5, r: 1, n: 'Isle', x: {}, cmd: [vortex('1/2')] },
        { m: 6, r: 1, n: 'Cellar', x: {} }
      ],
      {
        v: 40,
        items: [
          { id: 8, n: 'token of Silvermere', type: 0, lands: '1/50', uses: 5 },
          { id: 9, n: 'isle token', type: 0, lands: '5/1', uses: 5 },
          { id: 10, n: 'potion of levitation', type: 0, lands: '6/1', uses: 1 }
        ]
      }
    );

  it('walks out by the vortex from inside, whoever reads the route', () => {
    const graph = world();
    const traveller = { keys: [8], packKnown: true };
    for (const alternatives of [false, true]) {
      const route = graph.route('3/1', '7/1', traveller, { alternatives });
      expect(route.steps.map((step) => step.command)).toEqual(['e', 'e', 'go vortex']);
      expect(route.steps.some((step) => step.invoke !== undefined)).toBe(false);
    }
  });

  it('walks by the vortex rather than spend an item past it', () => {
    const route = world().route('1/1', '5/1', { keys: [9], packKnown: true });
    expect(route.steps.map((step) => step.command)).toEqual(['e', 'enter vortex']);
  });

  /* Issue 29: Do not use vortex or NPP shuts every vortex, and the item is taken instead. */
  it('takes no vortex with noVortex set, out of the wasteland or to the isle', () => {
    const graph = world();
    const out = graph.route('3/1', '7/1', { keys: [8], packKnown: true, noVortex: true });
    expect(out.steps.some((step) => step.command.includes('vortex'))).toBe(false);
    expect(out.steps.map((step) => step.invoke?.name).filter(Boolean)).toEqual([
      'token of Silvermere'
    ]);
    const isle = graph.route('1/1', '5/1', { keys: [9], packKnown: true, noVortex: true });
    expect(isle.steps.map((step) => step.invoke?.name)).toEqual(['isle token']);
  });

  it('uses an item where nothing walks there at all', () => {
    const route = world().route('1/1', '6/1', { keys: [10], packKnown: true });
    expect(route.blocked).toBe(false);
    expect(route.steps.map((step) => step.invoke?.name)).toEqual(['potion of levitation']);
  });
});

/*
 * Todo 145: the route panel offers the fewest moves beside any plan that
 * takes more (`Route.direct`; a fifth longer from 2026-10-15, every time from
 * the user, 2026-10-23).
 */
describe('the most direct way', () => {
  /** From 1/1, `short` steps east through a scalding pool, or `long` steps south round it. */
  const fork = (short: number, long: number) => {
    const chain = (map: number, count: number, name: (i: number) => string) =>
      Array.from({ length: count - 1 }, (_, i) => ({
        m: map,
        r: i + 1,
        n: name(i),
        x: { e: i === count - 2 ? { m: 1, r: 2 } : { m: map, r: i + 2 } }
      }));
    return worldOf([
      { m: 1, r: 1, n: 'Fork', x: { e: { m: 2, r: 1 }, s: { m: 4, r: 1 } } },
      ...chain(2, short, (i) => (i === 0 ? 'Scalding Pool' : 'Hot Path')),
      ...chain(4, long, () => 'Long Way'),
      { m: 1, r: 2, n: 'Goal', x: {} }
    ]);
  };
  // A fifth of the bar: 50 steps' worth, so the plan goes round.
  const hazard = (room: WorldRoom): number | null => (room.name === 'Scalding Pool' ? 0.2 : null);
  // Another way priced as the plan, so it re-finds the plan and the direct way is the one offered.
  const prices = { ...DEFAULT_MOVEMENT_CHOICES, anotherWayPenalty: 1 };

  it('is offered beside a plan one move longer, with what it walks through', () => {
    const route = fork(100, 101).route('1/1', '1/2', { hazard, prices }, { alternatives: true });
    expect(route.steps).toHaveLength(101);
    expect(route.direct?.steps).toHaveLength(100);
    expect(route.direct?.steps[0]?.hazard).toBeGreaterThan(0);
  });

  it('is not the plan again', () => {
    const plain = fork(100, 121).route('1/1', '1/2', {}, { alternatives: true });
    expect(plain.steps).toHaveLength(100);
    expect(plain.direct).toBeUndefined();
  });

  it('is offered in place of another way with the same steps', () => {
    const route = fork(100, 121).route('1/1', '1/2', { hazard }, { alternatives: true });
    // Positive control: the plan goes round, and the other way is the direct one.
    expect(route.steps).toHaveLength(121);
    expect(route.direct?.steps).toHaveLength(100);
    expect(route.another).toBeUndefined();
  });

  it('is not looked for on a walk nobody reads', () => {
    const walked = fork(100, 121).route('1/1', '1/2', { hazard, prices });
    expect(walked.steps).toHaveLength(121);
    expect(walked.direct).toBeUndefined();
  });

  it('walks a door the character cannot force as no way', () => {
    const graph = worldOf([
      {
        m: 1,
        r: 1,
        n: 'Fork',
        x: { e: { m: 1, r: 3, i: 'Door [1000 picklocks/strength]' }, s: { m: 4, r: 1 } }
      },
      { m: 1, r: 3, n: 'Vault', x: { e: { m: 1, r: 2 } } },
      ...Array.from({ length: 4 }, (_, i) => ({
        m: 4,
        r: i + 1,
        n: 'Long Way',
        x: { e: i === 3 ? { m: 1, r: 2 } : { m: 4, r: i + 2 } }
      })),
      { m: 1, r: 2, n: 'Goal', x: {} }
    ]);
    const route = graph.route('1/1', '1/2', { strength: 0, pickSkill: 0 }, { alternatives: true });
    // Positive control: the door is two moves and the plan's five go round it.
    expect(route.steps).toHaveLength(5);
    expect(route.direct).toBeUndefined();
  });

  /*
   * Festus, 2026-12-11: the most direct way from Harbor Square to the Hidden
   * Camp went into the Kingsport gaol and said `bribe guard`, 11,111,100
   * copper and 200 ticks in a cell, because the wait counted as one move.
   */
  describe('past a passage that is waited out', () => {
    /** A cell whose `bribe guard` lands at the goal after `ticks`, or `long` moves round. */
    const gaol = (ticks: number, long: number) =>
      worldOf(
        [
          {
            m: 1,
            r: 1,
            n: 'Cell',
            x: { s: { m: 4, r: 1 } },
            cmd: [
              {
                say: ['bribe guard'],
                landings: [{ to: '1/2', chance: 1, waits: { in: ['1/1'], ticks } }]
              }
            ]
          },
          ...Array.from({ length: long - 1 }, (_, i) => ({
            m: 4,
            r: i + 1,
            n: 'Long Way',
            x: { e: i === long - 2 ? { m: 1, r: 2 } : { m: 4, r: i + 2 } }
          })),
          { m: 1, r: 2, n: 'Goal', x: {} }
        ],
        { v: 73 }
      );
    const fewest = (ticks: number) => gaol(ticks, 20).route('1/1', '1/2', {}, { fewest: Infinity });

    it('counts the wait as the moves it would have walked', () => {
      // Positive control: a wait of two ticks is four moves or so, and the command is the way.
      expect(fewest(2).steps.map((step) => step.command)).toEqual(['bribe guard']);
      expect(fewest(200).steps).toHaveLength(20);
      expect(fewest(200).steps.some((step) => step.command === 'bribe guard')).toBe(false);
    });

    it('is not offered beside the plan that walks round', () => {
      const route = gaol(200, 20).route('1/1', '1/2', {}, { alternatives: true });
      expect(route.steps).toHaveLength(20);
      expect(route.direct).toBeUndefined();
    });
  });

  /* The plan's own passage counts the same, or a shorter way to the same ship is never offered. */
  it('is offered beside a plan that waits out the same passage', () => {
    const chain = (map: number, count: number, name: string) =>
      Array.from({ length: count }, (_, i) => ({
        m: map,
        r: i + 1,
        n: name,
        x: { e: i === count - 1 ? { m: 1, r: 3 } : { m: map, r: i + 2 } }
      }));
    const sail = {
      say: ['sail'],
      landings: [{ to: '1/2', chance: 1, waits: { in: ['1/3'], ticks: 100 } }]
    };
    const graph = worldOf(
      [
        { m: 1, r: 1, n: 'Fork', x: { e: { m: 2, r: 1 }, s: { m: 4, r: 1 } } },
        ...chain(2, 4, 'Scalding Pool'),
        ...chain(4, 9, 'Long Way'),
        { m: 1, r: 3, n: 'Dock', x: {}, cmd: [sail] },
        { m: 1, r: 2, n: 'Goal', x: {} }
      ],
      { v: 73 }
    );
    const hazard = (room: WorldRoom): number | null => (room.name === 'Scalding Pool' ? 0.2 : null);
    const prices = { ...DEFAULT_MOVEMENT_CHOICES, anotherWayPenalty: 1 };
    const route = graph.route('1/1', '1/2', { hazard, prices }, { alternatives: true });
    // Positive control: the plan goes the long way to the dock and sails.
    expect(route.steps).toHaveLength(11);
    expect(route.steps.at(-1)?.command).toBe('sail');
    expect(route.direct?.steps).toHaveLength(6);
  });

  it('does not bribe the Kingsport gaol guard on the way to the Hidden Camp', () => {
    const paradigm = WorldGraph.load('resources/world/paradigm.jsonl.gz');
    // Positive control: the cell's command is still a way, waited out for 200 ticks.
    const cell = paradigm.byId('14/1332');
    expect(cell?.commands?.[0]?.landings?.[0]?.waits?.ticks).toBe(200);
    const rich = { level: 61, strength: 200, wealth: 273_490_100, purse: 273_490_100 };
    const way = paradigm.route('14/1091', '14/9079', rich, { fewest: Infinity });
    expect(way.blocked).toBe(false);
    expect(way.steps.some((step) => step.command === 'bribe guard')).toBe(false);
  });
});

/*
 * Issue 20, 2026-12-18: Silvermere to Dreary Village planned 59 steps by
 * `go vortex`, offered 83 by the other `go vortex`, and never the 386-step
 * walk, which drops down a `go hole`. A plan that takes a portal carries the
 * way round it, its keys and items fetched first (issue 29).
 */
describe('the way around the portal', () => {
  const oracle: NavigationOracle = {
    fight: () => ({ kind: 'win', survives: 1 }),
    affords: () => true
  };
  /** The route panel's read of a trip. */
  const read = (
    graph: WorldGraph,
    from: string,
    to: string,
    traveller: Traveller = {},
    options: RouteOptions = { alternatives: true }
  ): Route => leg(planRealmOf(graph), oracle, from, to, traveller, options);

  /** A town with two vortexes to the swamp, and a road there past a hole. */
  const world = () =>
    worldOf([
      {
        m: 1,
        r: 1,
        n: 'Town Square',
        x: { e: { m: 4, r: 1 }, w: { m: 1, r: 2 } },
        cmd: [{ say: ['go vortex'], to: '7/1' }]
      },
      {
        m: 1,
        r: 2,
        n: 'Alley',
        x: { e: { m: 1, r: 1 } },
        cmd: [{ say: ['go vortex'], to: '7/1' }]
      },
      ...Array.from({ length: 30 }, (_, i) => ({
        m: 4,
        r: i + 1,
        n: 'Long Road',
        x: i === 29 ? {} : { e: { m: 4, r: i + 2 } },
        ...(i === 29 ? { cmd: [{ say: ['go hole'], to: '7/1' }] } : {})
      })),
      { m: 7, r: 1, n: 'Hazy Swamp', x: {} }
    ]);
  const commands = (route: Route | undefined) => route?.steps.map((step) => step.command) ?? [];

  it('is offered beside a plan through the vortex, however long, down any other portal', () => {
    const route = read(world(), '1/1', '7/1');
    // Positive control: the plan is the vortex.
    expect(commands(route)).toEqual(['go vortex']);
    expect(route.roundPortal?.steps).toHaveLength(31);
    expect(route.roundPortal?.portalsShut).toEqual({ kind: 'vortex' });
    expect(commands(route.roundPortal).at(-1)).toBe('go hole');
    expect(commands(route.roundPortal)).not.toContain('go vortex');
  });

  it('is not looked for on the read the panel opens on, or on a walk nobody reads', () => {
    const graph = world();
    const first = read(graph, '1/1', '7/1', {}, { alternatives: true, first: true });
    // Positive control: the same plan, by the vortex.
    expect(commands(first)).toEqual(['go vortex']);
    expect(first.roundPortal).toBeUndefined();
    expect(read(graph, '1/1', '7/1', {}, {}).roundPortal).toBeUndefined();
  });

  it('is absent where nothing else arrives, and on a plan that takes no portal', () => {
    const route = read(world(), '4/1', '7/1');
    // The plan's one portal is the hole, and nothing else arrives.
    expect(commands(route).at(-1)).toBe('go hole');
    expect(route.roundPortal).toBeUndefined();
    const walked = read(world(), '4/1', '4/30');
    expect(walked.steps).toHaveLength(29);
    expect(walked.roundPortal).toBeUndefined();
  });

  it('is not looked for beside a sys go, which is no portal in the room', () => {
    const sysGo = [{ command: 'sys go swamp', map: 7, room: 1 }];
    const route = read(world(), '4/1', '7/1', { sysGo });
    // Positive control: the plan is the sys go, a portal step.
    expect(commands(route)).toEqual(['sys go swamp']);
    expect(route.steps[0]?.direction).toBe('portal');
    expect(route.roundPortal).toBeUndefined();
  });

  it('walks back out of a room whose own way on is a vortex, and is absent where only a vortex arrives', () => {
    const route = read(world(), '1/2', '7/1');
    expect(commands(route)).toEqual(['go vortex']);
    expect(route.roundPortal?.steps).toHaveLength(32);
    const isle = worldOf([
      { m: 1, r: 1, n: 'Isle', x: {}, cmd: [{ say: ['go vortex'], to: '7/1' }] },
      { m: 7, r: 1, n: 'Hazy Swamp', x: {} }
    ]);
    const island = read(isle, '1/1', '7/1');
    expect(commands(island)).toEqual(['go vortex']);
    expect(island.roundPortal).toBeUndefined();
  });

  it('is not offered where the way around is walled', () => {
    const gated = worldOf([
      {
        m: 1,
        r: 1,
        n: 'Town Square',
        x: { e: { m: 4, r: 1, i: 'Door [50 picklocks/strength]' } },
        cmd: [{ say: ['go vortex'], to: '7/1' }]
      },
      ...Array.from({ length: 20 }, (_, i) => ({
        m: 4,
        r: i + 1,
        n: 'Long Road',
        x: { e: i === 19 ? { m: 7, r: 1 } : { m: 4, r: i + 2 } }
      })),
      { m: 7, r: 1, n: 'Hazy Swamp', x: {} }
    ]);
    // Positive control: a character who can force the door is offered the road.
    const strong = read(gated, '1/1', '7/1', { strength: 200, pickSkill: 200 });
    expect(commands(strong)).toEqual(['go vortex']);
    expect(strong.roundPortal?.steps).toHaveLength(21);
    const weak = read(gated, '1/1', '7/1', { strength: 0, pickSkill: 0 });
    expect(commands(weak)).toEqual(['go vortex']);
    expect(weak.roundPortal).toBeUndefined();
  });

  /*
   * Issue 29, 2026-12-24 UTC: from Dhelvanen (7/1008) to the Dark-Elf City the
   * panel offered two ways, both by the vortex and the Negative Power Plane.
   * The walk through the Fungus Forest wants the gnome commander's bloodstone
   * orb and the gate key, and a way behind an item the pack lacks was thrown
   * away. From Silvermere a jump off the bridge was offered instead, priced as
   * walking on from the river by the vortex.
   */
  describe.each(['majormud', 'paradigm'])('to the Dark-Elf City on %s', (realm) => {
    const graph = WorldGraph.load(`resources/world/${realm}.jsonl.gz`);
    const walker = (keys: number[]): Traveller => ({
      level: 45,
      strength: 80,
      pickSkill: 0,
      keys,
      packKnown: true,
      wealth: 1_000_000,
      purse: 1_000_000,
      shareOfHealth: (points) => points / 300
    });
    const CITY = '8/559';

    it.each([
      ['Dhelvanen', '7/1008'],
      ['Silvermere', '1/1']
    ])('fetches the orb and the gate key from %s and takes no vortex', (_name, from) => {
      const route = read(graph, from, CITY, walker([]));
      // Positive control: the plan is by the vortex and the plane.
      expect(commands(route)).toContain('go vortex');
      expect(commands(route)).toContain('go portal');
      const round = route.roundPortal;
      expect(round?.needs?.map((item) => item.name)).toEqual(['bloodstone orb', 'gate key']);
      expect(round?.steps.at(-1)?.to).toBe(CITY);
      expect(commands(round)).not.toContain('go vortex');
      expect(commands(round)).not.toContain('go portal');
      expect(commands(round)).not.toContain('jump west');
    });

    it('fetches only the gate key with the orb in the pack', () => {
      const round = read(graph, '7/1008', CITY, walker([807])).roundPortal;
      expect(round?.needs?.map((item) => item.name)).toEqual(['gate key']);
    });

    /* *Do Not Use Vortex or NPP* on: the walk that fetches is the way the panel opens on. */
    it.each([
      ['Dhelvanen', '7/1008'],
      ['Silvermere', '1/1']
    ])('is the one way from %s with the vortex turned off', (_name, from) => {
      const route = read(graph, from, CITY, { ...walker([]), noVortex: true });
      expect(route.unlocks?.needs?.map((item) => item.name)).toEqual([
        'bloodstone orb',
        'gate key'
      ]);
      for (const way of [route, route.unlocks, route.direct, route.another, route.roundPortal]) {
        expect(commands(way)).not.toContain('go vortex');
        expect(commands(way)).not.toContain('jump west');
      }
    });

    it('prices a jump in the river by no vortex that is shut', () => {
      const jump = { command: 'jump west', from: '1/178' };
      const open = graph.route('1/178', CITY, walker([]));
      const shut = graph.route('1/178', CITY, { ...walker([]), noVortex: true });
      // Positive control: the city is a walk away by the vortex.
      expect(open.blocked).toBe(false);
      expect(shut.steps[0]).not.toMatchObject(jump);
    });
  });
});
