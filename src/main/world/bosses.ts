/**
 * Every boss the realm places, for the boss clock (`BossWatch`). A boss is the
 * map's (`bossOf`): a placed monster with a regen time of its own, in a room
 * with no shop. A kill is recorded by name, so the rooms one name is placed in
 * are kept together; a name placed with two different regen times is two
 * entries, since which of them a kill belonged to is not known.
 */
import type { MapBoss } from '../../shared/map';
import { roomId, type RoomId } from '../../shared/world';
import { bossOf, type MapCellGraph } from './localMap';
import type { WorldGraph } from './WorldGraph';

export interface RealmBoss extends MapBoss {
  /** Every room the realm places it in with this regen time, in file order. */
  rooms: RoomId[];
}

export type BossGraph = Pick<MapCellGraph, 'residentEntities'> & Pick<WorldGraph, 'everyRoom'>;

/** One boss's identity in a realm: its name and its regen time. */
export function bossKey(boss: MapBoss): string {
  return `${boss.name}\u0000${boss.regenHours}`;
}

export function realmBosses(graph: BossGraph): RealmBoss[] {
  const byKey = new Map<string, RealmBoss>();
  for (const room of graph.everyRoom()) {
    const boss = bossOf(graph, room);
    if (boss === null) continue;
    const key = bossKey(boss);
    const had = byKey.get(key);
    const id = roomId(room.map, room.room);
    if (had) had.rooms.push(id);
    else byKey.set(key, { ...boss, rooms: [id] });
  }
  return [...byKey.values()];
}
