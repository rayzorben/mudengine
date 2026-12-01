/**
 * Picking the death pile back up (the user, 2026-12-01). A death on MajorMUD
 * writes what the character carried to `CharacterState.deathPiles`; this
 * takes each item and coin still out off the floor, as many as the list says,
 * in the room died in and in the rooms a full floor spills into
 * (the list's `reach`). When a room's pick-up is over it stamps the list and
 * says what is still missing. The crossing off is the tracker's
 * (`shared/deathPile.ts`, on `You took` and `You picked up`); the sweep of
 * the reach and the forgetting are `PileUpkeep`'s. See
 * `mudengine-automation` › *A death pile is a list, crossed off as it is
 * picked up*.
 */
import type { CommandQueue } from './CommandQueue';
import type { SessionModule } from './Module';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { isPrompt, type Block } from '../../shared/blocks';
import type { CharacterState, Denomination } from '../../shared/character';
import type { MovementConfig } from '../../shared/config';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import {
  owed,
  pileReaches,
  pileRoom,
  type DeathPile as Pile,
  type PileItem
} from '../../shared/deathPile';
import { sameItem } from '../../shared/items';
import { countedAsks, type RealmFamily } from '../../shared/realm';
import type { RoomId } from '../../shared/world';
import { listedEntries as listed } from './PileUpkeep';

export interface PilePlanner {
  /** Where the character stands, or null while unplaced. */
  here(): RoomId | null;
  /** A fight here, or one about to open: a `get` waits it out. */
  fighting(): boolean;
  /** Another pick-up has this floor (the gear recovery's, the loot's): this one waits for it. */
  busy(): boolean;
  /** The server's family, for whether it reads a count in front of an item's name. */
  family(): RealmFamily | null;
  /** The word that picks a coin up on this realm. */
  coinWord(coin: Denomination): string;
}

/** What this asks of the state's owner; the crossing off is not one of them. */
export interface PileWrites {
  /** The pick-up at this death's pile was over at `at`. */
  acquired(death: number, at: number): void;
}

export interface PileEvents {
  notice?: NoticeSink;
}

const TAKE: DecisionKind = 'death-pile-take';
const KEY = 'pile:';

/** One entry asked for in the room stood in: whose list, which entry, and what `left` must fall to. */
interface Ask {
  death: number;
  entry: string;
  until: number;
}

/** The room stood in, since when, what has been asked for in it, and whether its listing is whole. */
interface Visit {
  room: RoomId;
  enteredAt: number;
  asks: Map<string, Ask>;
  /** The asks no report has covered yet, and when the last went out. */
  open: Set<string>;
  askedAt: number;
  /** A prompt has come since the room was entered, so its floor has been listed. */
  prompted: boolean;
}

/** An entry's name within its list: a coin by its denomination, an item by its bare spelling. */
const entryOf = (item: PileItem): string =>
  item.coin === undefined ? `item:${item.name.toLowerCase()}` : `coin:${item.coin}`;

/** How many of an entry the floor here lists, in the open or turned up by a search. */
function onFloor(state: CharacterState, item: PileItem): number {
  if (item.coin !== undefined) return state.room.cash?.[item.coin] ?? 0;
  return [...state.room.items, ...state.room.hidden]
    .filter((floor) => sameItem(floor.name, item.name))
    .reduce((sum, floor) => sum + (floor.count ?? 1), 0);
}

export class DeathPile implements SessionModule {
  private visit: Visit | null = null;
  /** What was last said of each death's list, so a room that changes nothing says nothing. */
  private readonly said = new Map<number, string>();
  /** Each list's room as last seen, for the sentence said once the list is gone. */
  private readonly rooms = new Map<number, string>();

  constructor(
    private config: MovementConfig,
    private enabled: boolean,
    private readonly queue: CommandQueue,
    private readonly planner: PilePlanner,
    private readonly writes: PileWrites,
    private readonly character: () => CharacterState,
    private readonly events: PileEvents = {},
    private readonly now: () => number = () => Date.now()
  ) {}

  /** Switched off, what is still queued is taken back: the lists stay. */
  configure(config: MovementConfig, enabled: boolean): void {
    this.config = config;
    this.enabled = enabled;
    if (!this.on) this.takeBack();
  }

  reset(): void {
    this.takeBack();
    this.visit = null;
    this.said.clear();
    this.rooms.clear();
  }

  /** A prompt closes the room's listing and may be all that answers a refused `get`. */
  onBlock(block: Block): void {
    if (!isPrompt(block.type) || this.visit === null) return;
    this.visit.prompted = true;
    this.onCharacter(this.character());
  }

  onCharacter(state: CharacterState): void {
    if (state.phase !== 'in-game') return;
    const here = this.planner.here();
    if (here === null) return;
    // Kept with no list open too: a death is told from a return by when the room was entered.
    if (this.visit?.room !== here) {
      // Left with asks unanswered: what the last room gave is all it will give.
      if (this.visit !== null) this.conclude(this.visit, state);
      this.takeBack();
      const fresh = { asks: new Map<string, Ask>(), open: new Set<string>(), askedAt: 0 };
      this.visit = { room: here, enteredAt: this.now(), prompted: false, ...fresh };
    }
    const visit = this.visit;
    if (!this.on || state.mortallyWounded) return;
    /*
     * A death leaves the state in the room died in until the temple's room
     * is read, with prompts between (Rayzor, 2026-12-01: a heal landed on the
     * line after `You have been killed!`). That room was entered before the
     * death, so its list is not in reach until the character comes back.
     */
    const near = state.deathPiles.filter(
      (pile) => pile.at < visit.enteredAt && pileReaches(pile, here)
    );
    for (const pile of near) this.rooms.set(pile.at, pile.name ?? pileRoom(pile));
    if (!this.planner.fighting() && !this.planner.busy()) this.take(visit, near, state);
    this.settle(visit, near, state);
  }

  private get on(): boolean {
    return this.enabled && this.config.takeDeathPile;
  }

  private takeBack(): void {
    this.queue.cancel((intent) => intent.coalesceKey?.startsWith(KEY) === true);
  }

  /** A `get` for each entry a list in reach is owed and this floor lists, once a visit. */
  private take(visit: Visit, near: readonly Pile[], state: CharacterState): void {
    const taking: Array<{ name: string; left: number }> = [];
    const expiresAt = this.now() + tuning().deathPile.expiresMs;
    for (const pile of near) {
      for (const item of owed(pile)) {
        const key = `${pile.at}:${entryOf(item)}`;
        const floor = onFloor(state, item);
        const count = Math.min(item.left, floor);
        if (count === 0 || visit.asks.has(key)) continue;
        visit.asks.set(key, { death: pile.at, entry: entryOf(item), until: item.left - count });
        visit.open.add(key);
        taking.push({ name: item.name, left: count });
        this.gets(item, count, floor).forEach((words, copy) => {
          this.queue.enqueue({
            command: `get ${words}`,
            priority: 'probe',
            coalesceKey: `${KEY}${key}#${copy}`,
            expiresAt,
            reason: t('automation.deathPile.reasonTaking', { item: item.name }),
            decision: TAKE
          });
        });
      }
    }
    if (taking.length === 0) return;
    visit.askedAt = this.now();
    this.events.notice?.(t('automation.deathPile.taking', { items: listed(taking) }), TAKE);
  }

  /**
   * What follows `get` for `count` of an entry. A coin's bare word takes the
   * whole pile (`AutoLoot`), so the count goes in front only where the floor
   * holds more than the list is owed: `Syntax: GET 5 {Currency}`.
   */
  private gets(item: PileItem, count: number, floor: number): string[] {
    if (item.coin === undefined) return countedAsks(item.name, count, this.planner.family());
    const word = this.planner.coinWord(item.coin);
    return [floor > count ? `${count} ${word}` : word];
  }

  /**
   * The pick-up here is over once each ask is answered or `collectMs` has
   * gone, and at the death's own room with nothing of the list on its floor
   * once the floor has been listed.
   */
  private settle(visit: Visit, near: readonly Pile[], state: CharacterState): void {
    if (visit.open.size > 0) {
      const waiting = [...visit.open].some((key) => {
        const ask = visit.asks.get(key);
        const item = state.deathPiles
          .find((pile) => pile.at === ask?.death)
          ?.items.find((held) => entryOf(held) === ask?.entry);
        return item !== undefined && ask !== undefined && item.left > ask.until;
      });
      if (!waiting || this.now() - visit.askedAt >= tuning().deathPile.collectMs) {
        this.conclude(visit, state);
      }
      return;
    }
    if (!visit.prompted || visit.asks.size > 0) return;
    for (const pile of near) {
      if (pile.acquiredAt !== null || pileRoom(pile) !== visit.room) continue;
      // Something of it lies here unasked for: a fight or another pick-up holds the `get`.
      if (owed(pile).some((item) => onFloor(state, item) > 0)) continue;
      // Nothing asked and the list still open: someone else has been through the pile.
      this.report(pile.at, state);
    }
  }

  /** Every ask not yet reported on is: its list's pick-up is stamped and what it still lacks said. */
  private conclude(visit: Visit, state: CharacterState): void {
    const deaths = new Set([...visit.open].map((key) => visit.asks.get(key)?.death));
    visit.open.clear();
    for (const death of deaths) if (death !== undefined) this.report(death, state);
  }

  private report(death: number, state: CharacterState): void {
    this.writes.acquired(death, this.now());
    const pile = state.deathPiles.find((held) => held.at === death);
    const missing = pile === undefined ? '' : listed(owed(pile));
    if (this.said.get(death) === missing) return;
    this.said.set(death, missing);
    const room = this.rooms.get(death) ?? '';
    const hours = tuning().deathPile.forgetHours;
    this.events.notice?.(
      missing.length === 0
        ? t('automation.deathPile.allBack', { room })
        : t('automation.deathPile.missing', { room, items: missing, hours }),
      TAKE
    );
  }
}
