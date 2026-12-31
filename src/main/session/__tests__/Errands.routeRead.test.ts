import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { Errands, type ErrandsParts, type ErrandsSession } from '../Errands';
import {
  lairFight,
  lairFightId,
  mobFightId,
  tableOdds,
  type OddsReaders,
  type OddsTable
} from '../../world/oddsTable';
import { planRouteRead } from '../../world/routeRead';
import { mobRowName } from '../../world/rowNames';
import type { RouteOptions } from '../../world/WorldGraph';
import { WorldGraph } from '../../world/WorldGraph';
import { worldOf } from '../../world/__tests__/realmFile';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { EMPTY_CHARACTER, standingOf, type CharacterState } from '../../../shared/character';
import { NO_LORE } from '../../../shared/lore';
import { SPAWNS_VERSION, type LearnedSpawns } from '../../../shared/spawns';
import { oddsOwed, type Odds, type Survival } from '../../../shared/survival';
import type { RoomId, Route, WorldRoom } from '../../../shared/world';

/*
 * A route read that takes long is planned on the route worker from plain data
 * (`planRouteRead`). It has to answer as the session's own read does: the same
 * way, the same prices on every step, and the odds book owed the same fights.
 */

/** A goblin den on the short way from the Gate to the Vault, a way round it, and a road goblins wander onto. */
function realm(): WorldGraph {
  const way = (m: number, r: number) => ({ m, r });
  return worldOf(
    [
      { m: 1, r: 1, n: 'Gate', x: { e: way(1, 2), n: way(1, 4) } },
      { m: 1, r: 2, n: 'Den', x: { w: way(1, 1), e: way(1, 3) }, lair: '(Max 2): 7,', dl: 1 },
      { m: 1, r: 3, n: 'Vault', x: { w: way(1, 2), n: way(1, 6) } },
      { m: 1, r: 4, n: 'Lane', x: { s: way(1, 1), e: way(1, 5) } },
      { m: 1, r: 5, n: 'Road', x: { w: way(1, 4), e: way(1, 6) }, wd: [7] },
      { m: 1, r: 6, n: 'Stair', x: { w: way(1, 5), s: way(1, 3) } }
    ],
    {
      v: 61,
      classes: [{ id: 3, n: 'Paladin', combat: 3 }],
      mobs: [
        {
          n: 'goblin',
          hp: 200,
          i: [7],
          d: 'h',
          ac: 20,
          xp: 300,
          pf: [{ a: [[1, 1, 200, 3, 9, 1000, 0]], c: [] }]
        }
      ]
    }
  );
}

const STANDING: CharacterState = {
  ...EMPTY_CHARACTER,
  name: 'Festus',
  className: 'Paladin',
  room: { ...EMPTY_CHARACTER.room, map: 1, number: 1, name: 'Gate' },
  progress: {
    ...EMPTY_CHARACTER.progress,
    level: 10,
    strength: 60,
    agility: 50,
    intellect: 40,
    charm: 40
  },
  vitals: { ...EMPTY_CHARACTER.vitals, hp: 148, hpMax: 148 },
  inventory: { ...EMPTY_CHARACTER.inventory, encumbrance: 0, encumbranceMax: 1000, wealth: 0 }
};

const run = (survives: number): Odds => ({
  kind: 'run',
  survival: { survives, horizons: [] } as unknown as Survival
});

/**
 * One character's `Errands` over `world`, its odds book a table the test
 * fills. `owed` names each fight a reader was asked that the table lacked, by
 * the reader that asked.
 */
function reading(
  world: WorldGraph,
  state: CharacterState,
  spawns = new Map<RoomId, LearnedSpawns>()
) {
  const table = {
    open: true,
    mobs: new Map<string, Odds>(),
    lairs: new Map<string, Odds>(),
    latest: new Map<string, Odds>()
  } satisfies OddsTable;
  const owed = new Set<string>();
  const standing = standingOf(state);
  /** The fight a reader was asked: many rooms state one lair, and it is one fight for them all. */
  const fightOf = (reader: keyof OddsReaders, subject: string | WorldRoom): string => {
    if (typeof subject === 'string') return mobFightId(mobRowName(world, subject));
    const way = reader === 'pass' || reader === 'passKnown' ? 'pass' : 'hunt';
    return lairFightId(lairFight(world, subject, way, standing).key);
  };
  const noted = (reader: keyof OddsReaders) => (subject: never) => {
    const answer = tableOdds(world, table, standing).readers[reader](subject);
    if (oddsOwed(answer)) owed.add(`${reader} ${fightOf(reader, subject)}`);
    return answer;
  };
  const errands = new Errands(
    {
      world,
      tracker: { current: state, pendingMoves: 0 },
      fightRecord: {},
      combatOn: () => true,
      wardsUsed: () => false,
      lore: {
        ...NO_LORE,
        spawnsAt: (room: RoomId) => spawns.get(room) ?? null,
        allSpawns: () => spawns
      }
    } as unknown as ErrandsParts,
    {
      config: () => DEFAULT_CONFIG.automation,
      family: () => 'greatermud',
      odds: () => ({
        mob: noted('mob'),
        mobKnown: noted('mobKnown'),
        lair: noted('lair'),
        lairKnown: noted('lairKnown'),
        pass: noted('pass'),
        passKnown: noted('passKnown'),
        table: () => table,
        opened: 1,
        fightsRun: table.mobs.size + table.lairs.size
      }),
      spent: () => [],
      portalsShut: () => null,
      notice: () => undefined
    } as unknown as ErrandsSession
  );
  /** The read on this thread, then the same read from plain data: each route, and the fights each left owed. */
  const both = (from: RoomId, to: RoomId, options: RouteOptions) => {
    owed.clear();
    const here = errands.routeBetween(from, to, 'walk', options);
    const owedHere = [...owed].sort();
    owed.clear();
    const ask = errands.routeReadAsk(from, to, options);
    if (ask === null) throw new Error('no ask for a character with a realm');
    const answer = structuredClone(planRouteRead(world, structuredClone(ask)));
    const off = errands.routeReadDone(answer, options);
    return { here, off, owedHere, owedOff: [...owed].sort() };
  };
  return { errands, table, both };
}

describe('a route read planned from plain data', () => {
  const options: RouteOptions = { alternatives: true };

  it('answers as the session’s own read does with no fight run, and leaves the book owed the same fights', () => {
    const { both } = reading(realm(), STANDING);
    const { here, off, owedHere, owedOff } = both('1/1', '1/3', options);
    expect(typeof here).toBe('object');
    expect(off).toEqual(here);
    // Positive control: the den's fight and the road's goblin were read unrun.
    expect(owedHere.length).toBeGreaterThan(0);
    expect(owedOff).toEqual(owedHere);
  });

  it('answers the same once the den is run and lost, and that fight moves the answer', () => {
    const world = realm();
    const unrun = reading(world, STANDING).both('1/1', '1/3', options);
    const lost = reading(world, STANDING);
    const den = lairFight(world, world.byId('1/2')!, 'hunt', standingOf(STANDING));
    lost.table.lairs.set(den.key, run(0.02));
    lost.table.mobs.set('goblin', run(0.02));
    const { here, off, owedHere, owedOff } = lost.both('1/1', '1/3', options);
    expect(off).toEqual(here);
    expect(owedOff).toEqual(owedHere);
    // Positive control: a den that kills is priced differently from one nobody has fought.
    expect(JSON.stringify(here)).not.toBe(JSON.stringify(unrun.here));
  });

  it('plans a lap’s leg by distance, as the lap plans it on this thread', () => {
    const world = realm();
    const { errands, table } = reading(world, STANDING);
    const den = lairFight(world, world.byId('1/2')!, 'hunt', standingOf(STANDING));
    table.lairs.set(den.key, run(0.02));
    table.mobs.set('goblin', run(0.02));
    const here = errands.routeBetween('1/1', '1/3', 'lap');
    const ask = errands.legReadAsk('1/3', {}, 'lap');
    if (ask === null) throw new Error('no ask for a character with a realm');
    const answer = structuredClone(planRouteRead(world, structuredClone(ask)));
    expect(errands.lapLegPlanned({ ask, key: 'kept under nothing' }, answer)).toEqual(here);
    // Positive control: the same leg as a walk is priced for the den that kills.
    const walk = planRouteRead(world, structuredClone(errands.legReadAsk('1/3', {}, 'walk')!));
    expect(JSON.stringify(walk.route)).not.toBe(JSON.stringify(answer.route));
  });

  it('answers the same for a road priced by who the wire timed coming into it', () => {
    const came: LearnedSpawns = {
      refills: [0.5, 0.6, 0.7],
      seen: { goblin: 6 },
      at: 0,
      v: SPAWNS_VERSION
    };
    const plain = reading(realm(), STANDING).both('1/1', '1/4', options);
    const timed = reading(realm(), STANDING, new Map([['1/4', came]]));
    const { here, off } = timed.both('1/1', '1/4', options);
    expect(off).toEqual(here);
    // Positive control: the lane is priced once goblins are timed coming into it.
    expect(JSON.stringify(here)).not.toBe(JSON.stringify(plain.here));
  });

  it('answers the same at low health and with the health unread', () => {
    for (const hp of [20, null]) {
      const state = { ...STANDING, vitals: { ...STANDING.vitals, hp } };
      const { here, off } = reading(realm(), state).both('1/1', '1/3', options);
      expect(off).toEqual(here);
    }
  });

  it('holds a read to its time on this thread', () => {
    const { errands } = reading(realm(), STANDING);
    // A realm of six rooms is read well inside any time.
    expect(errands.routeWithin('1/1', '1/3', options, 60_000)).toEqual(
      errands.routeBetween('1/1', '1/3', 'walk', options)
    );
  });
});

/*
 * On the realm that ships: reads across Paradigm from Town Square, the ones a
 * route panel waits longest for.
 */
const realmFile = path.resolve('resources/world/paradigm.jsonl.gz');
const graph = fs.existsSync(realmFile) ? WorldGraph.load(realmFile) : null;

describe.skipIf(graph === null)('a route read across the shipped realm', () => {
  const state: CharacterState = {
    ...STANDING,
    progress: { ...STANDING.progress, level: 40 },
    vitals: { ...STANDING.vitals, hp: 400, hpMax: 400 }
  };

  it('answers from plain data as the session’s own read does', () => {
    const world = graph!;
    const rooms = [...world.everyRoom()];
    const from: RoomId = '1/1';
    const stride = Math.floor(rooms.length / 3);
    const targets = rooms.filter((_, index) => index % stride === stride - 1).slice(0, 3);
    for (const target of targets) {
      const to: RoomId = `${target.map}/${target.room}`;
      for (const options of [{ alternatives: true, first: true }, { alternatives: true }]) {
        // A character of its own for each read: a run pricer kept from the read before reads less.
        const { here, off, owedHere, owedOff } = reading(world, state).both(from, to, options);
        expect(off, `${to} ${JSON.stringify(options)}`).toEqual(here);
        expect(owedOff, `${to} ${JSON.stringify(options)}`).toEqual(owedHere);
      }
    }
  }, 120_000);

  it('gives up a read that runs past its time, having kept nothing of it', () => {
    const world = graph!;
    const { errands } = reading(world, state);
    const far = [...world.everyRoom()].at(-1)!;
    const to: RoomId = `${far.map}/${far.room}`;
    expect(errands.routeWithin('1/1', to, { alternatives: true }, 0)).toBeNull();
    // Positive control: given the time, the same read answers, and as the unheld read does.
    const whole = errands.routeWithin('1/1', to, { alternatives: true }, 600_000) as Route;
    expect(whole).toEqual(errands.routeBetween('1/1', to, 'walk', { alternatives: true }));
  }, 120_000);
});
