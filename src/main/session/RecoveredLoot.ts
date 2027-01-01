/**
 * What is taken out of another player's corpse, or off their death pile,
 * remembered until it is given back. `recover` with a password empties a
 * friend's corpse into this pack (`RecoverCommand.cs`): every coin and item
 * between `You begin to pick through the corpse of <player>...` and the end
 * line goes on that player's file (`LootBook`). MajorMUD leaves no corpse:
 * there `get deathpile` takes the pile (`PilePickUp`). A give of the same
 * coin or item takes it off again, typed by hand or sent by `return`, whose
 * gives go out here a prompt at a time (`returnAnswers.ts`). The character's
 * own corpse and pile are not filed: that is its own gear coming back.
 */
import { isPrompt, type Block } from '../../shared/blocks';
import { coinNamed, type CharacterState } from '../../shared/character';
import type { CoinReader } from '../../shared/coins';
import type { NoticeSink } from '../../shared/decisionSettings';
import { sameThing } from '../../shared/deathPile';
import { neverFound } from '../../shared/heldLoot';
import { countedLabel } from '../../shared/items';
import { isOwnName, playerKey } from '../../shared/players';
import type { ReturnCommand } from '../../shared/returnCommand';
import { t } from '../app/i18n';
import type { CommandQueue } from '../automation/CommandQueue';
import type { SessionModule } from '../automation/Module';
import type { CountingRealm } from '../automation/repeatCounted';
import type { CharacterTracker } from '../parse/CharacterTracker';
import { LootBook, type Loot, type LootCoins, type LootItem } from './LootBook';
import { cancelKeyed, sayRestRefused } from './macros';
import { PilePickUp, type Fallen } from './PilePickUp';
import {
  answerReturn,
  lootListed,
  whoseLoot,
  type CoinName,
  type ReturnGive
} from './returnAnswers';

export type { Fallen } from './PilePickUp';

export interface RecoveredLootParts {
  readonly tracker: Pick<CharacterTracker, 'current' | 'amendLeftBehind'>;
  /** The realm's coin words and its server, read at each use: a reload may rename the coins. */
  readonly vocabulary: CountingRealm & { readonly coins: Pick<CoinReader, 'plural' | 'word'> };
  /** The character pushed to the windows again, after a write here moved it. */
  readonly publish: () => void;
  /** The other characters played here on this realm, with their death piles. */
  readonly fallen?: () => readonly Fallen[];
}

function numberOf(text: string | undefined): number {
  const count = Number(text ?? '1');
  return Number.isInteger(count) && count > 0 ? count : 1;
}

/** Whether a file holds any of what `loot` names. */
const holds = (book: LootBook, player: string | null, { coins, items }: Loot): boolean =>
  coins.some(({ coin }) => book.held(player, { name: coin, coin }) > 0) ||
  items.some((item) => book.held(player, item) > 0);

export class RecoveredLoot implements SessionModule {
  private readonly book: LootBook;
  private readonly pile: PilePickUp;
  /** The corpse being picked through now, and whether it has given anything up yet. */
  private open: { player: string; filed: boolean } | null = null;
  /**
   * The gives of a `return` on the wire, oldest first, each until the next
   * prompt: the server answers a command and then prompts, so a give still
   * here is one a `You don't have ... to give!` can be about. A prompt for
   * something else takes one off early, and then its refusal forgets nothing.
   */
  private unanswered: ReturnGive[] = [];
  private runs = 0;

  constructor(
    private readonly queue: Pick<CommandQueue, 'enqueue' | 'cancel' | 'holding'>,
    private readonly parts: RecoveredLootParts,
    private readonly notice: NoticeSink
  ) {
    const { tracker, vocabulary, publish, fallen = () => [] } = parts;
    this.book = new LootBook({
      read: () => tracker.current.heldLoot,
      write: (heldLoot) => {
        if (tracker.amendLeftBehind((held) => ({ ...held, heldLoot }))) publish();
      }
    });
    const words = {
      family: () => vocabulary.family,
      coinWord: this.coinWord
    };
    this.pile = new PilePickUp({ book: this.book, state: this.state, words, fallen, notice });
  }

  private readonly state = (): CharacterState => this.parts.tracker.current;

  /** `get deathpile`: the commands that take what lies here of another character's pile. */
  takePile(): string[] {
    return this.pile.take();
  }

  private readonly coinName: CoinName = (coin) => this.parts.vocabulary.coins.plural(coin);
  private readonly coinWord: CoinName = (coin) => this.parts.vocabulary.coins.word(coin);

  /**
   * A recover or a `return` cut off by the connection is closed. The files
   * are kept: a reconnect leaves what they list in the pack, still to be
   * given back.
   */
  reset(): void {
    this.open = null;
    this.unanswered = [];
    this.pile.reset();
  }

  /** One `return`: its notices said, and its gives queued as the player's own typed commands. */
  answer(command: ReturnCommand): void {
    const { book, state, coinName, coinWord, notice, queue } = this;
    const { family } = this.parts.vocabulary;
    const gives = answerReturn(command, { book, state, coinName, coinWord, family, notice });
    const player = gives[0]?.to;
    if (player === undefined) return;
    /*
     * `return` typed again for the same player starts over, and never gives
     * twice: the file only shrinks at each `You give`, so a second give of
     * the same thing would come out of the character's own purse. What the
     * last one still has waiting goes, and a give on the wire is left out.
     */
    const key = `return:${playerKey(player)}:`;
    cancelKeyed(key, queue);
    const onTheWire = this.unanswered.map((give) => give.command);
    this.runs += 1;
    for (const [index, give] of gives.entries()) {
      const sent = onTheWire.indexOf(give.command);
      if (sent >= 0) {
        onTheWire.splice(sent, 1);
        continue;
      }
      const taken = queue.enqueue({
        command: give.command,
        priority: 'user',
        typed: true,
        // Unique per give: two of them never stand for one.
        coalesceKey: `${key}${this.runs}:${index}`,
        reason: t('session.return.reason', { player }),
        onSent: () => this.unanswered.push(give)
      });
      if (taken) continue;
      // A refusal takes the rest with it, said once, as a macro's does.
      cancelKeyed(key, queue);
      return sayRestRefused(give.command, queue, notice);
    }
  }

  onBlock(block: Block): void {
    const g = block.groups;
    const { notice } = this;
    if (isPrompt(block.type)) {
      this.unanswered.shift();
      this.pile.onPrompt();
      return;
    }
    switch (block.type) {
      case 'user-picks-through-corpse': {
        const player = g['player'] ?? '';
        const self = this.state().name;
        // A name not read yet may be this corpse's: nothing is filed for it.
        const others = player.length > 0 && self !== null && !isOwnName(self, player);
        this.open = others ? { player, filed: false } : null;
        return;
      }
      case 'user-gets-coins': {
        const coin = coinNamed(g['coin'] ?? '');
        if (coin !== undefined) this.file([{ coin, count: numberOf(g['count']) }], []);
        return;
      }
      case 'player-gets': {
        const name = g['item'];
        // Another player's `picks up` carries their name; this character's `You took` none.
        if (g['player'] !== undefined || name === undefined) return;
        this.file([], [{ name, count: numberOf(g['count']) }]);
        return;
      }
      case 'user-recovers-corpse': {
        const done = this.open;
        this.open = null;
        if (done?.filed !== true) return;
        const { player } = done;
        return notice(t('session.return.filed', { player, word: player.toLowerCase() }));
      }
      case 'user-gives': {
        // The server prints the name it matched, which may be more than the corpse's one word.
        const to = (g['target'] ?? '').trim().split(/\s+/)[0] ?? '';
        const count = numberOf(g['count']);
        const coin = g['coin'] === undefined ? undefined : coinNamed(g['coin']);
        this.gaveBack(to, {
          player: null,
          coins: coin === undefined ? [] : [{ coin, count }],
          items: g['item'] === undefined ? [] : [{ name: g['item'], count }]
        });
        return;
      }
      case 'user-gives-nothing': {
        const what = (g['what'] ?? '').trim().toLowerCase();
        // Left for its prompt to take off, and read once.
        const at = this.unanswered.findIndex((give) => give.words.includes(what));
        const refused = this.unanswered[at];
        if (refused === undefined) return;
        this.unanswered[at] = { ...refused, words: [] };
        this.book.forget(refused.loot, false);
        const things = lootListed(refused.loot, this.coinName);
        return notice(t('session.return.refused', { player: refused.to, things }));
      }
      default:
        return;
    }
  }

  /**
   * A give of `loot` to `to`: off the file the `return` on the wire took it
   * from, else that player's own, else the pile no saved list names.
   */
  private gaveBack(to: string, loot: Loot): void {
    const { book, notice } = this;
    const sent = this.unanswered.find(
      (give) =>
        playerKey(to).startsWith(playerKey(give.to)) &&
        (give.loot.items.some((item) => loot.items.some((each) => sameThing(each, item))) ||
          give.loot.coins.some(({ coin }) => loot.coins.some((each) => each.coin === coin)))
    );
    const files = [...(sent === undefined ? [] : [sent.loot.player]), to, null];
    const player = files.find((each) => holds(book, each, loot));
    if (player === undefined) return;
    const before = book.file(player);
    const things = lootListed(loot, this.coinName);
    notice(t('session.return.gave', { player: whoseLoot(player), things, to }), 'held-loot');
    book.forget({ ...loot, player }, true);
    if (before === undefined || book.file(player) !== undefined) return;
    notice(t('session.return.returned', { player: whoseLoot(player), to }));
    const missing = neverFound(before);
    if (missing.length === 0) return;
    const absent = missing.map(countedLabel).join(', ');
    notice(t('session.return.neverFound', { player: whoseLoot(player), things: absent }));
  }

  /** Onto the file of the corpse being picked through, or of the pile it came off. */
  private file(coins: readonly LootCoins[], items: readonly LootItem[]): void {
    if (this.open === null) return this.pile.took({ coins, items });
    this.open.filed = true;
    this.book.add({ player: this.open.player, coins, items });
  }
}
