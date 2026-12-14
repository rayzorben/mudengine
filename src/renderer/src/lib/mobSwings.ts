/**
 * How many blows a monster lands a round, as the card prints it: one decimal
 * of `mobSwingsPerRound`, per way it fights. The Fight tab's tile and its
 * Attacks heading read the same figure.
 */
import { mobSwingsPerRound } from '@shared/menace';
import type { WorldMob } from '@shared/world';

type Profile = NonNullable<WorldMob['profiles']>[number];

/** One way of fighting's blows a round, to one decimal. */
export function swingsOf(attacks: Profile['attacks']): number {
  return Math.round(mobSwingsPerRound(attacks) * 10) / 10;
}

/** The blows a round over every way it fights that swings: one figure, or the range. Null for none. */
export function swingsText(mob: Pick<WorldMob, 'profiles'>): string | null {
  const each = (mob.profiles ?? [])
    .filter((profile) => profile.attacks.length > 0)
    .map((profile) => swingsOf(profile.attacks));
  if (each.length === 0) return null;
  const low = Math.min(...each);
  const high = Math.max(...each);
  return low === high ? String(low) : `${low}–${high}`;
}
