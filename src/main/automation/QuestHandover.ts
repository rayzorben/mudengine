/**
 * A quest item the leader has spare, given to a party member who lacks one
 * (Ray, 2026-12-27: the saracen head was got for the leader alone). One give
 * at a time, `give <item> to <who>`, confirmed by the copy leaving the pack.
 * A follower can come in after the leader's room has printed, so a give the
 * pack does not answer is sent again before it is given up, said. See
 * `mudengine-automation` › `parts/errands.md`.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import { playerKey } from '../../shared/players';
import { carriedCount } from '../../shared/supplies';
import type { CommandQueue } from './CommandQueue';
import { Retries } from './Retries';

/** The key a give goes out under, so a run that stops can take it back. */
const GIVE_KEY = 'quests:give';

/** A member who said they carry none of `item`. */
export interface Lacking {
  who: string;
  item: { id: number; name: string };
}

interface Giving extends Lacking {
  /** Copies in the pack before the give: one fewer, and it was taken. */
  before: number;
  /** When it was last sent, or proposed while the queue still holds it. */
  at: number;
  tries: Retries;
}

const sameGive = (a: Lacking, b: Lacking): boolean =>
  a.item.id === b.item.id && playerKey(a.who) === playerKey(b.who);

export class QuestHandover {
  private giving: Giving | null = null;
  /** The gives given up on this step, so nobody is handed the same thing for ever. */
  private missed: Lacking[] = [];

  constructor(
    private readonly queue: Pick<CommandQueue, 'enqueue' | 'cancel'>,
    private readonly gave: (who: string, item: number) => void,
    private readonly notice: NoticeSink | undefined,
    private readonly now: () => number
  ) {}

  /** A new step: whoever was not handed one before may be handed one now. */
  start(): void {
    this.takeBack();
    this.missed = [];
  }

  /**
   * Hands one of `lacking` a copy past the leader's own. Whether one is still
   * being handed over, or was just taken, so the members' answers are read
   * again before anyone acts.
   */
  handing(lacking: readonly Lacking[], state: CharacterState): boolean {
    const out = this.giving;
    if (out !== null) {
      const words = { who: out.who, item: out.item.name };
      if (carriedCount(state, out.item.name) < out.before) {
        this.giving = null;
        this.gave(out.who, out.item.id);
        this.notice?.(t('automation.quests.party.handed', words), 'quest-run');
        return true;
      }
      if (lacking.some((each) => sameGive(each, out))) {
        if (this.now() - out.at < tuning().quests.replyMs) return true;
        if (out.tries.fail() === 'again') {
          this.send(out);
          return true;
        }
        this.missed.push(out);
        this.notice?.(t('automation.quests.party.notTaken', words), 'quest-run');
      }
      this.takeBack();
    }
    const next = lacking.find(
      (each) =>
        carriedCount(state, each.item.name) > 1 &&
        !this.missed.some((given) => sameGive(given, each))
    );
    if (next === undefined) return false;
    this.giving = {
      ...next,
      before: carriedCount(state, next.item.name),
      at: this.now(),
      tries: new Retries(tuning().quests.listingAsks - 1)
    };
    this.send(this.giving);
    return true;
  }

  /** The give under way let go of, and taken back where it had not been sent. */
  takeBack(): void {
    this.giving = null;
    this.queue.cancel((intent) => intent.coalesceKey === GIVE_KEY);
  }

  private send(giving: Giving): void {
    const { who, item } = giving;
    giving.at = this.now();
    // A refused enqueue is asked again with the next try.
    this.queue.enqueue({
      command: `give ${item.name} to ${who}`,
      priority: 'probe',
      coalesceKey: GIVE_KEY,
      expiresAt: this.now() + tuning().quests.expiresMs,
      stillWanted: () => this.giving === giving,
      onSent: () => void (giving.at = this.now()),
      reason: t('automation.quests.party.reasonGive', { who, item: item.name }),
      decision: 'quest-run'
    });
  }
}
