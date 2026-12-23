import { describe, expect, it } from 'vitest';

import { PartyStepAnswer } from '../PartyStepAnswer';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import type { Block } from '../../../shared/blocks';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import type { Quest, QuestStep } from '../../../shared/quests';
import type { Intent, Offered } from '../CommandQueue';

const tick = (at: number): Block =>
  ({
    type: 'status-line',
    domain: 'session',
    groups: {},
    text: '',
    at,
    seq: 1,
    terminator: 'flush',
    confidence: 1
  }) as Block;

const counted = (rank: number): CharacterState => ({
  ...EMPTY_CHARACTER,
  abilities: { sums: { 126: rank }, complete: false, at: 0 }
});

const step = (block: number, to: number, delaySeconds?: number): QuestStep => ({
  block,
  who: 'gnome enchantress',
  say: ['enchant'],
  to,
  needs: [],
  takes: [],
  gives: [],
  ...(delaySeconds === undefined ? {} : { delaySeconds })
});

const GOOD: Quest = { id: 126, name: 'GoodQuest', steps: [step(1, 13)] };

/** `idle` sends each offer at once, inside `offer`, as an idle `CommandQueue` does. */
function harness(
  answer: Offered = 'queued',
  quests: readonly Quest[] | null = [GOOD],
  idle = false
) {
  const offered: Intent[] = [];
  const replies: string[] = [];
  const notices: string[] = [];
  let clock = 1000;
  const steps = new PartyStepAnswer(
    {
      offer: (intent) => {
        offered.push(intent);
        if (idle) intent.onSent?.();
        return answer;
      }
    },
    {
      notice: (message) => notices.push(message),
      reply: (to, body, prefix) => replies.push(`${prefix}${to} ${body}`),
      quests: () => quests
    },
    () => clock
  );
  const at = (ms: number): void => {
    clock = ms;
  };
  return { steps, offered, replies, notices, at };
}

describe('@party that runs a quest step', () => {
  it('asks abil <id> before and after the step, and answers with both figures', () => {
    const { steps, offered, replies, at } = harness();
    const sent = steps.begin('Rayzor', '>', ['ask gnome enchant'], counted(12));
    expect(sent).not.toBeNull();
    expect(offered.map((intent) => intent.command)).toEqual(['abil 126']);
    offered[0]!.onSent?.();
    steps.onTotal(counted(12), 126, 1100);
    at(1200);
    sent!();
    steps.onBlock(tick(1250));
    expect(offered.map((intent) => intent.command)).toEqual(['abil 126', 'abil 126']);
    at(1300);
    offered[1]!.onSent?.();
    steps.onTotal(counted(13), 126, 1400);
    expect(replies).toEqual(['>Rayzor {ok: abil 126 12 -> 13}']);
  });

  it("waits out the step's adddelay before asking again", () => {
    const { steps, offered, at } = harness('queued', [{ ...GOOD, steps: [step(1, 13, 5)] }]);
    const sent = steps.begin('Rayzor', '>', ['ask gnome enchant'], counted(12));
    at(1200);
    sent!();
    steps.onBlock(tick(5000));
    expect(offered).toHaveLength(1);
    steps.onBlock(tick(6200));
    expect(offered).toHaveLength(2);
  });

  it('takes nothing over for a line that reaches no step, or with no world loaded', () => {
    expect(harness().steps.begin('Rayzor', '>', ['go rift'], counted(12))).toBeNull();
    const none = harness('queued', null);
    expect(none.steps.begin('Rayzor', '>', ['ask gnome enchant'], counted(12))).toBeNull();
    expect(none.offered).toEqual([]);
  });

  it('leaves the answer to {ok} where the realm has no abil', () => {
    const { steps, replies } = harness('unavailable');
    expect(steps.begin('Rayzor', '>', ['ask gnome enchant'], counted(12))).toBeNull();
    expect(replies).toEqual([]);
  });

  it('answers {ok} at the deadline when the counter never came, and says so', () => {
    const { steps, offered, replies, notices, at } = harness();
    const sent = steps.begin('Rayzor', '>', ['ask gnome enchant'], counted(12));
    offered[0]!.onSent?.();
    at(1200);
    sent!();
    steps.onBlock(tick(1250));
    steps.onBlock(tick(1200 + tuning().remotes.replyMs - 1));
    expect(replies).toEqual([]);
    steps.onBlock(tick(1200 + tuning().remotes.replyMs));
    expect(replies).toEqual(['>Rayzor {ok}']);
    expect(notices).toEqual([
      t('automation.remotes.partyStepUnread', { from: 'Rayzor', quest: 126 })
    ]);
  });

  it('keeps the ask when an idle queue sends it inside the offer', () => {
    const { steps, offered, replies, at } = harness('queued', [GOOD], true);
    const sent = steps.begin('Rayzor', '>', ['ask gnome enchant'], counted(12));
    expect(sent).not.toBeNull();
    steps.onTotal(counted(12), 126, 1000);
    at(1200);
    sent!();
    steps.onBlock(tick(1250));
    expect(offered).toHaveLength(2);
    steps.onTotal(counted(13), 126, 1200);
    expect(replies).toEqual(['>Rayzor {ok: abil 126 12 -> 13}']);
  });

  it('waits on a step held behind a fight with no deadline until it goes', () => {
    const { steps, offered, replies, at } = harness();
    const sent = steps.begin('Rayzor', '>', ['ask gnome enchant'], counted(12));
    offered[0]!.onSent?.();
    steps.onBlock(tick(1000 + 10 * tuning().remotes.replyMs));
    expect(replies).toEqual([]);
    at(1000 + 10 * tuning().remotes.replyMs);
    sent!();
    steps.onBlock(tick(1000 + 10 * tuning().remotes.replyMs));
    expect(offered).toHaveLength(2);
  });

  it('owes nothing once the queue refused the line, and says so', () => {
    const { steps, replies, notices } = harness();
    steps.begin('Rayzor', '>', ['ask gnome enchant'], counted(12));
    steps.lineRefused();
    steps.begin('Soul', '/', ['ask gnome enchant'], counted(12));
    expect(notices).toEqual([
      t('automation.remotes.partyStepLineRefused', { from: 'Rayzor', quest: 126 })
    ]);
    expect(replies).toEqual([]);
  });

  it('answers a replaced step {ok} when its line goes, and says so', () => {
    const { steps, replies, notices } = harness();
    const first = steps.begin('Rayzor', '>', ['ask gnome enchant'], counted(12));
    steps.begin('Soul', '/', ['ask gnome enchant'], counted(12));
    expect(notices).toEqual([t('automation.remotes.partyStepReplaced', { from: 'Rayzor' })]);
    first!();
    expect(replies).toEqual(['>Rayzor {ok}']);
  });

  it('answers {ok} on a realm that answers abil <id> by source, and asks no more', () => {
    const { steps, offered, replies, notices, at } = harness();
    const sent = steps.begin('Rayzor', '>', ['ask gnome enchant'], counted(12));
    offered[0]!.onSent?.();
    steps.onBlock({ ...tick(1100), type: 'user-ability-row', groups: { id: '126' } });
    expect(replies).toEqual([]);
    at(1200);
    sent!();
    steps.onBlock(tick(1250));
    expect(offered).toHaveLength(1);
    expect(replies).toEqual(['>Rayzor {ok}']);
    expect(notices).toEqual([
      t('automation.remotes.partyStepBySource', { from: 'Rayzor', quest: 126 })
    ]);
  });
});
