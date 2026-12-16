/**
 * A lair weighed against a character: what one pass through it is expected to
 * take, and the chance of dying to one monster the odds book has not run.
 * The room appraisal's arithmetic (`weighVerdicts`) on a lair's monsters, as
 * the session weighs them (`Errands`) and as a route read weighs them on the
 * route worker (`routeRead.ts`). See `mudengine-world` › `parts/routing.md`.
 */
import type { MobEntity } from '../../shared/entities';
import { attacksOnSight, type Standing } from '../../shared/mobs';
import type { RealmFamily } from '../../shared/realm';
import {
  lairPass,
  roadPass,
  weighVerdicts,
  type LairPass,
  type Verdict
} from '../../shared/verdict';
import { roomId, type RoomId, type WorldRoom } from '../../shared/world';
import { tuning } from '../app/tuning';
import type { LairCosts, WeighedLair } from './LairCosts';
import type { WorldGraph } from './WorldGraph';

/** What `weighVerdicts` weighs monsters against: its arguments after the monsters. */
export type Weighing =
  Parameters<typeof weighVerdicts> extends [unknown, ...infer Against] ? Against : never;

/** What a lair is weighed with. */
export interface LairWeighing {
  world: Pick<WorldGraph, 'byId' | 'lair' | 'lairEntities' | 'buildMobEntity'>;
  family: RealmFamily | null;
  /** The monsters the wire timed coming into a room (`RoomClocks.wanderers`); null where too few. */
  came(room: RoomId): readonly string[] | null;
  /** The appraisal of these monsters against the character as it stands. */
  verdicts(entities: readonly MobEntity[]): Verdict[];
  /** Who the character is to a monster deciding whether to attack on sight. */
  standing: Standing;
}

/**
 * One room's lair, weighed: what one pass through it is expected to take, in
 * hit points, and whether the wire settles that it happens at all.
 *
 * Only what attacks on sight counts (`attacksOnSight`, against the
 * character's own standing): a passive monster is walked past, a hostile one
 * gets its round, and one whose disposition nobody has read is priced as
 * hostile, since an unknown is never the reassuring answer. `lairPass` marks
 * that one as unevidenced, so the router discourages the room and does not
 * wall it. A stated lair's pass reads its text and the character; who came
 * into a room is that room's own (`WeighedLair.statedLair`).
 */
export function weighedLair(parts: LairWeighing, id: RoomId): WeighedLair {
  const { world } = parts;
  const room = world.byId(id);
  if (room === undefined) return { pass: null, statedLair: false };
  const lair = world.lair(room, parts.family);
  const stated = lair !== null && lair.mobs.length > 0;
  const came = stated ? null : parts.came(id);
  if (!stated && came === null) return { pass: null, statedLair: false };
  /*
   * By the rows the lair names, never by name (todo 01, 2026-09-10): a name
   * folds every row sharing it and takes the worst, and the guard post on
   * the Hillside Path was priced as an 830-HP gnoll scout that swings four
   * times a round when the row it names is the 100-HP one that lands a blow
   * in twenty-five. See `WorldGraph.lairEntities`. A room with no lair is
   * priced by name, which is all the wire gave for who came.
   */
  const entities =
    came === null
      ? world.lairEntities(room)
      : came.map((name) => world.buildMobEntity(name, { at: id }));
  if (entities.length === 0) return { pass: null, statedLair: stated };
  const verdicts = parts.verdicts(entities);
  const rounds = tuning().world.passRounds;
  const opens = (index: number): boolean | null =>
    attacksOnSight(
      entities[index]?.disposition ?? null,
      entities[index]?.abilities,
      parts.standing
    );
  const pass =
    came === null
      ? lairPass(verdicts, lair?.max ?? null, rounds, opens)
      : roadPass(verdicts, tuning().world.wanderersAtOnce, rounds, opens);
  return { pass, statedLair: stated };
}

/**
 * The weighed pass for a room, kept in `costs` until `fitness` moves: its
 * lair's, or for a room with none, what the wire timed coming into it. Null
 * where the room has neither.
 */
export function passHere(
  costs: LairCosts,
  fitness: string,
  room: WorldRoom,
  came: (room: RoomId) => readonly string[] | null
): LairPass | null {
  const id = roomId(room.map, room.room);
  if (!room.lair && came(id) === null) return null;
  return costs.at(fitness, id, room.lair);
}

/**
 * The chance of dying fighting one monster, off the realm's numbers, for a
 * fight the odds book has not run: the health the fight is expected to cost
 * (`Verdict.cost`, a bound, so it errs toward danger) over the health the
 * character has now, at most one. Null where either is unread.
 */
export function fightGuesser(
  health: number | null,
  weighing: Weighing
): (mob: MobEntity) => number | null {
  if (health === null || !(health > 0)) return () => null;
  return (mob) => {
    const cost = weighVerdicts([mob], ...weighing)[0]?.cost?.value ?? null;
    return cost === null ? null : Math.min(1, Math.max(0, cost / health));
  };
}
