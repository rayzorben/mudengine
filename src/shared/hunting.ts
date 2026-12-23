/**
 * Where to hunt, as the survey answers it (`session/huntSurvey.ts`): a spot
 * for every lair place and shelf loop the simulator rated (`hunt*.ts`), what
 * it is expected to pay with the realm's speed and pay laid over it, the
 * rate measured where the character hunted, and the order spots are ranked
 * in. The realm's clocks as the client reads them are here too. See
 * `mudengine-world` › `parts/hunting.md`.
 */
import { median } from './median';
import type { UiLookup } from './i18n';
import type { ExpectedFrom, Loop, LoopExpected, LoopStop } from './loops';
import type { CharacterState } from './character';
import type { Regeneration } from './prowess';
import type { RealmFamily } from './realm';
import type { RoomId } from './world';

/**
 * The server's clocks at a realm's speed (`atSpeed` builds them): each is the
 * server's own divided by `speed`. A figure the world database states in the
 * server's units (a lair's `Delay`) is divided where it is read.
 */
export interface HuntingConstants {
  /** How many times faster than the server's own clocks the realm runs (`RealmSpeed`). */
  speed: number;
  roundSeconds: number;
  restTickSeconds: number;
  passiveTickSeconds: number;
  /** The pass that refills a room a player stands in (`RegenTickTime`). */
  roomRegenSeconds: number;
  /** One step where the pack's weight is unknown: the measured movement round. */
  stepMs: number;
  greatermudRespawnOffsetSeconds: number;
}

/** The server clocks `atSpeed` divides; the rest are the client's own or no clock at all. */
type ServerClock =
  | 'roundSeconds'
  | 'restTickSeconds'
  | 'passiveTickSeconds'
  | 'roomRegenSeconds'
  | 'stepMs'
  | 'greatermudRespawnOffsetSeconds';

/**
 * The server's clocks at a realm's speed (`RealmSpeed`, GreaterMUD's
 * `GameSpeedMultiplier`): every server clock divided by it, the rest as given.
 * The one place the tuning clocks are scaled, so no reader mixes the two.
 */
export function atSpeed<T extends Pick<HuntingConstants, ServerClock>>(
  server: T,
  speed: number
): T & Pick<HuntingConstants, ServerClock | 'speed'> {
  const clocks = {} as Pick<HuntingConstants, ServerClock>;
  for (const key of [
    'roundSeconds',
    'restTickSeconds',
    'passiveTickSeconds',
    'roomRegenSeconds',
    'stepMs',
    'greatermudRespawnOffsetSeconds'
  ] as const satisfies readonly ServerClock[]) {
    clocks[key] = server[key] / speed;
  }
  return { ...server, ...clocks, speed };
}

/**
 * Where the realm's speed is kept between connections, by the address dialled
 * (`WorldBook`), so a connection's first survey and first fight run at it.
 */
export interface KeptSpeed {
  recall(): number | null;
  remember(speed: number): void;
}

/** Nowhere: a test, or a session with no home to write to. */
export const NOT_KEPT: KeptSpeed = { recall: () => null, remember: () => {} };

/**
 * What sitting gives back a second: the rest tick's figure every
 * `restTickSeconds` (`CalcRestTick`: resting `HPRegen × 3`, meditating
 * `GetBaseMARegen`) and the standing tick's every `passiveTickSeconds`
 * (`DoHPTick`, which runs whatever the character is doing).
 */
export function sittingPerSecond(
  perRestTick: number,
  perStandingTick: number,
  c: Pick<HuntingConstants, 'restTickSeconds' | 'passiveTickSeconds'>
): number {
  return perRestTick / c.restTickSeconds + perStandingTick / c.passiveTickSeconds;
}

/** Health a second the character wins back resting, at the realm's ticks; null where its regeneration is not known. */
export function restingHealthPerSecond(
  regen: Pick<Regeneration, 'health' | 'restingHealth'> | null,
  c: Pick<HuntingConstants, 'restTickSeconds' | 'passiveTickSeconds'>
): number | null {
  return regen === null ? null : sittingPerSecond(regen.restingHealth.value, regen.health.value, c);
}

/** One monster a spot spawns, priced against the character. */
/** One monster a spot is hunted for, as the simulator's row for it reads. */
export interface SpotMob {
  name: string;
  /** What a kill pays this character: the realm's own figure where a solo kill gave one, else the simulator's at the realm's scale, split among the party. */
  experience: number | null;
  /** Hit points a round beside it costs, on the simulator's average. */
  perRound: number | null;
}

export interface SpotEstimate {
  /** Exp an hour, or null where the simulator priced no hour: nothing the character does hurts it, or its mana gives out. */
  expPerHour: number | null;
  /**
   * The simulator's figure at the realm's speed and pay, before a measured
   * pace or a carried ratio scaled it (`withMeasured`): what a measured rate
   * is kept beside. Absent before `withMeasured` has run.
   */
  modelPerHour?: number | null;
  /**
   * What scaled `expPerHour` off the model, where something did: this spot's
   * own rate at a nearby level, or the realm's pace (`withMeasured`, todo 127).
   */
  scaledBy?: 'nearby' | 'pace';
  /**
   * What hunting it actually paid this character at this level, where a hunt
   * there lasted long enough to say, and when (todo 70). A measured rate
   * outranks `expPerHour` wherever a spot is ranked (`spotRate`).
   */
  measured?: { perHour: number; minutes: number; at: number } | null;
  /** Copper an hour its kills are expected to carry; null where a monster's coins are unknown. Nothing is ranked by it alone. */
  copperPerHour: number | null;
  /** Seconds a cleared room takes, the wait for one to refill included, and its parts: fighting, resting for hits and mana, waiting. */
  cycleSeconds: number | null;
  combatSeconds: number | null;
  restSeconds: number | null;
  waitSeconds: number | null;
  /** Rounds to kill one monster. */
  roundsPerKill: number | null;
  /** Not even its worst monster could take `trivialShare` of the bar off the character with nothing on: beneath this level. */
  trivial: boolean;
}

/**
 * `Rooms.Delay`, read as `Room.GetDelayInSeconds` reads it and then as the
 * family's regen actually compares it.
 *
 * Minutes; an Arena room's figure is seconds (the client cannot see the room
 * type, so `arena` is the caller's word) and a negative figure is seconds
 * outright. GreaterMUD then adds thirty seconds to the elapsed time before
 * comparing (`RegenSlot.cs:33`), so its lairs come back that much sooner —
 * measured 18–20s in a `Delay=1` lair against a nominal 60. Never below zero,
 * and null for a room that states no clock.
 *
 * GreaterMUD's `Delay` of 0 is a clock too: the elapsed minutes are at once
 * past it, so the room is refilled at its next regen: the regen pass every
 * `roomRegenSeconds` for a room a player stands in (`RegenTickTime`, 121),
 * and on every entry (`Player.cs:782`, `inEnteringRoom.Regen`). Read here as
 * the pass, the clock for a character standing in it; a loop that re-enters
 * it is priced by `refillsOnEntry`. Paradigm states 0 for its lairs, which
 * left every spot on orohost without a rate.
 */
export function respawnSeconds(
  delay: number | null | undefined,
  family: RealmFamily | null,
  /** At the realm's speed (`atSpeed`); without `speed`, the server's own clocks. */
  constants: Pick<HuntingConstants, 'greatermudRespawnOffsetSeconds' | 'roomRegenSeconds'> &
    Partial<Pick<HuntingConstants, 'speed'>>,
  arena = false
): number | null {
  if (delay === null || delay === undefined || !Number.isFinite(delay)) return null;
  if (delay === 0) return refillsOnEntry(delay, family) ? constants.roomRegenSeconds : null;
  // The stated figure is in the server's own time, so a sped-up realm runs it faster.
  const nominal = (delay > 0 ? delay * (arena ? 1 : 60) : Math.abs(delay)) / (constants.speed ?? 1);
  if (family !== 'greatermud') return nominal;
  return Math.max(0, nominal - constants.greatermudRespawnOffsetSeconds);
}

/**
 * One step of a walk, in milliseconds, from the pack's weight.
 *
 * GreaterMUD's `MoveCommand.cs:40`: `1100 + (Encum / MaxEnc)² × 2000`, floored
 * at 1,000. Slowness and Quickness move it by their ability sums and are not on
 * the sheet, so this is the plain figure — a floor for a slowed character. The
 * two figures are the status line's `Encum:` pair. Any other family, or a pack
 * nobody has weighed, prices the measured `fallbackMs` rather than a formula
 * the client has not read off that server.
 */
export function moveDelayMs(
  encumbrance: number | null,
  encumbranceMax: number | null,
  family: RealmFamily | null,
  fallbackMs: number
): number {
  if (family !== 'greatermud') return fallbackMs;
  if (encumbrance === null || encumbranceMax === null || encumbranceMax <= 0) return fallbackMs;
  return loadedMoveDelayMs(encumbrance, encumbranceMax);
}

/** `MoveCommand.cs:40`'s three figures: an empty pack's wait, what a full one adds, and the floor. */
const MOVE_DELAY = { emptyMs: 1100, fullMs: 2000, leastMs: 1000 };

/** The formula alone, for a pack of `encumbrance` out of a positive `encumbranceMax`. */
export function loadedMoveDelayMs(encumbrance: number, encumbranceMax: number): number {
  const share = Math.max(0, encumbrance) / encumbranceMax;
  return Math.max(
    MOVE_DELAY.leastMs,
    MOVE_DELAY.emptyMs + Math.trunc(share * share * MOVE_DELAY.fullMs)
  );
}

/**
 * The heaviest pack `loadedMoveDelayMs` gives `delayMs` or less for, or null
 * where an empty pack already waits longer: the formula read backwards.
 */
export function weightForMoveDelayMs(delayMs: number, encumbranceMax: number): number | null {
  const loadMs = delayMs - MOVE_DELAY.emptyMs;
  if (loadMs < 0) return null;
  return Math.floor(Math.sqrt(loadMs / MOVE_DELAY.fullMs) * encumbranceMax);
}

/**
 * Whether a lair is refilled whenever a player walks in: GreaterMUD reads a
 * `Delay` of 0 as at once past (`RegenSlot.cs:53`), and runs the room's regen
 * on every entry (`Player.cs:782`). The one reading of the column's 0, for
 * `respawnSeconds` and the survey both.
 */
export function refillsOnEntry(
  delay: number | null | undefined,
  family: RealmFamily | null
): boolean {
  return delay === 0 && family === 'greatermud';
}

/**
 * A stop's clock on a lap of `stops` stops: a refilling room on a lap of two
 * or more is re-entered every time, so it has nothing to wait for (0); a
 * single room is never left, and keeps its clock (the regen pass). The one
 * rule the estimate prices by and the loop's stops are built by.
 */
export function lapClock(respawn: number, refills: boolean, stops: number): number;
export function lapClock(respawn: number | null, refills: boolean, stops: number): number | null;
export function lapClock(respawn: number | null, refills: boolean, stops: number): number | null {
  return refills && stops >= 2 ? 0 : respawn;
}

/** One room a suggested loop visits. */
export interface HuntingRoom {
  id: RoomId;
  map: number;
  room: number;
  name: string;
  /** Fewest steps from where the character stands. */
  steps: number;
  /**
   * Seconds until this room makes monsters again, where the realm's data or
   * a timed refill says. `huntLoop` puts it on the stop it builds, and the
   * lap walks a stop only when its clock has come round (`LoopStop.every`).
   * A stop with no clock is always due.
   */
  respawnSeconds?: number;
}

/**
 * The order to walk a set of rooms in and what each leg costs: nearest
 * neighbour from the first room, closing back to it.
 *
 * `distance` is the sweep's own measurement between two rooms, or null where
 * one lies beyond the other's measured reach; then the leg is priced from the
 * two rooms' distances from the character — out to the farther and back — the
 * estimate the survey used before anything was measured. Greedy, so the first
 * `k` of the order are the ring a loop of `k` rooms walks, and `ringSteps(k)`
 * is its length.
 */
export function orderRing(
  rooms: readonly HuntingRoom[],
  distance: (from: RoomId, to: RoomId) => number | null
): { order: HuntingRoom[]; ringSteps: (rooms: number) => number } {
  const leg = (from: HuntingRoom, to: HuntingRoom): number =>
    distance(from.id, to.id) ?? Math.abs(to.steps - from.steps) + 2;
  const order: HuntingRoom[] = [];
  const legs: number[] = [];
  const left = [...rooms];
  let at = left.shift();
  while (at !== undefined) {
    order.push(at);
    if (left.length === 0) break;
    let pick = 0;
    let best = Number.POSITIVE_INFINITY;
    for (const [index, candidate] of left.entries()) {
      const cost = leg(at, candidate);
      if (cost < best) {
        best = cost;
        pick = index;
      }
    }
    legs.push(best);
    at = left.splice(pick, 1)[0];
  }
  const ringSteps = (count: number): number => {
    const k = Math.max(0, Math.min(count, order.length));
    if (k <= 1) return 0;
    const first = order[0]!;
    const last = order[k - 1]!;
    return legs.slice(0, k - 1).reduce((sum, value) => sum + value, 0) + leg(last, first);
  };
  return { order, ringSteps };
}

/**
 * What makes a room a hunting ground: a lair the world database states, a
 * room's own monster (`Rooms.NPC`), or refills timed on the wire in a room
 * the database gives neither (`spawns.ts`).
 */
export type HuntVia = 'lair' | 'resident' | 'seen';

/** How the survey is asked: for the character as it stands or as `as`, and what it keeps that it would leave out. */
export interface SurveyAsk {
  as?: CharacterState;
  /** The spots beneath this level, marked `estimate.trivial`. */
  beneath?: boolean;
  /** The spots the level ready would shut once trained, marked `closesWithTraining`. */
  gated?: boolean;
  /**
   * False leaves `HuntingAdvice.gated` empty. Listing the grounds behind a
   * level gate costs a whole-realm sweep for each level tried, so a reader
   * that only walks to a spot asks without them.
   */
  gatedGrounds?: boolean;
  /**
   * Which `maxSpots` of the ranked spots are handed back to walk, each
   * place's ring ordered: 0, the default, the best; 1 the next, and so on.
   * The rest come back in `unmeasured`.
   */
  page?: number;
  /**
   * Spots handed back on the first page wherever they rank: the ones an
   * extension has been paid by. Every spot measured at this level is already.
   */
  measure?: readonly string[];
}

/** One suggestion: a lair place or a shelf loop, the rooms it is fought in, and what it is worth. */
export interface HuntingSpot {
  /** The Hunting grounds card's key for it (`huntSpots.ts`), stable across asks. */
  key: string;
  /** What kind of ground: a lair place, a one-room ground, or a loop off the shelf. */
  via: HuntVia | 'loop';
  /** The monsters with a real share of its spawns, the commonest first. */
  mobs: SpotMob[];
  /** Seconds a cleared room takes to refill, at the realm's speed; null for a loop, whose stops are its own. */
  respawnSeconds: number | null;
  /** The rooms it is fought in, in walking order: a place's ring, or the lair rooms a loop's lap passes. */
  rooms: HuntingRoom[];
  /** Every stop in walking order, the first being where a hunt starts. */
  walk: HuntingRoom[];
  /** How many of its rooms the character can walk to. */
  roomCount: number;
  /** A shelf loop, run as it is filed; absent for a place, whose loop is built from `walk` (`huntLoop`). */
  loop?: Loop;
  /**
   * With a level ready to train, training it shuts the way back here (a lair
   * behind an exit for levels up to the current one, such as `Level: 0 to
   * 5`). Set only where the survey was asked to keep such grounds (`gated`);
   * otherwise they are left out and counted.
   */
  closesWithTraining?: true;
  estimate: SpotEstimate;
}

/**
 * A hunting ground the sweep reaches at any level and not at this one, behind
 * a level gate (todo 2322-01): listed below the spots with the gate, never
 * priced or walked.
 */
export interface GatedGround {
  key: string;
  /** The monsters, as the realm names them. */
  mobs: string[];
  /** The most a kill there pays, as the world database states it; null where none states it. */
  experience: number | null;
  /** How many of its rooms the sweep reached. */
  roomCount: number;
  /** Steps to its nearest room, through the gate. */
  steps: number;
  /** The least level the way there admits. */
  level: number;
}

/** What the survey was priced on besides the simulator's own figures. */
export interface HuntingAssumptions {
  family: RealmFamily | null;
  /** The realm's speed the simulator's hour was laid over (`RealmSpeed`). */
  constants: Pick<HuntingConstants, 'speed'>;
  /** The party as rated, null alone. */
  party: HuntingParty | null;
}

/**
 * The party beside the character as the survey rated it: the members rated
 * from a saved character of their name, and the members with none, who deal
 * nothing in the figure and still take their share of the exp.
 */
export interface HuntingParty {
  rated: string[];
  unrated: string[];
}

/** What the survey left out before ranking, counted by reason. */
export interface HuntExclusions {
  /** The simulator's `too dangerous`. */
  dangerous: number;
  beneath: number;
  /** The simulator's `deadly`. */
  unsurvivable: number;
  /** 1 while the rating is still being worked out (`HuntingAdvice.pending`), else 0. */
  unsimulated: number;
  evil: number;
  /**
   * Ruled out by a stance row (`huntableOf`): every monster there is left
   * alone, or one is run from or hung up on, or one under `never` attacks on sight.
   */
  leftAlone: number;
  /** Behind a gate the next level shuts, with that level ready to train (todo 71). */
  gated: number;
}

/** Nothing left out. */
export const NO_EXCLUSIONS: Readonly<HuntExclusions> = {
  dangerous: 0,
  beneath: 0,
  unsurvivable: 0,
  unsimulated: 0,
  evil: 0,
  leftAlone: 0,
  gated: 0
};

export interface HuntingAdvice {
  /** Where the sweep started, or null when the character is unplaced. */
  from: { id: RoomId; name: string } | null;
  /** How far it looked, in steps; null is everywhere the exits reach. */
  radius: number | null;
  /** How many rooms it reached. */
  swept: number;
  /** The best `maxSpots`, each place's ring ordered: what automatic hunting chooses among. */
  spots: HuntingSpot[];
  /**
   * Every other spot it reached and did not leave out, a place's rooms
   * nearest first with no ring ordered. Listed so the answer is the realm;
   * never walked unasked.
   */
  unmeasured: HuntingSpot[];
  /**
   * Grounds behind a level gate, the best paying first (`GatedGround`), at
   * most `maxSpots`: what a level opens. Produced for extensions
   * (`ExtensionSessionHost.huntingGrounds`): nothing in the client reads it, and
   * each of its own asks leaves it empty (`SurveyAsk.gatedGrounds: false`).
   */
  gated: GatedGround[];
  /** What was left out before the ranking, and why. */
  excluded: HuntExclusions;
  assumptions: HuntingAssumptions;
  /** The cash floor the spots were ranked against (`automation.hunting.cashPerHour`, `cashFloor`). */
  floor: CashFloor;
  /** Measured over estimated where both are known, scaling every unhunted ground; null before any (`withMeasured`). */
  pace: number | null;
  /** How the estimates priced a kill; null on a refusal. See `KillPay`. */
  pay: KillPay | null;
  /** The simulator has not rated the character yet: no spots, no refusal, asked again shortly. */
  pending: boolean;
  /** Why there is no answer, said out loud. */
  refusal: string | null;
}

/**
 * What an estimate prices a kill at, and where that comes from (todo 48): the
 * world database's `EXP × ExpMulti`, times `scale`, the realm's pay over the
 * database read from the `monsters` a solo kill has priced (its `XPMultiplier`; 1 before any),
 * divided `share` ways among the party (`killShare`). A monster a solo kill
 * has priced is taken at that figure over `share` instead.
 */
export interface KillPay {
  scale: number;
  monsters: number;
  share: number;
}

/**
 * The order the reader wants: a known rate first, highest first, then a spot
 * with no rate, nearest first. An unknown rate is never a high one.
 */
export function compareSpots(a: HuntingSpot, b: HuntingSpot, floor: CashFloor = NO_FLOOR): number {
  const ra = spotRate(a);
  const rb = spotRate(b);
  if ((ra === null) !== (rb === null)) return ra === null ? 1 : -1;
  if (ra !== null && rb !== null) {
    /*
     * Under a cash floor: a spot paying it first, then those short of it by
     * copper, then the rest by exp. Copper counts only where the exp is within
     * `expAtLeast` of the best (todo 71): a floor nothing paid ranked the realm
     * by copper alone and dropped a cave bear earning 56k an hour.
     */
    const ta = cashTier(ra, a.estimate.copperPerHour, floor);
    const tb = cashTier(rb, b.estimate.copperPerHour, floor);
    if (ta !== tb) return ta - tb;
    if (ta === 1) {
      const cash = (b.estimate.copperPerHour ?? 0) - (a.estimate.copperPerHour ?? 0);
      if (cash !== 0) return cash;
    }
    if (rb !== ra) return rb - ra;
  }
  return (a.rooms[0]?.steps ?? 0) - (b.rooms[0]?.steps ?? 0);
}

/**
 * The copper an hour the hunt is asked for, and the least exp an hour a spot
 * must pay for its copper to count: `expShare` of the best rate offered.
 */
export interface CashFloor {
  copperPerHour: number;
  expAtLeast: number;
}

/** No floor: spots rank by exp alone. */
export const NO_FLOOR: Readonly<CashFloor> = { copperPerHour: 0, expAtLeast: 0 };

/**
 * Where a spot stands under a floor: 0 paying it (or no floor), 1 short of it
 * with exp enough for its copper to count, 2 too little exp for copper to count.
 * Within 0 and 2 the exp decides; within 1 the copper.
 */
export function cashTier(exp: number | null, copper: number | null, floor: CashFloor): 0 | 1 | 2 {
  if (floor.copperPerHour <= 0) return 0;
  if ((exp ?? 0) < floor.expAtLeast) return 2;
  return shortOfCash(copper, floor.copperPerHour) ? 1 : 0;
}

/** A spot's exp an hour as ranked: what it measured where it was hunted, else the estimate. */
export function spotRate(spot: HuntingSpot): number | null {
  return spot.estimate.measured?.perHour ?? spot.estimate.expPerHour;
}

/** What hunting one spot paid a character, as kept between sessions (todo 70). */
export interface MeasuredRate {
  perHour: number;
  minutes: number;
  /**
   * The level it was measured at. The rate prices only this level; its ratio
   * to `estimated` prices a level within `measuredLevels` of it.
   */
  level: number;
  at: number;
  /**
   * The model's own figure for the spot when it was measured
   * (`SpotEstimate.modelPerHour`). The rate's ratio to it prices the spot at a
   * level within `measuredLevels` of this one. Absent on a rate kept before it
   * was recorded.
   */
  estimated?: number | null;
  /**
   * How many ways each kill split while it was measured (`killShare`, todo
   * 48). A party of a different size is paid `share` over its own share of
   * it. Absent on a rate kept before it was recorded, read as alone.
   */
  share?: number;
}

export interface MeasuredUse {
  level: number | null;
  /** How many ways a kill splits now (`killShare`), which a rate's own share is set against. */
  share: number;
  now: number;
  /** A measurement older than this says nothing (`tuning.hunting.measuredForgetMs`). */
  forgetMs: number;
  /** A stay shorter than this is the walk in, not the rate (`tuning.hunting.measuredMinutesLeast`). */
  minutesLeast: number;
  /** The bounds on the pace: one strange ground does not rescale the realm. */
  paceLeast: number;
  paceMost: number;
  /** How many levels away a rate's ratio to its estimate still prices a spot (`tuning.hunting.measuredLevels`). */
  levelsAcross: number;
}

/**
 * What a run of this spot is expected to pay, and what that rests on (todo
 * 127): the rate paid here at this level where one is held, else this spot's
 * own rate at a nearby level, else the model at the realm's pace, else the
 * model. Null where the survey has no rate.
 */
export function loopExpected(spot: HuntingSpot): LoopExpected | null {
  const { measured, scaledBy, roundsPerKill } = spot.estimate;
  const perHour = spotRate(spot);
  if (perHour === null) return null;
  const from = measured
    ? 'measured'
    : scaledBy === 'nearby'
      ? 'nearby'
      : scaledBy === 'pace'
        ? 'paced'
        : 'formula';
  const mob = spot.mobs[0] ?? null;
  return {
    perHour,
    from,
    mob: mob?.name ?? null,
    roundsPerKill,
    perRound: mob?.perRound ?? null
  };
}

/**
 * The survey with what was measured (todo 70): a spot hunted at this level
 * carries its measured rate; a spot hunted within `levelsAcross` levels is
 * scaled by its own ratio of measured to the model's figure; every other
 * spot's hourly figures are scaled by the pace, the median of measured over
 * estimated at this level, or of those carried ratios while nothing is
 * measured here yet. The simulator's arithmetic assumes the server's round and
 * the database's experience; a realm run faster (orohost runs about five
 * times) or paying more per kill measures above it, and the pace carries that
 * to the grounds not yet hunted. Pure.
 */
export function withMeasured(
  spots: readonly HuntingSpot[],
  rates: ReadonlyMap<string, MeasuredRate>,
  use: MeasuredUse
): { spots: HuntingSpot[]; pace: number | null } {
  const fresh = (rate: MeasuredRate | undefined): rate is MeasuredRate =>
    rate !== undefined && use.now - rate.at < use.forgetMs && rate.minutes >= use.minutesLeast;
  const valid = (rate: MeasuredRate | undefined): rate is MeasuredRate =>
    fresh(rate) && use.level !== null && rate.level === use.level;
  const bound = (ratio: number): number => Math.min(use.paceMost, Math.max(use.paceLeast, ratio));
  // What the rate pays the party as it is now: a solo hour in a party of two is half (todo 48).
  const paid = (rate: MeasuredRate): number => (rate.perHour * (rate.share ?? 1)) / use.share;
  /*
   * Within `levelsAcross` levels of the one it was measured at, a rate prices
   * its spot by its ratio to the model's figure it was measured beside, so a
   * ground that paid three times its estimate at level 12 is not priced at the
   * bare estimate at 13 (2026-10-06, from the records of 10-03 to 10-05:
   * Soul's Straw-Floored Passage, measured at 3.3 times its estimate at three
   * levels, lost each new level to a spot that paid two thirds of its own).
   */
  const carried = (rate: MeasuredRate | undefined): number | null => {
    if (!fresh(rate) || use.level === null || rate.level === use.level) return null;
    if (Math.abs(rate.level - use.level) > use.levelsAcross) return null;
    const was = rate.estimated ?? null;
    return was === null || was <= 0 ? null : bound(rate.perHour / was);
  };
  const ratios: number[] = [];
  const across: number[] = [];
  for (const spot of spots) {
    const rate = rates.get(spot.key);
    const estimated = spot.estimate.expPerHour;
    if (valid(rate) && estimated !== null && estimated > 0) ratios.push(paid(rate) / estimated);
    const ratio = carried(rate);
    if (ratio !== null) across.push(ratio);
  }
  // Nothing measured at this level yet: the realm's pace is read off the levels beside it.
  const middle = median(ratios.length > 0 ? ratios : across);
  const pace = middle === null ? null : bound(middle);
  const by =
    (factor: number | null) =>
    (value: number | null): number | null =>
      value === null || factor === null ? value : value * factor;
  return {
    pace,
    spots: spots.map((spot) => {
      const rate = rates.get(spot.key);
      // A label from an earlier pass is this pass's to set again.
      const { scaledBy: _earlier, ...estimate } = spot.estimate;
      const modelled = {
        ...estimate,
        modelPerHour: spot.estimate.modelPerHour ?? spot.estimate.expPerHour
      };
      if (valid(rate)) {
        return {
          ...spot,
          estimate: {
            ...modelled,
            measured: { perHour: paid(rate), minutes: rate.minutes, at: rate.at }
          }
        };
      }
      const nearby = carried(rate);
      const scaled = by(nearby ?? pace);
      const scaledBy = nearby !== null ? 'nearby' : pace !== null ? 'pace' : undefined;
      return {
        ...spot,
        estimate: {
          ...modelled,
          ...(scaledBy === undefined ? {} : { scaledBy }),
          expPerHour: scaled(spot.estimate.expPerHour),
          copperPerHour: scaled(spot.estimate.copperPerHour)
        }
      };
    })
  };
}

/** The floor against a best exp rate: copper counts only within `expShare` of it. */
export function floorFor(copperPerHour: number, bestExp: number, expShare: number): CashFloor {
  return copperPerHour <= 0 ? NO_FLOOR : { copperPerHour, expAtLeast: bestExp * expShare };
}

/** The floor over these spots, against the best exp rate among them. */
export function cashFloor(
  spots: readonly HuntingSpot[],
  copperPerHour: number,
  expShare: number
): CashFloor {
  let best = 0;
  for (const spot of spots) {
    const exp = spotRate(spot);
    if (exp !== null && exp > best) best = exp;
  }
  return floorFor(copperPerHour, best, expShare);
}

/**
 * Whether a spot paying `copperPerHour` pays less than the hunt is asked for. No
 * floor (0) is never short; an unknown copper figure is none.
 */
export function shortOfCash(copperPerHour: number | null, cashPerHour: number): boolean {
  return cashPerHour > 0 && (copperPerHour ?? 0) < cashPerHour;
}

/**
 * The monster a spot's loop is *for*: the one that pays most, else the
 * realm's first row. Unknown experience never outranks a stated figure.
 */
export function primaryMob(spot: HuntingSpot): string {
  let best = spot.mobs[0];
  for (const mob of spot.mobs) {
    if (mob.experience !== null && (best?.experience ?? -1) < mob.experience) best = mob;
  }
  return best?.name ?? '';
}

/** What an expected rate rests on, in words, for the log and the Navigation card. */
export function expectedFromWords(from: ExpectedFrom, t: UiLookup): string {
  switch (from) {
    case 'measured':
      return t('automation.hunt.expectedFrom.measured');
    case 'nearby':
      return t('automation.hunt.expectedFrom.nearby');
    case 'paced':
      return t('automation.hunt.expectedFrom.paced');
    case 'formula':
      return t('automation.hunt.expectedFrom.formula');
    default:
      return from satisfies never;
  }
}

/**
 * What a spot's loop is called: the place it starts and what it is for.
 *
 * The realm carries no area names — `Rooms` has a map number and a room name
 * and nothing between — so the place is the first room's own name.
 *
 * Here rather than in the card because the card is no longer the only caller:
 * `AutoHunt` builds the same loop without one, and a loop the player started
 * by hand and one the client started on its own must not be called different
 * things.
 */
export function loopNameOf(spot: HuntingSpot, t: UiLookup): string {
  return t('cards.hunting.loopName', { area: spot.walk[0]?.name ?? '', mob: primaryMob(spot) });
}

/**
 * The loop a suggestion would walk, in the stop grammar every loop uses.
 *
 * Never filed: it is built from the survey each time, so a lair that stops
 * being worth walking is not left on a shelf under a name that promises it is.
 */
export function huntLoop(spot: HuntingSpot, t: UiLookup): Loop {
  return {
    name: loopNameOf(spot, t),
    // Each stop carries its room's clock (todo 15), so the lap walks a room only once it has refilled.
    stops: spot.walk.map((room) => huntStop(room, room.respawnSeconds ?? spot.respawnSeconds))
  };
}

/** A room as a loop stop, with its clock where it has one: a stop with no clock is always due. */
export function huntStop(room: HuntingRoom, clock: number | null | undefined): LoopStop {
  return {
    room: `${room.name} ${room.map}/${room.room}`,
    ...(clock === null || clock === undefined || clock <= 0 ? {} : { every: Math.round(clock) })
  };
}

/**
 * A hunt planned outside the survey's own choice (an extension's): the loop
 * to run, the room it starts in, the spot whose fight it mostly is, and what
 * it was priced at. `key` is what the order is known by: the same key again
 * is the same hunt.
 */
export interface HuntOrder {
  key: string;
  loop: Loop;
  start: HuntingRoom;
  spot: HuntingSpot;
  expPerHour: number | null;
  copperPerHour: number | null;
  /**
   * Walked to the start as a run (todo 15): combat off for the way, steps
   * timed between rounds, combat on again at arrival. Absent is a walk that
   * fights what it meets. `runRisk` prices the way.
   */
  run?: boolean;
}

/**
 * What holds a hunt from setting off (`AutoHunt.waiting`): a fight, a walk or
 * a move under way, another errand, health under the resting floor, a lap
 * that is not the hunt's, the steered spot's lair not yet simulated.
 */
export type HuntWait = 'fight' | 'walking' | 'busy' | 'hurt' | 'lap' | 'simulating';
