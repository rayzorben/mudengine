/**
 * The command a `*Combat Off*` answers when the bare prompt right before it
 * cleared the echo (`answeringAfter`). Soul's capture (MajorBBS, 2026-12-22)
 * has `smash` and `mihe` echoed, `*Combat Engaged*` for the smash, a bare
 * prompt, then the heal's Off: read as answering nothing, the fight was never
 * owed back. Only that one prompt is crossed, so an Off further from any echo
 * (a monster fleeing) still answers nothing, and a death heard since the
 * echo leaves it a kill's. See `mudengine-automation` › `parts/combat.md` ›
 * *A fight a cast broke is hit back, not opened*.
 */
export class OffEcho {
  /** What the block before this one, and this one, were read as answering. */
  private before: string | null = null;
  private current: string | null = null;
  private killHeard = false;

  /** Every block, first, with the command `SessionManager` reads it as answering. */
  heard(answering: string | null): void {
    if (answering !== null && answering !== this.current) this.killHeard = false;
    this.before = this.current;
    this.current = answering;
  }

  /** A death or experience line: an Off behind it is the kill's. */
  killed(): void {
    this.killHeard = true;
  }

  /** A `*Combat Off*`: the command it answers, or null. */
  off(answering: string | null): string | null {
    const kill = this.killHeard;
    this.killHeard = false;
    return answering !== null || kill ? answering : this.before;
  }

  forget(): void {
    this.before = null;
    this.current = null;
    this.killHeard = false;
  }
}
