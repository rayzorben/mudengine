import { describe, expect, it } from 'vitest';

import type { WorldMob, WorldRoom } from '../../../shared/world';
import { ItemSources, spokenFor, wantedFirst, type SourceRealm } from '../navigation/sources';

const room = (map: number, number: number, extra: Partial<WorldRoom> = {}): WorldRoom =>
  ({ map, room: number, name: `Room ${number}`, exits: [], ...extra }) as WorldRoom;
const mob = (name: string, ids: number[]): WorldMob => ({ name, ids }) as unknown as WorldMob;

const ROOMS = [
  room(1, 1),
  room(1, 2),
  room(1, 3),
  room(1, 4, { commands: [{ say: ['ring bell'], summons: [30] }] }),
  room(1, 5),
  room(1, 6),
  room(1, 7)
];
const ogre = mob('ogre', [30]);
const shaman = mob('shaman', [31]);
const realm: SourceRealm = {
  everyRoom: () => ROOMS,
  hasRoom: (id) => ROOMS.some((known) => `${known.map}/${known.room}` === id),
  roomName: (id) => ROOMS.find((known) => `${known.map}/${known.room}` === id)?.name,
  handoverSteps: () => [],
  sellingRooms: (item) => (item === 7 ? [ROOMS[0]!] : []),
  handovers: (item) =>
    item === 7
      ? [
          { kind: 'asked', who: 'smith', room: '1/2', say: ['key'] },
          { kind: 'said', room: '1/3', say: ['pull ring'] },
          { kind: 'killed', who: 'lich', room: '1/6' }
        ]
      : [],
  droppers: (item) => (item === 7 ? [ogre] : []),
  summonersOf: (who) => (who === ogre ? [shaman] : []),
  spawnRoomsOf: (who) => (who === ogre ? [{ room: ROOMS[4]! }] : [{ room: ROOMS[1]! }]),
  // The ogre's group wanders into the room it lives in too, and into one more.
  wanderRoomsOf: (who) => (who === ogre ? [ROOMS[4]!, ROOMS[6]!] : [])
};

describe('every way the realm gives an item', () => {
  it('lists a counter, the words, the drops, the summons and a death', () => {
    const sources = new ItemSources(realm).of(7);
    expect(sources).toEqual([
      { kind: 'buy', room: '1/1' },
      { kind: 'ask', room: '1/2', say: 'ask smith key' },
      { kind: 'ask', room: '1/3', say: 'pull ring' },
      { kind: 'kill', monster: 'lich', room: '1/6', certain: true },
      { kind: 'kill', monster: 'ogre', room: '1/5' },
      { kind: 'kill', monster: 'ogre', room: '1/7', wander: true },
      { kind: 'kill', monster: 'ogre', room: '1/2', summon: { by: 'shaman' } },
      { kind: 'kill', monster: 'ogre', room: '1/4', summon: { say: 'ring bell' } }
    ]);
    expect(sources.map(spokenFor)).toEqual([
      null,
      'ask smith key',
      'pull ring',
      null,
      null,
      null,
      null,
      'ring bell'
    ]);
  });

  /* A room the dropper lives in is listed once, as its placement. */
  it('lists a room the dropper only wanders into, and never its own room twice', () => {
    const kills = new ItemSources(realm).of(7).filter((source) => source.kind === 'kill');
    expect(kills.filter((source) => source.room === '1/5')).toEqual([
      { kind: 'kill', monster: 'ogre', room: '1/5' }
    ]);
    expect(kills).toContainEqual({ kind: 'kill', monster: 'ogre', room: '1/7', wander: true });
  });

  /* A death that hands a key over is a place to get it. */
  it('counts the room of a death that hands the item over', () => {
    expect(new ItemSources(realm).of(7).map((source) => source.room)).toContain('1/6');
  });
});

describe('what words want before they give an item', () => {
  /* `skull key` is two items in MajorMUD: Soul held one and was sent for another (2027-01-01). */
  it('wants no key whose shared name is on the ring', () => {
    const ask = {
      kind: 'ask' as const,
      room: '7/1281' as const,
      say: 'put keys in device',
      gates: [
        { kind: 'carry' as const, item: 490 },
        { kind: 'carry' as const, item: 492 }
      ]
    };
    const ring = { packKnown: true, keys: [490] };
    expect(wantedFirst(ask, ring)).toEqual([492]);
    expect(wantedFirst(ask, { ...ring, maybeKeys: [492, 1929] })).toEqual([]);
  });
});
