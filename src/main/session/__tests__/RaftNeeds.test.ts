import { beforeAll, describe, expect, it } from 'vitest';
import path from 'node:path';

import type { WayAhead } from '../../automation/RaftDrop';
import { tableOdds } from '../../world/oddsTable';
import { planRouteRead } from '../../world/routeRead';
import { WorldGraph } from '../../world/WorldGraph';
import { Errands, type ErrandsParts, type ErrandsSession } from '../Errands';
import { RaftNeeds } from '../RaftNeeds';
import { RoomHazards, type RoomHazardsParts } from '../RoomHazards';
import {
  EMPTY_CHARACTER,
  NO_FIGHT_SIGNS,
  standingOf,
  type CharacterState
} from '../../../shared/character';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { NO_LORE } from '../../../shared/lore';
import type { RoomId } from '../../../shared/world';

/*
 * The rooms of Ray's logs of 2026-12-29 on the shipped MajorMUD realm: the
 * pier the raft is bought at, the Ancient Ruin Yang dropped it in, and the
 * river's Sandbar, with the river on every side.
 */
const RAFT = 690;
const LADDER = 2040;
const PIER = '1/1813';
const RUIN = '3/596';
const SANDBAR = '16/287';
const SQUARE = '1/224';
const TEMPLE = '1/527';
/** A room of the Silver River, whose spell the raft stops. */
let river: RoomId = '';

let world: WorldGraph;
beforeAll(() => {
  world = WorldGraph.load(path.resolve('resources/world/majormud.jsonl.gz'));
  // `silver river`, 15 damage a tick to anyone without a raft, a skiff or a punt.
  const wet = [...world.everyRoom()].find((room) => room.spell === 753)!;
  river = `${wet.map}/${wet.room}`;
}, 60_000);

function standing(room: RoomId, rows: number[] = [RAFT]): CharacterState {
  const [map, number] = room.split('/').map(Number);
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    room: { ...base.room, map: map!, number: number! },
    vitals: { ...base.vitals, hp: 300, hpMax: 300 },
    progress: { ...base.progress, level: 40, strength: 100, picklocks: 0, perception: 60 },
    inventory: {
      ...base.inventory,
      listedAt: 1,
      rows,
      items: rows.map((id) => ({ name: world.item(id)!.name, equipped: false })) as never,
      wealth: 1_000_000
    }
  };
}

function needs(state: CharacterState): RaftNeeds {
  const tracker = { current: state, pendingMoves: 0 };
  // An odds book with no fight run in it yet.
  const table = { open: true, mobs: new Map(), lairs: new Map(), latest: new Map() };
  const { readers } = tableOdds(world, table, standingOf(state));
  const errands = new Errands(
    {
      world,
      tracker,
      fightRecord: {},
      combatOn: () => true,
      wardsUsed: () => false,
      lore: { ...NO_LORE, spawnsAt: () => null, allSpawns: () => new Map() }
    } as unknown as ErrandsParts,
    {
      config: () => DEFAULT_CONFIG.automation,
      family: () => 'majormud',
      odds: () => ({ ...readers, opened: 0, fightsRun: 0, table: () => table }),
      spent: () => [],
      portalsShut: () => null,
      movement: () => ({ kind: null }),
      notice: () => undefined
    } as unknown as ErrandsSession
  );
  const hazards = new RoomHazards({
    world,
    tracker,
    errands,
    signs: NO_FIGHT_SIGNS,
    hangUp: { monsterHit: () => false }
  } as unknown as RoomHazardsParts);
  return new RaftNeeds({
    ...{ world, errands, hazards },
    worker: {
      plan: (ask) => Promise.resolve({ answer: planRouteRead(world, ask), on: 'worker' }),
      record: () => undefined
    }
  });
}

const nothing: WayAhead = { key: '', steps: [], lap: null, onLap: false, supplies: [] };
const lap = (...rooms: RoomId[]): WayAhead => ({
  ...nothing,
  lap: () => ({ joins: rooms[0]!, rooms: [...rooms, rooms[0]!] })
});

/** Why the raft stays for a character in `room`, or null. */
function judged(room: RoomId, ahead: WayAhead) {
  const state = standing(room);
  const reads = needs(state);
  return reads.judge(reads.rafts(state)[0]!, state, ahead);
}

describe('what a raft is', () => {
  it('is a heavy Stealth loss that stops a room spell, so the ladder is not one', () => {
    const state = standing(SQUARE, [RAFT, LADDER, RAFT]);
    expect(needs(state).rafts(state)).toEqual([{ id: RAFT, name: 'log raft', copies: 2 }]);
  });

  it('is none in an inventory nobody has listed', () => {
    const state = standing(SQUARE);
    const unlisted = { ...state, inventory: { ...state.inventory, listedAt: null } };
    expect(needs(unlisted).rafts(unlisted)).toEqual([]);
  });

  it('protects its carrier in the river, and not in town', () => {
    const state = standing(SQUARE);
    const reads = needs(state);
    const raft = reads.rafts(state)[0]!;
    expect(reads.protects(raft, [river])).toBe(true);
    expect(reads.protects(raft, [SQUARE, TEMPLE])).toBe(false);
  });
});

describe('whether a raft is still needed', () => {
  it('is not, in town with nothing ahead or with a lap in town', async () => {
    expect(await judged(SQUARE, nothing)).toBeNull();
    expect(await judged(SQUARE, lap(TEMPLE, SQUARE))).toBeNull();
  }, 60_000);

  it('is where the lap goes to the Sandbar, and where the character stands in the river', async () => {
    expect(await judged(SQUARE, lap(PIER, SANDBAR))).toBe('lap');
    expect(await judged(river, nothing)).toBe('way');
  }, 60_000);

  it('is on the Sandbar, whose one dry way out wants a king crab claw first', async () => {
    expect(await judged(SANDBAR, nothing)).toBe('noWayBack');
  }, 60_000);

  it('is not for one river room walked through, as no raft is bought for it', () => {
    const reads = needs(standing(PIER));
    const raft = reads.rafts(standing(PIER))[0]!;
    expect(reads.protects(raft, [river])).toBe(true);
    expect(reads.protects(raft, [river, SQUARE])).toBe(false);
    // Led through it, a member the river could take most of the health of keeps the raft.
    const led = standing(PIER);
    const weak = { name: 'Yang', invited: false, vitals: { hp: 20, hpMax: 20 } };
    const leading = { ...led, party: { ...led.party, following: null, members: [weak as never] } };
    expect(needs(leading).protects(raft, [river, SQUARE])).toBe(true);
  });

  it('stays where a stop of the lap is no room the realm knows', async () => {
    expect(await judged(SQUARE, { ...nothing, lap: () => null })).toBe('unread');
  });

  it('is not in the Ancient Ruin, which has a dry way back to the shop', async () => {
    expect(await judged(RUIN, nothing)).toBeNull();
  }, 60_000);
});
