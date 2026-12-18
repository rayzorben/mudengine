/**
 * Who left this party, and when (todo 20261023-1950-01): the realm drops a
 * held member as the leader steps off, and its `@comeback` arrives after.
 * `Remotes` asks it for the `PACING_REMOTES` only, within
 * `tuning.remotes.leftPartyMs`. See `mudengine-automation` › parts/remotes.md.
 */
export class PartyLeavers {
  /** When each left, by lower-cased name. */
  private readonly leftAt = new Map<string, number>();
  /** Out of the party for good until they join again (`release`), by lower-cased name. */
  private readonly released = new Set<string>();
  /** The player disbanded the party: the leave lines behind it are nobody left behind. */
  private disbanded = false;

  constructor(private readonly now: () => number = Date.now) {}

  left(who: string): void {
    const key = who.toLowerCase();
    if (this.disbanded || this.released.has(key)) return;
    this.leftAt.set(key, this.now());
  }

  joined(who: string): void {
    const key = who.toLowerCase();
    this.leftAt.delete(key);
    this.released.delete(key);
    this.disbanded = false;
  }

  /**
   * `names` are out of the party for good (`@forget`, or let go by the
   * player): not counted as left lately, now or at a leave line that follows,
   * until they join again (the user, 2026-12-18).
   */
  release(names: readonly string[]): void {
    for (const name of names) {
      this.leftAt.delete(name.toLowerCase());
      this.released.add(name.toLowerCase());
    }
  }

  /** The player typed `disband`: everybody is out for good until somebody joins. */
  disband(): void {
    this.leftAt.clear();
    this.disbanded = true;
  }

  /** Whether `who` left within `ms`; one older than that is forgotten. */
  within(who: string, ms: number): boolean {
    const key = who.toLowerCase();
    const at = this.leftAt.get(key);
    if (at === undefined) return false;
    if (this.now() - at <= ms) return true;
    this.leftAt.delete(key);
    return false;
  }

  forget(): void {
    this.leftAt.clear();
    this.released.clear();
    this.disbanded = false;
  }
}
