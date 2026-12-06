import { describe, expect, it, vi } from 'vitest';

import { worldOf } from './realmFile';
import { bossOf, pieceNotes, pieceOf } from '../localMap';
import { MapPlacements } from '../MapPlacements';
import type { WorldGraph } from '../WorldGraph';
import type { MobEntity } from '../../../shared/entities';
import type { WorldRoom } from '../../../shared/world';

/*
 * The user, 2026-12-06: a boss on the map with its respawn clock, and areas
 * named by MegaMUD's goto folders. A boss is the monster the realm places in
 * a room (`Rooms.NPC`) with a clock of its own, in a room with no shop.
 */

const mob = (name: string, regenHours?: number) =>
  ({ name, ...(regenHours === undefined ? {} : { regenHours }) }) as unknown as MobEntity;

describe('a room’s boss', () => {
  const room = (over: Partial<WorldRoom>) =>
    ({ map: 1, room: 1, name: 'Hall', exits: [], ...over }) as WorldRoom;
  const graph = (entities: MobEntity[]) => ({ residentEntities: () => entities });

  it('is the placed monster with a clock, in a room with no shop', () => {
    expect(bossOf(graph([mob('Bandit Chief', 2)]), room({ npcId: 7 }))).toEqual({
      name: 'Bandit Chief',
      regenHours: 2
    });
  });

  it('is nobody for a shopkeeper, a monster with no clock, or a room with none placed', () => {
    expect(bossOf(graph([mob('Smith', 2)]), room({ npcId: 7, shop: 3 }))).toBeNull();
    expect(bossOf(graph([mob('Rat')]), room({ npcId: 7 }))).toBeNull();
    expect(bossOf(graph([mob('Bandit Chief', 2)]), room({}))).toBeNull();
  });
});

describe('the map’s answer with bosses and areas', () => {
  const realm = worldOf([
    { m: 1, r: 1, n: 'Road', x: { e: { m: 1, r: 2 } } },
    { m: 1, r: 2, n: 'Camp', npc: 7, x: { w: { m: 1, r: 1 } } }
  ]);
  const graph = Object.assign(Object.create(realm) as WorldGraph, {
    residentEntities: (room: WorldRoom) => (room.npcId === 7 ? [mob('Bandit Chief', 1)] : [])
  });
  const ask = { window: { minX: -2, maxX: 2, minY: -2, maxY: 2 }, held: null };

  it('reads the kills once for every boss in the window, and carries them and the areas', async () => {
    const placed = new MapPlacements().of(graph, '1/1');
    if (placed === null) throw new Error('no placement');
    const killsOf = vi.fn(async () => new Map([['Bandit Chief', 1_000]]));
    const notes = await pieceNotes(graph, placed, ask, killsOf, (id) =>
      id === '1/1' ? 'Bandit Hills' : null
    );
    expect(killsOf.mock.calls).toEqual([[['Bandit Chief']]]);
    const piece = pieceOf(graph, placed, ask, () => null, notes);
    expect(piece.kills).toEqual({ '1/2': 1_000 });
    const camp = piece.cells.find((cell) => cell.id === '1/2');
    expect(camp?.boss).toEqual({ name: 'Bandit Chief', regenHours: 1 });
    expect(piece.cells.find((cell) => cell.id === '1/1')?.areaName).toBe('Bandit Hills');
  });
});
