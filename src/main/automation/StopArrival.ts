/**
 * What a loop does on arriving at a stop, before the dwell (issue 11,
 * 2026-12-12): the stop's `commands` go out, and a stash point hides what is
 * marked to stash (`stashPlan`: the stash list and the supplies rows marked
 * `stash`) through `Handover` (`hide <item>`, one copy a verb, the pack
 * holding fewer the confirmation). The lap is held as an errand for the
 * whole of it, so the dwell cannot walk away from a verb in flight, and the
 * lap stopping or automation going off puts it down (`reset`). Every hide and
 * every refusal is said and recorded as a decision.
 *
 * Coin is planned (`coinsUpTo`) and not sent: how a MajorMUD server reads
 * `hide <count> <coin>` has no capture yet, and bare `hide` is the stealth
 * verb. Said as refused at each stash point until a capture settles it.
 */
import type { CommandQueue } from './CommandQueue';
import { copies, Handover, type HandoverEnd, type HandoverPlanner } from './Handover';
import type { SessionModule } from './Module';
import { t } from '../app/i18n';
import type { SafetyDecision } from '../../shared/automation';
import type { CharacterState } from '../../shared/character';
import type { AutomationConfig } from '../../shared/config';
import type { NoticeSink } from '../../shared/decisionSettings';
import { splitStop, type LoopStop } from '../../shared/loops';
import { stashesAnything, stashPlan } from '../../shared/stashPlan';

export interface StopArrivalPlanner extends HandoverPlanner {
  state(): CharacterState;
  config(): AutomationConfig;
  /** Holds the lap while the stash point works, and gives it back (`LoopRunner.noteErrand`). */
  hold(): void;
  release(): void;
}

export interface StopArrivalEvents {
  notice?: NoticeSink;
  decided?(decision: SafetyDecision): void;
}

const STASH = 'loop-stash';
const COMMAND = 'loop-stop-option';

export class StopArrival implements SessionModule {
  private readonly handover: Handover;
  private stop: string | null = null;
  private enabled = true;

  constructor(
    private readonly queue: CommandQueue,
    private readonly planner: StopArrivalPlanner,
    private readonly events: StopArrivalEvents = {},
    private readonly now: () => number = () => Date.now()
  ) {
    this.handover = new Handover(queue, planner, { ended: (end) => this.itemsHidden(end) }, now);
  }

  /** The lap reached `stop`: its commands, then its stash. */
  arrived(stop: LoopStop): void {
    const config = this.planner.config();
    // The master switch holds sends, never readings.
    if (!config.enabled || !this.enabled) return;
    const name = splitStop(stop).name;
    (stop.commands ?? []).forEach((command, at) => {
      this.queue.offer({
        command,
        priority: 'probe',
        coalesceKey: `stop-command:${at}`,
        reason: t('automation.loops.stopCommand', { stop: name }),
        decision: COMMAND
      });
    });
    if (stop.stash !== undefined && !this.busy) this.stash(stop, name, config);
  }

  get busy(): boolean {
    return this.stop !== null;
  }

  onCharacter(state: CharacterState): void {
    this.handover.onCharacter(state);
  }

  /** Automation switched off puts a stash point under way down. */
  configure(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.reset();
  }

  reset(): void {
    this.handover.cancel();
    this.finish();
  }

  private stash(stop: LoopStop, name: string, config: AutomationConfig): void {
    const state = this.planner.state();
    const plan = stashPlan(state, stop.stash ?? true, config.stash, config.supplies.items);
    if (plan.coins.length > 0) {
      const coins = plan.coins.map((pick) => pick.coin).join(', ');
      this.decide(t('automation.loops.stashCoinUnread', { stop: name, coins }), false);
    }
    if (plan.items.length === 0) {
      if (!stashesAnything(plan))
        this.decide(t('automation.loops.stashNothing', { stop: name }), false);
      return;
    }
    this.stop = name;
    this.planner.hold();
    this.events.notice?.(t('automation.loops.stashing', { stop: name }), STASH);
    this.handover.start(
      {
        at: null,
        verb: 'hide',
        items: copies(plan.items),
        key: STASH,
        decision: STASH,
        reason: (item) => t('automation.loops.stashReason', { item, stop: name })
      },
      state
    );
  }

  private itemsHidden(end: HandoverEnd): void {
    if (this.stop === null) return;
    const stop = this.stop;
    if (end.kind === 'handed') {
      if (end.gone.length > 0) {
        this.decide(t('automation.loops.stashed', { stop, items: end.gone.length }), true);
      }
      const kept = [...end.unanswered, ...end.unsent];
      if (kept.length > 0) {
        this.decide(t('automation.loops.stashRefused', { stop, items: kept.join(', ') }), false);
      }
    }
    this.finish();
  }

  private finish(): void {
    const held = this.stop !== null;
    this.stop = null;
    if (held) this.planner.release();
  }

  private decide(text: string, acted: boolean): void {
    this.events.notice?.(text, STASH);
    this.events.decided?.({
      at: this.now(),
      action: 'stash',
      because: text,
      acted,
      ...(acted ? {} : { refused: text })
    });
  }
}
