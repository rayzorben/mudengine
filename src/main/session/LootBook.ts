/**
 * The coins and items this character is carrying for other players, a file
 * per player: what `recover` took out of their corpse or `get deathpile` off
 * their pile, and no `give` has handed back yet. `RecoveredLoot` writes it
 * from the server's lines and `returnAnswers.ts` reads it for `return`. The
 * lists are the character's own state (`shared/heldLoot.ts`), kept in its
 * record, so a restart forgets nothing.
 */
import { DENOMINATIONS, type Denomination } from '../../shared/character';
import { stockPlural } from '../../shared/coins';
import type { Thing } from '../../shared/deathPile';
import {
  heldCount,
  heldFor,
  withHeld,
  withoutHeld,
  type Counted,
  type HeldLoot,
  type HeldLoots,
  type HeldSource
} from '../../shared/heldLoot';
import { playerKey } from '../../shared/players';

export interface LootCoins {
  coin: Denomination;
  count: number;
}

export interface LootItem {
  /** The item as `You took` spelled it. */
  name: string;
  count: number;
}

/** Some of what is carried for one player. */
export interface Loot {
  /** The player as the corpse named them, or null for a pile no saved list names. */
  player: string | null;
  coins: readonly LootCoins[];
  items: readonly LootItem[];
}

/** Where the lists are kept: the tracker's state, so the record and the cards have them. */
export interface LootStore {
  read(): HeldLoots;
  write(next: HeldLoots): void;
}

function shown({ player, items }: HeldLoot): Loot {
  const held = items.filter((entry) => entry.held > 0);
  return {
    player,
    coins: DENOMINATIONS.flatMap((coin) =>
      held.filter((entry) => entry.coin === coin).map((entry) => ({ coin, count: entry.held }))
    ),
    items: held
      .filter((entry) => entry.coin === undefined)
      .map((entry) => ({ name: entry.name, count: entry.held }))
  };
}

/** Coins and items as the lists count them. */
export function thingsOf({ coins, items }: Omit<Loot, 'player'>): Counted[] {
  return [...coins.map(({ coin, count }) => ({ name: stockPlural(coin), coin, count })), ...items];
}

export class LootBook {
  constructor(
    private readonly store: LootStore,
    private readonly now: () => number = () => Date.now()
  ) {}

  /** Everything carried, a player at a time. */
  all(): Loot[] {
    return this.store.read().map(shown);
  }

  /** The list filed under exactly this name, with what was never found. */
  file(player: string | null): HeldLoot | undefined {
    return heldFor(this.store.read(), player);
  }

  /** How many of `thing` are carried for `player`. */
  held(player: string | null, thing: Thing): number {
    return heldCount(this.store.read(), player, thing);
  }

  /** What is carried off a pile no saved list names. */
  unnamed(): Loot | null {
    const file = this.file(null);
    return file === undefined ? null : shown(file);
  }

  /**
   * What is carried for the player a typed name means: the name whole, or the
   * start of one name only, as the server reads a name. Several where it
   * starts more than one.
   */
  carriedFor(typed: string): Loot | { several: string[] } | null {
    const key = playerKey(typed);
    const exact = this.file(typed);
    if (exact !== undefined) return shown(exact);
    const starting = this.all().filter(
      ({ player }) => player !== null && playerKey(player).startsWith(key)
    );
    if (starting.length > 1) return { several: starting.flatMap(({ player }) => player ?? []) };
    return starting[0] ?? null;
  }

  /** Adds to a player's file, `source` and `lost` as `withHeld` reads them. */
  add(loot: Loot, source: HeldSource | null = null, lost?: (thing: Thing) => number): void {
    const { read, write } = this.store;
    write(withHeld(read(), loot.player, thingsOf(loot), this.now(), source, lost));
  }

  /** Takes coins and items off a player's file: `given`, or no longer carried. */
  forget(loot: Loot, given: boolean): void {
    const all = this.store.read();
    const next = withoutHeld(all, loot.player, thingsOf(loot), given);
    if (next !== all) this.store.write(next);
  }
}
