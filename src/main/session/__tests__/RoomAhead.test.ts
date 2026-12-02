import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandQueue } from '../../automation/CommandQueue';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { wireItem } from '../../../shared/entities';
import {
  roomId,
  type RoomId,
  type SpellHazard,
  type WorldItem,
  type WorldRoom,
  type WorldSpell
} from '../../../shared/world';
import { RoomAhead, type RoomAheadParts } from '../RoomAhead';

/*
 * The east end of the Dusty Village in shape (Paradigm map 12): 7 → 8 → the
 * desert at 1047, and a shaft whose `jump down` lands in the desert at 1081.
 * The desert's spell is stopped by spell 711, which a waterskin casts, and
 * its second spell's teleport at 985 by the sunstone wristband.
 */
const DESERT: WorldSpell = { id: 683, name: 'desert spell' };
const DESERT_2: WorldSpell = { id: 684, name: 'desert spell 2' };
const HAZARDS: Record<RoomId, { spell: WorldSpell; hazard: SpellHazard }> = {
  '12/1047': { spell: DESERT, hazard: { damage: 13, avoidedBySpell: [711] } },
  '12/1081': { spell: DESERT, hazard: { damage: 13, avoidedBySpell: [711] } },
  '12/985': { spell: DESERT_2, hazard: { relocates: true, avoidedBy: [1180] } }
};
const WATERSKIN: WorldItem = { id: 283, name: 'waterskin', uses: 3, abilities: [[43, 711]] };
const WRISTBAND: WorldItem = { id: 1180, name: 'sunstone wristband' };

const room = (number: number, exits: Record<string, number>, over: Partial<WorldRoom> = {}) => ({
  map: 12,
  room: number,
  name: 'room',
  exits: Object.entries(exits).map(([direction, to]) => ({
    direction,
    map: 12,
    room: to,
    requirement: null
  })),
  ...over
});
const ROOMS = [
  room(6, { e: 7 }),
  room(7, { w: 6, e: 8 }),
  room(8, { w: 7, e: 1047 }),
  room(1047, { w: 8, e: 985 }),
  room(985, { w: 1047 }),
  room(2453, { s: 2454 }),
  room(2454, {}, { commands: [{ say: ['jump down'], to: '12/1081' }] }),
  room(1081, {})
] as WorldRoom[];
const byId = new Map(ROOMS.map((each) => [roomId(each.map, each.room), each]));

/** Rooms within `steps` exits or room commands, as `Errands.reachNow` answers. */
function within(from: RoomId, steps: number): Map<RoomId, number> {
  const found = new Map<RoomId, number>([[from, 0]]);
  let edge = [from];
  for (let step = 1; step <= steps; step += 1) {
    edge = edge.flatMap((at) => {
      const left = byId.get(at);
      const said = (left?.commands ?? []).flatMap((command) => command.to ?? []);
      return [...(left?.exits ?? []).map((exit) => roomId(exit.map, exit.room)), ...said];
    });
    edge = edge.filter((at) => !found.has(at));
    for (const at of edge) found.set(at, step);
  }
  return found;
}

let sent: string[];
let queue: CommandQueue;
let pending: number;

const parts = (): RoomAheadParts => ({
  health: { ...DEFAULT_CONFIG.automation.health, useWards: true },
  enabled: true,
  queue,
  notice: () => undefined,
  errands: {
    hazardAt: (at) => HAZARDS[at] ?? null,
    spellsUp: () => [],
    gearSlotOf: (name) => (name === WRISTBAND.name ? 'Wrist' : null),
    reachNow: within
  },
  world: () => ({
    byId: (at) => byId.get(at),
    beyond: (exit) => roomId(exit.map, exit.room),
    itemsCasting: (spell) => (spell === 711 ? [WATERSKIN] : []),
    spellById: (id) => (id === 711 ? { id, name: 'waterskin', duration: 600 } : null),
    item: (id) => (id === WRISTBAND.id ? WRISTBAND : id === WATERSKIN.id ? WATERSKIN : undefined)
  }),
  realmSpeed: () => 1,
  pendingMoves: () => pending
});

const standing = (number: number, over: Partial<CharacterState> = {}): CharacterState => {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    inventory: {
      ...base.inventory,
      items: [wireItem('waterskin'), wireItem('sunstone wristband')],
      listedAt: 1_000
    },
    room: { ...base.room, map: 12, number },
    ...over
  };
};

const following = (number: number): CharacterState => {
  const state = standing(number);
  return { ...state, party: { ...state.party, following: 'Rayzor' } };
};

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  pending = 0;
  queue = new CommandQueue(
    {
      ...DEFAULT_CONFIG.automation,
      enabled: true,
      pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
    },
    { send: (command) => sent.push(command) }
  );
});

afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

describe('what the room ahead wants before the move in', () => {
  it('uses the ward and wears the stopper ahead of a walk’s step', () => {
    const ahead = new RoomAhead(parts());
    expect(ahead.step('12/1047', standing(8))).toBe(true);
    expect(ahead.step('12/985', standing(1047))).toBe(true);
    expect(sent).toEqual(['use waterskin', 'wear sunstone wristband']);
  });

  it('readies for the room a direction typed here leads to', () => {
    const ahead = new RoomAhead(parts());
    expect(ahead.lineOwes('e', standing(8))).toBe(true);
    expect(sent).toEqual([]);
    ahead.beforeLine('east', standing(8));
    expect(sent).toEqual(['use waterskin']);
    expect(ahead.lineOwes('e', standing(8))).toBe(false);
  });

  it('readies for the room a room command lands in', () => {
    const ahead = new RoomAhead(parts());
    expect(ahead.lineOwes('jump down', standing(2454))).toBe(true);
    ahead.beforeLine('jump down', standing(2454));
    expect(sent).toEqual(['use waterskin']);
  });

  it('owes nothing for a line that goes nowhere spelled', () => {
    const ahead = new RoomAhead(parts());
    // Positive control: `e` from 8 is owed in the test above.
    expect(ahead.lineOwes('w', standing(8))).toBe(false);
    expect(ahead.lineOwes('get all', standing(8))).toBe(false);
    ahead.beforeLine('w', standing(8));
    expect(sent).toEqual([]);
  });

  /* Keys pressed faster than the rooms come back: the room the line leaves is not known. */
  it('readies a direction behind unanswered moves for any room they and it could reach', () => {
    const ahead = new RoomAhead(parts());
    pending = 1;
    // From 6 one move and this one reach 8 at most; from 7 they reach the desert.
    expect(ahead.lineOwes('e', standing(6))).toBe(false);
    expect(ahead.lineOwes('get all', standing(7))).toBe(false);
    expect(ahead.lineOwes('e', standing(7))).toBe(true);
    ahead.beforeLine('e', standing(7));
    expect(sent).toEqual(['use waterskin']);
  });

  it('readies a follower two steps before the room, and nobody else', () => {
    const ahead = new RoomAhead(parts());
    ahead.onCharacter(standing(7));
    ahead.onCharacter(following(6));
    expect(sent).toEqual([]);
    ahead.onCharacter(following(7));
    expect(sent).toEqual(['use waterskin']);
  });

  /* Where the leader goes next is not known, so a follower standing still spends one use. */
  it('readies a follower once a room it is moved into', () => {
    const ahead = new RoomAhead(parts());
    ahead.onCharacter(following(7));
    expect(sent).toEqual(['use waterskin']);
    // The ward and its retry floor gone, as after thirty minutes beside the desert.
    ahead.wards.died();
    ahead.onCharacter(following(7));
    expect(sent).toEqual(['use waterskin']);
    ahead.onCharacter(following(6));
    ahead.onCharacter(following(7));
    expect(sent).toEqual(['use waterskin', 'use waterskin']);
  });

  it('readies nothing for a follower in a fight', () => {
    const ahead = new RoomAhead(parts());
    ahead.onCharacter({ ...following(7), inCombat: true });
    expect(sent).toEqual([]);
    // Positive control: the same follower out of the fight.
    ahead.onCharacter(following(7));
    expect(sent).toEqual(['use waterskin']);
  });

  it('asks about a follower’s room again once the pack is listed', () => {
    const ahead = new RoomAhead(parts());
    const unlisted = following(7);
    ahead.onCharacter({ ...unlisted, inventory: { ...unlisted.inventory, listedAt: null } });
    expect(sent).toEqual([]);
    ahead.onCharacter(following(7));
    expect(sent).toEqual(['use waterskin']);
  });

  /* A move that went as typed, with nothing ahead of it: the stopper goes on in the room. */
  it('wears the stopper of the room stood in, out of a fight', () => {
    const ahead = new RoomAhead(parts());
    ahead.onCharacter({ ...standing(985), inCombat: true });
    expect(sent).toEqual([]);
    ahead.onCharacter(standing(985));
    expect(sent).toEqual(['wear sunstone wristband']);
  });

  it('readies a room command behind an unanswered move into the room that offers it', () => {
    const ahead = new RoomAhead(parts());
    pending = 1;
    // Positive control for the refusal: the same line where no room in reach offers it.
    expect(ahead.lineOwes('jump down', standing(7))).toBe(false);
    expect(ahead.lineOwes('jump down', standing(2453))).toBe(true);
  });

  it('forgets a worn stopper’s ask and the ward’s clock on a death', () => {
    const ahead = new RoomAhead(parts());
    ahead.step('12/985', standing(1047));
    ahead.step('12/1047', standing(8));
    expect(ahead.step('12/985', standing(1047))).toBe(false);
    ahead.died();
    expect(ahead.step('12/985', standing(1047))).toBe(true);
    expect(ahead.step('12/1047', standing(8))).toBe(true);
  });
});
