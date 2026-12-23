/**
 * A leader's `@party` line that runs a quest step here is answered with the
 * step's counter before and after it, `{ok: abil 126 12 -> 13}` (Ray,
 * 2026-12-22), in place of `{ok}`, so the leader sees whether the member's
 * step took. `abil <id>` goes ahead of the line and again once the step's
 * `adddelay` has passed since the line's last command went; each figure is
 * the first total for the id after its own send. Whatever stops the counter
 * from being read still answers `{ok}` when the line goes, said. See
 * `mudengine-automation` › `parts/remotes.md`.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { Block } from '../../shared/blocks';
import { abilityAsk } from '../../shared/castUntil';
import { listedSum, type CharacterState } from '../../shared/character';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import { stepSaid, type Quest } from '../../shared/quests';
import { formatStepAnswer, OK_REPLY } from '../../shared/remotes';
import { roomAddress } from '../../shared/world';
import { taken, type CommandQueue } from './CommandQueue';

/** The decision a leader's `@party` line and its answer are recorded under. */
export const PARTY_CMD: DecisionKind = 'remote-party-cmd';

export interface PartyStepAnswerEvents {
  notice?: NoticeSink;
  /** Sends `body` to `to` on the channel `prefix` names. */
  reply(to: string, body: string, prefix: string): void;
  /** The realm's quests; null where no world is loaded. */
  quests(): readonly Quest[] | null;
}

/** One `@party` step being answered, and what has been read of its counter. */
interface Owed {
  from: string;
  prefix: string;
  quest: number;
  delayMs: number;
  beforeSent: number | null;
  /** The counter before the step: undefined while unread. */
  before: number | null | undefined;
  /** When the line's last command went; the deadline runs from here, plus the step's delay. */
  stepSent: number | null;
  afterSent: number | null;
  afterAsked: boolean;
  /** The realm answered `abil <id>` with `granted:` and the other sources' lines, and no total. */
  bySource: boolean;
}

export class PartyStepAnswer {
  private owed: Owed | null = null;

  constructor(
    private readonly queue: Pick<CommandQueue, 'offer'>,
    private readonly events: PartyStepAnswerEvents,
    private readonly now: () => number = Date.now
  ) {}

  /**
   * `from`'s `@party` line is `commands`. Where one reaches a quest step here,
   * `abil <id>` is queued ahead of them and the answer is taken over: the
   * returned callback goes on the last command's `onSent`. Null where no step
   * is reached or the ask was not taken, and the caller answers `{ok}`.
   */
  begin(
    from: string,
    prefix: string,
    commands: readonly string[],
    state: CharacterState
  ): (() => void) | null {
    const quests = this.events.quests();
    if (quests === null || quests.length === 0) return null;
    const here = roomAddress(state.room);
    let found: ReturnType<typeof stepSaid> = null;
    for (const command of commands) {
      found = stepSaid(quests, command, here, state.abilities);
      if (found?.step.to !== undefined) break;
      found = null;
    }
    if (found === null) return null;
    const owed: Owed = {
      from,
      prefix,
      quest: found.quest.id,
      delayMs: (found.step.delaySeconds ?? 0) * 1000,
      beforeSent: null,
      before: undefined,
      stepSent: null,
      afterSent: null,
      afterAsked: false,
      bySource: false
    };
    // Owed before the offer: an idle queue sends the ask, and runs its `onSent`, inside it.
    this.settle(t('automation.remotes.partyStepReplaced', { from: this.owed?.from ?? from }));
    this.owed = owed;
    const offered = this.ask(owed, (at) => (owed.beforeSent = at));
    if (!taken(offered)) {
      this.owed = null;
      this.events.notice?.(
        t('automation.remotes.partyStepNotAsked', { from, quest: owed.quest, why: offered }),
        PARTY_CMD
      );
      return null;
    }
    return () => this.stepWent(owed);
  }

  /** `abil <id>` has just stated `id`'s total, at `at`, and the tracker has applied it. */
  onTotal(state: CharacterState, id: number, at: number): void {
    const owed = this.owed;
    if (owed === null || owed.quest !== id || state.abilities === null) return;
    const value = listedSum(state.abilities, id);
    if (owed.afterSent !== null && at >= owed.afterSent) {
      this.owed = null;
      this.events.reply(owed.from, formatStepAnswer(id, owed.before ?? null, value), owed.prefix);
      return;
    }
    if (owed.before === undefined && owed.beforeSent !== null && at >= owed.beforeSent) {
      owed.before = value;
    }
  }

  /**
   * Asks the counter again once the step's delay has passed, gives up at the
   * deadline, and stops asking on a realm that answers `abil <id>` by source.
   */
  onBlock(block: Block): void {
    const owed = this.owed;
    if (owed === null) return;
    if (block.type === 'user-ability-row' && Number(block.groups['id']) === owed.quest) {
      owed.bySource = true;
      if (owed.stepSent !== null) this.settle(this.bySource(owed));
      return;
    }
    if (owed.stepSent === null) return;
    const due = owed.stepSent + owed.delayMs;
    if (block.at - due >= tuning().remotes.replyMs) {
      this.settle(t('automation.remotes.partyStepUnread', { from: owed.from, quest: owed.quest }));
      return;
    }
    if (owed.afterAsked || block.at < due) return;
    owed.afterAsked = true;
    const offered = this.ask(owed, (at) => (owed.afterSent = at));
    if (!taken(offered)) {
      this.settle(
        t('automation.remotes.partyStepNotAsked', {
          from: owed.from,
          quest: owed.quest,
          why: offered
        })
      );
    }
  }

  /** The queue did not take every command of the line, so no answer goes, as with no step. */
  lineRefused(): void {
    const owed = this.owed;
    if (owed === null) return;
    this.owed = null;
    this.events.notice?.(
      t('automation.remotes.partyStepLineRefused', { from: owed.from, quest: owed.quest }),
      PARTY_CMD
    );
  }

  reset(): void {
    this.owed = null;
  }

  /** The line's last command went: timed from here, or `{ok}` where the counter is no longer read. */
  private stepWent(owed: Owed): void {
    if (this.owed !== owed) {
      this.events.reply(owed.from, OK_REPLY, owed.prefix);
      return;
    }
    owed.stepSent = this.now();
    if (owed.bySource) this.settle(this.bySource(owed));
  }

  private bySource(owed: Owed): string {
    return t('automation.remotes.partyStepBySource', { from: owed.from, quest: owed.quest });
  }

  private ask(owed: Owed, sent: (at: number) => void): ReturnType<CommandQueue['offer']> {
    return this.queue.offer({
      command: abilityAsk(owed.quest),
      priority: 'movement',
      reason: t('automation.remotes.reasonPartyStep', { from: owed.from }),
      decision: PARTY_CMD,
      onSent: () => {
        if (this.owed === owed) sent(this.now());
      }
    });
  }

  /**
   * Stops reading the counter, said with `why`. `{ok}` goes now where the
   * line has gone, else from its own `onSent` (`stepWent`), as an `@party`
   * with no step is answered.
   */
  private settle(why: string): void {
    const owed = this.owed;
    if (owed === null) return;
    this.owed = null;
    this.events.notice?.(why, PARTY_CMD);
    if (owed.stepSent !== null) this.events.reply(owed.from, OK_REPLY, owed.prefix);
  }
}
