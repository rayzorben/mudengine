/**
 * How long a walk has left to its destination, split into running, fighting
 * and resting, and laid out as stretches of road (the route card, mockup B,
 * the user, 2026-12-22). The route worker weighs each room's lair against the
 * character (`world/arrivalRead.ts`); this folds those rooms into time on
 * main, cheaply, at every step (`session/ArrivalReads.ts`). See
 * `mudengine-automation` › parts/walking.md › *The time to the destination*.
 */
import { areaWord } from './areas';
import type { RoomId } from './world';

/** Expected how many, at the low end, the likely figure and the high end. */
export interface Spread {
  low: number;
  likely: number;
  high: number;
}

/** One monster a room on the way is expected to hold, weighed against the character. */
export interface RoomMonster {
  name: string;
  /** How many of it are expected up when the walk comes in: its share of the lair's cap. */
  count: Spread;
  /** Rounds to kill one, the verdict's bound (`Verdict.rounds`); null where the realm cannot say. */
  rounds: number | null;
  /** Health one kill is expected to cost (`Verdict.cost`); null where unknown. */
  cost: number | null;
}

/** A room on the way, as the route worker weighed it. */
export interface RoomOnTheWay {
  room: RoomId;
  name: string;
  /** Empty for a room with no lair the realm states. */
  monsters: RoomMonster[];
}

export const STRETCH_KINDS = ['run', 'fight', 'rest'] as const;
export type StretchKind = (typeof STRETCH_KINDS)[number];

/** A monster a stretch is expected to fight, and how many. */
export interface StretchMonster {
  name: string;
  count: number;
}

/** A run of rooms in one area where the time goes one way, or a rest. */
export interface ArrivalStretch {
  kind: StretchKind;
  /** The area: the room name before its comma. */
  name: string;
  /** The stretch's first room. */
  room: RoomId;
  steps: number;
  /** Rooms with a lair in it. */
  lairs: number;
  monsters: StretchMonster[];
  /** Combat rounds the stretch is expected to take. */
  rounds: number;
  /** Monsters expected here with no fight record and no rounds the realm can work out. */
  unweighed: number;
  seconds: number;
  /** A rest's health as shares of the maximum: where it sits down and where it stands. Null otherwise. */
  health: { from: number; to: number } | null;
}

/** The time left, worked out at `madeAt`; the card counts down from there. */
export interface ArrivalEstimate {
  madeAt: number;
  /** Seconds left, likely, and the range around it. */
  seconds: number;
  low: number;
  high: number;
  /** The stretches still ahead, the first as it stood when the walk came to it. */
  stretches: ArrivalStretch[];
  /**
   * What is left of the first stretch. Apart from the list, so a step changes
   * this and leaves the list as it was, and a tab is not sent the list again.
   */
  underWay: ArrivalStretch | null;
}

/** The figures that are guesses until measured, from `tuning.arrival`. */
export interface ArrivalShares {
  /** A verdict's rounds are a bound: the share of it a kill is expected to take, likely and at least. */
  roundsLikely: number;
  roundsLow: number;
  /** Rounds a kill is counted at where nothing can say, likely, at least and at most. */
  unknownRounds: Spread;
  /** Rounds lost coming into a room with monsters in it, before the first blow. */
  arrivalRounds: number;
  /** A quiet run shorter than this between fights in one area is drawn as part of the fighting. */
  joinSteps: number;
}

/** Health the walk starts with and how it rests, as `automation.health` sets it. */
export interface ArrivalHealth {
  hp: number;
  hpMax: number;
  restBelow: number;
  restTo: number;
  /** Health a second resting gives back; null where regeneration is unknown, and then no rest is counted. */
  perSecond: number | null;
}

/** What the rooms are timed with. */
export interface ArrivalFigures {
  /** One step, measured on this walk or else the realm's movement round. */
  stepMs: number;
  roundSeconds: number;
  /** Whether the walk fights what it meets (auto-combat on); running past is counted as steps. */
  fights: boolean;
  /** How long a fight with a monster ran on this character's record, by name; absent where none was timed. */
  fightMs: ReadonlyMap<string, number>;
  health: ArrivalHealth | null;
  shares: ArrivalShares;
}

/** What is left of an estimate at a moment. */
export type ArrivalLeft = Pick<ArrivalEstimate, 'seconds' | 'low' | 'high' | 'stretches'>;

/**
 * The estimate as it stands at `now`: the time since it was made taken off
 * the totals and off the stretch being walked, never below nothing. No
 * stretch is dropped, since the next step makes the estimate again from
 * where the character actually is.
 */
export function arrivalLeft(estimate: ArrivalEstimate, now: number): ArrivalLeft {
  const gone = Math.max(0, (now - estimate.madeAt) / 1000);
  const less = (seconds: number): number => Math.max(0, seconds - gone);
  const [entered, ...rest] = estimate.stretches;
  const first = estimate.underWay ?? entered;
  return {
    seconds: less(estimate.seconds),
    low: less(estimate.low),
    high: less(estimate.high),
    stretches: first === undefined ? [] : [{ ...first, seconds: less(first.seconds) }, ...rest]
  };
}

/**
 * The estimate made at `madeAt`, holding `before`'s list where only the first
 * stretch has moved: the same object, so it reads as unchanged.
 */
export function madeAgain(
  before: ArrivalEstimate | null,
  made: ArrivalTotals,
  madeAt: number
): ArrivalEstimate {
  const underWay = made.stretches[0] ?? null;
  const held = before?.stretches ?? [];
  const same =
    underWay !== null &&
    held[0]?.kind === underWay.kind &&
    held[0].name === underWay.name &&
    JSON.stringify(held.slice(1)) === JSON.stringify(made.stretches.slice(1));
  return { ...made, madeAt, stretches: same ? held : made.stretches, underWay };
}

/**
 * `held` while `next` is within `share` of `span` from it, else `next`: a
 * figure that wavers a little at every step is not a new one.
 */
export function heldFigure(
  held: number | null | undefined,
  next: number,
  span: number,
  share: number
): number {
  if (held === null || held === undefined) return next;
  return Math.abs(next - held) <= share * span ? held : next;
}

/** What the rooms come to, before the estimate is stamped (`madeAgain`). */
export type ArrivalTotals = Omit<ArrivalEstimate, 'madeAt' | 'underWay'>;

/** One room's share, before rooms are joined into stretches. */
interface Piece {
  stretch: ArrivalStretch;
  low: number;
  high: number;
}

/**
 * The time left over `rooms`, the rooms still to be entered in order, and
 * `here`, the room a fight is holding the walk in, if any. Each step is
 * `stepMs`; each monster's kill is its fight record's time where there is
 * one, else its rounds, else the unknown rounds; a rest is counted where the
 * health the fights take falls under `restBelow`.
 */
export function estimateArrival(
  rooms: readonly RoomOnTheWay[],
  here: RoomOnTheWay | null,
  figures: ArrivalFigures
): ArrivalTotals {
  const pieces: Piece[] = [];
  let hp = figures.health?.hp ?? null;
  // A corner names no area (`areaWord`): it is the road's either side, so it takes the one before.
  let area: string | null = null;
  const visit = (room: RoomOnTheWay, steps: number): void => {
    area = areaWord(room.name) ?? area ?? room.name;
    const fight = figures.fights ? fightIn(room, figures) : null;
    const runSeconds = (steps * figures.stepMs) / 1000;
    const kind: StretchKind = fight === null ? 'run' : 'fight';
    const fightSeconds = fight?.seconds ?? { low: 0, likely: 0, high: 0 };
    pieces.push({
      stretch: {
        kind,
        name: area,
        room: room.room,
        steps,
        lairs: room.monsters.length > 0 ? 1 : 0,
        monsters: fight?.monsters ?? [],
        rounds: fightSeconds.likely / figures.roundSeconds,
        unweighed: fight?.unweighed ?? 0,
        seconds: runSeconds + fightSeconds.likely,
        health: null
      },
      low: runSeconds + fightSeconds.low,
      high: runSeconds + fightSeconds.high
    });
    if (fight !== null && hp !== null) hp -= fight.cost;
    if (fight !== null) rested(room);
  };
  /** A rest where the health has fallen under `restBelow`. */
  const rested = (room: RoomOnTheWay): void => {
    if (hp === null || figures.health === null) return;
    const name = area ?? areaWord(room.name) ?? room.name;
    const rest = restAfter(hp, room.room, name, figures.health);
    if (rest === null) return;
    const { seconds } = rest.stretch;
    pieces.push({ stretch: rest.stretch, low: seconds, high: seconds });
    hp = rest.to;
  };
  // A walk that sets out under the floor sits down first.
  const start = here ?? rooms[0];
  if (start !== undefined) rested(start);
  if (here !== null) visit(here, 0);
  for (const room of rooms) visit(room, 1);
  const byKind = joined(pieces, sameKind);
  return totalled(shortRunsBetween(byKind, figures.shares.joinSteps));
}

/** What fighting a room's monsters is expected to take, or null where nothing is expected up. */
function fightIn(
  room: RoomOnTheWay,
  figures: ArrivalFigures
): { seconds: Spread; monsters: StretchMonster[]; unweighed: number; cost: number } | null {
  const { shares, roundSeconds } = figures;
  const seconds = { low: 0, likely: 0, high: 0 };
  const monsters: StretchMonster[] = [];
  let unweighed = 0;
  let cost = 0;
  for (const monster of room.monsters) {
    if (!(monster.count.high > 0)) continue;
    const timed = figures.fightMs.get(monster.name);
    const kill: Spread =
      timed !== undefined
        ? { low: timed / 1000, likely: timed / 1000, high: timed / 1000 }
        : monster.rounds !== null
          ? {
              low: monster.rounds * shares.roundsLow * roundSeconds,
              likely: monster.rounds * shares.roundsLikely * roundSeconds,
              high: monster.rounds * roundSeconds
            }
          : {
              low: shares.unknownRounds.low * roundSeconds,
              likely: shares.unknownRounds.likely * roundSeconds,
              high: shares.unknownRounds.high * roundSeconds
            };
    if (timed === undefined && monster.rounds === null) unweighed += monster.count.likely;
    seconds.low += monster.count.low * kill.low;
    seconds.likely += monster.count.likely * kill.likely;
    seconds.high += monster.count.high * kill.high;
    cost += monster.count.likely * (monster.cost ?? 0);
    monsters.push({ name: monster.name, count: monster.count.likely });
  }
  if (monsters.length === 0) return null;
  const lost = shares.arrivalRounds * roundSeconds;
  return {
    seconds: { low: seconds.low + lost, likely: seconds.likely + lost, high: seconds.high + lost },
    monsters,
    unweighed,
    cost
  };
}

/** A rest where `hp` has fallen under `restBelow`, sitting until `restTo`; null where none is due or none can be timed. */
function restAfter(
  hp: number,
  room: RoomId,
  name: string,
  health: ArrivalHealth
): { stretch: ArrivalStretch; to: number } | null {
  const { hpMax, restBelow, perSecond } = health;
  if (!(hpMax > 0) || hp >= restBelow * hpMax || perSecond === null || !(perSecond > 0))
    return null;
  const to = Math.max(restBelow, health.restTo) * hpMax;
  const from = Math.max(0, hp);
  return {
    to,
    stretch: {
      kind: 'rest',
      name,
      room,
      steps: 0,
      lairs: 0,
      monsters: [],
      rounds: 0,
      unweighed: 0,
      seconds: (to - from) / perSecond,
      health: { from: from / hpMax, to: to / hpMax }
    }
  };
}

/** Neighbouring pieces of one kind in one area, as one stretch. */
/** Neighbouring pieces `joins` says are one stretch, as one. */
function joined(
  pieces: readonly Piece[],
  joins: (last: ArrivalStretch, next: ArrivalStretch) => boolean
): Piece[] {
  const out: Piece[] = [];
  for (const piece of pieces) {
    const last = out.at(-1);
    if (last === undefined || !joins(last.stretch, piece.stretch)) out.push(piece);
    else out[out.length - 1] = merged(last, piece);
  }
  return out;
}

/** One kind of time in one area; a rest is always its own. */
function sameKind(last: ArrivalStretch, next: ArrivalStretch): boolean {
  return next.kind !== 'rest' && last.kind === next.kind && last.name === next.name;
}

/**
 * A quiet run of under `steps` steps between two fights in the same area is
 * part of one fighting stretch with them. Quiet steps before the first fight
 * or after the last keep their own stretch.
 */
function shortRunsBetween(pieces: readonly Piece[], steps: number): Piece[] {
  const out: Piece[] = [];
  for (let index = 0; index < pieces.length; index += 1) {
    const piece = pieces[index]!;
    const last = out.at(-1);
    const next = pieces[index + 1];
    const { kind, name } = piece.stretch;
    const between =
      last !== undefined &&
      next !== undefined &&
      kind === 'run' &&
      piece.stretch.steps < steps &&
      last.stretch.kind === 'fight' &&
      next.stretch.kind === 'fight' &&
      last.stretch.name === name &&
      next.stretch.name === name;
    if (between) {
      out[out.length - 1] = merged(merged(last, piece), next);
      index += 1;
    } else if (last !== undefined && sameKind(last.stretch, piece.stretch)) {
      out[out.length - 1] = merged(last, piece);
    } else {
      out.push(piece);
    }
  }
  return out;
}

function merged(last: Piece, next: Piece): Piece {
  const into = last.stretch;
  const from = next.stretch;
  return {
    low: last.low + next.low,
    high: last.high + next.high,
    stretch: {
      ...into,
      kind: into.kind === 'fight' || from.kind === 'fight' ? 'fight' : into.kind,
      steps: into.steps + from.steps,
      lairs: into.lairs + from.lairs,
      monsters: addMonsters(into.monsters, from.monsters),
      rounds: into.rounds + from.rounds,
      unweighed: into.unweighed + from.unweighed,
      seconds: into.seconds + from.seconds
    }
  };
}

function addMonsters(
  into: readonly StretchMonster[],
  from: readonly StretchMonster[]
): StretchMonster[] {
  const counts = new Map(into.map((monster) => [monster.name, monster.count]));
  for (const monster of from)
    counts.set(monster.name, (counts.get(monster.name) ?? 0) + monster.count);
  return [...counts].map(([name, count]) => ({ name, count }));
}

function totalled(pieces: readonly Piece[]): ArrivalTotals {
  const sum = { seconds: 0, low: 0, high: 0 };
  for (const { stretch, low, high } of pieces) {
    sum.seconds += stretch.seconds;
    sum.low += low;
    sum.high += high;
  }
  return { ...sum, stretches: pieces.map((piece) => piece.stretch) };
}
