/**
 * A route read planned from plain data, on the route worker (`lapWorker.ts`)
 * or on main: the route panel's read of the way to a room, priced as the
 * character's own walk is. The hosted client's main thread was held 8.2 s,
 * 3.1 s and 2.8 s by three such reads in three hours, with nine characters'
 * sockets behind it (2026-12-16 UTC). What crosses is the walk's traveller
 * without its functions, the figures they are rebuilt from (`walkFunctions`)
 * and the odds book as a table (`oddsTable.ts`). A fight the table lacks is
 * answered as the book answers one it has not run, and said back for main to
 * put to the book. See `mudengine-world` › `parts/routing.md` › *A route read
 * that takes long is planned on the route worker*.
 */
import { standingOf, type CharacterState } from '../../shared/character';
import type { RealmFamily } from '../../shared/realm';
import { weighVerdicts } from '../../shared/verdict';
import type { RoomId, Route } from '../../shared/world';
import { fightOdds } from './fightOdds';
import { LairCosts } from './LairCosts';
import { fightGuesser, passHere, weighedLair, type Weighing } from './lairWeigh';
import { lapFunctions, type LapWorld, type PlainTraveller } from './lapLegs';
import { leg } from './navigation/plan';
import { planRealmOf } from './navigation/realm';
import { affordsWith, type Purse } from './navigation/purse';
import { tableOdds, type FightOwed, type OddsTable } from './oddsTable';
import type { RouteOptions, Traveller } from './Router';
import { lairRunner, type RunCharacter } from './runRisk';
import { healthOf, roomHazardShare, walkFunctions } from './walkPrices';
import type { WorldGraph } from './WorldGraph';

/** What the walk's prices are rebuilt from (`Errands.travellerNow` reads the same off the session). */
export interface ReadFigures {
  /** The character as a lair and a run read it: its standing, load, Stealth and health. */
  character: RunCharacter & { vitals: Pick<CharacterState['vitals'], 'hp' | 'hpMax'> };
  /** The server's family: which rows a lair names, and the run's move delay. */
  family: RealmFamily | null;
  /** What monsters are weighed against (`Errands.weighing`). */
  weighing: Weighing;
  /** The monsters the wire timed coming into each room (`RoomClocks.everyWanderers`). */
  came: ReadonlyMap<RoomId, readonly string[]>;
  /** Whether the walk sneaks (`movement.sneak`) and fights what it meets (auto-combat on). */
  sneak: boolean;
  fights: boolean;
  /** The round, and the step where the family states no move delay, at the realm's speed. */
  roundSeconds: number;
  stepMs: number;
}

/** One route read. Plain data: it crosses to the worker. */
export interface RouteReadAsk {
  from: RoomId;
  to: RoomId;
  options: RouteOptions;
  /** The walk's traveller, its functions dropped (`plainTraveller`). */
  traveller: PlainTraveller;
  purse: Purse;
  figures: ReadFigures;
  odds: OddsTable;
  /**
   * A lap's leg: planned by distance as `Errands.lapTraveller` plans one, the
   * lair, the run and the room's damage unpriced. Absent, a walk's prices.
   */
  lap?: true;
}

export interface RouteReadAnswer {
  route: Route;
  /** The fights the plan read or asked that the table did not hold. */
  owed: FightOwed[];
}

export type ReadWorld = LapWorld &
  Pick<
    WorldGraph,
    | 'byId'
    | 'lair'
    | 'lairOf'
    | 'lairEntities'
    | 'buildMobEntity'
    | 'wandererEntities'
    | 'mobAsPrinted'
    | 'item'
  >;

/** One route read, planned as `Errands.routeBetween` plans a walk to be read. */
export function planRouteRead(world: ReadWorld, ask: RouteReadAsk): RouteReadAnswer {
  const { figures, traveller: plain } = ask;
  const { character, weighing } = figures;
  const standing = standingOf(character);
  const table = tableOdds(world, ask.odds, standing);
  const came = (room: RoomId): readonly string[] | null => figures.came.get(room) ?? null;
  // One ask's own table of weighed lairs: nothing outlasts the read, so no fitness names it.
  const costs = new LairCosts((room) =>
    weighedLair(
      {
        world,
        family: figures.family,
        came,
        verdicts: (entities) => weighVerdicts(entities, ...weighing),
        standing
      },
      room
    )
  );
  const run = lairRunner({
    state: character,
    movement: { sneak: figures.sneak },
    family: figures.family,
    world,
    lairOdds: table.readers.lairKnown,
    passOdds: table.readers.passKnown,
    mobOdds: table.readers.mobKnown,
    fights: figures.fights,
    guess: fightGuesser(character.vitals.hp, weighing),
    roundSeconds: figures.roundSeconds,
    stepMs: figures.stepMs
  });
  const walk = walkFunctions({
    pass: (room) => passHere(costs, '', room, came),
    run,
    hazard: (room, carrying) =>
      roomHazardShare(world, room, plain, carrying, healthOf(character.vitals, true)),
    health: (maxStandsIn) => healthOf(character.vitals, maxStandsIn),
    keys: plain.keys ?? []
  });
  // A lap's leg keeps the damage each step is marked with and prices none of it.
  const prices =
    ask.lap === true ? { lairDamage: walk.lairDamage, ...lapFunctions(world, plain) } : walk;
  const traveller: Traveller = { ...plain, ...prices };
  const route = leg(
    planRealmOf(world),
    {
      fight: (monster, room) => fightOdds(table.readers, world, monster, room),
      affords: (item, room) => affordsWith(world, ask.purse, item, room)
    },
    ask.from,
    ask.to,
    traveller,
    ask.options
  );
  return { route, owed: table.owed() };
}
