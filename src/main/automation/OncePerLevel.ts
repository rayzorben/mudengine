/**
 * The `? exp` table owed once for each level the character stands at (the
 * user, 2026-11-27 and 2026-12-03).
 *
 * `exp` prices only the next level, and `STALE_AFTER` asks for the table on a
 * level or a train. What else makes it owed is the predicate each instance is
 * built with (`pricedLevelsPaid`, `levelUnpriced`). Once a level, so a realm
 * that prints no table is asked once.
 */
import type { ExperienceProgress } from '../../shared/experience';

export class OncePerLevel {
  /** The level the character stood at when the table was last owed. */
  private owedAt: number | null = null;

  constructor(private readonly due: (progress: ExperienceProgress) => boolean) {}

  /** Whether the table is owed now; true once for each level stood at. */
  owes(progress: ExperienceProgress): boolean {
    if (progress.level === null || progress.level === this.owedAt || !this.due(progress))
      return false;
    this.owedAt = progress.level;
    return true;
  }

  reset(): void {
    this.owedAt = null;
  }
}
