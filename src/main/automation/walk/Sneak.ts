/**
 * Ahead of the next step, when the character is meant to be sneaking and is
 * not.
 *
 * **Immediately before the step, every step, and that is the whole point.**
 * What it decides is whether the things in the *next* room notice the
 * arrival, so the only moment it can be decided from is the one the step
 * goes out in. This used to be asked in two places — once before a route's
 * first step and once when a hold let go — and that left the two cases the
 * walk provokes itself uncovered:
 *
 * - **A retry behind a door.** Picking or opening a barrier breaks stealth
 *   silently (`Door.cs`; the client now reads it, see
 *   `StealthReceipt.broke`), and the retry is not a fresh send, so
 *   nothing asked again. Reported 2026-09-11 as a character that sneaked,
 *   walked into a shut door, picked it, opened it and stepped through in
 *   plain sight.
 * - **Every ordinary step after the first.** A fight, a rest and equipping
 *   all break stealth, and a route's second step inherited whatever the
 *   first believed.
 *
 * Called from `Walker.sendCurrent` after `beforeStep`, so a torch readied for the
 * next room cannot break the stealth this just asked for: the two share the
 * `movement` band and the arbiter keeps a band in order. Coalesced, so a
 * retry that asks again while the first `sn` is still queued is one
 * command.
 *
 * `Stealth` is three-state for the reason this needs: `unknown` means nobody
 * has said, which is not `sneaking`, and a character that believes it is
 * hidden and is not walks into a lair in the open.
 *
 * **The step waits for the `sn`'s answer** (user, 2026-10-07): a loop sent
 * `sn`, got `You don't think you're sneaking.` and stepped east into a goblin
 * anyway, because the step was queued behind the `sn` unanswered. A refusal
 * asks again, however many came before it (the user, 2026-12-06: "it should
 * keep trying to sneak"), unless a heavy Stealth loss in the pack has used up
 * its tries (`SneakGiveUp`, the user, 2026-12-12); the bare `Attempting to
 * sneak...` lets the step go.
 * `You may not sneak right now!` with no monster here asks again after a beat
 * (`SneakWait`, the user, 2026-12-11).
 */
import { taken, type CommandQueue, type Intent } from '../CommandQueue';
import type { Block, BlockType } from '../../../shared/blocks';
import { fightIsRunning, noStealth, type CharacterState } from '../../../shared/character';
import { PRIORITY } from '../../../shared/automation';
import { breaksStealth } from '../../../shared/commands';
import type { MovementConfig } from '../../../shared/config';
import { SneakWait } from '../../../shared/sneakWait';
import type { RouteStep } from '../../../shared/world';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import type { WalkClock } from './clock';
import type { WalkInFlight, WalkerEvents } from './ports';

/** `AutoStealth`'s key too, so its `sn` and the walk's are one command. */
export const SNEAK_KEY = 'sneak';

/** A queued command the server runs before the step and that ends a sneak. */
const breaksAhead = (intent: Intent): boolean =>
  PRIORITY[intent.priority] >= PRIORITY.movement && breaksStealth(intent.command);

/** A step held behind an `sn`: answered or not, whether the game took it, and whether it is the re-ask. */
interface Held {
  step: RouteStep;
  heard: boolean;
  taken?: boolean;
  again?: boolean;
}

export class SneakBeforeStep {
  /** Whether *Stealth 0, not sneaking* has been said this session. */
  private saidNoStealth = false;
  /** `movement.sneak` at the last ask, so a switch turned on is seen (`switchedOn`). */
  private wantedBefore = false;
  /**
   * The step held behind an `sn`, and whether the server has answered it:
   * `heard` lets the next ask send the step. A step that is no longer the one
   * in flight (the walk stopped or moved on) is waiting on nothing.
   */
  private answer: Held | null = null;
  /** The step `You may not sneak right now!` is holding in a room with no monster. */
  private readonly refusedHere = new SneakWait<RouteStep>();

  constructor(
    private readonly queue: Pick<CommandQueue, 'offer' | 'queued'>,
    private readonly events: Pick<
      WalkerEvents,
      'notice' | 'stateNow' | 'sneakGivenUp' | 'monstersFollowing'
    >,
    /** A room the server refuses `sn` in (`cannotSneakHere`). */
    private readonly refusesSneak: (state: CharacterState) => boolean,
    private readonly inFlight: Pick<WalkInFlight, 'walking' | 'step' | 'stepWhenFree'>,
    private readonly clock: Pick<WalkClock, 'afterStep' | 'clear'>
  ) {}

  /** A new connection, possibly another server: no step is waiting on an answer. */
  reset(): void {
    this.answer = null;
    this.refusedHere.forget();
  }

  /** True for an answer to `sn`, which is all the walk does with it. */
  onBlock(block: Block): boolean {
    if (!isSneakAnswer(block.type)) return false;
    // An `sn` the game took, whoever sent it: the next refusal is waited out again.
    if (block.type !== 'user-cant-sneak') this.refusedHere.forget();
    this.answered(block.type);
    return true;
  }

  /**
   * Asks for an `sn` ahead of the step when one is wanted. True while the
   * step waits for the answer (`answered`); false when the step can go.
   */
  ask(state: CharacterState, movement: Pick<MovementConfig, 'sneak'>): boolean {
    const wanted = movement.sneak;
    // Heard: the step goes. An `sn` still unanswered when the step is sent
    // again (a hold let go, the clock and its deadline cleared) is asked again.
    const held = this.held();
    /*
     * Unless the game took it and a command sent behind it broke it before
     * the step: Cretin's `armr` went 7 ms after the walk's `sn`, while the
     * step waited on the answer, and the step went seen (2026-12-19). The
     * tracker marks the send (`StealthReceipt.sent`), so `seen` here is that.
     * Once a step: a cast failing and retrying behind every `sn` would hold it.
     */
    const again = held?.taken === true && held.again !== true && state.stealth === 'seen';
    const heard = held?.heard === true && !again;
    this.answer = null;
    if (wanted && !this.wantedBefore) this.switchedOn();
    this.wantedBefore = wanted;
    if (heard || !wanted) return false;
    // Sneaking, by the tracker's own reading, and nothing queued ahead of the
    // step that breaks it (the room's search, todo 120).
    if (state.stealth === 'sneaking' && !this.queue.queued(breaksAhead)) return false;
    /*
     * **A sheet that says `Stealth: 0` or below is never asked to sneak**
     * (todo 104, `noStealth`): such a figure never passes the roll, and a
     * Mage rerolled from a Ninja kept `movement.sneak` and spent one refused `sn` on every step of every
     * lap. The figure is the sheet's own column; an unread sheet (null) never
     * refuses, and a Ninja whose figure is low is still asked every step.
     */
    if (noStealth(state.progress)) {
      if (!this.saidNoStealth) {
        this.saidNoStealth = true;
        this.events.notice?.(t('automation.walk.sneakNoSkill'), 'walk-sneak');
      }
      return false;
    }
    // A heavy Stealth loss in the pack and the tries spent: said by `SneakGiveUp`.
    if (this.blocked(state) || this.events.sneakGivenUp?.(state) === true) return false;
    const step = this.inFlight.step();
    if (step === undefined) return false;
    // Ahead of the offer: an idle queue sends inside it, and `onSent` reads this.
    this.answer = { step, heard: false, again };
    const offered = this.queue.offer({
      command: 'sn',
      priority: 'movement',
      coalesceKey: SNEAK_KEY,
      reason: again ? t('automation.walk.reasonSneakAgain') : t('automation.walk.reasonSneak'),
      decision: 'walk-sneak',
      onSent: () => this.waitForAnswer(step)
    });
    // `joined`: `AutoStealth`'s `sn` under the same key, whose answer is as good.
    if (!taken(offered)) {
      this.answer = null;
      return false;
    }
    // Not sent inside the offer: watched until it is (`waitForAnswer`).
    if (this.stillQueued()) this.waitForSend(step);
    return true;
  }

  /**
   * Auto-Sneak on Move turned on, by the toolbar, the settings or a granted
   * player's `@auto-sneak on` (todo 85): the player asked for sneaking, so
   * what still stops the sneak is said again at the next step.
   */
  private switchedOn(): void {
    this.saidNoStealth = false;
  }

  /** A monster here, a fight, or monsters from the room behind about to be listed (`MonstersFollowing`). */
  private blocked(state: CharacterState): boolean {
    return this.refusesSneak(state) || this.events.monstersFollowing?.(state) === true;
  }

  private stillQueued(): boolean {
    return this.queue.queued((intent) => intent.coalesceKey === SNEAK_KEY);
  }

  /**
   * While the `sn` waits in the queue, behind the window or a half-typed
   * line, the step waits with it. An `sn` the queue dropped (the stat screen
   * clears it) is never answered, so the step goes and says so.
   */
  private waitForSend(step: RouteStep): void {
    this.clock.afterStep(tuning().walk.sneakAnswerMs, () => {
      if (this.held()?.step !== step) return;
      if (this.stillQueued()) return this.waitForSend(step);
      this.events.notice?.(t('automation.walk.sneakUnanswered'), 'walk-sneak');
      this.goOn(true);
    });
  }

  /**
   * From the send, so a half-typed line holding the `sn` in the queue spends
   * none of it. A lost answer sends the step unsneaked and says so.
   */
  private waitForAnswer(step: RouteStep): void {
    if (this.held()?.step !== step) return;
    this.clock.clear();
    this.clock.afterStep(tuning().walk.sneakAnswerMs, () => {
      if (this.held() === null) return;
      this.events.notice?.(t('automation.walk.sneakUnanswered'), 'walk-sneak');
      this.goOn(true);
    });
  }

  /**
   * The server answered an `sn`. A step held on it is sent again: after a
   * refusal that asks once more, otherwise it steps.
   */
  answered(type: SneakAnswer): void {
    const held = this.held();
    if (held === null) return;
    if (type === 'user-cant-sneak') return this.refused(held.step);
    this.goOn(type !== 'user-sneak-failed', type === 'user-sneak-initiate');
  }

  /**
   * `You may not sneak right now!`. With a monster here or a fight the step
   * goes; in a room with neither the refusal ends on its own, so `sn` is
   * asked again after a beat and the step waits (`SneakWait`).
   */
  private refused(step: RouteStep): void {
    const state = this.events.stateNow?.();
    const { sneakAgainMs, sneakRefusedMs } = tuning().walk;
    // With no state to read the room from, the step goes.
    const monsterHere = state === undefined || this.blocked(state);
    const refusal = this.refusedHere.refused(step, monsterHere, Date.now(), sneakRefusedMs);
    switch (refusal) {
      case 'go':
        return this.goOn(true);
      case 'spent':
        this.events.notice?.(
          t('automation.walk.sneakRefusedSpent', { seconds: Math.round(sneakRefusedMs / 1000) }),
          'walk-sneak'
        );
        return this.goOn(true);
      case 'first':
        this.events.notice?.(t('automation.walk.sneakRefusedAgain'), 'walk-sneak');
        return this.askAgainAfter(sneakAgainMs, step);
      case 'again':
        return this.askAgainAfter(sneakAgainMs, step);
      default: {
        const never: never = refusal;
        return never;
      }
    }
  }

  /** The step through the holds again after `ms`, where it asks for `sn` once more. */
  private askAgainAfter(ms: number, step: RouteStep): void {
    this.clock.afterStep(ms, () => {
      if (this.held()?.step === step) this.goOn(false);
    });
  }

  /** The step held on an `sn`, or null. */
  private held(): Held | null {
    const answer = this.answer;
    if (answer === null || !this.inFlight.walking()) return null;
    return answer.step === this.inFlight.step() ? answer : null;
  }

  /**
   * The step again, through the holds: a fight or a hold that came up while
   * the `sn` was out takes the walk, and the answer it did not spend is
   * dropped, so the step asks again when the hold lets go.
   */
  private goOn(heard: boolean, taken = false): void {
    this.clock.clear();
    this.answer = heard && this.answer !== null ? { ...this.answer, heard, taken } : null;
    this.inFlight.stepWhenFree();
    if (this.answer?.heard === true) this.answer = null;
  }
}

/**
 * The server's answers to `sn`: the bare attempt, the refusal glued to it, and
 * `You may not sneak right now!`. `Sneaking...` is a move's receipt, not one.
 */
export type SneakAnswer = Extract<
  BlockType,
  'user-sneak-initiate' | 'user-sneak-failed' | 'user-cant-sneak'
>;

export function isSneakAnswer(type: BlockType): type is SneakAnswer {
  return (
    type === 'user-sneak-initiate' || type === 'user-sneak-failed' || type === 'user-cant-sneak'
  );
}

/**
 * Whether the server would refuse a `sn` sent from this room, so that none is
 * sent.
 *
 * This is `SneakCommand`'s own condition transcribed, not a heuristic:
 * everything it does sits inside `if (CurrentTarget == null &&
 * Room.Mobs.Count == 0)`, and the `else` is the single line `You may not sneak
 * right now!`. So a monster in the room or a fight in progress means the
 * command cannot succeed, whatever the character's stealth skill is.
 *
 * **Players do not count, and that is the server's rule rather than a
 * kindness**: `Room.Mobs` holds monsters only, and standing beside somebody is
 * no bar to sneaking — the room's *players* are checked one rung further in,
 * and only to refuse somebody who has this character targeted.
 *
 * Without this the walker spent one `sn` per step in every room holding a
 * monster, each answered by a refusal, out of the budget the fight in that
 * room is about to be fought with — and each one also **broke the character's
 * rest**, since `SneakCommand` clears `Resting` before it gets as far as
 * refusing.
 *
 * `unknown` occupants deliberately do not block. A capitalised stranger is as
 * likely to be a person as a monster, refusing on one would stop sneaking in
 * any room with a name the client cannot place, and the cost of being wrong is
 * one refused command — the direction this file errs in everywhere else is the
 * one where the mistake costs a character, and that is the other one.
 */
export function cannotSneakHere(state: CharacterState): boolean {
  if (fightIsRunning(state)) return true;
  return state.room.occupants.some((occupant) => occupant.kind === 'mob');
}
