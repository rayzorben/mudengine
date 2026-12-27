/**
 * Where each party member's counter for the quest being run stands, by their
 * own word (Ray, 2026-12-27): the answer to `@abil <id>`, or the
 * `{ok: abil 126 2 -> 3}` this client sends for a leader's `@party` line that
 * ran a quest step. Read only from the members a run follows, and only about
 * its quest, so nobody can volunteer one. Composed by `Remotes`, which hears
 * the replies; `QuestMemberCheck` asks. `mudengine-automation` ›
 * `parts/errands.md`.
 */
import { playerKey } from '../../shared/players';
import type { RemoteReply } from '../../shared/remotes';

export interface MemberCounter {
  /** Null where they do not allow the question, or the realm did not state the figure. */
  rank: number | null;
  /** They answered that `@abil` is not allowed. */
  refused: boolean;
  at: number;
}

export class MemberCounters {
  private following: { id: number; members: ReadonlySet<string> } | null = null;
  private readonly read = new Map<string, MemberCounter>();
  /** Members `@abil` is out to: a refusal from anyone else refuses something else. */
  private readonly asked = new Set<string>();

  constructor(
    private readonly otherClient: (who: string) => boolean,
    private readonly now: () => number = Date.now
  ) {}

  /** From here the counter `id` is read from these members, and nothing read before counts. */
  follow(id: number, members: readonly string[]): void {
    this.reset();
    this.following = { id, members: new Set(members.map(playerKey)) };
  }

  /** Whether `@abil` can be answered by `who`: not where `@version` named another client. */
  canAnswer(who: string): boolean {
    return !this.otherClient(who);
  }

  counterOf(who: string): MemberCounter | undefined {
    return this.read.get(playerKey(who));
  }

  noteAsked(who: string): void {
    this.asked.add(playerKey(who));
  }

  /** A reply from `from`, read as their counter. Whether it was one. */
  heard(from: string, reply: RemoteReply): boolean {
    const key = playerKey(from);
    const following = this.following;
    if (following === null || !following.members.has(key)) return false;
    if (reply.kind === 'refused') {
      if (!this.asked.delete(key)) return false;
      this.read.set(key, { rank: null, refused: true, at: this.now() });
      return true;
    }
    if (reply.kind !== 'counter' || reply.id !== following.id) return false;
    this.asked.delete(key);
    this.read.set(key, { rank: reply.value, refused: false, at: this.now() });
    return true;
  }

  reset(): void {
    this.following = null;
    this.read.clear();
    this.asked.clear();
  }
}
