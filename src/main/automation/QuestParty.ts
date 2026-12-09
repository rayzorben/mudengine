/**
 * The party members a leader takes along on a quest run (Ray, 2026-12-09).
 * Before a step's ask or phrase, each member is asked whether they carry what
 * the step takes or checks (`PartyStoppers`: `@stoppers` to this client,
 * `@have` to anyone else). Once the leader's own line is sent, the same line
 * goes to the members who carry it: `.@party <line>` where they are the whole
 * party, `/<name> @do <line>` to each where they are some of it. A member who
 * lacks an item is named and left out of that step; one who did not answer is
 * told anyway, said so. The run reads only the leader's counter. See
 * `mudengine-automation` › `parts/errands.md`.
 */
import { t } from '../app/i18n';
import { partyMembers, type CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import { playerKey } from '../../shared/players';
import { partyLine } from '../../shared/remotes';
import type { CommandQueue } from './CommandQueue';
import type { CarryQuestion } from './PartyStoppers';
import type { Remotes } from './Remotes';

/** What the run needs of the remotes: the carry question and a member's `@do`. */
export type QuestPartyRemotes = Pick<Remotes, 'ask'> & {
  readonly stoppers: Pick<Remotes['stoppers'], 'settle' | 'drop'>;
};

/** The key every relayed line goes out under, so a run that stops can take them back. */
const RELAY_KEY = 'quests:party';

export class QuestParty {
  private members: string[] = [];
  /** The step whose items were last asked about, so each step asks afresh once. */
  private asked: number | null = null;
  /** What has been said this step, so a notice repeated per status line goes once. */
  private readonly told = new Set<string>();

  constructor(
    private readonly queue: CommandQueue,
    private readonly remotes: () => QuestPartyRemotes,
    private readonly notice?: NoticeSink
  ) {}

  /** The members chosen for this run, in the order the player listed them. */
  get along(): readonly string[] {
    return this.members;
  }

  start(members: readonly string[]): void {
    this.members = [...members];
    this.asked = null;
    this.told.clear();
  }

  /**
   * Who of the chosen members goes along on step `step` (the plan's index),
   * or null while a member is still being asked about an item. A member no
   * longer in the party is named and left out.
   */
  ready(
    step: number,
    takes: ReadonlyArray<{ id: number; name?: string }>,
    state: CharacterState
  ): string[] | null {
    if (this.members.length === 0) return [];
    // A member who left is out for the rest of the run, so the banner stops naming them.
    const joined = new Set(partyMembers(state).map(playerKey));
    const gone = this.members.filter((who) => !joined.has(playerKey(who)));
    if (gone.length > 0) {
      this.members = this.members.filter((who) => !gone.includes(who));
      this.notice?.(t('automation.quests.party.notInParty', { who: gone.join(', ') }), 'quest-run');
    }
    const present = this.members;
    const questions = takes.flatMap((item): CarryQuestion[] => {
      if (item.name !== undefined) {
        return [
          { key: `item:${item.id}`, name: item.name, items: [{ id: item.id, name: item.name }] }
        ];
      }
      // `@have` asks by name, and the realm gave this row none.
      this.say(`unnamed:${item.id}`, t('automation.quests.party.unnamed', { id: item.id }));
      return [];
    });
    const { stoppers } = this.remotes();
    if (this.asked !== step) {
      // The last step may have taken the item, so what a member said before is stale.
      for (const question of questions) for (const who of present) stoppers.drop(who, question.key);
      this.asked = step;
      this.told.clear();
    }
    let waiting = false;
    const lacking = new Set<string>();
    for (const question of questions) {
      const { asking, answers } = stoppers.settle(question, present);
      if (asking.length > 0) waiting = true;
      for (const [who, answer] of answers) {
        const words = { who, item: question.name };
        if (answer.kind === 'lacks') {
          lacking.add(who);
          this.say(`lacks:${who}:${question.key}`, t('automation.quests.party.lacks', words));
        } else if (answer.kind === 'silent') {
          this.say(`silent:${who}:${question.key}`, t('automation.quests.party.silent', words));
        }
      }
    }
    return waiting ? null : present.filter((who) => !lacking.has(who));
  }

  /** The leader's line, sent on to `along`: one `.@party` where they are the whole party, else an `@do` each. */
  relay(command: string, along: readonly string[], state: CharacterState): void {
    if (along.length === 0) return;
    const everyone = partyMembers(state).every((who) =>
      along.some((each) => playerKey(each) === playerKey(who))
    );
    if (everyone) {
      const taken = this.queue.enqueue({
        command: partyLine(command),
        priority: 'probe',
        coalesceKey: RELAY_KEY,
        reason: t('automation.quests.party.reasonRelay', { command }),
        decision: 'quest-run'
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

  /** A run that stops takes back the `.@party` line it had not sent yet. */
  takeBack(): void {
    this.queue.cancel((intent) => intent.coalesceKey === RELAY_KEY);
  }

  private say(key: string, message: string): void {
    if (this.told.has(key)) return;
    this.told.add(key);
    this.notice?.(message, 'quest-run');
  }
}
