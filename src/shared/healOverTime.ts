/**
 * What a heal over time mends (issue 33): `regeneration`, `righteousness` and
 * the rest land on the cast and on every effect tick (`healsOverTime`).
 * `AutoHeal` takes what one already up will mend in the next round off the
 * deficit, and `RestSpell` weighs what one cast mends over a rest. A tick is
 * the spell's least roll, so the heal is never sized on a roll that may not
 * come. The buff list says whether it is up; the realm's `Dur` only cuts the
 * count short, never stretches it. See `mudengine-automation` › *A follower
 * is walked, and healing is a number*.
 *
 * Dependency-free like everything in `shared/`.
 */
import type { ActiveBuff } from './character';
import { effectSeconds, realmLastsSeconds } from './menace';
import { healPower } from './spellchoice';
import { healsOverTime } from './spellcraft';
import type { WorldSpell } from './world';

/** What one tick mends at `level`, the least roll; null where the spell is no heal over time. */
function tickOf(spell: WorldSpell, level: number): number | null {
  if (!healsOverTime(spell)) return null;
  const power = healPower(spell, level);
  return power === null || power[0] <= 0 ? null : power[0];
}

/** Whole effect ticks in `seconds` at the realm's speed. */
function ticksIn(seconds: number, speed: number): number {
  return Math.floor(seconds / effectSeconds(1, speed));
}

/**
 * What one cast at `level` mends over the whole time it lasts, and that time
 * in seconds; null where the spell is no heal over time or states no duration.
 */
export function overTimeHealing(
  spell: WorldSpell,
  level: number,
  speed: number
): { healed: number; lastsSeconds: number } | null {
  const tick = tickOf(spell, level);
  const lastsSeconds = realmLastsSeconds(spell, level, speed);
  if (tick === null || lastsSeconds === null) return null;
  return { healed: tick * ticksIn(lastsSeconds, speed), lastsSeconds };
}

export interface HealingToCome {
  buffs: readonly ActiveBuff[];
  realm(name: string): WorldSpell | null;
  level: number | null;
  /** How many times faster than the stock clocks the realm runs. */
  speed: number;
  now: number;
  /** How far ahead to count, in seconds. */
  withinSeconds: number;
}

/** What is coming, and the buffs it comes from, so whoever says it names the spell counted. */
export interface ComingHealing {
  points: number;
  from: readonly ActiveBuff[];
}

const NONE_COMING: ComingHealing = { points: 0, from: [] };

/**
 * What this character's own heals over time mend in the next `withinSeconds`.
 * A buff somebody else cast (their level is not known), one whose sentence
 * could be several spells, one the realm has no row for, or one whose end is
 * unknown counts nothing: counted wrongly, it would hold a heal back.
 */
export function healingToCome(input: HealingToCome): ComingHealing {
  const { level, speed, now, withinSeconds } = input;
  if (level === null || withinSeconds <= 0) return NONE_COMING;
  let points = 0;
  const from: ActiveBuff[] = [];
  for (const buff of input.buffs) {
    if (buff.by !== null || buff.candidates !== undefined) continue;
    const spell = input.realm(buff.spell);
    if (spell === null) continue;
    const tick = tickOf(spell, level);
    if (tick === null) continue;
    const lasts = realmLastsSeconds(spell, level, speed);
    const endsAt = buff.expiresAt ?? (lasts === null ? null : buff.appliedAt + lasts * 1000);
    if (endsAt === null) continue;
    const left = Math.max(0, (endsAt - now) / 1000);
    const mended = tick * ticksIn(Math.min(left, withinSeconds), speed);
    if (mended <= 0) continue;
    points += mended;
    from.push(buff);
  }
  return { points, from };
}
