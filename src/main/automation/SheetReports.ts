/**
 * The `@stats` answer sent once the stat sheet is read, when it was asked for
 * before that, and again when it changes (todo 86): a level, a training or a
 * stat that moved changes who the leader should send at a trap or a door. Only
 * to a party member who asked before, so only a mudengine client that reads
 * it; dropped when they leave the party. Run only while automation and remote
 * control are on, the gate the first answer passed (`Remotes.onCharacter`,
 * todo 118).
 * `mudengine-automation` › parts/remotes.md.
 */
import { t } from '../app/i18n';
import { partyMembers, type CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import { playerKey } from '../../shared/players';
import { formatStats } from '../../shared/remotes';
import type { CommandQueue } from './CommandQueue';

export class SheetReports {
  /** Who asked, by key, with what they were last told: null while the sheet is owed. */
  private readonly told = new Map<string, { who: string; body: string | null }>();

  constructor(
    private readonly queue: Pick<CommandQueue, 'enqueue'>,
    private readonly notice: NoticeSink
  ) {}

  /** `who` sent `@stats` and was answered with `body`, or with nothing: no stat sheet read yet. */
  asked(who: string, body: string | null): void {
    this.told.set(playerKey(who), { who, body });
  }

  onCharacter(state: CharacterState): void {
    if (this.told.size === 0) return;
    const party = new Set(
      [...partyMembers(state), state.party.following ?? ''].map((name) => playerKey(name))
    );
    for (const [key, { who, body }] of [...this.told]) {
      // Following alone is enough: a follower's member list is empty until `par` is read.
      if (!party.has(key)) {
        this.told.delete(key);
        if (body === null)
          this.notice(t('automation.remotes.statsOwedDropped', { who }), 'sheet-report');
        continue;
      }
      const now = formatStats(state.progress);
      if (now === null || now === body) continue;
      this.told.set(key, { who, body: now });
      this.queue.enqueue({
        command: `/${who} ${now}`,
        priority: 'user',
        coalesceKey: `remote:sheet:${key}`,
        reason:
          body === null
            ? t('automation.remotes.reasonSheetOwed', { who })
            : t('automation.remotes.reasonSheetChanged', { who }),
        decision: 'sheet-report'
      });
    }
  }

  reset(): void {
    this.told.clear();
  }
}
