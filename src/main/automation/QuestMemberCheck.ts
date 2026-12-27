/**
 * Whether the party members on a quest run have done each step (Ray,
 * 2026-12-27: Soul's GoodQuest stayed at 3 and Brakkle's DaoLordQuest at 1
 * while their leaders went on). Their counters are read before a step, so one
 * already past it is left be and one too far back stops the run, and after it,
 * so the run goes on only once everyone has it. `MemberCounters` hears the
 * answers; `QuestParty` sends the questions. A member on another client is not
 * checked, nor is anyone on a realm that prints no counter, said.
 * `mudengine-automation` › `parts/errands.md`.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { CharacterState } from '../../shared/character';
import { stepFromRanks, type Quest, type QuestStep } from '../../shared/quests';
import type { MemberCounters } from './MemberCounters';

/** The step a member's counter is read against. `nth` is its place in the plan, from 1. */
export interface CheckedStep {
  nth: number;
  quest: Quest;
  step: QuestStep;
}

/** Why the run cannot go on with these members. */
export interface MemberStop {
  stop: string;
}

export interface MemberCheckParts {
  counters(): Pick<MemberCounters, 'follow' | 'canAnswer' | 'counterOf' | 'noteAsked'>;
  /** Whether this realm prints its quest counters. */
  printsCounters(): boolean;
  /** `@abil <id>` to these members, aloud where it can be and then by telepath: who it was taken for. */
  ask(id: number, who: readonly string[], again: boolean, state: CharacterState): readonly string[];
  say(message: string): void;
  now(): number;
}

type Ranks = ReadonlyMap<string, number>;

/** Each member and their rank, as a stop names them. */
export function memberRanks(ranks: Iterable<readonly [string, number]>): string {
  return [...ranks]
    .map(([who, rank]) => t('automation.quests.party.memberAt', { who, rank }))
    .join(', ');
}

/** Whether the members' answers stop the run. */
export function stops(answer: unknown): answer is MemberStop {
  return typeof answer === 'object' && answer !== null && 'stop' in answer;
}

export class QuestMemberCheck {
  private asks = 0;
  /** When the members were last asked, or when the wait for an unasked answer began. */
  private waitingFrom: number | null = null;

  constructor(private readonly parts: MemberCheckParts) {}

  start(quest: Quest, members: readonly string[]): void {
    this.fresh();
    if (members.length === 0) return;
    this.parts.counters().follow(quest.id, members);
    if (!this.parts.printsCounters()) {
      this.parts.say(t('automation.quests.party.noCounters'));
      return;
    }
    const others = members.filter((who) => !this.checks(who));
    if (others.length > 0) {
      this.parts.say(t('automation.quests.party.otherClient', { who: others.join(', ') }));
    }
  }

  /** Whether `who`'s counter can be read at all. */
  checks(who: string): boolean {
    return this.parts.printsCounters() && this.parts.counters().canAnswer(who);
  }

  /** What was asked before no longer counts: a new step, or the members told again. */
  fresh(): void {
    this.asks = 0;
    this.waitingFrom = null;
  }

  /** A question that waited in the queue has gone: its answer is waited for from here. */
  wentOut(): void {
    this.waitingFrom = this.parts.now();
  }

  /**
   * Before the step: the members it is still to be done for, null while one is
   * being asked, or why it cannot be done for all of them.
   */
  before(
    { nth, quest, step }: CheckedStep,
    members: readonly string[],
    state: CharacterState
  ): readonly string[] | MemberStop | null {
    const { to } = step;
    if (to === undefined) return members;
    const ranks = this.read(quest, members, null, state);
    if (ranks === null || stops(ranks)) return ranks;
    const low = stepFromRanks(step, quest.id)?.low;
    const behind = [...ranks].filter(([, rank]) => rank < to && rank < (low ?? -Infinity));
    if (low !== undefined && behind.length > 0) {
      const who = memberRanks(behind);
      return { stop: t('automation.quests.party.behind', { who, quest: quest.name, nth, low }) };
    }
    return members.filter((who) => (ranks.get(who) ?? -Infinity) < to);
  }

  /**
   * After it, answers read since `since`: the members whose counter is short of
   * the step, null while one is still to be read, or why one cannot be.
   */
  after(
    { quest, step }: CheckedStep,
    members: readonly string[],
    since: number,
    state: CharacterState
  ): Ranks | MemberStop | null {
    const { to } = step;
    if (to === undefined) return new Map();
    const ranks = this.read(quest, members, { to, since }, state);
    if (ranks === null || stops(ranks)) return ranks;
    return new Map([...ranks].filter(([, rank]) => rank < to));
  }

  /**
   * Each checked member's rank, asking for the ones not known. After a step,
   * one short of it counts only as read since; the counter never goes back, so
   * one that has it counts whenever it was read.
   */
  private read(
    quest: Quest,
    members: readonly string[],
    after: { to: number; since: number } | null,
    state: CharacterState
  ): Ranks | MemberStop | null {
    const counters = this.parts.counters();
    const ranks = new Map<string, number>();
    const missing: string[] = [];
    /** The missing whose answer came, without a figure. */
    const unstated: string[] = [];
    for (const who of members.filter((each) => this.checks(each))) {
      const known = counters.counterOf(who);
      const read = known === undefined || after === null || known.at > after.since;
      if (read && known?.refused === true) {
        return { stop: t('automation.quests.party.abilRefused', { who, id: quest.id }) };
      }
      const rank = known?.rank ?? null;
      if (rank !== null && (read || rank >= after!.to)) ranks.set(who, rank);
      else {
        missing.push(who);
        if (read && known !== undefined) unstated.push(who);
      }
    }
    if (missing.length === 0) {
      this.fresh();
      return ranks;
    }
    const now = this.parts.now();
    // A member's client answers the step's own line with the counter, so that is waited for first.
    this.waitingFrom ??= after === null ? -Infinity : after.since;
    const { replyMs, listingAsks } = tuning().quests;
    const waits = this.asks === 0 ? tuning().remotes.stopperReplyMs : replyMs;
    if (now - this.waitingFrom < waits) return null;
    if (this.asks >= listingAsks) {
      const silent = missing.filter((who) => !unstated.includes(who));
      const { id } = quest;
      return {
        stop:
          silent.length > 0
            ? t('automation.quests.party.abilSilent', { who: silent.join(', '), id })
            : t('automation.quests.party.abilUnstated', { who: unstated.join(', '), id })
      };
    }
    // One the queue refused is asked on a later pass, and is no silence (todo 113).
    const asked = this.parts.ask(quest.id, missing, this.asks > 0, state);
    if (asked.length === 0) return null;
    for (const who of asked) counters.noteAsked(who);
    this.asks += 1;
    this.waitingFrom = now;
    return null;
  }
}
