/**
 * The three kinds of hunting ground (`HuntVia`), one row each: the monsters
 * the room fights with. The survey (`huntSurvey.ts`) and the grounds behind a
 * level gate (`gatedGrounds.ts`) read a ground through here, so a fourth kind
 * is a row the compiler asks for.
 */
import type { WorldGraph } from '../world/WorldGraph';
import type { MobEntity } from '../../shared/entities';
import type { HuntVia } from '../../shared/hunting';
import { lairKey, parseLair, type RoomId, type WorldRoom } from '../../shared/world';

export type GroundWorld = Pick<WorldGraph, 'lairEntities' | 'residentEntities' | 'buildMobEntity'>;

/** One ground as the row reads it: its first room, and the monsters timed coming (a `seen` room's). */
export interface Ground {
  room: WorldRoom;
  at: RoomId | null;
  came: readonly string[];
}

interface GroundKind {
  /** The monsters the room fights with. */
  entities(world: GroundWorld, ground: Ground): MobEntity[];
}

export const GROUNDS = {
  lair: { entities: (world, ground) => world.lairEntities(ground.room) },
  resident: { entities: (world, ground) => world.residentEntities(ground.room) },
  seen: {
    entities: (world, ground) =>
      ground.came.map((name) => world.buildMobEntity(name, { at: ground.at }))
  }
} satisfies Record<HuntVia, GroundKind>;

/**
 * Which ground a room is, by what it spawns: two rooms naming the same rows at
 * the same cap on the same clock are one ground, a resident is its own, and
 * any other room is none (a `seen` room is found by its refills).
 */
export function spawnGroundOf(
  room: WorldRoom
): { key: string; via: Exclude<HuntVia, 'seen'>; spawns: number | null } | null {
  if (room.lair) {
    // The clock is part of what spawns: two delays are two grounds.
    return {
      key: `lair:${lairKey(room.lair)}:${room.delay ?? ''}`,
      via: 'lair',
      spawns: parseLair(room.lair).max
    };
  }
  if (room.npcId !== undefined)
    return { key: `resident:${room.npcId}`, via: 'resident', spawns: null };
  return null;
}
