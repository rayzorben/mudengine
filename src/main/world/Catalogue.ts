/**
 * The realm's reference data — monsters, items, shops, spells, races and
 * classes — read out of a realm file's header once: the rows are never
 * written after, and four indexes derived from them are built on first ask.
 *
 * Carved out of `WorldGraph` (todo 711), which reads this first, its rooms
 * second and the router over both, and keeps a one-line delegation per
 * accessor. No room table lives here: a room is only ever handed in, and what
 * is read is its own columns; a join that has to find a room is the graph's.
 * See `mudengine-world` › *The catalogue is its own unit*.
 */
import { tuning } from '../app/tuning';
import { spellElementOf } from '../../shared/spellDamage';
import { natureOf } from '../../shared/spellReach';
import { mageryRefusal, taughtBy } from '../../shared/learning';
import {
  mobKey,
  NO_LOOKUP,
  parseLair,
  hazardFor,
  shopKind,
  type ItemHandover,
  hazardHas,
  hazardStoppers,
  outrightStoppers,
  type HazardReach,
  type LevelBand,
  type MobAttack,
  type MobCast,
  type MobProfile,
  type MobRowChoice,
  type RoomId,
  type ShopKind,
  type SpellHazard,
  type SpellScrollRow,
  type WorldClass,
  type WorldItem,
  type WorldLair,
  type WorldLookup,
  type WorldMob,
  type WorldMobRow,
  type MobAsk,
  type WorldNames,
  type WorldRace,
  type WorldRoom,
  type WorldShop,
  type WorldShopItem,
  type WorldSpell,
  asScriptDraw,
  asScriptLines,
  sells
} from '../../shared/world';
import type { TrainerRow } from '../../shared/training';
import { spellServes, type SpellServes } from '../../shared/spellcraft';
import { spellOptionOf } from '../../shared/spellOption';
import {
  ARMOUR_TYPE,
  WEAPON_CLASS,
  WEAPON_TYPE,
  WEAPON_WORN,
  WORN_SLOT,
  wornCodeOf,
  bareName,
  itemInvocation,
  itemKind
} from '../../shared/items';
import {
  ABILITY_REFERS,
  emptyReferredNames,
  HAZARD_ABILITY,
  NO_ATTACK_IF_ITEM_ABILITY,
  abilityValues,
  type ReferredNames,
  type ReferredTable
} from '../../shared/abilities';
import {
  avoidOf,
  dispositionFromCode,
  mobNameCandidates,
  shareOfRows,
  type AlignmentCost
} from '../../shared/mobs';
import {
  counterPriceInCopper,
  currencyOfCode,
  coinMaximaOf,
  type CoinMaxima
} from '../../shared/coins';
import { respawnSeconds } from '../../shared/hunting';
import { builtEffects } from './hazardReach';
import type { ItemEntity, ItemUseRules, MobEntity, NpcEntity } from '../../shared/entities';
import { restrictionsOf } from '../../shared/gear';
import { DENOMINATIONS, type AttributeSpans, type Denomination } from '../../shared/character';
import type { SpellOption } from '../../shared/ipc';
import type { RealmFamily } from '../../shared/realm';
import type { RealmHeader } from './realmHeader';
import { spellWordsOf, type SpellWords } from './spellWords';
import { castBy, picksRead, NO_SUPPLY, readSupply, type WorldSupply } from './supply';
import { fightSpells } from '../../shared/summons';
import { hasOwnClock } from '../../shared/mobFind';
import { hitSpellsOf } from '../../shared/hitSpells';
import { hazardWarded, wardedFrom, type SpellWard } from '../../shared/spellWard';
import { asGates, type GateFacts } from '../../shared/gates';

export class Catalogue {
  /**
   * The catalogue a realm file's header states, each table read by its
   * loader in the order they depend on — a shop names items, so items first.
   * The rows are never written after; `droppers`, `summoners`, `stockists`
   * and `messageRows` are derived from them on first ask. `NO_HEADER`
   * states nothing, which every accessor answers as *the realm does not say*;
   * the header's own `v` is what the loaders' format gates read.
   */
  static read(header: RealmHeader): Catalogue {
    const version = header.v;
    const catalogue = new Catalogue();
    catalogue.loadMobs(header['mobs'], version);
    // Only present from v2 on; an older realm file simply names no items.
    catalogue.loadItems(header['items'], version);
    // Both only from v4 on; an older realm names no shops and no spells,
    // and every consumer already has to answer "the realm does not say".
    catalogue.loadShops(header['shops']);
    catalogue.loadSpells(header['spells']);
    // v10. A realm converted by an older build names no races or classes,
    // and every consumer already answers "the realm does not say".
    catalogue.loadRaces(header['races']);
    catalogue.loadClasses(header['classes']);
    catalogue.itemNames = (Array.isArray(header['itemNames']) ? header['itemNames'] : [])
      .map((name) => String(name).trim().toLowerCase())
      .filter((name) => name.length > 0);
    // v56. An older file states no supply, so nothing is rated and nobody is summoned.
    catalogue.supplied = readSupply(header['supply']);
    return catalogue;
  }

  private constructor() {}

  // ---------------------------------------------------------------------
  // Items
  // ---------------------------------------------------------------------

  /** Items some exit requires, by number. Only those; see `build-world.mjs`. */
  private readonly items = new Map<number, WorldItem>();
  /**
   * The same items by name, lower-cased.
   *
   * A second index rather than a scan: the Carrying card asks about every item
   * a character holds each time the listing changes, and a linear search over
   * 1,650 items per item is the shape of thing this whole layer exists to avoid
   * (docs/legacy-assessment.md §5: the CoffeeScript engine ran a query per
   * line, on the main thread). First name wins, because the realm has a handful
   * of duplicates and the earlier row is the one the shops reference.
   */
  private readonly itemsByName = new Map<string, WorldItem>();
  /**
   * Every row a name belongs to, where `itemsByName` keeps only the first.
   *
   * Two indexes on one column because they answer two questions: *what is this
   * thing called `moonstone`* wants one row to describe and takes the first,
   * while *is the thing this exit demands in the pack* has to know that
   * `moonstone` is two rows and therefore says nothing about either. Collapsing
   * the second onto the first would have opened a gate on a name.
   */
  private readonly itemRowsByName = new Map<string, number[]>();
  /**
   * The items whose use casts a spell, by the spell — `Items.Abil-n = CastsSp`
   * the other way round. A room spell's script names the spell that stops it
   * (`failspell 711`), and this is how a plan gets from that to the waterskin.
   */
  private readonly grants = new Map<number, WorldItem[]>();
  /**
   * Every item name the realm has, for recognising one in a line of text.
   * Empty before v11, where the console recognised only the ~100 items some
   * exit needs and whatever the shops stock.
   */
  private itemNames: string[] = [];

  /** The item index out of the header, with the indexes by name and by the spell a use casts. */
  private loadItems(raw: unknown, version: number): void {
    for (const entry of Array.isArray(raw) ? raw : []) {
      if (typeof entry !== 'object' || entry === null) continue;
      const record = entry as Record<string, unknown>;
      const id = Number(record['id']);
      if (!Number.isInteger(id)) continue;
      const item: WorldItem = { id, name: String(record['n'] ?? '') };
      if (Array.isArray(record['shops'])) item.shops = record['shops'].map(String);
      if (Array.isArray(record['mobs'])) item.mobs = record['mobs'].map(String);
      // Format 39. Absent before it, and absent for the great majority
      // after — a script hands over 46 of the stock realm's items.
      const from = readHandovers(record['from']);
      if (from.length > 0) item.from = from;
      // Where using it puts you — format 40, and a way into somewhere the
      // router walks. A handful of items per realm.
      const lands = String(record['lands'] ?? '').trim();
      if (lands.length > 0) item.lands = lands as RoomId;
      // And where using it works — format 41. Absent is *wherever you
      // stand*; a pre-41 file says nothing, which reads the same and is
      // the shape format 40 shipped.
      const landsFrom = record['landsFrom'];
      if (Array.isArray(landsFrom)) {
        const where = landsFrom
          .filter((at): at is string => typeof at === 'string' && at.length > 0)
          .map((at) => at as RoomId);
        if (where.length > 0) item.usableIn = where;
      }
      // What a use takes from cash on hand — format 59.
      const fare = Number(record['fare']);
      if (Number.isFinite(fare) && fare > 0) item.fare = fare;
      // Zero is worth nothing (format 64), and an older file never wrote one.
      const price = Number(record['price'] ?? NaN);
      if (Number.isFinite(price) && price >= 0) item.price = price;
      // Format 47: absent is copper, and before it the coin is unknown.
      if (version >= CURRENCY_SINCE) {
        const currency = currencyOfCode(Number(record['cur'] ?? 0));
        if (currency !== null) item.currency = currency;
      }
      const encumbrance = Number(record['enc']);
      if (Number.isFinite(encumbrance) && encumbrance > 0) item.encumbrance = encumbrance;
      /*
       * What it does — format 12, and read *before* the kind rather than
       * inside it.
       *
       * `readItemKind` returns early when the record states no `ItemType`,
       * and the effect pairs used to be read after that gate — so an item
       * with effects and no kind lost every one of them, silently. No item
       * on the shipped realm is in that state, which is exactly why it
       * would not have been noticed: a derivative omitting the column
       * would have dropped the lot with nothing to say so.
       */
      const abilities = readAbilities(record);
      if (abilities.length > 0) item.abilities = abilities;
      /*
       * Who may use it — format 15, and outside `readItemKind` for the
       * same reason the pairs above are: that function returns early on a
       * record with no `ItemType`, and a restriction lost silently is a
       * button the card offers and the server refuses.
       */
      const classes = readIdList(record['cls']);
      if (classes.length > 0) item.classes = classes;
      const races = readIdList(record['race']);
      if (races.length > 0) item.races = races;
      const negates = readIdList(record['neg']);
      if (negates.length > 0) item.negates = negates;
      const minLevel = Number(record['lvl']);
      if (Number.isInteger(minLevel) && minLevel > 0) item.minLevel = minLevel;
      /*
       * Format 18. Only the refusals are on disk, so absent is the
       * permissive answer — a derivative realm without the columns must
       * not have its looting and dropping switched off by this client's
       * ignorance of them.
       */
      if (record['ngt'] === 1) item.gettable = false;
      if (record['ndr'] === 1) item.notDroppable = true;
      const limit = Number(record['lim']);
      if (Number.isInteger(limit) && limit > 0) item.limit = limit;
      readItemKind(record, item);
      this.items.set(id, item);
      for (const [ability, spell] of item.abilities ?? []) {
        if (ability !== HAZARD_ABILITY.castsSpell || spell <= 0) continue;
        const holders = this.grants.get(spell);
        if (holders === undefined) this.grants.set(spell, [item]);
        else if (!holders.includes(item)) holders.push(item);
      }
      const key = item.name.trim().toLowerCase();
      if (key.length > 0) {
        if (!this.itemsByName.has(key)) this.itemsByName.set(key, item);
        const rows = this.itemRowsByName.get(key);
        if (rows) rows.push(id);
        else this.itemRowsByName.set(key, [id]);
      }
    }
  }

  /**
   * The `Items` row ids a pack holds, for the two exits that ask *is this
   * thing carried* — a `Key:` lock and an `Item:` gate.
   *
   * Takes the names rather than the pack, because the server prints a
   * character's belongings as two listings — `You are carrying …` and `You
   * have the following keys: bone key.` — which land in two fields, and the
   * question is asked of both at once.
   *
   * The join runs name-to-id and refuses where the name is shared. Twenty of
   * the shipped realm's 1,915 item names belong to two or more rows and four
   * of those are keys (`iron key` is three), so a listing naming one says
   * which *kind* of thing is in the pack and not which row — and a door opened
   * on a coin toss is the confidently wrong answer the router refuses
   * everywhere else. Every one of the 26 items the shipped realm gates an exit
   * on has a name of its own, so the refusal costs nothing that is asked for.
   *
   * `bareName` first, because the listing marks what it prints —
   * `katana (Weapon Hand)`, `torch (Readied/79)` — and the realm's row is
   * called `katana`. It lower-cases as it goes, which is the spelling both
   * indexes are keyed on.
   */
  itemIdsCarried(items: readonly { name: string }[]): number[] {
    const ids: number[] = [];
    for (const item of items) {
      const id = this.itemIdNamed(item.name);
      if (id === null) continue;
      if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  }

  /**
   * The one `Items` row a name can only mean, or null.
   *
   * The whole of the ambiguity rule above, in one place, because two things
   * now ask it: what the pack holds, and what is lying on the floor of the
   * room a keyed door leads out of. Asked twice with two spellings of the rule
   * is the "two halves of one gate" failure, and here the halves would have
   * been *is this the key* and *may I pick this key up*.
   *
   * **A plural is undone only where the index confirms it.** A counted key
   * entry is pluralised on some realms and not on others — `2 black star keys`
   * and `2 golden idols` in captures/002 and /038 against the row names
   * `black star key` and `golden idol`, and a plain `2 bone key` on the wire
   * that reported this (2026-09-06). The count comes off in the parse
   * (`countedName`); the `s` cannot, because nothing there can tell this
   * realm's plural from an item whose name simply ends in one — `padded
   * gloves`, `rigid leather pants`, `spiked leather boots` are all real rows.
   * Here the realm can be asked, so the trailing `s` is dropped **only** when
   * the shorter name is itself a row the index holds unambiguously. That is a
   * confirmation, not the guess `lost()` makes for want of an index.
   */
  itemIdNamed(name: string): number | null {
    for (const key of spellingsOf(bareName(name))) {
      const row = this.oneRowNamed(key);
      if (row !== null) return row;
    }
    return null;
  }

  /**
   * What a listed pack holds: the rows its names settle (`itemIdsCarried`)
   * and the rows a shared name may be (`itemIdsMaybeCarried`), for
   * `Inventory.rows` and `Inventory.maybeRows`.
   */
  packRows(items: readonly { name: string }[]): { rows: number[]; maybeRows: number[] } {
    return { rows: this.itemIdsCarried(items), maybeRows: this.itemIdsMaybeCarried(items) };
  }

  /**
   * The rows a carried name may be where it is not one row: the candidates
   * `itemIdsCarried` refuses to pick between, kept so a door whose key is one
   * of them is tried. `iron key` on a character's ring walled Marble Passage
   * (2026-12-13): the troll's key shares its name with two inquisitors'.
   */
  itemIdsMaybeCarried(items: readonly { name: string }[]): number[] {
    const ids: number[] = [];
    for (const item of items) {
      if (this.itemIdNamed(item.name) !== null) continue;
      const key = spellingsOf(bareName(item.name)).find((k) => this.itemRowsByName.has(k));
      const shared = key === undefined ? [] : this.itemRowsByName.get(key)!;
      for (const id of this.holdableAmong(shared)) if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  }

  /** One row for this exact spelling, or null for absent and for shared. */
  private oneRowNamed(key: string): number | null {
    const rows = this.itemRowsByName.get(key);
    // Absent is a name the realm cannot place; more than one is a name that
    // does not say which row. Both are *nobody has said*, not *not carried*.
    if (rows === undefined) return null;
    if (rows.length === 1) return rows[0]!;
    /*
     * Among several, a row the realm offers no way to hold is never the one
     * held: not gettable, and nothing sells, drops or hands it over. Format 42
     * named the furniture and gave `silver box` — the Guildmaster's handover —
     * a fixed twin. Only among several: `acid gland` is `Gettable` 0 and a
     * script hands it over, so the flag alone says nothing about a pack.
     */
    const holdable = this.holdableAmong(rows);
    return holdable.length === 1 ? holdable[0]! : null;
  }

  /** The rows among these the realm offers some way to be holding. */
  private holdableAmong(rows: readonly number[]): number[] {
    return rows.filter((id) => this.holdable(id));
  }

  /** Whether the realm offers any way to be holding this row. See `oneRowNamed`. */
  private holdable(id: number): boolean {
    return offersHolding(this.items.get(id), () => this.stockedBy(id).length > 0);
  }

  /**
   * What the realm knows about items with these names, keyed by the name asked
   * for.
   *
   * By *name*, because a name is all the wire ever gives: an `i` listing writes
   * `padded boots (Feet)` and nothing in it carries the realm's item number.
   * The stripping is the caller's — `sameItem`'s rule, which takes a trailing
   * parenthesised group off — so this only lower-cases and trims.
   *
   * A name the index does not have is simply absent from the result rather than
   * present and empty. About 1,650 of the realm's items are named here — every
   * one some exit demands and every one a shop stocks — which covers gear and
   * does not cover everything a monster drops. Saying nothing about a name it
   * cannot place is the same rule the rest of the world layer follows.
   */
  itemsNamed(names: readonly string[]): Record<string, WorldItem> {
    const found: Record<string, WorldItem> = {};
    for (const name of names) {
      const item = this.itemsByName.get(name.trim().toLowerCase());
      if (item) found[name] = item;
    }
    return found;
  }

  /**
   * An item an exit asks for, if the realm data can name it.
   *
   * Undefined for anything no exit references — the index is deliberately
   * small — and for a realm built before the index existed.
   */
  item(id: number): WorldItem | undefined {
    return this.items.get(id);
  }

  /**
   * Every row a name belongs to, or undefined for a name the realm does not
   * carry — for the graph's join from a name to the rooms its rows stand in.
   */
  itemRowsNamed(name: string): readonly number[] | undefined {
    return this.itemRowsByName.get(name.trim().toLowerCase());
  }

  /** Every item row, in the order the header listed them: the landings and ways in. */
  everyItem(): IterableIterator<WorldItem> {
    return this.items.values();
  }

  /**
   * Every item row the realm puts in one `Items.Worn` slot, in header order:
   * what a slot's quick view ranks (`slotGear.ts`).
   */
  itemsWornIn(worn: number): WorldItem[] {
    return [...this.items.values()].filter((item) => item.worn === worn);
  }

  /**
   * Every item row `test` takes, in header order: the lights a walk could
   * buy, the scrolls that teach a spell.
   */
  itemsWhere(test: (item: WorldItem) => boolean): WorldItem[] {
    return [...this.items.values()].filter(test);
  }

  /**
   * The items the realm says would serve a condition — the picker's list
   * (todo 19).
   *
   * An item that carries a usable spell (`itemInvocation`, which is the
   * `CastsSp` the server rewrites into `UseSpell` and deliberately steps over
   * a hit-proc) whose row serves the condition asked about. So a list for
   * *poisoned* holds the antidotes and not the healing potions, which is the
   * reviewer's own requirement and the reason it is a realm query rather than
   * a name match: `cure poison potion` casts `violet potion`, and no amount of
   * reading the two names says they are the same fact.
   *
   * Capped, and sorted by name so the same realm answers the same way twice.
   */
  itemsServing(condition: keyof SpellServes, limit = 400): WorldItem[] {
    const found: WorldItem[] = [];
    for (const item of this.items.values()) {
      const invocation = itemInvocation(item);
      if (invocation === null) continue;
      const spell = this.spellById(invocation.spell);
      if (spell === null) continue;
      if (!spellServes(spell.abilities)[condition]) continue;
      found.push(item);
    }
    /*
     * Sorted the way a reader reads a list, which is not the way the default
     * comparison sorts one (todo 00): `localeCompare` on the raw names puts
     * `Kher grass` among the lower-case k's on some locales and ahead of every
     * one on others, so the list looked unsorted where it was merely
     * case-sensitive. Folded, with the raw name as the tie-break so two items
     * differing only in case still have one stable order.
     *
     * The cap is a guard against a pathological realm rather than a page size
     * — the picker scrolls now (todo 00), so a list cut at sixty was hiding
     * items with nothing on screen to say so.
     */
    return found
      .sort(
        (a, b) =>
          a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.name.localeCompare(b.name)
      )
      .slice(0, limit);
  }

  /**
   * The items whose *use* casts this spell — `Items.Abil-n = CastsSp`, the
   * `grants` index read the other way — for a ward the walk keeps up (todo
   * 105): the waterskin against the desert's spell.
   */
  itemsCasting(spell: number): readonly WorldItem[] {
    return this.grants.get(spell) ?? [];
  }

  /**
   * The spells whose being up takes something off a room's spell for a
   * character of this level (`hazardStoppers`): quench, in the desert.
   */
  wardsOf(spell: number, level?: number | null): number[] {
    const stated = this.spellById(spell)?.hazard;
    return stated === undefined ? [] : hazardStoppers(hazardFor(stated, { level }), 'wards');
  }

  /**
   * Every item the realm says takes something off a room's spell for a
   * character of this level (`hazardStoppers`): the ones its script names
   * (`failitem`), and the ones whose *use* casts a spell it names
   * (`failspell 711` is the waterskin, through `grants`). In the realm's
   * order, items before spells. An unstated level asks of the whole chain.
   */
  stoppersOf(spell: number, level?: number | null): WorldItem[] {
    const stated = this.spellById(spell)?.hazard;
    if (stated === undefined) return [];
    const found: WorldItem[] = [];
    for (const id of hazardStoppers(hazardFor(stated, { level }), 'fails')) {
      const item = this.items.get(id);
      if (item !== undefined && !found.includes(item)) found.push(item);
    }
    for (const id of this.wardsOf(spell, level)) {
      for (const item of this.grants.get(id) ?? []) if (!found.includes(item)) found.push(item);
    }
    return found;
  }

  /**
   * Where the realm says an item comes from: shops that stock it by id, and
   * monsters that drop it by name (todo 07).
   *
   * The public half of the two indexes the quest book already joins, for the
   * one other caller that asks the same question — a route that crosses a
   * keyed door and wants to go and get the key. Both directions, as
   * `QuestPlanner.joinStep` reads them: a shop's stock list and an item's own `shops`, a
   * monster's drop list and an item's own `mobs`.
   */
  sourcesOf(item: { id: number; name?: string }): { shops: string[]; mobs: string[] } {
    const known = this.items.get(item.id);
    const shops = new Set(known?.shops ?? []);
    for (const shop of this.stockedBy(item.id)) shops.add(shop);
    const mobs = new Set(known?.mobs ?? []);
    const name = item.name ?? known?.name;
    if (name !== undefined) for (const mob of this.dropsOf(name)) mobs.add(mob);
    return { shops: [...shops], mobs: [...mobs] };
  }

  // ---------------------------------------------------------------------
  // Monsters
  // ---------------------------------------------------------------------

  /**
   * Every monster the realm names, keyed by lowercased name.
   *
   * By name because that is all the wire gives — the combat lines carry `the
   * giant rat` and never a record id — and the whole table rather than a
   * referenced subset, because any monster can walk into the room.
   */
  private readonly mobs = new Map<string, WorldMob>();
  /** By the realm's own number, for lairs. Empty on a realm built before v9. */
  private readonly mobsById = new Map<number, WorldMob>();
  /** Each lair descriptor's monsters, built on first ask (`lairEntities`). */
  private readonly lairsKept = new Map<string, MobEntity[]>();
  /** Each list of a room's wanderers weighed, built on first ask (`wandererEntities`). */
  private readonly wanderersKept = new WeakMap<readonly number[], readonly MobEntity[]>();
  /**
   * Each row answering for itself, by row number — format 32.
   *
   * A name off the wire folds every row sharing it (`mobs`); a lair names a
   * row outright and a room resolves a name to one (`WorldGraph.resolveMobRow`). A row
   * absent from here is a name the realm places once — the fold *is* the row —
   * or a file written before the format, and both fall back to the fold, which
   * is the cautious reading rather than the reassuring one.
   */
  private readonly rowsById = new Map<number, WorldMobRow>();
  /** Item name -> the monsters that drop it, built with the first join. */
  private droppers: Map<string, string[]> | null = null;
  /** Monster row → the monsters whose own spell summons it — `summonersOf`. */
  private summoners: Map<number, WorldMob[]> | null = null;
  /** Every item some monster spares its holder for — `sparedItems`. */
  private spared: ReadonlySet<number> | null = null;
  /** What the realm makes and what each run makes (format 56, `supply.ts`). */
  private supplied: WorldSupply = NO_SUPPLY;

  /**
   * The monster index out of the header. Present from v3 on, with a
   * disposition from v5 on.
   *
   * A realm file built before this existed simply names no monsters, and every
   * consumer already has to handle a name the realm cannot place — so an older
   * file degrades to exactly that case rather than failing to load.
   */
  private loadMobs(raw: unknown, version: number): void {
    const entries: unknown[] = Array.isArray(raw) ? raw : [];
    // A derivative without the EXP column states none anywhere, which says
    // nothing about what any one monster is worth (`buildRealm`'s columns).
    const statesExperience = version >= WORTH_SINCE && entries.some(statesWorth);
    for (const entry of entries) {
      if (typeof entry !== 'object' || entry === null) continue;
      const record = entry as Record<string, unknown>;
      const name = String(record['n'] ?? '').trim();
      const lo = Number(record['hp']);
      if (name.length === 0 || !Number.isFinite(lo) || lo <= 0) continue;
      const hi = Number(record['hi']);
      const ambiguous = Number.isFinite(hi) && hi > lo;
      // The *high* end is what a bar works from: see `WorldMob`. The span is
      // carried alongside so a card can admit the realm data is not certain.
      const mob: WorldMob = {
        name,
        hp: ambiguous ? hi : lo,
        // Null on a realm built before v5, which is the same answer a realm
        // that never stated the column gives: nothing knows, so nothing swings.
        disposition: dispositionFromCode(record['d']),
        uncertain: record['x'] === 1,
        // `a` always, `s` sometimes, absent never. A realm built before this
        // was indexed says nothing, which reads as never — and never is right:
        // it is what every realm without the column also means.
        costly: record['ep'] === 'a' ? 'always' : record['ep'] === 's' ? 'sometimes' : 'never'
      };
      if (record['ev'] === 'a' || record['ev'] === 's') {
        mob.evil = record['ev'] === 'a' ? 'always' : 'sometimes';
      }
      if (ambiguous) mob.span = [lo, hi];
      /*
       * Format 12. Each absent both on an older realm file and on a realm that
       * states no such column, which every consumer already treats the same
       * way: the realm does not say. `positive` refuses zero for the same
       * reason `number()` in `buildRealm` does — a monster with no armour and
       * a realm that never stated one are the same fact, and neither is "0".
       */
      const positive = (key: string): number | undefined => positiveIn(record, key);
      mob.armour = positive('ac');
      mob.damageResist = positive('dr');
      mob.magicResist = positive('mr');
      mob.experience = positive('xp');
      mob.regen = positive('rgn');
      // Format 36. Written only where every row of the name agrees, so where
      // it is here it answers for the fold as exactly as a row would.
      mob.regenHours = positive('rt');
      mob.residentHours = positive('nr');
      mob.gameLimit = positive('gl');
      mob.coins = readCoins(record['cs'], version);
      mob.follows = positive('fol');
      if (record['und'] === 1) mob.undead = true;
      const drops = Array.isArray(record['drops'])
        ? record['drops'].filter(
            (name): name is string => typeof name === 'string' && name.length > 0
          )
        : [];
      if (drops.length > 0) mob.drops = drops;
      // Format 18. `realmTypes` is carried and read by nothing; see the field.
      const realmTypes = readIdList(record['ty']);
      if (realmTypes.length > 0) mob.realmTypes = realmTypes;
      mob.averageDamage = positive('dmg');
      mob.charmLevel = positive('chl');
      const casts = readIdList(record['cast']);
      if (casts.length > 0) mob.casts = casts;
      const deathSpell = Number(record['ds']);
      if (Number.isInteger(deathSpell) && deathSpell > 0) mob.deathSpell = deathSpell;
      /*
       * Format 20. Two absences, told apart by the file's own version: a
       * realm written with profiles that states none for this name is saying
       * it fights with nothing, which is `[]` and weighs nothing; a realm
       * written before them says nothing at all, which stays absent and is
       * weighed as unknown — never as harmless.
       */
      const profiles = readProfiles(record['pf']);
      if (profiles.length > 0) mob.profiles = profiles;
      else if (version >= PROFILES_SINCE) mob.profiles = [];
      /*
       * Avoided where every row agrees: no attack and no spell is the empty
       * list above; no experience is no row stating any, which `experience`
       * (the least of the rows) cannot say alone, and a file before format 12
       * or without the column cannot say at all.
       */
      const worthNothing = statesExperience && !statesWorth(record);
      const avoid = avoidOf(mob.profiles?.length === 0, worthNothing);
      if (avoid !== undefined) mob.avoid = avoid;
      // What it resists and ignores — format 14, the worst of the rows sharing
      // this name. See `BuiltMob.ab`.
      const abilities = readAbilities(record);
      if (abilities.length > 0) mob.abilities = abilities;
      const asks = readAsks(record['ak']);
      if (asks.length > 0) mob.asks = asks;
      this.mobs.set(mobKey(name), mob);
      const ids = (Array.isArray(record['i']) ? record['i'] : []).filter(
        (id): id is number => typeof id === 'number'
      );
      if (ids.length > 0) mob.ids = ids;
      /*
       * Format 32: each row's own answers ride beside its number, and are read
       * only where the writer kept the two lists in step — a list one short
       * would answer for the row beside the one asked about. And only where
       * every written profile was read back, for the same reason:
       * `readProfiles` drops a row it cannot read, which slides every index
       * after it along by one.
       */
      const rows = Array.isArray(record['rw']) ? record['rw'] : [];
      const byRow =
        rows.length === ids.length &&
        (!Array.isArray(record['pf']) || record['pf'].length === profiles.length);
      const named: WorldMobRow[] = [];
      for (const [k, id] of ids.entries()) {
        this.mobsById.set(id, mob);
        if (!byRow) continue;
        const own = rows[k];
        if (typeof own !== 'object' || own === null) continue;
        const row = own as Record<string, unknown>;
        const hp = Number(row['hp']);
        if (!Number.isFinite(hp) || hp <= 0) continue;
        const at = row['p'];
        const kept: WorldMobRow = {
          id,
          hp,
          disposition: dispositionFromCode(row['d']),
          profile: typeof at === 'number' ? (profiles[at] ?? null) : null
        };
        const stated = (key: string): number | undefined => positiveIn(row, key);
        kept.armour = stated('ac');
        kept.damageResist = stated('dr');
        kept.magicResist = stated('mr');
        kept.experience = stated('xp');
        kept.regen = stated('rgn');
        kept.regenHours = stated('rt');
        kept.residentHours = stated('nr');
        kept.gameLimit = stated('gl');
        kept.coins = readCoins(row['cs'], version);
        kept.follows = stated('fol');
        kept.averageDamage = stated('dmg');
        kept.charmLevel = stated('chl');
        if (row['und'] === 1) kept.undead = true;
        if (version >= ROW_ABILITIES_SINCE) kept.abilities = readAbilities(row);
        // A row stating no alignment says nothing of what attacking it costs.
        if (version >= ROW_COST_SINCE && kept.disposition !== null) {
          kept.costsAlignment = row['ep'] === 1;
        }
        const rowAsks = readAsks(row['ak']);
        if (rowAsks.length > 0) kept.asks = rowAsks;
        kept.nature = natureOf([{ abilities: kept.abilities, undead: kept.undead }]);
        this.rowsById.set(id, kept);
        named.push(kept);
      }
      // The rows' own clocks, where the name states none because they disagree.
      const clocks = mob.regenHours === undefined ? named.filter(hasOwnClock) : [];
      if (clocks.length > 0) {
        mob.rowClocks = clocks.map((row) => ({ id: row.id, regenHours: row.regenHours }));
      }
      /*
       * What the name is, where every row is read: one row is itself, and
       * several agree or say nothing (`natureOf`). A list short of a row
       * leaves it unsaid rather than answering for the rows it has, and so
       * does a file from before any effects were written.
       */
      if (version >= ABILITIES_SINCE && ids.length <= 1) {
        mob.nature = natureOf([{ abilities: mob.abilities ?? [], undead: mob.undead }]);
      } else if (version >= ABILITIES_SINCE && named.length === ids.length) {
        mob.nature = natureOf(named);
      }
    }
  }

  /**
   * What the realm says a monster of this name is worth in health.
   *
   * Case- and article-insensitive, because the stream is not consistent about
   * either: `The giant rat bites you` and `You slash the giant rat` produce the
   * same monster spelled two ways, and the realm data is `giant rat`.
   *
   * Undefined for a name the realm does not carry — a realm built before this
   * index existed, a derivative that renamed things, or a monster that simply
   * is not in the table. That is a first-class answer: the caller falls back to
   * what it has learned by fighting, and says so.
   */
  mob(name: string): WorldMob | undefined {
    return this.mobs.get(mobKey(name));
  }

  /**
   * Every monster name this realm holds, alphabetically — the priority list's
   * picker.
   *
   * Names alone, and the whole list in one answer rather than a query per
   * keystroke: the shipped realm names 849 monsters, which is a list the
   * picker can rank and cap in the renderer exactly as it does the potion
   * items, and asking once when the section opens is what `itemsServing`
   * already does for the same reason. A realm large enough for that to stop
   * being true would want a query, and this is where it would go.
   */
  mobNames(): string[] {
    return [...this.mobs.values()].map((mob) => mob.name).sort((a, b) => a.localeCompare(b));
  }

  /** How many monsters the realm named. Zero on a realm built before v3. */
  get mobCount(): number {
    return this.mobs.size;
  }

  /**
   * The realm's row for a name the server *printed* — modifier and all.
   *
   * `MobNameModifierType.Before` and `.After` hang a word off either end of a
   * monster's name, and those words are realm data this client's database does
   * not carry: `small elite guardsman` is a name the table cannot match while
   * `elite guardsman` is right there in it, at 500 hp. Modifiers are not an
   * edge case on the live realm — twenty-four distinct monsters, every one
   * carrying one or none, docs/game-behaviour.md — so a lookup that only ever
   * tries the name as printed misses most of what it was built to answer.
   *
   * `classifyOccupant` has always undone it for the room listing. This is the
   * same rule (`mobNameCandidates`: exact first, then least stripping) for
   * every other caller holding a name off the wire rather than out of the
   * table, so the two cannot come to different conclusions about whether the
   * realm knows a monster.
   */
  mobAsPrinted(name: string): WorldMob | undefined {
    for (const candidate of mobNameCandidates(name)) {
      const found = this.mob(candidate);
      if (found) return found;
    }
    return undefined;
  }

  /** A monster by the realm's own number. Undefined on a realm built before v9. */
  mobById(id: number): WorldMob | undefined {
    return this.mobsById.get(id);
  }

  /** One row, answering for itself. Undefined for a name the realm places once. */
  mobRow(id: number): WorldMobRow | undefined {
    return this.rowsById.get(id);
  }

  /**
   * What a room's lair spawns, resolved.
   *
   * The descriptor is verbatim realm data — `(Max 2): 781,190,` — and the
   * numbers are the only key the room table has for its monsters. Resolved
   * here rather than at build time so the descriptor stays what the realm
   * said, and a realm built before v9 simply answers nothing.
   */
  lairOf(room: WorldRoom): WorldMob[] {
    // The clock is discarded here: this asks what spawns, never when.
    return this.lair(room, null)?.mobs ?? [];
  }

  /**
   * The lair whole: how many at once, and what. Null only for a room the
   * realm does not mark as one — the same test the map's glyph makes, so the
   * two cannot disagree. A descriptor naming no monster this table knows
   * (a derivative that added monsters after this data was built) comes back
   * with an empty list rather than null, so the face can say *that* instead
   * of the map promising a lair the card silently declines to show.
   *
   * **By the row, because the descriptor names one.** A lair is the strongest
   * evidence about a monster there is — stronger than the search
   * `WorldGraph.resolveMobRow` runs for a name off the wire, because there is nothing to
   * search for: `(Max 1): 224,` says row 224, and row 224 is a 100-HP gnoll
   * scout. Read through the fold, the room quick view answered `100–830 hp`
   * about that room — the range across row 224 and row 2204, an 830-HP scout
   * that spawns somewhere else entirely — and the Room card's own `LAIR` face
   * said the same about the room the character was standing in.
   *
   * **The family is the caller's**, and it is not the world file's `WorldGraph.info.family`:
   * the clock's only interpretation that is not in the column is GreaterMUD's
   * thirty-second offset, which is a behaviour of the *server* rather than of
   * the data — and on the shipped configuration the two legitimately disagree
   * (a Paradigm-built world file against a GreaterMUD default realm; see
   * `Vocabulary.noteFamily`). Null is *unknown*, and reads as the nominal
   * figure, which is the longer of the two.
   */
  lair(room: WorldRoom, family: RealmFamily | null): WorldLair | null {
    if (!room.lair) return null;
    // `parseLair` reads the descriptor, and reads *only* the monster numbers in
    // it — see its own note for the four that were being invented per lair.
    const { max, ids } = parseLair(room.lair);
    const mobs: WorldMob[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      const mob = this.mobsById.get(id);
      if (mob === undefined) continue;
      const row = this.rowsById.get(id);
      /*
       * A row is its own identity; the fold's is the name. So where the file
       * carries rows a descriptor naming 224 and 2204 names *two* monsters and
       * gets two lines, and where it does not — a realm built before format 32
       * — the fold is every answer the file holds and two ids of one name are
       * one line, as they have always been.
       */
      const key = row === undefined ? `n:${mob.name}` : `r:${id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      mobs.push(row === undefined ? mob : mobAsRow(mob, row, namedHere(id)));
    }
    /*
     * And when it fills again — `Rooms.Delay` (format 33), read here so the
     * Room card's face and the map's quick view cannot come to two answers
     * about one room's clock. `respawnSeconds` is the one reading of the
     * column and stays that.
     */
    const { greatermudRespawnOffsetSeconds, roomRegenSeconds } = tuning().hunting;
    return {
      max,
      respawnSeconds: respawnSeconds(room.delay ?? null, family, {
        greatermudRespawnOffsetSeconds,
        roomRegenSeconds
      }),
      mobs
    };
  }

  /**
   * What a room's lair spawns, weighed as the rows the lair names.
   *
   * `lair()`'s answer in the shape a price is taken from: the same rows, with
   * the drops resolved and the profiles whole, because `weighVerdicts` reads a
   * `MobEntity` and a readout reads a `WorldMob`. Both come off the row the
   * descriptor names — the guard post on the Hillside Path names row 224, a
   * 100-HP scout that lands one blow in twenty-five against a level-12
   * Paladin, not row 2204, the 830-HP one that swings four times a round, and
   * weighed by name the room was expected to kill a character it could barely
   * scratch (todo 01, 2026-09-10).
   *
   * A file written before format 32 has nothing per row and degrades to the
   * fold, which is the dangerous reading rather than the reassuring one.
   * Empty for a room that is not a lair, and for a descriptor naming rows this
   * table lacks.
   */
  lairEntities(room: WorldRoom): MobEntity[] {
    if (!room.lair) return [];
    // Kept per descriptor: the rows are never written after the read, and a
    // route search asks for every lair it expands (todo 23).
    const kept = this.lairsKept.get(room.lair);
    if (kept !== undefined) return kept;
    const entities = parseLair(room.lair).ids.flatMap((id) => this.rowEntity(id) ?? []);
    this.lairsKept.set(room.lair, entities);
    return entities;
  }

  /**
   * The rows a room's group may put in it as a player walks in
   * (`WorldRoom.wanderers`), each weighed as itself, as `lairEntities` weighs
   * a lair's. Kept per list, which the graph holds once. Empty where the
   * room has none, or names only rows this table lacks.
   */
  wandererEntities(room: WorldRoom): readonly MobEntity[] {
    const rows = room.wanderers;
    if (rows === undefined) return [];
    const kept = this.wanderersKept.get(rows);
    if (kept !== undefined) return kept;
    const entities = rows.flatMap((id) => this.rowEntity(id) ?? []);
    this.wanderersKept.set(rows, entities);
    return entities;
  }

  /**
   * One row weighed as itself: the name's entity with the row's own figures
   * over it, as a lair or a resident names it, or as a spell summons it.
   * Undefined for a row this table lacks.
   */
  rowEntity(id: number): MobEntity | undefined {
    const mob = this.mobsById.get(id);
    if (mob === undefined) return undefined;
    const entity = this.mobEntity(mob.name, this.mobAsPrinted(mob.name));
    overlayRow(entity, this.rowsById.get(id));
    return entity;
  }

  /**
   * The room's placed resident (`Rooms.NPC`), weighed as its own row — the
   * same reading `lairEntities` gives a lair, for the room that has a boss
   * rather than a lair. Its clock is the row's `regenHours`, or its
   * `residentHours` where that states none, never the room's `delay`. Empty
   * for a room with no resident, or one this table lacks.
   */
  residentEntities(room: WorldRoom): MobEntity[] {
    const id = room.npcId;
    const entity = id === undefined ? undefined : this.rowEntity(id);
    if (id === undefined || entity === undefined) return [];
    const resident = this.rowsById.get(id)?.residentHours ?? this.mobsById.get(id)?.residentHours;
    if (entity.regenHours === undefined && resident !== undefined) entity.regenHours = resident;
    return [entity];
  }

  supply(): WorldSupply {
    return this.supplied;
  }

  /**
   * The monsters whose own spell brings this one into the world: on arriving,
   * in a fight or on dying (the supply's runs, format 56). A monster the realm
   * places nowhere is found where whatever summons it lives (todo 806): the
   * amber talisman drops from the *dying* slaver leader, which no room spawns
   * and the slaver leader's death spell does, and the dark-elf weaponsmaster
   * arrives with the queen's `CreateSpell`. One link, never a chain.
   */
  summonersOf(mob: WorldMob): WorldMob[] {
    if (this.summoners === null) {
      const index = new Map<number, WorldMob[]>();
      for (const { by, monsters } of this.supplied.runs) {
        const cast = castBy(by);
        const candidate = cast === null ? undefined : this.mobsById.get(cast.monster);
        if (candidate === undefined) continue;
        for (const id of monsters.keys()) {
          const held = index.get(id);
          if (held === undefined) index.set(id, [candidate]);
          else if (!held.includes(candidate)) held.push(candidate);
        }
      }
      this.summoners = index;
    }
    const found: WorldMob[] = [];
    for (const id of mob.ids ?? []) {
      for (const summoner of this.summoners.get(id) ?? []) {
        if (summoner !== mob && !found.includes(summoner)) found.push(summoner);
      }
    }
    return found;
  }

  /**
   * Every item a monster of this realm names in `NoAttackIfItemNum` (185):
   * holding one moves who attacks on sight (`attacksOnSight`), so it is the
   * part of the pack a fight's figures depend on (`Errands.fitness`).
   */
  sparedItems(): ReadonlySet<number> {
    if (this.spared === null) {
      const items = new Set<number>();
      const rows = [...this.mobs.values(), ...this.rowsById.values()];
      for (const { abilities } of rows) {
        for (const item of abilityValues(abilities, NO_ATTACK_IF_ITEM_ABILITY)) items.add(item);
      }
      this.spared = items;
    }
    return this.spared;
  }

  /**
   * Which monsters are known to drop an item of this name.
   *
   * Built once, on the first quest asked for, out of the drop lists the monster
   * index already carries — 538 of the realm's monsters name something. Keyed
   * the way every other name lookup here is keyed, so `Goru-Nezar` and
   * `goru-nezar` are one monster.
   */
  dropsOf(item: string): readonly string[] {
    if (this.droppers === null) {
      const index = new Map<string, string[]>();
      for (const mob of new Set(this.mobs.values())) {
        for (const drop of mob.drops ?? []) {
          const key = mobKey(drop);
          const held = index.get(key);
          if (held === undefined) index.set(key, [mob.name]);
          else if (!held.includes(mob.name)) held.push(mob.name);
        }
      }
      this.droppers = index;
    }
    return this.droppers.get(mobKey(item)) ?? [];
  }

  // ---------------------------------------------------------------------
  // Entity builders
  //
  // The join between what the wire saw and what the realm knows, made in
  // main at the moment a block is parsed. Every one of these returns a
  // **whole** entity for a name the realm has never heard of — that is the
  // dual-source rule in `src/shared/entities.ts`, and it is what keeps the
  // client working on a derivative realm rather than degrading to nothing.
  // ---------------------------------------------------------------------

  /**
   * A thing, joined to the realm's row for it where there is one.
   *
   * The wire's facts are the arguments and are never overwritten: the slot a
   * listing named, whether it is in use, and how many charges are left are
   * observations about *this* one, and the realm's row is about the kind.
   */
  buildItemEntity(
    rawName: string,
    observed: {
      slot?: string | null;
      slotSource?: 'realm';
      equipped?: boolean;
      charges?: number | null;
      count?: number;
      rawText?: string;
    } = {}
  ): ItemEntity {
    const name = rawName.trim();
    const known = this.itemsByName.get(name.toLowerCase());
    const entity: ItemEntity = {
      name,
      source: known === undefined ? 'wire' : 'hybrid',
      slot: observed.slot ?? null,
      equipped: observed.equipped ?? false,
      charges: observed.charges ?? null
    };
    if (observed.slotSource !== undefined) entity.slotSource = observed.slotSource;
    if (observed.count !== undefined) entity.count = observed.count;
    if (observed.rawText !== undefined) entity.rawText = observed.rawText;
    if (known === undefined) return entity;

    entity.id = known.id;
    /*
     * And every row the *name* holds, which is what a card prints as this
     * thing's number. `id` above is `itemsByName`'s first row and the one the
     * shops reference; for twenty of the shipped realm's names that is one of
     * several, and printing it would make the same claim `oneRowNamed`
     * refuses to make about a key.
     */
    const rows = this.itemRowsByName.get(name.toLowerCase());
    if (rows !== undefined && rows.length > 0) entity.ids = rows;
    this.fillFromRow(entity, known);
    const variants = rows === undefined ? undefined : this.useVariants(rows);
    if (variants !== undefined) entity.variants = variants;
    /*
     * A realm row with nothing observed against it — a shop's shelf, a drop
     * table — is `mdb` rather than `hybrid`. The distinction is what lets a
     * card say "the realm says this shop stocks it" apart from "this is in
     * your pack".
     */
    if (
      observed.slot === undefined &&
      observed.equipped === undefined &&
      observed.charges === undefined &&
      observed.count === undefined &&
      observed.rawText === undefined
    ) {
      entity.source = 'mdb';
    }
    return entity;
  }

  /**
   * A floor item settled to the row this room places — format 42.
   *
   * A name several rows share says nothing about which is lying here, and the
   * entity is built from the first; but a room placing exactly one of them
   * has said, as a lair says which monster row stands in it
   * (`WorldGraph.resolveMobRow`). The Treasure Room's `wooden box` is its own fixed row,
   * not the loot row a lookup by name answers with. Anything else comes back
   * as it was.
   */
  itemPlacedHere(item: ItemEntity, room: WorldRoom): ItemEntity {
    const rows = item.ids;
    const placed = room.placed;
    if (rows === undefined || rows.length < 2 || placed === undefined) return item;
    const here = rows.filter((id) => placed.includes(id));
    const known = here.length === 1 ? this.items.get(here[0]!) : undefined;
    if (known === undefined) return item;
    const entity: ItemEntity = {
      name: item.name,
      source: item.source,
      slot: item.slot,
      equipped: item.equipped,
      charges: item.charges,
      ...(item.slotSource === undefined ? {} : { slotSource: item.slotSource }),
      ...(item.count === undefined ? {} : { count: item.count }),
      ...(item.rawText === undefined ? {} : { rawText: item.rawText }),
      id: known.id,
      ids: rows,
      row: { id: known.id }
    };
    this.fillFromRow(entity, known);
    return entity;
  }

  /**
   * Who may use each row of a shared name, where the rows differ in it: the
   * first row's figures would otherwise answer for a row that refuses this
   * character (todo 146). Undefined where they agree or the name is one row's.
   */
  private useVariants(rows: readonly number[]): ItemUseRules[] | undefined {
    if (rows.length < 2) return undefined;
    const rules = rows.flatMap((id): ItemUseRules[] => {
      const row = this.items.get(id);
      return row === undefined ? [] : [useRulesOf(row)];
    });
    const first = JSON.stringify(restrictionsOf(rules[0] ?? {}));
    const differ = rules.some((rule) => JSON.stringify(restrictionsOf(rule)) !== first);
    return differ ? rules : undefined;
  }

  /** What an item's realm row says, onto an entity being built. */
  private fillFromRow(entity: ItemEntity, known: WorldItem): void {
    if (known.price !== undefined) entity.price = known.price;
    if (known.encumbrance !== undefined) entity.encumbrance = known.encumbrance;
    if (known.worn !== undefined) entity.wornSlotCode = known.worn;
    Object.assign(entity, useRulesOf(known));
    if (known.weapon !== undefined) {
      // Joined here as a monster's fight spells are, so the round reads them off the hand.
      const hits = hitSpellsOf(known, (id) => this.spellById(id));
      entity.weapon = hits.length === 0 ? known.weapon : { ...known.weapon, hits };
    }
    if (known.uses !== undefined) entity.uses = known.uses;
    if (known.gettable !== undefined) entity.gettable = known.gettable;
    if (known.notDroppable !== undefined) entity.notDroppable = known.notDroppable;
    if (known.limit !== undefined) entity.limit = known.limit;
    if (known.negates !== undefined) entity.negates = known.negates;
    if (known.shops !== undefined) entity.shops = known.shops;
    if (known.mobs !== undefined) entity.droppedBy = known.mobs;
  }

  /**
   * A monster, joined to the row its name has already been answered with:
   * `known` is the fold, or the row the room resolved it to
   * (`WorldGraph.buildMobEntity`), and undefined for a name the realm does not
   * carry. `raw` is what the server printed.
   *
   * `drops` is resolved to entities rather than left as names: choosing a
   * target by what it carries is the question `WorldMob.drops` could not
   * answer, since a bare name has no price and no weight.
   */
  mobEntity(raw: string, known: WorldMob | undefined, charmed = false): MobEntity {
    const entity: MobEntity = {
      name: known?.name ?? raw,
      rawName: raw,
      source: known === undefined ? 'wire' : 'hybrid',
      charmed,
      // A monster the realm cannot place is `null`, and null is never safe —
      // the same three-state `RoomOccupant` has always carried.
      disposition: known?.disposition ?? null,
      uncertain: known?.uncertain ?? false,
      costly: known?.costly ?? 'never'
    };
    if (known === undefined) return entity;
    if (known.evil !== undefined) entity.evil = known.evil;

    if (known.row !== undefined) entity.row = known.row;
    // Every `Monsters` row the name holds, for the number a card prints. The
    // fold is by name, so this is the list `row` was resolved out of — and
    // where nothing resolved it, the list is the honest answer. See
    // `entityNumber`.
    if (known.ids !== undefined) entity.ids = known.ids;
    entity.hp = known.hp;
    if (known.span !== undefined) entity.span = known.span;
    if (known.armour !== undefined) entity.armour = known.armour;
    if (known.damageResist !== undefined) entity.damageResist = known.damageResist;
    if (known.magicResist !== undefined) entity.magicResist = known.magicResist;
    if (known.experience !== undefined) entity.experience = known.experience;
    if (known.avoid !== undefined) entity.avoid = known.avoid;
    if (known.regen !== undefined) entity.regen = known.regen;
    if (known.regenHours !== undefined) entity.regenHours = known.regenHours;
    if (known.gameLimit !== undefined) entity.gameLimit = known.gameLimit;
    if (known.coins !== undefined) entity.coins = known.coins;
    if (known.follows !== undefined) entity.follows = known.follows;
    if (known.undead !== undefined) entity.undead = known.undead;
    if (known.abilities !== undefined) entity.abilities = known.abilities;
    if (known.nature !== undefined) entity.nature = known.nature;
    if (known.averageDamage !== undefined) entity.averageDamage = known.averageDamage;
    if (known.charmLevel !== undefined) entity.charmLevel = known.charmLevel;
    if (known.casts !== undefined) entity.casts = known.casts;
    if (known.deathSpell !== undefined) entity.deathSpell = known.deathSpell;
    /*
     * Format 20. The profiles ride along whole, and every spell they or the
     * death spell name is resolved here — the decision that reads them is
     * made from the room's occupants in `AutoCombat`, which holds no realm
     * and must not ask one per status line.
     */
    if (known.profiles !== undefined) entity.profiles = known.profiles;
    const spells = fightSpells([known], (id) => this.spellById(id));
    if (Object.keys(spells).length > 0) entity.spells = spells;
    if (known.realmTypes !== undefined && known.realmTypes.length > 0) {
      entity.realmType = known.realmTypes[0];
    }
    if (known.drops !== undefined && known.drops.length > 0) {
      entity.drops = known.drops.map((drop) => this.buildItemEntity(drop));
    }
    return entity;
  }

  /**
   * The creature the realm ties to a room, or null.
   *
   * `npcType` is filled **only from the room's own shop**, which is a join the
   * data supports: the realm records which shop a room holds and `shopKind`
   * reads what kind it is. `Monsters.Type` is deliberately not read as
   * shopkeeper/trainer/guard — measured 2026-09-02, it does not mean that, and
   * a wrong label here would put "banker" on a werewolf.
   */
  buildNpcEntity(room: WorldRoom): NpcEntity | null {
    if (room.npcId === undefined) return null;
    const known = this.mobsById.get(room.npcId);
    if (known === undefined) return null;
    /*
     * The room names the row, so the resident answers as itself rather than as
     * the worst of the rows sharing its name — the same evidence a lair gives,
     * and `disposition` is the one thing here the fold takes a worst-of.
     */
    const row = this.rowsById.get(room.npcId);
    const entity: NpcEntity = {
      name: known.name,
      source: 'mdb',
      id: room.npcId,
      disposition: row === undefined ? known.disposition : row.disposition,
      costly: row === undefined ? known.costly : costOfRow(row, known.costly)
    };
    if (room.shop !== undefined) {
      entity.shopId = room.shop;
      const kind = this.shop(room.shop)?.kind;
      const role = kind === undefined ? undefined : NPC_ROLE_OF[kind];
      if (role !== undefined) entity.npcType = role;
    }
    return entity;
  }

  // ---------------------------------------------------------------------
  // Shops
  // ---------------------------------------------------------------------

  /** Shops that stock something, by the number `Rooms.Shop` holds. */
  private readonly shops = new Map<number, WorldShop>();
  /** Item id -> the shops that stock it, built with the first join. */
  private stockists: Map<number, string[]> | null = null;

  /**
   * The shop index out of the header. Present from v4 on.
   *
   * Item numbers are resolved to names here rather than at every use: the item
   * index is already loaded by this point, and a card that had to do the lookup
   * would be doing it per render.
   */
  private loadShops(raw: unknown): void {
    for (const entry of Array.isArray(raw) ? raw : []) {
      if (typeof entry !== 'object' || entry === null) continue;
      const record = entry as Record<string, unknown>;
      const id = Number(record['id']);
      if (!Number.isInteger(id)) continue;
      const ids = Array.isArray(record['items']) ? record['items'] : [];
      const idle = new Set((Array.isArray(record['idle']) ? record['idle'] : []).map(Number));

      const stock: WorldShopItem[] = [];
      for (const raw of ids) {
        const item = this.items.get(Number(raw));
        // An id the item index does not carry is a row the realm dropped;
        // naming it "item 1124" would be worse than leaving it out.
        if (!item || item.name.length === 0) continue;
        const line: WorldShopItem = { id: item.id, name: item.name };
        if (item.price !== undefined) line.price = item.price;
        if (item.encumbrance !== undefined) line.encumbrance = item.encumbrance;
        if (idle.has(item.id)) line.restocks = false;
        stock.push(line);
      }
      const kind = shopKind(Number(record['t']));
      // A bank stocks nothing and is still a bank: kept for its kind. A
      // stockless row with no kind is the placeholder it looks like.
      if (stock.length === 0 && (kind === undefined || kind === 'shop')) continue;

      const shop: WorldShop = { id, name: String(record['n'] ?? '').trim(), items: stock };
      const markup = Number(record['markup']);
      if (Number.isFinite(markup) && markup > 0) shop.markup = markup;
      if (kind !== undefined) shop.kind = kind;
      // Who the place serves — format 35. Absent before it, and absent on a
      // row the realm leaves open, which is what `restrictedTo` reads as
      // *anybody*.
      for (const [key, field] of [
        ['min', 'minLevel'],
        ['max', 'maxLevel'],
        ['cls', 'classOnly']
      ] as const) {
        const value = Number(record[key]);
        if (Number.isFinite(value) && value > 0) shop[field] = value;
      }
      this.shops.set(id, shop);
    }
  }

  /**
   * What a shop stocks, with every item named.
   *
   * The whole point of carrying this: a shop is a property of a *room*, the
   * realm data records which shop a room holds, and so standing in one is
   * enough to know what it sells — without spending a command on `list`.
   * Undefined for a shop number the realm has no stock for, which includes
   * every placeholder row in the table and every realm built before v4.
   */
  shop(id: number): WorldShop | undefined {
    return this.shops.get(id);
  }

  /**
   * What this counter charges for one of this item, in copper, before the
   * buyer's charm (`counterPriceInCopper`). Zero for a thing the realm gives
   * away (`Free` on the listing); null where the file predates the coin
   * (format 47), the realm states no price, or it holds no such row.
   */
  priceAt(item: number, shop: number): number | null {
    const known = this.items.get(item);
    const place = this.shops.get(shop);
    if (known?.price === undefined || known.currency === undefined || place === undefined) {
      return null;
    }
    return counterPriceInCopper(known.price, known.currency, place.markup ?? 0);
  }

  /**
   * Every trainer the realm states, in table order, as `trainersFor` reads one
   * — the shop half of `WorldGraph.trainersTaking`, which knows the rooms.
   */
  trainerRows(): TrainerRow[] {
    const rows: TrainerRow[] = [];
    for (const shop of this.shops.values()) {
      if (shop.kind !== 'trainer') continue;
      const row: TrainerRow = { id: shop.id, name: shop.name };
      if (shop.minLevel !== undefined) row.minLevel = shop.minLevel;
      if (shop.maxLevel !== undefined) row.maxLevel = shop.maxLevel;
      if (shop.classOnly !== undefined) row.classOnly = shop.classOnly;
      if (shop.markup !== undefined) row.markup = shop.markup;
      rows.push(row);
    }
    return rows;
  }

  /**
   * Which shops are known to stock an item of this id.
   *
   * Built once beside `droppers`, out of the stock lists the shop index already
   * carries. By **id**, not by name: a shop stocks rows, and the realm's own
   * data repeats item names across rows.
   */
  stockedBy(item: number): readonly string[] {
    if (this.stockists === null) {
      const index = new Map<number, string[]>();
      for (const shop of this.shops.values()) {
        const name = shop.name.trim();
        if (name.length === 0) continue;
        // Sold at: a shelf the realm restocks, never one that only buys.
        for (const line of shop.items) {
          if (!sells(line)) continue;
          const held = index.get(line.id);
          if (held === undefined) index.set(line.id, [name]);
          else if (!held.includes(name)) held.push(name);
        }
      }
      this.stockists = index;
    }
    return this.stockists.get(item) ?? [];
  }

  // ---------------------------------------------------------------------
  // Spells
  // ---------------------------------------------------------------------

  /** Every spell the realm names, in table order. */
  private spells: WorldSpell[] = [];
  /** The same rows by id — see `spellById` for why this is not a scan. */
  private spellsById = new Map<number, WorldSpell>();
  /** `spellNamed`'s index, built on the first ask. */
  private spellWords: SpellWords | null = null;
  /** `spellsByMessage`'s answer, per ability. */
  private readonly messageRows = new Map<number, ReadonlyMap<number, readonly string[]>>();

  /** The spell index out of the header. Present from v4 on. */
  private loadSpells(raw: unknown): void {
    const spells: WorldSpell[] = [];
    for (const entry of Array.isArray(raw) ? raw : []) {
      if (typeof entry !== 'object' || entry === null) continue;
      const record = entry as Record<string, unknown>;
      const id = Number(record['id']);
      const name = String(record['n'] ?? '').trim();
      if (!Number.isInteger(id) || name.length === 0) continue;
      const spell: WorldSpell = { id, name };
      const short = String(record['short'] ?? '').trim();
      if (short.length > 0) spell.short = short;
      for (const [key, field] of [
        ['level', 'level'],
        ['mana', 'mana'],
        ['energy', 'energy'],
        ['dur', 'duration'],
        // Whether resistance can refuse it — format 20, the same rule.
        ['res', 'resist'],
        // Who may learn it — format 55; absent is the realm's 0.
        ['mt', 'mageryType'],
        ['ml', 'mageryLevel']
      ] as const) {
        const value = Number(record[key]);
        if (Number.isFinite(value) && value > 0) spell[field] = value;
      }
      // Who it may be cast on, format 17: read apart from the loop above
      // because zero is a stated answer, the server's `User` (format 93,
      // GitHub #17). Absent is a spell the realm does not say about.
      const targets = record['tg'];
      if (typeof targets === 'number' && Number.isInteger(targets) && targets >= 0)
        spell.targets = targets;
      /*
       * How much easier or harder than the caster's own figure — format 22.
       *
       * Read on its own and **not** in the loop above, because that loop takes
       * only values above zero and this column is signed: 100 of the shipped
       * realm's spells state a negative difficulty, and a spell that is harder
       * than it looks would have been silently read as one that is neither.
       * Same reason `pw` is read separately.
       */
      const difficulty = Number(record['dif']);
      if (Number.isFinite(difficulty) && difficulty !== 0) spell.difficulty = difficulty;
      // The element — format 34; a file written before it names none.
      const element = spellElementOf(typeof record['at'] === 'number' ? record['at'] : null);
      if (element !== undefined) spell.element = element;
      // What casting it does — format 14, and the whole of what a spell card
      // said nothing about: 1,985 of the realm's 1,990 spells carry these.
      const abilities = readAbilities(record);
      if (abilities.length > 0) spell.abilities = abilities;
      /*
       * And how much of it — format 16. The `Abil-n` row above names what a
       * spell affects; on 1,410 spells the magnitude is here instead, and the
       * card read `M.R. 0` off a column the realm genuinely holds a zero in.
       * A realm converted by an older build states none of this and says
       * nothing rather than zero, which is the same answer as always.
       */
      const power = readPair(record['pw']);
      if (power !== null) spell.power = power;
      const cap = Number(record['cap']);
      if (Number.isFinite(cap) && cap > 0) spell.cap = cap;
      for (const [key, field] of [
        ['mig', 'minGrowth'],
        ['mag', 'maxGrowth'],
        ['dug', 'durationGrowth']
      ] as const) {
        const pair = readPair(record[key]);
        if (pair !== null) spell[field] = pair;
      }
      /*
       * What it does to somebody standing in a room that casts it — format 30.
       * Absent on a realm converted before this reader existed, which reads as
       * *this spell harms nobody standing in the room* — the answer every
       * realm gave until now, and the one this exists to correct.
       */
      const hazard = readHazard(record['hz'], (item) => this.holdable(item));
      if (hazard !== null) spell.hazard = hazard;
      const script = asScriptLines(record['st']);
      if (script !== null) spell.script = script;
      // Where its script always lands whoever it is cast on (format 95): the vine bridge's mud pits.
      const draw = asScriptDraw(record['dw']);
      if (draw !== null) spell.draw = draw;
      // Takes every spell off whoever it is cast on (format 63): a token's negate magic.
      if (record['ng'] === 1) spell.negates = true;
      // Who one cast brings into the caster's room (format 60).
      const summons = picksRead(record['sm']);
      if (summons.length > 0) spell.summons = summons;
      // Where a script teaches it (format 68), read as an item's is.
      const from = readHandovers(record['from']);
      if (from.length > 0) spell.from = from;
      spells.push(spell);
    }
    this.spells = spells;
    this.spellsById = new Map(spells.map((spell) => [spell.id, spell]));
    this.spellWords = null;
    this.messageRows.clear();
  }

  /** `scrollsOf`'s index, built on the first ask: the items reading teaches each spell. */
  private scrollRows: Map<number, SpellScrollRow[]> | null = null;

  /**
   * The items whose reading teaches a spell (`LearnSp`), by name, each with
   * its price and the shops that sell it: the scroll half of where a spell
   * is learned (todo 71). The trainer half is the spell's own `from`.
   */
  scrollsOf(spell: number): SpellScrollRow[] {
    if (this.scrollRows === null) {
      const rows = new Map<number, SpellScrollRow[]>();
      for (const item of this.items.values()) {
        for (const id of taughtBy(item)) {
          const row: SpellScrollRow = { id: item.id, name: item.name };
          if (item.price !== undefined) row.price = item.price;
          if (item.shops !== undefined) row.shops = item.shops;
          const held = rows.get(id);
          if (held === undefined) rows.set(id, [row]);
          else held.push(row);
        }
      }
      this.scrollRows = rows;
    }
    return this.scrollRows.get(spell) ?? [];
  }

  /**
   * The classes whose magery lets them learn a spell, by row id; empty for a
   * spell of magery type 0, which every class passes and none is for.
   */
  castersOf(spell: Pick<WorldSpell, 'mageryType' | 'mageryLevel'>): number[] {
    if ((spell.mageryType ?? 0) === 0) return [];
    return this.classes.flatMap((entry) =>
      entry.mageryType !== undefined &&
      mageryRefusal(spell, entry.mageryType, entry.magery ?? 0) === null
        ? [entry.id]
        : []
    );
  }

  /**
   * The realm's row for a spell id, or null.
   *
   * The room's own `Spell` column holds an id, not a word, so `spellNamed`
   * cannot answer it — a room that heals you and a room that drowns you are
   * the same column and only the row tells them apart.
   */
  /**
   * The spell the realm numbers this, or null.
   *
   * Indexed rather than scanned: the router asks this **once per room it
   * expands** since a room's own spell started pricing the way through it
   * (todo 01), and a linear walk of 2,094 rows inside an A* over 57,511 rooms
   * is the hidden `O(N²)` the standards name — measured at 430ms a route
   * against 27ms with the map.
   */
  spellById(id: number): WorldSpell | null {
    return this.spellsById.get(id) ?? null;
  }

  /**
   * The spell a name or abbreviation names exactly, or null.
   *
   * Case-insensitive, exact only: the wire prints a spell's whole name in a
   * cast confirmation, so a prefix match here would let `bless` resolve to
   * whichever of the realm's blessings sorts first — the confidently wrong
   * answer this codebase refuses everywhere. The abbreviation is accepted
   * because it is the realm's own second spelling of the same row. Null is
   * *the realm does not name it*, which for a converted derivative realm is a
   * real answer and never an error.
   *
   * Read from an index built once per table. A character update asks this for
   * every effect up, blessing configured and spell in the book, and walking
   * the table each time was a third of main's time reading a session
   * (2026-12-06).
   */
  spellNamed(word: string): WorldSpell | null {
    const needle = word.trim().toLowerCase();
    if (needle.length === 0) return null;
    this.spellWords ??= spellWordsOf(this.spells);
    return this.spellWords.byName.get(needle) ?? this.spellWords.byShort.get(needle) ?? null;
  }

  /**
   * Spells matching a name fragment, best first.
   *
   * A prefix match sorts ahead of a match anywhere, because somebody typing
   * `heal` means the spell called Heal rather than the eleven with "heal"
   * somewhere in the name. Bounded — a card shows a list, not a table.
   */
  searchSpells(query: string, limit = 40): WorldSpell[] {
    const needle = query.trim().toLowerCase();
    if (needle.length === 0) return this.spells.slice(0, limit);
    const hits: Array<{ spell: WorldSpell; rank: number }> = [];
    for (const spell of this.spells) {
      const name = spell.name.toLowerCase();
      const short = spell.short?.toLowerCase() ?? '';
      const rank = name.startsWith(needle) || short === needle ? 0 : name.includes(needle) ? 1 : -1;
      if (rank < 0) continue;
      hits.push({ spell, rank });
    }
    return hits
      .sort((a, b) => a.rank - b.rank || a.spell.name.localeCompare(b.spell.name))
      .slice(0, limit)
      .map((hit) => hit.spell);
  }

  /**
   * Every spell a player could cast, named for a settings picker.
   *
   * The `isCastable` discriminator `names()` already uses, for the same
   * reason: the realm's `Spells` table is every *effect* the engine has, and
   * offering `fall` and `sdf` in a picker would be the false-spell field the
   * console rule exists to prevent. Sorted by name, because a picker filters
   * as somebody types and its resting order should read as a list.
   */
  castableSpells(): SpellOption[] {
    return this.spells
      .filter(isCastable)
      .map((spell) =>
        spellOptionOf({ name: spell.name, short: spell.short ?? null }, spell, (id) =>
          this.spellById(id)
        )
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Each `Messages` row a message ability names → the realm's spells naming
   * it. `ConfuseMsg` (101) gives the rows a fumble prints (todo 05): thirty-odd
   * on Paradigm, `You retch uncontrollably!` among them, which the classifier
   * reads as `command-fumbled`. `DescMsg` (115) gives the record a spell's
   * sentences come from, so a renamed spell is read by the stock sentences
   * (`withRealmSpellNames`, todo 824).
   */
  spellsByMessage(ability: number): ReadonlyMap<number, readonly string[]> {
    let rows = this.messageRows.get(ability);
    if (rows === undefined) {
      const built = new Map<number, string[]>();
      for (const spell of this.spells) {
        for (const [id, value] of spell.abilities ?? []) {
          if (id !== ability || value <= 0) continue;
          const names = built.get(value);
          if (names === undefined) built.set(value, [spell.name]);
          else names.push(spell.name);
        }
      }
      rows = built;
      this.messageRows.set(ability, rows);
    }
    return rows;
  }

  /** How many spells the realm named. Zero on a realm built before v4. */
  get spellCount(): number {
    return this.spells.length;
  }

  /**
   * What a room's own spell does to whoever stands in it, or null.
   *
   * The room carries a spell id; the hazard is on the spell, because 159
   * spells cover 13,603 rooms and writing the same answer onto each of the 845
   * Silver River rooms would be a megabyte for nothing. This is the join, and
   * the one place it is made — `Traveller.hazard`, the route's own steps and
   * the room quick view all come through here.
   *
   * Null for a room with no spell, a spell the realm does not hold, and a
   * spell whose chain reaches nothing worth pricing. The last is the ordinary
   * case: two thirds of the realm's room spells are scenery.
   */
  hazardOf(room: WorldRoom, who?: GateFacts | null, ward?: SpellWard): SpellHazard | null {
    if (room.spell === undefined) return null;
    const spell = this.spellById(room.spell);
    // A worn item that negates the spell takes the whole cast off its wearer,
    // the room's own tick included: `ApplyRoomCastSpell` casts it through the
    // same `RollAndApplySpellAbilities` check (`Spell.cs:970-1060`). Rayzor's
    // phoenix feather and the lava rooms' magma heat, 2026-11-06.
    if (spell === null || wardedFrom(spell, ward)) return null;
    // A poison-typed spell's own damage is 0 where ImmuPoison sums to 100 (`hazardWarded`).
    const hazard = hazardWarded(spell, ward);
    /*
     * Narrowed to the character being planned for, where the realm gates an
     * effect on level, alignment, class or the room and the client knows (todo 01).
     * Every reader narrows through `hazardFor`: here for a room asked about,
     * and on the Room card for the room stood in, so a level-up there shows
     * without a move (todo 72). `hazardFor` keeps the whole hazard
     * for what is unstated, which is the ordinary refuse-rather-than-guess
     * answer and what every caller got before.
     */
    return hazard === null ? null : hazardFor(hazard, who);
  }

  /** Whether a spell, or what it ends in, takes one of `spells` off the character. */
  killsAny(spell: number, spells: ReadonlySet<number>): boolean {
    return this.killsWithin(spell, spells, 0);
  }

  /** `killsAny` down the `EndCast` chain, `depth` links in; given up past four. */
  private killsWithin(spell: number, spells: ReadonlySet<number>, depth: number): boolean {
    if (depth > 4) return false;
    const row = this.spellById(spell);
    if (row === null) return false;
    for (const [ability, value] of row.abilities ?? []) {
      if (ability === HAZARD_ABILITY.killSpell && spells.has(value)) return true;
      if (
        ability === HAZARD_ABILITY.endCast &&
        value > 0 &&
        this.killsWithin(value, spells, depth + 1)
      )
        return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------
  // Races and classes
  // ---------------------------------------------------------------------

  /** The realm's races and classes, in table order. Empty before v10. */
  private races: WorldRace[] = [];
  private classes: WorldClass[] = [];

  /**
   * The race index out of the header. Present from v10 on.
   *
   * A stat range is written as a two-element array and is kept only when both
   * ends are numbers — half a range is not a range, and a maximum drawn against
   * a missing minimum reads as one starting at zero.
   */
  private loadRaces(raw: unknown): void {
    const races: WorldRace[] = [];
    for (const entry of Array.isArray(raw) ? raw : []) {
      if (typeof entry !== 'object' || entry === null) continue;
      const record = entry as Record<string, unknown>;
      const id = Number(record['id']);
      const name = String(record['n'] ?? '').trim();
      if (!Number.isInteger(id) || name.length === 0) continue;
      const race: WorldRace = { id, name };
      for (const key of ['int', 'wil', 'str', 'hea', 'agl', 'chm'] as const) {
        const pair = record[key];
        if (!Array.isArray(pair) || pair.length !== 2) continue;
        const low = Number(pair[0]);
        const high = Number(pair[1]);
        if (!Number.isFinite(low) || !Number.isFinite(high)) continue;
        race[key] = [low, high];
      }
      const hp = Number(record['hpPerLevel']);
      if (Number.isFinite(hp) && hp > 0) race.hpPerLevel = hp;
      // Read separately from the hit points, and **without the sign filter**:
      // this is a term of `100 + race + class`, and stock MajorMUD prices a
      // Thief at -20. See `indexRaces` in `buildRealm.ts`.
      const exp = Number(record['expTable']);
      if (Number.isFinite(exp) && exp !== 0) race.expTable = exp;
      // What the race grants — format 14.
      const abilities = readAbilities(record);
      if (abilities.length > 0) race.abilities = abilities;
      races.push(race);
    }
    this.races = races;
  }

  /** The class index out of the header. Present from v10 on. */
  private loadClasses(raw: unknown): void {
    const classes: WorldClass[] = [];
    for (const entry of Array.isArray(raw) ? raw : []) {
      if (typeof entry !== 'object' || entry === null) continue;
      const record = entry as Record<string, unknown>;
      const id = Number(record['id']);
      const name = String(record['n'] ?? '').trim();
      if (!Number.isInteger(id) || name.length === 0) continue;
      const entryOut: WorldClass = { id, name };
      for (const key of ['magery', 'combat'] as const) {
        const value = Number(record[key]);
        if (Number.isFinite(value) && value > 0) entryOut[key] = value;
      }
      // What it may wield and wear — format 48. Zero is a code, so only absent is dropped.
      const weaponType = record['wpn'];
      if (typeof weaponType === 'number' && Number.isInteger(weaponType))
        entryOut.weaponType = weaponType;
      const armourType = record['arm'];
      if (typeof armourType === 'number' && Number.isInteger(armourType))
        entryOut.armourType = armourType;
      // Who may learn what — format 55. Zero is a code, so only absent is dropped.
      const mageryType = record['mt'];
      if (typeof mageryType === 'number' && Number.isInteger(mageryType))
        entryOut.mageryType = mageryType;
      // Negative is a real price here; see `loadRaces`.
      const exp = Number(record['expTable']);
      if (Number.isFinite(exp) && exp !== 0) entryOut.expTable = exp;
      // What the class grants — format 14.
      const abilities = readAbilities(record);
      if (abilities.length > 0) entryOut.abilities = abilities;
      classes.push(entryOut);
    }
    this.classes = classes;
  }

  /**
   * The realm's class table as `{ id: name }`, for an ability whose value is a
   * class id rather than a magnitude. See `WorldLookup.classNames`.
   *
   * Built per call rather than cached: fifteen entries, and a lookup is a
   * click. A cache here would be a second copy of a table that already exists.
   */
  private classNames(): Record<number, string> {
    return namesById(this.classes);
  }

  /**
   * The class and race tables as `{ id: name }`, for naming a restriction.
   *
   * Public because the equip check needs both: an item restricted to classes
   * 3, 4, 5 and 6 has to be able to say *Paladin, Cleric, Priest or
   * Missionary*, and a bare list of numbers is the half-read `WorldLookup`
   * already carries `classNames` to avoid.
   */
  namedClasses(): Record<number, string> {
    return namesById(this.classes);
  }

  namedRaces(): Record<number, string> {
    return namesById(this.races);
  }

  /**
   * The realm's row id for a race or a class the stat sheet named.
   *
   * The sheet prints the realm's own word — `Race: Halfling`, `Class: Mystic`
   * (capture 007) — and the restrictions on an item are row *ids*, so somebody
   * has to join the two. Here, because this is where the tables are: a
   * renderer doing it would need both tables shipped to it, and a second
   * spelling of `Half-Ogre` deciding whether a helm goes on is exactly the
   * kind of drift this project keeps out of the renderer.
   *
   * Case-insensitive and trimmed. `null` for a word no table has, which is a
   * first-class answer — a realm converted before v10 names no races at all,
   * and the caller treats unknown as *not ruled out* rather than as refused.
   */
  raceId(name: string): number | null {
    return idNamed(this.races, name);
  }

  /**
   * What the realm says a race grants — its `Abil-n` pairs — by the word the
   * stat sheet prints, or null for a race no table names.
   *
   * Null rather than an empty list, because the two are different facts: a
   * Human carries no abilities and sees by nothing, and a race the realm
   * cannot place is one whose night vision is unknown. `src/shared/light.ts`
   * reads the difference.
   */
  raceAbilities(name: string): Array<[number, number]> | null {
    const found = rowNamed(this.races, name);
    if (!found) return null;
    return found.abilities ?? [];
  }

  /**
   * What the realm says a race's six attributes run between, by the word the
   * stat sheet prints, or null for a race no table names.
   *
   * The floor is what creation rolls and the ceiling is what training reaches
   * — a Kang's strength is 55 to 160 — so a number on its own says nothing and
   * the same number against this says how far up the race's own range this
   * character has come. An attribute the realm states no range for is left
   * out rather than given the table's widest, which would read as a range
   * somebody could act on.
   */
  raceSpans(name: string): AttributeSpans | null {
    const found = rowNamed(this.races, name);
    if (!found) return null;
    const spans: AttributeSpans = {};
    if (found.str) spans.strength = found.str;
    if (found.int) spans.intellect = found.int;
    if (found.wil) spans.willpower = found.wil;
    if (found.agl) spans.agility = found.agl;
    if (found.hea) spans.health = found.hea;
    if (found.chm) spans.charm = found.chm;
    return spans;
  }

  /**
   * What this race and class pay per level, as a percentage of the base table.
   *
   * `100 + race.ExpTable + class.ExpTable`, which is the whole of it: the two
   * columns are *additions* to a base rate of 100, not multipliers of it. Two
   * characters' tables recorded off the wire give it exactly — a Gaunt One
   * Mystic (120 + 420) at 6,400 for level 2 and a Kang Paladin (150 + 490) at
   * 7,400 — and MMUD-Explorer composes its own chart number the same way.
   * `src/shared/experience.ts` has the measurement and what it does not settle.
   *
   * **Null unless the realm names both**, because a missing term is not a zero
   * one: a realm converted before v10 carries no race table at all, and
   * charging such a character the base rate would put a plausible, wrong number
   * where the card should be saying it does not know. A row the realm *has*
   * with no `ExpTable` column contributes nothing, which is what absent means
   * there — the builder writes the column only when it is non-zero.
   */
  experiencePercent(race: string, className: string): number | null {
    const found = rowNamed(this.races, race);
    const taken = rowNamed(this.classes, className);
    if (!found || !taken) return null;
    return 100 + (found.expTable ?? 0) + (taken.expTable ?? 0);
  }

  /**
   * The realm's own row for a class name.
   *
   * `CombatLVL` and `MageryLVL` are inputs to the server's own accuracy, swing
   * and mana-regeneration formulas (`shared/prowess.ts`) and the stat sheet
   * prints neither — the realm is the only place either is stated. Null for a
   * name the realm cannot place, and for a realm converted before v10, which
   * carries no class table at all.
   */
  classNamed(name: string): WorldClass | null {
    return rowNamed(this.classes, name) ?? null;
  }

  // ---------------------------------------------------------------------
  // Across the tables
  // ---------------------------------------------------------------------

  /**
   * Every name the realm knows, for the console to recognise on hover.
   *
   * Shipped once per session rather than looked up per row: a link provider
   * is asked about the row under the pointer, and a round trip to main per
   * hover is a round trip per hover.
   *
   * **Only the spells a player could cast.** The realm's `Spells` table is not
   * a spellbook — it is every *effect* the engine has, and 848 of the shipped
   * realm's 2,094 rows name no level, mana, energy or abbreviation because
   * nobody casts them: a monster's `spits`, `gazes` and `breathes a jet of
   * frost`, an item's `food` and `drink`, and bare engine words like `fall`,
   * `pool` and `sdf`. Linked on sight they turn ordinary prose into a field of
   * false spells — which is how `Encumbrance:` in an inventory listing came to
   * offer a spell card reading "encumbrance · SPELL · Lasts 1" (id 1236, the
   * effect behind being overloaded).
   *
   * The four fields are the discriminator rather than a list of words to
   * refuse, because the table is realm data and the next realm's effect rows
   * are different words. Every castable spell states at least one of them:
   * `harm` and `mend` carry no abbreviation and are kept by their level and
   * mana, and all 1,246 with any signal survive.
   *
   * `lookup` and the Reference card still search the whole table — somebody
   * asking about `encumbrance` by name should get the realm's answer. This
   * governs only what is underlined without being asked.
   *
   * All but the rooms', which `WorldGraph.names` adds.
   */
  names(): Omit<WorldNames, 'rooms'> {
    return {
      /*
       * Every item name the realm has, not only the ones the detail index
       * carries: recognising a thing is a different question from pricing it,
       * and the two shared a list until `You notice large sign, small sign
       * here.` turned out to name nothing the console knew. A realm converted
       * before v11 ships none, and falls back to the detail index's keys.
       */
      items: this.itemNames.length > 0 ? this.itemNames : [...this.itemsByName.keys()],
      mobs: [...this.mobs.keys()],
      spells: this.spells.filter(isCastable).map((spell) => spell.name.toLowerCase()),
      races: this.races.map((race) => race.name.toLowerCase()),
      classes: this.classes.map((entry) => entry.name.toLowerCase())
    };
  }

  /**
   * Everything the realm knows about a name, whatever kind of thing it is.
   *
   * One query across monsters, items and spells, because the person asking has
   * a *name* — off a room listing, a pack, a shop shelf — and should not have
   * to know which table answers it. Prefix matches sort first within each
   * kind; each list is capped separately so eleven "heal" spells cannot crowd
   * out the one monster that also matched.
   *
   * The catalogue's half: each monster is the fold and each item its row, and
   * `WorldGraph.lookup` answers them for a room.
   */
  lookup(query: string, limit = 12): WorldLookup {
    const needle = query.trim().toLowerCase();
    if (needle.length === 0) {
      return NO_LOOKUP;
    }

    const rank = (name: string): number =>
      name.startsWith(needle) ? 0 : name.includes(needle) ? 1 : -1;
    const best = <T>(all: Iterable<[string, T]>): T[] => {
      const hits: Array<{ value: T; name: string; rank: number }> = [];
      for (const [name, value] of all) {
        const r = rank(name);
        if (r >= 0) hits.push({ value, name, rank: r });
      }
      return hits
        .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name))
        .slice(0, limit)
        .map((hit) => hit.value);
    };

    /*
     * A name the server printed with a modifier on it matches nothing as
     * typed, and the answer to it is one specific monster rather than a list —
     * so the fallback is an exact lookup and never the substring search above.
     * Dropping words *and* matching loosely is how `small rat of doom` comes
     * back confidently as something called `doom`.
     */
    let mobs = best(this.mobs.entries());
    if (mobs.length === 0) {
      const printed = this.mobAsPrinted(needle);
      if (printed) mobs = [printed];
    }

    const items = best(
      [...this.itemsByName.values()].map((item) => [item.name.toLowerCase(), item] as const)
    );
    const spells = this.searchSpells(query, limit).map((spell) => {
      const scrolls = this.scrollsOf(spell.id);
      const casters = this.castersOf(spell);
      return {
        ...spell,
        ...(scrolls.length > 0 && { scrolls }),
        ...(casters.length > 0 && { casters })
      };
    });
    /*
     * Two closed vocabularies of thirteen and fifteen, so the same ranking
     * over the whole list costs nothing and needs no separate search method.
     */
    const races = best(this.races.map((race) => [race.name.toLowerCase(), race] as const));
    const classes = best(this.classes.map((entry) => [entry.name.toLowerCase(), entry] as const));
    const fought = fightSpells(mobs, (id) => this.spellById(id));
    const rows = [...mobs, ...items, ...spells, ...races, ...classes, ...Object.values(fought)];
    return {
      mobs,
      items,
      spells,
      races,
      classes,
      classNames: this.classNames(),
      raceNames: this.namedRaces(),
      referred: this.referredNames(rows.flatMap((row) => row.abilities ?? [])),
      fightSpells: fought
    };
  }

  /**
   * The names of the rows these effects point at by id, for `readEffects`.
   * A value no row answers to is left out, and the effect keeps its number.
   */
  referredNames(pairs: ReadonlyArray<readonly [number, number]>): ReferredNames {
    const names = emptyReferredNames();
    for (const [id, value] of pairs) {
      const table = ABILITY_REFERS[id];
      if (table === undefined) continue;
      const name = this.rowName(table, value)?.trim();
      if (name !== undefined && name.length > 0) names[table][value] = name;
    }
    return names;
  }

  private rowName(table: ReferredTable, id: number): string | undefined {
    switch (table) {
      case 'spell':
        return this.spellById(id)?.name;
      case 'mob':
        return this.mobById(id)?.name;
      case 'item':
        return this.items.get(id)?.name;
      default: {
        const never: never = table;
        return never;
      }
    }
  }
}

/**
 * Whether a spell row is one a player could cast, and so worth linking on
 * sight. See `names()` for why the realm's spell table holds far more than
 * spells; a row stating none of these four is an engine effect, not a spell
 * anybody knows the name of.
 */
function isCastable(spell: WorldSpell): boolean {
  return (
    spell.short !== undefined ||
    spell.level !== undefined ||
    spell.mana !== undefined ||
    spell.energy !== undefined
  );
}

/**
 * What the person behind a counter is called, from the kind of counter.
 *
 * The **only** sound source for an NPC's role: the realm records which shop a
 * room holds and what kind it is, so `mariana` in a room holding shop 202 is a
 * shopkeeper. Nothing else in the data says what a creature *does* —
 * `Monsters.Type` was measured and does not (see `MobEntity.realmType`) — so
 * a room with no shop leaves `npcType` undefined rather than guessing.
 *
 * There is no `guard` and no `quest` here, deliberately, for the reason the
 * Room card's faces have no healer: do not invent a kind the realm cannot
 * distinguish.
 */
const NPC_ROLE_OF: Readonly<Record<ShopKind, NonNullable<NpcEntity['npcType']> | undefined>> = {
  shop: 'shopkeeper',
  bank: 'banker',
  trainer: 'trainer',
  inn: 'innkeeper',
  tavern: 'tavernkeeper',
  temple: 'priest'
};

/**
 * The realm format that first wrote `BuiltMob.pf`, so a name without one can
 * be told apart from a file that never had them. `buildRealm.ts` numbers the
 * formats; this is the one row of that table the reader has to know.
 */
const PROFILES_SINCE = 20;

/** The realm format that first wrote a monster's experience (`BuiltMob.xp`). */
const WORTH_SINCE = 12;

/**
 * Whether the realm offers any way to be holding an item: it can be picked up,
 * or something sells, stocks, drops or hands it over. An unknown item is
 * holdable. `stocked` is asked last, since it scans the shops.
 */
export function offersHolding(item: WorldItem | undefined, stocked: () => boolean): boolean {
  if (item === undefined || item.gettable !== false) return true;
  return (
    (item.shops?.length ?? 0) > 0 ||
    (item.mobs?.length ?? 0) > 0 ||
    (item.from?.length ?? 0) > 0 ||
    stocked()
  );
}

/**
 * A column's number where it is above zero. Zero and absent are one answer: a
 * monster with no armour and a realm that never stated one are the same fact.
 */
function positiveIn(record: Record<string, unknown>, key: string): number | undefined {
  const value = Number(record[key]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Whether a `BuiltMob` or `BuiltMobRow` states any experience, on itself or a row. */
function statesWorth(entry: unknown): boolean {
  if (typeof entry !== 'object' || entry === null) return false;
  const record = entry as Record<string, unknown>;
  if (positiveIn(record, 'xp') !== undefined) return true;
  return Array.isArray(record['rw']) && record['rw'].some(statesWorth);
}

/** The realm format that states the coin a price is counted in (`BuiltItem.cur`). */
const CURRENCY_SINCE = 47;

/** The realm format that states a monster's coins (`BuiltMob.cs`). */
const COINS_SINCE = 49;

/** Format 14: a monster's `Abil-n` (`BuiltMob.ab`), absent where it states none. */
const ABILITIES_SINCE = 14;

/** Format 57: each of a name's rows carries its own `Abil-n` (`BuiltMobRow.ab`). */
const ROW_ABILITIES_SINCE = 57;

/** Format 101: each of a name's rows says whether attacking it costs alignment (`BuiltMobRow.ep`). */
const ROW_COST_SINCE = 101;

/**
 * `BuiltMob.cs` / `BuiltMobRow.cs` back into coin maxima. Absent from a file
 * that has them is a monster carrying none; absent before format 49 is unknown.
 */
function readCoins(raw: unknown, version: number): CoinMaxima | undefined {
  const figures = Array.isArray(raw) ? raw.map(Number) : [];
  const at = (coin: Denomination): number => {
    const value = figures[DENOMINATIONS.indexOf(coin)];
    return value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;
  };
  if (figures.length === 0 && version < COINS_SINCE) return undefined;
  return coinMaximaOf(at);
}

/**
 * One item row's rules on who may use it, under the entity's names for them:
 * the one mapping `fillFromRow` and the shared-name variants both read.
 * Only the fields the row states.
 */
function useRulesOf(row: WorldItem): ItemUseRules {
  const { slot, classes, races, minLevel, kind, weapon, armour, abilities } = row;
  const rules: ItemUseRules = {
    realmSlot: slot,
    classes,
    races,
    minLevel,
    kind,
    weapon,
    armour,
    abilities
  };
  for (const key of Object.keys(rules) as (keyof ItemUseRules)[]) {
    if (rules[key] === undefined) delete rules[key];
  }
  return rules;
}

/**
 * A monster entity, re-answered by one of the realm's rows rather than by the
 * fold of every row sharing its name.
 *
 * Every magnitude is replaced rather than merged, absences included: a row
 * that states no armour is a row with no armour, and keeping the fold's figure
 * for it would put another row's armour class on this one. Nothing else on the
 * entity is the realm's to say — `charmed` and `rawName` came off the wire.
 */
function overlayRow(entity: MobEntity, row: WorldMobRow | undefined): void {
  if (row === undefined) return;
  entity.row = namedHere(row.id);
  entity.hp = row.hp;
  delete entity.span;
  entity.disposition = row.disposition;
  // One row is certain about itself; the fold's doubt was about its twins.
  entity.uncertain = false;
  entity.armour = row.armour;
  entity.damageResist = row.damageResist;
  entity.magicResist = row.magicResist;
  entity.experience = row.experience;
  entity.regen = row.regen;
  entity.regenHours = row.regenHours;
  entity.gameLimit = row.gameLimit;
  entity.coins = row.coins;
  entity.follows = row.follows;
  entity.averageDamage = row.averageDamage;
  entity.charmLevel = row.charmLevel;
  entity.undead = row.undead;
  entity.costly = costOfRow(row, entity.costly);
  overlayAbilities(entity, row);
  if (entity.profiles !== undefined) entity.profiles = row.profile === null ? [] : [row.profile];
}

/** What attacking this one row costs, or the name's answer where the file has none per row. */
function costOfRow(row: WorldMobRow, folded: AlignmentCost): AlignmentCost {
  return row.costsAlignment === undefined ? folded : shareOfRows([row.costsAlignment]);
}

/**
 * A row's own effects and nature in place of the name's (format 57). An older
 * file carries none per row, and the name's stand.
 */
function overlayAbilities(
  onto: Pick<WorldMob, 'abilities' | 'nature'>,
  row: Pick<WorldMobRow, 'abilities' | 'nature'>
): void {
  if (row.nature !== undefined) onto.nature = row.nature;
  if (row.abilities === undefined) return;
  if (row.abilities.length > 0) onto.abilities = row.abilities;
  else delete onto.abilities;
}

/**
 * A row a room names outright — its lair descriptor or its resident.
 *
 * The strongest evidence there is and the only kind that needs no search: the
 * realm states the number, so there is no nearer row and no margin to weigh.
 * `steps: 0` and no radius say exactly that, which is what `MobRowChoice.how`
 * already means by `here`.
 */
function namedHere(id: number): MobRowChoice {
  return { id, how: 'here', steps: 0, beyond: null };
}

/**
 * The fold, answering as one of its rows.
 *
 * `overlayRow`'s twin for the shape the realm's tables are read in, and the
 * reason there are two: a `MobEntity` is built from a name off the wire and
 * filled in on the way out, a `WorldMob` is the shared record every reader
 * holds and must never be written to. Every magnitude the fold took the worst
 * of becomes this row's own, and `span` goes with them — one row is certain
 * about itself, and the doubt was always about its twins.
 */
export function mobAsRow(mob: WorldMob, row: WorldMobRow, choice: MobRowChoice): WorldMob {
  const resolved: WorldMob = {
    ...mob,
    hp: row.hp,
    disposition: row.disposition,
    uncertain: false,
    row: choice
  };
  delete resolved.span;
  resolved.armour = row.armour;
  resolved.damageResist = row.damageResist;
  resolved.magicResist = row.magicResist;
  resolved.experience = row.experience;
  resolved.regen = row.regen;
  resolved.regenHours = row.regenHours;
  resolved.gameLimit = row.gameLimit;
  resolved.coins = row.coins;
  resolved.follows = row.follows;
  resolved.averageDamage = row.averageDamage;
  resolved.charmLevel = row.charmLevel;
  resolved.undead = row.undead;
  resolved.costly = costOfRow(row, mob.costly);
  overlayAbilities(resolved, row);
  if (row.asks === undefined) delete resolved.asks;
  else resolved.asks = row.asks;
  if (mob.profiles !== undefined) resolved.profiles = row.profile === null ? [] : [row.profile];
  return resolved;
}

/** Every figure in a compact slot is a finite number, or the slot is dropped. */
function figures(slot: unknown): number[] | null {
  return Array.isArray(slot) &&
    slot.every((each): each is number => typeof each === 'number' && Number.isFinite(each))
    ? slot
    : null;
}

/**
 * `BuiltMob.pf` back into profiles — format 20.
 *
 * The boundary rule `readAbilities` follows, one field along: a slot that is
 * not the shape `compactProfile` writes is dropped rather than repaired,
 * because the converter is the only writer of this file and anything else is
 * a bug there. A profile that comes back with nothing in it is not one.
 */
function readProfiles(raw: unknown): MobProfile[] {
  const profiles: MobProfile[] = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const attacks: MobAttack[] = [];
    for (const slot of Array.isArray(record['a']) ? record['a'] : []) {
      const row = figures(slot);
      if (row === null) continue;
      if (row[0] === 1 && row.length === 7) {
        const attack: MobAttack = {
          kind: 'melee',
          chance: row[1]!,
          accuracy: row[2]!,
          min: row[3]!,
          max: row[4]!,
          energy: row[5]!
        };
        if (row[6]! > 0) attack.onHit = row[6]!;
        attacks.push(attack);
      } else if (row[0] === 2 && row.length === 6) {
        attacks.push({
          kind: 'spell',
          chance: row[1]!,
          spell: row[2]!,
          castChance: row[3]!,
          level: row[4]!,
          energy: row[5]!
        });
      }
    }
    const casts: MobCast[] = [];
    for (const slot of Array.isArray(record['c']) ? record['c'] : []) {
      const row = figures(slot);
      if (row === null || row.length !== 3) continue;
      casts.push({ spell: row[0]!, chance: row[1]!, level: row[2]! });
    }
    if (attacks.length > 0 || casts.length > 0) profiles.push({ attacks, casts });
  }
  return profiles;
}

/**
 * The `[id, value]` effect pairs off a realm record, whatever kind it is.
 *
 * Items have carried these since format 12; monsters, spells, races and
 * classes since format 14. Kept as the realm's own numbers — `shared/abilities.ts`
 * names them where they are shown, because the *reading* is a claim from
 * another client's source and may be corrected.
 *
 * A malformed pair is dropped rather than repaired: a realm file this client
 * wrote is the only source, so a shape that is not a pair of numbers is a bug
 * here and not a derivative being different. An absent field is an empty list,
 * which is what a realm built before the format that added it produces — the
 * same answer as a row the realm states no effects for, and every consumer
 * already draws nothing for it.
 */
function readAbilities(record: Record<string, unknown>): Array<[number, number]> {
  return Array.isArray(record['ab'])
    ? record['ab'].filter(
        (pair): pair is [number, number] =>
          Array.isArray(pair) &&
          pair.length === 2 &&
          typeof pair[0] === 'number' &&
          typeof pair[1] === 'number'
      )
    : [];
}

/** `BuiltAsk` back into answers (format 72); an entry not that shape is dropped, as `readAbilities` drops one. */
function readAsks(raw: unknown): MobAsk[] {
  const names = (value: unknown): string[] | undefined =>
    Array.isArray(value) && value.length > 0 && value.every((name) => typeof name === 'string')
      ? (value as string[])
      : undefined;
  const asks: MobAsk[] = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const word = record['w'];
    if (typeof word !== 'string' || word.length === 0) continue;
    const ask: MobAsk = { word };
    const gives = names(record['g']);
    const takes = names(record['t']);
    const teaches = names(record['s']);
    if (gives !== undefined) ask.gives = gives;
    if (takes !== undefined) ask.takes = takes;
    if (teaches !== undefined) ask.teaches = teaches;
    const copper = positiveIn(record, 'p');
    if (copper !== undefined) ask.copper = copper;
    asks.push(ask);
  }
  return asks;
}

/**
 * A `[number, number]` the realm file states, or null.
 *
 * The same boundary rule `readAbilities` follows one field along: a shape that
 * is not a pair of finite numbers is dropped rather than repaired, because the
 * only writer of this file is `buildRealm` and anything else is a bug here. A
 * realm converted before format 16 states none of these, which reads as null —
 * *the realm does not say*, never zero.
 */
function readPair(value: unknown): [number, number] | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [a, b] = value;
  if (typeof a !== 'number' || typeof b !== 'number') return null;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return [a, b];
}

/**
 * A room spell's hazard, from a record written by `buildRealm` — format 30.
 *
 * The same boundary rule `readPair` follows: a shape that is not what
 * `BuiltSpellHazard` writes is dropped rather than repaired. Absent on every
 * realm converted before this existed, which reads as *no hazard* — the answer
 * the client gave for every room until now.
 */
function readHazard(value: unknown, holdable: (item: number) => boolean): SpellHazard | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const hazard: SpellHazard = {};
  const damage = Number(record['d']);
  if (Number.isFinite(damage) && damage > 0) hazard.damage = damage;
  if (record['tp'] === 1) hazard.relocates = true;
  if (record['sm'] === 1) hazard.summons = true;
  if (record['u'] === 1) hazard.unread = true;
  const reach = readReach(record['r'], hazard, holdable);
  if (reach !== null) hazard.reach = reach;
  const avoidedBy = outrightStoppers(reach ?? {}, 'fails');
  if (avoidedBy.length > 0) hazard.avoidedBy = avoidedBy;
  const avoidedBySpell = outrightStoppers(reach ?? {}, 'wards');
  if (avoidedBySpell.length > 0) hazard.avoidedBySpell = avoidedBySpell;
  // Nothing stated at all is nothing to carry: the writer omits a spell whose
  // chain reaches no harm, so an empty object here is a row that says nothing.
  return Object.keys(hazard).length > 0 ? hazard : null;
}

/**
 * Each effect's ways in (format 81, `[min, max, failitems?, wards?, gates?]`), or null
 * where every effect reaches everybody. An effect the hazard has and the
 * record does not narrow is one way that reaches everybody, so
 * `outrightStoppers` finds nothing stops it.
 */
function readReach(
  value: unknown,
  hazard: SpellHazard,
  holdable: (item: number) => boolean
): SpellHazard['reach'] | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const reach: NonNullable<SpellHazard['reach']> = {};
  for (const [effect, key] of builtEffects()) {
    if (!hazardHas(hazard, effect)) continue;
    const raw = record[key];
    const ways = Array.isArray(raw) ? raw.flatMap((entry) => readWay(entry, holdable)) : [];
    reach[effect] = ways.length > 0 ? ways : [{}];
  }
  return reach;
}

/**
 * One way in, or none for a shape `BuiltReachWay` does not write. Only an item
 * somebody can hold fails it: the server's `failitem` checks the pack, and
 * nothing puts the manhole (`failitem 185`) in one. See `mudengine-world` ›
 * *What stops a room's spell is an item somebody can hold*.
 */
function readWay(value: unknown, holdable: (item: number) => boolean): HazardReach[] {
  if (!Array.isArray(value) || value.length < 2 || value.length > 5) return [];
  const [min, max, fails, wards, gated] = value as unknown[];
  const band: LevelBand = {};
  if (typeof min === 'number' && Number.isFinite(min)) band.min = min;
  if (typeof max === 'number' && Number.isFinite(max)) band.max = max;
  const items = readIdList(fails ?? []).filter(holdable);
  const spells = readIdList(wards ?? []);
  // Gates the reader cannot read leave the way reaching everybody, the unsafe case.
  const gates = (gated === undefined ? null : asGates(gated)) ?? [];
  return [
    {
      ...(band.min === undefined && band.max === undefined ? {} : { band }),
      ...(items.length > 0 ? { fails: items } : {}),
      ...(spells.length > 0 ? { wards: spells } : {}),
      ...(gates.length > 0 ? { gates } : {})
    }
  ];
}

/**
 * A list of the realm's own row ids, from a record written by `buildRealm`.
 *
 * Whole-array validation rather than a cast: this is a boundary, and a file on
 * disk is a payload like any other. A non-integer is dropped rather than
 * carried as `NaN`, which would compare false against every class and quietly
 * turn an allow-list into a refusal.
 */
function readIdList(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.filter((id): id is number => Number.isInteger(id) && (id as number) > 0);
}

/** A table as `{ id: name }`. Built per call: fifteen entries, and a lookup is a click. */
function namesById(rows: readonly { id: number; name: string }[]): Record<number, string> {
  const names: Record<number, string> = {};
  for (const row of rows) names[row.id] = row.name;
  return names;
}

/**
 * The row the realm names, or null. Shared by races and classes.
 *
 * Case-insensitive and trimmed, because the two sides are the stat sheet's word
 * and the database's, written by different people years apart.
 */
function rowNamed<T extends { name: string }>(rows: readonly T[], name: string): T | null {
  const key = name.trim().toLowerCase();
  if (key.length === 0) return null;
  return rows.find((row) => row.name.trim().toLowerCase() === key) ?? null;
}

/** The row id of the entry with this name, or null. Shared by races and classes. */
function idNamed(rows: readonly { id: number; name: string }[], name: string): number | null {
  return rowNamed(rows, name)?.id ?? null;
}

/**
 * `BuiltItem.from` as the reader's own words — format 39.
 *
 * The converter writes the owner's kind (`npc`, `room`, `death`, which is what
 * the traversal calls them) and this turns each into the **act**: a word said
 * to a monster, a word said in a room, a monster killed. Parsed rather than
 * trusted, like every other boundary here — a kind the union does not name is
 * dropped, because a handover the client cannot describe is worse than one it
 * does not mention.
 *
 * The room *name* is not read here: it is a join against the room index, made
 * where the lookup is answered (`handoversOf`).
 */
function readHandovers(raw: unknown): ItemHandover[] {
  const KINDS: Record<string, ItemHandover['kind']> = {
    npc: 'asked',
    room: 'said',
    death: 'killed'
  };
  const found: ItemHandover[] = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const kind = KINDS[String(record['k'])];
    if (kind === undefined) continue;
    const who = String(record['w'] ?? '').trim();
    const room = String(record['at'] ?? '').trim();
    const say = (Array.isArray(record['say']) ? record['say'] : [])
      .map((word) => String(word).trim())
      .filter((word) => word.length > 0);
    const price = Number(record['p']);
    const items = (key: string): number[] =>
      (Array.isArray(record[key]) ? record[key] : [])
        .map(Number)
        .filter((item) => Number.isInteger(item) && item > 0);
    const takes = items('t');
    const checks = items('c');
    found.push({
      kind,
      ...(who.length > 0 ? { who } : {}),
      ...(/^\d+\/\d+$/.test(room) ? { room } : {}),
      ...(say.length > 0 ? { say } : {}),
      ...(Number.isInteger(price) && price > 0 ? { price } : {}),
      ...(takes.length > 0 ? { takes } : {}),
      ...(checks.length > 0 ? { checks } : {})
    });
  }
  return found;
}

/**
 * What kind of thing an item is, read off a v6 header record onto the item.
 *
 * The file carries the realm's *numbers* and this turns them into words, so a
 * correction to `shared/items.ts` reaches a realm converted before it without a
 * rebuild. Every field is optional and absent means the realm does not say;
 * a zero in the file was already left out at build time, so nothing here has
 * to decide whether zero is a fact, except a weapon's slot (below).
 */
function readItemKind(record: Record<string, unknown>, item: WorldItem): void {
  const type = Number(record['type']);
  if (!Number.isInteger(type)) return;
  const kind = itemKind(type);
  if (kind !== null) item.kind = kind;

  /*
   * A weapon that states no slot goes in the weapon hand. MajorMUD v1.11p's
   * export leaves `Worn` at 0 on 340 of its 341 weapons, Paradigm's states 1
   * on all 475, and the wire shows MajorMUD weapons worn `(Weapon Hand)`
   * (issue 24's report; `huntIndex` reads `ItemType` 1 as wearable too).
   * Read as stated, a carried MajorMUD weapon had no slot and the Gear page
   * called it "not carried".
   */
  const stated = Number(record['worn']);
  const worn = kind === 'weapon' && !(stated > 0) ? WEAPON_WORN : wornCodeOf(stated);
  if (Number.isInteger(worn) && worn > 0) item.worn = worn;
  const slot = Number.isInteger(worn) ? WORN_SLOT[worn] : undefined;
  if (slot !== undefined) item.slot = slot;

  /*
   * Any non-zero count, so the realm's `-1` — unlimited — comes back as the
   * fact it is rather than as an absence indistinguishable from silence. A
   * realm converted before format 25 states none, which reads as *unstated*
   * and is correct for it: it is not claiming the item is limited either.
   */
  const uses = Number(record['uses']);
  if (Number.isFinite(uses) && uses !== 0) item.uses = uses;
  // Format 62; an older file states none, which reads as destroyed at its last use.
  if (record['ret'] === 1) item.retains = true;

  const wpn = record['wpn'];
  if (kind === 'weapon' && typeof wpn === 'object' && wpn !== null) {
    const raw = wpn as Record<string, unknown>;
    const weapon: NonNullable<WorldItem['weapon']> = {
      min: Number(raw['min']) || 0,
      max: Number(raw['max']) || 0
    };
    const spd = Number(raw['spd']);
    if (Number.isFinite(spd) && spd > 0) weapon.speed = spd;
    const str = Number(raw['str']);
    if (Number.isFinite(str) && str > 0) weapon.strength = str;
    const weaponType = Number(raw['kind']);
    const word = Number.isInteger(weaponType) ? WEAPON_TYPE[weaponType] : undefined;
    if (word !== undefined) weapon.type = word;
    // The half of `WeaponType` a reader acts on, kept apart from the word:
    // a two-handed weapon leaves no off-hand slot.
    const held = Number.isInteger(weaponType) ? WEAPON_CLASS[weaponType] : undefined;
    if (held !== undefined) weapon.hands = held.hands;
    if (Number.isInteger(weaponType)) weapon.kind = weaponType;
    item.weapon = weapon;
  }

  const arm = record['arm'];
  if (kind === 'armour' && typeof arm === 'object' && arm !== null) {
    const raw = arm as Record<string, unknown>;
    const armour: NonNullable<WorldItem['armour']> = {};
    const ac = Number(raw['ac']);
    if (Number.isFinite(ac) && ac > 0) armour.ac = ac;
    const dr = Number(raw['dr']);
    if (Number.isFinite(dr) && dr > 0) armour.dr = dr;
    const armourType = Number(raw['kind']);
    const material = Number.isInteger(armourType) ? ARMOUR_TYPE[armourType] : undefined;
    if (material !== undefined) armour.material = material;
    if (Number.isInteger(armourType)) armour.kind = armourType;
    item.armour = armour;
  }
}

/**
 * The spellings a listed name may be filed under: as printed, then without a
 * trailing `s` (a counted `2 black star keys` against the row `black star key`).
 * See `itemIdNamed` for why the shorter one is only ever a fallback.
 */
function spellingsOf(key: string): string[] {
  return key.endsWith('s') ? [key, key.slice(0, -1)] : [key];
}
