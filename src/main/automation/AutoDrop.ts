/**
 * Dropping named junk, unasked — the other half of MegaMUD's drop list.
 *
 * `AutoLoot` picks up whatever the player named; nothing shed what they did
 * not want, so a lap through a lair filled the pack until the server graded
 * the load and the walker stalled under it. This is the module that sheds:
 * the pack listing is the maintained fact it reads, and `drop <name>` is the
 * whole of what it does.
 *
 * ## What it will not drop
 *
 * - **Anything a quest the character can still do needs** (todo 52,
 *   `QuestKeep`), named or not; said once, and traced as a refusal.
 * - **Anything the player did not name**, unless the realm itself prices it at
 *   zero and `worthless` is on. The `items` list is the authority on what is
 *   junk; the one exception is bounded to a column the realm *does* state, and to its explicit zero
 *   rather than its silence — a price nobody has stated is not a price of
 *   nothing, and dropping on absence would empty a kit into the road on the
 *   first derivative realm. Names are matched by the server's own rule for a
 *   typed name (`nameAnswersTo`), because the `drop` this proposes is read by
 *   that rule on the other end.
 * - **Anything the realm marks `Not Droppable`**, whatever the price says: the
 *   server would answer that one out loud in the room.
 * - **Anything equipped.** A worn helm that happens to answer to a junk name
 *   stays on the head, whatever the list says.
 * - **Coins.** They are not `CarriedItem`s, so they cannot match; stated here
 *   because it is a promise and not an accident of the shape. Shedding them is
 *   `AutoLoot`'s (`automation.loot.discardKinds`), where the list it is
 *   exclusive with lives and where the coin vocabulary already is.
 *
 * ## When it will not drop
 *
 * - **In combat.** A command spent mid-round is one the fight paid for.
 * - **While resting**, for `AutoLoot`'s reason: whether an inventory command
 *   breaks a rest is unmeasured, and refusing costs only a delay.
 * - **Under `whenEncumbered`, until the server itself says so.** The trigger
 *   is the listing's own grading word (`Encumbrance: 840/2400 - Medium
 *   [35%]`) being anything but `None` — never a percentage this client
 *   computed, because the thresholds behind the grades are unsampled and
 *   MegaMUD's "67% is Heavy" has never been seen on this wire. An unread
 *   grade drops nothing: unknown is not encumbered, and a drop is not a
 *   thing to do on a guess.
 *
 * **Every copy in one `drop`, asked once per count.** A pack holding two
 * gets `drop 2 <name>`, which the server takes from the unworn copies
 * (`You dropped 2 crimson scale gauntlets.`, festus, 2026-11-10). A `drop`
 * the server refused would otherwise be re-proposed on every listing, the
 * failure that forced `AutoLoot`'s once-per-room memory, so the ask is
 * remembered with the count it was made at and released when the pack's
 * count of that name changes. A `drop` still queued under the old count is
 * taken back then, since the queue keeps a waiting command's text.
 *
 * **Where the server reads no count, one bare `drop` at a time.** MajorMUD
 * answers `drop 3 orc-head` with `Syntax: DROP 3 {Currency}` (Soul on
 * bbs.themajorbbs.com, 2026-11-28) and each `drop orc-head` drops one, so
 * there, and while the family is unread (`readsItemCount`), the ask is the
 * bare name. `You dropped orc-head.` changes the count, which releases the
 * name and asks for the next copy.
 *
 * Proposes to `CommandQueue` in the `probe` band; nothing here touches a
 * socket.
 */
import type { CommandQueue } from './CommandQueue';
import { t } from '../app/i18n';
import type { SafetyDecision } from '../../shared/automation';
import type { CarriedItem, CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import { keptByParts } from '../../shared/keptByParts';
import { type DropConfig } from '../../shared/packConfig';
import { dropListNames } from '../../shared/dropList';
import { bareName } from '../../shared/items';
import type { QuestKeep } from '../../shared/questKeep';
import { readsItemCount, type ServerFamily } from '../../shared/realm';
import { tuning } from '../app/tuning';
import type { SessionModule } from './Module';

export interface AutoDropEvents {
  notice?: NoticeSink;
  /** The trace: an item kept for a quest is a drop refused, and why. */
  decided?(decision: SafetyDecision): void;
  /**
   * A trip is carrying items from room to room (`HouseSort`): nothing is shed
   * under it. Festus's sort picked up a listed potion and this dropped it
   * before the pack showed it, fifteen times over (2026-12-06).
   */
  carrying?(): boolean;
}

export class AutoDrop implements SessionModule {
  /** Names already asked to drop, lower case, with the unworn count asked for. */
  private asked = new Map<string, number>();
  /** Names kept for a quest and said so, released the same way. */
  private kept = new Set<string>();
  /** The hold for a trip carrying items was said; said again at the next one. */
  private saidHeld = false;
  /**
   * The pack read against the list, kept by the two: every unworn item was
   * compared with every entry on each update, and the pack moves on few of
   * them (Festus's 96 minutes, 2026-12-14: 5% of what the modules did).
   */
  private readonly sparesOf = keptByParts(2, unwornCounts);
  private readonly shedOf = keptByParts(2, shedFrom);

  constructor(
    private config: DropConfig,
    private enabled: boolean,
    private readonly queue: CommandQueue,
    private readonly quests: QuestKeep,
    /** The server's family, read at each ask: whether `drop 2 <name>` is understood. */
    private readonly realm: ServerFamily,
    private readonly events: AutoDropEvents = {},
    private readonly now: () => number = () => Date.now()
  ) {}

  configure(config: DropConfig, enabled: boolean): void {
    this.config = config;
    this.enabled = enabled;
  }

  reset(): void {
    this.asked.clear();
    this.kept.clear();
  }

  onCharacter(state: CharacterState): void {
    // The pack is the release as well as the trigger, and it is read before
    // any gate: a name no longer listed is free to be asked about again the
    // next time it is picked up, whether or not this is currently allowed to
    // act at all.
    const spares = this.sparesOf(state.inventory.items);
    for (const [key, count] of this.asked) {
      if ((spares.get(key) ?? 0) === count) continue;
      this.asked.delete(key);
      this.queue.cancel((intent) => intent.coalesceKey === dropKey(key));
    }
    for (const key of this.kept) {
      if (!state.inventory.items.some((item) => bareName(item.name) === key)) {
        this.kept.delete(key);
      }
    }

    if (!this.enabled || !this.config.enabled || state.phase !== 'in-game') return;
    // Either half is a reason to look: a list of names, or the realm's own
    // zero-price column. Neither on its own leaves anything to do.
    if (this.config.items.length === 0 && !this.config.worthless) return;
    if (state.inCombat) return;
    // Unmeasured rather than settled, as for AutoLoot's `get`.
    if (state.vitals.resting || state.vitals.meditating) return;
    /*
     * The server's own grading, or nothing. `encumbranceWord` is null until a
     * listing has printed one, and null is unknown — not "not encumbered" and
     * not permission.
     */
    if (this.config.whenEncumbered) {
      const word = state.inventory.encumbranceWord;
      if (word === null || word.trim().toLowerCase() === 'none') return;
    }

    const held = this.events.carrying?.() === true;
    if (!held) this.saidHeld = false;
    const shed = this.shedOf(state.inventory.items, this.config.items, this.config.worthless);
    for (const { item, carried, named } of shed) {
      if (this.asked.has(carried)) continue;
      if (held) {
        if (!this.saidHeld) this.events.notice?.(t('automation.drop.heldForTrip'), 'drop-junk');
        this.saidHeld = true;
        return;
      }
      const reason = named
        ? t('automation.drop.reasonJunk', { item: item.name })
        : t('automation.drop.reasonWorthless', { item: item.name });
      // Asked on every listing, so a quest finished while it is carried lets it go.
      const quest = this.config.keepQuestItems ? this.quests.wantedBy(item) : null;
      if (quest !== null) {
        this.keep(carried, reason, t('automation.quests.stillNeeds', { quest, item: item.name }));
        continue;
      }
      // Never absent: `item` is unworn, so `unwornCounts` counted it.
      const count = spares.get(carried) ?? 1;
      this.asked.set(carried, count);
      this.queue.enqueue({
        command:
          count > 1 && readsItemCount(this.realm.family)
            ? `drop ${count} ${item.name}`
            : `drop ${item.name}`,
        priority: 'probe',
        coalesceKey: dropKey(carried),
        expiresAt: Date.now() + tuning().drop.expiresMs,
        reason,
        decision: named ? 'drop-junk' : 'drop-worthless'
      });
    }
  }

  /** Said and traced once while the pack holds it. */
  private keep(carried: string, because: string, why: string): void {
    if (this.kept.has(carried)) return;
    this.kept.add(carried);
    const sentence = t('automation.drop.kept', { why });
    this.events.notice?.(sentence, 'drop-quest-keep');
    this.events.decided?.({
      at: this.now(),
      action: 'drop',
      because,
      acted: false,
      refused: sentence
    });
  }
}

/** One key per item name: a listing repeating is one decision, not two. */
function dropKey(name: string): string {
  return `drop:${name}`;
}

/**
 * How many unworn copies of each bare name the pack holds. A listing's
 * `2 crimson scale gauntlets` is two entries, and a worn copy is listed on its
 * own, so this is a count of entries.
 */
function unwornCounts(items: readonly CarriedItem[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (item.equipped) continue;
    const key = bareName(item.name);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** An unworn item the list names or the realm prices at nothing, and which of the two. */
interface Shed {
  item: CarriedItem;
  /** Its bare name, which a drop is asked and counted under. */
  carried: string;
  named: boolean;
}

/**
 * What of the pack is to be shed, in pack order. Worn, wielded or lit stays
 * exactly where it is.
 *
 * Worthless is the realm's own explicit zero, and never its silence.
 * `price === 0` is the realm saying the thing is worth nothing;
 * `price === undefined` is nobody having said, which on a derivative realm is
 * every item in the pack. Dropping on absence would empty a character's kit
 * into the road the first time they played somewhere this client has no data
 * for. `Not Droppable` is the realm refusing outright, and it outranks the
 * price: the server would answer the `drop` out loud in the room.
 */
function shedFrom(
  items: readonly CarriedItem[],
  list: readonly string[],
  worthless: boolean
): readonly Shed[] {
  const shed: Shed[] = [];
  for (const item of items) {
    if (item.equipped) continue;
    const carried = bareName(item.name);
    const named = dropListNames(list, carried);
    const zero = worthless && item.price === 0 && item.notDroppable !== true;
    if (named || zero) shed.push({ item, carried, named });
  }
  return shed;
}
