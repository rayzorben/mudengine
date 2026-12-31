/**
 * The bosses this character is flagged for and the summon charges it has, on a
 * realm with personal monster spawns. A boss's death flags whoever was there
 * for its regen time, and until the flag ends that character cannot fight a
 * monster of that type. The mark at the kill, a refused attack and `spawns`
 * each state a flag; `spawns` states them all, and the charges with them (the
 * realm's handoff to client developers, 2026-12-31, and its addendum on
 * `spawns`; the mark and the charge lines also OCI `logs/2026-12-28_03-25-28`).
 */
import type { CharacterState } from './character';
import type { TimeLeft } from './timeLeft';
import { mobKey } from './world';

export interface BossFlag {
  /** The boss's own name, without a prefix such as `big`, where the realm data has it. */
  name: string;
  /** Epoch ms it is over by. The server rounds the time left down, so this is the latest it can be. */
  until: number;
}

/** What earns a charge, by the label `spawns` prints it under. A realm uses any of the four. */
export const CHARGE_SOURCES = ['Exp', 'Kills', 'Unique monsters', 'Next timed charge in'] as const;
export type ChargeSource = (typeof CHARGE_SOURCES)[number];

export interface ChargeProgress {
  source: ChargeSource;
  /** As printed: `146,763,984 to go`, `2/5`, `2d 22h 59m`, `Now!`. */
  value: string;
  /** The words in brackets after it (`frozen`, `ready, charge bank is full`), or null. */
  note: string | null;
}

/** `have` can be over `max`: a realm may have lowered its limit. */
export interface ChargeCount {
  have: number;
  max: number;
}

export interface SummonCharges {
  /** Every charge that can be spent, one after another. */
  available: ChargeCount;
  banked: ChargeCount;
  progress: readonly ChargeProgress[];
}

export interface PersonalSpawns {
  flags: readonly BossFlag[];
  /** Null until `spawns` stated them, and on a realm without them. */
  charges: SummonCharges | null;
  /** When `spawns` last answered; null where only the lines at a kill spoke. */
  listedAt: number | null;
}

const NONE: PersonalSpawns = { flags: [], charges: null, listedAt: null };

/** The flag a time left stated at `at` makes. */
export function bossFlag(name: string, left: TimeLeft, at: number): BossFlag {
  return { name, until: at + left.under * 1000 };
}

/** `flag` on the list, in place of an earlier one of the same boss. */
export function withFlag(spawns: PersonalSpawns | null, flag: BossFlag): PersonalSpawns {
  const held = spawns ?? NONE;
  return { ...held, flags: [...withoutFlag(held.flags, flag.name), flag] };
}

/** The flags less that of one boss. */
export function withoutFlag(flags: readonly BossFlag[], name: string): readonly BossFlag[] {
  const key = mobKey(name);
  return flags.some((flag) => mobKey(flag.name) === key)
    ? flags.filter((flag) => mobKey(flag.name) !== key)
    : flags;
}

/** The flags still running at `now`, soonest over first. */
export function flagsRunning(spawns: PersonalSpawns | null, now: number): BossFlag[] {
  return (spawns?.flags ?? []).filter((flag) => flag.until > now).sort((a, b) => a.until - b.until);
}

/**
 * The room with the monster the server just refused an attack on petrified, by
 * the name it printed for it, and every other of its row: the flag is on the type.
 */
export function withPetrified(state: CharacterState, target: string): CharacterState {
  const key = mobKey(target);
  const row = state.room.occupants.find((who) => mobKey(who.name) === key)?.mob?.name;
  const occupants = state.room.occupants.map((who) =>
    who.kind === 'mob' && (mobKey(who.name) === key || (row !== undefined && who.mob?.name === row))
      ? { ...who, petrified: true }
      : who
  );
  return { ...state, room: { ...state.room, occupants } };
}

/** Whether the boss of this name is one this character is flagged for at `now`. */
export function isFlagged(spawns: PersonalSpawns | null, name: string, now: number): boolean {
  const key = mobKey(name);
  return flagsRunning(spawns, now).some((flag) => mobKey(flag.name) === key);
}
