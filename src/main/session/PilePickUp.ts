/**
 * Another character's death pile, picked up (Ray, 2026-12-31, after Soul
 * carried Rayzor's home twice): `get deathpile` takes what lies here of it,
 * and each `You took` and `You picked up` goes on that player's file
 * (`LootBook`) however it was asked for, so a pile spilled over several rooms
 * is one file. Whose it is comes from the saved list of a character played
 * here on the same realm (`shared/deathPile.ts`), in whose reach the room is;
 * with none, the command takes the whole floor and files it under nobody.
 */
import { DENOMINATIONS, type CharacterState } from '../../shared/character';
import { stockPlural } from '../../shared/coins';
import {
  owed,
  pileReaches,
  sameThing,
  type DeathPile,
  type PileItem,
  type Thing
} from '../../shared/deathPile';
import type { NoticeSink } from '../../shared/decisionSettings';
import { itemFigures, neverFound, type Counted, type HeldSource } from '../../shared/heldLoot';
import { countedLabel } from '../../shared/items';
import { lyingIn } from '../../shared/lying';
import { carriedCount } from '../../shared/supplies';
import { roomAddress } from '../../shared/world';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { onFloor, pileGets, type PileWords } from '../automation/pileGets';
import { thingsOf, type Loot, type LootBook } from './LootBook';
import { whoseLoot } from './returnAnswers';

/** A character with a death pile out. */
export interface Fallen {
  player: string;
  piles: readonly DeathPile[];
}

export interface PilePickUpParts {
  readonly book: LootBook;
  readonly state: () => CharacterState;
  readonly words: PileWords;
  readonly fallen: () => readonly Fallen[];
  readonly notice: NoticeSink;
}

/** What is wanted of one pile here, and whose it is: this character's own is taken and not filed. */
interface Wanted {
  owner: { player: string | null } | 'own';
  source: HeldSource;
  /** What is wanted of it, each entry's `left` still to take. */
  items: PileItem[];
}

/** The pick-up in one room: whose files it moved, and what the command asked for and has not had. */
interface PickUp {
  room: string | null;
  players: Set<string | null>;
  /** Null where nothing was asked for: said on leaving the room. */
  asked: Counted[] | null;
}

/** A death's list, told from every other. */
const deathKey = (pile: DeathPile): string => `death:${pile.at}`;

const thingOf = ({ name, coin }: PileItem): Thing =>
  coin === undefined ? { name } : { name, coin };

const totalLeft = (items: readonly PileItem[], thing: Counted): number =>
  items.filter((item) => sameThing(item, thing)).reduce((sum, item) => sum + item.left, 0);

/** The floor as a pile's entries: what a pile nobody's list names is taken to be. */
function floorEntries(state: CharacterState): PileItem[] {
  const items = lyingIn(state.room).map(({ pile, open, found }) => ({
    name: pile.name,
    count: open + found
  }));
  const coins = DENOMINATIONS.map((coin) => ({
    name: stockPlural(coin),
    coin,
    count: state.room.cash?.[coin] ?? 0
  }));
  return [...items, ...coins]
    .filter(({ count }) => count > 0)
    .map((entry) => ({ ...entry, left: entry.count }));
}

export class PilePickUp {
  /** The floor taken for nobody's list: which room, and what of it is not picked up yet. */
  private floor: { room: string | null; wanted: Wanted } | null = null;
  private now: PickUp | null = null;

  constructor(private readonly parts: PilePickUpParts) {}

  /** The files stay: a reconnect leaves what they list in the pack. */
  reset(): void {
    const missed = this.now?.asked ?? [];
    if (missed.length > 0) {
      const things = missed.map(countedLabel).join(', ');
      this.parts.notice(t('session.deathPile.lost', { things }));
    }
    this.floor = null;
    this.now = null;
  }

  /** What `get deathpile` sends, items before coins, and what it is doing said. */
  take(): string[] {
    const { words, notice } = this.parts;
    const state = this.parts.state();
    let piles = this.listed();
    if (piles.length === 0) {
      const wanted = this.floorHere(state);
      if (wanted === null) {
        notice(t('session.deathPile.nothing'));
        return [];
      }
      piles = [wanted];
    }
    const max = tuning().session.macroCommands;
    const gets: Array<{ command: string; thing: Counted }> = [];
    for (const { items } of piles) {
      for (const item of items) {
        const floor = onFloor(state, item);
        const before = gets.reduce(
          (sum, { thing }) => sum + (sameThing(thing, item) ? thing.count : 0),
          0
        );
        const count = Math.min(item.left, floor - before);
        if (count <= 0) continue;
        const asks = pileGets(item, count, floor, words);
        const each = { name: item.name, count: count / asks.length };
        const thing = item.coin === undefined ? each : { ...each, coin: item.coin };
        gets.push(...asks.map((ask) => ({ command: `get ${ask}`, thing })));
      }
    }
    const names = piles.map(({ owner }) =>
      owner === 'own' ? t('session.deathPile.own') : whoseLoot(owner.player)
    );
    const player = [...new Set(names)].join(', ');
    if (gets.length === 0) {
      notice(t('session.deathPile.noneHere', { player }));
      return [];
    }
    // `get platinum` took a fine platinum chain while one lay there (Soul, 2026-12-31).
    const ordered = [
      ...gets.filter(({ thing }) => thing.coin === undefined),
      ...gets.filter(({ thing }) => thing.coin !== undefined)
    ];
    const sent = ordered.slice(0, max);
    this.now = {
      room: this.room(),
      players: this.now?.players ?? new Set(),
      asked: sent.map(({ thing }) => ({ ...thing }))
    };
    const listed = piles.some(({ owner }) => owner === 'own' || owner.player !== null);
    notice(
      listed
        ? t('session.deathPile.taking', { player, count: sent.length })
        : t('session.deathPile.takingFloor', { count: sent.length })
    );
    if (ordered.length > max) {
      notice(t('session.deathPile.capped', { max, total: ordered.length }));
    }
    return sent.map(({ command }) => command);
  }

  /** A `You took` or `You picked up` with no corpse open: on the files of the piles here that want it. */
  took(loot: Omit<Loot, 'player'>): void {
    for (const thing of thingsOf(loot)) this.tookOne(thing);
  }

  /** The room's pick-up is said once what was asked for is in, or on leaving the room. */
  onPrompt(): void {
    const { now } = this;
    if (now === null) return;
    const left = now.room !== this.room();
    if (!left && (now.asked === null || now.asked.length > 0)) return;
    this.now = null;
    const missed = now.asked ?? [];
    if (missed.length > 0) {
      const things = missed.map(countedLabel).join(', ');
      this.parts.notice(t('session.deathPile.notTaken', { things }));
    }
    for (const player of now.players) this.report(player);
  }

  /** What the file holds against what the player had, and the words that give it back. */
  private report(player: string | null): void {
    const file = this.parts.book.file(player);
    if (file === undefined) return;
    const missing = neverFound(file).map(countedLabel).join(', ');
    const { notice } = this.parts;
    const said = { player: whoseLoot(player), ...itemFigures(file) };
    if (missing.length > 0) {
      const left = { ...said, things: missing };
      notice(
        said.had > 0
          ? t('session.deathPile.gotSome', left)
          : t('session.deathPile.gotCoinsSome', left)
      );
    } else {
      const things = file.items.map(({ name, got }) => countedLabel({ name, count: got }));
      notice(t('session.deathPile.gotAll', { player: said.player, things: things.join(', ') }));
    }
    notice(
      player === null
        ? t('session.deathPile.giveBackUnknown')
        : t('session.deathPile.giveBack', { player: player.toLowerCase() })
    );
  }

  private tookOne(thing: Counted): void {
    const asked = this.now?.asked?.find((each) => sameThing(each, thing));
    if (asked !== undefined) asked.count -= thing.count;
    if (this.now?.asked) this.now.asked = this.now.asked.filter((each) => each.count > 0);
    let { count } = thing;
    for (const { owner, source, items } of [...this.listed(), ...this.floorWanted()]) {
      // No more than the pile wants: the rest is this character's own.
      const share = Math.min(count, totalLeft(items, thing));
      if (share <= 0) continue;
      count -= share;
      if (owner !== 'own') this.file(owner.player, { ...thing, count: share }, source);
    }
  }

  private file(player: string | null, thing: Counted, source: HeldSource): void {
    const { book, notice } = this.parts;
    const { name, coin, count } = thing;
    notice(
      t('session.deathPile.filed', { player: whoseLoot(player), things: countedLabel(thing) }),
      'held-loot'
    );
    book.add(
      {
        player,
        coins: coin === undefined ? [] : [{ coin, count }],
        items: coin === undefined ? [{ name, count }] : []
      },
      source,
      () => book.held(player, thing) - this.carriedFor(player, thing)
    );
    if (player === null) this.offFloor(thing);
    this.now ??= { room: this.room(), players: new Set(), asked: null };
    this.now.players.add(player);
  }

  /** The floor the command took for nobody's list, while in its room. */
  private floorWanted(): Wanted[] {
    const { floor } = this;
    return floor === null || floor.room !== this.room() ? [] : [floor.wanted];
  }

  private offFloor(thing: Counted): void {
    if (this.floor === null) return;
    const { wanted } = this.floor;
    const items = wanted.items.map((item) =>
      sameThing(item, thing) ? { ...item, left: Math.max(0, item.left - thing.count) } : item
    );
    this.floor = { ...this.floor, wanted: { ...wanted, items } };
  }

  /** The saved lists in whose reach the room is, each with what is still wanted of it. */
  private listed(): Wanted[] {
    const { fallen } = this.parts;
    const state = this.parts.state();
    const here = roomAddress(state.room);
    const own = state.deathPiles
      .filter((pile) => pileReaches(pile, here))
      .map((pile): Wanted => ({
        owner: 'own',
        source: { key: deathKey(pile), had: [] },
        items: owed(pile)
      }));
    const others = fallen().flatMap(({ player, piles }) => {
      /*
       * What is carried for them, taken off one pile after another, since their
       * list shrinks only at the give. The piles out of reach first: a cloak
       * carried from one death is not the cloak lying here from the next.
       */
      const carried: Counted[] = [];
      const reached = piles.filter((pile) => pileReaches(pile, here));
      return [...piles.filter((pile) => !reached.includes(pile)), ...reached]
        .map((pile): Wanted => {
          const items = owed(pile).map((item) => {
            let held = carried.find((each) => sameThing(each, item));
            if (held === undefined) {
              held = { ...thingOf(item), count: this.carriedFor(player, item) };
              carried.push(held);
            }
            const less = Math.min(item.left, held.count);
            held.count -= less;
            return { ...item, left: item.left - less };
          });
          const had = owed(pile).map((item) => ({ ...thingOf(item), count: item.left }));
          return { owner: { player }, source: { key: deathKey(pile), had }, items };
        })
        .slice(piles.length - reached.length);
    });
    return [...own, ...others].filter(({ items }) => items.length > 0);
  }

  /** How many of `item` are carried for `player`: no more than the inventory still lists. */
  private carriedFor(player: string | null, item: Thing): number {
    const state = this.parts.state();
    const held = this.parts.book.held(player, item);
    if (item.coin !== undefined) return Math.min(held, state.inventory.coins[item.coin] ?? held);
    return state.inventory.listedAt === null
      ? held
      : Math.min(held, carriedCount(state, item.name));
  }

  /** The floor here as a pile of nobody's; the same one where the command is typed again in the room. */
  private floorHere(state: CharacterState): Wanted | null {
    const items = floorEntries(state);
    if (items.length === 0) return null;
    const room = this.room();
    const had = items.map((item) => ({ ...thingOf(item), count: item.left }));
    const source = { key: `floor:${room ?? ''}`, had };
    const wanted: Wanted = { owner: { player: null }, source, items };
    this.floor = { room, wanted };
    return wanted;
  }

  /** The room stood in: its place, or its name where the client could not place it. */
  private room(): string | null {
    const { room } = this.parts.state();
    return roomAddress(room) ?? room.name;
  }
}
