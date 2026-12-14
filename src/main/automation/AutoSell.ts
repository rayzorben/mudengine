/**
 * Selling listed items unasked, MegaMUD's Auto-Sell on an item: in a room
 * whose shop buys something on `automation.sell.items` (`SellCounterHere`),
 * every unworn copy over the row's `keep` is sold, one `sell <name>` a copy
 * (`sellPicks`). It never walks to a shop; a walk passing one stands still
 * while a sale is queued or unanswered (`selling`). Never a worn copy, a
 * quest's item (`QuestKeep`, said once), in a fight or a rest, or under a
 * host trip (`busy`). Asked once per unworn count and room: the pack's count
 * changing lets the next copy go, and a refused `sell` waits for the count or
 * the room to move. See `mudengine-automation` › `parts/gear.md`.
 */
import type { CommandQueue } from './CommandQueue';
import type { SessionModule } from './Module';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { SafetyDecision } from '../../shared/automation';
import type { CarriedItem, CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import { bareName } from '../../shared/items';
import type { AutomationConfig } from '../../shared/config';
import type { QuestKeep } from '../../shared/questKeep';
import { sellPicks } from '../../shared/sellList';
import { roomAddress, type RoomId } from '../../shared/world';

export interface AutoSellEvents {
  notice?: NoticeSink;
  /** The trace: an item kept for a quest is a sale refused, and why. */
  decided?(decision: SafetyDecision): void;
  /** A trip is carrying items or selling its own (`HouseSort`, a sell run): nothing is sold under it. */
  busy?(): boolean;
}

/** The settings selling reads. */
export type SellBlocks = Pick<AutomationConfig, 'sell' | 'supplies' | 'enabled'>;

/** The shop where the character stands, as far as selling asks about it. */
export interface SellCounterHere {
  /** The shop in this room that buys this item, by name; null where none does. */
  buying(room: RoomId, item: CarriedItem): string | null;
}

export class AutoSell implements SessionModule {
  /** Names asked to sell in `room`, with the unworn count asked at and when the `sell` went. */
  private asked = new Map<string, { count: number; sentAt: number | null }>();
  /** The room the asks were made in; a new room frees them. */
  private room: RoomId | null = null;
  /** Names kept for a quest and said so, freed when the pack no longer holds them. */
  private kept = new Set<string>();

  constructor(
    /** The sell list, the supplies list for the maximum each buying row keeps (`sellPicks`), the master switch. */
    private automation: SellBlocks,
    private readonly queue: CommandQueue,
    private readonly counter: SellCounterHere,
    private readonly quests: QuestKeep,
    private readonly events: AutoSellEvents = {},
    private readonly now: () => number = () => Date.now()
  ) {}

  configure(automation: SellBlocks): void {
    this.automation = automation;
  }

  reset(): void {
    this.asked.clear();
    this.kept.clear();
    this.room = null;
  }

  /**
   * Whether a `sell` is queued, or went within `tuning.sell.answerMs` and the
   * pack has not answered it: a walk out stands still for either, or the step
   * overtakes the sale and the next room hears it.
   */
  selling(): boolean {
    if (this.queue.queued((intent) => intent.coalesceKey?.startsWith(SELL_KEY) === true)) {
      return true;
    }
    const since = this.now() - tuning().sell.answerMs;
    return [...this.asked.values()].some((ask) => ask.sentAt !== null && ask.sentAt > since);
  }

  onCharacter(state: CharacterState): void {
    // The pack and the room release before any gate, as `AutoDrop`'s pack does.
    const here = roomAddress(state.room);
    if (here !== this.room) {
      this.room = here;
      this.forgetAsks();
    }
    const { sell, supplies, enabled } = this.automation;
    const picks = sellPicks(state, sell.items, supplies.items);
    const counts = new Map(picks.map((pick) => [bareName(pick.item.name), pick.count]));
    for (const [key, ask] of this.asked) {
      if (counts.get(key) === ask.count) {
        // Expired or dropped at the send without going: asked again.
        const queued = this.queue.queued((intent) => intent.coalesceKey === sellKey(key));
        if (ask.sentAt === null && !queued) this.asked.delete(key);
        continue;
      }
      this.asked.delete(key);
      this.queue.cancel((intent) => intent.coalesceKey === sellKey(key));
    }
    for (const key of this.kept) if (!counts.has(key)) this.kept.delete(key);

    if (!enabled || state.phase !== 'in-game') return;
    if (here === null || picks.length === 0) return;
    if (state.inCombat || state.vitals.resting || state.vitals.meditating) return;
    if (this.events.busy?.() === true) return;

    for (const { item, count } of picks) {
      const key = bareName(item.name);
      if (this.asked.has(key)) continue;
      const shop = this.counter.buying(here, item);
      if (shop === null) continue;
      const reason = t('automation.sell.reason', { item: item.name, shop });
      // Asked on every listing, so a quest finished while it is carried lets it go.
      const quest = this.quests.wantedBy(item);
      if (quest !== null) {
        this.keep(key, reason, t('automation.quests.stillNeeds', { quest, item: item.name }));
        continue;
      }
      const ask: { count: number; sentAt: number | null } = { count, sentAt: null };
      this.asked.set(key, ask);
      this.queue.enqueue({
        command: `sell ${item.name}`,
        priority: 'probe',
        coalesceKey: sellKey(key),
        expiresAt: this.now() + tuning().sell.expiresMs,
        // Sold where it was asked, never in the room a step took it to.
        stillWanted: () => this.room === here && !this.events.busy?.(),
        onSent: () => {
          ask.sentAt = this.now();
        },
        reason,
        decision: 'sell-listed'
      });
    }
  }

  private forgetAsks(): void {
    this.asked.clear();
    this.queue.cancel((intent) => intent.coalesceKey?.startsWith(SELL_KEY) === true);
  }

  /** Said and traced once while the pack holds it. */
  private keep(key: string, because: string, why: string): void {
    if (this.kept.has(key)) return;
    this.kept.add(key);
    const sentence = t('automation.sell.kept', { why });
    this.events.notice?.(sentence, 'sell-listed');
    this.events.decided?.({
      at: this.now(),
      action: 'sell',
      because,
      acted: false,
      refused: sentence
    });
  }
}

const SELL_KEY = 'auto-sell:';

/** One key per item name: a listing repeating is one decision, not two. */
function sellKey(name: string): string {
  return `${SELL_KEY}${name}`;
}
