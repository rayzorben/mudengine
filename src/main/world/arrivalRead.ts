/**
 * The rooms on a walk's way, weighed against the character on the route
 * worker (`lapWorker.ts`): each lair's monsters, how many are expected up,
 * the rounds a kill takes and the health it costs. Main folds the answer into
 * time at each step (`estimateArrival`). See `mudengine-automation` ›
 * parts/walking.md › *The time to the destination*.
 */
import type { ArrivalHealth, RoomMonster, RoomOnTheWay } from '../../shared/arrival';
import type { RealmFamily } from '../../shared/realm';
import { weighVerdicts } from '../../shared/verdict';
import type { RoomId } from '../../shared/world';
import { tuning } from '../app/tuning';
import type { Weighing } from './lairWeigh';
import type { WorldGraph } from './WorldGraph';

/** What a walk's time is worked out with, read off the character as it stands (`Errands.arrivalFigures`). */
export interface ArrivalReading {
  family: RealmFamily | null;
  /** What monsters are weighed against (`Errands.weighing`). */
  weighing: Weighing;
  /** The round, and the step where the walk has measured none, at the realm's speed. */
  roundSeconds: number;
  stepMs: number;
  /** Whether the walk fights what it meets (auto-combat on). */
  fights: boolean;
  health: ArrivalHealth | null;
}

/** One batch of rooms to weigh. Plain data: it crosses to the worker. */
export type ArrivalAsk = Pick<ArrivalReading, 'family' | 'weighing'> & { rooms: RoomId[] };

/** Where the rooms of a walk are weighed: on a worker, or nowhere. */
export interface ArrivalPlanner {
  /** The rooms weighed over the realm read from `file`; null where no worker can weigh them. */
  arrival(file: string | null, ask: ArrivalAsk): Promise<RoomOnTheWay[] | null>;
}

export type ArrivalWorld = Pick<WorldGraph, 'byId' | 'lair' | 'lairEntities'>;

/**
 * Each room in `ask.rooms`, in order, with the monsters its lair names. A
 * lair's cap (`WorldLair.max`) is shared out among the rows it names, as a
 * lair spawns any of them, and `tuning.arrival.fillLikely` and its two
 * bounds say how much of it is expected up when a walk comes in.
 */
export function weighArrival(world: ArrivalWorld, ask: ArrivalAsk): RoomOnTheWay[] {
  const { fillLow, fillLikely, fillHigh } = tuning().arrival;
  return ask.rooms.map((id) => {
    const room = world.byId(id);
    if (room === undefined) return { room: id, name: '', monsters: [] };
    const lair = world.lair(room, ask.family);
    const entities = lair === null || lair.mobs.length === 0 ? [] : world.lairEntities(room);
    if (lair === null || entities.length === 0) return { room: id, name: room.name, monsters: [] };
    const verdicts = weighVerdicts(entities, ...ask.weighing);
    // A lair stating no cap is counted at one of each monster it names, never at fewer.
    const share = Math.max(1, lair.max ?? entities.length) / entities.length;
    const byName = new Map<string, RoomMonster>();
    for (const [index, entity] of entities.entries()) {
      const verdict = verdicts[index];
      const held = byName.get(entity.name);
      const count = {
        low: share * fillLow + (held?.count.low ?? 0),
        likely: share * fillLikely + (held?.count.likely ?? 0),
        high: share * fillHigh + (held?.count.high ?? 0)
      };
      // Two rows of one name: the slower kill, since the walk cannot choose which spawned.
      const rounds = worse(held?.rounds ?? null, verdict?.rounds?.value ?? null);
      const cost = worse(held?.cost ?? null, verdict?.cost?.value ?? null);
      byName.set(entity.name, { name: entity.name, count, rounds, cost });
    }
    return { room: id, name: room.name, monsters: [...byName.values()] };
  });
}

function worse(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  return b === null ? a : Math.max(a, b);
}
