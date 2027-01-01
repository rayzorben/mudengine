/**
 * Picking things up, unasked — MegaMUD's auto-get.
 *
 * The one thing every script in the capture corpus did first after a kill
 * was `get` (`.@get-all`, `g gold`), and the client now hears the two facts
 * that make it safe to do the same: `18 gold drop to the ground.` the moment
 * something dies (`room-coins`), and a look's `You notice 15 copper farthings,
 * a rusty key here.` (`room-items`). Both are facts the tracker already reads;
 * this is the thing that acts on them.
 *
 * ## What it will not do
 *
 * - **Ask twice in one room.** A listing repeats on every look, and a `get`
 *   the server refused — over-encumbered, or somebody else got there first —
 *   would otherwise be re-proposed on every one. Each name is tried once per
 *   room; a new room clears the memory, and so does the pack confirming a
 *   pick-up (`You took …`).
 * - **Reach for anything while the character is resting.** Held pending a
 *   measurement: the belief this was written under — that *anything* breaks a
 *   rest — was wrong (2026-08-27, see `Recovery`), but whether `get`
 *   specifically breaks one has never been asked of the wire. Refusing is the
 *   direction that cannot cost anything but a delay, so coins go on waiting
 *   until `npm run probe:rest` says. The claim has a date on it.
 * - **Pick up anything not named**, bar gear better than what is worn
 *   (`FoundGear`, todo 77). Coins are a switch and a list of denominations;
 *   everything else is a list of names, matched by prefix because that is how
 *   the server reads `get`. Nothing here sells.
 *
 * ## A supply is collected off the floor as well as bought
 *
 * `automation.supplies` states a floor and a ceiling per item, and until now
 * the only way it filled one was a walk to a shop. Which is wrong for half of
 * what a list holds: a `black star key` is min 2, max 2 and is sold nowhere —
 * it is found. So a floor entry naming a listed supply the pack is **under the
 * ceiling of** is taken, whether it was lying in the open or a search turned it
 * up, exactly as a name on the loot list is. Under the ceiling and never past
 * it: at four torches of a maximum six, a fifth and a sixth are picked up and a
 * seventh is left where it is. `Supplies` owns the other end of the same rule —
 * see its `considerSurplus`.
 *
 * ## Hidden cash is asked for by quantity
 *
 * A `search` prints the same `You notice … here.` sentence a look does, and
 * what it turns up **stays concealed** — so its coins refuse a bare `get` and
 * take a count instead. `Classifier` tells the two listings apart from the
 * command each answers (`room-hidden-items`) and this branches on that, using
 * the count only where it is needed: a drop line states one pile while the
 * floor may hold several, so a counted `get` there would take one and leave
 * the rest, where the bare form takes the lot.
 *
 * ## And the other end of the same list: coins it puts back
 *
 * `discardKinds` is `coinKinds` inverted — the denominations to shed rather
 * than collect, exclusive with it by construction (`normalizeLoot`) so nothing
 * can be picked up and dropped for ever. A coin on neither list is *kept*,
 * which is the third answer the pair exists to express.
 *
 * It reads the pack listing, like `AutoDrop`, because the server's own
 * `DropCommand` needs the count: `drop {#} {name}` is its stated syntax, and
 * the coin branch is reached only when a number leads. `GetItemStacks` is
 * tried **first**, and it takes a stack the word names only when that stack
 * holds at least the count, so `drop 1 copper` drops a copper ring and
 * `drop 15 copper` drops the coins (`pickedBeforeThePurse`). Only the first
 * case is refused; the same hazard on the way in is why a floor entry is read
 * by `coinPile` (`5 platinum key`).
 *
 * Proposes to `CommandQueue` in the `probe` band like `Recovery`; nothing here
 * touches a socket.
 */
import type { CommandQueue, Priority } from './CommandQueue';
import { oneGone } from './RuleEngine';
import { t } from '../app/i18n';
import type { Block } from '../../shared/blocks';
import { sameVisit, type CharacterState } from '../../shared/character';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import { encumbranceAtLeast, type EncumbranceGate, type LootConfig } from '../../shared/config';
import { type SuppliesConfig } from '../../shared/packConfig';
import { carriedCount, stockCeiling } from '../../shared/supplies';
import { countThatFits } from '../../shared/carrying';
import { coinNamed, type Denomination } from '../../shared/character';
import { coinPile, type CoinReader } from '../../shared/coins';
import { countedAsks, type RealmFamily, type ServerFamily } from '../../shared/realm';
import { bareName, countedName } from '../../shared/items';
import { notAnItem } from '../../shared/lootbox';
import { mobKey, nameAnswersTo } from '../../shared/world';
import { wireItem, type ItemEntity } from '../../shared/entities';
import type { FloorGearReader } from '../../shared/upgrades';
import { tuning } from '../app/tuning';
import type { RoomReread } from './RoomReread';
import { FoundGear } from './FoundGear';
import { FoundSupplies } from './FoundSupplies';
import type { SupplyListWriter } from '../../shared/supplies';
import type { SessionModule } from './Module';

/** A take's coalesce key, by what it names: the floor read waits on the ones queued (todo 765). */
const TAKE_KEY = 'loot:take:';

/**
 * The server's own rule for whether a typed word names a carried thing.
 *
 * `Misc.IsMatch`, transcribed: the typed text has to appear in the name
 * **starting a word** — so `copper` names a `copper ring` and a `bright copper
 * kettle`, and does not name `coppice`. Read here rather than reused from
 * `nameAnswersTo`, which answers the different question of whether a listed
 * item answers to a configured name and is anchored at the start.
 */
function matchesWord(name: string, word: string): boolean {
  const text = name.toLowerCase();
  const wanted = word.toLowerCase();
  for (let at = text.indexOf(wanted); at !== -1; at = text.indexOf(wanted, at + 1)) {
    if (at === 0 || text[at - 1] === ' ') return true;
  }
  return false;
}

/**
 * The carried item `drop <count> <word>` would drop in place of the coins, or
 * undefined when the command reaches the purse.
 *
 * `ItemContainer.GetItemStacks` matches a stack only when it holds at least
 * the count (`istack.Count >= count`), and the listing names one instance per
 * item, so a stack is the items of one name. Wire, paramud 2026-09-02: `drop
 * 32 sil` with one silverbark canoe in the pack printed `You dropped 32 silver
 * nobles`.
 */
function pickedBeforeThePurse(
  items: readonly { name: string }[],
  word: string,
  count: number
): string | undefined {
  const stacks = new Map<string, number>();
  for (const item of items) {
    if (!matchesWord(item.name, word)) continue;
    const held = (stacks.get(item.name) ?? 0) + 1;
    if (held >= count) return item.name;
    stacks.set(item.name, held);
  }
  return undefined;
}

/** The two things `AutoLoot` reads of what a realm speaks: its coin words and its family (`readsItemCount`). */
export interface LootRealm extends ServerFamily {
  readonly coins: Pick<CoinReader, 'word'>;
}

/** What the loot reads besides its configuration, named (todo 760). */
export interface AutoLootDeps {
  /** Where a row done once found is taken off the list (`FoundSupplies`); absent, nothing is. */
  readonly supplyList?: SupplyListWriter;
  /**
   * The realm's row for a name on the floor, whole; omitted, the wire's own
   * entity, which is what a realm with no data says.
   *
   * The entity rather than a price, on `AutoHeal`'s precedent and for the
   * same reason: a module handed one projection cannot ask a second question
   * without a second callback threaded from `SessionManager`. Here it is
   * asked two — what a thing is worth and what it weighs — and the default
   * answers neither, which is a first class answer rather than an error.
   */
  readonly realmItem?: (name: string) => ItemEntity;
  /**
   * Something worth telling the player, for the one decision here that is a
   * **refusal**: a coin this client will not shed because dropping it would
   * drop a piece of kit instead. A safety feature that silently declines is
   * worse than one never offered.
   */
  readonly notice?: NoticeSink;
  /**
   * Whether the character is on the ground (`Grounded.down`). The session
   * hands every block to `onBlock` ahead of its own gate. Required: a
   * construction that forgot it would read a character down as standing.
   */
  readonly onTheGround: () => boolean;
  /**
   * Whether the character is under a timed spell the way in cast
   * (`SessionManager.underTimedSpell`): the walk moves and nothing else does,
   * and this block path is ahead of the session's own stand-down (todo 765).
   */
  readonly moveOnly: (state: CharacterState) => boolean;
  /**
   * Whether the room being printed answers a look in a direction (`l s`), read
   * on its name line: the tracker's claim at the head of its queue. Required,
   * for the reason `onTheGround` is.
   */
  readonly looking: () => boolean;
  /** The room read after a kill, shared with `DeathSummons` (todo 57); its `taking` is this module's. */
  readonly floor: RoomReread;
  /**
   * What this realm speaks (`Vocabulary`): the word that picks a coin up
   * (todo 830; omitted, the denomination) and the server's family, which
   * decides whether a pile is one counted `get` (see `take`; omitted or
   * unread, it is one bare `get` each).
   */
  readonly realm?: LootRealm;
  /** A floor item weighed against the gear worn (`floorGear`, todo 77); omitted where no realm data can weigh it. */
  readonly floorGear?: FloorGearReader;
}

export class AutoLoot implements SessionModule {
  /** Names already asked for in this room, lower case, with the `get`s not yet answered. */
  private attempted = new Map<string, number>();
  /**
   * Names an errand wants picked up while it runs — never the player's file.
   *
   * See `alsoTake`. Cleared with the session, like everything else here: a
   * door in the last realm is not a reason to hoard anything in this one. Each
   * with the monster whose death it is asked for at, null for the floor's listing.
   */
  private readonly wanted = new Map<string, string | null>();
  /** The state `takeFromTheDead` last saw, for who has died since. */
  private last: CharacterState | null = null;
  /**
   * The coins a cash run collects and the grade it collects them to, in place
   * of the file's for as long as the run asks (`collectCoins`). Never written.
   */
  private coinsFor: { kinds: readonly Denomination[]; until: EncumbranceGate } | null = null;

  /**
   * Denominations already asked to drop, with the count the ask was for.
   *
   * `AutoDrop`'s rule, keyed on the figure rather than the name: the pack is
   * the release, and what says a `drop 15 copper` landed is the next listing
   * saying the copper is no longer 15. Keyed that way rather than cleared on
   * any change, because a kill's coins arriving would otherwise re-arm an ask
   * the server has not answered yet.
   */
  private shed = new Map<Denomination, number>();

  /**
   * Denominations whose drop was refused because the pack holds a namesake.
   *
   * Said once per session per coin. The situation persists for as long as the
   * item is carried, and the listing that restates the purse arrives every few
   * seconds — a line per listing is the terminal again.
   */
  private saidClash = new Set<Denomination>();

  private readonly realmItem: (name: string) => ItemEntity;
  private readonly notice: NoticeSink;
  private readonly onTheGround: () => boolean;
  private readonly moveOnly: (state: CharacterState) => boolean;
  private readonly looking: () => boolean;
  /**
   * The room being printed is one the character looked into, so its floor is
   * somewhere else. Set on each room's name line and kept to the next, since
   * a listing long enough to wrap arrives as a batch on the line after it,
   * which can be `Obvious exits:` with the tracker's look already answered.
   */
  private elsewhere = false;
  private readonly coinWord: (coin: Denomination) => string;
  private readonly family: () => RealmFamily | null;
  /** The room read again after a kill, since items drop unannounced (todo 814). */
  private readonly floor: RoomReread;
  /** Gear better than what is worn: taken, then put on (todo 77). */
  private readonly found: FoundGear;
  /** Rows done once found, taken off the list at their maximum. See `FoundSupplies`. */
  private readonly foundSupplies: FoundSupplies;
  /** Whether a `get` this module asked for is still waiting its turn: a walk out waits on it. */
  readonly taking: () => boolean;

  constructor(
    private config: LootConfig,
    /**
     * The supplies list, for its **ceiling** only: what is short is a walk to
     * a shop and `Supplies`' business, and what is on the floor here is this
     * module's. One list read by both, so the two cannot disagree about how
     * many of a thing the character is supposed to be carrying.
     */
    private supplies: SuppliesConfig,
    private enabled: boolean,
    private readonly queue: CommandQueue,
    deps: AutoLootDeps
  ) {
    this.realmItem = deps.realmItem ?? ((name) => wireItem(name));
    this.notice = deps.notice ?? (() => {});
    this.onTheGround = deps.onTheGround;
    this.moveOnly = deps.moveOnly;
    this.looking = deps.looking;
    this.coinWord = (coin) => deps.realm?.coins.word(coin) ?? coin;
    this.family = () => deps.realm?.family ?? null;
    this.taking = () => queue.queued((intent) => intent.coalesceKey?.startsWith(TAKE_KEY) === true);
    this.floor = deps.floor;
    this.found = new FoundGear(queue, deps.floorGear, this.notice);
    this.foundSupplies = new FoundSupplies(deps.supplyList, this.notice);
  }

  /**
   * Whether the floor read asked after a kill is unanswered, or a `get` is
   * still queued: the walk waits on either. A take off a search or an arrival
   * is `probe` and a step outranks it, so without the wait `ne` went ahead of
   * `get spade` and the server answered `You don't see spade here.` in the
   * next room (user's log, 2026-11-13).
   */
  get floorInFlight(): boolean {
    return this.floor.inFlight || this.taking();
  }

  /** Whether the room read asked after a kill is unanswered: a search sent now would be answered behind it. */
  get floorReadOwed(): boolean {
    return this.floor.inFlight;
  }

  /**
   * Names something else wants picked up for as long as it is asking.
   *
   * Session-scoped and never written to the file: `ItemErrand` adds the item a
   * door needs while it is collecting one and takes it off again the moment
   * the pack holds it, so nothing is left instructing a character to hoard a
   * key it only ever wanted once. `from` is the monster that drops a thing
   * soon gone from the floor, which is asked for at its death.
   */
  alsoTake(name: string, from: string | null = null): void {
    const bare = name.trim();
    if (bare.length > 0) this.wanted.set(bare, from);
  }

  stopTaking(name: string): void {
    this.wanted.delete(name.trim());
  }

  /**
   * Coins of these kinds taken up to `until`, whatever the file says, until
   * `collectCoinsAsConfigured`: a cash run's choice, session-scoped like
   * `alsoTake`. A kind on the discard list is not shed meanwhile.
   */
  collectCoins(kinds: readonly Denomination[], until: EncumbranceGate): void {
    this.coinsFor = { kinds: [...kinds], until };
  }

  collectCoinsAsConfigured(): void {
    this.coinsFor = null;
  }

  /**
   * Put these coins back on the floor, each through the clash check the
   * discard list uses, and never taken up again in this room. Returns the
   * kinds not dropped because the pack holds a namesake the server would drop
   * instead.
   */
  dropCoins(counts: ReadonlyMap<Denomination, number>, state: CharacterState): Denomination[] {
    const refused: Denomination[] = [];
    for (const [coin, count] of counts) {
      if (count <= 0) continue;
      this.attempted.set(this.coinWord(coin).toLowerCase(), 1);
      if (!this.shedCoin(coin, count, state)) refused.push(coin);
    }
    return refused;
  }

  configure(config: LootConfig, supplies: SuppliesConfig, enabled: boolean): void {
    this.config = config;
    this.supplies = supplies;
    this.enabled = enabled;
  }

  reset(): void {
    this.attempted.clear();
    this.shed.clear();
    this.saidClash.clear();
    this.wanted.clear();
    this.last = null;
    this.coinsFor = null;
    this.elsewhere = false;
    this.floor.reset();
    this.found.reset();
    this.foundSupplies.reset();
  }

  /**
   * The purse, read off the maintained listing: what to put back on the floor.
   *
   * Driven from the state path rather than `onBlock` for `AutoDrop`'s reason —
   * the listing is both the trigger and the release, and the figure this needs
   * is the one the block has already been folded into.
   */
  onCharacter(state: CharacterState): void {
    // With Auto-Buy off the list is kept whole, done once found included.
    if (this.supplies.enabled) this.foundSupplies.onCharacter(state, this.supplies.items);
    /*
     * The release, before any gate: a count that has moved is an ask the
     * server has answered one way or the other, and the denomination is free
     * to be asked about again. Read whether or not this is currently allowed
     * to act, exactly as the pack frees a dropped name in `AutoDrop`.
     */
    for (const [coin, asked] of this.shed) {
      if (state.inventory.coins[coin] !== asked) this.shed.delete(coin);
    }

    if (!this.enabled || state.phase !== 'in-game') return;
    if (!this.moveOnly(state)) this.found.onCharacter(state);
    if (this.config.discardKinds.length === 0) return;
    if (state.inCombat) return;
    // Unmeasured rather than settled, as for the `get` above.
    if (state.vitals.resting || state.vitals.meditating) return;

    for (const coin of this.config.discardKinds) {
      const count = state.inventory.coins[coin];
      // Null is nobody has said, and 0 is nothing to shed. Neither is a drop.
      if (count === null || count <= 0) continue;
      if (this.shed.has(coin) || this.coinsFor?.kinds.includes(coin) === true) continue;
      this.shedCoin(coin, count, state);
    }
  }

  /**
   * `drop <count> <coin>`, unless the pack holds a namesake: the server tries
   * the pack before the purse, so `drop 1 copper` with a copper ring in the
   * pack drops the ring. Refused and said once per coin, since the
   * alternative is throwing away a piece of gear to tidy up some change.
   * False where refused.
   */
  private shedCoin(coin: Denomination, count: number, state: CharacterState): boolean {
    const clash = pickedBeforeThePurse(state.inventory.items, coin, count);
    if (clash !== undefined) {
      if (!this.saidClash.has(coin)) {
        this.saidClash.add(coin);
        this.notice(
          t('automation.loot.discardBlocked', { coin, count, item: clash }),
          'coin-discard'
        );
      }
      return false;
    }
    this.shed.set(coin, count);
    this.queue.enqueue({
      command: `drop ${count} ${coin}`,
      priority: 'probe',
      coalesceKey: `loot:shed:${coin}`,
      expiresAt: Date.now() + tuning().loot.expiresMs,
      reason: t('automation.loot.reasonDiscard', { count, coin }),
      decision: 'coin-discard'
    });
    return true;
  }

  onBlock(block: Block, state: CharacterState): void {
    // A new room is a new floor; the memory belongs to the old one.
    if (block.type === 'room-name') {
      this.elsewhere = this.looking();
      if (this.elsewhere) return;
      this.attempted.clear();
      this.found.leftRoom(state);
      return;
    }
    // The pack confirming the last `get` asked frees the name for the next drop.
    if (block.type === 'player-gets' && block.groups['player'] === undefined) {
      if (this.supplies.enabled) this.foundSupplies.onBlock(block, this.supplies.items);
      const key = block.groups['item']?.toLowerCase();
      const owed = key === undefined ? undefined : this.attempted.get(key);
      if (key !== undefined && owed !== undefined) {
        if (owed > 1) this.attempted.set(key, owed - 1);
        else this.attempted.delete(key);
      }
      return;
    }
    if (block.type === 'user-gets-coins') {
      const coin = block.groups['coin']?.split(' ')[0];
      if (coin) this.attempted.delete(coin.toLowerCase());
      return;
    }
    // Down, nothing is taken: `get` is refused there (`GetCommand`). What lands
    // meanwhile is not owed afterwards; the next listing standing is (todo 760).
    // Nor under a timed spell, where the walk no longer waits for it (todo 765).
    if (!this.enabled || state.phase !== 'in-game' || this.onTheGround()) return;
    if (this.moveOnly(state)) return;
    /*
     * The converter is decided on the *grade*, and an inventory listing is the
     * only thing that states one — so it is considered on every block, gated
     * by that grade rather than by a block type. Coalesced by one key, so a
     * listing repeating is one decision.
     */
    this.convert(state);
    // Unmeasured rather than settled: see the header. `get` may or may not
    // break a rest, and waiting costs only the wait.
    if (state.vitals.resting || state.vitals.meditating) return;

    if (block.type === 'room-coins') {
      const coin = block.groups['coin'];
      if (coin && this.wantsCoin(coin, state))
        this.take(
          this.wordFor(coin),
          t('automation.loot.reasonCoinsDropped', { count: block.groups['count'] ?? '', coin }),
          'loot-coins'
        );
      return;
    }

    /*
     * Something this character was paid for died, and what it carried is on
     * the floor unannounced (`RoomReread`). The experience line rather
     * than the death sentence, which a realm's first kill of a kind leaves
     * unlearned; asked only while a listing could hold something taken here,
     * since coins announce themselves (todo 814).
     */
    if (block.type === 'user-gain-experience') {
      if (this.looksForItems(state)) {
        this.floor.ask(t('automation.loot.reasonFloorAfterKill'), 'floor-after-kill');
      }
      return;
    }

    /*
     * A look into the next room lists that room's floor in the same sentence
     * (Rayzor, 2026-12-09: `l s` onto his own death pile sent `get runic` and
     * `get platinum` from the room north of it). A search's finds are always
     * this room's.
     */
    if (block.type === 'room-items' && this.elsewhere) return;
    if (block.type === 'room-items' || block.type === 'room-hidden-items') {
      /*
       * A search's finds are the same sentence and a different floor, and the
       * difference reaches the wire in one place: **hidden coins refuse a bare
       * `get` and want the quantity.** Measured on the live realm, the same
       * room twice — `get copper` answered `You don't see any copper
       * farthings` while `4 copper farthings` sat in the listing, and `g 4 cop`
       * took them. Seven of seven bare gets at searched-up coins were refused
       * that way across the recorded sessions.
       *
       * The count is **not** used for coins lying in the open, and that is the
       * whole reason the two listings are told apart. A drop line states one
       * pile (`18 gold drop to the ground.`) while the floor may hold several,
       * so `get 18 gold` would take one and walk away from the rest, where the
       * bare `get gold` takes the lot — and the bare form is proven there,
       * hundreds of times over, in the same recordings.
       */
      const hidden = block.type === 'room-hidden-items';
      const items = (block.groups['items'] ?? '')
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
      for (const item of items) {
        // Wholly a coin pile, by the coin's own noun: `5 platinum key` is keys.
        const coins = coinPile(item);
        if (coins !== null) {
          if (this.wantsCoin(coins.denomination, state)) {
            const word = this.wordFor(coins.denomination);
            this.take(
              hidden ? `${coins.count} ${word}` : word,
              t('automation.loot.reasonListed', { item }),
              hidden ? 'loot-hidden-coins' : 'loot-coins',
              // Keyed on the denomination whichever form goes out, so one
              // room asks for its copper once however many times a repeated
              // search lists it.
              word
            );
          }
          continue;
        }
        /*
         * **The figure in front of a thing is a count, not part of its name.**
         * `66 bone key` and `2 amethyst ring` are what a mummy's crypt lists
         * (reported 2026-09-06), and `2 rope and grapple, 2 mine pass` is in
         * captures/119 — so a configured `bone key` matched nothing here,
         * `worthTaking` asked the realm about an item called "66 bone key" and
         * was told nothing. The pile is taken by its count instead (`get 66
         * bone key` on GreaterMUD, one bare `get` each on MajorMUD): see `take`.
         */
        const { count: lying, name: bare } = countedName(item);
        // A corpse, a lootbox and the board are listed here and answer no `get`.
        if (notAnItem(bare)) continue;
        const answers = (name: string): boolean =>
          bare.toLowerCase().startsWith(name.toLowerCase());
        const listed = this.config.items.find(answers);
        // And what an errand wants for as long as it runs (todo 07): the
        // same instruction, said by a door rather than by the list, and kept
        // in the session rather than in the player's file. A door wants one.
        const named = listed ?? [...this.wanted.keys()].find(answers);
        const entity = this.realmItem(bare);
        const worth = this.worthTaking(entity);
        if (named !== undefined) {
          // A name on the list is an instruction, and the only thing that
          // overrides it is the weight ceiling — which exists precisely to
          // stop an unattended character looting itself to a standstill.
          if (worth !== 'too heavy') {
            this.take(
              named,
              t('automation.loot.reasonListed', { item }),
              'loot-listed',
              named,
              this.pile(listed === undefined ? 1 : lying, entity, state)
            );
          }
          continue;
        }
        /*
         * And a supply the pack is under the ceiling of, which is the same
         * instruction stated in the other list — a `black star key` at min 2,
         * max 2 is sold nowhere and can only ever be found. Under the ceiling
         * and never past it: the `get` asks for what is short of the
         * ceiling, or the whole pile when that is less, so at 1 of 99 a pile
         * of 80 spades is one `get 80 spade` and at 1 of 2 a bare `get` for one.
         */
        const stocking = this.stockingUp(bare, state);
        if (stocking !== null) {
          if (worth !== 'too heavy') {
            this.take(
              stocking.name,
              t('automation.loot.reasonStocking', {
                item,
                have: stocking.have,
                max: stocking.max
              }),
              'loot-stocking',
              stocking.name,
              this.pile(Math.min(lying, stocking.max - stocking.have), entity, state)
            );
          }
          continue;
        }
        const better = this.config.upgrades
          ? this.found.consider(entity, item, state, worth === 'too heavy')
          : null;
        if (better !== null) {
          this.take(bare, better, 'loot-upgrade');
          continue;
        }
        if (worth === 'worth it') {
          this.take(bare, t('automation.loot.reasonWorth', { item }), 'loot-worth');
        }
      }
    }
  }

  /**
   * `get` for what an errand wants off a monster just gone from the room, ahead of
   * the look that would list it. Soul's golden lion key was off the floor 14 s
   * after the floating key died, and was had by a `g golden` 0.6 s after the
   * next one (OCI, 2027-01-01). The read behind it holds the walk until the
   * `get` is answered, and its listing is the second try. Called ahead of the
   * walk and the loop, whose step would otherwise reach the server first.
   */
  takeFromTheDead(state: CharacterState): void {
    const was = this.last;
    this.last = state;
    if (was === null || this.wanted.size === 0 || !sameVisit(was.room, state.room)) return;
    if (was.room.occupants === state.room.occupants) return;
    if (!this.enabled || state.phase !== 'in-game' || this.onTheGround()) return;
    if (this.moveOnly(state)) return;
    for (const [name, from] of this.wanted) {
      if (from === null || !oneGone(was, state, mobKey(from))) continue;
      const reason = t('automation.loot.reasonAtDeath', { item: name, mob: from });
      this.take(name, reason, 'loot-listed', name, 1, 'combat');
      this.floor.ask(t('automation.loot.reasonFloorAfterKill'), 'floor-after-kill');
    }
  }

  /**
   * The supplies row this floor entry would fill, while the pack is under its
   * ceiling — or null.
   *
   * Matched by `nameAnswersTo` against the configured name, which is the rule
   * `carriedCount` counts by and the rule the server reads a typed `get` by:
   * what is taken has to be what is counted, or a `torch` picked up against a
   * `torch` row would never satisfy it. The command carries the **configured**
   * name for the same reason — the floor's own spelling may be `2 torch`, and
   * the count in front of a thing is not part of it.
   */
  private stockingUp(
    bare: string,
    state: CharacterState
  ): { name: string; have: number; max: number } | null {
    if (!this.supplies.enabled) return null;
    const floor = bareName(bare);
    if (floor.length === 0) return null;
    for (const row of this.supplies.items) {
      if (!nameAnswersTo(floor, bareName(row.name))) continue;
      const short = this.underCeiling(row, state);
      if (short !== null) return { name: row.name, ...short };
    }
    return null;
  }

  /** How many of a supplies row the pack holds against its ceiling, while under it — or null. */
  private underCeiling(
    row: SuppliesConfig['items'][number],
    state: CharacterState
  ): { have: number; max: number } | null {
    const ceiling = stockCeiling(row);
    if (bareName(row.name).length === 0 || ceiling <= 0) return null;
    const have = carriedCount(state, row.name);
    return have < ceiling ? { have, max: ceiling } : null;
  }

  /**
   * Whether a floor listing could hold anything this would take: a name on
   * the list or an errand's, anything priced over `minPrice`, a supply the
   * pack is under the ceiling of, or gear better than what is worn — the four
   * readings `onBlock` takes an item by. Coins are left out: their drop line says so the moment they land.
   */
  private looksForItems(state: CharacterState): boolean {
    const { items, minPrice, upgrades } = this.config;
    if (
      items.length > 0 ||
      this.wanted.size > 0 ||
      minPrice > 0 ||
      (upgrades && this.found.weighs)
    ) {
      return true;
    }
    return (
      this.supplies.enabled &&
      this.supplies.items.some((row) => this.underCeiling(row, state) !== null)
    );
  }

  /**
   * Whether the realm's own numbers say to bend down for this.
   *
   * Three answers rather than a boolean, because the two refusals are
   * different and only one of them outranks a name on the list: *too heavy* is
   * a ceiling on the pack and beats an instruction, while *not worth it* is
   * merely this predicate declining to add something nobody asked for.
   *
   * **Unknown is asymmetric here, on purpose.** A price the realm does not
   * state is not a high one, so `minPrice` never takes it — `minPrice` is a
   * claim about value and an absence is not a claim. A weight the realm does
   * not state is *not heavy*, so `maxEncumbrance` never refuses on it —
   * refusing on absence would stop a derivative realm looting anything at all.
   * The two absences point opposite ways because the two settings do.
   */
  private worthTaking(item: ItemEntity): 'worth it' | 'not worth it' | 'too heavy' {
    const { minPrice, maxEncumbrance } = this.config;
    if (minPrice <= 0 && maxEncumbrance <= 0) return 'not worth it';
    if (maxEncumbrance > 0 && item.encumbrance !== undefined && item.encumbrance > maxEncumbrance) {
      return 'too heavy';
    }
    if (minPrice <= 0) return 'not worth it';
    return item.price !== undefined && item.price >= minPrice ? 'worth it' : 'not worth it';
  }

  /**
   * Whether this denomination is one to bend down for, right now.
   *
   * Three questions, and they answer different things: the master switch,
   * whether the player wants *this* coin at all, and whether the character is
   * already too loaded to be picking up more of it.
   */
  private wantsCoin(coin: string, state: CharacterState): boolean {
    const { coins, coinKinds, stopAtGrade } = this.config;
    const run = this.coinsFor;
    if (run === null && !coins) return false;
    const wanted = coinNamed(coin);
    // A denomination this client cannot name is one a realm has renamed, and
    // it is left alone rather than guessed at — the rule the pack's own coin
    // counting already follows.
    if (wanted === undefined || !(run?.kinds ?? coinKinds).includes(wanted)) return false;
    return !encumbranceAtLeast(run?.until ?? stopAtGrade, state.inventory.encumbranceWord);
  }

  /**
   * The converter, where the character is carrying one and is loaded enough.
   *
   * `use <item>` is the realm's own verb for a thing with charges, and the item
   * is matched by the server's own rule for a typed name — asking for one that
   * is not in the pack is a command spent to be told so, out loud in the room.
   * One proposal at a time: the next listing says whether it worked, and the
   * grade is what re-arms this.
   */
  private convert(state: CharacterState): void {
    const wanted = this.config.convertWith.trim();
    if (wanted.length === 0) return;
    if (!encumbranceAtLeast(this.config.convertAt, state.inventory.encumbranceWord)) return;
    const held = state.inventory.items.find((item) =>
      nameAnswersTo(bareName(item.name), bareName(wanted))
    );
    if (held === undefined) return;
    this.queue.enqueue({
      command: `use ${held.name}`,
      priority: 'probe',
      coalesceKey: 'loot:convert',
      expiresAt: Date.now() + tuning().loot.expiresMs,
      reason: t('automation.loot.reasonConvert', { item: held.name }),
      decision: 'loot-convert'
    });
  }

  /** The realm's word for a coin the line named, as `get` wants it. */
  private wordFor(coin: string): string {
    const named = coinNamed(coin);
    return named === undefined ? coin.toLowerCase() : this.coinWord(named);
  }

  /**
   * How many of a floor item to take when `wanted` are asked for.
   *
   * The server refuses a counted `get` whole past the free weight (`You
   * cannot carry that much!`), so the count is cut to what fits; an unread
   * pack or an unweighed item cuts nothing. `countThatFits` stops one short
   * of the maximum, as `BuyCommand` does, so a pile that fits exactly leaves one.
   */
  private pile(wanted: number, entity: ItemEntity, state: CharacterState): number {
    const { encumbrance, encumbranceMax } = state.inventory;
    const fits = countThatFits(encumbrance, encumbranceMax, entity.encumbrance ?? null);
    return Math.max(1, Math.min(wanted, fits ?? wanted));
  }

  /**
   * Asks for `count` of `name`: one `get <count> <name>` where the server
   * reads the count, else one bare `get <name>` each.
   *
   * `ItemContainer.GetItemStacks` reads a leading count and takes that many
   * from a stack holding at least it, open or hidden (GreaterMUD source).
   * MajorMUD reads a count only for coins and answers `get 5 brass lamp` with
   * `Syntax: GET 5 {Currency}`, while each bare `get lamp` takes one (Ray's
   * log, 2026-11-27).
   */
  private take(
    name: string,
    reason: string,
    decision: DecisionKind,
    asked = name,
    count = 1,
    priority: Priority = 'probe'
  ): void {
    const key = asked.toLowerCase();
    if (this.attempted.has(key)) return;
    // One key per name and copy: two drops of gold in one round are one `get
    // gold`, gold and silver are two, and five lamps are five `get lamp`.
    const base = `${TAKE_KEY}${key}`;
    const gets = countedAsks(name, count, this.family());
    // Held until every `get` is answered: the same pile listed again between
    // two `You took` would ask for lamps already on the wire.
    this.attempted.set(key, gets.length);
    gets.forEach((words, copy) => {
      this.queue.enqueue({
        command: `get ${words}`,
        priority,
        coalesceKey: copy === 0 ? base : `${base}#${copy + 1}`,
        expiresAt: Date.now() + tuning().loot.expiresMs,
        reason,
        decision
      });
    });
  }
}
