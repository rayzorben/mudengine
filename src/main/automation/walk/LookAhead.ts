/**
 * The room ahead looked into before each step, for a walk whose asker wants
 * to read it first (`MobFinder`, Ray, 2026-12-31). `l <direction>` goes out
 * after the door and the disarm and ahead of the sneak, since a look breaks no
 * stealth (soulrange, OCI 2026-12-30) and one behind the `sn` would have it
 * asked again. The asker reads the room, or null for one that could not be
 * seen: dark, no answer, or a way no direction names. A shut door or a hidden
 * exit not found yet is walked at instead, since the server refuses the step
 * and `Barriers` opens or searches, and the look goes again. See
 * `mudengine-automation` › *Finding a monster walks its lairs until it is seen*.
 */
import { taken, type CommandQueue } from '../CommandQueue';
import { lookAnswer } from '../lookAnswer';
import type { Block } from '../../../shared/blocks';
import type { CharacterState, Room } from '../../../shared/character';
import type { RouteStep } from '../../../shared/world';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import type { WalkClock } from './clock';
import type { WalkInFlight, WalkerEvents } from './ports';

/** Why the walk ends short of the room ahead, or null to step in; `room` is null where it could not be seen. */
export type StepLook = (step: RouteStep, room: Room | null) => string | null;

const LOOK_KEY = 'look-ahead';

export class LookAhead {
  private look: StepLook | null = null;
  /** The look out for a step, and when it reached the wire; null while it is queued. */
  private asked: { step: RouteStep; sentAt: number | null } | null = null;
  /** The step the look let through, and when; spent as the step goes (`sent`). */
  private cleared: { step: RouteStep; at: number } | null = null;
  /** The step last taken unlooked under a timed spell, recorded once. */
  private skipped: RouteStep | null = null;

  constructor(
    private readonly queue: Pick<CommandQueue, 'offer' | 'queued'>,
    private readonly events: Pick<WalkerEvents, 'moveOnly' | 'notice'>,
    private readonly inFlight: Pick<WalkInFlight, 'walking' | 'step' | 'stop' | 'stepWhenFree'>,
    private readonly clock: Pick<WalkClock, 'afterStep' | 'clear'>,
    private readonly now: () => number = Date.now
  ) {}

  /** A walk begun: `look` reads each room before its step; null, nothing is looked into. */
  begin(look: StepLook | null): void {
    this.look = look;
    this.asked = null;
    this.cleared = null;
    this.skipped = null;
  }

  /** The step goes: the next send of it, behind a door opened since, looks again. */
  sent(): void {
    this.cleared = null;
  }

  /** True while the step waits on the look; false when it can go. */
  ask(state: CharacterState): boolean {
    const step = this.inFlight.step();
    if (this.look === null || step === undefined) return false;
    // Under a timed spell the next step is the one thing that helps (todo 104).
    if (this.events.moveOnly?.(state) === true) return this.skip(step);
    if (this.isClear(step)) return false;
    if (this.asked?.step === step && this.outstanding(this.asked)) {
      // Answered while a hold had the walk, or still to come.
      if (!this.settle(state)) this.deadline(step);
      return true;
    }
    const asked = { step, sentAt: null as number | null };
    this.asked = asked;
    // No direction to look in: read as unseen, a turn later, since a walk may still be starting.
    if (step.direction === 'portal') {
      this.clock.clear();
      this.clock.afterStep(0, () => this.unseen(step));
      return true;
    }
    const offered = this.queue.offer({
      command: `l ${step.direction}`,
      priority: 'movement',
      coalesceKey: LOOK_KEY,
      reason: t('automation.walk.reasonLookAhead', { stepName: step.name }),
      decision: 'mob-find',
      onSent: () => {
        asked.sentAt = this.now();
        if (this.asked === asked) this.deadline(step);
      }
    });
    // The queue refuses the step behind it for the same reason, and that is said.
    if (!taken(offered)) {
      this.asked = null;
      return false;
    }
    if (asked.sentAt === null) this.deadline(step);
    return true;
  }

  /** The state while a look is out; true when it carried the answer. */
  settle(state: CharacterState): boolean {
    const { asked } = this;
    if (asked === null || asked.sentAt === null || asked.step !== this.inFlight.step()) {
      return false;
    }
    const answer = lookAnswer(state, asked.step.direction, asked.sentAt);
    if (answer === null) return false;
    this.answered(asked.step, answer === 'dark' ? null : answer);
    return true;
  }

  /** `peek-failed`: a shut door, or a hidden exit to search for, is the step's to open. */
  onBlock(block: Block): void {
    const { asked } = this;
    if (block.type !== 'peek-failed' || asked === null || asked.sentAt === null) return;
    const need = asked.step.requirement;
    const toFind = need?.kind === 'hidden' && need.searchable === true;
    if (block.groups['barrier'] !== undefined || toFind) this.goOn(asked.step);
    else this.unseen(asked.step);
  }

  /** The step taken with no look under a timed spell, recorded. */
  private skip(step: RouteStep): false {
    if (this.skipped !== step) {
      this.skipped = step;
      const said = t('automation.walk.lookAheadSkipped', { stepName: step.name });
      this.events.notice?.(said, 'look-ahead-unseen');
    }
    return false;
  }

  /**
   * Whether the look has let this step through. Kept past an `sn` nothing
   * answers, or the two would be asked in turn and the step never go.
   */
  private isClear(step: RouteStep): boolean {
    const { peekMs } = tuning().rest;
    const { cleared } = this;
    return cleared?.step === step && this.within(cleared.at, peekMs + tuning().walk.sneakAnswerMs);
  }

  private within(at: number, ms: number): boolean {
    return this.now() - at <= ms;
  }

  /** Whether the look can still be answered; a hold in between may have outlasted it. */
  private outstanding({ sentAt }: { sentAt: number | null }): boolean {
    return sentAt === null ? this.waitingToSend() : this.within(sentAt, tuning().rest.peekMs);
  }

  private waitingToSend(): boolean {
    return this.queue.queued((intent) => intent.coalesceKey === LOOK_KEY);
  }

  /** Unsent and still queued (a half-typed line holds it), waited for again; else not seen. */
  private deadline(step: RouteStep): void {
    this.clock.clear();
    this.clock.afterStep(tuning().rest.peekMs, () => {
      if (this.asked?.sentAt === null && this.waitingToSend()) this.deadline(step);
      else this.unseen(step);
    });
  }

  private unseen(step: RouteStep): void {
    if (this.asked?.step === step && this.inFlight.walking()) this.answered(step, null);
  }

  private answered(step: RouteStep, room: Room | null): void {
    const why = this.look?.(step, room) ?? null;
    if (why === null) return this.goOn(step);
    this.asked = null;
    this.inFlight.stop(why);
  }

  /** The step, through the holds again. */
  private goOn(step: RouteStep): void {
    this.asked = null;
    this.cleared = { step, at: this.now() };
    this.clock.clear();
    this.inFlight.stepWhenFree();
  }
}
