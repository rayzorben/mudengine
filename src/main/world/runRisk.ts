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
import { oddsOwed, type Odds } from '../../shared/survival';
import { parseLair, roomId, type RoomId, type Route, type WorldRoom } from '../../shared/world';
import { tuning } from '../app/tuning';
import { wanderersOf, type WandererWorld } from './wanderersIn';

/** Who the character is to a monster deciding whether to open on it (`standingOf`). */
type StandingState = Parameters<typeof standingOf>[0];

/**
 * What a run reads of the character: its standing, its load and its Stealth.
 * A pricer kept between searches is kept by these (`Errands.runnerNow`), so
 * a field read here is one named there.
 */
export type RunCharacter = StandingState & {
  progress: Pick<CharacterState['progress'], 'stealthSkill'>;
};

export interface RunRiskParts {
  state: RunCharacter;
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
  /**
   * How many fights the odds hold now (`OddsBook.fightsRun`), for a pricer
   * kept from one search to the next: a room read while a fight of its was
   * pending is read again once the count has moved. Absent, a pricer is made
   * for one reading and keeps every room.
   */
  fightsRun?: () => number;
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
  state: StandingState
): readonly MobEntity[] | null {
  if (mobs.length === 0) return null;
  const standing = standingOf(state);
  return mobs.filter((mob) => !waitsToBeStruck(mob, standing));
}

/** Whether every monster named waits to be struck: none opens, and none is unweighed. */
export function noneOpens(mobs: readonly MobEntity[], state: StandingState): boolean {
  return openingOn(mobs, state)?.length === 0;
}

/** Whether one monster may open on the character (`openingOn`). */
export function opensOn(mob: MobEntity, state: StandingState): boolean {
  return openingOn([mob], state)?.length === 1;
}

/**
 * The likeliest follower among the monsters that may open on the character:
 * the highest `follows`, unread counted as following every move. None where
 * every monster is settled not to attack; every move where none is known.
 */
function followsOf(mobs: readonly MobEntity[], state: StandingState): number | null {
  const opening = openingOn(mobs, state);
  if (opening === null) return null;
  let most = 0;
  for (const mob of opening) {
    if (mob.follows === undefined) return null;
    most = Math.max(most, mob.follows);
  }
  return most;
}

/** What a run past a room comes to: a `RunLair` less the room, which every room of the same monsters shares. */
export type RunPast = Pick<RunLair, 'rounds' | 'death'> & {
  /** The chance a sneak keeps the room's lair from seeing the character; 0 for wanderers. */
  unseen: number;
};

/**
 * A run past one lair, or a room's wanderers, stepping into `room` from
 * `from`; null where the room has neither.
 */
export type LairRunner = (room: WorldRoom, from: RoomId) => RunPast | null;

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
 * A lair's monsters, or a list of wanderers, as a pricer keeps them for every
 * room holding the same: what may get at a runner (empty where each waits to
 * be struck), the answers worked from that per count of monsters in the room
 * left, and, where a fight of theirs was pending, the count of fights run
 * they were read at.
 */
interface MonstersRead {
  read: readonly Exposure[];
  answers: Map<number, RunPast>;
  pendingAt: number | null;
}

/**
 * Runs past lairs and wanderers for one character as it stands: their rounds
 * and the chance they kill, a fight that has not run with no death figure.
 * Everything that does not hang on the room is read once, and each answer is
 * kept, because the router asks for every room it expands (todo 23 measured a
 * plan at 2.7 times as long reading them per edge).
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
   * Kept per lair as the realm writes it and per list of wanderers, never per
   * room: nothing read here is the room's own but the room left, and the
   * realm holds each list once for every room of its group
   * (`wandererEntities`). Kept per room, one search across Paradigm held 96 MB
   * and read each list again for every room sharing it (2026-12-14). A fight
   * the odds hold never changes, so monsters whose fights were all in are
   * read once; read with a fight pending, or answered with an earlier run
   * (`oddsOwed`), again when another has run.
   */
  const lairs = new Map<string, MonstersRead>();
  const lists = new WeakMap<readonly MobEntity[], MonstersRead>();
  const holds = (known: MonstersRead | undefined): known is MonstersRead =>
    known !== undefined && (known.pendingAt === null || known.pendingAt === parts.fightsRun?.());
  /** Monsters read now; `build` asks each fight through `asked`, which notes one the book still owes. */
  const readNow = (build: (asked: (odds: Odds) => Odds) => Exposure[]): MonstersRead => {
    let pending = false;
    const read = build((odds) => {
      if (oddsOwed(odds)) pending = true;
      return odds;
    });
    return { read, answers: new Map(), pendingAt: pending ? (parts.fightsRun?.() ?? null) : null };
  };
  /*
   * One guess per monster row, never per name: two rows of one name differ in
   * health and damage. A row's entity carries its name's `ids`, every row of
   * the name, and its own number as `row` (`Catalogue.rowEntity`), so the row
   * is the key where there is one. By `ids` alone the first row guessed
   * answered for its twins, and which was first hung on the rooms a search
   * reached first (2026-12-14).
   */
  const guesses = new Map<number | string, number | null>();
  const guessOf = (mob: MobEntity): number | null => {
    if (parts.guess === undefined) return null;
    const key = mob.row?.id ?? mob.ids?.join(',') ?? mob.name;
    const known = guesses.get(key);
    if (known !== undefined) return known;
    const guessed = parts.guess(mob);
    guesses.set(key, guessed);
    return guessed;
  };
  /** What the room holds, read; null where nothing is in it. */
  const own = (room: WorldRoom): MonstersRead | null => {
    if (room.lair !== undefined) {
      const known = lairs.get(room.lair);
      if (holds(known)) return known;
      const mobs = world.lairEntities(room);
      const here = readNow((asked) =>
        // A lair where every monster waits to be struck gets no round in on a runner (todo 31).
        noneOpens(mobs, state)
          ? []
          : [exposed(mobs, 1, asked(parts.passOdds(room)), followsOf(mobs, state))]
      );
      lairs.set(room.lair, here);
      return here;
    }
    const list = world.wandererEntities(room);
    if (list.length === 0) return null;
    const known = lists.get(list);
    if (holds(known)) return known;
    const here = readNow((asked) =>
      // A wanderer that waits to be struck gets no round in on a runner.
      wanderersOf(room, world).flatMap(({ entity, chance }) => {
        if (!opensOn(entity, state)) return [];
        const odds = asked(parts.mobOdds(entity.name));
        const run = exposed([entity], chance, odds, followsOf([entity], state));
        // An unrun fight takes the realm's numbers (`guess`).
        if (parts.fights === true) return [{ ...run, fought: lostFight(odds) ?? guessOf(entity) }];
        return [odds.kind === 'run' ? run : { ...run, guessed: guessOf(entity) }];
      })
    );
    lists.set(list, here);
    return here;
  };
  /*
   * The answer is kept per count of monsters in the room left, the one thing
   * the room left changes: a plan asks each room from every door into it in
   * every search (Festus's hosted client, 2026-12-11: 0.9 s of a 1.7 s
   * search, a third of it sorting the same horizons again).
   */
  return (room, from) => {
    const here = own(room);
    if (here === null) return null;
    const { read, answers } = here;
    // The sneak is rolled on the room left (`Exits.cs:144`); players there are not counted, being unknown.
    const others = sneaks ? heldIn(world.byId(from)) : 0;
    const known = answers.get(others);
    if (known !== undefined) return known;
    let rounds = 0;
    let unseen = 0;
    let death: number | null = 0;
    for (const each of read) {
      if (each.fought !== undefined) {
        rounds += each.chance * each.rounds;
        death = each.fought === null || death === null ? null : death + each.chance * each.fought;
        continue;
      }
      const hidden = sneaks && !each.seen ? sneakHolds(stealth, others) : 0;
      if (room.lair !== undefined) unseen = hidden;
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
    const answer: RunPast = { rounds, unseen, death: death === null ? null : Math.max(0, death) };
    answers.set(others, answer);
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
  const lairs = route.steps.flatMap((step): RunLair[] => {
    const room = parts.world.byId(step.to);
    if (room === undefined) return [];
    const past = run(room, step.from);
    if (past === null) return [];
    const { rounds, death } = past;
    return [{ room: roomId(room.map, room.room), name: step.name, rounds, death }];
  });
  return { death: runDeath(lairs), lairs };
}
