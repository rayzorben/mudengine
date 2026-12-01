/**
 * What one of a monster's spells does to whoever it lands on, as the monster
 * card states it: who it reaches, how long it lasts, what it takes off, and
 * whether magic resistance can turn it. Read with the arithmetic `menace.ts`
 * weighs a fight on, so the card and the fight odds state one reading.
 */
import {
  landsOnCaster,
  MOB_ATTEMPTS,
  reachesRoom,
  resistedByAnyone,
  ROUND_ENERGY,
  roundsOf,
  scaledDuration,
  statedWound
} from './menace';
import type { MobAttack, WorldSpell } from './world';

export interface CastRead {
  /** Everyone in the room, the monster itself, or the one it is fighting. */
  lands: 'room' | 'caster' | 'target';
  /** Whole rounds it lasts; null for a spell that is over as it is cast. */
  rounds: number | null;
  /**
   * What one application takes off, at the resistance that neither thins nor
   * swells it; null where it wounds nothing or lands on the monster.
   */
  wound: { low: number; high: number } | null;
  /** The wound lands again on every effect tick while the spell lasts. */
  repeats: boolean;
  /** A target's magic resistance can turn the whole cast away. */
  turnable: boolean;
}

/** A monster's cast of `spell` at `level`; level 0 is a spell on a blow, which states none. */
export function readCast(spell: WorldSpell, level: number): CastRead {
  const ticks = scaledDuration(spell, level, 'mob');
  const wound = statedWound(spell, level);
  return {
    lands: reachesRoom(spell) ? 'room' : landsOnCaster(spell) ? 'caster' : 'target',
    rounds: ticks > 0 ? Math.ceil(roundsOf(ticks)) : null,
    wound: wound === null ? null : { low: Math.round(wound.low), high: Math.round(wound.high) },
    repeats: wound !== null && ticks > 0,
    turnable: resistedByAnyone(spell)
  };
}

/** How many of one attack a round's energy pays for, the server's six attempts at most. */
export function attackFitsRound(attack: Pick<MobAttack, 'energy'>): number {
  if (attack.energy <= 0) return MOB_ATTEMPTS;
  return Math.max(1, Math.min(MOB_ATTEMPTS, Math.floor(ROUND_ENERGY / attack.energy)));
}
