/**
 * A route's risk when it is run (todos 15 and 23): each lair on it, the rounds
 * its monsters get in on a character passing with combat off (the move against
 * the round, the banked first round, the rooms a follower stays on, nothing
 * where a sneak holds past monsters that do not see hidden) and the chance
 * those rounds kill, off the odds book's pass of the lair, where only what
 * attacks on sight swings (todo 31); and a room with no
 * lair by the monsters that may wander in with the character (`wanderersOf`,
 * todo 25), each by its own fight. The router prices a room by `lairRunner` and the panel's
 * *Run it* chance is `runRiskOf`. See `src/shared/runPass.ts` for the
 * server's rules it rests on.
 */
import { SEE_HIDDEN_ABILITY, carriesAbility } from '../../shared/abilities';
import { standingOf, type CharacterState } from '../../shared/character';
import type { MovementConfig } from '../../shared/config';
import type { MobEntity } from '../../shared/entities';
import { waitsToBeStruck } from '../../shared/mobs';
import type { RealmFamily } from '../../shared/realm';
import {
  followRooms,
  passTicks,
  runDeath,
  runRounds,
  sneakHolds,
  standingAfter,
  type RunLair,
  type RunRisk
} from '../../shared/runPass';
import type { Odds } from '../../shared/survival';
import { parseLair, roomId, type RoomId, type Route, type WorldRoom } from '../../shared/world';
import { tuning } from '../app/tuning';
import { wanderersOf, type WandererWorld } from './wanderersIn';

export interface RunRiskParts {
  state: CharacterState;
  movement: Pick<MovementConfig, 'sneak'>;
  family: RealmFamily | null;
  world: WandererWorld & {
    byId(id: RoomId): WorldRoom | undefined;
    lairEntities(room: WorldRoom): MobEntity[];
  };
  /** The lair hunted, as auto-combat fights it: the walk's figure (`routeChances`). */
  lairOdds(room: WorldRoom): Odds;
  /** The lair run past, nobody struck: the run's figure (`OddsBook.pass`). */
  passOdds(room: WorldRoom): Odds;
  /** One monster fought alone, arrivals and all: a wanderer's fight. */
  mobOdds(name: string): Odds;
  /**
   * Whether the walk fights what it meets (auto-combat on): a wanderer is then
   * priced by losing the fight, not by being run past (the user, 2026-11-03).
   * Absent is a run.
   */
  fights?: boolean;
  /**
   * The chance of dying fighting one monster, from the realm's numbers, for a
   * fight the odds book has not run; null where they cannot say. Absent leaves
   * an unrun fight with no figure, as the panel's chances want.
   */
  guess?: (mob: MobEntity) => number | null;
  /** `tuning.hunting` at the realm's speed (`atSpeed`): the round, and the step where the family states no move delay. */
  roundSeconds: number;
  stepMs: number;
}

/** The chance of losing a fight the odds book has run; null where it has not. */
export function lostFight(odds: Odds): number | null {
  return odds.kind === 'run' ? 1 - odds.survival.survives : null;
}

/** The monsters a lair holds at its cap; none where the room has no lair. */
function heldIn(room: WorldRoom | undefined): number {
  if (room?.lair === undefined) return 0;
  return parseLair(room.lair).max ?? 0;
}

/**
 * The monsters of a lair or a wanderer that may open on the character: all
 * but those settled not to attack on sight. Null where it names none it can
 * weigh, which is never the reassuring answer.
 */
export function openingOn(
  mobs: readonly MobEntity[],
  state: CharacterState
): readonly MobEntity[] | null {
  if (mobs.length === 0) return null;
  const standing = standingOf(state);
  return mobs.filter((mob) => !waitsToBeStruck(mob, standing));
}

/** Whether every monster named waits to be struck: none opens, and none is unweighed. */
export function noneOpens(mobs: readonly MobEntity[], state: CharacterState): boolean {
  return openingOn(mobs, state)?.length === 0;
}

/** Whether one monster may open on the character (`openingOn`). */
export function opensOn(mob: MobEntity, state: CharacterState): boolean {
  return openingOn([mob], state)?.length === 1;
}

/**
 * The likeliest follower among the monsters that may open on the character:
 * the highest `follows`, unread counted as following every move. None where
 * every monster is settled not to attack; every move where none is known.
 */
function followsOf(mobs: readonly MobEntity[], state: CharacterState): number | null {
  const opening = openingOn(mobs, state);
  if (opening === null) return null;
  let most = 0;
  for (const mob of opening) {
    if (mob.follows === undefined) return null;
    most = Math.max(most, mob.follows);
  }
  return most;
}

/**
 * A run past one lair, or a room's wanderers, stepping into `room` from
 * `from`; null where the room has neither.
 */
export type LairRunner = (room: WorldRoom, from: RoomId) => RunLair | null;

/**
 * What may get at a runner in one room: the lair whole, or one of the room's
 * wanderers, how likely it is there, its rounds and the fight they are read off.
 */
interface Exposure {
  chance: number;
  rounds: number;
  seen: boolean;
  standing: (rounds: number) => number | null;
  /** A wanderer the walk fights: its death when met, sneak aside; `rounds` stays the run's. */
  fought?: number | null;
  /** A wanderer run past whose fight has not run: the whole fight's death off the realm's numbers. */
  guessed?: number | null;
}

/**
 * Runs past lairs and wanderers for one character as it stands: their rounds
 * and the chance they kill, a fight that has not run with no death figure.
 * Everything that does not hang on the room is read once, and each room's
 * answer is kept, because the router asks for every room it expands (todo 23
 * measured a plan at 2.7 times as long reading them per edge).
 */
export function lairRunner(parts: RunRiskParts): LairRunner {
  const { state, world } = parts;
  const { encumbrance, encumbranceMax } = state.inventory;
  const ticks = passTicks(
    encumbrance,
    encumbranceMax,
    parts.family,
    parts.stepMs,
    parts.roundSeconds * 1000
  );
  const stealth = state.progress.stealthSkill;
  // The walker sneaks before each step where the setting asks and the sheet allows (`walk/Sneak.ts`).
  const sneaks = parts.movement.sneak && stealth !== null && stealth > 0;
  const { runFirstRounds, runFollowRooms } = tuning().world;
  const exposed = (
    mobs: readonly MobEntity[],
    chance: number,
    odds: Odds,
    follows: number | null
  ): Exposure => ({
    chance,
    rounds: runRounds({
      ticks,
      firstRounds: runFirstRounds,
      followRooms: followRooms(follows, runFollowRooms)
    }),
    seen: mobs.some((mob) => carriesAbility(mob.abilities, SEE_HIDDEN_ABILITY)),
    // Read off a pass for a lair (`passOdds`): a hunt strikes what waits, and it joins.
    standing: (rounds: number) =>
      odds.kind === 'run' ? standingAfter(odds.survival.horizons, rounds) : null
  });
  /*
   * The room's own half, kept per room: only the sneak reads the room left.
   * Null where nothing is in the room; empty where what is waits to be struck.
   */
  const kept = new WeakMap<WorldRoom, readonly Exposure[] | null>();
  // One guess per monster row, never per name: two rows of one name differ in health and damage.
  const guesses = new Map<string, number | null>();
  const guessOf = (mob: MobEntity): number | null => {
    if (parts.guess === undefined) return null;
    const key = mob.ids?.join(',') ?? mob.name;
    const known = guesses.get(key);
    if (known !== undefined) return known;
    const guessed = parts.guess(mob);
    guesses.set(key, guessed);
    return guessed;
  };
  const own = (room: WorldRoom): readonly Exposure[] | null => {
    const known = kept.get(room);
    if (known !== undefined) return known;
    let read: Exposure[] | null;
    if (room.lair !== undefined) {
      const mobs = world.lairEntities(room);
      // A lair where every monster waits to be struck gets no round in on a runner (todo 31).
      read = noneOpens(mobs, state)
        ? []
        : [exposed(mobs, 1, parts.passOdds(room), followsOf(mobs, state))];
    } else {
      const met = wanderersOf(room, world);
      // A wanderer that waits to be struck gets no round in on a runner.
      read =
        met.length === 0
          ? null
          : met.flatMap(({ entity, chance }) => {
              if (!opensOn(entity, state)) return [];
              const odds = parts.mobOdds(entity.name);
              const run = exposed([entity], chance, odds, followsOf([entity], state));
              // An unrun fight takes the realm's numbers (`guess`).
              if (parts.fights === true)
                return [{ ...run, fought: lostFight(odds) ?? guessOf(entity) }];
              return [odds.kind === 'run' ? run : { ...run, guessed: guessOf(entity) }];
            });
    }
    kept.set(room, read);
    return read;
  };
  /*
   * The answer is kept per room and per count of monsters in the room left,
   * the one thing the room left changes: a plan asks each room from every
   * door into it in every search (Festus's hosted client, 2026-12-11: 0.9 s of
   * a 1.7 s search, a third of it sorting the same horizons again).
   */
  const answers = new WeakMap<WorldRoom, Map<number, RunLair>>();
  return (room, from) => {
    const read = own(room);
    if (read === null) return null;
    // The sneak is rolled on the room left (`Exits.cs:144`); players there are not counted, being unknown.
    const others = sneaks ? heldIn(world.byId(from)) : 0;
    const known = answers.get(room)?.get(others);
    if (known !== undefined) return known;
    let rounds = 0;
    let death: number | null = 0;
    for (const each of read) {
      if (each.fought !== undefined) {
        rounds += each.chance * each.rounds;
        death = each.fought === null || death === null ? null : death + each.chance * each.fought;
        continue;
      }
      const hidden = sneaks && !each.seen ? sneakHolds(stealth, others) : 0;
      const got = each.rounds * (1 - hidden);
      rounds += each.chance * got;
      if (got <= 0) continue;
      const standing = each.standing(got);
      // Unrun, a run past is charged the whole fight's guess, less a sneak that holds: a bound.
      const guessed = each.guessed ?? null;
      const lost =
        standing !== null ? 1 - standing : guessed === null ? null : guessed * (1 - hidden);
      // Each is the one met on this pass, so the deaths add at their chances.
      death = lost === null || death === null ? null : death + each.chance * lost;
    }
    const answer: RunLair = {
      room: roomId(room.map, room.room),
      name: room.name,
      rounds,
      death: death === null ? null : Math.max(0, death)
    };
    const here = answers.get(room) ?? new Map<number, RunLair>();
    answers.set(room, here.set(others, answer));
    return answer;
  };
}

export function runRiskOf(route: Route, parts: RunRiskParts): RunRisk {
  const run = lairRunner(parts);
  /*
   * Every lair and room of wanderers, read by its own fight: a route planned without
   * lair pricing (a lap's) carries no figure on its steps, so their absence
   * is no answer.
   */
  const lairs = route.steps.flatMap((step) => {
    const room = parts.world.byId(step.to);
    const lair = room === undefined ? null : run(room, step.from);
    return lair === null ? [] : [{ ...lair, name: step.name }];
  });
  return { death: runDeath(lairs), lairs };
}
