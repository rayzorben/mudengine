/**
 * Every boss a realm has, for the boss clock (`BossWatch`) and the Bosses card
 * (`BossRecords`): a monster with a regen time of its own that can be fought,
 * whether a room keeps it, a command brings it (`tip lid`), or a lair lists
 * it. Shopkeepers and townsfolk are not bosses (Ray, 2026-12-31). A kill is
 * recorded by name, so the rooms one name is in are kept together; a name with
 * two different regen times is two entries, since which of them a kill
 * belonged to is not known. See `mudengine-world` › `parts/lore.md`.
 */
import type { BossPlacing, BossRoom } from '../../shared/bosses';
import type { MapBoss } from '../../shared/map';
import { STATIONARY_TYPE } from '../../shared/mobs';
import { parseLair, roomId, type WorldMob, type WorldRoom } from '../../shared/world';
import { tuning } from '../app/tuning';
import type { MapCellGraph } from './localMap';
import type { WorldGraph } from './WorldGraph';

export interface RealmBoss extends MapBoss {
  placing: BossPlacing;
  /** Every room the realm keeps it in or a command brings it to, in file order; none for a lair's. */
  rooms: BossRoom[];
  /** What is typed to bring it, for one no room keeps. */
  say: string | null;
  /** It never leaves its room, so an empty one says it is dead (`STATIONARY_TYPE`). */
  stays: boolean;
}

export type BossGraph = Pick<MapCellGraph, 'residentEntities'> &
  Pick<WorldGraph, 'everyRoom' | 'mob' | 'mobById' | 'mobNames'>;

/** One boss's identity in a realm: its name and its regen time. */
export function bossKey(boss: MapBoss): string {
  return `${boss.name}\u0000${boss.regenHours}`;
}

/**
 * Whether it is there to be fought: it attacks on sight, or killing it pays
 * more than townsfolk do (`world.politeBossExp`). A realm file that states
 * neither says nothing against it.
 */
function isFought(mob: Pick<WorldMob, 'disposition' | 'experience'>): boolean {
  if (mob.disposition === 'hostile') return true;
  if (mob.experience === undefined) return (mob.disposition ?? null) === null;
  return mob.experience >= tuning().world.politeBossExp;
}

/** The regen time of one of a name's rows, where it states one. */
function hoursOf(mob: WorldMob, id: number): number | undefined {
  return mob.rowClocks?.find((row) => row.id === id)?.regenHours ?? mob.regenHours;
}

type Found = Pick<WorldMob, 'name' | 'disposition' | 'experience'> & {
  realmTypes?: number[] | undefined;
};

/** The bosses as they are gathered, and every name that keeps a shop. */
class Gathering {
  private readonly byKey = new Map<string, RealmBoss>();
  private readonly shopkeepers = new Set<string>();

  add(
    mob: Found | undefined,
    regenHours: number | undefined,
    placing: BossPlacing,
    at?: WorldRoom,
    say: string | null = null
  ): void {
    if (mob === undefined || regenHours === undefined || regenHours <= 0 || !isFought(mob)) return;
    const key = bossKey({ name: mob.name, regenHours });
    const had = this.byKey.get(key);
    const stays = mob.realmTypes?.every((type) => type === STATIONARY_TYPE) ?? false;
    const boss = had ?? { name: mob.name, regenHours, placing, rooms: [], say, stays };
    if (had === undefined) this.byKey.set(key, boss);
    // A room outranks the command that also brings it: it needs nothing typed.
    if (at === undefined || boss.placing !== placing) return;
    const room = roomId(at.map, at.room);
    if (boss.rooms.every((kept) => kept.room !== room))
      boss.rooms.push({ room, roomName: at.name });
  }

  shopkeeper(name: string): void {
    this.shopkeepers.add(name);
  }

  all(): RealmBoss[] {
    return [...this.byKey.values()].filter((boss) => !this.shopkeepers.has(boss.name));
  }
}

function gather(graph: BossGraph): RealmBoss[] {
  const found = new Gathering();
  const kept = [...graph.everyRoom()];
  for (const room of kept) {
    if (room.npcId === undefined) continue;
    const mob = graph.residentEntities(room)[0];
    if (mob === undefined) continue;
    if (room.shop !== undefined) found.shopkeeper(mob.name);
    // The room's own row says what it is; only the name says whether it walks.
    else {
      const { realmTypes } = graph.mob(mob.name) ?? {};
      found.add({ ...mob, realmTypes }, mob.regenHours, 'room', room);
    }
  }
  const row = (id: number, placing: BossPlacing, at?: WorldRoom, say?: string): void => {
    const mob = graph.mobById(id);
    if (mob !== undefined) found.add(mob, hoursOf(mob, id), placing, at, say);
  };
  for (const room of kept) {
    for (const command of room.commands ?? []) {
      for (const id of command.summons ?? []) row(id, 'command', room, command.say[0]);
    }
  }
  for (const room of kept) {
    if (room.lair !== undefined) for (const id of parseLair(room.lair).ids) row(id, 'lair');
    for (const id of room.wanderers ?? []) row(id, 'lair');
  }
  // What only a spell or a death brings: no room to name, but it can be met.
  for (const name of graph.mobNames()) {
    const mob = graph.mob(name);
    found.add(mob, mob?.regenHours, 'unknown');
  }
  return found.all();
}

/** Each realm's bosses, read once per graph. */
const read = new WeakMap<BossGraph, RealmBoss[]>();

export function realmBosses(graph: BossGraph): readonly RealmBoss[] {
  const had = read.get(graph);
  if (had !== undefined) return had;
  const bosses = gather(graph);
  read.set(graph, bosses);
  return bosses;
}
