/**
 * A step answered with `There is no exit in that direction!`: the room is
 * printed again before anything is made of it (the user, 2026-12-30).
 * Jeroboam was in the Halls of the Dead with the client reading the Graveyard,
 * and three refusals there struck three real exits out of the Graveyard's
 * routes and stopped the loop (`2026-12-30_09-16-05_jeroboam.mudcap.jsonl`,
 * t=52262 to 62746). The session sends the Enter for every such refusal
 * (`WalkerEvents.refusalLook`); this waits for its room. The room the step
 * leaves: the refusal stands, and the search, the lever or the stop follows.
 * Any other: the journey is planned again from there. See
 * `mudengine-automation` › `parts/walking.md`.
 */
import type { Block } from '../../../shared/blocks';
import type { CharacterState } from '../../../shared/character';
import { roomAddress, type RoomId, type RouteStep } from '../../../shared/world';
import { tuning } from '../../app/tuning';
import { t } from '../../app/i18n';
import type { WalkClock } from './clock';
import type { WalkerEvents, WalkInFlight } from './ports';

export interface RefusalLookWalk extends Pick<WalkInFlight, 'walking' | 'step' | 'stop'> {
  /** The journey planned again from `here` (`Walker.onward`). */
  onward(state: CharacterState, here: RoomId): void;
  /** A room several share: the realm asked which (`Lost.unplaced`). */
  unplaced(state: CharacterState): boolean;
  /** The state read again, as a state push is. */
  recheck(state: CharacterState): void;
  /** The refusal is true of the room the step leaves (`Barriers.refusedHere`). */
  confirmed(step: RouteStep, block: Block): void;
}

export class RefusalLook {
  /** The refusal waiting on its room; `ours` is false where another move may be what was refused. */
  private waiting: { step: RouteStep; block: Block; ours: boolean } | null = null;

  constructor(
    private readonly events: Pick<WalkerEvents, 'refusalLook' | 'stateNow' | 'notice'>,
    private readonly clock: Pick<WalkClock, 'afterStep' | 'clear'>,
    private readonly walk: RefusalLookWalk
  ) {}

  /** A walk begun, ended or planned again: its wait is over. */
  drop(): void {
    this.waiting = null;
  }

  /** Whether the walk is standing on an answer still to come. */
  get active(): boolean {
    return this.waiting !== null && this.walk.walking();
  }

  /** True when the walk waits for the room; false where nobody reads it again. */
  ask(step: RouteStep, block: Block, ours: boolean): boolean {
    if (this.events.refusalLook?.() === undefined) return false;
    this.waiting = { step, block, ours };
    // In place of the step's deadline: the step has been answered.
    this.clock.clear();
    this.beat();
    return true;
  }

  /** The state while waiting. True while it is this wait's to read, or it has just ended the walk's step. */
  settle(state: CharacterState): boolean {
    const wait = this.waiting;
    if (wait === null || !this.walk.walking()) return false;
    const look = this.events.refusalLook?.() ?? 'lapsed';
    if (look === 'waiting') return true;
    this.waiting = null;
    this.clock.clear();
    if (look === 'lapsed') {
      // A hidden exit is searched for until it is found, room printed or not (`Barriers.searchFor`).
      const need = wait.step.requirement;
      if (wait.ours && need?.kind === 'hidden' && need.searchable === true) {
        this.walk.confirmed(wait.step, wait.block);
        return true;
      }
      // No room came, so nothing says the exit is missing: it is not written down as refused.
      this.walk.stop(t('automation.walk.reasonRefused', { command: wait.step.command }));
      return true;
    }
    const here = roomAddress(state.room);
    if (here === null) {
      if (!this.walk.unplaced(state)) this.walk.stop(t('automation.walk.reasonAmbiguous'));
    } else if (wait.ours && here === wait.step.from) this.walk.confirmed(wait.step, wait.block);
    else {
      if (here !== wait.step.from) {
        const said = { command: wait.step.command, roomName: state.room.name ?? here };
        this.events.notice?.(t('automation.walk.refusedElsewhere', said));
      }
      this.walk.onward(state, here);
    }
    return true;
  }

  /** The state is pushed only where it changed, and an Enter that never went pushes nothing. */
  private beat(): void {
    this.clock.afterStep(tuning().walk.nudgeAfterMs, () => {
      if (!this.active) return;
      const now = this.events.stateNow?.();
      if (now !== undefined) this.walk.recheck(now);
      if (this.active) this.beat();
    });
  }
}
