/**
 * What the lines about personal monster spawns do to the character: the flags
 * and charges kept, and each monster here of a flagged type marked petrified,
 * as the room's own `(Petrified)` tag marks it. That one mark is what combat,
 * heals and rest read, so a boss flagged since the room was last shown is left
 * alone before the tag is ever printed. See `src/shared/personalSpawns.ts`.
 */
import type { Block } from '../../shared/blocks';
import type { CharacterState, RoomOccupant } from '../../shared/character';
import {
  bossFlag,
  CHARGE_SOURCES,
  isFlagged,
  withFlag,
  type BossFlag,
  type ChargeCount,
  type ChargeProgress,
  type PersonalSpawns,
  type SummonCharges
} from '../../shared/personalSpawns';
import { readTimeLeft } from '../../shared/timeLeft';
import { mobKey } from '../../shared/world';
import { mobRowName } from '../world/rowNames';

type World = Parameters<typeof mobRowName>[0];
type Groups = Readonly<Record<string, string>>;

/** One block about personal spawns, onto the character; null where it says nothing new. */
export function personalSpawns(
  s: CharacterState,
  block: Pick<Block, 'type' | 'groups' | 'at'>,
  rows: readonly Groups[],
  world: World
): CharacterState | null {
  if (block.type === 'boss-spawns') return spawnsListed(s, rows, block.at, world);
  if (block.type === 'summon-charge') return chargeMoved(s, block.groups);
  return flagStated(s, block.groups, block.at, world);
}

/** `boss-flagged` and `attack-forbidden`: the server stated the time left on one boss's flag. */
function flagStated(
  s: CharacterState,
  { target, left }: Groups,
  at: number,
  world: World
): CharacterState | null {
  const time = readTimeLeft(left ?? '');
  if (target === undefined || time === null) return null;
  const spawns = withFlag(s.spawns, bossFlag(mobRowName(world, target), time, at));
  const occupants = markFlagged(s.room.occupants, spawns, at, world);
  return { ...s, spawns, room: { ...s.room, occupants } };
}

/** `boss-spawns`: the whole of a `spawns` answer, which replaces what was held. */
function spawnsListed(
  s: CharacterState,
  rows: readonly Groups[],
  at: number,
  world: World
): CharacterState {
  const flags = rows.flatMap(({ boss, left }): BossFlag[] => {
    const time = readTimeLeft(left ?? '');
    return boss === undefined || time === null ? [] : [bossFlag(boss, time, at)];
  });
  const spawns: PersonalSpawns = { flags, charges: chargesListed(rows), listedAt: at };
  // The list is every flag there is, so it takes a mark off as well as putting one on.
  const occupants = markFlagged(
    s.room.occupants.map((who) => (who.petrified ? { ...who, petrified: false } : who)),
    spawns,
    at,
    world
  );
  return { ...s, spawns, room: { ...s.room, occupants } };
}

/** The charge part of the answer; null on a realm without charges, which prints none of it. */
function chargesListed(rows: readonly Groups[]): SummonCharges | null {
  const count = (which: string): ChargeCount | null => {
    const row = rows.find(({ total }) => total === which);
    return row === undefined ? null : { have: Number(row['have']), max: Number(row['max']) };
  };
  const [available, banked] = [count('Total available'), count('Banked')];
  if (available === null || banked === null) return null;
  const progress = rows.flatMap(({ source: label, value, note }): ChargeProgress[] => {
    const source = CHARGE_SOURCES.find((one) => one === label);
    return source === undefined || value === undefined
      ? []
      : [{ source, value, note: note ?? null }];
  });
  return { available, banked, progress };
}

/**
 * `summon-charge`: one spent, with how many are left, or one earned. Neither
 * says how the bank or the progress moved; `spawns` is asked again for those.
 */
function chargeMoved(s: CharacterState, g: Groups): CharacterState | null {
  const charges = s.spawns?.charges ?? null;
  if (s.spawns === null || charges === null) return null;
  const { have, max } = charges.available;
  const left = g['left'] === undefined ? Math.min(have + 1, max) : Number(g['left']);
  const available = { have: left, max };
  return { ...s, spawns: { ...s.spawns, charges: { ...charges, available } } };
}

/** The monsters among `occupants` of a type this character is flagged for, marked petrified. */
export function markFlagged(
  occupants: RoomOccupant[],
  spawns: PersonalSpawns | null,
  at: number,
  world: World
): RoomOccupant[] {
  if (spawns === null || spawns.flags.length === 0) return occupants;
  const flagged = (who: RoomOccupant): boolean =>
    who.kind === 'mob' && !who.petrified && isFlagged(spawns, mobRowName(world, who.name), at);
  return occupants.some(flagged)
    ? occupants.map((who) => (flagged(who) ? { ...who, petrified: true } : who))
    : occupants;
}

/**
 * The state as committed at `at`, with the flags that have ended gone: one
 * whose time ran out, with the mark it put on a monster here (nothing is sent
 * when a flag ends), and one the room's display shows is over.
 */
export function flagsEnded(
  s: CharacterState,
  before: CharacterState,
  at: number,
  world: World
): CharacterState {
  if (s.spawns === null || s.spawns.flags.length === 0) return s;
  const over = s.spawns.flags.filter((flag) => flag.until <= at);
  if (over.length > 0) {
    const spawns = { ...s.spawns, flags: s.spawns.flags.filter((flag) => flag.until > at) };
    const was = { ...spawns, flags: over };
    const ended = (who: RoomOccupant): boolean => {
      const name = mobRowName(world, who.name);
      return who.petrified && isFlagged(was, name, 0) && !isFlagged(spawns, name, at);
    };
    const occupants = s.room.occupants.map((who) =>
      ended(who) ? { ...who, petrified: false } : who
    );
    return { ...s, spawns, room: { ...s.room, occupants } };
  }
  if (s.room.occupants === before.room.occupants) return s;
  const spawns = flagsShown(s.spawns, s.room.occupants, world);
  return spawns === s.spawns ? s : { ...s, spawns };
}

/**
 * The flags after the room was displayed. The display tags every monster of a
 * flagged type, so one shown without the tag is a flag that has ended.
 */
function flagsShown(
  spawns: PersonalSpawns | null,
  occupants: readonly RoomOccupant[],
  world: World
): PersonalSpawns | null {
  if (spawns === null || spawns.flags.length === 0) return spawns;
  const named = (petrified: boolean): Set<string> =>
    new Set(
      occupants
        .filter((who) => who.kind === 'mob' && who.petrified === petrified)
        .map((who) => mobKey(mobRowName(world, who.name)))
    );
  const [tagged, untagged] = [named(true), named(false)];
  const flags = spawns.flags.filter(({ name }) => {
    const key = mobKey(name);
    return tagged.has(key) || !untagged.has(key);
  });
  return flags.length === spawns.flags.length ? spawns : { ...spawns, flags };
}
