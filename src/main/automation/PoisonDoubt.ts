/**
 * Whether a stated poison is still on the character. The flag is cleared by
 * the poison's wear-off line alone, and one missed line would stop every
 * `rest` until a reconnect on a realm that refuses a poisoned rest. While the
 * poison is stated and health has not fallen for `tuning.rest.poisonQuietMs`,
 * `Recovery` sends one `rest`: the game answers with `You are now resting.`
 * or its refusal, and the wait starts again. See `mudengine-automation` ›
 * `parts/recovery.md`.
 */
import { tuning } from '../app/tuning';
import type { CharacterState } from '../../shared/character';

export class PoisonDoubt {
  /** When the poison was stated, last took health or was last asked about; null while none is stated. */
  private seenAt: number | null = null;
  /** Health as last read while poisoned. */
  private hp: number | null = null;

  reset(): void {
    this.seenAt = null;
    this.hp = null;
  }

  /** Each state: a fall in health while poisoned is the poison at work, whatever else took it. */
  note(state: CharacterState, now: number): void {
    if (state.afflictions.poisoned !== 'yes') {
      this.reset();
      return;
    }
    const { hp } = state.vitals;
    const fell = hp !== null && this.hp !== null && hp < this.hp;
    if (this.seenAt === null || fell) this.seenAt = now;
    if (hp !== null) this.hp = hp;
  }

  /** Whether the poison has been quiet long enough that one `rest` asks the game. */
  quiet(now: number): boolean {
    return this.seenAt !== null && now - this.seenAt >= tuning().rest.poisonQuietMs;
  }

  /** The `rest` that asks was taken by the queue: the next waits the whole time again. */
  asked(now: number): void {
    this.seenAt = now;
  }
}
