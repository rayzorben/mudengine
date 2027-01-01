/**
 * `look <player>` at whoever stands in the room, to learn what they wear.
 *
 * Once per player per `tuning.queue.lookAgainMs`, counted from the last look
 * the game answered (`PlayerFacts.lookedAt`, the realm's, so a reconnect or
 * another character does not look again). A look that was dropped from the
 * queue costs nothing, and one the game never answered is sent again after
 * `unreadRetryMs`, `unreadRetries` times while the player stays. Marking the
 * player when the look was queued lost them for the session (OCI 2026-12). See
 * `mudengine-automation` › *Looking at somebody is offered by the room*.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { NoticeSink } from '../../shared/decisionSettings';
import { playerKey, recordOf, type PlayerRegistry } from '../../shared/players';
import type { CommandQueue } from './CommandQueue';

/** Looks sent at one player that the registry has no answer for yet. */
interface Unanswered {
  sent: number;
  at: number;
  /** When the room last stopped listing them, or null while it does. */
  goneAt: number | null;
  /** Whether giving up on them has been said. */
  said: boolean;
}

export class PlayerLooks {
  /** The players the room last listed: a queued look asks it again at the send. */
  private here: ReadonlySet<string> = new Set();
  private readonly unanswered = new Map<string, Unanswered>();

  constructor(
    private readonly queue: Pick<CommandQueue, 'offer'>,
    /** What the realm knows of its players, read at use. */
    private readonly players: () => PlayerRegistry,
    /** Whether looks may go out: the switches are on and the character is up. */
    private readonly mayLook: () => boolean,
    private readonly notice: NoticeSink,
    private readonly now: () => number = Date.now
  ) {}

  /**
   * The room's whole list of players, which is the authority on who is here:
   * a name no longer in it is owed nothing. Somebody gone for
   * `unreadRetryMs` has all their tries again; a party member who walks along
   * is out of the list for a moment at each step, and keeps their count.
   */
  onPlayersHere(names: readonly string[]): void {
    this.here = new Set(names.map(playerKey).filter((key) => key.length > 0));
    const now = this.now();
    for (const [key, looks] of this.unanswered) {
      if (!this.here.has(key)) looks.goneAt ??= now;
      else if (looks.goneAt !== null) {
        if (now - looks.goneAt >= tuning().queue.unreadRetryMs) this.unanswered.delete(key);
        else looks.goneAt = null;
      }
    }
    this.ask();
  }

  /** Offers a look at everybody here who is due one. */
  ask(): void {
    if (!this.mayLook()) return;
    for (const key of this.here) if (this.due(key)) this.look(key);
  }

  reset(): void {
    this.here = new Set();
    this.unanswered.clear();
  }

  private due(key: string): boolean {
    const now = this.now();
    const { lookAgainMs, unreadRetryMs, unreadRetries } = tuning().queue;
    const lookedAt = recordOf(this.players(), key)?.lookedAt ?? null;
    if (lookedAt !== null && now - lookedAt < lookAgainMs) {
      this.unanswered.delete(key);
      return false;
    }
    const looks = this.unanswered.get(key);
    if (looks === undefined) return true;
    if (now - looks.at < unreadRetryMs) return false;
    if (looks.sent <= unreadRetries) return true;
    if (!looks.said) {
      looks.said = true;
      this.notice(
        t('automation.routines.playerLookGaveUp', { command: `look ${key}`, count: looks.sent }),
        'look-at-player'
      );
    }
    return false;
  }

  /**
   * Offered again on each line while the player is here, which the queue folds
   * into the look already waiting and keeps from expiring.
   */
  private look(key: string): void {
    const again = (this.unanswered.get(key)?.sent ?? 0) > 0;
    this.queue.offer({
      command: `look ${key}`,
      priority: 'look',
      coalesceKey: `look:${key}`,
      stillWanted: () => this.mayLook() && this.here.has(key),
      expiresAt: this.now() + tuning().queue.lookExpiresMs,
      reason: again
        ? t('automation.routines.reasonLookAtPlayerAgain')
        : t('automation.routines.reasonLookAtPlayer'),
      decision: 'look-at-player',
      onSent: () => this.sent(key),
      // The queue sends a fumbled line again itself, which counts it then.
      onFumbled: () => {
        const looks = this.unanswered.get(key);
        if (looks !== undefined) looks.sent -= 1;
      }
    });
  }

  private sent(key: string): void {
    const sent = (this.unanswered.get(key)?.sent ?? 0) + 1;
    this.unanswered.set(key, { sent, at: this.now(), goneAt: null, said: false });
  }
}
