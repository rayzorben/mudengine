/**
 * Something kept for the state that answers a move of the client's own. With
 * a move unanswered the room on the books is the one being left, so a route
 * planned from it is refused (`refusalMoveInFlight`) and a counter chosen from
 * it is chosen from the wrong room. The keeper asks `settle` each state and
 * each second; past the item trip's handover window the move is given up on.
 * Used by a press of the player's (`PressOwed`) and a lap's light (`LightAhead`).
 */
import { tuning } from '../app/tuning';

/** What `settle` found: nothing kept, still waiting, the move answered, or given up on. */
export type MoveSettled<T> =
  | { kind: 'none' }
  | { kind: 'waiting' }
  | { kind: 'answered'; kept: T }
  | { kind: 'expired'; kept: T };

export class MoveOwed<T> {
  private owed: { kept: T; until: number } | null = null;

  constructor(
    private readonly moveInFlight: () => boolean,
    private readonly now: () => number = () => Date.now()
  ) {}

  /** Keeps `kept` for the move's answer, in place of anything kept before. */
  keep(kept: T): void {
    this.owed = { kept, until: this.now() + tuning().walk.errandHandoverMs };
  }

  /** Put down: what was kept, or null. */
  take(): T | null {
    const owed = this.owed;
    this.owed = null;
    return owed?.kept ?? null;
  }

  /** What was kept, still kept, or null. */
  get kept(): T | null {
    return this.owed?.kept ?? null;
  }

  /** Each state and each second. An answered or expired one is put down before it is handed back. */
  settle(): MoveSettled<T> {
    const owed = this.owed;
    if (owed === null) return { kind: 'none' };
    if (this.moveInFlight()) {
      if (this.now() < owed.until) return { kind: 'waiting' };
      this.owed = null;
      return { kind: 'expired', kept: owed.kept };
    }
    this.owed = null;
    return { kind: 'answered', kept: owed.kept };
  }
}
