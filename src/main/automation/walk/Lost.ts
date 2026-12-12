/**
 * A walk that can no longer tell its room asks the realm and goes on from
 * the answer (the user, 2026-12-11: "you can just do 'rm' and continue why
 * stop??"). Festus, afraid in Paradigm's Black Wasteland, was moved by the
 * fear from 3/731 to 3/732 with an `s` unanswered; the room read as that
 * step's, the `s` was refused from 3/732 with no move owed, and the run to
 * the Bank of Godfrey stopped beside an `rm` that printed `Location: 3,674`.
 * Where nothing can be asked the caller stops the walk as before. See
 * `mudengine-automation` › `parts/walking.md` › *A walk that lost its room
 * asks where it is*.
 */
import type { Block } from '../../../shared/blocks';
import type { CharacterState } from '../../../shared/character';
import { roomAddress, type RoomId } from '../../../shared/world';
import { t } from '../../app/i18n';
import type { WalkClock } from './clock';
import { askForArrival, askWhere, type ArrivalAsk } from './Landings';
import type { WalkerEvents, WalkInFlight } from './ports';

export interface LostWalk extends Pick<WalkInFlight, 'walking' | 'stop'> {
  /** The journey planned again from `here` (`Walker.onward`). */
  onward(state: CharacterState, here: RoomId): void;
  /** The state read again, as a state push is. */
  recheck(state: CharacterState): void;
  /** The walk's unsent commands, dropped: nothing goes out of a room nobody can name. */
  cancelQueued(): void;
  /** How long the answer is waited for: `walk.stepTimeoutMs`. */
  waitMs(): number;
}

/** One wait, and what has come back. */
interface Wait {
  /** When the realm was last asked, and about which arrival. */
  asked: ArrivalAsk;
  /**
   * Whether the room had no address when asked. Then any placement answers.
   * A room that had one is no longer believed, and only `Location:` answers.
   */
  readonly unplaced: boolean;
  located: boolean;
}

export class Lost {
  private waiting: Wait | null = null;

  constructor(
    private readonly events: Pick<WalkerEvents, 'locate' | 'notice' | 'stateNow'>,
    private readonly clock: Pick<WalkClock, 'afterStep' | 'afterHold' | 'clear' | 'beating'>,
    private readonly walk: LostWalk
  ) {}

  /** A walk begun, ended or planned again: its wait is over. */
  drop(): void {
    this.waiting = null;
  }

  /**
   * A refusal no step of this walk is owed (`Barriers.onRefusedStep`): the
   * room held may not be the one stood in. True when the realm was asked.
   */
  refused(): boolean {
    const arrival = this.events.stateNow?.().room.arrival ?? 0;
    return this.ask(t('automation.walk.refusedAsking'), arrival, false);
  }

  /** A room several share, with nothing to tell them apart. True when the realm was asked. */
  unplaced(state: CharacterState): boolean {
    return this.ask(t('automation.walk.unplacedAsking'), state.room.arrival, true);
  }

  /**
   * While waiting, every block is the wait's: `Location:` is the answer and
   * nothing else is acted on. The tracker reads the block after the walk
   * does, so the room it places is read on the next turn.
   */
  heard(block: Block): boolean {
    const wait = this.wait;
    if (wait === null) return false;
    if (block.type === 'user-profile' && block.groups['map'] !== undefined) {
      wait.located = true;
      if (!this.clock.beating) this.clock.afterHold(0, () => this.readNow());
    }
    return true;
  }

  /**
   * The state while waiting: placed, the journey is planned again from
   * there; moved into another room nobody can name, that one is asked about
   * (`askForArrival`). True while the walk is the wait's. The bound is read
   * here as well as on the clock, which a fight's hold puts down.
   */
  settle(state: CharacterState): boolean {
    const wait = this.wait;
    if (wait === null) return false;
    const here = roomAddress(state.room);
    if (here !== null && (wait.located || wait.unplaced)) {
      this.waiting = null;
      this.walk.onward(state, here);
      return true;
    }
    const asked =
      here === null && wait.unplaced
        ? askForArrival(this.events, wait.asked, state.room.arrival, () => false)
        : wait.asked;
    if (asked === null || Date.now() - asked.at >= this.walk.waitMs()) this.giveUp();
    else if (asked !== wait.asked) {
      wait.asked = asked;
      this.arm();
    }
    return true;
  }

  /** The wait under way, or null. */
  private get wait(): Wait | null {
    return this.walk.walking() ? this.waiting : null;
  }

  private ask(notice: string, arrival: number, unplaced: boolean): boolean {
    if (this.wait !== null) return true;
    // Before the ask: where the realm has no locate word the ask is itself a step.
    this.walk.cancelQueued();
    // Said for a loop's leg too: asking in place of a stop is recorded with its reason.
    const asked = askForArrival(this.events, null, arrival, () =>
      askWhere(this.events, false, notice)
    );
    if (asked === null) return false;
    this.waiting = { asked, unplaced, located: false };
    this.arm();
    return true;
  }

  /** The wait's bound, in place of the step's deadline and any hold's beat. */
  private arm(): void {
    this.clock.clear();
    this.clock.afterStep(this.walk.waitMs(), () => {
      // Answered with no state pushed since: the room `Location:` named is read now.
      if (this.wait?.located === true && this.readNow()) return;
      if (this.wait !== null) this.giveUp();
    });
  }

  private giveUp(): void {
    this.waiting = null;
    this.walk.stop(t('automation.walk.reasonAmbiguous'));
  }

  /** The state as it stands read again; false where nobody can say or it has no room. */
  private readNow(): boolean {
    const now = this.events.stateNow?.();
    if (now === undefined || roomAddress(now.room) === null) return false;
    this.walk.recheck(now);
    return true;
  }
}
