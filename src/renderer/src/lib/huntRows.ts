/**
 * The Hunting card's ranked spots, from what main priced: a row for each lair
 * and each loop with what the open gear set gets there, the best any set
 * gets, and whether the character can walk there now. Filtering and sorting
 * are here too, so the card, the selected spot and the gear search read one
 * list. A lair whose reach is not known is neither hidden nor called shut.
 */
import { REFILL_NET_MINUTES, type HuntData, type HuntLair, type HuntLoop } from '@shared/huntData';
import { tuning } from './tuning';
import type { HuntLairPaced } from '@shared/huntLair';
import type { HuntLoopResult, HuntPricedLair } from '@shared/huntLoop';
import type { HuntPartyPaced } from '@shared/huntParty';
import type { HuntEvaluated } from '@shared/huntPlan';
import type { HuntUnreached } from '@shared/huntRealm';
import type { HuntKind, HuntSavedFilter, HuntSort } from '@shared/huntSaved';
import type { HuntSheet } from '@shared/huntSheet';
import { lairKey, loopKey, REAL_SHARE } from '@shared/huntSpots';
import { asRoomReference, type RoomId } from '@shared/world';

/** One gear set priced everywhere: its sheet, each lair by id and each loop by name. */
export interface PricedSet {
  readonly sheet: HuntSheet;
  readonly lairs: ReadonlyMap<string, HuntPricedLair>;
  readonly loops: ReadonlyMap<string, HuntLoopResult>;
}

export function pricedSet(sheet: HuntSheet, evaluated: HuntEvaluated): PricedSet {
  return {
    sheet,
    lairs: new Map(evaluated.lairs.map((one) => [one.lair.g, one])),
    loops: new Map(evaluated.loops.map((one) => [one.loop.name, one]))
  };
}

/** Whether the character can walk to a spot now; `unknown` while the room it stands in is not known. */
export type Reach = 'open' | 'shut' | 'unknown';

export interface HuntReach {
  of(lair: HuntLair): Reach;
  /** The level that opens a shut lair; null where no level does, undefined where it is not shut. */
  opens(lair: HuntLair): number | null | undefined;
  /** Whether a loop's lap crosses a room the character cannot walk to (`HuntRealm.loopsShut`). */
  lapShut(loop: string): boolean;
}

export function reachOf(
  unreached: readonly HuntUnreached[] | null,
  loopsShut: readonly string[] | null = null
): HuntReach {
  const laps = new Set(loopsShut);
  const lapShut = (loop: string): boolean => laps.has(loop);
  if (unreached === null) return { of: () => 'unknown', opens: () => undefined, lapShut };
  const shut = new Map(unreached.map((one) => [one.g, one.opens]));
  return {
    of: (lair) => (shut.has(lair.g) ? 'shut' : 'open'),
    opens: (lair) => shut.get(lair.g),
    lapShut
  };
}

export interface LairRow {
  readonly kind: 'lair';
  readonly key: string;
  readonly lair: HuntLair;
  /** What the open set gets, and the best exp an hour any set gets. */
  readonly a: HuntPricedLair;
  readonly best: number;
  /** Exp an hour in the open set; 0 where it pays nothing. */
  readonly exp: number;
  readonly reach: Reach;
}

export interface LoopRow {
  readonly kind: 'loop';
  readonly key: string;
  readonly loop: HuntLoop;
  readonly a: HuntLoopResult;
  readonly best: number;
  readonly exp: number;
  /** Shut where any lair on it is, since a loop is walked whole. */
  readonly reach: Reach;
  /** The lairs the loop walks. */
  readonly lairs: readonly HuntLair[];
}

export type SpotRow = LairRow | LoopRow;

/** The kinds a lair row is listed under: a monster the realm keeps in one room has its own. */
export type LairKind = Exclude<HuntKind, 'loops'>;
export const kindOfLair = (lair: Pick<HuntLair, 'via'>): LairKind =>
  lair.via === 'resident' ? 'singles' : 'lairs';

/** What a row is called: a loop's name, a lair's, and the monster where it is one a room keeps. */
export function spotTitle(row: SpotRow): string {
  if (row.kind === 'loop') return row.loop.name;
  const { lair } = row;
  return lair.via === 'resident' ? (row.a.rows[0]?.mob.name ?? lair.name) : lair.name;
}

export { lairKey, loopKey, REAL_SHARE } from '@shared/huntSpots';

/** The hour at a lair, where it was priced far enough to have one. */
export const paceOf = (a: HuntPricedLair): HuntLairPaced | HuntPartyPaced | null =>
  'cycle' in a ? a : null;

const payOf = (exp: number): number => (exp > 0 && Number.isFinite(exp) ? exp : 0);
const loopPays = (r: HuntLoopResult | undefined): number =>
  r === undefined || r.blocked !== null ? 0 : payOf(r.expPerHour);

/** The share of its hits a character loses at one lair; null where the lair has no hour. */
export function lossShare(a: HuntPricedLair, sheet: HuntSheet): number | null {
  const pace = paceOf(a);
  return pace === null || !(sheet.hp > 0) ? null : pace.hpLost / sheet.hp;
}

/** The worst single round the simulator saw from one monster, times the monsters in a room. */
export function worstRound(a: HuntPricedLair): number {
  const worst = Math.max(
    0,
    ...a.rows.filter((row) => row.share > REAL_SHARE).map((row) => row.dmg.max || 0)
  );
  return worst * Math.max(1, Math.round(a.numMobs));
}

/** The share of the hour spent resting for hits and for mana. */
export function restShare(a: HuntPricedLair): number {
  const pace = paceOf(a);
  return pace === null ? 0 : pace.rest + pace.mana;
}

/** Shut where main says the lap cannot be walked, which is what leaves the loop out of a hunt, or a lair on it is shut. */
function loopReach(loop: string, lairs: readonly HuntLair[], reach: HuntReach): Reach {
  if (reach.lapShut(loop)) return 'shut';
  if (lairs.length === 0) return 'unknown';
  const each = lairs.map((lair) => reach.of(lair));
  if (each.includes('shut')) return 'shut';
  return each.includes('unknown') ? 'unknown' : 'open';
}

/** Every lair the open set was priced at, in the data's order. */
export function lairRows(
  D: HuntData,
  sets: readonly (PricedSet | null)[],
  active: number,
  reach: HuntReach
): LairRow[] {
  const open = sets[active];
  if (open === null || open === undefined) return [];
  const rows: LairRow[] = [];
  for (const lair of D.lairs) {
    const a = open.lairs.get(lair.g);
    if (a === undefined) continue;
    const best = Math.max(0, ...sets.map((set) => payOf(set?.lairs.get(lair.g)?.expPerHour ?? 0)));
    rows.push({
      kind: 'lair',
      key: lairKey(lair.g),
      lair,
      a,
      best,
      exp: payOf(a.expPerHour),
      reach: reach.of(lair)
    });
  }
  return rows;
}

/** Every loop the open set was priced on, in the data's order. */
export function loopRows(
  D: HuntData,
  sets: readonly (PricedSet | null)[],
  active: number,
  reach: HuntReach
): LoopRow[] {
  const open = sets[active];
  if (open === null || open === undefined) return [];
  const lairOf = new Map(D.lairs.map((lair) => [lair.g, lair]));
  const rows: LoopRow[] = [];
  for (const loop of D.loops) {
    const a = open.loops.get(loop.name);
    if (a === undefined) continue;
    const lairs = Object.keys(loop.groups).flatMap((g) => lairOf.get(g) ?? []);
    rows.push({
      kind: 'loop',
      key: loopKey(loop.name),
      loop,
      a,
      best: Math.max(0, ...sets.map((set) => loopPays(set?.loops.get(loop.name)))),
      exp: loopPays(a),
      reach: loopReach(loop.name, lairs, reach),
      lairs
    });
  }
  return rows;
}

const holds = (hay: readonly string[], q: string): boolean =>
  hay.join(' ').toLowerCase().includes(q);

/** What a lair is sorted by, larger first; a name sorts by itself. */
const SORT_VALUE: Record<Exclude<HuntSort, 'name'>, (row: LairRow) => number> = {
  active: (row) => row.exp,
  best: (row) => row.best,
  exp: (row) => row.a.avgExp,
  out: (row) => row.a.dmgOut,
  in: (row) => -row.a.avgDmg,
  // A lair nothing can kill at sorts after every one that can be.
  rtk: (row) => -(row.a.rtk > 0 ? row.a.rtk : Number.MAX_SAFE_INTEGER),
  lairs: (row) => row.lair.n,
  rest: (row) => -restShare(row.a)
};

/** The lairs the filters leave, in the chosen order. */
export function filterLairs(
  rows: readonly LairRow[],
  filter: HuntSavedFilter,
  query: string,
  sort: HuntSort,
  sheet: HuntSheet
): LairRow[] {
  const q = query.trim().toLowerCase();
  const kept = rows.filter((row) => {
    const { lair, a } = row;
    if (q && !holds([...lair.names, lair.name, ...a.rows.map((r) => r.mob.name), ...lair.rs], q)) {
      return false;
    }
    if (filter.hideGated && row.reach === 'shut') return false;
    if (filter.hideUnsafe && !(row.exp > 0)) return false;
    if (row.best < filter.min * 1000) return false;
    if (row.exp > 0 && restShare(a) * 100 > filter.maxRest) return false;
    const loss = lossShare(a, sheet);
    if (row.exp > 0 && filter.maxLoss < 100 && loss !== null && loss * 100 > filter.maxLoss) {
      return false;
    }
    return true;
  });
  if (sort === 'name') return kept.sort((x, y) => spotTitle(x).localeCompare(spotTitle(y)));
  const value = SORT_VALUE[sort];
  return kept.sort((x, y) => value(y) - value(x));
}

/** The loops the filters leave, the one that pays most first. */
export function filterLoops(
  rows: readonly LoopRow[],
  filter: HuntSavedFilter,
  query: string
): LoopRow[] {
  const q = query.trim().toLowerCase();
  return rows
    .filter((row) => {
      if (filter.hideGated && row.reach === 'shut') return false;
      if (q && !holds([row.loop.name, row.loop.file, ...row.lairs.map((l) => l.name)], q)) {
        return false;
      }
      if (filter.hideUnsafe && !(row.exp > 0)) return false;
      return !(filter.min > 0 && row.exp < filter.min * 1000);
    })
    .sort((x, y) => y.exp - x.exp || x.loop.name.localeCompare(y.loop.name));
}

export interface SpotList {
  /** Every lair and loop priced, before the filters. */
  readonly lairs: readonly LairRow[];
  readonly loops: readonly LoopRow[];
  /** The kind the card lists, filtered and in order, and how many of it there are before the filters. */
  readonly rows: readonly SpotRow[];
  readonly total: number;
}

export function spotList(
  lairs: readonly LairRow[],
  loops: readonly LoopRow[],
  kind: HuntKind,
  filter: HuntSavedFilter,
  query: string,
  sort: HuntSort,
  sheet: HuntSheet
): SpotList {
  if (kind === 'loops') {
    return { lairs, loops, rows: filterLoops(loops, filter, query), total: loops.length };
  }
  const listed = lairs.filter((row) => kindOfLair(row.lair) === kind);
  return {
    lairs,
    loops,
    rows: filterLairs(listed, filter, query, sort, sheet),
    total: listed.length
  };
}

/** The spot a character has open of the kind listed, whether or not the filters show it. */
export function selectedSpot(
  list: Pick<SpotList, 'lairs' | 'loops'>,
  kind: HuntKind,
  open: { readonly lair: string | null; readonly loop: string | null }
): SpotRow | null {
  if (kind === 'loops') return list.loops.find((row) => row.loop.name === open.loop) ?? null;
  const row = list.lairs.find((one) => one.lair.g === open.lair);
  return row !== undefined && kindOfLair(row.lair) === kind ? row : null;
}

/** The loops that walk a lair's rooms, the one walking most of them first, with how many each walks. */
export function loopsOver(
  lair: HuntLair,
  loops: readonly LoopRow[]
): { readonly row: LoopRow; readonly rooms: number }[] {
  return loops
    .flatMap((row) => {
      const rooms = row.loop.groups[lair.g];
      return rooms === undefined ? [] : [{ row, rooms }];
    })
    .sort((x, y) => y.rooms - x.rooms);
}

/** Whether a loop can be run as worn: every lair on it within reach, and none that stops it. */
export const loopRuns = (row: LoopRow): boolean => row.reach !== 'shut' && row.a.blocked === null;

/** The loop to start for a lair: the one walking most of its rooms that can be run as worn. */
export function loopFor(lair: HuntLair, loops: readonly LoopRow[]): LoopRow | null {
  return loopsOver(lair, loops).find(({ row }) => loopRuns(row))?.row ?? null;
}

/** How many of a loop's rooms are lair rooms. */
export const lairRoomsOn = (loop: HuntLoop): number =>
  Object.values(loop.groups).reduce((sum, rooms) => sum + rooms, 0);

export interface RoomsNeeded {
  /** How many of the lair's rooms a lap has to hold for the rate shown, and whether that is all of them. */
  readonly rooms: number;
  readonly all: boolean;
  /** Seconds such a lap takes. */
  readonly lap: number;
  /** The share of the hour spent waiting for rooms to refill. */
  readonly waits: number;
}

/**
 * The rooms a lap has to hold for the rate shown. One lair takes a cycle,
 * walk included, so a lap of k rooms is back at each after k cycles, and each
 * has to have refilled by then; the quickest rooms are taken first. Null
 * where the lair has no hour.
 */
export function roomsNeeded(lair: HuntLair, a: HuntPricedLair): RoomsNeeded | null {
  const pace = paceOf(a);
  if (pace === null || !(pace.lairsPerHour > 0)) return null;
  const per = 'drag' in pace && pace.drag !== undefined ? pace.drag.rooms : 1;
  const cycle = 3600 / (pace.lairsPerHour * per);
  const delays = (lair.delays.length > 0 ? lair.delays : [[lair.delay, lair.rs.length] as const])
    .flatMap(([delay, rooms]) => Array.from({ length: rooms }, () => delay))
    .sort((x, y) => x - y);
  const total = Math.max(1, delays.length);
  if (pace.roam > tuning().huntRefillWaitShare) {
    return { rooms: total, all: true, lap: total * cycle, waits: pace.roam };
  }
  let rooms = total;
  for (let k = 1; k <= delays.length; k += 1) {
    const delay = delays[k - 1];
    if (delay !== undefined && k * cycle >= (delay - REFILL_NET_MINUTES) * 60) {
      rooms = k;
      break;
    }
  }
  rooms = Math.min(total, Math.max(rooms, per));
  return { rooms, all: rooms >= total, lap: rooms * cycle, waits: 0 };
}

export interface GateFacts {
  /** Lairs the character cannot walk to now. */
  readonly shut: number;
  /** Of those, the ones no level opens. */
  readonly noWay: number;
  /** The next level that opens any, with the lairs it opens; null where none does. */
  readonly next: { readonly level: number; readonly lairs: readonly HuntLair[] } | null;
}

/**
 * What of one kind is behind a level gate; null while the character's reach
 * is not known. Under the loops it is the lairs, which a loop walks.
 */
export function gateFacts(
  D: HuntData,
  all: readonly HuntUnreached[] | null,
  kind: HuntKind
): GateFacts | null {
  if (all === null) return null;
  const listed: LairKind = kind === 'loops' ? 'lairs' : kind;
  const of = new Set(D.lairs.filter((lair) => kindOfLair(lair) === listed).map((lair) => lair.g));
  const unreached = all.filter((one) => of.has(one.g));
  const levels = unreached.flatMap((one) => (one.opens === null ? [] : [one.opens]));
  const level = levels.length > 0 ? Math.min(...levels) : null;
  const opening = new Set(unreached.filter((one) => one.opens === level).map((one) => one.g));
  return {
    shut: unreached.length,
    noWay: unreached.filter((one) => one.opens === null).length,
    next: level === null ? null : { level, lairs: D.lairs.filter((lair) => opening.has(lair.g)) }
  };
}

/** A lair's rooms as `map/room`, parsed; a room that is not one is left out. */
export function roomsOf(
  lair: HuntLair
): { readonly id: RoomId; readonly map: number; readonly room: number }[] {
  return lair.rs.flatMap((id) => {
    const at = asRoomReference(id);
    return at === null ? [] : [{ id, map: at.map, room: at.room }];
  });
}
