/**
 * `l <name>` on the way in (todo 20261019-0931-01): a look at this
 * character is the only place the realm says its gender, hair and eyes, which
 * the portrait is drawn from. Asked on the first state after entry that knows
 * the name (`st` gives it), in the probe band behind the entry batch, and only
 * while portraits are on and nothing has read the appearance yet. The
 * server sometimes does not answer (9 of 38 logins, OCI 2026-12), so it is asked
 * again after `tuning.queue.unreadRetryMs`, `unreadRetries` times. See
 * `mudengine-automation` › *A routine reacts to what happens*.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import { taken, type CommandQueue } from './CommandQueue';

export const SELF_LOOK_KEY = 'probe:look-self';

export class SelfLook {
  /** Nothing more to ask since the character entered the realm: declined, or asked enough. */
  private settled = false;
  /** Looks sent since then: one that waits in the queue, or is dropped from it, spends no try. */
  private sent = 0;
  /** When the last look was taken by the queue or sent, or null before one. */
  private askedAt: number | null = null;
  /** Whether portraits being off has been said this session. */
  private saidOff = false;

  constructor(
    private readonly queue: Pick<CommandQueue, 'offer'>,
    private readonly portraits: () => boolean,
    private readonly notice: NoticeSink,
    private readonly now: () => number = Date.now
  ) {}

  /** A state in the realm, with automation on. */
  onCharacter(state: CharacterState): void {
    if (this.settled || state.name === null || state.appearance !== null) return;
    if (!this.portraits()) {
      if (!this.saidOff) this.notice(t('automation.routines.selfLookOff'), 'look-at-self');
      this.saidOff = true;
      this.settled = true;
      return;
    }
    const { unreadRetryMs, unreadRetries } = tuning().queue;
    if (this.askedAt !== null && this.now() - this.askedAt < unreadRetryMs) return;
    if (this.sent > unreadRetries) {
      this.settled = true;
      this.notice(
        t('automation.routines.selfLookGaveUp', { command: `l ${state.name}`, count: this.sent }),
        'look-at-self'
      );
      return;
    }
    // A queue that is held or offline took nothing: asked again on the next state.
    const offered = this.queue.offer({
      command: `l ${state.name}`,
      priority: 'probe',
      coalesceKey: SELF_LOOK_KEY,
      reason:
        this.sent === 0
          ? t('automation.routines.reasonSelfLook')
          : t('automation.routines.reasonSelfLookAgain'),
      decision: 'look-at-self',
      onSent: () => {
        this.sent++;
        this.askedAt = this.now();
      },
      // The queue sends a fumbled line again itself, which counts it then.
      onFumbled: () => {
        this.sent--;
      }
    });
    if (taken(offered)) this.askedAt = this.now();
  }

  /** Out of the realm: the next entry looks again, if nothing has read the appearance. */
  left(): void {
    this.settled = false;
    this.sent = 0;
    this.askedAt = null;
  }

  reset(): void {
    this.left();
    this.saidOff = false;
  }
}
