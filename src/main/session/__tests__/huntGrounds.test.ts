import { describe, expect, it } from 'vitest';

import { GROUNDS, spawnGroundOf, type GroundWorld } from '../huntGrounds';
import type { MobEntity } from '../../../shared/entities';
import type { WorldRoom } from '../../../shared/world';

const room = (over: Partial<WorldRoom>): WorldRoom =>
  ({ map: 1, room: 2150, name: 'Newhaven, Arena', exits: {}, ...over }) as WorldRoom;

describe('which ground a room is', () => {
  it('groups lair rooms by what they spawn and their delay, and a resident by its monster', () => {
    expect(spawnGroundOf(room({ lair: '(Max 2): 7,5,', delay: 3 }))).toEqual({
      key: 'lair:2:5,7:3',
      via: 'lair',
      spawns: 2
    });
    expect(spawnGroundOf(room({ npcId: 44 }))).toEqual({
      key: 'resident:44',
      via: 'resident',
      spawns: null
    });
    expect(spawnGroundOf(room({}))).toBeNull();
  });
});

describe('a room the wire saw refill', () => {
  it('fights the monsters timed coming, placed by the room', () => {
    const asked: Array<[string, string | null]> = [];
    const world = {
      lairEntities: () => [],
      residentEntities: () => [],
      buildMobEntity: (name: string, { at }: { at: string | null }) => {
        asked.push([name, at]);
        return { name } as MobEntity;
      }
    } as unknown as GroundWorld;
    const ground = { room: room({}), at: '1/2150', came: ['lashworm', 'cave bear'] };
    expect(GROUNDS.seen.entities(world, ground).map((mob) => mob.name)).toEqual([
      'lashworm',
      'cave bear'
    ]);
    expect(asked).toEqual([
      ['lashworm', '1/2150'],
      ['cave bear', '1/2150']
    ]);
  });
});
