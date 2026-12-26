/**
 * Another player's change of gear: the pieces that came off and went on, and
 * the set they belong to where the client can tell. The game prints a line a
 * piece and never the set, so a set is named from the player's own profile
 * where this client plays them, and otherwise from what they do around the
 * change (`GearHabits`). See `mudengine-session` › `parts/terminal.md` ›
 * *Another player's gear swap is one row*.
 */
import type { GearSet } from './gear';
import { bareName } from './items';
import { playerKey } from './players';
import { isRecord } from './values';

/** What a set was put on to do. Rest and meditate are one: players wear one set for both. */
export const GEAR_PURPOSES = ['resting', 'fighting'] as const;
export type GearPurpose = (typeof GEAR_PURPOSES)[number];

const isPurpose = (value: unknown): value is GearPurpose =>
  (GEAR_PURPOSES as readonly unknown[]).includes(value);

/** The set a swap put on: a purpose, or the name its player gave it in their profile. */
export type SwapSet = { kind: 'purpose'; purpose: GearPurpose } | { kind: 'named'; name: string };

/** One piece: what came off and what went on in its place, either null where only one was printed. */
export interface SwapPiece {
  off: string | null;
  on: string | null;
}

/** A swap as its console row carries it (`TerminalMark.gear`). */
export interface GearSwap {
  player: string;
  /** Null while nothing says what it is for. */
  set: SwapSet | null;
  pieces: SwapPiece[];
}

/**
 * `pieces` with one more line read. The game prints what came off before what
 * replaces it, two of a kind (rings) as two off and then two on, so a piece
 * put on takes the first place still empty.
 */
export function withPiece(pieces: readonly SwapPiece[], item: string, worn: boolean): SwapPiece[] {
  if (!worn) return [...pieces, { off: item, on: null }];
  const empty = pieces.findIndex((piece) => piece.on === null);
  if (empty === -1) return [...pieces, { off: null, on: item }];
  return pieces.map((piece, at) => (at === empty ? { ...piece, on: item } : piece));
}

/** The pieces a swap put on. */
export function wornIn(pieces: readonly SwapPiece[]): string[] {
  return pieces.flatMap((piece) => (piece.on === null ? [] : [piece.on]));
}

/** A player and the pieces they put on, whatever order the game printed them in. */
export function habitKey(player: string, worn: readonly string[]): string {
  return [playerKey(player), ...worn.map(bareName).sort()].join('|');
}

/**
 * The player's own name for the set `worn` belongs to, or null where no set
 * holds every piece or two do. A set names only some slots and the default set
 * fills the rest, so leaving one set for another puts pieces of both on.
 */
export function ownSetName(sets: readonly GearSet[], worn: readonly string[]): string | null {
  if (worn.length === 0) return null;
  const pieces = worn.map(bareName);
  const wearOf = (set: GearSet): Set<string> => new Set(set.wear.map(bareName));
  const usual = sets.find((set) => set.when === 'default');
  const base = usual === undefined ? new Set<string>() : wearOf(usual);
  const fits = sets.filter((set) => {
    if (set === usual) return false;
    const wear = wearOf(set);
    return (
      pieces.some((piece) => wear.has(piece) && !base.has(piece)) &&
      pieces.every((piece) => wear.has(piece) || base.has(piece))
    );
  });
  if (fits.length > 0) return fits.length === 1 ? fits[0]!.name : null;
  return usual !== undefined && pieces.every((piece) => base.has(piece)) ? usual.name : null;
}

/** One set a player was seen in, and how often they rested or fought in it. */
export interface GearHabit {
  player: string;
  worn: string[];
  resting: number;
  fighting: number;
  /** When it was last seen, epoch ms. */
  at: number;
}

export function isGearHabit(value: unknown): value is GearHabit {
  if (!isRecord(value)) return false;
  const { player, worn, resting, fighting, at } = value;
  return (
    typeof player === 'string' &&
    Array.isArray(worn) &&
    worn.every((item) => typeof item === 'string') &&
    [resting, fighting, at].every((count) => Number.isFinite(count) && Number(count) >= 0)
  );
}

/**
 * What a set was worn for in `share` of at least `sightings`, or null while
 * that is not settled.
 */
export function purposeOf(
  habit: Pick<GearHabit, GearPurpose> | undefined,
  sightings: number,
  share: number
): GearPurpose | null {
  if (habit === undefined) return null;
  const seen = habit.resting + habit.fighting;
  if (seen < sightings) return null;
  return GEAR_PURPOSES.find((purpose) => habit[purpose] / seen >= share) ?? null;
}

/** What one more sighting did: named the set for a purpose, or left it for none. */
export type HabitChange = { purpose: GearPurpose | null };

/** What each player on a realm wears to rest and to fight, as seen; `GearHabitBook` is the store. */
export interface GearHabits {
  /** What this player wears these pieces for, or null while too little was seen. */
  purpose(player: string, worn: readonly string[]): GearPurpose | null;
  /** Seen once more, and whether that settled what the set is for or took it back. */
  saw(
    player: string,
    worn: readonly string[],
    purpose: GearPurpose,
    at: number
  ): HabitChange | null;
}

/** A swap read back from a record, or null for anything else. */
export function asGearSwap(value: unknown): GearSwap | null {
  if (!isRecord(value) || typeof value['player'] !== 'string') return null;
  const set = asSwapSet(value['set']);
  if (set === undefined || !Array.isArray(value['pieces'])) return null;
  const pieces: SwapPiece[] = [];
  for (const piece of value['pieces']) {
    if (!isRecord(piece)) return null;
    const { off, on } = piece;
    if (!isItem(off) || !isItem(on)) return null;
    pieces.push({ off, on });
  }
  return { player: value['player'], set, pieces };
}

const isItem = (value: unknown): value is string | null =>
  value === null || typeof value === 'string';

/** Undefined where the record holds something that is not a set. */
function asSwapSet(value: unknown): SwapSet | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const { kind, purpose, name } = value;
  if (kind === 'purpose' && isPurpose(purpose)) return { kind, purpose };
  if (kind === 'named' && typeof name === 'string') return { kind, name };
  return undefined;
}
