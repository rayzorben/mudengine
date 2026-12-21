/**
 * `break` ahead of a step that teleports (`sys go sil` on a loop's way): a
 * walk out of a fight nothing will fight sends its step with the attack still
 * on, and stock MajorMUD refuses a teleport then (`breakAhead`). Soul's boss
 * loop sent `sys go sil` out of Sandbar right behind auto-combat's `smash
 * giant crab`, waited 8 s on the refusal, and did it again 13 s later (OCI,
 * 2026-12-21 04:01:58 UTC). An attack the client had not read yet when the
 * step went is answered by the refusal, paired to the step by its echo:
 * `break` and the step again, once a step. The why is
 * `mudengine-automation` › `parts/walking.md`.
 */
import type { CommandQueue, Intent } from '../CommandQueue';
import { EchoSince } from '../../parse/echo';
import type { Block } from '../../../shared/blocks';
import type { CharacterState } from '../../../shared/character';
import { movementEffect } from '../../../shared/commands';
import type { RouteStep } from '../../../shared/world';
import { t } from '../../app/i18n';
import { breakAhead } from '../breakAhead';
import type { WalkInFlight, WalkerEvents } from './ports';

const BREAK_KEY = 'walk:teleport-break';
const DECISION = 'walk-teleport-break';

export class TeleportBreak {
  /** The teleport step about to go or on the wire, and what the realm has echoed since. */
  private echo: { step: RouteStep; since: EchoSince } | null = null;
  /** The step already sent again behind a `break` for its refusal. */
  private retried: RouteStep | null = null;

  constructor(
    private readonly queue: Pick<CommandQueue, 'enqueue'>,
    private readonly events: Pick<WalkerEvents, 'notice'>,
    private readonly walk: Pick<WalkInFlight, 'walking' | 'step' | 'stepAgain'>
  ) {}

  /** Just before the step goes: `break` first while the attack is on, unless `refused` sent one. */
  before(step: RouteStep, state: CharacterState): void {
    if (movementEffect(step.command) !== 'teleports') return;
    this.echo = { step, since: new EchoSince(step.command) };
    const brk = this.retried === step ? null : this.breakFor(step, state, false);
    if (brk === null) return;
    this.events.notice?.(t('automation.walk.teleportBreak', { command: step.command }), DECISION);
    this.queue.enqueue(brk);
  }

  /** Every block while walking, handed `answering` as it stood before it. */
  heard(block: Pick<Block, 'text'>, answering: string | null): void {
    this.echo?.since.heard(block, answering);
  }

  /** The realm refused a teleport with the attack on: the step's, `break` and the step again, once. */
  refused(): void {
    const step = this.walk.step();
    const echo = this.echo;
    if (!this.walk.walking() || step === undefined || echo?.step !== step) return;
    if (!echo.since.answers) return;
    const command = step.command;
    if (this.retried === step) {
      this.events.notice?.(t('automation.walk.teleportBreakAgain', { command }), DECISION);
      return;
    }
    this.retried = step;
    this.events.notice?.(t('automation.walk.teleportBreakRefused', { command }), DECISION);
    const brk = this.breakFor(step, undefined, true);
    if (brk !== null) this.queue.enqueue(brk);
    this.walk.stepAgain();
  }

  /** In the step's own band, so it goes out right ahead of the step; dropped once the walk moves on. */
  private breakFor(
    step: RouteStep,
    state: CharacterState | undefined,
    refused: boolean
  ): Intent | null {
    return breakAhead(state, refused, {
      priority: 'movement',
      coalesceKey: BREAK_KEY,
      reason: t('automation.walk.reasonTeleportBreak', { command: step.command }),
      decision: DECISION,
      stillWanted: () => this.walk.walking() && this.walk.step() === step
    });
  }
}
