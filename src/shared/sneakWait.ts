/**
 * What a mover does about `You may not sneak right now!`.
 *
 * With a monster in the room or a fight running the game refuses every `sn`,
 * so the move goes without one. In a room with no monster the refusal ends on
 * its own: stock MajorMUD gave it for up to 5.1 seconds after Yang stepped
 * out of a monster's room (three captures, 2026-12-10 and 12-11, 49 refusals,
 * none later), so `sn` is asked again and the move waits (the user,
 * 2026-12-11: "you try again unless there is a mob in there").
 *
 * The walk's step and a typed move both hold one of these. The caller passes
 * the time and the bound, since `src/shared/` cannot read `internal.yaml`.
 */

/**
 * `go`: the move goes, with a monster here or after `spent`. `first` and
 * `again`: `sn` is asked again, and `first` is the one to say so. `spent`:
 * refused for the whole bound with no monster listed, so something the client
 * cannot see refuses it; the move goes, and so does every move after it
 * until an `sn` is taken or a monster is listed (`forget`).
 */
export type SneakRefusal = 'go' | 'first' | 'again' | 'spent';

export class SneakWait<Mover> {
  private wait: { mover: Mover; since: number; last: number } | null = null;
  private spent = false;

  /**
   * One more refusal for `mover`, the step or move held on the `sn`. A
   * refusal `giveUpMs` or more after the one before it starts a new wait.
   */
  refused(mover: Mover, monsterHere: boolean, now: number, giveUpMs: number): SneakRefusal {
    if (monsterHere) {
      this.forget();
      return 'go';
    }
    if (this.spent) return 'go';
    const wait = this.wait;
    if (wait === null || wait.mover !== mover || now - wait.last >= giveUpMs) {
      this.wait = { mover, since: now, last: now };
      return 'first';
    }
    if (now - wait.since < giveUpMs) {
      this.wait = { ...wait, last: now };
      return 'again';
    }
    this.wait = null;
    this.spent = true;
    return 'spent';
  }

  /** An `sn` the game took, or a new connection: the next refusal is a first one. */
  forget(): void {
    this.wait = null;
    this.spent = false;
  }
}
