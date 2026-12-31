import { describe, expect, it } from 'vitest';

import { realmBosses } from '../bosses';
import type { MobEntity } from '../../../shared/entities';
import type { WorldMob, WorldRoom } from '../../../shared/world';

const row = (name: string, regenHours?: number, over: Partial<WorldMob> = {}): WorldMob => ({
  name,
  hp: 100,
  disposition: 'hostile',
  uncertain: false,
  costly: 'never',
  ...(regenHours === undefined ? {} : { regenHours }),
  ...over
});

const room = (r: number, over: Partial<WorldRoom> = {}) =>
  ({ map: 1, room: r, name: 'Hall', exits: [], ...over }) as WorldRoom;

const at = (r: number) => ({ room: `1/${r}`, roomName: 'Hall' });

/** A realm of these rooms and these monster rows. */
function realm(rooms: WorldRoom[], rows: Record<number, WorldMob>) {
  const mobs = Object.values(rows);
  return {
    everyRoom: () => rooms.values(),
    residentEntities: (each: WorldRoom) => {
      const mob = each.npcId === undefined ? undefined : rows[each.npcId];
      return mob === undefined ? [] : [mob as unknown as MobEntity];
    },
    mob: (name: string) => mobs.find((mob) => mob.name === name),
    mobById: (id: number) => rows[id],
    mobNames: () => [...new Set(mobs.map((mob) => mob.name))]
  };
}

const names = (rooms: WorldRoom[], rows: Record<number, WorldMob>): string[] =>
  realmBosses(realm(rooms, rows)).map((boss) => boss.name);

describe('every boss in a realm', () => {
  it('lists each boss once with every room it is kept in, and no monster without a regen time', () => {
    const graph = realm([room(1, { npcId: 7 }), room(2, { npcId: 8 }), room(3, { npcId: 7 })], {
      7: row('dark-elf queen', 17),
      8: row('rat')
    });
    expect(realmBosses(graph)).toEqual([
      {
        name: 'dark-elf queen',
        regenHours: 17,
        placing: 'room',
        rooms: [at(1), at(3)],
        say: null,
        stays: false
      }
    ]);
  });

  it('keeps one name with two regen times as two bosses', () => {
    const graph = realm([room(1, { npcId: 7 }), room(2, { npcId: 8 })], {
      7: row('Bandit Chief', 2),
      8: row('Bandit Chief', 4)
    });
    expect(realmBosses(graph).map(({ regenHours, rooms }) => ({ regenHours, rooms }))).toEqual([
      { regenHours: 2, rooms: [at(1)] },
      { regenHours: 4, rooms: [at(2)] }
    ]);
  });

  it('lists what a command brings, with what to type and where', () => {
    const graph = realm(
      [room(1, { commands: [{ say: ['tip lid', 'push lid'], summons: [7] }] }), room(2)],
      { 7: row('fallen king', 7) }
    );
    expect(realmBosses(graph)).toMatchObject([
      { name: 'fallen king', placing: 'command', rooms: [at(1)], say: 'tip lid' }
    ]);
  });

  it('leaves out shopkeepers and townsfolk (Ray, 2026-12-31), and keeps a polite boss', () => {
    const rooms = [
      room(1, { npcId: 1, shop: 2 }),
      room(2, { npcId: 1 }),
      room(3, { npcId: 2 }),
      room(4, { npcId: 3 }),
      room(5, { npcId: 4 })
    ];
    const kept = names(rooms, {
      // Keeps a shop in one of its two rooms.
      1: row('sleazy shopkeeper', 1),
      2: row('nekojin traveler', 1, { disposition: 'passive', experience: 725 }),
      3: row('guard sergeant', 1, { disposition: 'passive' }),
      4: row('animated juggernaut', 3, { disposition: 'passive', experience: 1_300_000 })
    });
    expect(kept).toEqual(['animated juggernaut']);
  });
});
