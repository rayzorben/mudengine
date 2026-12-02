/**
 * The `@where` questions this character has out, by player, so an answer is
 * read only from somebody who was asked: a `@where` answer is a braced phrase
 * like any other, and anybody can say one. A question is waited on for
 * `tuning.remotes.replyMs`; an answer after that is still read.
 * `mudengine-automation` › parts/remotes.md.
 */
import { tuning } from '../app/tuning';
import { playerKey } from '../../shared/players';

export class WhereAsks {
  /** When each player, by key, was last asked and has not answered. */
  private readonly open = new Map<string, number>();

  asked(who: string, now: number): void {
    this.open.set(playerKey(who), now);
  }

  /** `from` answered: whether there was a question to them. */
  heard(from: string): boolean {
    return this.open.delete(playerKey(from));
  }

  /** Whether `who` was asked within `replyMs` and has not answered. */
  outstanding(who: string, now: number): boolean {
    const at = this.open.get(playerKey(who));
    return at !== undefined && now - at < tuning().remotes.replyMs;
  }

  reset(): void {
    this.open.clear();
  }
}
