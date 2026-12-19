/**
 * One value made from the character, kept while everything it reads is the
 * same. First the route's run pricer (`lairRunner`, 2026-12-07):
 * `Errands.travellerNow` made one per traveller, so each of the searches a
 * press of Walk or Play runs read every room's monsters again, 5.3 s of the
 * 9.9 s the hosted client searched in one minute of four presses. Then the
 * walk's prices (`walkFunctions`, 2026-12-19): a function new on every ask
 * missed the router's draw solves on every route. The values it was made
 * under are compared by identity, and the character is among them as the
 * figures read, never as the state: that is a new object on every line that
 * moves anything (`Errands.runnerNow`, `Errands.walkPricesNow`).
 */
export class KeptWhileSame<T> {
  private kept: { under: readonly unknown[]; value: T } | null = null;

  /** The value made under these same values, each the same by identity; else `make`'s, kept in its place. */
  under(under: readonly unknown[], make: () => T): T {
    const kept = this.kept;
    if (
      kept !== null &&
      kept.under.length === under.length &&
      kept.under.every((value, index) => value === under[index])
    ) {
      return kept.value;
    }
    const value = make();
    this.kept = { under, value };
    return value;
  }
}
