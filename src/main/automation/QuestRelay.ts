/**
 * A quest run's line sent on to the party members it takes along: one
 * `.@party <line>` where they are the whole party, else a telepathed `@do
 * <line>` each. Both quest runs send through it (`QuestParty`, `WeeklyRunner`);
 * whether a member did it is theirs to read. `mudengine-automation` ›
 * `parts/errands.md`.
 */
import { t } from '../app/i18n';
import { partyMembers, type CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import { playerKey } from '../../shared/players';
import { partyLine } from '../../shared/remotes';
import type { CommandQueue } from './CommandQueue';
import type { Remotes } from './Remotes';

/** What every relayed line's key starts with, so a run that stops can take them back. */
export const RELAY_KEY = 'quests:party:';

export class QuestRelay {
  constructor(
    private readonly queue: CommandQueue,
    private readonly remotes: () => Pick<Remotes, 'ask'>,
    private readonly notice: NoticeSink | undefined
  ) {}

  /** The leader's line, sent on to `along`: one `.@party` where they are the whole party, else an `@do` each. */
  relay(
    command: string,
    along: readonly string[],
    state: CharacterState,
    onSent?: () => void
  ): void {
    if (along.length === 0) return;
    if (this.everyone(along, state)) {
      const taken = this.queue.enqueue({
        command: partyLine(command),
        priority: 'probe',
        // By the line, so an item's ask still queued is not lost to the step's own.
        coalesceKey: `${RELAY_KEY}${command}`,
        reason: t('automation.quests.party.reasonRelay', { command }),
        decision: 'quest-run',
        onSent
      });
      this.notice?.(
        taken
          ? t('automation.quests.party.relayedParty', { command, who: along.join(', ') })
          : t('automation.quests.party.relayRefused', { command, who: along.join(', ') }),
        'quest-run'
      );
      return;
    }
    const told = along.filter((who) => this.remotes().ask(who, 'do', state, command, 'quest-run'));
    const refused = along.filter((who) => !told.includes(who));
    if (told.length > 0) {
      this.notice?.(
        t('automation.quests.party.relayedDo', { command, who: told.join(', ') }),
        'quest-run'
      );
    }
    if (refused.length > 0) {
      this.notice?.(
        t('automation.quests.party.relayRefused', { command, who: refused.join(', ') }),
        'quest-run'
      );
    }
  }

  /** Whether `who` are the whole joined party, so one line said aloud reaches them all. */
  everyone(who: readonly string[], state: CharacterState): boolean {
    return partyMembers(state).every((member) =>
      who.some((each) => playerKey(each) === playerKey(member))
    );
  }

  /** Whether a line for the members is still in the queue: nobody can have answered it. */
  get relaying(): boolean {
    return this.queue.queued((intent) => intent.coalesceKey?.startsWith(RELAY_KEY) === true);
  }

  /** Takes back every line not sent yet. */
  takeBack(): void {
    this.queue.cancel((intent) => intent.coalesceKey?.startsWith(RELAY_KEY) === true);
  }
}
