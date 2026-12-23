/**
 * A leader's question to each party member about what they carry: what stops
 * a room's spell on the way (todo 20261021-1200-01), or what a quest step
 * takes (`QuestParty`): `@stoppers 690,691,1181,3609` to a member whose
 * `@version` named this client, answered `{yes: 690}` or `{no}`; `@have
 * <name>` per item, in the realm's order, to anyone else, stopping at the
 * first `{yes: 1}` (captured). An answer is kept until the member leaves the
 * party (`forget`), a `{no}` until the next walk (`askAgainWhoLacked`); a
 * copy handed over is carried and never asked about (`gave`), since MegaMUD
 * answers `@have` from its last `i`. Silence past
 * `tuning.remotes.stopperReplyMs` from the server's `Telepath Sent` is
 * `silent`, never carried or lacking. `@wealth` lapses at `remotes.replyMs`.
 * Composed by `Remotes`. `mudengine-automation` › `parts/remotes.md`.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { Block } from '../../shared/blocks';
import type { NoticeSink } from '../../shared/decisionSettings';
import { playerKey } from '../../shared/players';
import { formatStoppersAsked, type RemoteReply } from '../../shared/remotes';
import { ownStoppers, type WayStopper } from '../world/navigation/stoppers';

/** Whether a member carries one of `items`, its answer kept under `key`; `name` is what the notices call it. */
export interface CarryQuestion {
  key: string;
  name: string;
  items: ReadonlyArray<{ id: number; name: string }>;
  /**
   * The items whose use casts a ward against it (`WayStopper.ownItems`),
   * asked only of a member who runs this client, whose own `Wards` uses one
   * before the step in: the waterskin against the desert. Absent is none.
   */
  ownItems?: ReadonlyArray<{ id: number; name: string }>;
}

/** A way's spell as the question its stoppers answer. */
export function wayQuestion(stopper: WayStopper): CarryQuestion {
  const { ownItems } = stopper;
  return {
    key: `spell:${stopper.spell}`,
    name: stopper.name,
    items: stopper.items,
    ...(ownItems === undefined ? {} : { ownItems })
  };
}

/** What stops the question's spell for a member: the items, and the ward items where `wards`. */
function stoppingFor(question: CarryQuestion, wards: boolean): CarryQuestion['items'] {
  return wards ? ownStoppers(question) : question.items;
}

export type StopperAnswer =
  | { kind: 'has'; item: number }
  /**
   * `wards`: a ward item would stop it for them too, since they run this
   * client and its wards are used (`{no}`, not `{no wards}`).
   */
  | { kind: 'lacks'; wards: boolean }
  /** No answer in time, the word refused, or the queue would not ask: not carried, as far as anyone knows. */
  | { kind: 'silent' };

export interface PartyStopperEvents {
  /** `@stoppers`, `@have` or `@wealth` to `who`; whether the queue took it. */
  ask(who: string, name: 'stoppers' | 'have' | 'wealth', argument?: string): boolean;
  /** Whether `who` said with `@version` that they run this client. */
  runsThisClient(who: string): boolean;
  notice?: NoticeSink;
}

interface Pending {
  who: string;
  question: CarryQuestion;
  /** Which of the question's items a `@have` is out for. */
  index: number;
  viaHave: boolean;
  at: number;
  /** When `--- Telepath Sent to <who> ---` said it went; null while it may still be refused and resent. */
  deliveredAt: number | null;
}

export class PartyStoppers {
  /** Each member's answer per question, by `playerKey`. */
  private readonly answers = new Map<string, Map<string, StopperAnswer>>();
  /** The items each member was handed by this character, by `playerKey`. */
  private readonly handed = new Map<string, Set<number>>();
  private readonly pending = new Map<string, Pending>();
  /** `@wealth` out to a member, by key, since when. */
  private readonly wealthAsked = new Map<string, { who: string; at: number }>();
  /** A member's purse in copper, or null where they never answered. */
  private readonly purses = new Map<string, number | null>();

  constructor(
    private readonly events: PartyStopperEvents,
    private readonly now: () => number = Date.now
  ) {}

  /**
   * The members' answers to this question, asking each who has not answered
   * and is not being asked. `asking` is who the caller still waits for;
   * `unasked` the members on another client where only a ward item stops it,
   * since nothing tells that client to use one.
   */
  settle(
    question: CarryQuestion,
    members: readonly string[]
  ): { asking: string[]; answers: Map<string, StopperAnswer>; unasked: string[] } {
    const asking: string[] = [];
    const unasked: string[] = [];
    const answers = new Map<string, StopperAnswer>();
    for (const who of members) {
      const key = playerKey(who);
      const viaHave = !this.events.runsThisClient(who);
      const stopping = stoppingFor(question, !viaHave);
      if (stopping.length === 0) {
        unasked.push(who);
        continue;
      }
      const given = this.handed.get(key);
      const held = stopping.find((item) => given?.has(item.id) === true);
      if (held !== undefined) {
        answers.set(who, { kind: 'has', item: held.id });
        continue;
      }
      const known = this.answers.get(key)?.get(question.key);
      if (known !== undefined) {
        answers.set(who, known);
        continue;
      }
      if (this.pending.has(key)) {
        asking.push(who);
        continue;
      }
      if (this.send(who, question, 0, viaHave)) asking.push(who);
      else answers.set(who, this.record(who, question.key, { kind: 'silent' }));
    }
    return { asking, answers, unasked };
  }

  /** `@wealth` to a member, once per answer; whether it went or is out. */
  askWealth(who: string): boolean {
    const key = playerKey(who);
    if (this.wealthAsked.has(key)) return true;
    if (!this.events.ask(who, 'wealth')) return false;
    this.wealthAsked.set(key, { who, at: this.now() });
    return true;
  }

  /** A member's purse in copper; null where they never answered; undefined while unasked or out. */
  purseOf(who: string): number | null | undefined {
    return this.purses.get(playerKey(who));
  }

  /** Forgets what a member answered and was handed, so the next `settle` asks again: they left. */
  forget(who: string): void {
    const key = playerKey(who);
    this.answers.delete(key);
    this.handed.delete(key);
    this.pending.delete(key);
    this.wealthAsked.delete(key);
    this.purses.delete(key);
  }

  /** `You give <item> to <who>.`: the member carries it, whatever their own client last listed. */
  gave(who: string, item: number): void {
    const key = playerKey(who);
    const given = this.handed.get(key) ?? new Set<number>();
    given.add(item);
    this.handed.set(key, given);
  }

  /**
   * Forgets every `{no}` to a question, so the next `settle` asks those
   * members again unless they were handed one: at a new walk, since they may
   * have bought or picked one up since (issue 27, Drizzt and Cadderly).
   */
  askAgainWhoLacked(question: string): void {
    for (const known of this.answers.values()) {
      if (known.get(question)?.kind === 'lacks') known.delete(question);
    }
  }

  /** Forgets one answer and the hand-overs it names: a quest step may have taken the item. */
  used(who: string, question: CarryQuestion): void {
    this.answers.get(playerKey(who))?.delete(question.key);
    const given = this.handed.get(playerKey(who));
    for (const item of stoppingFor(question, true)) given?.delete(item.id);
  }

  /** A reply from `from`, read against the question out to them. Whether it was read. */
  heard(from: string, reply: RemoteReply): boolean {
    const key = playerKey(from);
    if (reply.kind === 'wealth') {
      if (!this.wealthAsked.has(key)) return false;
      this.wealthAsked.delete(key);
      this.purses.set(key, reply.copper);
      return true;
    }
    const out = this.pending.get(key);
    if (out === undefined) return false;
    const { question, index, viaHave } = out;
    switch (reply.kind) {
      case 'yes': {
        const item = viaHave ? question.items[index]?.id : reply.figure;
        const named =
          item !== undefined && stoppingFor(question, !viaHave).some((each) => each.id === item);
        this.record(from, question.key, named ? { kind: 'has', item } : { kind: 'silent' });
        return true;
      }
      case 'no':
        if (viaHave && index + 1 < question.items.length)
          this.send(from, question, index + 1, true);
        else this.record(from, question.key, { kind: 'lacks', wards: !viaHave });
        return true;
      case 'no-wards':
        this.record(from, question.key, { kind: 'lacks', wards: false });
        return true;
      case 'refused':
        this.record(from, question.key, { kind: 'silent' });
        return true;
      default:
        return false;
    }
  }

  /**
   * `--- Telepath Sent to <who> ---` for a question out: its answer is waited
   * for from here, so a refused telepath's resend (`TelepathResend`, two
   * seconds later) does not eat the member's time to answer.
   */
  onBlock(block: Block): void {
    const to = block.groups['player'];
    const body = block.groups['sent'];
    if (block.type !== 'conversation-telepath' || to === undefined || body === undefined) return;
    const key = playerKey(to);
    const out = this.pending.get(key);
    if (out === undefined || !body.startsWith(out.viaHave ? '@have' : '@stoppers')) return;
    this.pending.set(key, { ...out, deliveredAt: this.now() });
  }

  /**
   * A question is written off as silence, said, `remotes.stopperReplyMs` after
   * it went, or `replyMs` after it was asked where the server never said it
   * went; a purse `replyMs` after it was asked.
   */
  sweep(now: number): void {
    const { replyMs, stopperReplyMs } = tuning().remotes;
    for (const out of [...this.pending.values()]) {
      const lapses = out.deliveredAt === null ? out.at + replyMs : out.deliveredAt + stopperReplyMs;
      if (now < lapses) continue;
      this.events.notice?.(
        t('automation.stoppers.lapsed', { who: out.who, what: out.question.name }),
        'party-stoppers'
      );
      this.record(out.who, out.question.key, { kind: 'silent' });
    }
    for (const [key, out] of [...this.wealthAsked]) {
      if (out.at > now - replyMs) continue;
      this.wealthAsked.delete(key);
      this.purses.set(key, null);
    }
  }

  reset(): void {
    this.answers.clear();
    this.handed.clear();
    this.pending.clear();
    this.wealthAsked.clear();
    this.purses.clear();
  }

  private send(who: string, question: CarryQuestion, index: number, viaHave: boolean): boolean {
    const taken = viaHave
      ? this.events.ask(who, 'have', question.items[index]!.name)
      : this.events.ask(
          who,
          'stoppers',
          formatStoppersAsked({
            items: question.items.map((item) => item.id),
            wards: (question.ownItems ?? []).map((item) => item.id)
          })
        );
    if (taken) {
      const out = { who, question, index, viaHave, at: this.now(), deliveredAt: null };
      this.pending.set(playerKey(who), out);
    }
    return taken;
  }

  private record(who: string, question: string, answer: StopperAnswer): StopperAnswer {
    const key = playerKey(who);
    this.pending.delete(key);
    const known = this.answers.get(key) ?? new Map<string, StopperAnswer>();
    known.set(question, answer);
    this.answers.set(key, known);
    return answer;
  }
}
