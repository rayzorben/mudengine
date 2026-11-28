/**
 * Experience and other figures an hour, as every card writes them.
 *
 * MegaMUD switched between `k/hr` and `m/hr` for the same reason: six figures
 * of experience per hour is a number nobody reads at a glance, and a card is
 * three inches wide. One form, so a rate reads the same on every card.
 */
import { experienceRate, statsScope, type CombatTally } from '@shared/tally';
import { t } from './i18n';
import { tuning } from './tuning';

/**
 * The Stats card's exp/hr: over the card's scope, since its last reset. One
 * place, so the card, the game view's player bar and the rail's portrait
 * read the same figure.
 */
export function statsExpRate(
  tally: CombatTally,
  baseline: CombatTally | null,
  now: number
): number | null {
  return experienceRate(statsScope(tally, baseline), now, tuning().rateFloorMs);
}

/** `850`, `12.0k`, `1.20M`. */
export function compact(value: number): string {
  const size = Math.abs(value);
  if (size >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (size >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return value.toFixed(0);
}

/**
 * `850`, `2.4k`, `625k`, `1.3m`: at most four digits and letters, for the character
 * rail's portrait, where `1.20M` does not fit (user, 2026-11-28).
 */
export function brief(value: number): string {
  const unit = (scaled: number, suffix: string): string =>
    (Math.abs(scaled) < 9.95 ? scaled.toFixed(1).replace(/\.0$/, '') : Math.round(scaled)) + suffix;
  const size = Math.abs(value);
  if (size >= 999_500) return unit(value / 1_000_000, 'm');
  if (size >= 999.5) return unit(value / 1_000, 'k');
  return value.toFixed(0);
}

/** A rate an hour, `12.0k/hr`, or a dash while there is none. */
export function rate(value: number | null, form: (value: number) => string = compact): string {
  return value === null ? '—' : t('cards.stats.ratePerHour', { value: form(value) });
}
