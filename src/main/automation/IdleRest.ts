/**
 * Resting while nothing is taking the character anywhere: `med` or `rest`,
 * whichever figure is further from full, kept until that figure is full and
 * then the other (the user, 2026-12-15: Festus stood at the Vaulted Chamber
 * altar at 92% health and 15% mana, above both floors, and did nothing).
 * `Recovery` asks it only above every floor. See `mudengine-automation` ›
 * parts/recovery.md, *Standing still, the bigger gap is rested for*.
 */

/** The two words that sit a character down. */
export type DownVerb = 'rest' | 'med';

/** What is missing to full of each figure, as a share, and whether `med` may be sent. */
export interface IdleGaps {
  readonly hp: number;
  readonly mana: number;
  readonly meditates: boolean;
}

/** The share of a figure missing to full; 0 for an unknown figure, which never sits a character down. */
export function gapOf(value: number | null, max: number | null): number {
  if (value === null || max === null || max <= 0) return 0;
  return Math.max(0, 1 - value / max);
}

/**
 * The verb to be down with, or null with nothing missing. `down` is the verb
 * the character is down with now: it holds until its own figure is full, so
 * two gaps passing each other do not swap the verb every tick. A tie rests.
 * Without `med`, a rest is how mana comes back.
 */
export function idleVerb(gaps: IdleGaps, down: DownVerb | null): DownVerb | null {
  const { hp, mana, meditates } = gaps;
  if (down === 'med' && meditates && mana > 0) return 'med';
  if (down === 'rest' && hp > 0) return 'rest';
  if (hp === 0 && mana === 0) return null;
  return meditates && mana > hp ? 'med' : 'rest';
}
