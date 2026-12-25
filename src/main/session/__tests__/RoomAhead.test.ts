import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandQueue } from '../../automation/CommandQueue';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { wireItem } from '../../../shared/entities';
import { UNKNOWN_WEARER } from '../../../shared/gear';
import { tuning } from '../../app/tuning';
import {
  roomId,
  type Corridor,
  type RoomId,
  type RouteStep,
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
const HELM: WorldItem = { id: 929, name: 'gnomish fish-helm' };
/** The water under a lake at 12/2: three rooms of a spell that lasts two ticks. */
const UNDER_WATER: RoomId[] = ['12/3', '12/4', '12/5'];
const BREATH: Corridor = {
  spell: 512,
  name: 'holding breath',
  rooms: 1,
  ends: true,
  ticks: 2,
  then: 'drowning',
  stoppers: [{ id: HELM.id, name: HELM.name }]
};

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
    gearSlotOf: (name) => (name === WRISTBAND.name ? 'Wrist' : name === HELM.name ? 'Head' : null),
    reachNow: within,
    wearer: () => UNKNOWN_WEARER
  },
  world: () => ({
    byId: (at) => byId.get(at),
    beyond: (exit) => roomId(exit.map, exit.room),
    itemsCasting: (spell) => (spell === 711 ? [WATERSKIN] : []),
    spellById: (id) => (id === 711 ? { id, name: 'waterskin', duration: 600 } : null),
    item: (id) => [WRISTBAND, WATERSKIN, HELM].find((item) => item.id === id),
    spellOver: (at) => {
      const deep = UNDER_WATER.indexOf(at);
      return deep < 0 ? null : { ...BREATH, in: deep, out: deep + 1 };
    }
  }),
  hazards: { stoppersAlong: () => [], hurtsHere: () => null },
  realmSpeed: () => 1,
  pendingMoves: () => pending,
  lapStops: () => []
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

  /* Cretin drowned in the water under the Icy Lake, 2026-12-24. */
  describe('a timed passage the walk outlasts', () => {
    const steps = (...rooms: number[]): RouteStep[] =>
      rooms.map((to, at) => ({
        from: `12/${at === 0 ? 2 : rooms[at - 1]!}`,
        to: `12/${to}`,
        name: 'Underwater Passage',
        command: 'd',
        direction: 'd',
        requirement: null
      })) as RouteStep[];
    const down = steps(3, 4, 5);
    const pack = (number: number, helm: 'worn' | 'carried' | 'none'): CharacterState => {
      const base = standing(number);
      const items =
        helm === 'none'
          ? []
          : [wireItem(HELM.name, helm === 'worn' ? { equipped: true, slot: 'Head' } : {})];
      return { ...base, inventory: { ...base.inventory, items } };
    };

    it('wears the helm and waits until the pack shows it on, whatever the switch says', () => {
      const off = parts();
      const ahead = new RoomAhead({ ...off, health: { ...off.health, useWards: false } });
      ahead.step('12/3', pack(2, 'carried'));
      expect(sent).toEqual(['wear gnomish fish-helm']);
      expect(ahead.passage(down, pack(2, 'carried'))).toEqual({
        kind: 'wait',
        why: expect.stringContaining('gnomish fish-helm')
      });
      expect(ahead.passage(down, pack(2, 'worn'))).toEqual({ kind: 'go' });
    });

    it('ends the walk where the helm would not go on, or none is carried', () => {
      const ahead = new RoomAhead(parts());
      expect(ahead.passage(down, pack(2, 'none'))).toEqual({
        kind: 'stop',
        why: expect.stringContaining('gnomish fish-helm')
      });
      ahead.step('12/3', pack(2, 'carried'));
      vi.advanceTimersByTime(tuning().spells.blessRetryMs);
      expect(ahead.passage(down, pack(2, 'carried')).kind).toBe('stop');
    });

    it('asks for an unlisted inventory once and waits for it, then ends the walk saying so', () => {
      const ahead = new RoomAhead(parts());
      const carrying = pack(2, 'carried');
      const unread = { ...carrying, inventory: { ...carrying.inventory, listedAt: null } };
      expect(ahead.passage(down, unread).kind).toBe('wait');
      expect(ahead.passage(down, unread).kind).toBe('wait');
      expect(sent).toEqual(['i']);
      vi.advanceTimersByTime(tuning().queue.unreadRetryMs);
      expect(ahead.passage(down, unread).kind).toBe('stop');
      // Positive control: the same inventory read has the helm in it.
      expect(ahead.passage(down, carrying).kind).toBe('wait');
    });

    /* A lap taken up again never passes the check at its start. */
    it('says the helm is going on from its wear until the pack shows it, or its time is up', () => {
      const ahead = new RoomAhead(parts());
      expect(ahead.goingOn()).toEqual([]);
      ahead.step('12/3', pack(2, 'carried'));
      expect(ahead.goingOn()).toEqual([HELM.name]);
      ahead.onCharacter(pack(2, 'worn'));
      expect(ahead.goingOn()).toEqual([]);
      // Taken off again, it is asked for again.
      expect(ahead.step('12/3', pack(2, 'carried'))).toBe(true);
      vi.advanceTimersByTime(tuning().spells.blessRetryMs);
      expect(ahead.goingOn()).toEqual([]);
      // A ward's stopper works carried, and no set is held off for it.
      ahead.step('12/985', standing(1047));
      expect(sent).toContain('wear sunstone wristband');
      expect(ahead.goingOn()).toEqual([]);
    });

    /* Cretin's second and third walk stopped at once, 2026-12-25: the helm was asked for once a session. */
    it('asks for the helm again on the next walk after one it would not go on for', () => {
      const ahead = new RoomAhead(parts());
      ahead.step('12/3', pack(2, 'carried'));
      vi.advanceTimersByTime(tuning().spells.blessRetryMs);
      expect(ahead.step('12/3', pack(2, 'carried'))).toBe(false);
      expect(ahead.passage(down, pack(2, 'carried')).kind).toBe('stop');
      expect(ahead.step('12/3', pack(2, 'carried'))).toBe(true);
      expect(ahead.passage(down, pack(2, 'carried')).kind).toBe('wait');
      expect(sent).toEqual(['wear gnomish fish-helm', 'wear gnomish fish-helm']);
    });

    it('keeps a lap that goes round inside out, with no helm and with one that would not go on', () => {
      const lap = new RoomAhead({ ...parts(), lapStops: () => ['12/3', '12/4'] });
      const short = steps(3);
      expect(lap.passage(short, pack(2, 'none')).kind).toBe('stop');
      lap.step('12/3', pack(2, 'carried'));
      vi.advanceTimersByTime(tuning().spells.blessRetryMs);
      expect(lap.passage(short, pack(2, 'carried')).kind).toBe('stop');
      expect(lap.passage(short, pack(2, 'worn'))).toEqual({ kind: 'go' });
      // The same step as a walk, and for a lap with a stop outside.
      expect(new RoomAhead(parts()).passage(short, pack(2, 'none'))).toEqual({ kind: 'go' });
      const out = new RoomAhead({ ...parts(), lapStops: () => ['12/3', '12/2'] });
      expect(out.passage(short, pack(2, 'none'))).toEqual({ kind: 'go' });
      // Its later legs would count the helm in the pack, so one that will not go on ends it too.
      out.step('12/3', pack(2, 'carried'));
      vi.advanceTimersByTime(tuning().spells.blessRetryMs);
      expect(out.passage(short, pack(2, 'carried')).kind).toBe('stop');
    });

    it('lets a walk out in time go, and one already under it', () => {
      const ahead = new RoomAhead(parts());
      expect(ahead.passage(steps(3, 2), pack(2, 'none'))).toEqual({ kind: 'go' });
      expect(ahead.passage(steps(4, 5), pack(3, 'none'))).toEqual({ kind: 'go' });
    });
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
