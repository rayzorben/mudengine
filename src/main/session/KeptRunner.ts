/**
 * The route's run pricer (`lairRunner`), kept while everything it reads is the
 * same (2026-12-07). `Errands.travellerNow` made one per traveller, so each of
 * the searches a press of Walk or Play runs read every room's monsters again:
 * 5.3 s of the 9.9 s the hosted client searched in one minute of four presses.
 * The pricer reads the character, the realm, the settings, the tuning and the
 * odds book. The values it was made under are compared by identity, and the
 * character is among them as the figures read, never as the state: that is a
 * new object on every line that moves anything (`Errands.runnerNow`).
 */
import type { LairRunner } from '../world/runRisk';

export class KeptRunner {
  private kept: { under: readonly unknown[]; run: LairRunner } | null = null;

  /** The pricer made under these same values, each the same by identity; else `make`'s, kept in its place. */
  under(under: readonly unknown[], make: () => LairRunner): LairRunner {
    const kept = this.kept;
    if (
      kept !== null &&
      kept.under.length === under.length &&
      kept.under.every((value, index) => value === under[index])
    ) {
      return kept.run;
    }
    const run = make();
    this.kept = { under, run };
    return run;
  }
}
