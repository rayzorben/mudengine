import { describe, expect, it } from 'vitest';

import { realmBosses } from '../bosses';
import type { MobEntity } from '../../../shared/entities';
import type { WorldRoom } from '../../../shared/world';

const mob = (name: string, regenHours?: number) =>
  ({ name, ...(regenHours === undefined ? {} : { regenHours }) }) as unknown as MobEntity;

const room = (r: number, over: Partial<WorldRoom> = {}) =>
  ({ map: 1, room: r, name: 'Hall', exits: [], ...over }) as WorldRoom;

/** A realm whose rooms place the monster their `npcId` names. */
function realm(rooms: WorldRoom[], placed: Record<number, MobEntity>) {
  return {
    everyRoom: () => rooms.values(),
    residentEntities: (each: WorldRoom) => {
      const entity = each.npcId === undefined ? undefined : placed[each.npcId];
      return entity === undefined ? [] : [entity];
    }
  };
}

describe('every boss in a realm', () => {
  it('lists each boss once with every room it is placed in, and leaves out shops and monsters with no clock', () => {
    const graph = realm(
      [
        room(1, { npcId: 7 }),
        room(2, { npcId: 8 }),
        room(3, { npcId: 7 }),
        room(4, { npcId: 9, shop: 2 }),
        room(5)
      ],
      { 7: mob('dark-elf queen', 17), 8: mob('rat'), 9: mob('smith', 3) }
    );
    expect(realmBosses(graph)).toEqual([
      { name: 'dark-elf queen', regenHours: 17, rooms: ['1/1', '1/3'] }
    ]);
  });

  it('keeps one name placed with two regen times as two bosses', () => {
    const graph = realm([room(1, { npcId: 7 }), room(2, { npcId: 8 })], {
      7: mob('Bandit Chief', 2),
      8: mob('Bandit Chief', 4)
    });
    expect(realmBosses(graph)).toEqual([
      { name: 'Bandit Chief', regenHours: 2, rooms: ['1/1'] },
      { name: 'Bandit Chief', regenHours: 4, rooms: ['1/2'] }
    ]);
  });
});
