/**
 * What the hunting planner's card asks main and is answered: every lair and
 * loop priced for a party, one changed slot at a lair, the best gear for a
 * lair, gear sets priced at one spot, and the search of a pool of lairs. An
 * answer names a lair by its id, a monster by its number and a loop by its
 * name, and `hydrate` puts the rows back from the card's own `HuntData`, so
 * the card reads the simulator's own result types. A row's per-round damage
 * (`HuntFoeDamage.per`) is left behind: 3 kB a monster, read only while a
 * lair is priced.
 */
import { asHuntCharacter, readHuntGear, type HuntGear } from './huntCharacter';
import { index, type HuntData, type HuntLair, type HuntMonster } from './huntData';
import type { HuntLairReason, HuntLairResult, HuntLairRow } from './huntLair';
import type { HuntLoopBlock, HuntLoopPart, HuntLoopResult, HuntPricedLair } from './huntLoop';
import type { HuntMemberSpec, HuntPartyResult, HuntPartyRow } from './huntParty';
import { isRecord } from './values';

/** A party as it is asked about, the first being the character the answer is for. */
export type HuntMembers = readonly [HuntMemberSpec, ...HuntMemberSpec[]];

/** The most of each thing one ask may carry; an ask over any of them is refused whole. */
export const HUNT_PLAN_LIMITS = {
  members: 12,
  rounds: 5000,
  excluded: 5000,
  gears: 16,
  pool: 64,
  idChars: 64
} as const;

/** Which items a search may put on: none of `excluded`, and none the realm limits where `noLimited`. */
export interface HuntScope {
  readonly excluded: readonly number[];
  readonly noLimited: boolean;
}

export interface HuntEvaluateAsk {
  readonly members: HuntMembers;
  /** Rounds each monster is simulated for. */
  readonly rounds: number;
}

export interface HuntSwapsAsk extends HuntScope {
  readonly members: HuntMembers;
  /** The lair's id (`HuntLair.g`). */
  readonly lair: string;
  readonly rounds: number;
}

export interface HuntSearchAsk extends HuntScope {
  readonly members: HuntMembers;
  readonly lair: string;
  /** A quick search starts from the gear worn alone; a full one from three more gear sets. */
  readonly quick: boolean;
}

/** One lair by its id, or one loop by its name. */
export type HuntSpot = { readonly lair: string } | { readonly loop: string };

export interface HuntScoreAsk {
  readonly members: HuntMembers;
  readonly spot: HuntSpot;
  /** The gear sets the first member wears in turn. */
  readonly gears: readonly HuntGear[];
  readonly rounds: number;
}

export interface HuntSearchAllAsk extends HuntScope {
  readonly members: HuntMembers;
  /** The lairs to search, by id. */
  readonly pool: readonly string[];
}

/** The best gear found for a lair, its score there, and the gear sets scored on the way. */
export interface HuntFound {
  readonly lair: string;
  readonly gear: HuntGear;
  readonly score: number;
  readonly evals: number;
}

/** What one gear set gets at a spot. `at` names the lair that stops a loop from being walked. */
export interface HuntScored {
  readonly exp: number;
  readonly reason: HuntLairReason | 'no exp';
  readonly at: string | null;
}

/** How far a search of a pool has got: lairs searched of the pool's, and the one just finished. */
export interface HuntSearchProgress {
  readonly done: number;
  readonly of: number;
  readonly lair: string;
}

type WireRow<Row> = Row extends { readonly mob: HuntMonster; readonly dmg: infer Dmg }
  ? Omit<Row, 'mob' | 'dmg'> & { readonly mob: number; readonly dmg: Omit<Dmg, 'per'> }
  : never;

/** A priced lair as it crosses: its lair by id, its rows' monsters by number, an unknown supply as null. */
type WireLair<R> = R extends { readonly lair: HuntLair; readonly rows: readonly (infer Row)[] }
  ? Omit<R, 'lair' | 'rows' | 'supply'> & {
      readonly lair: string;
      readonly rows: readonly WireRow<Row>[];
    } & (R extends { readonly supply: number } ? { readonly supply: number | null } : unknown)
  : never;

export type HuntWireLair = WireLair<HuntLairResult> | WireLair<HuntPartyResult>;

/** A part of a loop as it crosses: its lair by id, which is also where its priced lair is found. */
export type HuntWirePart = Omit<HuntLoopPart, 'r' | 'lair'> & { readonly lair: string };

type WireLoop<R> = R extends HuntLoopResult
  ? Omit<R, 'loop' | 'blocked' | 'parts'> & {
      readonly loop: string;
      readonly blocked: (Omit<HuntLoopBlock, 'lair'> & { readonly lair: string }) | null;
      readonly parts: readonly HuntWirePart[];
    }
  : never;

export type HuntWireLoop = WireLoop<HuntLoopResult>;

/** Every lair the party was priced at, in the data's order, and every loop, in the data's order. */
export interface HuntEvaluateReply {
  readonly lairs: readonly HuntWireLair[];
  readonly loops: readonly HuntWireLoop[];
}

/** `HuntEvaluateReply` with its lairs, monsters and loops put back. */
export interface HuntEvaluated {
  readonly lairs: readonly HuntPricedLair[];
  readonly loops: readonly HuntLoopResult[];
}

function soloRow({ mob, dmg, ...rest }: HuntLairRow): WireRow<HuntLairRow> {
  const { per: _per, ...figures } = dmg;
  return { ...rest, mob: mob.n, dmg: figures };
}

const partyRow = ({ mob, ...rest }: HuntPartyRow): WireRow<HuntPartyRow> => ({
  ...rest,
  mob: mob.n
});

function wireLair(r: HuntPricedLair): HuntWireLair {
  const supply = (value: number): number | null => (Number.isFinite(value) ? value : null);
  if (r.method === 'party') {
    const rows = r.rows.map(partyRow);
    return 'cycle' in r
      ? { ...r, lair: r.lair.g, rows, supply: supply(r.supply) }
      : { ...r, lair: r.lair.g, rows };
  }
  const rows = r.rows.map(soloRow);
  return 'cycle' in r
    ? { ...r, lair: r.lair.g, rows, supply: supply(r.supply) }
    : { ...r, lair: r.lair.g, rows };
}

function wireLoop(r: HuntLoopResult): HuntWireLoop {
  const blocked = r.blocked === null ? null : { ...r.blocked, lair: r.blocked.lair.g };
  const parts = r.parts.map(({ r: _priced, lair, ...part }) => ({ ...part, lair: lair.g }));
  return { ...r, loop: r.loop.name, blocked, parts };
}

/** An evaluation as it crosses to the card. */
export function wireOf(
  lairs: readonly HuntPricedLair[],
  loops: readonly HuntLoopResult[]
): HuntEvaluateReply {
  return { lairs: lairs.map(wireLair), loops: loops.map(wireLoop) };
}

function rowsBack<Row extends { readonly mob: number }>(
  rows: readonly Row[],
  mobs: ReadonlyMap<number, HuntMonster>
): Array<Omit<Row, 'mob'> & { mob: HuntMonster }> | null {
  const out: Array<Omit<Row, 'mob'> & { mob: HuntMonster }> = [];
  for (const row of rows) {
    const mob = mobs.get(row.mob);
    if (mob === undefined) return null;
    out.push({ ...row, mob });
  }
  return out;
}

function lairBack(
  wire: HuntWireLair,
  lairs: ReadonlyMap<string, HuntLair>,
  mobs: ReadonlyMap<number, HuntMonster>
): HuntPricedLair | null {
  const lair = lairs.get(wire.lair);
  if (lair === undefined) return null;
  const known = (supply: number | null): number => supply ?? Number.POSITIVE_INFINITY;
  if (wire.method === 'party') {
    const rows = rowsBack(wire.rows, mobs);
    if (rows === null) return null;
    return 'cycle' in wire
      ? { ...wire, lair, rows, supply: known(wire.supply) }
      : { ...wire, lair, rows };
  }
  const rows = rowsBack(wire.rows, mobs);
  if (rows === null) return null;
  return 'cycle' in wire
    ? { ...wire, lair, rows, supply: known(wire.supply) }
    : { ...wire, lair, rows };
}

function loopBack(
  wire: HuntWireLoop,
  D: HuntData,
  lairs: ReadonlyMap<string, HuntLair>,
  priced: ReadonlyMap<string, HuntPricedLair>
): HuntLoopResult | null {
  const loop = D.loops.find((one) => one.name === wire.loop);
  if (loop === undefined) return null;
  const parts: HuntLoopPart[] = [];
  for (const part of wire.parts) {
    const lair = lairs.get(part.lair);
    const r = priced.get(part.lair);
    if (lair === undefined || r === undefined || !('cycle' in r)) return null;
    parts.push({ ...part, lair, r });
  }
  let blocked: HuntLoopBlock | null = null;
  if (wire.blocked !== null) {
    const lair = lairs.get(wire.blocked.lair);
    if (lair === undefined) return null;
    blocked = { ...wire.blocked, lair };
  }
  return { ...wire, loop, blocked, parts };
}

/**
 * The evaluation with its lairs, monsters and loops put back from `D`, in the
 * order they crossed; null where the answer names one `D` does not hold,
 * which is an answer priced over other loops or another realm's tables.
 */
export function hydrate(D: HuntData, reply: HuntEvaluateReply): HuntEvaluated | null {
  const lairOf = new Map(D.lairs.map((lair) => [lair.g, lair]));
  const mobs = index(D).mob;
  const lairs: HuntPricedLair[] = [];
  const priced = new Map<string, HuntPricedLair>();
  for (const wire of reply.lairs) {
    const back = lairBack(wire, lairOf, mobs);
    if (back === null) return null;
    lairs.push(back);
    priced.set(back.lair.g, back);
  }
  const loops: HuntLoopResult[] = [];
  for (const wire of reply.loops) {
    const back = loopBack(wire, D, lairOf, priced);
    if (back === null) return null;
    loops.push(back);
  }
  return { lairs, loops };
}

const idOf = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 && value.length <= HUNT_PLAN_LIMITS.idChars
    ? value
    : null;

const roundsOf = (value: unknown): number | null =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 1 &&
  value <= HUNT_PLAN_LIMITS.rounds
    ? value
    : null;

function memberOf(raw: unknown): HuntMemberSpec | null {
  if (!isRecord(raw) || typeof raw['name'] !== 'string' || !isRecord(raw['gear'])) return null;
  const char = asHuntCharacter(raw['char']);
  return char === null ? null : { name: raw['name'], char, gear: readHuntGear(raw['gear']) };
}

function membersOf(raw: unknown): HuntMembers | null {
  if (!Array.isArray(raw) || raw.length > HUNT_PLAN_LIMITS.members) return null;
  const members: HuntMemberSpec[] = [];
  for (const entry of raw) {
    const member = memberOf(entry);
    if (member === null) return null;
    members.push(member);
  }
  const [lead, ...mates] = members;
  return lead === undefined ? null : [lead, ...mates];
}

function scopeOf(raw: Record<string, unknown>): HuntScope | null {
  const excluded = raw['excluded'];
  if (!Array.isArray(excluded) || excluded.length > HUNT_PLAN_LIMITS.excluded) return null;
  if (!excluded.every((n): n is number => Number.isInteger(n))) return null;
  return typeof raw['noLimited'] === 'boolean' ? { excluded, noLimited: raw['noLimited'] } : null;
}

export function asHuntEvaluateAsk(raw: unknown): HuntEvaluateAsk | null {
  if (!isRecord(raw)) return null;
  const members = membersOf(raw['members']);
  const rounds = roundsOf(raw['rounds']);
  return members === null || rounds === null ? null : { members, rounds };
}

export function asHuntSwapsAsk(raw: unknown): HuntSwapsAsk | null {
  const ask = asHuntEvaluateAsk(raw);
  if (ask === null || !isRecord(raw)) return null;
  const scope = scopeOf(raw);
  const lair = idOf(raw['lair']);
  return scope === null || lair === null ? null : { ...ask, ...scope, lair };
}

export function asHuntSearchAsk(raw: unknown): HuntSearchAsk | null {
  if (!isRecord(raw) || typeof raw['quick'] !== 'boolean') return null;
  const members = membersOf(raw['members']);
  const scope = scopeOf(raw);
  const lair = idOf(raw['lair']);
  if (members === null || scope === null || lair === null) return null;
  return { members, ...scope, lair, quick: raw['quick'] };
}

function spotOf(raw: unknown): HuntSpot | null {
  if (!isRecord(raw)) return null;
  const lair = idOf(raw['lair']);
  const loop = idOf(raw['loop']);
  if (lair !== null && raw['loop'] === undefined) return { lair };
  if (loop !== null && raw['lair'] === undefined) return { loop };
  return null;
}

export function asHuntScoreAsk(raw: unknown): HuntScoreAsk | null {
  const ask = asHuntEvaluateAsk(raw);
  if (ask === null || !isRecord(raw)) return null;
  const spot = spotOf(raw['spot']);
  const gears = raw['gears'];
  if (spot === null || !Array.isArray(gears) || gears.length > HUNT_PLAN_LIMITS.gears) return null;
  if (!gears.every(isRecord)) return null;
  return { ...ask, spot, gears: gears.map(readHuntGear) };
}

export function asHuntSearchAllAsk(raw: unknown): HuntSearchAllAsk | null {
  if (!isRecord(raw)) return null;
  const members = membersOf(raw['members']);
  const scope = scopeOf(raw);
  const pool = raw['pool'];
  if (members === null || scope === null) return null;
  if (!Array.isArray(pool) || pool.length > HUNT_PLAN_LIMITS.pool) return null;
  const ids = pool.map(idOf);
  if (!ids.every((id): id is string => id !== null)) return null;
  return { members, ...scope, pool: ids };
}
